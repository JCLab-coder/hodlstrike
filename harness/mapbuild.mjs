// 세우기 검사 (기획서 2-2-3): 세운 맵(assets/map_byeotgol.glb)이 평면도(maps/byeotgol.json)와 같은지 잰다.
//  - 막힘 지도: 세운 glb 를 발 높이와 눈 높이에서 잘라 위에서 본 막힘 지도를 만들고,
//    평면도의 충돌 상자(client/src/sim/collision.js 의 buildColliders)로 만든 막힘 지도와 칸마다 견준다.
//    자른다는 것은 칸 가운데에서 아래로 광선을 쏴, 지나는 면마다 아래를 보면 +1, 위를 보면 -1 을 더하는 것이다.
//    그 합이 그 자리를 덮은 덩어리의 수다 (한 덩이 속이면 1, 밖이면 0). 1 이상이면 막힌 자리로 친다.
//    홀짝만 세면 담과 모서리 기둥처럼 겹쳐 놓인 조각이 서로 지워지고, 바로 아래 면만 보면
//    낮은 상자가 높은 담에 걸친 자리를 빈 자리로 본다. 부호를 더하면 둘 다 맞는다.
//  - 문과 길목: 평면도의 병목(chokepoints)마다 그 선 위가 발 높이에서 뚫려 있는지.
//  - 높이: 담 칸마다 세운 담의 꼭대기가 평면도의 층 수 x 층 높이 + 갓돌과 맞는지 (그보다 한 층 위에 있는
//    전깃줄 같은 것은 담이 아니라서 세지 않는다).
//  - 크기: 맵 파일 용량과 삼각형 수.
// 목표는 docs/맵.md 3.7 의 '세우기 목표' 표에서 읽는다. 표를 고치면 검사도 바뀐다.
//
//   cd harness && npm run mapbuild              # 표 출력, 하나라도 넘으면 종료 코드 1
// //   cd harness && npm run mapbuild -- --png     # 두 막힘 지도와 어긋난 칸을 그림으로 (harness-output/)
//   cd harness && npm run mapbuild -- <다른.glb>  # 다른 맵 파일을 잰다 (일부러 틀리게 세운 판)

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { PLAYER } from "../client/src/config.js";
import { buildColliders } from "../client/src/sim/collision.js";
import { launch, makeOutDir, ROOT, table } from "./lib.mjs";

const PLAN = join(ROOT, "maps", "byeotgol.json");
// 잴 맵. 이름으로 준 길이 있으면 그것을 잰다 (일부러 틀리게 세운 판을 재 보려고)
const given = process.argv.slice(2).find((a) => a.endsWith(".glb"));
const GLB = given ? (given.startsWith("/") ? given : join(ROOT, given)) : join(ROOT, "assets", "map_byeotgol.glb");
const DOC = join(ROOT, "docs", "맵.md");

const CELL = 0.1; // 막힘 지도 한 칸 (m). 담 두께(0.1m)를 볼 수 있을 만큼 촘촘해야 한다
const FOOT = 0.9; // 발 높이로 자르는 높이 (무릎 위, 1.2m 상자에 막히는 높이)
const EYE = PLAYER.eyeHeight; // 눈 높이
const CAP_H = 0.5; // 담 꼭대기 갓돌의 높이
const TOL = 0.05; // 높이 어긋남을 봐 주는 범위 (m)

const plan = JSON.parse(readFileSync(PLAN, "utf8"));
const [W, H] = plan.size;
const S = plan.module;
const ROW_H = plan.rowHeight ?? 2.4;

// ------------------------------------------------------------ 목표 읽기

function readTargets(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/맵.md 에 '${name}' 표가 없다`);
  const out = {};
  for (const line of m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2)) {
    const [label, key, min, max] = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]/g, "")));
    out[key.replace(/`/g, "")] = { name: label, min: num(min), max: num(max) };
  }
  return out;
}
const md = readFileSync(DOC, "utf8");
const T = { ...readTargets(md, "세우기 목표"), ...readTargets(md, "장식 목표") };
for (const k of ["build_foot", "build_eye", "build_choke", "build_rows", "build_mb", "build_tris",
                 "decor_blank", "decor_storey", "decor_same", "decor_roof", "decor_indoor"]) {
  if (!T[k]) throw new Error(`docs/맵.md 의 세우기 목표 또는 장식 목표 표에 '${k}' 줄이 없다`);
}
// 세우기가 남긴 '어느 칸에 무엇을 놓았는지'. 없으면 장식이 하나도 없는 것으로 친다
const BUILT = join(ROOT, "docs", "맵", "세운맵.json");
const built = existsSync(BUILT) ? JSON.parse(readFileSync(BUILT, "utf8")) : { walls: {}, note: "아직 장식이 없다" };

// ------------------------------------------------------------ glb 읽기

function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("glb 가 아니다");
  let at = 12;
  let json = null;
  let bin = null;
  while (at < buf.length) {
    const len = buf.readUInt32LE(at);
    const type = buf.readUInt32LE(at + 4);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data));
    if (type === 0x004e4942) bin = data;
    at += 8 + len + ((4 - (len % 4)) % 4);
  }
  return { json, bin };
}

const TYPE_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };

function readAccessor(g, bin, i) {
  const acc = g.accessors[i];
  const [Arr, size] = COMP[acc.componentType];
  const n = TYPE_SIZE[acc.type];
  const view = g.bufferViews[acc.bufferView];
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = view.byteStride ?? size * n;
  const out = new Float64Array(acc.count * n);
  for (let k = 0; k < acc.count; k++) {
    const a = new Arr(bin.buffer, bin.byteOffset + base + k * stride, n);
    for (let c = 0; c < n; c++) out[k * n + c] = a[c];
  }
  return out;
}

function mul(a, b) {
  const o = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
    let v = 0;
    for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = v;
  }
  return o;
}
function nodeMatrix(n) {
  if (n.matrix) return Float64Array.from(n.matrix);
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  const [qx, qy, qz, qw] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const r = [
    1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw),
    2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw),
    2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy),
  ];
  return Float64Array.from([
    r[0] * sx, r[1] * sx, r[2] * sx, 0, r[3] * sy, r[4] * sy, r[5] * sy, 0,
    r[6] * sz, r[7] * sz, r[8] * sz, 0, tx, ty, tz, 1,
  ]);
}

/** glb 의 삼각형을 모두 평면도 좌표(x 동, y 북, z 위, 미터)로 돌려준다. glTF 는 y 가 위라 되돌린다. */
function trianglesOf(path) {
  const { json: g, bin } = readGlb(path);
  const tris = [];
  const walk = (idx, parent) => {
    const n = g.nodes[idx];
    const m = mul(parent, nodeMatrix(n));
    if (n.mesh !== undefined) {
      for (const prim of g.meshes[n.mesh].primitives) {
        const pos = readAccessor(g, bin, prim.attributes.POSITION);
        const idxs = prim.indices !== undefined ? readAccessor(g, bin, prim.indices) : null;
        const count = idxs ? idxs.length : pos.length / 3;
        const at = (k) => {
          const v = (idxs ? idxs[k] : k) * 3;
          const x = pos[v], y = pos[v + 1], z = pos[v + 2];
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          return [wx, -wz, wy]; // glTF(y 위) -> 평면도(z 위)
        };
        for (let k = 0; k + 2 < count; k += 3) tris.push([at(k), at(k + 1), at(k + 2)]);
      }
    }
    for (const c of n.children ?? []) walk(c, m);
  };
  const eye = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  for (const r of g.scenes[g.scene ?? 0].nodes) walk(r, eye);
  return tris;
}

// ------------------------------------------------------------ 막힘 지도

const NX = Math.round(W / CELL);
const NY = Math.round(H / CELL);
// 칸 가운데는 2m 조각의 모서리와 대각선 위에 정확히 놓여 면이 두 번 세어진다. 아주 조금 비켜서 잰다
const JITTER = [0.0137, 0.0071];
const cellXY = (i, j) => [i * CELL + CELL / 2 + JITTER[0], j * CELL + CELL / 2 + JITTER[1]];

/** 세운 것: 칸 가운데 바로 아래 면이 아래를 보면 덩어리 속 */
function builtMap(tris, h) {
  // 위에서 보아 넓이가 있는 면만 쓴다 (세로 면은 선이라 광선이 지나지 않는다)
  const flat = [];
  for (const t of tris) {
    const [a, b, c] = t;
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < 1e-9) continue;
    if (Math.min(a[2], b[2], c[2]) > h) continue; // 자른 높이보다 모두 위면 아래에 없다
    const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); // 면이 보는 쪽 (위 + / 아래 -)
    flat.push([a, b, c, d, nz]);
  }
  const buckets = new Map(); // 1m 칸마다 그 칸에 걸치는 면
  for (let n = 0; n < flat.length; n++) {
    const [a, b, c] = flat[n];
    for (let bi = Math.floor(Math.min(a[0], b[0], c[0])); bi <= Math.floor(Math.max(a[0], b[0], c[0])); bi++) {
      for (let bj = Math.floor(Math.min(a[1], b[1], c[1])); bj <= Math.floor(Math.max(a[1], b[1], c[1])); bj++) {
        const k = bi * 4096 + bj;
        let list = buckets.get(k);
        if (!list) buckets.set(k, (list = []));
        list.push(n);
      }
    }
  }
  const out = new Uint8Array(NX * NY);
  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      const [x, y] = cellXY(i, j);
      const list = buckets.get(Math.floor(x) * 4096 + Math.floor(y));
      if (!list) continue;
      let inside = 0;
      for (const n of list) {
        const [a, b, c, d, nz] = flat[n];
        const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
        if (l1 < 0) continue;
        const l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
        if (l2 < 0) continue;
        const l3 = 1 - l1 - l2;
        if (l3 < 0) continue;
        const z = l1 * a[2] + l2 * b[2] + l3 * c[2];
        if (z >= h) continue;
        inside += nz < 0 ? 1 : -1;
      }
      if (inside >= 1) out[j * NX + i] = 1;
    }
  }
  return out;
}

/** 평면도: 게임이 쓰는 충돌 상자가 그 높이에 걸치면 막힌 곳 (모서리 기둥과 장식까지 2-2-6 에서 들어왔다) */
function planMap(h) {
  const boxes = buildColliders(plan).filter((b) => b.zMin <= h && b.zMax >= h);
  const out = new Uint8Array(NX * NY);
  for (const b of boxes) {
    const cos = Math.cos(-(b.yaw ?? 0));
    const sin = Math.sin(-(b.yaw ?? 0));
    const reach = Math.hypot(b.hx, b.hy);
    const i0 = Math.max(0, Math.floor((b.cx - reach) / CELL));
    const i1 = Math.min(NX - 1, Math.floor((b.cx + reach) / CELL));
    const j0 = Math.max(0, Math.floor((b.cy - reach) / CELL));
    const j1 = Math.min(NY - 1, Math.floor((b.cy + reach) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const [x, y] = cellXY(i, j);
        const dx = x - b.cx;
        const dy = y - b.cy;
        if (Math.abs(dx * cos - dy * sin) <= b.hx && Math.abs(dx * sin + dy * cos) <= b.hy) out[j * NX + i] = 1;
      }
    }
  }
  return out;
}

const inRect0 = (x, y, r) => x > r[0] && x < r[2] && y > r[1] && y < r[3];
// 배치의 글자 ( '#' 덩어리, '.' 바깥 길, 'o' 1층 실내. 맵 밖은 덩어리, docs/맵.md 3.15)
const charAt0 = (x, y) => (x < 0 || y < 0 || x > W || y > H ? "#" : plan.layout[Math.floor((H - y) / S)]?.[Math.floor(x / S)] ?? "#");
const inBlock0 = (x, y) => charAt0(x, y) !== ".";
const rowsAt0 = (x, y) => (plan.heights ?? []).find((h) => inRect0(x, y, h.rect))?.rows ?? (plan.wallRows ?? 2);

// ------------------------------------------------------------ 재기

const tris = trianglesOf(GLB);
const rows = [];
let failed = 0;
const check = (label, value, t, unit = "", digits = 0) => {
  const ok = Number.isFinite(value) && (t.min === null || value >= t.min - 1e-9) && (t.max === null || value <= t.max + 1e-9);
  if (!ok) failed++;
  const range = t.min !== null && t.max !== null ? `${t.min}~${t.max}${unit}` : t.max !== null ? `${t.max}${unit} 이하` : `${t.min}${unit} 이상`;
  rows.push([label, `${value.toFixed(digits)}${unit}`, range, ok ? "통과" : "넘음"]);
};

const diffs = {};
for (const [name, h, key] of [["발 높이", FOOT, "build_foot"], ["눈 높이", EYE, "build_eye"]]) {
  const built = builtMap(tris, h);
  const want = planMap(h);
  const bad = [];
  for (let k = 0; k < built.length; k++) {
    if (built[k] !== want[k]) bad.push([(k % NX) * CELL + CELL / 2, Math.floor(k / NX) * CELL + CELL / 2, built[k] ? "더 막힘" : "덜 막힘"]);
  }
  diffs[key] = { name, h, built, want, bad };
  check(`${name}(${h}m)에서 평면도와 어긋난 칸`, bad.length, T[key], "칸");
}

// 병목: 선 위를 0.25m 마다 보아 발 높이에서 뚫려 있어야 한다
const blocked = diffs.build_foot.built;
const shut = [];
for (const ch of plan.chokepoints) {
  const [ax, ay] = ch.from;
  const [bx, by] = ch.to;
  const len = Math.hypot(bx - ax, by - ay);
  let open = 0;
  const n = Math.max(2, Math.round(len / 0.25));
  for (let k = 1; k < n; k++) {
    const x = ax + ((bx - ax) * k) / n;
    const y = ay + ((by - ay) * k) / n;
    const i = Math.min(NX - 1, Math.floor(x / CELL));
    const j = Math.min(NY - 1, Math.floor(y / CELL));
    if (!blocked[j * NX + i]) open++;
  }
  if (open < n - 1 - 2) shut.push(`${ch.name} (뚫린 곳 ${open}/${n - 1})`);
}
check(`병목이 막힌 것 (${plan.chokepoints.length}개 가운데)`, shut.length, T.build_choke, "개");

// 높이: 담 칸마다 세운 꼭대기가 층 수 x 층 높이 + 갓돌과 맞아야 한다
const inBlock = inBlock0;
const rowsAt = rowsAt0;
const topAt = (x, y, limit = Infinity) => {
  let top = -Infinity;
  for (const [a, b, c] of tris) {
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
    const l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
    const l3 = 1 - l1 - l2;
    if (l1 < 0 || l2 < 0 || l3 < 0) continue;
    const z = l1 * a[2] + l2 * b[2] + l3 * c[2];
    if (z < limit) top = Math.max(top, z);
  }
  return top;
};
// 담 구간마다 2m 칸 목록 (세우기 스크립트와 같은 규칙)
const faces = [];
for (const w of plan.walls) {
  const [ax, ay] = w.from;
  const [bx, by] = w.to;
  const len = Math.hypot(bx - ax, by - ay);
  const dx = (bx - ax) / len;
  const dy = (by - ay) / len;
  const seg = [];
  for (let i = 0; i < Math.round(len / S); i++) {
    const cx = ax + dx * (S * i + S / 2);
    const cy = ay + dy * (S * i + S / 2);
    const sides = [[cx - dy * 0.5, cy + dx * 0.5], [cx + dy * 0.5, cy - dx * 0.5]];
    // 담 높이는 덩어리 쪽에서 읽는다 (덩어리가 없으면 실내 쪽). 충돌과 세우기가 쓰는 규칙과 같아야 한다
    const [bxk, byk] = sides.find(([x, y]) => charAt0(x, y) === "#") ?? sides.find(([x, y]) => charAt0(x, y) === "o") ?? sides[0];
    seg.push({ cx, cy, rows: rowsAt(bxk, byk), key: `${cx},${cy}` });
  }
  faces.push(seg);
}
const wrongRows = [];
for (const seg of faces) {
  for (const c of seg) {
    const want = c.rows * ROW_H + CAP_H;
    // 담 꼭대기보다 한 층 가까이 위에 있는 것(전깃줄 같은)은 담이 아니다. 담이 한 층 어긋나면 3m 차이라 그대로 잡힌다
    const got = topAt(c.cx + JITTER[0] * 0.3, c.cy + JITTER[1] * 0.3, want + 1.0);
    if (!(Math.abs(got - want) <= TOL)) wrongRows.push(`(${c.cx.toFixed(0)}, ${c.cy.toFixed(0)}) 세운 ${got.toFixed(2)}m, 평면도 ${want.toFixed(2)}m`);
  }
}
check("담 높이가 평면도의 층 수와 어긋난 칸", wrongRows.length, T.build_rows, "칸");

// ------------------------------------------------------------ 마을로 보이는가 (docs/맵.md 3.8)

const at = (key) => built.walls?.[key] ?? {};
// 세우기가 칸마다 적은 '장식이 향하는 쪽'. 없는 기록이면 장식 셈이 모두 거짓이 되므로 바로 멈춘다
if (Object.keys(built.walls ?? {}).length && !Object.values(built.walls).some((d) => d.face)) {
  throw new Error("docs/맵/세운맵.json 에 칸마다의 'face'(장식이 향하는 쪽)가 없다. blender/build_byeotgol.py 를 다시 돌린다");
}
let blank = 0;
let sameRun = 0;
const dullFaces = [];
for (const seg of faces) {
  let run = 0;
  let matRun = 0;
  let lastMat = null;
  const storeys = {};
  let roadLen = 0;
  let roadRows = 0;
  for (const c of seg) {
    const d = at(c.key);
    // 방 안쪽을 향한 칸은 길에서 보이지 않는다. 3.8 은 '길에서 보는 마을' 을 재므로 빼고,
    // 이어지던 민무늬 줄은 거기서 끊는다 (그 칸이 길에서 보이는 줄의 가운데를 잇지 않는다)
    if (d.face === "indoor") {
      run = 0;
      matRun = 0;
      lastMat = null;
      continue;
    }
    roadLen += S;
    roadRows = Math.max(roadRows, c.rows);
    const plain = !(d.windows?.length || d.door || d.sign || d.awning);
    run = plain ? run + S : 0;
    blank = Math.max(blank, run);
    const mat = d.material ?? "-";
    matRun = mat === lastMat ? matRun + S : S;
    lastMat = mat;
    sameRun = Math.max(sameRun, matRun);
    for (const st of d.windows ?? []) storeys[st] = true;
    if (d.door) storeys[0] = true;
  }
  if (roadLen >= 6) {
    const missing = [];
    for (let st = 0; st < roadRows; st++) if (!storeys[st]) missing.push(st + 1);
    if (missing.length) dullFaces.push(`(${seg[0].cx.toFixed(0)}, ${seg[0].cy.toFixed(0)}) ${roadLen}m, ${missing.join("")}층`);
  }
}
check("민무늬로 이어지는 가장 긴 담", blank, T.decor_blank, "m");
check("층이 읽히지 않는 담 면", dullFaces.length, T.decor_storey, "면");
check("같은 재질이 이어지는 가장 긴 담", sameRun, T.decor_same, "m");

// 방 안은 방답게 (docs/맵.md 3.16). 방 안쪽을 향한 면에 바깥 장식(덧문, 간판, 차양)이 붙으면
// 방 안이 길처럼 보인다. 세운 기록에서 그 수를 센다 (뚫린 창과 출입구, 담 아래 띠는 센 것에 들지 않는다)
let indoorDecor = 0;
const indoorSpots = [];
for (const [key, d] of Object.entries(built.walls ?? {})) {
  if (d.face !== "indoor") continue;
  const kinds = [d.shutters?.length ? `덧문 ${d.shutters.length}` : null, d.sign ? "간판" : null, d.awning ? "차양" : null].filter(Boolean);
  if (!kinds.length) continue;
  indoorDecor += (d.shutters?.length ?? 0) + (d.sign ? 1 : 0) + (d.awning ? 1 : 0);
  indoorSpots.push(`(${key}) ${kinds.join(", ")}`);
}
check("방 안쪽을 향한 면에 붙은 바깥 장식 (덧문, 간판, 차양)", indoorDecor, T.decor_indoor, "개");

// 지붕 없는 건물 칸: 덩어리 칸 가운데 그 위에 아무것도 없는 칸
let noRoof = 0;
for (let r = 0; r < plan.layout.length; r++) {
  for (let c = 0; c < plan.layout[r].length; c++) {
    if (plan.layout[r][c] === ".") continue;
    const x = c * S + S / 2 + JITTER[0];
    const y = H - r * S - S / 2 + JITTER[1];
    if (x > W || y > H) continue;
    if (!Number.isFinite(topAt(x, y))) noRoof++;
  }
}
check("지붕 없는 건물 칸의 넓이", noRoof * S * S, T.decor_roof, "m²");

check("맵 파일 용량", statSync(GLB).size / 1e6, T.build_mb, "MB", 2);
check("맵 삼각형", tris.length, T.build_tris, "개");

console.log(`세우기 검사: ${plan.name} (${W}m x ${H}m), 세운 맵 ${relative(ROOT, GLB)}`);
console.log(table(["잰 것", "값", "목표 (docs/맵.md 3.7)", "결과"], rows));
for (const [key, d] of Object.entries(diffs)) {
  if (!d.bad.length) continue;
  console.log(`\n${d.name} 어긋난 칸 ${d.bad.length}개 가운데 앞 20개: ` + d.bad.slice(0, 20).map(([x, y, w]) => `(${x}, ${y}) ${w}`).join(", "));
}
if (shut.length) console.log("\n막힌 병목: " + shut.join(", "));
if (dullFaces.length) console.log(`\n층이 읽히지 않는 담 면 ${dullFaces.length}개 가운데 앞 8개: ` + dullFaces.slice(0, 8).join(" / "));
if (indoorSpots.length) console.log(`\n방 안쪽을 향한 바깥 장식 ${indoorSpots.length}칸 가운데 앞 12개: ` + indoorSpots.slice(0, 12).join(" / "));
if (wrongRows.length) console.log(`\n높이가 어긋난 칸 ${wrongRows.length}개 가운데 앞 10개: ` + wrongRows.slice(0, 10).join(" / "));

if (process.argv.includes("--png")) {
  const dir = makeOutDir("mapbuild");
  const px = 6;
  const svgs = [];
  for (const d of Object.values(diffs)) {
    const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${NX * px / 5}" height="${NY * px / 5 + 22}" font-family="Apple SD Gothic Neo, sans-serif" font-size="13">`,
      `<rect width="100%" height="100%" fill="#f7f3ea"/>`,
      `<text x="4" y="15" fill="#3b2f20">${d.name}(${d.h}m): 어긋난 칸 ${d.bad.length} (회색 둘 다 막힘, 빨강 세운 것만, 파랑 평면도만)</text>`];
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const k = j * NX + i;
      const fill = d.built[k] && d.want[k] ? "#9c8f78" : d.built[k] ? "#c0392b" : d.want[k] ? "#2c6fbb" : null;
      if (fill) out.push(`<rect x="${(i * px / 5).toFixed(2)}" y="${((NY - 1 - j) * px / 5 + 22).toFixed(2)}" width="${(px / 5).toFixed(2)}" height="${(px / 5).toFixed(2)}" fill="${fill}"/>`);
    }
    out.push("</svg>");
    const svg = out.join("\n");
    writeFileSync(join(dir, `${d.name}.svg`), svg);
    svgs.push([d.name, svg]);
  }
  const { browser, page } = await launch();
  for (const [name, svg] of svgs) {
    const [w, h] = svg.match(/width="([\d.]+)" height="([\d.]+)"/).slice(1).map(Number);
    await page.setViewportSize({ width: Math.ceil(w), height: Math.ceil(h) });
    await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
    await page.screenshot({ path: join(dir, `${name}.png`) });
  }
  await browser.close();
  console.log(`\n그림: ${dir}`);
}

console.log(failed ? `\n넘음 ${failed}개` : "\n모두 목표 안");
process.exit(failed ? 1 : 0);
