// 1인칭 손 동작 고르기 (client/src/view/viewmodel.js): 동작 길이가 무기 수치표와 같고, 게임 시계로 흐르고,
// 겹칠 때 정한 대로 넘어가는지 sim 을 실제로 돌려 본다. 소리 진행도는 손 파일(assets/arms_v1.glb)에서 읽는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { VIEWMODEL } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { createGame, stepGame } from "../../shared/sim/game.js";
import { actionTicks, animationAt, chooseAction, createViewmodelState, noteViewmodelEvent, soundCues } from "../src/view/viewmodel.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const glb = readFileSync(new URL("../../assets/arms_v1.glb", import.meta.url));
const armsJson = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
const SOUNDS = armsJson.nodes.find((n) => n.extras?.hodl_kind === "arms").extras.anim_sounds;

// 게임 한 판과 손 동작 상태. step(input) 은 한 틱 돌리고 그 틱의 일과 낸 손 동작 소리를 돌려준다.
function setup() {
  const g = createGame(plan, 1);
  const vm = createViewmodelState();
  const step = (input = {}) => {
    const tick = g.tick;
    const events = stepGame(g, { yaw: 0, pitch: 0, ...input });
    for (const ev of events) noteViewmodelEvent(vm, ev, tick, g.weapon.id);
    return { tick, events, cues: soundCues(vm, g.weapon, tick, SOUNDS) };
  };
  return { g, vm, step };
}

test("동작 길이는 무기 수치표의 시간이다 (빈 탄창 당김만 VIEWMODEL.dryTicks)", () => {
  for (const def of Object.values(WEAPONS)) {
    assert.equal(actionTicks(def, "draw"), def.drawTicks);
    if (def.kind === "gun") {
      assert.equal(actionTicks(def, "reload"), def.reloadTicks);
      assert.equal(actionTicks(def, "reloadEmpty"), def.reloadTicks);
      assert.equal(actionTicks(def, "fire"), def.fireIntervalTicks);
      assert.equal(actionTicks(def, "dry"), VIEWMODEL.dryTicks);
    } else {
      assert.equal(actionTicks(def, def.kind === "melee" ? "swing" : "throw"), def.fireIntervalTicks);
    }
    if (def.kind === "melee") assert.equal(actionTicks(def, "stab"), 60, "찌르기는 1.0초");
  }
});

test("꺼내기 동작은 drawTicks 동안이고, 꺼낸 틱에 손에 든 자세가 된다", () => {
  const { g, vm, step } = setup();
  const { tick } = step({ slot: 2 }); // 권총
  const def = WEAPONS.pistol;
  assert.equal(chooseAction(vm, g.weapon, tick).name, "draw");
  assert.equal(chooseAction(vm, g.weapon, tick + def.drawTicks - 1).name, "draw");
  assert.equal(animationAt(vm, g.weapon, tick + def.drawTicks / 2).cur.progress, 0.5);
  assert.equal(chooseAction(vm, g.weapon, tick + def.drawTicks).name, "hold");
});

test("빈 탄창이면 장전에 노리쇠가 들어가고, 소리가 정한 틱에 탄창 빼기, 끼우기, 노리쇠 차례로 난다", () => {
  const { g, step } = setup();
  g.weapon.ammo = 0;
  const { tick: start } = step({ reload: true });
  const R = WEAPONS.rifle.reloadTicks;
  const heard = [];
  for (let i = 1; i <= R + 2; i++) for (const c of step().cues) heard.push([c, g.tick - 1 - start]);
  const cue = SOUNDS.reloadEmpty_rifle;
  assert.deepEqual(heard, [["magOut", Math.round(cue.magOut * R)], ["magIn", Math.round(cue.magIn * R)], ["bolt", Math.round(cue.bolt * R)]]);
  assert.equal(g.weapon.ammo, WEAPONS.rifle.magSize);
});

test("탄이 남은 장전에는 노리쇠 소리가 없다", () => {
  const { g, vm, step } = setup();
  g.weapon.ammo = 12;
  const { tick: start } = step({ reload: true });
  assert.equal(chooseAction(vm, g.weapon, start + 1).name, "reload");
  const heard = [];
  for (let i = 0; i < WEAPONS.rifle.reloadTicks + 2; i++) heard.push(...step().cues);
  assert.deepEqual(heard, ["magOut", "magIn"]);
});

test("장전 중에는 쏘지 못해 장전 동작이 이어지고, 빈 탄창 소리도 나지 않는다", () => {
  const { g, vm, step } = setup();
  g.weapon.ammo = 0;
  const { tick: start } = step({ reload: true });
  for (let i = 0; i < 30; i++) {
    const r = step({ fire: true });
    assert.ok(!r.events.some((e) => e.type === "shot" || e.type === "dry"));
  }
  assert.equal(chooseAction(vm, g.weapon, g.tick).name, "reloadEmpty");
  assert.equal(chooseAction(vm, g.weapon, g.tick).start, start);
});

test("장전 중 무기를 바꾸면 새 무기의 꺼내기가 처음부터, 앞 무기와 섞지 않는다. 다시 꺼내면 탄창이 그대로다", () => {
  const { g, vm, step } = setup();
  g.weapon.ammo = 5;
  const { tick: start } = step({ reload: true });
  for (let i = 0; i < 40; i++) step();
  animationAt(vm, g.weapon, g.tick); // 장전 중인 모습을 그려 둔다
  const { tick } = step({ slot: 2 });
  const a = animationAt(vm, g.weapon, tick);
  assert.equal(a.weapon, "pistol");
  assert.equal(a.cur.name, "draw");
  assert.equal(a.cur.progress, 0);
  assert.equal(a.prev, null);
  assert.equal(a.weight, 1);
  for (let i = 0; i < WEAPONS.pistol.drawTicks; i++) step();
  step({ slot: 1 });
  for (let i = 0; i < WEAPONS.rifle.drawTicks + 1; i++) step();
  assert.equal(g.weapon.id, "rifle");
  assert.equal(g.weapon.ammo, 5, "장전이 풀려 탄은 그대로");
  assert.equal(chooseAction(vm, g.weapon, g.tick).name, "hold");
  assert.ok(start < tick);
});

test("쏘다가 장전하면 쏘기 동작의 그 순간 자세에서 fadeTicks 동안 섞어 장전으로 넘어간다", () => {
  const { g, vm, step } = setup();
  const { tick: shotTick } = step({ fire: true });
  assert.equal(animationAt(vm, g.weapon, shotTick + 2).cur.name, "fire");
  const { tick: rel } = step({ fire: false, reload: true });
  const F = VIEWMODEL.fadeTicks;
  const weights = [0, 1, 2, F].map((k) => animationAt(vm, g.weapon, rel + k));
  assert.equal(weights[0].cur.name, "reload");
  assert.equal(weights[0].prev.name, "fire");
  assert.equal(weights[0].prev.progress, (rel - shotTick) / WEAPONS.rifle.fireIntervalTicks);
  assert.deepEqual(weights.map((w) => +w.weight.toFixed(4)), [0, +(1 / F).toFixed(4), +(2 / F).toFixed(4), 1]);
  assert.equal(weights[3].prev, null);
});

test("연사하면 쏘기 동작이 발마다 처음부터 다시 돌고, 마지막 발 뒤 fireIntervalTicks 에 손에 든 자세로 돌아간다", () => {
  const { g, vm, step } = setup();
  const shots = [];
  for (let i = 0; i < 40; i++) {
    const r = step({ fire: true });
    if (r.events.some((e) => e.type === "shot")) {
      shots.push(r.tick);
      assert.equal(chooseAction(vm, g.weapon, r.tick).start, r.tick, "발마다 처음부터");
    }
  }
  const F = WEAPONS.rifle.fireIntervalTicks;
  assert.ok(shots.length >= 6);
  const last = shots.at(-1);
  // 그 뒤로는 쏘지 않는다 (방아쇠를 놓는다)
  assert.equal(chooseAction(vm, g.weapon, last + F - 1).name, "fire");
  assert.equal(chooseAction(vm, g.weapon, last + F).name, "hold");
});

test("저격총을 쏘면 노리쇠 열고 닫는 소리가 쏘기 동작(fireIntervalTicks) 안에 난다", () => {
  const { g, step } = setup();
  step({ slot: 1 }); // 소총을 든 채 1 → 저격총
  for (let i = 0; i < WEAPONS.sniper.drawTicks + 1; i++) step();
  const { tick: shot, events } = step({ fire: true });
  assert.ok(events.some((e) => e.type === "shot"));
  const heard = [];
  for (let i = 0; i < WEAPONS.sniper.fireIntervalTicks + 2; i++) for (const c of step().cues) heard.push([c, g.tick - 1 - shot]);
  const cue = SOUNDS.fire_sniper, F = WEAPONS.sniper.fireIntervalTicks;
  assert.deepEqual(heard, [["boltOpen", Math.round(cue.boltOpen * F)], ["boltClose", Math.round(cue.boltClose * F)]]);
});

test("수류탄을 던지면 던지기 동작이 fireIntervalTicks 동안이고 그 안에 안전핀 소리가 난다", () => {
  const { g, vm, step } = setup();
  step({ slot: 4 });
  for (let i = 0; i < WEAPONS.frag.drawTicks + 1; i++) step();
  const { tick } = step({ fire: true });
  assert.equal(chooseAction(vm, g.weapon, tick).name, "throw");
  const heard = [];
  for (let i = 0; i < WEAPONS.frag.fireIntervalTicks; i++) heard.push(...step().cues);
  assert.deepEqual(heard, ["pin"]);
  assert.equal(chooseAction(vm, g.weapon, tick + WEAPONS.frag.fireIntervalTicks).name, "hold");
});

test("빈 탄창으로 당기면 빈 탄창 당김 동작이 dryTicks 동안이다", () => {
  const { g, vm, step } = setup();
  g.weapon.ammo = 0;
  const { tick, events } = step({ fire: true });
  assert.ok(events.some((e) => e.type === "dry"));
  assert.equal(chooseAction(vm, g.weapon, tick).name, "dry");
  assert.equal(chooseAction(vm, g.weapon, tick + VIEWMODEL.dryTicks).name, "hold");
});
