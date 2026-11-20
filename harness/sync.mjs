// 위치 동기화 (기획서 3-6, docs/하네스.md 49.7): 실제 서버 프로세스에 가짜 플레이어 10명(청랑 5, 적호 5)이 한 방에 들어가 논다.
// 가짜 플레이어는 저마다 워커 스레드 하나에서(syncbot.mjs) 브라우저와 같은 코드로 다른 사람을 이어 그리고(shared/net/interp.js)
// 내 몸을 먼저 움직이며 서버 쪽으로 맞춘다(shared/net/predict.js). 앞의 둘(B)은 화면 대신 1/60초마다 '그리는 때' 를 잡아 그 때의
// 다른 사람 자리를 적는다. 이 본 스레드는 모아서 끝에 셈하기만 하고 가짜 플레이어의 입력에는 끼지 않는다.
//  1) 지연 없이: B 가 그린 A 의 자리와, 같은 방 시각(그린 때의 늦춤만큼 앞)에 서버가 가진 A 의 자리의 차이 95번째 백분위 0.05m 이하.
//     서버가 가진 A 의 자리는 A 가 서버의 입력 차례대로 다시 돌린 sim 의 자리다 (3-1 에서 서버와 비트까지 같음을 보였다).
//  2) 중계로 왕복 100ms (방향마다 50ms) 와 흔들림 30ms (방향마다 0 ~ 30ms, 차례는 지킨다): 한 장 사이 다른 사람이 1m 넘게 움직인
//     장 0 (쓰러지고 다시 태어난 때는 뺀다).
//  3) sim 어긋남: 서버가 실제로 받은 입력으로만 돈 snap 인데 내 판의 지문과 다른 일(과 서버 지문과 확인된 판이 다른 일) 0번.
//     지연 없이 판에서 가짜 플레이어 하나(PAUSED)를 5초마다 150ms 통째로 멈춘다 (--pause-client-ms 로 바꾼다. 브라우저가 탭 바꾸기나
//     GC 로 멈춘 것처럼). 그래서 들고 간 틱 뒤의 맞춤이 맥이 우연히 멈추기를 기다리지 않고 반드시 생긴다.
//  3') 들고 간 틱 뒤 맞춤의 시점 튐: 틱마다 보이는 내 자리가 입력으로 간 거리 밖으로 움직인 크기가 0.1m 넘는 장 0 (두 판 모두).
//     멈춘 가짜 플레이어가 들고 간 틱 뒤 맞춤을 3번 넘게 겪어야 잰 것으로 친다.
//  3'') 왕복 100ms 판: sim 어긋남 0번, 그리고 내 몸을 맞춘 일 가운데 멈춤 탓(서버가 지난 입력으로 돈 snap 이고 그 가짜 플레이어의 입력
//      펌프가 25ms 넘게 멈춘 것이 그 snap 을 받기 400ms 안에 끝났다, syncbot.mjs)과 몸 닿음 탓을 뺀 것이 한 사람 1분에 2번 이하.
//      뺀 것은 3') 의 시점 튐이 지킨다. --pause-bad: 이 판에서도 가짜 플레이어 하나를 멈춰 가르는 셈이 멈춤 탓만 거르는지 본다.
//      옛 줄 (2026-11-07 가름): '왕복 100ms 에서 내 몸 맞춤 1분에 2번 이하 (까닭 가리지 않고)'. 옛 값: 커밋 전 검사에서 가장 많은 사람
//      6번, 5번 (두 판 모두 가짜 플레이어 열이 함께 67 ~ 158ms 멈췄다. 그 사이 따로 돌린 판은 1번).
//  4) 한 사람이 받는 양: 1초 창 가운데 가장 많은 것이 30KB 이하 (10명 방).
// 옛 줄 '내 몸 맞춤: 지연 없이 10분에 0번' 은 3) 과 3') 으로 갈랐다 (2026-11-07). 옛 값: 10분 판 28번, 1분 판 한 번 7번. 모두 이 맥이
// 통째로 멈춘 때(서버와 가짜 플레이어가 함께 41 ~ 170ms) 들고 간 틱 뒤의 맞춤이었고 sim 어긋남은 0번이었다.
// 짧은 판(커밋 전): 지연 없이 1분, 왕복 100ms 1분. 긴 판(--long, 편 마무리): 지연 없이 10분, 왕복 100ms 1분.
// 처음에는 열을 이 스레드 하나에서 돌렸더니 10분 판에서 하네스가 54 ~ 86ms 멈칫할 때마다 열의 입력이 함께 늦어 서버가 열 모두에게
// 같은 때 틱을 들고 갔다 (216.4초, 472.7초에 13번, 2026-11-07). 진짜 사람은 저마다 자기 브라우저를 쓰므로 워커로 나눴다. 금은 그대로다.
//
//   cd harness && npm run sync
//   cd harness && npm run sync -- --long

import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Worker } from "node:worker_threads";

import { exitWith, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";
import { startRelayWorker } from "./relayworker.mjs";
import { useUnlisted } from "./unlisted.mjs";

const LONG = process.argv.includes("--long");
const CLEAN_S = LONG ? 600 : 60;
const BAD_S = 60;
const BOTS = 10;
// --stall: 일부러 틀린 판. 왕복 100ms 판의 중계에서 5초마다 0.3초씩 멈춘다 (입력이 늦게 닿아 서버가 들고 간다). '내 몸 맞춤' 이 세어져 떨어져야 한다
const STALL = process.argv.includes("--stall");
// --no-smooth: 일부러 틀린 판. 맞춤을 한 장에 다 옮긴다 (나누기 전 판과 같다). '시점 튐' 이 떨어져야 한다
const SMOOTH = !process.argv.includes("--no-smooth");
// --remote: 서울 게임 서버로 (기획서 3-11 의 '멈춤 없는 판의 왕복 100ms 맞춤'). 로컬 서버를 띄우지 않고, 이 맥과 서울의 실제 왕복을 재어
// 모자란 만큼을 중계로 더해 왕복 100ms, 흔들림 30ms 를 맞춘다. 가짜 플레이어 열 가운데 입력이 25ms 넘게 멈춘 사람이 없는 판이어야
// 잰 것으로 치고, 그 판에서 맞춤을 가르지 않고 세어 한 사람 1분에 2번 이하. 주소는 server/deploy/remote.mjs 가 읽고 가린다
const REMOTE = process.argv.includes("--remote");
const flag = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? dflt : Number(process.argv[i + 1]);
};
const PAUSE_MS = flag("--pause-client-ms", 150);
const PAUSE_BAD = process.argv.includes("--pause-bad");
// --start-net-stall-ms N (장면 판, 2026-11-20 기획서 5-9 의 (나)): 왕복 100ms 판의 싸움 2초에 중계가 두 방향을 함께 N ms 붙잡았다가 몰아서
// 넘긴다 (relay.stall). 서울 판에서 판 시작 1 ~ 5초에 열 사람이 함께 맞춘 것 (들고 간 틱 뒤, 몸 닿음 아님, 25ms 넘게 멈춘 가짜 플레이어 없음) 은
// 열 사람이 함께 쓰는 이 맥과 서울 사이 길이 한 번 막힌 것으로 본다. 그것을 이 맥 안에서 재현한다
const NET_STALL_MS = flag("--start-net-stall-ms", 0);
// 몸 막기 (기획서 5-9 의 (나)): --old-bodies 는 고치기 전 화면 (받은 가장 새 snap 의 자리로 막고 vt 를 싣지 않는다),
// --bad-bodies 는 일부러 틀린 판 (vt 는 싣되 그린 장보다 두 틱 앞의 자리로 막는다: 몸 닿음 맞춤이 다시 나와야 한다)
const OLD_BODIES = process.argv.includes("--old-bodies");
const BAD_BODIES = process.argv.includes("--bad-bodies");
const PAUSED = 9; // 멈추는 가짜 플레이어 (B 노릇이 아닌 하나)
const SKIP_MS = 3000; // 처음 3초는 재지 않는다 (들어오고 버퍼가 차는 동안)
const OBSERVERS = 2; // 그린 자리를 적는 가짜 플레이어 수 (B). 나머지도 똑같이 이어 그리고 내 몸을 맞추지만 장마다 적지는 않는다
// 기획서 3-6 의 금
const GOLD = { interpP95: 0.05, jumpM: 1, simDiverged: 0, viewJumpM: 0.1, viewJumpOver: 0, heldFixesMin: 3, fixBadPerMin: 2, kbPerS: 30 };

const out = makeOutDir("sync");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
const until = async (cond, ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await wait(20);
  }
  return cond();
};
const p = (arr, q) => (arr.length ? Float64Array.from(arr).sort()[Math.ceil(q * arr.length) - 1] : NaN);

// ------------------------------------------------------------ 서버

// 서버의 1초 틱 기록 (--stats): 열이 같은 때 들고 간 틱이 서버가 밀린 탓인지 가른다
const serverStats = join(out, "서버틱.jsonl");
const server = REMOTE ? null : spawn(process.execPath, [join(ROOT, "server", "src", "main.js"), "--stats", serverStats], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
if (server) onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = REMOTE
  ? null
  : await new Promise((res, rej) => {
      let buf = "";
      const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
      server.stdout.on("data", (d) => {
        const m = (buf += d).match(/"listening":(\d+)/);
        if (m) clearTimeout(t), res(Number(m[1]));
      });
      server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
    });
const remote = REMOTE ? await import(new URL("../server/deploy/remote.mjs", import.meta.url).href) : null;
if (remote) await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs, 워커는 syncbot 이 저마다 끼운다)

// ------------------------------------------------------------ 가짜 플레이어 (워커 하나에 하나)

function launch(i, url, where, phase, pauseMs) {
  const b = { i, welcome: null, error: null, done: null, frames: [], truth: new Map() };
  b.w = new Worker(new URL("./syncbot.mjs", import.meta.url), { workerData: { url, where, seed: 0x3600 + i + phase * 100, observer: i < OBSERVERS, name: `s${phase}${i}`, skipMs: SKIP_MS, pauseMs, viewGold: GOLD.viewJumpM, smooth: SMOOTH, oldBodies: OLD_BODIES, badBodies: BAD_BODIES } });
  b.w.on("message", (m) => {
    if (m.t === "welcome") b.welcome = m;
    else if (m.t === "error") b.error = m;
    else if (m.t === "truth") for (const [rt, x, y, z, dead] of m.list) b.truth.set(rt, [x, y, z, dead]);
    else if (m.t === "frames") for (const f of m.list) b.frames.push(f);
    else if (m.t === "done") b.done = m;
  });
  b.w.on("error", (e) => (b.error = { code: e.message }));
  return b;
}

// 한 판: 10명이 한 방에서 seconds 동안. url 은 서버나 중계
async function play(phase, url, seconds, pauseMs = 0, onGo = null) {
  const bots = [launch(0, url, { create: true, team: "wolf" }, phase, 0)];
  await until(() => bots[0].welcome || bots[0].error, 10_000);
  const room = bots[0].welcome?.room;
  for (let i = 1; i < BOTS; i++) bots.push(launch(i, url, { room, team: i % 2 ? "tiger" : "wolf" }, phase, i === PAUSED ? pauseMs : 0));
  await until(() => bots.every((b) => b.welcome || b.error), 10_000);
  for (const b of bots) b.w.postMessage({ t: "go" });
  onGo?.();
  await wait(seconds * 1000);
  for (const b of bots) b.w.postMessage({ t: "stop" });
  await until(() => bots.every((b) => b.done || b.error), 10_000);
  await Promise.all(bots.map((b) => b.w.terminate()));
  return bots;
}

// 1) 그린 자리와 서버의 자리: 그린 방 시각(소수)의 서버 자리는 앞뒤 틱 사이를 곧게 잇는다
// 2) 한 장 사이 1m 넘게 (쓰러졌거나 다시 태어난 사이는 뺀다)
function measure(bots) {
  const byId = new Map(bots.map((b) => [b.welcome?.id, b]));
  const errs = [];
  const jump = { n: 0, frames: 0, worst: 0 };
  for (const b of bots) {
    let prev = null;
    for (const f of b.frames) {
      const rt = f[0];
      const k = Math.floor(rt);
      const w = rt - k;
      const now = new Map();
      for (let j = 1; j < f.length; j += 6) {
        const [id, x, y, z, dead, life] = f.slice(j, j + 6);
        now.set(id, [x, y, z, dead, life]);
        const a = byId.get(id);
        const t0 = a?.truth.get(k);
        const t1 = a?.truth.get(k + 1);
        if (t0 && t1 && !dead && !t0[3] && !t1[3]) errs.push(Math.hypot(x - (t0[0] + (t1[0] - t0[0]) * w), y - (t0[1] + (t1[1] - t0[1]) * w), z - (t0[2] + (t1[2] - t0[2]) * w)));
        const q = prev?.get(id);
        if (q && !q[3] && !dead && q[4] === life) {
          const d = Math.hypot(x - q[0], y - q[1], z - q[2]);
          jump.frames += 1;
          jump.worst = Math.max(jump.worst, d);
          if (d > GOLD.jumpM) jump.n += 1;
        }
      }
      prev = now;
    }
  }
  return { errs, jump };
}

// 서버 판에서 산 사람 둘의 몸이 가장 깊게 겹친 깊이 (참고, 기획서 5-9 의 '치르는 값'): 방 시각마다 서버가 가진 자리(truth)로.
// 두 몸의 중심 수평 거리가 반지름 둘(0.6m)보다 가까우면 그 모자람, 높이가 1.5m 넘게 다르면 세지 않는다
function overlap(bots) {
  const rts = new Set();
  for (const b of bots) for (const rt of b.truth.keys()) rts.add(rt);
  let worst = 0;
  let n = 0;
  for (const rt of rts) {
    const ps = bots.map((b) => b.truth.get(rt)).filter((t) => t && !t[3]);
    let deep = 0;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) if (Math.abs(ps[i][2] - ps[j][2]) < 1.5) deep = Math.max(deep, 0.6 - Math.hypot(ps[i][0] - ps[j][0], ps[i][1] - ps[j][1]));
    if (deep > 0.05) n += 1;
    worst = Math.max(worst, deep);
  }
  return { worst, n, rts: rts.size };
}
const diag = (bots) => bots.map((b) => ({ rested: b.done?.rested, fixes: b.done?.fixes, fixStall: b.done?.fixStall, fixContact: b.done?.fixContact, fixOther: b.done?.fixOther, stallCount: b.done?.stallCount, fixWithHold: b.done?.fixWithHold, held: b.done?.held, serverMismatch: b.done?.serverMismatch, simDiverged: b.done?.simDiverged, heldFixes: b.done?.heldFixes, view: b.done?.view, pauses: b.done?.pauses, depthAtPause: b.done?.depthAtPause, pauseLongest: b.done?.pauseLongest, rebuilds: b.done?.rebuilds, lagMaxMs: b.done?.lagMaxMs, stalls: b.done?.stalls, fixAt: b.done?.fixAt, error: b.error?.code }));

const sum = (bots, f) => bots.reduce((a, b) => a + (f(b.done) ?? NaN), 0);
const record = { oldBodies: OLD_BODIES, badBodies: BAD_BODIES, long: LONG, stall: STALL, pauseBad: PAUSE_BAD, smooth: SMOOTH, pauseMs: PAUSE_MS, gold: GOLD };
try {
  for (const f of ["shared/net/protocol.js", "shared/net/interp.js", "shared/net/predict.js"]) if (!existsSync(join(ROOT, f))) throw new Error(`${f} 이 없다`);
  if (REMOTE) {
    // 이 기계와 서울 게임 서버(https 앞단, 443)의 실제 왕복: TCP 연결을 20번 맺은 시간의 가운데값
    const { connect } = await import("node:net");
    // 재기 서버 (harness/testserver.mjs, 2026-11-19 감독: 운영 서버에서 재기 판을 돌리지 않는다): HS_SITE 가 이 맥의 터널
    // (http://127.0.0.1:18080) 이면 중계는 터널에 TLS 없이 붙고, 실제 왕복은 그 서버의 22 에 TCP 를 맺어 잰다 (주소는 찍지 않는다)
    // HS_TEST_DIRECT=1 이면 터널 없이 그 서버의 80 에 바로 (testserver.mjs direct on). 터널은 열의 연결을 TCP 하나로 묶는다
    const DIRECT = process.env.HS_TEST_DIRECT === "1";
    const TUNNEL = !DIRECT && /^http:\/\/127\.0\.0\.1:\d+$/.test(remote.SITE);
    const probe = TUNNEL || DIRECT ? [22, remote.target().host] : [443, remote.DOMAIN];
    record.testServer = TUNNEL ? "터널" : DIRECT ? "바로" : false;
    const rtts = [];
    for (let k = 0; k < 20; k++) {
      const t0 = performance.now();
      await new Promise((res) => {
        const so = connect(probe[0], probe[1], () => (so.destroy(), res()));
        so.on("error", () => res());
      });
      rtts.push(performance.now() - t0);
    }
    const rtt = p(rtts, 0.5);
    // 게임 서버는 https 앞단 뒤에 있다 (기획서 3-12): 중계가 서버 쪽을 TLS 로 잇는다
    const relay = await startRelayWorker(DIRECT ? { host: remote.target().host, port: 80 } : TUNNEL ? { host: "127.0.0.1", port: Number(new URL(remote.SITE).port) } : { host: remote.DOMAIN, port: 443, tls: remote.DOMAIN });
    relay.set({ delay: Math.max(0, (100 - rtt) / 2), jitter: 30 });
    log(`서울: 실제 왕복 ${rtt.toFixed(1)}ms, 중계로 방향마다 ${Math.max(0, (100 - rtt) / 2).toFixed(1)}ms 와 흔들림 30ms 를 더해 ${BAD_S}초`);
    const bad = await play(1, `ws://127.0.0.1:${relay.port}/ws`, BAD_S, 0);
    record.relay = await relay.stats();
    await relay.close();
    const joinedBad = bad.filter((b) => b.welcome && b.done).length;
    record.remote = { rtt, bots: diag(bad) };
    const stalled = bad.filter((b) => b.done?.stallCount > 0).length;
    // 멈춤이 가짜 플레이어 기계의 매 분 정각(00 ~ 03초)에 몰렸는지 (그 기계도 정각에 CPU 를 뺏기는지 가른다)
    const at = bad.flatMap((b) => (b.done?.stalls ?? []).map((q) => q[2]).filter(Boolean));
    record.remote.stallsAtMinute = { all: at.length, top: at.filter((w) => new Date(w).getUTCSeconds() <= 3).length };
    const fixesAll = bad.map((b) => b.done?.fixes ?? Infinity);
    const simR = sum(bad, (d) => d?.simDiverged) + sum(bad, (d) => d?.serverMismatch);
    row(`서울, 왕복 100ms 흔들림 30ms ${BAD_S}초: 입력이 25ms 넘게 멈춘 가짜 플레이어`, `${stalled}명 (중계가 정한 때보다 가장 늦게 넘긴 것 ${record.relay.up.lateMaxMs.toFixed(1)}ms, 멈춤 ${record.remote.stallsAtMinute.all}번 가운데 정각 00 ~ 03초에 ${record.remote.stallsAtMinute.top}번)`, "0명 (멈춤 없는 판이어야 잰 것)", joinedBad === BOTS && stalled === 0);
    row(`서울, 멈춤 없는 판: 내 몸 맞춤을 가르지 않고 (한 사람)`, `평균 ${(fixesAll.reduce((a, b) => a + b, 0) / fixesAll.length).toFixed(1)}번, 가장 많은 사람 ${Math.max(...fixesAll)}번 (멈춤 탓 ${sum(bad, (d) => d?.fixStall)}, 몸 닿음 탓 ${sum(bad, (d) => d?.fixContact)})`, `1분에 ${GOLD.fixBadPerMin}번 이하`, joinedBad === BOTS && stalled === 0 && Math.max(...fixesAll) <= GOLD.fixBadPerMin * (BAD_S / 60));
    row(`서울: sim 어긋남`, `${simR}번`, `${GOLD.simDiverged}번`, joinedBad === BOTS && simR === GOLD.simDiverged);
    // 같은 판에서 시점 튐 (기획서 5-9 셋째 줄, 3-6 의 금 그대로)
    const viewsR = bad.map((b) => b.done?.view ?? { frames: 0, over: Infinity, worst: Infinity });
    const overR = viewsR.reduce((a, v) => a + v.over, 0);
    const framesR = viewsR.reduce((a, v) => a + v.frames, 0);
    row(`서울: 시점 튐 (맞춤에서 한 장 사이 ${GOLD.viewJumpM}m 넘게)`, `${overR}장 (본 장 ${framesR}, 가장 큰 ${viewsR.reduce((a, v) => Math.max(a, v.worst), 0).toFixed(3)}m)`, `${GOLD.viewJumpOver}장`, joinedBad === BOTS && framesR > 1000 && overR === GOLD.viewJumpOver);
    const ov = overlap(bad);
    record.remote.overlap = ov;
    row("서버 판에서 몸이 가장 깊게 겹친 깊이 (참고)", `${(ov.worst * 100).toFixed(1)}cm (5cm 넘게 겹친 방 시각 ${ov.n} / ${ov.rts})`, "참고", true);
    throw { remoteDone: true };
  }
  // ---------------------------------------------------- 지연 없이
  log(`지연 없이 ${CLEAN_S}초 (가짜 플레이어 하나를 5초마다 ${PAUSE_MS}ms 멈춤)`);
  const clean = await play(0, `ws://127.0.0.1:${port}/ws`, CLEAN_S, PAUSE_MS);
  const joined = clean.filter((b) => b.welcome && b.done).length;
  const { errs } = measure(clean);
  const e95 = p(errs, 0.95);
  record.clean = { joined, samples: errs.length, p50: p(errs, 0.5), p95: e95, max: errs.reduce((a, b) => Math.max(a, b), 0), bots: diag(clean), heldAt: clean[0].done?.heldAt };
  console.log("진단 (지연 없이):", JSON.stringify(record.clean.bots));
  console.log("첫 가짜 플레이어가 들고 간 때 [초, 방 시각, 틱 수]:", JSON.stringify(record.clean.heldAt));
  console.log("첫 가짜 플레이어의 입력 펌프가 25ms 넘게 멈칫한 때 [초, ms]:", JSON.stringify(clean[0].done?.stalls));
  row(`이어 그리기: 지연 없이 B 가 그린 A 와 서버의 A (${joined}명, ${CLEAN_S}초)`, errs.length ? `95번째 ${e95.toFixed(3)}m, 가운데 ${p(errs, 0.5).toFixed(3)}m (${errs.length}번)` : "못 잼 (견줄 자리가 없다)", `${GOLD.interpP95}m 이하`, errs.length > 1000 && e95 <= GOLD.interpP95);
  const sim = sum(clean, (d) => d?.simDiverged) + sum(clean, (d) => d?.serverMismatch);
  row(`sim 어긋남: 서버가 받은 입력으로만 돈 snap 인데 내 판과 다름, 지연 없이 ${CLEAN_S}초`, `${sim}번 (가짜 플레이어 ${joined}명, 그 가운데 하나는 ${clean[PAUSED].done?.pauses ?? 0}번 멈춤)`, `${GOLD.simDiverged}번`, joined === BOTS && sim === GOLD.simDiverged);
  const heldClean = sum(clean, (d) => d?.heldFixes);
  const heldPaused = clean[PAUSED].done?.heldFixes ?? 0;
  // 쉬고 따라잡기 (기획서 5-9 (나) 둘째 판, 2026-11-20 새 길을 재기 전에 더함): 멈춘 가짜 플레이어는 들고 가지 않고 쉰다. 그러면 들고 간 틱 뒤 맞춤이
  // 없어 시점 튐이 잴 것이 없으므로, 쉰 틱을 3번 넘게 겪은 것도 잰 것으로 친다 (시점 튐 0장 금은 그대로)
  const restPaused = clean[PAUSED].done?.rested ?? 0;
  row(`들고 간 틱 뒤 맞춤: 지연 없이 ${CLEAN_S}초 (참고)`, `${heldClean}번 (멈춘 가짜 플레이어 ${heldPaused}번, 나머지 ${heldClean - heldPaused}번)`, "금 없음 (아래 시점 튐으로 잰다)", true);
  const kb = Math.max(...clean.map((b) => b.done?.peakKB ?? Infinity));
  row("받는 양: 한 사람의 1초 창 가운데 가장 많은 것 (10명 방)", `${kb.toFixed(1)}KB`, `${GOLD.kbPerS}KB 이하`, joined === BOTS && kb <= GOLD.kbPerS);

  // ---------------------------------------------------- 왕복 100ms, 흔들림 30ms (중계)
  // 중계는 저만의 워커 스레드에서 (본 스레드가 바빠 정한 때보다 많게는 117ms 늦게 넘겼다, relayworker.mjs)
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  relay.set({ delay: 50, jitter: 30 });
  log(`왕복 100ms 흔들림 30ms ${BAD_S}초${STALL ? " (5초마다 0.3초 멈춤)" : ""}`);
  const stallTimer = STALL ? setInterval(() => relay.stall(300), 5000) : null;
  const bad = await play(1, `ws://127.0.0.1:${relay.port}/ws`, BAD_S, PAUSE_BAD ? PAUSE_MS : 0, NET_STALL_MS ? () => setTimeout(() => relay.stall(NET_STALL_MS), 2000) : null);
  clearInterval(stallTimer);
  record.relay = await relay.stats();
  log(`중계가 정한 때보다 늦게 넘긴 것: 올라가는 길 가장 늦은 ${record.relay.up.lateMaxMs.toFixed(1)}ms (10ms 넘게 ${record.relay.up.lateOver10}번), 내려가는 길 ${record.relay.down.lateMaxMs.toFixed(1)}ms (${record.relay.down.lateOver10}번)`);
  await relay.close();
  const { jump } = measure(bad);
  const joinedBad = bad.filter((b) => b.welcome && b.done).length;
  record.bad = { joined: joinedBad, jumps: jump, bots: diag(bad) };
  console.log("진단 (왕복 100ms):", JSON.stringify(record.bad.bots));
  row(`순간이동: 왕복 100ms 흔들림 30ms, 한 장 사이 ${GOLD.jumpM}m 넘게`, jump.frames ? `${jump.n}장 (본 장 ${jump.frames}, 가장 큰 ${jump.worst.toFixed(2)}m)` : "못 잼 (본 장이 없다)", "0장", jump.frames > 1000 && jump.n === 0);
  const views = [...clean, ...bad].map((b) => b.done?.view ?? { frames: 0, over: Infinity, worst: Infinity });
  const over = views.reduce((a, v) => a + v.over, 0);
  const vFrames = views.reduce((a, v) => a + v.frames, 0);
  const vWorst = views.reduce((a, v) => Math.max(a, v.worst), 0);
  row(`시점 튐: 맞춤에서 한 장 사이 ${GOLD.viewJumpM}m 넘게 (두 판, 멈춘 가짜 플레이어의 들고 간 틱 뒤 맞춤 ${heldPaused}번, 쉰 틱 ${restPaused})`, `${over}장 (본 장 ${vFrames}, 가장 큰 ${vWorst.toFixed(3)}m)`, `${GOLD.viewJumpOver}장, 들고 간 틱 뒤 맞춤이나 쉰 틱 ${GOLD.heldFixesMin}번 넘게`, (heldPaused > GOLD.heldFixesMin || restPaused > GOLD.heldFixesMin) && vFrames > 1000 && over === GOLD.viewJumpOver);
  const simBad = sum(bad, (d) => d?.simDiverged) + sum(bad, (d) => d?.serverMismatch);
  row(`sim 어긋남: 왕복 100ms 흔들림 30ms ${BAD_S}초`, `${simBad}번`, `${GOLD.simDiverged}번`, joinedBad === BOTS && simBad === GOLD.simDiverged);
  const fixes = bad.map((b) => b.done?.fixOther ?? Infinity);
  const all = sum(bad, (d) => d?.fixes);
  const stall = sum(bad, (d) => d?.fixStall);
  const contact = sum(bad, (d) => d?.fixContact);
  const stalled = bad.filter((b) => b.done?.stallCount > 0).length;
  row(`내 몸 맞춤: 왕복 100ms 흔들림 30ms ${BAD_S}초, 멈춤 탓과 몸 닿음 탓을 뺀 것 (한 사람)${PAUSE_BAD ? " (하나를 멈춤)" : ""}`, `평균 ${(fixes.reduce((a, b) => a + b, 0) / fixes.length).toFixed(1)}번, 가장 많은 사람 ${Math.max(...fixes)}번 (모두 ${all}번 가운데 멈춤 탓 ${stall}, 몸 닿음 탓 ${contact}. 멈춘 적 있는 가짜 플레이어 ${stalled}명)`, `1분에 ${GOLD.fixBadPerMin}번 이하`, joinedBad === BOTS && Math.max(...fixes) <= GOLD.fixBadPerMin * (BAD_S / 60));
  // 서버 입력 늦춤 (기획서 5-9 (나) 둘째 판, 2026-11-20 재기 전에 적음): 고치기 전 판 셋과의 견줌은 기획서에 (이 줄은 참고)
  const dl = bad.flatMap((b) => b.done?.delays ?? []).sort((x, y) => x - y);
  const q = (f) => (dl.length ? dl[Math.min(dl.length - 1, Math.floor(f * dl.length))] : NaN);
  record.bad.delay = { n: dl.length, p50: q(0.5), p99: q(0.99) };
  row(`(참고) 서버 입력 늦춤: 왕복 100ms 판, 입력을 보내고 그 번호가 든 snap 을 받기까지 (왕복과 snap 간격 포함)`, `가운데값 ${q(0.5)}ms, 99번째 ${q(0.99)}ms (입력 ${dl.length})`, "고치기 전보다 늘지 않음 (기획서 5-9)", dl.length > 0);
} catch (e) {
  if (!e?.remoteDone) row("돌리기", `못 잼: ${remote ? remote.mask(e.message) : e.message}`, "끝까지", false);
} finally {
  if (server && server.exitCode == null) server.kill("SIGTERM");
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
