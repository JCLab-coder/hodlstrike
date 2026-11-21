// 방 하나: 자리(seat)마다 sim 한 판을 들고, 서버의 게임 시계가 틱을 넘길 때마다(stepRoom) 줄 선 입력을 하나씩 넣는다.
// 판정은 모두 sim(shared/sim, 클라이언트와 같은 파일)이 정한다. 클라이언트는 입력만 보낸다 (기획서 3-1).
// 자리마다 판이 따로다: 같은 방 사람의 자리, 자세, 걸음, 발소리를 서로에게 보낸다 (3-4, 3-6). 서로 맞히기(3-7)는 방이 한 틱에 자리를
// 모두 돌린 뒤 그 틱의 공격과 폭발을 다른 사람의 판정 상자와 몸에 대어 판정하고(shared/sim/versus.js), 피해를 맞은 사람의 판에 넣는다.
// 입력은 틱마다 넣지만 보내기는 SNAP_TICKS 틱마다 한 번 (snap, 기획서 3-6).
// 방들, 연결, token, 방 이름은 lobby.js 가 맡는다. 시계와 소켓은 모른다.
//
// 폭탄전 방 (기획서 4-1): 방을 열 때 mode "bomb" 이면 판 하나(shared/sim/round.js)를 쥐고, 한 틱을 돌고 판정까지 마친 뒤 팀마다 산 사람
// 수로 판을 한 틱 진행시킨다. 상태가 바뀌면 방 사람 모두에게 round 소식을 보낸다. 자유 방은 판이 없다 (3단계 그대로).
//
// 연결과 자리 (기획서 3-3): 연결이 끊겨도 자리는 SEAT_HOLD_SECONDS 동안 남고, 그동안 그 판은 멈춰 있다. 같은 token 으로 다시 붙으면
// 그 자리로 돌아간다. 'bye' 나 장난으로 끊긴 자리는 바로 지운다.

import { HURT, TICK_RATE, ticks } from "../../shared/config.js";
import { aimAngles, aimDirection, blindByOther, bodyPoints, createGame, eyePosition, hurtByOther, setRoundRules, stepGame } from "../../shared/sim/game.js";
import { rawDamage } from "../../shared/sim/damage.js";
import { blastOn, flashStrength, flashWhite, smokeState } from "../../shared/sim/grenade.js";
import { bombNoises } from "../../shared/hearing.js";
import { playerHitboxes } from "../../shared/sim/health.js";
import { attackDamageDef, judgeAttack, nearBodies } from "../../shared/sim/versus.js";
import * as dm from "../../shared/sim/dmath.js";
import { DEFAULT_WEAPON, PRIMARY_WEAPONS, weaponDef } from "../../shared/weapons.js";
import { createMatch, roundMessage, stepMatch } from "../../shared/sim/round.js";
import { stepBomb } from "../../shared/sim/bomb.js";
import { BOMB, ruleTicks } from "../../shared/rules.js";
import { tickDigest } from "../../shared/sim/digest.js";
import { bodyHeight } from "../../shared/sim/player.js";
import { DROP_SLACK, INPUT_BUFFER, OWED_TICKS, PROTOCOL, SEAT_HOLD_SECONDS, SNAP_TICKS, TEAMS, TEAM_MAX, TEAM_SPAWNS, decodeOther, encodeOther, foldDropped, heldInput, neutralInput } from "../../shared/net/protocol.js";
import { REWIND_LIMIT_TICKS, createHistory, othersAt, rewindOf } from "../../shared/net/lagcomp.js";
import { seenEye, sightRadius, singleEye, wideEyes } from "../../shared/net/sight.js";
import { overheadPose } from "../../shared/net/overhead.js";
import { botMapOf } from "./botmap.js";
import { shownHitboxes } from "../../shared/sim/versus.js";

const REST_CATCHUP = process.env.HODL_OLD_HELD !== "1"; // 쉬고 따라잡기 (아래 사람 자리의 입력). HODL_OLD_HELD=1 이면 들고 가던 옛 길 (하네스의 고치기 전 판)
const MAX_QUEUE = 120; // 줄 선 입력이 이보다 많으면(2초 치) 오래된 것부터 버린다
const HOLD_TICKS = ticks(SEAT_HOLD_SECONDS);
const MOVING = 0.3; // 이보다 빠르면 걷는 것으로 본다 (m/s, 수평)
const BOARD_TICKS = ticks(1); // 점수판 소식 간격 (기획서 4-7)
const HURT_SHOWN = ticks(HURT.shownSeconds); // 맞은 쪽 화살표가 뜨는 시간 (봇의 감각, 5-5)

// boxes: 평면도에서 한 번 만든 충돌 상자 (모든 방과 자리가 나눠 쓴다)
// mode: "free" (자유롭게 노는 방) 이나 "bomb" (폭탄전, 기획서 4-1)
export function createRoom({ name, plan, map, seed = 1, boxes, mode = "free" }) {
  // history: snap 마다 보낸 다른 사람 자리 (렉 보정, 기획서 5-6). lagLog: 한도를 넘어 되돌리지 않은 발 (서버 기록, lobby.js 가 모은다)
  const room = { name, plan, map, seed, boxes, mode, tick: 0, seats: new Map(), emptySince: null, rosterDirty: false, steps: [], shots: [], bursts: [], hits: [], spawns: [], calls: [], noises: [], history: createHistory(), lagLog: [] };
  if (mode === "bomb") Object.assign(room, { match: createMatch(room.tick, TEAMS), roundLog: [], stats: new Map() });
  return room;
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
  // 시험 자리 (하네스 길이 켜졌을 때만 들어온다): 평면도의 자리 id, 또는 'at:x,y,yaw' (기획서 4-2, shared/sim/game.js 의 spawnPoint)
  if (want && (all.some((s) => s.id === want) || /^at:-?[\d.]+,-?[\d.]+,-?[\d.]+$/.test(want))) return want;
  // 폭탄전 방은 그 라운드에 맡은 쪽의 시작 자리 (전반 후반에 바뀐다, 기획서 4-4). 자유 방은 팀마다 정해진 쪽
  const side = room.match ? (team === room.match.attack ? "attack" : "defend") : TEAM_SPAWNS[team];
  const mine = all.filter((s) => s.team === side);
  const used = new Set([...room.seats.values()].filter((s) => s.team === team && s.id !== seatId).map((s) => s.spawn));
  return (mine.find((s) => !used.has(s.id)) ?? mine[0] ?? all[0]).id;
}

// 자리 하나를 그 팀의 시작 자리에 새 판으로 (들어올 때, 팀을 바꿀 때)
// tick: 판을 시작할 게임 틱 (클라이언트 화면의 틱을 되돌리지 않게. 팀을 바꾸면 지금 판의 틱을 잇는다)
// wantSpawn 이 없으면 들어올 때 받은 시험 자리(harness/testseat.mjs 가 켜졌을 때만 있다)를 지킨다 (팀을 바꿔도)
// rules: 폭탄전 방의 라운드 규칙 (setRoundRules, welcome 에 실어 클라이언트도 같은 값으로 판을 연다. 기획서 4-4)
function startGame(room, seat, wantSpawn = seat.testSpawn, tick = seat.game?.tick ?? 0, rules = withPrimary(seat, joinRules(room, tick))) {
  seat.spawn = pickSpawn(room, seat.team, seat.id, wantSpawn);
  seat.game = createGame(room.plan, seat.seed, seat.spawn, room.boxes);
  seat.game.tick = tick;
  seat.rules = rules;
  setRoundRules(seat.game, rules);
  seat.wasDead = seat.game.health.dead;
  seat.queue.length = 0;
  seat.buffering = true;
  seat.started = false;
  seat.owed = 0;
  seat.behind = 0;
  seat.rest = [];
  seat.extra = [];
  seat.applied = [];
  seat.hurts = [];
  seat.judged = [];
  seat.near = [];
  seat.blinds = [];
  seat.last = neutralInput(seat.game.player.yaw);
  seat.lastDigest = null;
}

// 판 중간에 들어오거나 팀을 바꾼 자리의 라운드 규칙 (기획서 4-4): 준비면 남은 준비 동안 멈춘 채로 살고, 싸움, 끝, 판 끝이면 쓰러진 채(구경)로
// 다음 준비를 기다린다. 자유 방은 과녁 빼기만 (5-7). tick: 그 자리 판의 지금 틱
function joinRules(room, tick) {
  const m = room.match;
  // 자유 방: 연습 과녁은 하네스가 켠 방만 (기획서 5-7, lobby.js 의 room.targets). 그 밖의 규칙은 없다
  if (!m) return room.targets ? {} : { noTargets: true };
  if (m.phase === "prep") return { frozenUntil: tick + Math.max(0, m.since + ruleTicks("prepSeconds") - room.tick), noRespawn: true, noTargets: true };
  return { noRespawn: true, spectate: true, noTargets: true };
}

// 그 자리의 라운드 규칙에 고른 주무기를 더한다 (기획서 4-6. 고르지 않았으면 참매)
const withPrimary = (seat, rules) => (rules.noRespawn ? { ...rules, primary: seat.primary ?? DEFAULT_WEAPON } : rules);

// 무기 고르기 (기획서 4-6): 폭탄전 방의 준비일 때만. 그 자리를 그 주무기로 새 판에서 다시 시작하고(준비 동안은 멈춰 있어 자리가 그대로다)
// 시선은 그대로 두라는 welcome 을 보낸다. 받았으면 true
export function pickPrimary(room, seat, weapon) {
  const m = room.match;
  if (!m || m.phase !== "prep" || !PRIMARY_WEAPONS.includes(weapon)) return false;
  seat.primary = weapon;
  const tick = seat.game.tick;
  startGame(room, seat, seat.testSpawn, tick, withPrimary(seat, joinRules(room, tick)));
  seat.conn?.send(welcome(room, seat, false, { keepView: true }));
  return true;
}

// 준비가 열린 틱: 모든 자리를 그 라운드에 맡은 쪽의 시작 자리에서 새 판으로, 준비 동안 멈춤. 붙어 있는 사람에게 새 welcome,
// 끊겨 비워 둔 자리는 돌아올 때 새 welcome (restarted). 판이 새로 열렸으면 쓰러뜨린 수와 쓰러진 수를 새로 센다
function startRound(room) {
  const m = room.match;
  // 빈자리 채우기 (기획서 5-4, server/src/bots.js): 봇이 들고 나는 것은 준비가 열린 이 틱뿐이다 (싸움 중에는 없다)
  room.onPrep?.(room);
  if (m.newMatch) (room.stats = new Map()), (m.newMatch = false);
  // 사람이 모자라 다시 연 준비 (기획서 4-8): 혼자 둘러보던 시선을 8초마다 되돌리지 않는다 (자리와 규칙 틱은 그대로)
  const keep = m.reprep ? { keepView: true } : {};
  m.reprep = false;
  for (const seat of room.seats.values()) {
    const tick = seat.game.tick;
    startGame(room, seat, seat.testSpawn, tick, withPrimary(seat, { frozenUntil: tick + ruleTicks("prepSeconds"), noRespawn: true, noTargets: true }));
    if (seat.conn) seat.conn.send(welcome(room, seat, false, keep));
    else seat.restarted = true;
  }
}

// 쓰러뜨린 수와 쓰러진 수 (판마다, 기획서 4-4)
const statOf = (room, id) => room.stats.get(id) ?? room.stats.set(id, { kills: 0, deaths: 0 }).get(id);
function countDeaths(room) {
  for (const s of room.seats.values()) {
    const dead = s.game.health.dead;
    if (dead && !s.wasDead) statOf(room, s.id).deaths += 1;
    s.wasDead = dead;
  }
}

// live: 싸움 중에 들어와도 구경이 아니라 산 채로 시작 ('아무 방이나' 로 봇과 바꿔 들어온 사람, 기획서 5-11). 쓰러지면 다음 라운드까지 구경
export function addSeat(room, { id, token, name, team, conn, spawn, tick = 0, live = false }) {
  const seat = { id, token, name, team, seed: (room.seed + id - 1) >>> 0, conn, game: null, queue: [], last: null, lastSeq: -1, appliedSeq: -1, lastDigest: null, goneTick: null, buffering: true, applied: [], life: 0, hurts: [], judged: [], near: [] };
  seat.testSpawn = spawn ?? undefined;
  room.seats.set(id, seat);
  if (live && room.match?.phase === "fight") startGame(room, seat, spawn, tick, withPrimary(seat, { noRespawn: true, noTargets: true }));
  else startGame(room, seat, spawn, tick);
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

// vt: 그 입력을 만들 때 화면이 그린 다른 사람의 방 시각 (렉 보정, 기획서 5-6. 봇은 본 세상의 방 시각). 없으면 되돌리지 않는다
export function pushInput(seat, seq, input, vt = null) {
  seat.lastSeq = seq;
  seat.queue.push({ seq, input, vt: typeof vt === "number" && Number.isFinite(vt) ? vt : null });
  if (seat.queue.length > MAX_QUEUE) seat.queue.shift();
}

// extra: 더 실을 것 (무기 고르기의 keepView)
export function welcome(room, seat, resumed, extra = {}) {
  const w = { t: "welcome", protocol: PROTOCOL, id: seat.id, token: seat.token, resumed, room: room.name, mode: room.mode, name: seat.name, team: seat.team, map: room.map, seed: seat.seed, spawn: seat.spawn, tickRate: TICK_RATE, tick: seat.game.tick, ack: seat.appliedSeq, digest: seat.lastDigest, ...seat.rules };
  if (room.match) w.round = roundFor(room, room.tick, seat.team);
  return { ...w, ...extra };
}

// 폭탄전 판 한 틱 (기획서 4-1): 이 틱을 모두 돌고 판정까지 마친 뒤의 산 사람으로. rt 는 이 틱을 돌고 난 방 시각
// 산 사람: 붙어 있고 쓰러지지 않은 자리 (끊겨 서 있는 사람은 맞지도 않으므로 세지 않는다). 사람이 없는 팀은 전멸이 아니다
function stepRoundOf(room, rt) {
  const m = room.match;
  // 폭탄 주인, 설치, 해체 (기획서 4-2, shared/sim/bomb.js): 이 틱의 입력(E)과 이 틱을 돈 뒤의 자리, 이 틱에 맞았는지로
  const people = [...room.seats.values()]
    .sort((a, b) => a.id - b.id)
    .map((s) => {
      const p = s.game.player;
      // G: 수류탄을 들지 않았을 때만 폭탄을 떨어뜨린다 (들고 있으면 sim 이 다음 수류탄으로 바꾼다, 기획서 4-3)
      const drop = !!s.conn && !!s.last?.cycleGrenade && weaponDef(s.game.weapon.id).kind !== "grenade";
      return { id: s.id, team: s.team, connected: !!s.conn, live: !!s.conn && !s.game.health.dead, dead: s.game.health.dead, use: !!s.conn && !!s.last?.use, drop, grounded: p.grounded, x: p.x, y: p.y, z: p.z, yaw: p.yaw, hurt: s.hurtTick === rt };
    });
  // 이 틱에 갈렸는지 보려고 그 전 결과를 적어 둔다. 해체는 stepBomb 안에서 라운드를 끝내므로 그보다 먼저 (2026-11-10 4-7: 뒤에 적어
  // 해체로 갈린 라운드가 서버 기록에 남지 않았고, 해체로 판이 끝나면 결과의 사람 줄이 비었다. harness/roundlive.mjs 가 찾았다)
  const ended = m.result;
  stepBomb(m, rt, people, room.plan.sites ?? []);
  countDeaths(room);
  const alive = {};
  for (const s of room.seats.values()) {
    const t = (alive[s.team] ??= { members: 0, alive: 0, connected: 0 });
    t.members += 1;
    if (s.conn) t.connected += 1;
    if (s.conn && !s.game.health.dead) t.alive += 1;
  }
  const ev = stepMatch(m, rt, alive);
  if (ev === "prep") startRound(room);
  if (m.result && m.result !== ended) {
    room.roundLog.push({ round: m.round, winner: m.result.winner, reason: m.result.reason, rt, score: { ...m.score } });
    if (m.result.reason === "exploded") explode(room, m, rt);
    // 판 끝: 사람마다 이름, 팀, 쓰러뜨린 수, 쓰러진 수 (폭발로 쓰러진 것까지 센 뒤)
    if (m.phase === "over") {
      countDeaths(room);
      m.final.players = [...room.seats.values()].map((s) => ({ id: s.id, name: s.name, team: s.team, ...statOf(room, s.id) }));
    }
  }
  if (m.changed) {
    m.changed = false;
    // 팀마다 따로 (폭탄 주인과 떨어진 자리는 공격팀에게만, 기획서 4-3)
    const msgs = Object.fromEntries(TEAMS.map((t) => [t, roundFor(room, rt, t)]));
    for (const seat of room.seats.values()) seat.conn?.send(msgs[seat.team]);
  }
}

// 사람 화면에 보내는 round 소식: 설치와 해체에 그 일을 시작한 사람의 발 자리(at)를 싣는다 (기획서 5-8). 화면은 설치 중 숫자판 소리와
// 해체 딸깍을 그 사람의 받은 자리에서 내는데, 벽 너머라 snap 에서 빠진 사람은 자리가 없다. 설치와 해체는 0.1m 넘게 움직이면 끊기므로
// 시작할 때의 자리가 소리의 자리다. 봇의 감각(senseWorld)은 roundMessage 그대로 (서버의 자리로 듣는다)
function roundFor(room, rt, team) {
  const msg = roundMessage(room.match, rt, team);
  for (const k of ["planting", "defusing"]) {
    const w = msg.bomb[k];
    const p = w && room.seats.get(w.id)?.game.player;
    if (p) w.at = [cm(p.x), cm(p.y), cm(p.z)];
  }
  return msg;
}

// 점수판 소식: [id, 쓰러뜨린 수, 쓰러진 수, 핑(ms, 서버가 잰 게임 안 왕복의 마지막 값, 없으면 null)]
export function board(room) {
  return { t: "board", players: [...room.seats.values()].map((s) => [s.id, statOf(room, s.id).kills, statOf(room, s.id).deaths, s.ping ?? null]) };
}

// 방장 (기획서 5-7 셋째 지시): 방을 연 사람. 나갔으면 남은 사람 가운데 먼저 들어온 사람 (번호가 작은). 사람이 없으면 null
export function hostOf(room) {
  const s = room.host != null ? room.seats.get(room.host) : null;
  if (s && !s.bot) return room.host;
  const next = [...room.seats.values()].filter((x) => !x.bot).sort((a, b) => a.id - b.id)[0];
  room.host = next ? next.id : null;
  return room.host;
}

export function roster(room) {
  // host: 방장 (봇 칸을 바꿀 수 있다), bots: 봇과 함께인 방의 난이도와 팀마다 채울 수 (사람끼리만이면 null, 기획서 5-7 셋째 지시)
  const bots = room.fill ? { level: room.botLevel ?? "normal", fill: { ...(room.fillTo ?? {}) } } : null;
  return { t: "roster", room: room.name, host: hostOf(room), bots, players: [...room.seats.values()].map((s) => ({ id: s.id, name: s.name, team: s.team, connected: !!s.conn, ...(s.bot ? { bot: true, level: s.bot.level } : {}) })) };
}

// 폭탄이 터진다 (기획서 4-2): 수류탄과 같은 셈(blastOn)에 폭탄 자리와 규칙 표의 피해, 반지름을 넣어 방의 살아 있고 붙어 있는 사람 모두에게.
// 방탄복은 수류탄처럼 몸통 피해로 막고 관통력은 천둥과 같다. 쏜 사람은 설치한 사람 (나갔으면 0). 같은 팀 가리기는 4-3
function explode(room, m, rt) {
  const at = m.bomb.at;
  if (!at) return;
  room.noises.push({ kind: "bombExplode", by: null, at: [at[0], at[1], at[2] + 0.15] });
  const blast = { damage: BOMB.bombDamage, radius: BOMB.bombRadius };
  const { armorPenetration } = weaponDef("frag");
  const shooter = room.seats.get(m.bomb.planter) ?? { id: 0 };
  for (const s of room.seats.values()) {
    if (!s.conn || s.game.health.dead) continue;
    if (s.team === m.attack) continue; // 같은 팀(설치한 팀)은 다치지 않는다 (기획서 4-3)
    const r = blastOn(room.boxes, bodyPoints(s.game.player), at, blast);
    if (!r) continue;
    const p = s.game.player;
    const away = [p.x - at[0], p.y - at[1], 0];
    const len = dm.hypot(...away) || 1;
    hurtSeat(room, shooter, null, s, "body", r.raw, armorPenetration, at, [p.x, p.y, p.z + 1.1], away.map((x) => x / len), "blast", rt, "bomb");
  }
}

// 다른 사람에게 보이는 자리와 걸음 (판정에 쓰지 않는다. 그리기만)
function gaitOf(seat) {
  const g = seat.game;
  const p = g.player;
  if (g.health.dead) return "idle";
  if (!p.grounded) return "air";
  const moving = dm.hypot(p.vx, p.vy) > MOVING;
  if (p.crouch > 0.5) return moving ? "crouch_walk" : "crouch_idle";
  if (!moving) return "idle";
  return seat.last?.walk ? "walk" : "run";
}
function shown(seat) {
  const p = seat.game.player;
  return encodeOther({ id: seat.id, team: seat.team, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, h: bodyHeight(p), dead: seat.game.health.dead, grounded: p.grounded, gait: gaitOf(seat), life: seat.life });
}

const r3 = (v) => Math.round(v * 1000) / 1000;
const cm = (v) => Math.round(v * 100) / 100;

// 맞을 수 있는 사람: 붙어 있고 쓰러지지 않은 자리 (끊겨 서 있는 사람은 맞지 않는다, 기획서 3-7). 나는 빼고
function people(room, me) {
  const out = [];
  for (const s of room.seats.values()) if (s !== me && s.conn && !s.game.health.dead) out.push({ id: s.id, seat: s, boxes: playerHitboxes(s.game.player, s.game.health) });
  return out;
}

// 렉 보정 (기획서 5-6): 맞을 수 있는 사람(지금 붙어 있고 쓰러지지 않은 사람)을 쏜 사람 화면의 방 시각 vt 의 자리로.
// 자리는 snap 으로 보낸 것을 화면과 같은 셈(interp.js 의 blendAt)으로 이은 것. 그 snap 들에 없거나 쓰러져 있던 사람은 맞지 않는다
function peopleAt(room, me, vt) {
  const then = othersAt(room.history, vt);
  const out = [];
  for (const p of people(room, me)) {
    const o = then?.get(p.id);
    if (o && !o.dead) out.push({ id: p.id, seat: p.seat, boxes: shownHitboxes(o), then: o });
  }
  return out;
}

// 내 몸을 막을 수 있는 다른 사람의 몸: 붙어 있고 쓰러지지 않은 자리 (끊겨 서 있는 사람은 막지 않는다)
function bodiesOf(room, me) {
  const out = [];
  for (const s of room.seats.values()) {
    if (s === me || !s.conn || s.game.health.dead) continue;
    const p = s.game.player;
    out.push({ x: p.x, y: p.y, z: p.z, h: bodyHeight(p) });
  }
  return out;
}

// 사람의 몸은 그 사람 화면이 그린 대로 막는다 (기획서 5-9 의 (나), 2026-11-19): 그 입력의 vt (화면이 그 입력을 만들 때 그린 장의 방 시각)
// 에 렉 보정 기록(화면이 받은 것과 같은 mm 값)을 같은 함수(othersAt)로 이은 자리. 화면도 같은 장의 자리로 내 몸을 막으므로(online.js,
// syncbot.mjs) 몸이 닿아도 두 판이 갈라지지 않는다. 붙어 있고(끊겨 서 있는 사람은 막지 않는다, bodiesOf 와 같다) 그 장에서 쓰러지지 않은 사람.
// 그 장에 없던 사람(벽 너머로 거른 상대 말고, 기록에 없는 사람)은 막지 않는다. vt 가 없거나 한도를 넘으면 null (지금 자리로 막는다)
function drawnBodiesOf(room, me, vt) {
  if (typeof vt !== "number" || !Number.isFinite(vt) || room.tick + 1 - vt > REWIND_LIMIT_TICKS) return null;
  const then = othersAt(room.history, vt);
  if (!then) return null;
  const out = [];
  for (const [id, o] of then) {
    if (id === me.id || o.dead) continue;
    const s = room.seats.get(id);
    if (!s || !s.conn) continue;
    out.push({ x: o.x, y: o.y, z: o.z, h: o.h });
  }
  return out;
}

// 벽 너머 정보 막기 (기획서 5-8, shared/net/sight.js): 받는 사람의 넓힌 눈. 폭탄전에서 쓰러졌으면 구경 대상의 눈 (화면이 보낸 watch 가
// 같은 팀이고 쓰러지지 않았으면 그 사람, 아니면 화면과 같은 차례로 가장 작은 번호), 아무도 없으면 쓰러진 자리 위 내려다보는 눈 하나
// 넓힌 눈의 바탕: { key, make }. key 는 make 가 쓰는 것(반지름, 발 자리, 눈 높이 또는 내려다보는 자리) 모두를 적은 글자라, key 가 같으면
// make 가 같은 넓힌 눈을 만든다 (아래 othersFor 가 지난 snap 의 판정을 다시 쓰는 기억)
function sightEyes(room, map, seat) {
  const g = seat.game;
  const R = sightRadius(seat.ping);
  const wide = (p) => {
    const e = eyePosition(p);
    return { key: `w${R}:${p.x}:${p.y}:${p.z}:${e[2]}`, make: () => wideEyes(map, p, e, R) };
  };
  if (room.match && g.health.dead) {
    let target = null;
    let first = null;
    for (const s of room.seats.values()) {
      if (s === seat || s.team !== seat.team || s.game.health.dead) continue;
      if (s.id === seat.watch) target = s;
      if (!first || s.id < first.id) first = s;
    }
    const t = target ?? first;
    if (t) return wide(t.game.player);
    const p = g.player;
    return {
      key: `o:${p.x}:${p.y}:${p.z}`,
      make: () => {
        const o = overheadPose(p, room.boxes);
        return singleEye([o.x, o.y, o.z]);
      },
    };
  }
  return wide(g.player);
}

// seat 에게 보낼 다른 사람 (everyone: [id, 보낼 모양, 자리]). 같은 팀은 모두, 상대는 넓힌 눈에서 보이는 사람만.
// 봇 자리는 거르지 않는다 (받은 snap 을 읽지 않는다). 하네스가 room.sightAll 을 켜면 봇 자리도 사람처럼 거른다.
// 같은 판정의 기억 (판정은 같다, 서울 판에서 막기 셈이 무거워 2026-11-19 더함): 넓힌 눈의 key 와 상대의 발 자리, 몸 높이가 지난 snap 과
// 모두 같으면 지난 판정을 쓴다 (준비 시간에는 모두 멈춰 있다). 같은 snap 에 같은 key 의 눈(같은 사람을 구경하는 쓰러진 사람들)은 판정을 나눈다
function othersFor(room, seat, everyone) {
  if (seat.bot && !room.sightAll) return everyone.filter(([id]) => id !== seat.id).map(([, o]) => o);
  const map = botMapOf(room.plan);
  const src = sightEyes(room, map, seat);
  const shared = room.sightShared?.get(src.key);
  let view = shared?.view ?? null;
  const memo = (seat.sightMemo ??= new Map()); // 상대 id → { 지난 판정의 key 와 자리, 판정, 보인 눈 hint, 막은 담 walls }
  const out = [];
  for (const [id, o, s] of everyone) {
    if (s === seat) continue;
    if (s.team === seat.team) {
      out.push(o);
      continue;
    }
    const q = s.game.player;
    const h = bodyHeight(q);
    let e = memo.get(id);
    if (!e) memo.set(id, (e = { key: null, x: 0, y: 0, z: 0, h: 0, seen: false, hint: 0, walls: [] }));
    let seen = shared?.seen.get(id);
    if (seen === undefined) {
      if (e.key === src.key && e.x === q.x && e.y === q.y && e.z === q.z && e.h === h) seen = e.seen;
      else {
        view ??= src.make();
        const k = seenEye(map, view, q, h, e.hint, e.walls);
        if (k >= 0) e.hint = k;
        seen = k >= 0;
      }
    }
    (e.key = src.key), (e.x = q.x), (e.y = q.y), (e.z = q.z), (e.h = h), (e.seen = seen);
    if (seen) out.push(o);
  }
  if (!shared && room.sightShared) {
    const m = new Map();
    for (const [id] of memo) m.set(id, memo.get(id).seen);
    room.sightShared.set(src.key, { view, seen: m });
  }
  return out;
}

// 맞은 사람의 판에 피해를 넣고, 그 사람의 snap 에 같은 자리를 싣고(hurts), 방의 맞힘(hits)에 적는다.
// weapon: 맞힌 무기 id (폭탄 폭발은 "bomb"). 화면의 킬 알림과 피해 표시가 쓴다 (기획서 4-7, 규약 판 12)
function hurtSeat(room, shooter, seq, victim, part, raw, penetration, from, point, dir, shownPart, rt, weapon) {
  const [hit, down] = hurtByOther(victim.game, part, raw, penetration, from);
  if (!hit) return;
  victim.hurtTick = rt; // 해체가 끊긴다 (기획서 4-2)
  // 쓰러뜨린 수 (폭탄전 방, 판마다. 쓰러진 수는 countDeaths 가 무엇으로든 쓰러진 것을 센다)
  if (down && room.stats && shooter.id && shooter.id !== victim.id) statOf(room, shooter.id).kills += 1;
  victim.hurts.push([victim.applied.length - 1, part, raw, penetration, ...from]);
  room.hits.push([shooter.id, victim.id, shownPart, r3(raw), hit.damage, hit.hp, down ? 1 : 0, rt, victim.game.tick, seq, ...point.map(r3), ...dir.map(r3), weapon]);
}

// 한 사람의 공격 하나를 판정한다. 쏘기, 휘두르기, 찌르기는 쏜 사람에게 판정을 돌려준다 (judged). 폭발은 다른 사람 몸마다
// 폭탄전 방에서 같은 팀인가 (같은 팀 피해 없음은 폭탄전 방만, 자유 방은 3단계 그대로 모두 맞는다. 기획서 4-3)
const sameTeam = (room, a, b) => !!room.match && a.team === b.team;

function judge(room, seat, ev, seq, rt, vt) {
  if (ev.type === "burst") {
    const { blast, flash, armorPenetration } = weaponDef(ev.weapon);
    // 섬광 (기획서 4-3): 다른 사람 모두 (같은 팀도) 그 사람의 눈과 시선으로 혼자 하는 판과 같은 셈
    if (flash)
      for (const v of people(room, seat)) {
        const g = v.seat.game;
        const aim = aimAngles(g);
        const strength = flashStrength(room.boxes, eyePosition(g.player), aimDirection(aim.yaw, aim.pitch), ev.at, flash);
        if (strength <= 0) continue;
        blindByOther(g, strength);
        v.seat.blinds.push([v.seat.applied.length - 1, strength, ...ev.at.map(r3)]);
      }
    if (!blast) return;
    for (const v of people(room, seat)) {
      if (sameTeam(room, v.seat, seat)) continue;
      const r = blastOn(room.boxes, bodyPoints(v.seat.game.player), ev.at, blast);
      if (!r) continue;
      const p = v.seat.game.player;
      const away = [p.x - ev.at[0], p.y - ev.at[1], 0];
      const len = dm.hypot(...away) || 1;
      // 방탄복은 폭발을 몸통 피해로 막는다 (혼자 하는 판과 같다)
      hurtSeat(room, seat, seq, v.seat, "body", r.raw, armorPenetration, ev.at, [p.x, p.y, p.z + 1.1], away.map((x) => x / len), "blast", rt, ev.weapon);
    }
    return;
  }
  // 렉 보정 (기획서 5-6): 쏜 사람 화면의 방 시각으로 되돌린 상자. 한도를 넘거나 vt 가 없으면 지금 상자로 (넘은 것은 서버 기록에)
  const lag = rewindOf(rt, vt);
  const t0 = room.lagTimes ? performance.now() : 0;
  const who = lag.kind === "rewind" ? peopleAt(room, seat, lag.vt) : people(room, seat);
  if (room.lagTimes) room.lagMs += performance.now() - t0;
  if (lag.kind === "over") room.lagLog.push({ id: seat.id, seq, back: Math.round(lag.back * 1000) / 1000, rt });
  const h = judgeAttack(ev, who, room.boxes);
  seat.judged.push([seq, h ? h.id : 0, h ? h.part : null]);
  // 하네스만 끼워 넣는 기록 길 (harness/lagtap.mjs, node --import 로만 들어온다. 배포에는 그 파일이 없다)
  lagTap?.attack(room, seat, { ev, seq, rt, vt, lag, who, now: lag.kind === "rewind" ? people(room, seat) : who, hit: h });
  if (!h) return;
  // 같은 팀 몸에 막혀 멈춘다 (피해 0, 판정은 그 사람으로 돌려준다)
  if (sameTeam(room, room.seats.get(h.id), seat)) return;
  const def = attackDamageDef(ev);
  hurtSeat(room, seat, seq, room.seats.get(h.id), h.part, rawDamage(def, h.part, h.dist), def.armorPenetration, ev.origin, h.point, h.dir, h.part, rt, ev.weapon);
}

const lagTap = globalThis[Symbol.for("hodlstrike.harness.lagTap")];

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
  // 방 진행의 나눔 (서버의 1초 기록, 기획서 5-7 둘째 지시): 자리마다 sim, 판정, 라운드, snap 보내기 (ms)
  const pt0 = performance.now();
  const attacks = [];
  room.noises = []; // 이 틱에 난 소리 (봇의 귀, senseWorld. 기획서 5-2)
  for (const seat of room.seats.values()) {
    if (!seat.conn) continue;
    // 입력은 INPUT_BUFFER 개 모일 때까지 기다렸다 하나씩 쓴다. 모자라면 지난 입력을 들고 간다.
    // 들고 간 틱(owed) 뒤 뒤늦게 몰려 온 입력은 INPUT_BUFFER + 1 개만 남기고 들고 간 틱 수만큼 버린다 (누름은 다음 입력에 접는다).
    // 버리지 않으면 한 번 멈춘 사람은 그 뒤로 내내 멈춘 만큼 늦게 움직인다 (150ms 멈춘 가짜 플레이어의 줄이 3 에서 9 ~ 12 로 늘어
    // 그대로 남았다, 2026-11-07). 들고 간 지 OWED_TICKS 가 지나면 잊는다 (늘어난 지연이 그대로 이어지는 때)
    // 쉬고 따라잡기 (기획서 5-9 (나) 둘째 판, 2026-11-20, 사람 자리만): 줄이 비면 지난 입력을 들고 가지 않고 그 사람의 판을 이 틱에 돌리지 않는다
    // (쉰 틱, snap 의 rest). 쉰 만큼 뒤처진 동안 줄이 INPUT_BUFFER 를 넘으면 한 틱에 입력 둘을 쓴다 (둘째는 snap 의 extra). 서버가 그 사람의 입력을
    // 지어내거나 버리지 않으니 화면의 판과 차례가 같아 맞춤이 없고, 따라잡은 뒤 줄이 두 칸으로 돌아와 늦춤이 늘지 않는다. 들고 가던 옛 길은 판 시작
    // 1 ~ 5초에 길이 한 번 막히면 열 사람이 함께 2 ~ 4번씩 맞췄다 (장면 판 sync --start-net-stall-ms 60). 쉬는 동안 그 사람은 남의 화면에서 서 있다.
    // 뒤처짐은 OWED_TICKS 동안 따라잡지 못하면 잊는다 (늘어난 지연이 그대로 이어지는 때). 봇과 첫 입력 전은 옛 길 그대로
    const restOn = REST_CATCHUP && !seat.bot && seat.started;
    if (seat.behind && room.tick > seat.behindUntil) seat.behind = 0;
    if (!restOn) {
      if (seat.owed && room.tick > seat.owedUntil) seat.owed = 0;
      if (seat.owed > 0 && seat.queue.length > INPUT_BUFFER + DROP_SLACK)
        while (seat.owed > 0 && seat.queue.length > INPUT_BUFFER + 1) {
          const dropped = seat.queue.shift();
          seat.queue[0].input = foldDropped(dropped.input, seat.queue[0].input);
          seat.owed -= 1;
        }
    }
    if (seat.buffering && seat.queue.length >= INPUT_BUFFER) seat.buffering = false;
    const next = seat.buffering ? null : seat.queue.shift();
    if (!next) seat.buffering = true;
    const resting = restOn && !next;
    const extra = restOn && next && seat.behind > 0 && seat.queue.length >= INPUT_BUFFER ? seat.queue.shift() : null;
    if (extra) seat.behind -= 1;
    if (next) seat.started = true;
    else if (resting) (seat.behind += 1), (seat.behindUntil = room.tick + OWED_TICKS);
    else if (seat.started) (seat.owed += 1), (seat.owedUntil = room.tick + OWED_TICKS);
    if (resting) {
      seat.rest.push(seat.applied.length);
      seat.applied.push(null);
      continue;
    }
    for (const [ci, cur] of (extra ? [next, extra] : [next]).entries()) {
    const isExtra = ci === 1; // 두 번 쓰는 틱의 둘째
    const input = cur ? cur.input : heldInput(seat.last);
    seat.last = input;
    if (cur) seat.appliedSeq = cur.seq;
    // 이 틱 공격의 되돌릴 방 시각 (기획서 5-6): 받은 입력의 vt. 들고 간 틱은 마지막으로 쓴 vt 에 그 뒤 지난 틱 수를 더한다
    if (cur) (seat.vt = cur.vt), (seat.vtTick = room.tick);
    const vt = seat.vt == null ? null : seat.vt + (room.tick - seat.vtTick);
    // 몸끼리 막기 (기획서 3-7): 자리를 차례로 돌리며 그 순간 다른 사람의 자리(먼저 돈 사람은 돈 뒤)로 막는다. 쓴 몸을 snap 에 싣는다
    // 사람 자리는 그 입력의 vt 로 그린 자리 (기획서 5-9 의 (나)), 봇과 vt 가 없는 자리는 지금 자리 (봇은 먼저 움직이는 화면이 없다)
    const drawn = !seat.bot && cur && !isExtra ? drawnBodiesOf(room, seat, cur.vt) : null;
    const bodies = isExtra ? seat.game.bodies : nearBodies(seat.game.player, drawn ?? bodiesOf(room, seat));
    seat.game.bodies = bodies;
    if (bodies.length && !isExtra) seat.near.push([seat.applied.length, bodies]); // 두 번 쓰는 틱의 둘째는 첫째의 몸으로 (화면도 같은 칸을 쓴다)
    const events = stepGame(seat.game, input);
    count += events.length;
    // 상태 지문은 사람 화면이 제 판과 견주는 것 (snap 과 다시 붙을 때의 welcome). 봇 자리는 쓸 곳이 없어 셈하지 않는다 (2026-11-15 5-7 둘째
    // 지시: 서버 프로파일에서 지문 셈이 서버 코드 가운데 가장 큰 몫이었다, 봇 열 방에서는 그 아홉이 봇)
    seat.lastDigest = seat.bot ? null : tickDigest(seat.game, events);
    if (isExtra) seat.extra.push([seat.applied.length - 1, extra.seq]);
    else seat.applied.push(cur ? cur.seq : null);
    for (const ev of events) {
      if (ev.type === "footstep") {
        room.steps.push([seat.id, ev.material, ...ev.at.map((v) => Math.round(v * 100) / 100), rt]);
        room.noises.push({ kind: "step", by: seat.id, at: ev.at.map((v) => Math.round(v * 100) / 100), material: ev.material });
      }
      // 남의 총소리와 수류탄 터짐 (기획서 5-3, 규약 판 13): 다른 사람의 화면이 그 자리에서 소리를 낸다. 봇의 귀도 같은 것을 듣는다
      const r2 = (v) => Math.round(v * 100) / 100;
      if (ev.type === "shot") {
        const weapon = ev.weapon ?? seat.game.weapon.id;
        room.shots.push([seat.id, weapon, ...ev.origin.map(r2), rt]);
        room.noises.push({ kind: "shot", by: seat.id, at: ev.origin.map(r2), weapon });
      }
      if (ev.type === "burst") {
        room.bursts.push([seat.id, ev.weapon, ...ev.at.map(r2), rt]);
        room.noises.push({ kind: "burst", by: seat.id, at: ev.at.map(r2), weapon: ev.weapon });
      }
      if (ev.type === "playerRespawn") (seat.life += 1), room.spawns.push([seat.id, seat.game.tick - 1, rt]);
      // 같은 팀 던짐 알림 (기획서 5-9 더함, 2026-11-21 저자): [던진 사람, 수류탄 종류, 방 시각]. 같은 팀에게만 보낸다 (아래 snap)
      if (ev.type === "throw") room.calls.push([seat.id, ev.weapon, rt]);
      if (ev.type === "shot" || ev.type === "swing" || ev.type === "stab" || ev.type === "burst") attacks.push({ seat, ev, seq: cur ? cur.seq : null, vt });
    }
    }
  }
  // 판정 (기획서 3-7): 이 틱을 모두 돈 뒤의 자리로. 앞의 공격에 쓰러진 사람은 뒤의 공격에 맞지 않는다
  const pt1 = performance.now();
  lagTap?.beforeJudge(room, rt);
  for (const { seat, ev, seq, vt } of attacks) judge(room, seat, ev, seq, rt, vt);
  const pt2 = performance.now();
  if (room.match) stepRoundOf(room, rt);
  const pt3 = performance.now();
  // SNAP_TICKS 틱마다: 내 입력 차례, 지문, 같은 방 다른 사람(붙어 있든 끊겨서 서 있든 자리가 있는 사람 모두. 끊긴 사람은 멈춘 채
  // 그 자리에 보인다. 상대는 넓힌 눈에서 보이는 사람만, 기획서 5-8), 그동안 난 다른 사람의 발소리
  let sightMs = 0;
  if (rt % SNAP_TICKS === 0) {
    const everyone = [...room.seats.values()].map((s) => [s.id, shown(s), s]);
    // 렉 보정의 기록 (기획서 5-6): 보낸 것과 같은 값 (encodeOther 의 mm 를 decodeOther 로, 화면이 받는 수와 같다)
    const t0 = room.lagTimes ? performance.now() : 0;
    room.history.push(rt, new Map(everyone.map(([id, o]) => [id, decodeOther(o)])));
    if (room.lagTimes) room.lagMs += performance.now() - t0;
    // 날아가거나 바닥에 놓인 수류탄 (5-5, 규약 판 15): [던진 사람, 수류탄 번호, 종류, x, y, z, 놓임 0|1]. 다른 사람의 화면이 그린다
    const nades = [];
    for (const s of room.seats.values()) for (const gr of s.game.grenades) nades.push([s.id, gr.id, gr.type, cm(gr.x), cm(gr.y), cm(gr.z), gr.resting ? 1 : 0]);
    room.sightShared = new Map(); // 이 snap 에서 같은 넓힌 눈의 판정 나눔 (othersFor)
    for (const seat of room.seats.values()) {
      if (!seat.conn) continue;
      // 벽 너머 정보 막기 (기획서 5-8): 자리만 거른다. 소리와 소식(steps, shots, bursts, nades, hits, spawns)은 그대로
      const ts = performance.now();
      const others = othersFor(room, seat, everyone);
      sightMs += performance.now() - ts;
      const snap = { t: "snap", rt, tick: seat.game.tick, applied: seat.applied, digest: seat.lastDigest, others, steps: room.steps.filter((s) => s[0] !== seat.id) };
      const shots = room.shots.filter((s) => s[0] !== seat.id);
      const bursts = room.bursts.filter((s) => s[0] !== seat.id);
      if (shots.length) snap.shots = shots;
      if (bursts.length) snap.bursts = bursts;
      const theirs = nades.filter((n) => n[0] !== seat.id);
      if (theirs.length) snap.nades = theirs;
      if (seat.rest?.length) snap.rest = seat.rest;
      if (seat.extra?.length) snap.extra = seat.extra;
      if (seat.hurts.length) snap.hurts = seat.hurts;
      if (seat.judged.length) snap.judged = seat.judged;
      if (seat.near.length) snap.near = seat.near;
      if (seat.blinds.length) snap.blinds = seat.blinds;
      if (room.hits.length) snap.hits = room.hits;
      if (room.spawns.length) snap.spawns = room.spawns;
      // 던짐 알림은 같은 팀의 것만 (상대에게는 글도 소리도 가지 않는다, 5-8 의 막기와 같은 원칙). 던진 사람 자신은 받지 않는다
      const calls = room.calls.filter((c) => c[0] !== seat.id && room.seats.get(c[0])?.team === seat.team);
      if (calls.length) snap.calls = calls;
      seat.conn.send(snap);
      seat.applied = [];
      seat.rest = [];
      seat.extra = [];
      seat.hurts = [];
      seat.judged = [];
      seat.near = [];
      seat.blinds = [];
    }
    room.steps = [];
    room.shots = [];
    room.bursts = [];
    room.hits = [];
    room.spawns = [];
    room.calls = [];
  }
  // 점수판 (기획서 4-7): 폭탄전 방은 1초마다 사람마다 쓰러뜨린 수, 쓰러진 수, 핑 (자유 방은 세지 않는다). 같은 틱의 snap 뒤에 보낸다
  // (2026-11-18 서울 사람 판: snap 앞에 보내니, 쓰러뜨린 수는 이미 센 점수판이 먼저 닿고 그 쓰러뜨림의 맞힘이 실린 snap 이 뒤에 닿아 화면의
  // 쓰러뜨림 칸이 하나 더 올라 4 에서 6 이 되었다가 1초 뒤 점수판에 5 로 내려왔다. 하네스 harness/killboard.mjs)
  if (room.match && rt % BOARD_TICKS === 0) {
    const b = board(room);
    for (const seat of room.seats.values()) seat.conn?.send(b);
  }
  const pt4 = performance.now();
  // sight: snap 안의 벽 너머 정보 막기 (기획서 5-8). 하네스가 room.sightTimes 를 켜면 틱마다 적는다 (harness/wallhide.mjs)
  room.roomPart = { sim: pt1 - pt0, judge: pt2 - pt1, rounds: pt3 - pt2, snap: pt4 - pt3, sight: sightMs, seats: room.seats.size };
  room.sightTimes?.push(sightMs);
  if (room.seats.size === 0) room.emptySince ??= room.tick;
  room.tick += 1;
  return count;
}

// 봇의 감각에 넘기는 세상 (기획서 5-2, docs/봇.md 2-2): 이 틱을 돈 뒤 방에 있는 사람마다 자리, 몸 높이, 눈, 시선, 하얀 정도,
// 연기 공, 이 틱에 난 소리. 봇의 판단은 이것을 받지 않는다. 감각(shared/bot/senses.js)이 그 봇 자리의 눈과 귀로 거른 것만 받는다
export function senseWorld(room) {
  const rt = room.tick;
  const people = [];
  const smokes = [];
  const nades = [];
  const pos = new Map();
  for (const s of room.seats.values()) {
    const g = s.game;
    const p = g.player;
    const aim = aimAngles(g);
    pos.set(s.id, [p.x, p.y, p.z]);
    const w = g.weapon;
    const def = weaponDef(w.id);
    // 자기 무기는 사람의 화면 아래쪽 칸이 보여 주는 것 (봇에게는 자기 것만 건넨다)
    const weapon = { id: w.id, kind: def.kind, ammo: w.ammo, mag: def.magSize ?? null, reloading: w.reloadEndTick !== null, ready: g.tick >= w.drawEndTick };
    // 맞은 것 (5-5): 사람 화면의 붉은 화살표가 쏜 쪽을 가리키는 동안 (main.js 의 HURT_TICKS). 봇에게는 자기 것만 건넨다
    const lh = g.health.lastHit;
    const hurt = lh && g.tick - lh.tick >= 0 && g.tick - lh.tick < HURT_SHOWN ? { from: lh.from.slice(), age: g.tick - lh.tick } : null;
    people.push({ id: s.id, team: s.team, alive: !!s.conn && !g.health.dead, dead: g.health.dead, hp: g.health.hp, x: p.x, y: p.y, z: p.z, vx: p.vx, vy: p.vy, h: bodyHeight(p), eye: eyePosition(p), yaw: aim.yaw, pitch: aim.pitch, white: flashWhite(g.blind, g.tick), weapon, hurt });
    // 날아가거나 바닥에 놓인 수류탄 (5-5, 규약 판 15 로 사람 화면에도 보인다): 누가 던졌는지는 감각이 건네지 않는다
    for (const gr of g.grenades) nades.push({ by: s.id, key: `${s.id}:${gr.id}`, type: gr.type, at: [gr.x, gr.y, gr.z], resting: !!gr.resting, left: gr.burstTick - g.tick });
    for (const sm of g.smokes) {
      const st = smokeState(sm, g.tick);
      if (st.radius > 0) smokes.push({ at: sm.at.slice(), radius: st.radius, density: st.density });
    }
  }
  const noises = room.noises.slice();
  if (room.match) noises.push(...bombNoises(room.match, rt, (id) => pos.get(id) ?? null, ruleTicks("bombSeconds")));
  // 팀마다 그 팀의 사람 화면이 받는 round 소식 (폭탄 주인과 떨어진 자리는 공격팀에게만, 기획서 4-3)
  const rounds = room.match ? Object.fromEntries(TEAMS.map((t) => [t, roundMessage(room.match, rt, t)])) : null;
  return { tick: rt, people, smokes, noises, rounds, nades };
}
