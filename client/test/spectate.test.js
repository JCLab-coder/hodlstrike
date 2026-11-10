// 죽은 뒤 구경의 고르기 (기획서 4-5, src/view/spectate.js): 같은 팀 산 사람만, 자리 번호 차례로 돌고, 상대는 고르지 않는다
import { test } from "node:test";
import assert from "node:assert/strict";
import { EYE_BELOW_TOP, createSpectate, nextTarget, spectatePool, spectatePose } from "../src/view/spectate.js";

const others = [
  { id: 7, team: "wolf", dead: false, x: 1, y: 2, z: 0, h: 1.8, yaw: 0.5, pitch: -0.1 },
  { id: 3, team: "wolf", dead: false, x: 0, y: 0, z: 0, h: 1.15, yaw: 0, pitch: 0 },
  { id: 5, team: "wolf", dead: true, x: 0, y: 0, z: 0, h: 1.8, yaw: 0, pitch: 0 },
  { id: 4, team: "tiger", dead: false, x: 0, y: 0, z: 0, h: 1.8, yaw: 0, pitch: 0 },
];

test("고를 수 있는 사람은 같은 팀 산 사람, 자리 번호 차례", () => {
  assert.deepEqual(spectatePool(others, "wolf"), [3, 7]);
  assert.deepEqual(spectatePool(others, "tiger"), [4]);
});

test("왼쪽, 오른쪽 버튼 50번에 상대는 0번, 끝에서 처음으로 돈다", () => {
  const s = createSpectate();
  const me = { x: 9, y: 9, z: 0, yaw: 0 };
  const seen = new Set();
  for (let i = 0; i < 50; i++) {
    s.press(i % 3 ? 1 : -1);
    const v = s.frame(others, "wolf", me);
    seen.add(v.target);
  }
  assert.deepEqual([...seen].sort(), [3, 7]);
  assert.equal(nextTarget([3, 7], 7, 1), 3);
  assert.equal(nextTarget([3, 7], 3, -1), 7);
});

test("눈높이는 몸 높이 - 0.1m (앉아도 sim 과 같다), 같은 팀이 없으면 내려다본다", () => {
  assert.equal(EYE_BELOW_TOP.toFixed(3), "0.100");
  assert.equal(spectatePose(others[1]).z.toFixed(3), "1.050");
  const v = createSpectate().frame(others.filter((o) => o.team === "tiger"), "wolf", { x: 1, y: 1, z: 0, yaw: 0 });
  assert.equal(v.overhead, true);
  assert.ok(v.pose.z >= 7 && v.pose.pitch < -1.5);
});
