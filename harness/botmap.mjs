// 봇의 지도 검사 (기획서 5-1, docs/하네스.md 52.1). 금은 docs/봇.md 3.1 의 '봇 지도 목표' 표에서 읽는다.
//  - 바른 걸을 곳: 지도와 따로, 서버의 몸 규칙(stepPlayer)으로 0.1m 마다 몸을 세워 밀리지 않는 점을 공격 시작에서 이어 닿는 만큼
//  - 덮음, 거짓 칸, 길 찾기(2,000쌍의 찾음, 줄 위 막힘, 시간), 길 길이(앞 300쌍을 2-1 의 nav.js 와 견줌)
//  - 설치 자리, 엄폐 자리(서버의 탄 판정 선), 목(빠짐, 막으면 샘), 만들기(시간, 지문)
// --root 의 사본에 shared/bot/map.js 가 없으면 2-1 의 client/src/bot/nav.js 를 지도로 보고 잴 수 있는 줄만 재고 나머지는 '못 잼'.
//
//   cd harness && npm run botmap                                   # 지금 작업 폴더
//   cd harness && npm run botmap -- --root <작업 사본> --label 고치기전
//   cd harness && npm run botmap -- --doc                          # 그림을 docs/실제화면/ 에도
//   cd harness && npm run botmap -- --no-png                       # 그림은 svg 만 (크롬을 띄우지 않는다, 커밋 전 검사)

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { exitWith, launch, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const at = (p) => pathToFileURL(join(SRC, p)).href;

const PAIRS = 2000; // 길 찾기 쌍 (docs/봇.md 3.1 의 '재는 크기')
const RATIO_PAIRS = 300; // 길이를 견주는 앞 쌍
const WARM = 50; // 데우기
const STEP = 0.1; // 바른 걸을 곳의 간격 (m)
const NEAR = 0.3; // 덮음: 이 안에 지도의 걷는 칸이 있어야 (몸 반지름)
const ALONG = 0.05; // 길 줄 위를 보는 간격
const EYE = 1.7;
const BODY = [0.5, 1.1, 1.6];

// ------------------------------------------------------------ 금

function readGold() {
  const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
  const m = md.match(/<!-- 봇 지도 목표 시작 -->([\s\S]*?)<!-- 봇 지도 목표 끝 -->/);
  if (!m) throw new Error("docs/봇.md 에 '봇 지도 목표' 표가 없다");
  const out = {};
  for (const line of m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2)) {
    const [name, key, min, max] = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]/g, "")));
    out[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
  }
  return out;
}
const GOLD = readGold();
const KEYS = ["map_missing", "map_false", "path_found", "path_blocked", "path_p99_ms", "path_max_ms", "path_ratio_mean", "path_ratio_max", "plant_per_site", "plant_gap", "plant_bad", "cover_per_choke", "cover_bad", "choke_missing", "choke_leak", "build_ms", "build_diff"];
for (const k of KEYS) if (!GOLD[k]) throw new Error(`docs/봇.md 의 봇 지도 목표 표에 '${k}' 줄이 없다`);

// ------------------------------------------------------------ 잴 사본의 모듈

const plan = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const { PLAYER } = await import(at("shared/config.js"));
const { createPlayer, stepPlayer } = await import(at("shared/sim/player.js"));
const { buildColliders, indexBoxes, segmentBoxes } = await import(at("shared/sim/collision.js"));
const { rayBox } = await import(at("shared/sim/raycast.js"));
const { siteAt } = await import(at("shared/sim/bomb.js"));
const nav = await import(at("client/src/bot/nav.js"));
const HAS_MAP = existsSync(join(SRC, "shared", "bot", "map.js"));
const botmap = HAS_MAP ? await import(at("shared/bot/map.js")) : null;
const KIND = HAS_MAP ? "봇의 지도 (shared/bot/map.js)" : "2-1 의 플레이 프로그램 길찾기 (client/src/bot/nav.js)";

const [W, H] = plan.size;
const attackAt = plan.spawns.find((s) => s.team === "attack").at;
const defendAt = plan.spawns.find((s) => s.team === "defend").at;
const boxes = indexBoxes(buildColliders(plan));

// 지도를 하나의 꼴로: { cell, nx, ny, walk(i, j), center(i, j), route(from, to), plants, covers, chokes }
function makeMap() {
  if (HAS_MAP) {
    const m = botmap.buildBotMap(plan);
    return {
      raw: m,
      cell: m.cell,
      nx: m.nx,
      ny: m.ny,
      walk: (i, j) => i >= 0 && j >= 0 && i < m.nx && j < m.ny && m.reach[j * m.nx + i] === 1,
      center: (i, j) => botmap.pointOf(m, j * m.nx + i), // 끝 칸은 지도가 칸 안에서 고른 자리
      route: (a, b) => botmap.findRoute(m, a, b),
      plants: m.plants,
      covers: m.covers,
      chokes: m.chokes,
      print: () => [m.free, m.reach, m.leaf, [...m.spots], m.nodes.map((n) => n.at), m.edges.map((e) => [e.a, e.b, e.cost, e.via]), m.plants, m.covers, m.chokes.map((c) => [c.id, c.cells])],
    };
  }
  const n = nav.markReach(nav.createNav(plan), attackAt);
  return {
    raw: n,
    cell: nav.NAV.cell,
    nx: n.nx,
    ny: n.ny,
    walk: (i, j) => nav.isFree(n, i, j) && n.reach[j * n.nx + i] === 1,
    center: (i, j) => nav.centerOf(i, j),
    route: (a, b) => nav.findPath(n, a, b),
    plants: null,
    covers: null,
    chokes: null,
    print: () => [n.free, n.reach],
  };
}

// ------------------------------------------------------------ 바른 걸을 곳 (서버의 몸 규칙)

const STILL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, yaw: 0, pitch: 0 };
function stands(x, y) {
  const p = createPlayer(x, y, 0);
  stepPlayer(p, STILL, boxes);
  return Math.abs(p.x - x) <= 1e-3 && Math.abs(p.y - y) <= 1e-3 && Math.abs(p.z) <= 1e-3;
}

console.log(`봇의 지도 검사 (${LABEL}): ${KIND}`);
let t0 = performance.now();
const TX = Math.round(W / STEP);
const TY = Math.round(H / STEP);
const tStand = new Uint8Array(TX * TY);
for (let j = 0; j < TY; j++) for (let i = 0; i < TX; i++) tStand[j * TX + i] = stands((i + 0.5) * STEP, (j + 0.5) * STEP) ? 1 : 0;
const tIdx = (x, y) => [Math.min(TX - 1, Math.max(0, Math.floor(x / STEP))), Math.min(TY - 1, Math.max(0, Math.floor(y / STEP)))];
function nearestTrue(x, y) {
  const [ci, cj] = tIdx(x, y);
  for (let d = 0; d < 20; d++)
    for (let j = cj - d; j <= cj + d; j++)
      for (let i = ci - d; i <= ci + d; i++) if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) === d && i >= 0 && j >= 0 && i < TX && j < TY && tStand[j * TX + i]) return [i, j];
  return null;
}
const tReach = new Uint8Array(TX * TY);
{
  const s = nearestTrue(...attackAt);
  const q = [s[1] * TX + s[0]];
  tReach[q[0]] = 1;
  while (q.length) {
    const k = q.pop();
    const i = k % TX;
    const j = (k - i) / TX;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= TX || nj >= TY) continue;
      const nk = nj * TX + ni;
      if (tStand[nk] && !tReach[nk]) (tReach[nk] = 1), q.push(nk);
    }
  }
}
const truthPts = [];
for (let k = 0; k < TX * TY; k++) if (tReach[k]) truthPts.push(k);
const tPoint = (k) => [((k % TX) + 0.5) * STEP, (Math.floor(k / TX) + 0.5) * STEP];
const inTruth = (x, y) => {
  // 그 자리에 몸을 세워 보고, 바른 걸을 곳의 덩어리에 드는지 (가장 가까운 0.1m 점)
  if (!stands(x, y)) return false;
  const [i, j] = tIdx(x, y);
  for (const [di, dj] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) if (tReach[(j + dj) * TX + i + di]) return true;
  return false;
};
const truthMs = performance.now() - t0;
const reachOf = (p) => {
  const c = nearestTrue(...p);
  return !!c && tReach[c[1] * TX + c[0]] === 1;
};
console.log(`바른 걸을 곳: 0.1m 점 ${truthPts.length.toLocaleString()} (${((truthPts.length * STEP * STEP) | 0).toLocaleString()}m²), 수비 시작 ${reachOf(defendAt) ? "닿음" : "못 닿음"}, 지점 ${plan.sites.map((s) => `${s.name} ${reachOf([(s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2]) || "?"}`).join(", ")} (${(truthMs / 1000).toFixed(1)}초)`);

// ------------------------------------------------------------ 지도 만들기 (두 번)

t0 = performance.now();
const map = makeMap();
const build1 = performance.now() - t0;
t0 = performance.now();
const map2 = makeMap();
const build2 = performance.now() - t0;
const digest = (m) => {
  const h = createHash("sha256");
  for (const part of m.print()) h.update(ArrayBuffer.isView(part) ? Buffer.from(part.buffer, part.byteOffset, part.byteLength) : JSON.stringify(part));
  return h.digest("hex").slice(0, 16);
};
const d1 = digest(map);
const d2 = digest(map2);
console.log(`지도: 칸 ${map.cell}m, ${map.nx} × ${map.ny}, 만들기 ${build1.toFixed(0)}ms, ${build2.toFixed(0)}ms, 지문 ${d1} ${d1 === d2 ? "=" : "≠"} ${d2}`);

// ------------------------------------------------------------ 덮음, 거짓 칸

const walkCenters = [];
for (let j = 0; j < map.ny; j++) for (let i = 0; i < map.nx; i++) if (map.walk(i, j)) walkCenters.push(i, j);
// 지도의 걷는 칸 가운데를 0.5m 통에 모아 가까운 칸을 빨리 찾는다
const BIN = 0.5;
const bins = new Map();
for (let n = 0; n < walkCenters.length; n += 2) {
  const [x, y] = map.center(walkCenters[n], walkCenters[n + 1]);
  const k = `${Math.floor(x / BIN)},${Math.floor(y / BIN)}`;
  if (!bins.has(k)) bins.set(k, []);
  bins.get(k).push(x, y);
}
function nearWalk(x, y, r) {
  const bi = Math.floor(x / BIN);
  const bj = Math.floor(y / BIN);
  for (let a = bi - 1; a <= bi + 1; a++)
    for (let b = bj - 1; b <= bj + 1; b++) {
      const list = bins.get(`${a},${b}`);
      if (!list) continue;
      for (let n = 0; n < list.length; n += 2) if (Math.hypot(list[n] - x, list[n + 1] - y) <= r) return true;
    }
  return false;
}
const missing = [];
for (const k of truthPts) {
  const [x, y] = tPoint(k);
  if (!nearWalk(x, y, NEAR)) missing.push([x, y]);
}
const falses = [];
for (let n = 0; n < walkCenters.length; n += 2) {
  const [x, y] = map.center(walkCenters[n], walkCenters[n + 1]);
  if (!stands(x, y)) falses.push([x, y]);
}
const clump = (pts) => {
  const m = new Map();
  for (const [x, y] of pts) {
    const k = `${(Math.floor(x / 0.5) * 0.5).toFixed(1)},${(Math.floor(y / 0.5) * 0.5).toFixed(1)}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
console.log(`덮음: 바른 걸을 곳에서 ${NEAR}m 안에 지도 칸이 없는 점 ${missing.length.toLocaleString()} (0.5m 칸 ${clump(missing).length}곳${missing.length ? `, 많은 곳 ${clump(missing).slice(0, 5).map(([k, v]) => `(${k}) ${v}`).join(", ")}` : ""})`);
console.log(`거짓 칸: ${falses.length.toLocaleString()} / ${(walkCenters.length / 2).toLocaleString()}${falses.length ? ` (많은 곳 ${clump(falses).slice(0, 5).map(([k, v]) => `(${k}) ${v}`).join(", ")})` : ""}`);

// ------------------------------------------------------------ 길 찾기

function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(1);
const pick = () => tPoint(truthPts[Math.floor(rng() * truthPts.length)]);
const pairs = [];
for (let n = 0; n < WARM + PAIRS; n++) pairs.push([pick(), pick()]);
const pathLen = (p) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
// 시간은 길 찾기만 먼저 잰다. 줄 위 막힘을 같은 고리에서 보면 그 셈이 몸을 수십만 번 만들어 쌓은 쓰레기를 치우는 시간이
// 길 찾기 한 번에 얹혀, 다시 재면 0.1ms 인 쌍이 4 ~ 24ms 로 튀었다 (2026-11-12, 금은 그대로)
// 앞의 셈(바른 걸을 곳, 지도 두 번)이 남긴 쓰레기를 치운 뒤 잰다. 치우지 않으면 지도 두 벌의 큰 배열을 치우는 일이 이 고리
// 가운데에 끼어 한 번이 14ms 로 튀었다 (다시 재면 0.1ms). 쓰레기 치우기 함수는 이 스크립트가 스스로 켠다 (node 에 인자를 주지 않게)
setFlagsFromString("--expose-gc");
runInNewContext("gc")();
// 2,000쌍을 ROUNDS 바퀴 돌려 쌍마다 가장 짧은 값을 판정에 쓴다. 이 맥에서 다른 일(다른 폴더의 영상 만들기)이 CPU 를 가져가면
// 같은 쌍이 한 바퀴에서만 1 ~ 15ms 로 튀었다 (2026-11-12, 부하 평균 15). 첫 바퀴의 값도 함께 적는다 (금은 그대로)
const ROUNDS = 3;
const times = new Array(PAIRS).fill(Infinity);
const firstRound = [];
let found = 0;
let blockedPts = 0;
const blockedAt = [];
const routes = [];
let slowest = null;
for (let round = 0; round < ROUNDS; round++) {
  for (let n = 0; n < pairs.length; n++) {
    const [a, b] = pairs[n];
    const s = performance.now();
    const r = map.route(a, b);
    const ms = performance.now() - s;
    if (n < WARM) continue;
    const p = n - WARM;
    if (round === 0) (routes[p] = r), firstRound.push(ms);
    if (ms < times[p]) times[p] = ms;
  }
}
times.forEach((ms, p) => {
  if (!slowest || ms > slowest.ms) slowest = { ms, from: pairs[WARM + p][0], to: pairs[WARM + p][1], n: p };
});
for (const r of routes) {
  if (!r) continue;
  found++;
  // 줄 위 0.05m 마다 몸이 설 수 있는가 (지도가 돌려준 처음과 끝도 그대로)
  for (let q = 1; q < r.length; q++) {
    const [x0, y0] = r[q - 1];
    const [x1, y1] = r[q];
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / ALONG));
    for (let s2 = q === 1 ? 0 : 1; s2 <= steps; s2++) {
      const x = x0 + ((x1 - x0) * s2) / steps;
      const y = y0 + ((y1 - y0) * s2) / steps;
      if (!stands(x, y)) {
        blockedPts++;
        if (blockedAt.length < 2000) blockedAt.push([x, y]);
      }
    }
  }
}
const sorted = [...times].sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const firstSorted = [...firstRound].sort((a, b) => a - b);
const firstPct = (p) => firstSorted[Math.min(firstSorted.length - 1, Math.ceil((p / 100) * firstSorted.length) - 1)];
// 가장 느린 쌍을 다시 다섯 번: 늘 느린 쌍인지, 그 한 번만 튄 것(쓰레기 치우기, JIT)인지 가르는 참고 (판정은 처음 잰 값)
const again = Array.from({ length: 5 }, () => {
  const s = performance.now();
  map.route(slowest.from, slowest.to);
  return performance.now() - s;
});
console.log(`가장 느린 쌍 #${slowest.n} (${slowest.from.map((v) => v.toFixed(2))}) → (${slowest.to.map((v) => v.toFixed(2))}): ${slowest.ms.toFixed(3)}ms, 다시 다섯 번 ${again.map((v) => v.toFixed(3)).join(", ")}ms`);
console.log(`길 찾기 ${PAIRS}쌍 (${ROUNDS}바퀴, 쌍마다 가장 짧은 값): 찾음 ${found}, 시간 가운데 ${pct(50).toFixed(3)}ms, 99번째 ${pct(99).toFixed(3)}ms, 가장 느린 ${sorted.at(-1).toFixed(3)}ms (첫 바퀴만 99번째 ${firstPct(99).toFixed(3)}ms, 가장 느린 ${firstSorted.at(-1).toFixed(3)}ms), 줄 위 설 수 없는 점 ${blockedPts}${blockedAt.length ? ` (많은 곳 ${clump(blockedAt).slice(0, 5).map(([k, v]) => `(${k}) ${v}`).join(", ")})` : ""}`);

// 길 길이: 앞 300쌍을 2-1 의 nav.js 로
let ratios = [];
let ratioWorst = null; // 가장 큰 비의 쌍 (까닭을 보려고 기록에)
let refMissing = 0;
let refMs = 0;
{
  const ref = nav.markReach(nav.createNav(plan), attackAt);
  for (let n = 0; n < RATIO_PAIRS; n++) {
    const [a, b] = pairs[WARM + n];
    const s = performance.now();
    const rp = nav.findPath(ref, a, b);
    refMs += performance.now() - s;
    const mine = routes[n];
    if (!rp || !mine) {
      refMissing += rp ? 0 : 1;
      continue;
    }
    const lr = pathLen(rp);
    if (lr < 0.5) continue; // 거의 같은 자리 (비가 뜻이 없다)
    ratios.push(pathLen(mine) / lr);
    if (!ratioWorst || pathLen(mine) / lr > ratioWorst.ratio) ratioWorst = { ratio: +(pathLen(mine) / lr).toFixed(3), from: a.map((v) => +v.toFixed(2)), to: b.map((v) => +v.toFixed(2)), mine: +pathLen(mine).toFixed(2), ref: +lr.toFixed(2), route: mine.map((q) => q.map((v) => +v.toFixed(2))) };
  }
}
const ratioMean = ratios.length ? ratios.reduce((s, v) => s + v, 0) / ratios.length : NaN;
const ratioMax = ratios.length ? Math.max(...ratios) : NaN;
console.log(`길 길이 (앞 ${RATIO_PAIRS}쌍, nav.js 길에 견줌 ${ratios.length}쌍, nav.js 가 못 찾은 쌍 ${refMissing}): 평균 ${ratioMean.toFixed(3)}, 가장 큰 ${ratioMax.toFixed(3)}. nav.js 한 번 평균 ${(refMs / RATIO_PAIRS).toFixed(2)}ms`);

// ------------------------------------------------------------ 설치, 엄폐, 목

function lineClear(a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const dir = d.map((v) => v / len);
  for (const box of segmentBoxes(boxes, a, b)) {
    const r = rayBox(a, dir, box, len);
    if (r && r.dist < len - 1e-6) return false;
  }
  return true;
}
const chokeEyes = (c) => [0.25, 0.5, 0.75].map((t) => [c.from[0] + (c.to[0] - c.from[0]) * t, c.from[1] + (c.to[1] - c.from[1]) * t, EYE]);

let plantPerSite = null;
let plantGap = null;
let plantBad = null;
const plantRows = [];
if (map.plants) {
  plantPerSite = Infinity;
  plantGap = Infinity;
  plantBad = 0;
  for (const s of plan.sites) {
    const mine = map.plants.filter((p) => p.site === s.id);
    plantPerSite = Math.min(plantPerSite, mine.length);
    for (let a = 0; a < mine.length; a++) for (let b = a + 1; b < mine.length; b++) plantGap = Math.min(plantGap, Math.hypot(mine[a].at[0] - mine[b].at[0], mine[a].at[1] - mine[b].at[1]));
    let bad = 0;
    for (const p of mine) if (siteAt(plan.sites, p.at[0], p.at[1]) !== s.id || !inTruth(p.at[0], p.at[1])) bad++;
    plantBad += bad;
    plantRows.push(`${s.name} ${mine.length}곳 (못 넘음 ${bad}): ${mine.map((p) => `(${p.at[0].toFixed(1)}, ${p.at[1].toFixed(1)})`).join(" ")}`);
  }
  console.log(`설치 자리: ${plantRows.join(" / ")}`);
}

let coverPerChoke = null;
let coverBad = null;
const coverRows = [];
if (map.covers) {
  coverPerChoke = Infinity;
  coverBad = 0;
  for (const c of plan.chokepoints) {
    const mine = map.covers.filter((v) => v.choke === c.id);
    let ok = 0;
    for (const v of mine) {
      const hidden = chokeEyes(c).every((e) => BODY.every((z) => !lineClear(e, [v.at[0], v.at[1], z])));
      const good = hidden && inTruth(v.at[0], v.at[1]) && siteAt(plan.sites, v.at[0], v.at[1]) === c.site;
      if (good) ok++;
      else coverBad++;
    }
    coverPerChoke = Math.min(coverPerChoke, ok);
    coverRows.push(`${c.name} ${ok}/${mine.length}`);
  }
  console.log(`엄폐 자리 (넘은 / 지도): ${coverRows.join(", ")}`);
}

let chokeMissing = null;
let chokeLeak = null;
const leakRows = [];
if (map.chokes) {
  chokeMissing = plan.chokepoints.filter((c) => !map.chokes.find((m) => m.id === c.id && m.cells.length > 0)).length;
  chokeLeak = 0;
  // 지점마다 그 지점의 목을 모두 막는다: 지도 칸 가운데가 목 선분에서 칸 한 변 안이면 막힘 (4 이웃 흐름이 선을 건너려면 반드시 지나는 띠)
  const segDist = (px, py, a, b) => {
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(px - a[0] - vx * t, py - a[1] - vy * t);
  };
  for (const s of plan.sites) {
    const chokes = plan.chokepoints.filter((c) => c.site === s.id);
    const blocked = (i, j) => {
      const [x, y] = map.center(i, j);
      return chokes.some((c) => segDist(x, y, c.from, c.to) <= map.cell);
    };
    const seen = new Uint8Array(map.nx * map.ny);
    const q = [];
    for (const from of [attackAt, defendAt]) {
      let best = null;
      for (let n = 0; n < walkCenters.length; n += 2) {
        const [x, y] = map.center(walkCenters[n], walkCenters[n + 1]);
        const d = Math.hypot(x - from[0], y - from[1]);
        if (!best || d < best[0]) best = [d, walkCenters[n], walkCenters[n + 1]];
      }
      const k = best[2] * map.nx + best[1];
      if (!seen[k]) (seen[k] = 1), q.push(k);
    }
    while (q.length) {
      const k = q.pop();
      const i = k % map.nx;
      const j = (k - i) / map.nx;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + di;
        const nj = j + dj;
        if (!map.walk(ni, nj) || blocked(ni, nj)) continue;
        const nk = nj * map.nx + ni;
        if (!seen[nk]) (seen[nk] = 1), q.push(nk);
      }
    }
    let leak = 0;
    for (let k = 0; k < seen.length; k++) {
      if (!seen[k]) continue;
      const [x, y] = map.center(k % map.nx, Math.floor(k / map.nx));
      if (siteAt([s], x, y)) leak++;
    }
    chokeLeak += leak;
    leakRows.push(`${s.name} 목 ${chokes.length}개를 막고 닿는 칸 ${leak}`);
  }
  console.log(`목: 빠짐 ${chokeMissing}, ${leakRows.join(", ")}`);
}

// ------------------------------------------------------------ 판정

const rows = [];
let failed = 0;
function check(key, value, unit = "", fmt = (v) => String(v)) {
  const g = GOLD[key];
  let ok;
  let shown;
  if (value === null || value === undefined || Number.isNaN(value)) {
    ok = false;
    shown = "못 잼";
  } else {
    ok = (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
    shown = `${fmt(value)}${unit}`;
  }
  const goldText = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}${unit}` : g.min !== null ? `${g.min}${unit} 이상` : `${g.max}${unit} 이하`;
  if (!ok) failed++;
  rows.push([ok ? "○" : "×", g.name, shown, goldText]);
}
const f3 = (v) => v.toFixed(3);
check("map_missing", missing.length, "점");
check("map_false", falses.length, "칸");
check("path_found", (found / PAIRS) * 100, "%", (v) => v.toFixed(2));
check("path_blocked", blockedPts, "점");
check("path_p99_ms", pct(99), "ms", f3);
check("path_max_ms", sorted.at(-1), "ms", f3);
check("path_ratio_mean", ratioMean, "", f3);
check("path_ratio_max", ratioMax, "", f3);
check("plant_per_site", plantPerSite === Infinity ? 0 : plantPerSite, "곳");
check("plant_gap", plantGap === Infinity ? null : plantGap, "m", (v) => v.toFixed(2));
check("plant_bad", plantBad, "곳");
check("cover_per_choke", coverPerChoke === Infinity ? 0 : coverPerChoke, "곳");
check("cover_bad", coverBad, "곳");
check("choke_missing", chokeMissing, "개");
check("choke_leak", chokeLeak, "칸");
check("build_ms", Math.max(build1, build2), "ms", (v) => v.toFixed(0));
check("build_diff", d1 === d2 ? 0 : 1, "");
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));

const OUT = makeOutDir("botmap");
writeFileSync(
  join(OUT, "결과.json"),
  JSON.stringify(
    {
      label: LABEL,
      root: SRC,
      kind: KIND,
      truth: { points: truthPts.length, ms: Math.round(truthMs) },
      build: [build1, build2],
      digest: [d1, d2],
      missing: { count: missing.length, places: clump(missing).slice(0, 40) },
      falses: { count: falses.length, places: clump(falses).slice(0, 40) },
      path: { pairs: PAIRS, rounds: ROUNDS, found, slowest, slowestAgain: again, firstRound: { p50: firstPct(50), p99: firstPct(99), max: firstSorted.at(-1) }, p50: pct(50), p99: pct(99), max: sorted.at(-1), blocked: blockedPts, blockedPlaces: clump(blockedAt).slice(0, 40), ratioMean, ratioMax, ratioWorst, ratioPairs: ratios.length, refMissing, refMeanMs: refMs / RATIO_PAIRS },
      plants: plantRows,
      covers: coverRows,
      chokes: leakRows,
      rows,
      failed,
    },
    null,
    1,
  ),
);

// ------------------------------------------------------------ 그림

const svg = drawSvg();
writeFileSync(join(OUT, "지도.svg"), svg);
if (!flag("--no-png")) {
  const { browser, page } = await launch();
  const [w, h] = svg.match(/width="(\d+)" height="(\d+)"/).slice(1).map(Number);
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
  await page.screenshot({ path: join(OUT, "지도.png") });
  if (flag("--doc")) await page.screenshot({ path: join(ROOT, "docs", "실제화면", `봇지도_${LABEL}.png`) });
  await browser.close();
}
console.log(`\n그림과 기록: ${OUT}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄과 docs/봇.md 3.1)`);

function drawSvg() {
  const S = 12;
  const P = 24;
  const PANEL = 470;
  const X = (x) => (P + x * S).toFixed(1);
  const Y = (y) => (P + (H - y) * S).toFixed(1);
  const width = W * S + 2 * P + PANEL;
  const height = H * S + 2 * P;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-size="12">`);
  out.push(`<rect width="${width}" height="${height}" fill="#f7f3ea"/>`);
  // 막힌 곳 (평면도의 덩어리)
  plan.layout.forEach((row, r) => {
    [...row].forEach((ch, c) => {
      if (ch === "#") out.push(`<rect x="${X(c * plan.module)}" y="${Y(H - r * plan.module)}" width="${plan.module * S}" height="${plan.module * S}" fill="#cfc6b4"/>`);
    });
  });
  // 걷는 칸
  const cs = map.cell * S;
  for (let n = 0; n < walkCenters.length; n += 2) {
    const [x, y] = map.center(walkCenters[n], walkCenters[n + 1]);
    out.push(`<rect x="${(P + (x - map.cell / 2) * S).toFixed(1)}" y="${(P + (H - y - map.cell / 2) * S).toFixed(1)}" width="${cs.toFixed(2)}" height="${cs.toFixed(2)}" fill="#bfe3b4"/>`);
  }
  // 5m 눈금
  for (let v = 0; v <= W; v += 5) out.push(`<line x1="${X(v)}" y1="${Y(0)}" x2="${X(v)}" y2="${Y(H)}" stroke="#000" stroke-opacity="0.07"/>`);
  for (let v = 0; v <= H; v += 5) out.push(`<line x1="${X(0)}" y1="${Y(v)}" x2="${X(W)}" y2="${Y(v)}" stroke="#000" stroke-opacity="0.07"/>`);
  // 지점 네모
  for (const s of plan.sites) out.push(`<rect x="${X(s.rect[0])}" y="${Y(s.rect[3])}" width="${(s.rect[2] - s.rect[0]) * S}" height="${(s.rect[3] - s.rect[1]) * S}" fill="none" stroke="#c0392b" stroke-dasharray="6 4" stroke-width="1.5"/><text x="${Number(X(s.rect[0])) + 4}" y="${Number(Y(s.rect[3])) + 14}" fill="#c0392b">${s.name}</text>`);
  // 길 그물 마디
  if (map.raw.nodes) for (const n of map.raw.nodes) out.push(`<circle cx="${X(n.at[0])}" cy="${Y(n.at[1])}" r="1.6" fill="#2e7d32"/>`);
  // 목
  for (const c of plan.chokepoints) out.push(`<line x1="${X(c.from[0])}" y1="${Y(c.from[1])}" x2="${X(c.to[0])}" y2="${Y(c.to[1])}" stroke="#7b1fa2" stroke-width="3" stroke-opacity="0.8"/>`);
  if (map.chokes) for (const c of map.chokes) for (const [i, j] of c.cells) {
    const [x, y] = map.center(i, j);
    out.push(`<circle cx="${X(x)}" cy="${Y(y)}" r="1.4" fill="#7b1fa2"/>`);
  }
  // 엄폐 (파랑 세모), 설치 (주황 네모)
  if (map.covers) for (const v of map.covers) out.push(`<path d="M${X(v.at[0])},${Y(v.at[1]) - 6} l5,9 l-10,0 z" fill="#1565c0" fill-opacity="0.85"/>`);
  if (map.plants) for (const p of map.plants) out.push(`<rect x="${X(p.at[0]) - 6}" y="${Y(p.at[1]) - 6}" width="12" height="12" fill="#ef6c00" stroke="#fff"/>`);
  // 빠진 점, 거짓 칸, 막힌 점 (빨강)
  for (const [k] of clump(missing)) {
    const [x, y] = k.split(",").map(Number);
    out.push(`<circle cx="${X(x + 0.25)}" cy="${Y(y + 0.25)}" r="3" fill="#e53935"/>`);
  }
  for (const [x, y] of falses.slice(0, 3000)) out.push(`<path d="M${X(x) - 3},${Y(y) - 3} l6,6 m0,-6 l-6,6" stroke="#e53935" stroke-width="1.5"/>`);
  for (const [x, y] of blockedAt.slice(0, 3000)) out.push(`<circle cx="${X(x)}" cy="${Y(y)}" r="1.5" fill="none" stroke="#b71c1c"/>`);
  // 설명 칸
  const px = W * S + 2 * P + 10;
  let py = P + 10;
  const line = (t, color = "#222", size = 12) => {
    out.push(`<text x="${px}" y="${py}" fill="${color}" font-size="${size}">${t.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`);
    py += size + 6;
  };
  line(`봇의 지도 (${LABEL})`, "#222", 16);
  line(KIND, "#555");
  py += 6;
  for (const [ok, name, v, g] of rows) {
    line(`${ok} ${name}`, ok === "○" ? "#2e7d32" : "#c62828", 11);
    line(`   ${v}  (금 ${g})`, "#444", 11);
  }
  py += 6;
  line("옅은 초록: 걷는 칸, 초록 점: 길 그물 마디", "#555", 11);
  line("보라: 목, 파랑 세모: 엄폐, 주황 네모: 설치", "#555", 11);
  line("빨강: 빠진 점, 거짓 칸(×), 길 위 막힌 점(o)", "#555", 11);
  out.push("</svg>");
  return out.join("\n");
}
