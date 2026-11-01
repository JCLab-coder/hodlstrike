// 걸어 다니기 검사 (기획서 2-2-6): 배포 빌드를 실제 크롬(그래픽 카드)에서 실제 시계로 돌려,
// 플레이 프로그램(?play=cover)이 맵에서 닿을 수 있는 곳을 빠짐없이 걸어 다니게 하고 다음을 잰다.
//  - 다닌 몫: 닿을 수 있는 2m 칸 가운데 지나간 길에서 reach 안에 든 칸의 몫
//  - 끼임: 이동 키를 누르는데 stuckSeconds 동안 stuckMeters 안에서만 움직인 자리 (harness/autoplay.mjs 와 같은 규칙)
//  - 담을 뚫음: 몸(반지름 PLAYER.radius, 발에서 머리까지)이 맵 그림의 면 안에 든 틱 (harness/solidlib.mjs 가
//    glb 의 면을 0.1m 칸에 찍어 둔 것으로 본다). 충돌에만 없는 담이 있으면 여기에서 걸린다.
//  - 떨어짐: 바닥(z = 0) 아래로 내려간 틱
//  - 콘솔 오류
// 사람이 쓰는 길 그대로다: 하네스 통로를 쓰지 않고(배포 빌드에는 없다) 키와 마우스 이벤트로만 움직인다.
// 목표는 docs/맵.md 3.14 의 '걸어 다니기 목표' 표에서 읽는다.
//
//   cd harness && npm run mapwalk                 # 볕골 (배포 빌드, 5분쯤)
//   cd harness && npm run mapwalk -- --wrong --goal goto:39,91 --seconds 120
//        일부러 틀리게 세운 맵 그림으로 (담 한 칸이 2m 옮겨진 판). 그 담 앞까지 걸어가 몸이 담 안으로 드는 것을 잡는다
//   cd harness && npm run mapwalk -- --seconds 60 # 짧게 (만들다가 볼 때)

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { PLAYER, TICK_RATE } from "../client/src/config.js";
import { buildColliders } from "../client/src/sim/collision.js";
import { NAV, createNav, isFree, markReach } from "../client/src/bot/nav.js";
import { exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, serveStatic } from "./playlive.mjs";
import { trianglesOf, voxelize, voxInBody } from "./solidlib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const WRONG = args.includes("--wrong"); // 일부러 틀리게 세운 맵 그림으로 (blender/build_byeotgol.py --wrong)
const MAX_SECONDS = Number(opt("--seconds", 600)); // 한 판이 게임 시계로 350초쯤이다
// 플레이 프로그램의 목표. 기본은 맵을 빠짐없이 걷는 cover, 일부러 틀린 판을 볼 때는 goto:x,y 로 그 자리만 가 본다
const GOAL = opt("--goal", "cover");
const PLAN = join(ROOT, "maps", "byeotgol.json");
const GLB = WRONG
  ? join(ROOT, "harness-output", "wrongbuild", "map_byeotgol_wrong.glb")
  : join(ROOT, "assets", "map_byeotgol.glb");
const DOC = join(ROOT, "docs", "맵.md");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const T = readTargets(md, "걸어 다니기 목표");
// 그림과 충돌이 어긋나도 봐 주는 틈 (3.12 의 충돌 목표와 같은 값). 몸 둘레에서 이만큼 안쪽에 그림의 면이 있어야 뚫은 것이다
const TOL = readTargets(md, "충돌 목표").solid_tol.max;
for (const k of ["walk_cover", "walk_stuck", "walk_through", "walk_fall", "walk_reach"]) if (!T[k]) throw new Error(`docs/맵.md 의 걸어 다니기 목표 표에 '${k}' 줄이 없다`);

// ------------------------------------------------------------ 배포 빌드 한 판

async function walk() {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-mapwalk-"));
  await build(join(ROOT, "client"), dist);
  const stat = await serveStatic(dist, 5316);
  const browser = await launchLive();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript({ content: `(${pointerLockStandIn})()` });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(`${stat.url}?play=${encodeURIComponent(GOAL)}&seed=1`);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 120_000 });
    const gpu = await liveGpu(page);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    const t0 = Date.now();
    await page.waitForFunction(() => window.__autoplay?.startTick !== null && window.__autoplay?.startTick !== undefined, null, { timeout: 30_000 });
    while (Date.now() - t0 < MAX_SECONDS * 1000) {
      if (await page.evaluate(() => window.__autoplay.done)) break;
      await sleep(500);
    }
    const realSeconds = (Date.now() - t0) / 1000;
    await sleep(300);
    const log = await page.evaluate(() => window.__autoplay);
    return { log, gpu, errors, realSeconds };
  } finally {
    await browser.close();
    stat.stop();
  }
}

// ------------------------------------------------------------ 재기

/** 이동 키를 누르는데 거의 움직이지 않은 자리 (harness/autoplay.mjs 와 같은 규칙) */
function stuckSpots(ticks, seconds = 3, meters = 0.3) {
  const win = Math.round(seconds * TICK_RATE);
  const out = [];
  for (let i = 0; i + win < ticks.length; i++) {
    let moving = true;
    for (let k = 0; k <= win; k++) if (!ticks[i + k][5]) moving = false;
    if (!moving) continue;
    let far = 0;
    for (let k = 1; k <= win; k++) far = Math.max(far, Math.hypot(ticks[i + k][1] - ticks[i][1], ticks[i + k][2] - ticks[i][2]));
    if (far > meters) continue;
    const at = [+ticks[i][1].toFixed(2), +ticks[i][2].toFixed(2)];
    if (out.some((s) => Math.hypot(s.at[0] - at[0], s.at[1] - at[1]) < 1.5)) continue;
    out.push({ tick: ticks[i][0], at, far: +far.toFixed(2) });
    i += win; // 같은 자리를 되풀이해 세지 않는다
  }
  return out;
}

const plan = JSON.parse(readFileSync(PLAN, "utf8"));
const out = makeOutDir("mapwalk");
const { log, gpu, errors, realSeconds } = await walk();
const ticks = log.ticks ?? [];
if (!ticks.length) throw new Error("걸어 다닌 기록이 없다");

// 1) 다닌 몫: 닿을 수 있는 2m 칸 가운데 길에서 walk_reach 안에 든 칸
const nav = markReach(createNav(plan), plan.spawns[0].at);
const CELL = plan.module;
const [W, H] = plan.size;
const want = new Map(); // 닿을 수 있는 2m 칸 (가운데 자리)
for (let j = 0; j < nav.ny; j++) {
  for (let i = 0; i < nav.nx; i++) {
    if (!isFree(nav, i, j) || !nav.reach[j * nav.nx + i]) continue;
    const x = (i + 0.5) * NAV.cell;
    const y = (j + 0.5) * NAV.cell;
    const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
    if (!want.has(k)) want.set(k, [x, y]);
  }
}
const REACH = T.walk_reach.max;
const seen = new Set();
for (const t of ticks) {
  const i0 = Math.floor((t[1] - REACH) / CELL);
  const i1 = Math.floor((t[1] + REACH) / CELL);
  const j0 = Math.floor((t[2] - REACH) / CELL);
  const j1 = Math.floor((t[2] + REACH) / CELL);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const k = `${i},${j}`;
      const c = want.get(k);
      if (c && !seen.has(k) && Math.hypot(c[0] - t[1], c[1] - t[2]) <= REACH) seen.add(k);
    }
  }
}
const missed = [...want.entries()].filter(([k]) => !seen.has(k)).map(([, at]) => at.map((v) => +v.toFixed(1)));
const cover = (100 * seen.size) / Math.max(1, want.size);

// 2) 끼임
const stuck = stuckSpots(ticks, 3, 0.3);

// 3) 담을 뚫음: 몸이 맵 그림의 면 안에 들었는지 (0.5초마다 본다. 60Hz 로 모두 보면 몇 분이 걸린다)
const { tris, owner } = trianglesOf(GLB, true);
let zTop = 0;
for (const t of tris) for (const v of t) if (v[2] > zTop) zTop = v[2];
const V = voxelize(tris, { cell: 0.1, size: plan.size, zMax: zTop + 0.1, owner });
const through = [];
const STEP = Math.round(TICK_RATE / 2);
for (let i = 0; i < ticks.length; i += STEP) {
  const t = ticks[i];
  // 발에서 머리까지, 몸 둘레 안 (바닥에 닿은 아래 0.1m 는 바닥 조각이라 빼고 본다)
  const hit = voxInBody(V, t[1], t[2], PLAYER.radius - TOL, t[3] + 0.15, t[3] + PLAYER.height);
  if (!hit) continue;
  const at = [+t[1].toFixed(2), +t[2].toFixed(2)];
  if (through.some((s) => Math.hypot(s.at[0] - at[0], s.at[1] - at[1]) < 1.5)) continue;
  through.push({ tick: t[0], at, piece: hit[3], z: +hit[2].toFixed(2) });
}

// 4) 떨어짐: 바닥 아래로
const fell = ticks.filter((t) => t[3] < -0.01).map((t) => ({ tick: t[0], at: [+t[1].toFixed(2), +t[2].toFixed(2)], z: +t[3].toFixed(2) }));

// ------------------------------------------------------------ 출력

const rows = [];
let failed = 0;
const check = (label, value, t, unit = "", digits = 0) => {
  const ok = Number.isFinite(value) && (t.min === null || value >= t.min - 1e-9) && (t.max === null || value <= t.max + 1e-9);
  if (!ok) failed++;
  const range = t.min !== null && t.max !== null ? `${t.min}~${t.max}${unit}` : t.max !== null ? `${t.max}${unit} 이하` : `${t.min}${unit} 이상`;
  rows.push([label, `${value.toFixed(digits)}${unit}`, range, ok ? "통과" : "넘음"]);
};
let dist = 0;
for (let i = 1; i < ticks.length; i++) dist += Math.hypot(ticks[i][1] - ticks[i - 1][1], ticks[i][2] - ticks[i - 1][2]);

console.log(`\n걸어 다니기 (배포 빌드, ${gpu}, ${relative(ROOT, GLB)})`);
console.log(`실제 ${realSeconds.toFixed(0)}초, 게임 ${(ticks.length / TICK_RATE).toFixed(0)}초, 걸은 거리 ${dist.toFixed(0)}m, 다 돌았나 ${log.done ? "예" : "아니오"}\n`);
check(`맵에서 닿을 수 있는 칸을 ${REACH}m 안으로 지난 몫`, cover, T.walk_cover, "%", 1);
check("끼인 자리", stuck.length, T.walk_stuck, "곳");
check("그림의 담 안으로 몸이 든 자리", through.length, T.walk_through, "곳");
check("바닥 아래로 떨어진 틱", fell.length, T.walk_fall, "틱");
check("콘솔 오류", errors.length, { min: null, max: 0 }, "개");
console.log(table(["잰 것", "값", "목표 (docs/맵.md 3.14)", "결과"], rows));
if (missed.length) console.log(`\n못 지난 칸 ${missed.length}개: ${missed.slice(0, 10).map((p) => `(${p[0]}, ${p[1]})`).join(", ")}${missed.length > 10 ? " 등" : ""}`);
if (stuck.length) console.log(`\n끼인 자리: ${stuck.slice(0, 6).map((s) => `(${s.at.join(", ")}) 틱 ${s.tick}`).join(", ")}`);
if (through.length) console.log(`\n담 안으로 든 자리: ${through.slice(0, 6).map((s) => `(${s.at.join(", ")}) ${s.piece} z=${s.z}`).join(", ")}`);
if (errors.length) console.log(`\n콘솔 오류: ${errors.slice(0, 3).join(" / ")}`);

writeFileSync(join(out, "결과.json"), JSON.stringify({
  glb: relative(ROOT, GLB), gpu, realSeconds, done: log.done, ticks: ticks.length, dist, cover,
  cells: want.size, missed, stuck, through, fell, errors, rows,
}, null, 1));
writeFileSync(join(out, "길.json"), JSON.stringify(ticks.map((t) => [t[0], t[1], t[2], t[3]])));
console.log(`\n기록: ${out}`);
exitWith(failed ? 1 : 0, "걸어 다니기가 목표 밖이다");
