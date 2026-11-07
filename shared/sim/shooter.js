// 되쏘는 과녁: 플레이어가 보이면 정해진 간격으로 쏜다. 봇 AI 는 5단계라 아주 단순하게 둔다.
// 과녁은 돌지 않는다. 보는 쪽(yaw) 좌우 fovDeg/2 안, range 안에서, 머리에서 플레이어 가슴까지 벽이 없으면 보인다.
// 처음 보고 reactionTicks 뒤 첫 발, 그 뒤 intervalTicks 마다 쏜다. 퍼짐이 커서 잘 빗나간다.
// 시간은 게임 시계의 틱으로만 잰다. 난수는 플레이어 퍼짐과 따로 둔 g.shooterRng 를 쓴다.

import { SHOOTER, TARGET } from "../config.js";
import { WEAPONS } from "../weapons.js";
import { floorMaterialAt, rayBoxes } from "./collision.js";
import { clearLine } from "./grenade.js";
import { bodyHeight } from "./player.js";
import { pointAt, rayBox, rayFloor } from "./raycast.js";
import * as dm from "./dmath.js";

const HEAD_Z = (TARGET.parts.head.z[0] + TARGET.parts.head.z[1]) / 2;
// 부위 배율은 소총과 같다
const MULTIPLIER = WEAPONS.rifle.partMultiplier;

// 과녁이 쏘는 자리 (머리 가운데)
export function shooterEye(t) {
  return [t.x, t.y, HEAD_Z];
}

// 플레이어 가슴 (노리는 곳)
export function chest(p) {
  return [p.x, p.y, p.z + bodyHeight(p) * 0.65];
}

// 과녁 t 가 플레이어 p 를 볼 수 있는지
export function canSee(boxes, t, p) {
  if (!t.up) return false;
  const eye = shooterEye(t);
  const aim = chest(p);
  const dx = aim[0] - eye[0];
  const dy = aim[1] - eye[1];
  if (dm.hypot(dx, dy) > SHOOTER.range) return false;
  // 과녁이 보는 쪽 (yaw 0 은 북쪽)과의 각도
  const fx = -dm.sin(t.yaw);
  const fy = dm.cos(t.yaw);
  const cos = (dx * fx + dy * fy) / dm.hypot(dx, dy);
  if (cos < dm.cos(((SHOOTER.fovDeg / 2) * Math.PI) / 180)) return false;
  return clearLine(boxes, eye, aim);
}

// 한 틱: 과녁마다 보이는지 보고, 쏠 차례면 쏠 방향을 돌려준다. [{ target, origin, dir }]
export function stepShooters(g, tick, random) {
  const shots = [];
  for (const t of g.targets) {
    if (!t.shoots) continue;
    if (g.health.dead || !canSee(g.boxes, t, g.player)) {
      t.seenTick = null;
      continue;
    }
    if (t.seenTick === null) {
      t.seenTick = tick;
      t.nextShotTick = tick + SHOOTER.reactionTicks;
    }
    if (tick < t.nextShotTick) continue;
    t.nextShotTick = tick + SHOOTER.intervalTicks;
    t.lastShotTick = tick; // 그림: 총구 불꽃
    const origin = shooterEye(t);
    const aim = chest(g.player);
    const d = aim.map((v, i) => v - origin[i]);
    const len = dm.hypot(...d);
    shots.push({ target: t, origin, dir: spread(d.map((v) => v / len), random) });
  }
  return shots;
}

// 방향을 spread 안에서 흔든다 (원뿔 안에 고르게)
function spread(dir, random) {
  const a = random() * Math.PI * 2;
  const r = SHOOTER.spread * Math.sqrt(random());
  const up = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(dir, up));
  const v = cross(u, dir);
  const t = dm.tan(r);
  return norm([0, 1, 2].map((i) => dir[i] + t * (dm.cos(a) * u[i] + dm.sin(a) * v[i])));
}

// 과녁이 쏜 탄이 처음 닿는 것: 벽, 바닥, 플레이어 판정 상자 가운데 가장 가까운 것 (다른 과녁은 지나간다)
export function traceAtPlayer(boxes, playerBoxes, origin, dir) {
  let best = null;
  const consider = (hit, info) => {
    if (hit && (!best || hit.dist < best.dist)) best = { ...info, dist: hit.dist, normal: hit.normal };
  };
  for (const b of rayBoxes(boxes, origin, dir, SHOOTER.range)) consider(rayBox(origin, dir, b, SHOOTER.range), { kind: "world", material: b.material });
  consider(rayFloor(origin, dir, SHOOTER.range), { kind: "world", floor: true });
  for (const { part, box } of playerBoxes) consider(rayBox(origin, dir, box, SHOOTER.range), { kind: "player", part });
  if (best) {
    best.point = pointAt(origin, dir, best.dist);
    if (best.floor) best.material = floorMaterialAt(boxes, best.point[0], best.point[1]);
  }
  return best;
}

// 한 발의 방어구 전 피해 (부위 배율만, 거리 감소 없음)
export function shooterDamage(part) {
  return SHOOTER.damage * MULTIPLIER[part];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(v) {
  const l = dm.hypot(...v);
  return v.map((x) => x / l);
}
