// 1인칭 손 파일(assets/arms_v1.glb)이 게임이 찾는 것을 갖췄는지 본다. glb 의 JSON 부분만 읽는다.
// 게임(main.js)은 무기마다 손을 복제해 hold_<무기 id> 동작을 틀고, 손 원점을 눈 자리에 둔다 (blender/arms_v1.py).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { WEAPONS } from "../src/weapons.js";

function glbJson(file) {
  const b = readFileSync(new URL(`../../assets/${file}`, import.meta.url));
  assert.equal(b.toString("ascii", 0, 4), "glTF");
  const len = b.readUInt32LE(12);
  return JSON.parse(b.toString("utf8", 20, 20 + len));
}

const arms = glbJson("arms_v1.glb");

test("무기마다 쥔 자세 동작이 하나씩 있다", () => {
  const names = arms.animations.map((a) => a.name).sort();
  assert.deepEqual(names, Object.keys(WEAPONS).map((id) => `hold_${id}`).sort());
});

test("뼈대로 움직이는 손 메시 하나와 두 손의 뼈가 있다", () => {
  assert.equal(arms.skins.length, 1);
  const meshNodes = arms.nodes.filter((n) => n.mesh !== undefined);
  assert.equal(meshNodes.length, 1);
  assert.equal(meshNodes[0].skin, 0);
  const bones = new Set(arms.skins[0].joints.map((i) => arms.nodes[i].name));
  for (const side of ["R", "L"]) {
    for (const b of ["upper_arm", "forearm", "hand", "f_index.01", "f_middle.03", "thumb.03"]) assert.ok(bones.has(`${b}.${side}`), `${b}.${side}`);
  }
});

test("쥔 자세마다 모든 뼈의 자리와 회전이 정해져 있다 (자세를 바꿀 때 앞 자세가 남지 않는다)", () => {
  const joints = arms.skins[0].joints;
  for (const a of arms.animations) {
    const rotated = new Set(a.channels.filter((c) => c.target.path === "rotation").map((c) => c.target.node));
    for (const j of joints) assert.ok(rotated.has(j), `${a.name} 의 ${arms.nodes[j].name} 회전`);
  }
});

test("맨 위 뼈대 물체가 손 파일이라고 적혀 있고 원점이 눈이다", () => {
  const rig = arms.nodes.find((n) => n.extras?.hodl_kind === "arms");
  assert.ok(rig, "hodl_kind=arms");
  assert.equal(rig.extras.eye, "origin");
  assert.ok(!rig.translation || rig.translation.every((v) => Math.abs(v) < 1e-6), "뼈대 물체는 원점에 있다");
});
