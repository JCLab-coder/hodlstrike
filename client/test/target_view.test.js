// 과녁의 겉모습(두 팀 군인)이 판정 상자와 맞는지 본다.
// 1) 군인 파일(assets/soldier_*.glb)을 직접 읽어, 몸 꼭짓점을 가장 무거운 뼈로 부위(머리, 몸통, 팔, 다리)에 나누고
//    지금 설정(config.js 의 TARGET.parts)의 판정 상자와 대 본다. 헬멧과 조끼는 그 부위 상자 가까이 있어야 한다.
// 2) 과녁 그림(view/targets.js)이 과녁마다 그 팀의 군인을 그 자리에 세우고 방어구를 켜고 끄는지, 가짜 모델로 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";

import { TARGET } from "../src/config.js";
import { createTargets } from "../../shared/sim/targets.js";
import { createTargetViews } from "../src/view/targets.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const TEAMS = ["wolf", "tiger"];

// glb 를 JSON 과 바이너리로 나눠 읽는다
function readGlb(file) {
  const b = readFileSync(new URL(`../../assets/${file}`, import.meta.url));
  const jsonLen = b.readUInt32LE(12);
  const json = JSON.parse(b.toString("utf8", 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;
  const bin = b.subarray(binStart, binStart + b.readUInt32LE(20 + jsonLen));
  // 접근자 하나를 [[...], ...] 로
  const read = (i) => {
    const a = json.accessors[i];
    const v = json.bufferViews[a.bufferView];
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const T = { 5126: Float32Array, 5123: Uint16Array, 5121: Uint8Array, 5125: Uint32Array }[a.componentType];
    const stride = v.byteStride ?? n * T.BYTES_PER_ELEMENT;
    const out = [];
    for (let k = 0; k < a.count; k++) {
      const off = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0) + k * stride;
      out.push(Array.from(new T(bin.buffer, off, n)));
    }
    return out;
  };
  return { json, read };
}

// glTF(y 위, 앞 -z) 를 평면도(z 위, 북쪽 +y) 로
const toPlan = ([x, y, z]) => [x, -z, y];

function partOf(bone, z) {
  if (bone === "Head") return "head";
  if (/^(upperarm|lowerarm|hand|index|middle|pinky|ring|thumb)/.test(bone)) return bone.endsWith("_l") ? "arm_l" : "arm_r";
  if (/^(thigh|calf|foot|ball)/.test(bone) || (bone === "pelvis" && z < TARGET.parts.legs.z[1])) return "legs";
  return "body";
}

// 판정 상자 (과녁이 북쪽을 볼 때, 발이 원점): [[x0, x1], [y0, y1], [z0, z1]]. side -1 은 왼쪽(-x)
function box(part, side = 0) {
  const p = TARGET.parts[part];
  const cx = side * (p.side ?? 0);
  return [[cx - p.width / 2, cx + p.width / 2], [-p.depth / 2, p.depth / 2], p.z];
}
const inBox = (q, b, tol) => [0, 1, 2].every((i) => q[i] >= b[i][0] - tol && q[i] <= b[i][1] + tol);

function soldier(team) {
  const { json, read } = readGlb(`soldier_${team}.glb`);
  // 모든 노드가 제자리(변환 없음)여야 꼭짓점 자리가 곧 세상 자리다
  for (const n of json.nodes) if (n.mesh !== undefined) assert.ok(!n.translation && !n.rotation && !n.scale && !n.matrix, `${team} ${n.name} 에 변환이 없다`);
  const meshes = json.nodes.filter((n) => n.mesh !== undefined).map((n) => ({ node: n, prim: json.meshes[n.mesh].primitives }));
  const body = meshes.find((m) => !m.node.extras?.hodl_gear);
  const joints = json.skins[body.node.skin].joints.map((j) => json.nodes[j].name);
  const pts = [];
  for (const prim of body.prim) {
    const pos = read(prim.attributes.POSITION), js = read(prim.attributes.JOINTS_0), ws = read(prim.attributes.WEIGHTS_0);
    pos.forEach((p, k) => {
      const q = toPlan(p);
      const top = ws[k].indexOf(Math.max(...ws[k]));
      pts.push({ q, part: partOf(joints[js[k][top]], q[2]) });
    });
  }
  const gear = Object.fromEntries(meshes.filter((m) => m.node.extras?.hodl_gear).map((m) => [m.node.extras.hodl_gear, m.prim.flatMap((p) => read(p.attributes.POSITION).map(toPlan))]));
  const rig = json.nodes.find((n) => n.extras?.hodl_kind === "soldier");
  return { pts, gear, rig };
}

test("군인 파일에 적힌 판정 상자가 지금 설정과 같다 (겉모습을 만든 상자로 판정한다)", () => {
  for (const team of TEAMS) {
    const { rig } = soldier(team);
    assert.equal(rig.extras.team, team);
    const made = JSON.parse(rig.extras.hitbox);
    for (const [part, p] of Object.entries(TARGET.parts)) {
      assert.equal(made[part].width, p.width, `${team} ${part} 폭`);
      assert.equal(made[part].depth, p.depth, `${team} ${part} 두께`);
      assert.deepEqual(made[part].z, p.z, `${team} ${part} 높이`);
      assert.equal(made[part].side ?? 0, p.side ?? 0, `${team} ${part} 옆`);
    }
  }
});

test("군인의 부위마다 꼭짓점이 그 판정 상자 안에 들고(5cm 넉넉히 93% 넘게), 상자를 덮는다(세 축 모두 75% 넘게)", () => {
  const want = { head: ["head", 0], body: ["body", 0], legs: ["legs", 0], arm_l: ["arms", -1], arm_r: ["arms", 1] };
  for (const team of TEAMS) {
    const { pts } = soldier(team);
    for (const [key, [part, side]] of Object.entries(want)) {
      const qs = pts.filter((p) => p.part === key).map((p) => p.q);
      assert.ok(qs.length > 100, `${team} ${key} 꼭짓점 ${qs.length}`);
      const b = box(part, side);
      const inside = qs.filter((q) => inBox(q, b, 0.05)).length / qs.length;
      const lo = [0, 1, 2].map((i) => Math.min(...qs.map((q) => q[i]))), hi = [0, 1, 2].map((i) => Math.max(...qs.map((q) => q[i])));
      const cover = Math.min(...[0, 1, 2].map((i) => (Math.min(hi[i], b[i][1]) - Math.max(lo[i], b[i][0])) / (b[i][1] - b[i][0])));
      assert.ok(inside >= 0.93, `${team} ${key} 상자 안 ${inside.toFixed(3)}`);
      assert.ok(cover >= 0.75, `${team} ${key} 덮는 몫 ${cover.toFixed(3)}`);
    }
  }
});

test("헬멧은 머리 상자, 조끼는 몸통과 팔 상자에서 6cm 안에 있다 (보이는데 맞지 않는 곳이 크지 않게). 두 팀 모두 헬멧, 모자, 조끼, 장비 묶음이 있다", () => {
  for (const team of TEAMS) {
    const { gear } = soldier(team);
    assert.ok(gear.helmet && gear.cap && gear.vest && gear.kit, `${team} 장비 ${Object.keys(gear)}`);
    const helmet = gear.helmet.filter((q) => inBox(q, box("head"), 0.06)).length / gear.helmet.length;
    const vestBoxes = [box("body"), box("arms", -1), box("arms", 1)];
    const vest = gear.vest.filter((q) => vestBoxes.some((b) => inBox(q, b, 0.06))).length / gear.vest.length;
    assert.ok(helmet >= 0.95, `${team} 헬멧 ${helmet}`);
    assert.ok(vest >= 0.95, `${team} 조끼 ${vest}`);
    // 헬멧이 머리 판정 상자 위로 2cm 넘게 나가지 않는다
    assert.ok(Math.max(...gear.helmet.map((q) => q[2])) <= TARGET.parts.head.z[1] + 0.02);
  }
  assert.ok(soldier("tiger").gear.pack, "적호는 배낭을 멘다");
  // 모자도 머리 가까이 (챙 넓은 모자의 챙은 머리 상자에서 8cm 안)
  for (const team of TEAMS) {
    const cap = soldier(team).gear.cap;
    assert.ok(cap.filter((q) => inBox(q, box("head"), 0.08)).length / cap.length >= 0.95, `${team} 모자`);
  }
});

// 가짜 군인: 몸 한 덩어리와 방어구 덩어리
function fakeSoldier(team) {
  const g = new THREE.Group();
  g.name = `soldier_${team}`;
  const mat = new THREE.MeshStandardMaterial();
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.7, 0.2), mat));
  for (const kind of ["vest", "helmet", "cap", "pack"]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
    m.userData = { hodl_gear: kind };
    g.add(m);
  }
  return g;
}

test("과녁마다 평면도의 팀 군인이 그 자리, 그 방향에 서고, 방어구는 입은 과녁에만 보이며 벗기면 다음 그림에서 사라진다", () => {
  const scene = new THREE.Scene();
  const targets = createTargets(plan);
  const update = createTargetViews(scene, targets, { wolf: fakeSoldier("wolf"), tiger: fakeSoldier("tiger") });
  update(0);
  assert.equal(scene.children.length, targets.length);
  targets.forEach((t, i) => {
    const root = scene.children[i];
    assert.equal(t.team, plan.targets[i].team ?? "tiger");
    assert.ok(root.position.distanceTo(new THREE.Vector3(t.x, 0, -t.y)) < 1e-9 && Math.abs(root.rotation.y - t.yaw) < 1e-9);
    let model = null;
    const vis = {};
    root.traverse((o) => {
      if (o.name.startsWith("soldier_")) model = o.name;
      if (o.userData.hodl_gear) vis[o.userData.hodl_gear] = o.visible;
    });
    assert.equal(model, `soldier_${t.team}`);
    assert.deepEqual(vis, { vest: t.vest, helmet: t.helmet, cap: !t.helmet, pack: true }, t.id);
  });
  assert.ok(targets.some((t) => t.team === "wolf") && targets.some((t) => t.team === "tiger"), "두 팀 모두 선다");
  const t02 = targets.findIndex((t) => t.id === "target_02");
  targets[t02].vest = false;
  targets[t02].helmet = false;
  update(1);
  const vis = {};
  scene.children[t02].traverse((o) => o.userData.hodl_gear && (vis[o.userData.hodl_gear] = o.visible));
  assert.deepEqual(vis, { vest: false, helmet: false, cap: true, pack: true });
});
