// 바닥 재질 (기획서 2-2-6): 발소리와 맞은 흔적이 밟거나 맞은 곳의 재질을 쓰는지. 실행: npm test
// 평면도의 floors 구역이 재질을 정하고, 구역 밖은 materials.default.floor 다. 올라선 상자와 지붕은 그 상자의 재질이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { IMPACT, TICK_RATE } from "../src/config.js";
import { buildColliders, floorMaterialAt, groundMaterialAt } from "../../shared/sim/collision.js";
import { createGame, stepGame, traceShot } from "../../shared/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/byeotgol.json", import.meta.url), "utf8"));
const boxes = buildColliders(plan);
const input = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, yaw: 0, pitch: 0 };

test("바닥 재질은 평면도의 floors 구역에서 나온다 (구역 밖은 다진 흙)", () => {
  assert.equal(floorMaterialAt(boxes, 42, 8), "dirt", "공격 시작 (구역 밖)");
  assert.equal(floorMaterialAt(boxes, 16, 54), "tile", "장터 (닳은 타일)");
  assert.equal(floorMaterialAt(boxes, 44, 43), "tile", "가운데 마당 (닳은 타일)");
  assert.equal(floorMaterialAt(boxes, 78, 66), "stone", "우물터 (돌)");
  assert.equal(floorMaterialAt(boxes, 84, 54), "metal", "우물터 남문 앞 철판");
  assert.equal(floorMaterialAt(boxes, 16, 27), "stone", "시장 골목 바닥돌");
});

test("발소리 일에 밟은 재질이 실린다 (바닥 구역, 올라선 상자)", () => {
  // 자리마다 북쪽으로 2초 달리며 발소리의 재질을 모은다
  const run = (x, y) => {
    const g = createGame(plan, 1);
    g.player.x = x;
    g.player.y = y;
    const steps = [];
    for (let i = 0; i < TICK_RATE * 2; i++) {
      for (const ev of stepGame(g, { ...input, forward: true })) if (ev.type === "footstep") steps.push(ev.material);
    }
    return steps;
  };
  const tile = run(7, 46); // 장터 서쪽 길 (닳은 타일, 6 ~ 30 x 44 ~ 62 안)
  assert.ok(tile.length >= 3, `장터 발소리 ${tile.length}`);
  assert.ok(tile.every((m) => m === "tile"), `장터 발소리 ${[...new Set(tile)]}`);
  const dirt = run(74, 10); // 동쪽 큰길 (다진 흙, 바닥 구역 밖)
  assert.ok(dirt.length >= 3 && dirt.every((m) => m === "dirt"), `동쪽 큰길 발소리 ${[...new Set(dirt)]} (${dirt.length})`);

  // 나무 상자 위에 서면 나무
  const crate = plan.crates.find((c) => !c.material && !c.z);
  assert.equal(groundMaterialAt(boxes, crate.at[0], crate.at[1], crate.size, 0.4), "wood", `상자 ${crate.id}`);
  // 상자에서 내려오면 다시 바닥 재질
  assert.equal(groundMaterialAt(boxes, crate.at[0], crate.at[1], 0, 0.4), floorMaterialAt(boxes, crate.at[0], crate.at[1]));
});

test("바닥을 쏘면 그 자리의 바닥 재질이 맞은 일에 실린다", () => {
  const g = createGame(plan, 1);
  const shoot = (x, y) => {
    g.player.x = x;
    g.player.y = y;
    return traceShot(g, [x, y, 1.6], [0, 0, -1], 5);
  };
  assert.equal(shoot(42, 8).material, "dirt");
  assert.equal(shoot(16, 58).material, "tile"); // 장터 한가운데. (16, 54) 는 가게 겉벽 위라 담에 맞는다 (실내를 넣은 뒤)
  assert.equal(shoot(78, 66).material, "stone");
  assert.equal(shoot(84, 54).material, "metal");
});

test("평면도가 쓰는 재질마다 맞은 흔적(구멍 크기와 튀는 것)이 있다", () => {
  for (const kind of Object.keys(plan.materials.kinds)) {
    assert.ok(IMPACT.holes.size[kind], `${kind} 구멍 크기`);
    assert.ok(IMPACT[kind]?.dust || IMPACT[kind]?.chips || IMPACT[kind]?.sparks, `${kind} 튀는 것`);
  }
});
