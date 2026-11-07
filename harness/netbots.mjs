// 가짜 플레이어 여럿 (기획서 3-3, docs/하네스.md 49.2): 실제 서버 프로세스에 실제 시계로, 브라우저 없이 Node 웹소켓 클라이언트
// 여럿을 붙여 3-3 '됐다' 네 줄을 잰다.
//
//  1) 틱: 가짜 플레이어 8명이 붙어 노는 내내 서버의 틱 간격 (서버가 --stats 로 남기는 기록. 1초마다 틱 수, 간격 합, 가장 긴 간격)
//  2) 다시 붙기: 8명 가운데 한 명은 일부러 나쁜 망 중계(netbad.mjs)를 거친다. 중계에서 실제 연결을 끊고(cut), 반은 1.2초 동안 새
//     연결도 받지 않는다(refuse, 첫 재시도 0.5초가 막혀 다음 1초 재시도로 붙는다). 그 가짜 플레이어는 클라이언트가 쓰는 연결 코드
//     (shared/net/connection.js) 로 스스로 다시 붙는다. 끊은 순간부터 새 입력이 서버에서 쓰였다는 틱 보고를 받기까지의 시간, 같은
//     자리(같은 id, 끊기 전 판이 이어짐: 틱이 되돌지 않고, 끊기 직전에 받은 틱 다음이면 상태 지문도 같음)를 잰다.
//  3) 장난: 깨진 JSON, 16KB 넘는 메시지, 초당 1,000개를 보내는 연결이 끊기면 바로 다시 붙어 정한 시간 동안 계속 때린다.
//     서버가 살아 있는지, 그 연결을 서버가 끊었는지, 그동안 다른 가짜 플레이어가 끊기지 않았는지, 그 구간의 서버 틱 간격.
//  4) 들고 나기: 100명이 들어와 잠깐 놀고 연결을 끊는다 (다시 붙지 않는다). 28초 뒤에는 자리가 남아 있고(30초 비워 둠), 32초
//     뒤에는 사라졌는지, 들고 나기 전과 뒤의 서버 메모리(gc 뒤 heapUsed).
// 금은 기획서 3-3 의 '됐다'. 짧은 판(커밋 전, 1분 30초쯤)은 다시 붙기 10번, 장난 셋을 10초씩 함께. 긴 판(--long, 편 마무리)은
// 다시 붙기 100번, 장난 셋을 1분씩 따로, 전체 10분.
//
//   cd harness && npm run netbots
//   cd harness && npm run netbots -- --long

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
import { createRelay } from "./netbad.mjs";
import { PROTOCOL, wireInput } from "../shared/net/protocol.js";

const LONG = process.argv.includes("--long");
// --pause-server-ms N: 가짜 플레이어가 들어온 뒤 서버 프로세스를 N ms 멈췄다(SIGSTOP) 잇는다(SIGCONT). 틱이 밀렸을 때의 진단이
// '서버 계산 탓' 이 아니라 '프로세스가 늦게 깸' 으로 가르는지 보는 일부러 틀린 판
const PAUSE_MS = process.argv.includes("--pause-server-ms") ? Number(process.argv[process.argv.indexOf("--pause-server-ms") + 1]) : 0;
// --slow-tick-ms N: 하네스만 끼워 넣는 길(harness/slowtick.mjs)로 서버의 틱 계산을 5초에 한 번 N ms 늦춘다 (일이 있었던 틱만).
// 진단이 '서버 계산 탓 의심' 을 붙이는지 보는 일부러 틀린 판
const SLOW_MS = process.argv.includes("--slow-tick-ms") ? Number(process.argv[process.argv.indexOf("--slow-tick-ms") + 1]) : 0;
const CFG = LONG
  ? { totalS: 600, cuts: 100, abuseS: 60, abuseTogether: false, churn: 100 }
  : { totalS: 0, cuts: 10, abuseS: 10, abuseTogether: true, churn: 100 };
const BOTS = 8;
// 기획서 3-3 의 금
const GOLD = { tickMean: [16.4, 17.0], tickMax: 33, resumeMs: 3000, seatHoldS: 30, memGrow: 0.1 };
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));

const out = makeOutDir("netbots");
const STATS = join(out, "서버기록.jsonl");
const rows = [];
const row = (name, value, gold, ok, ref = false) => rows.push({ name, value: String(value), gold: String(gold), ok, ref });
// 단계: 틱이 밀린 1초가 어느 단계였는지 적으려고
const phases = [];
const phase = async (name, fn) => {
  const p = { name, from: now(), to: null };
  phases.push(p);
  try {
    return await fn();
  } finally {
    p.to = now();
  }
};
const phaseAt = (t) => phases.filter((p) => p.from <= t && (p.to ?? Infinity) >= t - 1000).map((p) => p.name).join(", ") || "쉼";

// 틱 사이가 금을 넘은 1초마다 진단: 그 가장 긴 틱 사이 바로 그것의 까닭(서버 기록의 cause: 바로 앞 틱의 계산 시간과 일 수,
// 이 틱을 돌린 깸의 늦음)과 그 1초의 GC 가장 긴 것, 서버 CPU 시간, 이 맥의 부하. 셋(늦게 깸, 계산, GC) 가운데 가장 큰 몫으로 가른다.
// 서버 계산이 가장 크고 그 틱에 일이 있었을 때만 '서버 계산 탓 의심'. 셋 모두 벌어진 몫(틱 사이 - 16.7ms)의 절반에 못 미치면 '가를 수 없음'.
function diagnose(s) {
  const late = s.cause?.late ?? NaN;
  const work = s.cause?.prevWork ?? NaN;
  const events = s.cause?.prevWorkEvents;
  const gc = s.gc?.max ?? 0;
  const extra = s.max - 1000 / 60;
  let why;
  if (!s.cause) why = "가를 수 없음 (서버 기록에 틱 사이의 까닭이 없다)";
  else if (Math.max(late, work, gc) < extra / 2) why = "가를 수 없음 (늦게 깸, 계산, GC 모두 작다)";
  else if (work >= late && work >= gc) why = events > 0 ? "서버 계산 탓 의심 (일이 있는 틱이 오래 걸림)" : "계산 중에 멈춤 (일이 없는 틱. 서버 코드로 보기 어렵다)";
  else if (gc >= late) why = "GC";
  else why = "프로세스가 늦게 깸 (서버 계산 아님)";
  return { at: s.at, phase: phaseAt(s.at), gapMs: s.max, lateMs: late, workMs: work, workEvents: events, gcMaxMs: gc, cpuMs: s.cpuMs, load1: s.load1, why };
}
const f1 = (v) => (v == null || Number.isNaN(v) ? "-" : v.toFixed(1));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now(); // 서버 기록과 맞추는 벽시계 (기록의 at 도 Date.now). 게임 규칙 시간이 아니다
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
const T0 = performance.now();

// ------------------------------------------------------------ 서버

const server = spawn(process.execPath, ["--expose-gc", ...TEST_SEAT, ...(SLOW_MS ? ["--import", pathToFileURL(join(ROOT, "harness", "slowtick.mjs")).href] : []), join(ROOT, "server", "src", "main.js"), "--stats", STATS], {
  env: { ...process.env, PORT: "0", HOST: "127.0.0.1", ...(SLOW_MS ? { HODL_SLOW_TICK_MS: String(SLOW_MS) } : {}) },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverErr = "";
server.stderr.on("data", (d) => (serverErr += d));
const serverAlive = () => server.exitCode == null && server.signalCode == null;
onShutdown(() => serverAlive() && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const URL_DIRECT = `ws://127.0.0.1:${port}/ws`;
const relay = await createRelay({ target: { host: "127.0.0.1", port } });
const URL_RELAY = `ws://127.0.0.1:${relay.port}/ws`;
// 8명은 한 방 (방 상한 10명, 기획서 3-4). 첫 사람이 방을 열고 나머지는 그 방 이름으로 들어온다
let ROOM = null;

// 서버 기록: 1초마다 { t: "tick", at, n, sum, max, seats, connected } 와, SIGUSR2 를 받으면 gc 뒤 { t: "mem", at, heapUsed, rss }
const readStats = () => (existsSync(STATS) ? readFileSync(STATS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
async function memNow() {
  if (!existsSync(STATS)) return null; // 기록을 남기지 않는 서버는 SIGUSR2 를 받으면 꺼진다 (Node 의 기본 동작)
  const before = readStats().filter((s) => s.t === "mem").length;
  server.kill("SIGUSR2");
  for (let k = 0; k < 40; k++) {
    await wait(50);
    const mems = readStats().filter((s) => s.t === "mem");
    if (mems.length > before) return mems.at(-1);
  }
  return null;
}
function ticksIn(from, to) {
  const lines = readStats().filter((s) => s.t === "tick" && s.at > from && s.at <= to);
  const n = lines.reduce((a, s) => a + s.n, 0);
  return { lines: lines.length, n, mean: n ? lines.reduce((a, s) => a + s.sum, 0) / n : NaN, max: lines.length ? Math.max(...lines.map((s) => s.max)) : NaN };
}
const seatsAt = (t) => readStats().filter((s) => s.t === "tick" && s.at <= t).at(-1)?.seats;

// ------------------------------------------------------------ 입력 (가짜 플레이어의 손: 정한 시간마다 키를 바꾸고 시점을 돌린다)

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
function createHands(seed) {
  const rand = mulberry(seed);
  const held = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, reload: false, fire: false };
  let yaw = 0;
  let pitch = 0;
  let change = 0;
  return (tick) => {
    if (tick >= change) {
      for (const k of Object.keys(held)) held[k] = rand() < (k === "forward" ? 0.6 : 0.15);
      change = tick + 20 + Math.floor(rand() * 60);
    }
    yaw += (rand() - 0.5) * 0.05;
    pitch = Math.max(-0.5, Math.min(0.5, pitch + (rand() - 0.5) * 0.02));
    return wireInput({ ...held, yaw, pitch, aim: rand() < 0.01, slot: rand() < 0.01 ? 1 + Math.floor(rand() * 4) : null, wheel: 0, cycleGrenade: false });
  };
}

// 모든 가짜 플레이어의 입력을 실제 시계로 1/60초마다 (밀린 만큼 낸다)
const pumps = new Set();
let pumpTicks = 0;
const pumpStart = performance.now();
const pumpTimer = setInterval(() => {
  const due = Math.floor(((performance.now() - pumpStart) / 1000) * 60);
  while (pumpTicks < due) {
    pumpTicks += 1;
    for (const p of pumps) p(pumpTicks);
  }
}, 4);

// ------------------------------------------------------------ 보통 가짜 플레이어 (하네스 자신의 간단한 클라이언트, 다시 붙지 않는다)

function normalBot(i, url = URL_DIRECT, { spawn = PLAN.spawns[i % PLAN.spawns.length].id, where = { room: ROOM } } = {}) {
  const b = { i, welcome: null, ticks: 0, lastTick: null, closedByServer: 0, stopping: false, seq: 0 };
  const hands = createHands(0xb07 + i);
  const ws = new WebSocket(url);
  b.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: `bot${i}`, ...where, spawn }));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome") b.welcome = msg;
    // 서버는 두 틱마다 snap 을 보낸다 (3-6)
    if (msg.t === "snap") {
      b.ticks += (msg.applied ?? []).length;
      b.lastTick = msg;
    }
  };
  ws.onclose = () => {
    if (!b.stopping) b.closedByServer += 1;
    pumps.delete(pump);
  };
  const pump = (t) => {
    if (b.welcome && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "input", seq: b.seq++, input: hands(t) }));
  };
  pumps.add(pump);
  b.stop = () => {
    b.stopping = true;
    pumps.delete(pump);
    ws.close();
  };
  return b;
}

const until = async (cond, ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await wait(10);
  }
  return cond();
};

// ------------------------------------------------------------ 다시 붙는 가짜 플레이어 (클라이언트의 연결 코드로)

async function reconnectBot(createConnection) {
  const r = { welcomes: [], lastTick: null, sinceWelcome: 0, firstSeqAfter: null, appliedAfter: false, seq: 0 };
  const hands = createHands(0x2ec0);
  r.conn = createConnection({
    url: URL_RELAY,
    hello: () => ({ t: "hello", protocol: PROTOCOL, name: "rebot", room: ROOM, spawn: "attack_1" }),
    onMessage(msg) {
      if (msg.t === "welcome") {
        r.welcomes.push({ msg, at: performance.now(), lastTick: r.lastTick });
        r.sinceWelcome = 0;
        r.firstSeqAfter = r.seq;
        r.appliedAfter = false;
      }
      if (msg.t === "snap") {
        r.lastTick = msg;
        r.sinceWelcome += (msg.applied ?? []).length;
        if ((msg.applied ?? []).some((seq) => seq != null && seq >= r.firstSeqAfter) && !r.appliedAfter) {
          r.appliedAfter = true;
          r.appliedAt = performance.now();
        }
      }
    },
  });
  pumps.add((t) => {
    if (r.welcomes.length && r.conn.send({ t: "input", seq: r.seq, input: hands(t) })) r.seq += 1;
  });
  return r;
}

async function cutAndResume(r, k) {
  await until(() => r.welcomes.length > 0 && r.sinceWelcome >= 30 && r.appliedAfter, 10_000);
  const before = { id: r.welcomes.at(-1).msg.id, tick: r.lastTick?.tick, digest: r.lastTick?.digest };
  const n = r.welcomes.length;
  const cutAt = performance.now();
  relay.cut();
  if (k % 2 === 1) relay.refuse(1200);
  const back = await until(() => r.welcomes.length > n && r.appliedAfter, 15_000);
  if (!back) return { k, ok: false, why: "15초 안에 다시 붙어 입력이 쓰이지 않았다", ms: null };
  const w = r.welcomes.at(-1).msg;
  const ms = r.appliedAt - cutAt;
  const sameId = w.id === before.id && w.resumed === true;
  // snap 의 tick 은 그 snap 을 돈 뒤의 다음 틱이고, 다시 붙은 welcome 의 tick 도 다음 틱이다. 끊기 전 마지막 snap 뒤로 돈 틱이 없으면
  // 둘이 같고 지문도 같아야 한다 (끊긴 동안 판은 멈춘다)
  const tickOk = typeof w.tick === "number" && w.tick >= before.tick;
  const digestChecked = w.tick === before.tick;
  const digestOk = !digestChecked || w.digest === before.digest;
  return { k, ok: sameId && tickOk && digestOk, ms, sameId, tickOk, digestChecked, digestOk, refused: k % 2 === 1, resumed: w.resumed, before, after: { id: w.id, tick: w.tick } };
}

// ------------------------------------------------------------ 장난치는 연결

function abuser(kind, seconds) {
  const a = { kind, opened: 0, closedByServer: 0, codes: {}, sent: 0, done: false };
  const end = performance.now() + seconds * 1000;
  const big = "x".repeat(17 * 1024);
  const open = () => {
    if (performance.now() >= end) return (a.done = true);
    const ws = new WebSocket(URL_DIRECT);
    let timer = null;
    let mine = false;
    a.opened += 1;
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: `abuse_${kind}`, room: ROOM }));
      const send = (text) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(text), (a.sent += 1);
      };
      let seq = 0;
      if (kind === "broken") timer = setInterval(() => send('{"t":"input","seq":' + seq++ + ',"input":{'), 50);
      if (kind === "big") timer = setInterval(() => send(JSON.stringify({ t: "input", seq: seq++, input: { yaw: 0, pitch: 0, pad: big } })), 200);
      // 10ms 마다 10개: 초당 1,000개
      if (kind === "fast") timer = setInterval(() => { for (let k = 0; k < 10; k++) send(JSON.stringify({ t: "input", seq: seq++, input: { forward: true, yaw: 0, pitch: 0 } })); }, 10);
    };
    ws.onerror = () => {};
    ws.onclose = (e) => {
      clearInterval(timer);
      if (!mine) {
        a.closedByServer += 1;
        a.codes[e.code] = (a.codes[e.code] ?? 0) + 1;
      }
      setTimeout(open, 50);
    };
    setTimeout(() => {
      if (ws.readyState <= WebSocket.OPEN && performance.now() >= end) (mine = true), ws.close();
    }, seconds * 1000 + 100);
  };
  open();
  return a;
}

// ------------------------------------------------------------ 돌리기

const record = { long: LONG, cfg: CFG, gold: GOLD };
let connection = null;
try {
  connection = await import(pathToFileURL(join(ROOT, "shared", "net", "connection.js")).href);
} catch (e) {
  record.connectionError = e.message;
}

const bots = [];
let reBot = null;
try {
  // 8명: 7명은 바로, 1명은 중계를 거쳐 다시 붙는 연결 코드로 (없으면 그 자리도 보통으로)
  bots.push(normalBot(0, URL_DIRECT, { where: { create: true } }));
  await until(() => bots[0].welcome, 5000);
  ROOM = bots[0].welcome?.room;
  for (let i = 1; i < BOTS - 1; i++) bots.push(normalBot(i));
  if (connection) reBot = await reconnectBot(connection.createConnection);
  else bots.push(normalBot(BOTS - 1, URL_RELAY));
  await until(() => bots.every((b) => b.welcome) && (!reBot || reBot.welcomes.length), 5000);
  const startAt = now();
  log(`가짜 플레이어 ${BOTS}명 들어옴`);
  if (PAUSE_MS) {
    await phase(`서버 ${PAUSE_MS}ms 멈춤`, async () => {
      await wait(2000);
      server.kill("SIGSTOP");
      await wait(PAUSE_MS);
      server.kill("SIGCONT");
      await wait(2000);
    });
  }

  // 2) 다시 붙기, 3) 장난 (짧은 판은 함께, 긴 판은 차례로)
  const cuts = [];
  const doCuts = async () => {
    if (!reBot) return;
    for (let k = 0; k < CFG.cuts; k++) {
      cuts.push(await cutAndResume(reBot, k));
      if ((k + 1) % 10 === 0) log(`끊고 다시 붙기 ${k + 1}번`);
    }
  };
  const abuse = [];
  const doAbuse = async () => {
    const kinds = ["broken", "big", "fast"];
    if (CFG.abuseTogether) {
      const from = now();
      const as = kinds.map((k) => abuser(k, CFG.abuseS));
      await until(() => as.every((a) => a.done), CFG.abuseS * 1000 + 5000);
      abuse.push(...as.map((a) => ({ ...a, from, to: now() })));
    } else {
      for (const k of kinds) {
        const from = now();
        const a = abuser(k, CFG.abuseS);
        await until(() => a.done, CFG.abuseS * 1000 + 5000);
        abuse.push({ ...a, from, to: now() });
        log(`장난 ${k} ${CFG.abuseS}초 끝`);
      }
    }
  };
  if (CFG.abuseTogether) await phase("다시 붙기와 장난", () => Promise.all([doCuts(), doAbuse()]));
  else {
    await phase("다시 붙기", doCuts);
    await phase("장난", doAbuse);
  }
  await wait(1500);
  const aliveAfterAbuse = serverAlive();

  // 4) 들고 나기 100번
  const churnPhase = { name: "들고 나기", from: now(), to: null };
  phases.push(churnPhase);
  const memBefore = await memNow();
  const seatsBefore = seatsAt(now());
  const churners = [];
  let firstLeftAt = null;
  for (let k = 0; k < CFG.churn; k += 10) {
    // 들고 나는 사람은 저마다 방을 연다 (방 상한 10명)
    const batch = Array.from({ length: Math.min(10, CFG.churn - k) }, (_, j) => normalBot(100 + k + j, URL_DIRECT, { where: { create: true } }));
    await until(() => batch.every((b) => b.welcome), 5000);
    await wait(300);
    firstLeftAt ??= now();
    for (const b of batch) b.stop();
    churners.push(...batch);
  }
  const lastLeftAt = now();
  log(`들고 나기 ${churners.length}번 (들어온 ${churners.filter((b) => b.welcome).length}, 나간 데 ${((lastLeftAt - firstLeftAt) / 1000).toFixed(1)}초)`);
  // 처음 나간 때부터 28초 뒤에는 모두 남아 있어야 하고, 마지막으로 나간 때부터 32초 뒤에는 모두 사라져야 한다 (서버 기록은 1초마다)
  const heldAt = firstLeftAt + 28_000;
  if (lastLeftAt > heldAt - 2000) throw new Error("들고 나기가 너무 오래 걸려 28초 줄을 잴 수 없다");
  await wait(heldAt + 1200 - now());
  const seatsHeld = seatsAt(heldAt);
  await wait(lastLeftAt + 32_000 + 1200 - now());
  const seatsGone = seatsAt(lastLeftAt + 32_000);
  const memAfter = await memNow();
  churnPhase.to = now();

  if (CFG.totalS) await phase("쉼 (10분 채우기)", async () => { while ((now() - startAt) / 1000 < CFG.totalS) await wait(1000); });
  const endAt = now();

  // ---------------------------------------------------- 줄

  const all = ticksIn(startAt, endAt);
  record.ticks = all;
  // 이 줄은 참고다 (2026-11-07 저자 판단): 지키려는 것은 사람들이 실제로 붙는 서버의 시계라 최종 판정은 서울 서버 30분 판(기획서 3-11).
  // 이 맥에서는 계속 재고, 금을 넘은 1초마다 진단을 남긴다. 멈춘 시간을 빼서 통과시키지 않는다
  const tickName = `틱 (참고, 판정은 3-11): 8명이 노는 ${((endAt - startAt) / 1000).toFixed(0)}초`;
  const tickGold = `평균 ${GOLD.tickMean.join(" ~ ")}ms, 가장 긴 ${GOLD.tickMax}ms 이하`;
  if (!all.lines) row(tickName, "못 잼 (서버 기록이 없다: --stats)", tickGold, false, true);
  else {
    const over = readStats().filter((x) => x.t === "tick" && x.at > startAt && x.at <= endAt && x.max > GOLD.tickMax).map(diagnose);
    record.slowSeconds = over;
    const kinds = [...new Set(over.map((d) => d.why))];
    const met = all.mean >= GOLD.tickMean[0] && all.mean <= GOLD.tickMean[1] && all.max <= GOLD.tickMax;
    row(tickName, `평균 ${all.mean.toFixed(2)}ms, 가장 긴 ${f1(all.max)}ms (틱 ${all.n})${over.length ? `, 금을 넘은 1초 ${over.length}번: ${kinds.join(", ")}` : ""}`, tickGold, met, true);
    if (over.length) {
      writeFileSync(join(out, "틱밀림.json"), JSON.stringify(over, null, 2));
      console.log("틱 사이가 금을 넘은 1초 (진단):");
      console.log(table(["단계", "틱 사이", "늦게 깸", "계산 (일 수)", "GC 가장 긴", "서버 CPU", "부하", "가른 것"], over.map((d) => [d.phase, f1(d.gapMs), f1(d.lateMs), `${f1(d.workMs)} (${d.workEvents ?? "-"})`, f1(d.gcMaxMs), `${f1(d.cpuMs)}ms`, d.load1?.toFixed(2) ?? "-", d.why])));
    }
  }

  record.cuts = cuts;
  const cutName = `다시 붙기: 중계에서 실제로 끊기 ${CFG.cuts}번`;
  if (!reBot) {
    row(cutName, `못 잼 (클라이언트 연결 코드가 없다: ${record.connectionError})`, `${CFG.cuts}번 모두 같은 자리`, false);
    row("다시 붙기: 끊은 때부터 새 입력이 쓰이기까지", "못 잼", `가장 긴 것 ${GOLD.resumeMs}ms 이하`, false);
  } else {
    const good = cuts.filter((c) => c.ok);
    const checked = cuts.filter((c) => c.digestChecked);
    row(cutName, `${good.length} / ${cuts.length} 같은 자리 (상태 지문까지 견준 것 ${checked.length}번, 같음 ${checked.filter((c) => c.digestOk).length})`, `${CFG.cuts}번 모두`, good.length === CFG.cuts);
    const ms = cuts.map((c) => c.ms).filter((v) => v != null);
    const plain = cuts.filter((c) => !c.refused && c.ms != null).map((c) => c.ms);
    const refused = cuts.filter((c) => c.refused && c.ms != null).map((c) => c.ms);
    const mx = (a) => (a.length ? Math.max(...a) : NaN);
    row("다시 붙기: 끊은 때부터 새 입력이 쓰이기까지", `가장 긴 ${f1(mx(ms))}ms (바로 받음 가장 긴 ${f1(mx(plain))}, 1.2초 막음 가장 긴 ${f1(mx(refused))})`, `가장 긴 것 ${GOLD.resumeMs}ms 이하, ${CFG.cuts}번 모두 잼`, ms.length === CFG.cuts && mx(ms) <= GOLD.resumeMs);
  }

  record.abuse = abuse;
  row("장난: 장난 뒤 서버가 살아 있다", aliveAfterAbuse ? "살아 있음" : `꺼짐 (${server.exitCode ?? server.signalCode})`, "살아 있음", aliveAfterAbuse);
  row("끝까지 서버가 살아 있다", serverAlive() ? "살아 있음" : `꺼짐 (${server.exitCode ?? server.signalCode})`, "살아 있음", serverAlive());
  for (const a of abuse) {
    const name = { broken: "깨진 JSON", big: "16KB 넘는 메시지", fast: "초당 1,000개" }[a.kind];
    // 서버가 끊은 연결 수: 장난 시간이 끝나기 전에 닫힌 것 모두. 끊지 않으면 장난 연결 하나가 내내 붙어 있다 (열린 1번, 서버가 끊음 0)
    row(`장난 ${name}: 서버가 그 연결을 끊음`, `열림 ${a.opened}, 서버가 끊음 ${a.closedByServer} (닫힌 까닭 번호 ${JSON.stringify(a.codes)})`, "열린 연결마다 끊음 (열림 - 1 이상)", a.opened >= 2 && a.closedByServer >= a.opened - 1);
    // 장난 구간의 틱도 이 맥에서는 참고다 (2026-11-07 저자 판단: 이 맥의 부하로 떨어져 커밋이 막혔고, 같은 조건에서 옛 서버와 새 서버의
    // 한 틱 계산이 같은 크기였다). 판정은 서울 서버 30분 판에 장난을 넣어서 (기획서 3-11). 금을 넘은 1초는 위 진단에 함께 나온다
    const t = ticksIn(a.from, a.to);
    row(`장난 ${name}: 그동안 서버 틱 (참고, 판정은 3-11)`, t.lines ? `평균 ${t.mean.toFixed(2)}ms, 가장 긴 ${f1(t.max)}ms` : "못 잼 (서버 기록이 없다)", `평균 ${GOLD.tickMean.join(" ~ ")}ms, 가장 긴 ${GOLD.tickMax}ms 이하`, t.lines > 0 && t.mean >= GOLD.tickMean[0] && t.mean <= GOLD.tickMean[1] && t.max <= GOLD.tickMax, true);
  }
  const dropped = bots.reduce((n, b) => n + b.closedByServer, 0);
  const stalled = bots.filter((b) => !b.lastTick).length;
  row("장난: 다른 가짜 플레이어가 끊기지 않음", `끊긴 ${dropped}번, 틱을 못 받은 ${stalled}명`, "0, 0", dropped === 0 && stalled === 0);

  record.churn = { seatsBefore, seatsHeld, seatsGone, memBefore, memAfter, joined: churners.filter((b) => b.welcome).length };
  const churnIn = churners.filter((b) => b.welcome).length;
  row(`들고 나기: ${CFG.churn}명이 들어와 놀다 끊음`, `들어옴 ${churnIn}`, `${CFG.churn}`, churnIn === CFG.churn);
  const seatGold = `처음 나간 때부터 28초 뒤 ${seatsBefore} + ${CFG.churn} 남음, 마지막으로 나간 때부터 32초 뒤 ${seatsBefore} 로`;
  row("들고 나기: 끊긴 자리를 30초 비워 두고 지움", seatsBefore == null ? "못 잼 (서버 기록이 없다)" : `처음 ${seatsBefore}, 28초 뒤 ${seatsHeld}, 32초 뒤 ${seatsGone}`, seatGold, seatsBefore != null && seatsHeld === seatsBefore + CFG.churn && seatsGone === seatsBefore);
  const grow = memBefore && memAfter ? memAfter.heapUsed / memBefore.heapUsed - 1 : null;
  row("들고 나기: 서버 메모리 (gc 뒤 heapUsed)", grow == null ? "못 잼 (서버 기록이 없다)" : `${(memBefore.heapUsed / 1e6).toFixed(1)}MB → ${(memAfter.heapUsed / 1e6).toFixed(1)}MB (${grow >= 0 ? "+" : ""}${(grow * 100).toFixed(1)}%)`, `+${GOLD.memGrow * 100}% 이하`, grow != null && grow <= GOLD.memGrow);
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
} finally {
  clearInterval(pumpTimer);
  for (const b of bots) b.stop?.();
  reBot?.conn.close();
  await relay.close();
  if (serverAlive()) server.kill("SIGTERM");
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ref ? (r.ok ? "참고 ○" : "참고 ×") : r.ok ? "○" : "×"])));
if (serverErr.trim()) console.log(`서버 오류 출력:\n${serverErr.trim().split("\n").slice(-10).join("\n")}`);
record.rows = rows;
record.phases = phases;
record.pauseMs = PAUSE_MS;
record.slowTickMs = SLOW_MS;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/`);
// 참고 줄은 종료 코드에 넣지 않는다
exitWith(rows.every((r) => r.ref || r.ok) ? 0 : 1, "실패가 있다 (위 표의 × 줄. '참고' 줄은 빼고)");
