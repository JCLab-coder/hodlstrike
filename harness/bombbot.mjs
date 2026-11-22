// 서울 10명 라운드 판의 가짜 플레이어 하나 (기획서 4-9, docs/하네스.md 51.9). 워커 스레드 하나에서 돈다: 진짜 사람이 저마다 자기
// 브라우저를 쓰듯 (3-6 의 syncbot.mjs 와 같은 까닭). 처음에는 여덟을 크롬을 부리는 본 스레드에서 돌렸더니, 본 스레드가 한 번 1.26초 멈춘
// 사이 여덟의 ping 답이 함께 1초 늦고 밀린 틱 46을 버렸다 (2026-11-10 서울 판. 서버 틱과 크롬 두 창의 왕복은 그대로였다).
// 하는 일: 클라이언트와 같은 연결 모듈로 붙어(ping 에 답한다) 틱마다 입력을 내 판(predict.js)에 먼저 넣고 보내고, snap 으로 맞춘다.
// 입력은 harness/bombplay.mjs 의 라운드 대본과 역할로. 본 스레드로 보내는 것: 들어옴(id, 방), 연결 상태, 끝의 기록.

import { parentPort, workerData } from "node:worker_threads";

import { PROTOCOL, decodeOther, wireInput } from "../shared/net/protocol.js";
import { createConnection } from "../shared/net/connection.js";
import { createPredictor } from "../shared/net/predict.js";
import { nearBodies } from "../shared/sim/versus.js";
import { PLAN, botInput, freeRole, roleOf } from "./bombplay.mjs";

const { i, team, where, url, name, free } = workerData;
const ROLE = free ? freeRole : roleOf; // free: 대본 없는 판 (기획서 5-12, harness/seoulopen.mjs)
const b = { i, team, id: null, pred: null, seq: 0, r: null, players: [], others: [], retries: 0, seqRt: new Map(), firstUse: null, useStart: [], tick: 0, fightAt: 0, roundLog: [] };
b.conn = createConnection({
  url,
  hello: () => ({ t: "hello", protocol: PROTOCOL, name, team, ...where }),
  onStatus: (st) => {
    if (st === "retry") b.retries += 1;
    parentPort.postMessage({ t: "status", open: st === "open" });
  },
  onMessage: (m) => {
    if (m.t === "welcome") {
      b.id = m.id;
      if (!m.resumed || !b.pred) b.pred = createPredictor({ plan: PLAN, welcome: m });
      if (m.round) b.r = m.round;
      b.path = null;
      parentPort.postMessage({ t: "welcome", id: m.id, room: m.room });
    } else if (m.t === "round") {
      if (m.phase === "fight" && b.r?.phase !== "fight") b.fightAt = b.tick;
      b.r = m;
      if (i === 0) b.roundLog.push(m);
    } else if (m.t === "roster") b.players = m.players;
    else if (m.t === "snap" && b.pred) {
      b.pred.onSnap(m);
      const n = (m.applied ?? []).length;
      (m.applied ?? []).forEach((seq, k) => seq != null && b.seqRt.set(seq, m.rt - (n - 1) + k));
      b.others = (m.others ?? []).map(decodeOther);
    }
  },
});

// 60Hz 펌프. 이 스레드가 멈췄다 돌아오면 밀린 틱을 30 까지만 보낸다 (서버는 1초에 120개를 넘긴 연결을 끊는다)
const t0 = performance.now();
let ticks = 0;
let last = t0;
let worst = 0;
let skipped = 0;
const pump = setInterval(() => {
  const now = performance.now();
  worst = Math.max(worst, now - last);
  last = now;
  const due = Math.floor(((now - t0) / 1000) * 60);
  if (due - ticks > 30) (skipped += due - ticks - 30), (ticks = due - 30);
  while (ticks < due) {
    ticks += 1;
    b.tick = ticks;
    if (!b.pred || !b.conn.open) continue;
    const input = botInput(b, ROLE);
    if (input.use) {
      if (b.firstUse == null) (b.firstUse = b.seq), b.useStart.push(b.seq);
    } else b.firstUse = null;
    b.pred.local(b.seq, input, nearBodies(b.pred.game.player, b.others));
    b.conn.send({ t: "input", seq: b.seq, input: wireInput(input) });
    b.seq += 1;
  }
}, 4);

parentPort.on("message", (m) => {
  if (m.t !== "stop") return;
  clearInterval(pump);
  const open = b.conn.open;
  b.conn.close(); // 나가기 (bye)
  parentPort.postMessage({ t: "done", open, retries: b.retries, stucks: b.stucks ?? 0, uses: b.useStart.map((q) => [q, b.seqRt.get(q) ?? null]), roundLog: b.roundLog, worstMs: +worst.toFixed(1), skipped });
  setTimeout(() => process.exit(0), 300);
});
