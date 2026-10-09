// 게임 한 판의 상태와 한 틱 진행. 맞았는지 판정과 체력은 모두 여기서 정하고, 화면은 결과만 받아 그린다.
// 화면, 소리, 입력 장치와 상관없는 순수한 계산이라 나중에 서버로 그대로 옮길 수 있다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위. yaw 0 은 북쪽, pitch 는 위가 양수.

import { PLAYER } from "../config.js";
import { weaponDef } from "../weapons.js";
import { buildColliders } from "./collision.js";
import { rawDamage } from "./damage.js";
import { createPlayer, stepPlayer } from "./player.js";
import { pointAt, rayBox, rayFloor } from "./raycast.js";
import { createTargets, damageTarget, stepTargets, targetColliders, targetHitboxes } from "./targets.js";
import { createWeapon, stepWeapon } from "./weapon.js";

export function createGame(plan, seed = 1) {
  const spawn = plan.spawns[0];
  return {
    tick: 0,
    boxes: buildColliders(plan),
    player: createPlayer(spawn.at[0], spawn.at[1], ((spawn.yaw ?? 0) * Math.PI) / 180),
    weapon: createWeapon(),
    targets: createTargets(plan),
    stats: { shots: 0, hits: 0, kills: 0 },
    rng: seed >>> 0, // 퍼짐에 쓰는 난수 상태. 같은 seed 면 같은 결과가 나온다.
  };
}

// input: { forward, back, left, right, walk, jump, fire, reload, yaw, pitch }
// 이번 틱에 일어난 일 목록을 돌려준다.
export function stepGame(g, input) {
  const tick = g.tick;
  const events = [];

  // 서 있는 과녁도 벽처럼 몸을 막는다
  stepPlayer(g.player, input, g.boxes.concat(targetColliders(g.targets)));

  for (const id of stepTargets(g.targets, tick)) {
    events.push({ type: "targetUp", targetId: id });
  }

  for (const ev of stepWeapon(g.weapon, input, tick)) {
    if (ev.type !== "shot") {
      events.push(ev);
      continue;
    }
    g.stats.shots += 1;
    const origin = eyePosition(g.player);
    const dir = spreadDirection(aimDirection(g.player.yaw, g.player.pitch), g.player.yaw, ev.spread, g);
    const hit = traceShot(g, origin, dir);
    events.push({ type: "shot", origin, dir, hit });

    if (hit && hit.kind === "target") {
      const def = weaponDef(g.weapon.id);
      const target = g.targets.find((t) => t.id === hit.targetId);
      const raw = rawDamage(def, hit.part, hit.dist);
      const { damage, absorbed, armor, killed } = damageTarget(target, hit.part, raw, def.armorPenetration, tick);
      g.stats.hits += 1;
      if (killed) g.stats.kills += 1;
      events.push({ type: "hit", targetId: target.id, part: hit.part, dist: hit.dist, raw, damage, absorbed, armor, killed, hp: target.hp });
    }
  }

  g.tick += 1;
  return events;
}

export function eyePosition(player) {
  return [player.x, player.y, player.z + PLAYER.eyeHeight];
}

export function aimDirection(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.cos(yaw) * cp, Math.sin(pitch)];
}

// 반직선이 처음 닿는 것: 과녁, 벽이나 상자, 바닥 가운데 가장 가까운 것. 아무것도 없으면 null.
export function traceShot(g, origin, dir) {
  const { range } = weaponDef(g.weapon.id);
  let best = null;
  const consider = (hit, info) => {
    if (hit && (!best || hit.dist < best.dist)) best = { ...info, dist: hit.dist, normal: hit.normal };
  };
  for (const box of g.boxes) consider(rayBox(origin, dir, box, range), { kind: "world" });
  consider(rayFloor(origin, dir, range), { kind: "world" });
  for (const t of g.targets) {
    for (const { part, box } of targetHitboxes(t)) {
      consider(rayBox(origin, dir, box, range), { kind: "target", targetId: t.id, part });
    }
  }
  if (best) best.point = pointAt(origin, dir, best.dist);
  return best;
}

// 조준 방향을 퍼짐 각도 안에서 무작위로 흔든다
function spreadDirection(dir, yaw, spread, g) {
  const a = random(g) * Math.PI * 2;
  const r = spread * Math.sqrt(random(g));
  const right = [Math.cos(yaw), Math.sin(yaw), 0];
  const up = cross(right, dir);
  const out = [0, 1, 2].map((i) => dir[i] + Math.tan(r) * (Math.cos(a) * right[i] + Math.sin(a) * up[i]));
  const len = Math.hypot(...out);
  return out.map((v) => v / len);
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// mulberry32. 0 이상 1 미만.
function random(g) {
  g.rng = (g.rng + 0x6d2b79f5) >>> 0;
  let t = g.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
