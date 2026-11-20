// 같은 입력 같은 상태 (기획서 3-1, docs/하네스.md 49.1): 클라이언트가 도는 sim 과 서버가 도는 sim 이 같은 입력 열을 받으면
// 틱마다 같은 상태와 같은 일을 내는가. 서버가 판정하고 클라이언트가 먼저 움직여 보이는 구조는 이것이 맞아야 선다.
//
//  - 구조: 클라이언트(client/src/main.js)와 서버(server/src/room.js)가 부르는 game.js 를 import 경로대로 풀어,
//    둘 다 shared/sim/game.js 인지, client/src/sim/ 이 남아 있지 않은지 본다.
//  - 가상 시계: 서버 방을 이 Node 안에서 띄우고 틱을 이 스크립트가 넘긴다. 가짜 플레이어(netscript.mjs)가 사람처럼 넣은 키와
//    마우스를 클라이언트의 입력 모듈이 틱마다 낸 입력으로 바꿔, 전선 모양(JSON 글자)으로 서버 방에 넣는다. 클라이언트 틱이 가끔
//    빠지고(DROP) 닿는 데 0 ~ 3틱 걸려(DELAY) 서버가 지난 입력을 들고 가는 틱이 생긴다. 클라이언트는 서버가 알려 준 차례대로
//    클라이언트 모양의 입력을 클라이언트의 sim 에 다시 넣고 틱마다 지문을 견준다. 어긋나면 상태의 어느 칸이 다른지 적는다.
//  - 실제 웹소켓: server/src/main.js 를 실제 프로세스로 띄우고 Node 의 웹소켓으로 붙어 실제 시계로 입력을 보낸다.
//  - 덮은 일: 같음이 공짜가 아니도록, 서버가 정한 일(쏨, 맞힘, 맞음, 쓰러짐, 부활, 터짐 …)을 세어 금과 견준다.
// 금은 기획서 3-1 의 '됐다' 에 있다. 못 재는 줄(그 판에 서버나 shared 가 없다)은 '못 잼' 으로 떨어뜨린다.
//
//   cd harness && npm run simsync                     # 구조, 가상 시계, 실제 웹소켓
//   cd harness && npm run simsync -- --part virtual   # structure, virtual, live 가운데 하나

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterTickInput, createInputState, takeTickInput } from "../client/src/input.js";
import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
// 같은 프로세스 안의 로비도 들어갈 때 보낸 시작 자리를 받게 (하네스의 시험 자리 길)
import "./testseat.mjs";
import { createPlayerScript } from "./netscript.mjs";

const ARGS = process.argv.slice(2);
const PART = ARGS.includes("--part") ? ARGS[ARGS.indexOf("--part") + 1] : "all";
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));

// 동쪽 큰길의 되쏘는 과녁(target_04, 74, 17) 앞 6m 로 걸어가 그쪽을 보고 논다
const SPAWN = "attack_5";
const SPOT = [74, 11];
const LOOK = [74, 17, 1.3];

// 기획서 3-1 의 금
const SEEDS = [1, 2, 3, 4, 5, 6];
const TICKS = 4800; // 한 판 80초 (2026-11-20 3600 에서: 쉬고 따라잡기 (기획서 5-9 (나) 둘째 판) 뒤 빠진 틱에 서버가 쉬어, 대본이 보는 확인된 판이 늦어 자리에 늦게 닿고 덮은 일이 줄었다. 처음 값 3600틱 점프 누름 24 (옛 길 32), 금 30 그대로)
const LIVE_TICKS = 600; // 실제 웹소켓 10초
const DROP = 0.08; // 클라이언트 틱이 빠지는 몫 (브라우저 시계가 밀려 버린 틱)
const DELAY = 3; // 입력이 서버에 닿는 데 0 ~ 이만큼 틱 (차례는 지킨다)
const GOLD = {
  mismatch: 0,
  heldShare: 0.05,
  rateTol: 0.02,
  cover: { shot: 300, targetHit: 20, playerHurt: 5, playerDown: 2, playerRespawn: 2, frag: 3, flash: 3, smoke: 3, draw: 30, jump: 30, crouch: 30 },
};
const COVER_NAME = { shot: "쏜 발", targetHit: "과녁 맞힘", playerHurt: "플레이어가 맞음", playerDown: "쓰러짐", playerRespawn: "부활", frag: "폭발 수류탄 터짐", flash: "섬광탄 터짐", smoke: "연막탄 터짐", draw: "무기 바꿈", jump: "점프 누름", crouch: "앉기 누름" };

const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const cantMeasure = (name, gold, why) => row(name, `못 잼 (${why})`, gold, false);

// ------------------------------------------------------------ 구조: 누가 어느 game.js 를 부르나

// file 이 name 을 불러오는 import 의 경로를 file 자리에서 풀어 돌려준다 (없으면 null)
function importOf(file, name) {
  if (!existsSync(file)) return null;
  const src = readFileSync(file, "utf8");
  for (const [, names, spec] of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    if (names.split(",").some((n) => n.trim() === name)) return resolve(dirname(file), spec);
  }
  return null;
}

const SHARED_GAME = join(ROOT, "shared", "sim", "game.js");
const CLIENT_MAIN = join(ROOT, "client", "src", "main.js");
const SERVER_ROOM = join(ROOT, "server", "src", "room.js");
const SERVER_MAIN = join(ROOT, "server", "src", "main.js");
const SERVER_LOBBY = join(ROOT, "server", "src", "lobby.js");
const rel = (p) => (p ? relative(ROOT, p) : "없음");

const clientGame = importOf(CLIENT_MAIN, "stepGame");
const serverGame = importOf(SERVER_ROOM, "stepGame");

if (PART === "all" || PART === "structure") {
  const left = existsSync(join(ROOT, "client", "src", "sim"));
  row("클라이언트의 sim 이 shared 에", `${rel(clientGame)}${left ? ", client/src/sim/ 남음" : ""}`, "shared/sim/game.js, client/src/sim/ 없음", clientGame === SHARED_GAME && !left);
  row("서버의 sim 이 같은 파일", rel(serverGame), "shared/sim/game.js", serverGame === SHARED_GAME && existsSync(SHARED_GAME));
  // 엔진마다 끝자리가 다를 수 있는 수학 함수 (ECMAScript 가 근삿값으로 둔 것). 이 판은 두 쪽이 같은 Node 라 sim 을 돌려서는
  // 못 잡는다 (기획서 3-11, docs/하네스.md 49.11). shared/ 와 server/src/ 는 shared/sim/dmath.js 를 써야 한다
  const ENGINE_MATH = /\bMath\.(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|exp|expm1|log|log1p|log2|log10|pow|hypot|cbrt)\b|\*\*/;
  const found = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name) && e.name !== "dmath.js") {
        const code = readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
        code.split("\n").forEach((l, i) => ENGINE_MATH.test(l) && found.push(`${rel(p)}:${i + 1}`));
      }
    }
  };
  walk(join(ROOT, "shared"));
  walk(join(ROOT, "server", "src"));
  row("shared/ 와 server/src/ 의 엔진마다 다를 수 있는 수학 함수 (dmath.js 밖)", found.length ? `${found.length}곳 (${found.slice(0, 3).join(", ")})` : "0곳", "0곳", found.length === 0);
}

// ------------------------------------------------------------ 모듈 불러오기 (없으면 못 잼)

async function load(path) {
  if (!path || !existsSync(path)) throw new Error(`${rel(path)} 이 없다`);
  return import(pathToFileURL(path).href);
}

async function loadAll() {
  const sim = await load(clientGame); // 클라이언트가 부르는 sim
  const room = await load(SERVER_LOBBY); // 서버의 받는 곳 (방들과 연결은 로비가 맡는다, 3-4)
  const protocol = await load(join(ROOT, "shared", "net", "protocol.js"));
  const digest = await load(join(ROOT, "shared", "sim", "digest.js"));
  return { sim, room, protocol, digest };
}

// ------------------------------------------------------------ 클라이언트 쪽

// 사람처럼 키와 마우스를 넣고 틱마다 입력을 내는 클라이언트. 보는 것은 서버가 알려 준 차례대로 다시 돌린 상태(view)다.
// 서버에서 들고 간 틱이 생기면 클라이언트가 혼자 돌린 sim 은 서버와 벌어진다. 서버 쪽으로 맞추는 것은 기획서 3-6.
function createClient({ welcome, seed, yaw }) {
  const state = createInputState(yaw);
  const script = createPlayerScript({ plan: PLAN, seed: 0x5100 + seed, spot: SPOT, look: LOOK });
  const inputs = [];
  return {
    inputs,
    state,
    // 다음 입력 하나 (클라이언트 모양: takeTickInput 이 낸 그대로)
    next(view) {
      script.beforeTick(state, view);
      const input = takeTickInput(state);
      inputs.push(input);
      return { seq: inputs.length - 1, input };
    },
  };
}

// 서버가 알려 준 차례(틱마다 쓴 입력 번호, 없으면 들고 감)대로 클라이언트 쪽 sim 을 다시 돌려 견준다
function createReplay({ sim, protocol, digest, welcome, client }) {
  const { inputs } = client;
  const game = sim.createGame(PLAN, welcome.seed, welcome.spawn);
  let last = protocol.neutralInput(game.player.yaw);
  const count = Object.fromEntries(Object.keys(GOLD.cover).map((k) => [k, 0]));
  const res = { ticks: 0, snaps: 0, held: 0, mismatch: 0, first: null, count };
  let prev = null;
  let lastDigest = null; // 쉰 틱만 든 snap 이면 앞 지문 그대로
  return {
    game,
    res,
    // msg: 서버의 snap { applied, tick, digest } (두 틱마다, 3-6). 그 틱들을 차례대로 돌린 뒤 마지막 지문이 같은지 돌려준다.
    // 지문은 그때까지의 모든 상태를 담으므로 두 틱마다 견주어도 앞 틱의 어긋남이 빠지지 않는다
    step(msg) {
      let mine = lastDigest;
      // 쉰 틱 (rest) 은 돌리지 않고, 두 번 쓴 틱 (extra) 은 그 틱에 둘째를 이어 돌린다 (기획서 5-9 (나) 둘째 판, shared/net/predict.js 와 같은 셈)
      const rest = new Set(msg.rest ?? []);
      const extra = new Map(msg.extra ?? []);
      (msg.applied ?? []).forEach((seq, k) => {
        if (rest.has(k)) return void ((res.ticks += 1), (res.rest = (res.rest ?? 0) + 1)); // 쉰 틱도 확인한 방 틱으로 센다
        mine = this.one(seq);
        if (extra.has(k)) (mine = this.one(extra.get(k))), (res.ticks -= 1), (res.extra = (res.extra ?? 0) + 1); // 둘째는 같은 방 틱
      });
      lastDigest = mine;
      if (!(msg.applied ?? []).length) return true;
      res.snaps += 1;
      const same = msg.tick === game.tick && msg.digest === mine;
      if (!same) {
        res.mismatch += (msg.applied ?? []).length;
        res.first ??= { tick: game.tick, serverTick: msg.tick };
      }
      return same;
    },
    one(seq) {
      let input;
      if (seq == null) {
        input = protocol.heldInput(last);
        last = input;
        res.held += 1;
      } else {
        input = inputs[seq];
        last = protocol.wireInput(input);
      }
      const events = sim.stepGame(game, input);
      afterTickInput(client.state, events, game.player); // 다시 태어나면 마우스 시점도 시작 자리 방향으로
      res.ticks += 1;
      for (const ev of events) {
        if (ev.type === "shot") count.shot += 1;
        if (ev.type === "hit") count.targetHit += 1;
        if (ev.type === "playerHit") count.playerHurt += 1;
        if (ev.type === "playerDown") count.playerDown += 1;
        if (ev.type === "playerRespawn") count.playerRespawn += 1;
        if (ev.type === "burst" && count[ev.weapon] != null) count[ev.weapon] += 1;
        if (ev.type === "draw") count.draw += 1;
      }
      if (input.jump && !prev?.jump) count.jump += 1;
      if (input.crouch && !prev?.crouch) count.crouch += 1;
      prev = input;
      return digest.tickDigest(game, events);
    },
  };
}

// 두 상태에서 다른 칸 이름 (어긋났을 때 무엇이 다른지)
function diffKeys(digest, a, b) {
  const sa = digest.stateOf(a);
  const sb = digest.stateOf(b);
  return [...new Set([...Object.keys(sa), ...Object.keys(sb)])].filter((k) => JSON.stringify(sa[k]) !== JSON.stringify(sb[k]));
}

// ------------------------------------------------------------ 가상 시계

function mulberry(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runVirtual(mods, seed) {
  const { room: R, protocol } = mods;
  const room = R.createLobby({ plan: PLAN, map: "byeotgol", seed: 1000 + seed });
  const inbox = [];
  // 전선과 같게: 서버가 보내는 것은 JSON 글자를 거쳐 받는다
  const conn = R.connect(room, (msg) => inbox.push(JSON.parse(JSON.stringify(msg))));
  R.receive(room, conn, JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name: "simsync", create: true, targets: true, spawn: SPAWN }));
  const welcome = inbox.find((m) => m.t === "welcome");
  if (!welcome) throw new Error("서버가 welcome 을 보내지 않았다");
  const yaw = mods.sim.createGame(PLAN, welcome.seed, welcome.spawn).player.yaw;
  const client = createClient({ welcome, seed, yaw });
  const replay = createReplay({ ...mods, welcome, client });
  const rand = mulberry(0xde1a + seed);
  const wire = [];
  let lastAt = 0;
  let diff = null;
  for (let t = 0; t < TICKS; t++) {
    if (rand() >= DROP) {
      const { seq, input } = client.next(replay.game);
      lastAt = Math.max(lastAt, t + Math.floor(rand() * (DELAY + 1)));
      wire.push({ at: lastAt, text: JSON.stringify({ t: "input", seq, input: protocol.wireInput(input) }) });
    }
    while (wire.length && wire[0].at <= t) R.receive(room, conn, wire.shift().text);
    R.stepLobby(room);
    for (const msg of inbox.splice(0)) {
      if (msg.t !== "snap") continue;
      const same = replay.step(msg);
      if (!same && !diff) diff = diffKeys(mods.digest, replay.game, conn.seat.game);
    }
  }
  return { ...replay.res, diff };
}

// ------------------------------------------------------------ 실제 웹소켓과 실제 시계

async function runLive(mods) {
  const { protocol } = mods;
  if (!existsSync(SERVER_MAIN)) throw new Error(`${rel(SERVER_MAIN)} 이 없다`);
  const proc = spawn(process.execPath, [...TEST_SEAT, SERVER_MAIN], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
  const kill = () => proc.exitCode == null && proc.kill("SIGTERM");
  onShutdown(kill);
  try {
    const port = await new Promise((res, rej) => {
      let buf = "";
      const timer = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
      proc.stdout.on("data", (d) => {
        buf += d;
        const m = buf.match(/"listening":(\d+)/);
        if (m) {
          clearTimeout(timer);
          res(Number(m[1]));
        }
      });
      proc.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
    });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs = [];
    let wake = () => {};
    let replay = null;
    const early = [];
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      msgs.push({ at: performance.now(), msg });
      // 받는 대로 다시 돌린다 (클라이언트가 보는 상태). welcome 을 읽기 전에 온 틱은 모아 두었다가
      if (msg.t === "snap") (replay ? replay.step(msg) : early.push(msg));
      wake();
    };
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error("웹소켓에 붙지 못했다")))));
    ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name: "simsync", create: true, targets: true, spawn: SPAWN }));
    const until = (pred, ms, why) =>
      new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(why)), ms);
        wake = () => pred() && (clearTimeout(timer), res());
        wake();
      });
    await until(() => msgs.some((m) => m.msg.t === "welcome"), 5000, "welcome 이 5초 안에 오지 않았다");
    const welcome = msgs.find((m) => m.msg.t === "welcome").msg;
    const client = createClient({ welcome, seed: 99, yaw: mods.sim.createGame(PLAN, welcome.seed, welcome.spawn).player.yaw });
    replay = createReplay({ ...mods, welcome, client });
    for (const msg of early.splice(0)) replay.step(msg);
    // 클라이언트 시계: 흐른 실제 시간만큼 입력을 낸다 (브라우저의 advanceClock 과 같은 셈)
    const t0 = performance.now();
    await new Promise((res) => {
      const pump = () => {
        const due = Math.min(LIVE_TICKS, Math.floor(((performance.now() - t0) / 1000) * welcome.tickRate));
        while (client.inputs.length < due) {
          const { seq, input } = client.next(replay.game);
          ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input) }));
        }
        if (client.inputs.length >= LIVE_TICKS) res();
        else setTimeout(pump, 2);
      };
      pump();
    });
    await until(() => msgs.some((m) => m.msg.t === "snap" && (m.msg.applied ?? []).includes(LIVE_TICKS - 1)), 10_000, "마지막 입력을 쓴 snap 이 10초 안에 오지 않았다");
    ws.close();
    // 서버 틱 빠르기: 첫 snap 뒤로 받은 snap 들에 든 틱 수 / 그 사이 시간
    const snaps = msgs.filter((m) => m.msg.t === "snap");
    const span = (snaps.at(-1).at - snaps[0].at) / 1000;
    const ticks = snaps.slice(1).reduce((n, m) => n + (m.msg.applied ?? []).length, 0);
    return { ...replay.res, rate: ticks / span, tickRate: welcome.tickRate };
  } finally {
    kill();
  }
}

// ------------------------------------------------------------ 돌리기

const out = makeOutDir("simsync");
const record = { part: PART, seeds: SEEDS, ticks: TICKS, liveTicks: LIVE_TICKS, drop: DROP, delay: DELAY };
let mods = null;
let whyNot = null;
if (PART !== "structure") {
  try {
    mods = await loadAll();
  } catch (e) {
    whyNot = e.message;
  }
}

if (PART === "all" || PART === "virtual") {
  const name = `가상 시계: 어긋난 틱 (시드 ${SEEDS.length}개 × ${TICKS}틱)`;
  if (!mods) {
    cantMeasure(name, GOLD.mismatch, whyNot);
    cantMeasure("가상 시계: 지난 입력을 들고 간 틱", `${GOLD.heldShare * 100}% 이상`, whyNot);
    for (const k of Object.keys(GOLD.cover)) cantMeasure(`덮은 일: ${COVER_NAME[k]}`, `${GOLD.cover[k]} 이상`, whyNot);
  } else {
    const t0 = performance.now();
    const runs = SEEDS.map((s) => ({ seed: s, ...runVirtual(mods, s) }));
    record.virtual = runs;
    const sum = (k) => runs.reduce((n, r) => n + r[k], 0);
    const bad = runs.find((r) => r.first);
    const mismatch = sum("mismatch");
    row(name, `${mismatch} / ${sum("ticks")}${bad ? ` (시드 ${bad.seed}, 처음 ${bad.first.tick}틱, 다른 칸 ${bad.diff?.join(", ") || "상태는 같고 일이 다름"})` : ""}`, GOLD.mismatch, mismatch === GOLD.mismatch && sum("ticks") === SEEDS.length * TICKS);
    // 쉬고 따라잡기 (기획서 5-9 (나) 둘째 판, 2026-11-20): 빠진 클라이언트 틱에 서버는 들고 가지 않고 쉰다. 고르지 않은 입력의 길을 덮는다는 뜻은 같다
    const held = (sum("held") + runs.reduce((n, r) => n + (r.rest ?? 0), 0)) / sum("ticks");
    row("가상 시계: 지난 입력을 들고 갔거나 쉰 틱", `${(held * 100).toFixed(1)}% (들고 감 ${sum("held")}, 쉼 ${runs.reduce((n, r) => n + (r.rest ?? 0), 0)})`, `${GOLD.heldShare * 100}% 이상`, held >= GOLD.heldShare);
    for (const k of Object.keys(GOLD.cover)) {
      const n = runs.reduce((a, r) => a + r.count[k], 0);
      row(`덮은 일: ${COVER_NAME[k]}`, n, `${GOLD.cover[k]} 이상`, n >= GOLD.cover[k]);
    }
    console.log(`가상 시계 ${((performance.now() - t0) / 1000).toFixed(1)}초`);
  }
}

if (PART === "all" || PART === "live") {
  const name = `실제 웹소켓: 어긋난 틱 (${LIVE_TICKS}틱)`;
  const rateName = "실제 웹소켓: 서버 틱 빠르기 (초당)";
  let live = null;
  try {
    if (!mods) throw new Error(whyNot);
    live = await runLive(mods);
  } catch (e) {
    cantMeasure(name, GOLD.mismatch, e.message);
    cantMeasure(rateName, `60 ± ${GOLD.rateTol * 100}%`, e.message);
  }
  if (live) {
    record.live = live;
    row(name, `${live.mismatch} / ${live.ticks}${live.first ? ` (처음 ${live.first.tick}틱)` : ""}, 들고 간 틱 ${live.held}`, GOLD.mismatch, live.mismatch === 0 && live.ticks >= LIVE_TICKS);
    row(rateName, live.rate.toFixed(2), `${live.tickRate} ± ${GOLD.rateTol * 100}%`, Math.abs(live.rate / live.tickRate - 1) <= GOLD.rateTol);
  }
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/결과.json`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
