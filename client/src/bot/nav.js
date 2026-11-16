// 플레이 프로그램의 길찾기: 평면도(누구나 아는 맵)로 만든 충돌 상자에서, 몸(반지름 PLAYER.radius)이 설 수 있는 칸의 격자를
// 만들고 A* 로 길을 찾아 곧게 펴서 돌려준다. 맵이 바뀌었는데 모르는 상자(시험용 끼임 자리)는 모른다. 목표와 까닭은
// docs/기획서.md '2-1 더함. 클로드 한 판'.

import { PLAYER } from "../config.js";
import { buildColliders, indexBoxes, nearBoxes, pushOutXY } from "../../../shared/sim/collision.js";
import { createTargets, targetColliders } from "../../../shared/sim/targets.js";

export const NAV = { cell: 0.25, margin: 0.02, lineMargin: 0.12, bodyTop: 1.7, stepUnder: 0.35 }; // margin: 몸 둘레 여유. 0.06 이면 폭 0.9m 샛골목 문의 칸 가운데(문 기둥에서 0.325m)가 막혀 문을 못 썼다 (29장)

export function createNav(plan) {
  // 몸에 걸리는 것만 (높은 차양, 문 위는 지나간다). 군인이 서는 자리도 막힌 곳으로 본다: 서 있는 군인은 몸을 막고, 쓰러져도
  // 다시 일어난다 (평면도에 적힌 자리라 누구나 안다. 끼임 찾기에서 찾은 것, docs/하네스.md 29장)
  const boxes = indexBoxes(buildColliders(plan).concat(targetColliders(createTargets(plan))).filter((b) => b.zMin < NAV.bodyTop && b.zMax > NAV.stepUnder));
  const [W, H] = plan.size;
  const nx = Math.round(W / NAV.cell);
  const ny = Math.round(H / NAV.cell);
  const free = new Uint8Array(nx * ny);
  const r = PLAYER.radius + NAV.margin;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * NAV.cell;
      const y = (j + 0.5) * NAV.cell;
      if (x < r || y < r || x > W - r || y > H - r) continue;
      free[j * nx + i] = nearBoxes(boxes, x, y, r).some((b) => pushOutXY(x, y, r, b)) ? 0 : 1;
    }
  return { plan, boxes, nx, ny, free };
}

export const cellOf = (nav, x, y) => [Math.min(nav.nx - 1, Math.max(0, Math.floor(x / NAV.cell))), Math.min(nav.ny - 1, Math.max(0, Math.floor(y / NAV.cell)))];
export const centerOf = (i, j) => [(i + 0.5) * NAV.cell, (j + 0.5) * NAV.cell];
export const isFree = (nav, i, j) => i >= 0 && j >= 0 && i < nav.nx && j < nav.ny && nav.free[j * nav.nx + i] === 1;

// 가장 가까운 설 수 있는 칸 (없으면 null)
export function nearestFree(nav, x, y, maxCells = 12, reachOnly = false) {
  const [ci, cj] = cellOf(nav, x, y);
  const ok = (i, j) => isFree(nav, i, j) && (!reachOnly || !nav.reach || nav.reach[j * nav.nx + i]);
  for (let d = 0; d <= maxCells; d++)
    for (let j = cj - d; j <= cj + d; j++)
      for (let i = ci - d; i <= ci + d; i++) if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) === d && ok(i, j)) return [i, j];
  return null;
}

// 두 점 사이를 곧게 갈 수 있는지: 칸 반 크기마다 그 칸이 설 수 있는 칸이고, 그 자리에 몸(반지름 + 여유)이 상자에 걸리지 않는다.
// 칸만 보면 좁은 문 옆에서 문 기둥 모서리를 깎는 길이 나와 기둥에 몸이 걸렸다 (끼임 찾기에서 찾은 것, docs/하네스.md 29장)
// 곧게 펼 때의 여유는 lineMargin (칸의 margin 보다 크다): 펴 둔 줄이 바깥 모서리를 0.02m 로 스치면, 좌우로 훑어보며 8방향 키로
// 걷는 몸이 모서리 기둥에 3초 걸렸다 (2026-11-16 편 마무리의 실제 시계 한 판, 수비 동쪽 초소 바깥 모서리 58, 90. wander 300판에서도
// 같은 자리가 늘 나왔다). 곧게 못 펴면 칸 길을 그대로 따르므로 좁은 문은 그대로 지난다
export function straight(nav, [ax, ay], [bx, by]) {
  const n = Math.ceil(Math.hypot(bx - ax, by - ay) / (NAV.cell * 0.5));
  const r = PLAYER.radius + NAV.lineMargin;
  for (let k = 1; k <= n; k++) {
    const x = ax + ((bx - ax) * k) / n;
    const y = ay + ((by - ay) * k) / n;
    const [i, j] = cellOf(nav, x, y);
    if (!isFree(nav, i, j) || nearBoxes(nav.boxes, x, y, r).some((b) => pushOutXY(x, y, r, b))) return false;
  }
  return true;
}

// A* (여덟 방향, 모서리를 깎지 않는다). from, to 는 [x, y]. 길이 없으면 null, 있으면 곧게 편 점들 [[x, y], ...]
export function findPath(nav, from, to) {
  const s = nearestFree(nav, ...from);
  const t = nearestFree(nav, ...to);
  if (!s || !t) return null;
  const N = nav.nx * nav.ny;
  const g = new Float64Array(N).fill(Infinity);
  const came = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const key = (i, j) => j * nav.nx + i;
  const h = (i, j) => Math.hypot(i - t[0], j - t[1]);
  // 작은 이진 힙 [f, k]
  const heap = [];
  const push = (f, k) => {
    heap.push([f, k]);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heap[p][0] <= heap[c][0]) break;
      [heap[p], heap[c]] = [heap[c], heap[p]];
      c = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let c = 0;
      for (;;) {
        const l = 2 * c + 1;
        const r = l + 1;
        let m = c;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === c) break;
        [heap[m], heap[c]] = [heap[c], heap[m]];
        c = m;
      }
    }
    return top;
  };
  const sk = key(...s);
  g[sk] = 0;
  push(h(...s), sk);
  const tk = key(...t);
  while (heap.length) {
    const [, k] = pop();
    if (closed[k]) continue;
    closed[k] = 1;
    if (k === tk) break;
    const i = k % nav.nx;
    const j = (k - i) / nav.nx;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di;
        const nj = j + dj;
        if (!isFree(nav, ni, nj)) continue;
        if (di && dj && (!isFree(nav, i + di, j) || !isFree(nav, i, j + dj))) continue;
        const nk = key(ni, nj);
        const ng = g[k] + (di && dj ? Math.SQRT2 : 1);
        if (ng < g[nk]) {
          g[nk] = ng;
          came[nk] = k;
          push(ng + h(ni, nj), nk);
        }
      }
  }
  if (!closed[tk]) return null;
  const cells = [];
  for (let k = tk; k !== -1; k = came[k]) cells.push(centerOf(k % nav.nx, Math.floor(k / nav.nx)));
  cells.reverse();
  cells[cells.length - 1] = to.slice(0, 2);
  // 곧게 펴기: 갈 수 있는 한 멀리 건너뛴다
  const out = [from.slice(0, 2)];
  let a = 0;
  while (a < cells.length - 1) {
    let b = cells.length - 1;
    while (b > a + 1 && !straight(nav, out.at(-1), cells[b])) b--;
    out.push(cells[b]);
    a = b;
  }
  return out;
}

// 설 수 있는 칸 가운데 아무 곳 (rng: 0~1)
export function randomFree(nav, rng) {
  for (let k = 0; k < 1000; k++) {
    const i = Math.floor(rng() * nav.nx);
    const j = Math.floor(rng() * nav.ny);
    if (isFree(nav, i, j)) return centerOf(i, j);
  }
  return null;
}

// from 에서 걸어서 닿는 칸 (닫힌 건물 안은 빠진다). nav.reach 에 적는다
export function markReach(nav, from) {
  const s = nearestFree(nav, ...from);
  nav.reach = new Uint8Array(nav.nx * nav.ny);
  if (!s) return nav;
  const q = [s];
  nav.reach[s[1] * nav.nx + s[0]] = 1;
  while (q.length) {
    const [i, j] = q.pop();
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di;
      const nj = j + dj;
      if (isFree(nav, ni, nj) && !nav.reach[nj * nav.nx + ni]) {
        nav.reach[nj * nav.nx + ni] = 1;
        q.push([ni, nj]);
      }
    }
  }
  return nav;
}

// 닿는 칸 가운데 아무 곳 (rng: 0~1)
export function randomReachable(nav, rng) {
  for (let k = 0; k < 4000; k++) {
    const i = Math.floor(rng() * nav.nx);
    const j = Math.floor(rng() * nav.ny);
    if (nav.reach?.[j * nav.nx + i]) return centerOf(i, j);
  }
  return null;
}
