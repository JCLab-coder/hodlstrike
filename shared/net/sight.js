// 벽 너머 정보 막기 (기획서 5-8, docs/봇.md 3.12 의 막기 수치 표). 서버가 사람마다 보내는 snap 의 다른 사람 자리에서, 그 사람이
// 볼 수 없는 상대를 빼는 셈. 서버 방(server/src/room.js)이 snap 마다 받는 사람마다 부른다. 화면은 부르지 않는다 (봇의 지도를 쓴다).
//  - 넓힌 눈: 받는 사람의 눈이 왕복, 흔들림, 이어 그리기 늦춤, 입력 모으기, snap 간격 동안 갈 수 있는 곳 (창 W 틱, 반지름 R = 뛰는
//    빠르기 × W). 지금 눈, 그리고 발 자리와 8 방향 R/4, R/2, 3R/4, R (몸이 곧게 지나가는 것 모두) 마다 선 눈과 점프 꼭대기
//  - 보임: 넓힌 눈 가운데 하나에서 몸 세 점 가운데 하나까지 탄을 막는 상자(봇의 지도 lineBlocked, 서버의 rayBox 와 같은 상자)에 막히지 않음
//    시야각, 거리, 연기, 섬광은 보지 않는다 (마우스는 한 장에 돌고, 연기와 섬광은 화면이 그려서 가린다)
// 수치는 docs/봇.md 3.12 의 표와 같아야 한다 (harness/wallhide.mjs 가 견준다). 하네스의 정답은 이 파일을 부르지 않는다.

import { MOVE, PLAYER, TICK_SECONDS } from "../config.js";
import { lineBlocked, walkable, wallBetween, wallCrosses } from "../bot/map.js";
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
// 자리: 발 자리, 그리고 8 방향마다 R × radii (몸이 발 자리에서 곧게 지나가는 것 모두). 자리마다 선 눈과 점프 꼭대기
export function wideEyes(m, p, eye, radius) {
  const H = SIGHT.heights;
  const eyes = [eye];
  for (const h of H) eyes.push([p.x, p.y, p.z + h]);
  const spots = [{ x: p.x, y: p.y, from: 0, to: eyes.length }];
  if (radius > 0)
    for (const [c, s] of DIRS)
      for (const k of SIGHT.radii) {
        const x = p.x + c * radius * k;
        const y = p.y + s * radius * k;
        if (!walkable(m, [p.x, p.y], [x, y])) continue;
        const from = eyes.length;
        for (const h of H) eyes.push([x, y, p.z + h]);
        spots.push({ x, y, from, to: eyes.length });
      }
  return { eyes, spots, zLo: Math.min(eye[2], p.z + H[0]), zHi: Math.max(eye[2], p.z + H[H.length - 1]) };
}

// 내려다보는 눈 하나 (구경, 같은 팀이 모두 쓰러짐)
export const singleEye = (e) => ({ eyes: [e], spots: [{ x: e[0], y: e[1], from: 0, to: 1 }], zLo: e[2], zHi: e[2] });

// 넓힌 눈 view 에서 발 q, 몸 높이 h 인 사람이 보이는가: 보인 눈의 번호 (못 보면 -1). hint: 지난번 보인 눈의 번호 (먼저 본다).
// 지름길 (판정은 같다): 눈 자리마다 먼저 눈들과 몸 세 점의 높이를 모두 덮는 담(wallBetween)을 보고, 그런 담이 가로막으면 그 자리의 눈은
// 건너뛴다 (그 줄들은 모두 lineBlocked 가 막혔다고 한다). 한 번 찾은 담은 다음 자리에도 상자 하나로 먼저 대어 본다 (wallCrosses)
export function seenEye(m, view, q, h, hint = 0) {
  const P = SIGHT.points;
  const pts = [[q.x, q.y, q.z + (P[1] * h) / 1.8], [q.x, q.y, q.z + (P[2] * h) / 1.8], [q.x, q.y, q.z + (P[0] * h) / 1.8]];
  const { eyes, spots } = view;
  const first = hint > 0 && hint < eyes.length ? hint : 0;
  for (const t of pts) if (!lineBlocked(m, eyes[first], t)) return first;
  const lo = Math.min(q.z + (P[0] * h) / 1.8, view.zLo);
  const hi = Math.max(q.z + (P[2] * h) / 1.8, view.zHi);
  const to = [q.x, q.y];
  const walls = [];
  next: for (const sp of spots) {
    const at = [sp.x, sp.y];
    for (const n of walls) if (wallCrosses(m, n, at, to)) continue next;
    const n = wallBetween(m, at, to, lo, hi);
    if (n >= 0) {
      walls.push(n);
      continue;
    }
    for (let k = sp.from; k < sp.to; k++) {
      if (k === first) continue;
      for (const t of pts) if (!lineBlocked(m, eyes[k], t)) return k;
    }
  }
  return -1;
}
