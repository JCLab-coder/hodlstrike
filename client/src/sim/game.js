// 게임 한 판의 상태와 한 틱 진행. 맞았는지 판정과 체력은 모두 여기서 정하고, 화면은 결과만 받아 그린다.
// 화면, 소리, 입력 장치와 상관없는 순수한 계산이라 나중에 서버로 그대로 옮길 수 있다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위. yaw 0 은 북쪽, pitch 는 위가 양수.

import { GRENADE, VIEW } from "../config.js";
import { DEFAULT_WEAPON, WEAPON_ORDER, weaponDef } from "../weapons.js";
import { buildColliders } from "./collision.js";
import { rawDamage } from "./damage.js";
import { blastHits, createGrenade, flashStrength, flashWhite, smokeState, stepGrenade } from "./grenade.js";
import { createRecoil, kick, recover } from "./recoil.js";
import { createPlayer, eyeHeight, posture, stepPlayer } from "./player.js";
import { pointAt, rayBox, rayFloor } from "./raycast.js";
import { createTargets, damageTarget, stepTargets, targetColliders, targetHitboxes } from "./targets.js";
import { createWeapon, drawWeapon, holsterWeapon, stepWeapon } from "./weapon.js";

export function createGame(plan, seed = 1) {
  const spawn = plan.spawns[0];
  // 수치표의 무기를 모두 들고 시작한다 (라운드 시작 때 고르는 것은 나중에). 무기마다 남은 탄이 따로 있다.
  const inventory = Object.fromEntries(WEAPON_ORDER.map((id) => [id, createWeapon(id)]));
  return {
    tick: 0,
    boxes: buildColliders(plan),
    player: createPlayer(spawn.at[0], spawn.at[1], ((spawn.yaw ?? 0) * Math.PI) / 180),
    inventory,
    weapon: inventory[DEFAULT_WEAPON], // 지금 든 무기 (inventory 안의 하나)
    targets: createTargets(plan),
    stats: { shots: 0, hits: 0, kills: 0 },
    recoil: createRecoil(), // 반동으로 시점이 어긋난 각도 (sim/recoil.js)
    grenades: [], // 날아가거나 바닥에 놓인 수류탄 (sim/grenade.js)
    smokes: [], // 피어오른 연기 { id, at, tick, smoke }
    blind: null, // 섬광을 맞은 것 { tick, strength, hold, fade }. 화면의 하얀 정도는 flashWhite(g.blind, tick)
    nextGrenadeId: 1,
    rng: seed >>> 0, // 퍼짐에 쓰는 난수 상태. 같은 seed 면 같은 결과가 나온다.
  };
}

// input: { forward, back, left, right, walk, jump, crouch, fire, reload, aim, slot, wheel, cycleGrenade, yaw, pitch }
//   aim: 이번 틱에 오른쪽 버튼을 눌렀는지, slot: 이번 틱에 누른 숫자키(1, 2, 3, 4) 또는 없음, wheel: 휠 -1, 0, 1,
//   cycleGrenade: 이번 틱에 G 를 눌렀는지 (수류탄을 들고 있으면 다음 수류탄)
// 이번 틱에 일어난 일 목록을 돌려준다.
export function stepGame(g, input) {
  const tick = g.tick;
  const events = [];

  // 서 있는 과녁도 벽처럼 몸을 막는다
  stepPlayer(g.player, input, g.boxes.concat(targetColliders(g.targets)));

  for (const id of stepTargets(g.targets, tick)) {
    events.push({ type: "targetUp", targetId: id });
  }

  const next = chooseWeapon(g.weapon.id, input);
  if (next !== g.weapon.id) {
    holsterWeapon(g.weapon);
    g.weapon = g.inventory[next];
    drawWeapon(g.weapon, tick);
    events.push({ type: "draw", weapon: next });
  }

  // 날아가는 수류탄과 연기: 이번 틱에 터질 것은 지난 틱까지 움직인 자리에서 터진다
  stepThrown(g, tick, events);

  const def = weaponDef(g.weapon.id);
  let attacked = false;
  const stance = posture(g.player);
  for (const ev of stepWeapon(g.weapon, input, tick, stance)) {
    if (ev.type === "throw") {
      attacked = true;
      events.push(throwGrenade(g, tick));
      continue;
    }
    if (ev.type !== "shot" && ev.type !== "swing") {
      events.push(ev);
      continue;
    }
    attacked = true;
    g.stats.shots += 1;
    const origin = eyePosition(g.player);
    // 쏘는 곳 = 마우스로 정한 시점 + 반동 어긋남. 이번 발의 반동은 쏜 뒤에 더해진다.
    const aim = aimAngles(g);
    let dir;
    let hit;
    if (ev.type === "shot") {
      dir = spreadDirection(aimDirection(aim.yaw, aim.pitch), aim.yaw, ev.spread, g);
      hit = traceShot(g, origin, dir);
    } else {
      ({ dir, hit } = traceSwing(g, origin, aim));
    }
    kick(g.recoil, def.recoil.pattern);
    events.push({ type: ev.type, weapon: g.weapon.id, posture: stance, spread: ev.spread, origin, aim, dir, hit });

    if (hit && hit.kind === "target") {
      const target = g.targets.find((t) => t.id === hit.targetId);
      const raw = rawDamage(def, hit.part, hit.dist);
      const { damage, absorbed, armor, killed } = damageTarget(target, hit.part, raw, def.armorPenetration, tick);
      g.stats.hits += 1;
      if (killed) g.stats.kills += 1;
      events.push({ type: "hit", targetId: target.id, part: hit.part, dist: hit.dist, raw, damage, absorbed, armor, killed, hp: target.hp });
    }
  }

  // 쏘다 멈추면 반동이 돌아온다: 이번 틱에 쏘지 않았고, 방아쇠를 놓았거나 쏠 수 있는데도 안 나갔으면.
  // 방아쇠를 누른 채 다음 발을 기다리는 동안(연사 중)에는 돌아오지 않는다.
  if (!attacked && (!input.fire || tick >= g.weapon.nextFireTick)) recover(g.recoil, def.recoil.recoverPerTick);

  g.tick += 1;
  return events;
}

// 실제로 보는 곳이자 쏘는 곳: 마우스로 정한 시점 + 반동 어긋남. 위아래는 고개를 드는 한계 안으로.
export function aimAngles(g) {
  const pitch = g.player.pitch + g.recoil.pitch;
  return { yaw: g.player.yaw + g.recoil.yaw, pitch: Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, pitch)) };
}

export function eyePosition(player) {
  return [player.x, player.y, player.z + eyeHeight(player)];
}

export function aimDirection(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.cos(yaw) * cp, Math.sin(pitch)];
}

// ------------------------------------------------------------ 수류탄

// 지금 든 수류탄을 던진다: 눈 앞 handOffset 에서, 조준(반동 포함)보다 throwUp 만큼 위로, 던지는 빠르기에 몸의 속도를 더해
function throwGrenade(g, tick) {
  const def = weaponDef(g.weapon.id);
  const aim = aimAngles(g);
  const look = aimDirection(aim.yaw, aim.pitch);
  const up = aimDirection(aim.yaw, Math.min(VIEW.pitchLimit, aim.pitch + GRENADE.throwUp));
  const eye = eyePosition(g.player);
  const pos = [0, 1, 2].map((i) => eye[i] + look[i] * GRENADE.handOffset);
  const p = g.player;
  const vel = [up[0] * def.throw.speed + p.vx, up[1] * def.throw.speed + p.vy, up[2] * def.throw.speed + Math.max(0, p.vz)];
  const gr = createGrenade(g.nextGrenadeId++, g.weapon.id, pos, vel, tick, def.throw.fuseTicks);
  g.grenades.push(gr);
  return { type: "throw", weapon: g.weapon.id, grenadeId: gr.id, at: pos, vel };
}

// 수류탄을 한 틱 움직이고, 터질 틱이 된 것은 터뜨리고, 끝난 연기는 걷는다
function stepThrown(g, tick, events) {
  for (const gr of [...g.grenades]) {
    if (tick >= gr.burstTick) {
      g.grenades.splice(g.grenades.indexOf(gr), 1);
      burst(g, gr, tick, events);
      continue;
    }
    for (const b of stepGrenade(gr, g.boxes)) events.push({ type: "bounce", grenadeId: gr.id, weapon: gr.type, at: [gr.x, gr.y, gr.z], ...b });
  }
  for (const sm of [...g.smokes]) {
    if (smokeState(sm, tick).radius > 0) continue;
    g.smokes.splice(g.smokes.indexOf(sm), 1);
    events.push({ type: "smokeEnd", smokeId: sm.id });
  }
}

// 터진다. 종류마다 효과가 다르다.
export function burst(g, gr, tick, events) {
  const def = weaponDef(gr.type);
  const at = [gr.x, gr.y, gr.z];
  events.push({ type: "burst", grenadeId: gr.id, weapon: gr.type, at });
  if (def.blast) {
    for (const { target, dist, raw } of blastHits(g.boxes, g.targets, at, def.blast)) {
      // 방탄복은 폭발을 몸통 피해로 막는다
      const { damage, absorbed, armor, killed } = damageTarget(target, "body", raw, def.armorPenetration, tick);
      g.stats.hits += 1;
      if (killed) g.stats.kills += 1;
      events.push({ type: "hit", weapon: gr.type, targetId: target.id, part: "blast", dist, raw, damage, absorbed, armor, killed, hp: target.hp });
    }
  }
  if (def.flash) {
    const aim = aimAngles(g);
    const strength = flashStrength(g.boxes, eyePosition(g.player), aimDirection(aim.yaw, aim.pitch), at, def.flash);
    const blind = { tick, strength, hold: def.flash.holdTicks * strength, fade: def.flash.fadeTicks * strength };
    // 이미 더 하얀 섬광을 맞고 있으면 그대로 둔다
    if (strength > 0 && strength >= flashWhite(g.blind, tick)) g.blind = blind;
    events.push({ type: "flash", grenadeId: gr.id, strength });
  }
  if (def.smoke) {
    // 연기 공은 땅 위에 앉은 구름이라 가운데를 반지름의 0.4 만큼 띄운다
    const cloud = [at[0], at[1], at[2] + def.smoke.radius * 0.4];
    g.smokes.push({ id: gr.id, at: cloud, tick, smoke: def.smoke });
    events.push({ type: "smoke", smokeId: gr.id, at: cloud });
  }
}

// 숫자키와 휠로 고른 무기 id. 고르지 않았으면 지금 무기 그대로.
// 숫자키: 그 칸의 첫 무기. 이미 그 칸의 무기를 들고 있으면 같은 칸의 다음 무기 (주무기 칸의 소총과 저격총).
// 휠: 수치표 차례(WEAPON_ORDER)로 앞뒤.
export function chooseWeapon(current, input) {
  if (input.cycleGrenade && weaponDef(current).kind === "grenade") {
    const grenades = WEAPON_ORDER.filter((id) => weaponDef(id).kind === "grenade");
    return grenades[(grenades.indexOf(current) + 1) % grenades.length];
  }
  if (input.slot) {
    const inSlot = WEAPON_ORDER.filter((id) => weaponDef(id).slot === input.slot);
    if (inSlot.length === 0) return current;
    const at = inSlot.indexOf(current);
    return at < 0 ? inSlot[0] : inSlot[(at + 1) % inSlot.length];
  }
  if (input.wheel) {
    const n = WEAPON_ORDER.length;
    return WEAPON_ORDER[(WEAPON_ORDER.indexOf(current) + Math.sign(input.wheel) + n) % n];
  }
  return current;
}

// 근접 무기 판정. 눈에서 range 안의 가운데 줄을 먼저 보고, 과녁에 안 닿으면 위아래 좌우로 cone 만큼 벌린 줄을 본다.
// 과녁에 처음 닿은 줄을 쓰고, 어느 줄도 과녁에 안 닿으면 가운데 줄의 결과(벽이나 없음)를 쓴다.
export function traceSwing(g, origin, { yaw, pitch } = g.player) {
  const { cone } = weaponDef(g.weapon.id);
  const tries = [
    [yaw, pitch],
    [yaw + cone, pitch],
    [yaw - cone, pitch],
    [yaw, pitch + cone],
    [yaw, pitch - cone],
  ].map(([y, p]) => {
    const dir = aimDirection(y, p);
    return { dir, hit: traceShot(g, origin, dir) };
  });
  return tries.find((t) => t.hit?.kind === "target") ?? tries[0];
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
