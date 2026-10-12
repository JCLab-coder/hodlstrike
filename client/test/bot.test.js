// 플레이 프로그램 (src/bot/). 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { runHeadless } from "../src/bot/headless.js";
import { createNav, findPath } from "../src/bot/nav.js";
import { observe } from "../src/bot/observe.js";
import { createGame } from "../src/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));

test("길찾기: 폭 0.9m 샛골목 문으로 지나간다", () => {
  const nav = createNav(plan);
  const path = findPath(nav, [12, 9], [17, 9.5]);
  assert.ok(path, "길이 없다");
  assert.ok(path.some((p, i) => i && (p[0] - 14) * (path[i - 1][0] - 14) <= 0), "문을 지나지 않는다");
});

test("길찾기: 닫힌 건물 안으로는 길이 없다", () => {
  assert.equal(findPath(createNav(plan), [3, 4], [13, 13]), null);
});

test("보기: 벽 너머 군인은 보이지 않고, 트인 곳의 군인은 보인다", () => {
  const g = createGame(plan, 1);
  // 마당 가운데에서 서쪽(마당 북서쪽 구석의 군인 쪽)을 보면 보인다
  Object.assign(g.player, { x: 5, y: 5, yaw: Math.atan2(-(1 - 5), 7 - 5), pitch: 0 });
  assert.ok(observe(g).enemies.some((e) => e.id === "target_01"));
  // 서쪽 건물 담 너머(큰 골목)의 군인은 같은 쪽을 봐도 보이지 않는다
  Object.assign(g.player, { x: 3, y: 5, yaw: Math.atan2(-(8 - 3), 15.2 - 5), pitch: 0 });
  assert.ok(!observe(g).enemies.some((e) => e.id === "target_02"));
});

test("Node 한 판: 같은 시드, 같은 목표면 같은 길", () => {
  const a = runHeadless({ plan, goal: "tour", seed: 4, maxTicks: 1200, until: () => false });
  const b = runHeadless({ plan, goal: "tour", seed: 4, maxTicks: 1200, until: () => false });
  assert.deepEqual(a.log.ticks, b.log.ticks);
  const c = runHeadless({ plan, goal: "tour", seed: 5, maxTicks: 1200, until: () => false });
  assert.notDeepEqual(a.log.ticks, c.log.ticks);
});

test("Node 한 판: hunt 는 다섯 군인을 모두 쓰러뜨린다, 쏜 발마다 노린 적까지 가리는 것이 없다", () => {
  const r = runHeadless({ plan, goal: "hunt", seed: 1, maxTicks: 60 * 90 });
  assert.equal(new Set(r.log.kills).size, plan.targets.length);
  assert.ok(r.log.shotChecks.length > 0 && r.log.shotChecks.every((s) => s.aimed && s.clear));
});
