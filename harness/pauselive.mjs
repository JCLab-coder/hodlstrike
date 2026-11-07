// 브라우저가 멈췄다 돌아올 때의 내 시점 (기획서 3-6 '시점 튐', docs/하네스.md 49.7). 배포 빌드를 실제 크롬(화면 없는 크롬, 그래픽 카드로
// 그린다)과 실제 시계로. 게임 서버가 배포 빌드를 --static 으로 내주고, 창 하나가 방을 만들어 들어간다. W 와 S 로 앞뒤로 뛰는 동안
// 하네스가 그 창의 메인 스레드를 150ms 통째로 막는다 (탭 바꾸기나 GC 로 브라우저가 멈춘 것처럼, 갈래마다 한 번, 모두 12번).
// 그동안 서버는 지난 입력으로 돌고(들고 간 틱), 다시 몰려 온 입력의 넘친 몫을 버린다. 그래서 내 몸은 앞으로 한 번, 뒤로 한 번 맞춰진다.
// 맞춤을 한 장에 다 옮기면 화면이 몇 장 동안 앞으로 갔다 돌아온다. 배포 빌드에는 게임 속을 읽는 통로가 없으므로 playlive.mjs 와 같이
// 화면 픽셀의 튐 지수(잠깐 나타났다 사라짐)로 잰다. 상한은 같은 POP_MAX (docs/하네스.md 20장).
// 멈춘 뒤 한꺼번에 따라잡아 앞으로 크게 간 장(실제로 간 것, 돌아오지 않는다)은 튐 지수가 작다.
//  --no-smooth: 맞춤을 나누지 않는 빌드 (빌드할 때만 VITE_HARNESS_NO_SMOOTH=1, 배포 빌드에는 없다). 고치기 전과 같은 꼴, 떨어져야 한다.
// 결과: harness-output/pauselive-<시각>/<label>/ 에 화면.webm, 장/, 멈춘 뒤.png (멈춘 때마다 앞 2장 뒤 8장), 기록.json
//
//   cd harness && npm run pauselive
//   cd harness && npm run pauselive -- --no-smooth --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, grayFrames, makeVideo, POP_MAX, popIndex, sheet } from "./playlive.mjs";

const args = process.argv.slice(2);
const NO_SMOOTH = args.includes("--no-smooth");
const LABEL = args.includes("--label") ? args[args.indexOf("--label") + 1] : NO_SMOOTH ? "나누지않음" : "지금";
const PAUSE_MS = 150;
const LEGS = 12; // 앞뒤 갈래 수 (갈래마다 한 번 멈춘다)
const PAUSES_MIN = 10; // 140ms 넘게 멈춘 것이 이만큼은 있어야 잰 것으로 친다

const out = makeOutDir("pauselive");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-pauselive-"));
await build(CLIENT, dist, NO_SMOOTH ? { VITE_HARNESS_NO_SMOOTH: "1" } : {});
const server = spawn(process.execPath, [join(ROOT, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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

const browser = await launchLive();
const errors = [];
const record = { label: LABEL, noSmooth: NO_SMOOTH, pauseMs: PAUSE_MS, pauses: [] };
try {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/`, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  record.gpu = await liveGpu(page);
  await page.click("#nick");
  await page.keyboard.type("가람", { delay: 60 });
  await page.click("#make-room");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await page.waitForFunction(() => !!document.pointerLockElement);
  await wait(1000);

  const dir = join(out, LABEL);
  mkdirSync(join(dir, "장"), { recursive: true });
  registerFrames(join(dir, "장"), join(dir, "화면.webm"));
  const cdp = await page.context().newCDPSession(page);
  const times = [];
  let n = 0;
  cdp.on("Page.screencastFrame", async (f) => {
    n += 1;
    writeFileSync(join(dir, "장", String(n).padStart(5, "0") + ".jpg"), Buffer.from(f.data, "base64"));
    times.push(f.metadata.timestamp);
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  await wait(800);
  for (let leg = 0; leg < LEGS; leg++) {
    const key = leg % 2 ? "s" : "w";
    await page.keyboard.down(key);
    await wait(450);
    // 메인 스레드를 통째로 막는다 (그리기, 입력, 받기 모두 멈춘다)
    const from = Date.now() / 1000;
    const took = await page.evaluate((ms) => {
      const t = performance.now();
      while (performance.now() - t < ms);
      return performance.now() - t;
    }, PAUSE_MS);
    record.pauses.push({ leg, from, ms: +took.toFixed(1) });
    await wait(550);
    await page.keyboard.up(key);
    await wait(150);
  }
  await wait(600);
  await cdp.send("Page.stopScreencast");
  await wait(300);
  record.inRoom = await page.evaluate(() => document.body.dataset.net === "in-room");

  // 화면 픽셀의 튐 지수 (playlive.mjs 와 같은 셈)
  const g = grayFrames(join(dir, "장"), times.length);
  const pop = popIndex(g);
  makeVideo(join(dir, "장"), times.slice(0, g.length), join(dir, "화면.webm"));
  const frames = times.slice(0, g.length).map((t, i) => ({ i: i + 1, t: +(t - times[0]).toFixed(3), pop: +pop[i].toFixed(2) }));
  record.frames = frames;
  const over = frames.filter((f) => f.pop > POP_MAX);
  const maxPop = Math.max(...pop);
  // 멈춘 때마다 그 뒤 첫 장의 앞 2장과 뒤 8장 (넷째까지 그림으로)
  const file = (i) => join(dir, "장", String(i).padStart(5, "0") + ".jpg");
  const picks = [];
  const labels = [];
  for (const p of record.pauses.slice(0, 4)) {
    const k = times.findIndex((t) => t >= p.from + PAUSE_MS / 1000);
    if (k < 0) continue;
    for (let d = -2; d <= 8; d++) {
      const f = frames[k + d];
      if (!f) continue;
      picks.push(file(f.i));
      labels.push(`멈춤${p.leg + 1} ${d >= 0 ? "+" : ""}${d}장 튐 ${f.pop}`);
    }
  }
  await sheet(browser, picks, labels, join(dir, "멈춘뒤.png"), 11, 200);
  const top = [...frames].sort((a, b) => b.pop - a.pop).slice(0, 3);
  const around = top.flatMap((f) => [-2, -1, 0, 1, 2].map((d) => frames[f.i - 1 + d]).filter(Boolean));
  await sheet(browser, around.map((f) => file(f.i)), around.map((f) => `${f.i}장 ${f.t.toFixed(2)}초 튐 ${f.pop}`), join(dir, "가장_튄_장.png"), 5, 260);

  const done = record.pauses.filter((p) => p.ms >= PAUSE_MS - 10).length;
  row(`멈춤: 메인 스레드를 ${PAUSE_MS}ms 막은 횟수`, `${done}번 (갈래 ${LEGS})`, `${PAUSES_MIN}번 넘게`, done >= PAUSES_MIN);
  row(`시점 튐 (화면 픽셀): 튐 지수 ${POP_MAX} 넘는 장${NO_SMOOTH ? " (맞춤을 나누지 않는 빌드)" : ""}`, `${over.length}장 (본 장 ${frames.length}, 가장 큰 ${maxPop.toFixed(2)})`, "0장", frames.length > 300 && over.length === 0);
  row("방에 그대로 있음", record.inRoom ? "예" : "아니오", "예", record.inRoom);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, frames: undefined, rows }, null, 2));
writeFileSync(join(out, LABEL, "기록.json"), JSON.stringify(record, null, 1));
console.log(`영상과 그림: ${relative(ROOT, out)}/${LABEL}/ (사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
