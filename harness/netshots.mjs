// 남의 총소리와 수류탄 터짐 (기획서 5-3, docs/하네스.md 52.4). 배포 빌드를 실제 크롬 두 창으로 열어, 쏘는 사람 B 의 총소리와 수류탄이
// 듣는 사람 A 의 화면에서 나는지 A 의 두 귀 녹음(soundtap.mjs 의 audioTap)으로 잰다. 금은 docs/봇.md 3.3 의 '봇 판단 목표' 표의 net_ 줄.
//  - A: ?spawn=at:36,88,0 (수비 시작, 북쪽을 본다)으로 방을 열고 소리를 켠다
//  - B: 그 방에 at:40,86,0 (A 의 동쪽 4.5m, A 의 오른쪽)으로 들어와 북쪽을 보고 0.6초마다 20발, 나갔다가 at:52,86,0 (16m) 으로 와서 20발,
//       그리고 세열, 섬광, 연막을 하나씩 북쪽 위로 던진다
//  - 서버가 판정한 B 의 발 수: B 페이지가 받은 판정(judged, 3-7)의 수 (data-judged)
//
//   cd harness && npm run netshots
//   cd harness && npm run netshots -- --root <작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";
import { audioTap, pull } from "./soundtap.mjs";

const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const SHOTS = 20;
const GAP_MS = 600;
const SAME_S = 0.25; // 이 안에 다시 올라선 것은 같은 소리 덩어리 (총소리 꼬리와 되울림)

// 금: docs/봇.md 3.3 의 표 (하한 앞의 > 는 '넘게')
function readGold() {
  const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
  const m = md.match(/<!-- 봇 판단 목표 시작 -->([\s\S]*?)<!-- 봇 판단 목표 끝 -->/);
  const out = {};
  for (const l of m[1].split("\n").filter((x) => x.trim().startsWith("|")).slice(2)) {
    const [name, key, min, max] = l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    const strict = min.startsWith(">");
    const num = (s) => (s === "-" ? null : Number(s.replace(/[>, ]/g, "")));
    out[key.replace(/`/g, "")] = { name, min: num(min), max: num(max), strict };
  }
  return out;
}
const GOLD = readGold();
const rows = [];
let failed = 0;
function check(key, value, unit = "", note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || (g.strict ? value > g.min : value >= g.min)) && (g.max === null || value <= g.max);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}${unit}` : g.min !== null ? `${g.min}${unit} ${g.strict ? "넘게" : "이상"}` : `${g.max}${unit} 이하`;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${typeof value === "number" ? +value.toFixed(2) : value}${unit}${note ? ` (${note})` : ""}`, gt]);
}

const out = makeOutDir("netshots");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
console.log(`남의 총소리와 수류탄 (${LABEL})`);

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-netshots-"));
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
const record = { label: LABEL, segments: {} };

async function open(url, tap) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  if (tap) await ctx.addInitScript(audioTap, { dry: false });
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
const judged = async (page) => Number(await page.evaluate(() => document.body.dataset.judged ?? "0")); // 아직 판정을 받지 않았으면 0

try {
  const A = await open(`${BASE}/?spawn=at:36,88,0`, true);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await A.waitForFunction(() => window.__tap?.ready, null, { timeout: 10_000 });
  const marks = [];
  const mark = async (name) => marks.push({ name, perf: await A.evaluate(() => performance.now()) });
  const counts = {};
  // B 한 자리: 들어와 잠그고, 20발 (0.6초마다), 판정 수를 센다
  async function bAt(spot, name, extra) {
    const B = await open(`${link}?spawn=at:${spot},0`, false);
    await join_(B, "벼리", "#join-room");
    await B.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await B.waitForFunction(() => !!document.pointerLockElement);
    await wait(1500);
    const j0 = await judged(B);
    await mark(name);
    for (let k = 0; k < SHOTS; k++) {
      await B.mouse.down();
      await wait(40);
      await B.mouse.up();
      await wait(GAP_MS - 40);
    }
    await wait(800);
    await mark("쉼");
    const j1 = await judged(B);
    if (process.env.NETSHOTS_DEBUG) log(JSON.stringify(await B.evaluate(() => ({ ...document.body.dataset, lock: !!document.pointerLockElement, status: document.querySelector("#status")?.textContent }))).slice(0, 600));
    counts[name] = Number.isFinite(j0) && Number.isFinite(j1) ? j1 - j0 : NaN;
    log(`B ${name}: 판정 받은 쏘기 ${counts[name]}`);
    if (extra) await extra(B);
    await B.context().close();
    await wait(1500);
  }
  await mark("쉼");
  await bAt("40,86", "4.5m");
  await bAt("52,86", "16m", async (B) => {
    // 북쪽 위로 조금 들고 던진다 (4 는 세열, G 는 다음 수류탄)
    for (let k = 0; k < 6; k++) (await B.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 - 15 * (k + 1))), await wait(16);
    for (const [name, g] of [["세열", 0], ["섬광", 1], ["연막", 2]]) {
      await B.keyboard.press("Digit4");
      await wait(700);
      for (let k = 0; k < g; k++) (await B.keyboard.press("KeyG")), await wait(700);
      await wait(400);
      await mark(name);
      await B.mouse.down();
      await wait(60);
      await B.mouse.up();
      await wait(4500); // 신관과 날아가는 시간
      await mark("쉼");
    }
  });

  // ---------------------------------------------------- 녹음 자르기와 재기
  const rec = await pull(A);
  const idx = (perf) => Math.round((rec.ctxOf(perf) - rec.t0) * rec.rate);
  const spans = {};
  for (let k = 0; k < marks.length - 1; k++) if (marks[k].name !== "쉼") spans[marks[k].name] = { from: idx(marks[k].perf), to: idx(marks[k + 1].perf) };
  const powDb = (x, a, b) => {
    let s = 0;
    for (let i = a; i < b; i++) s += x[i] * x[i];
    return 10 * Math.log10(s / Math.max(1, b - a) + 1e-20);
  };
  const frameDb = (a, b) => {
    const n = Math.round(rec.rate * 0.01);
    const o = [];
    for (let i = a; i + n <= b; i += n) o.push(Math.max(powDb(rec.xl, i, i + n), powDb(rec.xr, i, i + n)));
    return o;
  };
  const all = Object.values(spans).flatMap((s) => frameDb(s.from, s.to));
  const ref = all.length ? Math.max(...all) : -100;
  const bursts = (s) => {
    if (ref < -90) return 0; // 녹음이 통째로 조용하다 (아무 소리도 나지 않았다)
    const f = frameDb(s.from, s.to);
    let n = 0;
    let last = -Infinity;
    for (let i = 1; i < f.length; i++)
      if (f[i] > ref - 30 && f[i - 1] <= ref - 30) {
        if (i - last > SAME_S * 100) n += 1;
        last = i;
      }
    return n;
  };
  for (const [name, s] of Object.entries(spans)) record.segments[name] = { l: powDb(rec.xl, s.from, s.to), r: powDb(rec.xr, s.from, s.to), bursts: bursts(s), judged: counts[name] ?? null };
  const S = record.segments;
  const pw = (s) => 10 * Math.log10((10 ** (s.l / 10) + 10 ** (s.r / 10)) / 2);
  check("net_shot_near", Number.isFinite(counts["4.5m"]) ? S["4.5m"].bursts - counts["4.5m"] : NaN, "", `소리 덩어리 ${S["4.5m"].bursts}, 서버 판정 ${counts["4.5m"]}`);
  check("net_shot_far", Number.isFinite(counts["16m"]) ? S["16m"].bursts - counts["16m"] : NaN, "", `소리 덩어리 ${S["16m"].bursts}, 서버 판정 ${counts["16m"]}`);
  const gm = ["세열", "섬광", "연막"].filter((k) => !(S[k]?.bursts >= 1));
  check("net_burst_missing", gm.length, "", `세열 ${S["세열"]?.bursts}, 섬광 ${S["섬광"]?.bursts}, 연막 ${S["연막"]?.bursts}${gm.length ? `. 없는 것 ${gm.join(", ")}` : ""}`);
  check("net_side_db", S["4.5m"].bursts > 0 ? S["4.5m"].r - S["4.5m"].l : NaN, "dB", S["4.5m"].bursts > 0 ? "" : "4.5m 에서 들린 소리가 없다");
  check("net_far_db", S["4.5m"].bursts > 0 && S["16m"].bursts > 0 ? pw(S["4.5m"]) - pw(S["16m"]) : NaN, "dB", S["16m"].bursts > 0 ? "" : "들린 소리가 없다");
  record.ref = ref;
  writeFileSync(join(out, "녹음.json"), JSON.stringify({ rate: rec.rate, spans }, null, 1));
} catch (e) {
  rows.push(["×", "돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지"]);
  failed++;
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
check("net_errors", errors.length, "", errors.slice(0, 2).join(" / "));
console.log(table(["", "잰 것", "잰 값", "금"], rows));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.3)`);
