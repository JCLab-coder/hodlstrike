// 두 창의 움직임을 배포 빌드 영상으로 (기획서 3-6, docs/하네스.md 49.7). 게임 서버가 배포 빌드를 --static 으로 내주고, 실제 크롬(화면 없는
// 크롬, 그래픽 카드로 그린다)의 두 창이 같은 방에 들어간다. A 는 적호 수비 시작 자리 defend_1 (36, 88), B 는 defend_2 (36, 84) 에서 4m 앞의
// A 를 본다. A 는 옆(동쪽)으로 돌아서서 뛰기, Shift 로 천천히 걷기, 앉아 걷기로 3m 남짓 갔다가 돌아오고, 제자리에서 두 번 뛰어오른다.
// B 의 화면을 크롬이 그린 장마다 받아 영상(B화면.webm)으로 묶고, 걸음마다 고르게 뽑은 장을 늘어놓은 그림(장면.png)을 만든다. 사람(또는
// Claude)이 그림과 영상을 열어, A 의 군인이 걸음에 맞는 동작으로 움직이는지, 발이 미끄러지거나 순간이동하지 않는지 본다 (숫자는 sync.mjs,
// stride.mjs). 고치기 전과 고친 뒤를 같은 방법으로 찍는다 (--label).
//
//   cd harness && npm run synclive
//   cd harness && npm run synclive -- --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { startRelayWorker } from "./relayworker.mjs";

const args = process.argv.slice(2);
const LABEL = args.includes("--label") ? args[args.indexOf("--label") + 1] : "지금";
// --delay N: 두 창 모두 중계(저만의 워커 스레드)를 거쳐 왕복 N ms 늦게 (기획서 3-8). --root: 다른 작업 사본의 client 와 server 로
const DELAY = args.includes("--delay") ? Number(args[args.indexOf("--delay") + 1]) : 0;
const SRC = resolve(args.includes("--root") ? args[args.indexOf("--root") + 1] : ROOT);
const SENS = 0.0022;

const out = makeOutDir("synclive");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-synclive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const server = spawn(process.execPath, [join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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
let BASE = `http://127.0.0.1:${port}`;
let relay = null;
if (DELAY) {
  relay = await startRelayWorker({ host: "127.0.0.1", port });
  relay.set({ delay: DELAY / 2, jitter: 0 });
  BASE = `http://127.0.0.1:${relay.port}`;
}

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
// 잠금을 풀고 반대쪽 가장자리를 눌러 다시 잠근 뒤 쓸어 넘긴다 (lobby.mjs 와 같은 까닭)
async function turn(page, dyaw) {
  let px = Math.round(-dyaw / SENS);
  const y = VIEWPORT.height - 120;
  while (px !== 0) {
    const dir = Math.sign(px);
    const start = dir > 0 ? 20 : VIEWPORT.width - 20;
    if (await page.evaluate(() => !!document.pointerLockElement)) {
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.pointerLockElement);
    }
    await page.mouse.click(start, y);
    await page.waitForFunction(() => !!document.pointerLockElement);
    let x = start;
    let left = Math.min(Math.abs(px), VIEWPORT.width - 40);
    px -= dir * left;
    while (left > 0) {
      const step = Math.min(40, left);
      x += dir * step;
      left -= step;
      await page.mouse.move(x, y);
      await wait(16);
    }
  }
}
const hold = async (page, keys, ms) => {
  for (const k of keys) await page.keyboard.down(k);
  await wait(ms);
  for (const k of [...keys].reverse()) await page.keyboard.up(k);
};

const record = { label: LABEL, phases: [] };
try {
  const A = await open(`${BASE}/`);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  await A.click("#team-tiger");
  await A.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const link = await A.inputValue("#room-link");
  const B = await open(link);
  await join_(B, "벼리", "#join-room");
  await B.click("#team-tiger");
  await B.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const spawns = [await A.evaluate(() => document.body.dataset.spawn), await B.evaluate(() => document.body.dataset.spawn)];
  if (spawns[0] !== "defend_1" || spawns[1] !== "defend_2") throw new Error(`시작 자리가 defend_1, defend_2 가 아니다 (${spawns})`);
  // B 는 북쪽(A 쪽)을 본다 (defend 는 남쪽을 보고 선다)
  await B.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await turn(B, Math.PI);
  // A 는 동쪽을 본다 (남쪽에서 왼쪽으로 90도)
  await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await turn(A, Math.PI / 2);
  await wait(800);

  // B 의 화면을 장마다 받는다
  const dir = join(out, LABEL);
  mkdirSync(join(dir, "장"), { recursive: true });
  registerFrames(join(dir, "장"), join(dir, "B화면.webm"));
  const cdp = await B.context().newCDPSession(B);
  const times = [];
  let n = 0;
  cdp.on("Page.screencastFrame", async (f) => {
    n += 1;
    writeFileSync(join(dir, "장", String(n).padStart(5, "0") + ".jpg"), Buffer.from(f.data, "base64"));
    times.push(f.metadata.timestamp);
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  const phase = async (name, fn) => {
    const from = Date.now() / 1000;
    await fn();
    record.phases.push({ name, from, to: Date.now() / 1000 });
  };
  await phase("서기", () => wait(1000));
  await phase("뛰기 가기", () => hold(A, ["w"], 700));
  await phase("돌아서기", () => turn(A, Math.PI));
  await phase("뛰기 오기", () => hold(A, ["w"], 700));
  await phase("돌아서기", () => turn(A, Math.PI));
  await phase("천천히 가기", () => hold(A, ["Shift", "w"], 1400));
  await phase("돌아서기", () => turn(A, Math.PI));
  await phase("천천히 오기", () => hold(A, ["Shift", "w"], 1400));
  await phase("돌아서기", () => turn(A, Math.PI));
  await phase("앉아 가기", () => hold(A, ["c", "w"], 1800));
  await phase("돌아서기", () => turn(A, Math.PI));
  await phase("앉아 오기", () => hold(A, ["c", "w"], 1800));
  await phase("점프", async () => {
    await hold(A, [" "], 100);
    await wait(900);
    await hold(A, [" "], 100);
    await wait(900);
  });
  await phase("서기", () => wait(800));
  await cdp.send("Page.stopScreencast");
  await wait(300);

  // 영상과 장면 그림: 걸음마다 고르게 넷씩 (돌아서기는 하나)
  makeVideo(join(dir, "장"), times, join(dir, "B화면.webm"));
  const files = [];
  const labels = [];
  for (const p of record.phases) {
    const idx = times.map((t, i) => [t, i]).filter(([t]) => t >= p.from && t <= p.to).map(([, i]) => i);
    const k = p.name === "돌아서기" ? 1 : 4;
    for (let j = 0; j < k && idx.length; j++) {
      const i = idx[Math.min(idx.length - 1, Math.floor(((j + 0.5) / k) * idx.length))];
      files.push(join(dir, "장", String(i + 1).padStart(5, "0") + ".jpg"));
      labels.push(`${p.name} ${(times[i] - times[0]).toFixed(2)}초`);
    }
  }
  await sheet(browser, files, labels, join(out, `장면_${LABEL}.png`), 6, 300);
  record.frames = times.length;
  const span = times.at(-1) - times[0];
  row("B 화면을 받은 장", `${times.length}장 (${span.toFixed(1)}초, 초당 ${(times.length / span).toFixed(0)}장)`, "초당 30장 넘게", times.length / span > 30);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  await relay?.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 2));
console.log(`영상과 장면 그림: ${relative(ROOT, out)}/ (사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
