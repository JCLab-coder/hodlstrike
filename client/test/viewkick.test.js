// 화면에만 나눠 그리는 시점 반동 (client/src/view/viewkick.js): sim 을 실제로 돌려, 그린 시점이 나눠 따라가고,
// 다음 탄이 나가는 틱에는 조준점이 탄 방향과 같고, sim 의 값은 바꾸지 않는지 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { VIEW } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { aimAngles, createGame, stepGame } from "../../shared/sim/game.js";
import { createViewKick, kickSpan, noteViewKick, viewKickOffset } from "../src/view/viewkick.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));

// inputs(i) 대로 n 틱 돌리며 main.js 처럼 틱마다 반동을 적고, 한 틱에 sub 장씩 그린 시점(반동 부분, 라디안)을 모은다.
// 돌려주는 것: 장마다 { t, shown, aim(그 장에서 쏘면 나갈 반동) }, 틱마다 쏜 일
function run(n, inputs, { slot = null, sub = 4 } = {}) {
  const g = createGame(plan, 1);
  const s = createViewKick();
  if (slot) {
    stepGame(g, { yaw: 0, pitch: 0, slot });
    for (let i = 0; i < 90; i++) stepGame(g, { yaw: 0, pitch: 0 });
  }
  const frames = [], shots = [];
  for (let i = 0; i < n; i++) {
    const tick = g.tick;
    const before = { ...g.recoil };
    const aimBefore = aimAngles(g);
    const events = stepGame(g, { yaw: 0, pitch: 0, ...inputs(i) });
    if (events.some((e) => e.type === "shot")) shots.push({ tick, aim: aimBefore, shownBefore: frames.at(-1)?.shown ?? { yaw: 0, pitch: 0 } });
    noteViewKick(s, before, g.recoil, tick);
    for (let k = 1; k <= sub; k++) {
      const alpha = k / sub;
      const off = viewKickOffset(s, tick + alpha);
      const shown = { yaw: before.yaw + (g.recoil.yaw - before.yaw) * alpha + off.yaw, pitch: before.pitch + (g.recoil.pitch - before.pitch) * alpha + off.pitch };
      frames.push({ t: tick + alpha, shown, aim: { yaw: g.recoil.yaw, pitch: g.recoil.pitch } });
    }
  }
  return { g, s, frames, shots };
}

test("나누는 틱 수는 반동이 있는 무기마다 그 무기의 연사 간격 이하이고 2 이상이다 (기획서 4-6 에서 무기마다로)", () => {
  const withRecoil = Object.entries(WEAPONS).filter(([, d]) => d.recoil?.pattern?.length);
  assert.ok(withRecoil.length >= 3);
  for (const [id, d] of withRecoil) {
    const span = kickSpan(d.fireIntervalTicks);
    assert.ok(span >= 2 && span <= d.fireIntervalTicks && span <= VIEW.kickTicks, `${id}: 나누는 틱 ${span}, 연사 간격 ${d.fireIntervalTicks}`);
  }
  // 다른 총은 1단계 그대로 6틱
  assert.equal(kickSpan(WEAPONS.rifle.fireIntervalTicks), VIEW.kickTicks);
});

test("쏜 탄은 늘 쏘기 직전 장의 조준점 그대로 나간다 (소총 연사, 권총, 저격총)", () => {
  for (const [slot, n, fire] of [[null, 80, (i) => i < 60], [2, 80, (i) => i % 15 === 0], [1, 120, (i) => i === 0]]) {
    const { shots } = run(n, (i) => ({ fire: fire(i) }), { slot });
    assert.ok(shots.length >= 1);
    for (const x of shots.slice(1)) {
      // 첫 발은 반동이 없을 때다. 나머지: 직전 장에 그린 반동 = 탄이 쓴 반동
      const recoilYaw = x.aim.yaw, recoilPitch = x.aim.pitch; // yaw, pitch 가 0 이라 aim 이 곧 반동
      assert.ok(Math.abs(x.shownBefore.pitch - recoilPitch) < 1e-12 && Math.abs(x.shownBefore.yaw - recoilYaw) < 1e-12, `틱 ${x.tick}`);
    }
  }
});

test("한 발의 반동은 kickTicks 동안 넘치지 않고 나눠 따라가며, 60Hz 한 장에 반 넘게 들어가지 않는다", () => {
  const { frames } = run(120, (i) => ({ fire: i === 0 }), { slot: 1, sub: 1 }); // 저격총 한 발
  const kickPitch = Math.max(...frames.map((f) => f.aim.pitch));
  assert.ok(kickPitch > 0.03, `${kickPitch}`);
  const steps = frames.slice(1).map((f, k) => f.shown.pitch - frames[k].shown.pitch);
  steps.unshift(frames[0].shown.pitch);
  assert.ok(Math.max(...steps) <= kickPitch * 0.5, `한 장 가장 큰 몫 ${Math.max(...steps) / kickPitch}`);
  for (const f of frames) assert.ok(f.shown.pitch <= f.aim.pitch + 1e-12, "넘치지 않는다");
  // kickTicks 뒤에는 탄 방향과 같다
  for (const f of frames.slice(VIEW.kickTicks)) assert.ok(Math.abs(f.shown.pitch - f.aim.pitch) < 1e-12);
});

test("같은 입력이면 같은 시점이고(게임 시계), sim 의 반동은 바꾸지 않는다", () => {
  const a = run(40, (i) => ({ fire: i < 30 })).frames, b = run(40, (i) => ({ fire: i < 30 })).frames;
  assert.deepEqual(a, b);
  const g = createGame(plan, 1);
  const s = createViewKick();
  const before = { ...g.recoil };
  stepGame(g, { yaw: 0, pitch: 0, fire: true });
  const after = structuredClone(g.recoil);
  noteViewKick(s, before, g.recoil, 0);
  viewKickOffset(s, 0.5);
  assert.deepEqual(g.recoil, after);
});

test("무기를 바꾸고 첫 탄을 쏠 수 있을 때까지(drawTicks)도 나눠 그리기가 끝나 있다", () => {
  for (const def of Object.values(WEAPONS)) assert.ok(def.drawTicks >= VIEW.kickTicks, `${def.id ?? def.name} drawTicks ${def.drawTicks}`);
});
