// 무기 무게: 든 무기에 따라 달리는 빠르기 (docs/기획서.md '2-1 더함. 무기 무게와 칼 찌르기')
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { MOVE, TICK_RATE } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { createGame, stepGame } from "../../shared/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const EAST = { yaw: (270 * Math.PI) / 180, pitch: 0 };

function speedWith(slot, scope = false) {
  const g = createGame(plan, 1);
  const step = (input = {}) => stepGame(g, { ...EAST, ...input });
  Object.assign(g.player, { x: 1, y: 2.5 });
  if (slot) step({ slot });
  for (let i = 0; i < 70; i++) step();
  if (scope) step({ aim: true });
  for (let i = 0; i < 30; i++) step({ forward: true });
  const x0 = g.player.x;
  for (let i = 0; i < 30; i++) step({ forward: true });
  return { id: g.weapon.id, scoped: g.weapon.scoped, speed: ((g.player.x - x0) * TICK_RATE) / 30 };
}

test("든 무기마다 달리는 빠르기: 칼 1.0, 권총 1.0, 소총 0.92, 저격총 0.84, 저격총 확대 0.6 배", () => {
  const cases = [[3, false, "knife", 1], [2, false, "pistol", 1], [0, false, "rifle", 0.92], [1, false, "sniper", 0.84], [1, true, "sniper", 0.6]];
  for (const [slot, scope, id, k] of cases) {
    const r = speedWith(slot, scope);
    assert.equal(r.id, id);
    assert.equal(r.scoped, scope);
    assert.ok(Math.abs(r.speed - MOVE.runSpeed * k) < 1e-6, `${id}${scope ? " 확대" : ""}: ${r.speed} / ${MOVE.runSpeed * k}`);
  }
  assert.equal(WEAPONS.sniper.scopedMoveSpeedMultiplier, 0.6);
});
