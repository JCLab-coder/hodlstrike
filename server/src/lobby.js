// 로비: 방들, 연결, 다시 붙는 token, 방 이름 (기획서 3-4). 연결(conn)은 소켓 하나, 자리(seat)는 방 안의 사람 하나다.
// 들어오기(hello)는 닉네임과 함께 새 방을 열거나(create) 방 이름(room)으로 들어간다. 방 이름은 서버가 짓는 6자로 링크 /r/<방 이름>.
// 사람이 없는 방은 ROOM_EMPTY_SECONDS 뒤 지운다 (서버 게임 시계). 시계와 소켓은 모른다: main.js 가 실제 시계로, 하네스가 가상 시계로 부른다.

import { randomInt, randomUUID } from "node:crypto";

import { ticks } from "../../shared/config.js";
import { BOMB, ruleTicks } from "../../shared/rules.js";
import { buildColliders } from "../../shared/sim/collision.js";
import { BOT_LEVELS, BOT_LEVEL_DEFAULT, CHAT_PER_SECOND, DEVICE, MODES, REPORT_PER_MINUTE, PROTOCOL, ROOM_EMPTY_SECONDS, ROOM_LIST_MAX, ROOM_MAX, ROOM_NAME, SNAP_TICKS, TEAMS, TEAM_MAX, readMessage, validChat, validName, validReason, wireInput } from "../../shared/net/protocol.js";
import { addSeat, createRoom, hostOf, pickPrimary, pickTeam, pushInput, removeSeat, roster, setTeam, stepRoom, welcome } from "./room.js";
import { addBot, dropBotsIfAlone, fillRoom, pickHumanTeam, removeBot, stepBots } from "./bots.js";
import { admitRoom, fillFor } from "./admit.js";
import { filterChat } from "./chatfilter.js";

const MAX_ROOMS = 256; // 서버 하나의 방 상한 (빈 방 포함)
const EMPTY_TICKS = ticks(ROOM_EMPTY_SECONDS);
const CHAT_WINDOW = ticks(1); // 채팅 빠르기를 세는 창 (서버 게임 시계)
const REPORT_WINDOW = ticks(60); // 신고 빠르기를 세는 창 (서버 게임 시계, 기획서 5-10)
const CHAT_KEEP = 5; // 신고에 싣는 받은 사람의 마지막 채팅 줄 수
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // 헷갈리는 글자(i, l, o, 0, 1)를 뺀 31자. 6자면 8억 가지
// '아무 방이나' (기획서 5-11): 들어간 사람이 움직일 수 있기까지 이보다 오래 남은 방은 고르지 않는다 (30초 가운데 페이지와 연결, 화면 누르기에 10초)
export const QUICK_WAIT_SECONDS = 20;
// 하네스의 일부러 틀린 판 (harness/quickbad.mjs, node --import 로만 들어온다. 배포에는 그 파일이 없다)
const quickBad = () => globalThis[Symbol.for("hodlstrike.harness.quickBad")] ?? NO_BAD;
const NO_BAD = new Set();

// harnessKey: 하네스 열쇠 (2026-11-19 감독 지시, 기획서 5-9). 서울 서버에서 하네스가 연 방이 실제 사람의 열린 방 목록에 보이지 않게,
// hello 의 unlisted 가 이 열쇠와 같으면 그 방을 목록에서 뺀다. 열쇠는 서버 기계의 저장소 밖 파일에만 있다 (main.js 가 읽는다. 없으면 이 길은 닫힌다)
// admit: 방을 받을 문턱 (server/src/admit.js, 기획서 5-9). 배포 서버(main.js --admit)만 켠다. 하네스의 이 맥 서버는 끈 채 그대로다
// ops: 운영 (server/src/ops.js, 기획서 5-10). 오류 기록, 신고, 강퇴 수. 없으면 (하네스의 가상 시계 로비) 남기지 않는다
export function createLobby({ plan, map, seed = 1, harnessKey = null, admit = false, ops = null }) {
  if (quickBad().size) console.error(`경고: 하네스의 일부러 틀린 '아무 방이나' 가 켜졌다 (${[...quickBad()].join(", ")}). 배포 서버에서는 켜지지 않는다`);
  // 충돌 상자는 평면도에서 한 번만 만들어 모든 방과 자리가 나눠 쓴다 (2026-11-07 자리마다 만들면 틱이 102.8ms 로 밀렸다)
  return { plan, map, seed, boxes: buildColliders(plan), tick: 0, nextId: 1, rooms: new Map(), byToken: new Map(), harnessKey: typeof harnessKey === "string" && harnessKey.length >= 32 ? harnessKey : null, admit, admitLog: [], ops, reportTicks: new Map() };
}

// 새 연결. send(메시지 객체) 로 그 연결에 보내고, kick() 은 그 연결을 서버 쪽에서 닫는다 (같은 자리로 새 연결이 들어왔을 때).
// close(코드, 까닭) 은 그 연결을 닫는다 (방장이 내보냈을 때, 기획서 5-10)
export function connect(lobby, send, kick = () => {}, close = () => {}) {
  return { send, kick, close, seat: null, room: null, lobby };
}

// 연결이 끊겼다. drop: 자리를 비워 두지 않고 바로 지운다 ('bye', 장난)
export function disconnect(lobby, conn, { drop = false } = {}) {
  // 봇과 바꿀 차례를 기다리던 사람 (기획서 5-4): 줄에서 뺀다
  if (conn.waitRoom) {
    const w = conn.waitRoom.waiting ?? [];
    const i = w.findIndex((x) => x.conn === conn);
    if (i >= 0) w.splice(i, 1);
    conn.waitRoom = null;
  }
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

function dropSeat(lobby, room, seat) {
  removeSeat(room, seat);
  lobby.byToken.delete(seat.token);
}

// 받은 글자 하나. "bad": 읽지 못하는 메시지 (그 연결을 끊는다), "ignored": 읽었지만 쓸 수 없다 (버린다), "ok"
export function receive(lobby, conn, text) {
  const msg = readMessage(text);
  if (!msg) return "bad";
  if (msg.t === "hello") return hello(lobby, conn, msg);
  // 열린 방 목록 (기획서 5-7, 규약 판 17): 들어가기 전의 첫 화면이 묻는다
  if (msg.t === "rooms") {
    conn.send({ t: "rooms", rooms: openRooms(lobby) });
    return "ok";
  }
  const { seat, room } = conn;
  if (!seat) return "ignored";
  if (msg.t === "input") {
    if (!Number.isInteger(msg.seq) || msg.seq <= seat.lastSeq || !msg.input || typeof msg.input !== "object") return "ignored";
    // vt: 그 입력을 만들 때 화면이 그린 다른 사람의 방 시각 (렉 보정, 기획서 5-6. room.js 가 숫자인지 보고, 한도는 판정 때)
    pushInput(seat, msg.seq, wireInput(msg.input), msg.vt);
    return "ok";
  }
  if (msg.t === "team") {
    if (!TEAMS.includes(msg.team) || msg.team === seat.team) return "ignored";
    // 봇과 함께인 방 (기획서 5-4): 그 팀이 봇 때문에 찼으면, 싸움 중이 아닐 때 그 팀 봇 하나와 자리를 바꾼다 (옛 팀에는 봇이 들어온다)
    if (room.fill) {
      const bot = [...room.seats.values()].filter((s) => s.bot && s.team === msg.team).at(-1);
      if (pickHumanTeam(room, msg.team) !== msg.team || (bot && room.match?.phase === "fight")) {
        conn.send({ t: "error", code: "teamfull", reason: "그 팀이 꽉 찼다" });
        return "ignored";
      }
      const old = seat.team;
      if (bot) removeBot(room, bot);
      setTeam(room, seat, msg.team);
      if (bot) addBot(room, { id: lobby.nextId++, team: old });
      conn.send(welcome(room, seat, false));
      return "ok";
    }
    if (pickTeam(room, msg.team) !== msg.team) {
      conn.send({ t: "error", code: "teamfull", reason: "그 팀이 꽉 찼다" });
      return "ignored";
    }
    setTeam(room, seat, msg.team);
    conn.send(welcome(room, seat, false));
    return "ok";
  }
  if (msg.t === "chat") return chat(lobby, conn, msg);
  // 방장의 봇 칸 (기획서 5-7 셋째 지시): 팀마다 채울 수. 준비 동안이면 바로 채우고 빼며, 싸움과 라운드 끝에 보낸 것은 다음 준비에 (5-4 의 '싸움
  // 중에는 봇이 들고 나지 않는다'). 자유 방은 라운드가 없어 바로. 사람끼리만 고른 방과 방장이 아닌 사람은 받지 않는다
  if (msg.t === "bots") {
    if (!room.fill || room.botSpec) return refuse(conn, "nobots", "사람끼리만 고른 방이다");
    if (hostOf(room) !== seat.id) return refuse(conn, "nothost", "방장만 바꿀 수 있다");
    if (!TEAMS.includes(msg.team) || !Number.isInteger(msg.fill)) return "ignored";
    room.fillTo[msg.team] = Math.max(1, Math.min(room.fillCap?.[msg.team] ?? TEAM_MAX, msg.fill)); // 문턱이 줄인 방은 받은 수까지 (admit.js)
    if (room.mode !== "bomb" || room.match?.phase === "prep") fillRoom(lobby, room, (w) => seatHuman(lobby, room, w));
    room.rosterDirty = true;
    return "ok";
  }
  // 구경하는 사람 (기획서 5-8, 규약 판 19): 쓰러져 구경하는 화면이 보는 사람을 바꿀 때. snap 의 상대 자리를 그 사람의 눈으로 거른다
  // (room.js 의 sightEyes 가 같은 팀이고 쓰러지지 않았는지 본다. 아니면 화면과 같은 차례의 첫 사람)
  if (msg.t === "watch") {
    seat.watch = Number.isInteger(msg.id) ? msg.id : null;
    return "ok";
  }
  // 방장 강퇴와 게임 안 신고 (기획서 5-10, 규약 판 22)
  if (msg.t === "kick") return kick(lobby, conn, msg);
  if (msg.t === "report") return report(lobby, conn, msg);
  // 무기 고르기 (기획서 4-6): 폭탄전 방의 준비일 때만 받는다. 그 밖에는 읽지 않는다
  if (msg.t === "pick") return pickPrimary(room, seat, msg.weapon) ? "ok" : "ignored";
  if (msg.t === "bye") {
    disconnect(lobby, conn, { drop: true });
    return "ok";
  }
  return "ignored";
}

// 거절: 그 연결에 까닭을 보내고 오류 기록에 남긴다 (기획서 5-10 의 상태 화면. 방 이름만, 사람을 가리키는 값은 없다)
const refuse = (conn, code, reason) => {
  conn.send({ t: "error", code, reason });
  conn.lobby?.ops?.error(code, conn.room?.name ?? null);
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
    // 끊긴 동안 라운드가 넘어가 자리가 새 판으로 시작했으면 새 welcome (기획서 4-4), 아니면 끊기기 전 판을 잇는다
    conn.send(welcome(room, seat, !seat.restarted));
    seat.restarted = false;
    return "ok";
  }
  const name = validName(msg.name);
  if (!name) return refuse(conn, "badname", "닉네임은 1 ~ 12자, 보이지 않는 글자 없이");
  // 기기 표 (기획서 5-10): 강퇴한 사람을 그 방에서 막는 데만 쓴다. 메모리에만 두고 찍지 않는다
  const device = typeof msg.device === "string" && DEVICE.test(msg.device) ? msg.device.toLowerCase() : null;
  // 아무 방이나 들어가기 (기획서 5-11, 규약 판 23): 고르는 기준에 맞는 사람 방이 있으면 그 방으로, 없으면 봇과 함께 새 폭탄전 방을 (문턱을 거쳐)
  // 연다. 고르기와 앉히기가 이 hello 안에서 끝나므로 동시에 누른 사람들도 앞 사람이 앉은 뒤의 방을 보고 고른다
  let quick = null;
  if (msg.quick === true) {
    const harness = !!(lobby.harnessKey && msg.unlisted === lobby.harnessKey);
    quick = quickBad().has("alwaysnew") ? null : quickPick(lobby, device, harness);
    if (quick) msg = { ...msg, create: false, room: quick.room.name };
    else msg = { ...msg, create: true, mode: "bomb", bots: { fill: TEAM_MAX, level: BOT_LEVEL_DEFAULT } };
  }
  let room;
  if (msg.create === true) {
    if (lobby.rooms.size >= MAX_ROOMS) return refuse(conn, "busy", "서버에 방이 너무 많다");
    // 판: 폭탄전(bomb) 을 고르지 않으면 자유롭게 노는 방 (기획서 4-1)
    const mode = MODES.includes(msg.mode) ? msg.mode : MODES[0];
    const pick = msg.bots && typeof msg.bots === "object" ? msg.bots : msg.bots === true ? {} : null;
    const fill = pick && Number.isInteger(pick.fill) ? Math.max(1, Math.min(TEAM_MAX, pick.fill)) : TEAM_MAX;
    // 문턱 (admit.js): 서버가 감당할 만큼만. 봇을 줄여 열거나, 열지 않고 열린 방 목록과 함께 돌려보낸다 (이미 하는 방의 틱을 지킨다)
    const admitted = lobby.admit ? admitRoom(lobby, pick ? fill * 2 - 1 : 0) : null;
    if (admitted && lobby.admitLog.length < 100) lobby.admitLog.push({ at: lobby.tick, want: pick ? fill * 2 - 1 : 0, got: admitted.bots, ...admitted.why });
    if (admitted && admitted.bots === null) {
      conn.send({ t: "error", code: "busy", reason: "서버가 붐빈다. 열린 방에 들어가거나 잠시 뒤에 다시", rooms: openRooms(lobby) });
      lobby.ops?.error("busy");
      lobby.ops?.count("busy");
      return "ignored";
    }
    if (admitted && pick && admitted.bots < fill * 2 - 1) lobby.ops?.count("cut");
    room = createRoom({ name: newRoomName(lobby), plan: lobby.plan, map: lobby.map, seed: lobby.seed + lobby.rooms.size, boxes: lobby.boxes, mode });
    // snap 틱 엇갈리기 (2026-11-19, 5-8): 방은 방 시각이 SNAP_TICKS 의 배수일 때 snap (막기 셈과 보내기) 을 만든다. 다른 방들과 같은
    // 서버 틱에 몰리지 않게, 새 방은 snap 이 적게 드는 서버 틱 쪽으로 첫 걸음을 미룬다 (hold 틱. 방 안의 규칙과 시각은 그대로)
    room.hold = snapHold(lobby);
    // 봇과 함께 (기획서 5-4): 첫 화면의 '폭탄전 방 만들기' 가 bots 를 싣는다. 하네스의 옛 길(?mode=bomb)은 봇이 없다
    // 자유 방과 혼자 연습 (기획서 5-7): 배포 빌드의 '자유 방 만들기' 와 '혼자 연습' 도 bots 를 싣는다 (하네스 빌드와 가짜 플레이어는 싣지 않아
    // 3단계의 자유 방 검사들이 그대로다). 혼자 연습(solo)은 다른 사람이 방 이름으로 들어오지 못한다
    // 봇 고르기 (기획서 5-7 셋째 지시, 규약 판 18): bots 가 { fill, level } 이면 팀마다 사람 + 봇을 fill (1 ~ 5) 까지, 그 난이도로.
    // true 는 옛 길 (팀마다 5, 보통). 싣지 않으면 사람끼리만 (봇이 들어오지 않고 방장이 보내도 받지 않는다)
    if (pick) {
      room.fill = true;
      room.fillTo = Object.fromEntries(TEAMS.map((t) => [t, fill]));
      if (admitted && admitted.bots < fill * 2 - 1) room.fillCap = room.fillTo = fillFor(admitted.bots);
      room.botLevel = BOT_LEVELS.includes(pick.level) ? pick.level : BOT_LEVEL_DEFAULT;
      room.waiting = [];
      if (mode === "bomb") room.onPrep = (r) => fillRoom(lobby, r, (w) => seatHuman(lobby, r, w));
      if (mode === "free" && msg.solo === true) room.solo = true;
      // 장면 봇 (기획서 5-5, harness/botlive.mjs): 하네스의 시험 자리 길이 켜졌을 때만, 채우는 대신 적힌 봇만 그 자리에 앉힌다
      if (mode === "bomb" && testSeats() && Array.isArray(msg.botSpec)) room.botSpec = msg.botSpec.slice(0, 9).filter((b) => b && TEAMS.includes(b.team)).map((b) => ({ ...b, level: BOT_LEVELS.includes(b.level) ? b.level : undefined }));
    }
    // 연습 과녁 (기획서 5-7): 하네스의 시험 자리 길이 켜졌을 때 hello 에 targets 를 실은 자유 방에서만. 배포 서버의 방은 모두 과녁 0
    if (mode === "free" && testSeats() && msg.targets === true) room.targets = true;
    if (lobby.harnessKey && msg.unlisted === lobby.harnessKey) room.unlisted = true;
    lobby.rooms.set(room.name, room);
  } else {
    room = typeof msg.room === "string" && ROOM_NAME.test(msg.room) ? lobby.rooms.get(msg.room) : null;
    if (!room || room.solo) return refuse(conn, "noroom", "그런 방이 없다");
    // 방장이 내보낸 사람 (기획서 5-10): 그 방이 끝날 때까지 기기 표로 막는다 (새 닉네임, 새로고침, 새 연결)
    if (device && room.bans?.has(device)) {
      conn.send({ t: "error", code: "kicked", reason: "방장이 이 방에서 내보냈다" });
      lobby.ops?.error("kicked", room.name);
      return "ignored";
    }
  }
  const tick = Number.isInteger(msg.tick) && msg.tick >= 0 && msg.tick < 1e9 ? msg.tick : 0;
  // 시작 자리는 서버가 정한다. 들어갈 때 보낸 spawn 은 하네스가 서버를 띄울 때만 끼워 넣는 길(harness/testseat.mjs)에서만 받는다
  const spawn = testSeats() && typeof msg.spawn === "string" ? msg.spawn : null;
  if (room.fill) {
    // 봇과 함께인 방 (기획서 5-4): 팀은 사람 수로 고른다. 방이 꽉 찼으면 그 팀 봇 하나와 바꾼다: 싸움 중이면 다음 준비까지 기다린다
    // (wait 소식), 아니면 바로. 사람 + 봇은 10 을 넘지 않는다
    const team = pickHumanTeam(room, msg.team);
    if (!team || (room.waiting.length && room.waiting.length + [...room.seats.values()].filter((s) => !s.bot).length >= ROOM_MAX)) return refuse(conn, "full", "방이 꽉 찼다");
    const w = { conn, name, team, spawn, tick, device };
    // 아무 방이나로 고른 봇 방이 싸움 중이면 (기획서 5-11): 그 팀의 살아 있고 폭탄을 들지 않은 봇 하나를 빼고 그 자리에 산 채로 바로 시작한다
    if (quick?.steal && room.match?.phase === "fight") {
      const bot = room.seats.get(quick.steal);
      removeBot(room, bot);
      seatHuman(lobby, room, { ...w, team: bot.team, live: true });
      return "ok";
    }
    const teamFull = [...room.seats.values()].filter((s) => s.team === team).length >= TEAM_MAX || room.seats.size >= ROOM_MAX;
    if (teamFull && room.match?.phase === "fight") {
      room.waiting.push(w);
      conn.waitRoom = room;
      conn.send({ t: "wait", room: room.name, team });
      return "ok";
    }
    if (teamFull) {
      const bot = [...room.seats.values()].filter((s) => s.bot && s.team === team).at(-1);
      if (bot) removeBot(room, bot);
    }
    // 방을 연 사람: 첫 준비부터 봇과 5 대 5 (기다림 판 없이). 봇을 채운 뒤에 welcome 과 명단을 보낸다 (처음에는 앉히며 바로 보내,
    // 화면이 사람 하나뿐인 명단을 먼저 받아 기다림 판이 0.2초 떴다, 2026-11-12 harness/botsolo.mjs)
    const seat = seatHuman(lobby, room, w, { send: msg.create !== true });
    if (msg.create === true) {
      fillRoom(lobby, room, (x) => seatHuman(lobby, room, x));
      conn.send(welcome(room, seat, false));
      conn.send(roster(room));
    }
    return "ok";
  }
  const team = room.seats.size < ROOM_MAX ? pickTeam(room, msg.team) : null;
  if (!team) return refuse(conn, "full", "방이 꽉 찼다");
  seatHuman(lobby, room, { conn, name, team, spawn, tick, device });
  return "ok";
}

// 사람 하나를 방에 앉힌다 (들어올 때, 봇과 바꿀 차례를 기다린 뒤)
function seatHuman(lobby, room, { conn, name, team, spawn, tick, device = null, live = false }, { send = true } = {}) {
  conn.waitRoom = null;
  const id = lobby.nextId++;
  const seat = addSeat(room, { id, token: randomUUID(), name, team, conn, spawn, tick, live });
  seat.device = device;
  // 방장: 방을 연 사람, 나가면 남은 사람 가운데 먼저 들어온 사람 (pickHost)
  if (room.host == null || !room.seats.has(room.host)) room.host = id;
  lobby.byToken.set(seat.token, { seat, room });
  Object.assign(conn, { seat, room });
  if (send) {
    conn.send(welcome(room, seat, false));
    conn.send(roster(room));
  }
  return seat;
}

// 채팅 (기획서 3-5): 틱을 기다리지 않고 받는 대로 방 사람에게 보낸다 (팀 채팅은 보낸 사람과 같은 팀에게만, 보낸 사람 자신도 받는다).
// 끊겨 비워 둔 자리에는 보내지 않는다. 1초(게임 시계)에 CHAT_PER_SECOND 줄을 넘으면 그 줄은 거절한다.
// 도배 (기획서 5-10): 거절된 줄도 센다. 처음에는 받아 준 줄만 세어, 1초에 10줄씩 계속 보내는 사람의 줄이 1초마다 3줄씩 다른 사람에게
// 갔다 (harness/opsscene.mjs, 넘친 줄 25 가운데 6). 계속 보내는 동안은 막히고, 1초 쉬면 다시 보낼 수 있다.
// 낱말 거르기 (기획서 5-10, chatfilter.js): 걸린 글자는 '*' 로 가려 보낸다 (보낸 사람도 가린 줄을 받는다)
function chat(lobby, conn, msg) {
  const { seat, room } = conn;
  const text = validChat(msg.text);
  if (!text) return refuse(conn, "chattext", "채팅은 1 ~ 120자");
  const bad = lobby.ops?.bad;
  seat.chatTicks = (seat.chatTicks ?? []).filter((t) => lobby.tick - t < CHAT_WINDOW);
  if (seat.chatTicks.length < 20) seat.chatTicks.push(lobby.tick); // 규칙 숫자 아님: 거절된 시도를 세는 칸의 상한
  if (seat.chatTicks.length > CHAT_PER_SECOND && !bad?.has("noflood")) {
    lobby.ops?.count("flood");
    return refuse(conn, "chatfast", "채팅을 너무 빨리 보냈다");
  }
  const scope = msg.team === true ? "team" : "all";
  const f = bad?.has("nofilter") ? { text, hits: 0 } : filterChat(text, bad);
  if (f.hits) lobby.ops?.count("masked");
  seat.chatLog = [...(seat.chatLog ?? []).slice(-(CHAT_KEEP - 1)), f.text];
  const line = { t: "chat", from: seat.id, name: seat.name, team: seat.team, scope, text: f.text };
  for (const s of room.seats.values()) if (s.conn && (scope === "all" || s.team === seat.team)) s.conn.send(line);
  return "ok";
}

// 방장 강퇴 (기획서 5-10): 방장만, 사람 자리만 (봇은 봇 칸으로), 자기는 빼고. 내보낸 사람의 자리와 다시 붙기 열쇠를 바로 지우고, 그 사람
// 화면에 kicked 를 보낸 뒤 연결을 닫는다. 그 방이 끝날 때까지 기기 표로 막는다 (hello 의 kicked)
function kick(lobby, conn, msg) {
  const { seat, room } = conn;
  if (!seat) return "ignored";
  const bad = lobby.ops?.bad;
  if (hostOf(room) !== seat.id && !bad?.has("anykick")) return refuse(conn, "nothost", "방장만 내보낼 수 있다");
  const target = Number.isInteger(msg.id) ? room.seats.get(msg.id) : null;
  if (!target || target.bot || target === seat) return refuse(conn, "nokick", "내보낼 수 없는 사람이다");
  if (target.device && !bad?.has("noban")) (room.bans ??= new Set()).add(target.device);
  const c = target.conn;
  if (c) {
    c.send({ t: "kicked", room: room.name });
    disconnect(lobby, c, { drop: true });
    c.close(4001, "kicked");
  } else dropSeat(lobby, room, target);
  room.rosterDirty = true;
  lobby.ops?.count("kicks");
  return "ok";
}

// 게임 안 신고 (기획서 5-10): 방 사람 (봇도) 이나 id 0 (게임 문제) 과 까닭. 신고 기록에 남기고 신고한 사람에게 reported.
// 한 사람 (기기 표, 없으면 자리) 이 1분 (서버 게임 시계) 에 REPORT_PER_MINUTE 건을 넘으면 거절
function report(lobby, conn, msg) {
  const { seat, room } = conn;
  if (!seat) return "ignored";
  const reason = validReason(msg.reason);
  const target = msg.id === 0 || msg.id == null ? null : Number.isInteger(msg.id) ? room.seats.get(msg.id) : undefined;
  if (!reason || target === undefined || target === seat) return refuse(conn, "reportbad", "신고할 사람을 고르고 까닭을 1 ~ 80자로");
  const key = seat.device ?? `seat:${seat.id}`;
  const ticksOf = (lobby.reportTicks.get(key) ?? []).filter((t) => lobby.tick - t < REPORT_WINDOW);
  if (ticksOf.length >= REPORT_PER_MINUTE && !lobby.ops?.bad?.has("noreportlimit")) return refuse(conn, "reportfast", "신고는 1분에 3건까지");
  ticksOf.push(lobby.tick);
  lobby.reportTicks.set(key, ticksOf);
  // 오래된 칸 치우기 (규칙 숫자 아님)
  if (lobby.reportTicks.size > 1000) for (const [k, v] of lobby.reportTicks) if (!v.some((t) => lobby.tick - t < REPORT_WINDOW)) lobby.reportTicks.delete(k);
  lobby.ops?.report({ room: room.name, mode: room.mode, from: seat.name, to: target ? target.name : null, toBot: !!target?.bot, reason, chat: target?.chatLog ?? [] });
  conn.send({ t: "reported", id: target ? target.id : 0 });
  return "ok";
}

function newRoomName(lobby) {
  for (;;) {
    const name = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    if (!lobby.rooms.has(name)) return name;
  }
}

// 봇과 함께인 자유 방이 맞춰야 하는가: 사람이 없는데 봇이 있거나, 사람이 있는데 팀마다 사람 + 봇이 채울 수 (사람이 더 많으면 사람 수) 가 아니다
function unfilled(room) {
  let people = 0;
  const n = {};
  for (const s of room.seats.values()) (n[s.team] = (n[s.team] ?? 0) + 1), s.bot || people++;
  if (people === 0) return room.seats.size > 0;
  return TEAMS.some((t) => (n[t] ?? 0) !== Math.max(room.fillTo?.[t] ?? TEAM_MAX, [...room.seats.values()].filter((s) => s.team === t && !s.bot).length));
}

// 새 방의 첫 걸음을 미룰 틱 수: 방마다 snap 이 드는 서버 틱의 나머지 ((lobby.tick + 미룸 - room.tick) % SNAP_TICKS 가 같으면 같은 틱에 snap)
// 를 세어, 방이 가장 적은 나머지가 되게. 새 방은 다음 stepLobby 에서 처음 걷는다 (방 시각 0)
function snapHold(lobby) {
  const used = new Array(SNAP_TICKS).fill(0);
  for (const r of lobby.rooms.values()) used[(((lobby.tick + (r.hold ?? 0) - r.tick) % SNAP_TICKS) + SNAP_TICKS) % SNAP_TICKS] += 1;
  let best = 0;
  for (let k = 1; k < SNAP_TICKS; k++) if (used[(lobby.tick + k) % SNAP_TICKS] < used[(lobby.tick + best) % SNAP_TICKS]) best = k;
  return best;
}

// 게임 시계 한 틱: 방마다 한 틱. 사람이 없어진 지 EMPTY_TICKS 가 지난 방은 지운다. 이 틱에 일어난 일의 수를 돌려준다
export function stepLobby(lobby) {
  let count = 0;
  for (const room of [...lobby.rooms.values()]) {
    if (room.hold > 0) {
      room.hold -= 1; // snap 틱 엇갈리기 (snapHold)
      continue;
    }
    const before = new Set(room.seats.values());
    const w0 = performance.now();
    count += stepRoom(room);
    const w1 = performance.now();
    room.botPart = null;
    // 봇 자리 (기획서 5-4): 사람이 모두 나간 방이면 봇도 빼고, 아니면 다음 틱의 입력을 넣는다
    dropBotsIfAlone(room);
    // 봇과 함께인 자유 방 (기획서 5-7): 라운드가 없어 준비가 열리는 때가 없다. 사람이 들고 날 때마다 (비워 둔 자리가 지워진 때도) 팀마다
    // 사람 + 봇 = 5 로 맞춘다
    if (room.fill && !room.match && unfilled(room)) fillRoom(lobby, room, (w) => seatHuman(lobby, room, w));
    stepBots(room);
    noteWork(room, w1 - w0, performance.now() - w1);
    // 비워 둔 자리가 시간이 다 되어 지워졌으면 token 도 지운다
    for (const s of before) if (!room.seats.has(s.id)) lobby.byToken.delete(s.token);
    if (room.roundLog?.length) for (const r of room.roundLog.splice(0)) (lobby.roundLog ??= []).push({ room: room.name, ...r });
    // 렉 보정의 한도를 넘어 되돌리지 않은 발 (기획서 5-6): 서버 기록에 남긴다 (main.js 의 --stats 파일). 쌓이지 않게 1,000개까지
    if (room.lagLog.length) {
      const l = (lobby.lagLog ??= []);
      for (const r of room.lagLog.splice(0)) if (l.length < 1000) l.push({ room: room.name, ...r });
    }
    if (room.seats.size === 0 && room.tick - room.emptySince >= EMPTY_TICKS) lobby.rooms.delete(room.name);
  }
  lobby.tick += 1;
  return count;
}

// 방 하나의 틱 일 (서버의 1초 기록, 기획서 5-7 둘째 지시): 이 1초 동안 틱마다의 일(방 진행 + 봇)과 가장 긴 틱의 나눔.
// main.js 가 1초마다 roomWork 로 읽고 비운다
function noteWork(room, roomMs, botMs) {
  const w = (room.work ??= { ticks: [], worst: null });
  // 1초 기록이 없는 서버(--stats 없이)에서는 아무도 비우지 않으므로 10초 치에서 새로 센다
  if (w.ticks.length >= 600) (w.ticks.length = 0), (w.worst = null); // 규칙 숫자 아님 (기록 칸 수)
  const total = roomMs + botMs;
  w.ticks.push(total);
  if (!w.worst || total > w.worst.total) w.worst = { total, room: roomMs, bots: botMs, ...(room.botPart ?? {}), ...(room.roomPart ?? {}), tick: room.tick, phase: room.match?.phase ?? null };
}

// 1초 기록의 방마다 틱 일: { 방 이름: { n, p99, max, worst, people, bots } } 을 돌려주고 비운다
export function roomWork(lobby) {
  const out = {};
  for (const room of lobby.rooms.values()) {
    const w = room.work;
    if (!w || !w.ticks.length) continue;
    const t = w.ticks.slice().sort((a, b) => a - b);
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const worst = Object.fromEntries(Object.entries(w.worst).map(([k, v]) => [k, typeof v === "number" ? r3(v) : v]));
    const bots = [...room.seats.values()].filter((x) => x.bot).length;
    out[room.name] = { n: t.length, over8: t.filter((v) => v > 8).length, over16: t.filter((v) => v > 1000 / 60).length, p99: r3(t[Math.min(t.length - 1, Math.floor(t.length * 0.99))]), max: r3(t.at(-1)), worst, people: room.seats.size - bots, bots, mode: room.mode };
    room.work = null;
  }
  return out;
}

// ------------------------------------------------------------ 아무 방이나 들어가기 (기획서 5-11 의 '고르는 기준')
// 그 방을 고르지 않는 까닭 (없으면 null). device: 들어오는 사람의 기기 표, harness: 하네스 열쇠를 실었는가
export function quickReason(lobby, room, device, harness) {
  const bad = quickBad();
  if (room.solo) return bad.has("nofilter") ? null : "secret"; // 비밀 방: 남이 들어올 수 없는 혼자 연습 방
  if (room.mode !== "bomb") return bad.has("nofilter") ? null : "mode"; // 자유 방
  if (!bad.has("nofilter")) {
    if (!!room.unlisted !== harness) return "hidden"; // 하네스 방은 하네스끼리만
    if (device && room.bans?.has(device)) return "banned";
    if (!peopleIn(room)) return "empty";
    const m = room.match;
    if (m.phase === "over" || Math.max(...Object.values(m.score)) >= BOMB.winRounds - 1) return "ending";
  }
  const plan = quickPlan(room);
  if (!plan) return bad.has("nocap") ? null : "full";
  if (plan.wait > ticks(QUICK_WAIT_SECONDS) && !bad.has("nofilter")) return "late";
  return null;
}
const peopleIn = (room) => [...room.seats.values()].filter((s) => !s.bot && s.conn).length;

// 그 방에 들어가면: 앉을 팀 차례, 싸움 중 바꿔 들어갈 봇 (steal), 움직일 수 있기까지 남은 틱 (wait). 사람이 앉을 자리가 없으면 null
export function quickPlan(room) {
  const seats = [...room.seats.values()];
  const humans = seats.filter((s) => !s.bot);
  const m = room.match;
  if (room.fill ? humans.length + (room.waiting?.length ?? 0) >= ROOM_MAX : seats.length >= ROOM_MAX) return null;
  // 사람이 고를 팀 (5-4 의 사람 수로 고르기) 을 먼저, 그 다음 다른 팀
  const first = room.fill ? pickHumanTeam(room) : pickTeam(room);
  if (!first) return null;
  const teams = [first, ...TEAMS.filter((t) => t !== first)].filter((t) => (room.fill ? humans.filter((s) => s.team === t).length : seats.filter((s) => s.team === t).length) < TEAM_MAX);
  const left = (from, key) => Math.max(0, from + ruleTicks(key) - room.tick);
  if (!m) return { team: first, steal: null, wait: 0 }; // 자유 방은 바로 움직인다 (기준에서는 빠진다)
  if (m.phase === "prep") return { team: first, steal: null, wait: left(m.since, "prepSeconds") };
  if (m.phase === "end" || m.phase === "over") return { team: first, steal: null, wait: left(m.since, m.phase === "end" ? "endSeconds" : "overSeconds") + ruleTicks("prepSeconds") };
  if (room.fill && !quickBad().has("nosteal"))
    for (const team of teams) {
      const bot = seats.find((s) => s.bot && s.team === team && !s.game.health.dead && s.id !== m.bomb.carrier);
      if (bot) return { team, steal: bot.id, wait: 0 };
    }
  const fight = m.plantTick !== null ? left(m.plantTick, "bombSeconds") : left(m.since, "roundSeconds");
  return { team: first, steal: null, wait: fight + ruleTicks("endSeconds") + ruleTicks("prepSeconds") };
}

// 고른 방과 그 계획 (없으면 null): 붙어 있는 사람이 많은 방, 같으면 움직이기까지 짧은 방, 같으면 방 이름 차례
export function quickPick(lobby, device, harness) {
  let best = null;
  for (const room of lobby.rooms.values()) {
    if (quickReason(lobby, room, device, harness)) continue;
    const plan = quickPlan(room) ?? { team: null, steal: null, wait: 0 }; // nocap 의 틀린 판만 null 이 여기 온다
    const c = { room, plan, people: peopleIn(room) };
    if (!best || c.people > best.people || (c.people === best.people && (c.plan.wait < best.plan.wait || (c.plan.wait === best.plan.wait && room.name < best.room.name)))) best = c;
  }
  return best && { room: best.room, steal: best.plan.steal, wait: best.plan.wait };
}

// 열린 방 목록 (기획서 5-7): 붙어 있는 사람이 있는 방 (혼자 연습 방은 빼고), 사람이 많은 차례. open: 사람이 더 들어갈 수 있는가
// (봇과 함께인 방은 사람이 10 이 아니면 봇과 바꿔 들어간다, 5-4)
export function openRooms(lobby) {
  const out = [];
  for (const room of lobby.rooms.values()) {
    if (room.solo || room.unlisted) continue;
    const seats = [...room.seats.values()];
    const humans = seats.filter((s) => !s.bot);
    const people = humans.filter((s) => s.conn).length;
    if (!people) continue;
    const bots = seats.length - humans.length;
    const open = room.fill ? humans.length + (room.waiting?.length ?? 0) < ROOM_MAX : seats.length < ROOM_MAX;
    out.push({ name: room.name, mode: room.mode, people, bots, botsOn: !!room.fill, level: room.fill ? room.botLevel ?? "normal" : null, round: room.match?.round ?? null, phase: room.match?.phase ?? null, open });
  }
  out.sort((a, b) => b.people - a.people || (a.name < b.name ? -1 : 1));
  return out.slice(0, ROOM_LIST_MAX);
}

// 하네스의 서버 기록용: 방마다 자리 수
export function lobbyStats(lobby) {
  const old = lobby.ops?.bad?.has("botcount"); // 일부러 틀린 판: 고치기 전 셈 (conn 을 먼저 봐 봇을 사람으로 센다, 2026-11-21 opslive 가 찾음)
  let seats = 0;
  let connected = 0;
  let people = 0;
  let bots = 0;
  const rooms = {};
  for (const room of lobby.rooms.values()) {
    rooms[room.name] = room.seats.size;
    seats += room.seats.size;
    // connected 는 5-9 까지의 뜻 그대로 (conn 이 있는 자리: 봇 자리도 가짜 conn 이 있어 든다, server/src/bots.js). 상태 화면 (5-10) 의 접속자는 people (봇 아닌 붙은 자리)
    for (const s of room.seats.values()) {
      if (s.conn) connected += 1;
      if (old) s.conn ? people++ : s.bot ? bots++ : 0;
      else if (s.bot) bots += 1;
      else if (s.conn) people += 1;
    }
  }
  return { seats, connected, people, bots, rooms };
}

// 상태 화면의 방 표 (기획서 5-10): 방 이름, 판, 붙어 있는 사람, 봇, 라운드. 사람을 가리키는 값은 싣지 않는다
export function roomTable(lobby) {
  const out = [];
  for (const room of lobby.rooms.values()) {
    let people = 0;
    let bots = 0;
    for (const s of room.seats.values()) (lobby.ops?.bad?.has("botcount") ? (s.conn ? people++ : s.bot ? bots++ : 0) : s.bot ? bots++ : s.conn ? people++ : 0);
    out.push({ name: room.name, mode: room.mode, people, bots, round: room.match?.round ?? null, phase: room.match?.phase ?? null, solo: !!room.solo });
  }
  out.sort((a, b) => b.people - a.people || (a.name < b.name ? -1 : 1));
  return out;
}
