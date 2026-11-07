// 1인칭 손 동작 섞기 (client/src/view/viewmodel.js 의 pose): 화면은 틱 사이 아무 때나 그려진다. 그때도 손 동작 무게의 합이 1 이고,
// 무기가 뼈대의 쉬는 자세로 끌려가지 않는지 본다.
// 2026-10-11: 연사 중 앞 동작과 지금 동작이 둘 다 '쏘기' 이면 틀(AnimationAction) 하나에 무게를 두 번 써서 합이 1 보다 작아지고,
// 모자란 몫을 쉬는 자세가 채워 총이 카메라 앞으로 튀어나왔다. 하네스는 늘 정수 틱 경계에서 한 장을 봐서 그 사이에 '손에 든 자세'
// 가 끼었고(fire -> hold -> fire), 그래서 못 잡았다. 이 시험은 정수 틱이 아닌 때에 그린다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";

import { createGame, stepGame } from "../../shared/sim/game.js";
import { WEAPONS } from "../src/weapons.js";
import { createViewmodelState, createViewmodels, noteViewmodelEvent } from "../src/view/viewmodel.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const REST_Z = 5; // 무기 뼈의 쉬는 자세: 카메라 뒤 5m (무게가 새면 그쪽으로 끌려간다)
const HELD = [0.2, -0.2, -0.5]; // 손에 든 자세의 무기 자리

// 합성 손 파일: 무기 뼈 하나와 무기마다 손에 든 자세, 쏘기, 꺼내기, 장전 동작
function syntheticArms(ids) {
  const scene = new THREE.Group();
  const bone = new THREE.Bone();
  bone.name = "w_root";
  bone.position.set(0, 0, REST_Z);
  scene.add(bone);
  const at = (times, points) => new THREE.VectorKeyframeTrack("w_root.position", times, points.flat());
  const kick = [HELD[0], HELD[1] + 0.02, HELD[2] + 0.08];
  const low = [HELD[0], HELD[1] - 0.4, HELD[2]];
  const animations = ids.flatMap((id) => [
    new THREE.AnimationClip(`hold_${id}`, 1, [at([0, 1], [HELD, HELD])]),
    new THREE.AnimationClip(`fire_${id}`, 0.1, [at([0, 0.03, 0.1], [HELD, kick, HELD])]),
    new THREE.AnimationClip(`swing_${id}`, 0.5, [at([0, 0.2, 0.5], [HELD, kick, HELD])]),
    new THREE.AnimationClip(`draw_${id}`, 0.6, [at([0, 0.6], [low, HELD])]),
    new THREE.AnimationClip(`reload_${id}`, 2, [at([0, 1, 2], [HELD, low, HELD])]),
    new THREE.AnimationClip(`reloadEmpty_${id}`, 2, [at([0, 1, 2], [HELD, low, HELD])]),
  ]);
  return { scene, animations };
}

function run(weaponId, inputAt, ticks, alphas) {
  const ids = Object.keys(WEAPONS);
  const views = createViewmodels(new THREE.Scene(), syntheticArms(ids), Object.fromEntries(ids.map((id) => [id, { scene: new THREE.Group() }])), Object.fromEntries(ids.map((id) => [id, "none"])));
  const g = createGame(plan, 1);
  const vm = createViewmodelState();
  const seen = [];
  for (let i = 0; i < ticks; i++) {
    const tick = g.tick;
    for (const ev of stepGame(g, { yaw: 0, pitch: 0, ...inputAt(i, g) })) noteViewmodelEvent(vm, ev, tick, g.weapon.id);
    if (g.weapon.id !== weaponId) continue;
    // 틱 사이 아무 때나 그린다 (실제 화면처럼 정수 틱에 딱 맞지 않게)
    for (const alpha of alphas) {
      const a = views.update(vm, g.weapon, g.tick - 1 + alpha);
      const v = views.views[g.weapon.id];
      const sum = [...Object.values(v.actions), ...Object.values(v.prevActions ?? {})].reduce((s, act) => s + act.getEffectiveWeight(), 0);
      seen.push({ tick: g.tick - 1 + alpha, name: a.cur.name, prev: a.prev?.name ?? null, sum, z: v.item.matrix.elements[14] });
    }
  }
  return seen;
}

const check = (seen, label) => {
  assert.ok(seen.length > 0, `${label}: 그린 장이 없다`);
  for (const s of seen) {
    assert.ok(Math.abs(s.sum - 1) < 1e-6, `${label}: 틱 ${s.tick.toFixed(2)} ${s.name}${s.prev ? ` <- ${s.prev}` : ""} 무게 합 ${s.sum.toFixed(3)}`);
    assert.ok(s.z < -0.3, `${label}: 틱 ${s.tick.toFixed(2)} ${s.name}${s.prev ? ` <- ${s.prev}` : ""} 무기가 쉬는 자세로 끌려갔다 (z ${s.z.toFixed(3)})`);
  }
};

test("소총 연사: 틱 사이에 그려도 무게 합이 1 이고 무기가 쉬는 자세로 끌려가지 않는다 (쏘기 <- 쏘기 섞기)", () => {
  const seen = run("rifle", (i) => ({ fire: i >= 60 && i < 260 }), 300, [0.13, 0.41, 0.77]);
  assert.ok(seen.some((s) => s.name === "fire" && s.prev === "fire"), "연사에서 쏘기와 쏘기를 섞는 장이 있어야 시험이 뜻이 있다");
  check(seen, "소총 연사");
});

test("칼을 누른 채 휘두르기: 휘두르기 <- 휘두르기 섞기도 무게 합이 1 이다", () => {
  const seen = run("knife", (i) => ({ slot: i === 1 ? 3 : undefined, fire: i >= 80 && i < 240 }), 280, [0.21, 0.66]);
  assert.ok(seen.some((s) => s.name === "swing" && s.prev === "swing"), "휘두르기와 휘두르기를 섞는 장이 있어야 한다");
  check(seen, "칼");
});
