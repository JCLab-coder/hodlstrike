// 폭발의 겉모습 계산: 불덩이 조각과 남는 연기, 화면 흔들림과 둘레가 밝아짐(거리로 줄고 담 뒤면 0), 그을음과 파편.
// client/src/view/blastfx.js, view/impacts.js 의 addBlastMarks. 목표는 docs/화풍.md 2.5 (실제 화면은 harness/blast.mjs 가 잰다)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { BLAST } from "../src/config.js";
import { buildColliders } from "../src/sim/collision.js";
import { addBlast, blastDebug, blastLight, blastShake, createBlastFx, firePieces, nearFade, smokePuffs, stepBlastFx } from "../src/view/blastfx.js";
import { addBlastMarks, createImpacts } from "../src/view/impacts.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/byeotgol.json", import.meta.url), "utf8"));
const boxes = buildColliders(plan);
const AT = [74, 24.5, 0.05]; // 동쪽 큰길 (harness/blast.mjs 의 바라보고 3m 자리)

test("불덩이는 조각 여럿이 늦게 피어 부풀고, 다 피고 지면 사라진다", () => {
  const st = createBlastFx();
  addBlast(st, AT, 100, 3, true);
  assert.equal(firePieces(st, 100).length, 1, "터진 틱에는 첫 조각 하나");
  const most = Math.max(...Array.from({ length: 30 }, (_, t) => firePieces(st, 100 + t).length));
  assert.equal(most, BLAST.fire.pieces);
  assert.equal(firePieces(st, 100 + BLAST.fire.ticks + BLAST.fire.stagger * BLAST.fire.pieces).length, 0);
  const d = blastDebug(st, 108);
  assert.ok(d.fires[0].size > blastDebug(st, 100).fires[0].size * 1.8, "부푼다");
});

test("연기는 불덩이가 진 뒤에도 남아 올라가고, 정한 틱이 지나면 치운다", () => {
  const st = createBlastFx();
  addBlast(st, AT, 0, 3, true);
  const late = smokePuffs(st, 90);
  assert.equal(late.length, BLAST.smoke.puffs);
  assert.ok(Math.max(...late.map((p) => p.pos[2])) > AT[2] + 1.2, "사람 키 넘게 올라간다");
  assert.ok(late.every((p) => p.pos[2] - AT[2] >= p.size * 0.45 - 1e-9), "바닥에 묻히지 않는다");
  stepBlastFx(st, BLAST.smoke.ticks + 1);
  assert.equal(st.blasts.length, 0);
});

test("흔들림과 밝아짐은 거리로 줄고, 터진 자리가 안 보이면(담 뒤) 0 이다", () => {
  const peak = (dist, seen) => {
    const st = createBlastFx();
    addBlast(st, AT, 0, dist, seen);
    let shake = 0;
    for (let t = 0; t < BLAST.shake.ticks; t++) {
      const s = blastShake(st, t);
      shake = Math.max(shake, Math.hypot(s.yaw, s.pitch));
    }
    return { shake, light: blastLight(st, 0), after: blastShake(st, BLAST.shake.ticks), lightAfter: blastLight(st, BLAST.light.ticks) };
  };
  const near = peak(3, true);
  const far = peak(12, true);
  const hidden = peak(3, false);
  assert.ok(near.shake >= 1 && near.shake <= 3.5, `3m 흔들림 ${near.shake}`);
  assert.ok(far.shake / near.shake <= 0.4);
  assert.ok(far.light / near.light <= 0.6);
  assert.equal(hidden.shake, 0);
  assert.equal(hidden.light, 0);
  assert.deepEqual(near.after, { yaw: 0, pitch: 0 });
  assert.equal(near.lightAfter, 0);
});

test("그을음은 바닥(과 가까운 담)에 남고, 파편은 바닥 재질의 부스러기로 튄다. 쇠 바닥이면 흙 부스러기로", () => {
  const st = createImpacts();
  const r = addBlastMarks(st, AT, 5, boxes, "dirt");
  assert.ok(st.scorches.length >= 2 && st.scorches.length <= 6, `그을음 ${st.scorches.length}`);
  assert.ok(st.scorches.some((s) => s.normal[2] > 0.9), "바닥에 하나는");
  assert.equal(st.particles.filter((q) => q.born === 5).length, BLAST.debris.count);
  assert.equal(r.material, "dirt");
  assert.equal(addBlastMarks(createImpacts(), AT, 5, boxes, "metal").material, "dirt");
  for (let i = 0; i < 10; i++) addBlastMarks(st, AT, 10 + i, boxes, "dirt");
  assert.ok(st.scorches.length <= BLAST.scorch.max, "상한");
});

test("흔들림은 떨지 않는다: 가장 크게 밀린 틱 뒤로는 한쪽으로만 줄어든다 (떨림의 꼭대기 장은 영상의 튐 지수에 걸린다)", () => {
  const st = createBlastFx();
  addBlast(st, AT, 0, 3, true);
  const at = (t) => Math.hypot(blastShake(st, t).yaw, blastShake(st, t).pitch);
  for (let t = 0; t < BLAST.shake.rise; t += 0.25) assert.ok(at(t + 0.25) >= at(t), `오르는 중 ${t}`);
  for (let t = BLAST.shake.rise; t < BLAST.shake.ticks; t += 0.25) assert.ok(at(t + 0.25) <= at(t), `돌아오는 중 ${t}`);
  assert.ok(blastShake(st, 1).pitch > 0, "위로 밀린다");
});

test("눈에 가까운 조각은 옅다: 눈이 조각 안이면 0, 반지름 1.5배 밖이면 그대로, 사이는 끊김 없이 커진다", () => {
  assert.equal(nearFade(0, 2), 0);
  assert.equal(nearFade(0.6, 2), 0);
  assert.equal(nearFade(1.5, 2), 1);
  assert.equal(nearFade(5, 2), 1);
  let last = 0;
  for (let d = 0; d <= 2; d += 0.01) {
    const v = nearFade(d, 2);
    assert.ok(v >= last && v - last < 0.05, `${d.toFixed(2)}m 에서 ${v}`);
    last = v;
  }
});
