// 피해 계산(거리 감소, 부위 배율, 방탄복, 헬멧)을 손으로 셈한 숫자와 대 본다.
// 무기 수치표가 바뀌어도 깨지지 않게, 계산 시험은 숫자를 정해 둔 가짜 무기로 한다. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { TARGET } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { armorBlock, falloffMultiplier, rawDamage } from "../src/sim/damage.js";
import { createTargets, damageTarget, stepTargets } from "../src/sim/targets.js";
import { createGame, stepGame, eyePosition } from "../src/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ""} ${a} != ${b}`);

// 계산 시험용 가짜 무기
const W = { damage: 40, partMultiplier: { head: 4, body: 1, arms: 0.5, legs: 0.75 }, falloff: 0.9, armorPenetration: 0.6 };
const VEST = { vest: true, helmet: false, armor: 100 };
const HELMET = { vest: false, helmet: true, armor: 0 };
const NONE = { vest: false, helmet: false, armor: 0 };

test("거리 감소: 10m 마다 감소율만큼 남는다", () => {
  near(falloffMultiplier(0.9, 0), 1);
  near(falloffMultiplier(0.9, 10), 0.9);
  near(falloffMultiplier(0.9, 20), 0.81);
  near(falloffMultiplier(0.9, 5), Math.sqrt(0.9)); // 0.9486…
  near(falloffMultiplier(1, 150), 1, "감소율 1 이면 줄지 않는다");
});

test("방어구 전 피해 = 몸통 피해 × 부위 배율 × 거리 감소", () => {
  near(rawDamage(W, "body", 0), 40);
  near(rawDamage(W, "body", 10), 36);
  near(rawDamage(W, "head", 20), 129.6); // 40 × 4 × 0.81
  near(rawDamage(W, "arms", 10), 18); // 40 × 0.5 × 0.9
  near(rawDamage(W, "legs", 0), 30);
});

test("방탄복은 몸통과 팔에서 (1 - 관통력) 만큼 막고, 막은 만큼 내구도가 닳는다", () => {
  // 36 × (1 - 0.6) = 14.4 를 막는다
  const body = armorBlock(36, "body", VEST, 0.6);
  near(body.health, 21.6);
  near(body.absorbed, 14.4);
  near(body.armorCost, 14.4);
  const arms = armorBlock(18, "arms", VEST, 0.6);
  near(arms.health, 10.8);
  near(arms.armorCost, 7.2);
});

test("방탄복은 머리와 다리를 막지 않는다", () => {
  assert.deepEqual(armorBlock(160, "head", VEST, 0.6), { health: 160, absorbed: 0, armorCost: 0 });
  assert.deepEqual(armorBlock(30, "legs", VEST, 0.6), { health: 30, absorbed: 0, armorCost: 0 });
});

test("헬멧은 머리에서 (1 - 관통력) 만큼 막고 닳지 않는다. 몸통은 막지 않는다", () => {
  const head = armorBlock(160, "head", HELMET, 0.6);
  near(head.health, 96);
  near(head.absorbed, 64);
  assert.equal(head.armorCost, 0);
  assert.deepEqual(armorBlock(36, "body", HELMET, 0.6), { health: 36, absorbed: 0, armorCost: 0 });
});

test("방어구가 없으면 그대로 다 들어간다", () => {
  for (const part of ["head", "body", "arms", "legs"]) {
    assert.deepEqual(armorBlock(50, part, NONE, 0.6), { health: 50, absorbed: 0, armorCost: 0 });
  }
});

test("내구도가 모자라면 남은 내구도만큼만 막는다", () => {
  const r = armorBlock(36, "body", { ...VEST, armor: 5 }, 0.6);
  near(r.health, 31);
  near(r.absorbed, 5);
  near(r.armorCost, 5);
  assert.deepEqual(armorBlock(36, "body", { ...VEST, armor: 0 }, 0.6), { health: 36, absorbed: 0, armorCost: 0 });
});

test("관통력 1 이면 다 뚫고, 0 이면 내구도가 남는 한 다 막는다", () => {
  near(armorBlock(36, "body", VEST, 1).health, 36);
  near(armorBlock(36, "body", VEST, 0).health, 0);
  near(armorBlock(160, "head", HELMET, 1).health, 160);
});

test("방탄복 과녁에 연달아 맞히면 체력과 내구도가 손으로 센 대로 준다", () => {
  const [t] = createTargets({ targets: [{ id: "t", at: [0, 0], vest: true }] });
  t.armor = 20;
  // 한 발 30, 관통력 0.5: 막을 몫은 15
  const steps = [
    [85, 5, false], // 15 막고 15 들어감
    [60, 0, false], // 내구도 5 만 막고 25 들어감
    [30, 0, false], // 내구도가 없어 30 다 들어감
    [0, 0, true],
  ];
  for (const [hp, armor, killed] of steps) {
    const r = damageTarget(t, "body", 30, 0.5, 0);
    near(t.hp, hp);
    near(t.armor, armor);
    assert.equal(r.killed, killed);
  }
});

test("쓰러졌다 일어나면 방탄복 내구도가 다시 찬다", () => {
  const [t] = createTargets({ targets: [{ id: "t", at: [0, 0], vest: true }] });
  damageTarget(t, "body", 300, 0.5, 0);
  assert.equal(t.up, false);
  assert.ok(t.armor < TARGET.armor.vestDurability);
  stepTargets([t], TARGET.respawnTicks);
  assert.equal(t.up, true);
  assert.equal(t.armor, TARGET.armor.vestDurability);
});

test("평면도의 vest, helmet 대로 과녁이 방어구를 입는다", () => {
  const ts = Object.fromEntries(createTargets(plan).map((t) => [t.id, t]));
  for (const p of plan.targets) {
    assert.equal(ts[p.id].vest, p.vest === true, `${p.id} vest`);
    assert.equal(ts[p.id].helmet, p.helmet === true, `${p.id} helmet`);
    assert.equal(ts[p.id].armor, p.vest ? TARGET.armor.vestDurability : 0, `${p.id} armor`);
  }
  assert.ok(plan.targets.some((p) => p.vest) && plan.targets.some((p) => p.helmet), "방어구를 입은 과녁이 하나 이상 있다");
});

// ------------------------------------------------------------ 게임 안에서 (무기 수치표의 소총으로)

const RIFLE = WEAPONS.rifle;

// (x, y) 에 서서 target_03(서쪽을 봄)의 한 부위를 한 발 쏜다
function shootT03(x, z, gear, seed = 1) {
  const g = createGame(plan, seed);
  Object.assign(g.player, { x, y: 9.0 });
  Object.assign(g.targets.find((t) => t.id === "target_03"), gear);
  const [ex, ey, ez] = eyePosition(g.player);
  const aim = { yaw: Math.atan2(-(17.5 - ex), 9.0 - ey), pitch: Math.atan2(z - ez, Math.hypot(17.5 - ex, 9.0 - ey)) };
  for (const e of stepGame(g, { ...aim, fire: true })) if (e.type === "hit") return e;
  return null;
}

test("게임에서도 방탄복 몸통 피해 = 소총 피해 × 관통력, 내구도는 막은 만큼 준다", () => {
  const bare = shootT03(15.5, 1.2, { vest: false, armor: 0 });
  const vest = shootT03(15.5, 1.2, { vest: true, armor: 100 });
  assert.equal(bare.part, "body");
  assert.equal(vest.part, "body");
  near(bare.damage, rawDamage(RIFLE, "body", bare.dist));
  near(vest.raw, rawDamage(RIFLE, "body", vest.dist));
  near(vest.damage, vest.raw * RIFLE.armorPenetration);
  near(vest.absorbed, vest.raw * (1 - RIFLE.armorPenetration));
  near(vest.armor, 100 - vest.absorbed);
});

test("게임에서도 헬멧 머리 피해 = 소총 피해 × 관통력", () => {
  const z = 1.64;
  const bare = shootT03(15.5, z, { helmet: false });
  const helm = shootT03(15.5, z, { helmet: true });
  assert.equal(helm.part, "head");
  near(helm.damage, rawDamage(RIFLE, "head", helm.dist) * RIFLE.armorPenetration);
  assert.ok(helm.damage < bare.damage);
  assert.equal(helm.armor, 0, "헬멧만 쓴 과녁은 내구도가 없다");
});

test("멀리서 쏘면 거리 감소율대로 덜 아프다", () => {
  const close = shootT03(15.5, 1.2, {});
  const far = shootT03(11.0, 1.2, {}); // 샛골목 문 밖에서
  assert.equal(far.part, "body");
  assert.ok(far.dist > close.dist + 4, `${close.dist} → ${far.dist}`);
  near(far.damage / close.damage, RIFLE.falloff ** ((far.dist - close.dist) / 10));
  assert.ok(far.damage < close.damage);
});
