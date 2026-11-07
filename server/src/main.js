// 게임 서버 (기획서 3-1, 3-3). 웹소켓(ws)으로 사람을 받아 방(room.js)에 넣고, 서버의 게임 시계로 틱을 진행시킨다.
// 규칙 시간은 이 시계의 틱으로만 잰다 (CLAUDE.md 3번). 실제 시간은 '이번에 틱을 몇 번 돌릴지' 정하는 데만 쓴다 (shared/clock.js).
//
//   cd server && npm start                         # 127.0.0.1:4510
//   PORT=0 node server/src/main.js                 # 빈 포트. 듣기 시작하면 표준 출력에 {"listening":포트} 한 줄
//   node --expose-gc src/main.js --stats 파일      # 하네스: 1초마다 틱 간격과 자리 수를, SIGUSR2 를 받으면 gc 뒤 메모리를 그 파일에 한 줄씩
//
// 한 연결의 장난은 그 연결만 끊는다 (기획서 3-3): 읽지 못하는 메시지, MAX_MESSAGE 넘는 메시지, 1초에 MAX_PER_SECOND 넘는 메시지.
// 비밀값(키, 계정 정보)은 읽지도 출력하지도 않는다 (CLAUDE.md 9번). 기록에 IP 주소와 token 을 남기지 않는다.

import { appendFile, readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { PerformanceObserver } from "node:perf_hooks";
import { WebSocketServer } from "ws";

import { advanceClock, createClock } from "../../shared/clock.js";
import { TICK_SECONDS } from "../../shared/config.js";
import { MAX_MESSAGE, MAX_PER_SECOND } from "../../shared/net/protocol.js";
import { connect, createRoom, disconnect, receive, stepRoom } from "./room.js";

const PORT = Number(process.env.PORT ?? 4510);
const HOST = process.env.HOST ?? "127.0.0.1"; // 같은 와이파이에 여는 것은 기획서 3-9
const MAP = "byeotgol";
const STATS = process.argv.includes("--stats") ? process.argv[process.argv.indexOf("--stats") + 1] : null;

const plan = JSON.parse(readFileSync(new URL(`../../maps/${MAP}.json`, import.meta.url), "utf8"));
const room = createRoom({ plan, map: MAP, seed: 1 });
const closed = { bad: 0, big: 0, fast: 0 }; // 장난으로 끊은 연결 수

const wss = new WebSocketServer({ host: HOST, port: PORT, maxPayload: MAX_MESSAGE });
wss.on("connection", (ws) => {
  const conn = connect(
    room,
    (msg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg)),
    () => ws.close(4000, "replaced"),
  );
  let windowStart = performance.now();
  let count = 0;
  let gone = false;
  // 장난: 그 연결만 끊고 자리도 바로 지운다
  const reject = (why, code) => {
    if (gone) return;
    gone = true;
    closed[why] += 1;
    disconnect(room, conn, { drop: true });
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
    if (isBinary || receive(room, conn, data.toString()) === "bad") reject("bad", 1007);
  });
  ws.on("close", () => {
    gone = true;
    disconnect(room, conn);
  });
  // 너무 큰 메시지: ws 가 maxPayload 를 넘으면 이 오류를 내고 1009 로 닫는다. 서버 쪽 close 의 번호로는 가를 수 없다
  ws.on("error", (e) => e.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" && reject("big", 1009));
});
wss.on("listening", () => console.log(JSON.stringify({ listening: wss.address().port })));

// 서버의 게임 시계. 다음 틱까지 남은 시간만큼 쉬었다가 밀린 틱을 돌린다. 틱 사이 간격을 잰다 (--stats)
const clock = createClock();
// work: 가장 오래 걸린 틱 계산과 그 틱에 일어난 일의 수(workEvents), late: 깨기로 한 때보다 가장 늦게 깬 정도.
// 틱 사이가 벌어지면 서버 코드가 오래 걸렸는지(work, 그것도 일이 있었던 틱인지), 프로세스가 늦게 깼는지(late), GC 인지 가른다
// cause: 그 1초의 가장 긴 틱 사이 바로 그것의 까닭. 바로 앞 틱의 계산 시간과 일 수, 이 틱을 돌린 깸의 늦음.
// (1초 줄의 가장 큰 값끼리 견주면 늦은 틱의 계산은 앞 줄에, 그 때문에 벌어진 틱 사이는 다음 줄에 나뉘어 가르지 못한다. 2026-11-07)
const gaps = { n: 0, sum: 0, max: 0, work: 0, workEvents: 0, late: 0, cause: null };
let prevWork = 0;
let prevWorkEvents = 0;
let wakeLate = 0;
// 하네스만 끼워 넣는 시험 길 (harness/slowtick.mjs, node --import 로만 들어온다. 배포에는 그 파일이 없다). --stats 없이는 읽지 않는다
const harnessHook = STATS ? globalThis[Symbol.for("hodlstrike.harness.afterRoomTick")] : undefined;
if (harnessHook) console.error("경고: 하네스의 틱 늦추기 길이 켜져 있다 (harness/slowtick.mjs). 시험에서만 쓴다");
let lastTickAt = null;
function onTick() {
  const t = performance.now();
  if (lastTickAt !== null) {
    const gap = t - lastTickAt;
    gaps.n += 1;
    gaps.sum += gap;
    if (gap > gaps.max) Object.assign(gaps, { max: gap, cause: { prevWork, prevWorkEvents, late: wakeLate } });
  }
  lastTickAt = t;
  const events = stepRoom(room);
  harnessHook?.(events);
  const work = performance.now() - t;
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
const writeStat = (line) => STATS && appendFile(STATS, `${JSON.stringify({ at: Date.now(), ...line })}\n`, () => {});
// 틱이 밀린 까닭을 가르려고 그 1초 동안의 GC 멈춤(가장 긴 것, 합)과 가장 긴 틱 사이가 언제였는지도 적는다
const gcs = { n: 0, sum: 0, max: 0 };
if (STATS) new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    gcs.n += 1;
    gcs.sum += e.duration;
    gcs.max = Math.max(gcs.max, e.duration);
  }
}).observe({ entryTypes: ["gc"] });
// 그 1초 동안 이 프로세스가 쓴 CPU 시간(ms)과 이 맥의 1분 부하 평균: 늦게 깼을 때 프로세스가 바빴는지, 기계가 바빴는지
let cpuLast = process.cpuUsage();
const statsTimer = STATS
  ? setInterval(() => {
      const cpu = process.cpuUsage(cpuLast);
      cpuLast = process.cpuUsage();
      const connected = [...room.seats.values()].filter((s) => s.conn).length;
      writeStat({ t: "tick", n: gaps.n, sum: gaps.sum, max: gaps.max, work: gaps.work, workEvents: gaps.workEvents, late: gaps.late, cause: gaps.cause, cpuMs: (cpu.user + cpu.system) / 1000, load1: loadavg()[0], seats: room.seats.size, connected, closed, gc: { ...gcs } });
      Object.assign(gaps, { n: 0, sum: 0, max: 0, work: 0, workEvents: 0, late: 0, cause: null });
      Object.assign(gcs, { n: 0, sum: 0, max: 0 });
    }, 1000)
  : null;
process.on("SIGUSR2", () => {
  if (!STATS) return;
  globalThis.gc?.();
  const m = process.memoryUsage();
  writeStat({ t: "mem", heapUsed: m.heapUsed, rss: m.rss, gc: typeof globalThis.gc === "function" });
});

function stop() {
  clearTimeout(timer);
  clearInterval(statsTimer);
  for (const ws of wss.clients) ws.close(1001, "서버를 끈다");
  wss.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
