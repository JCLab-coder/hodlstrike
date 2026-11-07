// 플레이어의 움직임. 게임 시계 한 틱(TICK_SECONDS)씩만 진행한다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위. yaw 0 은 북쪽, 위에서 보아 시계 반대 방향.
// 화면, 입력 장치와 상관없는 순수한 계산이라 node 로 시험할 수 있다.

import { MOVE, PLAYER, POSTURE, TICK_SECONDS } from "../config.js";
import { nearBoxes, pushOutXY } from "./collision.js";
import * as dm from "./dmath.js";

const JUMP_SPEED = Math.sqrt(2 * MOVE.gravity * MOVE.jumpHeight);
const SKIN = 1e-3; // 면에 딱 붙었을 때 겹침으로 치지 않는 여유
const CROUCH_STEP = TICK_SECONDS / PLAYER.crouchSeconds; // 한 틱에 바뀌는 앉은 정도

export function createPlayer(x, y, yaw) {
  return { x, y, z: 0, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: true, crouch: 0 };
}

// 앉은 정도(crouch 0 서 있음 ~ 1 다 앉음)에 따른 몸 높이와 눈높이
export function bodyHeight(p) {
  return PLAYER.height + (PLAYER.crouchHeight - PLAYER.height) * p.crouch;
}

export function eyeHeight(p) {
  return PLAYER.eyeHeight + (PLAYER.crouchEyeHeight - PLAYER.eyeHeight) * p.crouch;
}

// 반 넘게 앉았는지
export function isCrouched(p) {
  return p.crouch >= 0.5;
}

// 쏠 때 퍼짐을 정하는 자세: "jump" | "crouch" | "stand" | "walk" | "run" (config.js 의 POSTURE)
export function posture(p) {
  if (!p.grounded) return "jump";
  if (isCrouched(p)) return "crouch";
  const speed = dm.hypot(p.vx, p.vy);
  if (speed < POSTURE.standMaxSpeed) return "stand";
  return speed < POSTURE.walkMaxSpeed ? "walk" : "run";
}

// 몸 높이를 height 로 키울 수 있는지: 머리 위(지금 발 높이에서 height 까지)를 차지한 상자가 없어야 한다
function headroom(p, height, boxes) {
  for (const b of nearBoxes(boxes, p.x, p.y, PLAYER.radius)) {
    if (b.zMax <= p.z + SKIN || b.zMin >= p.z + height - SKIN) continue;
    if (pushOutXY(p.x, p.y, PLAYER.radius - SKIN, b)) return false;
  }
  return true;
}

// input: { forward, back, left, right, walk, jump, crouch } (모두 참거짓), yaw, pitch, speedScale (걷는 빠르기 배율, 없으면 1)
// extra: 평면도에 없는 상자 (서 있는 과녁의 몸). boxes 와 달리 칸에 모아 두지 않아 그대로 다 본다
export function stepPlayer(p, input, boxes, extra = []) {
  p.yaw = input.yaw;
  p.pitch = input.pitch;

  // 앉기: 누르는 동안 앉고, 떼면 일어선다. 머리 위가 막혀 있으면 그 높이보다 일어서지 못한다.
  if (input.crouch) {
    p.crouch = Math.min(1, p.crouch + CROUCH_STEP);
  } else if (p.crouch > 0) {
    const next = Math.max(0, p.crouch - CROUCH_STEP);
    if (headroom(p, bodyHeight({ crouch: next }), boxes) && headroom(p, bodyHeight({ crouch: next }), extra)) p.crouch = next;
  }
  const height = bodyHeight(p);

  // 원하는 방향과 속도
  const fx = -dm.sin(p.yaw);
  const fy = dm.cos(p.yaw);
  const rx = dm.cos(p.yaw);
  const ry = dm.sin(p.yaw);
  const f = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
  const r = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  let wx = fx * f + rx * r;
  let wy = fy * f + ry * r;
  const len = dm.hypot(wx, wy);
  let speed = input.walk ? MOVE.walkSpeed : MOVE.runSpeed;
  if (isCrouched(p)) speed = Math.min(speed, MOVE.crouchSpeed);
  speed *= input.speedScale ?? 1; // 맞은 뒤 잠깐 느려질 때 (sim/game.js)
  if (len > 0) {
    wx = (wx / len) * speed;
    wy = (wy / len) * speed;
  }

  // 지금 속도를 원하는 속도 쪽으로 가속
  const accel = (p.grounded ? MOVE.groundAccel : MOVE.airAccel) * TICK_SECONDS;
  const ax = wx - p.vx;
  const ay = wy - p.vy;
  const alen = dm.hypot(ax, ay);
  if (alen <= accel) {
    p.vx = wx;
    p.vy = wy;
  } else {
    p.vx += (ax / alen) * accel;
    p.vy += (ay / alen) * accel;
  }

  if (input.jump && p.grounded) {
    p.vz = JUMP_SPEED;
    p.grounded = false;
  }
  p.vz -= MOVE.gravity * TICK_SECONDS;

  // 옆으로 움직이고 벽과 상자에서 밀려난다
  p.x += p.vx * TICK_SECONDS;
  p.y += p.vy * TICK_SECONDS;
  // 가까운 상자만 고른다 (밀려나는 거리는 반지름보다 작으므로 여유 1m 면 넉넉하다)
  const near = [...nearBoxes(boxes, p.x, p.y, PLAYER.radius + 1), ...extra];
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const b of near) {
      if (p.z >= b.zMax - SKIN || p.z + height <= b.zMin + SKIN) continue;
      const push = pushOutXY(p.x, p.y, PLAYER.radius, b);
      if (!push) continue;
      p.x += push[0];
      p.y += push[1];
      // 벽 쪽으로 향하던 속도는 없앤다
      const plen = dm.hypot(push[0], push[1]);
      const nx = push[0] / plen;
      const ny = push[1] / plen;
      const into = p.vx * nx + p.vy * ny;
      if (into < 0) {
        p.vx -= into * nx;
        p.vy -= into * ny;
      }
      moved = true;
    }
    if (!moved) break;
  }

  // 위아래로 움직이고 바닥, 상자 윗면, 천장에 막힌다
  const prevZ = p.z;
  p.z += p.vz * TICK_SECONDS;
  p.grounded = false;
  if (p.z <= 0) {
    p.z = 0;
    p.vz = 0;
    p.grounded = true;
  }
  for (const b of near) {
    if (!pushOutXY(p.x, p.y, PLAYER.radius - SKIN, b)) continue;
    if (p.vz <= 0 && prevZ >= b.zMax - SKIN && p.z < b.zMax) {
      p.z = b.zMax;
      p.vz = 0;
      p.grounded = true;
    } else if (p.vz > 0 && prevZ + height <= b.zMin + SKIN && p.z + height > b.zMin) {
      p.z = b.zMin - height;
      p.vz = 0;
    }
  }
}
