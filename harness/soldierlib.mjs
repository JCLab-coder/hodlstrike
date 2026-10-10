// 군인 동작 동안 겉모습과 판정 상자가 얼마나 벌어지는지 재기. 판정 상자는 동작과 상관없이 TARGET.parts 그대로라,
// 동작마다 정한 틱들에서 그린 몸 꼭짓점이 부위별 상자 안(5cm 넉넉히)에 드는 몫을 재서 가장 낮은 값을 본다.
// 재는 것은 하네스의 soldierFit (view/targets.js 의 measureFit). harness/soldiermotion.mjs 가 표와 사진을,
// harness/verify.mjs 의 '군인 동작' 단계가 상한 검사를 한다.

import { SOLDIER, TICK_RATE } from "../client/src/config.js";

export const PARTS = ["head", "body", "arm_l", "arm_r", "legs"];
export const PART_NAMES = { head: "머리", body: "몸통", arm_l: "왼팔", arm_r: "오른팔", legs: "다리" };

// 동작마다 잴 상태와 틱 (T 는 지금 틱보다 한참 뒤의 기준 틱). dir 은 남쪽에서 북쪽을 보고 쏜 탄 방향
const BASE_TICK = 100000;
const PHASES = [0, 41, 83, 127];
const range = (a, b, step) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, k) => a + k * step);
export const SCENARIOS = [
  { key: "idle", name: "서 있기 (숨 쉬기)", state: (T) => ({ shoots: false, lastHit: null, lastShotTick: null }), ticks: (T) => range(T, T + 150, 5) },
  { key: "aim", name: "겨누기 (되쏘는 군인)", state: (T) => ({ shoots: true, lastHit: null, lastShotTick: null }), ticks: (T) => range(T, T + 100, 5) },
  { key: "shoot", name: "쏘기", state: (T) => ({ shoots: true, lastHit: null, lastShotTick: T }), ticks: (T) => range(T, T + 38, 1) },
  { key: "hit_head", name: "머리 맞음", state: (T) => ({ shoots: false, lastShotTick: null, lastHit: { tick: T, part: "head", dir: [0, -1, 0], point: null } }), ticks: (T) => range(T, T + 26, 1) },
  { key: "hit_body", name: "몸통 맞음", state: (T) => ({ shoots: false, lastShotTick: null, lastHit: { tick: T, part: "body", dir: [0, -1, 0], point: null } }), ticks: (T) => range(T, T + 20, 1) },
  { key: "hit_arms", name: "팔 맞음", state: (T) => ({ shoots: false, lastShotTick: null, lastHit: { tick: T, part: "arms", dir: [0, -1, 0], point: null } }), ticks: (T) => range(T, T + 20, 1) },
  { key: "hit_head_aim", name: "겨눈 채 머리 맞음", state: (T) => ({ shoots: true, lastShotTick: null, lastHit: { tick: T, part: "head", dir: [0, -1, 0], point: null } }), ticks: (T) => range(T, T + 26, 1) },
  { key: "hit_body_aim", name: "겨눈 채 몸통 맞음", state: (T) => ({ shoots: true, lastShotTick: null, lastHit: { tick: T, part: "body", dir: [0, -1, 0], point: null } }), ticks: (T) => range(T, T + 20, 1) },
  { key: "legs", name: "다리 맞음 (휘청)", state: (T, t) => ({ shoots: false, lastShotTick: null, lastHit: { tick: T, part: "legs", dir: [0, -1, 0], point: [t.x + 0.1 * Math.cos((t.yaw * Math.PI) / 180), t.y + 0.1 * Math.sin((t.yaw * Math.PI) / 180), 0.5] } }), ticks: (T) => range(T, T + SOLDIER.stagger.ticks, 1) },
];

// 하한: 부위별 상자 안 몫의 가장 낮은 값이 이보다 커야 한다. 잰 값에서 0.04~0.06 낮춰 정했다 (docs/하네스.md 16).
// 판정 상자는 자세마다 다르다 (config.js 의 TARGET.postures, sim/targets.js 의 localHitboxes): 서 있는 군인은 소총을 낮춰 든
// 팔(ready), 되쏘는 군인은 겨눈 팔(aim). 2026-10-10 두 번째 판(소총, 자세별 상자)에서 잰 값:
// - 팔은 어느 동작에서나 0.81~1.00 (첫 판은 쉬는 자세 상자 하나라 겨눌 때 0.08, 0.15).
// - 몸통을 맞아 움찔하는 0.3초 남짓은 상체가 젖혀져 머리가 상자 밖으로 반쯤 나간다 (서 있을 때 0.62, 겨눈 채 0.52).
// - 다리를 맞아 휘청일 때 다리 0.80 (무릎을 꺾는다).
export const FIT_LIMITS = {
  idle: { head: 0.95, body: 0.9, legs: 0.87, arm_l: 0.9, arm_r: 0.9 },
  aim: { head: 0.95, body: 0.9, legs: 0.87, arm_l: 0.9, arm_r: 0.9 },
  shoot: { head: 0.95, body: 0.9, legs: 0.87, arm_l: 0.88, arm_r: 0.9 },
  hit_head: { head: 0.95, body: 0.92, legs: 0.87, arm_l: 0.9, arm_r: 0.9 },
  hit_body: { head: 0.57, body: 0.92, legs: 0.87, arm_l: 0.9, arm_r: 0.9 },
  hit_arms: { head: 0.57, body: 0.92, legs: 0.87, arm_l: 0.9, arm_r: 0.9 },
  hit_head_aim: { head: 0.95, body: 0.9, legs: 0.87, arm_l: 0.9, arm_r: 0.9 },
  hit_body_aim: { head: 0.47, body: 0.9, legs: 0.87, arm_l: 0.76, arm_r: 0.9 },
  legs: { head: 0.92, body: 0.9, legs: 0.75, arm_l: 0.8, arm_r: 0.9 },
};

// page: 하네스를 연 페이지, id: 잴 과녁. 돌려주는 것: { 동작 key: { min: {부위: 몫}, worst: {부위: 틱}, poses: [...] } }
export async function measureFits(page, id) {
  const { tick, t } = await page.evaluate((id) => {
    const s = window.__harness.state();
    return { tick: s.tick, t: s.targets.find((x) => x.id === id) };
  }, id);
  // 맞는 동작은 서 있던 동작과 섞여, 숨 쉬는 어느 때에 맞았는지에 따라 값이 다르다. 기준 틱을 정해 두고(지금 틱과 상관없이)
  // 숨 쉬는 때를 넷으로 바꿔 재서 가장 낮은 값을 본다
  void tick;
  const jobs = PHASES.flatMap((ph) => SCENARIOS.map((sc) => ({ key: sc.key, T: BASE_TICK + ph, state: sc.state(BASE_TICK + ph, t), ticks: sc.ticks(BASE_TICK + ph) })));
  return page.evaluate(
    ({ id, jobs }) => {
      const h = window.__harness;
      const out = {};
      for (const job of jobs) {
        const rows = h.soldierFit(id, job.state, job.ticks);
        const T = job.T;
        const prev = out[job.key];
        const min = prev?.min ?? {}, worst = prev?.worst ?? {};
        for (const r of rows) {
          for (const [k, v] of Object.entries(r.fit)) {
            if (min[k] === undefined || v < min[k]) {
              min[k] = v;
              worst[k] = r.tick - T;
            }
          }
        }
        out[job.key] = { min, worst, poses: prev?.poses ?? rows.map((r) => ({ d: r.tick - T, layers: r.pose.layers.map((l) => `${l.clip}@${l.time.toFixed(2)}x${l.weight.toFixed(2)}`).join("+"), stagger: r.pose.stagger })) };
      }
      return out;
    },
    { id, jobs },
  );
}

export function judgeFits(res) {
  return SCENARIOS.map((sc) => {
    const lim = FIT_LIMITS[sc.key];
    const r = res[sc.key];
    return {
      label: `${sc.name}: 몸 꼭짓점이 판정 상자 안(5cm 넉넉히)에 드는 몫의 하한 (${PARTS.map((p) => `${PART_NAMES[p]} ${lim[p]}`).join(", ")})`,
      ok: PARTS.every((p) => (r.min[p] ?? 0) >= lim[p]),
      got: PARTS.map((p) => `${PART_NAMES[p]} ${(r.min[p] ?? 0).toFixed(2)}`).join(", "),
    };
  });
}

export const ticksToSec = (k) => (k / TICK_RATE).toFixed(2);
