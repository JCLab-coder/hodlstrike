// 무기 수치표의 모양을 시험한다. 무기를 늘릴 때 칸을 빠뜨리지 않게 한다.
import { test } from "node:test";
import assert from "node:assert/strict";

import { TARGET } from "../src/config.js";
import { DEFAULT_WEAPON, WEAPONS, weaponDef } from "../src/weapons.js";
import { createWeapon } from "../../shared/sim/weapon.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isTicks = (v) => Number.isInteger(v) && v > 0;

test("무기마다 수치표의 칸을 모두 가진다", () => {
  assert.ok(Object.keys(WEAPONS).length >= 1);
  for (const [id, w] of Object.entries(WEAPONS)) {
    const at = (k) => `${id}.${k}`;
    assert.ok(typeof w.name === "string" && w.name.length > 0, at("name"));
    // 수류탄은 탄 피해가 없다 (폭발 피해는 blast)
    assert.ok(isNum(w.damage) && (w.kind === "grenade" ? w.damage === 0 : w.damage > 0), at("damage"));
    assert.deepEqual(Object.keys(w.partMultiplier).sort(), Object.keys(TARGET.parts).sort(), at("partMultiplier 는 과녁 부위마다 하나"));
    for (const m of Object.values(w.partMultiplier)) assert.ok(isNum(m) && m > 0, at("partMultiplier"));
    assert.ok(["gun", "melee", "grenade"].includes(w.kind), at("kind"));
    assert.ok([1, 2, 3, 4].includes(w.slot), at("slot"));
    assert.ok(isTicks(w.fireIntervalTicks), at("fireIntervalTicks"));
    assert.ok(isTicks(w.drawTicks), at("drawTicks"));
    assert.equal(typeof w.semiAuto, "boolean", at("semiAuto"));
    assert.ok(isNum(w.range) && (w.kind === "grenade" ? w.range === 0 : w.range > 0), at("range"));
    if (w.kind === "gun") {
      assert.ok(Number.isInteger(w.magSize) && w.magSize > 0, at("magSize"));
      assert.ok(isTicks(w.reloadTicks), at("reloadTicks"));
    } else if (w.kind === "grenade") {
      assert.equal(w.magSize, null, at("수류탄은 magSize 가 null"));
      assert.equal(w.slot, 4, at("수류탄은 4 칸"));
      assert.ok(isNum(w.throw.speed) && w.throw.speed > 0 && isTicks(w.throw.fuseTicks), at("throw"));
      const effects = ["blast", "flash", "smoke"].filter((k) => w[k]);
      assert.equal(effects.length, 1, at("효과는 blast, flash, smoke 가운데 하나"));
      if (w.blast) assert.ok(w.blast.damage > 0 && w.blast.radius > 0, at("blast"));
      if (w.flash) assert.ok(w.flash.radius > 0 && isTicks(w.flash.holdTicks) && isTicks(w.flash.fadeTicks), at("flash"));
      if (w.smoke) assert.ok(w.smoke.radius > 0 && isTicks(w.smoke.growTicks) && isTicks(w.smoke.durationTicks) && w.smoke.fadeTicks < w.smoke.durationTicks, at("smoke"));
    } else {
      assert.equal(w.magSize, null, at("근접 무기는 magSize 가 null"));
      assert.equal(w.reloadTicks, null, at("근접 무기는 reloadTicks 가 null"));
      assert.ok(isNum(w.cone) && w.cone >= 0, at("cone"));
      assert.ok(w.range <= 3, at("근접 무기 range 는 3m 이하"));
    }
    if (w.scope !== null) {
      assert.ok(Array.isArray(w.scope.levels) && w.scope.levels.length >= 1 && w.scope.levels.every((f, i) => isNum(f) && f > 0 && f < 75 && (i === 0 || f < w.scope.levels[i - 1])), at("scope.levels 는 점점 좁아지는 시야각"));
      assert.ok(isNum(w.scope.unscopedSpread) && w.scope.unscopedSpread > w.spread.max, at("scope.unscopedSpread 는 확대한 퍼짐보다 크다"));
    }
    const s = w.spread;
    assert.ok([s.base, s.perShot, s.max, s.recoverPerTick].every((v) => isNum(v) && v >= 0), at("spread"));
    assert.ok(s.base <= s.max, at("spread.base <= spread.max"));
    assert.deepEqual(Object.keys(s.posture).sort(), ["crouch", "jump", "run", "stand", "walk"], at("spread.posture 는 자세마다 하나"));
    for (const [k, v] of Object.entries(s.posture)) assert.ok(isNum(v.scale) && v.scale > 0 && isNum(v.add) && v.add >= 0, at(`spread.posture.${k}`));
    assert.ok(Array.isArray(w.recoil.pattern) && isNum(w.recoil.recoverPerTick), at("recoil"));
    for (const step of w.recoil.pattern) assert.ok(step.length === 2 && step.every(isNum), at("recoil.pattern"));
    assert.ok(w.recoil.recoverPerTick > 0, at("recoil.recoverPerTick 는 0 보다 크다 (다른 무기로 바꿔도 시점이 돌아오게)"));
    if (w.kind === "gun") assert.ok(w.recoil.pattern.length > 0, at("총은 반동 패턴이 있다"));
    assert.ok(isNum(w.falloff) && w.falloff > 0 && w.falloff <= 1, at("falloff 는 0 보다 크고 1 이하"));
    assert.ok(isNum(w.armorPenetration) && w.armorPenetration >= 0 && w.armorPenetration <= 1, at("armorPenetration 은 0 이상 1 이하"));
    assert.ok(isNum(w.moveSpeedMultiplier) && w.moveSpeedMultiplier > 0, at("moveSpeedMultiplier"));
  }
});

test("무기 이름은 서로 다르고, 숫자키 1, 2, 3 칸마다 무기가 있다", () => {
  const names = Object.values(WEAPONS).map((w) => w.name);
  assert.equal(new Set(names).size, names.length);
  for (const slot of [1, 2, 3, 4]) assert.ok(Object.values(WEAPONS).some((w) => w.slot === slot), `${slot} 칸`);
});

test("시작 무기는 표에 있고, 없는 무기를 찾으면 오류가 난다", () => {
  assert.equal(weaponDef(DEFAULT_WEAPON), WEAPONS[DEFAULT_WEAPON]);
  assert.throws(() => weaponDef("없는총"), /없는 무기/);
});

test("총 상태는 무기 id 만 들고 숫자는 표에서 읽는다", () => {
  const w = createWeapon();
  assert.equal(w.id, DEFAULT_WEAPON);
  assert.equal(w.ammo, WEAPONS[DEFAULT_WEAPON].magSize);
  assert.equal(w.spread, WEAPONS[DEFAULT_WEAPON].spread.base);
});
