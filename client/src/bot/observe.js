// 플레이 프로그램이 매 틱 보는 것: 사람이 화면에서 보는 것만. 내 상태(자리, 보는 방향과 조준점, 체력, 무기와 탄), 그리고 보는
// 방향 좌우 SIGHT.halfDeg 안에서 벽, 상자, 짙은 연기에 가리지 않은 적. 벽 너머의 적, 등 뒤의 적은 보지 않는다.

import { segmentBoxes } from "../../../shared/sim/collision.js";
import { eyePosition, aimAngles } from "../../../shared/sim/game.js";
import { smokeBlocks } from "../../../shared/sim/grenade.js";
import { rayBox } from "../../../shared/sim/raycast.js";
import { aimPoint } from "../../../shared/sim/targets.js";
import { weaponDef } from "../weapons.js";

export const SIGHT = { halfDeg: 50, range: 40 };

// a 에서 b 까지 상자에 가리지 않는지
export function lineClear(boxes, a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const dir = d.map((v) => v / len);
  for (const box of segmentBoxes(boxes, a, b)) {
    const r = rayBox(a, dir, box, len);
    if (r && r.dist < len - 0.02) return false;
  }
  return true;
}

export function observe(g) {
  const p = g.player;
  const eye = eyePosition(p);
  const aim = aimAngles(g);
  const fwd = [-Math.sin(p.yaw) * Math.cos(p.pitch), Math.cos(p.yaw) * Math.cos(p.pitch), Math.sin(p.pitch)];
  const enemies = [];
  for (const t of g.targets) {
    if (!t.up) continue;
    const point = aimPoint(t, "body", 0, eye);
    if (!point) continue;
    const d = [point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]];
    const dist = Math.hypot(...d);
    if (dist > SIGHT.range) continue;
    const cos = (d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2]) / dist;
    if (cos < Math.cos((SIGHT.halfDeg * Math.PI) / 180)) continue;
    if (!lineClear(g.boxes, eye, point)) continue;
    if (smokeBlocks(g.smokes, g.tick, eye, point)) continue;
    enemies.push({ id: t.id, point, head: aimPoint(t, "head", 0, eye), dist });
  }
  const w = g.weapon;
  return {
    tick: g.tick,
    self: { x: p.x, y: p.y, z: p.z, eye, yaw: p.yaw, pitch: p.pitch, aimYaw: aim.yaw, aimPitch: aim.pitch, hp: g.health.hp, dead: g.health.dead },
    weapon: { id: w.id, kind: weaponDef(w.id).kind, ammo: w.ammo, mag: weaponDef(w.id).magSize, reloading: w.reloadEndTick !== null, ready: g.tick >= w.drawEndTick },
    enemies,
  };
}
