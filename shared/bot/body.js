// 봇의 몸 (기획서 5-3, docs/봇.md 2-3). 판단(mind.js)이 정한 할 일의 뜻(어디로, 어디를 볼까, E 를 누를까)과 알아챈 것(percept)으로
// 사람과 같은 input 을 낸다: 이동 키, 시선(yaw, pitch), 왼쪽 버튼, E, R, 숫자키. 보이는 상대가 있으면 할 일과 따로 겨누고 쏜다.
//  - 반응: 상대를 처음 본 틱부터 reactSeconds 동안 시선을 그대로 둔다
//  - 겨누기: 몸통(발 위 1.1m)에 교전마다 고른 어긋남(정규 분포, aimSigmaDeg)을 더한 점으로, 남은 각의 turnShare 씩 한 틱 turnDeg 까지
//  - 쏘기 버릇: 겨눈 점에서 fireWithinDeg 안이면 burstShots 발을 쏘고 burstRest 틱 쉰다. 다음 묶음은 어긋남을 다시 고른다
// 수치는 docs/봇.md 2-3 의 몸 수치 표와 같아야 한다 (harness/botmind.mjs 가 견준다). 같은 씨앗, 같은 알아챈 것이면 같은 input

import { clearanceAt, findRoute, walkable } from "./map.js";
import * as dm from "../sim/dmath.js";

export const BODY = {
  easy: { reactSeconds: 0.43, turnDeg: 5, turnShare: 0.25, aimSigmaDeg: 2.0, fireWithinDeg: 1.5, burstShots: 2, burstRest: 30 },
  normal: { reactSeconds: 0.2, turnDeg: 10, turnShare: 0.4, aimSigmaDeg: 0.9, fireWithinDeg: 1.5, burstShots: 3, burstRest: 14 },
};
const MOVE = { arrive: 0.45, stuckTicks: 90, reroute: 1.0, lookDeg: 8, eye: 1.7, chest: 1.1, parkMeters: 2.5, parkFar: 6, parkClear: 0.7, yieldMeters: 1.2, yieldTicks: 45, bumpTicks: 20, strafeTicks: 15 }; // parkClear: 빈 거리가 이보다 좁으면 멈춰 서지 않는다. yield: 앞의 같은 팀을 기다리는 거리와 틱 // parkMeters: 목표에서 이 안에서 막히면 다 온 것. parkFar: 같은 목표에서 두 번 막히면 이 안이면 (닿아야 하는 일 말고)

const DEG = Math.PI / 180;
const wrap = (a) => dm.atan2(dm.sin(a), dm.cos(a));
const bearing = (a, b) => dm.atan2(-(b[0] - a[0]), b[1] - a[1]);
const clamp = (v, a) => Math.max(-a, Math.min(a, v));

function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// 정규 분포 (Box-Muller)
function gauss(rng) {
  const u = Math.max(1e-12, rng());
  return Math.sqrt(-2 * dm.log(u)) * dm.cos(2 * Math.PI * rng());
}

export function createBody({ map, level = "normal", seed = 1 }) {
  return { map, p: BODY[level], rng: mulberry32(seed), yaw: null, pitch: 0, route: null, ri: 0, goal: null, anchor: null, parked: null, sidestep: 0, side: 1, eng: null, burst: { left: 0, rest: 0 }, lastAmmo: null, lastEnemy: -1e9 };
}

const offset = (b) => [gauss(b.rng) * b.p.aimSigmaDeg * DEG, gauss(b.rng) * b.p.aimSigmaDeg * 0.6 * DEG];

// 길 따라 걷기: 이동 키 (시선 yaw 에 대해). 돌려주는 것: { keys, moveYaw, arrived }
function walkTo(b, pc, goal, arrive) {
  const me = pc.me;
  const here = [me.x, me.y];
  const keys = { forward: false, back: false, left: false, right: false };
  if (!goal) return { keys, moveYaw: null, arrived: true };
  if (dm.hypot(goal[0] - here[0], goal[1] - here[1]) <= arrive) {
    b.route = null;
    return { keys, moveYaw: null, arrived: true };
  }
  // 목표 자리에 같은 팀이 서 있으면 (0.7m 안) 3m 안에서 다 온 것으로 친다 (같은 자리로 둘이 밀지 않게)
  if (pc.seen.some((x) => x.team === me.team && dm.hypot(x.at[0] - goal[0], x.at[1] - goal[1]) < 0.7) && dm.hypot(goal[0] - here[0], goal[1] - here[1]) < 3) {
    b.route = null;
    return { keys, moveYaw: null, arrived: true };
  }
  // 목표 가까이에서 막혔으면 (다른 사람이 그 자리에 서 있다) 다 온 것으로 친다. 목표가 바뀔 때까지
  if (b.parked && dm.hypot(goal[0] - b.parked[0], goal[1] - b.parked[1]) <= MOVE.reroute) return { keys, moveYaw: null, arrived: true };
  b.parked = null;
  if (!b.route || !b.goal || dm.hypot(goal[0] - b.goal[0], goal[1] - b.goal[1]) > MOVE.reroute) {
    if (!b.goal || dm.hypot(goal[0] - b.goal[0], goal[1] - b.goal[1]) > MOVE.reroute) b.stuckOnGoal = 0;
    b.goal = goal.slice(0, 2);
    b.route = findRoute(b.map, here, b.goal);
    b.ri = 1;
    b.anchor = null;
  }
  if (!b.route) return { keys, moveYaw: null, arrived: false };
  // 다가간 점은 건너뛰되, 지금 자리에서 그다음 점까지 몸이 곧게 지나갈 때만 (담에 붙어 걸을 때 모퉁이 너머 점으로 곧장 밀어 담 모서리에
  // 끼였다, 2026-11-12). 아주 가까우면 (0.15m) 건너뛴다
  while (b.ri < b.route.length - 1) {
    const d = dm.hypot(b.route[b.ri][0] - here[0], b.route[b.ri][1] - here[1]);
    if (d < 0.15 || (d < MOVE.arrive && walkable(b.map, here, b.route[b.ri + 1]))) b.ri++;
    else break;
  }
  const next = b.route[Math.min(b.ri, b.route.length - 1)];
  const toNext = dm.hypot(next[0] - here[0], next[1] - here[1]);
  // 막힘: stuckTicks 동안 다음 점까지 0.25m 넘게 줄지 않으면 옆으로 비키고 길을 다시 찾는다
  if (b.sidestep > 0) {
    b.sidestep--;
    const yaw = b.yaw ?? me.yaw;
    // backing: 이 키를 그대로 쓴다 (2026-11-12 5-4 에서 고침: 처음에는 돌려주지 않아 뒤의 keysFor 가 앞으로 가는 키로 덮었다. 비키지 않고
    // 막힌 쪽으로 걸었다)
    return { keys: { forward: false, back: true, left: b.side > 0, right: b.side < 0 }, moveYaw: yaw, arrived: false, backing: true };
  }
  if (!b.anchor || b.anchor.ri !== b.ri || toNext < b.anchor.d - 0.25) b.anchor = { ri: b.ri, d: toNext, tick: pc.tick };
  else if (pc.tick - b.anchor.tick > MOVE.stuckTicks) {
    b.anchor = null;
    b.stuckOnGoal = (b.stuckOnGoal ?? 0) + 1;
    const near = dm.hypot(goal[0] - here[0], goal[1] - here[1]);
    // 좁은 곳(문간, 골목)에서는 멈춰 서지 않는다: 그 자리에 서면 뒤에 오는 같은 팀이 막힌다 (2026-11-12 5-3, 장터 가게 문)
    const wide = clearanceAt(b.map, here[0], here[1]) >= MOVE.parkClear;
    if (near < 1.0 || (wide && (near < MOVE.parkMeters || (b.stuckOnGoal >= 2 && near < MOVE.parkFar && !b.mustReach)))) {
      b.parked = goal.slice(0, 2);
      b.route = null;
      return { keys, moveYaw: null, arrived: true };
    }
    b.route = null;
    b.side = b.rng() < 0.5 ? 1 : -1;
    b.sidestep = 20;
  }
  const moveYaw = bearing(here, next);
  // 앞(가는 쪽 60도 안) yieldMeters 안에 같은 팀이 보이면 밀지 않고 기다린다 (yieldTicks 까지, 그 뒤에는 막힘 처리로 비켜 간다)
  // 비키는 차례는 자리 번호로: 번호가 작은 같은 팀에게만 비킨다 (마주 선 둘이 서로를 앞으로 보고 함께 기다리면 아무도 가지 않는다,
  // 2026-11-12 5-4: 수비 시작 곁 한 자리에서 2초 제자리 1,022번)
  const mate = pc.seen.find((x) => x.team === me.team && x.id < me.id && x.dist < MOVE.yieldMeters && Math.abs(wrap(bearing(here, x.at) - moveYaw)) < 60 * DEG);
  if (mate && (b.waited ?? 0) < MOVE.yieldTicks) {
    b.waited = (b.waited ?? 0) + 1;
    b.anchor = { ri: b.ri, d: toNext, tick: pc.tick };
    return { keys, moveYaw: null, arrived: false };
  }
  if (!mate) b.waited = 0;
  // 부딪침: 0.33초 동안 0.05m 도 못 나아가면 (보이지 않는 옆이나 뒤의 몸, 모서리) 0.25초 옆걸음으로 비킨 뒤 다시 간다 (좌우를 번갈아).
  // 처음에는 0.33초 멈췄다 다시 밀었는데 (5-3), 문간과 지점 안에서 막힌 채 멈춤과 밀기를 되풀이해 2초 제자리의 대부분이었다 (2026-11-12 5-4)
  b.trail = b.trail ?? [];
  b.trail.push([me.x, me.y]);
  if (b.trail.length > MOVE.bumpTicks) b.trail.shift();
  if (b.strafe > 0) {
    b.strafe--;
    return { keys: { forward: false, back: false, left: b.strafeSide > 0, right: b.strafeSide < 0 }, moveYaw: b.yaw ?? me.yaw, arrived: false, backing: true };
  }
  if (b.trail.length === MOVE.bumpTicks && dm.hypot(me.x - b.trail[0][0], me.y - b.trail[0][1]) < 0.05) {
    b.strafe = MOVE.strafeTicks;
    b.strafeSide = -(b.strafeSide ?? -1);
    b.trail = [];
  }
  return { keys, moveYaw, arrived: false };
}

// 눈에서 겨눈 점까지의 줄에 같은 팀 몸(발 위 0.5 ~ 1.6m)이 0.6m 안으로 지나가는가 (그 사람이 겨눈 점보다 가까울 때)
function mateInLine(pc, eye, tp) {
  const d = [tp[0] - eye[0], tp[1] - eye[1], tp[2] - eye[2]];
  const len = dm.hypot(d[0], d[1], d[2]);
  if (len <= 0) return false;
  for (const x of pc.seen) {
    if (x.team !== pc.me.team) continue;
    for (const k of [0.5, 1.1, 1.6]) {
      const q = [x.at[0] - eye[0], x.at[1] - eye[1], x.at[2] + k - eye[2]];
      const t = (q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / len;
      if (t <= 0 || t >= len) continue;
      if (dm.hypot(q[0] - (d[0] * t) / len, q[1] - (d[1] * t) / len, q[2] - (d[2] * t) / len) < 0.6) return true;
    }
  }
  return false;
}

function keysFor(keys, moveYaw, yaw) {
  if (moveYaw === null) return keys;
  const rel = wrap(moveYaw - yaw); // + 는 왼쪽
  const a = Math.abs(rel);
  keys.forward = a < 67.5 * DEG;
  keys.back = a > 112.5 * DEG;
  keys.left = rel > 22.5 * DEG && rel < 157.5 * DEG;
  keys.right = rel < -22.5 * DEG && rel > -157.5 * DEG;
  return keys;
}

// 한 틱: intent = { task, goal, arrive, look, use, keepUse, crouch }
export function act(b, pc, intent) {
  const me = pc?.me;
  if (!me || me.dead) {
    b.eng = null;
    b.route = null;
    b.burst = { left: 0, rest: 0 };
    return { yaw: b.yaw ?? me?.yaw ?? 0, pitch: 0 };
  }
  if (b.yaw === null) (b.yaw = me.yaw), (b.pitch = me.pitch);
  const P = b.p;
  const w = me.weapon ?? { kind: "gun", ammo: 1, mag: 1, reloading: false, ready: true };
  const out = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: !!intent.crouch, fire: false, use: false, reload: false, slot: null };
  if (w.kind !== "gun") out.slot = 1;
  // 상대: 보이는 것 가운데 가장 가까운 것
  const enemies = pc.seen.filter((x) => x.team !== me.team);
  const target = enemies.length ? enemies.reduce((a, c) => (c.dist < a.dist ? c : a)) : null;
  if (target) {
    b.lastEnemy = pc.tick;
    if (!b.eng || b.eng.id !== target.id) (b.eng = { id: target.id, start: pc.tick, off: offset(b) }), (b.burst = { left: 0, rest: 0 });
  } else b.eng = null;
  // 해체하러 온 수비가 폭탄 곁이면 (push 와 use) 상대가 보여도 싸우지 않고 폭탄을 보며 E (해체는 폭탄 쪽을 보아야 시작된다. 상대를 겨누느라
  // 폭탄 1.1m 안에서 해체를 시작하지 못하고 쓰러졌다, 2026-11-12 5-4)
  const fighting = !!b.eng && !intent.keepUse && !(intent.use && intent.push);
  const eye = [me.x, me.y, me.z + MOVE.eye];
  let fire = false;
  if (fighting) {
    const tp = [target.at[0], target.at[1], target.at[2] + MOVE.chest];
    const wantYaw = bearing(eye, tp) + b.eng.off[0];
    const wantPitch = dm.atan2(tp[2] - eye[2], dm.hypot(tp[0] - eye[0], tp[1] - eye[1])) + b.eng.off[1];
    const reacted = pc.tick - b.eng.start >= Math.round(P.reactSeconds * 60);
    const ey = wrap(wantYaw - me.yaw); // 시선(반동 포함)에서 겨눈 점까지
    const ep = wantPitch - me.pitch;
    if (reacted) {
      b.yaw = wrap(b.yaw + clamp(ey * P.turnShare, P.turnDeg * DEG));
      b.pitch += clamp(ep * P.turnShare, P.turnDeg * DEG);
      // 쏘기 버릇
      const ammoDrop = b.lastAmmo !== null && w.ammo !== null && w.ammo < b.lastAmmo ? b.lastAmmo - w.ammo : 0;
      if (b.burst.left > 0) {
        b.burst.left = Math.max(0, b.burst.left - ammoDrop);
        if (b.burst.left === 0) (b.burst.rest = P.burstRest), (b.eng.off = offset(b));
      }
      if (b.burst.rest > 0) b.burst.rest--;
      else if (b.burst.left === 0 && dm.hypot(ey, ep) < P.fireWithinDeg * DEG && w.ammo > 0 && w.ready && !w.reloading && w.kind === "gun") b.burst.left = P.burstShots;
      // 같은 팀이 쏘는 줄 가까이(0.6m 안) 상대보다 앞에 보이면 누르지 않고 겨누기만 한다 (5-4, 같은 팀 앞을 가로질러 쏘지 않는다)
      fire = b.burst.left > 0 && w.ammo > 0 && !w.reloading && !mateInLine(pc, eye, tp);
    }
  }
  b.lastAmmo = w.ammo;
  // 장전: 탄이 비었거나, 상대가 1초 넘게 안 보이고 3분의 1 아래
  if (w.kind === "gun" && !w.reloading && (w.ammo === 0 || (pc.tick - b.lastEnemy > 60 && w.mag && w.ammo < w.mag / 3))) out.reload = true;
  // 움직임: 싸우는 동안과 E 를 누르는 동안은 멈춘다
  let moveYaw = null;
  let keys = { forward: false, back: false, left: false, right: false };
  b.mustReach = !!intent.ring;
  let goal = intent.goal;
  // 닿아야 하는 자리(해체할 폭탄 둘레): 가까운 칸부터, 막히면 다음 칸 (폭탄 둘레의 칸 차례)
  if (intent.ring?.length) {
    if (b.ringFor !== intent.ring) (b.ringFor = intent.ring), (b.ringAt = me.id % Math.min(4, intent.ring.length)); // 가까운 넷 가운데 자리 번호로
    if (b.ringStuck !== b.stuckOnGoal && b.stuckOnGoal > 0) (b.ringStuck = b.stuckOnGoal), (b.ringAt = (b.ringAt + 1) % intent.ring.length);
    goal = intent.ring[b.ringAt];
  }
  let backing = false;
  // push (설치 뒤 해체하러 가는 수비): 싸우는 동안에도 걸음을 멈추지 않는다 (겨누는 시선과 따로 옆걸음, 뒷걸음으로)
  if ((!fighting || intent.push) && !intent.use && !intent.keepUse) ({ keys, moveYaw, backing } = walkTo(b, pc, goal, intent.arrive ?? MOVE.arrive));
  if (!fighting) {
    // 걷는 동안은 가는 쪽을 보고, 지킬 쪽(intent.look)은 다 온 뒤에 본다. 지킬 쪽을 보며 여덟 방향 키로 비스듬히 걸으면 길에서
    // 20도 넘게 벗어나 담에 붙어 끼였다 (2026-11-12, 우물터 문지기 집)
    const want = moveYaw !== null && moveYaw !== undefined ? moveYaw : intent.look;
    if (want !== null && want !== undefined) b.yaw = wrap(b.yaw + clamp(wrap(want - b.yaw), MOVE.lookDeg * DEG));
    b.pitch += clamp((intent.lookPitch ?? 0) - b.pitch, 3 * DEG);
  }
  if (!backing) keysFor(keys, moveYaw, b.yaw);
  Object.assign(out, keys);
  // E: 서서 (빠르기가 거의 0 일 때) 누르고 있는다
  if (intent.keepUse || (intent.use && dm.hypot(me.vx ?? 0, me.vy ?? 0) < 0.3)) out.use = true;
  out.fire = fire;
  out.yaw = b.yaw;
  out.pitch = Math.max(-1.4, Math.min(1.4, b.pitch));
  return out;
}
