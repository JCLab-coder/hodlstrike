// 폭발의 겉모습 계산: 불덩이 조각과 남는 연기, 화면 흔들림과 둘레가 밝아짐(거리로 줄고 담 뒤면 0), 그을음과 파편.
// client/src/view/blastfx.js, view/impacts.js 의 addBlastMarks. 목표는 docs/화풍.md 2.5 (실제 화면은 harness/blast.mjs 가 잰다)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { BLAST } from "../src/config.js";
import { buildColliders } from "../../shared/sim/collision.js";
import { addBlast, blastDebug, blastLight, blastRoom, blastShade, blastShake, createBlastFx, firePieces, nearFade, smokePuffs, stepBlastFx } from "../src/view/blastfx.js";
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
  assert.ok(firePieces(st, 108).every((f) => f.pos[2] - AT[2] >= BLAST.fire.floor * f.size - 1e-9), "땅에 묻히지 않는다");
});

test("연기는 불덩이가 진 뒤에도 남는다: 흙먼지는 바닥을 따라 퍼지고 그을음 연기는 올라가며, 1.5초까지 짙기를 지킨다", () => {
  const st = createBlastFx();
  addBlast(st, AT, 0, 3, true);
  const late = smokePuffs(st, 90);
  const S = BLAST.smoke;
  assert.equal(late.length, S.dust + S.soot);
  const dust = late.filter((p) => p.kind === "dust");
  const soot = late.filter((p) => p.kind === "soot");
  assert.equal(dust.length, S.dust);
  assert.ok(Math.max(...soot.map((p) => p.pos[2])) > AT[2] + 1.2, "사람 키 넘게 올라간다");
  assert.ok(dust.every((p) => p.pos[2] - AT[2] < 1.8), "흙먼지는 사람 키 아래에 머문다");
  assert.ok(Math.max(...dust.map((p) => Math.hypot(p.pos[0] - AT[0], p.pos[1] - AT[1]))) > 1.2, "흙먼지는 바깥으로 퍼진다");
  assert.ok(late.every((p) => p.pos[2] - AT[2] >= p.size * 0.42 - 1e-9), "바닥에 묻히지 않는다");
  assert.equal(smokePuffs(st, 90)[0].opacity, smokePuffs(st, 30)[0].opacity, "1.5초까지 같은 짙기");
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

test("눈앞에 붙은 조각은 옅다: 보는 방향 깊이가 반지름 0.35배 안(뒤 포함)이면 0, 1.1배 밖이면 그대로, 사이는 끊김 없이 커진다", () => {
  assert.equal(nearFade(-1, 2), 0);
  assert.equal(nearFade(0.35, 2), 0);
  assert.equal(nearFade(1.1, 2), 1);
  assert.equal(nearFade(5, 2), 1);
  let last = 0;
  for (let d = 0; d <= 2; d += 0.01) {
    const v = nearFade(d, 2);
    assert.ok(v >= last && v - last < 0.07, `${d.toFixed(2)}m 에서 ${v}`);
    last = v;
  }
});

test("연기 색은 그 자리의 빛을 따른다: 천장 아래는 실내, 해 쪽이 막히면 그늘, 아니면 볕 (담 옆 바깥 길은 실내가 아니다)", () => {
  const sun = [-0.369, -0.527, 0.766]; // main.js 의 해 (고도 50도, 방위 215도)를 평면도 방향으로
  assert.equal(blastShade(boxes, [46.35, 10, 0.05], sun).where, "indoor", "서쪽 가게 안 긴 방");
  assert.equal(blastShade(boxes, [74, 24.5, 0.05], sun).where, "sun", "동쪽 큰길");
  assert.equal(blastShade(boxes, [50, 21.7, 0.05], sun).where, "sun", "담 바로 앞 바깥 길");
  assert.equal(blastShade(boxes, [46.35, 10, 0.05], sun).shade, BLAST.smoke.shade.indoor);
  const st = createBlastFx();
  addBlast(st, AT, 0, 3, true, { shade: 0.45 });
  assert.ok(smokePuffs(st, 30).every((p) => p.shade === 0.45), "덩이마다 빛을 넘긴다");
});

test("흙먼지는 담을 뚫고 퍼지지 않는다: 덩이마다 가는 쪽 담 앞에서 멈춘다", () => {
  const at = [46.35, 10, 0.05]; // 서쪽 가게 안 긴 방 (폭 2m 남짓)
  const room = blastRoom(boxes, at, 0);
  assert.equal(room.length, BLAST.smoke.dust);
  assert.ok(room.some((r) => r < BLAST.smoke.dustSpread), "좁은 방에서는 담에 막히는 덩이가 있다");
  const st = createBlastFx();
  addBlast(st, at, 0, 6, true, { room });
  const dust = smokePuffs(st, 120).filter((p) => p.kind === "dust");
  dust.forEach((p, i) => assert.ok(Math.hypot(p.pos[0] - at[0], p.pos[1] - at[1]) <= room[i] + 1e-9, `덩이 ${i}`));
});
