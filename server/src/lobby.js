// 로비: 방들, 연결, 다시 붙는 token, 방 이름 (기획서 3-4). 연결(conn)은 소켓 하나, 자리(seat)는 방 안의 사람 하나다.
// 들어오기(hello)는 닉네임과 함께 새 방을 열거나(create) 방 이름(room)으로 들어간다. 방 이름은 서버가 짓는 6자로 링크 /r/<방 이름>.
// 사람이 없는 방은 ROOM_EMPTY_SECONDS 뒤 지운다 (서버 게임 시계). 시계와 소켓은 모른다: main.js 가 실제 시계로, 하네스가 가상 시계로 부른다.

import { randomInt, randomUUID } from "node:crypto";

import { ticks } from "../../shared/config.js";
import { buildColliders } from "../../shared/sim/collision.js";
import { CHAT_PER_SECOND, MODES, PROTOCOL, ROOM_EMPTY_SECONDS, ROOM_MAX, ROOM_NAME, TEAMS, readMessage, validChat, validName, wireInput } from "../../shared/net/protocol.js";
import { addSeat, createRoom, pickTeam, pushInput, removeSeat, roster, setTeam, stepRoom, welcome } from "./room.js";

const MAX_ROOMS = 256; // 서버 하나의 방 상한 (빈 방 포함)
const EMPTY_TICKS = ticks(ROOM_EMPTY_SECONDS);
const CHAT_WINDOW = ticks(1); // 채팅 빠르기를 세는 창 (서버 게임 시계)
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // 헷갈리는 글자(i, l, o, 0, 1)를 뺀 31자. 6자면 8억 가지

export function createLobby({ plan, map, seed = 1 }) {
  // 충돌 상자는 평면도에서 한 번만 만들어 모든 방과 자리가 나눠 쓴다 (2026-11-07 자리마다 만들면 틱이 102.8ms 로 밀렸다)
  return { plan, map, seed, boxes: buildColliders(plan), tick: 0, nextId: 1, rooms: new Map(), byToken: new Map() };
}

// 새 연결. send(메시지 객체) 로 그 연결에 보내고, kick() 은 그 연결을 서버 쪽에서 닫는다 (같은 자리로 새 연결이 들어왔을 때)
export function connect(lobby, send, kick = () => {}) {
  return { send, kick, seat: null, room: null };
}

// 연결이 끊겼다. drop: 자리를 비워 두지 않고 바로 지운다 ('bye', 장난)
export function disconnect(lobby, conn, { drop = false } = {}) {
  const { seat, room } = conn;
  conn.seat = null;
  conn.room = null;
  if (!seat || seat.conn !== conn) return;
  seat.conn = null;
  seat.queue.length = 0;
  seat.lastSeq = seat.appliedSeq; // 다시 붙으면 쓴 것 다음부터 받는다
  seat.buffering = true; // 아직 보내지 못한 입력 차례(applied)는 남겨 다시 붙은 뒤 첫 snap 에 싣는다
  room.rosterDirty = true;
  if (drop) dropSeat(lobby, room, seat);
  else seat.goneTick = room.tick;
}

// 하네스의 시험 자리 길이 켜졌는가 (harness/testseat.mjs, node --import 로만 들어온다. 배포에는 그 파일이 없다)
export const testSeats = () => globalThis[Symbol.for("hodlstrike.harness.testSeats")] === true;
// 하네스의 폭탄 시험 길이 켜졌는가 (harness/testbomb.mjs, 같은 길. 기획서 4-1). 꺼져 있으면 testbomb 메시지를 읽지 않는다
export const testBombs = () => globalThis[Symbol.for("hodlstrike.harness.testBomb")] === true;

function dropSeat(lobby, room, seat) {
  removeSeat(room, seat);
  lobby.byToken.delete(seat.token);
}

// 받은 글자 하나. "bad": 읽지 못하는 메시지 (그 연결을 끊는다), "ignored": 읽었지만 쓸 수 없다 (버린다), "ok"
export function receive(lobby, conn, text) {
  const msg = readMessage(text);
  if (!msg) return "bad";
  if (msg.t === "hello") return hello(lobby, conn, msg);
  const { seat, room } = conn;
  if (!seat) return "ignored";
  if (msg.t === "input") {
    if (!Number.isInteger(msg.seq) || msg.seq <= seat.lastSeq || !msg.input || typeof msg.input !== "object") return "ignored";
    pushInput(seat, msg.seq, wireInput(msg.input));
    return "ok";
  }
  if (msg.t === "team") {
    if (!TEAMS.includes(msg.team) || msg.team === seat.team) return "ignored";
    if (pickTeam(room, msg.team) !== msg.team) {
      conn.send({ t: "error", code: "teamfull", reason: "그 팀이 꽉 찼다" });
      return "ignored";
    }
    setTeam(room, seat, msg.team);
    conn.send(welcome(room, seat, false));
    return "ok";
  }
  if (msg.t === "chat") return chat(lobby, conn, msg);
  if (msg.t === "testbomb" && testBombs() && room.match && (msg.act === "plant" || msg.act === "defuse")) {
    room.testBomb.push({ seat, act: msg.act });
    return "ok";
  }
  if (msg.t === "bye") {
    disconnect(lobby, conn, { drop: true });
    return "ok";
  }
  return "ignored";
}

const refuse = (conn, code, reason) => {
  conn.send({ t: "error", code, reason });
  return "ignored";
};

function hello(lobby, conn, msg) {
  if (conn.seat) return refuse(conn, "protocol", "이미 들어왔다");
  if (msg.protocol !== PROTOCOL) return refuse(conn, "protocol", `규약 판이 다르다 (서버 ${PROTOCOL})`);
  // 다시 붙기: 같은 token 의 자리가 남아 있으면 그 자리로. 옛 연결이 아직 붙어 있으면(끊긴 것을 서버가 아직 모름) 그것을 닫는다
  const old = typeof msg.resume === "string" ? lobby.byToken.get(msg.resume) : null;
  if (old) {
    const { seat, room } = old;
    if (seat.conn) {
      // 서버가 끊긴 것을 모르는 사이에 다시 붙었다: 이것도 끊김이다 (main.js 의 1초 기록 lost)
      lobby.silentLost = (lobby.silentLost ?? 0) + 1;
      const prev = seat.conn;
      disconnect(lobby, prev);
      prev.kick();
    }
    seat.conn = conn;
    seat.goneTick = null;
    Object.assign(conn, { seat, room });
    room.rosterDirty = true;
    conn.send(welcome(room, seat, true));
    return "ok";
  }
  const name = validName(msg.name);
  if (!name) return refuse(conn, "badname", "닉네임은 1 ~ 12자, 보이지 않는 글자 없이");
  let room;
  if (msg.create === true) {
    if (lobby.rooms.size >= MAX_ROOMS) return refuse(conn, "busy", "서버에 방이 너무 많다");
    // 판: 폭탄전(bomb) 을 고르지 않으면 자유롭게 노는 방 (기획서 4-1)
    const mode = MODES.includes(msg.mode) ? msg.mode : MODES[0];
    room = createRoom({ name: newRoomName(lobby), plan: lobby.plan, map: lobby.map, seed: lobby.seed + lobby.rooms.size, boxes: lobby.boxes, mode });
    lobby.rooms.set(room.name, room);
  } else {
    room = typeof msg.room === "string" && ROOM_NAME.test(msg.room) ? lobby.rooms.get(msg.room) : null;
    if (!room) return refuse(conn, "noroom", "그런 방이 없다");
  }
  const team = room.seats.size < ROOM_MAX ? pickTeam(room, msg.team) : null;
  if (!team) return refuse(conn, "full", "방이 꽉 찼다");
  const id = lobby.nextId++;
  const tick = Number.isInteger(msg.tick) && msg.tick >= 0 && msg.tick < 1e9 ? msg.tick : 0;
  // 시작 자리는 서버가 정한다. 들어갈 때 보낸 spawn 은 하네스가 서버를 띄울 때만 끼워 넣는 길(harness/testseat.mjs)에서만 받는다
  const spawn = testSeats() && typeof msg.spawn === "string" ? msg.spawn : null;
  const seat = addSeat(room, { id, token: randomUUID(), name, team, conn, spawn, tick });
  lobby.byToken.set(seat.token, { seat, room });
  Object.assign(conn, { seat, room });
  conn.send(welcome(room, seat, false));
  conn.send(roster(room));
  return "ok";
}

// 채팅 (기획서 3-5): 틱을 기다리지 않고 받는 대로 방 사람에게 보낸다 (팀 채팅은 보낸 사람과 같은 팀에게만, 보낸 사람 자신도 받는다).
// 끊겨 비워 둔 자리에는 보내지 않는다. 1초(게임 시계)에 CHAT_PER_SECOND 줄을 넘으면 그 줄은 거절한다
function chat(lobby, conn, msg) {
  const { seat, room } = conn;
  const text = validChat(msg.text);
  if (!text) return refuse(conn, "chattext", "채팅은 1 ~ 120자");
  seat.chatTicks = (seat.chatTicks ?? []).filter((t) => lobby.tick - t < CHAT_WINDOW);
  if (seat.chatTicks.length >= CHAT_PER_SECOND) return refuse(conn, "chatfast", "채팅을 너무 빨리 보냈다");
  seat.chatTicks.push(lobby.tick);
  const scope = msg.team === true ? "team" : "all";
  const line = { t: "chat", from: seat.id, name: seat.name, team: seat.team, scope, text };
  for (const s of room.seats.values()) if (s.conn && (scope === "all" || s.team === seat.team)) s.conn.send(line);
  return "ok";
}

function newRoomName(lobby) {
  for (;;) {
    const name = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    if (!lobby.rooms.has(name)) return name;
  }
}

// 게임 시계 한 틱: 방마다 한 틱. 사람이 없어진 지 EMPTY_TICKS 가 지난 방은 지운다. 이 틱에 일어난 일의 수를 돌려준다
export function stepLobby(lobby) {
  let count = 0;
  for (const room of [...lobby.rooms.values()]) {
    const before = new Set(room.seats.values());
    count += stepRoom(room);
    // 비워 둔 자리가 시간이 다 되어 지워졌으면 token 도 지운다
    for (const s of before) if (!room.seats.has(s.id)) lobby.byToken.delete(s.token);
    if (room.roundLog?.length) for (const r of room.roundLog.splice(0)) (lobby.roundLog ??= []).push({ room: room.name, ...r });
    if (room.seats.size === 0 && room.tick - room.emptySince >= EMPTY_TICKS) lobby.rooms.delete(room.name);
  }
  lobby.tick += 1;
  return count;
}

// 하네스의 서버 기록용: 방마다 자리 수
export function lobbyStats(lobby) {
  let seats = 0;
  let connected = 0;
  const rooms = {};
  for (const room of lobby.rooms.values()) {
    rooms[room.name] = room.seats.size;
    seats += room.seats.size;
    for (const s of room.seats.values()) if (s.conn) connected += 1;
  }
  return { seats, connected, rooms };
}
