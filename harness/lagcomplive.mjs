// 렉 보정을 배포 빌드와 실제 크롬과 실제 시계로 (기획서 5-6 의 첫 줄, docs/하네스.md 53장). 화면 없는 크롬(그래픽 카드로 그린다) 창 A 와
// 가짜 플레이어 B(Node, 브라우저와 같은 predict.js)가 같은 중계(relayworker.mjs)를 거쳐 서버에 붙는다. 판마다 서버를 새로 띄워 방과 자리의
// 씨앗이 같다 (같은 차례로 들어간다). 판: 지연 없이, 왕복 150ms 흔들림 30ms.
//  (가) 입력에서 화면: A 혼자 연 방에서 W, S 를 0.25초씩 20번. 키부터 그린 화면 띠(화면 왼쪽 아래 바닥)가 바뀐 장까지의 장 수 (inputlag 의 셈).
//      지연 판의 장 수가 지연 없는 판의 가장 큰 장 수보다 큰 것 0.
//  (나) 서 있는 B: A 는 시작 자리에서 B 쪽을 보고 마우스로 B 의 몸통까지 내려 겨눈 채, B 가 살아 있을 때만 0.8초마다 한 번 누른다 (100발).
//      페이지가 받은 서버 판정(snap 의 judged)으로 k 번째 발끼리 두 판을 견주어, 지연 판에서만 빗나간 발 0.
//  (다) 장면 (지연 판만, 화면을 받아 영상과 그림): 서 있는 B 를 쏜다, 좌우로 뛰는 B 가 조준점을 지날 때 쏜다, 벽 뒤로 숨는 B 를 모퉁이 앞에서
//      연사한다. 쏜 때 둘레의 장을 가운데를 잘라 늘어놓는다. 사람(Claude)이 연다.
//
//   cd harness && npm run lagcomplive
//   cd harness && npm run lagcomplive -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build, makeVideo } from "./playlive.mjs";
import { startRelayWorker } from "./relayworker.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const GOLD = { laterFrames: 0, trials: 20, shots: 100, moreMiss: 0 };
const SENS = 0.0022; // shared/config.js 의 VIEW.mouseSensitivity
const CONDS = [
  { name: "지연 없이", delay: 0, jitter: 0, scenes: false },
  { name: "왕복 150ms 흔들림 30ms", delay: 75, jitter: 30, scenes: true },
];

const out = join(makeOutDir("lagcomplive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);

const PLAN = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const imp = (rel) => import(pathToFileURL(join(SRC, rel)).href);
const protocol = await imp("shared/net/protocol.js");
const { createPredictor } = await imp("shared/net/predict.js");

// 자리 (lagcomp.mjs 와 같다)
const A_AT = [59.06, 8.94];
const A_YAW = 85.9;
const B_AT = [49.68, 9.61];
const SIDE = [0.071, 0.9975];
const HIDE = 2.8;
const STRAFE = 1.2;
const B_YAW = (Math.atan2(-SIDE[0], SIDE[1]) * 180) / Math.PI;
const B_FACE = (Math.atan2(-(A_AT[0] - B_AT[0]), A_AT[1] - B_AT[1]) * 180) / Math.PI;

// 페이지 안: 받은 판정, 그린 장 수와 화면 띠, 키, 조준점의 맞힘 표시
function lcTrace() {
  // downs, ups: 받은 방의 맞힘의 쓰러짐과 다시 태어남 (받은 때), crossAt: 조준점 맞힘 표시가 붙은 때 (5-7 의 '쓰러짐을 받은 뒤의 표시')
  const tr = (window.__lc = { judged: [], keys: [], moves: [], idle: [], frames: 0, cross: 0, downs: [], ups: [], crossAt: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "snap" && m.judged) for (const j of m.judged) tr.judged.push({ t: performance.now(), seq: j[0], id: j[1], part: j[2] });
          if (m.t === "snap") for (const h of m.hits ?? []) if (h[6]) tr.downs.push({ t: performance.now(), id: h[1] });
          if (m.t === "snap") for (const x of m.spawns ?? []) tr.ups.push({ t: performance.now(), id: x[0] });
        } catch {}
      });
    }
  };
  let gl = null;
  let last = null;
  let waiting = null;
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
      if (!tr.watch) return;
      const now = strip();
      if (!now) return;
      tr.frames += 1;
      if (waiting) {
        let n = 0;
        for (let i = 0; i < now.length; i += 4) if (Math.abs(now[i] - waiting.base[i]) + Math.abs(now[i + 1] - waiting.base[i + 1]) + Math.abs(now[i + 2] - waiting.base[i + 2]) >= 6) n += 1;
        if (n >= 3) {
          (waiting.idle ? tr.idle : tr.moves).push({ ms: performance.now() - waiting.at, frames: tr.frames - waiting.frame });
          waiting = null;
        } else if (waiting.idle && performance.now() - waiting.at > 300) waiting = null;
      }
      last = now;
    });
  tr.arm = () => last && (waiting = { at: performance.now(), base: last, frame: tr.frames, idle: true });
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.repeat || !/^Key[WS]$/.test(e.code) || !tr.watch) return;
      tr.keys.push(e.timeStamp);
      if (last) waiting = { at: e.timeStamp, base: last, frame: tr.frames };
    },
    true,
  );
  const start = () => {
    const cross = document.getElementById("crosshair");
    if (cross) new MutationObserver(() => cross.classList.contains("hit") && ((tr.cross += 1), tr.crossAt.push(performance.now()))).observe(cross, { attributes: true, attributeFilter: ["class"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

// ------------------------------------------------------------ 가짜 플레이어 B (Node, 중계를 거친다)

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
function fakeB(url, room, spawn) {
  const b = { welcome: null, error: null, keys: {}, pred: null, seq: 0, closed: false, ticks: 0, control: null };
  const ws = new WebSocket(url);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name: "벼리", room, spawn }));
  ws.onerror = () => {};
  ws.onclose = () => (b.closed = true);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome" && !b.pred) (b.welcome = msg), (b.pred = createPredictor({ plan: PLAN, welcome: msg }));
    else if (msg.t === "error") b.error = msg;
    else if (msg.t === "snap" && b.pred) b.pred.onSnap(msg);
  };
  let start = 0;
  let n = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    if (!start) start = now;
    const due = Math.floor(((now - start) / 1000) * 60);
    while (n < due) {
      n++;
      if (!b.pred || ws.readyState !== WebSocket.OPEN) continue;
      b.ticks++;
      b.control?.(b);
      const input = { ...NEUTRAL, ...b.keys, yaw: b.yaw ?? b.pred.game.player.yaw, pitch: 0 };
      b.pred.local(b.seq, input);
      ws.send(JSON.stringify({ t: "input", seq: b.seq++, input: protocol.wireInput(input) }));
    }
  }, 4);
  b.dead = () => !b.pred || b.pred.game.health.dead || b.pred.confirmed.health.dead;
  b.off = () => {
    const p = b.pred.game.player;
    return (p.x - B_AT[0]) * SIDE[0] + (p.y - B_AT[1]) * SIDE[1];
  };
  // 줄 위의 점(숨는 쪽으로 t m)을 보고 걷는다. 다 왔으면(5cm) 선다. 처음에는 앞뒤 키로 움직여, A 를 보고 선 B 가 좌우가 아니라 A 쪽으로
  // 다가갔다 물러났다 (2026-11-14 장면 그림에서 B 가 A 얼굴 앞까지 왔다)
  b.steer = (t) => {
    const p = b.pred.game.player;
    const tx = B_AT[0] + SIDE[0] * t;
    const ty = B_AT[1] + SIDE[1] * t;
    b.yaw = Math.atan2(-(tx - p.x), ty - p.y);
    b.keys = Math.hypot(tx - p.x, ty - p.y) > 0.05 ? { forward: true } : {};
  };
  b.close = () => (clearInterval(timer), ws.close());
  return b;
}

// ------------------------------------------------------------ 서버와 중계 (판마다 새로)

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-lagcomplive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
async function startServer() {
  const server = spawn(process.execPath, [...TEST_SEAT, join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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
  return { server, port };
}

const browser = await launchLive();
const errors = [];
async function open(url) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(lcTrace);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url, { timeout: 120_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 120_000 });
  return { ctx, page };
}
async function enter(page, name) {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 30 });
  await page.click("#make-room");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 30_000 });
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.waitForFunction(() => !!document.pointerLockElement);
}
const cam = async (page) => {
  const c = await page.evaluate(() => document.body.dataset.cam);
  if (!c) return null;
  const [, x, y, z, yaw, pitch] = c.split(":").map(Number);
  return { x, y, z, yaw, pitch };
};
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// 그 점을 보게 마우스를 움직인다 (화면의 카메라 data-cam 으로)
async function lookAt(page, mouse, pt, tol = 0.004) {
  for (let k = 0; k < 40; k++) {
    const c = await cam(page);
    if (!c) return;
    const dy = wrap(Math.atan2(-(pt[0] - c.x), pt[1] - c.y) - c.yaw);
    const dp = Math.atan2(pt[2] - c.z, Math.hypot(pt[0] - c.x, pt[1] - c.y)) - c.pitch;
    if (Math.abs(dy) < tol && Math.abs(dp) < tol) return;
    const mx = Math.round(-dy / SENS);
    const my = Math.round(-dp / SENS);
    if (!mx && !my) return;
    mouse.x += mx;
    mouse.y += my;
    await page.mouse.move(mouse.x, mouse.y, { steps: 2 });
    await wait(60);
  }
}
// 장전(R)은 누르고 있는 동안 참인 키라 한 틱 안에 누르고 떼면 틱이 못 볼 수 있다 (처음에 press 로 눌러 탄창이 비었다): 100ms 누른다
const KILLS = 20; // 장면 4 의 쓰러뜨림 수 (5-7. 다섯 번으로는 고치기 전 판도 0 이었다: 쓰러짐을 받고 그린 장에 반영되기까지 67ms 남짓의 틈에 발이 드물게 든다)
const reload = async (page) => {
  await page.keyboard.down("r");
  await wait(100);
  await page.keyboard.up("r");
};
const click = async (page) => {
  await page.mouse.down();
  await wait(40);
  await page.mouse.up();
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
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  return { shots, stop: () => cdp.send("Page.stopScreencast") };
}
// 가운데를 잘라 (640 x 360 을 0.75 배로) 늘어놓은 그림
async function cropSheet(files, labels, file, cols = 4) {
  const page = await browser.newPage({ viewport: { width: cols * 484, height: 400 } });
  const cell = (f, l) => `<div><div style="width:480px;height:270px;background:url(data:image/jpeg;base64,${readFileSync(f).toString("base64")}) -240px -135px / 960px 540px no-repeat"></div><div>${l}</div></div>`;
  await page.setContent(`<body style="margin:0;background:#222;color:#eee;font:13px sans-serif;display:grid;grid-template-columns:repeat(${cols},480px);gap:4px">${files.map((f, i) => cell(f, labels[i])).join("")}</body>`);
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
}

const record = { gold: GOLD, label: LABEL, root: SRC, conds: [] };
const results = {};
try {
  for (const cond of CONDS) {
    log(`판: ${cond.name}`);
    const { server, port } = await startServer();
    const relay = await startRelayWorker({ host: "127.0.0.1", port });
    relay.set({ delay: cond.delay, jitter: cond.jitter });
    const base = `http://127.0.0.1:${relay.port}`;
    const res = { cond: cond.name };
    results[cond.name] = res;

    // (가) 입력에서 화면
    {
      const { ctx, page } = await open(`${base}/`);
      record.gpu ??= await liveGpu(page);
      await enter(page, "가람");
      await wait(1500);
      await page.evaluate(() => (window.__lc.watch = true));
      await wait(300);
      for (let i = 0; i < GOLD.trials; i++) {
        const key = i % 2 ? "s" : "w";
        await page.keyboard.down(key);
        await wait(250);
        await page.keyboard.up(key);
        await wait(400);
        await page.evaluate(() => window.__lc.arm());
        await wait(350);
      }
      const tr = await page.evaluate(() => window.__lc);
      res.moves = tr.moves;
      res.idle = tr.idle.length;
      res.keys = tr.keys.length;
      await ctx.close();
    }

    // (나) 서 있는 B 100발, (다) 장면
    {
      const { ctx, page } = await open(`${base}/?spawn=at:${A_AT[0]},${A_AT[1]},${A_YAW}`);
      await enter(page, "가람");
      const room = await page.evaluate(() => location.pathname.split("/").pop());
      const B = fakeB(`ws://127.0.0.1:${relay.port}/ws`, room, `at:${B_AT[0]},${B_AT[1]},${B_FACE.toFixed(1)}`);
      for (let k = 0; k < 500 && !B.welcome && !B.error; k++) await wait(20);
      if (!B.welcome) throw new Error(`B 가 들어가지 못했다 (${B.error?.code})`);
      await wait(1500);
      const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
      // 겨눔: 시작 시선(B 쪽) 그대로, 아래로만 B 의 몸통 가운데 (두 판이 같은 마우스 움직임)
      const c0 = await cam(page);
      const dp = Math.atan2(1.175 - c0.z, Math.hypot(B_AT[0] - c0.x, B_AT[1] - c0.y)) - c0.pitch;
      const my = Math.round(-dp / SENS);
      mouse.y += my;
      await page.mouse.move(mouse.x, mouse.y, { steps: 3 });
      res.aim = { pitchPx: my, cam: await cam(page) };
      await wait(1000);
      const n0 = (await page.evaluate(() => window.__lc.judged.length)) ?? 0;
      for (let i = 0; i < GOLD.shots; i++) {
        // 탄창(30)이 비면 누름이 빈 쏘기가 되어 k 번째 발이 어긋난다: 25발마다 장전 (두 판이 같은 때)
        if (i && i % 25 === 0) (await reload(page), await wait(3000));
        for (let k = 0; k < 400 && B.dead(); k++) await wait(20);
        await wait(300); // 다시 태어난 B 가 화면에 이어 그려지도록
        await click(page);
        await wait(800);
      }
      await wait(1500);
      const judged = (await page.evaluate(() => window.__lc.judged)).slice(n0);
      res.stand = judged.map((j) => (j.id ? `${j.id}:${j.part}` : "0"));

      if (cond.scenes) {
        const dir = join(out, "장");
        registerFrames(dir, join(out, "A화면.webm"));
        const cast = await screencast(page, dir);
        const marks = [];
        const mark = (scene, what) => marks.push({ scene, what, t: Date.now() / 1000 });
        const judgedNow = async () => (await page.evaluate(() => window.__lc.judged.length)) ?? 0;
        const crossNow = async () => (await page.evaluate(() => window.__lc.cross)) ?? 0;
        const scene = {};
        // 장면 1: 서 있는 B
        let j0 = await judgedNow();
        let c0x = await crossNow();
        for (let i = 0; i < 4; i++) {
          for (let k = 0; k < 400 && B.dead(); k++) await wait(20);
          await wait(300);
          mark("서 있는", `발 ${i + 1}`);
          await click(page);
          await wait(900);
        }
        let jl = (await page.evaluate(() => window.__lc.judged)).slice(j0);
        scene.서있는 = { shots: jl.length, server: jl.filter((j) => j.id).length, marks: (await crossNow()) - c0x };
        // 장면 2: 좌우로 뛰는 B 가 조준점(가운데)을 지날 때
        for (let k = 0; k < 400 && B.dead(); k++) await wait(20);
        await wait(3500); // 맞은 B 가 다 차지 않았으면 쓰러지는 것만 보이므로 기다린다
        await reload(page);
        await wait(2500);
        let to = STRAFE;
        B.control = (b) => {
          if (b.dead()) return (b.keys = {});
          const o = b.off();
          if (to > 0 && o >= STRAFE - 0.05) to = -STRAFE;
          else if (to < 0 && o <= -STRAFE + 0.05) to = STRAFE;
          b.steer(to);
        };
        await page.mouse.move(mouse.x, mouse.y);
        j0 = await judgedNow();
        c0x = await crossNow();
        // B(Node 의 내 판) 가 가운데 0.35m 안을 지날 때 누른다. 8초 또는 6발까지
        let fired = 0;
        for (const end = performance.now() + 8000; performance.now() < end && fired < 6 && !B.dead(); ) {
          if (Math.abs(B.off()) < 0.35) {
            mark("좌우로 뛰는", `발 ${++fired}`);
            await click(page);
            await wait(300);
          } else await wait(10);
        }
        jl = (await page.evaluate(() => window.__lc.judged)).slice(j0);
        scene.좌우로뛰는 = { shots: jl.length, server: jl.filter((j) => j.id).length, marks: (await crossNow()) - c0x };
        B.control = null;
        B.keys = {};
        B.yaw = null;
        // 장면 3: 벽 뒤로 숨는 B. A 는 모퉁이 바로 앞(숨는 쪽 1.6m)을 겨누고, B 가 떠나는 때부터 연사
        for (let k = 0; k < 400 && B.dead(); k++) await wait(20);
        await wait(3500);
        await reload(page);
        await wait(2500);
        // B 를 보이는 자리로 돌려 세운다
        B.control = (b) => b.steer(0);
        await wait(1500);
        // 조준점은 문틀 안쪽 1.3m (모퉁이 1.9m 앞). B 가 화면에서 그곳을 지날 때까지 1.5초 연사 (처음 0.9초는 B 가 닿기 전에 끝났다)
        const edge = [B_AT[0] + SIDE[0] * 1.3, B_AT[1] + SIDE[1] * 1.3, 1.175];
        await lookAt(page, mouse, edge);
        j0 = await judgedNow();
        c0x = await crossNow();
        for (let r = 0; r < 3; r++) {
          for (let k = 0; k < 400 && B.dead(); k++) await wait(20);
          await wait(800);
          B.control = (b) => b.steer(HIDE);
          mark("숨는", `${r + 1}번째 떠남`);
          await page.mouse.down();
          await wait(1500);
          await page.mouse.up();
          await wait(600);
          B.control = (b) => b.steer(0);
          await wait(1200);
          await reload(page);
        }
        jl = (await page.evaluate(() => window.__lc.judged)).slice(j0);
        scene.숨는 = { shots: jl.length, server: jl.filter((j) => j.id).length, marks: (await crossNow()) - c0x };
        B.control = null;
        B.keys = {};
        // 장면 4 (기획서 5-7, 렉 보정의 엄한 셈을 실제 크롬으로): 서 있는 B 의 몸통을 겨누고 연사하다가, 페이지가 B 의 쓰러짐을 받은 뒤에도
        // 0.6초 더 누르고 있는다 (KILLS 번). 쓰러짐을 받은 뒤 다시 태어남을 받기 전에 조준점에 맞힘 표시가 붙은 수 (화면이 먼저 그린 맞힘, 0 이어야)
        await wait(1500);
        await lookAt(page, mouse, [B_AT[0], B_AT[1], 1.175]);
        const d0 = (await page.evaluate(() => window.__lc.downs.length)) ?? 0;
        let kills = 0;
        for (let r = 0; r < KILLS; r++) {
          for (let k = 0; k < 400 && B.dead(); k++) await wait(20);
          await wait(1200);
          await reload(page);
          await wait(2600);
          const before = (await page.evaluate(() => window.__lc.downs.length)) ?? 0;
          mark("쓰러진 뒤", `${r + 1}번째`);
          await page.mouse.down();
          for (let k = 0; k < 300 && (await page.evaluate(() => window.__lc.downs.length)) === before; k++) await wait(20);
          const got = (await page.evaluate(() => window.__lc.downs.length)) > before;
          if (got) (kills++, mark("쓰러진 뒤", `${r + 1}번째 쓰러짐 받음`));
          await wait(600);
          await page.mouse.up();
        }
        const lc = await page.evaluate(() => ({ downs: window.__lc.downs, ups: window.__lc.ups, crossAt: window.__lc.crossAt }));
        const after = lc.downs.slice(d0);
        // 쓰러짐을 받은 때부터 그 사람이 다시 태어남을 받은 때(없으면 3초)까지 붙은 표시
        const bad = lc.crossAt.filter((c) => after.some((d) => c > d.t && c < (lc.ups.find((u) => u.id === d.id && u.t > d.t)?.t ?? d.t + 3000))).length;
        scene.쓰러진뒤 = { kills, marksAfterDown: bad };
        await wait(800);
        await cast.stop();
        await wait(300);
        res.scene = scene;
        // 그림: 표시마다 그 때부터 0, 80, 160, 300ms 의 장 (숨는 장면은 350 ~ 1000ms)
        const frames = cast.shots;
        makeVideo(dir, frames.map((f) => f.t), join(out, "A화면.webm"));
        const pick = (t) => frames.reduce((best, f) => (Math.abs(f.t - t) < Math.abs(best.t - t) ? f : best), frames[0]);
        for (const name of ["서 있는", "좌우로 뛰는", "숨는", "쓰러진 뒤"]) {
          const ms = name === "숨는" ? [350, 500, 650, 800, 1000] : name === "쓰러진 뒤" ? [0, 100, 250, 450] : [0, 80, 160, 300];
          const list = marks.filter((m) => m.scene === name && (name !== "쓰러진 뒤" || m.what.includes("받음"))).slice(0, 4);
          const files = [];
          const labels = [];
          for (const m of list)
            for (const d of ms) {
              files.push(pick(m.t + d / 1000).file);
              labels.push(`${m.what} +${d}ms`);
            }
          if (files.length) await cropSheet(files, labels, join(out, `장면_${name.replace(/ /g, "")}.png`), name === "숨는" ? 5 : 4);
        }
        record.marks = marks;
      }
      B.close();
      await ctx.close();
    }
    await relay.close();
    server.kill("SIGTERM");
    record.conds.push(res);
  }

  // 줄
  const a = results[CONDS[0].name];
  const b = results[CONDS[1].name];
  const maxF0 = a.moves.reduce((m, v) => Math.max(m, v.frames), 0);
  const later = b.moves.filter((m) => m.frames > maxF0).length;
  const fr = (r) => r.moves.map((m) => m.frames).join(",");
  row(`대조: 키 없이 0.3초 안에 바뀐 장으로 잡힌 수 (두 판)`, `${a.idle}, ${b.idle}번`, "0번", a.idle === 0 && b.idle === 0);
  row(`입력에서 화면: 키부터 화면이 움직인 장 수 (지연 없이 [${fr(a)}], 왕복 150ms 흔들림 30ms [${fr(b)}])`, `지연 없는 판의 가장 큰 ${maxF0}장보다 늦은 것 ${later}번`, `${GOLD.laterFrames}번, 두 판 모두 ${GOLD.trials}번 잼`, a.moves.length === GOLD.trials && b.moves.length === GOLD.trials && later === GOLD.laterFrames);
  const n = Math.min(a.stand.length, b.stand.length);
  let more = 0;
  let missA = 0;
  let missB = 0;
  for (let k = 0; k < n; k++) {
    if (a.stand[k] === "0") missA++;
    if (b.stand[k] === "0") missB++;
    if (a.stand[k] !== "0" && b.stand[k] === "0") more++;
  }
  record.stand = { n, missA, missB, more, a: a.stand, b: b.stand };
  row(`서 있는 B 를 조준점에 두고 쏜 발: 지연 없는 판에서는 맞고 왕복 150ms 흔들림 30ms 판에서만 빗나간 발`, `${more}발 (견준 발 ${n}, 빗나감 지연 없이 ${missA} 지연 ${missB})`, `${GOLD.moreMiss}발, ${GOLD.shots}발씩`, n >= GOLD.shots && a.stand.length >= GOLD.shots && b.stand.length >= GOLD.shots && more === GOLD.moreMiss);
  if (b.scene?.쓰러진뒤) row(`(5-7) 서 있는 B 를 쓰러뜨린 뒤에도 0.6초 더 연사 (왕복 150ms 흔들림 30ms, ${KILLS}번): 페이지가 쓰러짐을 받은 뒤 조준점에 붙은 맞힘 표시`, `${b.scene.쓰러진뒤.marksAfterDown}번 (쓰러짐을 받은 번 ${b.scene.쓰러진뒤.kills})`, `0번, 쓰러짐 ${KILLS}번 받음`, b.scene.쓰러진뒤.marksAfterDown === 0 && b.scene.쓰러진뒤.kills === KILLS);
  if (b.scene) row(`장면 (왕복 150ms 흔들림 30ms): 서버 맞힘 / 판정 / 화면이 먼저 그린 맞힘 표시`, Object.entries(b.scene).filter(([k]) => k !== "쓰러진뒤").map(([k, v]) => `${k} ${v.server}/${v.shots}/${v.marks}`).join(", "), "그림을 연다 (장면_*.png)", true);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
  console.error(e);
} finally {
  await browser.close();
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
