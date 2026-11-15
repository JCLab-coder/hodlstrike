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
  assert.deepEqual(Object.keys(pc).sort(), ["heard", "hurt", "me", "memory", "nades", "round", "seen", "tick"]);
  assert.deepEqual(Object.keys(pc.memory).sort(), ["heard", "seen"]);
  assert.equal(pc.seen.length, 1);
  // aim: 겨눌 높이 (5-7, 사람 눈으로 보이는 부위). 몸통이 트였으니 몸통 (발 위 1.1m)
  assert.deepEqual(Object.keys(pc.seen[0]).sort(), ["aim", "at", "dist", "id", "team"]);
  assert.equal(pc.seen[0].aim, 1.1);
  // 제 눈 자리 (5-7, 몸이 이 자리에서 겨눈다)
  assert.deepEqual(pc.me.eye, [ax, ay, 1.7]);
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
  // 남의 수류탄 (5-5): 보이면 종류와 자리만 (던진 사람은 싣지 않는다), 내 것은 남의 것으로 보지 않는다, 뒤에 있으면 못 본다
  const nade = (by, y) => ({ by, key: `${by}:1`, type: "frag", at: [ax, y, 1.0], resting: false, left: 30 });
  const seeNade = perceive(s, { ...world, tick: 14, nades: [nade(2, ay + 3), nade(1, ay + 2), nade(2, ay - 3)] }, 1);
  assert.equal(seeNade.nades.length, 1);
  assert.deepEqual(Object.keys(seeNade.nades[0]).sort(), ["at", "key", "resting", "type"]);
  // 맞음 (5-5): 화면의 화살표처럼 쏜 쪽만 (쏜 사람은 싣지 않는다)
  const hurtPc = perceive(s, { ...world, tick: 15, people: [{ ...person(1, "wolf", ax, ay), hurt: { from: [ax, ay - 10, 1.7], age: 3 } }, person(2, "tiger", ax, ay + 5)] }, 1);
  assert.deepEqual(Object.keys(hurtPc.hurt).sort(), ["age", "dir"]);
  assert.ok(Math.abs(Math.abs(hurtPc.hurt.dir) - Math.PI) < 1e-6, "등 뒤에서 맞으면 뒤쪽");
  // 하얀 화면이면 못 본다
  const white = perceive(s, { ...world, tick: 13, people: [{ ...person(1, "wolf", ax, ay), white: 0.9 }, person(2, "tiger", ax, ay + 5)] }, 1);
  assert.equal(white.seen.length, 0);
  // 걷는 봇은 알아챈 것만으로 입력을 낸다
  const it = think(createWalker({ map, seed: 3 }), pc);
  assert.equal(typeof it.yaw, "number");
  assert.ok("forward" in it && !("id" in it));
});
