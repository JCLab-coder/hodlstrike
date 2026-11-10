// 무기 모양 파일(assets/*.glb)이 게임이 찾는 이름을 갖췄는지 본다. glb 의 JSON 부분만 읽는다.
// 게임(main.js 의 WEAPON_MODELS)은 맨 위 물체를 이름으로 찾고, 그 extras 의 viewOffset 으로 1인칭 자리를 정하며,
// 이름이 muzzle 로 시작하는 노드에 총구 불꽃을, magazine 으로 시작하는 노드에 재장전 동작을 붙인다.
// 손 동작(2-1)에 쓸 부품(노리쇠, 방아쇠, 손 자리, 수류탄 손잡이 쇠와 안전핀)도 맨 위 물체의 자식으로 따로 있어야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { WEAPONS } from "../src/weapons.js";

const MODELS = {
  rifle: ["rifle_v1.glb", "rifle_v1"],
  sniper: ["sniper_v1.glb", "sniper_v1"],
  smg: ["smg_v1.glb", "smg_v1"], // 기관단총 제비 (기획서 4-6, blender/weapons_v1.py 의 build_smg)
  pistol: ["pistol_v1.glb", "pistol_v1"],
  knife: ["knife_v1.glb", "knife_v1"],
  frag: ["frag_v1.glb", "frag_v1"],
  flash: ["flash_v1.glb", "flash_v1"],
  smoke: ["smoke_v1.glb", "smoke_v1"],
};

function glbJson(file) {
  const b = readFileSync(new URL(`../../assets/${file}`, import.meta.url));
  assert.equal(b.toString("ascii", 0, 4), "glTF");
  const len = b.readUInt32LE(12);
  return JSON.parse(b.toString("utf8", 20, 20 + len));
}

test("수치표의 무기마다 모양 파일이 있다", () => {
  assert.deepEqual(Object.keys(MODELS).sort(), Object.keys(WEAPONS).sort());
});

test("모양 파일의 맨 위 물체 이름이 장면 이름과 겹치지 않고, viewOffset 이 있다", () => {
  for (const [id, [file, rootName]] of Object.entries(MODELS)) {
    const j = glbJson(file);
    const root = j.nodes.find((n) => n.name === rootName);
    assert.ok(root, `${file} 에 ${rootName}`);
    // 장면 이름이 같으면 three.js 가 물체 이름을 rootName_1 로 바꿔 게임이 못 찾는다
    for (const s of j.scenes) assert.notEqual(s.name, rootName, `${file} 의 장면 이름`);
    const off = root.extras?.viewOffset;
    assert.ok(Array.isArray(off) && off.length === 3 && off.every(Number.isFinite), `${id} viewOffset`);
  }
});

test("총에는 총구와 탄창 노드가 있고, 칼과 수류탄에는 없다", () => {
  for (const [id, [file]] of Object.entries(MODELS)) {
    const names = glbJson(file).nodes.map((n) => n.name);
    const gun = WEAPONS[id].kind === "gun";
    assert.equal(names.some((n) => n.startsWith("muzzle")), gun, `${id} muzzle`);
    assert.equal(names.some((n) => n.startsWith("magazine")), gun, `${id} magazine`);
  }
});

// 무기 종류마다 따로 움직여야 하는 부품 (이름 앞부분)
const MOVING = {
  gun: ["magazine", "bolt", "trigger", "grip_r", "grip_l", "muzzle"],
  melee: ["grip_r", "tip"],
  grenade: ["lever", "pin", "grip_r"],
};

test("움직이는 부품이 무기마다 하나씩 맨 위 물체의 자식으로 있고, 이름 뒤가 무기 id 다", () => {
  for (const [id, [file, rootName]] of Object.entries(MODELS)) {
    const j = glbJson(file);
    const rootIndex = j.nodes.findIndex((n) => n.name === rootName);
    const children = (j.nodes[rootIndex].children ?? []).map((i) => j.nodes[i].name);
    for (const prefix of MOVING[WEAPONS[id].kind]) {
      const found = j.nodes.filter((n) => n.name.startsWith(prefix + "_"));
      assert.equal(found.length, 1, `${id} 의 ${prefix} 하나`);
      assert.equal(found[0].name, `${prefix}_${id}`, `${id} 의 ${prefix} 이름`);
      assert.ok(children.includes(found[0].name), `${found[0].name} 가 ${rootName} 의 자식`);
    }
  }
});

test("탄창, 노리쇠, 안전핀은 다 움직였을 때의 자리(travel)를, 방아쇠와 손잡이 쇠는 도는 각도(turn)를 적어 둔다", () => {
  for (const [id, [file]] of Object.entries(MODELS)) {
    for (const n of glbJson(file).nodes) {
      if (/^(magazine|bolt|pin)_/.test(n.name)) {
        assert.ok(Array.isArray(n.extras?.travel) && n.extras.travel.length === 3 && n.extras.travel.some((v) => v !== 0), `${id} ${n.name} travel`);
      }
      if (/^(trigger|lever)_/.test(n.name)) assert.ok(Number.isFinite(n.extras?.turn) && n.extras.turn !== 0, `${id} ${n.name} turn`);
    }
  }
});
