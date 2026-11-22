// 봇 자리와 빈자리 채우기 (기획서 5-4, docs/봇.md 2-4). 봇은 서버 방의 자리 하나다: 사람과 같은 자리(addSeat)에 앉고, 틱마다
// 세상(senseWorld) → 감각(shared/bot/senses.js) → 봇(shared/bot/bot.js) → 사람의 input 과 같은 칸(wireInput)을 그 자리의 입력 줄에
// 넣는다 (pushInput, 사람의 input 소식이 receive 에서 들어가는 것과 같은 길). 무기 고르기도 사람의 pick 과 같은 pickPrimary.
//
// 빈자리 채우기: '봇과 함께' 로 연 폭탄전 방(room.fill)만. 사람이 모자란 팀을 봇으로 채워 5 대 5.
//  - 채우고 빼는 때는 준비가 열린 틱(startRound 앞, room.onPrep)과 방을 연 때뿐. 싸움 중에는 봇이 들고 나지 않는다
//  - 사람이 들어오면: 방이 꽉 찼고 그 팀에 봇이 있으면, 싸움 중이면 다음 준비까지 기다리고(wait 소식), 아니면 그 팀 봇 하나와 바로 바꾼다
//  - 사람이 모두 나가면 봇도 모두 뺀다 (빈 방을 봇이 돌리지 않는다)
// 같은 팀 봇끼리 아는 것은 팀 알림판(room.calls) 하나: 사람이 팀 채팅으로 알릴 만큼 (가는 지점, 지키는 지점, 본 상대의 자리).

import { createSenses, perceive } from "../../shared/bot/senses.js";
import { createBot, think } from "../../shared/bot/bot.js";
import { botName } from "../../shared/bot/names.js";
import { boardOf, createBoards, post } from "../../shared/bot/team.js";
import { TEAMS, TEAM_MAX, heldInput, wireInput } from "../../shared/net/protocol.js";
import { addSeat, createRoom, pickPrimary, pushInput, removeSeat, senseWorld, stepRoom } from "./room.js";
import { botMapOf } from "./botmap.js";
import { SIM_STATS } from "../../shared/bot/body.js";
import { createGrenade, stepGrenade } from "../../shared/sim/grenade.js";
import * as dm from "../../shared/sim/dmath.js";

// 평면도 → 봇의 지도 (서버가 켜진 뒤 처음 쓸 때 한 번 만든다, 0.7 ~ 1.7초). 벽 너머 정보 막기(5-8)도 같은 지도를 쓴다
export { botMapOf };

// 방 하나가 한 틱에 새로 셈할 길 수 (2026-11-16, 기억에 있는 길은 세지 않는다). 이 맥에서 새 길 하나가 0.5 ~ 2ms, 서울 small 기계는
// 그 서너 배라 셋이면 한 틱 봇 판단에 길 찾기가 10ms 를 넘지 않는다 (서버 틱 16.7ms 안)
const BOT_ROUTES_PER_TICK = 6;
// 방 하나의 한 틱에 판단이 새로 셈할 길 수의 상한 (2026-11-22, 기획서 5-12 의 서울 33ms 줄). 위 한도는 몸의 길만 거르고, 판단의 길 찾기
// (모일 자리, 엇갈려 설 자리 후보, 돌아다닐 곳 등) 는 거르지 않아 한 틱에 새 길이 6 ~ 14개 몰렸다 (서울 small 에서 판단 16.5 ~ 24.6ms).
// 이 틱에 방의 봇들이 새로 셈한 길이 이만큼에 닿으면 남은 봇은 감각은 그대로 하고 판단만 다음 틱으로 미룬다 (그 틱은 앞 틱의 입력에서 누르고 있는 것과 시점만, protocol.js 의 heldInput)
export const BOT_THINK_ROUTES = { cap: 3 };
// 준비 첫 틱의 라운드 채비를 한 틱에 이만큼씩 자리 차례로 (shared/bot/mind.js 의 roundSlot, 2026-11-16 서울의 준비 틱 튐)
const BOT_ROUND_PER_TICK = 2;
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, use: false };

export const isBot = (seat) => !!seat.bot;
export const humans = (room) => [...room.seats.values()].filter((s) => !s.bot);
const botsOf = (room, team) => [...room.seats.values()].filter((s) => s.bot && (!team || s.team === team));

// 봇 하나를 그 팀에 앉힌다. nextId: 로비의 자리 번호 (사람과 같은 번호 줄)
// spec (장면 봇, 하네스의 시험 자리 길이 켜졌을 때만 lobby.js 가 넘긴다, harness/botlive.mjs): { spawn: 'at:x,y,yaw', stay: true 면 그 자리에서
// 그쪽을 보고 서 있기, site: 지킬 지점, spend: 싸움이 열리면 먼저 땅에 쏠 발 수 (사람과 같은 입력으로) }
export function addBot(room, { id, team, level = room.botLevel ?? "normal", spec = null }) {
  const taken = new Set([...room.seats.values()].map((s) => s.name));
  const conn = { bot: true, send() {}, kick() {} };
  const spawn = typeof spec?.spawn === "string" && /^at:-?[\d.]+,-?[\d.]+,-?[\d.]+$/.test(spec.spawn) ? spec.spawn : undefined;
  const seat = addSeat(room, { id, token: `bot-${id}`, name: botName(taken, id), team, conn, spawn, tick: room.tick });
  const map = botMapOf(room.plan);
  // 봇이 던지기를 미리 굴려 볼 게임 충돌 상자 (2026-11-17)
  if (!map.boxes && room.boxes) map.boxes = room.boxes;
  const at = spawn ? spawn.slice(3).split(",").map(Number) : null;
  // crouch: 앉아서 지킨다 (5-7 둘째 지시의 사람 판 '머리만 내놓기', 창턱은 앉은 봇의 눈에서만 머리만이 된다)
  const stay = spec?.stay && at ? { at: [at[0], at[1]], lookYaw: (at[2] * Math.PI) / 180, crouch: spec.crouch === true } : null;
  // 장면 봇은 그 난이도로 (하네스의 시험 자리 길, 5-7 셋째 지시의 사람 판 난이도 판)
  if (spec?.level) level = spec.level;
  seat.bot = { level, senses: createSenses({ map, level }), brain: createBot({ map, level, seed: ((room.seed * 7919 + id * 104729) >>> 0) || 1, stay, site: typeof spec?.site === "string" ? spec.site : null }), seq: 0, spend: Number.isInteger(spec?.spend) ? Math.min(30, Math.max(0, spec.spend)) : 0 };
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
  // 장면 봇 (하네스의 시험 자리 길에서만, harness/botlive.mjs): 채우는 대신 적힌 봇만 한 번 앉힌다
  if (room.botSpec) {
    if (!room.botSpecDone) for (const spec of room.botSpec) addBot(room, { id: lobby.nextId++, team: spec.team, spec });
    room.botSpecDone = true;
    return;
  }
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
  // 팀마다 사람 + 봇 = 채울 수 (방을 만들 때 고른 수, 방장이 준비 동안 바꾼다. 기획서 5-7 셋째 지시. 옛 길은 5)
  for (const team of TEAMS) {
    const target = Math.min(TEAM_MAX, room.fillTo?.[team] ?? TEAM_MAX);
    const people = [...room.seats.values()].filter((s) => s.team === team);
    let extra = people.length - target;
    for (const b of botsOf(room, team).reverse()) if (extra-- > 0) removeBot(room, b);
    for (let k = people.length; k < target; k++) addBot(room, { id: lobby.nextId++, team });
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
  // 이 틱 봇 일의 나눔 (서버의 1초 기록, 기획서 5-7 둘째 지시): 세상 만들기, 감각, 판단과 몸, 길 찾기와 시선 셈을 부른 수
  // sims: 수류탄 미리 굴리기를 실제로 한 수 (2026-11-22 더함, 기획서 5-12 의 서울 33ms 줄: 길 찾기 0번인 무거운 판단 틱을 가르려고)
  const part = { world: performance.now() - t0, sense: 0, think: 0, route: 0, line: 0, sims: 0 };
  const sims0 = SIM_STATS.raw;
  const map = bots[0].bot.senses.map ?? null;
  const calls0 = map?.calls ? { ...map.calls } : null;
  room.boards ??= createBoards();
  // 이 방의 이 틱에 새로 셈할 길 수 (shared/bot/map.js 의 routeAllowed. 지도는 방들이 함께 쓰나 방의 봇 틱은 이 안에서 끝난다)
  if (map) map.routeLeft = BOT_ROUTES_PER_TICK;
  // 봇 한 명 한 틱의 시간 (하네스가 room.botTimes 를 켤 때만 적는다, harness/botcheck.mjs 의 성능 줄. 기획서 5-5)
  const times = room.botTimes;
  const new0 = map?.calls?.routeNew ?? 0;
  part.deferred = 0;
  for (const [i, seat] of bots.entries()) {
    seat.bot.brain.mind.roundSlot = Math.floor(i / BOT_ROUND_PER_TICK);
    const a = times ? performance.now() : 0;
    const b = seat.bot;
    const s0 = performance.now();
    const base = perceive(b.senses, world, seat.id);
    const s1 = performance.now();
    // 판단 미루기 (위 BOT_THINK_ROUTES): 앞 틱의 입력이 있을 때만 (처음 판단은 미루지 않는다). 미룬 틱에도 감각 (pc) 은 그 틱 것으로 둔다.
    // 처음 꼴은 pc 를 앞 틱 것으로 두어 botcheck 의 '벽 너머 앎' (pc 의 본 상대가 그 틱에 가렸는가) 이 0 → 61 이었다 (2026-11-22).
    // 싸우는 봇을 빼는 꼴은 새 길이 줄지 않아 (한 틱에 14 → 13) 버렸다
    if (map && b.lastWire && (map.calls.routeNew ?? 0) - new0 >= BOT_THINK_ROUTES.cap) {
      b.pc = Object.freeze({ ...base, team: boardOf(room.boards, base.round, seat.team) });
      part.sense += performance.now() - s0;
      pushInput(seat, b.seq++, heldInput(b.lastWire), world.tick); // 서버가 입력이 닿지 않은 틱에 쓰는 것과 같은 꼴 (한 번 누른 것은 지운다)
      part.deferred += 1;
      if (times) times.push(performance.now() - a);
      continue;
    }
    const board = boardOf(room.boards, base.round, seat.team);
    b.pc = Object.freeze({ ...base, team: board });
    const out = think(b.brain, b.pc);
    part.sense += s1 - s0;
    part.think += performance.now() - s1;
    post(board, out.say, seat.id, world.tick);
    // 장면 봇의 spend (시험 자리 길에서만): 싸움이 열리면 먼저 그만큼 땅에 쏜다 (탄이 적은 봇의 장면, 사람과 같은 입력)
    if (b.spend > 0 && base.round?.phase === "fight") {
      b.spent0 ??= seat.game.stats.shots;
      if (seat.game.stats.shots - b.spent0 < b.spend) out.input = { ...out.input, fire: true, pitch: -1.2, forward: false, back: false, left: false, right: false };
      else b.spend = 0;
    }
    // vt: 봇이 본 세상의 방 시각 (렉 보정, 기획서 5-6. 사람의 화면이 그린 방 시각과 같은 칸, 같은 셈으로 되돌린다)
    b.lastWire = wireInput({ ...NEUTRAL, ...out.input });
    pushInput(seat, b.seq++, b.lastWire, world.tick);
    if (out.pick) pickPrimary(room, seat, out.pick);
    if (times) times.push(performance.now() - a);
  }
  const ms = performance.now() - t0;
  room.botMs = Math.max(room.botMs ?? 0, ms);
  if (calls0) (part.route = map.calls.route - calls0.route), (part.line = map.calls.line - calls0.line), (part.routeNew = (map.calls.routeNew ?? 0) - (calls0.routeNew ?? 0)), (part.routeDenied = (map.calls.routeDenied ?? 0) - (calls0.routeDenied ?? 0));
  part.sims = SIM_STATS.raw - sims0;
  room.botPart = part;
  if (map) map.routeLeft = null;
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
  warmThrows(plan, boxes, WARM_THROWS);
  return room.tick;
}

// 수류탄 굴리기 데우기 (2026-11-20, 기획서 5-9 서울 봇 방 틱): 봇이 던지기 전에 수류탄을 미리 굴리는 셈 (shared/bot/body.js 의 simLand) 이 서울 (Node 18)
// 에서 섬광 준비 틱에 30ms 남짓 튀었다. 버리는 수류탄을 맵 위 정한 자리에서 정한 쪽으로 굴려 그 셈을 미리 데운다. 봇의 기억 (길, 굴린 결과) 은
// 건드리지 않아 봇이 하는 일은 같다
const WARM_THROWS = 3000;
function warmThrows(plan, boxes, n) {
  let x = 0x5eed;
  const rnd = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 4294967296;
  const [w, h] = plan.size ?? [96, 96];
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const e = -0.3 + rnd() * 1.2;
    const sp = 6 + rnd() * 10;
    const gr = createGrenade(0, "flash", [rnd() * w, rnd() * h, 0.5 + rnd() * 1.5], [dm.cos(a) * dm.cos(e) * sp, dm.sin(a) * dm.cos(e) * sp, dm.sin(e) * sp], 0, 96);
    for (let k = 0; k < 96; k++) stepGrenade(gr, boxes);
  }
}
