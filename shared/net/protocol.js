// 서버와 클라이언트가 주고받는 메시지의 모양 (기획서 3-1, 3-3). 서버(server/src/room.js)와 클라이언트가 이 파일 하나를 함께 부른다.
//
// 클라이언트 → 서버
//   { t: "hello", protocol, name, create?, mode?, room?, team?, spawn?, resume?, tick? }
//   { t: "rooms" }                             (들어가기 전에도) 열린 방 목록을 달라 (규약 판 17, 기획서 5-7)
//                                             들어오기 (3-4). name 은 닉네임 (validName). create: true 면 새 방을 열고 (mode 가 "bomb" 이면
//                                             폭탄전 방, 없으면 자유 방. 4-1), room 이면 그 방에
//                                             들어간다. team 은 바라는 팀 (없으면 사람이 적은 쪽). spawn 은 시험이 시작 자리를 고를 때만.
//                                             resume 은 지난 welcome 의 token: 끊겼다 다시 붙으면 그 자리로 돌아간다 (3-3).
//                                             tick 은 클라이언트 화면의 지금 게임 틱: 서버가 내 판을 그 틱에서 시작해 화면의 틱을 되돌리지 않는다 (3-6)
//   { t: "team", team }                       팀 바꾸기. 그 팀의 시작 자리에서 새로 시작한다 (새 welcome)
//   { t: "pick", weapon }                     무기 고르기 (4-6): 주무기 하나 (PRIMARY_WEAPONS). 폭탄전 방의 준비일 때만 받는다.
//                                             받으면 그 자리를 그 주무기로 다시 시작한 새 welcome (keepView: 시선은 그대로)
//                                             (4-8: 사람이 모자라 다시 연 준비의 welcome 에도 keepView. 혼자 둘러본 시선을 되돌리지 않는다)
//   { t: "chat", text, team }                 채팅 한 줄 (3-5). team 이 참이면 같은 팀에게만. 틱을 기다리지 않고 바로 보낸다
//   { t: "input", seq, input, vt }            한 틱의 입력. seq 는 늘기만 한다. input 은 wireInput 의 모양.
//                                             vt (5-6, 렉 보정): 그 입력을 만들 때 화면이 마지막으로 그린 다른 사람의 방 시각 (interp 의 at).
//                                             서버는 그 틱의 공격을 그 시각의 다른 사람 자리로 판정한다 (한도 shared/net/lagcomp.js)
//   { t: "bye" }                              나가기. 자리를 바로 지운다 (보내지 않고 끊기면 SEAT_HOLD_SECONDS 동안 비워 둔다)
// 서버 → 클라이언트
//   { t: "welcome", protocol, id, token, resumed, room, mode, name, team, map, seed, spawn, tickRate, tick, ack, digest, round?,
//     frozenUntil?, noRespawn?, spectate? }  폭탄전 방의 라운드 규칙 (4-4, shared/sim/game.js 의 setRoundRules): 이 판의 틱 frozenUntil 전까지
//                                             멈춤, 다시 태어나지 않음, 쓰러진 채 시작(구경). 준비가 열릴 때마다 서버가 자리를 새 판으로 시작하며 새 welcome
//                                             이 판의 시드와 시작 자리 (같은 sim 을 돌리려면 필요하다). token 은 다시 붙을 때 쓰는 비밀.
//                                             resumed 면 끊기 전 자리로 돌아온 것: tick 은 다음에 돌 틱, ack 는 서버가 마지막으로 쓴 입력 번호,
//                                             digest 는 끊기 전 마지막 틱 보고의 지문 (끊긴 동안 그 판은 멈춰 있다)
//   { t: "snap", rt, tick, applied, digest, others, steps }  서버가 SNAP_TICKS 틱마다 보내는 상태 (3-6, 그 전 판의 틱마다 tick 을 바꿨다).
//                                             rt 는 방 시각 (방이 돈 틱 수), tick 은 내 판의 다음 틱, applied 는 지난 snap 뒤로 돈 내 틱마다 쓴
//                                             입력 번호 (들고 간 틱은 null), digest 는 마지막 틱 뒤의 지문, others 는 같은 방 다른 사람
//                                             (encodeOther 의 배열), steps 는 그동안 난 다른 사람의 발소리 [id, 재질, x, y, z, 방 시각]
//                                             (5-3) shots: 그동안 다른 사람이 쏜 것 [id, 무기, 쏜 자리 x, y, z, 방 시각], bursts: 다른 사람의 수류탄이
//                                             터진 것 [id, 무기, x, y, z, 방 시각] (화면이 그 자리에서 소리를 낸다. 내 것은 내 판이 낸다)
//                                             (3-7) hurts: 내가 맞은 것 [applied 의 몇 번째 틱 뒤, 부위, 방어구 전 피해, 관통력, 쏜 자리 x, y, z],
//                                             judged: 내 공격의 판정 [입력 번호(들고 간 틱은 null), 맞은 사람 id(없으면 0), 부위],
//                                             hits: 방의 맞힘 모두 [쏜 사람, 맞은 사람, 부위('blast' 는 폭발), 방어구 전 피해, 피해, 남은 체력,
//                                             쓰러짐 0/1, 방 시각, 맞은 사람 판의 틱, 쏜 사람의 입력 번호, 맞은 점 x, y, z, 방향 x, y, z,
//                                             무기 id (폭탄 폭발은 "bomb", 4-7)],
//                                             spawns: 다시 태어남 [id, 그 사람 판의 틱, 방 시각],
//                                             blinds: 다른 사람의 섬광에 눈이 먼 것 [applied 의 몇 번째 틱 뒤, 세기, 터진 자리 x, y, z] (4-3),
//                                             near: 내 몸을 막은 다른 사람의 몸 [applied 의 몇 번째 틱, [[x, y, z, 높이], ...]] (몸끼리 막기)
//   { t: "round", rt, round, phase, since, attack, score, planted, bomb, result }
//                                             폭탄전 방의 판 (4-1, shared/sim/round.js 의 roundMessage). 상태가 바뀔 때마다, welcome 에도.
//                                             phase 는 prep, fight, end. since 는 그 상태가 시작된 방 시각, attack 은 공격팀, score 는 팀마다 점수,
//                                             planted 는 폭탄이 설치된 방 시각(없으면 null), result 는 { winner, side, reason } (끝일 때).
//                                             bomb 은 { at: 설치된 자리 [x, y, z], planting: { id, since }, defusing: { id, since } } (4-2).
//                                             공격팀에게만 carrier: 주인 id, dropped: { at, since } 떨어진 폭탄 (4-3, 상대에게 알리지 않는다).
//                                             phase 가 over (판 끝, 4-4) 이면 final: { winner, score, players: [{ id, name, team, kills, deaths }] }
//   { t: "board", players }                   폭탄전 방의 점수판 (4-7): 1초마다 [[id, 쓰러뜨린 수, 쓰러진 수, 핑 ms 또는 null]]
//   { t: "roster", room, players }            방 사람 목록 [{ id, name, team, connected }]. 들고 나거나 팀이 바뀔 때
//   { t: "rooms", rooms }                     열린 방 목록 [{ name, mode, people, bots, round, phase, open }] (규약 판 17. 혼자 연습 방과 붙어 있는 사람이 없는 방은 뺀다)
//   { t: "chat", from, name, team, scope, text }  채팅 한 줄. team 은 보낸 사람의 팀, scope 는 "all" 이나 "team"
//   { t: "error", code, reason }              code: badname, noroom, full, teamfull, busy, protocol, chattext, chatfast

import { VIEW } from "../config.js";

export const PROTOCOL = 23; // 2: 다시 붙기 (token, resume, bye), 3: 로비와 방 (name, create, room, team, roster, others), 4: 채팅, 5: snap (3-6), 6: 명중 판정 (3-7), 7: 폭탄전 판 (mode, round, 4-1), 8: E(use)와 폭탄 상태 (4-2), 9: 떨어진 폭탄, 팀마다 round, 다른 사람의 섬광 blinds (4-3),
// 10: 라운드 흐름 (welcome 의 frozenUntil, noRespawn, spectate, round 의 over 와 final, 4-4), 11: 무기 고르기 (pick, welcome 의 primary,
// noTargets, keepView, 4-5 와 4-6), 12: 화면 정보 (hits 끝의 무기 id, board, 4-7), 13: 남의 총소리와 수류탄 (snap 의 shots, bursts, 5-3),
// 14: 봇과 함께인 방 (hello 의 bots, roster 의 bot, 자리를 기다리는 wait, 5-4), 15: 남의 수류탄 (snap 의 nades, 5-5),
// 16: 렉 보정 (input 의 vt, 5-6), 17: 열린 방 목록 (rooms, 5-7), 18: 봇 고르기 (hello 의 bots { fill, level }, 방장의 bots, roster 의 host,
// bots, 봇의 level, rooms 의 botsOn 과 level, 5-7 셋째 지시), 19: 벽 너머 정보 막기 (snap 의 others 는 보이는 상대만, 구경하는 화면의
// watch, round 의 planting 과 defusing 의 at, 5-8), 20: 쉬고 따라잡기 (snap 의 rest 와 extra, 5-9), 21: 같은 팀 던짐 알림 (snap 의 calls, 5-9),
// 22: 운영 (hello 의 device, 방장의 kick 과 kicked, 신고 report 와 reported, 5-10), 23: 아무 방이나 들어가기 (hello 의 quick, 5-11)
export const BOT_LEVELS = ["easy", "normal", "hard"]; // 봇 난이도 (docs/봇.md 2-3 의 몸 수치 표의 칸)
export const BOT_LEVEL_DEFAULT = "normal"; // 첫 화면의 기본 (보통 사람만큼, 기획서 5-7 셋째 지시)
export const ROOM_LIST_MS = 1000; // 첫 화면이 열린 방 목록을 다시 묻는 간격 (실제 시간, 규칙 시간이 아니다. 기획서 5-7 의 '2초 안에 반영')
export const ROOM_LIST_MAX = 30; // 목록에 싣는 방 수 상한
export const MAX_MESSAGE = 16 * 1024; // 이보다 긴 메시지는 읽지 않고 그 연결을 끊는다 (기획서 3-3)
export const MAX_PER_SECOND = 120; // 한 연결이 1초에 보내는 메시지가 이보다 많으면 끊는다. 입력은 초당 60개 (기획서 3-3)
export const SEAT_HOLD_SECONDS = 30; // 끊긴 사람의 자리를 비워 두는 시간 (서버 게임 시계로 잰다)
export const RETRY_MS = [500, 1000, 2000, 4000]; // 끊기면 다시 붙는 간격. 넷째부터는 4초마다 (재접속은 규칙 시간이 아니라 실제 시간)

// 로비와 방 (기획서 3-4)
export const TEAMS = ["wolf", "tiger"]; // 청랑, 적호 (기획서 2-1)
export const TEAM_SPAWNS = { wolf: "attack", tiger: "defend" }; // 팀마다 쓰는 시작 자리 (평면도 spawns 의 team). 폭탄전의 공수 바꾸기는 4단계
export const TEAM_MAX = 5;
export const MODES = ["free", "bomb"]; // 방의 판: 자유롭게 노는 방, 폭탄전 (기획서 4-1). 첫째가 기본
export const ROOM_MAX = 10; // 끊겨서 비워 둔 자리 포함
export const ROOM_EMPTY_SECONDS = 60; // 사람이 없는 방을 지우기까지 (서버 게임 시계)
export const NAME_MAX = 12; // 닉네임 글자 수 (유니코드 코드 포인트)
export const ROOM_NAME = /^[a-z2-9]{6,12}$/; // 방 이름 (서버가 짓는다, 방 링크 /r/<방 이름>)

// 위치 동기화 (기획서 3-6)
export const SNAP_TICKS = 2; // 서버가 상태를 보내는 간격: 두 틱마다 (초당 30, 기획서 6장. 3-2 집 A 로 정했다)
export const INTERP_DELAY_TICKS = 2 * SNAP_TICKS; // 다른 사람을 이어 그리는 늦춤 (상태 간격의 두 배, 67ms)
export const INPUT_BUFFER = 2; // 서버가 사람마다 모아 두는 입력: 모자라면 들고 가고, 다시 이만큼 될 때까지 기다린다 (한 틱 늦춤으로 타이머 흔들림을 덮는다).
// 들고 간 틱 뒤 뒤늦게 몰려 온 입력은 이만큼만 남기고 들고 간 틱 수만큼 버린다 (OWED_TICKS, foldDropped)
// 다른 사람의 걸음 (군인 동작 고르기): 서 있기, Shift 로 천천히 걷기, 뛰기(그냥 걷기), 앉아 서기, 앉아 걷기, 공중
export const GAITS = ["idle", "walk", "run", "crouch_idle", "crouch_walk", "air"];
const r3 = (v) => Math.round(v * 1000) / 1000;
// 다른 사람 하나를 짧은 배열로: [id, 팀(0 청랑, 1 적호), x, y, z, yaw, pitch, 몸 높이, 표시(1 쓰러짐, 2 땅을 딛음), 걸음, 다시 태어난 수].
// 자리와 몸 높이는 mm (3-7: cm 였을 때는 서 있는 사람을 화면이 먼저 판정할 때 상자 가장자리에서 서버와 갈릴 수 있었다)
export function encodeOther(o) {
  return [o.id, o.team === "tiger" ? 1 : 0, r3(o.x), r3(o.y), r3(o.z), r3(o.yaw), r3(o.pitch), r3(o.h), (o.dead ? 1 : 0) | (o.grounded ? 2 : 0), GAITS.indexOf(o.gait), o.life];
}
export function decodeOther(a) {
  return { id: a[0], team: a[1] ? "tiger" : "wolf", x: a[2], y: a[3], z: a[4], yaw: a[5], pitch: a[6], h: a[7], dead: !!(a[8] & 1), grounded: !!(a[8] & 2), gait: GAITS[a[9]] ?? "idle", life: a[10] };
}

// 채팅 (기획서 3-5)
export const CHAT_MAX = 120; // 한 줄 글자 수 (코드 포인트)
export const CHAT_PER_SECOND = 3; // 1초(서버 게임 시계)에 이보다 많이 보내면 거절

// 운영 (기획서 5-10)
export const REPORT_MAX = 80; // 신고 까닭 글자 수 (코드 포인트)
export const REPORT_PER_MINUTE = 3; // 한 사람(기기 표, 없으면 자리)이 1분(서버 게임 시계)에 이보다 많이 보내면 거절
// 기기 표: 브라우저가 처음 한 번 만들어 localStorage 에 두는 무작위 값 (강퇴한 사람을 그 방에서 막는 데만 쓴다. 서버는 메모리에만 두고 찍지 않는다)
export const DEVICE = /^[0-9a-f-]{16,64}$/i;

// 신고 까닭: 앞뒤 빈칸을 떼고 1 ~ REPORT_MAX 자, 제어 문자와 줄바꿈 없음. 쓸 수 없으면 null
export function validReason(text) {
  if (typeof text !== "string") return null;
  const s = text.trim();
  const n = [...s].length;
  if (n < 1 || n > REPORT_MAX || /\p{Cc}|\p{Zl}|\p{Zp}/u.test(s)) return null;
  return s;
}

// 채팅 한 줄: 앞뒤 빈칸을 떼고 1 ~ CHAT_MAX 자, 제어 문자와 줄바꿈 없음. 쓸 수 없으면 null. HTML 은 막지 않는다 (화면은 글자로만 넣는다)
export function validChat(text) {
  if (typeof text !== "string") return null;
  const s = text.trim();
  const n = [...s].length;
  if (n < 1 || n > CHAT_MAX || /\p{Cc}|\p{Zl}|\p{Zp}/u.test(s)) return null;
  return s;
}

// 닉네임: 앞뒤 빈칸을 떼고 1 ~ NAME_MAX 자, 제어 문자와 줄바꿈 없음. 쓸 수 없으면 null.
// HTML 은 막지 않는다: 화면은 글자로만 넣는다 (textContent). 거르는 것은 화면 쪽이 아니라 이름의 길이와 보이지 않는 글자다
export function validName(name) {
  if (typeof name !== "string") return null;
  const s = name.trim();
  const n = [...s].length;
  if (n < 1 || n > NAME_MAX || /\p{Cc}|\p{Cf}|\p{Zl}|\p{Zp}/u.test(s)) return null;
  return s;
}

// sim 이 읽는 입력 칸 (sim/game.js 의 stepGame, sim/player.js 의 stepPlayer, sim/weapon.js 의 stepWeapon)
const HELD = ["forward", "back", "left", "right", "walk", "jump", "crouch", "reload", "fire", "use"]; // 누르고 있는 동안 참. use 는 E (폭탄 설치와 해체, 4-2)
const ONCE = ["aim", "cycleGrenade"]; // 한 번 누른 틱에만 참

// 클라이언트가 sim 에 넘기는 입력(input.js 의 takeTickInput)에서 sim 이 읽는 칸만 골라 전선에 싣는 모양으로.
// 서버는 받은 것을 다시 이 함수에 넣어 모양과 범위를 지킨다 (모르는 칸, 숫자가 아닌 시점, 범위 밖 숫자키는 버린다).
export function wireInput(input) {
  const out = {};
  for (const k of HELD) out[k] = input[k] === true;
  for (const k of ONCE) out[k] = input[k] === true;
  out.slot = Number.isInteger(input.slot) && input.slot >= 1 && input.slot <= 4 ? input.slot : null;
  out.wheel = Math.sign(Number(input.wheel) || 0);
  out.yaw = Number.isFinite(input.yaw) ? input.yaw : 0;
  out.pitch = Number.isFinite(input.pitch) ? Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, input.pitch)) : 0;
  return out;
}

// 이번 틱의 입력이 아직 닿지 않았을 때 서버가 쓰는 입력: 지난 입력에서 누르고 있는 것과 시점은 그대로, 한 번 누른 것은 지운다.
// 클라이언트도 서버가 '들고 갔다' 고 알려 준 틱을 다시 돌릴 때 같은 함수를 쓴다.
export function heldInput(last) {
  return { ...last, aim: false, cycleGrenade: false, slot: null, wheel: 0 };
}

// 들고 간 틱 뒤 뒤늦게 닿은 입력을 버릴 때 (기획서 3-6): 버린 입력의 누름이 사라지지 않게 다음 입력에 접는다.
// 한 번 누른 것과 숫자키, 휠, 그리고 쏘기, 뛰기, 장전은 버린 입력에서 눌렸으면 다음 입력에서도 눌린 것으로 (한 틱 더 누른 셈이 될 수 있다).
// 움직임 키와 시점은 다음 입력 그대로. 클라이언트도 서버가 건너뛴 번호를 다시 돌릴 때 같은 함수를 쓴다
const FOLD = ["fire", "jump", "reload", ...ONCE];
export function foldDropped(dropped, next) {
  const out = { ...next };
  for (const k of FOLD) out[k] = out[k] || dropped[k];
  if (out.slot == null) out.slot = dropped.slot;
  if (!out.wheel) out.wheel = dropped.wheel;
  return out;
}
// 서버가 들고 간 틱이 있은 뒤 OWED_TICKS 안에 줄이 INPUT_BUFFER + DROP_SLACK 을 넘게 몰려 오면, INPUT_BUFFER + 1 개가 남을 때까지
// 들고 간 틱 수 안에서 오래된 입력을 버린다. 흔들림(이 맥의 중계로 30ms, 두 틱)으로 생긴 빈 틱 뒤에는 줄이 그만큼 몰리지 않으므로
// 버리지 않고 줄이 한 칸 깊어진 채로 흔들림을 덮는다. 처음에는 줄이 INPUT_BUFFER 를 넘기만 하면 버렸더니 왕복 100ms 흔들림 30ms 판에서
// 비고, 버리고, 다시 비기를 되풀이해 한 사람이 1분에 305번 맞췄다 (2026-11-07)
export const OWED_TICKS = 60;
export const DROP_SLACK = 3;

// 아무것도 누르지 않은 입력 (들어와서 첫 입력이 닿기 전)
export function neutralInput(yaw = 0) {
  return wireInput({ yaw, pitch: 0 });
}

// 받은 글자를 메시지로. 길이를 넘거나, JSON 이 아니거나, t 가 없으면 null
export function readMessage(text) {
  if (typeof text !== "string" || text.length > MAX_MESSAGE) return null;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return null;
  }
  return msg && typeof msg === "object" && typeof msg.t === "string" ? msg : null;
}
