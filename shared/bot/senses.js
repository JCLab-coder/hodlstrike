// 봇의 감각 (기획서 5-2, docs/봇.md 2-2). 서버 방이 만든 세상(server/src/room.js 의 senseWorld)을 그 봇 자리의 눈과 귀로 걸러
// '알아챈 것' (percept) 을 만든다. 봇의 판단은 알아챈 것과 지도만 받는다. 세상의 다른 사람 자리를 판단에 넘기는 길은 이것뿐이다.
//  - 눈: 사람 화면의 사각뿔(가로 hfovDeg, 세로 vfovDeg), seeMeters 안, 탄을 막는 상자(지도의 lineBlocked, 서버와 같은 rayBox)와
//        짙은 연기(smokeBlocks 와 같은 셈)에 가리지 않은 몸 세 점 가운데 하나. 화면이 blindWhite 이상 하야면 아무것도 보지 못한다
//  - 귀: 사람 화면이 그 자리에서 낼 소리 크기(shared/hearing.js 의 loudness)가 hearFloor 이상인 소리의 종류, 어림한 방향과 거리
//  - 기억: 본 사람은 마지막 본 틱 + seenMemory 초까지, 들은 소리는 들은 틱 + heardMemory 초까지 (종류, 방위, 거리 칸마다 가장 새 것)
//  - 본 상대마다 겨눌 높이 (5-7): 몸통이 가렸으면 보이는 부위의 가운데 (aim)
// 수치는 docs/봇.md 2-2 의 감각 수치 표와 같아야 한다 (harness/botsense.mjs 가 견준다). 같은 세상이면 늘 같은 알아챈 것 (난수 없음)

import { lineBlocked } from "./map.js";
import { loudness } from "../hearing.js";
import * as dm from "../sim/dmath.js";

export const SENSE = {
  easy: { hfovDeg: 107.5, vfovDeg: 75, seeMeters: 40, blindWhite: 0.5, hearFloor: 0.01, dirStepDeg: 22.5, nearMeters: 8, midMeters: 20, seenMemory: 3, heardMemory: 2 },
  normal: { hfovDeg: 107.5, vfovDeg: 75, seeMeters: 40, blindWhite: 0.5, hearFloor: 0.01, dirStepDeg: 22.5, nearMeters: 8, midMeters: 20, seenMemory: 5, heardMemory: 3 },
  hard: { hfovDeg: 107.5, vfovDeg: 75, seeMeters: 40, blindWhite: 0.5, hearFloor: 0.01, dirStepDeg: 22.5, nearMeters: 8, midMeters: 20, seenMemory: 6, heardMemory: 4 },
};
export const BODY_POINTS = [0.5, 1.1, 1.6]; // 몸 세 점 (선 몸 1.8m 의 발 위 높이. 앉으면 몸 높이에 맞춰 낮춘다)
// 겨눌 높이 (5-7): 몸통(1.1)이 보이면 몸통. 가렸으면 이 높이들 가운데 보이는 것이 가장 길게 이어진 토막의 가운데 (사람은 상대의 어느 부위가
// 담 위로 나왔는지 본다. 판정 상자의 다리 0 ~ 0.85, 몸통 0.85 ~ 1.5, 머리 1.5 ~ 1.78 을 고르게)
export const AIM_POINTS = [0.2, 0.35, 0.5, 0.65, 0.8, 0.95, 1.1, 1.25, 1.4, 1.55, 1.65, 1.74];

const DEG = Math.PI / 180;
const wrap = (a) => dm.atan2(dm.sin(a), dm.cos(a));

export function createSenses({ map, level = "normal" }) {
  const p = SENSE[level];
  return {
    map,
    level,
    p,
    tanH: dm.sin((p.hfovDeg / 2) * DEG) / dm.cos((p.hfovDeg / 2) * DEG),
    tanV: dm.sin((p.vfovDeg / 2) * DEG) / dm.cos((p.vfovDeg / 2) * DEG),
    seenTicks: Math.round(p.seenMemory * 60),
    heardTicks: Math.round(p.heardMemory * 60),
    seen: new Map(), // id → { id, team, at, tick }
    heard: new Map(), // '종류:방위:거리' → { kind, dir, dist, tick } (같은 쪽 같은 소리는 가장 새 것 하나)
  };
}

// a 에서 b 까지 짙은(0.5 넘게) 연기 공을 지나는가 (shared/sim/grenade.js 의 smokeBlocks 와 같은 셈. 공은 세상이 지금 반지름과 짙기로 준다)
function smoked(smokes, a, b) {
  for (const sm of smokes) {
    if (sm.radius <= 0 || sm.density <= 0.5) continue;
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    const w = [sm.at[0] - a[0], sm.at[1] - a[1], sm.at[2] - a[2]];
    const t = len2 > 0 ? Math.max(0, Math.min(1, (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / len2)) : 0;
    if (dm.hypot(a[0] + d[0] * t - sm.at[0], a[1] + d[1] * t - sm.at[1], a[2] + d[2] * t - sm.at[2]) < sm.radius) return true;
  }
  return false;
}

// 본 상대의 겨눌 높이 (발 높이 기준이 아닌 세상의 z). 보이는 것은 눈과 같은 셈 (탄 판정 선과 짙은 연기)
function aimHeight(s, world, eye, q) {
  const clear = (k) => {
    const pt = [q.x, q.y, q.z + (k * q.h) / 1.8];
    return !lineBlocked(s.map, eye, pt) && !(world.smokes.length && smoked(world.smokes, eye, pt));
  };
  if (clear(1.1)) return q.z + (1.1 * q.h) / 1.8;
  let best = null;
  let run = null;
  for (const k of AIM_POINTS) {
    if (clear(k)) {
      run = run ? { a: run.a, b: k, n: run.n + 1 } : { a: k, b: k, n: 1 };
      if (!best || run.n > best.n) best = { ...run };
    } else run = null;
  }
  return best ? q.z + (((best.a + best.b) / 2) * q.h) / 1.8 : q.z + (1.1 * q.h) / 1.8;
}

// 한 틱의 알아챈 것. world: senseWorld(room), selfId: 이 봇의 자리 번호
export function perceive(s, world, selfId) {
  const me = world.people.find((q) => q.id === selfId);
  const t = world.tick;
  if (!me) return Object.freeze({ tick: t, me: null, round: null, seen: [], heard: [], nades: [], hurt: null, memory: { seen: [], heard: [] } });
  const P = s.p;
  const seen = [];
  if (me.alive && me.white < P.blindWhite) {
    const eye = me.eye;
    const sy = dm.sin(me.yaw);
    const cy = dm.cos(me.yaw);
    const sp = dm.sin(me.pitch);
    const cp = dm.cos(me.pitch);
    const f = [-sy * cp, cy * cp, sp];
    const r = [cy, sy, 0];
    const u = [sy * sp, -cy * sp, cp];
    for (const q of world.people) {
      if (q.id === selfId || !q.alive) continue;
      if (dm.hypot(q.x - me.x, q.y - me.y) > P.seeMeters + 2) continue;
      for (const k of BODY_POINTS) {
        const pz = q.z + (k * q.h) / 1.8;
        const v0 = q.x - eye[0];
        const v1 = q.y - eye[1];
        const v2 = pz - eye[2];
        const dist = dm.hypot(v0, v1, v2);
        if (dist > P.seeMeters) continue;
        const z = v0 * f[0] + v1 * f[1] + v2 * f[2];
        if (z <= 0 || Math.abs(v0 * r[0] + v1 * r[1]) > z * s.tanH || Math.abs(v0 * u[0] + v1 * u[1] + v2 * u[2]) > z * s.tanV) continue;
        const pt = [q.x, q.y, pz];
        if (lineBlocked(s.map, eye, pt) || (world.smokes.length && smoked(world.smokes, eye, pt))) continue;
        seen.push({ id: q.id, team: q.team, at: [q.x, q.y, q.z], dist: dm.hypot(q.x - me.x, q.y - me.y), aim: aimHeight(s, world, eye, q) });
        break;
      }
    }
  }
  for (const x of seen) s.seen.set(x.id, { id: x.id, team: x.team, at: x.at.slice(), tick: t });
  // 수류탄 (5-5): 날아가거나 바닥에 놓인 남의 수류탄 가운데 사람 화면에 보이는 것 (규약 판 15 로 화면이 그린다). 사람과 같은 눈:
  // 시야, seeMeters, 탄 판정 선의 가림, 짙은 연기. 누가 던졌는지는 건네지 않는다 (날아오는 것만 보인다)
  const nades = [];
  if (me.alive && me.white < P.blindWhite && world.nades?.length) {
    const eye = me.eye;
    const sy = dm.sin(me.yaw);
    const cy = dm.cos(me.yaw);
    const sp = dm.sin(me.pitch);
    const cp = dm.cos(me.pitch);
    for (const n of world.nades) {
      if (n.by === selfId) continue;
      const v0 = n.at[0] - eye[0];
      const v1 = n.at[1] - eye[1];
      const v2 = n.at[2] - eye[2];
      if (dm.hypot(v0, v1, v2) > P.seeMeters) continue;
      const z = v0 * -sy * cp + v1 * cy * cp + v2 * sp;
      if (z <= 0 || Math.abs(v0 * cy + v1 * sy) > z * s.tanH || Math.abs(v0 * sy * sp - v1 * cy * sp + v2 * cp) > z * s.tanV) continue;
      const pt = [n.at[0], n.at[1], Math.max(n.at[2], 0.05)];
      if (lineBlocked(s.map, eye, pt) || (world.smokes.length && smoked(world.smokes, eye, pt))) continue;
      nades.push({ key: n.key, type: n.type, at: n.at.slice(), resting: n.resting });
    }
  }
  // 맞음 (5-5): 사람 화면의 붉은 화살표가 뜨는 동안 쏜 쪽 (main.js 의 hitDirection 과 같은 셈, 화살표는 맞은 자리에서 쏜 자리 쪽)
  const hurt = me.alive && me.hurt ? { dir: dm.atan2(-(me.hurt.from[0] - me.x), me.hurt.from[1] - me.y), age: me.hurt.age } : null;
  // 귀: 소리 종류, 16 방위 어림, 거리 세 칸 어림. 누가 냈는지는 건네지 않는다
  const heard = [];
  if (me.alive) {
    const step = P.dirStepDeg * DEG;
    for (const n of world.noises) {
      if (n.by === selfId) continue;
      const d = dm.hypot(n.at[0] - me.eye[0], n.at[1] - me.eye[1], n.at[2] - me.eye[2]);
      if (loudness(n.kind, d, n) < P.hearFloor) continue;
      const b = dm.atan2(-(n.at[0] - me.x), n.at[1] - me.y);
      const dir = wrap(Math.round(b / step) * step);
      const flat = dm.hypot(n.at[0] - me.x, n.at[1] - me.y);
      heard.push({ kind: n.kind, dir, dist: flat < P.nearMeters ? "near" : flat < P.midMeters ? "mid" : "far", tick: t });
    }
  }
  for (const h of heard) s.heard.set(`${h.kind}:${h.dir.toFixed(4)}:${h.dist}`, h);
  // 기억: 지금 보지 못한 사람은 마지막 본 틱 + seenTicks 까지, 그 뒤 잊는다
  const now = new Set(seen.map((x) => x.id));
  const memSeen = [];
  for (const [id, m] of s.seen) {
    if (t - m.tick > s.seenTicks) s.seen.delete(id);
    else if (!now.has(id)) memSeen.push({ id: m.id, team: m.team, at: m.at.slice(), tick: m.tick });
  }
  const memHeard = [];
  for (const [k, h] of s.heard) {
    if (t - h.tick > s.heardTicks) s.heard.delete(k);
    else if (h.tick < t) memHeard.push({ ...h });
  }
  return Object.freeze({
    tick: t,
    // eye: 제 눈 자리 (앉으면 낮다, 5-7. 몸이 이 자리에서 겨눈다)
    me: { id: me.id, team: me.team, x: me.x, y: me.y, z: me.z, eye: me.eye.slice(), vx: me.vx ?? 0, vy: me.vy ?? 0, yaw: me.yaw, pitch: me.pitch, hp: me.hp, dead: me.dead, white: me.white, weapon: me.weapon ? { ...me.weapon } : null },
    // 그 봇 팀의 사람 화면이 받는 round 소식 (5-3). 자유 방이면 null
    round: world.rounds?.[me.team] ? structuredClone(world.rounds[me.team]) : null,
    seen,
    heard,
    nades,
    hurt,
    memory: { seen: memSeen, heard: memHeard },
  });
}
