// 엔진과 상관없는 수학 함수(shared/sim/dmath.js)로 바꾼 sim 이 바꾸기 전과 같은 손맛인가 (기획서 3-11, docs/하네스.md 49.11).
// 바꾸기 전 sim(--old <작업 사본>, 엔진의 Math)과 지금 sim 을 같은 입력으로 나란히 돌려 차이를 잰다. 금은 재기 전에 정했다:
//  1) 반동: 소총 한 탄창 연사의 발마다 반동 각 (yaw, pitch) 차이 1e-9 라디안 이하
//  2) 퍼짐: 서기, 걷기, 뛰기, 앉기, 연사 중에 쏜 발의 방향 차이 1e-9 라디안 이하
//  3) 수류탄: 천둥, 번개, 안개를 여러 각으로 던져 틱마다 수류탄 자리 차이와 터진 자리 차이 1mm 이하, 튄 수 같음
//  4) 걷기: 60초 아무렇게나 걷고 뛰고 앉고 뛰어오른 몸의 자리 차이 1mm 이하
//  5) 피해: 무기마다 0 ~ 200m 의 거리 감소 배율 차이 1e-9 이하
//
//   cd harness && node samefeel.mjs --old <바꾸기 전 작업 사본>

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const OLD = resolve(args[args.indexOf("--old") + 1]);
const GOLD = { angle: 1e-9, meters: 1e-3, damage: 1e-9 };
const out = makeOutDir("samefeel");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));

async function load(root) {
  const im = (p) => import(pathToFileURL(join(root, p)).href);
  return { game: await im("shared/sim/game.js"), damage: await im("shared/sim/damage.js"), weapons: await im("shared/weapons.js") };
}
const A = await load(OLD);
const B = await load(ROOT);

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, yaw: 0, pitch: 0 };
// 같은 손을 두 sim 에 넣고 매 틱 (판, 일) 을 돌려준다
function both(spawn, script, ticks) {
  const ga = A.game.createGame(PLAN, 3, spawn);
  const gb = B.game.createGame(PLAN, 3, spawn);
  const outA = [];
  const outB = [];
  for (let t = 0; t < ticks; t++) {
    const input = { ...NEUTRAL, yaw: ga.player.yaw, ...script(t) };
    outA.push([A.game.stepGame(ga, input), structuredClone({ p: ga.player, r: ga.recoil, gr: ga.grenades })]);
    outB.push([B.game.stepGame(gb, input), structuredClone({ p: gb.player, r: gb.recoil, gr: gb.grenades })]);
  }
  return { outA, outB, ga, gb };
}
// 두 단위 방향의 각: 현의 길이로 (2·asin(현/2) 이 작은 각에서 현과 같다). acos(내적) 은 내적이 1 에 너무 가까워 1.5e-8 라디안 아래를
// 가르지 못했다 (처음 판의 퍼짐 줄이 그 바닥값 2.98e-8 로 떨어졌다)
const ang = (u, v) => 2 * Math.asin(Math.min(1, Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) / 2));
const dist = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);

// 1) 반동과 2) 퍼짐: 소총 한 탄창을 자세마다
const shots = { recoil: 0, spread: 0, n: 0 };
for (const [name, keys] of [["서기", {}], ["걷기", { forward: true, walk: true }], ["뛰기", { forward: true }], ["앉기", { crouch: true }]]) {
  const { outA, outB } = both("attack_1", (t) => (t < 40 ? { ...keys } : { ...keys, fire: t < 40 + 200 }), 260);
  for (let t = 0; t < outA.length; t++) {
    const sa = outA[t][0].filter((e) => e.type === "shot");
    const sb = outB[t][0].filter((e) => e.type === "shot");
    if (sa.length !== sb.length) shots.recoil = Infinity;
    sa.forEach((e, i) => {
      shots.spread = Math.max(shots.spread, ang(e.dir, sb[i].dir));
      shots.n += 1;
    });
    shots.recoil = Math.max(shots.recoil, Math.abs(outA[t][1].r.yaw - outB[t][1].r.yaw), Math.abs(outA[t][1].r.pitch - outB[t][1].r.pitch));
    void name;
  }
}
row("반동: 소총 연사, 네 자세, 틱마다 반동 각의 가장 큰 차이", `${shots.recoil.toExponential(2)} 라디안`, `${GOLD.angle} 이하`, shots.recoil <= GOLD.angle);
row(`퍼짐: 쏜 발의 방향 가장 큰 차이 (${shots.n}발)`, `${shots.spread.toExponential(2)} 라디안`, `${GOLD.angle} 이하`, shots.n > 100 && shots.spread <= GOLD.angle);

// 3) 수류탄: 셋을 여러 각으로
let grMax = 0;
let burstMax = 0;
let bounceSame = true;
let throws = 0;
let bursts = 0;
for (const [slot, cycles] of [[4, 0], [4, 1], [4, 2]])
  for (const pitch of [-0.3, 0, 0.25, 0.6])
    for (const yawOff of [0, 1.1, -2.2]) {
      const { outA, outB } = both("defend_3", (t) => {
        if (t === 2) return { slot };
        // 꺼내는 동안은 G 가 먹히지 않는다: 꺼낸 뒤 50틱마다 한 번
        if (t >= 60 && t < 60 + cycles * 50 && (t - 60) % 50 === 0) return { cycleGrenade: true };
        if (t === 220) return { pitch, yaw: yawOff, fire: true };
        return { pitch, yaw: yawOff };
      }, 700);
      throws += 1;
      for (let t = 0; t < outA.length; t++) {
        const a = outA[t][1].gr;
        const b = outB[t][1].gr;
        if (a.length !== b.length) bounceSame = false;
        a.forEach((g, i) => b[i] && (grMax = Math.max(grMax, dist([g.x, g.y, g.z], [b[i].x, b[i].y, b[i].z]))));
        const ba = outA[t][0].filter((e) => e.type === "bounce").length;
        const bb = outB[t][0].filter((e) => e.type === "bounce").length;
        if (ba !== bb) bounceSame = false;
        const ea = outA[t][0].find((e) => e.type === "burst");
        const eb = outB[t][0].find((e) => e.type === "burst");
        if (!!ea !== !!eb) bounceSame = false;
        if (ea && eb) (bursts += 1), (burstMax = Math.max(burstMax, dist(ea.at, eb.at)));
      }
    }
row(`수류탄: 셋 × 4 각 × 3 방향 (${throws}번), 틱마다 자리의 가장 큰 차이 / 터진 자리 차이`, `${(grMax * 1000).toExponential(2)}mm / ${(burstMax * 1000).toExponential(2)}mm, 튄 수와 터진 틱 ${bounceSame ? "같음" : "다름"} (터진 것 ${bursts})`, `${GOLD.meters * 1000}mm 이하, 같음, ${throws}번 모두 터짐`, grMax <= GOLD.meters && burstMax <= GOLD.meters && bounceSame && bursts === throws);

// 4) 걷기: 60초
{
  let s = 11;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const held = {};
  let yaw = 0;
  let change = 0;
  const { outA, outB } = both("attack_2", (t) => {
    if (t >= change) {
      for (const k of ["forward", "back", "left", "right", "walk", "jump", "crouch"]) held[k] = r() < (k === "forward" ? 0.6 : 0.15);
      change = t + 30 + Math.floor(r() * 90);
    }
    yaw += (r() - 0.5) * 0.08;
    return { ...held, yaw, pitch: 0 };
  }, 3600);
  let m = 0;
  for (let t = 0; t < outA.length; t++) m = Math.max(m, dist([outA[t][1].p.x, outA[t][1].p.y, outA[t][1].p.z], [outB[t][1].p.x, outB[t][1].p.y, outB[t][1].p.z]));
  row("걷기: 60초 아무렇게나, 몸 자리의 가장 큰 차이", `${(m * 1000).toExponential(2)}mm`, `${GOLD.meters * 1000}mm 이하`, m <= GOLD.meters);
}

// 5) 피해의 거리 감소
{
  let m = 0;
  for (const def of Object.values(B.weapons.WEAPONS)) if (def.falloff) for (let d = 0; d <= 200; d += 0.37) m = Math.max(m, Math.abs(A.damage.falloffMultiplier(def.falloff, d) - B.damage.falloffMultiplier(def.falloff, d)));
  row("피해: 무기마다 0 ~ 200m 거리 감소 배율의 가장 큰 차이", m.toExponential(2), `${GOLD.damage} 이하`, m <= GOLD.damage);
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ old: "바꾸기 전 작업 사본", rows }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
