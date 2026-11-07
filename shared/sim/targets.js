// 과녁 봇. 평면도의 과녁 자리마다 하나씩 선다. 맞으면 체력이 줄고, 0 이 되면 쓰러졌다가 다시 일어난다.
// 화면과 상관없는 순수한 계산이다. 시간은 게임 시계의 틱으로만 잰다.

import { TARGET } from "../config.js";
import { armorBlock } from "./damage.js";
import { rayBox } from "./raycast.js";
import * as dm from "./dmath.js";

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

// 과녁의 자세 (판정 상자 묶음의 이름, config.js 의 TARGET.postures): 되쏘는 과녁은 소총을 겨누고(aim), 아니면 낮춰 든다(ready).
// 겉모습(view/soldierpose.js)도 같은 값(shoots)으로 겨누는 동작과 서 있는 동작을 고른다.
export function targetPosture(target) {
  return target.shoots ? "aim" : "ready";
}

// 서 있는 과녁의 부위별 판정 상자. 쓰러진 과녁은 맞지 않는다.
// side 는 과녁이 보는 쪽에서 -1 왼쪽, 0 가운데, 1 오른쪽 (side 칸이 있는 부위만 좌우 둘).
export function targetHitboxes(target) {
  if (!target.up) return [];
  return bodyHitboxes(target.x, target.y, 0, target.yaw, 1, targetPosture(target));
}

// 몸 기준(발이 원점, x 오른쪽, y 앞) 부위별 상자 { part, side, x, y, turn, width, depth, z }. posture 가 있으면 그 자세에
// 적힌 부위는 그 상자들로 (TARGET.postures), 나머지는 TARGET.parts. 화면의 맞춤 재기(view/targets.js)도 이것을 쓴다.
export function localHitboxes(posture = null) {
  const over = posture ? TARGET.postures[posture] : null;
  return Object.entries(TARGET.parts).flatMap(([part, p]) =>
    over?.[part]
      ? over[part].map((b) => ({ part, side: b.side ?? 0, x: b.x, y: b.y, turn: b.turn ?? 0, width: b.width, depth: b.depth, z: b.z }))
      : (p.side ? [-1, 1] : [0]).map((side) => ({ part, side, x: side * (p.side ?? 0), y: 0, turn: 0, width: p.width, depth: p.depth, z: p.z })),
  );
}

// 사람 모양 몸의 부위별 판정 상자. 발이 (x, y, z), yaw 쪽을 본다. 높이는 TARGET.parts 를 zScale 배로 (앉으면 줄인다).
// 플레이어의 몸도 이것을 쓴다 (sim/health.js, 자세 없이).
export function bodyHitboxes(x, y, z, yaw, zScale, posture = null) {
  // yaw 0 은 북쪽을 본다. 폭은 몸 기준 좌우(yaw 0 이면 x 방향), 두께는 앞뒤.
  const c = dm.cos(yaw);
  const s = dm.sin(yaw);
  return localHitboxes(posture).map((b) => ({
    part: b.part,
    side: b.side,
    box: {
      cx: x + b.x * c - b.y * s,
      cy: y + b.x * s + b.y * c,
      hx: b.width / 2,
      hy: b.depth / 2,
      yaw: yaw + b.turn,
      zMin: z + b.z[0] * zScale,
      zMax: z + b.z[1] * zScale,
    },
  }));
}

// 과녁의 부위(와 팔이면 쪽)를 맞히려면 겨눌 점 (평면도). from([x, y, z], 쏘는 눈)에서 보아 그 점으로 가는 탄이 처음 맞는 상자가
// 그 부위인 점을 고른다. 자세마다 팔이 몸 앞에 오므로(소총을 든 손이 배 앞, 겨눈 손이 가슴 앞) 상자 가운데가 가려질 수 있다.
// from 이 없으면 과녁 정면 3m, 같은 높이에서. 찾지 못하면 null. 시험과 하네스가 '보이는 그 부위를 쏜다' 에 쓴다.
export function aimPoint(target, part, side = 0, from = null) {
  const boxes = bodyHitboxes(target.x, target.y, 0, target.yaw, 1, targetPosture(target));
  const c = dm.cos(target.yaw), s = dm.sin(target.yaw);
  const toWorld = (lx, ly, z) => [target.x + lx * c - ly * s, target.y + lx * s + ly * c, z];
  const mine = localHitboxes(targetPosture(target)).filter((b) => b.part === part && (!side || b.side === side));
  // 고를 점: 그 부위 상자마다 가운데부터 바깥쪽으로 (가로 5칸, 세로 5칸)
  const cands = [];
  for (const b of mine) {
    for (const v of [0, 0.3, -0.3, 0.6, -0.6]) {
      for (const u of [0, 0.3, -0.3, 0.6, -0.6]) {
        const lx = b.x + dm.cos(b.turn) * u * (b.width / 2) - dm.sin(b.turn) * 0;
        const ly = b.y + dm.sin(b.turn) * u * (b.width / 2);
        cands.push(toWorld(lx, ly, (b.z[0] + b.z[1]) / 2 + v * ((b.z[1] - b.z[0]) / 2)));
      }
    }
  }
  for (const p of cands) {
    const eye = from ?? [target.x - s * 3, target.y + c * 3, p[2]];
    const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const len = dm.hypot(...d);
    const dir = d.map((x) => x / len);
    let best = null;
    for (const h of boxes) {
      const r = rayBox(eye, dir, h.box, len + 1);
      if (r && (!best || r.dist < best.dist)) best = { dist: r.dist, part: h.part, side: h.side };
    }
    if (best && best.part === part && (!side || best.side === side)) return p;
  }
  return null;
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
