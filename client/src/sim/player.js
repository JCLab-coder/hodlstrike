// 플레이어의 움직임. 게임 시계 한 틱(TICK_SECONDS)씩만 진행한다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위. yaw 0 은 북쪽, 위에서 보아 시계 반대 방향.
// 화면, 입력 장치와 상관없는 순수한 계산이라 node 로 시험할 수 있다.

import { MOVE, PLAYER, TICK_SECONDS } from "../config.js";
import { pushOutXY } from "./collision.js";

const JUMP_SPEED = Math.sqrt(2 * MOVE.gravity * MOVE.jumpHeight);
const SKIN = 1e-3; // 면에 딱 붙었을 때 겹침으로 치지 않는 여유

export function createPlayer(x, y, yaw) {
  return { x, y, z: 0, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: true };
}

// input: { forward, back, left, right, walk, jump } (모두 참거짓), yaw, pitch
export function stepPlayer(p, input, boxes) {
  p.yaw = input.yaw;
  p.pitch = input.pitch;

  // 원하는 방향과 속도
  const fx = -Math.sin(p.yaw);
  const fy = Math.cos(p.yaw);
  const rx = Math.cos(p.yaw);
  const ry = Math.sin(p.yaw);
  const f = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
  const r = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  let wx = fx * f + rx * r;
  let wy = fy * f + ry * r;
  const len = Math.hypot(wx, wy);
  const speed = input.walk ? MOVE.walkSpeed : MOVE.runSpeed;
  if (len > 0) {
    wx = (wx / len) * speed;
    wy = (wy / len) * speed;
  }

  // 지금 속도를 원하는 속도 쪽으로 가속
  const accel = (p.grounded ? MOVE.groundAccel : MOVE.airAccel) * TICK_SECONDS;
  const ax = wx - p.vx;
  const ay = wy - p.vy;
  const alen = Math.hypot(ax, ay);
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
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const b of boxes) {
      if (p.z >= b.zMax - SKIN || p.z + PLAYER.height <= b.zMin + SKIN) continue;
      const push = pushOutXY(p.x, p.y, PLAYER.radius, b);
      if (!push) continue;
      p.x += push[0];
      p.y += push[1];
      // 벽 쪽으로 향하던 속도는 없앤다
      const plen = Math.hypot(push[0], push[1]);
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
  for (const b of boxes) {
    if (!pushOutXY(p.x, p.y, PLAYER.radius - SKIN, b)) continue;
    if (p.vz <= 0 && prevZ >= b.zMax - SKIN && p.z < b.zMax) {
      p.z = b.zMax;
      p.vz = 0;
      p.grounded = true;
    } else if (p.vz > 0 && prevZ + PLAYER.height <= b.zMin + SKIN && p.z + PLAYER.height > b.zMin) {
      p.z = b.zMin - PLAYER.height;
      p.vz = 0;
    }
  }
}
