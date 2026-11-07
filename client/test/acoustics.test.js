// 공간 고르기와 섞기 (view/acoustics.js). 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildColliders } from "../../shared/sim/collision.js";
import { rayBox } from "../../shared/sim/raycast.js";
import { SLAP, SPACE, createMixer, farMix, measureSpace, slapTaps, stepMixer } from "../src/view/acoustics.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const boxes = buildColliders(plan);
const at = (x, y) => measureSpace(boxes, [x, y, 1.6]).space;

test("시험 맵의 자리마다 공간: 마당은 트임, 큰 골목과 샛골목과 북쪽 길은 골목, 차양 아래는 지붕 아래", () => {
  assert.equal(at(5, 3), "open", "마당");
  assert.equal(at(2, 1.5), "open", "시작 자리");
  assert.equal(at(8, 12), "alley", "큰 골목 (폭 4m)");
  assert.equal(at(12, 9), "alley", "샛골목 (폭 2m)");
  assert.equal(at(10, 18), "alley", "북쪽 길 (폭 4m)");
  assert.equal(at(18, 13), "alley", "동쪽 골목");
  assert.equal(at(1.5, 18.5), "roof", "차양 아래");
  assert.equal(at(5, 18.5), "alley", "차양 밖 북쪽 길");
});

test("맵에 공간을 적지 않는다: 같은 자리도 상자가 바뀌면 공간이 바뀐다", () => {
  const roofless = buildColliders({ ...plan, canopies: [] });
  assert.equal(measureSpace(roofless, [1.5, 18.5, 1.6]).space, "alley");
  const r = measureSpace(boxes, [8, 12, 1.6]);
  assert.ok(Math.abs(r.width - 4) < 0.2, `큰 골목 폭 ${r.width}`);
});

test("공간이 바뀌면 mixSeconds 동안 곧게 섞고, 섞는 도중에 또 바뀌면 그 몫에서 다시 섞는다", () => {
  const mx = createMixer("open");
  assert.deepEqual(stepMixer(mx, "open", 0), { alley: 0, open: 1, roof: 0, indoor: 0 });
  stepMixer(mx, "alley", 1);
  const half = stepMixer(mx, "alley", 1 + SPACE.mixSeconds / 2);
  assert.ok(Math.abs(half.alley - 0.5) < 1e-9 && Math.abs(half.open - 0.5) < 1e-9);
  assert.equal(stepMixer(mx, "alley", 1 + SPACE.mixSeconds).alley, 1);
  stepMixer(mx, "roof", 2);
  const mid = stepMixer(mx, "roof", 2 + SPACE.mixSeconds / 2);
  assert.ok(Math.abs(mid.roof - 0.5) < 1e-9 && Math.abs(mid.alley - 0.5) < 1e-9);
  const sum = Object.values(mid).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
});

// ------------------------------------------------------------ 소리에 쓰는 셈 (3장, 2026-11-02)

test("담에서 되튀는 소리: 가까운 담부터 넷, 늦음은 2d/340 초, 멀수록 작다", () => {
  const taps = slapTaps([3, 30, 8, 1, 12, 20, 6, 40, 5, 9, 25, 7]);
  assert.equal(taps.length, SLAP.taps);
  assert.deepEqual(
    taps.map((t) => t.meters),
    [3, 5, 6, 7],
  ); // 1m 는 너무 가깝고(minM 1.5) 30, 40m 는 너무 멀다(maxM 24)
  assert.ok(Math.abs(taps[0].seconds - (2 * 3) / 340) < 1e-9);
  for (let i = 1; i < taps.length; i++) assert.ok(taps[i].gain < taps[i - 1].gain, `${i} 번째가 더 작아야 한다`);
});

test("되튈 담이 없으면 되튐도 없다 (들판)", () => {
  assert.equal(slapTaps([30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]).length, 0);
});

test("먼 소리 몫: 8m 안은 0, 25m 밖은 1, 사이는 곧게", () => {
  assert.equal(farMix(0), 0);
  assert.equal(farMix(8), 0);
  assert.equal(farMix(30), 1);
  assert.equal(farMix(25), 1);
  assert.ok(Math.abs(farMix(16.5) - 0.5) < 1e-9);
});

test("옆 광선을 토막으로 나눠 일찍 멈춰도, 상자를 모두 견준 거리와 같다 (볕골 자리 400곳)", () => {
  const big = buildColliders(JSON.parse(readFileSync(new URL("../../maps/byeotgol.json", import.meta.url), "utf8")));
  let n = 0;
  for (let x = 3; x < 96; x += 4.7) {
    for (let y = 3; y < 96; y += 4.7) {
      const eye = [x, y, 1.6];
      const got = measureSpace(big, eye).dists;
      for (let i = 0; i < SPACE.rays; i++) {
        const a = (i / SPACE.rays) * Math.PI * 2;
        const dir = [Math.cos(a), Math.sin(a), 0];
        let best = SPACE.maxDist;
        for (const b of big) {
          if (b.zMax < eye[2] - 0.01) continue;
          const r = rayBox(eye, dir, b, best);
          if (r && r.dist < best) best = r.dist;
        }
        assert.equal(got[i], +best.toFixed(2), `(${x.toFixed(1)}, ${y.toFixed(1)}) ${i}번 방향`);
      }
      n++;
    }
  }
  assert.ok(n >= 400);
});
