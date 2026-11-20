// 화면 쪽 견줌 (기획서 5-9 더함 '느려진 느낌' 의 화면 쪽, 2026-11-20 감독 지시, 금은 기획서에 재기 전에 적음).
// 한 판의 배포 빌드와 서버를 (--root 사본이면 그 사본에서) 띄우고, 실제 크롬 한 창 (화면 없는 크롬, 그래픽 카드) 이 중계 (왕복 100ms 흔들림
// 30ms, 서울과 비슷한 망) 를 거쳐 붙는다.
//  1) 누르고 화면까지: 혼자 방에서 W 와 S 를 번갈아 0.25초씩 스무 번 (inputlag.mjs 와 같은 셈: 키를 누른 때부터 바닥 띠의 픽셀이 처음 바뀐 장까지)
//  2) 프레임: '폭탄전 방 만들기' (봇 보통, 팀마다 5, 서울의 '사람 하나와 봇 아홉' 과 같은 꼴) 에서 싸움이 열린 뒤 60초 동안 장마다 걸린 시간
//     (requestAnimationFrame 사이). 사람은 마우스로 좌우를 둘러보고 W 로 조금씩 걷는다. 쓰러지면 같은 팀 봇을 구경한다 (두 판 같은 길)
//
//   cd harness && node screencmp.mjs [--root <작업 사본>] [--label 이름]

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";
import { startRelayWorker } from "./relayworker.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", SRC === resolve(ROOT) ? "지금" : "사본");
const TRIALS = 20;
const FRAME_S = 60;
const out = join(makeOutDir("screencmp"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, ok = true) => rows.push({ name, value: String(value), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, f) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(f * s.length))] : NaN;
};

// 장마다: 걸린 시간 (rAF 사이) 과, 키를 누른 뒤 바닥 띠가 처음 바뀐 장 (inputlag.mjs 의 lagTrace 와 같은 셈)
function trace() {
  const tr = (window.__sc = { gaps: [], moves: [], keys: 0, round: null, recording: false });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "round") tr.round = m;
        } catch {}
      });
    }
  };
  let gl = null;
  let last = null;
  let waiting = null;
  let prevTs = null;
  const raf = window.requestAnimationFrame.bind(window);
  const strip = () => {
    const c = document.querySelector("canvas");
    if (!c) return null;
    gl ??= c.getContext("webgl2") ?? c.getContext("webgl");
    if (!gl) return null;
    const w = Math.floor(gl.drawingBufferWidth * 0.3);
    const px = new Uint8Array(w * 4);
    gl.readPixels(Math.floor(gl.drawingBufferWidth * 0.08), Math.floor(gl.drawingBufferHeight * 0.25), w, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  };
  window.requestAnimationFrame = (cb) =>
    raf((ts) => {
      cb(ts);
      const now = performance.now();
      if (tr.recording && prevTs !== null) tr.gaps.push(+(now - prevTs).toFixed(2));
      prevTs = now;
      if (!waiting) return;
      const px = strip();
      if (!px) return;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - waiting.base[i]) + Math.abs(px[i + 1] - waiting.base[i + 1]) + Math.abs(px[i + 2] - waiting.base[i + 2]) >= 6) n += 1;
      if (n >= 3) tr.moves.push(+(now - waiting.at).toFixed(1)), (waiting = null);
    });
  // 누르기 바로 전 장의 띠를 잡아 둔다 (장마다 읽으면 그 셈이 프레임을 늦춘다)
  tr.base = () => {
    last = strip();
  };
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.repeat || !/^Key[WS]$/.test(e.code) || !last) return;
      tr.keys += 1;
      waiting = { at: e.timeStamp, base: last };
    },
    true,
  );
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-screencmp-"));
onShutdown(() => rmSync(dist, { recursive: true, force: true }));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist, {}, { deploy: true });
const server = spawn(process.execPath, [join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 20초 안에 듣기 시작하지 않았다")), 20_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const relay = await startRelayWorker({ host: "127.0.0.1", port });
relay.set({ delay: 50, jitter: 30 });
const browser = await launchLive();
const errors = [];
const record = { label: LABEL, root: SRC };

async function open(button) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(trace);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${relay.port}/`, { timeout: 120_000 });
  record.gpu ??= await liveGpu(page);
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120_000 });
  await page.click("#nick");
  await page.keyboard.type("견줌", { delay: 30 });
  await page.click(button);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 30_000 });
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  return { ctx, page };
}

try {
  // 1) 누르고 화면까지 (혼자 방)
  {
    const { ctx, page } = await open("#make-room");
    await wait(2000);
    for (let i = 0; i < TRIALS; i++) {
      await page.evaluate(() => window.__sc.base());
      await wait(50);
      const key = i % 2 ? "s" : "w";
      await page.keyboard.down(key);
      await wait(250);
      await page.keyboard.up(key);
      await wait(500);
    }
    const tr = await page.evaluate(() => window.__sc);
    record.lag = tr.moves;
    row("누르고 화면까지 (가운데값, ms)", `${pct(tr.moves, 0.5)} (${tr.moves.length}/${tr.keys}번, 90번째 ${pct(tr.moves, 0.9)})`, tr.moves.length === TRIALS);
    await ctx.close();
  }
  // 2) 프레임 (봇 아홉 폭탄전 방)
  {
    const { ctx, page } = await open("#make-bomb");
    await page.waitForFunction(() => window.__sc.round?.phase === "fight", null, { timeout: 60_000 });
    await page.evaluate(() => (window.__sc.recording = true));
    const t0 = Date.now();
    let k = 0;
    while (Date.now() - t0 < FRAME_S * 1000) {
      // 좌우로 둘러보고 (마우스) 조금 걷는다
      await page.mouse.move(VIEWPORT.width / 2 + (k % 2 ? 200 : -200), VIEWPORT.height / 2, { steps: 20 });
      await page.keyboard.down("w");
      await wait(400);
      await page.keyboard.up("w");
      await wait(600);
      k += 1;
    }
    await page.evaluate(() => (window.__sc.recording = false));
    const tr = await page.evaluate(() => window.__sc);
    const g = tr.gaps;
    record.frames = { n: g.length, p50: pct(g, 0.5), p99: pct(g, 0.99), over33: g.filter((v) => v > 33.4).length, worst: Math.max(...g) };
    row("프레임: 장 사이 가운데값 (ms)", record.frames.p50, g.length > FRAME_S * 30);
    row("프레임: 장 사이 99번째 (ms)", record.frames.p99);
    row("프레임: 33.4ms 넘은 장 (1분에)", +((record.frames.over33 * 60) / FRAME_S).toFixed(1));
    row("프레임: 가장 긴 장 사이 (ms)", record.frames.worst);
    await ctx.close();
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, false);
} finally {
  await browser.close();
  await relay.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, errors.length === 0);
console.log(table(["줄", "잰 값", ""], rows.map((r) => [r.name, r.value, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1, "재지 못한 줄이 있다 (위 표의 × 줄)", "모두 잼 (견줌은 기획서 5-9)");
