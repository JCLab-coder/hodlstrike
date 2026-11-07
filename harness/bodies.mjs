// 몸끼리 막기 (기획서 3-7, docs/하네스.md 49.8). 실제 서버 프로세스에 가짜 플레이어 둘이 마주 보고 선다: A 는 적호 수비 자리 defend_1
// (36, 88) 에서 남쪽으로, B 는 defend_2 (36, 84) 에서 북쪽으로 돌아서서 서로를 향해 걷는다. 부딪친 뒤에도 2.5초 더 민다.
// 뛰기, 물러난 뒤 Shift 로 천천히 걷기. 지연 없이 한 방, 중계로 왕복 100ms 흔들림 30ms 한 방.
// 가짜 플레이어는 브라우저와 같은 길(predict.js 로 내 몸을 먼저 움직이고, 받은 가장 새 snap 의 다른 사람 몸으로 막는다)을 쓴다.
//  1) 서버가 가진 두 몸(가짜 플레이어가 서버의 입력 차례대로 다시 돌린 확인된 판, 3-1)의 중심 사이가 두 반지름 합보다 가까워진 틱 0
//     (셈 오차 1μm 는 둔다, 두 몸의 높이가 겹칠 때만). 몸이 닿아 있던 틱(중심 사이가 합 + 2cm 안)이 60 넘게 있어야 잰 것으로 친다.
//  2) 몸이 닿는 동안의 내 몸 맞춤: 내 시점이 맞춤 때문에 한 장 사이 0.1m 넘게 튄 장 0 (sync.mjs 의 시점 튐과 같은 셈), sim 어긋남 0.
//
//   cd harness && npm run bodies

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
import { createRelay } from "./netbad.mjs";

const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const imp = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const protocol = await imp("shared/net/protocol.js");
const { createPredictor } = await imp("shared/net/predict.js");
const { PLAYER } = await imp("shared/config.js");
const { bodyHeight } = await imp("shared/sim/player.js");
// 몸끼리 막기 (3-7 에서 만든다). 없으면 내 판은 다른 사람 몸을 모른다
const versus = await imp("shared/sim/versus.js");
const nearBodies = versus.nearBodies ?? (() => []);

const GOLD = { overlapTicks: 0, eps: 1e-6, contactMin: 60, viewJumpM: 0.1, viewOver: 0, sim: 0 };
const SUM = 2 * PLAYER.radius;

const out = makeOutDir("bodies");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms, what) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await wait(10);
  }
  throw new Error(`${what} (${ms / 1000}초 안에 안 됨)`);
};

const server = spawn(process.execPath, [...TEST_SEAT, join(ROOT, "server", "src", "main.js")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
function bot(name, url, where, yaw) {
  const b = { name, welcome: null, ctrl: { ...NEUTRAL, yaw, pitch: 0 }, seq: 0, pred: null, truth: new Map(), latest: [], measuring: false, view: { prevPos: null, prevShown: null, delta: [0, 0, 0], frames: 0, over: 0, worst: 0 } };
  const ws = new WebSocket(url);
  b.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name, ...where }));
  ws.onerror = () => {};
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome" && !b.pred) {
      b.welcome = msg;
      b.pred = createPredictor({ plan: PLAN, welcome: msg });
    } else if (msg.t === "snap" && b.pred) {
      const r = b.pred.onSnap(msg);
      for (let k = 0; k < 3; k++) b.view.delta[k] += r.delta[k];
      for (const [rt, p] of r.truth) b.truth.set(rt, { ...p, h: bodyHeight(b.pred.confirmed.player) });
      b.latest = (msg.others ?? []).map(protocol.decodeOther);
    }
  };
  // 한 틱: 받은 가장 새 snap 의 다른 사람 몸으로 막으며 내 판을 먼저 움직이고, 보이는 내 자리(덧값 포함)가 맞춤으로 튄 거리를 잰다
  b.tick = () => {
    if (!b.pred || ws.readyState !== WebSocket.OPEN) return;
    const seq = b.seq++;
    const input = { ...b.ctrl };
    b.pred.local(seq, input, nearBodies(b.pred.game.player, b.latest));
    ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input) }));
    const p = b.pred.game.player;
    const off = b.pred.viewOffset?.() ?? [0, 0, 0];
    const pos = [p.x, p.y, p.z];
    const shown = [p.x + off[0], p.y + off[1], p.z + off[2]];
    const v = b.view;
    if (v.prevPos && b.measuring) {
      const j = Math.hypot(...[0, 1, 2].map((k) => shown[k] - v.prevShown[k] - (pos[k] - v.prevPos[k] - v.delta[k])));
      v.frames += 1;
      if (j > GOLD.viewJumpM) v.over += 1;
      v.worst = Math.max(v.worst, j);
    }
    v.prevPos = pos;
    v.prevShown = shown;
    v.delta = [0, 0, 0];
  };
  return b;
}

let bots = [];
let start = 0;
let ticks = 0;
const pump = setInterval(() => {
  const now = performance.now();
  if (!start) start = now;
  const due = Math.floor(((now - start) / 1000) * 60);
  while (ticks < due) {
    ticks += 1;
    for (const b of bots) b.tick();
  }
}, 4);
onShutdown(() => clearInterval(pump));
const waitTicks = (n) => wait((n * 1000) / 60);

// 한 방: 마주 걸어와 밀기 (뛰기), 물러나기, 천천히 걷기로 밀기
async function face(url, label) {
  const A = bot(`${label}가`, url, { create: true, team: "tiger", spawn: "defend_1" }, Math.PI);
  bots.push(A);
  await until(() => A.welcome, 5000, "A 들어가기");
  const B = bot(`${label}나`, url, { room: A.welcome.room, team: "tiger", spawn: "defend_2" }, 0);
  bots.push(B);
  await until(() => B.welcome, 5000, "B 들어가기");
  await waitTicks(60);
  const from = Math.max(...A.truth.keys(), ...B.truth.keys());
  A.measuring = B.measuring = true;
  const push = async (walk) => {
    for (const x of [A, B]) Object.assign(x.ctrl, { forward: true, walk });
    await waitTicks(walk ? 100 : 40); // 다가가기
    await waitTicks(150); // 부딪친 뒤 2.5초 더 민다
    for (const x of [A, B]) Object.assign(x.ctrl, { forward: false, back: true, walk: false });
    await waitTicks(45);
    for (const x of [A, B]) x.ctrl.back = false;
    await waitTicks(20);
  };
  await push(false);
  await push(true);
  A.measuring = B.measuring = false;
  await waitTicks(30);
  // 서버의 두 몸 (확인된 판) 방 시각마다
  let overlap = 0;
  let contact = 0;
  let closest = Infinity;
  for (const [rt, a] of A.truth) {
    const b = B.truth.get(rt);
    if (rt <= from || !b || a.dead || b.dead) continue;
    if (a.z >= b.z + b.h || b.z >= a.z + a.h) continue; // 높이가 겹치지 않음 (위에 올라섬)
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    closest = Math.min(closest, d);
    if (d < SUM - GOLD.eps) overlap += 1;
    if (d < SUM + 0.02) contact += 1;
  }
  const sim = [A, B].reduce((s, x) => s + x.pred.stats.simDiverged + x.pred.stats.serverMismatch, 0);
  const view = { frames: A.view.frames + B.view.frames, over: A.view.over + B.view.over, worst: Math.max(A.view.worst, B.view.worst) };
  for (const x of [A, B]) x.ws.close();
  bots = bots.filter((x) => x !== A && x !== B);
  return { overlap, contact, closest, sim, view, fixes: [A, B].map((x) => x.pred.stats.corrections) };
}

const record = { gold: GOLD, hasBodies: !!versus.nearBodies };
try {
  for (const [label, relayed] of [["지연 없이", false], ["왕복 100ms 흔들림 30ms", true]]) {
    let url = `ws://127.0.0.1:${port}/ws`;
    let relay = null;
    if (relayed) {
      relay = await createRelay({ target: { host: "127.0.0.1", port } });
      relay.set({ delay: 50, jitter: 30 });
      url = `ws://127.0.0.1:${relay.port}/ws`;
    }
    const r = await face(url, relayed ? "멀" : "곁");
    await relay?.close();
    record[label] = r;
    row(`몸끼리 막기 (${label}): 서버의 두 몸 중심 사이가 ${SUM}m 보다 가까워진 틱`, `${r.overlap}틱 (몸이 닿은 틱 ${r.contact}, 가장 가까운 ${Number.isFinite(r.closest) ? r.closest.toFixed(3) : "-"}m)`, `${GOLD.overlapTicks}틱, 닿은 틱 ${GOLD.contactMin} 넘게`, r.contact > GOLD.contactMin && r.overlap === GOLD.overlapTicks);
    row(`몸이 닿는 동안의 내 몸 맞춤 (${label}): 시점이 한 장 사이 ${GOLD.viewJumpM}m 넘게 튄 장, sim 어긋남`, `${r.view.over}장 (본 장 ${r.view.frames}, 가장 큰 ${r.view.worst.toFixed(3)}m), sim 어긋남 ${r.sim}번 (맞춤 ${r.fixes.join(", ")}번)`, `${GOLD.viewOver}장, ${GOLD.sim}번, 닿은 틱 ${GOLD.contactMin} 넘게`, r.contact > GOLD.contactMin && r.view.over === GOLD.viewOver && r.sim === GOLD.sim);
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
} finally {
  clearInterval(pump);
  for (const b of bots) b.ws.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
