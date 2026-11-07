// 움직임과 충돌을 브라우저 없이 시험한다. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { MOVE, PLAYER, TICK_RATE } from "../src/config.js";
import { buildColliders } from "../../shared/sim/collision.js";
import { createPlayer, stepPlayer } from "../../shared/sim/player.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const boxes = buildColliders(plan);

const NORTH = 0;
const WEST = Math.PI / 2;
const SOUTH = Math.PI;
const EAST = -Math.PI / 2;

function run(p, seconds, keys = {}, yaw = p.yaw) {
  let maxZ = p.z;
  for (let i = 0; i < Math.round(seconds * TICK_RATE); i++) {
    stepPlayer(p, { yaw, pitch: 0, ...keys }, boxes);
    maxZ = Math.max(maxZ, p.z);
  }
  return maxZ;
}

test("시작 위치에서 북쪽으로 걸으면 서쪽 건물 남쪽 벽(y=8)에 막힌다", () => {
  const p = createPlayer(1.0, 1.5, NORTH);
  run(p, 4, { forward: true });
  assert.ok(Math.abs(p.y - (8 - 0.05 - PLAYER.radius)) < 0.01, `y=${p.y}`);
});

test("블록 바깥 담을 뚫고 나가지 못한다", () => {
  const p = createPlayer(2.0, 1.5, WEST);
  run(p, 3, { forward: true });
  assert.ok(p.x >= 0.05 + PLAYER.radius - 0.01, `x=${p.x}`);
  const q = createPlayer(2.0, 1.5, SOUTH);
  run(q, 3, { forward: true });
  assert.ok(q.y >= 0.05 + PLAYER.radius - 0.01, `y=${q.y}`);
});

test("점프 높이가 설정값과 맞다", () => {
  const p = createPlayer(2.0, 1.5, NORTH);
  run(p, 0.1);
  const top = run(p, 1.5, { jump: true });
  assert.ok(Math.abs(top - MOVE.jumpHeight) < 0.06, `top=${top}`);
});

test("점프로 0.8m 상자 위에 올라선다", () => {
  // crate_02: 가운데 (4.2, 4.3), 한 변 0.8, 10도 돌아감. 남쪽에서 다가가며 점프한다.
  const p = createPlayer(4.2, 3.2, NORTH);
  run(p, 0.05);
  run(p, 0.35, { forward: true, jump: true });
  run(p, 0.25, { forward: true, walk: true });
  run(p, 0.5);
  assert.ok(Math.abs(p.z - 0.8) < 1e-6 && p.grounded, `z=${p.z}`);
});

test("1.2m 상자는 점프로 올라서지 못한다", () => {
  // crate_01: 가운데 (3.0, 4.0), 한 변 1.2
  const p = createPlayer(3.0, 2.6, NORTH);
  run(p, 1.0, { forward: true, jump: true });
  run(p, 0.5);
  assert.equal(p.z, 0);
  assert.ok(p.y < 4.0 - 0.6, `y=${p.y}`);
});

test("상자 가장자리 밖으로 걸어 나가면 떨어진다", () => {
  const p = createPlayer(4.2, 4.3, NORTH);
  p.z = 0.8;
  run(p, 0.1);
  assert.equal(p.z, 0.8);
  run(p, 1.0, { forward: true });
  assert.equal(p.z, 0);
});

test("샛골목의 열린 문(x=14)은 지나갈 수 있다", () => {
  const p = createPlayer(11.0, 9.0, EAST);
  run(p, 2.0, { forward: true });
  assert.ok(p.x > 16, `x=${p.x}`);
});

test("열린 문의 문틀 위로는 머리가 걸린다", () => {
  const p = createPlayer(14.0, 9.0, NORTH);
  const top = run(p, 1.0, { jump: true });
  assert.ok(top + PLAYER.height <= 2.1 + 1e-6, `head=${top + PLAYER.height}`);
});

test("닫힌 문(남동쪽 건물, x=10)은 지나가지 못한다", () => {
  const p = createPlayer(8.0, 3.0, EAST);
  run(p, 2.0, { forward: true });
  assert.ok(p.x <= 10 - 0.1 - PLAYER.radius + 0.01, `x=${p.x}`);
});

test("Shift 를 누르면 설정한 걷기 속도로 움직인다", () => {
  const p = createPlayer(2.0, 1.0, NORTH);
  run(p, 0.5, { forward: true, walk: true });
  const y0 = p.y;
  run(p, 1.0, { forward: true, walk: true });
  assert.ok(Math.abs(p.y - y0 - MOVE.walkSpeed) < 0.01, `dy=${p.y - y0}`);
});

test("벽마다 몸을 비비며 블록을 한 바퀴 돌아도 빠져나가지 않는다", () => {
  // 블록 안 모든 걸을 수 있는 칸 가운데에서 여덟 방향으로 3초씩 달린다
  const inside = (x, y) => plan.areas.some(({ rect: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  for (const area of plan.areas) {
    const [x0, y0, x1, y1] = area.rect;
    for (let x = x0 + 1; x < x1; x += 2) {
      for (let y = y0 + 1; y < y1; y += 2) {
        for (let k = 0; k < 8; k++) {
          const p = createPlayer(x, y, (k * Math.PI) / 4);
          if (boxes.some((b) => Math.abs(b.cx - x) < b.hx + PLAYER.radius && Math.abs(b.cy - y) < b.hy + PLAYER.radius && b.zMin < 1)) continue;
          run(p, 3, { forward: true, right: k % 2 === 1 });
          assert.ok(inside(p.x, p.y), `${area.id} (${x},${y}) 방향 ${k} 에서 ${p.x.toFixed(2)},${p.y.toFixed(2)} 로 빠짐`);
        }
      }
    }
  }
});
