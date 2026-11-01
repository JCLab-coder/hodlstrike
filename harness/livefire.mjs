// 실제 시계로 그린 화면의 손과 총 (편 마무리에서 돈다). 이 맥의 실제 크롬을 화면 없이(그래픽 카드로 그린다, --headed 면 화면 있는
// 창으로) 띄우고, 게임 시계를
// 하네스가 넘기지 않고 실제 시간으로 흐르게 둔 채, 무기마다 꺼내고 쏘고 장전하고 휘두르고 찌르고 던진다. 그동안 게임이 그린 화면 한 장마다
// 손과 총의 자리, 그때 쓰인 동작 이름과 진행도, 섞는 몫, 손 동작 무게의 합을 적는다 (client/src/harness.js 의 recordFrames).
//
// 왜 따로 있나 (2026-10-11): 2편의 쏠 때 움직임 검사(kicklib.mjs)와 손 동작 검사(actions.mjs)는 하네스가 게임 시계를 한 틱씩
// 넘기며 쟀고, 실제 크롬 검사(perf.mjs)는 화면 한 장에 걸린 시간만 쟀다. 실제 브라우저처럼 화면 주기마다 실제 시계로 그릴 때
// 손과 총이 어디 있는지는 아무도 재지 않았고, 저자가 배포 빌드로 소총을 연사하자 몇 장마다 총이 카메라 앞으로 튀어나오고
// 왼손이 들렸다 (docs/하네스.md 11장).
//
// 화면 주기 (--modes 로 고른다. 기본은 모두):
//   display  크롬이 정하는 주기 그대로 (화면 없는 크롬은 60Hz 쯤, --headed 면 모니터 주기, 이 맥은 120Hz)
//   60       16.7ms 마다
//   120      8.3ms 마다
//   jitter   4~34ms 사이를 고르지 않게, 가끔 50ms 멈춤 (씨앗이 정해져 늘 같은 차례)
// 60, 120, jitter 는 페이지가 열리기 전에 requestAnimationFrame 을 바꿔 그 간격으로 부르게 한다. 넘겨주는 시각은 늘 실제 시계
// (performance.now) 이고, 게임은 그 시각으로 틱을 몇 번 돌릴지와 두 틱 사이 어디쯤인지(alpha)를 정한다. 배포 빌드와 같은 길이다.
//
// 판정 (상한은 아래 LIMITS, 까닭은 docs/하네스.md 19장):
//   1. 손 동작 무게의 합이 1 이다. 모자라면 모자란 몫만큼 뼈대의 쉬는 자세(바인드 자세)가 섞인다.
//   2. 손과 총의 점이 실제 시간에 견줘 너무 빨리 움직이지 않는다 (카메라 좌표, 화면 밖으로 나간 점도 뺀다).
//   3. 총이 카메라에 붙지 않는다 (총의 점이 카메라 앞 MIN_DEPTH 보다 가깝지 않다).
//   4. 두 손으로 쥐는 무기를 들고 쏘는 동안 왼손이 총의 왼손 자리에서 떨어지지 않는다.
//
//   cd harness && npm run livefire                         # harness-output/livefire-<시각>/ 에 기록과 표, 실패한 장의 사진
//   cd harness && npm run livefire -- --modes 120,jitter
//   cd harness && npm run livefire -- --headed             # 진짜 창으로 (따로 부르는 선택)

import { writeFileSync } from "node:fs";
import { join } from "node:path";


import { exitWith, HEADED, launchLive, liveGpu, makeOutDir, startServer, table, VIEWPORT } from "./lib.mjs";
import { yard } from "./spots.mjs";

export const LIMITS = {
  weightTol: 0.001, // 무게 합 1 에서 벗어나도 되는 양
  minDepth: 0.12, // 총의 점은 카메라 앞 이 거리(m)보다 가깝지 않다 (고친 뒤 가장 가까운 장 0.446m)
  leftHand: 0.06, // 두 손 무기를 들고 쏘는 동안 왼손 손가락 뿌리와 총의 왼손 자리 사이 (m, 고친 뒤 가장 먼 장 0.046m)
  // 손과 총의 점이 움직이는 빠르기 상한 (m/s, 1인칭 카메라 좌표). 무기와 동작마다, 고친 뒤 모니터 주기(120Hz)로 잰 가장 빠른 값의
  // 1.5배를 올림했다 (2026-10-11). 앞 동작과 섞이는 장은 두 동작의 상한 가운데 큰 쪽. 고치기 전 무게가 새던 장은 215m/s 였다.
  speed: {
    hold: 1.5, // 손에 든 자세: 흔들림뿐
    fire: 2.5,
    dry: 1.0,
    rifle: { draw: 12, reload: 3, reloadEmpty: 4 },
    pistol: { draw: 11, reload: 7 },
    sniper: { draw: 6, reload: 3 },
    knife: { draw: 3, swing: 6.5, stab: 5.5 }, // 찌르기는 넣을 때(2026-10-11, 2-15) 같은 방식으로: 120Hz 가장 빠른 3.66m/s 의 1.5배
    frag: { draw: 51, throw: 23 },
  },
};
const speedCap = (weapon, action) => LIMITS.speed[action] ?? LIMITS.speed[weapon]?.[action] ?? 1.0;
const POINTS = ["grip_r", "muzzle", "grip_l", "handR", "handL", "palm02R", "palm02L"];
const GUN_POINTS = ["grip_r", "muzzle", "grip_l"];
const TWO_HANDED = new Set(["rifle", "sniper", "pistol"]);
const STEADY = new Set(["hold", "fire", "dry"]); // 왼손이 총에 붙어 있어야 하는 동작 (장전과 꺼내기는 왼손이 탄창으로 간다)

const args = process.argv.slice(2);
const modesArg = args.includes("--modes") ? args[args.indexOf("--modes") + 1].split(",") : ["display", "60", "120", "jitter"];

// 페이지가 열리기 전에 화면 주기를 바꾼다. 콜백에는 실제 시각을 넘긴다.
export function frameSchedule(mode) {
  if (mode === "display") return;
  const fixed = { 60: 1000 / 60, 120: 1000 / 120 }[mode];
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let n = 0;
  const next = () => {
    if (fixed) return fixed;
    n++;
    if (n % 97 === 0) return 50; // 가끔 멈춤
    return 4 + rand() * 30;
  };
  let due = performance.now();
  window.requestAnimationFrame = (cb) => {
    due = Math.max(due + next(), performance.now() + 1);
    return setTimeout(() => cb(performance.now()), Math.max(0, due - performance.now()));
  };
}

// 무기마다 할 일 (실제 시간으로 기다린다)
async function scenario() {
  const h = window.__harness;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const state = () => h.state();
  const marks = [];
  const mark = (name) => marks.push({ name, tick: state().tick });
  const to = async (slot, id) => {
    for (let k = 0; k < 4 && state().weapon.id !== id; k++) {
      h.selectSlot(slot);
      await sleep(250);
    }
    if (state().weapon.id !== id) throw new Error(`${id} 를 들지 못했다 (${state().weapon.id})`);
  };
  h.recordFrames(true);
  // 소총: 꺼내기, 탄창 하나를 다 쏘고 빈 방아쇠, 장전(빈 탄창), 다시 쏘다가 장전
  mark("소총 꺼내기");
  await to(2, "pistol");
  await to(1, "rifle");
  await sleep(900);
  mark("소총 연사");
  h.hold("fire", 600);
  await sleep(3800);
  h.hold("fire", 0);
  await sleep(300);
  mark("소총 빈 탄창 장전");
  h.hold("reload", 2);
  await sleep(2600);
  mark("소총 짧은 연사와 장전");
  h.hold("fire", 600);
  await sleep(700);
  h.hold("fire", 0);
  h.hold("reload", 2);
  await sleep(2600);
  // 권총: 꺼내기, 여러 번 당기기, 장전
  mark("권총");
  await to(2, "pistol");
  await sleep(600);
  for (let k = 0; k < 8; k++) {
    h.shoot();
    await sleep(170);
  }
  h.hold("reload", 2);
  await sleep(2000);
  // 저격총: 꺼내기, 두 발, 장전
  mark("저격총");
  await to(1, "sniper");
  await sleep(1300);
  for (let k = 0; k < 2; k++) {
    h.shoot();
    await sleep(1600);
  }
  h.hold("reload", 2);
  await sleep(3300);
  // 칼: 꺼내기, 휘두르기, 찌르기 (오른쪽 버튼)
  mark("칼");
  await to(3, "knife");
  await sleep(600);
  h.hold("fire", 600);
  await sleep(1800);
  h.hold("fire", 0);
  await sleep(400);
  mark("칼 찌르기");
  for (let k = 0; k < 2; k++) {
    h.aim();
    await sleep(1150);
  }
  // 수류탄: 꺼내기, 던지기 둘
  mark("수류탄");
  await to(4, "frag");
  await sleep(900);
  for (let k = 0; k < 2; k++) {
    h.shoot();
    await sleep(1500);
  }
  mark("끝");
  return { frames: h.recordFrames(false), marks };
}

// ------------------------------------------------------------ 판정

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function judgeFrames(frames) {
  const bad = { weight: [], speed: [], depth: [], leftHand: [] };
  const worst = { weight: 0, speed: 0, depth: Infinity, leftHand: 0 };
  frames.forEach((f, i) => {
    const vm = f.vm;
    if (!vm || !vm.visible || f.dead) return;
    const tag = { i, now: f.now, tick: f.tick, alpha: f.alpha, weapon: f.weapon, action: vm.action, progress: vm.progress, prev: vm.prev, weight: vm.weight, weights: f.weights, weightSum: f.weightSum };
    const off = Math.abs(f.weightSum - 1);
    worst.weight = Math.max(worst.weight, off);
    if (off > LIMITS.weightTol) bad.weight.push({ ...tag, got: f.weightSum });
    for (const n of GUN_POINTS) {
      const z = -(vm.points[n]?.cam[2] ?? -1);
      worst.depth = Math.min(worst.depth, z);
      if (z < LIMITS.minDepth) {
        bad.depth.push({ ...tag, point: n, got: z });
        break;
      }
    }
    if (TWO_HANDED.has(f.weapon) && STEADY.has(vm.action) && (!vm.prev || STEADY.has(vm.prev)) && vm.points.palm02L && vm.points.grip_l) {
      const d = dist(vm.points.palm02L.cam, vm.points.grip_l.cam);
      worst.leftHand = Math.max(worst.leftHand, d);
      if (d > LIMITS.leftHand) bad.leftHand.push({ ...tag, got: d });
    }
    const p = frames[i - 1];
    if (p?.vm?.visible && p.weapon === f.weapon && !p.dead) {
      const dt = (f.now - p.now) / 1000;
      if (dt > 0) {
        // 두 장 모두 화면 밖(가장자리에서 10% 넘게 나감)인 점만 뺀다. 한 장이라도 화면 안이거나 카메라 뒤면 센다
        // (2편의 kicklib.mjs 는 화면 밖 점을 빼서, 카메라 앞으로 튀어나와 화면 밖이나 뒤로 간 장을 움직임 0 으로 쟀다)
        const seen = (q) => q.cam[2] >= 0 || (Math.abs(q.ndc[0]) <= 1.1 && Math.abs(q.ndc[1]) <= 1.1);
        let top = { v: 0 };
        for (const n of POINTS) {
          const a = vm.points[n];
          const b = p.vm.points[n];
          if (!a || !b || !(seen(a) || seen(b))) continue;
          const v = dist(a.cam, b.cam) / dt;
          if (v > top.v) top = { v, point: n };
        }
        const cap = Math.max(speedCap(f.weapon, vm.action), vm.prev ? speedCap(f.weapon, vm.prev) : 0);
        worst.speed = Math.max(worst.speed, top.v / cap);
        if (top.v > cap) bad.speed.push({ ...tag, point: top.point, got: top.v, cap, dtMs: +(dt * 1000).toFixed(1), prevAction: p.vm.action });
      }
    }
  });
  return { bad, worst };
}

// ------------------------------------------------------------ 돌리기

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("livefire");
  const server = await startServer(5293);
  const browser = await launchLive();
  const rows = [];
  const result = {};
  let failed = 0;
  try {
    for (const mode of modesArg) {
      const page = await browser.newPage({ viewport: VIEWPORT });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.addInitScript(frameSchedule, mode);
      await page.goto(`${server.url}?harness=1`);
      await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
      const gpu = await liveGpu(page);
      await page.evaluate((place) => {
        const h = window.__harness;
        h.pause();
        h.setShooting(false);
        h.resetTargets();
        h.resetWeapon();
        h.resetHealth();
        h.placePlayer(place); // 가운데 마당에서 북서쪽 담과 상자를 본다 (첫 블록 마당의 5, 3.2. 저자의 영상과 비슷한 자리)
        h.step(60);
        h.resume(); // 여기서부터 게임 시계는 실제 시간으로 흐른다
      }, yard(5, 3.2, { yaw: 30, pitch: 0 }));
      const { frames, marks } = await page.evaluate(scenario);
      const { bad, worst } = judgeFrames(frames);
      const dts = frames.slice(1).map((f, i) => f.now - frames[i].now);
      const meanDt = dts.reduce((s, v) => s + v, 0) / dts.length;
      result[mode] = { gpu, frames, marks, bad, worst, errors };
      const n = (k) => bad[k].length;
      const ok = !n("weight") && !n("speed") && !n("depth") && !n("leftHand") && !errors.length;
      if (!ok) failed++;
      rows.push([`${mode} (${HEADED ? "화면 있는 창" : "화면 없음"})`, `${frames.length}장, 평균 ${meanDt.toFixed(1)}ms (가장 긴 ${Math.max(...dts).toFixed(1)}ms)`, `${n("weight")} (가장 큰 어긋남 ${worst.weight.toFixed(3)})`, `${n("speed")} (상한에 견준 가장 큰 몫 ${worst.speed.toFixed(2)})`, `${n("depth")} (가장 가까운 ${worst.depth.toFixed(3)}m)`, `${n("leftHand")} (가장 먼 ${worst.leftHand.toFixed(3)}m)`, errors.length ? `오류 ${errors.length}` : ok ? "통과" : "실패"]);
      // 실패한 장 가운데 앞의 몇 장을 다시 그려 사진으로 남기지는 못한다 (실제 시계라 그 순간이 지나갔다). 대신 기록을 남긴다.
      await page.close();
    }
  } finally {
    await browser.close();
    server.stop();
  }
  writeFileSync(join(out, "기록.json"), JSON.stringify(result));
  console.log(`실제 시계로 그린 화면의 손과 총 (상한: 무게 합 ±${LIMITS.weightTol}, 빠르기는 무기와 동작마다, 카메라 앞 ${LIMITS.minDepth}m, 왼손 ${LIMITS.leftHand}m)`);
  console.log(table(["화면 주기", "그린 장", "무게 합이 1 이 아닌 장", "너무 빠른 장", "카메라에 붙은 장", "왼손이 떨어진 장", "결과"], rows));
  for (const [mode, r] of Object.entries(result)) {
    const first = [...r.bad.weight, ...r.bad.speed, ...r.bad.depth, ...r.bad.leftHand].sort((a, b) => a.i - b.i).slice(0, 6);
    for (const b of first) console.log(`  ${mode} ${b.i}장 (틱 ${b.tick}, alpha ${b.alpha}) ${b.weapon} ${b.action} ${(b.progress * 100).toFixed(0)}% 앞 동작 ${b.prev ?? "-"} 섞는 몫 ${b.weight?.toFixed(2)} 무게 ${JSON.stringify(b.weights)} 잰 값 ${typeof b.got === "number" ? b.got.toFixed(3) : b.got}${b.point ? ` (${b.point})` : ""}`);
  }
  console.log(`기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
