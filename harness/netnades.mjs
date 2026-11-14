// 남의 수류탄이 사람 화면에 보이는가 (기획서 5-5 의 더한 줄, docs/하네스.md 52.6). 금은 docs/봇.md 의 '남의 수류탄 목표' 표.
// 배포 빌드를 실제 크롬 두 창(화면 없는 크롬, 그래픽 카드)으로, 서버는 시험 자리 길. A 는 (36, 88) 에서 북쪽을 보고 서 있고, B 는 A 앞 10m
// (36, 98) 에서 남쪽을 보고 A 발 앞 2.5m 로 세열, 섬광, 연막을 하나씩 던진다. A 페이지가 그린 남의 수류탄 (data-nades: 번호, 종류, 그린 장 수,
// 처음과 마지막 방 시각) 과 A 화면의 장면 그림.
//
//   cd harness && npm run netnades
//   cd harness && npm run netnades -- --root <작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { NEUTRAL } from "./bomblib.mjs";

const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const SENS = 0.0022;
const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const GOLD = {};
for (const l of md.match(/<!-- 남의 수류탄 목표 시작 -->([\s\S]*?)<!-- 남의 수류탄 목표 끝 -->/)[1].split("\n").filter((x) => x.trim().startsWith("|")).slice(2)) {
  const [name, key, min, max] = l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const num = (s) => (s === "-" ? null : Number(s));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
}
const rows = [];
let failed = 0;
function check(key, value, unit = "", note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  if (!ok) failed++;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${+value.toFixed(2)}${unit}${note ? ` (${note})` : ""}`, g.min !== null ? `${g.min}${unit} 이상` : `${g.max}${unit} 이하`]);
}
const out = join(makeOutDir("netnades"), LABEL);
mkdirSync(join(out, "장"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// 던지는 각: 서버와 같은 sim 으로 B 자리에서 던진 수류탄이 A 발 앞 2.5m 에 떨어지는 pitch
const at = (p) => pathToFileURL(join(SRC, p)).href;
const G = await import(at("shared/sim/game.js"));
const COL = await import(at("shared/sim/collision.js"));
const W = await import(at("shared/weapons.js"));
const plan = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const boxes = COL.indexBoxes(COL.buildColliders(plan));
const RAY = await import(at("shared/sim/raycast.js"));
const MAP = await import(at("shared/bot/map.js"));
// 자리: A 와 B 가 10m 떨어져 서로 몸 세 점이 보이고 사이가 걸을 수 있는 곳 (처음 판은 A (36, 88) 북쪽 10m 가 담 너머였다)
const blocked = (a, b) => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const dir = d.map((v) => v / len);
  for (const box of COL.rayBoxes(boxes, a, dir, len)) {
    const r = RAY.rayBox(a, dir, box, len);
    if (r && r.dist < len - 1e-6) return true;
  }
  return false;
};
const { isOpen } = await import("./bomblib.mjs");
const openAt = (p) => isOpen(plan, boxes, p[0], p[1], 0.6);
let A_AT = null;
let B_AT = null;
{
  const m = MAP.buildBotMap(plan);
  let seed = 7;
  const rng = () => ((seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
  for (let k = 0; k < 20000 && !A_AT; k++) {
    const p = MAP.randomSpot(m, rng);
    const q = p && [p[0], p[1] + 10];
    if (!p || !openAt(p) || !openAt(q)) continue;
    let ok = [0.5, 1.1, 1.6].every((z) => !blocked([p[0], p[1], 1.7], [q[0], q[1], z]) && !blocked([q[0], q[1], 1.7], [p[0], p[1], z]));
    for (let t = 0; ok && t <= 10; t += 0.5) ok = openAt([p[0], p[1] + t]);
    if (ok) (A_AT = p.map((v) => Math.round(v * 100) / 100)), (B_AT = [A_AT[0], A_AT[1] + 10]);
  }
}
const TARGET = [A_AT[0], A_AT[1] + 2.5];
function pitchFor(kind) {
  let best = null;
  for (let q = -0.4; q <= 0.6; q += 0.02) {
    const g = G.createGame(plan, 1, `at:${B_AT[0]},${B_AT[1]},180`, boxes);
    const inp = (o) => ({ ...NEUTRAL, yaw: Math.PI, pitch: q, ...o });
    G.stepGame(g, inp({ slot: 4 }));
    for (let k = 0; k < 6 && g.weapon.id !== kind; k++) for (let w = 0; w < 6; w++) G.stepGame(g, inp(w ? {} : { cycleGrenade: true }));
    for (let w = 0; w < 80 && g.tick < g.weapon.drawEndTick; w++) G.stepGame(g, inp({}));
    for (let w = 0; w < 40 && !g.grenades.length; w++) G.stepGame(g, inp({ fire: true }));
    const gr = g.grenades[0];
    let last = null;
    for (let w = 0; w < 200 && gr && g.grenades.includes(gr); w++) (last = [gr.x, gr.y]), G.stepGame(g, inp({}));
    if (last && (!best || Math.hypot(last[0] - TARGET[0], last[1] - TARGET[1]) < best.d)) best = { q, d: Math.hypot(last[0] - TARGET[0], last[1] - TARGET[1]) };
  }
  return best.q;
}
const NADES = [["frag", "천둥"], ["flash", "번개"], ["smoke", "안개"]].map(([id, name]) => ({ id, name, pitch: pitchFor(id), fuse: W.weaponDef(id).throw.fuseTicks }));

console.log(`남의 수류탄 (${LABEL})`);
const dist = mkdtempSync(join(tmpdir(), "hodlstrike-netnades-"));
await build(join(SRC, "client"), dist);
const server = spawn(process.execPath, [...TEST_SEAT, join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const BASE = `http://127.0.0.1:${port}`;
const browser = await launchLive();
const errors = [];
async function open(url) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  return page;
}
const join_ = async (page, name, how) => {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 60 });
  await page.click(how);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
};
const record = { label: LABEL, nades: [], at: { A: A_AT, B: B_AT } };
log(`자리 A (${A_AT}), B (${B_AT})`);
const A = await open(`${BASE}/?spawn=at:${A_AT[0]},${A_AT[1]},0`);
record.gpu = await liveGpu(A);
await join_(A, "가람", "#make-room");
const link = await A.inputValue("#room-link");
await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
await A.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
await wait(300);
// A 는 조금 내려다본다 (발 앞에 떨어지는 수류탄이 화면에 들게)
await A.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 + 0.2 / SENS, { steps: 5 });
const B = await open(`${link}?spawn=at:${B_AT[0]},${B_AT[1]},180`);
await join_(B, "벼리", "#join-room");
await B.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
await B.waitForFunction(() => !!document.pointerLockElement);
await wait(1500);
const camB = async () => (await B.evaluate(() => document.body.dataset.cam)).split(":").map(Number);
const mouseB = { y: VIEWPORT.height / 2 };
const shots = [];
for (const n of NADES) {
  await B.keyboard.press("Digit4");
  await wait(300);
  for (let k = 0; k < 4 && (await B.evaluate(() => document.getElementById("weapon")?.textContent)) !== n.name; k++) (await B.keyboard.press("KeyG"), await wait(300));
  await wait(700);
  for (let k = 0; k < 20; k++) {
    const c = await camB();
    const dp = n.pitch - c[5];
    if (Math.abs(dp) < 0.005) break;
    mouseB.y += -dp / SENS;
    await B.mouse.move(VIEWPORT.width / 2, mouseB.y);
    await wait(40);
  }
  const before = await A.evaluate(() => document.body.dataset.nades ?? "");
  await B.mouse.down();
  await wait(60);
  await B.mouse.up();
  const t0 = Date.now();
  // A 화면을 0.15초마다
  for (let k = 0; k < 12; k++) {
    const f = join(out, "장", `${n.id}_${String(k).padStart(2, "0")}.jpg`);
    await A.screenshot({ path: f, type: "jpeg", quality: 75 });
    shots.push({ f, label: `${n.name} ${((Date.now() - t0) / 1000).toFixed(2)}초` });
    await wait(80);
  }
  await wait(n.id === "smoke" ? 3000 : 1500);
  const after = await A.evaluate(() => document.body.dataset.nades ?? "");
  const fresh = after.split(",").filter((x) => x && !before.split(",").includes(x) && x.split(":")[2] === n.id);
  // 같은 수류탄의 줄은 그릴 때마다 바뀐다: 마지막 것
  const last = fresh.at(-1);
  const [, , type, frames, first, lastRt] = last ? last.split(":") : [];
  const shown = last ? Math.min(1, (Number(lastRt) - Number(first) + 3) / n.fuse) : 0;
  record.nades.push({ id: n.id, pitch: n.pitch, entry: last ?? null, frames: Number(frames ?? 0), shown });
  log(`${n.name}: A 화면이 그린 장 ${frames ?? 0}, 그려진 시간의 몫 ${(shown * 100).toFixed(1)}%`);
}
// 수류탄은 작아 화면 가운데 아래(480 × 300)를 잘라 두 배로 (사람 눈으로 가를 수 있게)
const sheetFile = join(out, `남의수류탄_A화면_${LABEL}.png`);
const picked = shots.filter((_, i) => i % 3 === 0);
for (const s of picked) ffmpegSync(["-v", "error", "-y", "-i", s.f, "-vf", "crop=480:300:400:200,scale=960:600", "-q:v", "3", s.f.replace(/\.jpg$/, "_크게.jpg")]);
await sheet(browser, picked.map((s) => s.f.replace(/\.jpg$/, "_크게.jpg")), picked.map((s) => s.label), sheetFile, 4, 400);
await browser.close();
if (server.exitCode == null) server.kill("SIGTERM"); // 다른 실제 크롬 검사처럼 끝에서 끈다 (빠뜨려 편 마무리가 멈췄다, docs/하네스.md 53장 (라))
check("nade_shown", Math.min(...record.nades.map((x) => x.shown * 100)), "%", record.nades.map((x) => `${x.id} ${(x.shown * 100).toFixed(1)}% (장 ${x.frames})`).join(", "));
check("nade_errors", errors.length, "", errors.slice(0, 2).join(" / "));
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
console.log(`장면 그림: ${relative(ROOT, sheetFile)}`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows, failed, errors: errors.slice(0, 10), sheet: relative(ROOT, sheetFile) }, null, 1));
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄`);
