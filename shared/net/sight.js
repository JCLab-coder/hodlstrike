// 벽 너머 정보 막기 (기획서 5-8, docs/봇.md 3.12 의 막기 수치 표). 서버가 사람마다 보내는 snap 의 다른 사람 자리에서, 그 사람이
// 볼 수 없는 상대를 빼는 셈. 서버 방(server/src/room.js)이 snap 마다 받는 사람마다 부른다. 화면은 부르지 않는다 (봇의 지도를 쓴다).
//  - 넓힌 눈: 받는 사람의 눈이 왕복, 흔들림, 이어 그리기 늦춤, 입력 모으기, snap 간격 동안 갈 수 있는 곳 (창 W 틱, 반지름 R = 뛰는
//    빠르기 × W). 지금 눈, 그리고 발 자리와 8 방향 R/4, R/2, 3R/4, R (몸이 곧게 지나가는 것 모두) 마다 선 눈과 점프 꼭대기
//  - 보임: 넓힌 눈 가운데 하나에서 몸 세 점 가운데 하나까지 탄을 막는 상자(봇의 지도 lineBlocked, 서버의 rayBox 와 같은 상자)에 막히지 않음
//    시야각, 거리, 연기, 섬광은 보지 않는다 (마우스는 한 장에 돌고, 연기와 섬광은 화면이 그려서 가린다)
// 수치는 docs/봇.md 3.12 의 표와 같아야 한다 (harness/wallhide.mjs 가 견준다). 하네스의 정답은 이 파일을 부르지 않는다.

import { MOVE, PLAYER, TICK_SECONDS } from "../config.js";
import { firstClearFrom, walkable, wallBetween, wallCovers, wallCrosses } from "../bot/map.js";
import { INPUT_BUFFER, INTERP_DELAY_TICKS, SNAP_TICKS } from "./protocol.js";
import * as dm from "../sim/dmath.js";

export const SIGHT = {
  rttFloorMs: 100, // 왕복 아래 끝 (서버가 잰 ping 이 없거나 작아도)
  rttCapMs: 400, // 왕복 위 끝
  jitterMs: 60, // 흔들림 몫 (두 방향 30ms 씩)
  extraTicks: INTERP_DELAY_TICKS + INPUT_BUFFER + 2 * SNAP_TICKS, // 이어 그리기 늦춤 4 + 입력 모으기 2 + snap 간격 2 × 2 = 10
  speed: MOVE.runSpeed, // 넓히는 빠르기 (m/s)
  dirs: 8,
  radii: [0.25, 0.5, 0.75, 1], // 방향마다 R 의 몫 (지나가는 것 모두. 표본 사이가 0.42m 라 그보다 넓은 틈으로 보이는 상대를 놓치지 않는다)
  heights: [PLAYER.eyeHeight, PLAYER.eyeHeight + MOVE.jumpHeight], // 선 눈 1.7, 점프 꼭대기 2.7 (발 위)
  points: [0.5, 1.1, 1.6], // 몸 세 점 (선 몸 1.8m 의 발 위, 5-2 와 같다)
};

const TICK_MS = TICK_SECONDS * 1000;
const DIRS = Array.from({ length: SIGHT.dirs }, (_, k) => [dm.cos((k * 2 * Math.PI) / SIGHT.dirs), dm.sin((k * 2 * Math.PI) / SIGHT.dirs)]);

// 창 W 틱 (pingMs: 서버가 잰 그 사람의 왕복, 없으면 null)
export function sightTicks(pingMs) {
  const rtt = Math.min(SIGHT.rttCapMs, Math.max(SIGHT.rttFloorMs, pingMs ?? SIGHT.rttFloorMs));
  return Math.ceil((rtt + SIGHT.jitterMs) / TICK_MS - 1e-9) + SIGHT.extraTicks;
}
export const sightRadius = (pingMs) => (SIGHT.speed * sightTicks(pingMs)) / 60;

// 넓힌 눈. m: 봇의 지도, p: 발 { x, y, z }, eye: 지금 눈, radius: R.
// { eyes: [[x, y, z], ...], spots: [{ x, y, from, to }], zLo, zHi } (spots: 눈을 위에서 본 자리마다 그 눈들의 번호 [from, to), zLo ~ zHi: 눈 높이 범위).
// 자리: 발 자리, 그리고 8 방향마다 R × radii (몸이 발 자리에서 곧게 지나가는 것 모두). 자리마다 선 눈과 점프 꼭대기.
// 지나가는가(walkable)는 미룬다 (2026-11-19, 서울 판에서 넓힌 눈 만들기의 walkable 이 막기 셈의 절반이었다): 방향 자리는 ok 가 null 로
// 들어가고, seenEye 가 그 자리의 눈으로 줄을 그어야 할 때만 spotOk 로 본다 (담에 가려진 자리는 보지 않는다). 판정은 같다
export function wideEyes(m, p, eye, radius) {
  const H = SIGHT.heights;
  const eyes = [eye];
  for (const h of H) eyes.push([p.x, p.y, p.z + h]);
  const spots = [{ x: p.x, y: p.y, at: [p.x, p.y], from: 0, to: eyes.length, ok: true }];
  const lines = [];
  if (radius > 0)
    for (const [c, s] of DIRS) {
      const line = [];
      for (const k of SIGHT.radii) {
        const x = p.x + c * radius * k;
        const y = p.y + s * radius * k;
        const from = eyes.length;
        for (const h of H) eyes.push([x, y, p.z + h]);
        const sp = { x, y, at: [x, y], from, to: eyes.length, ok: null, line, i: line.length };
        line.push(sp);
        spots.push(sp);
      }
      lines.push(line);
    }
  return { eyes, spots, foot: [p.x, p.y], zLo: Math.min(eye[2], p.z + H[0]), zHi: Math.max(eye[2], p.z + H[H.length - 1]) };
}

// 넓힌 눈의 자리 sp 에 몸이 발 자리에서 곧게 지나가는가 (한 번 본 것은 적어 둔다). 같은 방향에서 먼 자리가 지나가면 가까운 자리도
// 지나가고 (같은 줄 위, 상자까지의 거리는 앞부분이 더 멀다), 가까운 자리가 막히면 먼 자리도 막힌다
export function spotOk(m, view, sp) {
  if (sp.ok !== null && sp.ok !== undefined) return sp.ok;
  if (sp.ok === undefined) return true;
  const L = sp.line;
  for (let j = sp.i + 1; j < L.length; j++) if (L[j].ok === true) return (sp.ok = true);
  for (let j = 0; j < sp.i; j++) if (L[j].ok === false) return (sp.ok = false);
  return (sp.ok = walkable(m, view.foot, [sp.x, sp.y]));
}

// 내려다보는 눈 하나 (구경, 같은 팀이 모두 쓰러짐)
export const singleEye = (e) => ({ eyes: [e], spots: [{ x: e[0], y: e[1], at: [e[0], e[1]], from: 0, to: 1 }], zLo: e[2], zHi: e[2] });

// 넓힌 눈 view 에서 발 q, 몸 높이 h 인 사람이 보이는가: 보인 눈의 번호 (못 보면 -1). hint: 지난번 보인 눈의 번호 (먼저 본다).
// 지름길 (판정은 같다): 눈 자리마다 먼저 눈들과 몸 세 점의 높이를 모두 덮는 담(wallBetween)을 보고, 그런 담이 가로막으면 그 자리의 눈은
// 건너뛴다 (그 줄들은 모두 lineBlocked 가 막혔다고 한다). 찾은 담은 다음 자리에도 상자 하나로 먼저 대어 본다 (wallCrosses).
// prior: 이 짝을 지난번에 막은 담 번호 (부른 쪽이 짝마다 들고 있는 배열, 못 보면 이번에 실제로 가로막은 담으로 바꿔 둔다). 담이 가로막고
// 높이를 덮는지는 매번 다시 보므로 판정은 같다 (2026-11-19 서울 판: 시작 자리끼리 먼 짝에서 자리마다 먼 길을 걸어 담을 찾는 것이 막기 셈의
// 대부분이었다)
const WALL_KEEP = 8;
export function seenEye(m, view, q, h, hint = 0, prior = null) {
  const P = SIGHT.points;
  const pts = [[q.x, q.y, q.z + (P[1] * h) / 1.8], [q.x, q.y, q.z + (P[2] * h) / 1.8], [q.x, q.y, q.z + (P[0] * h) / 1.8]];
  const { eyes, spots } = view;
  const first = hint > 0 && hint < eyes.length ? hint : 0;
  const lo = Math.min(q.z + (P[0] * h) / 1.8, view.zLo);
  const hi = Math.max(q.z + (P[2] * h) / 1.8, view.zHi);
  const to = [q.x, q.y];
  const walls = [];
  if (prior) for (const n of prior) if (wallCovers(m, n, lo, hi)) walls.push(n);
  const used = [];
  // 가로막은 담은 앞으로 옮긴다 (옆 자리는 같은 담에 가려지기 쉽다)
  const crossed = (at) => {
    for (let i = 0; i < walls.length; i++) {
      const n = walls[i];
      if (!wallCrosses(m, n, at, to)) continue;
      if (i > 0) (walls[i] = walls[0]), (walls[0] = n);
      if (!used.includes(n)) used.push(n);
      return true;
    }
    return false;
  };
  const find = (at) => {
    const n = wallBetween(m, at, to, lo, hi);
    if (n >= 0) walls.push(n), used.push(n);
    return n >= 0;
  };
  // 지난번 보인 눈: 그 눈 자리에서 담을 먼저 본다 (담이 있으면 세 줄은 모두 막힌다. 먼 상대까지 지도 칸을 끝까지 걷는 lineBlocked 를 아낀다)
  const sp0 = spots.find((sp) => first >= sp.from && first < sp.to);
  const at0 = sp0.at;
  if (!crossed(at0) && !find(at0) && spotOk(m, view, sp0) && firstClearFrom(m, eyes, first, first + 1, pts) >= 0) return first;
  for (const sp of spots) {
    const at = sp.at;
    if (crossed(at)) continue;
    // 지나가는가는 담 찾기 앞에 (짧은 줄이다. 담 찾기는 먼 상대까지 걷는다)
    if (!spotOk(m, view, sp)) continue;
    if (find(at)) continue;
    // 이 자리의 눈들은 위에서 보면 한 점이라 줄들이 같은 통을 지난다: 통 걷기 한 번 (lineBlocked 를 줄마다 부른 것과 같은 답)
    const k = firstClearFrom(m, eyes, sp.from, sp.to, pts, first);
    if (k >= 0) return k;
  }
  // 이번에 실제로 가로막은 담만 남긴다 (쓸모없어진 담을 들고 다니면 자리마다 대어 보는 셈만 는다)
  if (prior) (prior.length = 0), prior.push(...used.slice(0, WALL_KEEP));
  return -1;
}
