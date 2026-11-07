// 맞은 자리의 흔적: 재질을 평면도에서 알아내기(충돌 상자, 탄 추적, 맵 그림이 같은 값), 총알 구멍(면 방향, 가장자리에서
// 뜨지 않기, 상한), 재질마다 튀는 것(돌 먼지와 부스러기, 나무 조각, 쇠 불꽃, 0.3초 안에 사라짐). client/src/view/impacts.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { IMPACT } from "../src/config.js";
import { buildColliders, materialDefaults } from "../../shared/sim/collision.js";
import { createGame, stepGame, traceShot } from "../../shared/sim/game.js";
import { addBlood, addImpact, createImpacts, holeFits, stepImpacts } from "../src/view/impacts.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const glb = readFileSync(new URL("../../assets/map_block.glb", import.meta.url));
const gltf = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
const boxes = buildColliders(plan);
const inside = (b, [x, y, z]) => {
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  const lx = c * (x - b.cx) + s * (y - b.cy), ly = -s * (x - b.cx) + c * (y - b.cy);
  return Math.abs(lx) <= b.hx + 1e-9 && Math.abs(ly) <= b.hy + 1e-9 && z >= b.zMin && z <= b.zMax;
};
const boxAt = (p) => boxes.find((b) => inside(b, p));

test("재질은 평면도에서: 종류마다 기본값, 항목의 material 이 있으면 그것 (담 돌, 바닥 돌, 상자 나무, crate_02 쇠, 닫힌 문의 문짝 쇠)", () => {
  assert.deepEqual(materialDefaults(plan), { wall: "stone", floor: "stone", crate: "wood", door: "metal" });
  assert.equal(boxes.floorMaterial, "stone");
  for (const c of plan.crates) assert.equal(boxAt([...c.at, (c.z ?? 0) + c.size / 2]).material, c.material ?? "wood", c.id);
  assert.equal(boxAt([4.2, 4.3, 0.4]).material, "metal");
  assert.equal(boxAt([5, 0, 2]).material, "stone", "마당 남쪽 담");
  const closed = plan.doors.find((d) => d.kind === "closed");
  assert.equal(boxAt([...closed.at, 1.0]).material, "metal", "닫힌 문의 문짝");
  assert.equal(boxAt([closed.at[0], closed.at[1] + 0.8, 1.0]).material, "stone", "문틀");
  assert.equal(boxAt([closed.at[0], closed.at[1], 3.0]).material, "stone", "문 위");
  const open = plan.doors.find((d) => d.kind === "open");
  assert.equal(boxAt([...open.at, 1.0]), undefined, "열린 문은 지나간다");
  // materials 표가 없는 평면도는 기본값
  const bare = buildColliders({ ...plan, materials: undefined, crates: [{ id: "c", at: [1, 1], size: 1 }] });
  assert.equal(bare.find((b) => b.cx === 1 && b.cy === 1).material, "wood");
  assert.equal(bare.floorMaterial, "stone");
});

test("맵 그림(map_block.glb)의 재질이 평면도와 같다 (상자마다, 문짝, 담, 바닥)", () => {
  const meshMats = (name) => {
    const n = gltf.nodes.find((x) => x.name === name);
    return gltf.meshes[n.mesh].primitives.map((p) => gltf.materials[p.material].name);
  };
  const surface = { wood: "mb_wood", metal: "mb_metal" };
  for (const c of plan.crates) {
    const n = gltf.nodes.find((x) => x.name === `mb_${c.id}`);
    assert.equal(n.extras.material, c.material ?? "wood", c.id);
    assert.deepEqual(meshMats(`mb_${c.id}`), [surface[c.material ?? "wood"]], c.id);
  }
  assert.deepEqual(meshMats("mb_doors"), ["mb_metal"]);
  assert.ok(meshMats("mb_walls").includes("mb_sand_wall"));
  assert.deepEqual(meshMats("mb_floor"), ["mb_pavement"]);
});

test("탄이 맞은 곳에 재질이 실린다 (담, 바닥, 나무 상자, 쇠 상자, 쇠 문)", () => {
  const g = createGame(plan, 1);
  const shoot = (from, to) => {
    const d = to.map((v, i) => v - from[i]);
    const l = Math.hypot(...d);
    return traceShot(g, from, d.map((v) => v / l));
  };
  assert.equal(shoot([5, 2, 1.5], [5, 0, 1.5]).material, "stone");
  assert.equal(shoot([5, 2, 1.5], [5, 3, 0]).material, "stone");
  assert.equal(shoot([3, 2, 0.6], [3, 4, 0.6]).material, "wood");
  assert.equal(shoot([4.2, 2.5, 0.4], [4.2, 4.3, 0.4]).material, "metal");
  assert.equal(shoot([8, 13, 1.0], [6, 13, 1.0]).material, "metal");
  assert.equal(shoot([8, 13.8, 1.0], [6, 13.8, 1.0]).material, "stone");
});

test("구멍은 네 모서리가 모두 면 위일 때만 붙는다 (면 가운데, 바닥, 이웃한 담 조각 사이는 붙고, 상자 모서리는 안 붙는다)", () => {
  const s = IMPACT.holes.size.stone;
  assert.equal(holeFits(boxes, [5, 0.05, 1.5], [0, 1, 0], s), true, "담 가운데");
  assert.equal(holeFits(boxes, [6, 0.05, 1.5], [0, 1, 0], s), true, "담 조각 이음매");
  assert.equal(holeFits(boxes, [5, 3, 0], [0, 0, 1], s), true, "바닥");
  assert.equal(holeFits(boxes, [5, 0.05, 0.01], [0, 1, 0], s), true, "담 밑동 (아래 모서리는 바닥 속)");
  // crate_01: 가운데 (3, 4), 한 변 1.2, 남쪽 면 y = 3.4
  assert.equal(holeFits(boxes, [3, 3.4, 0.6], [0, -1, 0], s), true, "상자 면 가운데");
  assert.equal(holeFits(boxes, [3.59, 3.4, 0.6], [0, -1, 0], s), false, "상자 옆 모서리");
  assert.equal(holeFits(boxes, [3, 3.4, 1.19], [0, -1, 0], s), false, "상자 윗 모서리");
  assert.equal(holeFits(boxes, [5, 0.05, 4.79], [0, 1, 0], s), false, "담 꼭대기");
});

test("맞으면 구멍이 면 방향으로 lift 만큼 띄워 붙고, 재질마다 튀는 것이 나와 0.3초(18틱) 안에 사라진다", () => {
  const cases = [
    { hit: { kind: "world", point: [5, 0.05, 1.5], normal: [0, 1, 0], material: "stone" }, types: ["chip", "dust"] },
    { hit: { kind: "world", point: [3, 3.4, 0.6], normal: [0, -1, 0], material: "wood" }, types: ["chip", "dust"] },
    // crate_02: 가운데 (4.2, 4.3), 한 변 0.8, 10도 돌아 있다. 남쪽 면의 가운데와 그 면 방향
    { hit: { kind: "world", point: [4.2 + 0.4 * Math.sin(Math.PI / 18), 4.3 - 0.4 * Math.cos(Math.PI / 18), 0.4], normal: [Math.sin(Math.PI / 18), -Math.cos(Math.PI / 18), 0], material: "metal" }, types: ["spark"] },
  ];
  for (const c of cases) {
    const st = createImpacts();
    const r = addImpact(st, c.hit, 100, boxes);
    assert.deepEqual(r, { hole: true, material: c.hit.material });
    const h = st.holes[0];
    assert.equal(h.material, c.hit.material);
    assert.deepEqual(h.normal, c.hit.normal);
    const off = h.pos.map((v, i) => v - c.hit.point[i]);
    assert.ok(Math.abs(off[0] * h.normal[0] + off[1] * h.normal[1] + off[2] * h.normal[2] - IMPACT.holes.lift) < 1e-9, "면에서 lift 만큼");
    assert.deepEqual([...new Set(st.particles.map((p) => p.type))].sort(), c.types, c.hit.material);
    assert.ok(st.particles.every((p) => p.material === c.hit.material && p.ticks <= 18));
    // 튀는 것은 면 바깥으로 나간다
    stepImpacts(st, 100);
    assert.ok(st.particles.every((p) => (p.x - c.hit.point[0]) * c.hit.normal[0] + (p.y - c.hit.point[1]) * c.hit.normal[1] + (p.z - c.hit.point[2]) * c.hit.normal[2] > 0));
    for (let t = 101; t <= 118; t++) stepImpacts(st, t);
    assert.equal(st.particles.length, 0, "18틱 뒤 모두 사라짐");
    assert.equal(st.holes.length, 1, "구멍은 남는다");
  }
  // 모서리에 맞으면 구멍 없이 튀는 것만, 과녁(사람)이면 아무것도 (피는 다음 수업)
  const st = createImpacts();
  assert.equal(addImpact(st, { kind: "world", point: [3.59, 3.4, 0.6], normal: [0, -1, 0], material: "wood" }, 1, boxes).hole, false);
  assert.equal(st.holes.length, 0);
  assert.ok(st.particles.length > 0);
  assert.equal(addImpact(st, { kind: "target", point: [1, 7, 1], normal: [0, -1, 0] }, 1, boxes), null);
});

test("구멍과 튀는 것은 상한을 넘지 않고 가장 오래된 것부터 지운다 (벽 하나에 계속 쏘기)", () => {
  const st = createImpacts();
  for (let t = 0; t < 400; t++) {
    addImpact(st, { kind: "world", point: [3 + (t % 20) * 0.2, 0.05, 1 + Math.floor(t / 20) * 0.15], normal: [0, 1, 0], material: ["stone", "wood", "metal"][t % 3] }, t, boxes);
    assert.ok(st.holes.length <= IMPACT.holes.max);
    assert.ok(st.particles.length <= IMPACT.particles.max);
    assert.ok(st.particles.filter((p) => p.type === "dust").length <= IMPACT.particles.dustMax);
  }
  assert.equal(st.holes.length, IMPACT.holes.max);
  assert.equal(st.holes.at(-1).tick, 399);
  assert.equal(st.holes[0].tick, 400 - IMPACT.holes.max);
});

test("같은 맞음이면 같은 구멍과 튀는 것(게임 시계, 맞은 틱과 자리로 정함), 맞은 일과 충돌 상자는 바꾸지 않는다", () => {
  const hit = { kind: "world", point: [5, 0.05, 1.5], normal: [0, 1, 0], material: "stone" };
  const a = createImpacts(), b = createImpacts();
  addImpact(a, hit, 7, boxes);
  addImpact(b, hit, 7, boxes);
  assert.deepEqual(a, b);
  const before = structuredClone({ hit, boxes });
  const c = createImpacts();
  addImpact(c, hit, 8, boxes);
  for (let t = 8; t < 30; t++) stepImpacts(c, t);
  assert.deepEqual({ hit, boxes }, before);
  assert.notDeepEqual(a.particles.map((p) => p.vx), c.particles.map((p) => p.vx), "다른 틱이면 다르게 흩어진다");
});

test("사람을 맞히면 피: 핏방울과 붉은 안개가 탄이 날아간 쪽으로 튀고, 뒤쪽 담이나 바닥에 핏자국이 남는다. 머리는 더 크고 많고, 핏자국은 상한", () => {
  // 담(남쪽, 북쪽을 보는 면은 y 0.05 쯤) 앞 0.6m 에 선 사람의 가슴을 북쪽에서 남쪽으로 쏜다
  const hit = { kind: "target", part: "body", point: [5, 0.75, 1.2] };
  const st = createImpacts();
  const r = addBlood(st, hit, [0, -1, 0], 10, boxes);
  assert.ok(r.stain, "핏자국");
  assert.deepEqual(r.stain.normal, [0, 1, 0]);
  assert.ok(r.stain.pos[2] < 1.2 && r.stain.dist <= IMPACT.blood.stains.reach, JSON.stringify(r.stain));
  const drops = st.particles.filter((q) => q.material === "blood");
  assert.equal(drops.length, IMPACT.blood.chips.count + IMPACT.blood.dust.count);
  // 날아가는 쪽: 핏방울 속도의 평균이 탄 방향(-y)
  const vy = drops.filter((q) => q.type === "chip").reduce((a, q) => a + q.vy, 0);
  assert.ok(vy < 0, `vy ${vy}`);
  // 머리
  const st2 = createImpacts();
  const r2 = addBlood(st2, { ...hit, part: "head", point: [5, 0.75, 1.65] }, [0, -1, 0], 10, boxes);
  assert.ok(r2.stain.size > r.stain.size * 1.3 && st2.particles.length > st.particles.length);
  // 아래로 쏘면 바닥, 멀리 아무것도 없으면 핏자국 없음
  const floor = addBlood(createImpacts(), { ...hit, point: [5, 5, 0.4] }, [0, 0.6, -0.8], 10, boxes);
  assert.deepEqual(floor.stain.normal, [0, 0, 1]);
  assert.equal(addBlood(createImpacts(), { ...hit, point: [5, 5, 1.2] }, [0, 0, 1], 10, boxes).stain, null);
  // 상한
  for (let k = 0; k < IMPACT.blood.stains.max + 15; k++) addBlood(st, { ...hit, point: [4 + (k % 10) * 0.2, 0.75, 1.2] }, [0, -1, 0], 20 + k, boxes);
  assert.equal(st.stains.length, IMPACT.blood.stains.max);
  // 세상에 맞은 일은 피가 아니다
  assert.equal(addBlood(createImpacts(), { kind: "world", point: [5, 0.05, 1] }, [0, -1, 0], 1, boxes), null);
});

test("흔적(구멍, 튀는 것, 피)을 만들든 안 만들든 같은 seed 로 걸으며 쏘면 탄 자리, 피해, 끝 상태가 같다 (그림이 판정을 바꾸지 않는다)", () => {
  const run = (traces) => {
    const g = createGame(plan, 5);
    Object.assign(g.player, { x: 15.5, y: 9.0 }); // target_03 (서쪽을 봄) 2m 앞
    const st = createImpacts();
    const log = [];
    let bloodSeen = 0;
    for (let t = 0; t < 240; t++) {
      // 앞뒤로 걸으며 target_03 둘레(과녁과 그 뒤 담)를 좌우로 흔들어 쏜다
      const input = { yaw: -Math.PI / 2 + Math.sin(t / 9) * 0.35, pitch: -0.05 + Math.sin(t / 13) * 0.08, forward: t % 80 < 20, back: t % 80 >= 40 && t % 80 < 60, fire: t % 9 === 0 };
      for (const ev of stepGame(g, input)) {
        if (ev.type === "shot") log.push([ev.hit?.kind, ev.hit?.part ?? ev.hit?.material, ev.hit?.point?.map((v) => v.toFixed(6)).join(",")]);
        if (ev.type === "hit") log.push(["hit", ev.targetId, ev.part, ev.damage]);
        if (traces && ev.type === "shot") {
          addImpact(st, ev.hit, t, g.boxes);
          addBlood(st, ev.hit, ev.dir, t, g.boxes);
        }
      }
      if (traces) {
        bloodSeen += st.particles.filter((q) => q.material === "blood").length > 0 ? 1 : 0;
        stepImpacts(st, t);
      }
    }
    return { log, end: JSON.stringify({ player: g.player, targets: g.targets, weapon: g.weapon, recoil: g.recoil, stats: g.stats, tick: g.tick }), st, bloodSeen };
  };
  const on = run(true), off = run(false);
  assert.ok(on.log.some((l) => l[0] === "world") && on.log.some((l) => l[0] === "hit"), "벽과 과녁을 둘 다 맞혔다");
  assert.ok(on.st.holes.length > 0 && on.bloodSeen > 0, `흔적이 실제로 생겼다: 구멍 ${on.st.holes.length}, 피를 본 틱 ${on.bloodSeen}, 핏자국 ${on.st.stains.length}`);
  assert.deepEqual(on.log, off.log);
  assert.equal(on.end, off.end);
});
