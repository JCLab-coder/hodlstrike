// 쏘는 순간 꾸밈의 계산 (client/src/view/shotfx.js): 총구 불꽃의 모양, 탄피(튀어 나가 튕기고 소리 내고 잠깐 남기),
// 연사 끝의 총구 연기, 개수 상한. sim 을 실제로 돌려 쏜 일로 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { SHOTFX } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { createGame, eyePosition, stepGame } from "../../shared/sim/game.js";
import { burstEnded, createShotFx, ejectShell, flashAt, flashLook, hasShell, noteShotFx, puffAt, puffSmoke, shellAt, shellVelocity, stepShotFx } from "../src/view/shotfx.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const F = SHOTFX;

// 눈 앞 오른쪽 아래에서 오른쪽 위로 내보내는 탄피 (화면의 총 자리 대신)
function fakeEject(st, g, id, tick) {
  const [x, y, z] = eyePosition(g.player);
  ejectShell(st, { kind: id, pos: [x + 0.3, y + 0.4, z - 0.2], vel: shellVelocity(id, [1, 0, 1.6], [0, 0, 0], tick), q0: [0, 0, 0, 1], axis: [0, 1, 0], tick });
}

// main.js 처럼 틱마다: sim 을 돌리고, 쏜 일로 꾸밈을 정하고, 탄피를 날린다. 돌려주는 것: 내보낸 탄피와 소리, 연기를 낸 틱
function run(n, inputs, { slot = null, cues = () => [] } = {}) {
  const g = createGame(plan, 1);
  const st = createShotFx();
  const out = { ejected: [], sounds: [], smokeTicks: [], st, g };
  if (slot) {
    stepGame(g, { yaw: 0, pitch: 0, slot });
    for (let i = 0; i < 90; i++) stepGame(g, { yaw: 0, pitch: 0 });
  }
  for (let i = 0; i < n; i++) {
    const tick = g.tick;
    const events = stepGame(g, { yaw: 0, pitch: 0, ...inputs(i) });
    for (const id of noteShotFx(st, events, cues(i), g.weapon.id, tick)) {
      out.ejected.push({ id, tick, shot: events.some((e) => e.type === "shot") });
      fakeEject(st, g, id, tick);
    }
    if (burstEnded(st, tick)) {
      out.smokeTicks.push(tick);
      puffSmoke(st, [1, 1, 1.5], tick);
    }
    out.sounds.push(...stepShotFx(st, g.boxes, tick).map((s) => ({ ...s, tick })));
  }
  return out;
}

test("총구 불꽃은 쏜 틱으로 정한 그림, 돌림, 크기가 발마다 다르고, flash.ticks 동안만 보인다", () => {
  const looks = Array.from({ length: 30 }, (_, i) => flashLook(100 + i * 6));
  assert.deepEqual(flashLook(106), flashLook(106), "같은 틱이면 같다");
  assert.equal(new Set(looks.map((l) => l.variant)).size, F.flash.variants, "그림 넷을 모두 쓴다");
  for (let i = 1; i < looks.length; i++) assert.ok(looks[i].variant !== looks[i - 1].variant || Math.abs(looks[i].rotation - looks[i - 1].rotation) > 0.2, "이어진 두 발이 똑같지 않다");
  for (const l of looks) assert.ok(Math.abs(l.scale - 1) <= F.flash.sizeJitter + 1e-9);
  assert.equal(flashAt(-0.01), null);
  assert.ok(flashAt(0) && flashAt(F.flash.ticks - 0.01));
  assert.equal(flashAt(F.flash.ticks), null);
});

test("소총과 권총은 쏠 때마다 탄피가 나오고, 칼과 수류탄은 없다", () => {
  const rifle = run(200, (i) => ({ fire: i < 190 }));
  const shots = rifle.g.stats.shots;
  assert.equal(shots, 30);
  assert.equal(rifle.ejected.length, 30);
  assert.ok(rifle.ejected.every((e) => e.shot && e.id === "rifle"));
  const pistol = run(60, (i) => ({ fire: i % 15 === 0 }), { slot: 2 });
  assert.equal(pistol.ejected.length, 4);
  for (const id of ["knife", "frag", "flash", "smoke"]) assert.equal(hasShell(id), false, id);
  const knife = run(80, (i) => ({ fire: i % 30 === 0 }), { slot: 3 });
  assert.equal(knife.g.weapon.id, "knife");
  assert.equal(knife.ejected.length, 0);
  const frag = run(80, (i) => ({ fire: i === 0 }), { slot: 4 });
  assert.equal(frag.ejected.length, 0);
});

test("저격총은 쏜 틱이 아니라 노리쇠를 열 때(boltOpen 소리) 탄피가 나온다", () => {
  const boltAt = 36;
  const r = run(100, (i) => ({ fire: i === 0 }), { slot: 1, cues: (i) => (i === boltAt ? ["boltOpen"] : []) });
  assert.equal(r.g.weapon.id, "sniper");
  assert.equal(r.ejected.length, 1);
  assert.equal(r.ejected[0].shot, false);
});

test("탄피는 튀어 올라 바닥에서 튕기며 소리를 내고(처음 세 번까지), 멈춰 잠깐 남았다가 사라진다", () => {
  const g = createGame(plan, 1);
  const st = createShotFx();
  fakeEject(st, g, "rifle", 0);
  const sh = st.shells[0];
  const z0 = sh.z;
  let top = z0, sounds = [], restTick = null;
  for (let t = 0; t < 600 && st.shells.length; t++) {
    sounds.push(...stepShotFx(st, g.boxes, t));
    if (st.shells[0]) top = Math.max(top, st.shells[0].z);
    if (restTick === null && st.shells[0]?.resting) restTick = t;
    if (!st.shells.length) {
      assert.ok(restTick !== null);
      assert.equal(t - restTick, F.shell.restTicks + F.shell.sinkTicks, "멈춘 뒤 restTicks + sinkTicks 에 사라진다");
    }
  }
  assert.ok(top > z0 + 0.05, `위로 튄다 ${top - z0}`);
  assert.ok(restTick !== null && Math.abs(sh.z - F.shell.radius) < 1e-6, "바닥에 멈췄다");
  assert.ok(sounds.length >= 1 && sounds.length <= F.shell.sound.bounces, `소리 ${sounds.length}`);
  assert.equal(st.shells.length, 0);
  // 가라앉는 동안 그릴 자리는 바닥 아래로
  const s2 = createShotFx();
  fakeEject(s2, g, "pistol", 0);
  let t = 0;
  while (!s2.shells[0].resting) stepShotFx(s2, g.boxes, t++);
  const rt = s2.shells[0].restTick;
  assert.equal(shellAt(s2.shells[0], 1, rt + F.shell.restTicks).sink, 0);
  assert.ok(shellAt(s2.shells[0], 1, rt + F.shell.restTicks + F.shell.sinkTicks / 2).sink > 0.4);
});

test("탄피와 연기는 상한을 넘지 않는다 (오래 쏘아도 가장 오래된 것부터 지운다)", () => {
  const g = createGame(plan, 1);
  const st = createShotFx();
  for (let t = 0; t < 300; t++) {
    fakeEject(st, g, "rifle", t);
    puffSmoke(st, [1, 1, 1], t);
    stepShotFx(st, g.boxes, t);
    assert.ok(st.shells.length <= F.shell.max);
    assert.ok(st.puffs.length <= F.smoke.max);
  }
  assert.equal(st.shells.length, F.shell.max);
  assert.equal(st.shells.at(-1).bornTick, 299, "가장 새것이 남는다");
});

test("총구 연기는 minShots 넘게 이어 쏘고 멈춘 바로 그 틱에 한 번, 한 발 두 발이면 없다", () => {
  const spray = run(120, (i) => ({ fire: i < 30 }));
  assert.equal(spray.smokeTicks.length, 1);
  const F6 = WEAPONS.rifle.fireIntervalTicks;
  assert.equal(spray.smokeTicks[0], spray.st.burst.lastTick + F6 + 1);
  const two = run(120, (i) => ({ fire: i < 8 }));
  assert.equal(two.g.stats.shots, 2);
  assert.equal(two.smokeTicks.length, 0);
  // 연기는 올라가며 커지고 옅어져 ticks 뒤에 없다
  const p = spray.st.puffs[0] ?? { x: 0, y: 0, z: 0, dx: 0, dy: 0, bornTick: 0, rot: 0 };
  const a = puffAt(p, p.bornTick + 5), b = puffAt(p, p.bornTick + 40);
  assert.ok(b.pos[2] > a.pos[2] && b.size > a.size);
  assert.equal(puffAt(p, p.bornTick + F.smoke.ticks), null);
});

test("같은 입력이면 같은 탄피 길이고(게임 시계), sim 의 값은 바꾸지 않는다", () => {
  const a = run(120, (i) => ({ fire: i < 60 })), b = run(120, (i) => ({ fire: i < 60 }));
  assert.deepEqual(a.st.shells, b.st.shells);
  assert.deepEqual(a.sounds, b.sounds);
  const g = createGame(plan, 1);
  stepGame(g, { yaw: 0, pitch: 0, fire: true });
  const before = structuredClone({ player: g.player, recoil: g.recoil, boxes: g.boxes });
  const st = createShotFx();
  fakeEject(st, g, "rifle", 0);
  for (let t = 0; t < 60; t++) stepShotFx(st, g.boxes, t);
  assert.deepEqual({ player: g.player, recoil: g.recoil, boxes: g.boxes }, before);
});
