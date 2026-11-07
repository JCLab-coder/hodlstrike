// 150ms 에서도 내 몸이 내 입력에 바로 움직이는가 (기획서 3-8, docs/하네스.md 49.9). 배포 빌드, 실제 크롬(화면 없는 크롬, 그래픽 카드로
// 그린다) 창 하나가 중계(relayworker.mjs)를 거쳐 페이지와 웹소켓을 받고 방을 만든다. W 와 S 를 번갈아 0.25초씩 TRIALS 번 누른다
// (크롬 안으로 넣는 키). 페이지가 열리기 전에 넣는 스크립트(lagTrace)가 requestAnimationFrame 을 감싸, 게임이 장을 그린 바로 뒤
// WebGL 의 그린 픽셀(화면 왼쪽 아래 바닥 띠, 손과 총과 조준점을 피한 곳)을 읽는다. 키를 누른 때(이벤트 timeStamp)부터 그 띠가 누르기
// 전 장과 처음 달라진 장(그 장을 그린 뒤의 performance.now)까지가 '입력에서 내 화면' 이다.
// 금: 지연 없는 판과 왕복 150ms 판의 가운데값 차이 16.7ms (한 장) 안. 내 몸은 내 sim 으로 먼저 움직이므로 망 지연이 붙으면 안 된다.
//
//   cd harness && npm run inputlag

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";
import { startRelayWorker } from "./relayworker.mjs";

const TRIALS = 20;
const GOLD = { frameMs: 1000 / 60 };
const CONDS = [
  { name: "지연 없이", delay: 0 },
  { name: "왕복 150ms", delay: 75 },
];

const out = makeOutDir("inputlag");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

// 페이지 안: 그린 직후의 픽셀 띠와 키를 누른 때
function lagTrace() {
  const tr = (window.__lag = { keys: [], moves: [], idle: [], frames: 0 });
  let gl = null;
  let last = null;
  let waiting = null; // { at, base }
  const raf = window.requestAnimationFrame.bind(window);
  const strip = () => {
    const c = document.querySelector("canvas");
    if (!c) return null;
    gl ??= c.getContext("webgl2") ?? c.getContext("webgl");
    if (!gl) return null;
    const w = Math.floor(gl.drawingBufferWidth * 0.3);
    const x = Math.floor(gl.drawingBufferWidth * 0.08);
    const y = Math.floor(gl.drawingBufferHeight * 0.25); // 아래에서 25% (화면 아래쪽 바닥)
    const px = new Uint8Array(w * 4);
    gl.readPixels(x, y, w, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  };
  window.requestAnimationFrame = (cb) =>
    raf((ts) => {
      cb(ts);
      const now = strip();
      if (!now) return;
      tr.frames += 1;
      if (waiting) {
        let n = 0;
        for (let i = 0; i < now.length; i += 4) if (Math.abs(now[i] - waiting.base[i]) + Math.abs(now[i + 1] - waiting.base[i + 1]) + Math.abs(now[i + 2] - waiting.base[i + 2]) >= 6) n += 1;
        if (n >= 3) {
          (waiting.idle ? tr.idle : tr.moves).push({ key: waiting.at, frame: performance.now(), ms: performance.now() - waiting.at, changed: n });
          waiting = null;
        } else if (waiting.idle && performance.now() - waiting.at > 300) waiting = null;
      }
      last = now;
    });
  // 대조: 키 없이 같은 셈을 걸어 둔다 (0.3초 안에 바뀌면 움직임이 아닌 것을 잡는 셈이다)
  tr.arm = () => last && (waiting = { at: performance.now(), base: last, idle: true });
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.repeat || !/^Key[WS]$/.test(e.code)) return;
      tr.keys.push(e.timeStamp);
      if (last) waiting = { at: e.timeStamp, base: last };
    },
    true,
  );
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-inputlag-"));
await build(CLIENT, dist);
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
const record = { gold: GOLD, conds: [] };
const med = {};
try {
  for (const cond of CONDS) {
    const relay = await startRelayWorker({ host: "127.0.0.1", port });
    relay.set({ delay: cond.delay, jitter: 0 });
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    await ctx.addInitScript(pointerLockStandIn);
    await ctx.addInitScript(lagTrace);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${relay.port}/`, { timeout: 120_000 });
    record.gpu ??= await liveGpu(page);
    await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120_000 });
    await page.click("#nick");
    await page.keyboard.type("가람", { delay: 30 });
    await page.click("#make-room");
    await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 30_000 });
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => !!document.pointerLockElement);
    await wait(1500);
    for (let i = 0; i < TRIALS; i++) {
      const key = i % 2 ? "s" : "w";
      await page.keyboard.down(key);
      await wait(250);
      await page.keyboard.up(key);
      await wait(400);
      await page.evaluate(() => window.__lag.arm());
      await wait(350);
    }
    const tr = await page.evaluate(() => window.__lag);
    const ms = tr.moves.map((m) => m.ms);
    med[cond.name] = median(ms);
    record.conds.push({ cond, keys: tr.keys.length, moves: tr.moves, frames: tr.frames });
    row(`${cond.name}: 대조, 키 없이 0.3초 안에 바뀐 장으로 잡힌 수`, `${tr.idle.length}번 (${TRIALS}번 걸어 둠)`, "0번", tr.idle.length === 0);
    row(`${cond.name}: 키를 누르고 내 화면이 움직이기까지 (가운데값)`, `${median(ms).toFixed(1)}ms (${ms.length}/${tr.keys.length}번, ${Math.min(...ms).toFixed(1)} ~ ${Math.max(...ms).toFixed(1)}ms)`, `${TRIALS}번 모두 잼`, ms.length === TRIALS && tr.keys.length === TRIALS);
    await ctx.close();
    await relay.close();
  }
  const diff = Math.abs(med["왕복 150ms"] - med["지연 없이"]);
  row("왕복 150ms 와 지연 없이의 가운데값 차이", `${diff.toFixed(1)}ms`, `${GOLD.frameMs.toFixed(1)}ms (한 장) 안`, diff <= GOLD.frameMs);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
