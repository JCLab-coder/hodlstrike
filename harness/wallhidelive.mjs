// 사람이 실제로 겪는 모퉁이 (기획서 5-8 의 더한 줄, docs/하네스.md 56장). 금은 docs/봇.md 3.12 의 `live_late`.
// 배포 빌드(하네스 빌드)를 실제 크롬 한 창(화면 없는 크롬, 그래픽 카드)으로, 서버는 시험 자리 길. 상대 B 는 하네스의 가짜 플레이어(웹소켓,
// 브라우저와 같은 predict.js 로 제 서버 자리를 안다).
//  - 나옴: 크롬 A 가 O 에 서서 모퉁이 쪽을 보고, B 가 모퉁이 뒤 S 에서 E 로 걸어 나온다 (모퉁이마다 5번)
//  - 내밈: B 가 O 에 서 있고, 크롬 A 가 B 쪽을 본 채 S 에서 옆걸음(A 나 D 키)으로 3.2m 내민다 (모퉁이마다 5번)
// 화면이 장마다 적는 data-peers (그 장이 이어 그린 방 시각과 그린 다른 사람 id) 와 data-cam (카메라)을 페이지 안에서 장마다 모은다.
// 그 장의 카메라에서 그 방 시각의 B 서버 자리 몸 세 점 가운데 하나가 막히지 않았는데 B 를 그리지 않았으면 '보이는데 그리지 않은 장'.
// 화면은 CDP 로 장마다 받아, 번마다 처음 보인 때 앞 3장 뒤 6장을 B 둘레로 잘라 늘어놓는다 (사람이 연다).
//
//   cd harness && npm run wallhidelive                         # 고친 뒤
//   cd harness && npm run wallhidelive -- --wrong off          # 막기 전처럼 (상대를 모두 보내는 사본, 고치기 전과 같은 동작)
//   cd harness && npm run wallhidelive -- --wrong nowiden      # 일부러 틀린 판: 넓힘 없이 지금 눈 하나로 거르는 사본

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { isOpen } from "./bomblib.mjs";
import { bodyPoints, mulberry, rayBlockedOf, readSightTables, seenFrom, wideEyes, windowOf } from "./wallhidelib.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const WRONG = opt("--wrong", null);
const PER = Number(opt("--per", 5));
const CORNERS = Number(opt("--corners", 4));
const LABEL = opt("--label", WRONG === "off" ? "막기전" : WRONG ? `일부러틀린판_${WRONG}` : "고친뒤");
const out = join(makeOutDir("wallhidelive"), LABEL);
mkdirSync(join(out, "장"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const { params: P, gold: GOLD } = readSightTables(ROOT);

// 서버는 작업 사본을 베껴 한 곳만 바꾼 것 (화면은 이 작업 폴더의 것)
let SRV = ROOT;
if (WRONG) {
  const dst = join(out, "사본");
  for (const d of ["shared", "server/src", "maps"]) cpSync(join(ROOT, d), join(dst, d), { recursive: true });
  cpSync(join(ROOT, "server", "package.json"), join(dst, "server", "package.json"));
  symlinkSync(join(ROOT, "server", "node_modules"), join(dst, "server", "node_modules"));
  const swap = (rel, from, to) => {
    const f = join(dst, rel);
    const s = readFileSync(f, "utf8");
    if (!s.includes(from)) throw new Error(`바꿀 곳을 찾지 못했다 (${rel})`);
    writeFileSync(f, s.replace(from, to));
  };
  if (WRONG === "off") swap("server/src/room.js", "  if (seat.bot && !room.sightAll) return", "  if (true) return");
  else if (WRONG === "nowiden") swap("shared/net/sight.js", "export function wideEyes(m, p, eye, radius) {\n", "export function wideEyes(m, p, eye, radius) {\n  return singleEye(eye); // 일부러 틀린 판\n");
  else throw new Error(`모르는 --wrong ${WRONG}`);
  SRV = dst;
}
const at = (p) => pathToFileURL(join(ROOT, p)).href;
const plan = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const COL = await import(at("shared/sim/collision.js"));
const RAY = await import(at("shared/sim/raycast.js"));
const MAP = await import(at("shared/bot/map.js"));
const protocol = await import(at("shared/net/protocol.js"));
const { createPredictor } = await import(at("shared/net/predict.js"));
const { bodyHeight } = await import(at("shared/sim/player.js"));
const boxes = COL.buildColliders(plan);
const blocked = rayBlockedOf(COL, RAY, boxes);
const botMap = MAP.buildBotMap(plan);
const walk = (a, b) => MAP.walkable(botMap, a, b);
const ibox = COL.indexBoxes(COL.buildColliders(plan));
const openAt = (p) => isOpen(plan, ibox, p[0], p[1], 0.6);

// ------------------------------------------------------------ 모퉁이 (wallhide.mjs 와 같은 조건 + 화면에 B 가 들게)
const R_SEL = windowOf(P, 200).R;
const feet = (x, y) => ({ x, y, z: 0 });
const eyeAt = (x, y) => [x, y, 1.7];
const bodyAt = (x, y) => bodyPoints(P, feet(x, y), 1.8);
const yawTo = (a, b) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
function corners(kind, n, seed) {
  const rng = mulberry(seed);
  const list = [];
  for (let k = 0; k < 600000 && list.length < n; k++) {
    const S = MAP.randomSpot(botMap, rng);
    const O = MAP.randomSpot(botMap, rng);
    if (!S || !O) continue;
    let E;
    if (kind === "peek") {
      // A 는 O 쪽을 본 채 옆걸음: E = S + (오른쪽이나 왼쪽) × 3.2
      const y = yawTo(S, O);
      const side = rng() < 0.5 ? 1 : -1;
      E = [S[0] + Math.cos(y) * 3.2 * side, S[1] + Math.sin(y) * 3.2 * side];
    } else {
      const a = rng() * 2 * Math.PI;
      E = [S[0] + Math.cos(a) * 3.2, S[1] + Math.sin(a) * 3.2];
    }
    const dO = Math.hypot(O[0] - E[0], O[1] - E[1]);
    if (dO < 5 || dO > 14 || !walk(S, E) || !openAt(S) || !openAt(E) || !openAt(O)) continue;
    if (list.some((c) => Math.hypot(c.E[0] - E[0], c.E[1] - E[1]) < 6)) continue;
    if (kind === "emerge") {
      if (seenFrom(wideEyes(P, feet(...O), eyeAt(...O), R_SEL, walk), bodyAt(...S), blocked)) continue;
      if (!bodyAt(...E).every((t) => !blocked(eyeAt(...O), t))) continue;
    } else {
      if (seenFrom(wideEyes(P, feet(...S), eyeAt(...S), R_SEL, walk), bodyAt(...O), blocked)) continue;
      if (!bodyAt(...O).every((t) => !blocked(eyeAt(...E), t))) continue;
    }
    list.push({ kind, S: S.map((v) => +v.toFixed(2)), E: E.map((v) => +v.toFixed(2)), O: O.map((v) => +v.toFixed(2)) });
  }
  return list;
}

// ------------------------------------------------------------ 서버, 빌드, 크롬
const dist = mkdtempSync(join(tmpdir(), "hodlstrike-wallhidelive-"));
await build(join(ROOT, "client"), dist);
const server = spawn(process.execPath, [...TEST_SEAT, join(SRV, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 30초 안에 듣기 시작하지 않았다")), 30_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const BASE = `http://127.0.0.1:${port}`;
const browser = await launchLive();
onShutdown(() => browser.close().catch(() => {}));
const errors = [];
const ctx = await browser.newContext({ viewport: VIEWPORT });
await ctx.addInitScript(pointerLockStandIn);
// 장마다 기록: data-peers 가 바뀔 때 (장마다 한 번) 그 장의 data-cam 과 벽시계
await ctx.addInitScript(() => {
  window.__wh = [];
  addEventListener("DOMContentLoaded", () => {
    new MutationObserver(() => {
      const b = document.body.dataset;
      window.__wh.push([Date.now(), b.peers, b.cam]);
      if (window.__wh.length > 20000) window.__wh.splice(0, 10000);
    }).observe(document.body, { attributes: true, attributeFilter: ["data-peers"] });
  });
});
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const record = { label: LABEL, wrong: WRONG, gpu: null, events: [] };

// CDP 화면 받기 (번마다 켜고 끈다)
const cdp = await ctx.newCDPSession(page);
let shots = null;
cdp.on("Page.screencastFrame", async (f) => {
  if (shots) {
    const file = join(out, "장", `${String(record.events.length).padStart(2, "0")}_${String(shots.length).padStart(4, "0")}.jpg`);
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp * 1000 });
  }
  await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
});

// 가짜 상대 B
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
function fake(room, spawnAt) {
  const b = { welcome: null, truth: new Map(), seq: 0, goal: null, look: null, pred: null };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name: "벼리", room, spawn: spawnAt }));
  ws.onerror = () => {};
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome" && !b.pred) (b.welcome = m), (b.pred = createPredictor({ plan, welcome: m }));
    else if (m.t === "ping") ws.send(JSON.stringify({ t: "pong", n: m.n }));
    else if (m.t === "snap" && b.pred) {
      b.pred.onSnap(m);
      const p = b.pred.confirmed.player;
      b.truth.set(m.rt, { x: p.x, y: p.y, z: p.z, h: bodyHeight(p) });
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
      let keys = {};
      let yaw = p.yaw;
      if (b.goal) {
        const d = Math.hypot(b.goal[0] - p.x, b.goal[1] - p.y);
        yaw = yawTo([p.x, p.y], b.goal);
        if (d > 0.05) keys = { forward: true };
        b.arrived = d <= 0.08;
      } else if (b.look) yaw = yawTo([p.x, p.y], b.look);
      const input = { ...NEUTRAL, ...keys, yaw, pitch: 0 };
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
const cam = async () => (await page.evaluate(() => document.body.dataset.cam ?? "")).split(":").map(Number);

// 화면 자리로 옮기기 (카메라 yaw, pitch 와 VIEW 시야)
const VFOV = (75 * Math.PI) / 180;
function project(c, q) {
  const [, x, y, z, yaw, pitch] = c;
  const d = [q[0] - x, q[1] - y, q[2] - z];
  const f = [-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const r = [Math.cos(yaw), Math.sin(yaw), 0];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const zf = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
  const t = Math.tan(VFOV / 2);
  const asp = VIEWPORT.width / VIEWPORT.height;
  const sx = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / zf / (t * asp);
  const sy = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / zf / t;
  return [((sx + 1) / 2) * VIEWPORT.width, ((1 - sy) / 2) * VIEWPORT.height];
}

const sheets = [];
let late = 0;
let lateEv = 0;
let visEv = 0;
let culledStart = 0;
try {
  for (const kind of ["emerge", "peek"]) {
    const list = corners(kind, CORNERS, kind === "emerge" ? 6601 : 6602);
    log(`${kind === "emerge" ? "나옴" : "내밈"}: 모퉁이 ${list.length}`);
    for (const c of list) {
      const aAt = kind === "emerge" ? c.O : c.S;
      const bAt = kind === "emerge" ? c.S : c.O;
      const aYaw = yawTo(aAt, kind === "emerge" ? c.E : c.O);
      await page.goto(`${BASE}/?spawn=at:${aAt[0]},${aAt[1]},${((aYaw * 180) / Math.PI).toFixed(1)}`, { timeout: 30_000 });
      await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
      record.gpu ??= await liveGpu(page);
      await page.click("#nick");
      await page.keyboard.type("가람", { delay: 30 });
      await page.click("#make-room");
      await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
      const room = new URL(await page.inputValue("#room-link")).searchParams.get("room") ?? (await page.inputValue("#room-link")).split("/").at(-1);
      await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
      await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
      const B = fake(room, `at:${bAt[0]},${bAt[1]},${((yawTo(bAt, kind === "emerge" ? c.E : aAt) * 180) / Math.PI).toFixed(1)}`);
      if (!(await until(() => !!B.welcome, 8000))) throw new Error("B 가 들어가지 못했다");
      B.look = kind === "emerge" ? null : aAt;
      await wait(1500);
      for (let i = 0; i < PER; i++) {
        const ev = { kind, corner: c, i };
        const t0 = Date.now();
        shots = [];
        await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
        await wait(200);
        if (kind === "emerge") {
          B.arrived = false;
          B.goal = c.E;
          await until(() => B.arrived, 2500);
          B.goal = null;
          await wait(700);
        } else {
          // A 는 옆걸음: E 가 오른쪽이면 D, 왼쪽이면 A. 카메라 자리가 E 쪽으로 3.1m 갈 때까지
          const key = (c.E[0] - c.S[0]) * Math.cos(aYaw) + (c.E[1] - c.S[1]) * Math.sin(aYaw) > 0 ? "KeyD" : "KeyA";
          await page.keyboard.down(key);
          const dir = [(c.E[0] - c.S[0]) / 3.2, (c.E[1] - c.S[1]) / 3.2];
          await until(async () => {
            const k = await cam();
            return (k[1] - c.S[0]) * dir[0] + (k[2] - c.S[1]) * dir[1] >= 3.1;
          }, 2500);
          await page.keyboard.up(key);
          await wait(700);
        }
        await cdp.send("Page.stopScreencast");
        const frames = shots;
        shots = null;
        const t1 = Date.now();
        // 되돌아가기 (재지 않는다)
        if (kind === "emerge") {
          B.arrived = false;
          B.goal = c.S;
          await until(() => B.arrived, 2500);
          B.goal = null;
        } else {
          const key = (c.E[0] - c.S[0]) * Math.cos(aYaw) + (c.E[1] - c.S[1]) * Math.sin(aYaw) > 0 ? "KeyA" : "KeyD";
          await page.keyboard.down(key);
          const dir = [(c.S[0] - c.E[0]) / 3.2, (c.S[1] - c.E[1]) / 3.2];
          await until(async () => {
            const k = await cam();
            return (k[1] - c.E[0]) * dir[0] + (k[2] - c.E[1]) * dir[1] >= 3.1;
          }, 2500);
          await page.keyboard.up(key);
        }
        await wait(900);
        // 이 번의 장 기록
        const logs = (await page.evaluate(() => window.__wh.splice(0))).filter(([t]) => t >= t0 && t <= t1);
        const bid = B.welcome.id;
        let firstVis = null;
        let lateFrames = 0;
        let vis = 0;
        const rows = [];
        for (const [t, peers, camS] of logs) {
          if (!peers || !camS) continue;
          const [rS, ids] = peers.split(":");
          const r = Number(rS);
          const k0 = Math.floor(r / 2) * 2;
          const a = B.truth.get(k0);
          const b2 = B.truth.get(k0 + 2) ?? (r === k0 ? a : null);
          if (!a || !b2) continue;
          const w = (r - k0) / 2;
          const q = { x: a.x + (b2.x - a.x) * w, y: a.y + (b2.y - a.y) * w, z: a.z + (b2.z - a.z) * w };
          const k = camS.split(":").map(Number);
          const seen = seenFrom([[k[1], k[2], k[3]]], bodyPoints(P, q, a.h), blocked);
          const has = ids.split(",").includes(String(bid));
          rows.push({ t, r, seen, has, cam: k, q });
          if (seen) (vis++, (firstVis ??= t));
          if (seen && !has) lateFrames++;
        }
        ev.frames = rows.length;
        ev.vis = vis;
        ev.late = lateFrames;
        ev.startCulled = rows.slice(0, 5).every((x) => !x.has);
        late += lateFrames;
        if (lateFrames) lateEv++;
        if (vis) visEv++;
        if (ev.startCulled) culledStart++;
        // 장면: 처음 보인 때 앞 3장 뒤 6장, B 둘레를 잘라 두 배로 (번마다 처음 둘만 그림에)
        if (firstVis && frames.length && record.events.filter((e) => e.kind === kind && e.picked).length < 2) {
          const k = frames.findIndex((f) => f.t >= firstVis);
          const pick = frames.slice(Math.max(0, k - 3), Math.max(0, k - 3) + 10);
          for (const f of pick) {
            const near = rows.reduce((best, x) => (!best || Math.abs(x.t - f.t) < Math.abs(best.t - f.t) ? x : best), null);
            const [px, py] = project(near.cam, [near.q.x, near.q.y, near.q.z + 1.1]);
            const cx = Math.round(Math.min(VIEWPORT.width - 240, Math.max(240, px)) - 240);
            const cy = Math.round(Math.min(VIEWPORT.height - 150, Math.max(150, py)) - 150);
            const big = f.file.replace(/\.jpg$/, "_크게.jpg");
            ffmpegSync(["-v", "error", "-y", "-i", f.file, "-vf", `crop=480:300:${cx}:${cy},scale=640:400`, "-q:v", "3", big]);
            sheets.push({ file: big, label: `${kind === "emerge" ? "나옴" : "내밈"} ${record.events.length + 1}: ${((f.t - firstVis) / 1000).toFixed(3)}초, 보임 ${near.seen ? "○" : "×"} 그림 ${near.has ? "○" : "×"}` });
          }
          ev.picked = true;
        }
        record.events.push(ev);
        log(`${kind} ${record.events.length}: 장 ${ev.frames}, 보인 장 ${vis}, 보이는데 그리지 않은 장 ${lateFrames}, 빠진 채 시작 ${ev.startCulled ? "○" : "×"}`);
      }
      B.close();
    }
  }
} catch (e) {
  errors.push(`멈춤: ${e.message}`);
  console.error(e);
}
const sheetFile = join(out, `모퉁이_${LABEL}.png`);
if (sheets.length) await sheet(browser, sheets.map((s) => s.file), sheets.map((s) => s.label), sheetFile, 5, 320);
await browser.close();
if (server.exitCode == null) server.kill("SIGTERM");
const g = GOLD.live_late;
const n = record.events.length;
const rows = [
  [visEv >= CORNERS * 2 * PER && late === 0 ? "○" : "×", g.name, `${late}장 (${lateEv} / ${n}번, 상대가 보인 번 ${visEv}, 상대 자리가 빠진 채 시작한 번 ${culledStart})`, `${g.max} 이하`],
  [errors.length === 0 ? "○" : "×", "페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" / ")})` : ""}`, "0"],
];
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
console.log(`장면 그림: ${relative(ROOT, sheetFile)}`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows, errors: errors.slice(0, 10), sheet: relative(ROOT, sheetFile) }, null, 1));
exitWith(rows.every((r) => r[0] === "○") ? 0 : 1);
