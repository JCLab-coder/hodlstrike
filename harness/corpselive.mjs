// 쓰러진 몸이 다시 서는가 (기획서 5-9 더함, 2026-11-21 저자가 서울에서 본 '이미 죽은 적이 깨어난 것처럼 섰다가 바로 또 쓰러진다').
// 배포 빌드를 실제 크롬 한 창(화면 없는 크롬, 그래픽 카드, 실제 시계)으로, 중계(왕복 100ms, 흔들림 30ms)를 거쳐 붙는다.
// 금 (재기 전에 적음, 2026-11-21 감독): 쓰러진 몸이 다시 선 장 0, 쓰러짐 그림이 한 죽음에 두 번 그려진 일 0.
//  1) 벽 뒤 판 (시험 자리 서버): 크롬 A 가 모퉁이의 트인 자리 E 에서 상대 B (하네스의 가짜 플레이어) 를 쏘아 쓰러뜨리고, 옆걸음으로
//     벽 뒤 S (넓힌 눈으로도 B 가 안 보이는 자리, 5-8 막기로 B 가 snap 에서 빠진다) 로 갔다가 E 로 돌아와 다시 본다
//  2) 폭탄전 판 (봇 아홉, 시험 자리 없음): 앞으로 걸어 싸우고, 쓰러지면 구경을 1.5초마다 바꾸고 (마우스 왼쪽), 라운드 끝과 다음
//     라운드까지 본다
// 화면이 장마다 적는 data-downs (쓰러진 사람마다 '번호:쓰러진 뒤 틱:머리 높이') 와 data-peers (그린 방 시각과 그린 사람) 를 장마다 모은다.
//  - 한 죽음: 그 사람이 서 있게 그려진 장 (data-peers 에 있고 data-downs 에 없다) 이나 새 라운드에서 끊는다. 벽 뒤 판은 B 의 서버
//    판에서 쓰러진 방 시각과 다시 태어난 방 시각 사이만 본다
//  - 다시 선 장: 한 죽음 안에서 머리가 0.9m 아래로 그려진 뒤, 쓰러진 몸의 머리가 0.9m 넘게 그려진 장
//  - 두 번 그려짐: 한 죽음 안에서 '쓰러진 뒤 틱' 이 앞 장보다 2틱 넘게 줄어 쓰러지는 동작 길이 (FALL_TICKS) 안으로 돌아간 번
//    (쓰러짐을 처음부터 다시 그렸다)
//  (2026-11-21 첫 판 뒤 셈을 바로잡음, 기획서 5-9: 처음 셈은 누운 뒤 '서 있게 그려진 장' 도 다시 선 장으로 세어 새 라운드에 바르게
//   다시 선 몸을 그 뒤 장마다 셌고 (폭탄전 판 1026), 라운드 경계에서 내 판 틱이 7틱 물러난 것 (5720 → 5713) 을 두 번 그려짐으로 셌다)
//
//   cd harness && npm run corpselive                              # 이 작업 폴더
//   cd harness && npm run corpselive -- --root <사본> --label 고치기전
//   cd harness && npm run corpselive -- --wrong redraw            # 일부러 틀린 판: 다시 보인 쓰러진 몸을 '지금 쓰러진' 것으로 그리는 사본

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { isOpen } from "./bomblib.mjs";
import { startRelayWorker } from "./relayworker.mjs";
import { mulberry, rayBlockedOf, readSightTables, seenFrom, wideEyes, windowOf, bodyPoints } from "./wallhidelib.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const WRONG = opt("--wrong", null);
const CORNERS = Number(opt("--corners", 4));
const PER = Number(opt("--per", 2));
const BOMB_S = Number(opt("--bomb-seconds", 150));
let SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", WRONG ? `일부러틀린판_${WRONG}` : SRC === resolve(ROOT) ? "지금" : "사본");
const out = join(makeOutDir("corpselive"), LABEL);
mkdirSync(join(out, "장"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const HEAD_UP = 0.9;
const FALL_TICKS = 120; // 쓰러지는 동작 2.4초 / 빠르기 1.25 = 1.92초 (115틱) 보다 조금 길게

// 일부러 틀린 판: 화면 (client) 만 바꾼 사본
if (WRONG) {
  const dst = mkdtempSync(join(tmpdir(), "hodlstrike-corpselive-"));
  onShutdown(() => rmSync(dst, { recursive: true, force: true }));
  for (const d of ["client", "shared", "server/src", "maps", "assets"]) cpSync(join(SRC, d), join(dst, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  cpSync(join(SRC, "server", "package.json"), join(dst, "server", "package.json"));
  const swap = (rel, from, to) => {
    const f = join(dst, rel);
    const s = readFileSync(f, "utf8");
    if (!s.includes(from)) throw new Error(`바꿀 곳을 찾지 못했다 (${rel})`);
    writeFileSync(f, s.replace(from, to));
  };
  if (WRONG === "redraw") {
    // 고치기 전처럼: snap 에서 빠진 사람의 그림을 지우고, 다시 들어온 쓰러진 사람을 그 장에 쓰러진 것으로 그린다
    swap("client/src/view/peers.js", "const since = downSince(o, at);", "const since = 0; // 일부러 틀린 판");
    swap("client/src/view/peers.js", "if (seen.has(id) || v.parent) continue;", "if (seen.has(id)) continue;\n      v.update.views[0].root.removeFromParent(); views.delete(id); continue; // 일부러 틀린 판");
  }
  else throw new Error(`모르는 --wrong ${WRONG}`);
  SRC = dst;
}
// 사본에는 이 작업 폴더의 node_modules 를 잇는다
for (const d of ["client", "server"]) if (!existsSync(join(SRC, d, "node_modules"))) symlinkSync(join(ROOT, d, "node_modules"), join(SRC, d, "node_modules"));

const at = (p) => pathToFileURL(join(ROOT, p)).href;
const plan = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const COL = await import(at("shared/sim/collision.js"));
const RAY = await import(at("shared/sim/raycast.js"));
const MAP = await import(at("shared/bot/map.js"));
const protocol = await import(at("shared/net/protocol.js"));
const { createPredictor } = await import(at("shared/net/predict.js"));
const { P, blocked, botMap, walk, openAt } = (() => {
  const { params } = readSightTables(ROOT);
  const boxes = COL.buildColliders(plan);
  const m = MAP.buildBotMap(plan);
  const ibox = COL.indexBoxes(COL.buildColliders(plan));
  return { P: params, blocked: rayBlockedOf(COL, RAY, boxes), botMap: m, walk: (a, b) => MAP.walkable(m, a, b), openAt: (p) => isOpen(plan, ibox, p[0], p[1], 0.6) };
})();

// ------------------------------------------------------------ 모퉁이 (wallhidelive.mjs 의 '내밈' 과 같은 고르기, 쏘기 좋게 가까이)
const R_SEL = windowOf(P, 200).R;
const feet = (x, y) => ({ x, y, z: 0 });
const eyeAt = (x, y) => [x, y, 1.7];
const bodyAt = (x, y) => bodyPoints(P, feet(x, y), 1.8);
const yawTo = (a, b) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
function corners(n, seed) {
  const rng = mulberry(seed);
  const list = [];
  for (let k = 0; k < 800000 && list.length < n; k++) {
    const S = MAP.randomSpot(botMap, rng);
    const O = MAP.randomSpot(botMap, rng);
    if (!S || !O) continue;
    const y = yawTo(S, O);
    const side = rng() < 0.5 ? 1 : -1;
    const E = [S[0] + Math.cos(y) * 3.2 * side, S[1] + Math.sin(y) * 3.2 * side];
    const dO = Math.hypot(O[0] - E[0], O[1] - E[1]);
    if (dO < 5 || dO > 9 || !walk(S, E) || !openAt(S) || !openAt(E) || !openAt(O)) continue;
    if (list.some((c) => Math.hypot(c.E[0] - E[0], c.E[1] - E[1]) < 6)) continue;
    // S 의 넓힌 눈에서 B 의 선 몸도 누운 몸 (몸 높이 0.5) 도 안 보이고, E 의 눈에서는 선 몸이 다 보인다
    const wide = wideEyes(P, feet(...S), eyeAt(...S), R_SEL, walk);
    if (seenFrom(wide, bodyAt(...O), blocked) || seenFrom(wide, bodyPoints(P, feet(...O), 0.5), blocked)) continue;
    if (!bodyAt(...O).every((t) => !blocked(eyeAt(...E), t))) continue;
    list.push({ S: S.map((v) => +v.toFixed(2)), E: E.map((v) => +v.toFixed(2)), O: O.map((v) => +v.toFixed(2)) });
  }
  return list;
}

// ------------------------------------------------------------ 서버, 빌드, 중계, 크롬
const dist = mkdtempSync(join(tmpdir(), "hodlstrike-corpselive-dist-"));
onShutdown(() => rmSync(dist, { recursive: true, force: true }));
await build(join(SRC, "client"), dist, {}, { deploy: true });
function startServer(testSeat) {
  const env = { ...process.env, PORT: "0", HOST: "127.0.0.1" };
  const srv = spawn(process.execPath, [...(testSeat ? TEST_SEAT : []), join(SRC, "server", "src", "main.js"), "--static", dist], { env, stdio: ["ignore", "pipe", "inherit"] });
  onShutdown(() => srv.exitCode == null && srv.kill("SIGTERM"));
  return new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 30초 안에 듣기 시작하지 않았다")), 30_000);
    srv.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res({ srv, port: Number(m[1]) });
    });
    srv.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
  });
}
const browser = await launchLive();
onShutdown(() => browser.close().catch(() => {}));
const errors = [];
const record = { label: LABEL, root: SRC === resolve(ROOT) ? "." : WRONG ? "일부러 틀린 사본" : SRC, gpu: null, peek: [], bomb: null };

// 장마다 기록: [벽시계, data-peers, data-downs, data-cam], 그리고 받은 round 소식의 라운드 번호
const RECORDER = () => {
  window.__cl = { frames: [], round: null, rounds: [] };
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "round") window.__cl.phase = m.phase;
          if (m.t === "round" && m.round !== window.__cl.round) (window.__cl.round = m.round), window.__cl.rounds.push([Date.now(), m.round]);
        } catch {}
      });
    }
  };
  const loop = () => {
    const b = document.body?.dataset;
    if (b?.peers) {
      const f = window.__cl.frames;
      f.push([Date.now(), b.peers, b.downs ?? "", b.cam ?? ""]);
      if (f.length > 40000) f.splice(0, 20000);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
};

// 한 죽음씩 셈. frames: [[t, peers, downs, cam]], keep(id, rt, t): 이 장을 셀지, cut(t): 이 때 모든 죽음을 끊을지 (새 라운드)
function judge(frames, keep = () => true, roundAt = []) {
  const eps = new Map();
  const res = { frames: 0, deadFrames: 0, stood: 0, redraw: 0, deaths: 0, reappear: 0, ex: [] };
  let ri = 0;
  for (const [t, peersS, downsS] of frames) {
    while (ri < roundAt.length && roundAt[ri][0] <= t) (eps.clear(), ri++);
    const [rtS, idsS] = peersS.split(":");
    const rt = Number(rtS);
    const ids = new Set((idsS ?? "").split(",").filter(Boolean).map(Number));
    const downs = new Map(downsS.split(";").filter(Boolean).map((d) => {
      const [id, tk, head] = d.split(":");
      return [Number(id), { tk: Number(tk), head: head === "-" ? null : Number(head) }];
    }));
    res.frames++;
    for (const [id, e] of eps) if (!ids.has(id)) e.gone = true;
    for (const id of ids) {
      if (!keep(id, rt, t)) {
        eps.delete(id);
        continue;
      }
      const d = downs.get(id);
      let e = eps.get(id);
      if (!d) {
        // 서 있게 그려졌다 (산 몸): 이 죽음 끝
        eps.delete(id);
        continue;
      }
      res.deadFrames++;
      if (!e) eps.set(id, (e = { tk: d.tk, lay: false, gone: false, redrawn: false })), res.deaths++;
      if (e.gone) (res.reappear++, (e.gone = false), (e.back = t));
      if (d.tk < e.tk - 2 && d.tk < FALL_TICKS && !e.redrawn) (res.redraw++, (e.redrawn = true), res.ex.length < 8 && res.ex.push({ t, id, kind: `쓰러진 뒤 틱 ${e.tk} → ${d.tk}`, rt }));
      if (d.head != null && d.head > HEAD_UP && e.lay) (res.stood++, res.ex.length < 8 && res.ex.push({ t, id, kind: `머리 ${d.head}m`, rt }));
      if (d.head != null && d.head <= HEAD_UP) e.lay = true;
      e.tk = d.tk;
    }
  }
  return res;
}

// 가짜 상대 B (wallhidelive.mjs 와 같은 꼴). 서버 판에서 쓰러진 방 시각과 다시 태어난 방 시각을 적는다
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
function fake(port, room, spawnAt, look) {
  const b = { welcome: null, seq: 0, look, pred: null, dead: false, lives: [] };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name: "벼리", room, spawn: spawnAt }));
  ws.onerror = () => {};
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome" && !b.pred) (b.welcome = m), (b.pred = createPredictor({ plan, welcome: m }));
    else if (m.t === "ping") ws.send(JSON.stringify({ t: "pong", n: m.n }));
    else if (m.t === "snap" && b.pred) {
      b.pred.onSnap(m);
      const dead = b.pred.confirmed.health.dead;
      if (dead && !b.dead) b.lives.push({ down: m.rt, up: Infinity });
      if (!dead && b.dead && b.lives.length) b.lives.at(-1).up = m.rt;
      b.dead = dead;
    }
  };
  let t0 = 0;
  let n = 0;
  b.timer = setInterval(() => {
    if (!b.pred || ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    t0 ||= now;
    while (n < Math.floor(((now - t0) / 1000) * 60)) {
      n++;
      const p = b.pred.game.player;
      const input = { ...NEUTRAL, yaw: yawTo([p.x, p.y], b.look), pitch: 0 };
      const seq = b.seq++;
      b.pred.local(seq, input);
      ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input) }));
    }
  }, 4);
  b.close = () => (clearInterval(b.timer), ws.close());
  return b;
}
const until = async (cond, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await wait(15);
  }
  return false;
};

async function openPage(base, path, button) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(RECORDER);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}${path}`, { timeout: 60_000 });
  record.gpu ??= await liveGpu(page);
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  await page.click("#nick");
  await page.keyboard.type("가람", { delay: 30 });
  await page.click(button);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 30_000 });
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.mouse.up();
  return { ctx, page };
}

// 화면 자리로 옮기기 (wallhidelive.mjs 와 같은 셈, data-cam 의 카메라와 시야 75도)
const VFOV = (75 * Math.PI) / 180;
function project(camS, q) {
  const [, x, y, z, yaw, pitch] = camS.split(":").map(Number);
  const d = [q[0] - x, q[1] - y, q[2] - z];
  const f = [-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const r = [Math.cos(yaw), Math.sin(yaw), 0];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const zf = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
  const t = Math.tan(VFOV / 2);
  const sx = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / zf / (t * (VIEWPORT.width / VIEWPORT.height));
  const sy = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / zf / t;
  return [((sx + 1) / 2) * VIEWPORT.width, ((1 - sy) / 2) * VIEWPORT.height];
}

const sheets = [];
let peekRes = null;
let bombRes = null;
// ------------------------------------------------------------ 1) 벽 뒤 판
{
  const { srv, port } = await startServer(true);
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  relay.set({ delay: 50, jitter: 30 });
  const base = `http://127.0.0.1:${relay.port}`;
  const all = [];
  const lives = [];
  try {
    const list = corners(CORNERS, 7701);
    log(`벽 뒤 판: 모퉁이 ${list.length}`);
    for (const [ci, c] of list.entries()) {
      const aYaw = yawTo(c.E, c.O);
      const { ctx, page } = await openPage(base, `/?spawn=at:${c.E[0]},${c.E[1]},${((aYaw * 180) / Math.PI).toFixed(1)}`, "#make-room");
      const link = await page.inputValue("#room-link");
      const room = new URL(link).searchParams.get("room") ?? link.split("/").at(-1);
      const B = fake(port, room, `at:${c.O[0]},${c.O[1]},${((yawTo(c.O, c.E) * 180) / Math.PI).toFixed(1)}`, c.E);
      if (!(await until(() => !!B.welcome, 8000))) throw new Error("B 가 들어가지 못했다");
      await wait(1500);
      const cdp = await ctx.newCDPSession(page);
      let shots = null;
      cdp.on("Page.screencastFrame", async (f) => {
        if (shots) {
          const file = join(out, "장", `${ci}_${shots.n}_${String(shots.list.length).padStart(4, "0")}.jpg`);
          writeFileSync(file, Buffer.from(f.data, "base64"));
          shots.list.push({ file, t: Date.now() });
        }
        await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      });
      const side = (c.S[0] - c.E[0]) * Math.cos(aYaw) + (c.S[1] - c.E[1]) * Math.sin(aYaw) > 0 ? "KeyD" : "KeyA";
      const back = side === "KeyD" ? "KeyA" : "KeyD";
      const camAt = async () => (await page.evaluate(() => document.body.dataset.cam ?? "")).split(":").map(Number);
      const walkTo = async (key, from, to) => {
        const dir = [(to[0] - from[0]) / 3.2, (to[1] - from[1]) / 3.2];
        await page.keyboard.down(key);
        await until(async () => {
          const k = await camAt();
          return (k[1] - from[0]) * dir[0] + (k[2] - from[1]) * dir[1] >= 3.1;
        }, 2500);
        await page.keyboard.up(key);
      };
      for (let i = 0; i < PER; i++) {
        if (!(await until(() => !B.dead, 5000))) break;
        await wait(600);
        shots = { n: i, list: [] };
        await cdp.send("Page.startScreencast", { format: "jpeg", quality: 75, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
        // 쏜다 (머리 높이를 겨누고 있다)
        await page.mouse.down();
        const killed = await until(() => B.dead, 2500);
        await page.mouse.up();
        if (!killed) {
          await cdp.send("Page.stopScreencast");
          shots = null;
          log(`모퉁이 ${ci + 1} 번 ${i + 1}: B 를 쓰러뜨리지 못했다`);
          continue;
        }
        const tKill = Date.now();
        await walkTo(side, c.E, c.S);
        await until(async () => !(await page.evaluate((id) => document.body.dataset.peers?.split(":")[1]?.split(",").includes(String(id)), B.welcome.id)), 600);
        await wait(250);
        const tBack = Date.now();
        await walkTo(back, c.S, c.E);
        await wait(900);
        await cdp.send("Page.stopScreencast");
        const frames = await page.evaluate(() => window.__cl.frames.splice(0));
        const life = B.lives.at(-1);
        const res = judge(frames, (id, rt) => id !== B.welcome.id || (rt >= life.down && rt < life.up));
        const ev = { corner: ci, i, killMs: tKill, stood: res.stood, redraw: res.redraw, reappear: res.reappear, ex: res.ex };
        record.peek.push(ev);
        all.push(...frames);
        lives.push({ id: B.welcome.id, ...life });
        log(`모퉁이 ${ci + 1} 번 ${i + 1}: 다시 보임 ${res.reappear}, 다시 선 장 ${res.stood}, 두 번 그려짐 ${res.redraw}${res.ex.length ? ` (${res.ex.map((x) => x.kind).join(", ")})` : ""}`);
        // 장면: 벽 뒤에서 돌아오기 시작한 때부터 장 열둘 (0.1초마다), 모퉁이마다 첫 번만
        if (i === 0 && shots.list.length) {
          const pick = shots.list.filter((f) => f.t >= tBack).filter((_, k) => k % 6 === 0).slice(0, 12);
          for (const f of pick) {
            const near = frames.reduce((b, x) => (!b || Math.abs(x[0] - f.t) < Math.abs(b[0] - f.t) ? x : b), null);
            const d = near?.[2].split(";").find((s) => s.startsWith(`${B.welcome.id}:`));
            const small = f.file.replace(/\.jpg$/, "_크게.jpg");
            // B 둘레 (쓰러진 자리의 0.6m 위) 를 잘라 두 배로
            const [px, py] = near?.[3] ? project(near[3], [c.O[0], c.O[1], 0.6]) : [VIEWPORT.width / 2, VIEWPORT.height / 2];
            const cx = Math.round(Math.min(VIEWPORT.width - 160, Math.max(160, px)) - 160);
            const cy = Math.round(Math.min(VIEWPORT.height - 100, Math.max(100, py)) - 100);
            ffmpegSync(["-v", "error", "-y", "-i", f.file, "-vf", `crop=320:200:${cx}:${cy},scale=640:400`, "-q:v", "3", small]);
            const has = near?.[1].split(":")[1]?.split(",").includes(String(B.welcome.id));
            sheets.push({ file: small, label: `모퉁이 ${ci + 1}: 돌아옴 +${((f.t - tBack) / 1000).toFixed(2)}초, ${!has ? "B 안 그림" : d ? `누움 그림 ${d.split(":")[1]}틱 머리 ${d.split(":")[2]}m` : "B 서 있게 그림"}` });
          }
        }
        shots = null;
      }
      B.close();
      await ctx.close();
    }
  } catch (e) {
    errors.push(`벽 뒤 판 멈춤: ${e.message.split("\n")[0]}`);
    console.error(e);
  }
  peekRes = record.peek.reduce((a, e) => ({ n: a.n + 1, stood: a.stood + e.stood, redraw: a.redraw + e.redraw, reappear: a.reappear + (e.reappear > 0 ? 1 : 0) }), { n: 0, stood: 0, redraw: 0, reappear: 0 });
  await relay.close();
  srv.kill("SIGTERM");
}

// ------------------------------------------------------------ 2) 폭탄전 판 (구경 바꾸기, 라운드 끝)
{
  const { srv, port } = await startServer(false);
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  relay.set({ delay: 50, jitter: 30 });
  try {
    const { ctx, page } = await openPage(`http://127.0.0.1:${relay.port}`, "/", "#make-bomb");
    const t0 = Date.now();
    let k = 0;
    let spec = 0;
    let selfNade = null;
    const frames = [];
    while (Date.now() - t0 < BOMB_S * 1000) {
      const dead = await page.evaluate(() => !!document.body.dataset.spectate);
      if (dead) {
        await page.mouse.down({ button: k % 3 === 2 ? "right" : "left" });
        await page.mouse.up({ button: k % 3 === 2 ? "right" : "left" });
        spec++;
        await wait(1500);
      } else if ((await page.evaluate(() => [window.__cl.phase, window.__cl.round])).join() !== selfNade && (await page.evaluate(() => window.__cl.phase)) === "fight") {
        // 구경 판을 만들려고 싸움이 열리면 발밑에 세열을 던진다 (라운드마다 한 번): 숫자 4 (수류탄), 아래를 보고 던진다
        selfNade = (await page.evaluate(() => [window.__cl.phase, window.__cl.round])).join();
        await wait(1500);
        await page.keyboard.press("Digit4");
        await wait(900);
        await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 + 900, { steps: 10 });
        await page.mouse.down();
        await wait(150);
        await page.mouse.up();
        await wait(3500);
      } else {
        await page.mouse.move(VIEWPORT.width / 2 + (k % 2 ? 160 : -160), VIEWPORT.height / 2, { steps: 12 });
        await page.keyboard.down("w");
        await page.mouse.down();
        await wait(500);
        await page.mouse.up();
        await page.keyboard.up("w");
        await wait(300);
      }
      k++;
      if (k % 20 === 0) frames.push(...(await page.evaluate(() => window.__cl.frames.splice(0))));
    }
    frames.push(...(await page.evaluate(() => window.__cl.frames.splice(0))));
    const rounds = await page.evaluate(() => window.__cl.rounds);
    bombRes = judge(frames, () => true, rounds);
    bombRes.spec = spec;
    bombRes.rounds = rounds.length;
    record.bomb = bombRes;
    log(`폭탄전 판: 장 ${bombRes.frames}, 쓰러진 몸을 그린 장 ${bombRes.deadFrames}, 죽음 ${bombRes.deaths}, 다시 보임 ${bombRes.reappear}, 구경 바꿈 ${spec}, 라운드 ${rounds.length}, 다시 선 장 ${bombRes.stood}, 두 번 그려짐 ${bombRes.redraw}`);
    await ctx.close();
  } catch (e) {
    errors.push(`폭탄전 판 멈춤: ${e.message.split("\n")[0]}`);
    console.error(e);
  }
  await relay.close();
  srv.kill("SIGTERM");
}

const sheetFile = join(out, `다시보기_${LABEL}.png`);
if (sheets.length) await sheet(browser, sheets.map((s) => s.file), sheets.map((s) => s.label), sheetFile, 4, 320);
// 공간을 아끼려고 장 사진 (그림 판에 모은 것) 은 지운다 (2026-11-21 감독 지시: 기획서에 쓰는 것만 남긴다)
rmSync(join(out, "장"), { recursive: true, force: true });
await browser.close();
const stood = (peekRes?.stood ?? 0) + (bombRes?.stood ?? 0);
const redraw = (peekRes?.redraw ?? 0) + (bombRes?.redraw ?? 0);
const enough = peekRes && peekRes.reappear >= CORNERS && bombRes && bombRes.deaths >= 3 && bombRes.rounds >= 2;
const rows = [
  [stood === 0 ? "○" : "×", "쓰러진 몸이 다시 선 장", `${stood} (벽 뒤 판 ${peekRes?.stood ?? "-"}, 폭탄전 판 ${bombRes?.stood ?? "-"})`, "0"],
  [redraw === 0 ? "○" : "×", "쓰러짐 그림이 한 죽음에 두 번 그려진 일", `${redraw} (벽 뒤 판 ${peekRes?.redraw ?? "-"}, 폭탄전 판 ${bombRes?.redraw ?? "-"})`, "0"],
  [enough ? "○" : "×", "잰 판 (벽 뒤에서 돌아와 쓰러진 B 를 다시 본 번, 폭탄전의 죽음과 라운드)", `벽 뒤 ${peekRes?.reappear ?? 0} / ${peekRes?.n ?? 0}번, 폭탄전 죽음 ${bombRes?.deaths ?? 0} (다시 보임 ${bombRes?.reappear ?? 0}), 구경 바꿈 ${bombRes?.spec ?? 0}, 라운드 ${bombRes?.rounds ?? 0}`, `벽 뒤 ${CORNERS} 이상, 죽음 3 이상, 라운드 2 이상`],
  [errors.length === 0 ? "○" : "×", "페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" / ")})` : ""}`, "0"],
];
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
console.log(`장면 그림: ${relative(ROOT, sheetFile)}`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows, errors: errors.slice(0, 10), sheet: relative(ROOT, sheetFile) }, null, 1));
exitWith(rows.every((r) => r[0] === "○") ? 0 : 1, "금 밖 (위 표의 × 줄)", "모두 통과");
