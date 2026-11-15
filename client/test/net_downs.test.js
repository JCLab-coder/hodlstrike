// 화면이 아는 쓰러짐 (기획서 5-7, shared/net/downs.js): 받은 쓰러짐은 이어 그린 장에서 아직 서 있어도 먼저 맞히지 않는다
import assert from "node:assert/strict";
import { test } from "node:test";

import { noteDowns, shownPeople } from "../../shared/net/downs.js";

const other = (id, dead = 0) => [id, 1, 0, 0, 0, 0, 0, 1.8, dead ? 1 : 0, 0, 0];
const sample = (ids) => ({ others: new Map(ids.map((id) => [id, { id, x: 0, y: 5, z: 0, yaw: Math.PI, h: 1.8, dead: false }])) });

test("받은 쓰러짐은 그린 장에서 서 있어도 먼저 맞힐 사람에서 빠진다", () => {
  const down = new Map();
  // 방 시각 100 에 2 가 쓰러졌다 (hits 의 7번째 칸이 1). 같은 snap 의 others 에도 쓰러짐
  noteDowns(down, { rt: 100, hits: [[1, 2, "body", 30, 30, 0, 1, 100]], others: [other(2, 1)] });
  assert.deepEqual([...down.keys()], [2]);
  assert.deepEqual(shownPeople(sample([2, 3]), down).map((p) => p.id), [3]);
  // 쓰러지지 않은 맞힘은 넣지 않는다
  noteDowns(down, { rt: 102, hits: [[1, 3, "body", 30, 30, 70, 0, 102]] });
  assert.equal(down.has(3), false);
});

test("다시 태어남이나 그 뒤 snap 에서 서 있으면 다시 맞힐 수 있다", () => {
  const down = new Map();
  noteDowns(down, { rt: 100, hits: [[1, 2, "body", 30, 30, 0, 1, 100]] });
  // 그 전 방 시각의 snap 이 늦게 와도 빼지 않는다
  noteDowns(down, { rt: 98, others: [other(2, 0)] });
  assert.equal(down.has(2), true);
  // 다시 태어남 (spawns 의 [번호, 틱, 방 시각])
  noteDowns(down, { rt: 290, spawns: [[2, 290, 290]] });
  assert.equal(down.has(2), false);
  // 새 라운드: 다시 태어남 없이 그 뒤 방 시각의 snap 에서 쓰러지지 않음
  noteDowns(down, { rt: 300, hits: [[1, 2, "head", 100, 100, 0, 1, 300]] });
  noteDowns(down, { rt: 700, others: [other(2, 0)] });
  assert.equal(down.has(2), false);
  assert.deepEqual(shownPeople(null, down), []);
});
