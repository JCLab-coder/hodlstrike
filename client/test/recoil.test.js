// 반동 패턴: 연사하면 수치표의 패턴대로 시점이 튀고, 마우스를 패턴만큼 반대로 끌면 상쇄되고, 멈추면 천천히 돌아온다.
// 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { TARGET } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { createRecoil, kick, recover } from "../../shared/sim/recoil.js";
import { createGame, stepGame, eyePosition } from "../../shared/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const RIFLE = WEAPONS.rifle;
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;
const HEAD_Z = (TARGET.parts.head.z[0] + TARGET.parts.head.z[1]) / 2;

// 패턴 앞 n 칸을 더한 어긋남 { yaw, pitch } (yaw 는 왼쪽이 + 라 오른쪽 칸을 뺀다)
function patternSum(pattern, n) {
  const r = { yaw: 0, pitch: 0 };
  for (let i = 0; i < n; i++) {
    const [right, up] = pattern[Math.min(i, pattern.length - 1)];
    r.yaw -= right;
    r.pitch += up;
  }
  return r;
}

// 방아쇠를 누른 채 n 발 쏜다. compensate 면 쏜 발 수만큼 패턴을 거꾸로 더해 마우스를 끌어내린다.
// 쏜 발마다 일을 돌려준다.
function spray(g, n, base, compensate, def = RIFLE) {
  const shots = [];
  while (shots.length < n) {
    const off = compensate ? patternSum(def.recoil.pattern, shots.length) : { yaw: 0, pitch: 0 };
    for (const e of stepGame(g, { fire: true, yaw: base.yaw - off.yaw, pitch: base.pitch - off.pitch })) {
      if (e.type === "shot") shots.push(e);
      if (e.type === "hit") shots.at(-1).hitEvent = e;
    }
  }
  return shots;
}

function setup(x, y, seed = 1) {
  const g = createGame(plan, seed);
  Object.assign(g.player, { x, y });
  return g;
}

// ------------------------------------------------------------ 계산 (숫자로)

test("kick: 패턴 칸만큼 튀고, 다 쓰면 마지막 칸을 되풀이한다", () => {
  const r = createRecoil();
  const pattern = [[0, 0.01], [0.02, 0.005]];
  kick(r, pattern);
  assert.deepEqual(r, { yaw: 0, pitch: 0.01, shots: 1 });
  kick(r, pattern);
  assert.ok(near(r.yaw, -0.02) && near(r.pitch, 0.015) && r.shots === 2, JSON.stringify(r));
  kick(r, pattern);
  assert.ok(near(r.yaw, -0.04) && near(r.pitch, 0.02) && r.shots === 3, JSON.stringify(r));
  kick(r, []);
  assert.equal(r.shots, 3, "빈 패턴은 튀지 않는다");
});

test("recover: 어긋남의 크기를 틱마다 정해진 양만큼 줄이고, 다 돌아오면 패턴을 처음부터", () => {
  const r = { yaw: -0.03, pitch: 0.04, shots: 5 }; // 크기 0.05
  recover(r, 0.01);
  assert.ok(near(r.yaw, -0.024) && near(r.pitch, 0.032), JSON.stringify(r)); // 크기 0.04, 방향 그대로
  assert.equal(r.shots, 5);
  for (let i = 0; i < 3; i++) recover(r, 0.01);
  assert.ok(near(Math.hypot(r.yaw, r.pitch), 0.01));
  recover(r, 0.01);
  assert.deepEqual(r, { yaw: 0, pitch: 0, shots: 0 });
});

// ------------------------------------------------------------ 게임 안에서

test("소총을 연사하면 발마다 패턴을 더한 만큼 조준이 옮겨 간다: 처음 8발은 곧게 위로, 그다음은 좌우로", () => {
  const g = setup(6.5, 10.05);
  const base = { yaw: Math.PI, pitch: 0 }; // 남쪽 담을 본다
  const shots = spray(g, 30, base, false);
  shots.forEach((e, n) => {
    const want = patternSum(RIFLE.recoil.pattern, n);
    assert.ok(near(e.aim.yaw, base.yaw + want.yaw) && near(e.aim.pitch, base.pitch + want.pitch), `${n + 1}번째 발`);
  });
  // 처음 8발 동안은 좌우로 안 움직이고 위로만 오른다
  for (let n = 1; n <= 8; n++) {
    assert.ok(near(shots[n].aim.yaw, base.yaw), `${n + 1}번째 발 좌우`);
    assert.ok(shots[n].aim.pitch > shots[n - 1].aim.pitch, `${n + 1}번째 발 위`);
  }
  // 그다음은 좌우 방향이 오른쪽, 왼쪽, 오른쪽, 왼쪽으로 바뀐다 (yaw 가 줄면 오른쪽)
  const turns = [];
  for (let n = 9; n < 30; n++) {
    const d = Math.sign(shots[n].aim.yaw - shots[n - 1].aim.yaw);
    if (d !== 0 && d !== turns.at(-1)) turns.push(d);
  }
  assert.deepEqual(turns, [-1, 1, -1, 1]);
  // 30발 뒤 시점은 패턴 전체만큼 올라가 있다
  near(g.recoil.pitch, patternSum(RIFLE.recoil.pattern, 30).pitch);
});

test("마우스를 패턴만큼 반대로 끌어내리면 상쇄되어 쏘는 곳이 제자리에 머문다", () => {
  const g = setup(6.5, 10.05);
  const base = { yaw: Math.PI, pitch: 0 };
  const shots = spray(g, 30, base, true);
  for (const [n, e] of shots.entries()) {
    assert.ok(near(e.aim.yaw, base.yaw, 1e-12) && near(e.aim.pitch, base.pitch, 1e-12), `${n + 1}번째 발 (${e.aim.yaw}, ${e.aim.pitch})`);
  }
  // 반동 자체는 그대로 쌓였다 (상쇄는 마우스가 한 것)
  assert.ok(g.recoil.pitch > 0.1);
});

test("누르고 연사하는 동안에는 돌아오지 않고, 놓으면 틱마다 recoverPerTick 만큼 돌아와 원래 자리가 된다", () => {
  const g = setup(6.5, 10.05);
  const base = { yaw: Math.PI, pitch: 0 };
  spray(g, 10, base, false);
  const top = patternSum(RIFLE.recoil.pattern, 10);
  assert.ok(near(g.recoil.pitch, top.pitch) && near(g.recoil.yaw, top.yaw), "쏘는 동안 줄지 않았다");
  // 누른 채 다음 발을 기다리는 동안도 줄지 않는다
  while (g.tick < g.weapon.nextFireTick) stepGame(g, { ...base, fire: true });
  assert.ok(near(g.recoil.pitch, top.pitch));
  const len = () => Math.hypot(g.recoil.yaw, g.recoil.pitch);
  const before = len();
  stepGame(g, { ...base });
  assert.ok(near(len(), before - RIFLE.recoil.recoverPerTick), "한 틱에 recoverPerTick 만큼");
  const ticks = Math.ceil(before / RIFLE.recoil.recoverPerTick);
  for (let i = 0; i < ticks; i++) stepGame(g, { ...base });
  assert.deepEqual({ ...g.recoil }, { yaw: 0, pitch: 0, shots: 0 });
  // 다시 쏘면 패턴 첫 칸부터
  spray(g, 1, base, false);
  assert.ok(near(g.recoil.pitch, RIFLE.recoil.pattern[0][1]));
});

test("소총으로 10m 앞 과녁 머리를 10발 연사하면, 반동을 끌어내렸을 때 8발 이상 머리에 맞고 안 끌면 거의 안 맞는다", () => {
  const T = [17.5, 9.0]; // target_03, 샛골목 문 너머
  const run = (compensate, seed) => {
    const g = setup(7.5, 9.0, seed);
    const [ex, ey, ez] = eyePosition(g.player);
    const base = { yaw: Math.atan2(-(T[0] - ex), T[1] - ey), pitch: Math.atan2(HEAD_Z - ez, Math.hypot(T[0] - ex, T[1] - ey)) };
    // 머리에 맞아 쓰러지면 다음 발이 뒤 담에 맞으니, 한 발마다 과녁을 다시 세운다
    const t = g.targets.find((x) => x.id === "target_03");
    let heads = 0;
    const shots = [];
    for (let i = 0; i < 10; i++) {
      Object.assign(t, { up: true, hp: TARGET.hp });
      const before = shots.length;
      while (shots.length === before) {
        const off = compensate ? patternSum(RIFLE.recoil.pattern, shots.length) : { yaw: 0, pitch: 0 };
        for (const e of stepGame(g, { fire: true, yaw: base.yaw - off.yaw, pitch: base.pitch - off.pitch })) {
          if (e.type === "shot") shots.push(e);
          if (e.type === "hit" && e.part === "head") heads += 1;
        }
      }
    }
    return heads;
  };
  for (const seed of [1, 2, 3]) {
    const pulled = run(true, seed);
    const loose = run(false, seed);
    assert.ok(pulled >= 8, `seed ${seed}: 끌어내림 ${pulled}/10`);
    assert.ok(loose <= 3, `seed ${seed}: 안 끎 ${loose}/10`);
  }
});

test("저격총은 한 발에 크게 튀고, 다음 발을 쏠 수 있을 때까지는 다 돌아온다", () => {
  const g = setup(6.5, 10.05);
  stepGame(g, { slot: 1, yaw: Math.PI, pitch: 0 });
  while (g.tick < g.weapon.drawEndTick) stepGame(g, { yaw: Math.PI, pitch: 0 });
  stepGame(g, { fire: true, yaw: Math.PI, pitch: 0 });
  const [right, up] = WEAPONS.sniper.recoil.pattern[0];
  assert.ok(near(g.recoil.pitch, up) && near(g.recoil.yaw, -right));
  while (g.tick <= g.weapon.nextFireTick) stepGame(g, { yaw: Math.PI, pitch: 0 });
  assert.deepEqual({ ...g.recoil }, { yaw: 0, pitch: 0, shots: 0 });
});

test("칼은 튀지 않는다", () => {
  const g = setup(6.5, 10.05);
  stepGame(g, { slot: 3, yaw: Math.PI, pitch: 0 });
  while (g.tick < g.weapon.drawEndTick) stepGame(g, { yaw: Math.PI, pitch: 0 });
  for (let i = 0; i < 60; i++) stepGame(g, { fire: true, yaw: Math.PI, pitch: 0 });
  assert.deepEqual({ ...g.recoil }, { yaw: 0, pitch: 0, shots: 0 });
});

// ------------------------------------------------------------ 총마다

// 총을 꺼내 들고, 가장 빠르게(반자동은 한 틱씩 떼었다 당기며) shots 발을 쏜다.
// 쏜 틱마다 그 틱 앞뒤의 반동과 그 발이 패턴의 몇째 칸이었는지, 쏘지 않은 틱마다 앞뒤 반동을 모은다.
function fireGun(id, shots, inputFor = () => ({})) {
  const g = setup(6.5, 10.05);
  const def = WEAPONS[id];
  const base = { yaw: Math.PI, pitch: 0 };
  // 그 무기가 될 때까지 같은 칸을 누른다 (주무기 칸은 참매, 수리, 제비 셋, 기획서 4-6)
  for (let k = 0; k < 4 && g.weapon.id !== id; k++) stepGame(g, { ...base, slot: def.slot });
  while (g.tick < g.weapon.drawEndTick) stepGame(g, base);
  const kicks = [];
  const waits = [];
  let pull = true;
  let guard = 0;
  while (kicks.length < shots && guard++ < 5000) {
    const before = { ...g.recoil };
    const fire = def.semiAuto ? pull : true;
    pull = !pull;
    const ev = stepGame(g, { ...base, ...inputFor(g, base), fire });
    const shot = ev.find((e) => e.type === "shot");
    if (shot) kicks.push({ before, after: { ...g.recoil }, aim: shot.aim });
    else waits.push({ before, after: { ...g.recoil }, fire });
  }
  return { g, def, base, kicks, waits };
}

const GUNS = Object.entries(WEAPONS).filter(([, d]) => d.kind === "gun").map(([id]) => id);

test("총마다: 쏜 발마다 튄 양이 수치표 패턴의 그 칸과 같고, 놓은 틱마다 recoverPerTick 만큼 돌아온다", () => {
  assert.deepEqual(GUNS.sort(), ["pistol", "rifle", "smg", "sniper"]);
  for (const id of GUNS) {
    const { def, kicks, waits } = fireGun(id, Math.min(WEAPONS[id].magSize, 12));
    const pattern = def.recoil.pattern;
    for (const [n, k] of kicks.entries()) {
      const [right, up] = pattern[Math.min(k.before.shots, pattern.length - 1)];
      assert.ok(near(k.after.yaw - k.before.yaw, -right, 1e-12) && near(k.after.pitch - k.before.pitch, up, 1e-12), `${id} ${n + 1}번째 발`);
      assert.equal(k.after.shots, k.before.shots + 1);
    }
    // 방아쇠를 놓은 틱(반자동의 사이)에는 돌아오고, 누른 채 기다린 틱(연사)에는 그대로다
    for (const w of waits) {
      const a = Math.hypot(w.before.yaw, w.before.pitch);
      const b = Math.hypot(w.after.yaw, w.after.pitch);
      if (!w.fire) assert.ok(near(b, Math.max(0, a - def.recoil.recoverPerTick), 1e-12), `${id} 놓은 틱: ${a} → ${b}`);
    }
    if (!def.semiAuto) assert.ok(waits.filter((w) => w.fire).every((w) => near(w.after.pitch, w.before.pitch, 1e-12)), `${id} 누른 채 기다린 틱`);
  }
});

test("총마다: 마우스를 반동만큼 내리면 쏘는 곳이 제자리이고, 안 내리면 위로 오른다", () => {
  for (const id of GUNS) {
    const n = Math.min(WEAPONS[id].magSize, 6);
    const pulled = fireGun(id, n, (g, base) => ({ yaw: base.yaw - g.recoil.yaw, pitch: base.pitch - g.recoil.pitch }));
    for (const k of pulled.kicks) assert.ok(near(k.aim.yaw, Math.PI, 1e-12) && near(k.aim.pitch, 0, 1e-12), `${id} 끌어내림`);
    const loose = fireGun(id, n);
    assert.ok(loose.kicks.at(-1).after.pitch > 0, `${id}: 안 내리면 오른다`);
  }
});

test("총마다: 다 돌아오면 패턴이 첫 칸부터 다시 시작한다", () => {
  for (const id of GUNS) {
    const { g, def, base } = fireGun(id, 3);
    const len = Math.hypot(g.recoil.yaw, g.recoil.pitch);
    for (let i = 0; i < Math.ceil(len / def.recoil.recoverPerTick) + 1; i++) stepGame(g, base);
    assert.deepEqual({ ...g.recoil }, { yaw: 0, pitch: 0, shots: 0 }, id);
    while (g.tick < g.weapon.nextFireTick) stepGame(g, base);
    stepGame(g, { ...base, fire: true });
    assert.ok(near(g.recoil.pitch, def.recoil.pattern[0][1], 1e-12), `${id}: ${g.recoil.pitch}`);
  }
});
