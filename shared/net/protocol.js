// 서버와 클라이언트가 주고받는 메시지의 모양 (기획서 3-1, 3-3). 서버(server/src/room.js)와 클라이언트가 이 파일 하나를 함께 부른다.
//
// 클라이언트 → 서버
//   { t: "hello", protocol, spawn? }          들어오기. spawn 은 바라는 시작 자리 (평면도의 spawns 의 id, 서버가 고른다)
//   { t: "input", seq, input }                한 틱의 입력. seq 는 0 부터 하나씩 는다. input 은 wireInput 의 모양
// 서버 → 클라이언트
//   { t: "welcome", protocol, id, map, seed, spawn, tickRate }   이 판의 시드와 시작 자리 (같은 sim 을 돌리려면 필요하다)
//   { t: "tick", tick, seq, digest }          서버가 tick 을 돌렸다. seq 는 그 틱에 쓴 입력 번호(들고 간 틱은 null),
//                                             digest 는 돈 뒤의 상태와 그 틱의 일의 지문 (shared/sim/digest.js)
//   { t: "error", reason }

import { VIEW } from "../config.js";

export const PROTOCOL = 1;
export const MAX_MESSAGE = 16 * 1024; // 이보다 긴 메시지는 읽지 않는다 (기획서 3-3)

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
