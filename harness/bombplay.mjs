// 서울 10명 라운드 판의 손 (기획서 4-9, docs/하네스.md 51.9): 모이는 자리, 라운드 대본, 역할, 길 따라 걷기, 겨누기.
// 크롬의 손(harness/seoulbomb.mjs)과 가짜 플레이어 워커(harness/bombbot.mjs)가 함께 쓴다. 화면과 소켓을 모르는 셈이다.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { isOpen } from "./bomblib.mjs";
import { eyeHeight } from "../shared/sim/player.js";
import { buildColliders } from "../shared/sim/collision.js";
import { clearLine } from "../shared/sim/grenade.js";
import { NAV as NAV_CONST, createNav, findPath } from "../client/src/bot/nav.js";

// 하네스 공통 모듈(lib.mjs)은 부르지 않는다: 가짜 플레이어 워커(bombbot.mjs)가 이 파일을 부르는데, lib.mjs 의 뒷정리는 끝날 때 '이 프로세스의
// 임시 폴더를 쓰는 크롬' 을 끈다. 워커도 같은 프로세스라 본 스레드의 크롬 두 창이 꺼졌다 (2026-11-10 서울 판의 끝)
export const PLAN = JSON.parse(readFileSync(fileURLToPath(new URL("../maps/byeotgol.json", import.meta.url)), "utf8"));
export const BOXES = buildColliders(PLAN);
// 길이 담과 기둥에 바짝 붙지 않게 몸 둘레 여유를 넓힌다 (플레이 프로그램은 0.02m. 그대로 두니 꺾인 길에서 달리던 몸이 모서리에 정면으로
// 걸렸다, 2026-11-10 이 맥의 판). 0.1m 면 폭 0.9m 샛골목 문(몸 지름 0.6 + 0.2)도 지난다
NAV_CONST.margin = 0.1;
export const NAV = createNav(PLAN);

// 라운드 대본 (기획서 4-9): 라운드 번호 → [이길 팀, 까닭]. 청랑이 1 ~ 7 라운드 공격, 8 라운드부터 적호가 공격.
// 다섯 조건이 저마다 두 번 이상 ('한 번 넘게'). 2026-11-10 4-10 에서 고침: 처음 대본은 해체와 시간 종료가 한 번씩이라 금에 못 미쳤는데,
// seoulbomb 의 판정 줄이 '1 이상' 으로 재어 통과로 적혔다. 금은 그대로 두고 대본에 8라운드 해체와 9라운드 시간 종료를 더했다.
// 청랑 8 : 3 적호로 11라운드에 판이 끝난다 (15라운드 안)
export const SCRIPT = {
  1: ["wolf", "exploded"],
  2: ["wolf", "defendersDown"],
  3: ["tiger", "defused"],
  4: ["tiger", "timeUp"],
  5: ["tiger", "attackersDown"],
  6: ["wolf", "defendersDown"],
  7: ["wolf", "exploded"],
  8: ["wolf", "defused"],
  9: ["wolf", "timeUp"],
  10: ["wolf", "attackersDown"],
  11: ["wolf", "attackersDown"],
};
export const scriptOf = (round) => SCRIPT[round] ?? ["wolf", "attackersDown"];
// 대본이 스스로 맞는가 (판을 돌리기 전에): 공격팀이 이기는 까닭은 공격팀이, 수비팀이 이기는 까닭은 수비팀이 이기고, 판이 끝나는 라운드까지
// 다섯 조건이 저마다 min 번 이상. 돌려주는 것: { ok, counts, rounds, score }
export function scriptCheck({ halfRounds, winRounds }, min = 2, maxRounds = 15) {
  const score = { wolf: 0, tiger: 0 };
  const counts = { exploded: 0, defendersDown: 0, defused: 0, timeUp: 0, attackersDown: 0 };
  let ok = true;
  let round = 0;
  while (score.wolf < winRounds && score.tiger < winRounds && round < maxRounds) {
    round += 1;
    const [winner, reason] = scriptOf(round);
    const attack = round <= halfRounds ? "wolf" : "tiger";
    const attackWins = reason === "exploded" || reason === "defendersDown";
    if ((winner === attack) !== attackWins) ok = false;
    score[winner] += 1;
    counts[reason] += 1;
  }
  ok = ok && Math.max(score.wolf, score.tiger) === winRounds && Object.values(counts).every((n) => n >= min);
  return { ok, counts, rounds: round, score };
}

// ------------------------------------------------------------ 모이는 자리 (장터 안, 평면도로 고른다)
export const yawTo = (from, to) => Math.atan2(-(to[0] - from[0]), to[1] - from[1]);
export function pickSpots() {
  const [x0, y0, x1, y1] = PLAN.sites.find((s) => s.id === "market").rect;
  const spawnA = PLAN.spawns.find((s) => s.team === "attack").at;
  const spawnD = PLAN.spawns.find((s) => s.team === "defend").at;
  // 두 줄의 모든 짝이 눈(1.7m)에서 0.9m 까지 막힘 없이 (처음에는 1.6 → 1.3 만 보아, 가슴을 겨눈 선이 두 줄 사이의 나무 상자 위 끝에
  // 걸린 판이 있었다. 2026-11-10 이 맥의 판, 그림에서 알았다). 줄 사이 5 ~ 8m, 칸 사이 0.9 ~ 1.2m 에서 찾는다
  const clear = (p, q) => [0.9, 1.1, 1.3].every((h) => clearLine(BOXES, [p[0], p[1], 1.7], [q[0], q[1], h]));
  for (const gap of [7, 6, 8, 5])
    for (const step of [1.1, 1.0, 1.2, 0.9])
      for (let y = y0 + 1.5; y <= y1 - gap - 1.5; y += 0.5)
        for (let x = x0 + 3; x <= x1 - 3; x += 0.5) {
          const XS = [-2, -1, 0, 1, 2].map((k) => k * step);
          const att = XS.map((d) => [x + d, y]);
          const def = XS.map((d) => [x + d, y + gap]);
          const P = [x, y + 2];
          const D = [x, y + 3];
          if (![...att, ...def, P, D].every(([a, b]) => isOpen(PLAN, BOXES, a, b))) continue;
          if (!att.every((p) => def.every((q) => clear(p, q) && clear(q, p)))) continue;
          if (!findPath(NAV, spawnA, att[2]) || !findPath(NAV, spawnD, def[2]) || !findPath(NAV, spawnA, P) || !findPath(NAV, spawnD, D)) continue;
          return { attack: att, defend: def, P, D, gap, step };
        }
  throw new Error("장터에 모일 두 줄을 찾지 못했다");
}
export const SPOTS = pickSpots();
// log(`모이는 줄: 공격 y ${SPOTS.attack[0][1]}, 수비 y ${SPOTS.defend[0][1]}, 설치 자리 ${SPOTS.P.map((v) => v.toFixed(1))}`);

// ------------------------------------------------------------ 라운드 하나의 역할 (가짜와 크롬이 같이 쓴다)
// who: { id, team }, r: 지금 round 소식, players: roster, me 의 자리. 돌려주는 것: { goal, face, use, shoot }
export function roleOf(who, r, players) {
  if (!r || r.phase !== "fight" || r.result) return null;
  const [winner, reason] = scriptOf(r.round);
  const side = who.team === r.attack ? "attack" : "defend";
  const mates = players.filter((p) => p.team === who.team).map((p) => p.id).sort((a, b) => a - b);
  const slot = Math.max(0, mates.indexOf(who.id)) % 5;
  const spot = SPOTS[side][slot];
  const faceRow = side === "attack" ? SPOTS.defend[slot] : SPOTS.attack[slot];
  const base = { goal: spot, face: yawTo(spot, faceRow), use: false, shoot: false };
  const carrier = r.bomb?.carrier === who.id;
  if ((reason === "exploded" || reason === "defused") && side === "attack" && carrier && r.planted == null) return { goal: SPOTS.P, face: 0, use: true, shoot: false, plant: true };
  if (reason === "defused" && side === "defend" && r.planted != null && who.id === mates[0]) return { goal: SPOTS.D, face: yawTo(SPOTS.D, SPOTS.P), use: true, shoot: false, defuse: true };
  if ((reason === "defendersDown" || reason === "attackersDown") && who.team === winner) return { ...base, shoot: true };
  return base;
}

// 대본 없는 판의 역할 (기획서 5-12 서울 공개 판, docs/하네스.md 60장): 봇과 함께 저절로 흐르는 판에서 사람처럼. 자기 쪽 장터 줄로 걷고,
// 보이는 상대는 바로 서서 쏜다 (shootAny). 공격이고 폭탄을 들었으면 설치 자리 P 에서 E. 해체는 하지 않는다 (봇이 한다)
export function freeRole(who, r, players) {
  if (!r || r.phase !== "fight" || r.result) return null;
  const side = who.team === r.attack ? "attack" : "defend";
  const mates = players.filter((p) => p.team === who.team).map((p) => p.id).sort((a, b) => a - b);
  const slot = Math.max(0, mates.indexOf(who.id)) % 5;
  const spot = SPOTS[side][slot];
  const faceRow = side === "attack" ? SPOTS.defend[slot] : SPOTS.attack[slot];
  if (side === "attack" && r.bomb?.carrier === who.id && r.planted == null) return { goal: SPOTS.P, face: 0, use: true, shoot: true, shootAny: true, plant: true };
  return { goal: spot, face: yawTo(spot, faceRow), use: false, shoot: true, shootAny: true };
}

export const near = (a, b2, d) => Math.hypot(a[0] - b2[0], a[1] - b2[1]) <= d;
// 길을 따라 걷는 입력 (yaw, walk, 그리고 걸렸을 때 back, side). 닿았으면 null. now: 초 (가짜는 틱 / 60, 크롬은 실제 시계)
// 길은 목표가 바뀌거나(0.5m 넘게) 걸렸을 때만 다시 찾는다 (길 찾기 한 번이 16ms 라 틱마다 찾으면 본 스레드가 멈춘다)
export function steer(state, pos, goal, now, reach = 0.25) {
  if (near(pos, goal, reach)) return null;
  if (!state.path || !state.pathGoal || !near(state.pathGoal, goal, 0.5)) {
    state.path = findPath(NAV, pos, goal) ?? [goal];
    state.pathGoal = goal;
    state.mark = { pos, t: now };
  }
  // 걸림: 1.5초 동안 0.3m 도 못 갔으면 0.5초 물러나며 옆으로 비킨 뒤 길을 다시 찾는다
  if (state.unstickUntil > now) return { yaw: state.unstickYaw, back: true, side: state.unstickSide, walk: false };
  if (!state.mark || !near(state.mark.pos, pos, 0.3)) state.mark = { pos, t: now };
  else if (now - state.mark.t > 1.5 && !near(pos, goal, 1.0)) {
    state.unstickUntil = now + 0.5;
    state.unstickYaw = state.lastYaw ?? 0;
    state.unstickSide = (state.flip = !state.flip) ? "left" : "right";
    state.path = null;
    state.mark = null;
    state.stucks = (state.stucks ?? 0) + 1;
  }
  if (!state.path) return { yaw: state.lastYaw ?? 0, walk: false };
  while (state.path.length > 1 && near(pos, state.path[0], 0.45)) state.path.shift();
  const next = state.path[0] ?? goal;
  const left = Math.hypot(goal[0] - pos[0], goal[1] - pos[1]);
  state.lastYaw = yawTo(pos, next);
  return { yaw: state.lastYaw, walk: left < (state.walkFrom ?? 1.5) };
}
// 쏠 상대: 살아 있고 눈에서 가슴이 보이는 가장 가까운 상대
export function targetOf(team, players, others, eye) {
  const enemies = others.filter((o) => !o.dead && players.find((p) => p.id === o.id)?.team !== team && players.some((p) => p.id === o.id));
  const seen = enemies.filter((o) => aimHeight(eye, o) != null);
  const pool = seen.length ? seen : [];
  pool.sort((a, c) => Math.hypot(a.x - eye[0], a.y - eye[1]) - Math.hypot(c.x - eye[0], c.y - eye[1]));
  return { target: pool[0] ?? null, any: enemies[0] ?? null };
}
// 겨눌 높이: 가슴 1.1m 부터 위로 1.3, 1.5m 가운데 눈에서 처음으로 막힘 없는 높이 (없으면 null)
export const aimHeight = (eye, o) => [1.1, 1.3, 1.5].find((h) => clearLine(BOXES, eye, [o.x, o.y, o.z + h])) ?? null;
export const aimAt = (eye, o) => {
  const h = aimHeight(eye, o) ?? 1.1;
  return { yaw: yawTo(eye, [o.x, o.y]), pitch: Math.atan2(o.z + h - eye[2], Math.hypot(o.x - eye[0], o.y - eye[1])) };
};

export const moveInput = (neutral, s, yaw) => (s.back ? { ...neutral, back: true, [s.side]: true, jump: true, yaw } : { ...neutral, forward: true, walk: s.walk, yaw });

export function botInput(b, roleFn = roleOf) {
  const g = b.pred.game;
  const p = g.player;
  const neutral = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, use: false, yaw: b.yaw ?? p.yaw, pitch: 0 };
  if (g.health.dead) return neutral;
  const role = roleFn({ id: b.id, team: b.team }, b.r, b.players);
  if (!role) return neutral;
  const pos = [p.x, p.y];
  const moved = b.lastPos ? Math.hypot(pos[0] - b.lastPos[0], pos[1] - b.lastPos[1]) : 1;
  b.lastPos = pos;
  b.stillTicks = moved < 0.002 ? b.stillTicks + 1 : 0;
  const eye = [p.x, p.y, p.z + eyeHeight(p)];
  // 쏘는 사람: 상대가 보이면 서서 쏜다 (0.2초마다 한 발). 25초 안에 안 보이면 상대 쪽으로 걷는다
  // 탄창이 비면 장전 (처음 판은 장전하지 않아 30발 뒤 빈 방아쇠만 당겼다)
  if (g.weapon?.ammo === 0 && g.weapon.reloadEndTick == null) return { ...neutral, reload: true };
  if (role.shoot) {
    const { target, any } = targetOf(b.team, b.players, b.others, eye);
    // 자기 줄에 닿은 뒤에만 서서 쏜다 (25초 안에 못 쏘면 아래에서 쫓아간다). 처음 판은 보이면 바로 서서 쏘아 골목에서 뒤의 같은 팀을
    // 막았고, '10m 안이면' 으로 고친 판은 장터 어귀(수비 줄까지 9m)에서 서서 막아 같은 팀 몸에 탄이 막혔다 (2026-11-10 이 맥의 판들)
    const close = target && (role.shootAny || near(pos, role.goal, 1.0) || b.tick - b.fightAt > 25 * 60);
    if (target && close) {
      const a = aimAt(eye, target);
      b.yaw = a.yaw;
      const fire = b.tick >= b.fireAt;
      if (fire) b.fireAt = b.tick + 12;
      return { ...neutral, yaw: a.yaw, pitch: a.pitch, fire };
    }
    if (any && b.tick - b.fightAt > 25 * 60) {
      const s = steer(b, pos, [any.x, any.y], b.tick / 60);
      if (s) return moveInput(neutral, s, (b.yaw = s.yaw));
    }
  }
  const s = steer(b, pos, role.goal, b.tick / 60);
  // 1m 안인데 막혀 움직이지 못하면 닿은 것으로 본다 (몸끼리 막기)
  if (s && !(near(pos, role.goal, 1.0) && b.stillTicks > 60)) return moveInput(neutral, s, (b.yaw = s.yaw));
  b.yaw = role.face;
  // 설치와 해체: 닿고 몸이 0.5초 멈춘 뒤 E 를 누르고 있는다
  if (role.use && b.stillTicks > 30) return { ...neutral, yaw: role.face, use: true };
  return { ...neutral, yaw: role.face };
}

