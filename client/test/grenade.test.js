// 수류탄: 포물선과 튕김, 고르기와 던지기, 폭발 범위 피해와 벽 막힘, 섬광 방향, 연기 지속. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { GRENADE, TARGET, TICK_RATE, TICK_SECONDS } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { blastDamage, clearLine, createGrenade, flashStrength, flashWhite, smokeBlocks, smokeState, stepGrenade } from "../src/sim/grenade.js";
import { burst, createGame, eyePosition, stepGame } from "../src/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const { frag: FRAG, flash: FLASH, smoke: SMOKE } = WEAPONS;
const PART_Z = Object.fromEntries(Object.entries(TARGET.parts).map(([k, p]) => [k, (p.z[0] + p.z[1]) / 2]));

const fly = (gr, ticks, boxes = []) => {
  const out = [];
  for (let i = 0; i < ticks; i++) out.push(...stepGrenade(gr, boxes));
  return out;
};

// ------------------------------------------------------------ 날아가기

test("아무것도 없으면 정확한 포물선으로 난다", () => {
  const gr = createGrenade(1, "frag", [0, 0, 10], [3, -2, 5], 0, 999);
  fly(gr, TICK_RATE / 2); // 0.5초
  const t = 0.5;
  assert.ok(near(gr.x, 3 * t, 1e-9) && near(gr.y, -2 * t, 1e-9), `${gr.x}, ${gr.y}`);
  assert.ok(near(gr.z, 10 + 5 * t - 0.5 * GRENADE.gravity * t * t, 1e-9), `z=${gr.z}`);
  assert.ok(near(gr.vz, 5 - GRENADE.gravity * t, 1e-9));
});

test("바닥에 떨어지면 restitution 만큼 튀어 오르고, 느려지면 바닥에 멈춘다", () => {
  const gr = createGrenade(1, "frag", [0, 0, 1], [2, 0, 0], 0, 999);
  const first = [];
  while (first.length === 0) first.push(...fly(gr, 1));
  assert.equal(first[0].floor, true);
  // 한 조각(maxStep) 안에서 바닥을 조금 파고든 뒤 잡히고, 튄 뒤에도 그 틱의 남은 조각 동안 중력을 받는다
  const impact = first[0].speed;
  const fall = Math.sqrt(2 * GRENADE.gravity * (1 - GRENADE.radius));
  assert.ok(impact >= fall && impact <= Math.sqrt(2 * GRENADE.gravity * (1 - GRENADE.radius + GRENADE.maxStep)), `부딪친 빠르기 ${impact}`);
  assert.ok(near(gr.vz, impact * GRENADE.restitution, GRENADE.gravity * TICK_SECONDS), `튀어 오르는 빠르기 ${gr.vz}`);
  assert.ok(gr.vz > 0);
  fly(gr, 4 * TICK_RATE);
  assert.equal(gr.resting, true);
  assert.ok(near(gr.z, GRENADE.radius, 1e-6));
  assert.deepEqual([gr.vx, gr.vy, gr.vz], [0, 0, 0]);
});

test("빠르게 던져도 얇은 벽(0.1m)을 뚫지 않고 튕겨 나온다", () => {
  const wall = { cx: 2, cy: 0, hx: 0.05, hy: 3, yaw: 0, zMin: 0, zMax: 4 };
  const gr = createGrenade(1, "frag", [0, 0, 1.5], [30, 0, 0], 0, 999);
  let maxX = -Infinity;
  const bounces = [];
  for (let i = 0; i < 60; i++) {
    bounces.push(...stepGrenade(gr, [wall]));
    maxX = Math.max(maxX, gr.x);
  }
  assert.ok(maxX <= 2 - 0.05 - GRENADE.radius + 1e-9, `가장 멀리 x=${maxX}`);
  assert.ok(bounces.some((b) => !b.floor && near(b.speed, 30, 1e-6)), "벽에 30m/s 로 부딪쳤다");
  assert.ok(gr.x < 2);
  // 벽에 수직인 속도는 restitution 만큼 뒤집혔다
  assert.ok(gr.vx < 0);
});

// ------------------------------------------------------------ 고르기와 던지기

function setup(x, y, yaw, seed = 1) {
  const g = createGame(plan, seed);
  Object.assign(g.player, { x, y, yaw });
  return g;
}
const step = (g, input = {}, n = 1) => {
  const out = [];
  for (let i = 0; i < n; i++) for (const e of stepGame(g, { yaw: g.player.yaw, pitch: g.player.pitch, ...input })) out.push({ ...e, tick: g.tick - 1 });
  return out;
};
const ready = (g) => step(g, {}, Math.max(0, g.weapon.drawEndTick - g.tick));

test("4 로 수류탄을 들고, G 로 폭발, 섬광, 연막을 차례로 바꾼다. 총을 들고 G 를 누르면 그대로다", () => {
  const g = setup(2, 1.5, 0);
  step(g, { cycleGrenade: true });
  assert.equal(g.weapon.id, "rifle");
  step(g, { slot: 4 });
  assert.equal(g.weapon.id, "frag");
  const seen = [];
  for (let i = 0; i < 3; i++) {
    step(g, { cycleGrenade: true });
    seen.push(g.weapon.id);
  }
  assert.deepEqual(seen, ["flash", "smoke", "frag"]);
});

test("수류탄은 꺼낸 뒤에야 던지고, 던지면 fuseTicks 뒤 정확히 그 틱에 터진다", () => {
  const g = setup(2, 1.5, 0);
  step(g, { slot: 4 });
  assert.deepEqual(step(g, { fire: true }).filter((e) => e.type === "throw"), [], "꺼내는 중");
  ready(g);
  step(g, {});
  const t = step(g, { fire: true }).find((e) => e.type === "throw");
  assert.ok(t, "던졌다");
  assert.equal(g.grenades.length, 1);
  const ev = step(g, {}, FRAG.throw.fuseTicks + 2);
  const b = ev.find((e) => e.type === "burst");
  assert.equal(b.tick, t.tick + FRAG.throw.fuseTicks);
  assert.equal(g.grenades.length, 0);
});

test("같은 자리에서 같은 방향으로 던지면 매번 같은 자리, 같은 틱에 터진다", () => {
  const throwOnce = () => {
    const g = setup(2, 1.5, -0.3);
    step(g, { slot: 4, pitch: 0.2 });
    ready(g);
    step(g, { pitch: 0.2 });
    step(g, { fire: true, pitch: 0.2 });
    return step(g, { pitch: 0.2 }, FRAG.throw.fuseTicks + 2).filter((e) => e.type === "burst" || e.type === "bounce");
  };
  const a = throwOnce();
  assert.ok(a.some((e) => e.type === "bounce"), "튕겼다");
  assert.deepEqual(a, throwOnce());
});

// ------------------------------------------------------------ 폭발

test("폭발 피해 = damage × (1 - 거리 / radius), radius 밖은 0 (숫자로)", () => {
  const blast = { damage: 100, radius: 5 };
  assert.equal(blastDamage(blast, 0), 100);
  assert.equal(blastDamage(blast, 2.5), 50);
  assert.ok(near(blastDamage(blast, 4), 20));
  assert.equal(blastDamage(blast, 5), 0);
  assert.equal(blastDamage(blast, 9), 0);
});

// target_03 (17.5, 9.0) 은 샛골목 문(x 13.9 담, 문 구멍 y 8.55 ~ 9.45) 너머에 있다
function blastAt(at, gear = {}) {
  const g = createGame(plan);
  const t = g.targets.find((x) => x.id === "target_03");
  Object.assign(t, gear);
  const events = [];
  burst(g, { id: 1, type: "frag", x: at[0], y: at[1], z: at[2] }, 0, events);
  return { t, hit: events.find((e) => e.type === "hit" && e.targetId === "target_03") };
}

test("폭발: 가까울수록 크고, 멀수록 작고, radius 밖은 멀쩡하다. 피해는 보이는 가장 가까운 점까지의 거리로", () => {
  const at = (dx) => [17.5 - dx, 9.0, GRENADE.radius];
  const legs = [17.5, 9.0, PART_Z.legs];
  const want = (p) => blastDamage(FRAG.blast, Math.hypot(legs[0] - p[0], legs[1] - p[1], legs[2] - p[2]));
  const d1 = blastAt(at(1));
  const d3 = blastAt(at(3));
  const d7 = blastAt(at(7));
  assert.ok(near(d1.hit.damage, want(at(1))), `1m: ${d1.hit.damage}`);
  assert.ok(near(d3.hit.damage, want(at(3))), `3m: ${d3.hit.damage}`);
  assert.ok(d1.hit.damage > d3.hit.damage);
  assert.equal(d7.hit, undefined, "7m 는 radius(6m) 밖");
  assert.equal(d7.t.hp, TARGET.hp);
  // 1m 옆이면 쓰러진다
  assert.equal(d1.hit.killed, true);
});

test("폭발: 같은 거리라도 담 뒤 과녁은 멀쩡하고, 열린 문으로 보이면 다친다", () => {
  // 담 서쪽 0.3m. 문 구멍 바깥 (y 8.0) 은 담에 가리고, 문 구멍 앞 (y 9.0) 은 문으로 보인다
  const behind = blastAt([13.6, 8.0, GRENADE.radius]);
  const door = blastAt([13.6, 9.0, GRENADE.radius]);
  assert.equal(behind.hit, undefined);
  assert.equal(behind.t.hp, TARGET.hp);
  assert.ok(door.hit && door.hit.damage > 0, "문으로 보인다");
  assert.ok(Math.hypot(17.5 - 13.6, 9.0 - 8.0) < FRAG.blast.radius, "담 뒤 자리도 radius 안이다");
});

test("폭발: 방탄복은 몸통으로 쳐서 관통력만큼만 들어온다", () => {
  const bare = blastAt([16.5, 9.0, GRENADE.radius]);
  const vest = blastAt([16.5, 9.0, GRENADE.radius], { vest: true, armor: 100 });
  assert.ok(near(vest.hit.raw, bare.hit.raw));
  assert.ok(near(vest.hit.damage, bare.hit.raw * FRAG.armorPenetration));
  assert.ok(near(vest.t.armor, 100 - bare.hit.raw * (1 - FRAG.armorPenetration)));
});

// ------------------------------------------------------------ 섬광

test("섬광 세기: 보면 1, 옆(90도)이면 0.6, 등지면 0.2, 반지름 반 너머로 멀어지면 줄고, 벽 뒤면 0 (숫자로)", () => {
  const f = { radius: 20 };
  const eye = [0, 0, 1.7];
  const at = [0, 5, 1.7]; // 북쪽 5m
  assert.ok(near(flashStrength([], eye, [0, 1, 0], at, f), 1));
  assert.ok(near(flashStrength([], eye, [1, 0, 0], at, f), 0.6));
  assert.ok(near(flashStrength([], eye, [0, -1, 0], at, f), 0.2));
  assert.ok(near(flashStrength([], eye, [0, 1, 0], [0, 15, 1.7], f), 0.5), "15m: 반지름 반(10m) 너머 반쯤");
  assert.equal(flashStrength([], eye, [0, 1, 0], [0, 20, 1.7], f), 0);
  const wall = { cx: 0, cy: 3, hx: 3, hy: 0.05, yaw: 0, zMin: 0, zMax: 4 };
  assert.equal(flashStrength([wall], eye, [0, 1, 0], at, f), 0);
});

test("섬광 하얀 정도: 세기만큼 holdTicks × 세기 동안 머물고, fadeTicks × 세기 동안 옅어져 0 이 된다", () => {
  const b = { tick: 100, strength: 0.5, hold: 60, fade: 80 };
  assert.equal(flashWhite(b, 99), 0);
  assert.equal(flashWhite(b, 100), 0.5);
  assert.equal(flashWhite(b, 159), 0.5);
  assert.ok(near(flashWhite(b, 200), 0.25));
  assert.equal(flashWhite(b, 240), 0);
  assert.equal(flashWhite(null, 100), 0);
});

test("게임에서 섬광탄이 터질 때 그쪽을 보면 화면이 다 하얗고, 등지면 약하고, 게임 시계로 옅어진다", () => {
  const blindAfter = (yaw) => {
    // 남쪽 담 앞 (6.5, 10.05). 섬광탄은 남쪽 5m 에서 터진다
    const g = setup(6.5, 10.05, yaw);
    step(g, {});
    burst(g, { id: 1, type: "flash", x: 6.5, y: 5.05, z: 1.0 }, g.tick, []);
    return g;
  };
  const south = blindAfter(Math.PI);
  const north = blindAfter(0);
  const w = (g, dt) => flashWhite(g.blind, g.blind.tick + dt);
  assert.ok(south.blind.strength > 0.95, `봄: ${south.blind.strength}`);
  assert.ok(near(north.blind.strength, 0.2), `등짐: ${north.blind.strength}`);
  // 본 쪽은 holdTicks 동안 머물고, 등진 쪽은 그 0.2 배만 머문다
  assert.ok(w(south, FLASH.flash.holdTicks - 2) > 0.95);
  assert.equal(w(north, Math.ceil(FLASH.flash.holdTicks * 0.2) + Math.ceil(FLASH.flash.fadeTicks * 0.2) + 1), 0);
  assert.equal(w(south, FLASH.flash.holdTicks + FLASH.flash.fadeTicks + 1), 0);
});

// ------------------------------------------------------------ 연막

test("연기는 growTicks 동안 커지고, durationTicks 동안 남고, 끝에 fadeTicks 동안 옅어진다 (숫자로)", () => {
  const sm = { tick: 0, at: [0, 0, 1], smoke: { radius: 3, growTicks: 60, durationTicks: 600, fadeTicks: 120 } };
  assert.ok(near(smokeState(sm, 29).radius, 1.5));
  assert.equal(smokeState(sm, 59).radius, 3);
  assert.equal(smokeState(sm, 300).density, 1);
  assert.equal(smokeState(sm, 540).density, 0.5);
  assert.equal(smokeState(sm, 599).radius, 3);
  assert.equal(smokeState(sm, 600).radius, 0);
});

test("게임에서 연기 너머 과녁은 시선이 가리지만, 쏘면 맞는다. durationTicks 가 지나면 걷힌다", () => {
  const g = setup(15.5, 9.0, -Math.PI / 2); // 동쪽, target_03 2m 앞
  step(g, {});
  burst(g, { id: 7, type: "smoke", x: 16.5, y: 9.0, z: GRENADE.radius }, g.tick, []);
  const smokeTick = g.smokes[0].tick;
  const head = [17.5, 9.0, PART_Z.head];
  assert.equal(smokeBlocks(g.smokes, g.tick, eyePosition(g.player), head), false, "아직 다 안 퍼졌다");
  step(g, {}, SMOKE.smoke.growTicks);
  assert.equal(smokeBlocks(g.smokes, g.tick, eyePosition(g.player), head), true, "연기에 가렸다");
  // 그래도 머리를 쏘면 맞는다
  const [ex, ey, ez] = eyePosition(g.player);
  const aim = { yaw: Math.atan2(-(head[0] - ex), head[1] - ey), pitch: Math.atan2(head[2] - ez, Math.hypot(head[0] - ex, head[1] - ey)) };
  const hit = step(g, { ...aim, fire: true }).find((e) => e.type === "hit");
  assert.equal(hit?.part, "head");
  // 연기는 정확히 durationTicks 뒤에 걷힌다
  const end = step(g, {}, smokeTick + SMOKE.smoke.durationTicks - g.tick + 1).find((e) => e.type === "smokeEnd");
  assert.equal(end.tick, smokeTick + SMOKE.smoke.durationTicks);
  assert.equal(g.smokes.length, 0);
  assert.equal(smokeBlocks(g.smokes, g.tick, eyePosition(g.player), head), false);
});

test("연기 밖으로 비껴가는 시선은 가리지 않는다", () => {
  const sm = { tick: 0, at: [0, 5, 1], smoke: { radius: 2, growTicks: 1, durationTicks: 100, fadeTicks: 10 } };
  assert.equal(smokeBlocks([sm], 50, [0, 0, 1], [0, 10, 1]), true);
  assert.equal(smokeBlocks([sm], 50, [3, 0, 1], [3, 10, 1]), false);
  assert.equal(smokeBlocks([sm], 50, [0, 0, 1], [0, 2.5, 1]), false, "연기 앞에서 끝나는 시선");
});

test("clearLine: 벽에 막히면 false, 문으로 보이면 true", () => {
  const g = createGame(plan);
  assert.equal(clearLine(g.boxes, [13.6, 8.0, 0.1], [17.5, 9.0, 1.2]), false);
  assert.equal(clearLine(g.boxes, [13.6, 9.0, 0.1], [17.5, 9.0, 1.2]), true);
  assert.ok(TICK_SECONDS > 0);
});
