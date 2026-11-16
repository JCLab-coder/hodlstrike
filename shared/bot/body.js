// 봇의 몸 (기획서 5-3, docs/봇.md 2-3). 판단(mind.js)이 정한 할 일의 뜻(어디로, 어디를 볼까, E 를 누를까)과 알아챈 것(percept)으로
// 사람과 같은 input 을 낸다: 이동 키, 시선(yaw, pitch), 왼쪽 버튼, E, R, 숫자키. 보이는 상대가 있으면 할 일과 따로 겨누고 쏜다.
//  - 반응: 상대를 처음 본 틱부터 reactSeconds 동안 시선을 그대로 둔다
//  - 겨누기: 감각이 건넨 겨눌 높이(몸통, 몸통이 가렸으면 보이는 부위의 가운데, 5-7)에 교전마다 고른 어긋남(정규 분포, aimSigmaDeg)을 더한
//    점으로, 제 눈(앉으면 낮다)에서 남은 각의 turnShare 씩 한 틱 turnDeg 까지
//  - 앉은 채 상대를 아는데 보이지 않으면 (맞음, 상대의 발소리나 총소리, 막 사라진 상대) 일어서서 본다 (5-7)
//  - 쏘기 버릇: 겨눈 점에서 fireWithinDeg 안이면 burstShots 발을 쏘고 burstRest 틱 쉰다. 다음 묶음은 어긋남을 다시 고른다
// 수치는 docs/봇.md 2-3 의 몸 수치 표와 같아야 한다 (harness/botmind.mjs 가 견준다). 같은 씨앗, 같은 알아챈 것이면 같은 input

import { clearanceAt, findRoute, routeAllowed, lineBlocked, spotsNear, walkable } from "./map.js";
import { GRENADE } from "../config.js";
import { weaponDef } from "../weapons.js";
import * as dm from "../sim/dmath.js";

export const BODY = {
  easy: { reactSeconds: 0.45, turnDeg: 9, turnShare: 0.35, aimSigmaDeg: 2.1, fireWithinDeg: 1.5, burstShots: 2, burstRest: 40, predict: false },
  normal: { reactSeconds: 0.2, turnDeg: 12, turnShare: 0.45, aimSigmaDeg: 0.9, fireWithinDeg: 1.5, burstShots: 3, burstRest: 30, predict: false },
  hard: { reactSeconds: 0.18, turnDeg: 20, turnShare: 0.7, aimSigmaDeg: 0.65, fireWithinDeg: 1.2, burstShots: 3, burstRest: 20, predict: true },
};
const STAND = { ticks: 120, keep: 60, memory: 120, crouchEye: 1.05, hurtDists: [5, 10, 20] }; // crouchEye: 앉은 눈 (PLAYER.crouchEyeHeight), hurtDists: 거리를 모르는 쪽(맞은 쪽, 먼 소리)을 볼 거리 // 앉은 봇이 일어서 있는 틱, 싸우는 동안 이어 서 있는 틱, 막 사라진 상대로 칠 틱 (5-7)
// gap: 걷는 간격 (5-7 셋째 지시): 가는 쪽 앞 gapDeg 안 gapMeters 안에 같은 팀이 있으면 gapTicks 까지 기다린다 (몇 m 씩 떨어져 걷는다)
// preaim: 걷는 동안 미리 겨누기 (5-7 셋째 지시): 30m 안의 엄폐 자리 (사람이 자주 서는 자리) 가운데 아직 가린 것을 가는 쪽 preaimDeg 안에서
const GAP = { meters: 3.2, deg: 40, ticks: 40 };
const PREAIM = { meters: 30, deg: 45, degSoon: 70, every: 6, z: 1.1, ahead: 1.5, site: 25 };
// 싸우며 엄폐로 (5-7 셋째 지시): every 틱마다, 상대 눈에서 내 몸 아래 두 점 (0.5, 1.1) 이 다 트였으면 둘레 radii 의 열여섯 쪽 자리 가운데
// 아래 한 점이 가리고 내 눈에서 상대 가슴이 트인 가까운 자리로 Shift 로 걸으며 쏜다 (사람이 상자 옆으로 한 걸음 비키는 것)
const COVERSTEP = { every: 30, radii: [1.2, 2.3, 3.5], dirs: 16 };
const MOVE = { crouchPush: 15, dashMeters: 5, arrive: 0.45, stuckTicks: 90, reroute: 1.0, lookDeg: 8, eye: 1.7, chest: 1.1, parkMeters: 2.5, parkFar: 6, parkClear: 0.7, yieldMeters: 1.2, yieldTicks: 45, bumpTicks: 20, strafeTicks: 15 }; // parkClear: 빈 거리가 이보다 좁으면 멈춰 서지 않는다. yield: 앞의 같은 팀을 기다리는 거리와 틱 // parkMeters: 목표에서 이 안에서 막히면 다 온 것. parkFar: 같은 목표에서 두 번 막히면 이 안이면 (닿아야 하는 일 말고)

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

// 고쳐 맞히기 (5-7): 같은 상대에게 이어 쏘는 묶음마다 어긋남을 AIM_FIX.share 배씩 (AIM_FIX.min 배까지) 줄인다. 사람은 제 탄이 어디로 가는지
// (탄 자국, 맞힘 표시) 보고 고쳐 겨눈다. 첫 묶음은 그대로라 5-3 의 반응과 첫 세 발 겨누기는 같다
const AIM_FIX = { share: 0.7, min: 0.4 };
// 봇이 보낸 입력이 받은 시선(me)에 드는 데 걸리는 틱 (아래 '제 쪽 예측')
const VIEW_LAG = 2;
const offset = (b, k = 1) => [gauss(b.rng) * b.p.aimSigmaDeg * k * DEG, gauss(b.rng) * b.p.aimSigmaDeg * 0.6 * k * DEG];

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
  if (!b.mustReach && pc.seen.some((x) => x.team === me.team && dm.hypot(x.at[0] - goal[0], x.at[1] - goal[1]) < 0.7) && dm.hypot(goal[0] - here[0], goal[1] - here[1]) < 3) {
    b.route = null;
    return { keys, moveYaw: null, arrived: true };
  }
  // 목표 가까이에서 막혔으면 (다른 사람이 그 자리에 서 있다) 다 온 것으로 친다. 목표가 바뀔 때까지
  if (b.parked && dm.hypot(goal[0] - b.parked[0], goal[1] - b.parked[1]) <= MOVE.reroute) return { keys, moveYaw: null, arrived: true };
  b.parked = null;
  // 새 길은 이 틱의 셈할 길 수 안에서만 (map.js 의 routeAllowed). 넘으면 이 틱은 옛 길로 걷거나 (옛 길이 없으면) 선다
  if ((!b.route || !b.goal || dm.hypot(goal[0] - b.goal[0], goal[1] - b.goal[1]) > MOVE.reroute) && routeAllowed(b.map, here, goal)) {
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
    // 닿아야 하는 일(줍기, 해체의 둘레 칸, mustReach)은 서지 않는다: 비켜서 둘레의 다음 칸으로 (5-5: 떨어뜨린 같은 팀이 폭탄 곁에 서 있으면
    // 부딪친 뒤 2.5m 앞에 영영 섰다. 장면 영상의 줍기와 설치)
    if (!b.mustReach && (near < 1.0 || (wide && (near < MOVE.parkMeters || (b.stuckOnGoal >= 2 && near < MOVE.parkFar))))) {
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
  // 걷는 간격 (5-7 셋째 지시): 앞 GAP.deg 안 GAP.meters 안의 같은 팀 (뒤에 오는 사람이 기다린다). 막혀 서 있는 같은 팀 뒤에서 오래 서지 않게
  // GAP.ticks 까지만, 그 뒤에는 그 사람이 앞에서 사라질 때까지 기다리지 않는다
  const ahead = !mate && b.gapOn && pc.seen.some((x) => x.team === me.team && x.dist < GAP.meters && x.dist > 0.3 && Math.abs(wrap(bearing(here, x.at) - moveYaw)) < GAP.deg * DEG);
  if (ahead && (b.gapWait ?? 0) < GAP.ticks) {
    b.gapWait = (b.gapWait ?? 0) + 1;
    b.anchor = { ri: b.ri, d: toNext, tick: pc.tick };
    return { keys, moveYaw: null, arrived: false };
  }
  if (!ahead) b.gapWait = 0;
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

// 돌아볼 쪽 (없으면 null). walking: 길을 걷는 중 (그때는 맞은 쪽만)
const ALERT = { hurtTicks: 72, heardTicks: 90, mateDeg: 25 };
function alertOf(b, pc, walking) {
  if (pc.hurt && pc.hurt.age < ALERT.hurtTicks) return (b.alert = { dir: pc.hurt.dir, until: pc.tick + ALERT.hurtTicks - pc.hurt.age }).dir;
  if (b.alert && pc.tick <= b.alert.until && !walking) return b.alert.dir;
  if (walking) return null;
  const me = pc.me;
  const mates = [...pc.seen, ...pc.memory.seen].filter((x) => x.team === me.team).map((x) => bearing([me.x, me.y], x.at));
  const fresh = pc.heard.filter((h) => (h.kind === "step" || h.kind === "shot") && !mates.some((d) => Math.abs(wrap(d - h.dir)) < ALERT.mateDeg * DEG));
  if (!fresh.length) return null;
  const h = fresh.find((x) => x.dist === "near") ?? fresh.find((x) => x.dist === "mid") ?? fresh[0];
  b.alert = { dir: h.dir, dist: h.dist, until: pc.tick + ALERT.heardTicks };
  return h.dir;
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

// 싸우며 옮길 엄폐 자리 (없으면 null)
function coverStepOf(b, pc, t) {
  const me = pc.me;
  if (b.cs && b.cs.id === t.id && pc.tick < b.cs.until) return b.cs.goal;
  b.cs = { id: t.id, until: pc.tick + COVERSTEP.every, goal: null, sit: false };
  const eye = [t.at[0], t.at[1], t.at[2] + 1.6];
  const chest = [t.at[0], t.at[1], t.at[2] + 1.1];
  const low = (x, y) => lineBlocked(b.map, eye, [x, y, me.z + 0.5]) || lineBlocked(b.map, eye, [x, y, me.z + 1.1]);
  if (low(me.x, me.y)) return null;
  // 앉기만 해도 몸 아래가 가리고 앉은 눈에서 상대 가슴이 보이면 그 자리에서 앉는다
  const sitEye = [me.x, me.y, me.z + STAND.crouchEye];
  if ((lineBlocked(b.map, eye, [me.x, me.y, me.z + 0.3]) || lineBlocked(b.map, eye, [me.x, me.y, me.z + 0.66])) && !lineBlocked(b.map, sitEye, chest)) {
    b.cs.goal = null;
    b.cs.sit = true;
    return null;
  }
  let best = null;
  for (const r of COVERSTEP.radii)
    for (let k = 0; k < COVERSTEP.dirs; k++) {
      const a = (k / COVERSTEP.dirs) * 2 * Math.PI;
      const q = spotsNear(b.map, [me.x - dm.sin(a) * r, me.y + dm.cos(a) * r], 0.3)[0];
      if (!q) continue;
      const d = dm.hypot(q[0] - me.x, q[1] - me.y);
      if (best && d >= best.d) continue;
      if (!low(q[0], q[1]) || lineBlocked(b.map, [q[0], q[1], me.z + MOVE.eye], chest)) continue;
      best = { d, q };
    }
  b.cs.goal = best ? best.q : null;
  return b.cs.goal;
}

// 미리 겨눌 쪽 (없으면 null): PREAIM.every 틱마다 다시 고른다
function preaimOf(b, pc, moveYaw) {
  const me = pc.me;
  if (pc.tick % PREAIM.every === 0 || b.preFor === undefined) {
    b.preFor = null;
    const eye = me.eye ?? [me.x, me.y, me.z + MOVE.eye];
    // 곧 보일 모퉁이 (1.5m 앞의 눈에서 보이는 자리) 를 먼저, 그다음 가린 자리 가운데 가까운 것 (사람은 돌아설 모퉁이 너머 자리를 겨눈다)
    const ahead = [eye[0] - dm.sin(moveYaw) * PREAIM.ahead, eye[1] + dm.cos(moveYaw) * PREAIM.ahead, eye[2]];
    let best = null;
    // 고른 지점 (intent.preaim) 가운데에서 PREAIM.site 안에 들었을 때 그 지점의 엄폐 자리만
    const site = (b.map.plan.sites ?? []).find((q) => q.id === b.preaimSite);
    const near = site && dm.hypot((site.rect[0] + site.rect[2]) / 2 - me.x, (site.rect[1] + site.rect[3]) / 2 - me.y) <= PREAIM.site;
    for (const c of near ? b.map.covers ?? [] : []) {
      if (c.site !== b.preaimSite) continue;
      const d = dm.hypot(c.at[0] - me.x, c.at[1] - me.y);
      if (d > PREAIM.meters || d < 2) continue;
      const a = bearing([me.x, me.y], c.at);
      const off = Math.abs(wrap(a - moveYaw));
      if (off > PREAIM.degSoon * DEG) continue;
      const target = [c.at[0], c.at[1], PREAIM.z];
      if (!lineBlocked(b.map, eye, target)) continue;
      const rank = lineBlocked(b.map, ahead, target) ? 1 : 0;
      // 곧 보일 모퉁이는 degSoon 까지, 그 밖은 deg 까지
      if (rank === 1 && off > PREAIM.deg * DEG) continue;
      if (best && (rank > best.rank || (rank === best.rank && d >= best.d))) continue;
      best = { d, a, rank };
    }
    b.preFor = best ? best.a : null;
  }
  return b.preFor;
}

// 수류탄을 던질 시선 (yaw, pitch): 손을 떠난 자리에서 조준보다 throwUp 위로 speed 로 날아 at (높이 at[2]) 에 내려앉는 낮은 쪽 궤적.
// 튕김과 담은 셈하지 않는다 (사람도 대강 어림해 던진다)
function throwAim(eye, at, type) {
  const speed = weaponDef(type).throw.speed;
  const yaw = bearing(eye, at);
  const d = dm.hypot(at[0] - eye[0], at[1] - eye[1]);
  let best = null;
  for (let pitch = -0.5; pitch <= 1.2; pitch += 0.02) {
    const up = pitch + GRENADE.throwUp;
    const vh = dm.cos(up) * speed;
    const vz = dm.sin(up) * speed;
    const z0 = eye[2] + dm.sin(pitch) * GRENADE.handOffset;
    const h0 = dm.cos(pitch) * GRENADE.handOffset;
    // z0 + vz t - g t² / 2 = at[2] 의 내려오는 근
    const disc = vz * vz + 2 * GRENADE.gravity * (z0 - at[2]);
    if (disc < 0) continue;
    const t = (vz + Math.sqrt(disc)) / GRENADE.gravity;
    const err = Math.abs(h0 + vh * t - d);
    if (!best || err < best.err - 1e-9) best = { err, pitch };
  }
  return best ? { yaw, pitch: best.pitch, err: best.err } : null;
}

// 수류탄 던지기 (5-7 셋째 지시): intent.throw = { type, at, key }. 사람과 같은 입력으로: 4 로 꺼내고, 그 종류가 아니면 G (수류탄을 들었을 때만.
// 수류탄 없이 G 는 폭탄 떨어뜨리기), 겨누고, 왼쪽 버튼 한 틱, 그다음 1 로 총. 돌려주는 것: 이번 틱의 입력 조각 (없으면 null), 끝나면 b.thrown 에 key
function throwStep(b, pc, intent, out) {
  const me = pc.me;
  const w = me.weapon ?? {};
  const t = intent.throw;
  if (!t) {
    if (b.nade && w.kind === "grenade") out.slot = 1;
    b.nade = null;
    return false;
  }
  if (!b.nade || b.nade.key !== t.key) b.nade = { key: t.key, stage: "draw", since: pc.tick, cycles: 0 };
  const n = b.nade;
  if (pc.tick - n.since > 240) {
    // 4초 안에 못 던졌으면 그만 (총으로)
    b.thrown = t.key;
    b.nade = null;
    out.slot = 1;
    return false;
  }
  if (n.stage === "draw") {
    // 4 는 한 번 누르고 8틱 기다린다: 입력이 서버에 두 틱 늦게 쓰여, 바로 또 누르면 같은 칸의 다음 수류탄으로 넘어갔다 (세열을 바라고 섬광을 들었다)
    if (w.kind !== "grenade") {
      if ((n.slotAt ?? -99) + 8 <= pc.tick) (out.slot = 4), (n.slotAt = pc.tick);
      return true;
    }
    if (w.id !== t.type) {
      // G 한 번 누르고 몇 틱 기다린다 (바꾸는 틱)
      if ((n.cycleAt ?? -99) + 8 <= pc.tick && n.cycles < 6) (out.cycleGrenade = true), (n.cycleAt = pc.tick), n.cycles++;
      return true;
    }
    n.stage = "aim";
  }
  if (n.stage === "aim" && w.id !== t.type) n.stage = "draw";
  if (n.stage === "aim") {
    const eye = me.eye ?? [me.x, me.y, me.z + MOVE.eye];
    const aim = throwAim(eye, t.at, t.type);
    if (!aim) {
      b.thrown = t.key;
      b.nade = null;
      out.slot = 1;
      return false;
    }
    b.yaw = wrap(b.yaw + clamp(wrap(aim.yaw - b.yaw), b.p.turnDeg * DEG));
    b.pitch += clamp(aim.pitch - b.pitch, b.p.turnDeg * DEG);
    // 손을 떠나는 틱에 '던졌다' 를 적는다 (마무리 단계가 끊겨도 같은 것을 다시 바라지 않게. 제 세열을 피하느라 끊겨 셋씩 던졌다)
    if (Math.abs(wrap(aim.yaw - me.yaw)) < 2 * DEG && Math.abs(aim.pitch - me.pitch) < 2 * DEG && w.ready && w.id === t.type) (out.fire = true), (n.stage = "after"), (n.firedAt = pc.tick), (b.thrown = t.key);
    return true;
  }
  if (n.stage === "after") {
    // 손을 떠난 뒤: 섬광은 등을 돌린다 (사람처럼, 1.6초), 그 밖은 바로 총으로
    if (pc.tick - n.firedAt > 4) out.slot = 1;
    if (t.type === "flash" && pc.tick - n.firedAt < 96) {
      b.yaw = wrap(b.yaw + clamp(wrap(bearing(t.at, [me.x, me.y]) - b.yaw), b.p.turnDeg * DEG));
      return true;
    }
    if (pc.tick - n.firedAt > 4) b.nade = null;
    return pc.tick - n.firedAt <= 4;
  }
  return false;
}

// 한 틱: intent = { task, goal, arrive, look, use, keepUse, crouch, throw }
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
  if (w.kind !== "gun" && !b.nade) out.slot = 1;
  // 상대: 보이는 것 가운데 가장 가까운 것
  const enemies = pc.seen.filter((x) => x.team !== me.team);
  const target = enemies.length ? enemies.reduce((a, c) => (c.dist < a.dist ? c : a)) : null;
  if (target) {
    b.lastEnemy = pc.tick;
    if (!b.eng || b.eng.id !== target.id) (b.eng = { id: target.id, start: pc.tick, off: offset(b) }), (b.burst = { left: 0, rest: 0 });
  } else b.eng = null;
  // 수류탄 (5-7 셋째 지시): 던지는 중이면 그것만 (보이는 상대가 생기면 그만두고 총으로)
  if (intent.throw && b.thrown !== intent.throw.key && !target) {
    const busy = throwStep(b, pc, intent, out);
    if (busy) {
      out.yaw = b.yaw;
      out.pitch = Math.max(-1.4, Math.min(1.4, b.pitch));
      b.sent = [[out.yaw, out.pitch], ...(b.sent ?? [])].slice(0, VIEW_LAG);
      return out;
    }
  } else if (b.nade) {
    if (w.kind === "grenade") out.slot = 1;
    if (intent.throw) b.thrown = intent.throw.key;
    b.nade = null;
  }
  // 해체하러 온 수비가 폭탄 곁이면 (push 와 use) 상대가 보여도 싸우지 않고 폭탄을 보며 E (해체는 폭탄 쪽을 보아야 시작된다. 상대를 겨누느라
  // 폭탄 1.1m 안에서 해체를 시작하지 못하고 쓰러졌다, 2026-11-12 5-4)
  const fighting = !!b.eng && !intent.keepUse && !(intent.use && intent.push);
  // 제 눈 (5-7: 처음에는 늘 발 위 1.7m 로 셈해, 앉은 봇(눈 1.05m)이 10m 앞을 0.5m 낮게 겨눴다)
  const eye = me.eye ?? [me.x, me.y, me.z + MOVE.eye];
  let fire = false;
  if (fighting) {
    // 겨눌 높이: 감각이 건넨 보이는 부위 (5-7: 처음에는 늘 몸통이라 담 위로 머리만 나온 사람을 두고 담을 겨눴다)
    const tp = [target.at[0], target.at[1], target.aim ?? target.at[2] + MOVE.chest];
    const wantYaw = bearing(eye, tp) + b.eng.off[0];
    const wantPitch = dm.atan2(tp[2] - eye[2], dm.hypot(tp[0] - eye[0], tp[1] - eye[1])) + b.eng.off[1];
    const reacted = pc.tick - b.eng.start >= Math.round(P.reactSeconds * 60);
    // 시선(반동 포함)에서 겨눈 점까지. 어려움 (predict) 은 받은 시선(me, 보낸 입력이 VIEW_LAG 틱 늦게 든다)에 아직 들지 않은 제 돌림을 더한
    // 시선에서 잰다: 잘하는 사람은 넘치지 않고 한 번에 휙 돌려 앉힌다 (제 쪽 예측). 쉬움과 보통은 늦은 시선을 보고 돌려 넘쳤다 고쳐 맞추는 손
    // 그대로 (2026-11-16 5-7 셋째 지시: 늦은 시선만 보면 시야 끝에서 본 상대를 쏘기까지 반응에 10틱이 더 들어, 사람 판 (옆으로 6도쯤) 과
    // 장면 (40도 넘게) 의 틈이 어려움의 반응 금 너비보다 넓었다. 셋 모두에 넣으니 보통 대 보통의 해체 셋째 셈이 89.8% 로 떨어졌다)
    const sent = P.predict ? b.sent?.[VIEW_LAG - 1] : null;
    const viewYaw = sent ? me.yaw + wrap(b.yaw - sent[0]) : me.yaw;
    const viewPitch = sent ? me.pitch + (b.pitch - sent[1]) : me.pitch;
    const ey = wrap(wantYaw - viewYaw);
    const ep = wantPitch - viewPitch;
    if (reacted) {
      b.yaw = wrap(b.yaw + clamp(ey * P.turnShare, P.turnDeg * DEG));
      b.pitch += clamp(ep * P.turnShare, P.turnDeg * DEG);
      // 쏘기 버릇
      const ammoDrop = b.lastAmmo !== null && w.ammo !== null && w.ammo < b.lastAmmo ? b.lastAmmo - w.ammo : 0;
      if (b.burst.left > 0) {
        b.burst.left = Math.max(0, b.burst.left - ammoDrop);
        if (b.burst.left === 0) (b.burst.rest = P.burstRest), (b.eng.k = Math.max(AIM_FIX.min, (b.eng.k ?? 1) * AIM_FIX.share)), (b.eng.off = offset(b, b.eng.k));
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
  // 걷는 간격은 판단이 바란 때만 (공격이 지점으로 갈 때, 5-7 셋째 지시. 수비가 기다리느라 지킬 자리에 늦게 닿았다)
  b.gapOn = !!intent.gap;
  let goal = intent.goal;
  // 닿아야 하는 자리(해체할 폭탄 둘레): 가까운 칸부터, 막히면 다음 칸 (폭탄 둘레의 칸 차례)
  if (intent.ring?.length) {
    if (b.ringFor !== intent.ring) (b.ringFor = intent.ring), (b.ringAt = me.id % Math.min(4, intent.ring.length)); // 가까운 넷 가운데 자리 번호로
    if (b.ringStuck !== b.stuckOnGoal && b.stuckOnGoal > 0) (b.ringStuck = b.stuckOnGoal), (b.ringAt = (b.ringAt + 1) % intent.ring.length);
    // 같은 팀이 서 있는 둘레 칸은 건너뛴다 (5-5: 떨어뜨린 사람이 폭탄 곁에 서 있으면 그 칸 앞에서 '다 왔다' 로 섰다)
    const taken = (c) => pc.seen.some((x) => x.team === me.team && dm.hypot(x.at[0] - c[0], x.at[1] - c[1]) < 0.7);
    for (let k = 0; k < intent.ring.length && taken(intent.ring[b.ringAt]); k++) b.ringAt = (b.ringAt + 1) % intent.ring.length;
    goal = intent.ring[b.ringAt];
  }
  let backing = false;
  // push (설치 뒤 해체하러 가는 수비): 싸우는 동안에도 걸음을 멈추지 않는다 (겨누는 시선과 따로 옆걸음, 뒷걸음으로)
  if ((!fighting || intent.push) && !intent.use && !intent.keepUse) ({ keys, moveYaw, backing } = walkTo(b, pc, goal, intent.arrive ?? MOVE.arrive));
  else if (fighting && !intent.use && !intent.keepUse && !intent.stayPut) {
    // 싸우며 엄폐로 (5-7 셋째 지시)
    const cg = coverStepOf(b, pc, target);
    if (b.cs?.sit) out.crouch = true;
    if (cg) {
      ({ keys, moveYaw, backing } = walkTo(b, pc, cg, 0.25));
    }
  }
  if (!fighting) {
    // 걷는 동안은 가는 쪽을 보고, 지킬 쪽(intent.look)은 다 온 뒤에 본다. 지킬 쪽을 보며 여덟 방향 키로 비스듬히 걸으면 길에서
    // 20도 넘게 벗어나 담에 붙어 끼였다 (2026-11-12, 우물터 문지기 집)
    // 돌아보기 (5-5): 맞으면 화면의 붉은 화살표 쪽을 (걷는 중에도. 키는 시선에 대해 다시 셈하므로 길은 그대로 간다), 서 있을 때 상대의
    // 발소리나 총소리를 들으면 그쪽을 ALERT 틱 동안 본다. 보이는 같은 팀 쪽에서 난 소리는 그 사람 것으로 보고 돌아보지 않는다
    // 설치나 해체를 하려고 E 를 누르는 동안은 돌아보지 않는다 (해체는 폭탄 쪽 45도 안을 보아야 한다. 맞은 쪽으로 돌아서 폭탄 곁에서
    // 해체를 시작하지 못하고 쓰러졌다, 2026-11-12 5-5)
    const alert = intent.use || intent.keepUse ? null : alertOf(b, pc, moveYaw !== null && moveYaw !== undefined);
    // 미리 겨누기 (5-7 셋째 지시): 걷는 동안 가는 쪽 PREAIM.deg 안의 가린 엄폐 자리 가운데 가까운 것 쪽을 본다 (모퉁이를 돌기 전에 조준점을
    // 사람이 설 만한 자리에). 키는 시선에 대해 다시 셈하므로 길은 그대로 간다
    // 판단이 바랄 때만 (설치 전 공격이 지점으로 갈 때. 걷는 봇 모두가 미리 겨누니 설치 뒤 되찾기의 해체 셈이 87% 로 떨어졌다)
    b.preaimSite = intent.preaim ?? null;
    const pre = moveYaw !== null && moveYaw !== undefined && alert === null && intent.preaim && !intent.noPreaim ? preaimOf(b, pc, moveYaw) : null;
    const want = alert !== null ? alert : pre !== null ? pre : moveYaw !== null && moveYaw !== undefined ? moveYaw : intent.look;
    if (want !== null && want !== undefined) b.yaw = wrap(b.yaw + clamp(wrap(want - b.yaw), MOVE.lookDeg * DEG));
    b.pitch += clamp((intent.lookPitch ?? 0) - b.pitch, 3 * DEG);
  }
  if (!backing) keysFor(keys, moveYaw, b.yaw);
  Object.assign(out, keys);
  // 앉아서 지키던 봇 (5-7): 맞았거나, 돌아볼 소리를 들었거나 (alertOf, 보이는 같은 팀 쪽 소리는 뺀다), 막 보던 상대가 사라졌는데 보이는 상대가
  // 없으면 STAND.ticks 동안 일어서서 본다. 일어서서 상대가 보이면 싸우는 동안 서 있는다 (앉으면 다시 가려 보이지 않는다)
  // 일어서는 것은 그쪽이 앉은 눈에서는 가리고 선 눈에서는 보일 때만 (앉아서 이미 보이는 쪽이면 앉은 채 지킨다. 처음에는 까닭이 있으면 늘 일어서,
  // 설치 뒤 폭탄이 보이는 엄폐 자리에 앉은 공격이 수비의 발소리에 일어서서 맞혀 해체 셋째 셈이 86.5% 로 떨어졌다, 2026-11-14 봇 검증)
  if (intent.crouch) {
    const lost = pc.memory.seen.filter((x) => x.team !== me.team && pc.tick - x.tick <= STAND.memory).map((x) => [[x.at[0], x.at[1]]]);
    const toward = (dir, ds) => ds.map((d) => [me.x - dm.sin(dir) * d, me.y + dm.cos(dir) * d]);
    const cues = [...lost];
    if (pc.hurt && pc.hurt.age < ALERT.hurtTicks) cues.push(toward(pc.hurt.dir, STAND.hurtDists));
    if (b.alert && pc.tick <= b.alert.until) cues.push(toward(b.alert.dir, b.alert.dist === "near" ? [3, 6] : b.alert.dist === "mid" ? [8, 14, 20] : STAND.hurtDists));
    const sit = [me.x, me.y, me.z + STAND.crouchEye];
    const up = [me.x, me.y, me.z + MOVE.eye];
    const hidden = (pts) => pts.some((p) => lineBlocked(b.map, sit, [p[0], p[1], me.z + MOVE.chest]) && !lineBlocked(b.map, up, [p[0], p[1], me.z + MOVE.chest]));
    if (!target && cues.some(hidden)) b.standUntil = pc.tick + STAND.ticks;
    else if (target && b.standUntil >= pc.tick) b.standUntil = Math.max(b.standUntil, pc.tick + STAND.keep);
    if (b.standUntil >= pc.tick) out.crouch = false;
  }
  // 싸우며 걸을 때 (push) 는 Shift 로 걷는다: 뛰면 탄이 2.5° 퍼지고 걸으면 0.6° (shared/weapons.js 의 자세 퍼짐, 5-5)
  // 마지막 dashMeters 는 뛰어 들어간다 (폭탄 곁에 서서 E 를 눌러야 해체가 시작된다. 걸어 들어가다 문간에서 쓰러졌다)
  if (fighting && intent.push && moveYaw !== null && !(intent.dashTo && dm.hypot(intent.dashTo[0] - me.x, intent.dashTo[1] - me.y) < MOVE.dashMeters)) out.walk = true;
  // 폭탄 15m 안에서 싸우며 다가갈 때는 앉아서 걷는다 (5-7: 작은 과녁. 겨눌 높이와 앉은 눈을 고치자 지키는 공격이 다가오는 수비를 더 잘 맞혀
  // 해체 셋째 셈이 86.5% 로 떨어졌다. 800라운드 판에서 앉아 걷기 89.5%, 고쳐 맞히기를 더해 91.2%. 마지막 dashMeters 는 그대로 뛴다)
  const toBomb = intent.dashTo ? dm.hypot(intent.dashTo[0] - me.x, intent.dashTo[1] - me.y) : Infinity;
  if (fighting && intent.push && toBomb < MOVE.crouchPush && toBomb >= MOVE.dashMeters) out.crouch = true;
  // E: 서서 (빠르기가 거의 0 일 때) 누르고 있는다. 누르던 설치나 해체가 끊기면 (맞음 등) 규칙대로 E 를 떼었다 다시 누른다 (4-2: 끊긴 뒤에는
  // 떼었다 눌러야 처음부터 센다. 계속 누르고 있어 다시 시작하지 못했다, 2026-11-12 5-5 장면 '해체 중 맞으면 다시')
  const bomb = pc.round?.bomb;
  const mine = bomb?.defusing?.id === me.id || bomb?.planting?.id === me.id;
  if (b.wasMine && !mine && b.usedLast) b.release = 3;
  b.wasMine = mine;
  if (b.release > 0) b.release--;
  else if (intent.keepUse || (intent.use && dm.hypot(me.vx ?? 0, me.vy ?? 0) < 0.3)) out.use = true;
  b.usedLast = out.use;
  out.fire = fire;
  out.yaw = b.yaw;
  out.pitch = Math.max(-1.4, Math.min(1.4, b.pitch));
  b.sent = [[out.yaw, out.pitch], ...(b.sent ?? [])].slice(0, VIEW_LAG);
  return out;
}
