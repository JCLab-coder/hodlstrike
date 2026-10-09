// 무기 수치표의 모양을 시험한다. 무기를 늘릴 때 칸을 빠뜨리지 않게 한다.
import { test } from "node:test";
import assert from "node:assert/strict";

import { TARGET } from "../src/config.js";
import { DEFAULT_WEAPON, WEAPONS, weaponDef } from "../src/weapons.js";
import { createWeapon } from "../src/sim/weapon.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isTicks = (v) => Number.isInteger(v) && v > 0;

test("무기마다 수치표의 칸을 모두 가진다", () => {
  assert.ok(Object.keys(WEAPONS).length >= 1);
  for (const [id, w] of Object.entries(WEAPONS)) {
    const at = (k) => `${id}.${k}`;
    assert.ok(typeof w.name === "string" && w.name.length > 0, at("name"));
    assert.ok(isNum(w.damage) && w.damage > 0, at("damage"));
    assert.deepEqual(Object.keys(w.partMultiplier).sort(), Object.keys(TARGET.parts).sort(), at("partMultiplier 는 과녁 부위마다 하나"));
    for (const m of Object.values(w.partMultiplier)) assert.ok(isNum(m) && m > 0, at("partMultiplier"));
    assert.ok(isTicks(w.fireIntervalTicks), at("fireIntervalTicks"));
    assert.ok(Number.isInteger(w.magSize) && w.magSize > 0, at("magSize"));
    assert.ok(isTicks(w.reloadTicks), at("reloadTicks"));
    assert.ok(isNum(w.range) && w.range > 0, at("range"));
    const s = w.spread;
    assert.ok([s.base, s.perShot, s.max, s.recoverPerTick].every((v) => isNum(v) && v >= 0), at("spread"));
    assert.ok(s.base <= s.max, at("spread.base <= spread.max"));
    assert.ok(Array.isArray(w.recoil.pattern) && isNum(w.recoil.recoverPerTick), at("recoil"));
    for (const step of w.recoil.pattern) assert.ok(step.length === 2 && step.every(isNum), at("recoil.pattern"));
    assert.ok(isNum(w.falloff) && w.falloff > 0 && w.falloff <= 1, at("falloff 는 0 보다 크고 1 이하"));
    assert.ok(isNum(w.armorPenetration) && w.armorPenetration >= 0 && w.armorPenetration <= 1, at("armorPenetration 은 0 이상 1 이하"));
    assert.ok(isNum(w.moveSpeedMultiplier) && w.moveSpeedMultiplier > 0, at("moveSpeedMultiplier"));
  }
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
