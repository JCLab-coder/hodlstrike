// 조각 검사 (기획서 2-2-2): 볕골을 세울 조각이 다 있는지, 몇 개 드는지, 맵 삼각형이 상한 안에 드는지, 다시 칠한 조각에
// 만화풍(밝은 원색, 매끈한 단색 면)이 남지 않았는지, 담과 바닥이 해를 받는 쪽에서 모래빛인지 본다.
//  - 조각의 삼각형과 겉모습 숫자는 blender/kit_byeotgol.py 가 렌더해 잰 docs/조각/조각.json 에서 읽는다.
//  - 겉모습 기준은 docs/화풍.md 2.3 의 '조각 겉모습 기준표', 모래빛 기준은 2.4 의 '모래빛 기준표',
//    맵 삼각형 상한은 2.1 의 '재료 기준표' 의 맵 줄에서 읽는다. 모래빛 기준의 근거는 docs/조각/모래빛.json.
//  - 필요한 조각 수는 평면도(maps/byeotgol.json)에서 센다. 세는 규칙은 docs/조각.md 2장.
//
//   cd harness && npm run kit            # 표 출력, 하나라도 넘으면 종료 코드 1
//   cd harness && npm run kit -- --doc   # docs/조각.md 의 조각 수 표도 새로 쓴다

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT, table } from "./lib.mjs";

const PLAN = join(ROOT, "maps", "byeotgol.json");
const KIT = join(ROOT, "docs", "조각", "조각.json");
const SAND = join(ROOT, "docs", "조각", "모래빛.json");
const STYLE = join(ROOT, "docs", "화풍.md");
const DOC = join(ROOT, "docs", "조각.md");

const plan = JSON.parse(readFileSync(PLAN, "utf8"));
const kit = JSON.parse(readFileSync(KIT, "utf8"));
const sandRef = existsSync(SAND) ? JSON.parse(readFileSync(SAND, "utf8")) : null;
const style = readFileSync(STYLE, "utf8");

function readTable(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`'${name}' 표 표시가 없다`);
  return m[1].split("\n").filter((l) => l.trim().startsWith("|"))
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim())).slice(2);
}
const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]|MB|px/g, "")));
const LOOK = Object.fromEntries(readTable(style, "조각 겉모습 기준표").map(([, key, min, max]) => [key.replace(/`/g, ""), { min: num(min), max: num(max) }]));
const SAND_LIMIT = Object.fromEntries(readTable(style, "모래빛 기준표").map(([, key, min, max]) => [key.replace(/`/g, ""), { min: num(min), max: num(max) }]));
const mapRow = readTable(style, "재료 기준표").find(([name]) => name === "맵");
if (!LOOK.flat || !LOOK.vivid || !mapRow) throw new Error("docs/화풍.md 의 조각 겉모습 기준표(flat, vivid)나 재료 기준표의 맵 줄이 없다");
if (!SAND_LIMIT.sun_hue || !SAND_LIMIT.sun_sat || !SAND_LIMIT.sun_val) throw new Error("docs/화풍.md 2.4 의 모래빛 기준표(sun_hue, sun_sat, sun_val)가 없다");
const TRI_BUDGET = num(mapRow[2]);

// ------------------------------------------------------------ 평면도에서 조각 수 세기

const [W, H] = plan.size;
const S = plan.module;
const inRect = (x, y, [x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1;
// 배치의 글자 ('#' 덩어리, '.' 바깥 길, 'o' 1층 실내. 맵 밖은 덩어리, docs/맵.md 3.15)
const charAt = (x, y) => (x < 0 || y < 0 || x > W || y > H ? "#" : plan.layout[Math.floor((H - y) / S)]?.[Math.floor(x / S)] ?? "#");
const inBlock = (x, y) => charAt(x, y) !== ".";
const rowsAt = (x, y) => plan.heights?.find((h) => inRect(x, y, h.rect))?.rows ?? plan.wallRows ?? 2;
// 담을 돌로 세울 자리 ("stone": false 인 이름표는 회벽이다, blender/build_byeotgol.py 와 같은 규칙)
const isLandmark = (x, y) => (plan.landmarks ?? []).some((lm) => inRect(x, y, lm.rect) && (lm.stone ?? true));

const need = {};
const add = (id, n, why) => {
  need[id] ??= { count: 0, why: new Set() };
  need[id].count += n;
  need[id].why.add(why);
};

// 담: 2m 칸마다, 둘러싼 덩어리 칸의 줄 수만큼. 작은 건물(landmarks)의 담은 돌, 나머지는 회벽. 칸마다 꼭대기에 갓돌 하나
const corners = new Map(); // "x,y" -> 그 점에 모이는 담의 가장 높은 줄 수
for (const w of plan.walls) {
  const [ax, ay] = w.from;
  const [bx, by] = w.to;
  const len = Math.hypot(bx - ax, by - ay);
  const dx = (bx - ax) / len;
  const dy = (by - ay) / len;
  let top = 0;
  for (let i = 0; i < Math.round(len / S); i++) {
    const cx = ax + dx * (S * i + S / 2);
    const cy = ay + dy * (S * i + S / 2);
    // 담 양쪽 반 칸 안쪽 가운데: 덩어리 쪽을 찾는다
    const sides = [[cx - dy * 0.5, cy + dx * 0.5], [cx + dy * 0.5, cy - dx * 0.5]];
    // 담 높이는 덩어리 쪽에서 읽는다 (덩어리가 없으면 실내 쪽). 충돌, 세우기, 세우기 검사와 같은 규칙
    const [bxk, byk] = sides.find(([x, y]) => charAt(x, y) === "#") ?? sides.find(([x, y]) => charAt(x, y) === "o") ?? sides[0];
    const rows = rowsAt(bxk, byk);
    top = Math.max(top, rows);
    add(isLandmark(bxk, byk) ? "wall_stone" : "wall", rows, "담 칸 x 줄 수");
    add("cap", 1, "담 칸마다 꼭대기");
  }
  for (const p of [w.from, w.to]) corners.set(p.join(","), Math.max(corners.get(p.join(",")) ?? 0, top));
}
for (const rows of corners.values()) add("corner", rows, "담이 꺾이는 점 x 줄 수");

// 바닥: 길 칸마다, 바닥 구역의 재질 (구역 밖은 materials.default.floor)
const floorPiece = { dirt: "floor_dirt", tile: "floor_tile", stone: "floor_stone", metal: "floor_metal", wood: "floor_wood" };
const defaultFloor = plan.materials?.default?.floor ?? "stone";
for (let r = 0; r < plan.layout.length; r++) {
  for (let c = 0; c < plan.layout[r].length; c++) {
    if (!".o".includes(plan.layout[r][c])) continue; // 바깥 길과 1층 실내에 바닥을 깐다
    const x = c * S + S / 2;
    const y = H - r * S - S / 2;
    const mat = plan.floors?.find((f) => inRect(x, y, f.rect))?.material ?? defaultFloor;
    add(floorPiece[mat] ?? `floor_${mat}`, 1, "길 칸마다");
  }
}
// 시장 골목 지붕: 지붕 구역의 칸마다
for (const rf of plan.roofs ?? []) {
  const cells = Math.round(((rf.rect[2] - rf.rect[0]) / S) * ((rf.rect[3] - rf.rect[1]) / S));
  add(rf.kind === "cloth" ? "awning" : "arcade_roof", cells, "지붕 구역의 칸마다");
}
// 아치: 4m 폭 병목마다 하나 (좁은 문 위를 가로지른다)
for (const ch of plan.chokepoints) {
  if (Math.hypot(ch.to[0] - ch.from[0], ch.to[1] - ch.from[1]) <= 2 * S + 1e-6) add("arch", 1, "4m 병목마다");
}
// 상자
for (const cr of plan.crates) add(cr.material === "metal" ? "crate_metal" : cr.size >= 1 ? "crate_big" : "crate_small", 1, "평면도의 상자");
// 장식 단계에서 평면도에 올릴 것: 지금 수
add("doorway", (plan.doors ?? []).length, "평면도의 문 (장식 2-2-4 에서 놓음)");
add("door", (plan.doors ?? []).filter((d) => d.kind === "closed").length, "닫힌 문 (장식 2-2-4)");
add("window", 0, "덧문 장식 (장식 2-2-4, 세우기는 띠 조각으로 낸다)");
add("arch_door", 0, "장식 2-2-4 에서 놓음");
// 1층 실내 (docs/맵.md 3.15)
add("gate_open", (plan.doors ?? []).filter((d) => d.kind === "indoor").length, "실내 출입구 (doors 의 kind indoor)");
add("wall_window", (plan.windows ?? []).length, "뚫린 창 (평면도의 windows)");
for (const pr of plan.props ?? []) add(pr.kind, 1, "실내 소품 (평면도의 props)");
add("wall_low", (plan.lowWalls ?? []).length, "낮은 담 (장식 2-2-4)");
add("wall_end", (plan.lowWalls ?? []).length * 2, "낮은 담의 양 끝 (장식 2-2-4)");

// ------------------------------------------------------------ 견주기

const rows = [];
let failed = 0;
const pieces = kit.pieces;
let estimate = 0;
for (const [id, n] of Object.entries(need)) {
  const p = pieces[id];
  const tris = p?.tris;
  if (tris === undefined || tris === null) {
    failed++;
    rows.push([id, p?.name ?? "-", String(n.count), "-", "-", "조각 없음"]);
    continue;
  }
  estimate += tris * n.count;
  rows.push([id, p.name, String(n.count), String(tris), String(tris * n.count), [...n.why].join(", ")]);
}
const triOk = estimate <= TRI_BUDGET;
if (!triOk) failed++;

const lookRows = [];
const judge = (look) => look.flat <= LOOK.flat.max && look.vivid <= LOOK.vivid.max;
const shownOriginals = new Set();
for (const [id, p] of Object.entries(pieces)) {
  if (p.original && !shownOriginals.has(p.kenney)) {
    shownOriginals.add(p.kenney);
    lookRows.push([`(원래) ${p.kenney}`, "Kenney 원래", p.original.flat.toFixed(3), p.original.vivid.toFixed(3), judge(p.original) ? "통과" : "넘음 (견줄 거리)"]);
  }
}
for (const [id, p] of Object.entries(pieces)) {
  if (!p.look) continue;
  const ok = judge(p.look);
  if (!ok) failed++;
  lookRows.push([id, p.source === "직접" ? "직접" : "다시 칠함", p.look.flat.toFixed(3), p.look.vivid.toFixed(3), ok ? "통과" : "넘음"]);
}
if (kit.originalsOnly) failed++;

// ------------------------------------------------------------ 모래빛 (담과 바닥만, docs/화풍.md 2.4)

const inBand = (v, b) => v !== null && v !== undefined && v >= b.min && v <= b.max;
const sandOk = (sun) => sun && inBand(sun.hue, SAND_LIMIT.sun_hue) && inBand(sun.sat, SAND_LIMIT.sun_sat) && inBand(sun.val, SAND_LIMIT.sun_val);
const sandCell = (v, b) => `${v.toFixed(v < 1 ? 3 : 1)}${inBand(v, b) ? "" : " 넘음"}`;
const sandRows = [];
for (const r of sandRef?.references ?? []) {
  sandRows.push([`(기준) ${r.id}`, r.name, r.sun.hue.toFixed(1), r.sun.sat.toFixed(3), r.sun.val.toFixed(3), "견줄 거리"]);
}
const sandShown = new Set();
for (const [, p] of Object.entries(pieces)) {
  if (!p.original?.sun || p.role === "그 밖" || sandShown.has(p.kenney)) continue;
  sandShown.add(p.kenney);
  const s = p.original.sun;
  sandRows.push([`(원래) ${p.kenney}`, "Kenney 원래", s.hue.toFixed(1), s.sat.toFixed(3), s.val.toFixed(3), sandOk(s) ? "통과" : "넘음 (견줄 거리)"]);
}
for (const [id, p] of Object.entries(pieces)) {
  if (!p.look || p.role === "그 밖") continue;
  const s = p.look.sun;
  if (!s) {
    failed++;
    sandRows.push([id, p.role, "-", "-", "-", "해를 받는 쪽이 없다"]);
    continue;
  }
  const ok = sandOk(s);
  if (!ok) failed++;
  sandRows.push([id, p.role, sandCell(s.hue, SAND_LIMIT.sun_hue), sandCell(s.sat, SAND_LIMIT.sun_sat), sandCell(s.val, SAND_LIMIT.sun_val), ok ? "통과" : "넘음"]);
}

console.log(`조각 검사: 평면도 ${plan.name}, 조각 ${Object.keys(pieces).length}가지 (${kit.originalsOnly ? "원래 조각만 잰 판" : "다시 칠한 판"})`);
console.log("\n겉모습 (docs/화풍.md 2.3: 매끈한 단색 면 " + LOOK.flat.max + " 이하, 밝은 원색 " + LOOK.vivid.max + " 이하)");
console.log(table(["조각", "출처", "매끈한 면", "밝은 원색", "결과"], lookRows));
const band = (k) => `${SAND_LIMIT[k].min}~${SAND_LIMIT[k].max}`;
console.log(`\n담과 바닥의 모래빛 (docs/화풍.md 2.4: 해를 받는 쪽의 색상 ${band("sun_hue")}도, 채도 ${band("sun_sat")}, 밝기 ${band("sun_val")})`);
console.log(table(["조각", "일", "색상", "채도", "밝기", "결과"], sandRows));
if (!kit.originalsOnly) {
  console.log("\n평면도에서 센 조각 수와 삼각형 어림");
  console.log(table(["조각", "이름", "수", "삼각형", "합", "세는 규칙"], rows));
  console.log(`\n맵 삼각형 어림 ${estimate.toLocaleString()} / 상한 ${TRI_BUDGET.toLocaleString()} (docs/화풍.md 2.1) ${triOk ? "통과" : "넘음"}`);
}
if (flag("--doc") && !kit.originalsOnly) {
  const md = readFileSync(DOC, "utf8");
  const body = [
    "| 조각 | 이름 | 평면도에서 센 수 | 삼각형 | 삼각형 합 | 세는 규칙 |",
    "|---|---|---|---|---|---|",
    ...rows.map((r) => `| \`${r[0]}\` | ${r.slice(1).join(" | ")} |`),
    `| 합 | | | | ${estimate.toLocaleString()} | 화풍 상한 ${TRI_BUDGET.toLocaleString()} |`,
  ].join("\n");
  writeFileSync(DOC, md.replace(/<!-- 조각 수 시작 -->[\s\S]*?<!-- 조각 수 끝 -->/, `<!-- 조각 수 시작 -->\n${body}\n<!-- 조각 수 끝 -->`));
  console.log("docs/조각.md 의 조각 수 표를 새로 썼다");
}
console.log(failed ? `\n넘음 ${failed}개${kit.originalsOnly ? " (원래 조각만 잰 판이라 다시 칠한 조각이 없다)" : ""}` : "\n모두 통과");
process.exit(failed ? 1 : 0);

function flag(name) {
  return process.argv.includes(name);
}
