// 충돌 검사 (기획서 2-2-6): 게임의 충돌(평면도에서 만든 상자)이 세운 맵 그림과 같은지 잰다.
// 그림에는 있는데 충돌에 없으면 '보이는데 지나간다' (담 모양 허깨비), 충돌에는 있는데 그림에 없으면
// '안 보이는데 막힌다' (허공의 벽). 둘 다 사람이 하다가 바로 느끼는 어긋남이다.
//
// 재는 법 (harness/solidlib.mjs):
//  - 그림 쪽: glb 의 면을 0.1m 칸에 찍는다 (칸 반쪽 간격으로 점을 흩어).
//  - 충돌 쪽: 평면도로 만든 충돌 상자(client/src/sim/collision.js 의 buildColliders)의 겉면에 점을 흩는다.
//  - 보이는데 지나가는 칸 = 그림 면의 칸 가운데, 어느 충돌 상자에도 걸치지 않는 칸 (상자를 봐 주는 틈만큼,
//    그리고 칸이 상자에 닿기만 해도 되게 칸 반쪽만큼 더 키워서 본다).
//  - 안 보이는데 막히는 칸 = 충돌 겉면의 점 가운데, 봐 주는 틈 안에 그림 면이 없는 칸. 바로 바깥이 다른
//    충돌 상자 속인 점(상자끼리 겹쳐 묻힌 면)은 세지 않는다. 막는 것은 겉면이다.
//  - 맨 아래 칸(z < 0.1m)은 재지 않는다. 바닥 조각은 윗면이 z = 0 이고, 게임의 바닥은 z = 0 평면이다
//    (sim/raycast.js 의 rayFloor).
// 목표는 docs/맵.md 3.12 의 '충돌 목표' 표에서 읽는다.
//
//   cd harness && npm run mapsolid                 # 표 출력, 어긋난 것은 재질과 높이마다 센다
//   cd harness && npm run mapsolid -- <다른.glb>   # 다른 맵 그림을 잰다 (일부러 틀리게 세운 판)
//   cd harness && npm run mapsolid -- --block      # 첫 블록(시험장)을 잰다

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { buildColliders } from "../client/src/sim/collision.js";
import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { boxAt, boxSurface, makeBoxIndex, trianglesOf, voxCenter, voxelize, voxNear } from "./solidlib.mjs";

const ARGS = process.argv.slice(2);
const BLOCK = ARGS.includes("--block");
const PLAN = join(ROOT, "maps", BLOCK ? "map_block.json" : "byeotgol.json");
const given = ARGS.find((a) => a.endsWith(".glb"));
const GLB = given ? (given.startsWith("/") ? given : join(ROOT, given))
  : join(ROOT, "assets", BLOCK ? "map_block.glb" : "map_byeotgol.glb");
const DOC = join(ROOT, "docs", "맵.md");

const CELL = 0.1; // 칸 (m). 담 두께와 같다
const FLOOR = 0.1; // 이 아래는 재지 않는다 (게임의 바닥 평면)

const plan = JSON.parse(readFileSync(PLAN, "utf8"));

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
const T = readTargets(readFileSync(DOC, "utf8"), "충돌 목표");
for (const k of ["solid_through", "solid_block", "solid_tol"]) if (!T[k]) throw new Error(`docs/맵.md 의 충돌 목표 표에 '${k}' 줄이 없다`);
const TOL = T.solid_tol.max; // 봐 주는 틈 (m)

// ------------------------------------------------------------ 재기

const { tris, owner } = trianglesOf(GLB, true);
let zTop = 0;
for (const t of tris) for (const v of t) if (v[2] > zTop) zTop = v[2];
const V = voxelize(tris, { cell: CELL, size: plan.size, zMax: zTop + CELL, owner });
const boxes = buildColliders(plan);
const GROW = TOL + CELL / 2; // 칸 가운데로 재므로 칸 반쪽을 더해 '칸이 상자에 걸치는지' 로 본다
const index = makeBoxIndex(boxes, GROW);

const band = (z) => `${Math.floor(z)}~${Math.floor(z) + 1}m`;
const through = []; // 보이는데 지나가는 칸
const byPiece = {};
let seenCells = 0;
for (const n of V.list) {
  const [x, y, z] = voxCenter(V, n);
  if (z < FLOOR) continue;
  seenCells++;
  if (boxAt(index, x, y, z, GROW)) continue;
  const who = `${V.kinds[V.kind[n] - 1] ?? "?"} ${band(z)}`;
  through.push({ x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2), piece: who });
  byPiece[who] = (byPiece[who] ?? 0) + 1;
}

const seenKey = new Set(); // 칸마다 한 번만 센다
const block = [];
const byBox = {};
boxSurface(boxes, CELL, (x, y, z, b, out) => {
  if (z < FLOOR) return;
  const key = `${Math.floor(x / CELL)},${Math.floor(y / CELL)},${Math.floor(z / CELL)}`;
  if (seenKey.has(key)) return;
  if (voxNear(V, x, y, z, 1)) {
    seenKey.add(key);
    return;
  }
  const outer = boxAt(index, out[0], out[1], out[2], 0); // 바로 바깥이 다른 상자 속이면 묻힌 면이다
  if (outer && outer !== b) return;
  seenKey.add(key);
  const who = `${b.part ?? "?"} ${band(z)}`;
  block.push({ x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2), part: who });
  byBox[who] = (byBox[who] ?? 0) + 1;
});

// ------------------------------------------------------------ 출력

const rows = [];
let failed = 0;
const check = (label, value, t, unit = "", digits = 0) => {
  const ok = Number.isFinite(value) && (t.min === null || value >= t.min - 1e-9) && (t.max === null || value <= t.max + 1e-9);
  if (!ok) failed++;
  const range = t.min !== null && t.max !== null ? `${t.min}~${t.max}${unit}` : t.max !== null ? `${t.max}${unit} 이하` : `${t.min}${unit} 이상`;
  rows.push([label, `${value.toFixed(digits)}${unit}`, range, ok ? "통과" : "넘음"]);
};

console.log(`\n충돌 검사: ${relative(ROOT, GLB)} 와 ${relative(ROOT, PLAN)}`);
console.log(`칸 ${CELL}m, 봐 주는 틈 ${TOL}m, 삼각형 ${tris.length}개, 그림 면이 든 칸 ${seenCells}개, 충돌 상자 ${boxes.length}개\n`);
check("보이는데 지나가는 칸", through.length, T.solid_through, "칸");
check("안 보이는데 막히는 칸", block.length, T.solid_block, "칸");
console.log(table(["잰 것", "값", "목표 (docs/맵.md 3.12)", "결과"], rows));
console.log(`\n그림 면 가운데 충돌이 덮은 몫: ${(100 * (1 - through.length / Math.max(1, seenCells))).toFixed(2)}%`);

const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 14);
if (through.length) {
  console.log("\n보이는데 지나가는 것 (그림의 재질과 높이마다 칸 수):");
  console.log(table(["그림", "칸", "보기 (x, y, z)"], top(byPiece).map(([name, n]) => {
    const e = through.find((c) => c.piece === name);
    return [name, String(n), `${e.x}, ${e.y}, ${e.z}`];
  })));
}
if (block.length) {
  console.log("\n안 보이는데 막히는 것 (충돌 상자 이름과 높이마다 칸 수):");
  console.log(table(["충돌", "칸", "보기 (x, y, z)"], top(byBox).map(([name, n]) => {
    const e = block.find((c) => c.part === name);
    return [name, String(n), `${e.x}, ${e.y}, ${e.z}`];
  })));
}

const out = makeOutDir("mapsolid");
writeFileSync(join(out, "결과.json"), JSON.stringify({
  glb: relative(ROOT, GLB), plan: relative(ROOT, PLAN), cell: CELL, tol: TOL,
  boxes: boxes.length, tris: tris.length, seenCells, byPiece, byBox, rows,
  through: through.slice(0, 3000), block: block.slice(0, 3000),
}, null, 2));
console.log(`\n자세한 것: ${join(out, "결과.json")}`);
exitWith(failed ? 1 : 0, "충돌이 그림과 어긋난다");
