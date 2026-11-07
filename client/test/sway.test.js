// 손과 총의 흔들림 (client/src/view/sway.js): sim 을 실제로 돌리며 흔들림이 몸을 따라 움직이는지, 게임 시계로 흐르는지,
// sim 의 값을 바꾸지 않는지 본다. 크기 숫자는 config.js 의 VIEWMODEL.sway.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { VIEWMODEL } from "../src/config.js";
import { createGame, stepGame } from "../../shared/sim/game.js";
import { createSway, stepSway, swayAt } from "../src/view/sway.js";

const mapPlan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
// 흔들림에는 벽이 필요 없다. 담, 건물, 상자, 문을 뺀 빈 마당에서 오래 걷는다 (과녁도 빼 되쏘지 않게)
const plan = { ...mapPlan, walls: [], buildings: [], crates: [], doors: [], windows: [], targets: [] };
const S = VIEWMODEL.sway;

// 시작 자리(마당)에서 inputs(tick) 대로 n 틱 돌리며 틱마다 흔들림을 넘긴다. 돌려주는 것: 틱마다 흔들림
function run(n, inputs, setup) {
  const g = createGame(plan, 1);
  setup?.(g);
  const s = createSway();
  const out = [];
  for (let i = 0; i < n; i++) {
    const tick = g.tick;
    stepGame(g, { yaw: g.player.yaw, pitch: 0, ...inputs(i, g) });
    out.push(structuredClone(stepSway(s, g.player, g.recoil, tick)));
  }
  return { g, s, out };
}

const range = (xs) => Math.max(...xs) - Math.min(...xs);
const upRange = (out, from = 60) => range(out.slice(from).map((o) => o.pos[1]));
const sideRange = (out, from = 60) => range(out.slice(from).map((o) => o.pos[0]));

test("그냥 움직이면 크게, Shift 로 천천히 걷거나 앉아 걸으면 작게 흔들린다 (빠르기에 비례, 앉으면 더 작게)", () => {
  const go = (extra) => run(150, () => ({ forward: true, ...extra })).out;
  const run5 = go({}), walk = go({ walk: true }), crouch = go({ crouch: true });
  assert.ok(upRange(run5) > upRange(walk) * 1.8, `달리기 ${upRange(run5)} 천천히 ${upRange(walk)}`);
  assert.ok(upRange(walk) > upRange(crouch), `천천히 ${upRange(walk)} 앉아 ${upRange(crouch)}`);
  assert.ok(sideRange(run5) > sideRange(walk) * 1.8);
  // 그냥 움직일 때 아래위 폭은 2 × bobUp 근처 (숨 쉬기는 걸으면 줄어든다)
  assert.ok(Math.abs(upRange(run5) - 2 * S.bobUp) < 0.004, `${upRange(run5)}`);
});

test("한 걸음마다 아래위 한 번, 두 걸음마다 좌우 한 번 흔들린다", () => {
  const { g, out } = run(240, () => ({ forward: true }));
  const ups = out.slice(60).map((o) => o.pos[1]);
  const sides = out.slice(60).map((o) => o.pos[0]);
  const lows = ups.filter((v, i) => i > 0 && i < ups.length - 1 && v < ups[i - 1] && v <= ups[i + 1]).length;
  const crossings = sides.filter((v, i) => i > 0 && Math.sign(v) !== Math.sign(sides[i - 1])).length;
  const steps = (5.0 * 180 / 60) / S.stride; // 180틱 동안 5m/s 로 간 걸음 수
  assert.ok(Math.abs(lows - steps) <= 1, `아래 끝 ${lows} 걸음 ${steps}`);
  assert.ok(Math.abs(crossings - steps) <= 1, `좌우 바뀜 ${crossings}`);
  assert.ok(g.player.grounded);
});

test("멈추면 걸음 흔들림이 금방(키를 놓고 0.3초 안에) 10% 아래로 가라앉는다", () => {
  // 몸이 미끄러져 서는 데 6틱, 흔들림이 따라 가라앉아 모두 17틱쯤 걸린다
  const { s } = run(180 + 18, (i) => ({ forward: i < 180 }));
  assert.ok(s.amp < 0.1, `0.3초 뒤 크기 ${s.amp}`);
});

test("서 있으면 숨 쉬듯 아주 조금 움직인다 (숨 한 번 breathTicks, 아래위 폭 2 × breathUp)", () => {
  const { out } = run(S.breathTicks * 2, () => ({}));
  const ups = out.map((o) => o.pos[1]);
  assert.ok(Math.abs(range(ups) - 2 * S.breathUp) < 0.0002, `${range(ups)}`);
  assert.ok(range(ups) < 0.005, "아주 조금");
});

test("시점을 빨리 돌리면 총이 반대로 늦었다가 따라온다 (늦는 각도는 lagMax 안)", () => {
  let yaw = 0;
  const { out } = run(60, (i, g) => {
    if (i < 10) yaw += 0.05; // 한 틱에 2.9도씩 왼쪽으로
    return { yaw };
  });
  const lag = out.map((o) => o.rot[1]);
  assert.ok(lag[9] < -0.5, `돌리는 중 총구는 오른쪽으로 늦는다 ${lag[9]}`);
  assert.ok(Math.min(...lag) >= -S.lagMax - 1e-9);
  assert.ok(Math.abs(lag[59]) < 0.01, `멈추면 따라온다 ${lag[59]}`);
});

test("점프하면 공중에서 내려가고, 땅에 닿는 틱에 한 번 더 눌렸다 돌아온다", () => {
  const { out, g } = run(150, (i) => ({ jump: i === 5 }));
  const ups = out.map((o) => o.pos[1]);
  const air = Math.min(...ups.slice(10, 40));
  assert.ok(air < -S.airDrop * 0.5, `공중 ${air}`);
  // 땅에 닿은 뒤 짧게 더 내려간다
  const landIdx = out.findIndex((o, i) => i > 10 && ups[i] < air - 0.005);
  assert.ok(landIdx > 0, "착지에서 눌린다");
  assert.ok(Math.abs(ups[149]) < 0.003, `가라앉는다 ${ups[149]}`);
  assert.ok(g.player.grounded);
});

test("앉으면 총 자세가 바뀐다 (crouchPos 만큼 옮겨 가고 crouchRoll 만큼 기운다)", () => {
  const { out } = run(60, () => ({ crouch: true }));
  const last = out.at(-1);
  assert.ok(Math.abs(last.rot[2] - S.crouchRoll) < 0.01, `${last.rot[2]}`);
  assert.ok(Math.abs(last.pos[0] - S.crouchPos[0]) < 0.001);
});

test("연사하면 발마다 조금씩 흔들리며 올라가고(끝 climbMax), 놓으면 가라앉는다", () => {
  const { out } = run(400, (i) => ({ fire: i < 200 }));
  const pitch = out.map((o) => o.rot[0]);
  const yaw = out.map((o) => o.rot[1]);
  assert.ok(pitch[30] > pitch[5], "올라간다");
  assert.ok(Math.max(...pitch.slice(0, 200)) <= S.climbMax + S.breathPitch + 0.01);
  assert.ok(Math.max(...pitch.slice(0, 200)) > S.climbMax * 0.8, `${Math.max(...pitch)}`);
  assert.ok(range(yaw.slice(10, 200)) > 0.1, "좌우로 흔들린다");
  assert.ok(Math.abs(pitch[399]) < S.breathPitch + 0.05, `가라앉는다 ${pitch[399]}`);
});

test("같은 입력이면 늘 같은 흔들림이고(게임 시계), sim 의 값은 바꾸지 않는다", () => {
  const inputs = (i) => ({ forward: i % 50 < 30, walk: i > 100, jump: i === 70, fire: i > 120 && i < 140, yaw: i * 0.01 });
  const a = run(200, inputs).out, b = run(200, inputs).out;
  assert.deepEqual(a, b);
  const g = createGame(plan, 1);
  stepGame(g, { forward: true, yaw: 0, pitch: 0 });
  const before = structuredClone({ player: g.player, recoil: g.recoil });
  const s = createSway();
  for (let i = 0; i < 5; i++) stepSway(s, g.player, g.recoil, i);
  assert.deepEqual({ player: g.player, recoil: g.recoil }, before);
});

test("그릴 때는 두 틱 사이를 잇는다", () => {
  const s = createSway();
  s.outPrev = { pos: [0, 0, 0], rot: [0, 0, 0] };
  s.out = { pos: [0.01, 0.02, 0], rot: [1, 2, 3] };
  const m = swayAt(s, 0.5);
  assert.deepEqual({ pos: m.pos, rot: m.rot }, { pos: [0.005, 0.01, 0], rot: [0.5, 1, 1.5] });
});

test("연사를 놓으면 화면 반동이 돌아오는 몫만큼 총도 함께 내려오고, 반동이 다 돌아오면 곧 제자리다", () => {
  const g = createGame(plan, 1);
  const s = createSway();
  const rows = [];
  for (let i = 0; i < 420; i++) {
    const tick = g.tick;
    stepGame(g, { yaw: 0, pitch: 0, fire: i < 190 }); // 30발
    const o = stepSway(s, g.player, g.recoil, tick);
    rows.push({ i, mag: Math.hypot(g.recoil.yaw, g.recoil.pitch), climb: Math.min(S.climbMax, s.climb * S.climbPerShot) });
  }
  const release = rows.findLast((r) => r.i < 190);
  assert.ok(release.climb > S.climbMax * 0.9, `30발이면 끝까지 ${release.climb}`);
  const half = rows.find((r) => r.i > release.i && r.mag <= release.mag * 0.5);
  assert.ok(half, "반동이 반으로 줄어드는 때가 있다");
  // 반동이 반 남았을 때 총의 들림도 반 근처 (따라가는 시간 상수 climbTicks 만큼 늦을 수 있다)
  assert.ok(half.climb <= release.climb * 0.62 && half.climb >= release.climb * 0.4, `반동 50% 일 때 들림 ${(half.climb / release.climb).toFixed(2)}`);
  const zero = rows.find((r) => r.i > release.i && r.mag === 0);
  const after = rows[zero.i + S.climbTicks * 3];
  assert.ok(after.climb < 0.1, `반동이 다 돌아오고 ${S.climbTicks * 3}틱 뒤 들림 ${after.climb}`);
});
