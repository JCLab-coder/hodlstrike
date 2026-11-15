// 렉 보정 (기획서 5-6, docs/하네스.md 53장). 실제 서버 프로세스에 가짜 플레이어가 들어가 중계로 늦춘 망에서 실제 시계로 쏜다.
// 가짜 플레이어는 브라우저와 같은 길(predict.js, interp.js, versus.js)을 쓰고, 입력마다 이어 그린 다른 사람의 방 시각(vt, interp 의 at)을
// 싣는다. 서버는 하네스만의 기록 길(lagtap.mjs)로 판정마다 되돌린 자리, 지금 자리, 숨은 틱 수를 적는다. 판정이 맞는지는 하네스가 따로 셈한다.
//
//  A (59.06, 8.94) 는 서쪽(85.9도)을 보고, B 는 9.4m 서쪽 (49.68, 9.61). B 가 북쪽(0.071, 0.9975)으로 1.9m 넘게 가면 벽 뒤 (몸 세 점 모두
//  탄 판정 선이 막힘), 2.8m 에 숨는 자리. 남북 ±1.2m 는 모두 보인다. (자리는 이 하네스가 처음에 서버의 판정 선으로 다시 확인한다)
//  1) 좌우로 뛰는 B 와 서 있는 B (왕복 150ms 흔들림 30ms, 방 열 개를 함께): A 가 이어 그린 B 의 몸통을 겨누어 0.2초마다 한 발.
//     먼저 그린 맞음과 서버 판정이 다른 발의 몫 (뛰는 B, 300발 넘게, 금 2% 이하), 서버가 되돌린 B 자리와 A 가 그 발에 그린 B 자리의
//     차이 (서 있는 B 와 뛰는 B 1,000발 넘게, 금 1cm 이하)
//  2) 숨은 상대 (왕복 150, 300, 500ms 흔들림 30ms): B 가 보이는 자리와 숨는 자리를 오가는 동안 A 는 B 가 떠날 때부터 숨은 뒤 0.9초까지
//     이어 그린 B 를 겨누어 연사한다. 서버의 지금 판에서 숨은 지 한도 + 1틱 넘은 B 가 맞은 발 (금 0)
//  3) 한도: 2) 의 왕복 300, 500ms 에서 한도를 넘어 되돌리지 않은 발마다 하네스의 기하로 지금 자리에 셈한 판정과 서버 판정이 다른 발
//     (금 0, 그런 발 50 넘게), 서버 기록(--stats 파일)의 lag 줄 수가 그 발 수와 같다
//  4) 성능 (이 Node 안, 가상 시계): 열 자리가 서로를 겨누어 연사하며 좌우로 뛰는 방 20,000틱, 되돌림에 쓴 시간의 틱마다 합 99번째 백분위
//  5) 봇 (이 Node 안, 가상 시계): 봇 열 폭탄전 방에서 봇의 공격이 사람과 같은 길로 되돌려지는지. 봇 둘의 conn 이 받은 snap 으로 하네스가
//     따로 이은 자리와 서버가 되돌린 자리가 같고, 쏘기는 하네스의 기하로 셈한 판정과 같다
//
//   cd harness && npm run lagcomp                               # 모두 (5분쯤)
//   cd harness && npm run lagcomp -- --root <다른 작업 사본> --label 고치기전   # 그 사본의 shared 와 server 로
//   cd harness && npm run lagcomp -- --bad                      # 일부러 틀린 판: 한도를 끝없게 바꾼 사본의 서버로 2) 만

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
import { startRelayWorker } from "./relayworker.mjs";
import { installLagTap } from "./lagtap.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const BAD = args.includes("--bad");
const LABEL = opt("--label", BAD ? "일부러틀린판" : "지금");
const out = join(makeOutDir("lagcomp"), LABEL);
mkdirSync(out, { recursive: true });

// 일부러 틀린 판: 작업 사본의 shared/, server/src/, maps/ 를 베끼고 한도 한 줄만 끝없게 (배포되는 파일은 그대로)
let SRC = resolve(opt("--root", ROOT));
if (BAD) {
  const dst = join(out, "사본");
  for (const d of ["shared", "server/src", "maps"]) cpSync(join(SRC, d), join(dst, d), { recursive: true });
  cpSync(join(SRC, "server", "package.json"), join(dst, "server", "package.json"));
  symlinkSync(join(SRC, "server", "node_modules"), join(dst, "server", "node_modules"));
  const f = join(dst, "shared", "net", "lagcomp.js");
  const s = readFileSync(f, "utf8");
  const line = /export const REWIND_LIMIT_TICKS = \d+;/;
  if (!line.test(s)) throw new Error("한도 줄을 찾지 못했다 (shared/net/lagcomp.js)");
  writeFileSync(f, s.replace(line, "export const REWIND_LIMIT_TICKS = Infinity;"));
  SRC = dst;
}

// 금 (기획서 5-6 의 '됐다', 재기 전에 적은 것)
const LIMIT = 21; // 되돌림 한도 (기획서 6장). 숨은 줄의 '한참' 은 한도 + 1틱
const GOLD = { moveDiffPct: 2, moveShots: 300, posM: 0.01, posShots: 1000, hiddenHits: 0, hides: 20, overDiff: 0, overMin: 50, perfMs: 1, perfTicks: 20000 };
const RTT_HIDE = [150, 300, 500];
const JITTER = 30;

const PLAN = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const imp = (rel) => import(pathToFileURL(join(SRC, rel)).href);
const has = (rel) => existsSync(join(SRC, rel));
const protocol = await imp("shared/net/protocol.js");
const { createInterp } = await imp("shared/net/interp.js");
const { createPredictor } = await imp("shared/net/predict.js");
const { eyePosition } = await imp("shared/sim/game.js");
const { bodyHitboxes } = await imp("shared/sim/targets.js");
const { rayBox } = await imp("shared/sim/raycast.js");
const { rayBoxes, buildColliders } = await imp("shared/sim/collision.js");
const { WEAPONS } = await imp("shared/weapons.js");
const { TARGET } = await imp("shared/config.js");
const versus = await imp("shared/sim/versus.js");
const LAG = has("shared/net/lagcomp.js") ? await imp("shared/net/lagcomp.js") : null;
// 화면이 아는 쓰러짐 (5-7): 그 사본에 없으면 (5-6 까지) 그린 장의 쓰러짐만 본다 (그때의 화면과 같은 셈)
const DOWNS = has("shared/net/downs.js") ? await imp("shared/net/downs.js") : null;
const TOP = Math.max(...Object.values(TARGET.parts).map((q) => q.z[1]));
const BOXES = buildColliders(PLAN);

const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const record = { label: LABEL, root: SRC, gold: GOLD, limit: LIMIT, codeLimit: LAG?.REWIND_LIMIT_TICKS ?? null };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
const until = async (cond, ms, what) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await wait(10);
  }
  if (what) throw new Error(`${what} (${ms / 1000}초 안에 안 됨)`);
  return false;
};
const q = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : NaN);
const f3 = (v) => (Number.isFinite(v) ? v.toFixed(3) : String(v));

// ------------------------------------------------------------ 자리 (서버의 판정 선으로 다시 확인)

const A_AT = [59.06, 8.94];
const A_YAW = 85.9;
const B_AT = [49.68, 9.61];
const SIDE = [0.071, 0.9975]; // B 가 숨으러 가는 쪽
const HIDE = 2.8;
const STRAFE = 1.2;
const EDGE = 1.9; // 이보다 숨는 쪽으로 가면 벽 뒤
const B_YAW = (Math.atan2(-SIDE[0], SIDE[1]) * 180) / Math.PI; // B 는 앞으로 가면 숨는 쪽
const blockedRay = (a, b) => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const dir = d.map((v) => v / len);
  for (const box of rayBoxes(BOXES, a, dir, len)) {
    const r = rayBox(a, dir, box, len);
    if (r && r.dist < len - 1e-6) return true;
  }
  return false;
};
{
  const eye = [A_AT[0], A_AT[1], 1.6];
  const pts = (x, y) => [0.5, 1.1, 1.6].map((k) => [x, y, k]);
  const at = (t) => [B_AT[0] + SIDE[0] * t, B_AT[1] + SIDE[1] * t];
  const seen = (t) => pts(...at(t)).every((p) => !blockedRay(eye, p));
  const hid = (t) => pts(...at(t)).every((p) => blockedRay(eye, p));
  if (![-STRAFE, 0, STRAFE].every(seen) || !hid(HIDE)) throw new Error("자리가 맞지 않는다 (맵이 바뀌었으면 자리를 다시 고른다)");
}
const spawnA = `at:${A_AT[0]},${A_AT[1]},${A_YAW}`;
const spawnB = (yaw) => `at:${B_AT[0]},${B_AT[1]},${yaw.toFixed(1)}`;
const B_FACE = (Math.atan2(-(A_AT[0] - B_AT[0]), A_AT[1] - B_AT[1]) * 180) / Math.PI;

// ------------------------------------------------------------ 서버 (시험 자리 길, 렉 보정 기록 길, --stats)

const TAP = join(out, "되돌림기록.jsonl");
const STATS = join(out, "서버기록.jsonl");
writeFileSync(TAP, "");
const server = spawn(process.execPath, [...TEST_SEAT, "--import", pathToFileURL(join(ROOT, "harness", "lagtap.mjs")).href, join(SRC, "server", "src", "main.js"), "--stats", STATS], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1", HODL_LAGTAP: TAP }, stdio: ["ignore", "pipe", "inherit"] });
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

// ------------------------------------------------------------ 가짜 플레이어 (브라우저와 같은 길, vt 를 싣는다)

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
const players = [];
function player(name, url, where) {
  // downs: 방의 쓰러짐 [맞은 id, 방 시각], ups: 다시 태어남 [id, 방 시각] (판정이 온 때 맞을 사람이 이미 쓰러져 있었는지 가른다)
  const b = { name, welcome: null, error: null, keys: {}, aim: null, fire: false, shots: new Map(), judged: new Map(), judgedRt: new Map(), downs: [], ups: [], knownDown: new Set(), down: new Map(), heldJudged: 0, closed: false, seq: 0, view: createInterp(), pred: null, ticks: 0, control: null };
  const ws = new WebSocket(url);
  b.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name, ...where }));
  ws.onerror = () => {};
  ws.onclose = () => (b.closed = true);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome" && !b.pred) {
      b.welcome = msg;
      b.pred = createPredictor({ plan: PLAN, welcome: msg });
    } else if (msg.t === "error") b.error = msg;
    else if (msg.t === "snap" && b.pred) {
      b.pred.onSnap(msg);
      DOWNS?.noteDowns(b.down, msg);
      for (const j of msg.judged ?? []) if (j[0] == null) b.heldJudged++;
      else b.judged.set(j[0], j), b.judgedRt.set(j[0], msg.rt);
      for (const h of msg.hits ?? []) if (h[6]) b.downs.push([h[1], h[7]]);
      for (const x of msg.spawns ?? []) b.ups.push([x[0], x[2]]);
      // 화면이 아는 쓰러짐 (5-7 의 엄한 셈): 받은 방의 맞힘의 쓰러짐과 다시 태어남을 방 시각 차례로. 발을 만들 때 이것을 함께 적는다
      for (const [kind, id] of [...(msg.hits ?? []).filter((h) => h[6]).map((h) => [h[7], 0, h[1]]), ...(msg.spawns ?? []).map((x) => [x[2], 1, x[0]])].sort((p, q) => p[0] - q[0] || p[1] - q[1]).map((e) => [e[1], e[2]]))
        kind === 0 ? b.knownDown.add(id) : b.knownDown.delete(id);
      b.view.push(msg, performance.now());
    }
  };
  b.tick = (now) => {
    if (!b.pred || ws.readyState !== WebSocket.OPEN) return;
    b.ticks++;
    const s = b.view.sample(now);
    b.control?.(b, s);
    const r = b.pred.game.recoil;
    const aim = b.aim ?? { yaw: b.pred.game.player.yaw, pitch: 0 };
    const w = b.pred.game.weapon;
    const empty = w.ammo === 0;
    const input = { ...NEUTRAL, ...b.keys, fire: b.fire && !empty, reload: empty, yaw: aim.yaw - r.yaw, pitch: aim.pitch - r.pitch };
    const seq = b.seq++;
    const events = b.pred.local(seq, input);
    const vt = s ? s.at ?? s.rt : null;
    for (const ev of events) {
      if (ev.type !== "shot" && ev.type !== "swing" && ev.type !== "stab") continue;
      // 화면과 같은 셈 (client/src/net/online.js): 그 작업 사본에 shared/net/downs.js 가 있으면 받은 쓰러짐을 뺀다 (5-7)
      const people = DOWNS ? DOWNS.shownPeople(s, b.down) : s ? [...s.others.values()].map((o) => ({ id: o.id, boxes: versus.shownHitboxes(o) })) : [];
      const mine = versus.judgeAttack(ev, people, b.pred.game.boxes);
      const drawn = s ? Object.fromEntries([...s.others.values()].map((o) => [o.id, [o.x, o.y, o.z]])) : {};
      b.shots.set(seq, { seq, ev, mine, vt, drawn, tag: b.tag ?? null, knew: [...b.knownDown] });
    }
    ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input), ...(vt == null ? {} : { vt }) }));
  };
  b.close = () => ws.close();
  players.push(b);
  return b;
}

let pumpStart = 0;
let ticks = 0;
const pump = setInterval(() => {
  const now = performance.now();
  if (!pumpStart) pumpStart = now;
  const due = Math.floor(((now - pumpStart) / 1000) * 60);
  while (ticks < due) {
    ticks += 1;
    for (const b of players) if (!b.closed) b.tick(now);
  }
}, 4);
onShutdown(() => clearInterval(pump));

async function pair(url, bYaw) {
  const A = player("A", url, { create: true, spawn: spawnA });
  await until(() => A.welcome || A.error, 8000, "A 들어가기");
  const B = player("B", url, { room: A.welcome.room, spawn: spawnB(bYaw) });
  await until(() => B.welcome || B.error, 8000, "B 들어가기");
  if (A.welcome.spawn !== spawnA || !B.welcome.spawn.startsWith("at:")) throw new Error(`시작 자리가 다르다 (${A.welcome.spawn}, ${B.welcome.spawn})`);
  await until(() => A.view.sample(performance.now())?.others.size >= 1, 8000, "A 가 B 를 이어 그리기");
  return { A, B, room: A.welcome.room };
}

// B 를 줄 위의 점(숨는 쪽으로 t m)으로 걷게 한다: 그 점을 보고 앞으로 (앞뒤 키만 쓰면 모퉁이 벽에 비벼 줄에서 1.3m 밀려나 모퉁이에
// 닿지 못했다, 2026-11-14). 다 왔으면(5cm) 선다
function steer(b, t) {
  const p = b.pred.game.player;
  const tx = B_AT[0] + SIDE[0] * t;
  const ty = B_AT[1] + SIDE[1] * t;
  b.aim = { yaw: Math.atan2(-(tx - p.x), ty - p.y), pitch: 0 };
  b.keys = Math.hypot(tx - p.x, ty - p.y) > 0.05 ? { forward: true } : {};
}
const dead = (b) => b.pred.game.health.dead || b.pred.confirmed.health.dead;
const sideOff = (b) => {
  const p = b.pred.game.player;
  return (p.x - B_AT[0]) * SIDE[0] + (p.y - B_AT[1]) * SIDE[1];
};
// A 는 이어 그린 B 의 몸통 가운데를 겨눈다
function aimAtDrawn(A, s, bid) {
  const o = s?.others.get(bid);
  if (!o || o.dead) return false;
  const eye = eyePosition(A.pred.game.player);
  const t = [o.x, o.y, o.z + ((TARGET.parts.body.z[0] + TARGET.parts.body.z[1]) / 2) * (o.h / TOP)];
  const d = [t[0] - eye[0], t[1] - eye[1], t[2] - eye[2]];
  A.aim = { yaw: Math.atan2(-d[0], d[1]), pitch: Math.atan2(d[2], Math.hypot(d[0], d[1])) };
  return true;
}

// ------------------------------------------------------------ 하네스의 기하 (판정을 따로)

function rayPeople(origin, dir, people, limit) {
  let best = null;
  for (const { id, boxes } of people)
    for (const { part, box } of boxes) {
      const h = rayBox(origin, dir, box, limit);
      if (h && h.dist < limit && (!best || h.dist < best.dist)) best = { id: Number(id), part, dist: h.dist };
    }
  return best;
}
// 기록 한 줄의 쏘기를 자리 표 { id: [x, y, z, yaw, 몸 높이] } 에 대어
const judgeRec = (rec, pos) => rayPeople(rec.origin, rec.dir, Object.entries(pos).map(([id, p]) => ({ id, boxes: bodyHitboxes(p[0], p[1], p[2], p[3], p[4] / TOP) })), rec.dist ?? WEAPONS[rec.weapon]?.range ?? 100);
const sameHit = (a, b) => (a ? `${a[0] ?? a.id}:${a[1] ?? a.part}` : "0") === (b ? `${b[0] ?? b.id}:${b[1] ?? b.part}` : "0");
const readTap = () =>
  readFileSync(TAP, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const close = (list) => list.forEach((b) => b.close());
// 방 시각 rt 에 그 사람이 서버에서 쓰러져 있었는가 (A 가 받은 방의 맞힘의 쓰러짐과 다시 태어남으로)
function downAt(A, id, rt) {
  if (rt == null) return false;
  const d = A.downs.filter(([v, t]) => v === id && t < rt).map(([, t]) => t).pop();
  if (d == null) return false;
  return !A.ups.some(([v, t]) => v === id && t > d && t <= rt);
}
let relays = [];
try {
  // ---------------------------------------------------- 1) 좌우로 뛰는 B 와 서 있는 B (왕복 150ms 흔들림 30ms)
  // 중계는 저만의 워커 스레드에서 (가짜 플레이어 스무 명이 도는 본 스레드에 두면 정한 흔들림보다 더 흔들린다, 49.7)
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  relays.push(relay);
  relay.set({ delay: 75, jitter: JITTER });
  const url150 = `ws://127.0.0.1:${relay.port}/ws`;
  const moving = [];
  const standing = [];
  if (!BAD) {
  log("1) 좌우로 뛰는 B 다섯 방, 서 있는 B 다섯 방 (왕복 150ms 흔들림 30ms)");
  for (let k = 0; k < 5; k++) moving.push(await pair(url150, B_YAW));
  for (let k = 0; k < 5; k++) standing.push(await pair(url150, B_FACE));
  const shooter = (A, B, kind) => {
    A.tag = kind;
    A.control = (a, s) => {
      a.fire = false;
      if (dead(B) || dead(a) || !aimAtDrawn(a, s, B.welcome.id)) return;
      if (a.ticks % 12 === 0) a.fire = true; // 0.2초마다 한 발 (한 틱만 누른다)
    };
  };
  for (const { A, B } of moving) {
    shooter(A, B, "moving");
    let to = STRAFE;
    B.control = (b) => {
      if (dead(b)) return (b.keys = {});
      const o = sideOff(b);
      if (to > 0 && o >= STRAFE - 0.05) to = -STRAFE;
      else if (to < 0 && o <= -STRAFE + 0.05) to = STRAFE;
      steer(b, to);
    };
  }
  for (const { A, B } of standing) shooter(A, B, "standing");
  const count = (list) => list.reduce((n, { A }) => n + [...A.shots.values()].filter((x) => A.judged.has(x.seq)).length, 0);
  await until(() => count(moving) >= 800 && count(standing) >= 800, 600_000, "쏜 발 모으기");
  for (const { A } of [...moving, ...standing]) A.control = (a) => (a.fire = false);
  await wait(1500);
  }

  // ---------------------------------------------------- 2) 숨은 상대 (왕복 150, 300, 500ms)
  log("2) 숨은 상대 (왕복 150, 300, 500ms 흔들림 30ms)");
  const hideRooms = [];
  for (const rtt of RTT_HIDE) {
    const r = await startRelayWorker({ host: "127.0.0.1", port });
    relays.push(r);
    r.set({ delay: rtt / 2, jitter: JITTER });
    const p = await pair(`ws://127.0.0.1:${r.port}/ws`, B_YAW);
    p.rtt = rtt;
    p.hides = 0;
    hideRooms.push(p);
    const { A, B } = p;
    // B: 보이는 자리에 1초 → 숨는 자리로 → 1.2초 → 돌아옴. A 는 B 가 떠날 때부터 숨은 뒤 0.9초까지 이어 그린 B 를 겨누어 연사
    let phase = "show";
    let since = 0;
    B.control = (b) => {
      if (dead(b)) return (phase = "show"), (since = b.ticks), (b.keys = {});
      const o = sideOff(b);
      if (phase === "show" && b.ticks - since >= 60) (phase = "go"), (since = b.ticks);
      // 숨기는 모퉁이를 넘은 때 센다 (되돌림이 있으면 A 가 숨는 자리에 닿기 전에 쓰러뜨리기도 한다. 처음에는 숨는 자리에 닿을 때 세어
      // 고친 판에서 600초 안에 모이지 않았다, 2026-11-14)
      if (phase === "go" && o >= EDGE && !b.counted) (b.counted = true), (b.edgeAt = b.ticks), p.hides++;
      if (phase === "go" && o >= HIDE) (phase = "hide"), (since = b.ticks);
      if (phase === "show") b.counted = false;
      if (phase === "hide" && b.ticks - since >= 72) (phase = "back"), (since = b.ticks);
      if (phase === "back" && o <= 0) (phase = "show"), (since = b.ticks);
      if (phase === "go") steer(b, HIDE + 0.1);
      else if (phase === "back") steer(b, -0.1);
      else b.keys = {};
      // A 는 B 가 모퉁이를 넘고 16틱 뒤부터 숨은 뒤 0.9초까지 쏜다 (B 의 판으로 센 틱). 처음에는 떠날 때부터, 다음에는 1m 를 넘은 때부터
      // 쏘았더니 되돌림이 있는 판에서 B 가 모퉁이 뒤 깊이 들기 전에 세 발에 쓰러져, 한도를 끝없게 둔 판에서도 맞은 B 의 숨은 틱이 10 ~ 13
      // 에 그쳐 검사가 잡지 못했다 (2026-11-14, docs/하네스.md 53장)
      p.firing = b.counted && b.ticks - b.edgeAt >= 16 && (phase === "go" || (phase === "hide" && b.ticks - since < 54));
    };
    A.tag = `hide${rtt}`;
    A.control = (a, s) => {
      a.fire = false;
      if (dead(a) || !aimAtDrawn(a, s, B.welcome.id)) return;
      a.fire = !!p.firing;
    };
  }
  if (!(await until(() => hideRooms.every((p) => p.hides >= GOLD.hides + 1), 600_000))) throw new Error(`숨기 모으기 (600초 안에 안 됨: ${hideRooms.map((p) => `${p.rtt}ms ${p.hides}번`).join(", ")})`);
  for (const { A } of hideRooms) A.control = (a) => (a.fire = false);
  await wait(2500); // 서버 기록의 1초 줄이 lag 를 적을 때까지
  close(players);
  await wait(300);
  if (server.exitCode == null) server.kill("SIGTERM");
  await until(() => server.exitCode != null, 5000);

  // ---------------------------------------------------- 셈
  const tap = readTap();
  const byKey = new Map(tap.map((r) => [`${r.id}:${r.seq}`, r]));
  record.tapLines = tap.length;
  const shotsOf = (list) =>
    list.flatMap(({ A, B }) =>
      [...A.shots.values()]
        .filter((x) => x.ev.type === "shot")
        .map((x) => ({ ...x, a: A.welcome.id, b: B.welcome.id, server: A.judged.get(x.seq) ?? null, tap: byKey.get(`${A.welcome.id}:${x.seq}`) ?? null, downB: downAt(A, B.welcome.id, A.judgedRt.get(x.seq)) })),
    );
  if (!BAD) {
  // 판정이 온 snap 의 방 시각에 서버에서 B 가 이미 쓰러져 있던 발 (B 의 판은 쓰러짐을 왕복만큼 늦게 알아 그동안 A 가 쏜다): 되돌림과 상관없이
  // 이미 쓰러진 사람은 맞지 않으므로 견줌에서 빼고 따로 센다 (2026-11-14, 고치기 전 판의 서 있는 B 에서 562발 가운데 101발이 이것으로 갈렸다)
  const all = { mv: shotsOf(moving).filter((x) => x.server), st: shotsOf(standing).filter((x) => x.server) };
  const mv = all.mv.filter((x) => !x.downB);
  const st = all.st.filter((x) => !x.downB);
  record.downShots = { moving: all.mv.length - mv.length, standing: all.st.length - st.length, movingDiff: all.mv.filter((x) => x.downB && (x.mine?.id ?? 0) !== (x.server[1] || 0)).length, standingDiff: all.st.filter((x) => x.downB && (x.mine?.id ?? 0) !== (x.server[1] || 0)).length };
  const diff = (list) => list.filter((x) => (x.mine?.id ?? 0) !== (x.server[1] || 0)).length;
  const servHits = (list) => list.filter((x) => x.server[1]).length;
  const mvDiff = diff(mv);
  const pct = mv.length ? (100 * mvDiff) / mv.length : NaN;
  record.moving = { shots: mv.length, diff: mvDiff, serverHits: servHits(mv), heldJudged: moving.reduce((n, { A }) => n + A.heldJudged, 0) };
  row(`좌우로 뛰는 B, 왕복 150ms 흔들림 30ms: 먼저 그린 맞음과 서버 판정이 다른 발 (${mv.length}발, 이미 쓰러진 B 를 쏜 ${record.downShots.moving}발은 따로)`, `${mvDiff}발 ${pct.toFixed(2)}% (서버 맞힘 ${servHits(mv)}, 들고 간 틱의 판정 ${record.moving.heldJudged}, 쓰러진 B 를 쏜 발 가운데 다름 ${record.downShots.movingDiff})`, `${GOLD.moveDiffPct}% 이하, ${GOLD.moveShots}발 넘게`, mv.length > GOLD.moveShots && pct <= GOLD.moveDiffPct);
  const stDiff = diff(st);
  record.standing = { shots: st.length, diff: stDiff, serverHits: servHits(st) };
  row(`서 있는 B, 왕복 150ms 흔들림 30ms: 먼저 그린 맞음과 서버 판정이 다른 발 (${st.length}발, 3-7 의 0번 줄을 150ms 로, 이미 쓰러진 B 를 쏜 ${record.downShots.standing}발은 따로)`, `${stDiff}발 (서버 맞힘 ${servHits(st)}, 쓰러진 B 를 쏜 발 가운데 다름 ${record.downShots.standingDiff})`, "0발", st.length > 100 && stDiff === 0);

  // 엄한 셈 (기획서 5-7, 재기 전에 정함): 쏜 사람 화면이 그 발을 만든 때 B 의 쓰러짐을 이미 받았고 그 뒤 다시 태어남을 받지 않은 발 가운데
  // 화면이 B 를 맞혔다고 그린 것. 결과를 본 뒤 뺀 셈('판정이 온 snap 의 방 시각에 서버에서 쓰러져 있던 발') 과 달리 화면이 알았던 것만으로 센다
  {
    const knew = (list) => shotsOf(list).filter((x) => x.knew?.includes(x.b));
    const kMv = knew(moving);
    const kSt = knew(standing);
    const drew = (l) => l.filter((x) => (x.mine?.id ?? 0) === x.b).length;
    record.knewDown = { moving: kMv.length, standing: kSt.length, movingDrew: drew(kMv), standingDrew: drew(kSt), servHit: [...kMv, ...kSt].filter((x) => x.server?.[1] === x.b).length };
    const n = drew(kMv) + drew(kSt);
    row(`(5-7) 쏜 사람 화면이 B 의 쓰러짐을 이미 받은 뒤에 쏜 발 가운데 화면이 맞힘을 그린 것 (뛰는 B ${kMv.length}발, 서 있는 B ${kSt.length}발)`, `${n}발 (뛰는 ${drew(kMv)}, 서 있는 ${drew(kSt)}, 그 발 가운데 서버가 B 를 맞힘 ${record.knewDown.servHit})`, "0발", n === 0);
  }

  // 1cm: 서버가 되돌린 B 자리와 A 가 그 발에 그린 B 자리
  const pos = [...mv, ...st].map((x) => {
    const then = x.tap?.kind === "rewind" ? x.tap.then?.[x.b] : null;
    const d = x.drawn[x.b];
    return { kind: x.tap?.kind ?? "기록 없음", run: x.tag === "moving", d: then && d ? Math.hypot(then[0] - d[0], then[1] - d[1], then[2] - d[2]) : null, back: x.tap?.back ?? null };
  });
  const measured = pos.filter((p) => p.d != null);
  const kinds = Object.entries(pos.reduce((m, p) => ((m[p.kind] = (m[p.kind] ?? 0) + 1), m), {})).map(([k, n]) => `${k} ${n}`).join(", ");
  const maxD = measured.reduce((a, p) => Math.max(a, p.d), 0);
  const backs = pos.filter((p) => p.back != null).map((p) => p.back);
  record.pos = { shots: pos.length, measured: measured.length, max: maxD, kinds, backP50: q(backs, 0.5), backMax: backs.reduce((a, v) => Math.max(a, v), 0) };
  row(`되돌린 B 자리와 A 가 그 발에 그린 B 자리 (서 있는 B ${st.length}, 뛰는 B ${mv.length}, 판정 기록: ${kinds})`, measured.length ? `가장 큰 ${(maxD * 100).toFixed(3)}cm (잰 발 ${measured.length}, 되돌린 틱 가운데 ${f3(q(backs, 0.5))} 가장 큰 ${f3(record.pos.backMax)})` : "못 잼 (서버가 되돌린 자리를 적지 않았다)", `1cm 이하, ${GOLD.posShots}발 넘게 모두`, measured.length === pos.length && pos.length > GOLD.posShots && maxD <= GOLD.posM);
  }

  // 숨은 상대
  for (const p of hideRooms) {
    const recs = tap.filter((r) => r.id === p.A.welcome.id && r.type === "shot");
    const bid = p.B.welcome.id;
    const hitsB = recs.filter((r) => r.hit && r.hit[0] === bid);
    const late = hitsB.filter((r) => (r.hidden?.[bid] ?? 0) > LIMIT + 1);
    const maxHidden = hitsB.reduce((a, r) => Math.max(a, r.hidden?.[bid] ?? 0), 0);
    const over = recs.filter((r) => r.kind === "over").length;
    record[`hide${p.rtt}`] = { hides: p.hides, shots: recs.length, hitsB: hitsB.length, late: late.length, maxHidden, over, backs: [q(recs.map((r) => r.back), 0.5), recs.reduce((a, r) => Math.max(a, r.back), 0)] };
    row(`숨은 상대, 왕복 ${p.rtt}ms 흔들림 30ms: 숨은 지 한도 + 1 (${LIMIT + 1}틱) 넘은 B 가 맞은 발 (숨기 ${p.hides}번)`, recs.length ? `${late.length}발 (쏜 발 ${recs.length}, B 맞힘 ${hitsB.length}, 맞은 B 의 가장 긴 숨은 틱 ${maxHidden}, 한도 넘음 ${over}, 되돌린 틱 가운데 ${f3(record[`hide${p.rtt}`].backs[0])} 가장 큰 ${f3(record[`hide${p.rtt}`].backs[1])})` : "못 잼 (서버가 판정을 적지 않았다)", `0발, 숨기 ${GOLD.hides}번 넘게`, recs.length > 0 && p.hides > GOLD.hides && late.length === GOLD.hiddenHits);
  }

  // 한도: 넘은 발은 지금 자리로 판정한 것과 같다, 서버 기록의 lag 줄
  const far = hideRooms.filter((p) => p.rtt > 150);
  const overRecs = tap.filter((r) => r.kind === "over" && far.some((p) => p.A.welcome.id === r.id));
  const overDiff = overRecs.filter((r) => !sameHit(judgeRec(r, r.now), r.hit)).length;
  const lagLines = existsSync(STATS)
    ? readFileSync(STATS, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((l) => l.t === "lag" && far.some((p) => p.room === l.room))
    : [];
  const overAll = tap.filter((r) => r.kind === "over" && far.some((p) => p.A.welcome.id === r.id)).length;
  record.over = { n: overRecs.length, diff: overDiff, lagLines: lagLines.length };
  row(`한도를 넘은 발 (왕복 300, 500ms): 하네스가 지금 자리로 셈한 판정과 서버 판정이 다른 발, 서버 기록의 lag 줄`, overRecs.length ? `${overDiff}발 (넘은 발 ${overRecs.length}, lag 줄 ${lagLines.length})` : "못 잼 (한도를 넘었다고 적은 발이 없다)", `0발, 넘은 발 ${GOLD.overMin} 넘게, lag 줄 = 넘은 발`, overRecs.length > GOLD.overMin && overDiff === GOLD.overDiff && lagLines.length === overAll);
} catch (e) {
  row("가짜 플레이어 판", `멈춤: ${e.message}`, "끝까지", false);
  console.error(e);
} finally {
  clearInterval(pump);
  for (const b of players) b.close();
  for (const r of relays) await r.close().catch(() => {});
  if (server.exitCode == null) server.kill("SIGTERM");
}

// ------------------------------------------------------------ 4) 성능, 5) 봇 (이 Node 안, 가상 시계)

if (!BAD) {
  try {
    const recs = [];
    await installLagTap((r) => recs.push(r), { root: SRC });
    const R = await imp("server/src/lobby.js");
    const ROOM = await imp("server/src/room.js");
    const BOTS = has("server/src/bots.js") ? await imp("server/src/bots.js") : null;

    // 4) 성능: 열 자리가 연사하며 좌우로 뛴다
    log("4) 성능: 열 자리가 연사하는 방 20,000틱");
    {
      const lobby = R.createLobby({ plan: PLAN, map: "byeotgol", seed: 5 });
      const room = ROOM.createRoom({ name: "perf", plan: PLAN, map: "byeotgol", seed: 5, boxes: lobby.boxes });
      room.noTap = true;
      lobby.rooms.set(room.name, room);
      const spots = PLAN.spawns.slice(0, 10);
      const seats = spots.map((sp, k) => ROOM.addSeat(room, { id: k + 1, token: `p${k}`, name: `p${k}`, team: k % 2 ? "tiger" : "wolf", conn: { send() {}, kick() {} }, spawn: sp.id }));
      room.lagTimes = true;
      const per = [];
      const whole = [];
      let rng = 12345;
      const rand = () => ((rng = (rng * 1103515245 + 12345) >>> 0) / 2 ** 32);
      for (let t = 0; t < GOLD.perfTicks; t++) {
        for (const s of seats) {
          const p = s.game.player;
          // 겨눌 상대: 2초마다 바꾼다 (나는 건너뛴다)
          const k = (s.id + (t >> 7)) % seats.length;
          const tgt = (seats[k] === s ? seats[(k + 1) % seats.length] : seats[k]).game.player;
          const yaw = Math.atan2(-(tgt.x - p.x), tgt.y - p.y);
          const vt = room.tick - 3 - Math.floor(rand() * 16);
          ROOM.pushInput(s, t, protocol.wireInput({ ...NEUTRAL, fire: true, reload: s.game.weapon.ammo === 0, left: (t >> 5) % 2 === 0, right: (t >> 5) % 2 === 1, yaw, pitch: 0 }), vt);
        }
        room.lagMs = 0;
        const t0 = performance.now();
        R.stepLobby(lobby);
        whole.push(performance.now() - t0);
        per.push(room.lagMs);
      }
      const shots = seats.reduce((n, s) => n + s.game.stats.shots, 0);
      const measured = has("shared/net/lagcomp.js") && per.some((v) => v > 0);
      record.perf = { ticks: per.length, lagP99: q(per, 0.99), lagP50: q(per, 0.5), lagMax: per.reduce((a, v) => Math.max(a, v), 0), tickP99: q(whole, 0.99), tickP50: q(whole, 0.5), shots };
      row(`성능: 열 자리가 연사하는 방 ${GOLD.perfTicks}틱 (쏜 발 ${shots}), 되돌림에 쓴 시간 한 틱 합의 99번째 백분위`, measured ? `${f3(record.perf.lagP99)}ms (가운데 ${f3(record.perf.lagP50)}, 가장 큰 ${f3(record.perf.lagMax)}. 한 틱 전체 99번째 ${f3(record.perf.tickP99)}ms, 참고)` : `못 잼 (되돌림이 없다. 한 틱 전체 99번째 ${f3(record.perf.tickP99)}ms)`, `${GOLD.perfMs}ms 이하`, measured && record.perf.lagP99 <= GOLD.perfMs);
    }

    // 5) 봇: 사람과 같은 길로 되돌려지는가
    log("5) 봇 열 폭탄전 방에서 봇의 공격");
    if (!BOTS) row("봇의 공격", "못 잼 (server/src/bots.js 없음)", "", false);
    else {
      recs.length = 0;
      const lobby = R.createLobby({ plan: PLAN, map: "byeotgol", seed: 9700 });
      const room = ROOM.createRoom({ name: "bots", plan: PLAN, map: "byeotgol", seed: 9700, boxes: lobby.boxes, mode: "bomb" });
      lobby.rooms.set(room.name, room);
      for (let k = 0; k < 10; k++) BOTS.addBot(room, { id: lobby.nextId++, team: k % 2 ? "tiger" : "wolf" });
      // 봇 둘의 conn 이 받은 snap 으로 방 시각마다 모두의 자리를 하네스가 따로 모은다 (화면이 받는 것과 같은 값)
      const seen = new Map(); // rt → Map(id → 받은 배열)
      const [o1, o2] = [...room.seats.values()];
      for (const o of [o1, o2])
        o.conn.send = (m) => {
          if (m.t !== "snap") return;
          const mp = seen.get(m.rt) ?? seen.set(m.rt, new Map()).get(m.rt);
          for (const a of m.others) mp.set(a[0], a);
        };
      for (let t = 0; t < 12000; t++) R.stepLobby(lobby);
      // 하네스의 잇기 (interp.js 를 부르지 않는다): vt 둘레의 두 snap, 다시 태어나거나 쓰러짐이 바뀌었으면 잇지 않는다
      const rts = [...seen.keys()].sort((a, b) => a - b);
      const lerpA = (a, b, w) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * w;
      const mine = (vt, id) => {
        let i = rts.findIndex((r) => r > vt);
        if (i <= 0) return null;
        const A = seen.get(rts[i - 1]).get(id);
        const B = seen.get(rts[i]).get(id);
        if (!B) return null;
        const w = (vt - rts[i - 1]) / (rts[i] - rts[i - 1]);
        if (!A || A[10] !== B[10] || (A[8] & 1) !== (B[8] & 1)) return (w < 0.5 && A ? A : B)[8] & 1 ? "dead" : [...(w < 0.5 && A ? A : B).slice(2, 6), (w < 0.5 && A ? A : B)[7]];
        if (B[8] & 1) return "dead";
        const l = (k) => A[k] + (B[k] - A[k]) * w;
        return [l(2), l(3), l(4), lerpA(A[5], B[5], w), l(7)];
      };
      const botRecs = recs.filter((r) => room.seats.get(r.id)?.bot);
      const kinds = botRecs.reduce((m, r) => ((m[r.kind] = (m[r.kind] ?? 0) + 1), m), {});
      let posBad = 0;
      let posMax = 0;
      let judgeBad = 0;
      let shots = 0;
      for (const r of botRecs) {
        if (r.kind !== "rewind") continue;
        const pos = {};
        for (const [id, p] of Object.entries(r.then)) {
          const m = mine(r.vt, Number(id));
          if (!m || m === "dead") {
            posBad++;
            continue;
          }
          const d = Math.hypot(m[0] - p[0], m[1] - p[1], m[2] - p[2]);
          posMax = Math.max(posMax, d);
          if (d > 1e-6) posBad++;
          pos[id] = m;
        }
        if (r.type === "shot") {
          shots++;
          if (!sameHit(judgeRec(r, pos), r.hit)) judgeBad++;
        }
      }
      const backs = botRecs.map((r) => r.back);
      record.bots = { attacks: botRecs.length, kinds, posBad, posMax, shots, judgeBad, backP50: q(backs, 0.5), backMax: backs.reduce((a, v) => Math.max(a, v), 0) };
      const kindText = Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(", ") || "기록 없음";
      row(`봇의 공격 (봇 열 12,000틱): 되돌림의 종류, 하네스가 snap 으로 따로 이은 자리와 서버가 되돌린 자리가 1μm 넘게 다른 것, 쏘기 판정이 다른 것`, botRecs.length ? `${kindText}, 자리 다름 ${posBad} (가장 큰 ${posMax.toExponential(1)}m), 판정 다름 ${judgeBad} / ${shots}발, 되돌린 틱 가운데 ${f3(record.bots.backP50)} 가장 큰 ${f3(record.bots.backMax)}` : "못 잼 (서버가 판정을 적지 않았다)", "모두 rewind, 다름 0", botRecs.length > 100 && (kinds.rewind ?? 0) === botRecs.length && posBad === 0 && judgeBad === 0);
    }
  } catch (e) {
    row("이 Node 안의 판", `멈춤: ${e.message}`, "끝까지", false);
    console.error(e);
  }
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
if (BAD) {
  // 일부러 틀린 판은 숨은 줄이 떨어져야 잡은 것이다
  const caught = rows.some((r) => /숨은 상대, 왕복 500/.test(r.name) && !r.ok && !/못 잼|멈춤/.test(r.value));
  console.log(caught ? "일부러 틀린 판: 왕복 500ms 의 숨은 줄이 떨어졌다 (검사가 잡는다)" : "일부러 틀린 판인데 숨은 줄이 떨어지지 않았다 (검사가 잡지 못한다)");
  exitWith(caught ? 0 : 1, "검사가 잡지 못한다", "검사가 잡는다");
} else exitWith(rows.every((r) => r.ok) ? 0 : 1);
