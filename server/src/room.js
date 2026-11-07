// 방 하나: 자리(seat)마다 sim 한 판을 들고, 서버의 게임 시계가 틱을 넘길 때마다(stepRoom) 줄 선 입력을 하나씩 넣는다.
// 판정은 모두 sim(shared/sim, 클라이언트와 같은 파일)이 정한다. 클라이언트는 입력만 보낸다 (기획서 3-1).
// 아직 자리마다 판이 따로다: 같은 방 사람의 자리를 서로에게 보내 보이게만 한다 (3-4). 한 판에 여럿이 들어가는 것은 기획서 3-6.
// 방들, 연결, token, 방 이름은 lobby.js 가 맡는다. 시계와 소켓은 모른다.
//
// 연결과 자리 (기획서 3-3): 연결이 끊겨도 자리는 SEAT_HOLD_SECONDS 동안 남고, 그동안 그 판은 멈춰 있다. 같은 token 으로 다시 붙으면
// 그 자리로 돌아간다. 'bye' 나 장난으로 끊긴 자리는 바로 지운다.

import { TICK_RATE, ticks } from "../../shared/config.js";
import { createGame, stepGame } from "../../shared/sim/game.js";
import { tickDigest } from "../../shared/sim/digest.js";
import { bodyHeight } from "../../shared/sim/player.js";
import { PROTOCOL, SEAT_HOLD_SECONDS, TEAMS, TEAM_MAX, TEAM_SPAWNS, heldInput, neutralInput } from "../../shared/net/protocol.js";

const MAX_QUEUE = 120; // 줄 선 입력이 이보다 많으면(2초 치) 오래된 것부터 버린다
const HOLD_TICKS = ticks(SEAT_HOLD_SECONDS);
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;

// boxes: 평면도에서 한 번 만든 충돌 상자 (모든 방과 자리가 나눠 쓴다)
export function createRoom({ name, plan, map, seed = 1, boxes }) {
  return { name, plan, map, seed, boxes, tick: 0, seats: new Map(), emptySince: null, rosterDirty: false };
}

const teamCount = (room, team) => [...room.seats.values()].filter((s) => s.team === team).length;

// 팀을 정한다: 바라는 팀이 차지 않았으면 그 팀, 아니면 사람이 적은 쪽 (같으면 청랑). 둘 다 찼으면 null
export function pickTeam(room, want) {
  if (TEAMS.includes(want) && teamCount(room, want) < TEAM_MAX) return want;
  const [a, b] = TEAMS.map((t) => teamCount(room, t));
  if (a >= TEAM_MAX && b >= TEAM_MAX) return null;
  return a <= b && a < TEAM_MAX ? TEAMS[0] : TEAMS[1];
}

// 그 팀의 시작 자리 가운데 같은 팀 다른 사람이 쓰지 않는 첫 자리. spawn 을 주면(시험) 그 자리
function pickSpawn(room, team, seatId, want) {
  const all = room.plan.spawns;
  if (want && all.some((s) => s.id === want)) return want;
  const mine = all.filter((s) => s.team === TEAM_SPAWNS[team]);
  const used = new Set([...room.seats.values()].filter((s) => s.team === team && s.id !== seatId).map((s) => s.spawn));
  return (mine.find((s) => !used.has(s.id)) ?? mine[0] ?? all[0]).id;
}

// 자리 하나를 그 팀의 시작 자리에 새 판으로 (들어올 때, 팀을 바꿀 때)
function startGame(room, seat, wantSpawn) {
  seat.spawn = pickSpawn(room, seat.team, seat.id, wantSpawn);
  seat.game = createGame(room.plan, seat.seed, seat.spawn, room.boxes);
  seat.queue.length = 0;
  seat.last = neutralInput(seat.game.player.yaw);
  seat.lastDigest = null;
}

export function addSeat(room, { id, token, name, team, conn, spawn }) {
  const seat = { id, token, name, team, seed: (room.seed + id - 1) >>> 0, conn, game: null, queue: [], last: null, lastSeq: -1, appliedSeq: -1, lastDigest: null, goneTick: null };
  room.seats.set(id, seat);
  startGame(room, seat, spawn);
  room.emptySince = null;
  room.rosterDirty = true;
  return seat;
}

export function setTeam(room, seat, team) {
  seat.team = team;
  startGame(room, seat);
  room.rosterDirty = true;
}

export function removeSeat(room, seat) {
  room.seats.delete(seat.id);
  room.rosterDirty = true;
}

export function pushInput(seat, seq, input) {
  seat.lastSeq = seq;
  seat.queue.push({ seq, input });
  if (seat.queue.length > MAX_QUEUE) seat.queue.shift();
}

export function welcome(room, seat, resumed) {
  return { t: "welcome", protocol: PROTOCOL, id: seat.id, token: seat.token, resumed, room: room.name, name: seat.name, team: seat.team, map: room.map, seed: seat.seed, spawn: seat.spawn, tickRate: TICK_RATE, tick: seat.game.tick, ack: seat.appliedSeq, digest: seat.lastDigest };
}

export function roster(room) {
  return { t: "roster", room: room.name, players: [...room.seats.values()].map((s) => ({ id: s.id, name: s.name, team: s.team, connected: !!s.conn })) };
}

// 다른 사람에게 보이는 자리 (판정에 쓰지 않는다. 그리기만)
function shown(seat) {
  const p = seat.game.player;
  return { id: seat.id, team: seat.team, x: r2(p.x), y: r2(p.y), z: r2(p.z), yaw: r3(p.yaw), pitch: r3(p.pitch), crouch: r2(bodyHeight(p)), dead: seat.game.health.dead };
}

// 게임 시계 한 틱: 붙어 있는 자리마다 줄 선 입력 하나(없으면 지난 입력을 들고 간다)로 sim 을 돌리고, 같은 방 다른 사람의 자리와 함께
// 결과를 알린다. 끊긴 자리의 판은 멈춰 두고, 끊긴 지 HOLD_TICKS 가 지나면 지운다. 이 틱에 일어난 일의 수를 돌려준다 (서버 기록용)
export function stepRoom(room) {
  let count = 0;
  for (const seat of [...room.seats.values()]) {
    if (!seat.conn && room.tick - seat.goneTick >= HOLD_TICKS) removeSeat(room, seat);
  }
  if (room.rosterDirty) {
    room.rosterDirty = false;
    const r = roster(room);
    for (const seat of room.seats.values()) seat.conn?.send(r);
  }
  const results = [];
  for (const seat of room.seats.values()) {
    if (!seat.conn) continue;
    const next = seat.queue.shift();
    const input = next ? next.input : heldInput(seat.last);
    seat.last = input;
    if (next) seat.appliedSeq = next.seq;
    const tick = seat.game.tick;
    const events = stepGame(seat.game, input);
    count += events.length;
    seat.lastDigest = tickDigest(seat.game, events);
    results.push({ seat, msg: { t: "tick", tick, seq: next ? next.seq : null, digest: seat.lastDigest } });
  }
  // 같은 방 다른 사람: 붙어 있든 끊겨서 서 있든 자리가 있는 사람 모두 (끊긴 사람은 멈춘 채 그 자리에 보인다)
  const everyone = [...room.seats.values()].map(shown);
  for (const { seat, msg } of results) {
    msg.others = everyone.filter((o) => o.id !== seat.id);
    seat.conn.send(msg);
  }
  if (room.seats.size === 0) room.emptySince ??= room.tick;
  room.tick += 1;
  return count;
}
