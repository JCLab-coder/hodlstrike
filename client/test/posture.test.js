// 앉기(C)와 자세에 따른 퍼짐을 시험한다. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { MOVE, PLAYER, POSTURE, TICK_RATE } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { bodyHeight, createPlayer, eyeHeight, isCrouched, posture, stepPlayer } from "../../shared/sim/player.js";
import { shotSpread } from "../../shared/sim/weapon.js";
import { aimDirection, createGame, eyePosition, stepGame } from "../../shared/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const CROUCH_TICKS = Math.round(PLAYER.crouchSeconds * TICK_RATE);
const NORTH = { yaw: 0, pitch: 0 };

function run(p, ticks, input, boxes = []) {
  for (let i = 0; i < ticks; i++) stepPlayer(p, { ...NORTH, ...input }, boxes);
}

// ------------------------------------------------------------ 앉기

test("C 를 누르면 crouchSeconds 동안 앉아 눈높이와 몸 높이가 낮아지고, 떼면 다시 선다", () => {
  const p = createPlayer(5, 5, 0);
  assert.equal(eyeHeight(p), PLAYER.eyeHeight);
  assert.equal(bodyHeight(p), PLAYER.height);
  run(p, 1, { crouch: true });
  assert.ok(eyeHeight(p) < PLAYER.eyeHeight && eyeHeight(p) > PLAYER.crouchEyeHeight, "한 틱 만에 다 앉지 않는다");
  run(p, CROUCH_TICKS, { crouch: true });
  assert.equal(p.crouch, 1);
  assert.ok(near(eyeHeight(p), PLAYER.crouchEyeHeight));
  assert.ok(near(bodyHeight(p), PLAYER.crouchHeight));
  run(p, CROUCH_TICKS + 1, {});
  assert.equal(p.crouch, 0);
  assert.equal(eyeHeight(p), PLAYER.eyeHeight);
});

test("앉으면 crouchSpeed 로 천천히 움직인다 (Shift 걷기보다도 느리다)", () => {
  const speedOver1s = (input) => {
    const p = createPlayer(0, 0, 0);
    run(p, CROUCH_TICKS, { crouch: input.crouch });
    run(p, 30, input); // 속도가 붙을 때까지
    const y0 = p.y;
    run(p, TICK_RATE, input);
    return p.y - y0;
  };
  assert.ok(near(speedOver1s({ forward: true, crouch: true }), MOVE.crouchSpeed, 1e-6));
  assert.ok(near(speedOver1s({ forward: true, crouch: true, walk: true }), MOVE.crouchSpeed, 1e-6));
  assert.ok(near(speedOver1s({ forward: true }), MOVE.runSpeed, 1e-6));
  assert.ok(MOVE.crouchSpeed < MOVE.walkSpeed);
});

// 북쪽 y 3~5 에 걸친 들보. 바닥에서 1.4m 부터 막혀 있어 앉아야(1.15m) 지나간다.
const BEAM = { cx: 0, cy: 4, hx: 2, hy: 1, yaw: 0, zMin: 1.4, zMax: 2.0 };

test("서서는 낮은 들보 밑을 못 지나가고, 앉으면 지나간다", () => {
  const stand = createPlayer(0, 0, 0);
  run(stand, 120, { forward: true }, [BEAM]);
  assert.ok(near(stand.y, BEAM.cy - BEAM.hy - PLAYER.radius, 1e-6), `서서 y=${stand.y}`);
  const low = createPlayer(0, 0, 0);
  run(low, CROUCH_TICKS, { crouch: true }, [BEAM]);
  run(low, 4 * TICK_RATE, { forward: true, crouch: true }, [BEAM]); // 앉은 걸음 1.6m/s 로 4초
  assert.ok(low.y > BEAM.cy + BEAM.hy + PLAYER.radius, `앉아서 y=${low.y}`);
});

test("머리 위가 막혀 있으면 C 를 떼도 일어서지 못하고, 빠져나오면 일어선다", () => {
  // 앉아서 들보 밑 한가운데(y 4)까지 걸어 들어가 멈춘다
  const p = createPlayer(0, 0, 0);
  run(p, CROUCH_TICKS, { crouch: true }, [BEAM]);
  let guard = 0;
  while (p.y < BEAM.cy && guard++ < 1000) run(p, 1, { forward: true, crouch: true }, [BEAM]);
  run(p, 30, { crouch: true }, [BEAM]);
  assert.ok(Math.abs(p.y - BEAM.cy) < 0.1, `y=${p.y}`);
  // C 를 떼도 들보 밑에서는 일어서지 못한다
  run(p, 60, {}, [BEAM]);
  assert.ok(bodyHeight(p) <= BEAM.zMin + 1e-9, `몸 높이 ${bodyHeight(p)}`);
  assert.ok(isCrouched(p), "아직 앉아 있다");
  // 들보 밖(y 5 + 반지름 너머)으로 앉은 채 걸어 나오면 일어선다
  run(p, 3 * TICK_RATE, { forward: true }, [BEAM]);
  assert.ok(p.y > BEAM.cy + BEAM.hy + PLAYER.radius, `y=${p.y}`);
  run(p, CROUCH_TICKS + 1, {}, [BEAM]);
  assert.equal(p.crouch, 0);
});

test("앉아도 벽과 상자는 그대로 막고, 앉은 채 점프도 된다", () => {
  const wall = { cx: 0, cy: 3, hx: 2, hy: 0.1, yaw: 0, zMin: 0, zMax: 4 };
  const p = createPlayer(0, 0, 0);
  run(p, CROUCH_TICKS, { crouch: true }, [wall]);
  run(p, 180, { forward: true, crouch: true }, [wall]);
  assert.ok(near(p.y, 3 - 0.1 - PLAYER.radius, 1e-6));
  run(p, 1, { crouch: true, jump: true }, [wall]);
  run(p, 5, { crouch: true }, [wall]);
  assert.ok(p.z > 0 && !p.grounded);
});

test("게임 안에서 앉으면 쏘는 눈 높이도 낮아진다", () => {
  const g = createGame(plan);
  for (let i = 0; i < CROUCH_TICKS; i++) stepGame(g, { ...NORTH, crouch: true });
  assert.ok(near(eyePosition(g.player)[2], g.player.z + PLAYER.crouchEyeHeight));
});

// ------------------------------------------------------------ 자세

test("자세는 몸의 상태로 정한다: 공중이면 점프, 반 넘게 앉으면 앉기, 그 밖에는 땅 위 속도로 서기, 걷기, 달리기", () => {
  const p = createPlayer(0, 0, 0);
  assert.equal(posture(p), "stand");
  run(p, 30, { forward: true, walk: true });
  assert.equal(posture(p), "walk");
  run(p, 30, { forward: true });
  assert.equal(posture(p), "run");
  run(p, 1, { forward: true, jump: true });
  assert.equal(posture(p), "jump");
  const c = createPlayer(0, 0, 0);
  run(c, Math.ceil(CROUCH_TICKS / 2), { crouch: true });
  assert.equal(posture(c), "crouch");
  run(c, 30, { crouch: true, forward: true });
  assert.equal(posture(c), "crouch", "앉아서 움직여도 앉기");
  // 속도 경계
  assert.equal(posture({ grounded: true, crouch: 0, vx: 0, vy: POSTURE.standMaxSpeed - 0.01 }), "stand");
  assert.equal(posture({ grounded: true, crouch: 0, vx: 0, vy: MOVE.walkSpeed }), "walk");
  assert.equal(posture({ grounded: true, crouch: 0, vx: 0, vy: MOVE.runSpeed }), "run");
});

test("자세별 퍼짐 = 쌓인 퍼짐 × scale + add (숫자로)", () => {
  const def = { spread: { posture: { stand: { scale: 1, add: 0 }, run: { scale: 1, add: 0.03 }, crouch: { scale: 0.6, add: 0 }, jump: { scale: 1.5, add: 0.08 } } }, scope: null };
  assert.ok(near(shotSpread(def, 0.01, "stand", false), 0.01));
  assert.ok(near(shotSpread(def, 0.01, "run", false), 0.04));
  assert.ok(near(shotSpread(def, 0.01, "crouch", false), 0.006));
  assert.ok(near(shotSpread(def, 0.01, "jump", false), 0.095));
  // 조준경: 확대하지 않으면 unscopedSpread 보다 작지 않다
  const scoped = { ...def, scope: { unscopedSpread: 0.08 } };
  assert.ok(near(shotSpread(scoped, 0.001, "crouch", false), 0.08));
  assert.ok(near(shotSpread(scoped, 0.001, "crouch", true), 0.0006));
});

test("총마다 첫 발 퍼짐이 앉기 < 서기 < 걷기 < 달리기 < 점프 순이다", () => {
  for (const [id, def] of Object.entries(WEAPONS)) {
    if (def.kind !== "gun") continue;
    const at = (s) => shotSpread(def, def.spread.base, s, true);
    const order = ["crouch", "stand", "walk", "run", "jump"].map(at);
    for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `${id}: ${order.join(" < ")}`);
  }
  // 권총은 움직이며 쏴도 소총보다 덜 퍼진다
  for (const s of ["walk", "run"]) {
    assert.ok(shotSpread(WEAPONS.pistol, WEAPONS.pistol.spread.base, s, false) < shotSpread(WEAPONS.rifle, WEAPONS.pistol.spread.base, s, false), s);
  }
});

// 10m 앞 남쪽 담에 자세 하나로 10발을 쏴서 탄 자국을 모은다. 탄 자국은 그 발의 조준(반동 포함)에서 벗어난 각도라
// 반동은 빼고 퍼짐만 본다.
function deviations(stance, seed = 1, def = "rifle") {
  const g = createGame(plan, seed);
  Object.assign(g.player, { x: 6.5, y: 10.05 });
  const base = { yaw: Math.PI, pitch: 0 };
  const move = {
    stand: {},
    walk: { left: true, walk: true },
    run: { left: true },
    crouch: { crouch: true },
    jump: { jump: true },
  }[stance];
  if (def !== "rifle") {
    stepGame(g, { ...base, slot: 2 });
    while (g.tick < g.weapon.drawEndTick) stepGame(g, base);
  }
  // 자세를 갖춘다 (속도가 붙고, 다 앉고)
  for (let i = 0; i < 30; i++) stepGame(g, { ...base, ...move, jump: false });
  const out = [];
  let guard = 0;
  while (out.length < 10 && guard++ < 3000) {
    // 좌우로 오가며 담 앞에 머문다
    const sway = stance === "walk" || stance === "run" ? (Math.floor(guard / 40) % 2 ? { left: false, right: true } : {}) : {};
    // 바라는 자세일 때만 당긴다 (좌우를 바꾸는 순간에는 느려져 서기, 걷기가 된다)
    const want = posture(g.player) === stance;
    const pull = WEAPONS[g.weapon.id].semiAuto ? guard % 2 === 0 : true;
    for (const e of stepGame(g, { ...base, ...move, ...sway, jump: stance === "jump" && g.player.grounded, fire: want && pull })) {
      if (e.type !== "shot") continue;
      const a = aimDirection(e.aim.yaw, e.aim.pitch);
      out.push({ posture: e.posture, angle: Math.acos(Math.min(1, e.dir.reduce((s, v, i) => s + v * a[i], 0))) });
    }
  }
  return out;
}

test("10m 앞 벽에 10발: 쏜 발은 모두 그 자세로 쏘였고, 뛰며 쏜 탄은 서서 쏜 탄보다 2배 넘게 넓게 퍼진다", () => {
  for (const seed of [1, 2, 3]) {
    const avg = {};
    for (const stance of ["stand", "walk", "run", "jump", "crouch"]) {
      const d = deviations(stance, seed);
      assert.equal(d.length, 10, `${stance} 10발`);
      assert.ok(d.every((x) => x.posture === stance), `${stance}: ${d.map((x) => x.posture).join(",")}`);
      avg[stance] = d.reduce((s, x) => s + x.angle, 0) / d.length;
    }
    assert.ok(avg.run > 2 * avg.stand, `seed ${seed}: 달리기 ${avg.run} 서기 ${avg.stand}`);
    assert.ok(avg.jump > avg.run && avg.run > avg.walk && avg.walk > avg.stand, `seed ${seed}: ${JSON.stringify(avg)}`);
    assert.ok(avg.crouch < avg.stand, `seed ${seed}: 앉기 ${avg.crouch} 서기 ${avg.stand}`);
  }
});
