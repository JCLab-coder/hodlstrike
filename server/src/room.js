// 방 하나: 들어온 사람마다 자리(seat) 하나에 sim 한 판을 들고, 서버의 게임 시계가 틱을 넘길 때마다(stepRoom) 줄 선 입력을 하나씩 넣는다.
// 판정은 모두 여기 sim(shared/sim, 클라이언트와 같은 파일)이 정한다. 클라이언트는 입력만 보낸다 (기획서 3-1).
// 아직 한 판에 한 사람이다. 여럿이 한 판에 들어가는 것은 기획서 3-6.
// 시계와 소켓은 모른다: 실제 서버(main.js)는 실제 시계로, 하네스(harness/simsync.mjs)는 가상 시계로 stepRoom 을 부른다.
//
// 연결과 자리 (기획서 3-3): 연결(conn)은 소켓 하나, 자리(seat)는 사람 하나다. 연결이 끊겨도 자리는 SEAT_HOLD_SECONDS 동안 남고,
// 그동안 그 판은 멈춰 있다 (몸, 체력, 탄 그대로). 같은 token 으로 다시 붙으면 그 자리로 돌아간다. 'bye' 를 보내고 나가거나
// 장난(깨진 메시지, 너무 잦은 메시지)으로 끊긴 자리는 바로 지운다.

import { randomUUID } from "node:crypto";

import { TICK_RATE, ticks } from "../../shared/config.js";
import { buildColliders } from "../../shared/sim/collision.js";
import { createGame, stepGame } from "../../shared/sim/game.js";
import { tickDigest } from "../../shared/sim/digest.js";
import { PROTOCOL, SEAT_HOLD_SECONDS, heldInput, neutralInput, readMessage, wireInput } from "../../shared/net/protocol.js";

const MAX_QUEUE = 120; // 줄 선 입력이 이보다 많으면(2초 치) 오래된 것부터 버린다
const MAX_SEATS = 256; // 방 하나의 자리 상한 (끊겨서 비워 둔 자리 포함). 방마다 10명은 기획서 3-4
const HOLD_TICKS = ticks(SEAT_HOLD_SECONDS);

export function createRoom({ plan, map, seed = 1 }) {
  // 충돌 상자는 평면도에서 한 번만 만들어 모든 자리가 나눠 쓴다. 자리마다 만들면 들어올 때마다 서버 틱이 수십 ms 멈추고
  // 자리마다 수 MB 를 따로 든다 (2026-11-07 netbots 에서 열 명이 한꺼번에 들어오자 틱 사이가 102.8ms)
  return { plan, map, seed, boxes: buildColliders(plan), tick: 0, nextId: 1, seats: new Map(), byToken: new Map() };
}

// 새 연결. send(메시지 객체) 로 그 연결에 보내고, kick() 은 그 연결을 서버 쪽에서 닫는다 (같은 자리로 새 연결이 들어왔을 때)
export function connect(room, send, kick = () => {}) {
  return { send, kick, seat: null };
}

// 연결이 끊겼다. drop: 자리를 비워 두지 않고 바로 지운다 ('bye', 장난)
export function disconnect(room, conn, { drop = false } = {}) {
  const seat = conn.seat;
  conn.seat = null;
  if (!seat || seat.conn !== conn) return;
  seat.conn = null;
  seat.queue.length = 0;
  seat.lastSeq = seat.appliedSeq; // 다시 붙으면 쓴 것 다음부터 받는다
  if (drop) removeSeat(room, seat);
  else seat.goneTick = room.tick;
}

function removeSeat(room, seat) {
  room.seats.delete(seat.id);
  room.byToken.delete(seat.token);
}

// 받은 글자 하나. "bad": 읽지 못하는 메시지 (그 연결을 끊는다), "ignored": 읽었지만 쓸 수 없다 (버린다), "ok"
export function receive(room, conn, text) {
  const msg = readMessage(text);
  if (!msg) return "bad";
  if (msg.t === "hello") return hello(room, conn, msg);
  const seat = conn.seat;
  if (!seat) return "ignored";
  if (msg.t === "input") {
    if (!Number.isInteger(msg.seq) || msg.seq <= seat.lastSeq || !msg.input || typeof msg.input !== "object") return "ignored";
    seat.lastSeq = msg.seq;
    seat.queue.push({ seq: msg.seq, input: wireInput(msg.input) });
    if (seat.queue.length > MAX_QUEUE) seat.queue.shift();
    return "ok";
  }
  if (msg.t === "bye") {
    disconnect(room, conn, { drop: true });
    return "ok";
  }
  return "ignored";
}

function hello(room, conn, msg) {
  if (conn.seat || msg.protocol !== PROTOCOL) {
    conn.send({ t: "error", reason: conn.seat ? "이미 들어왔다" : `규약 판이 다르다 (서버 ${PROTOCOL})` });
    return "ignored";
  }
  // 다시 붙기: 같은 token 의 자리가 남아 있으면 그 자리로. 옛 연결이 아직 붙어 있으면(끊긴 것을 서버가 아직 모름) 그것을 닫는다
  const old = typeof msg.resume === "string" ? room.byToken.get(msg.resume) : null;
  if (old) {
    if (old.conn) {
      const prev = old.conn;
      disconnect(room, prev);
      prev.kick();
    }
    old.conn = conn;
    old.goneTick = null;
    conn.seat = old;
    conn.send(welcome(room, old, true));
    return "ok";
  }
  if (room.seats.size >= MAX_SEATS) {
    conn.send({ t: "error", reason: "자리가 없다" });
    return "ignored";
  }
  const id = room.nextId++;
  const spawn = room.plan.spawns.find((s) => s.id === msg.spawn)?.id ?? room.plan.spawns[0].id;
  // 시드는 서버가 정한다 (퍼짐, 되쏘는 과녁의 난수). 클라이언트도 같은 sim 을 돌릴 수 있게 알려 준다
  const seed = (room.seed + id - 1) >>> 0;
  const game = createGame(room.plan, seed, spawn, room.boxes);
  const seat = { id, token: randomUUID(), seed, spawn, conn, game, queue: [], last: neutralInput(game.player.yaw), lastSeq: -1, appliedSeq: -1, lastDigest: null, goneTick: null };
  room.seats.set(id, seat);
  room.byToken.set(seat.token, seat);
  conn.seat = seat;
  conn.send(welcome(room, seat, false));
  return "ok";
}

function welcome(room, seat, resumed) {
  return { t: "welcome", protocol: PROTOCOL, id: seat.id, token: seat.token, resumed, map: room.map, seed: seat.seed, spawn: seat.spawn, tickRate: TICK_RATE, tick: seat.game.tick, ack: seat.appliedSeq, digest: seat.lastDigest };
}

// 게임 시계 한 틱: 붙어 있는 자리마다 줄 선 입력 하나(없으면 지난 입력을 들고 간다)로 sim 을 돌리고 결과를 알린다.
// 끊긴 자리의 판은 멈춰 두고, 끊긴 지 HOLD_TICKS 가 지나면 지운다. 이 틱에 일어난 일의 수를 돌려준다 (서버 기록용)
export function stepRoom(room) {
  let count = 0;
  for (const seat of [...room.seats.values()]) {
    if (!seat.conn) {
      if (room.tick - seat.goneTick >= HOLD_TICKS) removeSeat(room, seat);
      continue;
    }
    const next = seat.queue.shift();
    const input = next ? next.input : heldInput(seat.last);
    seat.last = input;
    if (next) seat.appliedSeq = next.seq;
    const tick = seat.game.tick;
    const events = stepGame(seat.game, input);
    count += events.length;
    seat.lastDigest = tickDigest(seat.game, events);
    seat.conn.send({ t: "tick", tick, seq: next ? next.seq : null, digest: seat.lastDigest });
  }
  room.tick += 1;
  return count;
}
