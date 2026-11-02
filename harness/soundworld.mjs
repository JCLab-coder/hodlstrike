// 폭발과 공간의 소리 검사 (편 마무리에서 돈다, docs/하네스.md 28장). 목표는 docs/기획서.md '2-1 더함. 폭발과 공간의 소리' 의 표.
// 개발 빌드 페이지를 실제 크롬(화면 없음, 그래픽 카드)과 실제 시계로 돌리고, soundtap.mjs 의 갈림길(audioTap)로 두 귀를 녹음한다.
// 하네스는 자리 잡기와 터뜨리기(detonate live: 터진 일을 게임의 그림과 소리까지 보낸다), 군인 총소리 일 보내기(live)에만 쓴다.
// 소리는 게임이 그대로 낸다. 쏘기는 하네스 통로(shoot)로 당긴다. 하는 일:
//   폭발 5m (뒤에 권총으로 먹먹함 재기), 섬광 5m (보고 섰다, 하얀 동안과 끝난 뒤 권총), 연막 5m, 꺼내기(핀)와 던지기와 튕김,
//   공간 셋에서 권총 한 발 (트인 마당, 좁은 골목, 지붕 아래), 군인 총소리 5m 와 15m, 탄 맞는 소리 10m, 폭발 25m,
//   왼쪽과 오른쪽 군인 총소리, 모두 겹치기 (폭발 3m, 섬광, 군인 총소리 셋, 권총)
//
//   cd harness && npm run soundworld
//   cd harness && npm run soundworld -- --client <다른 폴더>/client --label 고치기전

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, startServer, table, VIEWPORT } from "./lib.mjs";
import { audioTap, picture, pull, readSoundTargets } from "./soundtap.mjs";
import { YARD } from "./spots.mjs";
import { bandFrames, burstRiseMs, differ, highDb, measure, onsetOf, powerSpectrum, ringing, rmsDb, wav } from "./soundlib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CX = VIEWPORT.width / 2;
const CY = VIEWPORT.height / 2;

// 공간 셋을 잴 자리 (볕골): 트인 가운데 마당, 좁은 골목(우물터 남문), 지붕 아래(시장 골목).
// 첫 블록에서는 마당 [5, 3], 큰 골목 [8, 12], 차양 아래 [1.5, 18.5] 였다.
// 같은 공간으로 고르는 볕골 자리는 harness/mapspace.mjs 가 잰 자리다 (덮인 몫 0, 0.08, 0.62)
export const SPOTS = { open: [52, 39], alley: [84, 57], roof: [16, 27] };
// 마당에서 재는 자리와 소리의 점 (첫 블록 마당에 (47, 36) 을 더한다. harness/spots.mjs)
const P = (x, y) => [x + YARD[0], y + YARD[1]];
const PZ = (x, y, z) => [x + YARD[0], y + YARD[1], z];
const EAR = 1.5;

async function play(page) {
  const H = (fn, a) => page.evaluate(fn, a);
  const marks = {};
  const mark = async (name, fn, a) => (marks[name] = await H(fn, a));
  const now = () => H(() => performance.now());
  const place = (x, y, yaw = 0) => H(([x, y, yaw]) => window.__harness.placePlayer({ x, y, yaw, pitch: 0 }), [x, y, yaw]);
  // 하늘을 본다: 권총 탄이 아무 데도 맞지 않아 맞는 소리가 섞이지 않는다
  const sky = () => H(() => window.__harness.look(window.__harness.state().player.yaw, 70));
  const shoot = (name) => mark(name, () => (window.__harness.shoot(), performance.now()));
  const boom = (name, type, at) => mark(name, ([type, at]) => (window.__harness.detonate(type, at, { live: true }), performance.now()), [type, at]);
  const enemy = (name, origin, hit = null, weapon = "rifle") =>
    mark(name, ([origin, hit, weapon]) => {
      const p = window.__harness.state().player;
      const eye = [p.x, p.y, p.eyeZ];
      const d = eye.map((v, i) => v - origin[i]);
      const n = Math.hypot(...d);
      return window.__harness.live({ type: "enemyShot", targetId: "target_01", weapon, origin, dir: d.map((v) => v / n), hit });
    }, [origin, hit, weapon]);
  await H(() => {
    const h = window.__harness;
    h.setShooting(false);
    h.resetHealth();
    h.audioTrace(true);
  });
  // 권총을 들고 참조 한 발 (먹먹하지 않은 때)
  const tick0 = await H(() => window.__harness.state().tick);
  await place(...P(5, 2));
  await H(() => window.__harness.selectSlot(2));
  await sleep(900);
  await sky();
  for (const k of [1, 2, 3]) {
    await shoot(`권총 참조 ${k}`); // 변주마다 고음이 조금 달라 셋의 평균을 참조로
    await sleep(700);
  }
  await sleep(2500); // 트인 곳의 꼬리가 다음 일(폭발)의 시작을 흐리지 않게
  // 폭발 5m, 뒤에 권총으로 먹먹함 (0.5, 1.0, 1.5, 2.6초)
  await boom("폭발 5m", "frag", PZ(5, 7, 0.05));
  await sky();
  const t0 = Date.now();
  for (const [k, ms] of [["0.5", 500], ["1.0", 1000], ["1.5", 1500], ["2.6", 2600]]) {
    await sleep(Math.max(0, ms - (Date.now() - t0)));
    await shoot(`폭발 뒤 권총 ${k}초`);
  }
  await sleep(2400);
  // 섬광 5m, 보고 섰다. 하얀 동안(0.6초) 권총, 하얀 것이 끝난 뒤(4.0초) 권총
  await place(...P(5, 2));
  await boom("섬광 5m", "flash", PZ(5, 7, 1.2));
  await sky(); // 하얗게 된 뒤에는 보는 쪽을 바꿔도 하얀 시간은 그대로다
  await sleep(600);
  await shoot("섬광 뒤 권총 0.6초");
  await sleep(3400);
  await shoot("섬광 뒤 권총 4.0초");
  await sleep(1500);
  // 먹먹함을 잰 권총(참조 셋, 폭발 뒤 넷, 섬광 뒤 둘)이 모두 나갔는지 (안 나갔으면 고음 차이가 0 으로 깎여 먹먹한 것처럼 보인다)
  const probeShots = await H((t) => window.__harness.events(t).filter((e) => e.type === "shot").length, tick0);
  // 연막 쉬익의 바깥 기준: 연막이 터질 자리(5m)에서 낸 권총 한 발 (남의 총소리 일)
  await place(...P(5, 2));
  await sleep(2500);
  await enemy("권총 5m", PZ(5, 7, 0.3), null, "pistol");
  await sleep(2500);
  // 연막 5m
  await boom("연막 5m", "smoke", PZ(5, 7, 0.05));
  await sleep(4000);
  // 수류탄 꺼내기(핀)와 던지기, 튕김: 연막을 들고 북쪽 담에 던진다
  await H(() => window.__harness.selectSlot(4));
  await sleep(700);
  await H(() => window.__harness.cycleGrenade());
  await sleep(700);
  await mark("꺼내기 (핀)", () => (window.__harness.cycleGrenade(), performance.now()));
  await sleep(1000);
  const before = await H(() => window.__harness.state().tick);
  await shoot("던지기");
  await sleep(2600);
  const bounceTicks = await H((t) => window.__harness.events(t).filter((e) => e.type === "bounce").map((e) => e.tick), before);
  // 공간 셋에서 권총 빈 방아쇠 (탄 0발: 탄이 나가지 않아 맞는 소리가 섞이지 않는다. 짧고 날카로워 꼬리를 재기 좋다)
  await H(() => window.__harness.selectSlot(2));
  await sleep(800);
  for (const [name, [x, y]] of Object.entries(SPOTS)) {
    await place(x, y);
    await H(() => window.__harness.setAmmo(0));
    await sleep(900);
    await shoot(`공간 ${name}`);
    await sleep(2600);
  }
  await H(() => window.__harness.setAmmo(12));
  // 거리: 군인 총소리 5m, 15m (북쪽), 탄 맞는 소리 10m, 폭발 25m
  // 일 사이는 2.5초: 트인 곳의 꼬리(1/e 0.7초)가 1.5초 뒤에도 남아 다음 일의 시작과 고음을 흐렸다 (2026-10-12)
  await place(...P(5, 2));
  await sleep(2500);
  await enemy("군인 5m", PZ(5, 7, EAR));
  await sleep(2500);
  await place(...P(5, 2));
  await enemy("군인 15m", PZ(5, 17, EAR));
  await sleep(2500);
  await enemy("맞는 소리 10m", PZ(5, 30, EAR), { kind: "world", point: PZ(5, 12, 1.0), normal: [0, -1, 0], material: "stone", dist: 18 });
  await sleep(2500);
  await place(...P(19, 19));
  await sleep(900);
  await boom("폭발 25m", "frag", PZ(1, 1.2, 0.05));
  await sleep(4000);
  // 방향: 북쪽을 보고 서서 왼쪽(서쪽) 6m, 오른쪽(동쪽) 6m 군인
  await place(...P(5, 3), 0);
  await sleep(900);
  await enemy("왼쪽 군인", PZ(-1, 3, EAR));
  await sleep(2500);
  await enemy("오른쪽 군인", PZ(11, 3, EAR));
  await sleep(2500);
  // 모두 겹치기
  await place(...P(5, 2));
  await sleep(600);
  await mark("겹치기", ({ frag, flash }) => {
    const h = window.__harness;
    const t = performance.now();
    h.shoot();
    h.detonate("frag", frag, { live: true });
    h.detonate("flash", flash, { live: true });
    return t;
  }, { frag: PZ(5, 5, 0.05), flash: PZ(6, 5, 1.2) });
  for (const o of [PZ(5, 9, EAR), PZ(1, 6, EAR), PZ(9, 6, EAR)]) await enemy(`겹치기 군인 ${o[0]}`, o);
  await sleep(3500);
  const trace = await H(() => window.__harness.audioTrace(false));
  return { marks, trace, bounceTicks, probeShots };
}

// ------------------------------------------------------------ 재기

function analyse(rec, run, dir) {
  const { marks, trace, bounceTicks } = run;
  const R = rec.rate;
  const at = (perf) => Math.round((rec.ctxOf(perf) - rec.t0) * R);
  const seg = (name, sec, ch = rec.x) => {
    const s = at(marks[name]);
    return ch.subarray(s, Math.min(ch.length, s + Math.round(sec * R)));
  };
  // 시작: 그 토막 가장 큰 크기의 share 를 넘고, 바로 앞 50ms 가장 큰 크기의 4배도 넘는 곳 (앞 소리의 꼬리가 남아 있을 때)
  const onset = (name, sec, share = 0.1) => {
    const s = at(marks[name]);
    const e = Math.min(rec.x.length, s + Math.round(sec * R));
    let pre = 0;
    for (let i = Math.max(0, s - Math.round(0.05 * R)); i < s; i++) pre = Math.max(pre, Math.abs(rec.x[i]));
    let top = 0;
    for (let i = s; i < e; i++) top = Math.max(top, Math.abs(rec.x[i]));
    const th = Math.max(top * share, pre * 4, 0.003);
    let o = null;
    for (let i = s; i < e; i++) if (Math.abs(rec.x[i]) > th) {
      o = i;
      break;
    }
    return o === null ? null : { at: o, ms: rec.perfOf(rec.t0 + o / R) - marks[name] - rec.outputMs };
  };
  const save = (name, x) => {
    const f = join(dir, `${name.replace(/[\s()]/g, "_")}.wav`);
    writeFileSync(f, wav(x, R));
    return f;
  };
  const m = {};
  const pics = [];
  // 권총으로 잰 먹먹함: 권총이 더한 3kHz 위 힘 = 총소리 창(앞머리보다 15ms 앞에서 열어 120ms)의 힘 - 그 바로 앞 창의
  // 힘 (먹먹함을 거치지 않는 폭발이나 섬광의 꼬리가 남아 있어도 권총 몫만). 시작은 앞 50ms 보다 4배 큰 곳, 못 찾으면
  // (폭발에 묻힘) 당긴 뒤 35ms.
  // 창을 앞머리보다 앞에서 열고 길게 두는 까닭: 힘을 재는 창(1024점, 무게가 가운데에서 1 이고 양 끝에서 0)을 총소리
  // 앞머리에 딱 맞춰 열면 가장 센 앞머리가 무게 0 쪽에서 깎여 들어간다. 2026-11-02 에 같은 한 발을 창 시작만 5ms 씩
  // 옮겨 재니 28.2dB(앞머리에 맞춰 열기)에서 34.2dB(앞머리보다 앞에서 열기)까지 6dB 가 움직였다. 그래서 폭발 꼬리가
  // 남은 2.6초 자리에서는 꼬리가 시작 찾기를 25ms 일찍 걸어 앞머리가 창 가운데로 들어오고, 참조(조용한 데서 쏘아
  // 앞머리에 딱 맞은 셋)보다 3.9dB 크게 읽혔다 (금 3dB). 앞 15ms 를 두고 120ms 로 재면 시작이 25ms 흔들려도 값이
  // 같다 (저장된 녹음으로 다시 재니 참조 셋 34.3, 33.0, 33.2 에 2.6초 33.9dB, 곧 +0.4dB)
  const MUFFLE_LEAD = 0.015; // 앞머리 앞에 두는 여유
  const MUFFLE_WIN = 0.12; // 재는 창 (총소리 한 발이 다 든다)
  const pistolHigh = (name) => {
    const s = at(marks[name]);
    const o = (onset(name, 0.15, 0.0)?.at ?? s + Math.round(0.035 * R)) - Math.round(MUFFLE_LEAD * R);
    const p = (from) => 10 ** (highDb(rec.x.subarray(from), R, 3000, MUFFLE_WIN) / 10);
    const shot = p(o) - p(o - Math.round((MUFFLE_WIN + 0.01) * R));
    return 10 * Math.log10(Math.max(shot, 1e-12));
  };
  const refs = [1, 2, 3].map((k) => pistolHigh(`권총 참조 ${k}`)).filter((v) => v !== null);
  const ref = refs.reduce((a, b) => a + b, 0) / refs.length;
  m.muffleRef = refs.map((v) => +v.toFixed(1));
  m.muffle = {};
  for (const k of ["폭발 뒤 권총 0.5초", "폭발 뒤 권총 1.0초", "폭발 뒤 권총 1.5초", "폭발 뒤 권총 2.6초", "섬광 뒤 권총 0.6초", "섬광 뒤 권총 4.0초"]) {
    const v = pistolHigh(k);
    m.muffle[k] = v === null ? null : +(v - ref).toFixed(1);
  }
  // 폭발, 섬광, 연막 5m
  const blast = (name, sec) => {
    const x = seg(name, sec);
    const o = onsetOf(x, R, 0, x.length, 0.05) ?? 0;
    const y = x.subarray(o);
    const low = bandFrames(y, R, 30, 60, 0.01, 4096);
    const lowTop = Math.max(...low.map((f) => f.db));
    // 긴 충격: 30~60Hz 크기가 가장 큰 때보다 20dB 안인 시간 (처음부터 이어진). 10ms 짜리 움푹 들어간 자리 하나로
    // 끊기지 않게 세 장(30ms) 넘게 이어서 내려가야 끝으로 친다 (2026-11-01: 터지는 '탁' 과 뒤따르는 '쿵' 사이
    // 0.06초의 골이 어떤 판에서는 20.2dB, 어떤 판에서는 13.9dB 라 같은 소리가 0.09초와 0.68초로 갈렸다)
    let shock = 0;
    let under = 0;
    for (const f of low) {
      if (f.db >= lowTop - 20) {
        shock = f.t;
        under = 0;
      } else if (f.t > 0.05 && ++under >= 3) break;
    }
    // 파편: 4.5~10kHz 의 5ms 크기에서 둘레(50ms 가운데값)보다 6dB 넘게 솟은 낱소리 (0.15~1.5초). 귀 울림(3.6, 4.2kHz)
    // 위 대역에서 센다 (2~8kHz 로 셌더니 귀 울림이 그 대역을 채워 낱소리가 솟아 보이지 않았다)
    const hf = bandFrames(y, R, 4500, 10000, 0.005, 256);
    let debris = 0;
    for (let i = 5; i < hf.length - 5; i++) {
      if (hf[i].t < 0.15 || hf[i].t > 1.5) continue;
      const around = hf.slice(i - 5, i + 6).map((f) => f.db).sort((a, b) => a - b)[5];
      if (hf[i].db > around + 6 && hf[i].db >= hf[i - 1].db && hf[i].db > hf[i + 1].db) debris++;
    }
    const meas = measure(y, R, "span");
    const ring = ringing(y, R);
    pics.push([picture(save(name, y), join(dir, `${name.replace(/[\s()]/g, "_")}.png`)), `${name}: ${meas.length}s, ${meas.centroid}Hz, 저음 ${(meas.lowShare * 100).toFixed(0)}%, 최고 ${meas.peakDb}dBFS`]);
    return { ...meas, bands: undefined, shock: +shock.toFixed(2), debris, ring, rise: burstRiseMs(y, R), onsetMs: onset(name, 1, 0.05)?.ms ?? null };
  };
  m.frag5 = blast("폭발 5m", 4);
  m.flash5 = blast("섬광 5m", 4);
  m.smoke5 = blast("연막 5m", 4);
  {
    const y = seg("연막 5m", 4);
    const hiss = bandFrames(y, R, 2000, 8000, 0.01, 2048);
    // 깡통: 처음 0.1초의 가장 센 10ms 창을 쉬익(깡통 꼬리가 줄어든 0.5~1.5초)의 가운데값에 견준다. 처음에는 0.2초 뒤 가장 센 때에
    // 견주어, 그 자리에 남은 깡통의 공간 꼬리를 쉬익으로 읽어 판마다 5.9~9.6dB 로 흔들렸다 (2026-10-12)
    const mid = hiss.filter((f) => f.t >= 0.5 && f.t <= 1.5).map((f) => f.db).sort((a, b) => a - b);
    m.smoke5.canOverHiss = +(Math.max(...hiss.slice(0, 10).map((f) => f.db)) - mid[mid.length >> 1]).toFixed(1);
    // 쉬익: 2~8kHz 의 0.1초 창마다, 같은 자리(5m) 권총 한 발의 가장 센 0.1초 창에 견준 크기. 깡통 뒤(0.2초부터) 기준 안으로
    // 이어진 시간은 judge 에서 (기준 dB 는 기획서 표)
    const pistol = bandFrames(seg("권총 5m", 1), R, 2000, 8000, 0.1, 4800);
    const ref = Math.max(...pistol.map((f) => f.db));
    const o = onsetOf(y, R, 0, y.length, 0.05) ?? 0;
    m.smoke5.hissFrames = bandFrames(y.subarray(o), R, 2000, 8000, 0.1, 4800).map((f) => ({ t: +f.t.toFixed(2), rel: +(f.db - ref).toFixed(1) }));
    m.smoke5.pistolRefDb = +(ref - 10 * Math.log10(4800 * 4800)).toFixed(1); // 대략 dBFS (창 크기를 뺀 값)
  }
  // 꺼내기(핀), 던지기, 튕김
  {
    const pin = seg("꺼내기 (핀)", 0.7);
    const thr = seg("던지기", 0.5);
    m.hands = { pin: measure(pin, R, "span"), throw: measure(thr, R, "span") };
    // 튕김: 던진 뒤 튕김 틱을 실제 시계로 (적은 틱의 시각을 이어서)
    const tickTime = (t) => {
      const a = trace.find((e) => e.tick >= t);
      return a ? a.now : null;
    };
    const b = bounceTicks.map(tickTime).filter(Boolean);
    m.hands.bounces = b.length;
    if (b.length) {
      const s = at(b[0]);
      const x = rec.x.subarray(s, s + Math.round(0.25 * R));
      m.hands.bounce = measure(x, R, "span");
    }
  }
  // 공간: 권총 빈 방아쇠의 길이 (꼬리 = 녹음 길이 - 파일 길이는 judge 에서)
  m.spaces = {};
  for (const name of Object.keys(SPOTS)) {
    const o = onset(`공간 ${name}`, 0.5);
    // 마지막으로 40dB 안인 곳까지 (span). 처음 떨어진 곳(shot)으로 재면 잡음 꼬리가 출렁일 때 일찍 끊겼다
    const x = rec.x.subarray(o.at, o.at + Math.round(2.0 * R));
    m.spaces[name] = { ...measure(x, R, "span"), bands: undefined };
    pics.push([picture(save(`공간 ${name}`, x), join(dir, `공간_${name}.png`)), `공간 ${name}: 권총 빈 방아쇠 ${m.spaces[name].length}s`]);
  }
  // 공간 판단과 섞기 (틱마다 적은 것)
  // 섬광: 터진 때부터 다음 일(4.0초 권총 뒤 1초)까지에서 하얀 화면과 먹먹함이 끝난 틱
  const fl = trace.filter((e) => e.now >= marks["섬광 5m"] && e.now < marks["섬광 뒤 권총 4.0초"] + 1000);
  // 공간을 바꾼 뒤 섞임(새 공간의 몫)이 0.01 넘은 때부터 0.99 넘은 때까지 (초)
  const mixTimes = [];
  for (let i = 1; i < trace.length; i++) {
    if (trace[i].space === trace[i - 1].space || !trace[i].mix) continue;
    const to = trace[i].space;
    const startAt = trace.slice(Math.max(0, i - 3), i + 1).find((e) => (e.mix?.[to] ?? 0) > 0.01) ?? trace[i];
    const done = trace.slice(i).find((e) => (e.mix?.[to] ?? 0) >= 0.99);
    if (done) mixTimes.push(+((done.now - startAt.now) / 1000).toFixed(3));
  }
  m.trace = {
    spaces: [...new Set(trace.map((e) => e.space))],
    // 공간 재기에 든 시간: 장마다 재면 운영체제가 끼어든 장 하나가 몇 배로 튄다 (잰 값 0.2~1.4ms, Node 에서 2000번
    // 재면 한 번에 0.211ms). 그래서 판정은 95번째 백분위로 하고 가장 긴 것은 함께 적는다 (2026-11-01)
    spaceMsMax: +Math.max(0, ...trace.map((e) => e.spaceMs ?? 0)).toFixed(3),
    spaceMsP95: +(() => {
      const v = trace.map((e) => e.spaceMs ?? 0).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length * 0.95)] ?? v.at(-1) : 0;
    })().toFixed(3),
    whiteEnd: lastTick(fl, (e) => e.white > 0),
    flashMuffleEnd: fl.some((e) => e.muffle > 0) ? lastTick(fl, (e) => e.muffle > 0) : null,
    mixTimes,
  };
  // 공간마다 빈 방아쇠를 당긴 때의 공간 이름
  m.spaceAt = {};
  for (const name of Object.keys(SPOTS)) {
    const e = trace.find((x) => x.now >= marks[`공간 ${name}`]);
    m.spaceAt[name] = e?.space ?? null;
  }
  // 거리
  const far = (name, sec, d, len = 1.5) => {
    // 늦음은 2% 문턱으로 (고음을 거른 먼 소리는 천천히 커져 5% 문턱에 10~20ms 늦게 닿았다)
    const o = onset(name, sec, 0.02);
    if (!o) return { silent: true };
    const x = rec.x.subarray(o.at, o.at + Math.round(len * R));
    const meas = measure(x, R, "span");
    // 2kHz 위 몫 (dB): 고음이 얼마나 남았나
    const { freq, power } = powerSpectrum(x.subarray(0, Math.round(meas.length * R)), R);
    let hi = 0;
    let all = 0;
    for (let k = 1; k < power.length; k++) (all += power[k]), freq(k) >= 2000 && (hi += power[k]);
    return { d, at: o.at, delayMs: +o.ms.toFixed(1), wantMs: +((d / 340) * 1000).toFixed(1), loudDb: meas.loudDb, peakDb: meas.peakDb, centroid: meas.centroid, highDb: +(10 * Math.log10(hi / all + 1e-12)).toFixed(2), length: meas.length };
  };
  // 작은 스피커 흉내: 150Hz 아래를 4차로 걸러 낸 녹음에서 10ms 크기
  const hp = highpass150(rec.x, R);
  const small = (name, len) => {
    const o = onset(name, 1, 0.02);
    if (!o) return null;
    return measure(hp.subarray(o.at, o.at + Math.round(len * R)), R, "span").loudDb;
  };
  m.small = { frag5: small("폭발 5m", 2.5), frag25: small("폭발 25m", 2.5), enemy5: small("군인 5m", 0.8), enemy15: small("군인 15m", 0.8) };
  m.distance = {
    enemy5: far("군인 5m", 1, 5, 0.8), // 0.8초: 1.5초 창 끝에 다음 일(맞는 소리)이 들어왔다
    enemy15: far("군인 15m", 1, 15, 0.8),
    impact10: far("맞는 소리 10m", 1, 10, 0.8),
    frag25: far("폭발 25m", 3, Math.hypot(19 - 1, 19 - 1.2)),
    frag5: far("폭발 5m", 3, 5),
  };
  // 방향: 처음 0.2초의 두 귀 크기
  const lr = (name) => {
    const o = onset(name, 1, 0.05);
    if (!o) return null;
    const n = Math.round(0.2 * R);
    return { left: +rmsDb(rec.xl.subarray(o.at, o.at + n)).toFixed(2), right: +rmsDb(rec.xr.subarray(o.at, o.at + n)).toFixed(2) };
  };
  m.direction = { left: lr("왼쪽 군인"), right: lr("오른쪽 군인") };
  // 겹치기: 두 귀 모두
  {
    const s = at(marks["겹치기"]);
    let clips = 0;
    let peak = 0;
    for (let i = s; i < Math.min(rec.x.length, s + Math.round(4 * R)); i++) {
      for (const v of [rec.xl[i], rec.xr[i]]) {
        if (Math.abs(v) > 0.999) clips++;
        peak = Math.max(peak, Math.abs(v));
      }
    }
    m.overlap = { clips, peakDb: +(20 * Math.log10(peak + 1e-9)).toFixed(2) };
  }
  // 녹음 전체 클리핑
  let all = 0;
  for (let i = 0; i < rec.xl.length; i++) if (Math.abs(rec.xl[i]) > 0.999 || Math.abs(rec.xr[i]) > 0.999) all++;
  m.clipsAll = all;
  return { m, pics };
}

// 4차 버터워스 고역 통과 150Hz (두 단의 2차, Q 0.541 과 1.307)
function highpass150(x, rate) {
  let y = Float32Array.from(x);
  for (const q of [0.5412, 1.3066]) {
    const w = (2 * Math.PI * 150) / rate;
    const a = Math.sin(w) / (2 * q);
    const c = Math.cos(w);
    const b0 = (1 + c) / 2 / (1 + a);
    const b1 = -(1 + c) / (1 + a);
    const a1 = (-2 * c) / (1 + a);
    const a2 = (1 - a) / (1 + a);
    const out = new Float32Array(y.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = b0 * y[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = y[i];
      y2 = y1;
      y1 = v;
      out[i] = v;
    }
    y = out;
  }
  return y;
}

function lastTick(trace, pred) {
  let t = null;
  for (const e of trace) if (pred(e)) t = e.tick;
  return t;
}

// ------------------------------------------------------------ 판정 (기획서 표)

export function readWorldTargets() {
  const md = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const from = md.indexOf("#### 2-1 더함. 폭발과 공간의 소리");
  if (from < 0) throw new Error("기획서에 폭발과 공간의 소리 표가 없다");
  const rows = md.slice(from, md.indexOf("**됐다 확인:**", from)).split("\n").filter((l) => l.startsWith("| ")).slice(1);
  const nums = (name) => {
    const row = rows.find((l) => l.split("|")[1].trim() === name);
    if (!row) throw new Error(`기획서 폭발과 공간 표에 '${name}' 줄이 없다`);
    return [...row.split("|")[2].matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  };
  // 꼬리 금은 한쪽만 막는다 ('0.15초 아래' 또는 '0.40초 이상'). 울림을 둘로 나눈 뒤 트인 곳의 꼬리는 0 에 가까워
  // ±% 로 가둘 값이 아니다 (docs/소리.md 3.2)
  const bound = (name) => {
    const row = rows.find((l) => l.split("|")[1].trim() === name);
    if (!row) throw new Error(`기획서 폭발과 공간 표에 '${name}' 줄이 없다`);
    const cell = row.split("|")[2];
    return { sec: Number(cell.match(/(\d+(?:\.\d+)?)/)[1]), over: cell.includes("이상") };
  };
  const fm = nums("폭발 먹먹함"); // 터진 뒤 0.5, 1.0, 1.5초 권총이 10dB 넘게 작고, 2.6초 뒤는 3dB 안
  return {
    shock: nums("폭발 충격")[0],
    debris: nums("폭발 파편")[0],
    tail: nums("폭발 꼬리")[0],
    fragRing: nums("폭발 귀 울림")[0],
    fragMuffle: { at: fm.slice(0, 3), down: fm[3], backAt: fm[4], back: fm[5] },
    flashRise: nums("섬광 앞소리")[0],
    flashRing: nums("섬광 귀 울림")[0],
    flashMuffle: { down: nums("섬광 먹먹함")[1], back: nums("섬광 먹먹함")[3] },
    flashEndTicks: nums("섬광 먹먹함 끝")[0],
    can: nums("연막 깡통")[1],
    hissDb: nums("연막 쉬익")[3], // 같은 자리(5m)에서 낸 권총 한 발의 2~8kHz 크기보다 24dB 안인 시간이 1초 넘게
    hiss: nums("연막 쉬익")[4],
    smallBlast: nums("작은 스피커로 먼 폭발").at(-1),
    smallEnemy: nums("작은 스피커로 15m 군인").at(-1),
    tails: { alley: bound("골목 꼬리"), open: bound("트임 꼬리"), roof: bound("지붕 아래 꼬리") },
    mix: nums("공간 섞기"),
    spaceMs: nums("공간 재기")[0],
    delay: { speed: nums("남이 낸 소리 늦음")[0], tol: nums("남이 낸 소리 늦음")[1] },
    quieter: nums("남이 낸 소리 크기")[2],
    duller: nums("남이 낸 소리 고음")[3], // 15m 군인의 2kHz 위 몫이 5m 보다 6dB 넘게 작다
    farBlast: nums("먼 폭발 고음")[2],
    side: nums("방향")[1], // 6m 왼쪽 군인은 ... 6dB 넘게
    clips: nums("겹쳐도 클리핑")[0],
  };
}

const SPACE_NAMES = { open: "트임", alley: "골목", roof: "지붕 아래" };

export function judgeWorld(r, T, S, dryLength) {
  const m = r.m;
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  add("콘솔 오류 없음", r.errors.length === 0, r.errors.join(" / ") || 0);
  // 소리 그래프가 막 켜질 때(1초 앞)와 녹음이 멈추는 끝 0.3초는 세지 않는다 (soundtap.mjs, soundstep.mjs, soundscene.mjs 와 같은 까닭:
  // 끝에는 뒤에 볼 토막이 없어 끊김을 가릴 수 없다. 2026-11-02 에 67.92초 녹음의 67.917초에서 128 표본이 겹쳐 잡혔고,
  // 재는 일은 모두 64.5초에 끝나 있었다)
  const end = r.seconds ? r.seconds - 0.3 : Infinity;
  const lost = (r.gapAt ?? []).filter((g) => g.s > 1 && g.s < end);
  add("녹음에 빠진 토막이 없다 (켜고 1초 뒤부터 끝 0.3초 앞까지)", lost.length === 0, lost.length ? JSON.stringify(lost) : `0 (그 밖 ${(r.gapAt ?? []).length})`);
  const f = m.frag5;
  add(`폭발 5m: 30~60Hz 충격 ${T.shock}초 넘게`, f.shock > T.shock, `${f.shock}초`);
  add(`폭발 5m: 파편 낱소리 ${T.debris}개 넘게`, f.debris > T.debris, `${f.debris}개`);
  add(`폭발 5m: 꼬리 ${T.tail}초 넘게`, f.length > T.tail, `${f.length}초`);
  add(`폭발 5m: 귀 울림 ${T.fragRing}초 넘게`, f.ring.seconds > T.fragRing, `${f.ring.seconds}초 (${f.ring.f}Hz)`);
  add("먹먹함을 잰 권총 아홉 발이 모두 나갔다", r.probeShots === 9, `${r.probeShots}발`);
  const mu = m.muffle;
  const fm = ["0.5", "1.0", "1.5"].map((k) => mu[`폭발 뒤 권총 ${k}초`]);
  add(`폭발 먹먹함: 0.5, 1.0, 1.5초 권총 고음이 ${T.fragMuffle.down}dB 넘게 작다`, fm.every((v) => v !== null && v < -T.fragMuffle.down), `${fm.join(", ")}dB`);
  add(`폭발 먹먹함: 2.6초 권총은 ${T.fragMuffle.back}dB 안`, Math.abs(mu["폭발 뒤 권총 2.6초"] ?? 99) <= T.fragMuffle.back, `${mu["폭발 뒤 권총 2.6초"]}dB`);
  add(`섬광 5m: 앞소리 올라감 ${T.flashRise}ms 안`, m.flash5.rise <= T.flashRise, `${m.flash5.rise}ms`);
  add(`섬광 5m: 귀 울림 ${T.flashRing}초 넘게`, m.flash5.ring.seconds > T.flashRing, `${m.flash5.ring.seconds}초 (${m.flash5.ring.f}Hz)`);
  add(`섬광 먹먹함: 하얀 동안 권총 고음이 ${T.flashMuffle.down}dB 넘게 작다`, (mu["섬광 뒤 권총 0.6초"] ?? 0) < -T.flashMuffle.down, `${mu["섬광 뒤 권총 0.6초"]}dB`);
  add(`섬광 먹먹함: 하얀 것이 끝난 뒤 ${T.flashMuffle.back}dB 안`, Math.abs(mu["섬광 뒤 권총 4.0초"] ?? 99) <= T.flashMuffle.back, `${mu["섬광 뒤 권총 4.0초"]}dB`);
  const we = m.trace.whiteEnd;
  const me = m.trace.flashMuffleEnd;
  add(`섬광 먹먹함이 하얀 화면과 ${T.flashEndTicks}틱 안에 같이 끝난다`, we !== null && me !== null && Math.abs(we - me) <= T.flashEndTicks, `하얀 화면 끝 틱 ${we}, 먹먹함 끝 틱 ${me ?? "없음"}`);
  add(`연막: 깡통 소리가 쉬익보다 ${T.can}dB 넘게 크다`, m.smoke5.canOverHiss > T.can, `${m.smoke5.canOverHiss}dB`);
  {
    let run = 0;
    for (const f of m.smoke5.hissFrames) if (f.t >= 0.2) if (f.rel >= -T.hissDb) run = +(f.t - 0.2 + 0.1).toFixed(2);
    else break;
    m.smoke5.hiss = run;
    add(`연막: 쉬익이 5m 권총 한 발보다 ${T.hissDb}dB 안으로 ${T.hiss}초 넘게`, run > T.hiss, `${run}초 (0.1초 창마다 권총에 견준 dB: ${m.smoke5.hissFrames.slice(2, 22).map((f) => f.rel).join(", ")})`);
  }
  const s = m.small;
  add(`작은 스피커(150Hz 아래 걸러 냄): 25m 폭발이 5m 폭발보다 ${T.smallBlast}dB 안`, s.frag5 !== null && s.frag25 !== null && s.frag5 - s.frag25 <= T.smallBlast, `${(s.frag5 - s.frag25).toFixed(2)}dB (5m ${s.frag5}, 25m ${s.frag25} dBFS)`);
  add(`작은 스피커(150Hz 아래 걸러 냄): 15m 군인이 5m 군인보다 ${T.smallEnemy}dB 안`, s.enemy5 !== null && s.enemy15 !== null && s.enemy5 - s.enemy15 <= T.smallEnemy, `${(s.enemy5 - s.enemy15).toFixed(2)}dB (5m ${s.enemy5}, 15m ${s.enemy15} dBFS)`);
  const h = m.hands;
  for (const [a, b] of [["pin", "throw"], ["pin", "bounce"], ["throw", "bounce"]]) {
    const name = { pin: "핀", throw: "던지기", bounce: "튕김" };
    if (!h[a] || !h[b]) {
      add(`${name[a]}, ${name[b]} 가 서로 다르다`, false, "소리 없음");
      continue;
    }
    const d = differ(h[a], h[b], S.dist, S.ratio);
    add(`${name[a]}, ${name[b]} 가 서로 다르다 (지문 거리 ${S.dist}dB 이상, 셋 가운데 둘 이상 ${S.ratio}배 넘게)`, d.ok, `거리 ${d.dist}dB, 길이 ${d.parts.length}배, 무게중심 ${d.parts.centroid}배, 저음 몫 ${d.parts.lowShare}배`);
  }
  for (const [name, b] of Object.entries(T.tails)) {
    const tail = +(m.spaces[name].length - dryLength).toFixed(3);
    const space = m.spaceAt?.[name] ?? null;
    add(`${SPACE_NAMES[name]} (${SPOTS[name].join(", ")}): 공간을 '${SPACE_NAMES[name]}' 로 고른다`, space === name, space ? SPACE_NAMES[space] ?? space : "없음");
    add(`${SPACE_NAMES[name]}: 꼬리 ${b.sec}초 ${b.over ? "이상" : "아래"}`, b.over ? tail >= b.sec : tail < b.sec, `${tail}초 (빈 방아쇠 ${m.spaces[name].length}초 - 파일 ${dryLength}초)`);
  }
  const mx = m.trace.mixTimes ?? [];
  add(`공간 섞기 ${T.mix[0]}초 ±${T.mix[1]}초`, mx.length >= 2 && mx.every((t) => Math.abs(t - T.mix[0]) <= T.mix[1]), mx.length ? `${mx.join(", ")}초` : "섞기 없음");
  add(`공간 재기 장마다 ${T.spaceMs}ms 안 (95번째 백분위)`, m.trace.spaceMsP95 > 0 && m.trace.spaceMsP95 <= T.spaceMs, `95번째 ${m.trace.spaceMsP95}ms, 가장 긴 ${m.trace.spaceMsMax}ms`);
  for (const [k, v] of Object.entries(m.distance)) {
    if (v.silent) {
      add(`${k}: 소리 있음`, false, "없음");
      continue;
    }
    add(`늦음 ${k} (${v.d.toFixed(1)}m): 거리/${T.delay.speed}초 ±${T.delay.tol}ms`, Math.abs(v.delayMs - v.wantMs) <= T.delay.tol, `${v.delayMs}ms (거리로 ${v.wantMs}ms)`);
  }
  const e5 = m.distance.enemy5;
  const e15 = m.distance.enemy15;
  add(`15m 군인이 5m 보다 ${T.quieter}dB 넘게 작다`, e5.loudDb - e15.loudDb > T.quieter, `${(e5.loudDb - e15.loudDb).toFixed(2)}dB (5m ${e5.loudDb}, 15m ${e15.loudDb})`);
  add(`15m 군인의 2kHz 위 몫이 5m 보다 ${T.duller}dB 넘게 작다`, e5.highDb - e15.highDb > T.duller, `${(e5.highDb - e15.highDb).toFixed(2)}dB (5m ${e5.highDb}, 15m ${e15.highDb}dB)`);
  const b5 = m.distance.frag5;
  const b25 = m.distance.frag25;
  add(`25m 폭발 무게중심이 5m 의 ${T.farBlast}배 아래`, b25.centroid < T.farBlast * b5.centroid, `${(b25.centroid / b5.centroid).toFixed(2)}배 (5m ${b5.centroid}Hz, 25m ${b25.centroid}Hz)`);
  const L = m.direction.left;
  const Rr = m.direction.right;
  add(`왼쪽 6m 군인: 왼쪽 귀가 ${T.side}dB 넘게 크다`, L && L.left - L.right > T.side, L ? `${(L.left - L.right).toFixed(2)}dB` : "없음");
  add(`오른쪽 6m 군인: 오른쪽 귀가 ${T.side}dB 넘게 크다`, Rr && Rr.right - Rr.left > T.side, Rr ? `${(Rr.right - Rr.left).toFixed(2)}dB` : "없음");
  add(`겹쳐도 클리핑 ${T.clips} (두 귀)`, m.overlap.clips <= T.clips, `${m.overlap.clips} (최고 ${m.overlap.peakDb}dBFS)`);
  add(`녹음 전체 클리핑 ${T.clips}`, m.clipsAll <= T.clips, m.clipsAll);
  return checks;
}

// 소리 파일의 권총 빈 방아쇠 길이 (공간 꼬리 = 녹음 길이 - 이것)
export function dryPistolLength(clientDir) {
  const f = join(clientDir, "..", "assets", "sounds", "dry_pistol.m4a");
  try {
    const out = spawnSync("ffmpeg", ["-v", "error", "-i", f, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 26 }).stdout;
    if (!out.length) throw new Error();
    return measure(new Float32Array(out.buffer, out.byteOffset, out.length / 4), 48000, "shot").length;
  } catch {
    return 0.045; // 파일이 없던 판(그 자리에서 만든 빈 방아쇠, 2-16 전)
  }
}

// ------------------------------------------------------------ 한 판

export async function recordWorld(clientDir, label, out) {
  const server = await startServer(5309, clientDir);
  const browser = await launchLive();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript({ content: `(${pointerLockStandIn})();(${audioTap})()` });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
    await page.goto(`${server.url}?harness=1`);
    await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
    const gpu = await liveGpu(page);
    await page.mouse.click(CX, CY);
    await page.waitForFunction(() => window.__tap.ready, null, { timeout: 10_000 });
    await sleep(1000);
    const run = await play(page);
    await sleep(300);
    const rec = await pull(page);
    rec.outputMs = (await page.evaluate(() => window.__tap.ctx.outputLatency)) * 1000;
    const dir = join(out, `${label}-소리`);
    mkdirSync(dir, { recursive: true });
    const stereo = new Float32Array(rec.xl.length * 2);
    writeFileSync(join(out, `${label}-녹음-왼쪽.wav`), wav(rec.xl, rec.rate));
    writeFileSync(join(out, `${label}-녹음-오른쪽.wav`), wav(rec.xr, rec.rate));
    const { m, pics } = analyse(rec, run, dir);
    const { sheet } = await import("./playlive.mjs");
    await sheet(browser, pics.map((p) => p[0]), pics.map((p) => `${label} ${p[1]}`), join(out, `${label}-소리모음.png`), 3, 600);
    void stereo;
    return { label, gpu, errors, gaps: rec.gaps, gapAt: rec.gapAt, seconds: +(rec.xl.length / rec.rate).toFixed(3), outputMs: rec.outputMs, marks: run.marks, bounceTicks: run.bounceTicks, probeShots: run.probeShots, m };
  } finally {
    await browser.close();
    server.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("soundworld");
  const r = await recordWorld(CLIENT_DIR, LABEL, out);
  const checks = judgeWorld(r, readWorldTargets(), readSoundTargets(), dryPistolLength(CLIENT_DIR));
  writeFileSync(join(out, `${LABEL}-결과.json`), JSON.stringify({ ...r, checks }, null, 1));
  console.log(`폭발과 공간의 소리 (${CLIENT_DIR}, 빠진 토막 ${r.gaps}, 출력 장치 지연 ${r.outputMs.toFixed(1)}ms)`);
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
