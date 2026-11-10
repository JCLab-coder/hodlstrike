// 게임 한 판의 상태와 한 틱 진행. 맞았는지 판정과 체력은 모두 여기서 정하고, 화면은 결과만 받아 그린다.
// 화면, 소리, 입력 장치와 상관없는 순수한 계산이라 나중에 서버로 그대로 옮길 수 있다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위. yaw 0 은 북쪽, pitch 는 위가 양수.

import { GRENADE, HURT, PLAYER, SHOOTER, TARGET, VIEW, ticks } from "../config.js";
import { DEFAULT_WEAPON, PRIMARY_WEAPONS, WEAPON_ORDER, weaponDef } from "../weapons.js";
import { buildColliders, floorMaterialAt, groundMaterialAt, rayBoxes } from "./collision.js";
import { rawDamage } from "./damage.js";
import { blastHits, blastOn, createGrenade, flashStrength, flashWhite, smokeState, stepGrenade } from "./grenade.js";
import { createHealth, footstep, hurtPlayer, playerHitboxes, respawnDue, restoreHealth } from "./health.js";
import { shooterDamage, stepShooters, traceAtPlayer } from "./shooter.js";
import { createRecoil, kick, recover } from "./recoil.js";
import { bodyHeight, createPlayer, eyeHeight, posture, stepPlayer } from "./player.js";
import { pointAt, rayBox, rayFloor } from "./raycast.js";
import { createTargets, damageTarget, stepTargets, targetColliders, targetHitboxes } from "./targets.js";
import { createWeapon, drawWeapon, holsterWeapon, settlePosture, stepWeapon, wouldShoot } from "./weapon.js";
import { bodyColliders } from "./versus.js";
import * as dm from "./dmath.js";

// spawnId: 시작 자리를 고른다 (없으면 첫 자리). 달린 시간을 재는 검사(harness/maprun.mjs)가 팀마다 자리를 골라 쓴다
// boxes: 같은 평면도로 미리 만든 충돌 상자 (서버가 자리마다 새로 만들지 않고 나눠 쓴다. 판은 상자를 바꾸지 않는다). 없으면 만든다
export function createGame(plan, seed = 1, spawnId = null, boxes = buildColliders(plan)) {
  const spawn = spawnPoint(plan, spawnId);
  // 수치표의 무기를 모두 들고 시작한다 (라운드 시작 때 고르는 것은 나중에). 무기마다 남은 탄이 따로 있다.
  const inventory = Object.fromEntries(WEAPON_ORDER.map((id) => [id, createWeapon(id)]));
  return {
    tick: 0,
    boxes,
    player: createPlayer(spawn.at[0], spawn.at[1], ((spawn.yaw ?? 0) * Math.PI) / 180),
    spawn: { x: spawn.at[0], y: spawn.at[1], yaw: ((spawn.yaw ?? 0) * Math.PI) / 180 }, // 쓰러지면 여기서 다시 시작
    health: createHealth(), // 플레이어 체력, 방탄복, 쓰러짐 (sim/health.js)
    inventory,
    weapon: inventory[DEFAULT_WEAPON], // 지금 든 무기 (inventory 안의 하나)
    targets: createTargets(plan),
    bodies: [], // 이번 틱에 내 몸을 막는 다른 사람의 몸 [x, y, z, 높이] (기획서 3-7). 판 밖(서버의 방, 화면)이 틱마다 넣는다
    stats: { shots: 0, hits: 0, kills: 0 },
    recoil: createRecoil(), // 반동으로 시점이 어긋난 각도 (sim/recoil.js)
    grenades: [], // 날아가거나 바닥에 놓인 수류탄 (sim/grenade.js)
    smokes: [], // 피어오른 연기 { id, at, tick, smoke }
    blind: null, // 섬광을 맞은 것 { tick, strength, hold, fade }. 화면의 하얀 정도는 flashWhite(g.blind, tick)
    nextGrenadeId: 1,
    rng: seed >>> 0, // 퍼짐에 쓰는 난수 상태. 같은 seed 면 같은 결과가 나온다.
    shooterRng: (SHOOTER.seed + seed) >>> 0, // 되쏘는 과녁이 쓰는 난수 (플레이어 퍼짐과 따로)
    hurtRng: (0x5eed + seed) >>> 0, // 맞았을 때 시점이 좌우 어느 쪽으로 튈지 (퍼짐과 따로)
    slowUntilTick: 0, // 맞은 뒤 이 틱 전까지 걷는 빠르기가 HURT.slowScale 배
    frozenUntil: 0, // 이 틱 전까지 멈춤: 시점과 무기 고르기만 (폭탄전의 준비, 기획서 4-4)
    noRespawn: false, // 쓰러져도 다시 태어나지 않는다 (폭탄전 방, 다음 라운드에 서버가 새 판으로 시작한다)
  };
}

// 폭탄전 방의 라운드 규칙을 판에 넣는다 (기획서 4-4). 서버가 자리를 새 판으로 시작할 때와 클라이언트가 welcome 을 받을 때 같은 값으로 부른다.
// frozenUntil: 이 틱 전까지 멈춤, noRespawn: 다시 태어나지 않음, spectate: 쓰러진 채 시작 (판 중간에 들어와 구경),
// noTargets: 연습 과녁(서 있는 과녁, 되쏘는 과녁)을 뺀다 (폭탄전 방, 기획서 4-5),
// primary: 고른 주무기 하나만 들고 그것을 든 채 시작한다 (칸 1 의 다른 주무기는 가진 것에서 뺀다, 기획서 4-6)
export function setRoundRules(g, { frozenUntil = 0, noRespawn = false, spectate = false, noTargets = false, primary = null } = {}) {
  g.frozenUntil = frozenUntil;
  g.noRespawn = !!noRespawn;
  if (noTargets) g.targets = [];
  if (primary && PRIMARY_WEAPONS.includes(primary)) {
    for (const id of PRIMARY_WEAPONS) if (id !== primary) delete g.inventory[id];
    g.weapon = g.inventory[primary];
  }
  if (spectate) Object.assign(g.health, { dead: true, hp: 0, downTick: g.tick });
}

// 시작 자리: 평면도 spawns 의 id, 또는 'at:x,y,yaw' (평면도 좌표 m 와 도). 좌표 꼴은 하네스의 시험 자리 길(harness/testseat.mjs)이
// 켜진 서버만 받는다 (기획서 4-2: 지점 안 자리를 고른다). 없거나 읽지 못하면 첫 자리
export function spawnPoint(plan, spawnId) {
  const m = typeof spawnId === "string" ? spawnId.match(/^at:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/) : null;
  if (m) return { id: spawnId, at: [Number(m[1]), Number(m[2])], yaw: Number(m[3]) };
  return plan.spawns.find((s) => s.id === spawnId) ?? plan.spawns[0];
}

// input: { forward, back, left, right, walk, jump, crouch, fire, reload, aim, slot, wheel, cycleGrenade, yaw, pitch }
//   aim: 이번 틱에 오른쪽 버튼을 눌렀는지, slot: 이번 틱에 누른 숫자키(1, 2, 3, 4) 또는 없음, wheel: 휠 -1, 0, 1,
//   cycleGrenade: 이번 틱에 G 를 눌렀는지 (수류탄을 들고 있으면 다음 수류탄)
// 이번 틱에 일어난 일 목록을 돌려준다.
export function stepGame(g, input) {
  const tick = g.tick;
  // E(use)를 누르는 동안은 쏘지 못한다 (폭탄 설치와 해체, 기획서 4-2. 폭탄을 들었는지와 상관없이 sim 의 규칙이라 서버와 화면이 같다)
  if (input.use) input = { ...input, fire: false };
  const events = [];
  const h = g.health;

  // 쓰러졌으면 respawnTicks 뒤 시작 자리에서 다시 시작한다. 쓰러져 있는 동안은 움직이거나 쏘지 못하고 둘러보기만 한다.
  if (respawnDue(h, tick) && !g.noRespawn) {
    respawn(g);
    events.push({ type: "playerRespawn", at: [g.player.x, g.player.y] });
  }
  if (h.dead) input = { yaw: input.yaw, pitch: input.pitch };
  // 준비 동안 멈춤: 시점과 무기 고르기(숫자키, 휠, G)만 (기획서 4-4)
  else if (tick < g.frozenUntil) input = { yaw: input.yaw, pitch: input.pitch, slot: input.slot, wheel: input.wheel, cycleGrenade: input.cycleGrenade };

  // 서 있는 과녁과 가까이 있는 다른 사람의 몸도 벽처럼 몸을 막는다
  const p = g.player;
  const [x0, y0] = [p.x, p.y];
  // 든 무기의 무게(저격총은 확대한 채 더 느리다)와 맞은 뒤 잠깐 느려짐을 곱한다
  const held = weaponDef(g.weapon.id);
  const weight = g.weapon.scoped && held.scopedMoveSpeedMultiplier ? held.scopedMoveSpeedMultiplier : held.moveSpeedMultiplier;
  stepPlayer(p, { ...input, speedScale: weight * (tick < g.slowUntilTick ? HURT.slowScale : 1) }, g.boxes, [...targetColliders(g.targets), ...bodyColliders(g.bodies)]);
  // 발소리는 밟고 있는 재질을 싣는다 (바닥 구역, 또는 올라선 상자와 지붕)
  if (!h.dead && footstep(h, p, dm.hypot(p.x - x0, p.y - y0))) events.push({ type: "footstep", at: [p.x, p.y, p.z], material: groundMaterialAt(g.boxes, p.x, p.y, p.z, PLAYER.radius) });

  for (const id of stepTargets(g.targets, tick)) {
    events.push({ type: "targetUp", targetId: id });
  }

  const next = h.dead ? g.weapon.id : chooseWeapon(g.weapon.id, input, g.inventory);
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
  for (const ev of h.dead ? [] : stepWeapon(g.weapon, input, tick, stance)) {
    if (ev.type === "throw") {
      attacked = true;
      events.push(throwGrenade(g, tick));
      continue;
    }
    if (ev.type !== "shot" && ev.type !== "swing" && ev.type !== "stab") {
      events.push(ev);
      continue;
    }
    attacked = true;
    g.stats.shots += 1;
    const origin = eyePosition(g.player);
    // 쏘는 곳 = 마우스로 정한 시점 + 반동 어긋남. 이번 발의 반동은 쏜 뒤에 더해진다.
    // 확대한 채 움직이면 탄이 나가는 가운데 방향도 조준경과 같이 흔들린다 (지난 틱 끝에 정한 다음 발의 흔들림)
    const aim = ev.sway ? { yaw: aimAngles(g).yaw - ev.sway[0], pitch: aimAngles(g).pitch + ev.sway[1] } : aimAngles(g);
    let dir;
    let hit;
    if (ev.type === "shot") {
      dir = spreadDirection(aimDirection(aim.yaw, aim.pitch), aim.yaw, ev.spread, g);
      hit = traceShot(g, origin, dir);
    } else {
      ({ dir, hit } = traceSwing(g, origin, aim, ev.type === "stab" ? def.stab.range : def.range));
    }
    kick(g.recoil, def.recoil.pattern);
    events.push({ type: ev.type, weapon: g.weapon.id, posture: stance, spread: ev.spread, origin, aim, dir, hit });

    if (hit && hit.kind === "target") {
      const target = g.targets.find((t) => t.id === hit.targetId);
      const raw = rawDamage(ev.type === "stab" ? { ...def, damage: def.stab.damage } : def, hit.part, hit.dist);
      const { damage, absorbed, armor, killed } = damageTarget(target, hit.part, raw, def.armorPenetration, tick, { dir, point: hit.point });
      g.stats.hits += 1;
      if (killed) g.stats.kills += 1;
      events.push({ type: "hit", targetId: target.id, part: hit.part, dist: hit.dist, raw, damage, absorbed, armor, killed, hp: target.hp });
    }
  }

  // 들지 않은 무기(와 쓰러져 있는 동안 든 무기)의 자세 퍼짐도 몸을 따라간다. 바꿔 들어도 자세 퍼짐이 이어진다
  for (const w of Object.values(g.inventory)) if (w !== g.weapon || h.dead) settlePosture(w, stance, tick);

  // 되쏘는 과녁: 이번 틱에 쓰러지지 않은 과녁만 쏜다
  for (const shot of stepShooters(g, tick, () => randomOf(g, "shooterRng"))) {
    const hit = traceAtPlayer(g.boxes, playerHitboxes(g.player, h), shot.origin, shot.dir);
    events.push({ type: "enemyShot", targetId: shot.target.id, origin: shot.origin, dir: shot.dir, hit });
    if (hit?.kind === "player") damagePlayer(g, hit.part, shooterDamage(hit.part), SHOOTER.armorPenetration, shot.origin, tick, events);
  }

  // 쏘다 멈추면 반동이 돌아온다: 이번 틱에 쏘지 않았고, 방아쇠를 놓았거나 쏠 수 있는데도 안 나갔으면.
  // 방아쇠를 누른 채 다음 발을 기다리는 동안(연사 중)에는 돌아오지 않는다.
  if (!attacked && (!input.fire || tick >= g.weapon.nextFireTick)) recover(g.recoil, def.recoil.recoverPerTick);

  g.tick += 1;
  return events;
}

// 실제로 보는 곳이자 쏘는 곳: 마우스로 정한 시점 + 반동 어긋남. 위아래는 고개를 드는 한계 안으로.
// 다음 틱에 방아쇠를 새로 당기면 총알이 나가는지 (stepGame 을 돌리지 않고 읽기만 한다). 쓰러져 있거나, 같은 틱에 무기를
// 바꾸는 입력(숫자키, 휠)이 있으면 나가지 않는다고 본다 (그때는 틱에 나간 발의 소리를 그대로 낸다)
export function wouldShootNow(g, input) {
  if (g.health.dead || input.use || input.slotQueued != null || input.wheelQueued) return false;
  return wouldShoot(g.weapon, g.tick, !!input.reload);
}

export function aimAngles(g) {
  const pitch = g.player.pitch + g.recoil.pitch;
  return { yaw: g.player.yaw + g.recoil.yaw, pitch: Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, pitch)) };
}

export function eyePosition(player) {
  return [player.x, player.y, player.z + eyeHeight(player)];
}

export function aimDirection(yaw, pitch) {
  const cp = dm.cos(pitch);
  return [-dm.sin(yaw) * cp, dm.cos(yaw) * cp, dm.sin(pitch)];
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
      // 폭발이 민 방향: 터진 자리에서 과녁 쪽 (수평)
      const away = [target.x - at[0], target.y - at[1]];
      const len = dm.hypot(away[0], away[1]) || 1;
      const from = { dir: [away[0] / len, away[1] / len, 0], point: [target.x, target.y, TARGET.parts.body.z[0]] };
      const { damage, absorbed, armor, killed } = damageTarget(target, "body", raw, def.armorPenetration, tick, from);
      g.stats.hits += 1;
      if (killed) g.stats.kills += 1;
      events.push({ type: "hit", weapon: gr.type, targetId: target.id, part: "blast", dist, raw, damage, absorbed, armor, killed, hp: target.hp });
    }
    // 내 수류탄에 나도 다친다
    const mine = g.health.dead ? null : blastOn(g.boxes, bodyPoints(g.player), at, def.blast);
    if (mine) damagePlayer(g, "body", mine.raw, def.armorPenetration, at, tick, events, mine.dist);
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
// inventory: 가진 무기 (없으면 모두). 가지지 않은 무기로는 넘어가지 않는다 (폭탄전 방의 주무기 하나, 기획서 4-6)
export function chooseWeapon(current, input, inventory = null) {
  const order = inventory ? WEAPON_ORDER.filter((id) => inventory[id]) : WEAPON_ORDER;
  if (input.cycleGrenade && weaponDef(current).kind === "grenade") {
    const grenades = order.filter((id) => weaponDef(id).kind === "grenade");
    return grenades[(grenades.indexOf(current) + 1) % grenades.length];
  }
  if (input.slot) {
    const inSlot = order.filter((id) => weaponDef(id).slot === input.slot);
    if (inSlot.length === 0) return current;
    const at = inSlot.indexOf(current);
    return at < 0 ? inSlot[0] : inSlot[(at + 1) % inSlot.length];
  }
  if (input.wheel) {
    const n = order.length;
    return order[(order.indexOf(current) + Math.sign(input.wheel) + n) % n];
  }
  return current;
}

// 근접 무기 판정. 눈에서 range 안의 가운데 줄을 먼저 보고, 과녁에 안 닿으면 위아래 좌우로 cone 만큼 벌린 줄을 본다.
// 과녁에 처음 닿은 줄을 쓰고, 어느 줄도 과녁에 안 닿으면 가운데 줄의 결과(벽이나 없음)를 쓴다.
// range: 닿는 거리 (휘두르기는 수치표 range, 찌르기는 stab.range)
export function traceSwing(g, origin, { yaw, pitch } = g.player, range = weaponDef(g.weapon.id).range) {
  const { cone } = weaponDef(g.weapon.id);
  const tries = [
    [yaw, pitch],
    [yaw + cone, pitch],
    [yaw - cone, pitch],
    [yaw, pitch + cone],
    [yaw, pitch - cone],
  ].map(([y, p]) => {
    const dir = aimDirection(y, p);
    return { dir, hit: traceShot(g, origin, dir, range) };
  });
  return tries.find((t) => t.hit?.kind === "target") ?? tries[0];
}

// 반직선이 처음 닿는 것: 과녁, 벽이나 상자, 바닥 가운데 가장 가까운 것. 아무것도 없으면 null.
export function traceShot(g, origin, dir, range = weaponDef(g.weapon.id).range) {
  let best = null;
  const consider = (hit, info) => {
    if (hit && (!best || hit.dist < best.dist)) best = { ...info, dist: hit.dist, normal: hit.normal };
  };
  for (const box of rayBoxes(g.boxes, origin, dir, range)) consider(rayBox(origin, dir, box, range), { kind: "world", material: box.material });
  consider(rayFloor(origin, dir, range), { kind: "world", floor: true });
  for (const t of g.targets) {
    for (const { part, box } of targetHitboxes(t)) {
      consider(rayBox(origin, dir, box, range), { kind: "target", targetId: t.id, part });
    }
  }
  if (best) {
    best.point = pointAt(origin, dir, best.dist);
    // 바닥 재질은 구역마다 다르다 (평면도의 floors). 맞은 자리를 알고 나서 고른다
    if (best.floor) best.material = floorMaterialAt(g.boxes, best.point[0], best.point[1]);
  }
  return best;
}

// 조준 방향을 퍼짐 각도 안에서 무작위로 흔든다
function spreadDirection(dir, yaw, spread, g) {
  const a = random(g) * Math.PI * 2;
  const r = spread * Math.sqrt(random(g));
  const right = [dm.cos(yaw), dm.sin(yaw), 0];
  const up = cross(right, dir);
  const out = [0, 1, 2].map((i) => dir[i] + dm.tan(r) * (dm.cos(a) * right[i] + dm.sin(a) * up[i]));
  const len = dm.hypot(...out);
  return out.map((v) => v / len);
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// 다른 사람이 준 피해 (기획서 3-7): 서버의 방이 판정하고, 맞은 사람의 판에 그 틱을 돈 뒤 넣는다. 맞은 사람의 화면도 서버가 알려 준
// 같은 자리(snap 의 hurts)에서 확인된 판에 같은 것을 넣는다 (shared/net/predict.js). 혼자 하는 판에서 맞는 것과 같은 길이다.
// 일어난 일(playerHit, 쓰러지면 playerDown)을 돌려준다. 이미 쓰러졌으면 빈 목록.
// 다른 사람의 섬광에 눈이 먼다 (기획서 4-3): 혼자 하는 판의 burst 와 같은 셈. 세기는 서버가 그 사람의 눈과 시선으로 셈해 넣는다
export function blindByOther(g, strength, tick = g.tick) {
  const def = weaponDef("flash").flash;
  const blind = { tick, strength, hold: def.holdTicks * strength, fade: def.fadeTicks * strength };
  if (strength > 0 && strength >= flashWhite(g.blind, tick)) g.blind = blind;
}

export function hurtByOther(g, part, raw, penetration, from, tick = g.tick) {
  const events = [];
  damagePlayer(g, part, raw, penetration, from, tick, events);
  return events;
}

// 플레이어가 다친다. 쓰러지면 playerDown 도 낸다.
function damagePlayer(g, part, raw, penetration, from, tick, events, dist) {
  const ev = hurtPlayer(g.health, part, raw, penetration, from, tick);
  if (!ev) return;
  flinchPlayer(g, ev.damage, tick);
  events.push(dist === undefined ? ev : { ...ev, dist });
  if (ev.killed) events.push({ type: "playerDown" });
}

// 맞으면 시점이 위로(좌우로는 그 반만큼) 튀고 반동처럼 돌아오며, 잠깐 느려진다 (HURT)
export function flinchPlayer(g, damage, tick) {
  const flinch = (Math.min(HURT.flinchMaxDeg, (damage / 10) * HURT.flinchPer10Deg) * Math.PI) / 180;
  g.recoil.pitch += flinch;
  g.recoil.yaw += flinch * HURT.flinchYawShare * (randomOf(g, "hurtRng") < 0.5 ? -1 : 1);
  g.slowUntilTick = tick + ticks(HURT.slowSeconds);
}

// 플레이어 몸의 다리, 몸통, 머리 가운데 (폭발이 보이는지 볼 점). 과녁과 같은 비율을 지금 몸 높이에 맞춘다.
export function bodyPoints(p) {
  const top = Math.max(...Object.values(TARGET.parts).map((q) => q.z[1]));
  const k = bodyHeight(p) / top;
  return ["legs", "body", "head"].map((part) => {
    const z = TARGET.parts[part].z;
    return [p.x, p.y, p.z + ((z[0] + z[1]) / 2) * k];
  });
}

// 시작 자리에서 다시 시작: 체력, 방탄복을 채우고, 반동과 섬광을 걷는다. 무기와 남은 탄은 그대로 둔다.
function respawn(g) {
  const p = g.player;
  Object.assign(p, { x: g.spawn.x, y: g.spawn.y, z: 0, vx: 0, vy: 0, vz: 0, yaw: g.spawn.yaw, pitch: 0, grounded: true, crouch: 0 });
  restoreHealth(g.health);
  Object.assign(g.recoil, { yaw: 0, pitch: 0, shots: 0 });
  g.blind = null;
}

function random(g) {
  return randomOf(g, "rng");
}

// mulberry32. 0 이상 1 미만. g[key] 를 상태로 쓴다.
function randomOf(g, key) {
  g[key] = (g[key] + 0x6d2b79f5) >>> 0;
  let t = g[key];
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
