// 게임 서버 (기획서 3-1, 3-3, 3-4). 웹소켓(/ws)으로 사람을 받아 로비(lobby.js)의 방에 넣고, 서버의 게임 시계로 틱을 진행시킨다.
// 규칙 시간은 이 시계의 틱으로만 잰다 (CLAUDE.md 3번). 실제 시간은 '이번에 틱을 몇 번 돌릴지' 정하는 데만 쓴다 (shared/clock.js).
//
//   cd server && npm start                         # 127.0.0.1:4510
//   PORT=0 node server/src/main.js                 # 빈 포트. 듣기 시작하면 표준 출력에 {"listening":포트} 한 줄
//   node src/main.js --static <배포 빌드 폴더>     # 같은 포트로 배포 빌드도 내준다 (방 링크 /r/<방 이름> 도 같은 index.html)
//   node --expose-gc src/main.js --stats 파일      # 하네스: 1초마다 틱 간격과 방과 자리 수를, SIGUSR2 를 받으면 gc 뒤 메모리를 그 파일에 한 줄씩
//
// 한 연결의 장난은 그 연결만 끊는다 (기획서 3-3): 읽지 못하는 메시지, MAX_MESSAGE 넘는 메시지, 1초에 MAX_PER_SECOND 넘는 메시지.
// 비밀값(키, 계정 정보)은 읽지도 출력하지도 않는다 (CLAUDE.md 9번). 기록에 IP 주소, token, 닉네임을 남기지 않는다.

import { appendFile, createReadStream, readFileSync, renameSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { loadavg } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { PerformanceObserver } from "node:perf_hooks";
import { WebSocketServer } from "ws";

import { advanceClock, createClock } from "../../shared/clock.js";
import { TICK_SECONDS } from "../../shared/config.js";
import { MAX_MESSAGE, MAX_PER_SECOND, ROOM_NAME } from "../../shared/net/protocol.js";
import { connect, createLobby, disconnect, lobbyStats, receive, roomTable, roomWork, stepLobby, testSeats } from "./lobby.js";
import { admitInfo, noteLoad } from "./admit.js";
import { createOps } from "./ops.js";
import { warmBots } from "./bots.js";

const PORT = Number(process.env.PORT ?? 4510);
const HOST = process.env.HOST ?? "127.0.0.1"; // 같은 와이파이에 여는 것은 기획서 3-9
const MAP = "byeotgol";
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const STATS = arg("--stats");
const STATIC = arg("--static") ? resolve(arg("--static")) : null;

const plan = JSON.parse(readFileSync(new URL(`../../maps/${MAP}.json`, import.meta.url), "utf8"));
// 하네스 열쇠 (lobby.js 의 createLobby): 서버 기계의 저장소 밖 파일 HODL_HARNESS_KEY_FILE 에서만 읽는다. 찍지 않는다
let harnessKey = null;
try {
  if (process.env.HODL_HARNESS_KEY_FILE) harnessKey = readFileSync(process.env.HODL_HARNESS_KEY_FILE, "utf8").trim();
} catch {}
// --admit: 방을 받을 문턱 (server/src/admit.js, 기획서 5-9). 배포 서비스(server/deploy/hodlstrike@.service)가 켠다
const ADMIT = process.argv.includes("--admit");
// 운영 (server/src/ops.js, 기획서 5-10): 운영자 비밀 파일과 신고 기록 파일은 저장소 밖 (배포 서비스가 환경 변수로 가리킨다). 찍지 않는다
const ops = createOps({ keyFile: process.env.HODL_OPS_KEY_FILE ?? null, reportsFile: process.env.HODL_REPORTS_FILE ?? null });
const lobby = createLobby({ plan, map: MAP, seed: 1, harnessKey, admit: ADMIT, ops });
ops.lobby = lobby;
// 상태 화면이 묻는 것: 문턱의 지금 짐 (5-9), 그리고 일부러 틀린 판 'live' 가 쓰는 물은 때의 수
const opsArgs = {
  admit: () => ({ ...admitInfo(lobby), busy: ops.counts.busy, cut: ops.counts.cut }),
  live: () => {
    const x = lobbyStats(lobby);
    return { people: x.people, rooms: Object.keys(x.rooms).length, bots: x.bots };
  },
};
// 봇의 지도는 서버가 켜질 때 한 번 만든다 (기획서 5-1, 0.7 ~ 1.7초). 처음에는 첫 봇을 앉힐 때 만들어, 방을 연 사람의 hello 안에서 서버
// 전체가 그만큼 멈췄다 (2026-11-12 5-4, harness/botsolo.mjs 의 첫 1초 틱 사이 380ms). 그리고 버리는 방에서 봇 셈을 데운다 (server/src/bots.js)
warmBots(plan, lobby.boxes);
const closed = { bad: 0, big: 0, fast: 0 }; // 장난으로 끊은 연결 수
// 게임 안 왕복 지연 (기획서 3-9): 서버가 연결마다 1초에 한 번 ping 을 보내고, 클라이언트(shared/net/connection.js)가 받자마자 pong 으로
// 답한다. 보낸 때부터 pong 을 읽은 때까지를 서버의 실제 시계로 잰다 (규칙 시간이 아니라 망을 재는 값). 클라이언트의 메인 스레드가
// 바빠 늦게 답한 몫도 들어간다: 사람이 겪는 늦음이 그렇다. 1초 기록에 자리마다 [수, 합, 가장 큰 것] 으로 남긴다
const PING_MS = 1000;
let rtts = {}; // 자리 번호 → [n, sum, max] (이번 1초)
let lost = 0; // 이번 1초에 '나가기'(bye)나 장난이 아닌데 끊긴 자리 수 (끊김)

// 배포 빌드 내주기 (--static). /r/<방 이름> 과 / 은 index.html. 폴더 밖은 내주지 않는다
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".glb": "model/gltf-binary", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json", ".svg": "image/svg+xml", ".m4a": "audio/mp4", ".ico": "image/x-icon" };
const http = createServer((req, res) => {
  if (ops.handle(req, res, opsArgs)) return; // 상태 화면 (/ops, /ops/status)
  if (!STATIC || req.method !== "GET") {
    res.writeHead(404);
    res.end();
    return;
  }
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }
  const room = path.match(/^\/r\/([^/]+)\/?$/);
  if (path === "/" || (room && ROOM_NAME.test(room[1]))) path = "/index.html";
  const file = join(STATIC, normalize(path));
  let size;
  try {
    if (!file.startsWith(STATIC + sep)) throw new Error("밖");
    size = statSync(file).size;
  } catch {
    res.writeHead(404);
    res.end();
    return;
  }
  // 이름에 해시가 붙은 빌드 파일(assets/)은 오래 두고, index.html 은 늘 새로 받는다
  const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store";
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-length": size, "cache-control": cache });
  createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server: http, path: "/ws", maxPayload: MAX_MESSAGE });
wss.on("connection", (ws) => {
  const conn = connect(
    lobby,
    (msg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg)),
    () => ws.close(4000, "replaced"),
    (code, why) => ws.close(code, why),
  );
  let windowStart = performance.now();
  let count = 0;
  let gone = false;
  const pings = new Map(); // 보낸 ping 번호 → 보낸 때
  let pingN = 0;
  const pinger = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return;
    pings.set(++pingN, performance.now());
    if (pings.size > 10) pings.delete(pings.keys().next().value);
    ws.send(`{"t":"ping","n":${pingN}}`);
  }, PING_MS);
  // 장난: 그 연결만 끊고 자리도 바로 지운다
  const reject = (why, code) => {
    if (gone) return;
    gone = true;
    closed[why] += 1;
    ops.error(why, conn.room?.name ?? null);
    disconnect(lobby, conn, { drop: true });
    ws.close(code, why);
  };
  ws.on("message", (data, isBinary) => {
    if (gone) return;
    const now = performance.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 0;
    }
    if (++count > MAX_PER_SECOND) return reject("fast", 1008);
    const text = isBinary ? null : data.toString();
    if (text && text.startsWith('{"t":"pong"')) {
      const sent = pings.get(Number(text.match(/"n":(\d+)/)?.[1]));
      if (sent != null && conn.seat) {
        const ms = now - sent;
        const r = (rtts[conn.seat.id] ??= [0, 0, 0]);
        r[0] += 1;
        r[1] += ms;
        r[2] = Math.max(r[2], ms);
        conn.seat.ping = Math.round(ms); // 점수판의 핑 (기획서 4-7, room.js 의 board)
      }
      return;
    }
    // 메시지를 처리하다 난 예외 (기획서 5-10): 그 연결만 끊고 서버는 돈다. 오류 기록에는 종류와 방 이름만 (메시지 글은 남기지 않는다)
    let r;
    try {
      r = isBinary ? "bad" : receive(lobby, conn, text);
    } catch (e) {
      ops.error("exception", conn.room?.name ?? null);
      console.error(JSON.stringify({ exception: String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ") }));
      if (!gone) {
        gone = true;
        disconnect(lobby, conn, { drop: true });
        ws.close(1011, "exception");
      }
      return;
    }
    if (r === "bad") reject("bad", 1007);
  });
  ws.on("close", () => {
    clearInterval(pinger);
    // 자리에 앉은 채로 닫혔으면 끊김 (나가기와 장난은 그 전에 자리를 비운다)
    if (!gone && conn.seat) lost += 1;
    gone = true;
    disconnect(lobby, conn);
  });
  // 너무 큰 메시지: ws 가 maxPayload 를 넘으면 이 오류를 내고 1009 로 닫는다. 서버 쪽 close 의 번호로는 가를 수 없다
  ws.on("error", (e) => e.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" && reject("big", 1009));
});
http.listen(PORT, HOST, () => console.log(JSON.stringify({ listening: http.address().port })));

// 서버의 게임 시계. 다음 틱까지 남은 시간만큼 쉬었다가 밀린 틱을 돌린다. 틱 사이 간격을 잰다 (--stats)
const clock = createClock();
// work: 가장 오래 걸린 틱 계산과 그 틱에 일어난 일의 수(workEvents), late: 깨기로 한 때보다 가장 늦게 깬 정도.
// 틱 사이가 벌어지면 서버 코드가 오래 걸렸는지(work, 그것도 일이 있었던 틱인지), 프로세스가 늦게 깼는지(late), GC 인지 가른다
// cause: 그 1초의 가장 긴 틱 사이 바로 그것의 까닭. 바로 앞 틱의 계산 시간과 일 수, 이 틱을 돌린 깸의 늦음.
// (1초 줄의 가장 큰 값끼리 견주면 늦은 틱의 계산은 앞 줄에, 그 때문에 벌어진 틱 사이는 다음 줄에 나뉘어 가르지 못한다. 2026-11-07)
const gaps = { n: 0, sum: 0, max: 0, work: 0, workEvents: 0, late: 0, cause: null };
let prevWork = 0;
const workTicks = []; // 이 1초의 틱마다 일 (99번째 백분위, 기획서 5-7 둘째 지시)
let prevWorkEvents = 0;
let wakeLate = 0;
// 하네스만 끼워 넣는 시험 길 (harness/slowtick.mjs, node --import 로만 들어온다. 배포에는 그 파일이 없다). --stats 없이는 읽지 않는다
const harnessHook = STATS ? globalThis[Symbol.for("hodlstrike.harness.afterRoomTick")] : undefined;
if (harnessHook) console.error("경고: 하네스의 틱 늦추기 길이 켜져 있다 (harness/slowtick.mjs). 시험에서만 쓴다");
if (testSeats()) console.error("경고: 하네스의 시험 자리 길이 켜져 있다 (harness/testseat.mjs). 들어갈 때 보낸 시작 자리를 받는다. 시험에서만 쓴다");
let lastTickAt = null;
// 틱 사이의 CPU (기획서 5-9 의 (가)): 틱 사이가 벌어졌을 때 그 사이 이 프로세스가 일을 더 했는지(코드 탓), 벽시계만 가고 CPU 를 쓰지
// 못했는지(프로세스 밖: 기계가 멈췄다) 가른다. process.cpuUsage 는 모든 스레드의 합이다 (GC 도우미 스레드도 든다). --stats 일 때만 잰다
const cpuNow = () => {
  const c = process.cpuUsage();
  return (c.user + c.system) / 1000;
};
let lastTickCpu = null;
let prevWorkCpu = 0;
const SLOW_GAP_MS = 25; // 이보다 벌어진 틱 사이는 모두 벽시계 시각과 함께 적는다 (기계 기록과 같은 시각으로 맞춘다)
let slowGaps = []; // [틱을 돈 때의 성능 시각, 틱 사이, 그 사이 CPU, 앞 틱의 계산 시간, 앞 틱의 CPU, 깨어남 늦음]
function onTick() {
  const t = performance.now();
  const c0 = STATS ? cpuNow() : 0;
  if (lastTickAt !== null) {
    const gap = t - lastTickAt;
    const gapCpu = STATS && lastTickCpu !== null ? c0 - lastTickCpu : null;
    gaps.n += 1;
    gaps.sum += gap;
    if (gap > gaps.max) Object.assign(gaps, { max: gap, cause: { prevWork, prevWorkEvents, late: wakeLate, gapCpu, prevWorkCpu, at: performance.timeOrigin + t } });
    if (STATS && gap > SLOW_GAP_MS && slowGaps.length < 50) slowGaps.push([t, gap, gapCpu, prevWork, prevWorkCpu, wakeLate]);
  }
  lastTickAt = t;
  lastTickCpu = c0;
  const events = stepLobby(lobby);
  harnessHook?.(events, lobby);
  const work = performance.now() - t;
  if (STATS) (workTicks.push(work), (prevWorkCpu = cpuNow() - c0));
  if (ADMIT) admitWork.push(work);
  if (work > gaps.work) Object.assign(gaps, { work, workEvents: events });
  prevWork = work;
  prevWorkEvents = events;
}
let timer = null;
let wakeAt = null;
function loop() {
  const now = performance.now();
  wakeLate = wakeAt === null ? 0 : now - wakeAt;
  gaps.late = Math.max(gaps.late, wakeLate);
  const alpha = advanceClock(clock, now, onTick);
  const wait = Math.max(1, Math.floor((1 - alpha) * TICK_SECONDS * 1000));
  wakeAt = performance.now() + wait;
  timer = setTimeout(loop, wait);
}
loop();

// 하네스가 읽는 기록 (docs/하네스.md 49.2). at 은 하네스와 맞추는 벽시계일 뿐 규칙 시간이 아니다
// 늘 켜 둔 서비스에서도 쓰므로(기획서 3-11, 서울 서버의 30분 판을 이 기록으로 잰다) 파일이 STATS_MAX 를 넘으면 '.1' 로 밀어 두고
// 새로 쓴다 (1초에 한 줄 300바이트 남짓, 8MB 면 7시간쯤. 바로 전 것 하나만 남긴다)
const STATS_MAX = 8 * 1024 * 1024;
let statsLines = 0;
const writeStat = (line) => {
  if (!STATS) return;
  if (++statsLines % 600 === 0) { // 규칙 숫자 아님: 기록 600줄마다 파일 크기를 본다 (harness/rounds.mjs 의 그물이 건너뛴다)
    try {
      if (statSync(STATS).size > STATS_MAX) renameSync(STATS, `${STATS}.1`);
    } catch {}
  }
  appendFile(STATS, `${JSON.stringify({ at: Date.now(), ...line })}\n`, () => {});
};
// 틱이 밀린 까닭을 가르려고 그 1초 동안의 GC 멈춤(가장 긴 것, 합)과 가장 긴 틱 사이가 언제였는지도 적는다
const gcs = { n: 0, sum: 0, max: 0, kinds: {} };
// GC 종류 (node:perf_hooks 의 NODE_PERFORMANCE_GC_*): minor 젊은 세대, major 전체, incremental 나눠 하는 표시, weakcb 약한 참조
const GC_KIND = { 1: "minor", 4: "major", 8: "incremental", 16: "weakcb" };
const gcRing = []; // 지난 3초의 GC [시작 성능 시각, 길이] (25ms 넘은 틱 사이에 든 GC 를 셈한다)
if (STATS) new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    gcs.n += 1;
    gcs.sum += e.duration;
    gcs.max = Math.max(gcs.max, e.duration);
    gcRing.push([e.startTime, e.duration, e.detail?.kind ?? e.kind]);
    const k = GC_KIND[e.detail?.kind ?? e.kind] ?? "other";
    gcs.kinds[k] = (gcs.kinds[k] ?? 0) + 1;
  }
  while (gcRing.length && gcRing[0][0] < performance.now() - 3000) gcRing.shift();
}).observe({ entryTypes: ["gc"] });
// 25ms 넘은 틱 사이들: [벽시계 시각 ms (틱을 돈 때), 틱 사이, 그 사이 CPU, 앞 틱 계산, 앞 틱 CPU, 깨어남 늦음, 그 사이에 든 GC ms]
const slowOut = () => {
  const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);
  const out = slowGaps.map(([t, gap, gapCpu, pw, pwc, late]) => {
    let gc = 0;
    const kinds = [];
    for (const [s, d, k] of gcRing) {
      const o = Math.min(t, s + d) - Math.max(t - gap, s);
      if (o > 0) (gc += o), kinds.push(GC_KIND[k] ?? k);
    }
    return [Math.round(performance.timeOrigin + t), r2(gap), r2(gapCpu), r2(pw), r2(pwc), r2(late), r2(gc), kinds.join(",")];
  });
  slowGaps = [];
  return out;
};
// 문턱의 잰 짐 (admit.js): 1초마다 이 프로세스의 CPU 몫 (vCPU 하나를 1) 과 그 1초의 틱 일 99번째
const admitWork = [];
let admitCpu = process.cpuUsage();
let admitAt = performance.now();
// 켜진 뒤 처음 ADMIT_WARM 초는 버린다 (2026-11-20 운영 배포: 맵과 충돌 상자를 세우는 첫 초의 CPU 가 잰 짐에 들어, 배포 확인의 방 열기가 busy 로 거절됐다)
const ADMIT_WARM = 3;
let admitWarm = ADMIT_WARM;
const admitTimer = ADMIT
  ? setInterval(() => {
      const c = process.cpuUsage(admitCpu);
      const now = performance.now();
      admitCpu = process.cpuUsage();
      if (admitWarm > 0) {
        admitWarm -= 1;
        admitWork.length = 0;
        admitAt = now;
        return;
      }
      const wt = admitWork.splice(0).sort((a, b) => a - b);
      noteLoad(lobby, (c.user + c.system) / 1000 / Math.max(1, now - admitAt), wt.length ? wt[Math.min(wt.length - 1, Math.floor(wt.length * 0.99))] : 0);
      admitAt = now;
    }, 1000)
  : null;
// 그 1초 동안 이 프로세스가 쓴 CPU 시간(ms)과 이 맥의 1분 부하 평균: 늦게 깼을 때 프로세스가 바빴는지, 기계가 바빴는지
let cpuLast = process.cpuUsage();
// 1초 기록은 늘 만든다 (상태 화면이 같은 줄을 보인다, 기획서 5-10). 파일에 쓰는 것은 --stats 일 때만
const statsTimer = setInterval(() => {
      const cpu = process.cpuUsage(cpuLast);
      cpuLast = process.cpuUsage();
      const { seats, connected, people, bots, rooms } = lobbyStats(lobby);
      const wt = workTicks.splice(0).sort((a, b) => a - b);
      const work99 = wt.length ? wt[Math.min(wt.length - 1, Math.floor(wt.length * 0.99))] : 0;
      const at = Date.now();
      const rec = { at, t: "tick", n: gaps.n, sum: gaps.sum, max: gaps.max, work: gaps.work, work99, roomWork: roomWork(lobby), workEvents: gaps.workEvents, late: gaps.late, cause: gaps.cause, cpuMs: (cpu.user + cpu.system) / 1000, slow: slowOut(), load1: loadavg()[0], seats, connected, people, bots, rooms, closed, gc: { ...gcs }, rtt: rtts, lost: lost + (lobby.silentLost ?? 0) };
      writeStat(rec);
      ops.second(rec, roomTable(lobby));
      lobby.silentLost = 0;
      // 문턱이 새 방을 줄이거나 돌려보낸 일 (admit.js): 1초 기록에 따로 한 줄씩
      for (const x of lobby.admitLog.splice(0)) writeStat({ t: "admit", ...x });
      // 폭탄전 라운드가 갈린 것 (기획서 4-1, docs/하네스.md 51). 방 이름과 결과만 적는다
      for (const r of (lobby.roundLog ?? []).splice(0)) writeStat({ t: "round", ...r });
      // 렉 보정의 한도를 넘어 되돌리지 않고 지금 상자로 판정한 발 (기획서 5-6): 방 이름, 자리 번호, 입력 번호, 되돌리려던 틱 수
      for (const r of (lobby.lagLog ?? []).splice(0)) writeStat({ t: "lag", ...r });
      rtts = {};
      lost = 0;
      Object.assign(gaps, { n: 0, sum: 0, max: 0, work: 0, workEvents: 0, late: 0, cause: null });
      Object.assign(gcs, { n: 0, sum: 0, max: 0, kinds: {} });
    }, 1000);
process.on("SIGUSR2", () => {
  if (!STATS) return;
  globalThis.gc?.();
  const m = process.memoryUsage();
  writeStat({ t: "mem", heapUsed: m.heapUsed, rss: m.rss, gc: typeof globalThis.gc === "function" });
});

function stop() {
  clearTimeout(timer);
  clearInterval(statsTimer);
  clearInterval(admitTimer);
  for (const ws of wss.clients) ws.close(1001, "서버를 끈다");
  wss.close();
  http.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
// 비우고 끝내기 (2026-11-19, 멈춤 없는 배포. server/deploy/switch.sh): 배포가 새 판을 다른 포트에 띄워 nginx 를 넘긴 뒤 옛 판에 SIGHUP 을
// 보낸다. 옛 판은 새로 오는 사람을 받지 않고 (nginx 가 보내지 않는다), 붙어 있는 사람이 모두 나가면 끝난다 (길어야 DRAIN_MAX_S).
// 끝날 때 종료 코드 0 이라 systemd 가 다시 켜지 않는다 (Restart=on-failure)
const DRAIN_MAX_S = 30 * 60;
process.on("SIGHUP", () => {
  if (lobby.draining) return;
  lobby.draining = true;
  const until = performance.now() + DRAIN_MAX_S * 1000;
  console.log(JSON.stringify({ draining: lobbyStats(lobby).connected }));
  setInterval(() => {
    if (lobbyStats(lobby).connected === 0 || performance.now() > until) stop();
  }, 1000);
});
