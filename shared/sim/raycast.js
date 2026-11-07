// 반직선과 상자의 교차. 상자는 collision.js 와 같은 모양 { cx, cy, hx, hy, yaw, zMin, zMax } 이다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위.

import * as dm from "./dmath.js";

// origin 에서 dir(단위 벡터) 방향으로 maxDist 안에서 상자에 처음 닿는 거리와 면의 법선. 안 닿으면 null.
export function rayBox(origin, dir, box, maxDist) {
  const c = dm.cos(box.yaw);
  const s = dm.sin(box.yaw);
  const ox = origin[0] - box.cx;
  const oy = origin[1] - box.cy;
  // 상자 기준 좌표로 옮긴다
  const lo = [c * ox + s * oy, -s * ox + c * oy, origin[2] - (box.zMin + box.zMax) / 2];
  const ld = [c * dir[0] + s * dir[1], -s * dir[0] + c * dir[1], dir[2]];
  const half = [box.hx, box.hy, (box.zMax - box.zMin) / 2];

  let tMin = 0;
  let tMax = maxDist;
  let axis = -1;
  let sign = 0;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(ld[i]) < 1e-12) {
      if (lo[i] < -half[i] || lo[i] > half[i]) return null;
      continue;
    }
    let t1 = (-half[i] - lo[i]) / ld[i];
    let t2 = (half[i] - lo[i]) / ld[i];
    let enterSign = -1;
    if (t1 > t2) {
      [t1, t2] = [t2, t1];
      enterSign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      axis = i;
      sign = enterSign;
    }
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  if (axis < 0) return null; // 반직선이 상자 안에서 시작했다

  const ln = [0, 0, 0];
  ln[axis] = sign;
  // 법선을 다시 평면도 좌표로
  const normal = [c * ln[0] - s * ln[1], s * ln[0] + c * ln[1], ln[2]];
  return { dist: tMin, normal };
}

// 바닥(z=0)과의 교차
export function rayFloor(origin, dir, maxDist) {
  if (dir[2] >= 0) return null;
  const t = -origin[2] / dir[2];
  if (t < 0 || t > maxDist) return null;
  return { dist: t, normal: [0, 0, 1] };
}

export function pointAt(origin, dir, dist) {
  return [origin[0] + dir[0] * dist, origin[1] + dir[1] * dist, origin[2] + dir[2] * dist];
}
