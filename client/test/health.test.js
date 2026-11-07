// 플레이어 체력과 방탄복, 맞은 방향, 쓰러짐과 다시 시작, 되쏘는 과녁, 내 수류탄, 발소리. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { FOOTSTEP, HEALTH, MOVE, PLAYER, SHOOTER, TICK_RATE } from "../src/config.js";
import { createHealth, hitDirection, hurtPlayer, playerHitboxes, footstep } from "../../shared/sim/health.js";
import { canSee } from "../../shared/sim/shooter.js";
import { burst, createGame, stepGame } from "../../shared/sim/game.js";
import { createPlayer, stepPlayer } from "../../shared/sim/player.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

function setup(x, y, yaw = 0, seed = 1) {
  const g = createGame(plan, seed);
  Object.assign(g.player, { x, y, yaw });
  return g;
}
const step = (g, input = {}, n = 1) => {
  const out = [];
  for (let i = 0; i < n; i++) for (const e of stepGame(g, { yaw: g.player.yaw, pitch: g.player.pitch, ...input })) out.push({ ...e, tick: g.tick - 1 });
  return out;
};

// ------------------------------------------------------------ 맞은 방향

test("맞은 방향: 보는 쪽 0, 오른쪽 90, 왼쪽 -90, 뒤 180 (숫자로)", () => {
  const north = { x: 0, y: 0, yaw: 0 };
  assert.equal(hitDirection(north, [0, 5, 1]), 0);
  assert.equal(hitDirection(north, [5, 0, 1]), 90); // 동쪽은 북쪽을 볼 때 오른쪽
  assert.equal(hitDirection(north, [-5, 0, 1]), -90);
  assert.equal(hitDirection(north, [0, -5, 1]), 180);
  assert.ok(near(hitDirection(north, [5, 5, 1]), 45));
  assert.ok(near(hitDirection(north, [-3, -3, 9]), -135), "높이는 무시");
  // 동쪽을 볼 때(yaw -90도): 북쪽은 왼쪽, 남쪽은 오른쪽
  const east = { x: 2, y: 3, yaw: -Math.PI / 2 };
  assert.ok(near(hitDirection(east, [2, 10, 0]), -90));
  assert.ok(near(hitDirection(east, [2, -10, 0]), 90));
  assert.ok(near(hitDirection(east, [10, 3, 0]), 0));
  // 몇 바퀴 돌아도 같다
  assert.ok(near(hitDirection({ x: 0, y: 0, yaw: 4 * Math.PI }, [5, 0, 0]), 90));
});

// ------------------------------------------------------------ 체력과 방탄복

test("방탄복은 몸통과 팔을 관통력만큼만 통과시키고, 머리와 다리는 그대로 들어온다 (숫자로)", () => {
  const h = createHealth();
  assert.deepEqual([h.hp, h.armor, h.vest], [HEALTH.hp, HEALTH.armor, true]);
  const body = hurtPlayer(h, "body", 20, 0.6, [0, 0, 0], 10);
  assert.ok(near(body.damage, 12) && near(h.hp, 88) && near(h.armor, 92));
  hurtPlayer(h, "head", 30, 0.6, [0, 0, 0], 11);
  assert.ok(near(h.hp, 58) && near(h.armor, 92));
  hurtPlayer(h, "legs", 15, 0.6, [0, 0, 0], 12);
  assert.ok(near(h.hp, 43));
  assert.deepEqual(h.lastHit, { tick: 12, from: [0, 0, 0], damage: 15 });
});

test("체력이 0 이 되면 쓰러지고, 쓰러진 뒤에는 더 맞지 않는다", () => {
  const h = createHealth();
  const ev = hurtPlayer(h, "head", 500, 0.6, [0, 0, 0], 7);
  assert.equal(ev.killed, true);
  assert.deepEqual([h.hp, h.dead, h.downTick], [0, true, 7]);
  assert.equal(hurtPlayer(h, "body", 10, 0.6, [0, 0, 0], 8), null);
});

test("쓰러지면 움직이거나 쏘지 못하고, respawnTicks 뒤 시작 자리에서 체력과 방탄복을 채워 다시 시작한다", () => {
  const g = setup(5, 4, 1); // 마당
  step(g, {}); // tick 0
  hurtPlayer(g.health, "head", 500, 0.6, [0, 0, 0], g.tick);
  const down = g.tick;
  // 쓰러진 틱(down)부터 respawnTicks 가 지난 틱에 다시 시작한다. 그 앞 틱까지는 쓰러져 있다.
  const ev = step(g, { forward: true, fire: true }, down + HEALTH.respawnTicks - g.tick);
  assert.ok(near(g.player.x, 5) && near(g.player.y, 4), "쓰러진 동안 움직이지 않는다");
  assert.equal(ev.filter((e) => e.type === "shot").length, 0, "쏘지 못한다");
  assert.equal(g.health.dead, true);
  const back = step(g, {}).find((e) => e.type === "playerRespawn");
  assert.equal(back.tick, down + HEALTH.respawnTicks);
  assert.deepEqual([g.player.x, g.player.y], plan.spawns[0].at);
  assert.deepEqual([g.health.hp, g.health.armor, g.health.dead], [HEALTH.hp, HEALTH.armor, false]);
});

test("앉으면 플레이어 판정 상자도 낮아진다", () => {
  const p = createPlayer(0, 0, 0);
  const h = createHealth();
  const head = () => playerHitboxes(p, h).find((b) => b.part === "head").box;
  assert.ok(near(head().zMax, PLAYER.height, 0.03), `서서 머리 꼭대기 ${head().zMax}`);
  for (let i = 0; i < 20; i++) stepPlayer(p, { yaw: 0, pitch: 0, crouch: true }, []);
  assert.ok(near(head().zMax, PLAYER.crouchHeight, 0.03), `앉아서 머리 꼭대기 ${head().zMax}`);
});

// ------------------------------------------------------------ 되쏘는 과녁 (target_04: 동쪽 골목 (18, 14.5), 남쪽을 본다)

const SHOOTER_SPOT = [18, 10.5]; // 남쪽 4m

test("되쏘는 과녁은 보는 쪽 시야각 안, range 안, 벽에 막히지 않았을 때만 본다", () => {
  const g = createGame(plan);
  const t = g.targets.find((x) => x.id === "target_04");
  assert.equal(t.shoots, true);
  const at = (x, y) => canSee(g.boxes, t, { x, y, z: 0, crouch: 0 });
  assert.equal(at(...SHOOTER_SPOT), true, "남쪽 4m");
  assert.equal(at(18, 16.5), false, "등 뒤(북쪽)");
  assert.equal(at(12, 13), false, "가운데 건물 너머");
  t.up = false;
  assert.equal(at(...SHOOTER_SPOT), false, "쓰러진 과녁은 못 본다");
});

test("처음 보고 reactionTicks 뒤 첫 발, 그 뒤 intervalTicks 마다 쏜다. 안 보이면 다시 처음부터", () => {
  const g = setup(...SHOOTER_SPOT, Math.PI);
  const ev = step(g, {}, SHOOTER.reactionTicks + 3 * SHOOTER.intervalTicks + 1);
  const shots = ev.filter((e) => e.type === "enemyShot").map((e) => e.tick);
  assert.deepEqual(shots, [0, 1, 2, 3].map((i) => SHOOTER.reactionTicks + i * SHOOTER.intervalTicks));
  // 가운데 건물 뒤로 숨으면 쏘지 않는다
  Object.assign(g.player, { x: 12, y: 13 });
  assert.deepEqual(step(g, {}, 3 * SHOOTER.intervalTicks).filter((e) => e.type === "enemyShot"), []);
});

test("되쏘는 과녁은 잘 빗나가고, 맞으면 부위 피해가 방탄복을 거쳐 들어오고 맞은 방향이 과녁 쪽이다", () => {
  const g = setup(18, 8.5, Math.PI); // 남쪽 6m 에서 남쪽을 본다 (과녁은 등 뒤)
  g.health.hp = 1e9; // 몇 발이나 맞는지 세려고 쓰러지지 않게
  const ev = step(g, {}, SHOOTER.reactionTicks + 39 * SHOOTER.intervalTicks + 1);
  const shots = ev.filter((e) => e.type === "enemyShot");
  const hits = ev.filter((e) => e.type === "playerHit");
  assert.equal(shots.length, 40);
  const rate = hits.length / shots.length;
  assert.ok(rate > 0.05 && rate < 0.5, `맞힌 비율 ${hits.length}/${shots.length}`);
  for (const h of hits) assert.ok(near(hitDirection(g.player, h.from), 180, 1e-6), `맞은 방향 ${hitDirection(g.player, h.from)}`);
  const body = hits.find((h) => h.part === "body" && h.absorbed > 0);
  if (body) assert.ok(near(body.damage, SHOOTER.damage * SHOOTER.armorPenetration));
});

// ------------------------------------------------------------ 내 수류탄

test("내 폭발 수류탄에 나도 다친다 (방탄복을 거쳐), 담 뒤면 멀쩡하다", () => {
  const g = setup(12.5, 9.0, -Math.PI / 2);
  step(g, {});
  const events = [];
  burst(g, { id: 1, type: "frag", x: 13.5, y: 9.0, z: 0.05 }, g.tick, events);
  const hit = events.find((e) => e.type === "playerHit");
  assert.ok(hit && hit.damage > 0 && hit.absorbed > 0, JSON.stringify(hit));
  assert.ok(near(g.health.hp, HEALTH.hp - hit.damage));
  // 샛골목 담(x 14) 동쪽, 문 구멍 밖(y 8.2) 에서 터지면 담 서쪽 (13.0, 8.3) 의 나는 멀쩡하다
  const g2 = setup(13.0, 8.35, 0);
  step(g2, {});
  const e2 = [];
  burst(g2, { id: 2, type: "frag", x: 14.6, y: 8.2, z: 0.05 }, g2.tick, e2);
  assert.equal(e2.find((e) => e.type === "playerHit"), undefined);
  assert.equal(g2.health.hp, HEALTH.hp);
});

// ------------------------------------------------------------ 발소리

function stepsWhile(input, seconds = 3) {
  const g = setup(2, 1.5, 0); // 마당 시작 자리에서 북쪽으로
  const ev = step(g, input, seconds * TICK_RATE);
  return { g, steps: ev.filter((e) => e.type === "footstep") };
}

test("그냥 걸으면 보폭(stride)마다 발소리가 난다", () => {
  const { g, steps } = stepsWhile({ forward: true }, 1);
  // 1초에 5m 남짓 (가속 0.1초)
  const walked = g.player.y - 1.5;
  assert.equal(steps.length, Math.floor(walked / FOOTSTEP.stride), `${walked}m, ${steps.length}번`);
  assert.ok(steps.length >= 2);
});

test("Shift 로 천천히 걸으면, 앉아 걸으면, 서 있으면 발소리가 나지 않는다", () => {
  assert.equal(stepsWhile({ forward: true, walk: true }).steps.length, 0, "Shift");
  assert.equal(stepsWhile({ forward: true, crouch: true }).steps.length, 0, "앉아서");
  assert.equal(stepsWhile({}).steps.length, 0, "서 있음");
  assert.ok(MOVE.walkSpeed * 3 > FOOTSTEP.stride, "Shift 로도 보폭보다 멀리 갔다");
});

test("공중에서는 세지 않고, 땅을 디딘 동안만 모은다 (숫자로)", () => {
  const h = createHealth();
  const run = { grounded: true, crouch: 0, vx: 0, vy: MOVE.runSpeed };
  const air = { ...run, grounded: false };
  assert.equal(footstep(h, run, 1.5), false);
  assert.equal(footstep(h, air, 1.5), false, "공중이면 모은 거리를 버린다");
  assert.equal(h.stepDistance, 0);
  assert.equal(footstep(h, run, 1.5), false);
  assert.equal(footstep(h, run, 0.6), true, "2.1m 에서 한 번");
  assert.ok(near(h.stepDistance, 0.1));
});
