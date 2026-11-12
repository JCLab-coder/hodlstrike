// 봇 자리와 빈자리 채우기 (기획서 5-4, docs/봇.md 2-4). 봇은 서버 방의 자리 하나다: 사람과 같은 자리(addSeat)에 앉고, 틱마다
// 세상(senseWorld) → 감각(shared/bot/senses.js) → 봇(shared/bot/bot.js) → 사람의 input 과 같은 칸(wireInput)을 그 자리의 입력 줄에
// 넣는다 (pushInput, 사람의 input 소식이 receive 에서 들어가는 것과 같은 길). 무기 고르기도 사람의 pick 과 같은 pickPrimary.
//
// 빈자리 채우기: '봇과 함께' 로 연 폭탄전 방(room.fill)만. 사람이 모자란 팀을 봇으로 채워 5 대 5.
//  - 채우고 빼는 때는 준비가 열린 틱(startRound 앞, room.onPrep)과 방을 연 때뿐. 싸움 중에는 봇이 들고 나지 않는다
//  - 사람이 들어오면: 방이 꽉 찼고 그 팀에 봇이 있으면, 싸움 중이면 다음 준비까지 기다리고(wait 소식), 아니면 그 팀 봇 하나와 바로 바꾼다
//  - 사람이 모두 나가면 봇도 모두 뺀다 (빈 방을 봇이 돌리지 않는다)
// 같은 팀 봇끼리 아는 것은 팀 알림판(room.calls) 하나: 사람이 팀 채팅으로 알릴 만큼 (가는 지점, 지키는 지점, 본 상대의 자리).

import { buildBotMap } from "../../shared/bot/map.js";
import { createSenses, perceive } from "../../shared/bot/senses.js";
import { createBot, think } from "../../shared/bot/bot.js";
import { botName } from "../../shared/bot/names.js";
import { boardOf, createBoards, post } from "../../shared/bot/team.js";
import { TEAMS, TEAM_MAX, wireInput } from "../../shared/net/protocol.js";
import { addSeat, createRoom, pickPrimary, pushInput, removeSeat, senseWorld, stepRoom } from "./room.js";

const maps = new WeakMap(); // 평면도 → 봇의 지도 (서버가 켜진 뒤 처음 봇을 앉힐 때 한 번 만든다, 0.7 ~ 1.7초)
export function botMapOf(plan) {
  let m = maps.get(plan);
  if (!m) maps.set(plan, (m = buildBotMap(plan)));
  return m;
}

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, use: false };

export const isBot = (seat) => !!seat.bot;
export const humans = (room) => [...room.seats.values()].filter((s) => !s.bot);
const botsOf = (room, team) => [...room.seats.values()].filter((s) => s.bot && (!team || s.team === team));

// 봇 하나를 그 팀에 앉힌다. nextId: 로비의 자리 번호 (사람과 같은 번호 줄)
export function addBot(room, { id, team, level = room.botLevel ?? "normal" }) {
  const taken = new Set([...room.seats.values()].map((s) => s.name));
  const conn = { bot: true, send() {}, kick() {} };
  const seat = addSeat(room, { id, token: `bot-${id}`, name: botName(taken, id), team, conn, spawn: undefined, tick: room.tick });
  const map = botMapOf(room.plan);
  seat.bot = { level, senses: createSenses({ map, level }), brain: createBot({ map, level, seed: ((room.seed * 7919 + id * 104729) >>> 0) || 1 }), seq: 0 };
  room.botLog?.push({ rt: room.tick, kind: "in", id, team, phase: room.match?.phase ?? null });
  return seat;
}

export function removeBot(room, seat) {
  removeSeat(room, seat);
  room.botLog?.push({ rt: room.tick, kind: "out", id: seat.id, team: seat.team, phase: room.match?.phase ?? null });
}

// 사람이 고를 팀: 바라는 팀에 사람이 5 아래면 그 팀, 아니면 사람이 적은 쪽 (같으면 청랑). 사람으로 둘 다 찼으면 null
export function pickHumanTeam(room, want) {
  const n = (t) => humans(room).filter((s) => s.team === t).length;
  if (TEAMS.includes(want) && n(want) < TEAM_MAX) return want;
  const [a, b] = TEAMS.map(n);
  if (a >= TEAM_MAX && b >= TEAM_MAX) return null;
  return a <= b && a < TEAM_MAX ? TEAMS[0] : TEAMS[1];
}

// 준비가 열린 틱 (startRound 바로 앞)과 방을 연 때: 기다린 사람을 앉히고, 팀마다 사람 + 봇 = 5 로 맞춘다
export function fillRoom(lobby, room, seatWaiting) {
  if (!room.fill) return;
  // 기다린 사람: 그 팀 봇 하나를 빼고 앉힌다
  for (const w of (room.waiting ?? []).splice(0)) {
    const bot = botsOf(room, w.team).at(-1);
    if (bot) removeBot(room, bot);
    seatWaiting(w);
  }
  if (humans(room).length === 0) {
    for (const b of botsOf(room)) removeBot(room, b);
    return;
  }
  for (const team of TEAMS) {
    const people = [...room.seats.values()].filter((s) => s.team === team);
    let extra = people.length - TEAM_MAX;
    for (const b of botsOf(room, team).reverse()) if (extra-- > 0) removeBot(room, b);
    for (let k = people.length; k < TEAM_MAX; k++) addBot(room, { id: lobby.nextId++, team });
  }
}

// 사람이 모두 나간 방 (자리가 지워진 뒤): 봇도 뺀다
export function dropBotsIfAlone(room) {
  if (room.fill && humans(room).length === 0 && botsOf(room).length) for (const b of botsOf(room)) removeBot(room, b);
}

// 틱마다 (stepRoom 바로 뒤): 봇 자리마다 세상 → 감각 → 봇 → 다음 틱의 input 과 무기 고르기
export function stepBots(room) {
  const bots = botsOf(room);
  if (!bots.length) return 0;
  const t0 = performance.now();
  const world = senseWorld(room);
  room.boards ??= createBoards();
  for (const seat of bots) {
    const b = seat.bot;
    const base = perceive(b.senses, world, seat.id);
    const board = boardOf(room.boards, base.round, seat.team);
    b.pc = Object.freeze({ ...base, team: board });
    const out = think(b.brain, b.pc);
    post(board, out.say, seat.id, world.tick);
    pushInput(seat, b.seq++, wireInput({ ...NEUTRAL, ...out.input }));
    if (out.pick) pickPrimary(room, seat, out.pick);
  }
  const ms = performance.now() - t0;
  room.botMs = Math.max(room.botMs ?? 0, ms);
  return ms;
}

// 서버가 켜질 때 (main.js): 봇의 지도를 만들고, 버리는 방 하나에서 봇 열로 한 라운드 남짓(ticks)을 돌려 봇과 판의 셈을 미리 데운다.
// 데우지 않으면 봇의 셈이 처음 불리는 판에서 한 틱이 35 ~ 42ms 로 튀었다 (2026-11-12 5-4, harness/botsolo.mjs. 한 스레드로 길게 돌린 판의
// 가장 긴 틱은 4.8ms). 이 방은 로비에 넣지 않고 사람에게 보이지 않는다
export function warmBots(plan, boxes, ticks = 4000) {
  botMapOf(plan);
  const room = createRoom({ name: "warm", plan, map: "warm", seed: 1, boxes, mode: "bomb" });
  for (let k = 0; k < 10; k++) addBot(room, { id: k + 1, team: TEAMS[k % 2] });
  for (let t = 0; t < ticks; t++) (stepRoom(room), stepBots(room));
  return room.tick;
}
