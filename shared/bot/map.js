// 봇의 지도 (기획서 5-1, docs/봇.md 2장). 평면도에서 서버가 켜질 때 한 번 만들고 판 동안 바꾸지 않는다.
//  - 걷는 칸: cell 칸마다 칸 가운데에 선 몸(반지름 PLAYER.radius + margin)이 몸에 걸리는 상자에 닿지 않고, 공격 시작에서 이어 닿는 칸
//  - 길 그물: 걷는 칸을 block × block 칸 묶음으로 나눠 묶음 안의 이어진 덩어리마다 마디 하나, 맞닿은 이웃 덩어리 사이에 줄 하나.
//    마디 사이 가장 짧은 길의 '다음 줄' 표를 미리 셈해 두고, 길 찾기는 그 표를 따라간 마디 길에 처음과 끝 묶음 안의 칸 길을
//    잇고, 몸이 곧게 지나가는 만큼 편다 (두 층 길 찾기)
//  - 엄폐 자리: 목마다, 그 목이 드는 지점 안에서 목의 눈 세 점에서 몸 세 점이 모두 가리고, 가린 것이 coverNear 안에 있는 자리.
//    그리고 낮은 엄폐 자리 (5-7 셋째 지시, lows): 낮은 소품 (충돌 윗면 lowTop, 우물) lowNear 안에서 앉은 몸 아래 두 점이 가리는 자리를 목마다 하나,
//    내다보는 자리 (peeks): 선 몸의 다리는 가리고 머리는 목에서 보이는 자리
//  - 설치 자리: 지점마다, 네모 안 siteInset 안쪽의 걷는 칸 가운데 목에서 많이 숨는 자리부터 plantGap 씩 떨어지게
//  - 목: 평면도의 목(chokepoints)과 목 선분이 지나는 걷는 칸
// 숫자 목표와 재는 법은 docs/봇.md 3.1, docs/하네스.md 52.1 (harness/botmap.mjs). 같은 평면도면 늘 같은 지도 (난수 없음).

import { PLAYER } from "../config.js";
import { buildColliders, indexBoxes } from "../sim/collision.js";
import { rayBox } from "../sim/raycast.js";
import * as dm from "../sim/dmath.js";

export const BOTMAP = {
  routeMemory: 20000, // 펴 둔 길을 기억하는 칸 쌍 수 (넘으면 비우고 다시. 하나에 점 몇 개라 수 MB 아래)
  localMax: 12, // 짧은 길의 다시 찾기 (5-7 셋째 지시): 곧은 거리 이 안에서
  localRatio: 1.3, // 길이 곧은 거리의 이만큼 배를 넘으면
  localPad: 3, // 둘레 이만큼 안의 걷는 칸으로 칸 단위 길을 다시 찾는다 (m)
  cell: 0.125, // 칸 (m). 0.25 면 담 모서리 안쪽에 선 몸에서 0.3m 안에 칸 가운데가 없을 수 있다 (안쪽 모서리에서 가장 가까운 칸이 0.38m)
  margin: 0.02, // 몸 둘레 여유 (m). 2-1 의 nav.js 와 같다 (폭 0.9m 문)
  block: 16, // 길 그물 묶음 (칸 수, 2m = 평면도 모듈)
  clearCap: 2.0, // 칸마다 재 두는 빈 거리의 상한 (m). 곧게 펴기가 트인 곳에서 이만큼씩 건너뛴다
  pass: 0.31, // 곧게 펴기에서 줄 위의 몸이 상자에서 떨어져야 하는 거리 (m, 반지름 0.3 + 0.01. 줄과 상자 사이 거리를 바로 셈한다)
  eye: 1.7, // 목의 눈 높이
  body: [0.5, 1.1, 1.6], // 숨었는지 보는 몸의 세 점 높이
  coverNear: 1.0, // 엄폐: 가린 것이 몸에서 이 안 (m)
  coverEvery: 4, // 엄폐와 설치 자리를 고를 칸 간격 (0.5m)
  coverPerChoke: 4, // 목마다 고르는 엄폐 자리
  coverGap: 1.5, // 같은 목의 엄폐 자리끼리 (m)
  coverBand: [4, 14], // 목 가운데에서 이 거리 안의 자리부터 (지키기 좋은 거리, m)
  lowTop: [0.8, 1.0], // 낮은 엄폐물: 소품의 충돌 윗면이 이 사이 (우물 0.9m, 5-7 셋째 지시)
  lowNear: 1.6, // 낮은 엄폐 자리: 그 소품 가운데에서 이 안의 걷는 칸
  lowBody: [0.32, 0.7], // 앉은 몸 (1.15m) 의 아래 두 점 (몸 세 점 0.5, 1.1 을 앉은 높이로)
  peekPerChoke: 3, // 내다보는 자리 (5-7 셋째 지시): 목마다 이만큼, 서로 peekGap 떨어져
  peekGap: 2.5,
  // 사격 자리 (2026-11-17, 감독: 엄폐 19%): 다가오는 눈 (공격 시작 자리에서 그 지점의 설치 자리로 가는 길 가운데 그 목을 지나는 길 위,
  // 목 바깥 shootOut 에서 안쪽 shootIn 까지 shootStep 마다, 눈 높이) 에서 머리 (1.6) 가 보이는 눈 가운데 다리 (0.5) 나 가슴 (1.1) 이 가리는
  // 몫이 shootShare 넘고, 머리가 보이는 눈이 shootSeen 넘는 칸 (shootEvery 칸마다). 목마다 shootPerChoke, 서로 shootGap
  shootOut: 6,
  shootIn: 6,
  shootStep: 1.5,
  shootEvery: 8,
  shootShare: 0.6,
  shootSeen: 0.3,
  shootPerChoke: 6,
  shootGap: 2.5,
  plantPerSite: 4,
  plantGap: 4, // 같은 지점 설치 자리끼리 (m)
  siteInset: 0.5, // 설치 자리는 지점 네모에서 이만큼 안쪽 (설치하며 0.1m 움직여도 네모 안)
  leafSplit: 6, // 끝 칸의 자리를 고를 때 칸을 이만큼씩 나눈다 (0.02m 간격. 담과 소품 사이 띠가 칸보다 얇다)
  bridgeCells: 6, // 다리: 걷는 칸에서 이 칸 수 안 (0.75m. 0.6m 대 틈을 지나는 몸 가운데끼리)
  pull: 2, // 펴기 뒤 꺾인 점을 이웃 둘을 잇는 줄 쪽으로 당기는 차례 수 (고무줄)
};

const SKIN = 1e-3; // shared/sim/player.js 와 같다

// 상자(위에서 본 돌린 네모)까지 수평 거리. 안에 있으면 0 (pushOutXY 와 같은 좌표 옮김)
function boxDist(px, py, box) {
  const c = dm.cos(box.yaw);
  const s = dm.sin(box.yaw);
  const lx = c * (px - box.cx) + s * (py - box.cy);
  const ly = -s * (px - box.cx) + c * (py - box.cy);
  const dx = Math.max(0, Math.abs(lx) - box.hx);
  const dy = Math.max(0, Math.abs(ly) - box.hy);
  return dm.hypot(dx, dy) - (box.round ?? 0);
}

export function buildBotMap(plan) {
  const C = BOTMAP;
  const all = indexBoxes(buildColliders(plan)); // 탄을 막는 것 (엄폐)
  // 서 있는 몸에 걸리는 것: 서버의 몸 규칙(stepPlayer)이 바닥(z 0)에 선 몸을 밀어내는 높이
  const body = indexBoxes(all.filter((b) => b.zMax > SKIN && b.zMin < PLAYER.height - SKIN));
  const [W, H] = plan.size;
  const cell = C.cell;
  const nx = Math.round(W / cell);
  const ny = Math.round(H / cell);
  const N = nx * ny;
  const cx = (i) => (i + 0.5) * cell;

  // 칸 가운데의 빈 거리 (clearCap 까지). 상자마다 둘레 칸만 본다
  const clear = new Float32Array(N).fill(C.clearCap);
  for (const b of body) {
    const reach = dm.hypot(b.hx, b.hy) + C.clearCap;
    const i0 = Math.max(0, Math.floor((b.cx - reach) / cell));
    const i1 = Math.min(nx - 1, Math.floor((b.cx + reach) / cell));
    const j0 = Math.max(0, Math.floor((b.cy - reach) / cell));
    const j1 = Math.min(ny - 1, Math.floor((b.cy + reach) / cell));
    for (let j = j0; j <= j1; j++) {
      const y = cx(j);
      for (let i = i0; i <= i1; i++) {
        const k = j * nx + i;
        const d = boxDist(cx(i), y, b);
        if (d < clear[k]) clear[k] = Math.max(0, d);
      }
    }
  }
  const r = PLAYER.radius + C.margin;
  const free = new Uint8Array(N);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = cx(i);
      const y = cx(j);
      if (x < r || y < r || x > W - r || y > H - r) continue;
      free[j * nx + i] = clear[j * nx + i] >= r ? 1 : 0;
    }

  const m = { plan, cell, nx, ny, W, H, all, body, clear, free, calls: { route: 0, routeHit: 0, line: 0 }, routes: new Map(), reach: new Uint8Array(N), leaf: new Int32Array(N).fill(-1), spots: new Map(), comp: new Int32Array(N).fill(-1), nodes: [], edges: [], bridges: [], plants: [], covers: [], peeks: [], lows: [], shoots: [], shootGrid: {}, chokes: [] };
  m.scratch = makeScratch(N);
  binBoxes(m);

  // 걷는 칸: 공격 시작에서 네 이웃으로 이어 닿는 칸
  const attack = plan.spawns.find((s) => s.team === "attack").at;
  const s0 = nearestCell(m, attack[0], attack[1], free, 40);
  if (s0 !== null) {
    const q = [s0];
    m.reach[s0] = 1;
    while (q.length) {
      const k = q.pop();
      const i = k % nx;
      const j = (k - i) / nx;
      if (i + 1 < nx && free[k + 1] && !m.reach[k + 1]) (m.reach[k + 1] = 1), q.push(k + 1);
      if (i > 0 && free[k - 1] && !m.reach[k - 1]) (m.reach[k - 1] = 1), q.push(k - 1);
      if (j + 1 < ny && free[k + nx] && !m.reach[k + nx]) (m.reach[k + nx] = 1), q.push(k + nx);
      if (j > 0 && free[k - nx] && !m.reach[k - nx]) (m.reach[k - nx] = 1), q.push(k - nx);
    }
  }

  bridge(m);
  addLeaves(m);
  buildGraph(m);
  buildChokes(m);
  buildCovers(m);
  buildPlants(m);
  buildShoots(m);
  return m;
}

// ------------------------------------------------------------ 칸

const cellOf = (m, x, y) => {
  const i = Math.min(m.nx - 1, Math.max(0, Math.floor(x / m.cell)));
  const j = Math.min(m.ny - 1, Math.max(0, Math.floor(y / m.cell)));
  return j * m.nx + i;
};
const centerOf = (m, k) => [((k % m.nx) + 0.5) * m.cell, (Math.floor(k / m.nx) + 0.5) * m.cell];

// (x, y) 에서 가장 가까운 칸 (mask 가 1 인). maxCells 칸 둘레까지. 없으면 null
function nearestCell(m, x, y, mask, maxCells) {
  const k0 = cellOf(m, x, y);
  const ci = k0 % m.nx;
  const cj = (k0 - ci) / m.nx;
  let best = null;
  let bestD = Infinity;
  for (let d = 0; d <= maxCells; d++) {
    // d 둘레를 다 본 뒤, 찾은 것이 다음 둘레보다 가까우면 끝
    for (let j = cj - d; j <= cj + d; j++) {
      if (j < 0 || j >= m.ny) continue;
      const step = j === cj - d || j === cj + d ? 1 : 2 * d;
      for (let i = ci - d; i <= ci + d; i += Math.max(1, step)) {
        if (i < 0 || i >= m.nx) continue;
        const k = j * m.nx + i;
        if (!mask[k]) continue;
        const dd = dm.hypot(cx2(m, i) - x, cx2(m, j) - y);
        if (dd < bestD) (bestD = dd), (best = k);
      }
    }
    if (best !== null && bestD <= d * m.cell) return best;
  }
  return best;
}
const cx2 = (m, i) => (i + 0.5) * m.cell;

/** (x, y) 에 선 몸이 갈 지도의 걷는 칸 (가장 가까운). 없으면 null */
export function locate(m, x, y) {
  return nearestCell(m, x, y, m.reach, 80);
}

// ------------------------------------------------------------ 곧게 지나가는가

// 몸에 걸리는 상자를 0.5m 통마다 모아 둔다 (통에서 BIN_REACH 안의 상자). 줄을 볼 때 목록을 새로 만들지 않으려고
const BIN = 0.5;
const BIN_REACH = 0.4; // 가장 큰 need(0.31) 보다 크다
function binBoxes(m) {
  const bx = Math.ceil(m.W / BIN);
  const by = Math.ceil(m.H / BIN);
  const lists = Array.from({ length: bx * by }, () => []);
  m.body.forEach((b, n) => {
    const reach = dm.hypot(b.hx, b.hy) + BIN_REACH;
    for (let j = Math.max(0, Math.floor((b.cy - reach) / BIN)); j <= Math.min(by - 1, Math.floor((b.cy + reach) / BIN)); j++)
      for (let i = Math.max(0, Math.floor((b.cx - reach) / BIN)); i <= Math.min(bx - 1, Math.floor((b.cx + reach) / BIN)); i++) {
        // 통 네모에서 상자까지 BIN_REACH 안인가 (통 가운데에서 반 대각선만큼 봐 준다)
        if (boxDist((i + 0.5) * BIN, (j + 0.5) * BIN, b) <= BIN_REACH + BIN * Math.SQRT1_2) lists[j * bx + i].push(n);
      }
  });
  m.bins = { bx, by, lists };
  m.fast = m.body.map((b) => ({ cx: b.cx, cy: b.cy, hx: b.hx, hy: b.hy, c: dm.cos(b.yaw), s: dm.sin(b.yaw) }));
  m.boxStamp = new Int32Array(m.body.length);
  m.boxGen = 0;
  // 탄을 막는 상자 (모든 충돌 상자)를 위에서 본 발자국이 걸친 통마다. 엄폐와 설치 자리를 고를 때의 선 보기
  const shot = Array.from({ length: bx * by }, () => []);
  m.all.forEach((b, n) => {
    const reach = dm.hypot(b.hx, b.hy);
    for (let j = Math.max(0, Math.floor((b.cy - reach) / BIN)); j <= Math.min(by - 1, Math.floor((b.cy + reach) / BIN)); j++)
      for (let i = Math.max(0, Math.floor((b.cx - reach) / BIN)); i <= Math.min(bx - 1, Math.floor((b.cx + reach) / BIN)); i++)
        if (boxDist((i + 0.5) * BIN, (j + 0.5) * BIN, b) <= BIN * Math.SQRT1_2) shot[j * bx + i].push(n);
  });
  m.shotBins = shot;
  // 탄을 막는 상자마다 cos, sin 을 미리 (rayBox 가 부를 때마다 셈하는 값과 같다)
  m.shotFast = m.all.map((b) => ({ cx: b.cx, cy: b.cy, hx: b.hx, hy: b.hy, zMin: b.zMin, zMax: b.zMax, c: dm.cos(b.yaw), s: dm.sin(b.yaw) }));
  m.shotStamp = new Int32Array(m.all.length);
  m.shotGen = 0;
}

// (x, y) 에서 몸에 걸리는 상자까지 수평 거리 (BIN_REACH 까지). pushOutXY 와 같은 좌표 옮김이고 cos, sin 은 미리 셈해 두었다
function clearAt(m, x, y) {
  const i = Math.min(m.bins.bx - 1, Math.max(0, Math.floor(x / BIN)));
  const j = Math.min(m.bins.by - 1, Math.max(0, Math.floor(y / BIN)));
  let best = BIN_REACH;
  for (const n of m.bins.lists[j * m.bins.bx + i]) {
    const b = m.fast[n];
    const px = x - b.cx;
    const py = y - b.cy;
    const lx = b.c * px + b.s * py;
    const ly = -b.s * px + b.c * py;
    const dx = Math.abs(lx) - b.hx;
    const dy = Math.abs(ly) - b.hy;
    const d = dx > 0 ? (dy > 0 ? Math.sqrt(dx * dx + dy * dy) : dx) : dy > 0 ? dy : 0;
    if (d < best) best = d;
  }
  return best;
}

// 선분 (ax, ay)-(bx, by) 와 가운데에 놓인 네모 [-hx, hx] × [-hy, hy] 사이의 거리 (겹치면 0).
// 겹치지 않는 볼록한 둘의 가장 가까운 거리는 한쪽의 꼭짓점(선분 끝 둘, 네모 꼭짓점 넷)에서 나온다
function segRectDist(ax, ay, bx, by, hx, hy) {
  // 겹침: 선분을 네모로 자른다 (Liang-Barsky). 길 찾기에서 가장 자주 부르므로 함수와 배열을 만들지 않는다
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  let inside = true;
  for (let e = 0; e < 4 && inside; e++) {
    const p = e === 0 ? -dx : e === 1 ? dx : e === 2 ? -dy : dy;
    const q = e === 0 ? ax + hx : e === 1 ? hx - ax : e === 2 ? ay + hy : hy - ay;
    if (p === 0) {
      if (q < 0) inside = false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) inside = false;
        else if (r > t0) t0 = r;
      } else if (r < t0) inside = false;
      else if (r < t1) t1 = r;
    }
  }
  if (inside) return 0;
  let best = rectDist(ax, ay, hx, hy);
  const d2 = rectDist(bx, by, hx, hy);
  if (d2 < best) best = d2;
  const L = dx * dx + dy * dy;
  for (let e = 0; e < 4; e++) {
    const cx = e & 1 ? -hx : hx;
    const cy = e & 2 ? -hy : hy;
    const t = L > 0 ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / L)) : 0;
    const ex = ax + dx * t - cx;
    const ey = ay + dy * t - cy;
    const d = Math.sqrt(ex * ex + ey * ey);
    if (d < best) best = d;
  }
  return best;
}
function rectDist(x, y, hx, hy) {
  const ex = Math.abs(x) - hx;
  const ey = Math.abs(y) - hy;
  return ex > 0 ? (ey > 0 ? Math.sqrt(ex * ex + ey * ey) : ex) : ey > 0 ? ey : 0;
}

// a 에서 b 까지 줄 위의 몸(반지름 need)이 몸에 걸리는 상자에 닿지 않는가 (줄과 상자 사이 거리 >= need). 줄이 지나는 0.5m 통을
// 차례로 밟아(DDA) 그 통의 상자들만 본다. 통의 목록에는 통에서 BIN_REACH(> need) 안의 상자가 모두 들어 있다
function passes(m, a, b, need = BOTMAP.pass) {
  const gen = ++m.boxGen;
  return walkBins(m, a, b, m.bins.lists, (n) => {
    if (m.boxStamp[n] === gen) return true;
    m.boxStamp[n] = gen;
    const q = m.fast[n];
    const ax = a[0] - q.cx;
    const ay = a[1] - q.cy;
    const ex = b[0] - q.cx;
    const ey = b[1] - q.cy;
    return segRectDist(q.c * ax + q.s * ay, -q.s * ax + q.c * ay, q.c * ex + q.s * ey, -q.s * ex + q.c * ey, q.hx, q.hy) >= need;
  });
}

// a 에서 b 까지 (위에서 본 줄) 지나는 0.5m 통을 차례로 밟아(DDA) 통 목록의 상자 번호마다 ok(n) 을 부른다. 하나라도 거짓이면 거짓
function walkBins(m, a, b, lists, ok) {
  const { bx: BX, by: BY } = m.bins;
  let i = Math.min(BX - 1, Math.max(0, Math.floor(a[0] / BIN)));
  let j = Math.min(BY - 1, Math.max(0, Math.floor(a[1] / BIN)));
  const ti = Math.min(BX - 1, Math.max(0, Math.floor(b[0] / BIN)));
  const tj = Math.min(BY - 1, Math.max(0, Math.floor(b[1] / BIN)));
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const si = dx > 0 ? 1 : -1;
  const sj = dy > 0 ? 1 : -1;
  const ddx = dx !== 0 ? Math.abs(BIN / dx) : Infinity;
  const ddy = dy !== 0 ? Math.abs(BIN / dy) : Infinity;
  let tx = dx !== 0 ? (dx > 0 ? (i + 1) * BIN - a[0] : a[0] - i * BIN) / Math.abs(dx) : Infinity;
  let ty = dy !== 0 ? (dy > 0 ? (j + 1) * BIN - a[1] : a[1] - j * BIN) / Math.abs(dy) : Infinity;
  for (let guard = 0; guard < 10000; guard++) {
    for (const n of lists[j * BX + i]) if (!ok(n)) return false;
    if (i === ti && j === tj) return true;
    if (tx < ty) {
      if (tx > 1) return true;
      i += si;
      tx += ddx;
    } else {
      if (ty > 1) return true;
      j += sj;
      ty += ddy;
    }
    if (i < 0 || j < 0 || i >= BX || j >= BY) return true;
  }
  return true;
}

// mask 를 가로세로 r 칸 넓힌 것 (줄마다, 그다음 칸마다 미끄러지는 창)
function dilate(mask, nx, ny, r) {
  const tmp = new Uint8Array(nx * ny);
  const out = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    let c = 0;
    for (let i = 0; i < Math.min(nx, r); i++) c += mask[j * nx + i];
    for (let i = 0; i < nx; i++) {
      if (i + r < nx) c += mask[j * nx + i + r];
      if (i - r - 1 >= 0) c -= mask[j * nx + i - r - 1];
      tmp[j * nx + i] = c > 0 ? 1 : 0;
    }
  }
  // 세로: 칸마다 창 안의 수를 줄 차례로 (메모리를 앞에서 뒤로 읽는다)
  const col = new Int32Array(nx);
  for (let j = 0; j < Math.min(ny, r); j++) for (let i = 0; i < nx; i++) col[i] += tmp[j * nx + i];
  for (let j = 0; j < ny; j++) {
    const add = j + r < ny ? (j + r) * nx : -1;
    const sub = j - r - 1 >= 0 ? (j - r - 1) * nx : -1;
    for (let i = 0; i < nx; i++) {
      if (add >= 0) col[i] += tmp[add + i];
      if (sub >= 0) col[i] -= tmp[sub + i];
      out[j * nx + i] = col[i] > 0 ? 1 : 0;
    }
  }
  return out;
}

// 칸으로 이어지지 않는 걷는 곳 (몸이 겨우 드는 틈 너머의 구석): 걷는 칸에서 bridgeCells 칸 안의 빈 칸까지 몸 반지름 그대로
// (PLAYER.radius) 곧게 지나가면 다리로 잇고, 그 너머 칸 덩어리를 걷는 칸에 더한다. 더할 것이 없을 때까지.
// 0.62 ~ 0.64m 틈 (찻집의 자루 더미와 담 사이)은 몸 둘레 여유(margin)로 닫히고, 틈이 칸보다 좁아 칸 가운데가 밟지 못한다
function bridge(m) {
  const R = BOTMAP.bridgeCells;
  const need = PLAYER.radius + 1e-6;
  const { nx, ny } = m;
  for (let round = 0; round < 20; round++) {
    let added = 0;
    const near = dilate(m.reach, nx, ny, R);
    for (let k = 0; k < nx * ny; k++) {
      if (!m.free[k] || m.reach[k] || !near[k]) continue;
      const i = k % nx;
      const j = (k - i) / nx;
      // 가까운 걷는 칸부터
      const qs = [];
      for (let dj = -R; dj <= R; dj++)
        for (let di = -R; di <= R; di++) {
          const ni = i + di;
          const nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
          const q = nj * nx + ni;
          if (m.reach[q] && di * di + dj * dj <= R * R) qs.push([di * di + dj * dj, q]);
        }
      if (!qs.length) continue;
      qs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const pa = centerOf(m, k);
      const hit = qs.slice(0, 12).find(([, q]) => passes(m, pa, centerOf(m, q), need));
      if (!hit) continue;
      m.bridges.push([k, hit[1]]);
      const stack = [k];
      m.reach[k] = 1;
      while (stack.length) {
        const c = stack.pop();
        const ci = c % nx;
        const cj = (c - ci) / nx;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ni = ci + di;
          const nj = cj + dj;
          if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
          const nk = nj * nx + ni;
          if (m.free[nk] && !m.reach[nk]) (m.reach[nk] = 1), stack.push(nk);
        }
      }
      added++;
    }
    m.bridgeRounds = round + 1;
    if (!added) break;
  }
}

// 끝 칸: 몸이 겨우 드는 구석(담과 소품 사이 쐐기 끝, 칸 간격보다 얇은 띠)이라 칸 가운데가 걷는 칸이 되지 못한 칸.
// 칸을 9 × 9 로 나눈 점 가운데 상자에 바로 대어 잰 빈 거리가 가장 큰 점에 몸 반지름(PLAYER.radius)이 들고, bridgeCells 안의
// 걷는 칸까지 몸 반지름 그대로 곧게 지나가면, 그 점을 그 칸의 자리(spots)로 걷는 칸에 더한다. leaf 에 이은 걷는 칸을 적는다.
// 끝 칸은 길의 처음이나 끝으로만 쓰고 길 가운데로는 지나지 않는다
function addLeaves(m) {
  const R = BOTMAP.bridgeCells;
  const S = BOTMAP.leafSplit;
  const need = PLAYER.radius + 1e-6;
  const { nx, ny, cell } = m;
  const near = dilate(m.reach, nx, ny, R);
  const add = [];
  for (let k = 0; k < nx * ny; k++) {
    // 칸 안 어느 점의 빈 거리도 가운데보다 반 대각선 넘게 크지 않다
    if (m.reach[k] || !near[k] || m.clear[k] < PLAYER.radius - cell * Math.SQRT1_2) continue;
    const i = k % nx;
    const j = (k - i) / nx;
    let spot = null;
    let best = need;
    for (let b = 0; b < S; b++)
      for (let a = 0; a < S; a++) {
        const x = (i + (a + 0.5) / S) * cell;
        const y = (j + (b + 0.5) / S) * cell;
        if (x < need || y < need || x > m.W - need || y > m.H - need) continue;
        const d = clearAt(m, x, y);
        if (d >= best) (best = d), (spot = [x, y]);
      }
    if (!spot) continue;
    // 가까운 둘레부터: 둘레 d 의 걷는 칸을 가까운 차례로 보고 처음 곧게 이어지는 것
    let hit = -1;
    for (let d = 1; d <= R && hit < 0; d++) {
      const ring = [];
      for (let dj = -d; dj <= d; dj++)
        for (let di = -d; di <= d; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== d || di * di + dj * dj > R * R) continue;
          const ni = i + di;
          const nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
          const q = nj * nx + ni;
          if (m.reach[q] && m.leaf[q] < 0) ring.push([di * di + dj * dj, q]);
        }
      ring.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      for (const [, q] of ring)
        if (passes(m, spot, centerOf(m, q), need)) {
          hit = q;
          break;
        }
    }
    if (hit >= 0) add.push([k, hit, spot]);
  }
  for (const [k, q, spot] of add) {
    m.reach[k] = 1;
    m.leaf[k] = q;
    m.spots.set(k, spot);
  }
}

/** 걷는 칸 k 의 자리: 끝 칸이면 그 칸 안에서 고른 자리, 아니면 칸 가운데 */
export function pointOf(m, k) {
  return m.spots.get(k) ?? centerOf(m, k);
}

// ------------------------------------------------------------ 칸 위 A* (한 덩어리나 두 덩어리 안)

function makeScratch(N) {
  return { g: new Float64Array(N), stamp: new Int32Array(N), came: new Int32Array(N), shut: new Int32Array(N), gen: 0, heap: [] };
}

function heapPush(h, f, k) {
  h.push(f, k);
  let c = h.length / 2 - 1;
  while (c > 0) {
    const p = (c - 1) >> 1;
    if (h[2 * p] <= h[2 * c]) break;
    // 바꾸기는 임시 변수로 (2026-11-20: 배열로 바꾸던 처음 꼴은 바꿀 때마다 배열을 만들었다. 같은 바꾸기라 결과가 같다)
    const f = h[2 * p];
    h[2 * p] = h[2 * c];
    h[2 * c] = f;
    const q = h[2 * p + 1];
    h[2 * p + 1] = h[2 * c + 1];
    h[2 * c + 1] = q;
    c = p;
  }
}
function heapPop(h) {
  const k = h[1];
  const lf = h[h.length - 2];
  const lk = h[h.length - 1];
  h.length -= 2;
  if (h.length) {
    h[0] = lf;
    h[1] = lk;
    let c = 0;
    const n = h.length / 2;
    for (;;) {
      const l = 2 * c + 1;
      const r = l + 1;
      let s = c;
      if (l < n && h[2 * l] < h[2 * s]) s = l;
      if (r < n && h[2 * r] < h[2 * s]) s = r;
      if (s === c) break;
      const f = h[2 * s];
      h[2 * s] = h[2 * c];
      h[2 * c] = f;
      const q = h[2 * s + 1];
      h[2 * s + 1] = h[2 * c + 1];
      h[2 * c + 1] = q;
      c = s;
    }
  }
  return k;
}

// 칸 s 에서 t 까지, comp 가 a 나 b 인 칸만 (여덟 방향, 모서리를 깎지 않는다). 칸 번호 [s, ..., t] 또는 null
function cellPath(m, s, t, a, b = a) {
  const sc = m.scratch;
  const gen = ++sc.gen;
  const h = sc.heap;
  h.length = 0;
  const nx = m.nx;
  const ti = t % nx;
  const tj = (t - ti) / nx;
  const ok = (k) => m.comp[k] === a || m.comp[k] === b;
  const hh = (k) => {
    const di = Math.abs((k % nx) - ti);
    const dj = Math.abs(Math.floor(k / nx) - tj);
    return Math.max(di, dj) + (Math.SQRT2 - 1) * Math.min(di, dj);
  };
  sc.stamp[s] = gen;
  sc.g[s] = 0;
  sc.came[s] = -1;
  heapPush(h, hh(s), s);
  while (h.length) {
    const k = heapPop(h);
    if (sc.shut[k] === gen) continue;
    sc.shut[k] = gen;
    if (k === t) break;
    const i = k % nx;
    const j = (k - i) / nx;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di;
        const nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= nx || nj >= m.ny) continue;
        const nk = nj * nx + ni;
        if (!ok(nk)) continue;
        if (di && dj && (!ok(j * nx + ni) || !ok(nj * nx + i))) continue;
        const ng = sc.g[k] + (di && dj ? Math.SQRT2 : 1);
        if (sc.stamp[nk] !== gen || ng < sc.g[nk]) {
          sc.stamp[nk] = gen;
          sc.g[nk] = ng;
          sc.came[nk] = k;
          heapPush(h, ng + hh(nk), nk);
        }
      }
  }
  if (sc.shut[t] !== gen) return null;
  const out = [];
  for (let k = t; k !== -1; k = sc.came[k]) out.push(k);
  return out.reverse();
}

// 칸 길에서 꺾이는 칸만 남긴다 (처음과 끝은 남긴다)
function turns(m, cells) {
  if (cells.length <= 2) return cells.slice();
  const out = [cells[0]];
  const d = (a, b) => [(b % m.nx) - (a % m.nx), Math.floor(b / m.nx) - Math.floor(a / m.nx)];
  for (let n = 1; n < cells.length - 1; n++) {
    const [ax, ay] = d(cells[n - 1], cells[n]);
    const [bx, by] = d(cells[n], cells[n + 1]);
    if (ax !== bx || ay !== by) out.push(cells[n]);
  }
  out.push(cells.at(-1));
  return out;
}

// ------------------------------------------------------------ 길 그물

function buildGraph(m) {
  const B = BOTMAP.block;
  const bx = Math.ceil(m.nx / B);
  const by = Math.ceil(m.ny / B);
  m.blocks = [bx, by];
  // 묶음마다 이어진 덩어리
  for (let J = 0; J < by; J++)
    for (let I = 0; I < bx; I++) {
      const i0 = I * B;
      const j0 = J * B;
      const i1 = Math.min(m.nx, i0 + B);
      const j1 = Math.min(m.ny, j0 + B);
      for (let j = j0; j < j1; j++)
        for (let i = i0; i < i1; i++) {
          const k = j * m.nx + i;
          if (!m.reach[k] || m.leaf[k] >= 0 || m.comp[k] !== -1) continue;
          const id = m.nodes.length;
          const cells = [k];
          m.comp[k] = id;
          for (let q = 0; q < cells.length; q++) {
            const c = cells[q];
            const ci = c % m.nx;
            const cj = (c - ci) / m.nx;
            for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const ni = ci + di;
              const nj = cj + dj;
              if (ni < i0 || nj < j0 || ni >= i1 || nj >= j1) continue;
              const nk = nj * m.nx + ni;
              if (m.reach[nk] && m.leaf[nk] < 0 && m.comp[nk] === -1) (m.comp[nk] = id), cells.push(nk);
            }
          }
          // 마디 자리: 덩어리 무게 중심에 가장 가까운 칸 (같으면 빈 거리가 큰 칸)
          let sx = 0;
          let sy = 0;
          for (const c of cells) {
            const [x, y] = centerOf(m, c);
            sx += x;
            sy += y;
          }
          sx /= cells.length;
          sy /= cells.length;
          let rep = cells[0];
          let best = Infinity;
          for (const c of cells) {
            const [x, y] = centerOf(m, c);
            const d = dm.hypot(x - sx, y - sy) - m.clear[c] * 0.5;
            if (d < best) (best = d), (rep = c);
          }
          m.nodes.push({ id, cell: rep, at: centerOf(m, rep), size: cells.length, adj: [] });
        }
    }
  // 맞닿은 이웃 덩어리 사이의 줄 (오른쪽과 위쪽 묶음만 보면 모두 한 번씩)
  const pairs = new Set();
  for (let j = 0; j < m.ny; j++)
    for (let i = 0; i < m.nx; i++) {
      const k = j * m.nx + i;
      const a = m.comp[k];
      if (a < 0) continue;
      if (i + 1 < m.nx) {
        const b = m.comp[k + 1];
        if (b >= 0 && b !== a) pairs.add(a < b ? `${a},${b}` : `${b},${a}`);
      }
      if (j + 1 < m.ny) {
        const b = m.comp[k + m.nx];
        if (b >= 0 && b !== a) pairs.add(a < b ? `${a},${b}` : `${b},${a}`);
      }
    }
  // 다리로 이은 덩어리: 마디 a 에서 다리 끝 p 까지, 다리, q 에서 마디 b 까지
  const bridged = [];
  for (const [p, q] of m.bridges) {
    const a = m.comp[p];
    const b = m.comp[q];
    if (a < 0 || b < 0 || a === b) continue;
    const c1 = cellPath(m, m.nodes[a].cell, p, a);
    const c2 = cellPath(m, q, m.nodes[b].cell, b);
    if (c1 && c2) bridged.push([a, b, [...turns(m, c1), ...turns(m, c2)]]);
  }
  for (const [a, b, cells] of bridged) {
    let cost = 0;
    for (let n = 1; n < cells.length; n++) {
      const [x0, y0] = centerOf(m, cells[n - 1]);
      const [x1, y1] = centerOf(m, cells[n]);
      cost += dm.hypot(x1 - x0, y1 - y0);
    }
    const e = { a, b, cost, via: cells.slice(1, -1), bridge: true };
    m.edges.push(e);
    m.nodes[a].adj.push(e);
    m.nodes[b].adj.push(e);
  }
  for (const key of [...pairs].sort((p, q) => {
    const [a1, b1] = p.split(",").map(Number);
    const [a2, b2] = q.split(",").map(Number);
    return a1 - a2 || b1 - b2;
  })) {
    const [a, b] = key.split(",").map(Number);
    const cells = cellPath(m, m.nodes[a].cell, m.nodes[b].cell, a, b);
    if (!cells) continue;
    let cost = 0;
    for (let n = 1; n < cells.length; n++) {
      const [x0, y0] = centerOf(m, cells[n - 1]);
      const [x1, y1] = centerOf(m, cells[n]);
      cost += dm.hypot(x1 - x0, y1 - y0);
    }
    const via = turns(m, cells).slice(1, -1);
    const e = { a, b, cost, via };
    m.edges.push(e);
    m.nodes[a].adj.push(e);
    m.nodes[b].adj.push(e);
  }
  const G = m.nodes.length;
  nextHops(m);
}

// 마디 사이 모든 쌍의 '다음 줄' 표: hop[t * G + n] 은 n 에서 t 로 가는 가장 짧은 길의 첫 줄 번호 (-1 은 닿지 못함).
// 마디 t 마다 t 에서 거꾸로 다익스트라를 한 번. 길 찾기는 표를 따라가기만 한다 (마디 A* 를 판 동안 하지 않는다)
function nextHops(m) {
  const G = m.nodes.length;
  m.edges.forEach((e, n) => (e.n = n));
  // 이웃을 형식 배열로 (CSR)
  const start = new Int32Array(G + 1);
  for (const e of m.edges) start[e.a + 1]++, start[e.b + 1]++;
  for (let n = 0; n < G; n++) start[n + 1] += start[n];
  const fill = start.slice(0, G);
  const to = new Int32Array(start[G]);
  const cost = new Float64Array(start[G]);
  const edge = new Int32Array(start[G]);
  for (const e of m.edges) {
    for (const [x, y] of [[e.a, e.b], [e.b, e.a]]) {
      const p = fill[x]++;
      to[p] = y;
      cost[p] = e.cost;
      edge[p] = e.n;
    }
  }
  const hop = new Int32Array(G * G).fill(-1);
  const dist = new Float64Array(G);
  const hk = new Float64Array(start[G] + G + 1); // 힙 열쇠
  const hv = new Int32Array(start[G] + G + 1); // 힙 값
  for (let t = 0; t < G; t++) {
    dist.fill(Infinity);
    dist[t] = 0;
    let size = 0;
    const push = (k, v) => {
      let c = size++;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (hk[p] <= k) break;
        hk[c] = hk[p];
        hv[c] = hv[p];
        c = p;
      }
      hk[c] = k;
      hv[c] = v;
    };
    push(0, t);
    while (size) {
      const d = hk[0];
      const n = hv[0];
      // 힙의 맨 위를 뺀다
      size--;
      const lk = hk[size];
      const lv = hv[size];
      let c = 0;
      for (;;) {
        let l = 2 * c + 1;
        if (l >= size) break;
        if (l + 1 < size && hk[l + 1] < hk[l]) l++;
        if (hk[l] >= lk) break;
        hk[c] = hk[l];
        hv[c] = hv[l];
        c = l;
      }
      hk[c] = lk;
      hv[c] = lv;
      if (d > dist[n]) continue;
      for (let p = start[n]; p < start[n + 1]; p++) {
        const o = to[p];
        const nd = d + cost[p];
        if (nd < dist[o]) {
          dist[o] = nd;
          hop[t * G + o] = edge[p]; // o 에서 t 로: 이 줄을 타고 n 으로
          push(nd, o);
        }
      }
    }
  }
  m.hop = hop;
}

/**
 * 이 틱에 from 에서 to 까지 길을 찾아도 되는가 (2026-11-16, 서울의 봇 방 틱 일). 서버의 봇 틱 (server/src/bots.js 의 stepBots) 은
 * 틱마다 m.routeLeft 에 방 하나의 새로 셈할 길 수를 두고, 펴 둔 길 기억에 없는 길 (셈하는 길) 은 그 안에서만 찾는다. 기억에 있는 길과
 * routeLeft 가 없는 때 (하네스의 장면 판) 는 늘 된다. 한 틱에 봇 여럿이 한꺼번에 새 길을 찾아 서울 서버에서 봇 판단이 한 틱 23.7ms 였다
 */
export function routeAllowed(m, from, to) {
  if (m.routeLeft == null) return true;
  const s0 = locate(m, from[0], from[1]);
  const t0 = locate(m, to[0], to[1]);
  if (s0 === null || t0 === null || m.routes.has(s0 * m.nx * m.ny + t0)) return true;
  if (m.routeLeft <= 0) return (m.calls.routeDenied = (m.calls.routeDenied ?? 0) + 1), false; // 막힌 수 (재는 칸, 기획서 5-12)
  m.routeLeft -= 1;
  return true;
}

/**
 * from 에서 to 까지의 길 ([x, y] 점들, 처음은 from, 끝은 to). 닿지 못하면 null.
 * from 과 to 는 지도의 걷는 칸 둘레(가장 가까운 걷는 칸)에서 시작하고 끝난다.
 */
export function findRoute(m, from, to) {
  m.calls.route += 1; // 부른 수 (서버의 1초 기록이 틱 일의 나눔에 적는다, 기획서 5-7 둘째 지시. 셈에는 쓰지 않는다)
  const s0 = locate(m, from[0], from[1]);
  const t0 = locate(m, to[0], to[1]);
  if (s0 === null || t0 === null) return null;
  // 펴 둔 길 기억 (2026-11-15 5-7 둘째 지시, 서울의 봇 방 틱 일): 아래 셈은 출발 칸과 도착 칸(s0, t0)에만 달려 있고 from 과 to 는 앞뒤에
  // 붙이기만 한다. 그래서 칸 쌍마다 펴 둔 가운데 점들을 기억해 두면 같은 결과를 셈 없이 낸다 (싸움이 열리는 틱에 봇 아홉이 한꺼번에 길을
  // 찾아 이 맥에서도 한 틱이 3.7ms 였다). 서버가 켜질 때 데우는 방(server/src/bots.js 의 warmBots)이 흔한 길을 채운다
  const key = s0 * m.nx * m.ny + t0;
  const known = m.routes.get(key);
  if (known !== undefined) {
    m.calls.routeHit += 1;
    if (known === null) return null;
    const out = [from.slice(0, 2), ...known, to.slice(0, 2)];
    return out.filter((p, n) => n === 0 || p[0] !== out[n - 1][0] || p[1] !== out[n - 1][1]);
  }
  m.calls.routeNew = (m.calls.routeNew ?? 0) + 1; // 기억에 없어 새로 셈한 수 (재는 칸, 기획서 5-12. 셈에는 쓰지 않는다)
  const mid = routeMid(m, s0, t0);
  if (m.routes.size >= BOTMAP.routeMemory) m.routes.clear();
  m.routes.set(key, mid);
  if (mid === null) return null;
  const out = [from.slice(0, 2), ...mid, to.slice(0, 2)];
  // 같은 점이 겹치면 지운다
  return out.filter((p, n) => n === 0 || p[0] !== out[n - 1][0] || p[1] !== out[n - 1][1]);
}

// 출발 칸 s0 에서 도착 칸 t0 까지 펴 둔 가운데 점들 (findRoute 의 셈). 닿지 못하면 null
function routeMid(m, s0, t0) {
  // 끝 칸은 그 걷는 칸으로 잇는다 (만들 때 몸 반지름 그대로 곧게 지나가는 것을 보았다)
  const s = m.leaf[s0] >= 0 ? m.leaf[s0] : s0;
  const t = m.leaf[t0] >= 0 ? m.leaf[t0] : t0;
  const cs = m.comp[s];
  const ct = m.comp[t];
  let cells;
  if (cs === ct) cells = turns(m, cellPath(m, s, t, cs) ?? [s, t]);
  else {
    const hops = [];
    const G = m.nodes.length;
    for (let n = cs, guard = 0; n !== ct && guard < G; guard++) {
      const en = m.hop[ct * G + n];
      if (en < 0) return null;
      const e = m.edges[en];
      n = e.a === n ? e.b : e.a;
      hops.push([n, e]);
    }
    cells = turns(m, cellPath(m, s, m.nodes[cs].cell, cs) ?? [s]);
    let at = cs;
    for (const [next, e] of hops) {
      const via = e.a === at ? e.via : e.via.slice().reverse();
      cells.push(...via, m.nodes[next].cell);
      at = next;
    }
    cells.push(...turns(m, cellPath(m, m.nodes[ct].cell, t, ct) ?? [t]).slice(1));
  }
  // 처음과 끝: 몸이 선 자리에서 가장 가까운 칸으로 바로 (0.3m 안팎). 펴기는 그 칸들 사이에서
  if (s0 !== s) cells.unshift(s0);
  if (t0 !== t) cells.push(t0);
  const mid = pullPoints(m, cells.map((k) => pointOf(m, k)));
  // 짧은 길의 다시 찾기 (2026-11-15 5-7 셋째 지시, 봇 지도 검사의 길 길이 1.691): 묶음 마디를 따라 펴면 묶음 경계를 따라 돌아가는 일이 있다.
  // 곧은 거리 localMax 안에서 길이 곧은 거리의 localRatio 배를 넘으면, 둘레 localPad 안의 걷는 칸으로 칸 단위 길을 다시 찾아 짧으면 그것으로
  const len = (q) => q.reduce((a, p, n) => (n ? a + dm.hypot(p[0] - q[n - 1][0], p[1] - q[n - 1][1]) : 0), 0);
  const p0 = pointOf(m, s0);
  const p1 = pointOf(m, t0);
  const straight = dm.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  if (straight > 0.5 && straight < BOTMAP.localMax && len(mid) > straight * BOTMAP.localRatio) {
    const local = localCells(m, s0, t0, BOTMAP.localPad);
    if (local) {
      const alt = pullPoints(m, local.map((k) => pointOf(m, k)));
      if (len(alt) < len(mid) - 1e-6) return alt;
    }
  }
  return mid;
}

// 둘레 pad 안의 걷는 칸으로 s 에서 t 까지 칸 단위 A* (여덟 쪽, 대각선은 두 옆 칸이 다 걷는 칸일 때). 못 찾으면 null
function localCells(m, s, t, pad) {
  const nx = m.nx;
  const [si, sj, ti, tj] = [s % nx, Math.floor(s / nx), t % nx, Math.floor(t / nx)];
  const p = Math.ceil(pad / m.cell);
  const i0 = Math.max(0, Math.min(si, ti) - p);
  const i1 = Math.min(nx - 1, Math.max(si, ti) + p);
  const j0 = Math.max(0, Math.min(sj, tj) - p);
  const j1 = Math.min(m.ny - 1, Math.max(sj, tj) + p);
  const ok = (i, j) => i >= i0 && i <= i1 && j >= j0 && j <= j1 && m.reach[j * nx + i];
  const h = (k) => {
    const di = Math.abs((k % nx) - ti);
    const dj = Math.abs(Math.floor(k / nx) - tj);
    return Math.max(di, dj) + (Math.SQRT2 - 1) * Math.min(di, dj);
  };
  // 둘레 상자 안의 칸마다 형식 배열로 (2026-11-20, 기획서 5-9 서울 봇 방 틱: Map 과 Set 이던 처음 꼴이 엇갈려 설 자리 후보 여섯의 길을 펴는 틱에
  // 이 맥에서 9.7ms 였다. 꺼내는 차례, 견줌, 셈은 그대로라 결과가 같다)
  const W = i1 - i0 + 1;
  const loc = (k) => (Math.floor(k / nx) - j0) * W + (k % nx) - i0;
  const size = W * (j1 - j0 + 1);
  const g = new Float64Array(size).fill(Infinity);
  const came = new Int32Array(size);
  const shut = new Uint8Array(size);
  g[loc(s)] = 0;
  const heap = [];
  heapPush(heap, h(s), s);
  while (heap.length) {
    const k = heapPop(heap);
    const lk = loc(k);
    if (shut[lk]) continue;
    if (k === t) {
      const out = [t];
      for (let c = t; c !== s; ) out.push((c = came[loc(c)]));
      return out.reverse();
    }
    shut[lk] = 1;
    const i = k % nx;
    const j = Math.floor(k / nx);
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) {
        if (!di && !dj) continue;
        if (!ok(i + di, j + dj)) continue;
        if (di && dj && !(ok(i + di, j) && ok(i, j + dj))) continue;
        const q = (j + dj) * nx + i + di;
        const lq = loc(q);
        const ng = g[lk] + (di && dj ? Math.SQRT2 : 1);
        if (ng < g[lq]) (g[lq] = ng), (came[lq] = k), heapPush(heap, ng + h(q), q);
      }
  }
  return null;
}

// 칸 점들을 편다: 앞에서부터 곧게 갈 수 있는 가장 먼 점으로 뛰고, 고무줄로 당긴다
function pullPoints(m, pts) {
  // 1) 앞에서부터: 한 점에서 곧게 갈 수 있는 가장 먼 점을 늘려 뛰며 찾고 반 갈라 좁힌다. 이웃한 점은 칸 길이나 다리라 늘 잇는다
  const mid = [pts[0]];
  let a = 0;
  while (a < pts.length - 1) {
    let ok = a + 1;
    let bad = pts.length;
    for (let d = 2; a + d < pts.length; d *= 2) {
      if (passes(m, pts[a], pts[a + d])) ok = a + d;
      else {
        bad = a + d;
        break;
      }
    }
    while (bad - ok > 1) {
      const c = (ok + bad) >> 1;
      if (passes(m, pts[a], pts[c])) ok = c;
      else bad = c;
    }
    mid.push(pts[ok]);
    a = ok;
  }
  // 2) 고무줄: 꺾인 점을 이웃 둘을 잇는 줄 쪽으로, 두 줄이 곧게 지나가는 만큼 당긴다. 곧게 이을 수 있으면 지운다
  for (let round = 0; round < BOTMAP.pull; round++) {
    let moved = false;
    for (let n = 1; n < mid.length - 1; n++) {
      const A = mid[n - 1];
      const P = mid[n];
      const B = mid[n + 1];
      if (passes(m, A, B)) {
        mid.splice(n, 1);
        n--;
        moved = true;
        continue;
      }
      const vx = B[0] - A[0];
      const vy = B[1] - A[1];
      const t = Math.max(0, Math.min(1, ((P[0] - A[0]) * vx + (P[1] - A[1]) * vy) / (vx * vx + vy * vy)));
      const Q = [A[0] + vx * t, A[1] + vy * t];
      let lo = 0;
      let hi = 1;
      for (let s = 0; s < 4; s++) {
        const l = (lo + hi) / 2;
        const R = [P[0] + (Q[0] - P[0]) * l, P[1] + (Q[1] - P[1]) * l];
        if (passes(m, A, R) && passes(m, R, B)) lo = l;
        else hi = l;
      }
      if (lo > 0) {
        mid[n] = [P[0] + (Q[0] - P[0]) * lo, P[1] + (Q[1] - P[1]) * lo];
        moved = true;
      }
    }
    if (!moved) break;
  }
  return mid;
}

// ------------------------------------------------------------ 목, 엄폐, 설치

function segDist(px, py, a, b) {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / (vx * vx + vy * vy)));
  return dm.hypot(px - a[0] - vx * t, py - a[1] - vy * t);
}

function buildChokes(m) {
  for (const c of m.plan.chokepoints ?? []) {
    const cells = [];
    const x0 = Math.min(c.from[0], c.to[0]) - 1;
    const x1 = Math.max(c.from[0], c.to[0]) + 1;
    const y0 = Math.min(c.from[1], c.to[1]) - 1;
    const y1 = Math.max(c.from[1], c.to[1]) + 1;
    for (let j = Math.max(0, Math.floor(y0 / m.cell)); j <= Math.min(m.ny - 1, Math.floor(y1 / m.cell)); j++)
      for (let i = Math.max(0, Math.floor(x0 / m.cell)); i <= Math.min(m.nx - 1, Math.floor(x1 / m.cell)); i++) {
        const k = j * m.nx + i;
        if (m.reach[k] && segDist(cx2(m, i), cx2(m, j), c.from, c.to) <= m.cell * 0.75) cells.push([i, j]);
      }
    m.chokes.push({ id: c.id, name: c.name, site: c.site, lane: c.lane ?? null, from: c.from, to: c.to, mid: [(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2], cells });
  }
}

// a 에서 b 까지 탄을 막는 상자가 있는가 (서버의 탄 판정과 같은 상자, 같은 rayBox 셈. 상자는 줄이 지나는 통에서 고른다)
function blocked(m, a, b) {
  return firstHit(m, a, b) < dm.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) - 1e-6;
}
// a 에서 b 쪽으로 가장 가까운 막는 것까지 거리 (없으면 Infinity)
function firstHit(m, a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = dm.hypot(...d);
  const dir = d.map((v) => v / len);
  const gen = ++m.shotGen;
  let best = Infinity;
  walkBins(m, a, b, m.shotBins, (n) => {
    if (m.shotStamp[n] === gen) return true;
    m.shotStamp[n] = gen;
    const r = rayBox(a, dir, m.all[n], len);
    if (r && r.dist < best) best = r.dist;
    return true;
  });
  return best;
}
const eyesOf = (c) => [0.25, 0.5, 0.75].map((t) => [c.from[0] + (c.to[0] - c.from[0]) * t, c.from[1] + (c.to[1] - c.from[1]) * t, BOTMAP.eye]);
const hiddenFrom = (m, c, x, y) => eyesOf(c).every((e) => BOTMAP.body.every((z) => blocked(m, e, [x, y, z])));

// 지점 네모 안 (안쪽 inset) 의 걷는 칸을 coverEvery 칸마다
function siteCells(m, site, inset) {
  const [x0, y0, x1, y1] = site.rect;
  const out = [];
  const E = BOTMAP.coverEvery;
  for (let j = Math.ceil((y0 + inset) / m.cell); (j + 0.5) * m.cell < y1 - inset; j += E)
    for (let i = Math.ceil((x0 + inset) / m.cell); (i + 0.5) * m.cell < x1 - inset; i += E) {
      const k = j * m.nx + i;
      if (m.reach[k] && m.leaf[k] < 0 && (i + 0.5) * m.cell > x0 + inset && (j + 0.5) * m.cell > y0 + inset) out.push(k);
    }
  return out;
}

function spread(cands, count, gap) {
  const out = [];
  for (const c of cands) {
    if (out.length >= count) break;
    if (out.every((o) => dm.hypot(o.at[0] - c.at[0], o.at[1] - c.at[1]) >= gap)) out.push(c);
  }
  return out;
}

function buildCovers(m) {
  const C = BOTMAP;
  for (const c of m.chokes) {
    const site = m.plan.sites.find((s) => s.id === c.site);
    if (!site) continue;
    const cands = [];
    for (const k of siteCells(m, site, 0)) {
      const [x, y] = centerOf(m, k);
      if (!hiddenFrom(m, c, x, y)) continue;
      // 가린 것이 몸 가까이 (몸에서 목 가운데 쪽으로 쏜 줄이 coverNear 안에서 막힌다)
      const near = firstHit(m, [x, y, 1.1], [c.mid[0], c.mid[1], C.eye]);
      if (near > C.coverNear) continue;
      const d = dm.hypot(x - c.mid[0], y - c.mid[1]);
      const off = d < C.coverBand[0] ? C.coverBand[0] - d : d > C.coverBand[1] ? d - C.coverBand[1] : 0;
      cands.push({ at: [x, y], score: off * 10 + near, k });
    }
    cands.sort((a, b) => a.score - b.score || a.k - b.k);
    const picked = spread(cands, C.coverPerChoke, C.coverGap);
    // 내다보는 자리 (5-7 셋째 지시): 서 있으면 목의 눈 세 점에서 다리 (0.5) 는 가까운 낮은 것 (상자, 우물, 자루, 창턱) 에 가리고
    // 머리 (1.6) 는 둘 넘는 눈에서 보이는 자리. 사람이 낮은 것 뒤에 서서 몸 위만 내놓고 목을 지키는 자리다
    const peekC = [];
    for (const k of siteCells(m, site, 0)) {
      const [x, y] = centerOf(m, k);
      const eyes = eyesOf(c);
      if (!eyes.every((e) => blocked(m, e, [x, y, 0.5]))) continue;
      if (eyes.filter((e) => !blocked(m, e, [x, y, 1.6])).length < 2) continue;
      const near = firstHit(m, [x, y, 0.5], [c.mid[0], c.mid[1], 0.5]);
      if (near > C.coverNear) continue;
      const d = dm.hypot(x - c.mid[0], y - c.mid[1]);
      const off = d < C.coverBand[0] ? C.coverBand[0] - d : d > C.coverBand[1] ? d - C.coverBand[1] : 0;
      peekC.push({ at: [x, y], score: off * 10 + near, k });
    }
    peekC.sort((a, b) => a.score - b.score || a.k - b.k);
    for (const v of spread(peekC, C.peekPerChoke, C.peekGap)) m.peeks.push({ choke: c.id, site: c.site, at: v.at, peek: true });
    for (const v of picked) m.covers.push({ choke: c.id, site: c.site, at: v.at });
    // 낮은 엄폐 자리 (5-7 셋째 지시): 그 지점 안 낮은 소품 둘레에서 목의 눈 세 점에서 앉은 몸 아래 두 점이 모두 가리고 가린 것이 몸 가까이인
    // 자리 하나 (목 가운데에 가까운 것부터, 다른 엄폐 자리와 coverGap 떨어져)
    const lows = (m.plan.props ?? []).filter((q) => {
      const spec = m.plan.collision?.props?.[q.kind];
      const top = spec?.boxes?.length ? Math.max(...spec.boxes.map((b) => b[5])) : 0;
      return top >= C.lowTop[0] && top <= C.lowTop[1] && q.at[0] > site.rect[0] && q.at[1] > site.rect[1] && q.at[0] < site.rect[2] && q.at[1] < site.rect[3];
    });
    if (lows.length) {
      const low = [];
      for (const k of siteCells(m, site, 0)) {
        const [x, y] = centerOf(m, k);
        if (!lows.some((q) => dm.hypot(q.at[0] - x, q.at[1] - y) <= C.lowNear)) continue;
        if (!eyesOf(c).every((e) => C.lowBody.every((z) => blocked(m, e, [x, y, z])))) continue;
        const near = firstHit(m, [x, y, 0.5], [c.mid[0], c.mid[1], C.eye]);
        if (near > C.coverNear) continue;
        if (picked.some((v) => dm.hypot(v.at[0] - x, v.at[1] - y) < C.coverGap)) continue;
        low.push({ at: [x, y], score: dm.hypot(x - c.mid[0], y - c.mid[1]) + near, k });
      }
      low.sort((a, b) => a.score - b.score || a.k - b.k);
      if (low.length) m.lows.push({ choke: c.id, site: c.site, at: low[0].at, low: true });
    }
  }
}

// 사격 자리 (위 BOTMAP 의 shoot*): 사람이 목을 지킬 때 서는 자리는 목에서만이 아니라 다가오는 길 어디에서 상대가 보여도 몸 아래가 가린다.
// 처음의 자리 셋 (내다보기, 낮은 엄폐, 엄폐) 은 목 선분의 눈 세 점으로만 골라, 싸움이 난 때 상대 눈에서 몸 세 점이 다 트인 표본이 81% 였다
// (2026-11-17 진단: 트인 표본의 69% 가 지킬 자리에 서 있었고 그 자리가 그 상대에게서 가려 주지 않았다)
function approachEyes(m, c) {
  const C = BOTMAP;
  const eyes = new Map();
  // 길 r 위에서 처음부터 잰 길이 a ~ b 를 shootStep 마다
  const sample = (r, a, b) => {
    const along = [0];
    for (let i = 1; i < r.length; i++) along.push(along[i - 1] + dm.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]));
    for (let s = Math.max(0, a); s <= Math.min(b, along.at(-1)); s += C.shootStep) {
      let j = 1;
      while (j < along.length - 1 && along[j] < s) j++;
      const t = (s - along[j - 1]) / Math.max(1e-6, along[j] - along[j - 1]);
      const x = r[j - 1][0] + (r[j][0] - r[j - 1][0]) * t;
      const y = r[j - 1][1] + (r[j][1] - r[j - 1][1]) * t;
      eyes.set(`${Math.round(x)},${Math.round(y)}`, [x, y, C.eye]);
    }
    return along.at(-1);
  };
  // 공격은 고른 목을 넘는다 (5-4 의 모이는 자리): 시작 자리 → 목 가운데의 끝 shootOut, 목 가운데 → 설치 자리의 처음 shootIn
  for (const sp of (m.plan.spawns ?? []).filter((q) => q.team === "attack")) {
    const r = findRoute(m, sp.at, c.mid);
    if (!r) continue;
    let len = 0;
    for (let i = 1; i < r.length; i++) len += dm.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
    sample(r, len - C.shootOut, len);
  }
  for (const p of m.plants.filter((q) => q.site === c.site)) {
    const r = findRoute(m, c.mid, p.at);
    if (r) sample(r, 0, C.shootIn);
  }
  return [...eyes.values()];
}

function buildShoots(m) {
  const C = BOTMAP;
  for (const c of m.chokes) {
    const site = m.plan.sites.find((q) => q.id === c.site);
    if (!site) continue;
    const eyes = approachEyes(m, c);
    if (!eyes.length) continue;
    const [x0, y0, x1, y1] = site.rect;
    const cands = [];
    for (let j = Math.ceil(y0 / m.cell); (j + 0.5) * m.cell < y1; j += C.shootEvery)
      for (let i = Math.ceil(x0 / m.cell); (i + 0.5) * m.cell < x1; i += C.shootEvery) {
        const k = j * m.nx + i;
        if (!m.reach[k] || m.leaf[k] >= 0) continue;
        const [x, y] = centerOf(m, k);
        let seen = 0;
        let hid = 0;
        for (const e of eyes) {
          if (blocked(m, e, [x, y, 1.6])) continue;
          seen++;
          if (blocked(m, e, [x, y, 0.5]) || blocked(m, e, [x, y, 1.1])) hid++;
        }
        // 칸마다의 셈은 남겨 둔다 (판단이 엇갈려 설 자리를 찾을 때 쓴다, mind.js 의 newRound)
        if (seen >= eyes.length * 0.2) (m.shootGrid[c.id] ??= []).push({ at: [x, y], share: +(hid / seen).toFixed(3), seen: +(seen / eyes.length).toFixed(3) });
        if (seen < eyes.length * C.shootSeen || hid < seen * C.shootShare) continue;
        cands.push({ at: [x, y], score: hid / seen, seen: seen / eyes.length, k });
      }
    cands.sort((a, b) => b.score - a.score || b.seen - a.seen || a.k - b.k);
    if (m.shootDiag) m.shootDiag.push({ choke: c.id, eyes: eyes.length, cands: cands.length });
    // 같은 지점의 다른 목에서 이미 고른 사격 자리와도 shootGap 떨어져 (처음에는 목마다만 떨어뜨려 장터 두 목의 자리가 2.2m 사이로 붙어,
    // 두 수비가 나란히 같은 쪽을 보아 엇갈려 쏘기가 58% 로 떨어졌다)
    const taken = m.shoots.filter((q) => q.site === c.site).map((q) => ({ at: q.at }));
    const free = cands.filter((v) => taken.every((q) => dm.hypot(q.at[0] - v.at[0], q.at[1] - v.at[1]) >= C.shootGap));
    for (const v of spread(free, C.shootPerChoke, C.shootGap)) m.shoots.push({ choke: c.id, site: c.site, at: v.at, peek: true, shoot: true, share: +v.score.toFixed(3), seen: +v.seen.toFixed(3) });
  }
}

function buildPlants(m) {
  const C = BOTMAP;
  for (const site of m.plan.sites ?? []) {
    const chokes = m.chokes.filter((c) => c.site === site.id);
    const mid = [(site.rect[0] + site.rect[2]) / 2, (site.rect[1] + site.rect[3]) / 2];
    const cands = siteCells(m, site, C.siteInset).map((k) => {
      const [x, y] = centerOf(m, k);
      const hidden = chokes.filter((c) => hiddenFrom(m, c, x, y)).length;
      return { at: [x, y], score: -hidden * 100 + dm.hypot(x - mid[0], y - mid[1]), k };
    });
    cands.sort((a, b) => a.score - b.score || a.k - b.k);
    for (const p of spread(cands, C.plantPerSite, C.plantGap)) m.plants.push({ site: site.id, at: p.at });
  }
}

// 반직선이 상자에 처음 닿는 거리 (shared/sim/raycast.js 의 rayBox 와 같은 식, cos 와 sin 만 미리 셈한 것). 안 닿거나 상자 안에서
// 시작하면 null (rayBox 와 같다)
function slab(q, o, d, maxDist) {
  const ox = o[0] - q.cx;
  const oy = o[1] - q.cy;
  const l0 = q.c * ox + q.s * oy;
  const l1 = -q.s * ox + q.c * oy;
  const l2 = o[2] - (q.zMin + q.zMax) / 2;
  const d0 = q.c * d[0] + q.s * d[1];
  const d1 = -q.s * d[0] + q.c * d[1];
  const d2 = d[2];
  const h2 = (q.zMax - q.zMin) / 2;
  let tMin = 0;
  let tMax = maxDist;
  let axis = -1;
  for (let i = 0; i < 3; i++) {
    const lo = i === 0 ? l0 : i === 1 ? l1 : l2;
    const ld = i === 0 ? d0 : i === 1 ? d1 : d2;
    const half = i === 0 ? q.hx : i === 1 ? q.hy : h2;
    if (Math.abs(ld) < 1e-12) {
      if (lo < -half || lo > half) return null;
      continue;
    }
    let t1 = (-half - lo) / ld;
    let t2 = (half - lo) / ld;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tMin) (tMin = t1), (axis = i);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  return axis < 0 ? null : tMin;
}

/** a 에서 b 까지 (3D) 탄을 막는 상자가 있는가 (서버의 탄 판정과 같은 상자, rayBox 와 같은 셈. 봇의 눈, 기획서 5-2).
 *  처음 막는 상자에서 멈추고, 줄의 높이 밖에 있는 상자는 셈하지 않는다 */
export function lineBlocked(m, a, b) {
  m.calls.line += 1;
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = dm.hypot(d[0], d[1], d[2]);
  const dir = [d[0] / len, d[1] / len, d[2] / len];
  const zlo = Math.min(a[2], b[2]);
  const zhi = Math.max(a[2], b[2]);
  const gen = ++m.shotGen;
  return !walkBins(m, a, b, m.shotBins, (n) => {
    if (m.shotStamp[n] === gen) return true;
    m.shotStamp[n] = gen;
    const q = m.shotFast[n];
    if (q.zMax < zlo || q.zMin > zhi) return true;
    const t = slab(q, a, dir, len);
    return !(t !== null && t < len - 1e-6);
  });
}

/** 위에서 보면 같은 줄인 여러 3D 줄 (froms[from ~ to) 의 x, y 가 모두 같고 tos 의 x, y 가 모두 같다): froms[k] → tos[j] 를 k, j 차례로 보아
 *  lineBlocked 가 막히지 않았다고 할 첫 줄의 k (없으면 -1). skip 번째 from 은 건너뛴다. 통 걷기를 한 번만 하고 (위에서 본 줄이 같으니
 *  lineBlocked 가 줄마다 보는 상자가 같다) 상자마다 lineBlocked 와 같은 셈을 한다 (벽 너머 정보 막기, 기획서 5-8) */
const RAY_MAX = 32;
const rayA = new Array(RAY_MAX);
const rayDir = Array.from({ length: RAY_MAX }, () => [0, 0, 0]);
const rayLen = new Float64Array(RAY_MAX);
const rayLo = new Float64Array(RAY_MAX);
const rayHi = new Float64Array(RAY_MAX);
const rayK = new Int32Array(RAY_MAX);
const rayOpen = new Uint8Array(RAY_MAX);
export function firstClearFrom(m, froms, from, to, tos, skip = -1) {
  let n = 0;
  for (let k = from; k < to; k++) {
    if (k === skip) continue;
    const a = froms[k];
    for (const b of tos) {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const len = dm.hypot(dx, dy, dz);
      const d = rayDir[n];
      d[0] = dx / len;
      d[1] = dy / len;
      d[2] = dz / len;
      rayA[n] = a;
      rayLen[n] = len;
      rayLo[n] = Math.min(a[2], b[2]);
      rayHi[n] = Math.max(a[2], b[2]);
      rayK[n] = k;
      rayOpen[n] = 1;
      n += 1;
    }
  }
  if (!n) return -1;
  let open = n;
  const gen = ++m.shotGen;
  // 통을 차례로 걸으며 새 상자마다 아직 열린 줄에 대어 본다. 줄이 모두 막히면 멈춘다 (lineBlocked 가 처음 막힌 곳에서 멈추듯)
  walkBins(m, froms[from], tos[0], m.shotBins, (c) => {
    if (m.shotStamp[c] === gen) return true;
    m.shotStamp[c] = gen;
    const q = m.shotFast[c];
    for (let r = 0; r < n; r++) {
      if (!rayOpen[r] || q.zMax < rayLo[r] || q.zMin > rayHi[r]) continue;
      const t = slab(q, rayA[r], rayDir[r], rayLen[r]);
      if (t !== null && t < rayLen[r] - 1e-6) (rayOpen[r] = 0), (open -= 1);
    }
    return open > 0;
  });
  for (let r = 0; r < n; r++) if (rayOpen[r]) return rayK[r];
  return -1;
}

// 탄 막는 상자 n 의 발자국을 (위에서 본) 선분 a-b 가 가로지르는가. 끝이 발자국 안이면 거짓 (rayBox 는 상자 안에서 시작한 줄을 막지 않는다).
// 발자국을 0.1mm 줄여 모서리를 스치는 줄은 가로지르지 않은 것으로 본다
const WALL_E = 1e-4;
function crossesFoot(q, a, b) {
  const ax = a[0] - q.cx;
  const ay = a[1] - q.cy;
  const ex = b[0] - q.cx;
  const ey = b[1] - q.cy;
  const lax = q.c * ax + q.s * ay;
  const lay = -q.s * ax + q.c * ay;
  const lex = q.c * ex + q.s * ey;
  const ley = -q.s * ex + q.c * ey;
  if ((Math.abs(lax) <= q.hx + WALL_E && Math.abs(lay) <= q.hy + WALL_E) || (Math.abs(lex) <= q.hx + WALL_E && Math.abs(ley) <= q.hy + WALL_E)) return false;
  // 두 끝이 같은 변 바깥이면 가로지르지 않는다 (빠른 거름). 아니면 선분을 네모로 자른다 (segRectDist 가 0 인가와 같은 셈, 거리는 셈하지 않는다)
  const hx = q.hx - WALL_E;
  const hy = q.hy - WALL_E;
  if ((lax > hx && lex > hx) || (lax < -hx && lex < -hx) || (lay > hy && ley > hy) || (lay < -hy && ley < -hy)) return false;
  return segClips(lax, lay, lex, ley, hx, hy);
}

// 선분 a-b 가 가운데 0, 반너비 hx, hy 인 네모와 겹치는가 (segRectDist 의 첫 셈, Liang-Barsky)
function segClips(ax, ay, bx, by, hx, hy) {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  for (let e = 0; e < 4; e++) {
    const p = e === 0 ? -dx : e === 1 ? dx : e === 2 ? -dy : dy;
    const q = e === 0 ? ax + hx : e === 1 ? hx - ax : e === 2 ? ay + hy : hy - ay;
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return true;
}

/** a 에서 b 까지 (위에서 본 줄) 높이 zLo ~ zHi 를 모두 덮는 탄 막는 상자를 가로지르면 그 상자 번호, 없으면 -1. 있으면 끝이 a, b 위에 있고
 *  높이가 그 사이인 어느 3D 줄도 lineBlocked 가 막혔다고 한다 (벽 너머 정보 막기의 지름길, 기획서 5-8) */
export function wallBetween(m, a, b, zLo, zHi) {
  const gen = ++m.shotGen;
  let hit = -1;
  walkBins(m, a, b, m.shotBins, (n) => {
    if (m.shotStamp[n] === gen) return true;
    m.shotStamp[n] = gen;
    const q = m.shotFast[n];
    if (q.zMin > zLo || q.zMax < zHi || !crossesFoot(q, a, b)) return true;
    hit = n;
    return false;
  });
  return hit;
}

/** wallBetween 이 돌려준 상자 n 이 다른 선분 a-b 도 가로지르는가 (높이는 이미 덮는다고 본 것) */
export const wallCrosses = (m, n, a, b) => crossesFoot(m.shotFast[n], a, b);

/** 상자 n 이 높이 zLo ~ zHi 를 모두 덮는가 (wallBetween 의 높이 셈과 같다) */
export const wallCovers = (m, n, zLo, zHi) => !(m.shotFast[n].zMin > zLo || m.shotFast[n].zMax < zHi);

/** 걷는 칸(끝 칸 말고) 가운데 아무 자리. rng: 0 ~ 1 을 내는 함수 (씨앗을 정한 것) */
export function randomSpot(m, rng) {
  for (let k = 0; k < 4000; k++) {
    const c = Math.floor(rng() * m.nx * m.ny);
    if (m.reach[c] && m.leaf[c] < 0) return centerOf(m, c);
  }
  return null;
}

/** a 에서 b 까지 몸(반지름 PLAYER.radius)이 곧게 지나가는가 (봇의 몸이 길의 점을 건너뛸 때, 기획서 5-3) */
export function walkable(m, a, b) {
  return passes(m, a, b, PLAYER.radius + 1e-3);
}

/** (x, y) 칸 가운데의 빈 거리 (몸에 걸리는 상자까지, clearCap 까지). 좁은 곳(문간, 골목)인지 볼 때 */
export function clearanceAt(m, x, y) {
  return m.clear[cellOf(m, x, y)];
}

/** at 에서 r 안의 걷는 칸(끝 칸 말고, 빈 거리 0.35m 넘게)을 at 에 가까운 차례로 (봇이 폭탄 둘레에 설 자리, 기획서 5-3) */
export function spotsNear(m, at, r) {
  const out = [];
  const i0 = Math.max(0, Math.floor((at[0] - r) / m.cell));
  const i1 = Math.min(m.nx - 1, Math.floor((at[0] + r) / m.cell));
  const j0 = Math.max(0, Math.floor((at[1] - r) / m.cell));
  const j1 = Math.min(m.ny - 1, Math.floor((at[1] + r) / m.cell));
  for (let j = j0; j <= j1; j += 2)
    for (let i = i0; i <= i1; i += 2) {
      const k = j * m.nx + i;
      if (!m.reach[k] || m.leaf[k] >= 0 || m.clear[k] < 0.35) continue;
      const c = centerOf(m, k);
      const d = dm.hypot(c[0] - at[0], c[1] - at[1]);
      if (d <= r) out.push([d, c]);
    }
  return out.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
}

/** at 둘레 r 안 칸 가운데 걷는 칸의 몫 (0 ~ 1). 좁은 길이나 문간인지 볼 때 (봇이 지킬 자리를 고를 때, 기획서 5-3) */
export function openAround(m, at, r) {
  let n = 0;
  let w = 0;
  const i0 = Math.max(0, Math.floor((at[0] - r) / m.cell));
  const i1 = Math.min(m.nx - 1, Math.floor((at[0] + r) / m.cell));
  const j0 = Math.max(0, Math.floor((at[1] - r) / m.cell));
  const j1 = Math.min(m.ny - 1, Math.floor((at[1] + r) / m.cell));
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      if (dm.hypot((i + 0.5) * m.cell - at[0], (j + 0.5) * m.cell - at[1]) > r) continue;
      n++;
      if (m.reach[j * m.nx + i]) w++;
    }
  return n ? w / n : 0;
}
