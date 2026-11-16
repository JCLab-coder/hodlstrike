// 우물터의 우물 검사 (기획서 5-7 셋째 지시, docs/맵.md 3.17). 평면도(maps/byeotgol.json)의 props 가운데 kind 'well' (돌 둘레) 과
// 충돌 상자(collision.props.well), 봇의 지도(shared/bot/map.js)로 잰다. 금은 docs/맵.md 3.17 의 '우물 목표' 표.
//  - 우물이 우물터 네모 안이고 지점 가운데에서 3m 안인가 (well_in_site)
//  - 돌 둘레의 충돌 높이 (well_height): 몸을 막고 탄을 막는 낮은 엄폐물
//  - 발 위 0.5m 로 우물 가운데를 지나 쏜 줄 여덟 (여덟 쪽에서) 이 막히는가 (well_low_block, 게임의 충돌 상자와 같은 셈)
//  - 봇 지도의 엄폐 자리 가운데 우물 2m 안 (well_cover), 우물터 설치 자리 수 (well_plants)
//  - 우물 둘레 1m 안의 걷는 칸 가운데 우물 상자와 겹친 칸 (well_walk_inside)
//
//   cd harness && npm run mapwell
//   cd harness && npm run mapwell -- --root <작업 사본> --label 고치기전

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);

const md = readFileSync(join(ROOT, "docs", "맵.md"), "utf8");
const tm = md.match(/<!-- 우물 목표 시작 -->([\s\S]*?)<!-- 우물 목표 끝 -->/);
if (!tm) throw new Error("docs/맵.md 에 '우물 목표' 표가 없다");
const GOLD = {};
for (const [name, key, min, max] of tm[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))) {
  const num = (s) => (s === "-" ? null : Number(s));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
}
const rows = [];
let failed = 0;
function check(key, value, note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}` : g.min !== null ? `${g.min} 이상` : `${g.max} 이하`;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${+value.toFixed(3)}${note ? ` (${note})` : ""}`, gt]);
}

const plan = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const COL = await import(pathToFileURL(join(SRC, "shared", "sim", "collision.js")).href);
const MAP = await import(pathToFileURL(join(SRC, "shared", "bot", "map.js")).href);
const OUT = makeOutDir("mapwell");
console.log(`우물 검사 (${LABEL})`);

const site = plan.sites.find((s) => s.id === "well");
const c = [(site.rect[0] + site.rect[2]) / 2, (site.rect[1] + site.rect[3]) / 2];
const inRect = (r, p) => p[0] > r[0] && p[1] > r[1] && p[0] < r[2] && p[1] < r[3];
const wells = (plan.props ?? []).filter((p) => p.kind === "well");
const good = wells.filter((w) => inRect(site.rect, w.at) && Math.hypot(w.at[0] - c[0], w.at[1] - c[1]) <= 3);
const spec = plan.collision?.props?.well ?? null;
const W = good[0] ?? null;
check("well_in_site", wells.length ? good.length : NaN, wells.length ? `우물 ${wells.length}, 지점 가운데 (${c.join(", ")}) 에서 ${wells.map((w) => Math.hypot(w.at[0] - c[0], w.at[1] - c[1]).toFixed(2)).join(", ")}m` : "평면도에 우물이 없다");
check("well_height", spec?.boxes?.length ? Math.max(...spec.boxes.map((b) => b[5])) : NaN, spec ? `상자 ${spec.boxes.length}, 재질 ${spec.material}` : "collision.props.well 이 없다");

// 여덟 쪽에서 발 위 0.5m 로 우물 가운데를 지나는 줄 (게임의 충돌 상자: 담, 상자, 소품 모두)
let low = null;
if (W) {
  const boxes = COL.indexBoxes(COL.buildColliders(plan));
  low = { n: 0, blocked: 0, by: [] };
  for (let k = 0; k < 8; k++) {
    const th = (k * Math.PI) / 4;
    const a = [W.at[0] + Math.cos(th) * 2.5, W.at[1] + Math.sin(th) * 2.5, 0.5];
    const b = [W.at[0] - Math.cos(th) * 2.5, W.at[1] - Math.sin(th) * 2.5, 0.5];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len, 0];
    let hit = null;
    const RAY = await import(pathToFileURL(join(SRC, "shared", "sim", "raycast.js")).href);
    for (const box of COL.rayBoxes(boxes, a, dir, len)) {
      const r = RAY.rayBox(a, dir, box, len);
      if (r && r.dist < len && (!hit || r.dist < hit.dist)) hit = { dist: r.dist, part: box.part };
    }
    low.n++;
    if (hit) (low.blocked++, low.by.push(hit.part));
  }
}
check("well_low_block", low ? (100 * low.blocked) / low.n : NaN, low ? `${low.blocked} / ${low.n} 줄, 막은 것 ${[...new Set(low.by)].join(", ")}` : "우물이 없다");

const t0 = performance.now();
const botMap = MAP.buildBotMap(plan);
const mapMs = performance.now() - t0;
// 엄폐 자리: 선 몸이 다 가리는 자리 (covers) 와 낮은 엄폐 자리 (lows, 앉은 몸 아래가 가린다, 5-7 셋째 지시)
const allCovers = [...botMap.covers, ...(botMap.lows ?? [])];
const near = W ? allCovers.filter((q) => Math.hypot(q.at[0] - W.at[0], q.at[1] - W.at[1]) <= 2) : [];
check("well_cover", W ? near.length : NaN, W ? `엄폐 자리 ${allCovers.filter((q) => q.site === "well").length} (우물터, 낮은 엄폐 ${(botMap.lows ?? []).filter((q) => q.site === "well").length}), 우물 2m 안 ${near.map((q) => `(${q.at.map((v) => v.toFixed(1)).join(", ")}${q.low ? " 낮은" : ""})`).join(", ")}` : "우물이 없다");
const plants = botMap.plants.filter((p) => p.site === "well");
check("well_plants", plants.length, plants.map((p) => `(${p.at.map((v) => v.toFixed(1)).join(", ")})`).join(", "));
let inside = null;
if (W && spec) {
  const cos = Math.cos(((W.yaw ?? 0) * Math.PI) / 180);
  const sin = Math.sin(((W.yaw ?? 0) * Math.PI) / 180);
  const inBox = (p) =>
    spec.boxes.some(([dx, dy, sx, sy]) => {
      const cx = W.at[0] + dx * cos - dy * sin;
      const cy = W.at[1] + dx * sin + dy * cos;
      const lx = (p[0] - cx) * cos + (p[1] - cy) * sin;
      const ly = -(p[0] - cx) * sin + (p[1] - cy) * cos;
      return Math.abs(lx) < sx / 2 && Math.abs(ly) < sy / 2;
    });
  inside = MAP.spotsNear(botMap, W.at, 1.0).filter(inBox).length;
}
check("well_walk_inside", inside ?? NaN, W ? `1m 안 걷는 칸 ${MAP.spotsNear(botMap, W.at, 1.0).length}` : "우물이 없다");

console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, root: SRC, rows, failed, wells, low, mapMs, cover: near, plants }, null, 1));
console.log(`\n기록: ${OUT}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/맵.md 3.17)`);
