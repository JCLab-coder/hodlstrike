// 평면도 검사: 맵을 세우기 전에 평면도(maps/*.json)만으로 길과 시야를 잰다 (기획서 2-2-1, docs/맵.md).
//  - 목표 숫자는 이 파일이 아니라 docs/맵.md 3장의 다섯 표에서 읽는다. 문서를 고치면 검사도 바뀐다.
//  - 뛰어가는 시간: 게임과 같은 충돌 상자(buildColliders)로 몸이 지나가는 격자를 만들어 가장 짧은 길 ÷ MOVE.runSpeed.
//    양 팀이 시작 자리에서 각 지점과 가운데 마당에 닿는 시간, 갈래마다 닿는 시간, 수비가 두 지점 사이를 도는 시간.
//  - 병목: 양 끝이 담에 닿고 폭이 목표 안인지, 한 지점의 병목을 모두 막으면 그 지점에 닿을 수 없는지.
//  - 시야: 눈 높이에서 주요 자리마다 보이는 가장 긴 시야, 맵 어디서든 가장 긴 직선, 저격 직선의 갈래 수, 두 시작 자리 사이 시야.
//  - 갈래와 지점의 성격: 갈래마다 가장 긴 시야, 길 폭 평균, 꺾인 횟수, 지붕 덮인 길이, 지점마다 넓이, 엄폐물 수, 문 폭,
//    문 앞에서 지점 안이 보이는 몫 (트인 갈래와 좁은 갈래, 넓은 지점과 좁은 지점이 서로 다른지).
//  - 담(walls)이 배치(layout)에서 뽑은 것과 같은지. --write-walls 를 주면 배치에서 담을 뽑아 평면도 파일에 다시 쓴다.
//  - 위에서 본 평면도 그림(길, 지점, 시작 자리, 병목, 지붕, 갈래 성격, 도착 시간, 먼저 닿는 팀, 긴 직선)을 harness-output/mapplan-<시각>/ 에 남긴다.
//    --doc 을 주면 docs/맵/평면도.svg, .png 에도 쓴다.
//
//   cd harness && npm run mapplan                      # 표 출력, 하나라도 목표 밖이면 종료 코드 1
//   cd harness && npm run mapplan -- --doc             # 문서의 그림도 새로
//   cd harness && npm run mapplan -- --write-walls     # 배치에서 담을 뽑아 평면도에 쓴다
//   cd harness && npm run mapplan -- --no-png          # 그림은 svg 만 (크롬을 띄우지 않는다)
//   cd harness && npm run mapplan -- maps/다른맵.json

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { MOVE, PLAYER, VIEW } from "../client/src/config.js";
import { DEFAULT_WEAPON, WEAPONS } from "../client/src/weapons.js";
import { buildColliders, pushOutXY } from "../client/src/sim/collision.js";
import { exitWith, launch, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const MAP_FILE = resolve(ROOT, args.find((a) => !a.startsWith("--")) ?? "maps/byeotgol.json");
const DOC = join(ROOT, "docs", "맵.md");

const WALK_CELL = 0.1; // 몸이 지나가는 격자 한 칸 (m)
const CLEARANCE = PLAYER.radius + 0.05; // 벽에서 몸 가운데까지 띄울 거리
const SIGHT_CELL = 0.05; // 시야 격자 한 칸 (m)
const EYE = PLAYER.eyeHeight;
const LINE_SAMPLE = 1.0; // 가장 긴 직선을 찾을 자리 간격 (m)
const LINE_STEP_DEG = 0.5; // 가장 긴 직선을 찾을 광선 간격
const SPOT_STEP_DEG = 0.25; // 주요 자리의 광선 간격
const TURN_DEG = 30; // 갈래 구간에서 이보다 크게 방향이 바뀌면 꺾인 것
const WIDTH_CAP = 12; // 길 폭은 이보다 넓으면 이 값으로 친다 (마당)
const PEEK_RANGE = 6; // 병목 앞 이 거리 안에서 지점 안을 엿보는 정도를 잰다
const PEEK_NEAR = 1; // 문턱에서는 어느 문이든 안이 다 보이므로 병목 앞 이 거리부터 잰다
const CLUSTER_END = 12; // 양 끝이 각각 이만큼 안에 있는 직선은 한 갈래 (m)
const HEAD_PX = (d) => (1080 * (0.28 / (2 * d * Math.tan(((VIEW.fov / 2) * Math.PI) / 180)))); // 맨눈 머리 픽셀

// ------------------------------------------------------------ 목표 표 읽기

// <!-- 이름 시작 --> 과 <!-- 이름 끝 --> 사이의 표를 { 열쇠: { name, min, max } } 로
function readTargets(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/맵.md 에 '${name}' 표 표시가 없다`);
  const rows = m[1].split("\n").filter((l) => l.trim().startsWith("|"))
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim())).slice(2);
  const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]/g, "")));
  const out = {};
  for (const [label, key, min, max] of rows) {
    const k = key.replace(/`/g, "");
    out[k] = { name: label, min: num(min), max: num(max) };
    if ([out[k].min, out[k].max].some((v) => Number.isNaN(v))) throw new Error(`docs/맵.md '${name}' 표의 줄을 읽지 못했다: ${label}`);
  }
  return out;
}

const md = readFileSync(DOC, "utf8");
const T = {
  ...readTargets(md, "도착 시간 목표"), ...readTargets(md, "시야 목표"), ...readTargets(md, "병목과 지점 목표"),
  ...readTargets(md, "갈래 성격 목표"), ...readTargets(md, "지점 성격 목표"), ...readTargets(md, "크기 목표"),
  ...readTargets(md, "실내 목표"),
};
const need = ["defend_site", "attack_site", "attack_lane", "site_gap", "attack_site_diff", "mid", "mid_gap", "defend_rotate",
  "longest_line", "spot_sight", "sniper_range", "sniper_lines", "spawn_sight", "choke_width", "site_area",
  "open_sight", "open_width", "open_turns", "open_roof", "tight_sight", "tight_width", "tight_turns", "tight_roof",
  "wide_area", "wide_cover", "tight_area", "tight_cover", "tight_entry", "tight_peek",
  "map_side", "walk_area", "mid_area", "wall_height", "tall_height", "tight_canyon",
  "indoor_share", "indoor_rooms", "indoor_through", "indoor_dead", "indoor_links", "indoor_shortcut",
  "indoor_window", "window_sight", "room_area", "indoor_sight", "indoor_door", "indoor_ceiling"];
for (const k of need) if (!T[k]) throw new Error(`docs/맵.md 의 목표 표에 '${k}' 줄이 없다`);

// ------------------------------------------------------------ 배치에서 담 뽑기

// layout: 북쪽 줄부터, 한 글자가 module 칸. '#' 건물 덩어리(들어갈 수 없음), '.' 바깥 길과 마당,
// 'o' 1층 실내 (천장이 덮이고 몸이 지나갈 수 있는 방, docs/맵.md 3.15). 맵 밖은 덩어리로 친다.
// 글자가 다른 두 칸이 맞닿는 선마다 담을 둔다 (덩어리끼리는 담이 없다). 그래서 바깥 길과 실내 사이에도
// 집의 겉벽이 서고, 실내는 doors 의 'indoor' 와 windows 로만 뚫린다. 한 줄로 이어지는 담은 하나로 합친다.
function wallsFromLayout(plan) {
  const L = plan.layout;
  const s = plan.module;
  const R = L.length;
  const C = L[0].length;
  const H = plan.size[1];
  const at = (r, c) => (r >= 0 && c >= 0 && r < R && c < C ? L[r][c] : "#");
  const between = (r1, c1, r2, c2) => at(r1, c1) !== at(r2, c2) && !(at(r1, c1) === "#" && at(r2, c2) === "#");
  const walls = [];
  // 가로선: 줄 r-1 과 줄 r 사이 (y = H - s*r)
  for (let r = 0; r <= R; r++) {
    let start = null;
    for (let c = 0; c <= C; c++) {
      const edge = c < C && between(r - 1, c, r, c);
      if (edge && start === null) start = c;
      if (!edge && start !== null) {
        walls.push({ from: [start * s, H - s * r], to: [c * s, H - s * r] });
        start = null;
      }
    }
  }
  // 세로선: 칸 c-1 과 칸 c 사이 (x = s*c), 남쪽에서 북쪽으로
  for (let c = 0; c <= C; c++) {
    let start = null;
    for (let r = R; r >= -1; r--) {
      const edge = r >= 0 && between(r, c - 1, r, c);
      if (edge && start === null) start = r;
      if (!edge && start !== null) {
        walls.push({ from: [s * c, H - s * (start + 1)], to: [s * c, H - s * (r + 1)] });
        start = null;
      }
    }
  }
  return walls;
}

// 평면도를 읽기 좋게 쓴다: 한 줄에 들어가는 값(좌표, 짧은 항목)은 한 줄로, 긴 것은 칸마다 줄을 바꾼다
function formatPlan(value, indent = "") {
  const inline = (v) => (v !== null && typeof v === "object"
    ? Array.isArray(v) ? `[${v.map(inline).join(", ")}]` : `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(", ")} }`
    : JSON.stringify(v));
  const one = inline(value);
  if (value === null || typeof value !== "object" || indent.length + one.length <= 150) return one;
  const next = indent + "  ";
  const items = Array.isArray(value)
    ? value.map((v) => next + formatPlan(v, next))
    : Object.entries(value).map(([k, v]) => `${next}${JSON.stringify(k)}: ${formatPlan(v, next)}`);
  return `${Array.isArray(value) ? "[" : "{"}\n${items.join(",\n")}\n${indent}${Array.isArray(value) ? "]" : "}"}`;
}

const plan = JSON.parse(readFileSync(MAP_FILE, "utf8"));
if (flag("--write-walls")) {
  plan.walls = wallsFromLayout(plan);
  writeFileSync(MAP_FILE, formatPlan(plan) + "\n");
  console.log(`담 ${plan.walls.length}개를 배치에서 뽑아 ${MAP_FILE} 에 썼다`);
}

// ------------------------------------------------------------ 격자

const [W, H] = plan.size;
const colliders = buildColliders(plan);

function makeGrid(cell) {
  const nx = Math.round(W / cell);
  const ny = Math.round(H / cell);
  return {
    cell, nx, ny,
    idx: (i, j) => j * nx + i,
    center: (k) => [((k % nx) + 0.5) * cell, (Math.floor(k / nx) + 0.5) * cell],
    toCell: (x, y) => [Math.min(nx - 1, Math.max(0, Math.floor(x / cell))), Math.min(ny - 1, Math.max(0, Math.floor(y / cell)))],
  };
}

// 상자마다 둘레 칸만 보며 r 안에 걸치는 칸을 막는다
function stamp(g, blocked, boxes, r) {
  for (const b of boxes) {
    const reach = Math.hypot(b.hx, b.hy) + r;
    const [i0, j0] = g.toCell(b.cx - reach, b.cy - reach);
    const [i1, j1] = g.toCell(b.cx + reach, b.cy + reach);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = g.idx(i, j);
        if (blocked[k]) continue;
        const [x, y] = g.center(k);
        if (pushOutXY(x, y, r, b)) blocked[k] = 1;
      }
    }
  }
}

// 몸이 지나가는 격자: 발부터 키 사이에 걸치는 담과 상자, 맵 가장자리
const walk = makeGrid(WALK_CELL);
const walkBlocked = new Uint8Array(walk.nx * walk.ny);
for (let k = 0; k < walkBlocked.length; k++) {
  const [x, y] = walk.center(k);
  if (x < CLEARANCE || y < CLEARANCE || x > W - CLEARANCE || y > H - CLEARANCE) walkBlocked[k] = 1;
}
stamp(walk, walkBlocked, colliders.filter((b) => b.zMin < PLAYER.height), CLEARANCE);
// 배치의 칸 판정 (docs/맵.md 3.15). 쓰는 곳마다 뜻이 달라 셋으로 나눈다:
//   charAt  그 자리의 글자 ('#' 덩어리, '.' 바깥 길, 'o' 실내. 맵 밖은 '#')
//   inSolid 몸이 들어갈 수 없는 칸 (덩어리와 맵 밖)
//   isBuilding 건물인 칸 (덩어리와 실내. 담 높이와 층 수를 읽는 쪽)
const charAt = (x, y) => {
  const c = Math.floor(x / plan.module);
  const r = Math.floor((H - y) / plan.module);
  return plan.layout[r]?.[c] ?? "#";
};
const isRoad = (x, y) => charAt(x, y) === ".";
const isIndoor = (x, y) => charAt(x, y) === "o";
const inSolid = (x, y) => !isRoad(x, y) && !isIndoor(x, y);
const isBuilding = (x, y) => !isRoad(x, y);
// 덩어리 안쪽(담에 둘러싸여 닿을 수 없는 곳)도 막는다. 담만으로도 막히지만 그림과 넓이 셈을 깔끔하게.
for (let k = 0; k < walkBlocked.length; k++) if (inSolid(...walk.center(k))) walkBlocked[k] = 1;

// 시야 격자: 눈 높이에 걸치는 것. 칸 가운데에서 칸 대각선 반만큼 안에 걸치면 막아 얇은 담에 빈틈이 없게 한다.
const sight = makeGrid(SIGHT_CELL);
const sightBlocked = new Uint8Array(sight.nx * sight.ny);
stamp(sight, sightBlocked, colliders.filter((b) => b.zMin <= EYE && b.zMax >= EYE), SIGHT_CELL * 0.75);

// 한 점에서 한 방향으로 막힐 때까지의 거리 (반 칸씩 걷는다)
function ray(x, y, dx, dy, max = 120) {
  const step = SIGHT_CELL;
  for (let t = step; t <= max; t += step) {
    const px = x + dx * t;
    const py = y + dy * t;
    if (px <= 0 || py <= 0 || px >= W || py >= H) return t;
    const i = Math.floor(px / SIGHT_CELL);
    const j = Math.floor(py / SIGHT_CELL);
    if (sightBlocked[j * sight.nx + i]) return t;
  }
  return max;
}
const sees = ([ax, ay], [bx, by]) => {
  const d = Math.hypot(bx - ax, by - ay);
  return ray(ax, ay, (bx - ax) / d, (by - ay) / d, d) >= d;
};

// 그 자리에서 가장 가까운, 몸이 설 수 있는 칸의 가운데
const nearestFree = ([x, y]) => {
  let [i, j] = walk.toCell(x, y);
  for (let r = 0; r < 40; r++) {
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const k = walk.idx(Math.min(walk.nx - 1, Math.max(0, i + di)), Math.min(walk.ny - 1, Math.max(0, j + dj)));
      if (!walkBlocked[k]) return walk.center(k);
    }
  }
  return [x, y];
};

// ------------------------------------------------------------ 가장 짧은 길

// 여러 출발점에서 동시에 퍼지는 다익스트라 (8방향, 대각선은 양옆이 비어야). extra 는 더 막을 칸.
function distances(starts, extra = null) {
  const n = walk.nx * walk.ny;
  const dist = new Float64Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const blocked = (k) => walkBlocked[k] || (extra && extra[k]);
  const heap = [];
  const push = (d, k) => {
    heap.push([d, k]);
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
  for (const [x, y] of starts) {
    const [i, j] = walk.toCell(x, y);
    const k = walk.idx(i, j);
    if (blocked(k)) throw new Error(`출발 자리 (${x}, ${y}) 가 몸이 설 수 없는 곳이다`);
    dist[k] = 0;
    push(0, k);
  }
  const steps = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  while (heap.length) {
    const [d, c] = pop();
    if (d > dist[c]) continue;
    const ci = c % walk.nx;
    const cj = (c - ci) / walk.nx;
    for (const [di, dj, w] of steps) {
      const ni = ci + di;
      const nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= walk.nx || nj >= walk.ny) continue;
      const k = walk.idx(ni, nj);
      if (blocked(k) || (di && dj && (blocked(walk.idx(ci + di, cj)) || blocked(walk.idx(ci, cj + dj))))) continue;
      const nd = d + w * WALK_CELL;
      if (nd < dist[k]) {
        dist[k] = nd;
        from[k] = c;
        push(nd, k);
      }
    }
  }
  return { dist, from };
}

const cellsIn = ([x0, y0, x1, y1]) => {
  const out = [];
  const [i0, j0] = walk.toCell(x0, y0);
  const [i1, j1] = walk.toCell(x1 - 1e-6, y1 - 1e-6);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (!walkBlocked[walk.idx(i, j)]) out.push(walk.idx(i, j));
  return out;
};

// 영역에 처음 닿는 칸과 거리
function arrive(field, rect) {
  let best = -1;
  for (const k of cellsIn(rect)) if (best < 0 || field.dist[k] < field.dist[best]) best = k;
  return best < 0 ? { d: Infinity, k: -1 } : { d: field.dist[best], k: best };
}

// 다익스트라 결과를 따라 출발점에서 그 칸까지의 길 (그림용, 꺾이는 점만)
function track(field, k) {
  const pts = [];
  for (let c = k; c !== -1; c = field.from[c]) pts.push(walk.center(c));
  pts.reverse();
  const out = [pts[0]];
  for (let a = 1; a < pts.length - 1; a++) {
    const [px, py] = out.at(-1);
    const [bx, by] = pts[a + 1];
    const [x, y] = pts[a];
    if (Math.abs((x - px) * (by - py) - (y - py) * (bx - px)) > 1e-6) out.push(pts[a]);
  }
  out.push(pts.at(-1));
  return out;
}

// 병목 선을 칸으로 막는다 (두 칸 두께라 대각선으로 새지 않는다)
function chokeMask(chokes) {
  const mask = new Uint8Array(walk.nx * walk.ny);
  for (const ch of chokes) {
    const [ax, ay] = ch.from;
    const [bx, by] = ch.to;
    const n = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.02);
    for (let s = 0; s <= n; s++) {
      const x = ax + ((bx - ax) * s) / n;
      const y = ay + ((by - ay) * s) / n;
      const [i0, j0] = walk.toCell(x - WALK_CELL, y - WALK_CELL);
      const [i1, j1] = walk.toCell(x + WALK_CELL, y + WALK_CELL);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) mask[walk.idx(i, j)] = 1;
    }
  }
  return mask;
}

// ------------------------------------------------------------ 재기

const rows = []; // [항목, 잰 값, 목표, 결과]
let failed = 0;
const fmtRange = (t, unit) => (t.min !== null && t.max !== null ? `${t.min}~${t.max}${unit}` : t.max !== null ? `${t.max}${unit} 이하` : `${t.min}${unit} 이상`);
function check(label, value, t, unit = "초", digits = 1) {
  const ok = Number.isFinite(value) && (t.min === null || value >= t.min - 1e-9) && (t.max === null || value <= t.max + 1e-9);
  if (!ok) failed++;
  rows.push([label, Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : "닿지 못함", fmtRange(t, unit), ok ? "통과" : "넘음"]);
  return ok;
}
function must(label, ok, detail) {
  if (!ok) failed++;
  rows.push([label, detail, "-", ok ? "통과" : "넘음"]);
}

// 이름 끝 글자의 받침에 맞춘 조사: 와/과, 로/으로 (ㄹ 받침은 '로')
const coda = (s) => { const c = s.charCodeAt(s.length - 1) - 0xac00; return c >= 0 && c < 11172 ? c % 28 : 0; };
const wa = (s) => s + (coda(s) ? "과" : "와");
const ro = (s) => s + (coda(s) && coda(s) !== 8 ? "으로" : "로");
// 달리기 빠르기: 처음 드는 무기(소총)를 든 채 달리는 빠르기다. 맨몸 빠르기로 나누면 게임에서 실제로 달린 시간보다
// 9%쯤 짧게 나왔다 (2026-11-01 harness/maprun.mjs 로 배포 빌드에서 재 보고 고쳤다. 기획서 2-1 더함 '무기 무게')
const speed = MOVE.runSpeed * (WEAPONS[DEFAULT_WEAPON].moveSpeedMultiplier ?? 1);
const sec = (d) => d / speed;
const teamSpawns = (team) => plan.spawns.filter((s) => s.team === team).map((s) => s.at);
const area = (id) => plan.areas.find((a) => a.id === id);
const rectCenter = ([x0, y0, x1, y1]) => [(x0 + x1) / 2, (y0 + y1) / 2];
// 그 자리의 덩어리가 몇 층인지 (heights 구역 밖은 wallRows)
const rowsAt = (x, y) => (plan.heights ?? []).find((h) => x > h.rect[0] && x < h.rect[2] && y > h.rect[1] && y < h.rect[3])?.rows ?? (plan.wallRows ?? 2);

// 담이 배치와 같은지
const derived = wallsFromLayout(plan);
const wallKey = (w) => JSON.stringify([w.from, w.to]);
const same = derived.length === plan.walls.length && derived.every((w, i) => wallKey(w) === wallKey(plan.walls[i]));
must("담이 배치에서 뽑은 것과 같다", same, same ? `담 ${plan.walls.length}개` : `평면도 ${plan.walls.length}개, 배치 ${derived.length}개 (--write-walls)`);

// 이름 붙인 덩어리(landmarks)가 배치의 덩어리 칸과 같은 자리인지
for (const lm of plan.landmarks ?? []) {
  const [x0, y0, x1, y1] = lm.rect;
  let ok = true;
  for (let y = y0 + 1; y < y1; y += plan.module) for (let x = x0 + 1; x < x1; x += plan.module) if (!isBuilding(x, y)) ok = false;
  must(`덩어리 ${lm.name}: 배치의 덩어리 칸`, ok, ok ? "같음" : "배치에서 길인 칸이 있다");
}

// 바닥 재질 구역은 길 위에, 건물 높이 구역은 덩어리 위에. 쓰는 재질은 materials.kinds 에 있어야 한다
const cellsAll = ([x0, y0, x1, y1], f) => {
  for (let y = y0 + 1; y < y1; y += plan.module) for (let x = x0 + 1; x < x1; x += plan.module) if (!f(x, y)) return false;
  return true;
};
const kinds = Object.keys(plan.materials?.kinds ?? {});
must(`바닥 기본 재질 ${plan.materials?.default?.floor}: 재질 표에 있다`, kinds.includes(plan.materials?.default?.floor), kinds.join(", "));
for (const fl of plan.floors ?? []) {
  // 구역 안의 이름 붙인 덩어리(가게, 우물집 같은 작은 건물)는 괜찮다
  const inLandmark = (x, y) => (plan.landmarks ?? []).some((lm) => x > lm.rect[0] && x < lm.rect[2] && y > lm.rect[1] && y < lm.rect[3]);
  const ok = cellsAll(fl.rect, (x, y) => !inSolid(x, y) || inLandmark(x, y)) && kinds.includes(fl.material);
  must(`바닥 ${fl.name}: 길 위(작은 건물은 괜찮음), 재질 표에 있음`, ok, ok ? fl.material : "덩어리에 걸치거나 재질 표에 없음");
}
for (const ht of plan.heights ?? []) {
  const ok = cellsAll(ht.rect, isBuilding) && Number.isInteger(ht.rows) && ht.rows >= 1;
  must(`높이 ${ht.name}: 덩어리 위`, ok, ok ? `${ht.rows}줄` : "길에 걸치거나 줄 수가 이상함");
}

// 시작 자리는 팀마다 다섯, 시작 영역 안, 서로 몸이 겹치지 않음
for (const team of ["attack", "defend"]) {
  const spots = teamSpawns(team);
  const a = area(`${team}_spawn`);
  const inside = spots.every(([x, y]) => x > a.rect[0] && x < a.rect[2] && y > a.rect[1] && y < a.rect[3]);
  const apart = spots.every((p, i) => spots.every((q, j) => i === j || Math.hypot(p[0] - q[0], p[1] - q[1]) >= 2 * PLAYER.radius + 0.2));
  must(`${a.name}: 자리 다섯, 영역 안, 서로 떨어짐`, spots.length === 5 && inside && apart, `${spots.length}자리`);
}

const attack = distances(teamSpawns("attack"));
const defend = distances(teamSpawns("defend"));

// 과녁은 걸어서 닿는 곳에서 보여야 한다. 안 그러면 쏠 수가 없다 (2026-11-01: target_02 를 가게 덩어리 안에 두어
// 걸어 닿는 어디에서도 보이지 않았다. 플레이 프로그램이 다섯 가운데 넷만 쓰러뜨렸다)
for (const t of plan.targets) {
  const [tx, ty] = t.at;
  let best = Infinity;
  // 걸어 닿는 칸을 성기게(0.5m) 훑어 가장 가까이에서 보이는 자리를 찾는다
  const step = Math.max(1, Math.round(0.5 / WALK_CELL));
  for (let j = 0; j < walk.ny; j += step) {
    for (let i = 0; i < walk.nx; i += step) {
      const k = walk.idx(i, j);
      if (walkBlocked[k] || !Number.isFinite(attack.dist[k])) continue;
      const [x, y] = walk.center(k);
      const d = Math.hypot(x - tx, y - ty);
      if (d < 1 || d > 40 || d >= best) continue;
      if (sees([x, y], [tx, ty])) best = d;
    }
  }
  must(`과녁 ${t.id}: 공격 팀이 걸어 닿는 곳에서 보인다`, Number.isFinite(best), Number.isFinite(best) ? `가장 가까이 ${best.toFixed(1)}m` : "보이는 자리가 없다");
}
const draw = { routes: [], lines: [], longest: null };

// 지점
const siteTimes = {};
const laneRoutes = []; // 갈래마다 공격 팀이 가는 길 (성격 재기에 쓴다)
for (const site of plan.sites) {
  const a = arrive(attack, site.rect);
  const d = arrive(defend, site.rect);
  siteTimes[site.id] = { a: sec(a.d), d: sec(d.d) };
  check(`${site.name}: 수비가 닿는 시간`, sec(d.d), T.defend_site);
  check(`${site.name}: 공격이 닿는 시간`, sec(a.d), T.attack_site);
  check(`${site.name}: 공격 - 수비`, sec(a.d) - sec(d.d), T.site_gap);
  draw.routes.push({ team: "defend", pts: track(defend, d.k), label: `${sec(d.d).toFixed(1)}초` });
  const area2 = cellsIn(site.rect).length * WALK_CELL * WALK_CELL;
  check(`${site.name}: 몸이 설 수 있는 넓이`, area2, T.site_area, "m²", 0);

  // 병목: 양 끝이 담에 닿고, 폭이 목표 안
  const chokes = plan.chokepoints.filter((c) => c.site === site.id);
  for (const ch of chokes) {
    const touches = [ch.from, ch.to].every(([x, y]) => colliders.some((b) => b.zMin < PLAYER.height && pushOutXY(x, y, 0.15, b)));
    const width = Math.hypot(ch.to[0] - ch.from[0], ch.to[1] - ch.from[1]);
    const ok = check(`병목 ${ch.name}: 폭`, width, T.choke_width, "m");
    if (!touches) must(`병목 ${ch.name}: 양 끝이 담에 닿음`, false, "닿지 않음");
    else if (ok) rows.at(-1)[0] += " (양 끝이 담에 닿음)";
  }
  // 병목을 모두 막으면 두 팀 모두 지점에 닿지 못한다
  const all = chokeMask(chokes);
  const cutA = arrive(distances(teamSpawns("attack"), all), site.rect).d;
  const cutD = arrive(distances(teamSpawns("defend"), all), site.rect).d;
  must(`${site.name}: 병목 ${chokes.length}개를 막으면 닿을 수 없다`, !Number.isFinite(cutA) && !Number.isFinite(cutD),
    `막은 뒤 공격 ${Number.isFinite(cutA) ? sec(cutA).toFixed(1) + "초" : "못 닿음"}, 수비 ${Number.isFinite(cutD) ? sec(cutD).toFixed(1) + "초" : "못 닿음"}`);

  // 갈래마다: 다른 병목을 모두 막고 공격이 닿는 시간
  for (const ch of chokes.filter((c) => c.lane)) {
    const field = distances(teamSpawns("attack"), chokeMask(chokes.filter((c) => c !== ch)));
    const r = arrive(field, site.rect);
    check(`${site.name}: ${ro(ch.lane)} 닿는 시간`, sec(r.d), T.attack_lane);
    if (Number.isFinite(r.d)) {
      draw.routes.push({ team: "attack", pts: track(field, r.k), label: `${sec(r.d).toFixed(1)}초`, lane: ch.lane });
      laneRoutes.push({ site, ch, pts: track(field, r.k) });
    }
  }
}
const [s1, s2] = plan.sites;
check(`공격이 두 지점에 닿는 시간의 차이`, Math.abs(siteTimes[s1.id].a - siteTimes[s2.id].a), T.attack_site_diff);

// 가운데 마당
const mid = area("mid");
const ma = arrive(attack, mid.rect);
const mdd = arrive(defend, mid.rect);
check(`${mid.name}: 공격이 닿는 시간`, sec(ma.d), T.mid);
check(`${mid.name}: 수비가 닿는 시간`, sec(mdd.d), T.mid);
check(`${mid.name}: 공격 - 수비`, sec(ma.d) - sec(mdd.d), T.mid_gap);
draw.routes.push({ team: "attack", pts: track(attack, ma.k), label: `${sec(ma.d).toFixed(1)}초` });
draw.routes.push({ team: "defend", pts: track(defend, mdd.k), label: `${sec(mdd.d).toFixed(1)}초` });

// 수비가 두 지점 사이를 도는 시간 (한 지점 안 어디서든 다른 지점까지)
const rot = arrive(distances(cellsIn(s1.rect).map((k) => walk.center(k))), s2.rect);
check(`수비가 ${wa(s1.name)} ${s2.name} 사이를 도는 시간`, sec(rot.d), T.defend_rotate);

// ------------------------------------------------------------ 갈래와 지점의 성격

const inRect = ([x, y], [x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
// 두 점 사이를 몸이 곧게 걸어도 되는지 (몸 격자를 반 칸 간격으로 본다)
function clearWalk([ax, ay], [bx, by]) {
  const n = Math.ceil(Math.hypot(bx - ax, by - ay) / (WALK_CELL / 2));
  for (let s = 0; s <= n; s++) {
    const [i, j] = walk.toCell(ax + ((bx - ax) * s) / n, ay + ((by - ay) * s) / n);
    if (walkBlocked[walk.idx(i, j)]) return false;
  }
  return true;
}
// 격자 길을 당겨 사람이 실제로 도는 모서리만 남긴다 (앞에서부터 곧게 닿는 가장 먼 점으로)
function pull(pts) {
  const out = [pts[0]];
  let a = 0;
  while (a < pts.length - 1) {
    let b = pts.length - 1;
    while (b > a + 1 && !clearWalk(pts[a], pts[b])) b--;
    out.push(pts[b]);
    a = b;
  }
  return out;
}
// 당긴 길을 더 팽팽하게: 양옆 점이 곧게 이어지면 가운데 점을 뺀다 (더 뺄 것이 없을 때까지)
function tighten(pts) {
  const out = [...pts];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 1; i < out.length - 1; i++) {
      if (clearWalk(out[i - 1], out[i + 1])) {
        out.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return out;
}
// 꺾인 횟수: MERGE 안에 붙은 모서리는 한 모퉁이로 보고(격자 길은 직각을 45도 둘로 깎아 돈다), 그 모퉁이에서
// 들어오는 방향과 나가는 방향이 TURN_DEG 넘게 다르면 센다. skip(점) 이 참인 모서리는 세지 않는다.
const MERGE = 1.5;
const MERGE_SAME = 8; // 같은 쪽으로 이 길이 안에 이어 꺾이면 한 모퉁이 (넓은 길 폭보다 조금 넓게)
function countTurns(path, skip) {
  const segs = [];
  for (let i = 0; i < path.length - 1; i++) {
    const [ax, ay] = path[i];
    const [bx, by] = path[i + 1];
    segs.push({ a: path[i], b: path[i + 1], len: Math.hypot(bx - ax, by - ay), dir: Math.atan2(by - ay, bx - ax) });
  }
  const long = segs.filter((s) => s.len >= MERGE);
  // 모퉁이마다 꺾인 각(왼쪽 +). 같은 쪽으로 MERGE_SAME 보다 짧은 마디를 사이에 두고 이어 꺾이면 하나로 합친다
  // (넓은 길의 모퉁이는 비스듬히 질러가 45도 둘로 나뉜다)
  const bends = [];
  for (let i = 1; i < long.length; i++) {
    if (skip(long[i].a)) continue;
    const da = ((long[i].dir - long[i - 1].dir + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    const prev = bends.at(-1);
    if (prev && prev.i === i - 1 && long[i - 1].len < MERGE_SAME && Math.sign(prev.da) === Math.sign(da)) {
      prev.da += da;
      prev.i = i;
    } else bends.push({ i, da });
  }
  return bends.filter((b) => (Math.abs(b.da) * 180) / Math.PI > TURN_DEG).length;
}
// 길 위를 step 간격으로 나눈 점 [x, y, 방향 x, 방향 y]
function samples2(pts, step) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-9) continue;
    for (let s = 0; s < len; s += step) out.push([ax + ((bx - ax) * s) / len, ay + ((by - ay) * s) / len, (bx - ax) / len, (by - ay) / len]);
  }
  return out;
}
const spawnRect = area("attack_spawn").rect;
const roofs = plan.roofs ?? [];
for (const rf of roofs) {
  const [x0, y0, x1, y1] = rf.rect;
  let ok = true;
  for (let y = y0 + 0.5; y < y1; y += 1) for (let x = x0 + 0.5; x < x1; x += 1) if (!isRoad(x, y)) ok = false;
  must(`지붕 ${rf.name}: 길 위에 있다`, ok, ok ? "길 위" : "건물 덩어리 위에 걸침");
}
const laneStats = [];
for (const lr of laneRoutes) {
  const path = tighten(pull(lr.pts));
  const all = samples2(path, 0.5).filter(([x, y]) => !inRect([x, y], spawnRect) && !inRect([x, y], lr.site.rect));
  // 병목 선을 처음 지나는 곳 (구간 안 몇 번째 점인지): 엿보는 정도를 병목 앞에서 잰다
  const [cx0, cy0] = lr.ch.from;
  const [cx1, cy1] = lr.ch.to;
  const nearChoke = ([x, y]) => {
    const L2 = (cx1 - cx0) ** 2 + (cy1 - cy0) ** 2;
    const u = Math.max(0, Math.min(1, ((x - cx0) * (cx1 - cx0) + (y - cy0) * (cy1 - cy0)) / L2));
    return Math.hypot(x - (cx0 + u * (cx1 - cx0)), y - (cy0 + u * (cy1 - cy0))) <= 0.3;
  };
  const cross = all.findIndex(nearChoke);
  const chokeAt = cross < 0 ? all.length : cross;
  // 갈래 구간은 공격 시작 영역을 벗어난 곳부터 병목 선까지. 병목 뒤(지점에 들어가는 길)는 지점의 몫이다.
  const seg = all.slice(0, chokeAt);
  const beyond = (p) => {
    // 병목 선을 지난 뒤의 모서리인지: 그 모서리 가까이의 구간 점이 병목보다 뒤에 있으면
    let best = 0;
    all.forEach(([x, y], i) => { if (Math.hypot(x - p[0], y - p[1]) < Math.hypot(all[best][0] - p[0], all[best][1] - p[1])) best = i; });
    return best >= chokeAt;
  };
  const turns = countTurns(path, (p) => inRect(p, spawnRect) || inRect(p, lr.site.rect) || beyond(p));
  let width = 0;
  let sideH = 0;
  let sideN = 0;
  let sightMax = 0;
  let sightAt = null;
  let roof = 0;
  seg.forEach(([x, y, dx, dy], i) => {
    const left = ray(x, y, -dy, dx, WIDTH_CAP);
    const right = ray(x, y, dy, -dx, WIDTH_CAP);
    width += Math.min(WIDTH_CAP, left + right);
    for (const [d, s2] of [[left, 1], [right, -1]]) {
      if (d >= WIDTH_CAP) continue; // 마당이라 담이 없다
      const bx = x + -dy * s2 * (d + 0.3);
      const by = y + dx * s2 * (d + 0.3);
      sideH += rowsAt(bx, by) * (plan.rowHeight ?? 2.4);
      sideN++;
    }
    if (roofs.some((rf) => inRect([x, y], rf.rect))) roof += 0.5;
    if (i % 2 === 0) {
      for (let a = 0; a < 360; a += 1) {
        const r = (a * Math.PI) / 180;
        const d = ray(x, y, Math.cos(r), Math.sin(r));
        if (d > sightMax) { sightMax = d; sightAt = [x, y, x + Math.cos(r) * d, y + Math.sin(r) * d]; }
      }
    }
  });
  laneStats.push({ ...lr, path, seg, chokeAt, turns, width: seg.length ? width / seg.length : 0, sight: sightMax, sightAt, sideH: sideN ? sideH / sideN : NaN, roof, length: seg.length * 0.5 });
}
const charName = { open: "트인 갈래", tight: "좁은 갈래" };
for (const kind of ["open", "tight"]) {
  const lanes = laneStats.filter((l) => l.ch.character === kind);
  must(`${charName[kind]}가 하나 이상 있다`, lanes.length > 0, lanes.map((l) => `${l.site.name} ${l.ch.lane}`).join(", ") || "없음");
  for (const l of lanes) {
    const who = `${charName[kind]} ${l.ch.lane}(${l.site.name})`;
    check(`${who}: 가장 긴 시야`, l.sight, T[`${kind}_sight`], "m");
    check(`${who}: 길 폭의 평균`, l.width, T[`${kind}_width`], "m");
    check(`${who}: 꺾인 횟수`, l.turns, T[`${kind}_turns`], "번", 0);
    check(`${who}: 지붕 덮인 길이`, l.roof, T[`${kind}_roof`], "m", 0);
  }
}
// ------------------------------------------------------------ 크기 (docs/맵.md 3.6)

{
  const rowH = plan.rowHeight ?? 2.4;
  const wallH = (plan.wallRows ?? 2) * rowH;
  const tallH = Math.max(wallH, ...(plan.heights ?? []).map((h) => h.rows * rowH));
  let free = 0;
  for (let k = 0; k < walkBlocked.length; k++) if (!walkBlocked[k]) free++;
  const walkArea = free * WALK_CELL * WALK_CELL;
  const midArea = cellsIn(mid.rect).length * WALK_CELL * WALK_CELL;
  check("맵 테두리의 짧은 변", Math.min(W, H), T.map_side, "m", 0);
  check("몸이 설 수 있는 바닥 전체", walkArea, T.walk_area, "m²", 0);
  check(`가운데 ${mid.name}: 넓이`, midArea, T.mid_area, "m²", 0);
  check("담 높이", wallH, T.wall_height, "m", 1);
  check("가장 높은 건물", tallH, T.tall_height, "m", 1);
  const tight = laneStats.filter((l) => l.ch.character === "tight");
  const tightW = tight.length ? tight.reduce((a, l) => a + l.width, 0) / tight.length : NaN;
  const tightH = tight.length ? tight.reduce((a, l) => a + l.sideH, 0) / tight.length : NaN;
  check("좁은 갈래의 담 높이 / 길 폭", tightH / tightW, T.tight_canyon, "", 2);
}

const siteName = { wide: "넓은 지점", tight: "좁은 지점" };
for (const kind of ["wide", "tight"]) {
  const sites = plan.sites.filter((s) => s.character === kind);
  must(`${siteName[kind]}이 하나 이상 있다`, sites.length > 0, sites.map((s) => s.name).join(", ") || "없음");
  for (const s of sites) {
    const who = `${siteName[kind]} ${s.name}`;
    const areaM2 = cellsIn(s.rect).length * WALK_CELL * WALK_CELL;
    const cover = plan.crates.filter((c) => c.z === undefined && inRect(c.at, s.rect)).length
      + (plan.landmarks ?? []).filter((lm) => inRect(rectCenter(lm.rect), s.rect)).length;
    check(`${who}: 넓이`, areaM2, T[`${kind}_area`], "m²", 0);
    check(`${who}: 엄폐물 수`, cover, T[`${kind}_cover`], "개", 0);
    if (kind === "tight") {
      const chokes = plan.chokepoints.filter((c) => c.site === s.id);
      const widest = Math.max(...chokes.map((c) => Math.hypot(c.to[0] - c.from[0], c.to[1] - c.from[1])));
      check(`${who}: 가장 넓은 병목의 폭`, widest, T.tight_entry, "m");
      // 꺾여 들어가는 정도: 공격 갈래마다 병목 앞 PEEK_RANGE 안의 자리에서 지점 안 자리가 보이는 몫
      const inside = [];
      for (let y = Math.floor(s.rect[1]) + 0.5; y < s.rect[3]; y += 1) for (let x = Math.floor(s.rect[0]) + 0.5; x < s.rect[2]; x += 1) {
        const [i, j] = walk.toCell(x, y);
        if (!walkBlocked[walk.idx(i, j)]) inside.push([x, y]);
      }
      let peek = 0;
      for (const l of laneStats.filter((l) => l.site === s)) {
        for (const [x, y] of l.seg.slice(Math.max(0, l.chokeAt - Math.round(PEEK_RANGE / 0.5)), Math.max(0, l.chokeAt - Math.round(PEEK_NEAR / 0.5)))) {
          peek = Math.max(peek, inside.filter((q) => sees([x, y], q)).length / inside.length);
        }
      }
      check(`${who}: 꺾여 들어가는 정도 (보이는 몫)`, peek, T.tight_peek, "", 2);
    }
  }
}

// ------------------------------------------------------------ 실내 (docs/맵.md 3.15)

// layout 의 'o' 칸을 네 방향으로 이어 방 하나로 본다. 출입구는 doors 의 kind 'indoor', 창은 windows 다.
// 둘 다 담 칸 하나를 뚫은 것이라 at 은 담 칸의 가운데이고, 그 양쪽 반 칸이 두 칸의 안쪽에 든다.
const indoor = { rooms: [], links: [], shortcuts: [], pairs: [], windows: [] };
{
  const S = plan.module;
  const R = plan.layout.length;
  const C = plan.layout[0].length;
  const cellAt = (c, r) => (r >= 0 && c >= 0 && r < R && c < C ? plan.layout[r][c] : "#");
  const cellKey = (c, r) => c * 4096 + r;
  const cellOf = (x, y) => [Math.floor(x / S), Math.floor((H - y) / S)];

  const seen = new Set();
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      if (cellAt(c, r) !== "o" || seen.has(cellKey(c, r))) continue;
      const stack = [[c, r]];
      seen.add(cellKey(c, r));
      const cells = [];
      while (stack.length) {
        const [cc, rr] = stack.pop();
        cells.push([cc, rr]);
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (cellAt(cc + dc, rr + dr) === "o" && !seen.has(cellKey(cc + dc, rr + dr))) {
            seen.add(cellKey(cc + dc, rr + dr));
            stack.push([cc + dc, rr + dr]);
          }
        }
      }
      const mid2 = [cells.reduce((a, p) => a + p[0] * S + S / 2, 0) / cells.length, cells.reduce((a, p) => a + H - p[1] * S - S / 2, 0) / cells.length];
      const lm = (plan.landmarks ?? []).find((l) => inRect(mid2, l.rect));
      indoor.rooms.push({ cells, doors: [], windows: [], name: lm?.name ?? `실내 (${mid2[0].toFixed(0)}, ${mid2[1].toFixed(0)})` });
    }
  }
  const roomAt = new Map();
  indoor.rooms.forEach((rm, i) => rm.cells.forEach(([c, r]) => roomAt.set(cellKey(c, r), i)));

  // 구멍의 양쪽: 담이 가로선이면 (y 가 칸 눈금) 남북으로, 세로선이면 동서로 반 칸
  const sidesOf = (at) => (Math.abs(at[1] / S - Math.round(at[1] / S)) < 1e-6
    ? [[at[0], at[1] - 0.5], [at[0], at[1] + 0.5]]
    : [[at[0] - 0.5, at[1]], [at[0] + 0.5, at[1]]]);
  const bad = [];
  for (const h of [...(plan.doors ?? []).filter((d) => d.kind === "indoor").map((d) => ({ ...d, kind2: "문" })),
                   ...(plan.windows ?? []).map((w) => ({ ...w, kind2: "창" }))]) {
    const sides = sidesOf(h.at);
    const inside = sides.find((p) => isIndoor(p[0], p[1]));
    const outside = sides.find((p) => isRoad(p[0], p[1]));
    const i = inside ? roomAt.get(cellKey(...cellOf(inside[0], inside[1]))) : undefined;
    if (i === undefined || !outside) { bad.push(h.id); continue; }
    const dir = [outside[0] - inside[0], outside[1] - inside[1]];
    const rec = { ...h, inside, outside, front: [outside[0] + dir[0], outside[1] + dir[1]], back: [inside[0] - dir[0], inside[1] - dir[1]] };
    if (h.kind2 === "문") indoor.rooms[i].doors.push(rec);
    else indoor.rooms[i].windows.push(rec);
  }
  must("실내 출입구와 창은 바깥 길과 실내 사이에 있다", !bad.length,
    bad.length ? `아닌 것 ${bad.join(", ")}` : `출입구 ${indoor.rooms.reduce((a, rm) => a + rm.doors.length, 0)}개, 창 ${indoor.rooms.reduce((a, rm) => a + rm.windows.length, 0)}개`);
  must("출입구가 하나도 없는 방은 없다", !indoor.rooms.some((rm) => !rm.doors.length),
    indoor.rooms.filter((rm) => !rm.doors.length).map((rm) => rm.name).join(", ") || "없음");

  // 몫: 몸이 설 수 있는 바닥 가운데 실내 (3.6 의 walk_area 와 같은 셈)
  let freeAll = 0;
  let freeIn = 0;
  for (let k = 0; k < walkBlocked.length; k++) {
    if (walkBlocked[k]) continue;
    freeAll++;
    if (isIndoor(...walk.center(k))) freeIn++;
  }
  check("실내가 몸이 설 수 있는 바닥에서 차지하는 몫", freeAll ? (100 * freeIn) / freeAll : 0, T.indoor_share, "%", 1);
  rows.at(-1)[1] += ` (실내 ${(freeIn * WALK_CELL * WALK_CELL).toFixed(0)}m², 전체 ${(freeAll * WALK_CELL * WALK_CELL).toFixed(0)}m²)`;
  check("방의 수", indoor.rooms.length, T.indoor_rooms, "개", 0);
  const through = indoor.rooms.filter((rm) => rm.doors.length >= 2);
  const dead = indoor.rooms.filter((rm) => rm.doors.length === 1);
  check("지나갈 수 있는 방 (출입구 둘 이상)", through.length, T.indoor_through, "개", 0);
  if (through.length) rows.at(-1)[1] += ` (${through.map((rm) => rm.name).join(", ")})`;
  check("문이 하나뿐인 막힌 방", dead.length, T.indoor_dead, "개", 0);
  if (dead.length) rows.at(-1)[1] += ` (${dead.map((rm) => rm.name).join(", ")})`;

  // 지름길: 방 칸과 그 둘레 반 칸을 막고 두 출입구 앞 사이를 바깥으로 돌아 재어 본다.
  // 돌아가는 길이 4m 넘게 길어지는 짝만 지름길로 센다 (한 길에 문 둘이 난 옆방과 모퉁이 집은 짝이 아니다).
  // 그 가운데 두 출입구 앞이 평면도의 '이름 붙은 곳'(지점, 마당, 시작 자리, 갈래) 이고 서로 다른 곳인 짝만 '잇는 짝'
  // 으로 센다. 2026-11-02 에 짝의 수만 세었더니 네 짝이 모두 장터-장터, 가운데 마당-가운데 마당, 길-길,
  // 공격 시작-공격 시작 이었다. 모두 같은 곳에서 같은 곳으로 가니, 실내가 마당 한 귀퉁이를 자르는 데 그쳐
  // 저자가 말한 '실외만 걸어 다닌다' 가 풀리지 않는다 (docs/맵.md 3.15 의 '잇는 곳 세 짝 이상').
  const LINK_MIN = 4;
  const LANE_NEAR = 6; // 출입구 앞이 갈래의 길에서 이만큼 안에 있으면 그 갈래로 본다 (m, 길 폭 3~8m 의 반 남짓)
  // 길까지의 거리는 꺾인 점이 아니라 선분까지 잰다 (track 이 곧은 토막의 가운데 점을 버려,
  // 꺾인 점만 보면 긴 직선 구간의 가운데가 길에서 멀다고 읽힌다)
  const toSeg = ([x, y], [ax, ay], [bx, by]) => {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
  };
  const laneOf = (p) => {
    let best = null;
    for (const lr of laneRoutes) for (let i = 1; i < lr.pts.length; i++) {
      const d = toSeg(p, lr.pts[i - 1], lr.pts[i]);
      if (d <= LANE_NEAR && (!best || d < best.d)) best = { d, name: lr.ch.lane };
    }
    return best?.name ?? null;
  };
  const where2 = ([x, y]) => plan.sites.find((s) => inRect([x, y], s.rect))?.name
    ?? plan.areas.find((a) => inRect([x, y], a.rect))?.name ?? laneOf([x, y]) ?? "길";
  const pairKey = (l) => [l.from, l.to].sort().join(" - ");
  for (const rm of through) {
    const mask = new Uint8Array(walk.nx * walk.ny);
    for (const [c, r] of rm.cells) {
      const [i0, j0] = walk.toCell(c * S - 0.5, H - (r + 1) * S - 0.5);
      const [i1, j1] = walk.toCell(c * S + S + 0.5, H - r * S + 0.5);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) mask[walk.idx(i, j)] = 1;
    }
    for (let a = 0; a < rm.doors.length; a++) {
      const pa = nearestFree(rm.doors[a].front);
      const open2 = distances([pa]);
      const around = distances([pa], mask);
      for (let b = a + 1; b < rm.doors.length; b++) {
        const pb = nearestFree(rm.doors[b].front);
        const kb = walk.idx(...walk.toCell(pb[0], pb[1]));
        const dIn = open2.dist[kb];
        const dOut = around.dist[kb];
        const rec2 = { room: rm.name, from: where2(pa), to: where2(pb), gain: sec(dOut - dIn), longer: dOut - dIn, around: dOut, through: dIn };
        indoor.pairs.push(rec2);
        if (dOut - dIn > LINK_MIN) indoor.shortcuts.push(rec2);
        if (dOut - dIn > LINK_MIN && rec2.from !== rec2.to && rec2.from !== "길" && rec2.to !== "길") indoor.links.push(rec2);
      }
    }
  }
  const linkPairs = [...new Set(indoor.links.map(pairKey))];
  check("지나갈 수 있는 방이 잇는 서로 다른 곳의 짝", linkPairs.length, T.indoor_links, "짝", 0);
  rows.at(-1)[1] += ` (${linkPairs.join(", ") || "없음"}${indoor.shortcuts.length ? `. 4m 넘게 돌아가는 짝 ${indoor.shortcuts.length}: ${indoor.shortcuts.map((l) => `${l.room} ${wa(l.from)} ${l.to}`).join(", ")}` : ""})`;
  const gains = indoor.links.map((l) => l.gain);
  check("실내를 지나면 줄어드는 시간 (가장 적은 짝)", gains.length ? Math.min(...gains) : NaN, T.indoor_shortcut);
  check("실내를 지나면 줄어드는 시간 (가장 많은 짝)", gains.length ? Math.max(...gains) : NaN, T.indoor_shortcut);

  // 창: 창이 난 방의 수와, 창 안쪽 1m 에서 창으로 보이는 가장 긴 시야
  const withWindow = indoor.rooms.filter((rm) => rm.windows.length);
  check("창이 난 방", withWindow.length, T.indoor_window, "개", 0);
  let farWindow = { d: NaN };
  for (const rm of indoor.rooms) {
    for (const w of rm.windows) {
      // 창 구멍의 양 끝을 지나는 방향 사이만 쏜다. 그래야 문으로 나간 광선을 창 시야로 세지 않는다
      const half = (plan.decor?.window?.width ?? 1) / 2;
      const along = Math.abs(w.at[1] / plan.module - Math.round(w.at[1] / plan.module)) < 1e-6 ? [1, 0] : [0, 1];
      let best = 0;
      let at = null;
      for (let u = -half + 0.02; u <= half - 0.02; u += 0.04) {
        const gx = w.at[0] + along[0] * u;
        const gy = w.at[1] + along[1] * u;
        for (let a = 0; a < 360; a += 0.25) {
          const t = (a * Math.PI) / 180;
          const dx = Math.cos(t);
          const dy = Math.sin(t);
          // 눈은 창 안쪽 1m, 광선은 창 구멍의 한 점을 지나야 한다
          const ex = gx - w.back[0];
          const ey = gy - w.back[1];
          const len = Math.hypot(ex, ey);
          if (Math.abs((ex / len) * dy - (ey / len) * dx) > 0.02) continue;
          if ((ex / len) * dx + (ey / len) * dy < 0) continue;
          const d = ray(w.back[0], w.back[1], dx, dy);
          if (d <= best || d <= len) continue;
          best = d;
          at = [w.back[0], w.back[1], w.back[0] + dx * d, w.back[1] + dy * d];
        }
      }
      w.sight = best;
      if (!(farWindow.d >= best)) farWindow = { d: best, id: w.id, room: rm.name, at };
    }
  }
  // 상한은 창마다(어느 창도 저격 거리보다 멀리 보지 않는다), 하한은 방마다 가장 멀리 보는 창으로
  // (뒷담에 난 창은 짧게 보아도 되지만, 방마다 길을 지킬 창이 하나는 있어야 한다)
  const sights = indoor.rooms.flatMap((rm) => rm.windows.map((w) => w.sight)).filter((d) => d > 0);
  const best2 = indoor.rooms.filter((rm) => rm.windows.length).map((rm) => Math.max(...rm.windows.map((w) => w.sight)));
  check("창에서 보이는 가장 긴 시야 (창마다)", sights.length ? Math.max(...sights) : NaN, { min: null, max: T.window_sight.max, name: T.window_sight.name }, "m");
  if (farWindow.id) rows.at(-1)[1] += ` (${farWindow.room} ${farWindow.id})`;
  check("방마다 가장 멀리 보는 창", best2.length ? Math.min(...best2) : NaN, { min: T.window_sight.min, max: null, name: T.window_sight.name }, "m");

  // 방 하나의 넓이 (설계 단위인 칸 넓이)
  const areas2 = indoor.rooms.map((rm) => rm.cells.length * S * S);
  check("가장 작은 방의 넓이", areas2.length ? Math.min(...areas2) : NaN, T.room_area, "m²", 0);
  check("가장 큰 방의 넓이", areas2.length ? Math.max(...areas2) : NaN, T.room_area, "m²", 0);

  // 한 방 안에서 보이는 가장 긴 시야 (같은 방의 두 자리끼리. 먼 짝부터 보아 처음 보이는 짝에서 멈춘다).
  // 방과 방 사이를 재면 두 집의 문과 그 사이 바깥 길이 한 줄로 늘어선 자리에서 20m 를 넘는다. 그것은
  // 실내가 좁은지와 다른 것이고, 창과 문으로 내다보이는 거리는 창 시야 줄이 잰다 (2026-11-02)
  let inSight = indoor.rooms.length ? 0 : NaN;
  let inSightAt = null;
  for (const rm of indoor.rooms) {
    const pts = [];
    for (const [c, r] of rm.cells) {
      for (let y = H - (r + 1) * S + 0.5; y < H - r * S; y += 1) for (let x = c * S + 0.5; x < (c + 1) * S; x += 1) {
        if (!walkBlocked[walk.idx(...walk.toCell(x, y))]) pts.push([x, y]);
      }
    }
    const pairs = [];
    for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) pairs.push([a, b, Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1])]);
    pairs.sort((p, q) => q[2] - p[2]);
    for (const [a, b, d] of pairs) {
      if (d <= inSight) break;
      if (sees(pts[a], pts[b])) { inSight = d; inSightAt = [...pts[a], ...pts[b], rm.name]; break; }
    }
  }
  check("실내 안에서 보이는 가장 긴 시야", inSight, T.indoor_sight, "m");
  if (inSightAt) rows.at(-1)[1] += ` (${inSightAt[4]}, (${inSightAt[0]}, ${inSightAt[1]}) - (${inSightAt[2]}, ${inSightAt[3]}))`;

  // 출입구 폭과 천장 높이 (충돌과 세우기가 함께 읽는 값)
  const C2 = plan.collision ?? {};
  check("실내 출입구의 폭", indoor.rooms.length ? (C2.openHalfWidth ?? NaN) * 2 : NaN, T.indoor_door, "m", 2);
  check("실내 천장 높이", indoor.rooms.length ? (plan.decor?.ceiling?.z ?? NaN) : NaN, T.indoor_ceiling, "m", 2);
  indoor.windows = indoor.rooms.flatMap((rm) => rm.windows);
}

// ------------------------------------------------------------ 시야

// 주요 자리
const spots = [
  ...plan.sites.map((s) => ({ name: `${s.name} 가운데`, at: rectCenter(s.rect) })),
  { name: `${mid.name} 가운데`, at: rectCenter(mid.rect) },
  ...plan.chokepoints.map((c) => ({ name: `병목 ${c.name}`, at: [(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2] })),
  ...plan.spawns.map((s) => ({ name: `시작 ${s.id}`, at: s.at })),
];
let worstSpot = { d: 0 };
const spotRows = [];
for (const s of spots) {
  const [x, y] = nearestFree(s.at);
  let best = { d: 0, a: 0 };
  for (let a = 0; a < 360; a += SPOT_STEP_DEG) {
    const r = (a * Math.PI) / 180;
    const d = ray(x, y, Math.cos(r), Math.sin(r));
    if (d > best.d) best = { d, a: r };
  }
  spotRows.push([s.name, best.d]);
  if (best.d > worstSpot.d) worstSpot = { ...best, name: s.name, at: [x, y] };
}
check(`주요 자리에서 가장 긴 시야 (${worstSpot.name})`, worstSpot.d, T.spot_sight, "m");
draw.spot = worstSpot;

// 맵 어디서든 가장 긴 직선, 저격 직선
const long = [];
let longest = { len: 0 };
const dirs = [];
for (let a = 0; a < 180; a += LINE_STEP_DEG) dirs.push([Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180), a]);
for (let y = LINE_SAMPLE / 2; y < H; y += LINE_SAMPLE) {
  for (let x = LINE_SAMPLE / 2; x < W; x += LINE_SAMPLE) {
    const [i, j] = walk.toCell(x, y);
    if (walkBlocked[walk.idx(i, j)]) continue;
    for (const [dx, dy, a] of dirs) {
      const f = ray(x, y, dx, dy);
      const b = ray(x, y, -dx, -dy);
      const len = f + b;
      if (len < T.sniper_range.min) continue;
      const line = { len, a, p: [x - dx * b, y - dy * b], q: [x + dx * f, y + dy * f] };
      long.push(line);
      if (len > longest.len) longest = line;
    }
  }
}
check("맵 어디서든 가장 긴 직선", longest.len, T.longest_line, "m");
draw.longest = longest.len ? longest : null;

// 저격 직선을 갈래로 묶는다: 긴 것부터, 양 끝이 각각 앞 갈래의 양 끝에서 CLUSTER_END 안이면 같은 갈래
long.sort((u, v) => v.len - u.len);
const clusters = [];
const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= CLUSTER_END;
for (const l of long) {
  if (!clusters.some((c) => (near(l.p, c.p) && near(l.q, c.q)) || (near(l.p, c.q) && near(l.q, c.p)))) clusters.push(l);
}
check(`저격 직선 (${T.sniper_range.min}m 넘는) 갈래 수`, clusters.length, T.sniper_lines, "갈래", 0);
draw.lines = clusters;

// 두 시작 자리 사이 시야: 두 시작 영역의 몸이 설 수 있는 자리를 1m 간격으로 짝지어 본다
const samples = (rect) => {
  const out = [];
  for (let y = Math.floor(rect[1]) + 0.5; y < rect[3]; y += 1) for (let x = Math.floor(rect[0]) + 0.5; x < rect[2]; x += 1) {
    const [i, j] = walk.toCell(x, y);
    if (!walkBlocked[walk.idx(i, j)]) out.push([x, y]);
  }
  return out;
};
const sa = samples(area("attack_spawn").rect);
const sd = samples(area("defend_spawn").rect);
let spawnLines = 0;
for (const p of sa) for (const q of sd) if (sees(p, q)) spawnLines++;
check("두 시작 영역 사이에 보이는 짝", spawnLines, T.spawn_sight, "짝", 0);

// ------------------------------------------------------------ 출력

// 그림에 찍는 숫자는 자리수를 정해 찍는다. 그림을 한 번 그려 보고 사람이 읽는 글자(<text>)를 뒤져, 소수 셋 이상인
// 숫자가 있으면 떨어뜨린다 (좌표 같은 속성값은 보지 않는다). 2026-11-02 에 평면도 그림의 부제가
// '달리기 4.6000000000000005m/s' 로 찍혔다 (0.95 × 4.84 는 2 진수로 떨어지지 않는다)
const picWords = [...drawSvg().matchAll(/<text[^>]*>(.*?)<\/text>/gs)].map((m) => m[1].replace(/<[^>]*>/g, ""));
const longNums = picWords.filter((w) => /\d+\.\d{3,}/.test(w));
must("평면도 그림의 숫자에 긴 소수가 없다", !longNums.length, longNums.length ? longNums.slice(0, 3).join(" | ") : `글자 ${picWords.length}개`);

console.log(`평면도 검사: ${plan.name} (${MAP_FILE.replace(ROOT, "")}), 달리기 ${speed.toFixed(1)}m/s, 눈 높이 ${EYE}m`);
console.log(table(["항목", "잰 값", "목표 (docs/맵.md)", "결과"], rows));
console.log(`\n참고: 맨눈 머리 크기 ${T.sniper_range.min}m ${HEAD_PX(T.sniper_range.min).toFixed(1)}px, 가장 긴 직선 ${longest.len.toFixed(1)}m 에서 ${HEAD_PX(longest.len).toFixed(1)}px`);
console.log("\n갈래마다: " + laneStats.map((l) => `${l.site.name} ${l.ch.lane}(${l.ch.character ?? "-"}) 시야 ${l.sight.toFixed(1)}m, 폭 ${l.width.toFixed(1)}m, 꺾임 ${l.turns}, 지붕 ${l.roof.toFixed(0)}m, 구간 ${l.length.toFixed(0)}m, 가장 긴 시야 ${l.sightAt ? `(${l.sightAt.map((v) => v.toFixed(0)).join(", ")})` : "-"}`).join(" / "));
const xy = ([x, y]) => `(${x.toFixed(0)}, ${y.toFixed(0)})`;
console.log("저격 직선: " + clusters.map((c) => `${c.len.toFixed(1)}m ${xy(c.p)}-${xy(c.q)}`).join(", "));
console.log("실내 출입구 짝마다: " + (indoor.pairs.length ? indoor.pairs.map((l) => `${l.room} ${wa(l.from)} ${l.to}: 지나면 ${l.through.toFixed(1)}m, 돌면 ${Number.isFinite(l.around) ? l.around.toFixed(1) + "m" : "못 돔"}, ${Number.isFinite(l.longer) ? "+" + l.longer.toFixed(1) + "m " + l.gain.toFixed(1) + "초" : "-"}`).join(" / ") : "없음"));
console.log("실내 창마다: " + (indoor.windows.length ? indoor.windows.map((w) => `${w.id} ${w.sight?.toFixed(1) ?? "-"}m`).join(", ") : "없음"));
console.log("주요 자리마다 가장 긴 시야: " + spotRows.map(([n, d]) => `${n} ${d.toFixed(1)}m`).join(", "));

const OUT = makeOutDir("mapplan");
const svg = drawSvg();
writeFileSync(join(OUT, "평면도.svg"), svg);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ rows, spots: spotRows, clusters: clusters.map((c) => ({ len: c.len, p: c.p, q: c.q })) }, null, 2));
const docDir = join(ROOT, "docs", "맵");
if (flag("--doc")) {
  mkdirSync(docDir, { recursive: true });
  writeFileSync(join(docDir, "평면도.svg"), svg);
}
if (!flag("--no-png")) {
  const { browser, page } = await launch();
  const [w, h] = svg.match(/width="(\d+)" height="(\d+)"/).slice(1).map(Number);
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
  await page.screenshot({ path: join(OUT, "평면도.png") });
  if (flag("--doc")) await page.screenshot({ path: join(docDir, "평면도.png") });
  await browser.close();
}
console.log(`그림: ${OUT}`);
console.log(failed ? `\n목표 밖 ${failed}개` : "\n모두 목표 안");
exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");

// ------------------------------------------------------------ 그림

function drawSvg() {
  const S = 12; // 1m 당 픽셀
  const P = 24;
  const PANEL = 430;
  const X = (x) => (P + x * S).toFixed(1);
  const Y = (y) => (P + (H - y) * S).toFixed(1);
  const out = [];
  const width = W * S + 2 * P + PANEL;
  const shown = rows.filter(([label]) => !/^(담이|덩어리 |지붕 |바닥 |높이 |.*자리 다섯)/.test(label)).length;
  const height = Math.ceil(Math.max(H * S + 2 * P, P + 4 + 17 * 13 + 14 + shown * 15.5 + 20));
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-size="12">`);
  out.push(`<rect width="100%" height="100%" fill="#f7f3ea"/>`);

  // 바닥: 1m 칸마다 먼저 닿는 팀의 빛깔 (수비 파랑, 공격 주황, 1초 안으로 비슷하면 바탕색)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (inSolid(x + 0.5, y + 0.5)) continue;
    let da = Infinity;
    let dd = Infinity;
    for (let j = 0; j < 10; j++) for (let i = 0; i < 10; i++) {
      const k = walk.idx(x * 10 + i, y * 10 + j);
      if (walkBlocked[k]) continue;
      da = Math.min(da, attack.dist[k]);
      dd = Math.min(dd, defend.dist[k]);
    }
    let fill = "#ece2cc";
    if (Number.isFinite(da) && Number.isFinite(dd)) {
      const diff = sec(da) - sec(dd);
      const t = Math.min(1, Math.max(0, (Math.abs(diff) - 1) / 8));
      if (Math.abs(diff) >= 1) fill = diff > 0 ? mix("#ece2cc", "#9cc1e0", t) : mix("#ece2cc", "#f0b07a", t);
      else fill = "#fbf8f0";
    }
    out.push(`<rect x="${X(x)}" y="${Y(y + 1)}" width="${S}" height="${S}" fill="${fill}"/>`);
  }
  // 건물 덩어리
  plan.layout.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === "#") out.push(`<rect x="${X(c * plan.module)}" y="${Y(H - r * plan.module)}" width="${plan.module * S}" height="${plan.module * S}" fill="#b8a888"/>`);
    // 1층 실내 (docs/맵.md 3.15): 덩어리보다 어둡고 바깥 길보다 짙은 빛깔
    if (ch === "o") out.push(`<rect x="${X(c * plan.module)}" y="${Y(H - r * plan.module)}" width="${plan.module * S}" height="${plan.module * S}" fill="#8d7a5e"/>`);
  }));
  // 1m 눈금 (10m 마다 굵게)
  for (let v = 0; v <= W; v += 10) out.push(`<line x1="${X(v)}" y1="${Y(0)}" x2="${X(v)}" y2="${Y(H)}" stroke="#00000014"/><text x="${X(v)}" y="${Y(0) - -14}" text-anchor="middle" fill="#8a7d66" font-size="10">${v}</text>`);
  for (let v = 0; v <= H; v += 10) out.push(`<line x1="${X(0)}" y1="${Y(v)}" x2="${X(W)}" y2="${Y(v)}" stroke="#00000014"/><text x="${P - 4}" y="${Number(Y(v)) + 3}" text-anchor="end" fill="#8a7d66" font-size="10">${v}</text>`);
  // 영역
  const rect = ([x0, y0, x1, y1], attrs) => `<rect x="${X(x0)}" y="${Y(y1)}" width="${(x1 - x0) * S}" height="${(y1 - y0) * S}" ${attrs}/>`;
  for (const s of plan.sites) {
    out.push(rect(s.rect, `fill="#d6453d22" stroke="#c0392b" stroke-width="2.5"`));
    // 이름과 성격은 지점 안에서 상자, 건물, 병목, 가장자리와 가장 먼 빈자리에
    const mids = plan.chokepoints.map((c) => [(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2]);
    const rectDist = ([x, y], [x0, y0, x1, y1]) => Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
    let best = { score: -1, at: rectCenter(s.rect) };
    for (let y = s.rect[1] + 1.5; y <= s.rect[3] - 1.5; y += 0.5) for (let x = s.rect[0] + 2.5; x <= s.rect[2] - 2.5; x += 0.5) {
      const score = Math.min(
        ...plan.crates.map((c) => Math.hypot(c.at[0] - x, (c.at[1] - y) * 1.6)),
        ...(plan.landmarks ?? []).map((lm) => rectDist([x, y], lm.rect) * 1.6),
        ...mids.map(([mx, my]) => Math.hypot(mx - x, my - y)),
        (y - s.rect[1]) * 1.6, (s.rect[3] - y) * 1.6, (x - s.rect[0]) * 0.8, (s.rect[2] - x) * 0.8,
      );
      if (score > best.score) best = { score, at: [x, y] };
    }
    const [lx, ly] = best.at;
    const kindLabel = { wide: "넓은 지점", tight: "좁은 지점" }[s.character];
    out.push(`<text x="${X(lx)}" y="${Number(Y(ly)) + 2}" text-anchor="middle" font-size="16" font-weight="700" fill="#a93226" stroke="#fff" stroke-width="3" paint-order="stroke">${s.name}</text>`);
    if (kindLabel) out.push(`<text x="${X(lx)}" y="${Number(Y(ly)) + 15}" text-anchor="middle" font-size="11" fill="#a93226" stroke="#fff" stroke-width="3" paint-order="stroke">${kindLabel}</text>`);
  }
  out.push(rect(mid.rect, `fill="none" stroke="#6c3483" stroke-width="2" stroke-dasharray="6 4"`));
  out.push(`<text x="${X(mid.rect[2]) - -4}" y="${Number(Y(mid.rect[1])) - 4}" font-size="13" font-weight="700" fill="#6c3483" stroke="#fff" stroke-width="3" paint-order="stroke">${mid.name}</text>`);
  const teamColor = { attack: "#d35400", defend: "#1f5f99" };
  for (const team of ["attack", "defend"]) {
    const a = area(`${team}_spawn`);
    out.push(rect(a.rect, `fill="${teamColor[team]}1f" stroke="${teamColor[team]}" stroke-width="2"`));
    // 이름은 영역 밖에 (공격은 아래, 수비는 위)
    out.push(`<text x="${X(a.rect[0])}" y="${team === "attack" ? Number(Y(a.rect[1])) + 16 : Number(Y(a.rect[3])) - 6}" font-size="13" font-weight="700" fill="${teamColor[team]}">${a.name}</text>`);
  }
  // 담과 상자
  for (const w of plan.walls) out.push(`<line x1="${X(w.from[0])}" y1="${Y(w.from[1])}" x2="${X(w.to[0])}" y2="${Y(w.to[1])}" stroke="#4a3b28" stroke-width="2.2" stroke-linecap="square"/>`);
  for (const cr of plan.crates) {
    const h = cr.size / 2;
    const c = Math.cos(((cr.yaw ?? 0) * Math.PI) / 180);
    const s = Math.sin(((cr.yaw ?? 0) * Math.PI) / 180);
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => `${X(cr.at[0] + c * u * h - s * v * h)},${Y(cr.at[1] + s * u * h + c * v * h)}`);
    const tall = (cr.z ?? 0) + cr.size >= EYE;
    out.push(`<polygon points="${pts.join(" ")}" fill="${tall ? "#5b3a1e" : "#9a6a3c"}" stroke="#3b2612" stroke-width="0.8"/>`);
  }
  // 지붕 덮인 길: 빗금
  out.push(`<defs><pattern id="roof" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="#6b4f2a33"/><line x1="0" y1="0" x2="0" y2="7" stroke="#6b4f2a" stroke-width="2"/></pattern></defs>`);
  for (const rf of plan.roofs ?? []) out.push(rect(rf.rect, `fill="url(#roof)" stroke="#6b4f2a" stroke-width="1"`));
  // 실내 출입구(속을 채운 동그라미)와 뚫린 창(빈 동그라미)
  for (const d of (plan.doors ?? []).filter((d) => d.kind === "indoor")) out.push(`<circle cx="${X(d.at[0])}" cy="${Y(d.at[1])}" r="3.2" fill="#2f6f3f"/>`);
  for (const w of plan.windows ?? []) out.push(`<circle cx="${X(w.at[0])}" cy="${Y(w.at[1])}" r="3" fill="#f7f3ea" stroke="#2f6f3f" stroke-width="1.6"/>`);
  // 병목
  for (const ch of plan.chokepoints) {
    out.push(`<line x1="${X(ch.from[0])}" y1="${Y(ch.from[1])}" x2="${X(ch.to[0])}" y2="${Y(ch.to[1])}" stroke="#e1b12c" stroke-width="5" stroke-linecap="round" opacity="0.9"/>`);
  }
  for (const ch of plan.chokepoints) {
    const vertical = ch.from[0] === ch.to[0];
    const [mx, my] = [(ch.from[0] + ch.to[0]) / 2, (ch.from[1] + ch.to[1]) / 2];
    out.push(`<text x="${Number(X(mx)) + (vertical ? 6 : 0)}" y="${Number(Y(my)) + (vertical ? 4 : ch.lane ? -7 : 14)}" font-size="10" text-anchor="${vertical ? "start" : "middle"}" fill="#7a5c00" stroke="#fff" stroke-width="2.5" paint-order="stroke">${ch.name}</text>`);
  }
  // 저격 직선과 가장 긴 직선
  for (const l of draw.lines) out.push(`<line x1="${X(l.p[0])}" y1="${Y(l.p[1])}" x2="${X(l.q[0])}" y2="${Y(l.q[1])}" stroke="#c0392b" stroke-width="1.2" stroke-dasharray="3 3" opacity="0.8"/>`);
  if (draw.longest) {
    const l = draw.longest;
    out.push(`<line x1="${X(l.p[0])}" y1="${Y(l.p[1])}" x2="${X(l.q[0])}" y2="${Y(l.q[1])}" stroke="#c0392b" stroke-width="2.5" stroke-dasharray="8 4"/>`);
  }
  // 길과 도착 시간
  for (const r of draw.routes) {
    const col = teamColor[r.team];
    out.push(`<polyline points="${r.pts.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ")}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" opacity="0.85"/>`);
    const [ex, ey] = r.pts.at(-1);
    out.push(`<circle cx="${X(ex)}" cy="${Y(ey)}" r="3.5" fill="${col}"/>`);
    out.push(`<text x="${Number(X(ex)) + 5}" y="${Number(Y(ey)) + (r.team === "attack" ? 14 : -6)}" font-size="12" font-weight="700" fill="${col}" stroke="#fff" stroke-width="3" paint-order="stroke">${r.label}</text>`);
  }
  // 갈래 이름과 성격 (갈래 구간의 가운데)
  const charLabel = { open: "트인 갈래", tight: "좁은 갈래", normal: "보통" };
  for (const l of laneStats) {
    if (!l.seg.length || l.ch.character === "normal") continue;
    const [x, y] = l.seg[Math.floor(l.seg.length * 0.45)];
    out.push(`<text x="${Number(X(x)) + 8}" y="${Y(y)}" font-size="12" font-weight="700" fill="#7b2d00" stroke="#fff" stroke-width="3" paint-order="stroke">${l.ch.lane} (${charLabel[l.ch.character]})</text>`);
  }
  // 시작 자리
  for (const s of plan.spawns) out.push(`<circle cx="${X(s.at[0])}" cy="${Y(s.at[1])}" r="4.5" fill="#fff" stroke="${teamColor[s.team]}" stroke-width="2.2"/>`);
  // 북쪽 표시
  out.push(`<text x="${X(W) - 10}" y="${P + 14}" text-anchor="end" font-size="12" fill="#5a4a35">↑ 북</text>`);

  // 오른쪽 설명
  const px = W * S + 2 * P + 8;
  let py = P + 4;
  const text = (s, opts = "") => {
    out.push(`<text x="${px}" y="${py}" ${opts}>${s}</text>`);
    py += 17;
  };
  text(`${plan.name} 평면도`, `font-size="20" font-weight="700" fill="#3b2f20"`);
  text(`${W}m × ${H}m, 칸 ${plan.module}m, 달리기 ${speed.toFixed(1)}m/s`, `fill="#6b5d48"`);
  py += 6;
  const key = (color, label, kind = "line") => {
    out.push(kind === "line" ? `<line x1="${px}" y1="${py - 4}" x2="${px + 22}" y2="${py - 4}" stroke="${color}" stroke-width="3"/>` : `<rect x="${px}" y="${py - 11}" width="22" height="11" fill="${color}"/>`);
    out.push(`<text x="${px + 30}" y="${py}">${label}</text>`);
    py += 17;
  };
  key(teamColor.attack, "공격 팀의 길과 닿는 시간 (갈래마다)");
  key(teamColor.defend, "수비 팀의 길과 닿는 시간");
  key("#e1b12c", "병목 (지점으로 들어가는 길목)");
  key("#c0392b", `저격 직선 (${T.sniper_range.min}m 넘음), 굵은 것이 가장 긴 직선`);
  key("#f0b07a", "공격이 1초 넘게 먼저 닿는 바닥", "box");
  key("#9cc1e0", "수비가 1초 넘게 먼저 닿는 바닥", "box");
  key("#fbf8f0", "두 팀이 1초 안으로 함께 닿는 바닥", "box");
  key("#5b3a1e", "눈 높이를 가리는 상자 (쌓은 것)", "box");
  key("#9a6a3c", "몸만 가리는 상자 (1.2m 이하)", "box");
  key("url(#roof)", "지붕 덮인 길", "box");
  key("#8d7a5e", "1층 실내", "box");
  key("#2f6f3f", "실내 출입구 (속 빈 것은 뚫린 창)", "box");
  py += 8;
  for (const [label, value, target, result] of rows) {
    if (/^(담이|덩어리 |지붕 |바닥 |높이 |.*자리 다섯)/.test(label)) continue;
    const bad = result !== "통과";
    // 값 뒤에 붙인 이름 나열(지나갈 수 있는 방, 지름길 짝 …)은 그림에서 잘라 낸다. 그대로 두면
    // 표 칸을 넘어 왼쪽 그림 위로 삐져나가 글자가 겹친다 (2026-11-02)
    const short = String(value).replace(/\s*\(.*$/, "");
    out.push(`<text x="${px}" y="${py}" font-size="11.5" fill="${bad ? "#c0392b" : "#3b2f20"}">${esc(label)}</text>`);
    out.push(`<text x="${px + PANEL - 30}" y="${py}" font-size="11.5" text-anchor="end" fill="${bad ? "#c0392b" : "#3b2f20"}" font-weight="700">${esc(short)} <tspan font-weight="400" fill="#8a7d66">(${esc(target)})</tspan></text>`);
    py += 15.5;
  }
  out.push("</svg>");
  return out.join("\n");
}

function mix(a, b, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
}
