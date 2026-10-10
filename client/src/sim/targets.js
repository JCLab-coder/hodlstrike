// 과녁 봇. 평면도의 과녁 자리마다 하나씩 선다. 맞으면 체력이 줄고, 0 이 되면 쓰러졌다가 다시 일어난다.
// 화면과 상관없는 순수한 계산이다. 시간은 게임 시계의 틱으로만 잰다.

import { TARGET } from "../config.js";
import { armorBlock } from "./damage.js";

export function createTargets(plan) {
  return plan.targets.map((t) => ({
    vest: t.vest === true, // 방탄복을 입었는지
    helmet: t.helmet === true, // 헬멧을 썼는지
    armor: t.vest === true ? TARGET.armor.vestDurability : 0, // 방탄복 내구도
    id: t.id,
    team: t.team ?? "tiger", // 겉모습의 팀 (wolf 청랑, tiger 적호). 판정에는 상관없다
    x: t.at[0],
    y: t.at[1],
    yaw: ((t.yaw ?? 0) * Math.PI) / 180,
    hp: TARGET.hp,
    up: true,
    shoots: t.shoots === true, // 되쏘는 과녁 (sim/shooter.js)
    seenTick: null, // 되쏘는 과녁이 플레이어를 보기 시작한 틱
    nextShotTick: 0,
    lastShotTick: null, // 되쏘는 과녁이 마지막으로 쏜 틱 (그림에만 쓴다)
    downTick: null, // 쓰러진 틱
    upTick: 0, // 마지막으로 일어난 틱
    lastHitTick: null,
    lastHit: null, // 마지막으로 맞은 일 { tick, part, dir: 탄이 날아간 방향 [x, y, z], point: 맞은 자리 } (그림에만 쓴다: 움찔, 넘어지는 쪽)
  }));
}

// 서 있는 과녁의 부위별 판정 상자. 쓰러진 과녁은 맞지 않는다.
// side 는 과녁이 보는 쪽에서 -1 왼쪽, 0 가운데, 1 오른쪽 (side 칸이 있는 부위만 좌우 둘).
export function targetHitboxes(target) {
  if (!target.up) return [];
  return bodyHitboxes(target.x, target.y, 0, target.yaw, 1);
}

// 사람 모양 몸의 부위별 판정 상자. 발이 (x, y, z), yaw 쪽을 본다. 높이는 TARGET.parts 를 zScale 배로 (앉으면 줄인다).
// 플레이어의 몸도 이것을 쓴다 (sim/health.js).
export function bodyHitboxes(x, y, z, yaw, zScale) {
  // yaw 0 은 북쪽을 본다. 폭은 몸 기준 좌우(yaw 0 이면 x 방향), 두께는 앞뒤.
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return Object.entries(TARGET.parts).flatMap(([part, p]) =>
    (p.side ? [-1, 1] : [0]).map((side) => ({
      part,
      side,
      box: {
        cx: x + side * (p.side ?? 0) * c,
        cy: y + side * (p.side ?? 0) * s,
        hx: p.width / 2,
        hy: p.depth / 2,
        yaw,
        zMin: z + p.z[0] * zScale,
        zMax: z + p.z[1] * zScale,
      },
    })),
  );
}

// 서 있는 과녁이 몸을 막는 상자들. 부위별 판정 상자를 모두 덮는 기둥 하나로 둔다. 쓰러진 과녁은 막지 않는다.
export function targetColliders(targets) {
  const parts = Object.values(TARGET.parts);
  const hx = Math.max(...parts.map((p) => (p.side ?? 0) + p.width / 2));
  const hy = Math.max(...parts.map((p) => p.depth)) / 2;
  const zMax = Math.max(...parts.map((p) => p.z[1]));
  return targets.filter((t) => t.up).map((t) => ({ cx: t.x, cy: t.y, hx, hy, yaw: t.yaw, zMin: 0, zMax }));
}

// 한 발을 맞힌다. raw 는 방어구 전 피해(거리 감소와 부위 배율을 곱한 것), penetration 은 무기의 관통력.
// 방어구가 막고 남은 만큼 체력이 준다. 준 피해, 막은 피해, 남은 내구도, 쓰러졌는지를 돌려준다.
// from: { dir, point } 탄(이나 폭발)이 날아간 방향과 맞은 자리. 그림이 움찔하는 부위와 넘어지는 쪽을 정하는 데만 쓴다.
export function damageTarget(target, part, raw, penetration, tick, from = null) {
  const { health: damage, absorbed, armorCost } = armorBlock(raw, part, target, penetration);
  target.armor -= armorCost;
  target.hp = Math.max(0, target.hp - damage);
  target.lastHitTick = tick;
  target.lastHit = { tick, part, dir: from?.dir ?? null, point: from?.point ?? null };
  const killed = target.hp === 0;
  if (killed) {
    target.up = false;
    target.downTick = tick;
  }
  return { damage, absorbed, armor: target.armor, killed };
}

// 쓰러진 지 respawnTicks 가 지난 과녁을 일으킨다. 일어난 과녁의 id 목록을 돌려준다.
export function stepTargets(targets, tick) {
  const risen = [];
  for (const t of targets) {
    if (!t.up && tick - t.downTick >= TARGET.respawnTicks) {
      t.up = true;
      t.hp = TARGET.hp;
      if (t.vest) t.armor = TARGET.armor.vestDurability;
      t.upTick = tick;
      risen.push(t.id);
    }
  }
  return risen;
}
