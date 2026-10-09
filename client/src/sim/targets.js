// 과녁 봇. 평면도의 과녁 자리마다 하나씩 선다. 맞으면 체력이 줄고, 0 이 되면 쓰러졌다가 다시 일어난다.
// 화면과 상관없는 순수한 계산이다. 시간은 게임 시계의 틱으로만 잰다.

import { TARGET } from "../config.js";

export function createTargets(plan) {
  return plan.targets.map((t) => ({
    id: t.id,
    x: t.at[0],
    y: t.at[1],
    yaw: ((t.yaw ?? 0) * Math.PI) / 180,
    hp: TARGET.hp,
    up: true,
    downTick: null, // 쓰러진 틱
    upTick: 0, // 마지막으로 일어난 틱
    lastHitTick: null,
  }));
}

// 서 있는 과녁의 부위별 판정 상자. 쓰러진 과녁은 맞지 않는다.
export function targetHitboxes(target) {
  if (!target.up) return [];
  return Object.entries(TARGET.parts).map(([part, p]) => ({
    part,
    box: {
      cx: target.x,
      cy: target.y,
      // yaw 0 은 북쪽을 본다. 폭은 x 방향, 두께는 y 방향.
      hx: p.width / 2,
      hy: p.depth / 2,
      yaw: target.yaw,
      zMin: p.z[0],
      zMax: p.z[1],
    },
  }));
}

// 서 있는 과녁이 몸을 막는 상자들. 부위별 판정 상자를 모두 덮는 기둥 하나로 둔다. 쓰러진 과녁은 막지 않는다.
export function targetColliders(targets) {
  const parts = Object.values(TARGET.parts);
  const hx = Math.max(...parts.map((p) => p.width)) / 2;
  const hy = Math.max(...parts.map((p) => p.depth)) / 2;
  const zMax = Math.max(...parts.map((p) => p.z[1]));
  return targets.filter((t) => t.up).map((t) => ({ cx: t.x, cy: t.y, hx, hy, yaw: t.yaw, zMin: 0, zMax }));
}

// 한 발을 맞힌다. 준 피해와 쓰러졌는지를 돌려준다.
export function damageTarget(target, part, baseDamage, tick) {
  const damage = baseDamage * TARGET.multiplier[part];
  target.hp = Math.max(0, target.hp - damage);
  target.lastHitTick = tick;
  const killed = target.hp === 0;
  if (killed) {
    target.up = false;
    target.downTick = tick;
  }
  return { damage, killed };
}

// 쓰러진 지 respawnTicks 가 지난 과녁을 일으킨다. 일어난 과녁의 id 목록을 돌려준다.
export function stepTargets(targets, tick) {
  const risen = [];
  for (const t of targets) {
    if (!t.up && tick - t.downTick >= TARGET.respawnTicks) {
      t.up = true;
      t.hp = TARGET.hp;
      t.upTick = tick;
      risen.push(t.id);
    }
  }
  return risen;
}
