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

// 무기 종류마다 있어야 하는 동작 (client/src/view/viewmodel.js 가 고른다)
const ACTIONS_OF_KIND = {
  gun: ["hold", "draw", "fire", "dry", "reload", "reloadEmpty"],
  melee: ["hold", "draw", "swing", "stab"],
  grenade: ["hold", "draw", "throw"],
};

test("무기마다 손에 든 자세와 종류에 맞는 동작이 다 있다", () => {
  const names = arms.animations.map((a) => a.name).sort();
  const expected = Object.entries(WEAPONS).flatMap(([id, def]) => ACTIONS_OF_KIND[def.kind].map((n) => `${n}_${id}`)).sort();
  assert.deepEqual(names, expected);
});

test("무기와 부품을 따라 놓을 보조 뼈가 있다", () => {
  const names = new Set(arms.nodes.map((n) => n.name));
  for (const b of ["w_root", "w_mag", "w_bolt", "w_trigger", "w_lever", "w_pin"]) assert.ok(names.has(b), b);
});

test("동작 소리의 진행도가 0 과 1 사이이고, 빈 탄창 장전에만 노리쇠 소리가 있다", () => {
  const rig = arms.nodes.find((n) => n.extras?.hodl_kind === "arms");
  const sounds = rig.extras.anim_sounds;
  for (const [clip, cues] of Object.entries(sounds)) {
    for (const [name, t] of Object.entries(cues)) assert.ok(t > 0 && t < 1, `${clip} ${name} ${t}`);
  }
  for (const [id, def] of Object.entries(WEAPONS)) {
    if (def.kind !== "gun") continue;
    const r = sounds[`reload_${id}`], e = sounds[`reloadEmpty_${id}`];
    assert.ok(r.magOut < r.magIn, `${id} 장전: 빼고 끼운다`);
    assert.ok(e.magOut < e.magIn, `${id} 빈 탄창 장전: 빼고 끼운다`);
    assert.ok(!("bolt" in r) && !("boltOpen" in r), `${id} 장전에는 노리쇠가 없다`);
    assert.ok(("bolt" in e || "boltOpen" in e) && (e.bolt ?? e.boltOpen) > e.magIn, `${id} 빈 탄창 장전은 끼운 뒤 노리쇠`);
  }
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

test("동작마다 손, 아래팔, 위팔과 무기 자리(w_root)는 적혀 있다. 적히지 않은 뼈는 쉬는 자세 그대로다", () => {
  // 손 파일은 동작 내내 쉬는 자세인 칸을 적지 않는다(blender/arms_v1.py 의 make_linear). three.js 는 동작에 칸이 없는
  // 뼈를 쉬는 자세로 두므로, 자세를 바꿀 때 앞 자세가 남지 않는다.
  const id = (name) => arms.nodes.findIndex((n) => n.name === name);
  for (const a of arms.animations) {
    const rotated = new Set(a.channels.filter((c) => c.target.path === "rotation").map((c) => c.target.node));
    for (const side of ["R", "L"]) for (const b of ["hand", "forearm", "upper_arm"]) assert.ok(rotated.has(id(`${b}.${side}`)), `${a.name} ${b}.${side}`);
    assert.ok(a.channels.some((c) => c.target.node === id("w_root") && c.target.path === "translation"), `${a.name} w_root`);
  }
  // 손바닥 뼈와 원본의 IK 도우미 뼈는 어느 동작에서도 움직이지 않는다 (쉬는 자세)
  for (const a of arms.animations) {
    for (const c of a.channels) assert.ok(!/^(palm\.|handIK|elbowIK)/.test(arms.nodes[c.target.node].name), `${a.name} ${arms.nodes[c.target.node].name}`);
  }
});

test("맨 위 뼈대 물체가 손 파일이라고 적혀 있고 원점이 눈이다", () => {
  const rig = arms.nodes.find((n) => n.extras?.hodl_kind === "arms");
  assert.ok(rig, "hodl_kind=arms");
  assert.equal(rig.extras.eye, "origin");
  assert.ok(!rig.translation || rig.translation.every((v) => Math.abs(v) < 1e-6), "뼈대 물체는 원점에 있다");
});
