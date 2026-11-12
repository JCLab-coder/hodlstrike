// 봇은 감각을 거친 것만 안다 (기획서 5-2, docs/봇.md 2-2). 판단(걷는 봇)은 방, 로비, 감각의 세상을 부르지 않고,
// 감각이 건네는 알아챈 것에는 소리를 낸 사람이 실리지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildBotMap, lineBlocked, randomSpot } from "../../shared/bot/map.js";
import { createSenses, perceive } from "../../shared/bot/senses.js";
import { createWalker, think } from "../../shared/bot/walker.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/byeotgol.json", import.meta.url), "utf8"));

test("걷는 봇은 지도와 dmath 만 부른다 (방, 로비, 감각, 서버를 부르지 않는다)", () => {
  const src = readFileSync(new URL("../../shared/bot/walker.js", import.meta.url), "utf8");
  const from = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual(from.sort(), ["../sim/dmath.js", "./map.js"]);
  assert.ok(!/senseWorld|room|lobby|seats/.test(src.replace(/^\/\/.*$/gm, "")), "걷는 봇의 코드에 세상이나 방이 나온다");
});

test("알아챈 것: 칸이 정해져 있고 들은 소리에는 낸 사람이 없다, 벽 너머는 못 본다", () => {
  const map = buildBotMap(plan);
  const s = createSenses({ map });
  const person = (id, team, x, y, yaw = 0) => ({ id, team, alive: true, dead: false, hp: 100, x, y, z: 0, h: 1.8, eye: [x, y, 1.7], yaw, pitch: 0, white: 0 });
  // 봇은 북쪽을 보고, 상대는 앞 5m. 몸 세 점이 모두 트인 자리를 지도에서 고른다
  let n = 0;
  const rng = () => ((n = (n * 1103515245 + 12345) % 2147483648) / 2147483648);
  let ax;
  let ay;
  for (let k = 0; k < 500; k++) {
    const [x, y] = randomSpot(map, rng);
    if ([0.5, 1.1, 1.6].every((z) => !lineBlocked(map, [x, y, 1.7], [x, y + 5, z]))) {
      [ax, ay] = [x, y];
      break;
    }
  }
  assert.ok(ax !== undefined);
  const world = { tick: 10, people: [person(1, "wolf", ax, ay), person(2, "tiger", ax, ay + 5, Math.PI)], smokes: [], noises: [{ kind: "step", by: 2, at: [ax, ay + 5, 0], material: "dirt" }] };
  const pc = perceive(s, world, 1);
  assert.deepEqual(Object.keys(pc).sort(), ["heard", "me", "memory", "round", "seen", "tick"]);
  assert.deepEqual(Object.keys(pc.memory).sort(), ["heard", "seen"]);
  assert.equal(pc.seen.length, 1);
  assert.deepEqual(Object.keys(pc.seen[0]).sort(), ["at", "dist", "id", "team"]);
  assert.equal(pc.heard.length, 1);
  assert.deepEqual(Object.keys(pc.heard[0]).sort(), ["dir", "dist", "kind", "tick"]);
  assert.ok(Object.isFrozen(pc));
  // 다른 사람의 총소리는 화면이 내므로 (5-3, 규약 판 13) 같은 셈으로 듣는다. 낸 사람은 싣지 않는다
  const shot = perceive(s, { ...world, tick: 11, noises: [{ kind: "shot", by: 2, at: [ax, ay + 5, 1.7], weapon: "rifle" }] }, 1);
  assert.equal(shot.heard.length, 1);
  assert.equal(shot.heard[0].kind, "shot");
  assert.ok(!("by" in shot.heard[0]) && !("id" in shot.heard[0]));
  // 내가 쏜 소리는 남의 소리로 듣지 않는다
  const mine = perceive(s, { ...world, tick: 12, noises: [{ kind: "shot", by: 1, at: [ax, ay, 1.7], weapon: "rifle" }] }, 1);
  assert.equal(mine.heard.length, 0);
  // 하얀 화면이면 못 본다
  const white = perceive(s, { ...world, tick: 13, people: [{ ...person(1, "wolf", ax, ay), white: 0.9 }, person(2, "tiger", ax, ay + 5)] }, 1);
  assert.equal(white.seen.length, 0);
  // 걷는 봇은 알아챈 것만으로 입력을 낸다
  const it = think(createWalker({ map, seed: 3 }), pc);
  assert.equal(typeof it.yaw, "number");
  assert.ok("forward" in it && !("id" in it));
});
