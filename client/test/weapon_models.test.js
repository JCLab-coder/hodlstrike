// 무기 모양 파일(assets/*.glb)이 게임이 찾는 이름을 갖췄는지 본다. glb 의 JSON 부분만 읽는다.
// 게임(main.js 의 WEAPON_MODELS)은 맨 위 물체를 이름으로 찾고, 그 extras 의 viewOffset 으로 1인칭 자리를 정하며,
// 이름이 muzzle 로 시작하는 노드에 총구 불꽃을, magazine 으로 시작하는 노드에 재장전 동작을 붙인다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { WEAPONS } from "../src/weapons.js";

const MODELS = {
  rifle: ["gun_v0.glb", "rifle_v0"],
  sniper: ["sniper_v0.glb", "sniper_v0"],
  pistol: ["pistol_v0.glb", "pistol_v0"],
  knife: ["knife_v0.glb", "knife_v0"],
  frag: ["frag_v0.glb", "frag_v0"],
  flash: ["flash_v0.glb", "flash_v0"],
  smoke: ["smoke_v0.glb", "smoke_v0"],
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
