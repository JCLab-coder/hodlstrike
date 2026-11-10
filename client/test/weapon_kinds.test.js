// 무기 바꾸기(숫자키, 휠, 꺼내는 시간)와 무기마다 쏘거나 휘둘렀을 때의 판정을 시험한다. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { TARGET } from "../src/config.js";
import { WEAPONS, WEAPON_ORDER } from "../src/weapons.js";
import { expectedRaw } from "./oracle.js";
import { createGame, stepGame, eyePosition, aimDirection } from "../../shared/sim/game.js";
import { aimPoint, localHitboxes } from "../../shared/sim/targets.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const { rifle: RIFLE, sniper: SNIPER, pistol: PISTOL, knife: KNIFE } = WEAPONS;
const PART_Z = Object.fromEntries(Object.entries(TARGET.parts).map(([k, p]) => [k, (p.z[0] + p.z[1]) / 2]));
const T03 = [17.5, 9.0]; // 샛골목 문 너머 과녁, 서쪽을 본다. 방어구 없음.
// target_03 의 그 부위 가운데 지금 자리에서 보이는 점 (소총을 낮춰 든 손이 배 앞에 있어 몸통은 그 위 가슴)
const see = (g, part) => aimPoint(g.targets.find((t) => t.id === "target_03"), part, 0, eyePosition(g.player));

function setup(x = 15.5, y = 9.0, seed = 1) {
  const g = createGame(plan, seed);
  Object.assign(g.player, { x, y });
  return g;
}

function aimAt(g, [x, y, z]) {
  const [ex, ey, ez] = eyePosition(g.player);
  return { yaw: Math.atan2(-(x - ex), y - ey), pitch: Math.atan2(z - ez, Math.hypot(x - ex, y - ey)) };
}

// ticks 동안 같은 입력. 일어난 일에 틱을 붙여 모은다.
function hold(g, ticks, input = {}) {
  const out = [];
  for (let i = 0; i < ticks; i++) {
    for (const e of stepGame(g, { yaw: g.player.yaw, pitch: g.player.pitch, ...input })) out.push({ ...e, tick: g.tick - 1 });
  }
  return out;
}
const once = (g, input) => hold(g, 1, input);
const of = (evs, type) => evs.filter((e) => e.type === type);

// 무기를 바꾸고 꺼낼 때까지 기다린다
function equip(g, slotOrWheel) {
  once(g, slotOrWheel);
  hold(g, WEAPONS[g.weapon.id].drawTicks);
}

// ------------------------------------------------------------ 바꾸기

test("숫자키 2 는 권총, 3 은 칼, 1 은 주무기. 주무기를 든 채 1 을 다시 누르면 소총, 저격총, 기관단총 차례로 돈다 (4-6)", () => {
  const g = setup();
  assert.equal(g.weapon.id, "rifle");
  const ev = once(g, { slot: 2 });
  assert.equal(g.weapon.id, "pistol");
  assert.deepEqual(of(ev, "draw").map((e) => e.weapon), ["pistol"]);
  once(g, { slot: 3 });
  assert.equal(g.weapon.id, "knife");
  once(g, { slot: 1 });
  assert.equal(g.weapon.id, "rifle");
  once(g, { slot: 1 });
  assert.equal(g.weapon.id, "sniper");
  once(g, { slot: 1 });
  assert.equal(g.weapon.id, "smg");
  once(g, { slot: 1 });
  assert.equal(g.weapon.id, "rifle");
  // 칸에 하나뿐인 무기는 다시 눌러도 그대로이고 다시 꺼내지 않는다
  once(g, { slot: 2 });
  assert.deepEqual(of(once(g, { slot: 2 }), "draw"), []);
});

test("휠은 수치표 차례로 넘기고 끝에서 처음으로 돈다. 반대로도 돈다", () => {
  const g = setup();
  const seen = [];
  for (let i = 0; i < WEAPON_ORDER.length; i++) {
    once(g, { wheel: 1 });
    seen.push(g.weapon.id);
  }
  assert.deepEqual(seen, [...WEAPON_ORDER.slice(1), "rifle"]);
  assert.deepEqual(WEAPON_ORDER.slice(0, 5), ["rifle", "sniper", "smg", "pistol", "knife"]);
  once(g, { wheel: -1 });
  assert.equal(g.weapon.id, WEAPON_ORDER.at(-1));
});

test("꺼내는 동안(drawTicks)은 쏘지 못하고, 꺼낸 틱에 바로 쏜다", () => {
  for (const [slot, id] of [[2, "pistol"], [1, "sniper"]]) {
    const g = setup();
    if (id === "sniper") once(g, { slot: 3 }); // 소총을 든 채 1 이면 저격총으로 넘어가니, 칸 밖에서 1 을 두 번
    const start = g.tick;
    once(g, { slot });
    if (id === "sniper") once(g, { slot });
    const drawStart = g.weapon.drawStartTick;
    assert.equal(g.weapon.id, id);
    // 반자동이라 틱마다 새로 당긴다
    const shots = [];
    for (let t = g.tick; t < drawStart + WEAPONS[id].drawTicks + 1; t++) {
      shots.push(...of(once(g, { fire: true }), "shot"));
      once(g, {});
    }
    assert.ok(shots.length >= 1, `${id} 를 꺼낸 뒤에 쏜다`);
    assert.ok(shots[0].tick >= drawStart + WEAPONS[id].drawTicks, `${id} 첫 발 ${shots[0].tick}, 꺼내기 끝 ${drawStart + WEAPONS[id].drawTicks}`);
    assert.ok(start <= drawStart);
  }
});

test("꺼내기가 끝나는 바로 그 틱에 첫 발이 나간다 (소총을 다시 꺼내 누르고 있기)", () => {
  const g = setup();
  once(g, { slot: 2 });
  once(g, { slot: 1 });
  assert.equal(g.weapon.id, "rifle");
  const ev = hold(g, RIFLE.drawTicks + 5, { fire: true });
  assert.equal(of(ev, "shot")[0].tick, g.weapon.drawEndTick);
  assert.equal(g.weapon.drawEndTick, g.weapon.drawStartTick + RIFLE.drawTicks);
});

test("바꾸면 하던 재장전은 풀리고, 탄은 무기마다 따로 남는다", () => {
  const g = setup();
  hold(g, 5 * RIFLE.fireIntervalTicks, { fire: true });
  assert.equal(g.weapon.ammo, RIFLE.magSize - 5);
  once(g, { reload: true });
  assert.notEqual(g.weapon.reloadEndTick, null);
  equip(g, { slot: 2 });
  assert.equal(g.inventory.rifle.reloadEndTick, null, "재장전이 풀렸다");
  assert.equal(g.inventory.rifle.ammo, RIFLE.magSize - 5, "탄이 채워지지 않았다");
  once(g, { fire: true });
  assert.equal(g.weapon.ammo, PISTOL.magSize - 1);
  equip(g, { slot: 1 });
  assert.equal(g.weapon.ammo, RIFLE.magSize - 5);
});

test("방아쇠를 누른 채로 바꾸면 새로 당겨야 쏜다 (반자동)", () => {
  const g = setup();
  once(g, { fire: true, slot: 2 });
  const ev = hold(g, PISTOL.drawTicks + 30, { fire: true });
  assert.deepEqual(of(ev, "shot"), []);
  once(g, {});
  assert.equal(of(once(g, { fire: true }), "shot").length, 1);
});

// ------------------------------------------------------------ 권총

test("권총은 반자동이다: 누르고 있으면 한 발, 당길 때마다 한 발", () => {
  const g = setup();
  equip(g, { slot: 2 });
  assert.equal(of(hold(g, 60, { fire: true }), "shot").length, 1);
  once(g, {});
  let shots = 0;
  for (let i = 0; i < 4; i++) {
    shots += of(once(g, { fire: true }), "shot").length;
    hold(g, PISTOL.fireIntervalTicks);
  }
  assert.equal(shots, 4);
});

test("권총으로 과녁 부위마다 쏘면 그 부위에 권총 피해가 들어간다", () => {
  for (const part of ["head", "body", "legs"]) {
    const g = setup();
    equip(g, { slot: 2 });
    const hit = of(once(g, { ...aimAt(g, see(g, part)), fire: true }), "hit")[0];
    assert.equal(hit?.part, part);
    assert.equal(hit.damage, expectedRaw(PISTOL, part, hit.dist));
  }
});

test("권총 탄창이 비면 빈 소리가 나고, 재장전하면 권총 탄창만큼 찬다", () => {
  const g = setup();
  equip(g, { slot: 2 });
  for (let i = 0; i < PISTOL.magSize; i++) {
    once(g, { fire: true });
    hold(g, PISTOL.fireIntervalTicks);
  }
  assert.equal(g.weapon.ammo, 0);
  assert.equal(of(once(g, { fire: true }), "dry").length, 1);
  once(g, { reload: true });
  hold(g, PISTOL.reloadTicks + 1);
  assert.equal(g.weapon.ammo, PISTOL.magSize);
});

// ------------------------------------------------------------ 저격총

test("저격총: 오른쪽 버튼으로 맨눈, 1단계, 2단계, 맨눈을 돈다. 꺼내는 동안과 재장전 중에는 확대하지 못하고, 재장전하면 풀린다", () => {
  const g = setup();
  once(g, { slot: 1 });
  assert.equal(g.weapon.id, "sniper");
  assert.deepEqual(of(once(g, { aim: true }), "scope"), [], "꺼내는 중");
  hold(g, SNIPER.drawTicks);
  assert.deepEqual(of(once(g, { aim: true }), "scope").map((e) => [e.scoped, e.zoom]), [[true, 1]]);
  assert.equal(g.weapon.scoped, true);
  assert.deepEqual(of(once(g, { aim: true }), "scope").map((e) => [e.scoped, e.zoom]), [[true, 2]]);
  assert.deepEqual(of(once(g, { aim: true }), "scope").map((e) => [e.scoped, e.zoom]), [[false, 0]]);
  once(g, { aim: true });
  once(g, { fire: true });
  hold(g, SNIPER.fireIntervalTicks);
  assert.equal(g.weapon.zoom, 1, "쏘고 다음 발 준비가 끝나면 같은 단계로");
  const ev = once(g, { reload: true });
  assert.deepEqual(of(ev, "scope").map((e) => e.scoped), [false]);
  assert.deepEqual(of(once(g, { aim: true }), "scope"), [], "재장전 중");
});

test("저격총: 확대한 채 쏘면 쏜 틱에 풀리고, 다음 발 준비가 끝나는 틱에 같은 단계로 다시 확대한다. 그사이 오른쪽 버튼은 맨눈에서 한 단계", () => {
  const g = setup();
  once(g, { slot: 1 });
  hold(g, SNIPER.drawTicks);
  once(g, { aim: true });
  once(g, { aim: true });
  assert.equal(g.weapon.zoom, 2);
  const shotTick = g.tick;
  const ev = once(g, { fire: true });
  assert.deepEqual(of(ev, "scope").map((e) => [e.zoom, e.bolt]), [[0, true]], "쏜 틱에 풀림");
  assert.equal(of(ev, "shot").length, 1);
  let back = null;
  while (g.tick < shotTick + SNIPER.fireIntervalTicks + 2) {
    const t = g.tick;
    if (of(once(g, {}), "scope").length) back = t;
  }
  assert.equal(back, shotTick + SNIPER.fireIntervalTicks, "다음 발 준비가 끝나는 틱");
  assert.equal(g.weapon.zoom, 2, "같은 단계");
  // 다시 쏘고 풀린 동안 오른쪽 버튼: 다시 확대를 그만두고 1단계
  once(g, { fire: true });
  once(g, { aim: true });
  assert.equal(g.weapon.zoom, 1);
  hold(g, SNIPER.fireIntervalTicks);
  assert.equal(g.weapon.zoom, 1);
});

test("다른 무기는 오른쪽 버튼에 반응하지 않고, 저격총을 내리면 확대가 풀린다", () => {
  const g = setup();
  assert.deepEqual(of(once(g, { aim: true }), "scope"), []);
  once(g, { slot: 1 });
  hold(g, SNIPER.drawTicks);
  once(g, { aim: true });
  equip(g, { slot: 2 });
  assert.equal(g.inventory.sniper.scoped, false);
});

// 저격총으로 n 발(seed 마다 한 발) 쏴서 조준 방향에서 벗어난 각도를 잰다
function sniperAngles(scoped, n = 20) {
  const out = [];
  for (let seed = 1; seed <= n; seed++) {
    const g = setup(15.5, 9.0, seed);
    once(g, { slot: 1 });
    hold(g, SNIPER.drawTicks);
    if (scoped) once(g, { aim: true });
    const aim = aimAt(g, see(g, "head"));
    const shot = of(once(g, { ...aim, fire: true }), "shot")[0];
    const want = aimDirection(aim.yaw, aim.pitch);
    out.push({ angle: Math.acos(Math.min(1, shot.dir.reduce((s, v, i) => s + v * want[i], 0))), shot });
  }
  return out;
}

test("저격총은 확대하면 거의 퍼지지 않고, 확대하지 않으면 크게 퍼진다", () => {
  const scoped = sniperAngles(true);
  const loose = sniperAngles(false);
  assert.ok(scoped.every((s) => s.angle <= SNIPER.spread.max + 1e-9), `확대: 가장 큰 ${Math.max(...scoped.map((s) => s.angle))}`);
  assert.ok(loose.every((s) => s.angle <= SNIPER.scope.unscopedSpread + 1e-9));
  const mean = (a) => a.reduce((s, x) => s + x.angle, 0) / a.length;
  assert.ok(mean(loose) > 20 * mean(scoped), `평균 ${mean(scoped)} → ${mean(loose)}`);
  // 2m 앞 과녁 머리: 확대하면 스무 발 모두 머리, 안 하면 머리에 맞지 않는 발이 나온다
  assert.ok(scoped.every((s) => s.shot.hit?.part === "head"));
  assert.ok(loose.some((s) => s.shot.hit?.part !== "head"));
});

test("저격총은 확대하고 몸통 한 발이면 쓰러지고, 연사가 느리다", () => {
  const g = setup();
  once(g, { slot: 1 });
  hold(g, SNIPER.drawTicks);
  once(g, { aim: true });
  const aim = aimAt(g, see(g, "body"));
  const hit = of(once(g, { ...aim, fire: true }), "hit")[0];
  assert.equal(hit.part, "body");
  assert.equal(hit.damage, expectedRaw(SNIPER, "body", hit.dist));
  assert.equal(hit.killed, true);
  // 다음 발은 fireIntervalTicks 뒤에야 나간다
  const shots = [];
  for (let i = 0; i < SNIPER.fireIntervalTicks; i++) {
    shots.push(...of(once(g, { ...aim, fire: i % 2 === 0 }), "shot"));
  }
  assert.equal(shots.length, SNIPER.fireIntervalTicks % 2 === 0 ? 0 : 1);
  assert.ok(SNIPER.fireIntervalTicks > 5 * RIFLE.fireIntervalTicks);
});

// ------------------------------------------------------------ 칼

test("칼은 range 안의 과녁을 휘둘러 맞히고 칼 피해를 준다. 탄은 쓰지 않는다", () => {
  const g = setup(T03[0] - 1.2, T03[1]);
  equip(g, { slot: 3 });
  const ev = once(g, { ...aimAt(g, see(g, "body")), fire: true });
  assert.equal(of(ev, "shot").length, 0);
  const swing = of(ev, "swing")[0];
  assert.equal(swing.hit.kind, "target");
  const hit = of(ev, "hit")[0];
  assert.equal(hit.part, "body");
  assert.equal(hit.damage, expectedRaw(KNIFE, "body", hit.dist));
  assert.equal(hit.damage, KNIFE.damage, "칼은 거리 감소가 없다");
  assert.equal(g.weapon.ammo, null);
});

test("칼은 range 보다 먼 과녁은 맞지 않는다", () => {
  const g = setup(T03[0] - 2.2, T03[1]);
  equip(g, { slot: 3 });
  const ev = once(g, { ...aimAt(g, see(g, "body")), fire: true });
  assert.equal(of(ev, "swing")[0].hit, null);
  assert.deepEqual(of(ev, "hit"), []);
});

test("칼은 가운데에서 조금 빗나가도(cone 안) 맞고, 그보다 크게 빗나가면 안 맞는다", () => {
  const swingAt = (offYaw) => {
    const g = setup(T03[0] - 1.0, T03[1]);
    equip(g, { slot: 3 });
    const aim = aimAt(g, [...T03, PART_Z.body]); // 어느 부위든 닿는지만 본다 (몸통 가운데 높이에서 몸 폭이 가장 넓다)
    return of(once(g, { yaw: aim.yaw + offYaw, pitch: aim.pitch, fire: true }), "hit")[0];
  };
  // 몸통 가운데 높이에서 과녁(소총을 낮춰 든 자세, ready)의 반폭: 그 높이를 지나는 판정 상자 모서리 가운데 가장 바깥 (좁은 쪽)
  const z = PART_Z.body;
  const half = Math.min(
    ...[-1, 1].map((side) =>
      Math.max(
        ...localHitboxes("ready")
          .filter((b) => b.z[0] <= z && b.z[1] >= z && (b.part !== "arms" || b.side === side))
          .flatMap((b) => [-1, 1].flatMap((u) => [-1, 1].map((v) => side * (b.x + Math.cos(b.turn) * u * (b.width / 2) - Math.sin(b.turn) * v * (b.depth / 2))))),
      ),
    ),
  );
  // 1m 앞에서 반폭 half 는 atan(half) rad. 가운데 줄만이면 그보다 cone 의 절반 더 벌린 줄은 빗나가지만, cone 만큼 안쪽으로
  // 벌린 줄이 과녁에 닿는다. 0.7 rad 는 벌린 줄로도 닿지 않는다.
  const off = Math.atan(half / 1.0) + KNIFE.cone / 2;
  assert.ok(half > 0.25 && half < 0.4, `반폭 ${half}`);
  assert.ok(swingAt(off), `cone 으로 벌린 줄이 닿는다 (${off.toFixed(3)} rad)`);
  assert.ok(swingAt(-off), "반대쪽도");
  assert.equal(swingAt(0.7), undefined);
});

test("칼은 벽 너머 과녁을 맞히지 않는다", () => {
  // 샛골목 문 옆 담(x=13.9) 바로 너머에 과녁을 옮기고, 담 이쪽에서 휘두른다
  const g = setup(13.2, 8.0);
  Object.assign(g.targets.find((t) => t.id === "target_03"), { x: 14.3, y: 8.0 });
  equip(g, { slot: 3 });
  const ev = once(g, { ...aimAt(g, [14.3, 8.0, PART_Z.body]), fire: true });
  assert.equal(of(ev, "swing")[0].hit.kind, "world");
  assert.deepEqual(of(ev, "hit"), []);
});

test("칼은 누르고 있으면 휘두르는 간격마다 휘두른다", () => {
  const g = setup();
  equip(g, { slot: 3 });
  const ev = hold(g, 3 * KNIFE.fireIntervalTicks, { fire: true });
  assert.equal(of(ev, "swing").length, 3);
});

// ------------------------------------------------------------ 칼 찌르기 (오른쪽 버튼, 기획서 '2-1 더함. 무기 무게와 칼 찌르기')

const STAB = { ...KNIFE, damage: 65 }; // 기획서의 찌르기 피해

test("칼을 든 채 오른쪽 버튼이면 찌른다. 몸통에 65, 거리 감소 없이", () => {
  const g = setup(T03[0] - 1.2, T03[1]);
  equip(g, { slot: 3 });
  const ev = once(g, { ...aimAt(g, see(g, "body")), aim: true });
  assert.deepEqual(of(ev, "swing"), []);
  const stab = of(ev, "stab")[0];
  assert.ok(stab, "찌르기가 나가야 한다");
  assert.equal(stab.hit.kind, "target");
  const hit = of(ev, "hit")[0];
  assert.equal(hit.part, "body");
  assert.equal(hit.damage, expectedRaw(STAB, "body", hit.dist));
  assert.equal(hit.damage, 65);
});

test("찌르기는 1.4m 보다 먼 과녁에 닿지 않는다 (휘두르기는 닿는 거리)", () => {
  // 눈에서 몸통 앞면까지 1.4m 와 휘두르기 거리(range) 사이
  const g = setup(T03[0] - 1.75, T03[1]);
  equip(g, { slot: 3 });
  const aim = aimAt(g, see(g, "body"));
  const ev = once(g, { ...aim, aim: true });
  assert.equal(of(ev, "stab")[0].hit, null);
  assert.deepEqual(of(ev, "hit"), []);
  hold(g, 60);
  const sw = once(g, { ...aim, fire: true });
  assert.equal(of(sw, "swing")[0].hit?.kind, "target", "같은 자리에서 휘두르기는 닿는다");
  const d = of(sw, "hit")[0].dist;
  assert.ok(d > 1.4 && d <= KNIFE.range, `휘두르기가 닿은 거리 ${d}`);
});

test("찌르고 1.0초 (60틱) 동안은 찌르기도 휘두르기도 나가지 않는다", () => {
  const g = setup();
  equip(g, { slot: 3 });
  const first = once(g, { aim: true });
  assert.equal(of(first, "stab").length, 1);
  const wait = hold(g, 59, { fire: true, aim: true });
  assert.deepEqual([...of(wait, "stab"), ...of(wait, "swing")], []);
  const next = once(g, { aim: true });
  assert.equal(of(next, "stab").length, 1, "60틱째에는 다시 찌른다");
  const ev = hold(g, 3 * 60, { aim: true });
  assert.equal(of(ev, "stab").length, 3);
});
