// 다른 사람의 발소리 (기획서 3-6, docs/하네스.md 49.7). 배포 빌드(게임 서버가 --static 으로 내준다)를 실제 크롬으로 열어 듣는 사람 A 가
// 방을 열고 적호로 바꿔 수비 시작 자리 defend_1 (36, 88) 에 선다. 하네스의 가짜 플레이어 B(Node 웹소켓, 같은 sim 으로 자기 자리를 안다)가
// 같은 방에 들어와 길을 찾아 A 의 동쪽 4m 와 16m 로 가서 남북으로 1초씩 뛰어 오간다. A 는 서서 고개만 돌린다 (자기 발소리 없음).
// A 의 두 귀를 녹음 갈림길(soundtap.mjs 의 audioTap)로 받아 구간마다 잰다:
//   오른쪽 4m: A 가 북쪽을 보고 B 가 뛴다 → 오른쪽 귀가 왼쪽보다 3dB 넘게 크다
//   왼쪽 4m : A 가 남쪽을 보고 B 가 뛴다 → 왼쪽 귀가 3dB 넘게 크다
//   16m      : A 가 남쪽을 보고 B 가 16m 에서 뛴다 → 왼쪽 4m 보다 6dB 넘게 작다
//   천천히, 앉아: B 가 4m 에서 Shift 로 천천히 걷기, 앉아 걷기를 5초씩 → 발소리 0번 (녹음의 소리 덩어리와 서버가 보낸 B 의 발소리 모두)
// 바닥 재질: 같은 방의 가짜 관찰자가 받은 B 의 발소리가 B 가 선 자리의 바닥 재질(평면도의 floors)과 같은가.
// 금은 기획서 3-6 의 '다른 사람의 발소리'.
//
//   cd harness && npm run peersteps

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLIENT, exitWith, launchLive, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT, TEST_SEAT } from "./lib.mjs";
import { build } from "./playlive.mjs";
import { audioTap, pull } from "./soundtap.mjs";
import { createNav, findPath } from "../client/src/bot/nav.js";
import { buildColliders, floorMaterialAt } from "../shared/sim/collision.js";
import { createGame, stepGame } from "../shared/sim/game.js";
import { PROTOCOL, wireInput } from "../shared/net/protocol.js";

const GOLD = { sideDb: 3, farDb: 6, quietSteps: 0, minSteps: 8 };
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
// B 가 오가는 남쪽 끝. 북쪽으로 1초, 남쪽으로 1초 뛰어 4m 남짓을 오간다 (A 와의 거리 4.0 ~ 4.5m, 16m 남짓).
// 처음에는 (40, 88) 에서 0.5초씩 오갔는데, 뒤돌아 설 때마다 빠르기가 내려가 발소리 거리(보폭 2m)가 0 으로 돌아가 5초에 1번만
// 났다 (내 발소리와 같은 게임 규칙, sim/health.js 의 footstep. 2026-11-07)
const NEAR = [40, 86];
const FAR = [52, 86];
const HALF = 60; // 한 방향으로 뛰는 틱
const SEG_S = 5;
const SENS = 0.0022;

const out = makeOutDir("peersteps");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-steps-"));
await build(CLIENT, dist);
const server = spawn(process.execPath, [...TEST_SEAT, join(ROOT, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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

// ------------------------------------------------------------ B: 길을 찾아 가서 오가는 가짜 플레이어 (자기 sim 으로 자기 자리를 안다)

const nav = createNav(PLAN);
function walker(room) {
  const w = { welcome: null, mode: "stand", target: null, path: null, seq: 0, game: null, keys: {}, yaw: 0, flip: 0, walked: 0 };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: "B", room, team: "tiger", spawn: "defend_2" }));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome" && !w.welcome) {
      w.welcome = msg;
      w.game = createGame(PLAN, msg.seed, msg.spawn);
      w.yaw = w.game.player.yaw;
    }
  };
  w.close = () => ws.close();
  // 틱마다: 가기(길 따라) 또는 오가기(북쪽을 보고 앞뒤 0.5초씩)
  w.tick = () => {
    if (!w.game || ws.readyState !== WebSocket.OPEN) return;
    const p = w.game.player;
    const k = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false };
    if (w.mode === "go") {
      w.path ??= findPath(nav, [p.x, p.y], w.target) ?? [w.target];
      while (w.path.length > 1 && Math.hypot(w.path[0][0] - p.x, w.path[0][1] - p.y) < 0.5) w.path.shift();
      const [tx, ty] = w.path[0];
      w.yaw = Math.atan2(-(tx - p.x), ty - p.y);
      k.forward = Math.hypot(w.target[0] - p.x, w.target[1] - p.y) > 0.3;
    } else if (w.mode !== "stand") {
      w.yaw = 0;
      w.flip = (w.flip + 1) % (2 * HALF);
      k.forward = w.flip < HALF;
      k.back = !k.forward;
      k.walk = w.mode === "slow";
      k.crouch = w.mode === "crouch";
    }
    const input = { ...k, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, yaw: w.yaw, pitch: 0 };
    const [x0, y0] = [p.x, p.y];
    stepGame(w.game, input);
    w.walked += Math.hypot(p.x - x0, p.y - y0);
    ws.send(JSON.stringify({ t: "input", seq: w.seq++, input: wireInput(input) }));
  };
  w.go = (target) => Object.assign(w, { mode: "go", target, path: null });
  w.at = () => [w.game?.player.x, w.game?.player.y];
  return w;
}

// 같은 방의 가짜 관찰자: 서버가 보내 주는 다른 사람의 발소리 (스냅의 steps: [id, 재질, x, y, z])
function observer(room) {
  const o = { steps: [], roster: [] };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: "관찰", room, team: "wolf" }));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "roster") o.roster = msg.players;
    if (msg.t === "snap") for (const s of msg.steps ?? []) o.steps.push({ at: performance.now(), id: s[0], material: s[1], x: s[2], y: s[3] });
  };
  o.close = () => ws.close();
  return o;
}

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

const browser = await launchLive();
const record = { gold: GOLD, segments: {} };
const errors = [];
let B = null;
let O = null;
let timer = null;
try {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(audioTap, { dry: false });
  const A = await ctx.newPage();
  A.on("pageerror", (e) => errors.push(e.message));
  await A.goto(`${BASE}/`, { timeout: 30_000 });
  await A.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  await A.click("#nick");
  await A.keyboard.type("가람", { delay: 60 });
  await A.click("#make-room");
  await A.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  await A.click("#team-tiger");
  await A.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const spawnA = await A.evaluate(() => document.body.dataset.spawn);
  if (spawnA !== "defend_1") throw new Error(`A 의 시작 자리가 defend_1 이 아니다 (${spawnA})`);
  const room = (await A.inputValue("#room-link")).split("/r/")[1];
  await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120); // 잠그고 소리를 켠다
  await A.waitForFunction(() => window.__tap?.ready, null, { timeout: 10_000 });

  B = walker(room);
  O = observer(room);
  // B 가 자기 자리(welcome 의 시드와 시작 자리로 돌린 sim)를 알기 전에 가기 시작하면 자리를 NaN 으로 보고 바로 멈췄다 (2026-11-07)
  for (let k = 0; k < 100 && !B.game; k++) await wait(50);
  if (!B.game) throw new Error("B 가 5초 안에 들어오지 못했다");
  const start = performance.now();
  let ticks = 0;
  timer = setInterval(() => {
    const due = Math.floor(((performance.now() - start) / 1000) * 60);
    while (ticks < due) (ticks += 1), B.tick();
  }, 4);
  const marks = [];
  const mark = async (name) => marks.push({ name, perf: await A.evaluate(() => performance.now()), at: performance.now() });
  const goTo = async (target) => {
    B.go(target);
    const end = performance.now() + 20_000;
    while (performance.now() < end && Math.hypot(B.at()[0] - target[0], B.at()[1] - target[1]) > 0.4) await wait(50);
    B.mode = "stand";
    await wait(500);
  };
  const walkedIn = {};
  const seg = async (name, mode) => {
    B.mode = mode;
    B.flip = 0;
    const w0 = B.walked;
    await mark(name);
    await wait(SEG_S * 1000);
    walkedIn[name] = B.walked - w0;
    B.mode = "stand";
    await mark("쉼");
    await wait(600);
  };
  const yawA = Math.PI; // defend_1 은 남쪽을 본다
  await mark("쉼");
  await goTo(NEAR);
  log(`B 가 4m 자리에 섰다 (${B.at().map((v) => v.toFixed(1)).join(", ")})`);
  await turn(A, Math.PI); // 북쪽을 본다: 동쪽이 오른쪽
  await seg("오른쪽4m", "run");
  await turn(A, Math.PI); // 다시 남쪽: 동쪽이 왼쪽
  await seg("왼쪽4m", "run");
  await seg("천천히4m", "slow");
  await seg("앉아4m", "crouch");
  await goTo(FAR);
  log(`B 가 16m 자리에 섰다 (${B.at().map((v) => v.toFixed(1)).join(", ")})`);
  await seg("16m", "run");
  clearInterval(timer);
  timer = null;

  // ---------------------------------------------------- 녹음 자르기와 재기
  const rec = await pull(A);
  const idx = (perf) => Math.round((rec.ctxOf(perf) - rec.t0) * rec.rate);
  const spans = {};
  for (let k = 0; k < marks.length - 1; k++) if (marks[k].name !== "쉼") spans[marks[k].name] = { from: idx(marks[k].perf), to: idx(marks[k + 1].perf), t0: marks[k].at, t1: marks[k + 1].at };
  const powDb = (x, a, b) => {
    let s = 0;
    for (let i = a; i < b; i++) s += x[i] * x[i];
    return 10 * Math.log10(s / Math.max(1, b - a) + 1e-20);
  };
  // 소리 덩어리: 10ms 창의 크기가 '왼쪽 4m' 구간의 가장 큰 창보다 30dB 아래 금을 넘고 올라선 번
  const frameDb = (a, b) => {
    const n = Math.round(rec.rate * 0.01);
    const out = [];
    for (let i = a; i + n <= b; i += n) out.push(Math.max(powDb(rec.xl, i, i + n), powDb(rec.xr, i, i + n)));
    return out;
  };
  const ref = spans["왼쪽4m"] ? Math.max(...frameDb(spans["왼쪽4m"].from, spans["왼쪽4m"].to)) : -100;
  const bursts = (s) => {
    const f = frameDb(s.from, s.to);
    let n = 0;
    for (let i = 1; i < f.length; i++) if (f[i] > ref - 30 && f[i - 1] <= ref - 30) n += 1;
    return n;
  };
  const bId = O.roster.find((p) => p.name === "B")?.id;
  const stepsIn = (s) => O.steps.filter((x) => x.id === bId && x.at >= s.t0 && x.at <= s.t1).length;
  for (const [name, s] of Object.entries(spans)) record.segments[name] = { l: powDb(rec.xl, s.from, s.to), r: powDb(rec.xr, s.from, s.to), bursts: bursts(s), steps: stepsIn(s) };
  const S = record.segments;
  const f1 = (v) => v.toFixed(1);
  const R4 = S["오른쪽4m"];
  const L4 = S["왼쪽4m"];
  const F16 = S["16m"];
  row("오른쪽 4m 에서 뜀: 오른쪽 귀 - 왼쪽 귀", `${f1(R4.r - R4.l)}dB (소리 덩어리 ${R4.bursts}, 서버가 보낸 발소리 ${R4.steps})`, `${GOLD.sideDb}dB 넘게, 발소리 ${GOLD.minSteps} 이상`, R4.r - R4.l > GOLD.sideDb && R4.bursts >= GOLD.minSteps);
  row("왼쪽 4m 에서 뜀: 왼쪽 귀 - 오른쪽 귀", `${f1(L4.l - L4.r)}dB (소리 덩어리 ${L4.bursts}, 서버가 보낸 발소리 ${L4.steps})`, `${GOLD.sideDb}dB 넘게, 발소리 ${GOLD.minSteps} 이상`, L4.l - L4.r > GOLD.sideDb && L4.bursts >= GOLD.minSteps);
  const pw = (s) => 10 * Math.log10((10 ** (s.l / 10) + 10 ** (s.r / 10)) / 2);
  row("16m 에서 뜀: 왼쪽 4m 보다 작아진 정도 (두 귀)", `${f1(pw(L4) - pw(F16))}dB (소리 덩어리 ${F16.bursts}, 서버가 보낸 발소리 ${F16.steps})`, `${GOLD.farDb}dB 넘게, 발소리 1 이상`, pw(L4) - pw(F16) > GOLD.farDb && F16.steps > 0 && L4.bursts >= GOLD.minSteps);
  for (const name of ["천천히4m", "앉아4m"]) row(`${name === "천천히4m" ? "Shift 로 천천히 걷기" : "앉아 걷기"} 5초 (4m)`, `소리 덩어리 ${S[name].bursts}, 서버가 보낸 발소리 ${S[name].steps}, 그동안 B 가 걸은 거리 ${walkedIn[name].toFixed(1)}m`, "0, 0, 걸은 거리 1m 넘게", S[name].bursts === 0 && S[name].steps === 0 && walkedIn[name] > 1 && L4.bursts >= GOLD.minSteps);
  const floors = buildColliders(PLAN);
  const mine = O.steps.filter((x) => x.id === bId);
  const wrong = mine.filter((x) => x.material !== floorMaterialAt(floors, x.x, x.y)).length;
  row("바닥 재질: 받은 B 의 발소리와 B 가 선 자리", mine.length ? `다른 것 ${wrong} / ${mine.length}` : "못 잼 (받은 발소리가 없다)", "0", mine.length > 0 && wrong === 0);
  writeFileSync(join(out, "녹음.json"), JSON.stringify({ rate: rec.rate, spans }, null, 1));
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  if (timer) clearInterval(timer);
  B?.close();
  O?.close();
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
