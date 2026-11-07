// 서버와 클라이언트가 주고받는 메시지의 모양 (기획서 3-1, 3-3). 서버(server/src/room.js)와 클라이언트가 이 파일 하나를 함께 부른다.
//
// 클라이언트 → 서버
//   { t: "hello", protocol, name, create?, room?, team?, spawn?, resume? }
//                                             들어오기 (3-4). name 은 닉네임 (validName). create: true 면 새 방을 열고, room 이면 그 방에
//                                             들어간다. team 은 바라는 팀 (없으면 사람이 적은 쪽). spawn 은 시험이 시작 자리를 고를 때만.
//                                             resume 은 지난 welcome 의 token: 끊겼다 다시 붙으면 그 자리로 돌아간다 (3-3)
//   { t: "team", team }                       팀 바꾸기. 그 팀의 시작 자리에서 새로 시작한다 (새 welcome)
//   { t: "chat", text, team }                 채팅 한 줄 (3-5). team 이 참이면 같은 팀에게만. 틱을 기다리지 않고 바로 보낸다
//   { t: "input", seq, input }                한 틱의 입력. seq 는 늘기만 한다. input 은 wireInput 의 모양
//   { t: "bye" }                              나가기. 자리를 바로 지운다 (보내지 않고 끊기면 SEAT_HOLD_SECONDS 동안 비워 둔다)
// 서버 → 클라이언트
//   { t: "welcome", protocol, id, token, resumed, room, name, team, map, seed, spawn, tickRate, tick, ack, digest }
//                                             이 판의 시드와 시작 자리 (같은 sim 을 돌리려면 필요하다). token 은 다시 붙을 때 쓰는 비밀.
//                                             resumed 면 끊기 전 자리로 돌아온 것: tick 은 다음에 돌 틱, ack 는 서버가 마지막으로 쓴 입력 번호,
//                                             digest 는 끊기 전 마지막 틱 보고의 지문 (끊긴 동안 그 판은 멈춰 있다)
//   { t: "tick", tick, seq, digest, others }  서버가 tick 을 돌렸다. seq 는 그 틱에 쓴 입력 번호(들고 간 틱은 null),
//                                             digest 는 돈 뒤의 상태와 그 틱의 일의 지문 (shared/sim/digest.js),
//                                             others 는 같은 방 다른 사람의 자리 [{ id, x, y, z, yaw, pitch, crouch, dead }] (3-4. 이어 그리기는 3-6)
//   { t: "roster", room, players }            방 사람 목록 [{ id, name, team, connected }]. 들고 나거나 팀이 바뀔 때
//   { t: "chat", from, name, team, scope, text }  채팅 한 줄. team 은 보낸 사람의 팀, scope 는 "all" 이나 "team"
//   { t: "error", code, reason }              code: badname, noroom, full, teamfull, busy, protocol, chattext, chatfast

import { VIEW } from "../config.js";

export const PROTOCOL = 4; // 2: 다시 붙기 (token, resume, bye), 3: 로비와 방 (name, create, room, team, roster, others), 4: 채팅
export const MAX_MESSAGE = 16 * 1024; // 이보다 긴 메시지는 읽지 않고 그 연결을 끊는다 (기획서 3-3)
export const MAX_PER_SECOND = 120; // 한 연결이 1초에 보내는 메시지가 이보다 많으면 끊는다. 입력은 초당 60개 (기획서 3-3)
export const SEAT_HOLD_SECONDS = 30; // 끊긴 사람의 자리를 비워 두는 시간 (서버 게임 시계로 잰다)
export const RETRY_MS = [500, 1000, 2000, 4000]; // 끊기면 다시 붙는 간격. 넷째부터는 4초마다 (재접속은 규칙 시간이 아니라 실제 시간)

// 로비와 방 (기획서 3-4)
export const TEAMS = ["wolf", "tiger"]; // 청랑, 적호 (기획서 2-1)
export const TEAM_SPAWNS = { wolf: "attack", tiger: "defend" }; // 팀마다 쓰는 시작 자리 (평면도 spawns 의 team). 폭탄전의 공수 바꾸기는 4단계
export const TEAM_MAX = 5;
export const ROOM_MAX = 10; // 끊겨서 비워 둔 자리 포함
export const ROOM_EMPTY_SECONDS = 60; // 사람이 없는 방을 지우기까지 (서버 게임 시계)
export const NAME_MAX = 12; // 닉네임 글자 수 (유니코드 코드 포인트)
export const ROOM_NAME = /^[a-z2-9]{6,12}$/; // 방 이름 (서버가 짓는다, 방 링크 /r/<방 이름>)

// 채팅 (기획서 3-5)
export const CHAT_MAX = 120; // 한 줄 글자 수 (코드 포인트)
export const CHAT_PER_SECOND = 3; // 1초(서버 게임 시계)에 이보다 많이 보내면 거절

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
const HELD = ["forward", "back", "left", "right", "walk", "jump", "crouch", "reload", "fire"]; // 누르고 있는 동안 참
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
