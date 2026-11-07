// 군인 동작 고르기 (client/src/view/soldierpose.js): 게임 시계로 어느 동작을 몇 초째로 얼마나 섞는지, 맞은 부위마다 움찔,
// 맞은 쪽 반대로 쓰러지고 다시 서는 틱에 맞춰 일어나기, 되쏘는 군인의 쏘기와 총구 불꽃. 그리고 군인 파일 안의 동작과 권총.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { SOLDIER, TARGET, TICK_SECONDS } from "../src/config.js";
import { createTargets, damageTarget, stepTargets } from "../../shared/sim/targets.js";
import { fallTurn, hitSide, idlePhase, soldierPose } from "../src/view/soldierpose.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const LEN = { idle: 2.5, aim: 1.667, shoot: 0.633, hit_head: 0.433, hit_chest: 0.333, death: 2.4 };
const FALL = [-0.019, -1.158]; // 군인 파일의 death_fall: 뒤로 눕는다
const target = (o = {}) => ({ ...createTargets(plan)[1], ...o }); // target_02 (남쪽을 본다, yaw 180)
const sumW = (p) => p.layers.reduce((a, l) => a + l.weight, 0);
const clip = (p) => p.layers.reduce((a, l) => (l.weight > a.weight ? l : a)).clip;

test("서 있으면 idle, 되쏘는 군인은 aim 을 되풀이하고, 숨 쉬는 때는 과녁마다 다르다 (무게 합 1)", () => {
  const t = target();
  const a = soldierPose(t, 100, LEN, FALL);
  assert.equal(clip(a), "idle");
  assert.ok(Math.abs(sumW(a) - 1) < 1e-9);
  const later = soldierPose(t, 100 + LEN.idle / TICK_SECONDS, LEN, FALL);
  assert.ok(Math.abs(later.layers[0].time - a.layers[0].time) < 1e-6, "한 바퀴 뒤 같은 자리");
  assert.equal(clip(soldierPose(target({ shoots: true }), 100, LEN, FALL)), "aim");
  assert.notEqual(idlePhase("target_01"), idlePhase("target_02"));
});

test("맞은 부위마다 움찔: 머리 hit_head, 몸통과 팔 hit_chest (섞는 몫 flinchWeight), 겨눈 군인은 겨눈 채로(_aim), 다리는 맞은 쪽으로 휘청, 끝나면 idle", () => {
  const aimLen = { ...LEN, hit_head_aim: 0.433, hit_chest_aim: 0.333 };
  const sh = target({ shoots: true, lastHit: { tick: 200, part: "body", dir: [0, 1, 0], point: null } });
  const has = (p, c) => p.layers.some((l) => l.clip === c && l.weight > 0.4);
  const ps = soldierPose(sh, 203, aimLen, FALL);
  assert.ok(has(ps, "hit_chest_aim") && has(ps, "aim") && !has(ps, "hit_chest"), JSON.stringify(ps.layers));
  const pn = soldierPose({ ...sh, shoots: false }, 203, aimLen, FALL);
  assert.ok(has(pn, "hit_chest") && has(pn, "idle"), JSON.stringify(pn.layers));
  for (const [part, want] of [["head", "hit_head"], ["body", "hit_chest"], ["arms", "hit_chest"]]) {
    const t = target({ lastHit: { tick: 200, part, dir: [0, 1, 0], point: null } });
    const p = soldierPose(t, 203, LEN, FALL);
    const l = p.layers.find((x) => x.clip === want);
    assert.ok(l && Math.abs(l.weight - SOLDIER.flinchWeight[want]) < 1e-9, `${part} ${JSON.stringify(p.layers)}`);
    assert.ok(Math.abs(l.time - 3 * TICK_SECONDS) < 1e-9, "맞은 틱부터 잰 시각");
    assert.ok(Math.abs(sumW(p) - 1) < 1e-9);
    assert.equal(clip(soldierPose(t, 200 + LEN[want] / TICK_SECONDS + 1, LEN, FALL)), "idle");
  }
  // 다리: 과녁(남쪽을 봄)의 오른쪽은 서쪽(-x). 서쪽을 맞히면 오른쪽 다리
  const t = target({ lastHit: { tick: 200, part: "legs", dir: [0, 1, 0], point: [7.9, 15.2, 0.5] } });
  assert.equal(hitSide(t, [7.9, 15.2, 0.5]), "r");
  assert.equal(hitSide(t, [8.1, 15.2, 0.5]), "l");
  const s = soldierPose(t, 200 + Math.round(SOLDIER.stagger.ticks * 0.2), LEN, FALL).stagger;
  assert.ok(s && s.amount > 0.95 && s.side === "r", JSON.stringify(s)); // 앞 20% 끝(틱으로 반올림)에서 가장 크게 꺾인다
  assert.equal(soldierPose(t, 200 + SOLDIER.stagger.ticks + 1, LEN, FALL).stagger, null);
});

test("쓰러질 때는 맞은 쪽 반대로: 몸을 돌려 쓰러지는 동작이 눕는 쪽(뒤)이 탄이 날아간 쪽이 된다", () => {
  const yaw = Math.PI; // 남쪽을 본다. 뒤는 북쪽
  const back = (turn) => {
    const a = Math.atan2(FALL[1], FALL[0]) + yaw + turn;
    return [Math.cos(a), Math.sin(a)];
  };
  for (const dir of [[0, 1], [-1, 0], [1, 0], [0.6, -0.8]]) {
    const f = back(fallTurn(yaw, FALL, dir));
    assert.ok(f[0] * dir[0] + f[1] * dir[1] > 0.999, `${dir} → ${f}`);
  }
  assert.ok(Math.abs(fallTurn(yaw, FALL, [0, 1])) < 0.03, "앞에서 쏘면 거의 돌리지 않고 뒤로");
  assert.equal(fallTurn(yaw, FALL, null), 0);
});

test("쓰러지고, 누워 있다가, 다시 서는 틱에 끝나게 쓰러지는 동작을 거꾸로 틀어 일어난다 (sim 의 쓰러짐과 일어남 그대로)", () => {
  const t = target();
  const dmg = damageTarget(t, "head", 1000, 1, 300, { dir: [-1, 0, 0], point: [8, 15.2, 1.6] });
  assert.ok(dmg.killed && !t.up);
  const at = (k) => soldierPose(t, 300 + k, LEN, FALL);
  assert.equal(clip(at(10)), "death");
  assert.ok(Math.abs(at(SOLDIER.turnTicks).turn - fallTurn(t.yaw, FALL, [-1, 0, 0])) < 1e-9, "다 돌렸다");
  const riseStart = TARGET.respawnTicks - SOLDIER.riseTicks;
  assert.ok(Math.abs(at(riseStart - 1).layers[0].time - LEN.death) < 1e-9, "누워 있다 (끝 장)");
  const mid = at(riseStart + SOLDIER.riseTicks / 2).layers[0];
  assert.ok(mid.clip === "death" && mid.time > 0.3 && mid.time < LEN.death - 0.3, `일어나는 중 ${mid.time}`);
  // sim 이 다시 세우는 틱에 동작도 처음 장(서 있는 자세)이고 몸 돌림도 0
  assert.deepEqual(stepTargets([t], 300 + TARGET.respawnTicks), [t.id]);
  const up = soldierPose(t, 300 + TARGET.respawnTicks, LEN, FALL);
  assert.ok(up.layers.find((l) => l.clip === "death").time === 0 && up.turn === 0);
  assert.equal(clip(soldierPose(t, 300 + TARGET.respawnTicks + SOLDIER.fadeTicks, LEN, FALL)), "idle");
  assert.ok(LEN.death / SOLDIER.deathSpeed / TICK_SECONDS < riseStart, "다 눕고 나서 일어난다");
});

test("되쏘는 군인: 쏜 틱부터 shoot 동작, 총구 불꽃은 flashTicks 동안만", () => {
  const t = target({ shoots: true, lastShotTick: 500 });
  const p = soldierPose(t, 500, LEN, FALL);
  assert.equal(clip(p), "shoot");
  assert.ok(p.flash);
  assert.ok(!soldierPose(t, 500 + SOLDIER.flashTicks, LEN, FALL).flash);
  assert.equal(clip(soldierPose(t, 500 + LEN.shoot / TICK_SECONDS + 1, LEN, FALL)), "aim");
  // 맞은 동작이 쏘는 동작보다 먼저
  t.lastHit = { tick: 501, part: "head", dir: [0, 1, 0], point: null };
  assert.equal(soldierPose(t, 503, LEN, FALL).layers[0].clip, "hit_head");
});

test("sim 이 맞은 일(부위, 탄 방향, 자리)을 과녁에 남긴다 (그림의 움찔과 쓰러지는 쪽)", () => {
  const t = target();
  damageTarget(t, "legs", 10, 1, 77, { dir: [0, 1, 0], point: [8, 15, 0.4] });
  assert.deepEqual(t.lastHit, { tick: 77, part: "legs", dir: [0, 1, 0], point: [8, 15, 0.4] });
});

// glb 의 JSON
const gltf = (team) => {
  const b = readFileSync(new URL(`../../assets/soldier_${team}.glb`, import.meta.url));
  return JSON.parse(b.toString("utf8", 20, 20 + b.readUInt32LE(12)));
};

test("군인 파일에 동작 여덟, 쓰러지는 쪽(death_fall, 뒤로), 두 손의 팀 소총과 그 끝의 총구 뼈가 있다 (두 팀)", () => {
  for (const team of ["wolf", "tiger"]) {
    const j = gltf(team);
    const names = j.animations.map((a) => a.name).sort();
    assert.deepEqual(names, ["aim", "death", "hit_chest", "hit_chest_aim", "hit_head", "hit_head_aim", "idle", "shoot"]);
    const rig = j.nodes.find((n) => n.extras?.hodl_kind === "soldier");
    const fall = JSON.parse(rig.extras.death_fall);
    assert.ok(fall[1] < -0.8 && Math.abs(fall[0]) < 0.2, `뒤로 눕는다 ${fall}`);
    assert.ok(j.nodes.some((n) => n.extras?.hodl_gear === "rifle"), "소총");
    assert.ok(!j.nodes.some((n) => n.extras?.hodl_gear === "pistol"), "권총은 없다");
    const muzzle = j.nodes.findIndex((n) => n.name === "muzzle");
    const gun = j.nodes.findIndex((n) => n.name === "gun");
    const spine = j.nodes.findIndex((n) => n.name === "spine_03");
    assert.ok(muzzle >= 0 && j.nodes[gun].children.includes(muzzle) && j.nodes[spine].children.includes(gun), "총구 뼈는 소총 뼈의 자식, 소총 뼈는 몸통 뼈의 자식");
  }
});
