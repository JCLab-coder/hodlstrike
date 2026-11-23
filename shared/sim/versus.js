// 판정 세계 (기획서 3-7): 한 사람의 판이 낸 공격(쏘기, 휘두르기, 찌르기)을 다른 사람의 판정 상자에 대어 누구의 어느 부위를 맞혔는지.
// 서버의 방(server/src/room.js)은 서버가 가진 다른 사람의 자리로, 화면과 가짜 플레이어는 이어 그린 다른 사람의 자리로 같은 함수를
// 부른다 (화면이 먼저 그리는 맞힘 표시). 화면, 소리와 상관없는 순수한 계산이다.

import { PLAYER, TARGET } from "../config.js";
import { weaponDef } from "../weapons.js";
import { rayBoxes } from "./collision.js";
import { rayBox, rayFloor } from "./raycast.js";
import { bodyHitboxes } from "./targets.js";
import * as dm from "./dmath.js";

const TOP = Math.max(...Object.values(TARGET.parts).map((q) => q.z[1]));

// 이어 그린 다른 사람(decodeOther 의 모양)의 판정 상자. 서버의 playerHitboxes 와 같은 셈 (몸 높이로 늘이고 줄인다). 쓰러졌으면 없다
export function shownHitboxes(o) {
  return o.dead ? [] : bodyHitboxes(o.x, o.y, o.z, o.yaw, o.h / TOP);
}

// 반직선이 사람들 상자에 처음 닿는 것 (limit 보다 가까이). people: [{ id, boxes }]
function nearestPerson(origin, dir, people, limit) {
  let best = null;
  for (const { id, boxes } of people)
    for (const { part, box } of boxes) {
      const h = rayBox(origin, dir, box, limit);
      if (h && h.dist < limit && (!best || h.dist < best.dist)) best = { id, part, dist: h.dist };
    }
  return best;
}

// 벽, 상자, 바닥까지의 거리 (근접 줄마다)
function worldDist(boxes, origin, dir, range) {
  let d = range;
  for (const box of rayBoxes(boxes, origin, dir, range)) {
    const h = rayBox(origin, dir, box, range);
    if (h) d = Math.min(d, h.dist);
  }
  const f = rayFloor(origin, dir, range);
  return f ? Math.min(d, f.dist) : d;
}

const aimDirection = (yaw, pitch) => [-dm.sin(yaw) * dm.cos(pitch), dm.cos(yaw) * dm.cos(pitch), dm.sin(pitch)];

// 공격 ev(stepGame 의 shot, swing, stab 일)가 people 가운데 누구를 맞혔는지. 없으면 null.
// 쏘기: 쏜 판이 정한 방향(퍼짐 포함)으로, 그 판에서 벽, 바닥, 연습 과녁에 닿은 거리(ev.hit) 안에서 가장 가까운 사람.
// 근접: 칼의 다섯 줄(가운데, 좌우, 위아래 cone)을 차례로 보아, 벽과 바닥보다 가까운 사람이 처음 닿는 줄 (연습 과녁은 보지 않는다).
// 돌려주는 것: { id, part, dist, point, dir }
export function judgeAttack(ev, people, boxes) {
  if (!people.length) return null;
  const def = weaponDef(ev.weapon);
  let hit = null;
  let dir = ev.dir;
  if (ev.type === "shot") hit = nearestPerson(ev.origin, ev.dir, people, ev.hit?.dist ?? def.range);
  else {
    const range = ev.type === "stab" ? def.stab.range : def.range;
    const { yaw, pitch } = ev.aim;
    for (const [y, p] of [[yaw, pitch], [yaw + def.cone, pitch], [yaw - def.cone, pitch], [yaw, pitch + def.cone], [yaw, pitch - def.cone]]) {
      dir = aimDirection(y, p);
      hit = nearestPerson(ev.origin, dir, people, worldDist(boxes, ev.origin, dir, range));
      if (hit) break;
    }
  }
  if (!hit) return null;
  return { ...hit, dir, point: [0, 1, 2].map((i) => ev.origin[i] + dir[i] * hit.dist) };
}

// 공격 한 번의 방어구 전 피해 (sim/damage.js 의 rawDamage 와 같은 셈. 찌르기는 stab 의 피해)
export function attackDamageDef(ev) {
  const def = weaponDef(ev.weapon);
  return ev.type === "stab" ? { ...def, damage: def.stab.damage } : def;
}

// ------------------------------------------------------------ 몸끼리 막기 (기획서 3-7)

// 이보다 먼 사람은 이번 틱에 내 몸을 막을 수 없다 (한 틱에 0.1m 도 못 간다. 두 반지름 합 0.6m 에 넉넉히)
export const NEAR_BODY = 1.5;
const r3 = (v) => Math.round(v * 1000) / 1000;

// 내 몸(me: x, y, z) 가까이 있는 다른 사람의 몸 [x, y, z, 몸 높이] (mm). others 는 { x, y, z, h, dead } 들
// (서버는 그 순간의 자리, 화면은 받은 가장 새 snap 의 자리). 서버가 쓴 것을 snap 에 그대로 실어 확인된 판도 같은 몸으로 막는다
export function nearBodies(me, others) {
  const out = [];
  for (const o of others) {
    if (o.dead || dm.hypot(o.x - me.x, o.y - me.y) > NEAR_BODY) continue;
    out.push([r3(o.x), r3(o.y), r3(o.z), r3(o.h)]);
  }
  return out;
}

// 몸 [x, y, z, 높이] 들을 내 몸을 막는 원기둥으로 (크기 0 인 상자에 반지름 round, sim/player.js 의 stepPlayer 가 다른 상자처럼 민다)
// 몸 자리는 mm 로 맞춘 값이라 (nearBodies 의 r3, 화면과 서버가 같은 값을 쓰게) 실제 자리에서 x, y 마다 0.5mm, 대각선으로 0.71mm 까지 어긋난다.
// 그만큼 들어가 두 몸 중심 사이가 반지름 합보다 가까워질 수 있어 (2026-11-23 5-13, 가장 큰 0.67mm), 막는 원기둥을 BODY_SLACK 만큼 크게 한다
export const BODY_SLACK = 0.001;
export function bodyColliders(list = []) {
  return list.map(([x, y, z, h]) => ({ cx: x, cy: y, hx: 0, hy: 0, yaw: 0, round: PLAYER.radius + BODY_SLACK, zMin: z, zMax: z + h }));
}
