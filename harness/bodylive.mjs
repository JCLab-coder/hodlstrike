// 몸끼리 막기를 배포 빌드 두 창 영상으로 (기획서 3-7, docs/하네스.md 49.8). 게임 서버가 배포 빌드를 --static 으로 내주고, 실제 크롬
// (화면 없는 크롬, 그래픽 카드로 그린다)의 두 창이 같은 방에 들어간다. A 는 defend_1 (36, 88) 에서 남쪽을, B 는 defend_2 (36, 84) 에서
// 북쪽으로 돌아서서 서로를 본다. 둘이 W 를 눌러 마주 걸어와 부딪친 뒤에도 2초 더 민다 (크롬 안으로 넣는 키와 마우스).
// 두 창의 화면을 장마다 받아 영상(A화면.webm, B화면.webm)과 장면 그림(장면.png, 위 A 아래 B)을 만든다. 사람(Claude)이 연다:
// 서로를 지나가지 않고 몸이 닿은 채 멈추는가, 화면이 떨리거나 튀지 않는가. 숫자는 bodies.mjs.
//
//   cd harness && npm run bodylive
//   cd harness && npm run bodylive -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const SENS = 0.0022;

const out = join(makeOutDir("bodylive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-bodylive-"));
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
async function screencast(page, dir) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(dir, String(shots.length + 1).padStart(5, "0") + ".jpg");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  return { shots, stop: () => cdp.send("Page.stopScreencast") };
}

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

const record = { label: LABEL, root: SRC };
try {
  const A = await open(`http://127.0.0.1:${port}/`);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  await A.click("#team-tiger");
  await A.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const B = await open(await A.inputValue("#room-link"));
  await join_(B, "벼리", "#join-room");
  await B.click("#team-tiger");
  await B.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const spawns = [await A.evaluate(() => document.body.dataset.spawn), await B.evaluate(() => document.body.dataset.spawn)];
  if (spawns[0] !== "defend_1" || spawns[1] !== "defend_2") throw new Error(`시작 자리가 defend_1, defend_2 가 아니다 (${spawns})`);
  await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  // B 는 북쪽(A 쪽)으로 돌아선다 (synclive.mjs 의 돌리기: 창 끝에 닿으면 잠금을 풀고 반대쪽에서 다시 잠가 이어 쓸어 넘긴다.
  // 처음에는 창 너비 밖까지 한 번에 쓸어 덜 돌아서 B 가 벽으로 걸어갔다, 2026-11-07)
  await turn(B, Math.PI);
  await wait(800);
  const castA = await screencast(A, join(out, "장", "A"));
  const castB = await screencast(B, join(out, "장", "B"));
  registerFrames(join(out, "장", "A"), join(out, "A화면.webm"));
  registerFrames(join(out, "장", "B"), join(out, "B화면.webm"));
  await wait(500);
  const t0 = Date.now();
  await Promise.all([A.keyboard.down("w"), B.keyboard.down("w")]);
  await wait(2600);
  await Promise.all([A.keyboard.up("w"), B.keyboard.up("w")]);
  await wait(500);
  const t1 = Date.now();
  await castA.stop();
  await castB.stop();
  await wait(300);
  makeVideo(join(out, "장", "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  makeVideo(join(out, "장", "B"), castB.shots.map((s) => s.t), join(out, "B화면.webm"));
  // 걷기 시작부터 0.25초마다 두 창의 장
  const at = (shots, ms) => shots.find((s) => s.t * 1000 >= ms) ?? shots.at(-1);
  const pics = [];
  const labels = [];
  for (const [name, cast] of [["A", castA], ["B", castB]])
    for (let k = 0; k < 12; k++) {
      const ms = t0 - 300 + k * 280;
      pics.push(at(cast.shots, ms).file);
      labels.push(`${name} ${(k * 0.28 - 0.3).toFixed(2)}초`);
    }
  await sheet(browser, pics, labels, join(out, "장면.png"), 12, 200);
  record.frames = { A: castA.shots.length, B: castB.shots.length, seconds: (t1 - t0) / 1000 };
  row("두 창 화면을 받은 장", `A ${castA.shots.length}, B ${castB.shots.length}`, "둘 다 60장 넘게", castA.shots.length > 60 && castB.shots.length > 60);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`영상과 장면 그림: ${relative(ROOT, out)}/ (사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
