// 방 하나: 자리(seat)마다 sim 한 판을 들고, 서버의 게임 시계가 틱을 넘길 때마다(stepRoom) 줄 선 입력을 하나씩 넣는다.
// 판정은 모두 sim(shared/sim, 클라이언트와 같은 파일)이 정한다. 클라이언트는 입력만 보낸다 (기획서 3-1).
// 아직 자리마다 판이 따로다: 같은 방 사람의 자리, 자세, 걸음, 발소리를 서로에게 보낸다 (3-4, 3-6). 몸끼리 막기와 서로 맞히기는 3-7.
// 입력은 틱마다 넣지만 보내기는 SNAP_TICKS 틱마다 한 번 (snap, 기획서 3-6).
// 방들, 연결, token, 방 이름은 lobby.js 가 맡는다. 시계와 소켓은 모른다.
//
// 연결과 자리 (기획서 3-3): 연결이 끊겨도 자리는 SEAT_HOLD_SECONDS 동안 남고, 그동안 그 판은 멈춰 있다. 같은 token 으로 다시 붙으면
// 그 자리로 돌아간다. 'bye' 나 장난으로 끊긴 자리는 바로 지운다.

import { TICK_RATE, ticks } from "../../shared/config.js";
import { createGame, stepGame } from "../../shared/sim/game.js";
import { tickDigest } from "../../shared/sim/digest.js";
import { bodyHeight } from "../../shared/sim/player.js";
import { DROP_SLACK, INPUT_BUFFER, OWED_TICKS, PROTOCOL, SEAT_HOLD_SECONDS, SNAP_TICKS, TEAMS, TEAM_MAX, TEAM_SPAWNS, encodeOther, foldDropped, heldInput, neutralInput } from "../../shared/net/protocol.js";

const MAX_QUEUE = 120; // 줄 선 입력이 이보다 많으면(2초 치) 오래된 것부터 버린다
const HOLD_TICKS = ticks(SEAT_HOLD_SECONDS);
const MOVING = 0.3; // 이보다 빠르면 걷는 것으로 본다 (m/s, 수평)

// boxes: 평면도에서 한 번 만든 충돌 상자 (모든 방과 자리가 나눠 쓴다)
export function createRoom({ name, plan, map, seed = 1, boxes }) {
  return { name, plan, map, seed, boxes, tick: 0, seats: new Map(), emptySince: null, rosterDirty: false, steps: [] };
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
// tick: 판을 시작할 게임 틱 (클라이언트 화면의 틱을 되돌리지 않게. 팀을 바꾸면 지금 판의 틱을 잇는다)
function startGame(room, seat, wantSpawn, tick = seat.game?.tick ?? 0) {
  seat.spawn = pickSpawn(room, seat.team, seat.id, wantSpawn);
  seat.game = createGame(room.plan, seat.seed, seat.spawn, room.boxes);
  seat.game.tick = tick;
  seat.queue.length = 0;
  seat.buffering = true;
  seat.started = false;
  seat.owed = 0;
  seat.applied = [];
  seat.last = neutralInput(seat.game.player.yaw);
  seat.lastDigest = null;
}

export function addSeat(room, { id, token, name, team, conn, spawn, tick = 0 }) {
  const seat = { id, token, name, team, seed: (room.seed + id - 1) >>> 0, conn, game: null, queue: [], last: null, lastSeq: -1, appliedSeq: -1, lastDigest: null, goneTick: null, buffering: true, applied: [], life: 0 };
  room.seats.set(id, seat);
  startGame(room, seat, spawn, tick);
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

// 다른 사람에게 보이는 자리와 걸음 (판정에 쓰지 않는다. 그리기만)
function gaitOf(seat) {
  const g = seat.game;
  const p = g.player;
  if (g.health.dead) return "idle";
  if (!p.grounded) return "air";
  const moving = Math.hypot(p.vx, p.vy) > MOVING;
  if (p.crouch > 0.5) return moving ? "crouch_walk" : "crouch_idle";
  if (!moving) return "idle";
  return seat.last?.walk ? "walk" : "run";
}
function shown(seat) {
  const p = seat.game.player;
  return encodeOther({ id: seat.id, team: seat.team, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, h: bodyHeight(p), dead: seat.game.health.dead, grounded: p.grounded, gait: gaitOf(seat), life: seat.life });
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
  const rt = room.tick + 1; // 이 틱을 돌고 난 방 시각
  for (const seat of room.seats.values()) {
    if (!seat.conn) continue;
    // 입력은 INPUT_BUFFER 개 모일 때까지 기다렸다 하나씩 쓴다. 모자라면 지난 입력을 들고 간다.
    // 들고 간 틱(owed) 뒤 뒤늦게 몰려 온 입력은 INPUT_BUFFER + 1 개만 남기고 들고 간 틱 수만큼 버린다 (누름은 다음 입력에 접는다).
    // 버리지 않으면 한 번 멈춘 사람은 그 뒤로 내내 멈춘 만큼 늦게 움직인다 (150ms 멈춘 가짜 플레이어의 줄이 3 에서 9 ~ 12 로 늘어
    // 그대로 남았다, 2026-11-07). 들고 간 지 OWED_TICKS 가 지나면 잊는다 (늘어난 지연이 그대로 이어지는 때)
    if (seat.owed && room.tick > seat.owedUntil) seat.owed = 0;
    if (seat.owed > 0 && seat.queue.length > INPUT_BUFFER + DROP_SLACK)
      while (seat.owed > 0 && seat.queue.length > INPUT_BUFFER + 1) {
        const dropped = seat.queue.shift();
        seat.queue[0].input = foldDropped(dropped.input, seat.queue[0].input);
        seat.owed -= 1;
      }
    if (seat.buffering && seat.queue.length >= INPUT_BUFFER) seat.buffering = false;
    const next = seat.buffering ? null : seat.queue.shift();
    if (!next) seat.buffering = true;
    if (next) seat.started = true;
    else if (seat.started) (seat.owed += 1), (seat.owedUntil = room.tick + OWED_TICKS);
    const input = next ? next.input : heldInput(seat.last);
    seat.last = input;
    if (next) seat.appliedSeq = next.seq;
    const events = stepGame(seat.game, input);
    count += events.length;
    seat.lastDigest = tickDigest(seat.game, events);
    seat.applied.push(next ? next.seq : null);
    for (const ev of events) {
      if (ev.type === "footstep") room.steps.push([seat.id, ev.material, ...ev.at.map((v) => Math.round(v * 100) / 100), rt]);
      if (ev.type === "playerRespawn") seat.life += 1;
    }
  }
  // SNAP_TICKS 틱마다: 내 입력 차례, 지문, 같은 방 다른 사람(붙어 있든 끊겨서 서 있든 자리가 있는 사람 모두. 끊긴 사람은 멈춘 채
  // 그 자리에 보인다), 그동안 난 다른 사람의 발소리
  if (rt % SNAP_TICKS === 0) {
    const everyone = [...room.seats.values()].map((s) => [s.id, shown(s)]);
    for (const seat of room.seats.values()) {
      if (!seat.conn) continue;
      seat.conn.send({ t: "snap", rt, tick: seat.game.tick, applied: seat.applied, digest: seat.lastDigest, others: everyone.filter(([id]) => id !== seat.id).map(([, o]) => o), steps: room.steps.filter((s) => s[0] !== seat.id) });
      seat.applied = [];
    }
    room.steps = [];
  }
  if (room.seats.size === 0) room.emptySince ??= room.tick;
  room.tick += 1;
  return count;
}
