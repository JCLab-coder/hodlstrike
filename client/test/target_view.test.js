// 과녁 그림(view/targets.js)이 판정 상자와 같은 크기와 자리인지 대 본다.
// three.js 의 상자는 화면 없이도 만들 수 있으니 node 에서 그림을 만들어 잰다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";

import { createTargets, targetHitboxes } from "../src/sim/targets.js";
import { createTargetViews } from "../src/view/targets.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));

// 평면도 좌표의 축 정렬 상자 { min: [x, y, z], max: [x, y, z] }
function grow(acc, [x, y, z]) {
  acc.min = acc.min.map((v, i) => Math.min(v, [x, y, z][i]));
  acc.max = acc.max.map((v, i) => Math.max(v, [x, y, z][i]));
  return acc;
}
const empty = () => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });

// 판정 상자(돌아간 상자)의 여덟 꼭짓점을 감싸는 축 정렬 상자
function hitboxBounds(box, acc = empty()) {
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  for (const lx of [-box.hx, box.hx]) for (const ly of [-box.hy, box.hy]) for (const z of [box.zMin, box.zMax]) {
    grow(acc, [box.cx + c * lx - s * ly, box.cy + s * lx + c * ly, z]);
  }
  return acc;
}

// 그림 덩어리의 꼭짓점을 three.js 좌표(x, y 위, -북)에서 평면도 좌표로 옮겨 감싼다
function meshBounds(mesh, acc = empty()) {
  const pos = mesh.geometry.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    grow(acc, [v.x, -v.z, v.y]);
  }
  return acc;
}

test("서 있는 과녁 그림은 부위마다 판정 상자와 같은 자리, 같은 크기다", () => {
  const scene = new THREE.Scene();
  const targets = createTargets(plan);
  createTargetViews(scene, targets);
  scene.updateMatrixWorld(true);

  assert.equal(scene.children.length, targets.length);
  targets.forEach((t, i) => {
    const drawn = new Map();
    scene.children[i].traverse((o) => {
      if (!o.isMesh || o.userData.gear) return; // 방어구는 판정 상자가 아니다
      const key = `${o.userData.part}${o.userData.side}`;
      drawn.set(key, meshBounds(o, drawn.get(key)));
    });
    const judged = new Map();
    for (const { part, side, box } of targetHitboxes(t)) judged.set(`${part}${side}`, hitboxBounds(box));

    assert.deepEqual([...drawn.keys()].sort(), [...judged.keys()].sort(), `${t.id} 의 부위`);
    for (const [key, want] of judged) {
      const got = drawn.get(key);
      for (const end of ["min", "max"]) {
        got[end].forEach((v, k) => assert.ok(Math.abs(v - want[end][k]) < 1e-6, `${t.id} ${key} ${end}[${k}]: 그림 ${v}, 판정 ${want[end][k]}`));
      }
    }
  });
});

test("방탄복과 헬멧은 입은 과녁에만 보이고, 벗기면 다음 그림에서 사라진다", () => {
  const scene = new THREE.Scene();
  const targets = createTargets(plan);
  const update = createTargetViews(scene, targets);
  const gearOf = (i) => {
    const out = {};
    scene.children[i].traverse((o) => {
      // 방어구만 본다 (되쏘는 과녁의 총과 총구 불꽃도 덧입힌 덩어리다)
      if (o.userData.gear === "vest" || o.userData.gear === "helmet") out[o.userData.gear] = o.visible && o.parent.visible;
    });
    return out;
  };
  targets.forEach((t, i) => assert.deepEqual(gearOf(i), { vest: t.vest, helmet: t.helmet }, t.id));

  const i = targets.findIndex((t) => t.vest && t.helmet);
  assert.ok(i >= 0, "방탄복과 헬멧을 다 입은 과녁이 평면도에 있다");
  Object.assign(targets[i], { vest: false, helmet: false });
  update(0);
  assert.deepEqual(gearOf(i), { vest: false, helmet: false });
});
