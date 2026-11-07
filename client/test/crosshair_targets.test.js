// 퍼짐이 기획서 표(docs/기획서.md '2-1 더함. 조준선이 벌어지고 모인다')를 따르는지, sim 을 실제로 돌려 본다.
// 자세는 몸을 움직여 만들고(Shift + 앞, 앞, 점프, 앉기), 연사는 방아쇠를 누른 채, 모이는 시간은 틱을 센다.
// 조준선 틈은 이 퍼짐(nextShotSpread)을 그대로 그리므로, 여기가 맞으면 조준선의 각도도 표와 같다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { TICK_RATE } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { posture } from "../../shared/sim/player.js";
import { nextShotSpread } from "../../shared/sim/weapon.js";
import { createGame, stepGame } from "../../shared/sim/game.js";
import { readTargets } from "../../harness/crosshairtargets.mjs";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const T = readTargets();
const DEG = 180 / Math.PI;
const NORTH = { yaw: 0, pitch: 0 };
// 표는 도를 둘째 자리까지 적었다
const close = (got, want, label) => assert.ok(Math.abs(got - want) <= Math.max(0.012, want * 0.02), `${label}: sim ${got.toFixed(3)}° / 표 ${want}°`);

// 무기를 들고 쏘지 않은 채 꺼내기가 끝날 때까지 기다린 게임 (저격총은 확대까지)
function ready(id) {
  const g = createGame(plan, 7);
  const slot = WEAPONS[id].slot;
  const step = (input = {}) => stepGame(g, { ...NORTH, ...input });
  if (id !== "rifle") step({ slot }); // 1번 칸은 한 번 누르면 소총에서 저격총으로
  for (let i = 0; i < 90; i++) step();
  assert.equal(g.weapon.id, id);
  if (id === "sniper") step({ aim: true });
  return { g, step, now: () => nextShotSpread(g.weapon, posture(g.player)) * DEG };
}

for (const id of ["rifle", "pistol", "sniper"]) {
  const t = T[id];
  test(`${WEAPONS[id].name}: 자세마다 퍼짐이 기획서 표와 같다 (몸을 움직여 만든 자세)`, () => {
    const { g, step, now } = ready(id);
    close(now(), t.stand, "서기");
    for (let i = 0; i < 60; i++) step({ crouch: true });
    assert.equal(posture(g.player), "crouch");
    close(now(), t.crouch, "앉기");
    for (let i = 0; i < 40; i++) step();
    // 시작 자리(2, 1.5)에서 북쪽으로 뛰고 남쪽으로 걸어 돌아오면 담과 상자에 닿지 않는다
    for (let i = 0; i < 50; i++) step({ forward: true });
    assert.equal(posture(g.player), "run");
    close(now(), t.run, "뛰기");
    // 뛰다 멈추면 모이는 시간: 서기 퍼짐으로 돌아오기까지
    let n = 0;
    while (now() > t.stand + 1e-6 && n < 200) {
      step();
      n += 1;
    }
    const stop = n / TICK_RATE;
    assert.ok(Math.abs(stop - t.stop) <= 2 / TICK_RATE + 0.02, `뛰다 멈추면 ${stop.toFixed(3)}초 / 표 ${t.stop}초`);
    for (let i = 0; i < 20; i++) step();
    for (let i = 0; i < 60; i++) step({ walk: true, back: true });
    assert.equal(posture(g.player), "walk");
    close(now(), t.walk, "걷기 (Shift)");
    for (let i = 0; i < 40; i++) step();
    // 점프: 공중에서 가장 큰 퍼짐
    step({ jump: true });
    let top = 0;
    for (let i = 0; i < 60; i++) {
      step();
      if (posture(g.player) === "jump") top = Math.max(top, now());
    }
    close(top, t.jump, "점프 (공중에서 가장 큰)");
    if (t.unscoped !== null) {
      step({ aim: true }); // 1단계 → 2단계
      step({ aim: true }); // → 맨눈
      assert.equal(g.weapon.scoped, false);
      close(now(), t.unscoped, "확대 안 함");
    }
  });
}

for (const id of ["rifle", "pistol"]) {
  const t = T[id];
  test(`${WEAPONS[id].name}: 연사로 벌어지는 양과 손 떼고 모이는 시간이 기획서 표와 같다`, () => {
    const { g, step, now } = ready(id);
    const spreads = [];
    const fire = (input) => {
      for (const ev of step(input)) if (ev.type === "shot") spreads.push(ev.spread * DEG);
    };
    // 소총은 누른 채, 권총은 쏠 수 있게 되는 틱에 바로 다시 당긴다 (가장 빨리 누르기)
    const shoot = () => {
      if (id === "rifle") return fire({ fire: true });
      fire({ fire: true });
      fire({});
      while (g.tick < g.weapon.nextFireTick) fire({});
    };
    const checks = t.shots.map((s) => s.n).concat(0);
    while (spreads.length < Math.max(...checks)) shoot();
    for (const s of t.shots) {
      if (s.after) continue;
      close(spreads[s.n - 1], s.deg, `${s.n}발째`);
    }
    const after = t.shots.find((s) => s.after);
    if (after) close(Math.min(t.max, t.stand + after.n * t.step), after.deg, `${after.n}발 뒤 (표의 한 발 양으로)`);
    if (after && spreads.length === after.n) close(now(), after.deg, `${after.n}발 뒤 (조준선)`);
    while (g.weapon.ammo > 0) shoot();
    close(g.weapon.spread * DEG, t.max, "상한");
    // 손 떼고 다시 모이는 시간: 상한에서 서기까지 (다음 발을 쏠 수 있게 된 뒤부터 준다)
    let n = 0;
    const t0 = g.tick;
    while (now() > t.stand + 1e-6 && n < 300) {
      step();
      n += 1;
    }
    const wait = Math.max(0, g.weapon.nextFireTick - t0);
    const back = (n - wait) / TICK_RATE;
    assert.ok(Math.abs(back - t.release) <= 2 / TICK_RATE + 0.02, `손 떼고 ${back.toFixed(3)}초 / 표 ${t.release}초`);
  });
}

test("칼과 수류탄은 퍼짐이 없다 (조준선 대신 점)", () => {
  for (const id of Object.keys(WEAPONS).filter((k) => WEAPONS[k].kind !== "gun")) {
    assert.ok(T[id]?.dot, `${id} 는 표에서 점`);
    const s = WEAPONS[id].spread;
    assert.ok(s.base === 0 && s.max === 0 && Object.values(s.posture).every((p) => p.add === 0), `${id} 퍼짐 0`);
  }
});
