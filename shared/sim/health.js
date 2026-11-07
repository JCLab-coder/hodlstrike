// 플레이어의 체력, 방탄복, 쓰러짐과 다시 시작, 맞은 방향, 발소리. 화면과 상관없는 순수한 계산이다.
// 시간은 게임 시계의 틱으로만 잰다. 좌표는 평면도와 같다 (x 동쪽, y 북쪽, z 위, yaw 0 은 북쪽, 왼쪽이 +).

import { FOOTSTEP, HEALTH, TARGET } from "../config.js";
import { armorBlock } from "./damage.js";
import { bodyHeight, posture } from "./player.js";
import { bodyHitboxes } from "./targets.js";
import * as dm from "./dmath.js";

// 사람 모양 판정 상자의 키 (과녁 머리 꼭대기)
const TARGET_TOP = Math.max(...Object.values(TARGET.parts).map((p) => p.z[1]));

export function createHealth() {
  return {
    hp: HEALTH.hp,
    vest: HEALTH.vest,
    helmet: false,
    armor: HEALTH.vest ? HEALTH.armor : 0,
    dead: false,
    downTick: null, // 쓰러진 틱
    lastHit: null, // 마지막으로 맞은 것 { tick, from: [x, y, z] 쏜 자리, damage }
    stepDistance: 0, // 지난 발소리 뒤로 움직인 거리
  };
}

// 플레이어 몸의 부위별 판정 상자. 지금 몸 높이(앉으면 낮다)에 맞춰 늘이거나 줄인다. 쓰러졌으면 없다.
export function playerHitboxes(p, health) {
  if (health.dead) return [];
  return bodyHitboxes(p.x, p.y, p.z, p.yaw, bodyHeight(p) / TARGET_TOP);
}

// 맞은 방향: 플레이어가 보는 쪽에서 쏜 자리까지 위에서 보아 몇 도 돌아 있는지 (높이는 무시).
// 0 앞, 90 오른쪽, -90 왼쪽, 180 뒤. (-180, 180]
export function hitDirection(p, from) {
  const toward = dm.atan2(-(from[0] - p.x), from[1] - p.y); // 그쪽을 보려면 필요한 yaw
  const left = (((((toward - p.yaw) * 180) / Math.PI + 180) % 360) + 360) % 360 - 180; // [-180, 180), 왼쪽이 +
  return 0 - left || 0; // 화면에서는 오른쪽을 + 로 (-0 은 0 으로)
}

// 플레이어가 맞는다. raw 는 방어구 전 피해, penetration 은 쏜 무기의 관통력, from 은 쏜 자리.
// 체력이 0 이 되면 쓰러진다. 일을 돌려준다.
export function hurtPlayer(health, part, raw, penetration, from, tick) {
  if (health.dead) return null;
  const { health: damage, absorbed, armorCost } = armorBlock(raw, part, health, penetration);
  health.armor -= armorCost;
  health.hp = Math.max(0, health.hp - damage);
  health.lastHit = { tick, from, damage };
  const killed = health.hp === 0;
  if (killed) {
    health.dead = true;
    health.downTick = tick;
  }
  return { type: "playerHit", part, raw, damage, absorbed, armor: health.armor, hp: health.hp, from, killed };
}

// 쓰러진 지 respawnTicks 가 지났으면 다시 시작할 차례
export function respawnDue(health, tick) {
  return health.dead && tick - health.downTick >= HEALTH.respawnTicks;
}

// 다시 시작: 체력과 방탄복을 채운다
export function restoreHealth(health) {
  Object.assign(health, createHealth());
}

// 발소리: 이번 틱에 움직인 거리 moved 를 모아 stride 마다 하나. 땅을 딛고 '달리기' 자세일 때만 센다.
// 그 밖(서기, Shift 걷기, 앉기, 공중)에는 모은 거리를 버린다. 발소리를 냈으면 true.
export function footstep(health, p, moved) {
  if (posture(p) !== "run") {
    health.stepDistance = 0;
    return false;
  }
  health.stepDistance += moved;
  if (health.stepDistance < FOOTSTEP.stride) return false;
  health.stepDistance -= FOOTSTEP.stride;
  return true;
}
