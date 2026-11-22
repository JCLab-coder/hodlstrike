// 봇 대 봇 워커 (기획서 5-2, docs/하네스.md 52.2): 걷는 봇 열(청랑 다섯, 적호 다섯)의 폭탄전 방 하나를 가상 시계로 돌려
// rounds 라운드를 끝낼 때까지 틱마다 정답과 견준다. botsense.mjs 가 워커 여럿으로 띄운다. lib.mjs 는 부르지 않는다.

import { parentPort, workerData } from "node:worker_threads";

import { createBombSession } from "./bomblib.mjs";
import { attachBot, botsTick, createJudge, loadSrc, readTables, trimSteps } from "./botsenselib.mjs";

const { root, docsRoot, rounds, seed, trace, timing } = workerData;
const mods = await loadSrc(root);
// 시간만 재는 워커: 다른 워커가 다 끝난 뒤 혼자, 깨끗한 힙에서 봇 열 방 하나를 timing 틱 (감각 셈 한 틱의 합)
if (timing) {
  const botMap = mods.MAP.buildBotMap(mods.plan);
  const people = Array.from({ length: 10 }, (_, k) => ({ name: `b${k}`, team: k % 2 ? "tiger" : "wolf" }));
  const s = createBombSession(mods.R, mods.P, mods.plan, people, { mode: "bomb", seed });
  s.bots.forEach((me, k) => attachBot(mods, botMap, me, { move: true, seed: seed * 100 + k }));
  const times = [];
  for (let k = 0; k < timing; k++) {
    s.step();
    times.push(botsTick(mods, s, s.bots).senseMs);
    if (k % 300 === 0) for (const me of s.bots) (me.steps.length = 0), (me.rounds.length = 0);
  }
  times.sort((a, b) => a - b);
  const pct = (p) => times[Math.min(times.length - 1, Math.ceil((p / 100) * times.length) - 1)];
  parentPort.postMessage({ ticks: times.length, p50: pct(50), p99: pct(99), max: times.at(-1) });
  process.exit(0);
}
const { params } = readTables(docsRoot);
const botMap = mods.MAP.buildBotMap(mods.plan);
const people = Array.from({ length: 10 }, (_, k) => ({ name: `b${k}`, team: k % 2 ? "tiger" : "wolf" }));
const s = createBombSession(mods.R, mods.P, mods.plan, people, { mode: "bomb", seed });
s.bots.forEach((me, k) => attachBot(mods, botMap, me, { move: true, seed: seed * 100 + k }));
const J = createJudge(mods, params, { keepTrace: trace });
const BIN = 0.005; // 감각 셈 한 틱의 ms 를 이 칸으로 모은다
const hist = new Uint32Array(Math.ceil(50 / BIN) + 1);
let worldMs = 0;
let ticks = 0;
let done = 0;
let lastKey = null;
let matchNo = 0;
let lastRound = 0;
const roundTicks = [];
let roundStart = 0;
while (done < rounds) {
  s.step();
  const { senseMs, worldMs: w } = botsTick(mods, s, s.bots);
  ticks++;
  worldMs += w;
  hist[Math.min(hist.length - 1, Math.floor(senseMs / BIN))]++;
  J.tick(s.room, s.bots.map((me) => ({ id: s.seat(me)?.id, seat: s.seat(me), pc: me.bot.pc, me })).filter((b) => b.seat), s.t);
  const m = s.room.match;
  if (m) {
    if (m.round < lastRound) matchNo++;
    lastRound = m.round;
    const key = `${matchNo}:${m.round}`;
    if (m.result && key !== lastKey) {
      lastKey = key;
      done++;
      roundTicks.push(s.t - roundStart);
      roundStart = s.t;
      J.keepTrace = false; // 첫 라운드만 그림에
    }
  }
  if (ticks % 300 === 0) {
    J.settle((me) => me.steps, s.room.tick);
    trimSteps(s.bots, s.t);
    for (const me of s.bots) me.rounds.length = Math.min(me.rounds.length, 0);
    // 이 판이 읽지 않는 받은 소식 칸은 비운다 (2026-11-22 5-13: snap 마다 봇 열이 snapRts 에, 입력마다 seqRt 에 한 칸씩 쌓여 1,000라운드 판이 메모리를 키웠다,
    // docs/하네스.md 52.2 '메모리')
    for (const me of s.bots) {
      for (const k of ["snapRts", "welcomes", "hits", "judged", "blinds", "spawns"]) if (me[k]) me[k].length = 0;
      me.seqRt?.clear(); // 보낸 입력 번호 → 방 시각 (bomblib.mjs). 짧은 장면 판만 읽는다. 틱마다 하나씩 쌓였다
    }
  }
}
// 판을 멈춘 틱 둘레(마지막 6틱)의 소리는 snap 이 아직 나가기 전이라 견주지 않는다 (2026-11-12 5-3: Infinity 로 견줘 14개를 '크기 0' 으로 셌다)
J.settle((me) => me.steps, s.room.tick);
const unsettled = J.pending.length;
parentPort.postMessage({
  seed,
  rounds: done,
  ticks,
  worldMs,
  hist: Array.from(hist),
  J: { seen: J.seen, through: J.through, outside: J.outside, flash: J.flash, streaks: J.streaks, missed: J.missed, heard: J.heard, silent: J.silent, dirOff: J.dirOff, memOff: J.memOff, memEvents: J.memEvents, memAfter: J.memAfter },
  bad: J.bad.slice(0, 200),
  trace: trace ? J.trace.filter((x) => x.t % 6 === 0) : null, // 틱으로 줄인다 (칸 차례로 줄이면 봇 열 가운데 짝수 번만 남았다)
});
