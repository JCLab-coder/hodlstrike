// 사격 판정, 체력, 탄창, 재장전, 퍼짐을 브라우저 없이 시험한다. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { PLAYER, TARGET } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { createGame, stepGame, traceShot, aimDirection, eyePosition } from "../../shared/sim/game.js";
import { aimPoint, bodyHitboxes, localHitboxes, targetColliders, targetHitboxes } from "../../shared/sim/targets.js";
import { rayBox } from "../../shared/sim/raycast.js";
import { expectedRaw } from "./oracle.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));

const RIFLE = WEAPONS.rifle;
const PART_Z = Object.fromEntries(Object.entries(TARGET.parts).map(([k, p]) => [k, (p.z[0] + p.z[1]) / 2]));

// 플레이어를 (x, y) 에 세우고 point 를 조준하는 입력을 만든다
function setup(x, y, seed = 1) {
  const g = createGame(plan, seed);
  g.player.x = x;
  g.player.y = y;
  return g;
}

function aimAt(g, point) {
  const [ex, ey, ez] = eyePosition(g.player);
  const dx = point[0] - ex;
  const dy = point[1] - ey;
  const dz = point[2] - ez;
  return { yaw: Math.atan2(-dx, dy), pitch: Math.atan2(dz, Math.hypot(dx, dy)) };
}

function target(g, id) {
  return g.targets.find((t) => t.id === id);
}

// ticks 동안 입력을 넣고, 일어난 일을 모두 모은다
function hold(g, ticks, input) {
  const events = [];
  for (let i = 0; i < ticks; i++) {
    for (const e of stepGame(g, { yaw: g.player.yaw, pitch: g.player.pitch, ...input })) events.push({ ...e, tick: g.tick - 1 });
  }
  return events;
}

// 한 발 쏘고 다음 발을 쏠 수 있을 때까지 기다린다
function shootOnce(g, aim) {
  const events = hold(g, 1, { ...aim, fire: true });
  hold(g, RIFLE.fireIntervalTicks - 1, { ...aim });
  return events;
}

// 샛골목 문 너머 과녁(서쪽을 본다)의 그 부위 가운데 지금 자리에서 보이는 점 (sim/targets.js 의 aimPoint). 군인은 소총을
// 두 손으로 낮춰 들어 손과 아래팔이 배 앞에 있으므로, 몸통은 그 위 가슴을 겨눈다.
// target_03 은 서쪽을 보므로 과녁의 좌우 축이 y 다. 오른쪽(side 1)이 북쪽(+y).
const t03 = (g, part, side = 0) => aimPoint(target(g, "target_03"), part, side, eyePosition(g.player));
const ARMS = TARGET.parts.arms; // 쉬는 자세(플레이어의 몸)의 팔

test("머리 한 발이면 쓰러지고, 맞힌 수와 쓰러뜨린 수가 1 이 된다", () => {
  const g = setup(15.5, 9.0);
  const ev = shootOnce(g, aimAt(g, t03(g, "head")));
  const hit = ev.find((e) => e.type === "hit");
  assert.equal(hit.part, "head");
  assert.equal(hit.damage, expectedRaw(RIFLE, "head", hit.dist)); // target_03 은 방어구가 없다
  assert.equal(hit.killed, true);
  assert.equal(target(g, "target_03").up, false);
  assert.deepEqual(g.stats, { shots: 1, hits: 1, kills: 1 });
});

test("몸통은 세 발에 쓰러진다. 두 발 뒤에는 체력이 남는다", () => {
  const g = setup(15.5, 9.0);
  const aim = aimAt(g, t03(g, "body"));
  // 퍼짐 때문에 발마다 맞은 점, 곧 거리가 조금씩 다르다. 발마다 제 거리로 계산한 피해만큼 준다.
  const two = [shootOnce(g, aim), shootOnce(g, aim)].map((ev) => ev.find((e) => e.type === "hit"));
  two.forEach((h) => assert.equal(h.damage, expectedRaw(RIFLE, "body", h.dist)));
  assert.equal(target(g, "target_03").hp, TARGET.hp - two[0].damage - two[1].damage);
  assert.equal(target(g, "target_03").up, true);
  const hit = shootOnce(g, aim).find((e) => e.type === "hit");
  assert.equal(hit.part, "body");
  assert.equal(hit.killed, true);
});

test("다리는 몸통보다 덜 아프다", () => {
  const g = setup(15.5, 9.0);
  const hit = shootOnce(g, aimAt(g, t03(g, "legs"))).find((e) => e.type === "hit");
  assert.equal(hit.part, "legs");
  assert.equal(hit.damage, expectedRaw(RIFLE, "legs", hit.dist));
  assert.ok(hit.damage < expectedRaw(RIFLE, "body", hit.dist));
});

test("쓰러진 과녁은 맞지 않고, 탄은 뒤의 담에 맞는다", () => {
  const g = setup(15.5, 9.0);
  const aim = aimAt(g, t03(g, "head"));
  shootOnce(g, aim);
  const shot = shootOnce(g, aim).find((e) => e.type === "shot");
  assert.equal(shot.hit.kind, "world");
  assert.ok(shot.hit.point[0] > 19.9, `x=${shot.hit.point[0]}`); // 블록 동쪽 담 (x=20)
  assert.equal(g.stats.hits, 1);
});

test("쓰러진 과녁은 정확히 respawnTicks 뒤에 체력을 채우고 일어난다", () => {
  const g = setup(15.5, 9.0);
  shootOnce(g, aimAt(g, t03(g, "head")));
  const t = target(g, "target_03");
  const down = t.downTick;
  hold(g, down + TARGET.respawnTicks - g.tick, {});
  assert.equal(t.up, false, "한 틱 전에는 아직 누워 있다");
  const ev = hold(g, 1, {});
  assert.equal(t.up, true);
  assert.equal(t.hp, TARGET.hp);
  assert.deepEqual(ev.filter((e) => e.type === "targetUp").map((e) => [e.targetId, e.tick]), [["target_03", down + TARGET.respawnTicks]]);
});

test("서 있는 과녁은 몸으로 지나가지 못하고, 쓰러지면 지나간다", () => {
  const g = setup(15.5, 9.0);
  const t = target(g, "target_03");
  const east = { yaw: -Math.PI / 2, pitch: 0 };
  hold(g, 60, { ...east, forward: true });
  const front = t.x - TARGET.parts.body.depth / 2 - PLAYER.radius; // 과녁은 서쪽을 보므로 두께가 x 방향
  assert.ok(Math.abs(g.player.x - front) < 0.01, `x=${g.player.x}`);
  assert.equal(t.up, true);

  shootOnce(g, aimAt(g, t03(g, "head")));
  assert.equal(t.up, false);
  hold(g, 60, { ...east, forward: true });
  assert.ok(g.player.x > t.x + PLAYER.radius, `x=${g.player.x}`);
});

test("과녁이 일어날 때 그 자리에 서 있으면 밀려난다", () => {
  const g = setup(15.5, 9.0);
  const t = target(g, "target_03");
  shootOnce(g, aimAt(g, t03(g, "head")));
  g.player.x = t.x;
  g.player.y = t.y;
  // 일어나는 틱에는 몸이 먼저 움직인 뒤라, 그다음 틱에 밀려난다
  hold(g, t.downTick + TARGET.respawnTicks - g.tick + 2, {});
  assert.equal(t.up, true);
  const gap = Math.max(Math.abs(g.player.x - t.x) - TARGET.parts.body.depth / 2, Math.abs(g.player.y - t.y) - TARGET.parts.body.width / 2);
  assert.ok(gap >= PLAYER.radius - 0.01, `(${g.player.x}, ${g.player.y})`);
});

test("건물 뒤의 과녁은 맞지 않는다", () => {
  // 마당에서 남동쪽 건물 너머의 샛골목 과녁을 노린다
  const g = setup(5.0, 6.0);
  const shot = shootOnce(g, aimAt(g, t03(g, "body"))).find((e) => e.type === "shot");
  assert.equal(shot.hit.kind, "world");
  assert.ok(shot.hit.point[0] <= 10, `x=${shot.hit.point[0]}`);
  assert.equal(target(g, "target_03").hp, TARGET.hp);
});

test("샛골목의 열린 문 너머 과녁은 맞힐 수 있고, 문 옆 담에 가린 곳은 못 맞힌다", () => {
  const g = setup(11.0, 9.0);
  const ev = shootOnce(g, aimAt(g, t03(g, "body")));
  assert.equal(ev.find((e) => e.type === "shot").hit.kind, "target");

  // 문 구멍(y 8.55~9.45) 밖, 문 옆 담을 지나가는 줄
  const g2 = setup(11.0, 8.4);
  const shot = shootOnce(g2, aimAt(g2, [17.5, 8.4, 1.2])).find((e) => e.type === "shot");
  assert.equal(shot.hit.kind, "world");
  assert.ok(Math.abs(shot.hit.point[0] - 13.9) < 1e-6, `x=${shot.hit.point[0]}`);
});

test("벽에 쏘면 맞은 자리와 면의 방향이 맞다", () => {
  const g = createGame(plan);
  const hit = traceShot(g, eyePosition(g.player), aimDirection(0, 0));
  assert.equal(hit.kind, "world");
  assert.ok(Math.abs(hit.point[1] - 7.95) < 1e-9, `y=${hit.point[1]}`); // 서쪽 건물 남쪽 벽 앞면
  assert.ok(Math.abs(hit.point[2] - PLAYER.eyeHeight) < 1e-9);
  assert.deepEqual(hit.normal.map((v) => Math.round(v)), [0, -1, 0]);
});

test("바닥을 쏘면 바닥에 맞는다", () => {
  const g = createGame(plan);
  const hit = traceShot(g, eyePosition(g.player), aimDirection(0, -Math.PI / 4));
  assert.equal(hit.kind, "world");
  assert.ok(Math.abs(hit.point[2]) < 1e-9);
  assert.deepEqual(hit.normal, [0, 0, 1]);
});

test("방아쇠를 1초 당기고 있으면 연사 간격대로 나간다", () => {
  const g = createGame(plan);
  const ev = hold(g, 60, { fire: true });
  const shots = ev.filter((e) => e.type === "shot").map((e) => e.tick);
  assert.equal(shots.length, Math.ceil(60 / RIFLE.fireIntervalTicks));
  assert.deepEqual(shots.slice(0, 3), [0, RIFLE.fireIntervalTicks, 2 * RIFLE.fireIntervalTicks]);
});

test("탄창 30발을 다 쏘면 더 나가지 않고 빈 탄창 소리가 한 번 난다", () => {
  const g = createGame(plan);
  const ev = hold(g, RIFLE.magSize * RIFLE.fireIntervalTicks + 60, { fire: true });
  assert.equal(ev.filter((e) => e.type === "shot").length, RIFLE.magSize);
  assert.equal(ev.filter((e) => e.type === "dry").length, 1);
  assert.equal(g.weapon.ammo, 0);
});

test("재장전은 reloadTicks 가 걸리고, 그동안은 쏘지 못하며, 끝나면 30발이 된다", () => {
  const g = createGame(plan);
  hold(g, 5 * RIFLE.fireIntervalTicks, { fire: true });
  assert.equal(g.weapon.ammo, RIFLE.magSize - 5);

  const start = g.tick;
  const ev = hold(g, 1, { reload: true });
  assert.deepEqual(ev.map((e) => e.type), ["reloadStart"]);

  const during = hold(g, RIFLE.reloadTicks - 1, { fire: true, reload: true });
  assert.equal(during.filter((e) => e.type === "shot").length, 0);
  assert.equal(during.filter((e) => e.type === "reloadStart").length, 0, "누르고 있어도 다시 시작하지 않는다");
  assert.equal(g.weapon.ammo, RIFLE.magSize - 5);

  const end = hold(g, 1, { fire: true });
  assert.deepEqual(end.map((e) => [e.type, e.tick]), [["reloadEnd", start + RIFLE.reloadTicks], ["shot", start + RIFLE.reloadTicks]]);
  assert.equal(g.weapon.ammo, RIFLE.magSize - 1);
});

test("탄창이 가득하면 R 을 눌러도 재장전하지 않는다", () => {
  const g = createGame(plan);
  assert.deepEqual(hold(g, 1, { reload: true }), []);
});

test("쏠수록 퍼짐이 커지고, 멈추면 처음으로 돌아온다", () => {
  const g = createGame(plan);
  const spreads = hold(g, 10 * RIFLE.fireIntervalTicks, { fire: true })
    .filter((e) => e.type === "shot")
    // 반동으로 조준이 옮겨 가므로, 발마다 그 발의 조준(마우스 시점 + 반동) 방향에서 벗어난 각도를 잰다
    .map((e) => {
      const want = aimDirection(e.aim.yaw, e.aim.pitch);
      return Math.acos(Math.min(1, e.dir.reduce((sum, v, i) => sum + v * want[i], 0)));
    });
  // 퍼짐 상한이 점점 커진다
  assert.ok(g.weapon.spread > RIFLE.spread.base + 5 * RIFLE.spread.perShot);
  // 실제 탄도 상한 안에 있다
  spreads.forEach((a, i) => assert.ok(a <= RIFLE.spread.base + i * RIFLE.spread.perShot + 1e-9, `${i}번째 ${a}`));
  hold(g, 60, {});
  assert.equal(g.weapon.spread, RIFLE.spread.base);
});

test("같은 seed 면 같은 판정이 나온다", () => {
  const run = (seed) => {
    const g = createGame(plan, seed);
    return hold(g, 30 * RIFLE.fireIntervalTicks, { fire: true, yaw: 0.3, pitch: 0.05 })
      .filter((e) => e.type === "shot")
      .map((e) => e.hit.point.map((v) => v.toFixed(6)).join(","));
  };
  assert.deepEqual(run(7), run(7));
  assert.notDeepEqual(run(7), run(8));
});

test("쉬는 자세(플레이어의 몸)의 팔은 몸통 양옆에 붙고, 다른 판정 상자와 겹치지 않는다 (내린 손은 몸통 아래로 내려와도 다리 상자 바깥)", () => {
  const { body, legs } = TARGET.parts;
  assert.ok(Math.abs(ARMS.side - ARMS.width / 2 - body.width / 2) < 1e-9, "팔 안쪽 끝 = 몸통 바깥 끝");
  assert.ok(ARMS.z[1] <= body.z[1], `팔 위 끝 ${ARMS.z[1]} 은 몸통 위 끝 안`);
  // 2026-10-10 군인 겉모습에 맞춰 팔 아래 끝이 몸통 아래(0.85)보다 낮아졌다 (0.78, 내린 손). 그 부분은 다리 상자 옆이다
  if (ARMS.z[0] < body.z[0]) assert.ok(ARMS.side - ARMS.width / 2 >= legs.width / 2 - 1e-9, "몸통 아래로 내려온 팔은 다리 상자와 겹치지 않는다");
  assert.ok(ARMS.depth <= body.depth);
});

test("과녁의 판정 상자는 자세마다: 서 있는 과녁은 ready, 되쏘는 과녁은 aim 의 팔 상자(팔마다 셋), 머리, 몸통, 다리는 하나씩", () => {
  const g = createGame(plan);
  for (const [id, posture] of [["target_03", "ready"], ["target_04", "aim"]]) {
    const t = target(g, id);
    const boxes = targetHitboxes(t);
    const arms = TARGET.postures[posture].arms;
    assert.equal(boxes.filter((b) => b.part === "arms" && b.side === -1).length, arms.filter((a) => a.side === -1).length);
    assert.equal(boxes.filter((b) => b.part === "arms" && b.side === 1).length, arms.filter((a) => a.side === 1).length);
    for (const p of ["head", "body", "legs"]) assert.equal(boxes.filter((b) => b.part === p).length, 1, `${id} ${p}`);
    // 팔 상자 하나의 자리: 과녁 기준 (x 오른쪽, y 앞) 을 과녁이 보는 쪽으로 돌린 자리
    const a = arms[0], b = boxes.filter((x) => x.part === "arms")[0].box;
    const c = Math.cos(t.yaw), s = Math.sin(t.yaw);
    assert.ok(Math.abs(b.cx - (t.x + a.x * c - a.y * s)) < 1e-9 && Math.abs(b.cy - (t.y + a.x * s + a.y * c)) < 1e-9 && Math.abs(b.yaw - (t.yaw + a.turn)) < 1e-9);
  }
});

test("부위마다 보이는 곳을 쏘면 그 부위에 맞고, 피해는 수치표의 배율대로다 (서 있는 과녁)", () => {
  for (const [part, side] of [["head", 0], ["body", 0], ["legs", 0], ["arms", -1], ["arms", 1]]) {
    const g = setup(15.5, 9.0);
    const p = t03(g, part, side);
    assert.ok(p, `${part}${side} 의 보이는 점이 없다`);
    const hit = shootOnce(g, aimAt(g, p)).find((e) => e.type === "hit");
    assert.ok(hit, `${part}${side} 를 못 맞혔다`);
    assert.equal(hit.part, part, `${part}${side} 를 노렸는데 ${hit.part}`);
    assert.equal(hit.damage, expectedRaw(RIFLE, part, hit.dist));
  }
});

test("보이는 팔을 쏘면 팔: 서 있는 과녁의 배 앞 손과 아래팔, 되쏘는 과녁의 앞으로 뻗은 팔. 그 위아래 보이는 가슴과 배는 몸통", () => {
  // 서 있는 과녁(target_03, 서쪽을 봄): 배 앞 손(소총을 든 왼손)
  const g = setup(15.5, 9.0);
  const t = target(g, "target_03");
  const hand = TARGET.postures.ready.arms[2]; // 왼손 (x, y: 과녁 기준)
  const handAt = [t.x - hand.y * Math.sin(t.yaw) + hand.x * Math.cos(t.yaw), t.y + hand.y * Math.cos(t.yaw) + hand.x * Math.sin(t.yaw), (hand.z[0] + hand.z[1]) / 2];
  assert.equal(shootOnce(g, aimAt(g, handAt)).find((e) => e.type === "hit")?.part, "arms");
  // 되쏘는 과녁(target_04, 남쪽을 봄): 앞으로 뻗은 왼손. 2m 앞(남쪽, 골목이 좁아 설 수 있는 x 17.5)에서
  const g2 = setup(17.5, 12.5);
  hold(g2, 1, {});
  const t4 = target(g2, "target_04");
  t4.seenTick = null;
  const lh = TARGET.postures.aim.arms[2];
  const c = Math.cos(t4.yaw), s = Math.sin(t4.yaw);
  const lhAt = [t4.x + lh.x * c - lh.y * s, t4.y + lh.x * s + lh.y * c, (lh.z[0] + lh.z[1]) / 2];
  assert.equal(shootOnce(g2, aimAt(g2, lhAt)).find((e) => e.type === "hit")?.part, "arms", "앞으로 뻗은 팔");
  const g3 = setup(17.5, 12.5);
  hold(g3, 1, {});
  const body = aimPoint(target(g3, "target_04"), "body", 0, eyePosition(g3.player));
  assert.ok(body[2] < 1.3, `겨눈 팔 아래 배 ${body[2]}`);
  assert.equal(shootOnce(g3, aimAt(g3, body)).find((e) => e.type === "hit")?.part, "body");
});

test("팔은 몸통보다 덜 아프고, 소총으로 팔만 맞히면 정해진 발 수에 쓰러진다", () => {
  const g = setup(15.5, 9.0);
  const aim = aimAt(g, t03(g, "arms", 1));
  const hits = [shootOnce(g, aim).find((e) => e.type === "hit")];
  const want = Math.ceil(TARGET.hp / expectedRaw(RIFLE, "arms", hits[0].dist));
  while (hits.length < want) hits.push(shootOnce(g, aim).find((e) => e.type === "hit"));
  assert.ok(hits.every((h) => h.part === "arms"), hits.map((h) => h.part).join(","));
  assert.ok(hits[0].damage < expectedRaw(RIFLE, "body", hits[0].dist));
  assert.equal(hits.at(-1).killed, true);
  assert.equal(hits.slice(0, -1).some((h) => h.killed), false, `${want}발 전에 쓰러지면 안 된다`);
});

// 쉬는 자세(플레이어의 몸)의 경계. 비스듬히 쏘면 앞으로 더 나온 몸통 앞면에 먼저 닿으므로 옆자리에서 똑바로 쏜다
test("쉬는 자세의 몸통과 팔의 경계: 몸통 끝 안쪽은 몸통, 팔 안쪽 끝은 팔, 팔 바깥은 빗나간다", () => {
  const { body } = TARGET.parts;
  const boxes = bodyHitboxes(17.5, 9.0, 0, Math.PI / 2, 1); // 서쪽을 본다
  const cases = [
    [body.width / 2 - 0.01, "body"],
    [body.width / 2 + 0.01, "arms"],
    [ARMS.side + ARMS.width / 2 - 0.01, "arms"],
    [ARMS.side + ARMS.width / 2 + 0.02, null],
  ];
  for (const side of [-1, 1]) {
    for (const [d, want] of cases) {
      const eye = [15.5, 9.0 + side * d, PART_Z.arms];
      let best = null;
      for (const b of boxes) {
        const r = rayBox(eye, [1, 0, 0], b.box, 10);
        if (r && (!best || r.dist < best.dist)) best = { dist: r.dist, part: b.part };
      }
      assert.equal(best?.part ?? null, want, `옆으로 ${side * d}m`);
    }
  }
  assert.equal(localHitboxes().filter((b) => b.part === "arms").length, 2, "쉬는 자세는 팔 둘");
});

test("과녁이 몸을 막는 기둥은 쉬는 자세의 팔까지 덮는다", () => {
  const g = createGame(plan);
  const col = targetColliders([target(g, "target_03")])[0];
  assert.ok(Math.abs(col.hx - (ARMS.side + ARMS.width / 2)) < 1e-9, `hx=${col.hx}`);
});
