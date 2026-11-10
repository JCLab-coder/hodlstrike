// 공간 울림 검사 (기획서 2-2-6): 2장에서 만든 공간의 소리를 볕골에서 다시 잰다.
// 묻는 것: 넓은 큰길과 지붕 덮인 시장 골목이 다르게 들리는가, 그리고 같은 공간이면 시험장에서와 같게 들리는가.
//
//  1) 자리마다 공간 고르기 (Node, 브라우저 없이): 평면도의 충돌 상자로 게임과 같은 함수(view/acoustics.js 의
//     measureSpace)를 불러 트임/골목/지붕 아래를 고르고, 머리 위가 덮인 몫도 함께 적는다.
//  2) 자리마다 실제로 난 소리의 꼬리 (실제 크롬, 그래픽 카드, 실제 시계): 권총 빈 방아쇠(탄 0발이라 맞는 소리가
//     섞이지 않는다)를 당겨 두 귀를 녹음하고, 녹음 길이에서 소리 파일 길이를 뺀다.
//  3) 같은 것을 첫 블록(시험장)의 세 자리에서도 재어, 공간이 같으면 꼬리도 같은지 본다.
//
// 두 맵을 같은 방법으로 재는 까닭: 2장의 소리 검사(soundworld.mjs)가 잰 꼬리(트임 1.2초)는 폭발과 섬광이 지나간
// 자리에서 이어 잰 값이라 앞선 소리의 꼬리가 바닥을 들어 올려 길게 재진다. 여기에서는 다른 소리 없이 홀로 재므로
// 트임이 0.87초쯤으로 짧게 나온다. 그래서 기획서의 값과 바로 견주지 않고, 두 맵을 같은 방법으로 재어 서로 견준다
// (골목과 지붕 아래는 두 방법이 같은 값을 낸다. docs/맵.md 3.13).
//
//   cd harness && npm run mapspace
//   cd harness && npm run mapspace -- --block   # 시험장만 (빠르게 볼 때)

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { buildColliders } from "../shared/sim/collision.js";
import { SPACE_NAME, measureSpace, slapTaps } from "../client/src/view/acoustics.js";
import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, startServer, table, VIEWPORT } from "./lib.mjs";
import { readReverbTargets } from "./soundlimits.mjs";
import { bandDistance, measure, onsetOf, reverb, wav } from "./soundlib.mjs";
import { audioTap, picture, pull } from "./soundtap.mjs";
import { dryPistolLength } from "./soundworld.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DRY_SHOTS = 3; // 자리마다 빈 방아쇠를 당기는 수 (가운데값으로 잰다)
const SHOT_WINDOW = 0.6; // 한 발을 재는 창 (초). 그 뒤는 탄피 소리가 섞인다
const EAR = 1.5;
const ONLY_BLOCK = process.argv.includes("--block");
// --client <폴더>/client: 다른 판(고치기 전 빌드)으로 재서 견준다. 맵 파일과 금은 이 저장소의 것을 쓴다
const args = process.argv.slice(2);
const CLIENT_DIR = resolve(args.includes("--client") ? args[args.indexOf("--client") + 1] : CLIENT);
const LABEL = args.includes("--label") ? args[args.indexOf("--label") + 1] : "지금";
const DOC = join(ROOT, "docs", "맵.md");

// 재는 자리. 볕골은 갈래와 지점의 성격이 다른 곳마다 하나씩 (docs/맵.md 3.4, 3.5),
// 시험장은 2장이 공간 꼬리를 잰 자리 그대로다 (harness/soundworld.mjs 의 SPOTS)
export const MAPS = [
  {
    id: "시험장", map: "block", plan: "map_block.json", port: 5311,
    spots: [
      { id: "마당", at: [5, 3], want: "open", note: "트인 마당" },
      { id: "큰 골목", at: [8, 12], want: "alley", note: "좁은 골목 (폭 4m)" },
      { id: "차양 아래", at: [1.5, 18.5], want: "roof", note: "쇠 차양 아래" },
    ],
  },
  {
    id: "볕골", map: "byeotgol", plan: "byeotgol.json", port: 5312,
    spots: [
      { id: "동쪽 큰길", at: [74, 16], want: "open", note: "트인 갈래 (폭 8m, 지붕 없음)" },
      { id: "가운데 마당", at: [44, 43], want: "open", note: "가운데 마당" },
      { id: "시장 골목", at: [16, 27], want: "roof", note: "좁은 갈래의 살 지붕 아래" },
      { id: "시장 골목 천막", at: [18, 18], want: "roof", note: "좁은 갈래의 천막 아래" },
      { id: "우물터 남문", at: [84, 57], want: "alley", note: "좁은 지점으로 들어가는 길목 (폭 4m)" },
      { id: "수비 광장 문 앞", at: [40, 88], want: "open", note: "문 위 차양과 간판 아래. 한 줄기만 올려다보던 2장의 규칙에서는 여기가 '지붕 아래' 였다" },
      { id: "장터 가게 안", at: [17, 51], want: "indoor", note: "1층 실내 (머리 위가 천장인 방, docs/맵.md 3.15)" },
      { id: "시장 골목 가게 안", at: [35, 13], want: "indoor", note: "1층 실내 (골목에서 들어가는 가게)" },
    ],
  },
].filter((m) => !ONLY_BLOCK || m.map === "block");

function readTargets(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/맵.md 에 '${name}' 표가 없다`);
  const out = {};
  for (const line of m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2)) {
    const [label, key, min, max] = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]/g, "")));
    out[key.replace(/`/g, "")] = { name: label, min: num(min), max: num(max) };
  }
  return out;
}

// ------------------------------------------------------------ 한 맵 재기

async function runMap(M, dir, dry) {
  // 1) 공간 고르기: 평면도의 충돌 상자로 (게임과 같은 함수)
  const plan = JSON.parse(readFileSync(join(ROOT, "maps", M.plan), "utf8"));
  const boxes = buildColliders(plan);
  const spots = M.spots.map((s) => {
    const sp = measureSpace(boxes, [s.at[0], s.at[1], EAR]);
    const taps = slapTaps(sp.dists);
    return { ...s, ...sp, nearWall: taps.length ? +taps[0].meters.toFixed(2) : null, taps: taps.map((t) => +(t.seconds * 1000).toFixed(1)) };
  });

  // 2) 소리 꼬리: 실제 크롬에서 자리마다 권총 빈 방아쇠
  const server = await startServer(M.port, CLIENT_DIR);
  const browser = await launchLive();
  const errors = [];
  let gpu;
  let rec;
  let trace;
  const marks = {};
  const shotMarks = {};
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript({ content: `(${pointerLockStandIn})();(${audioTap})()` });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
    await page.goto(`${server.url}?harness=1${M.map === "block" ? "&map=block" : ""}`);
    await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
    gpu = await liveGpu(page);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => window.__tap.ready, null, { timeout: 10_000 });
    await sleep(800);
    const H = (fn, a) => page.evaluate(fn, a);
    await H(() => {
      window.__harness.setShooting(false);
      window.__harness.resetHealth();
      window.__harness.selectSlot(2); // 권총
      window.__harness.audioTrace(true);
    });
    await sleep(900);
    for (const s of spots) {
      // 하늘을 본다: 탄이 아무 데도 맞지 않아 맞는 소리가 섞이지 않는다
      await H(([x, y]) => window.__harness.placePlayer({ x, y, yaw: 0, pitch: 70 }), s.at);
      await H(() => window.__harness.setAmmo(0));
      // 자리를 옮기고 소리가 자리 잡기를 기다린다. 공간 섞기(SPACE.mixSeconds 0.3초)가 끝난 뒤에도 꼬리와 되튐의
      // 크기는 setTargetAtTime(SLAP.glide 0.2초)으로 다가가므로, 0.9초만 기다리고 쏘면 판마다 울림이 6dB 까지
      // 작게 잡혔다 (2026-11-02: 시장 골목 -3.87dB 가 한 판에서 -6.71dB. 트인 곳은 꼬리가 0 이라 흔들리지 않았다)
      await sleep(2200);
      // 빈 방아쇠를 세 번 당긴다: 한 번으로 재면 같은 자리를 다시 재도 꼬리가 들쭉날쭉했다 (2026-11-02:
      // 우물터 남문의 꼬리가 0.029초와 0.204초를 오갔다. 꼬리의 힘이 재는 금(최고점에서 40dB)에 턱걸이라
      // 소리마다 흔드는 세기(±6%)와 높이(±8%)에 뒤집힌다). 가운데값을 그 자리의 값으로 쓴다
      marks[s.id] = [];
      for (let k = 0; k < DRY_SHOTS; k++) {
        marks[s.id].push(await H(() => (window.__harness.shoot(), performance.now())));
        await sleep(2600);
      }
      // 울림 숫자(docs/소리.md 3.2)는 한 발 쏘아 잰다: 기준으로 쓴 실제 바깥 녹음이 총소리와 폭발이라
      // 같은 꼴의 소리로 재야 견줄 수 있다 (빈 방아쇠는 꼬리 길이만 잰다)
      await H(() => window.__harness.setAmmo(12));
      await sleep(500);
      shotMarks[s.id] = await H(() => (window.__harness.shoot(), performance.now()));
      await sleep(2600);
    }
    await sleep(300);
    trace = await H(() => window.__harness.audioTrace(false));
    rec = await pull(page);
  } finally {
    await browser.close();
    server.stop();
  }

  // 3) 재기: 당긴 때를 녹음의 표본 번호로 옮겨 2.4초를 잘라, 마지막으로 40dB 안인 곳까지의 길이
  const rate = rec.rate;
  for (const s of spots) {
    const e = trace.find((t) => t.now >= marks[s.id][0]);
    s.played = e?.space ?? null;
    s.mix = e?.mix ?? null;
    // 당긴 때마다 한 번씩 재고, 꼬리 길이가 가운데인 판을 그 자리의 값으로 쓴다
    const tries = marks[s.id].map((mark) => {
      const from = Math.max(0, Math.round((rec.ctxOf(mark) - rec.t0) * rate));
      const x0 = rec.x.subarray(from, from + Math.round(2.4 * rate));
      const on = onsetOf(x0, rate) ?? 0;
      const x = x0.subarray(on, on + Math.round(2.0 * rate));
      return { x, length: +measure(x, rate, "span").length.toFixed(3), r: reverb(x, rate) };
    });
    tries.sort((a, b) => a.r.tailS - b.r.tailS);
    const mid = tries[tries.length >> 1];
    const x = mid.x;
    s.length = mid.length;
    s.tail = +(s.length - dry).toFixed(3);
    s.tries = tries.map((t) => t.r.tailS);
    const f = join(dir, `${LABEL}-${M.id}_${s.id}.wav`);
    writeFileSync(f, wav(x, rate));
    try {
      picture(f, join(dir, `${LABEL}-${M.id}_${s.id}.png`));
    } catch {} // ffmpeg 가 없으면 그림은 건너뛴다

    // 공간 응답은 빈 방아쇠로 잰다 (26ms '딱' 하나라 남는 것이 거의 공간뿐이다, docs/소리.md 3.2)
    Object.assign(s, mid.r);
    // 이른 되울림과 울림의 몫은 세 발 저마다의 가운데값으로 (2026-11-10 4-10 에서 고침, 금은 그대로): 처음에는 꼬리가 가운데인
    // 한 발의 몫을 그대로 써서, 소리마다 흔드는 높이에 따라 같은 코드의 마당이 판마다 +2.44, +2.20, +1.95dB 로 갈렸다
    // (금 2dB 이상, 편 마무리에서 떨어짐). 세 발의 값도 남긴다
    const med = (k) => tries.map((t) => t.r[k]).sort((a, b) => a - b)[tries.length >> 1];
    s.earlyDb = med("earlyDb");
    s.reverbDb = med("reverbDb");
    s.earlyTries = tries.map((t) => t.r.earlyDb);
    s.reverbTries = tries.map((t) => t.r.reverbDb);
    // 한 발은 0.60초 창으로 재어 실제 바깥 가까운 총소리(0.244초)와 바로 견준다. 그 뒤로는 탄피가
    // 바닥에 떨어지는 소리가 섞인다 (0.7~1.6초에 -30dB 쯤으로 솟아 2초 창에서는 꼬리가 1.6초로 재졌다, 2026-11-02)
    const sf = Math.max(0, Math.round((rec.ctxOf(shotMarks[s.id]) - rec.t0) * rate));
    const s0 = rec.x.subarray(sf, sf + Math.round(1.0 * rate));
    const son = onsetOf(s0, rate) ?? 0;
    const sx = s0.subarray(son, son + Math.round(SHOT_WINDOW * rate));
    const sr = reverb(sx, rate);
    s.shotTailS = sr.tailS;
    s.shotOver = sr.tailOver;
    s.shotReverbDb = sr.reverbDb;
    const g = join(dir, `${LABEL}-${M.id}_${s.id}_한 발.wav`);
    writeFileSync(g, wav(sx, rate));
    try {
      picture(g, join(dir, `${LABEL}-${M.id}_${s.id}_한 발.png`));
    } catch {}
  }
  // 판정은 95번째 백분위로 한다 (장마다 재면 운영체제가 끼어든 장 하나가 몇 배로 튄다. 2026-11-01)
  const ms = trace.map((t) => t.spaceMs ?? 0).sort((a, b) => a - b);
  const spaceMs = ms.length ? (ms[Math.floor(ms.length * 0.95)] ?? ms.at(-1)) : 0;
  return { ...M, spots, gpu, errors, gaps: rec.gaps, spaceMs, spaceMsMax: Math.max(0, ...ms) };
}

// ------------------------------------------------------------ 바닥 재질마다 소리가 다른가 (파일로)

// 소리 파일 하나를 48kHz 모노로
function clipSamples(name) {
  const f = join(ROOT, "assets", "sounds", `${name}.m4a`);
  const out = ffmpegSync(["-v", "error", "-i", f, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 26 }).stdout;
  if (!out?.length) throw new Error(`소리 파일을 읽지 못했다: ${name}`);
  return new Float32Array(out.buffer, out.byteOffset, out.length / 4);
}

// 소리 파일 하나의 지문 (soundlib 의 measure: 길이, 무게중심, 저음 몫, 1/3 옥타브 26 대역)
function clipMeasure(name) {
  const f = join(ROOT, "assets", "sounds", `${name}.m4a`);
  const out = ffmpegSync(["-v", "error", "-i", f, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 26 }).stdout;
  if (!out?.length) throw new Error(`소리 파일을 읽지 못했다: ${name}`);
  return measure(new Float32Array(out.buffer, out.byteOffset, out.length / 4), 48000, "span");
}

// 발소리는 딛는 느낌이 다른 무리끼리 다르면 된다. 무리 안(닳은 타일과 바닥돌)은 실제로도 비슷하다
const STEP_GROUPS = { 무른: ["dirt"], 단단한: ["tile", "stone"], 쇠: ["metal"], 나무: ["wood"] };
const MAT_NAME = { dirt: "다진 흙", tile: "닳은 타일", stone: "돌", metal: "철판", wood: "나무" };

function soundChecks(minDist, add) {
  const step = Object.fromEntries(Object.values(STEP_GROUPS).flat().map((k) => [k, clipMeasure(`footstep_${k}_1`)]));
  const names = Object.keys(STEP_GROUPS);
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      for (const a of STEP_GROUPS[names[i]]) {
        for (const b of STEP_GROUPS[names[j]]) {
          const d = +bandDistance(step[a].bands, step[b].bands).toFixed(2);
          add(`발소리 ${MAT_NAME[a]}, ${MAT_NAME[b]}: 대역 지문 거리 ${minDist}dB 넘게`, d >= minDist, `${d}dB`);
        }
      }
    }
  }
  // 맞은 소리: 이번에 더한 재질(다진 흙, 닳은 타일)이 서로, 그리고 2장의 재질(돌, 나무, 쇠)과 다르다
  const hit = Object.fromEntries(["dirt", "tile", "stone", "wood", "metal"].map((k) => [k, clipMeasure(`impact_${k}_1`)]));
  for (const a of ["dirt", "tile"]) {
    for (const b of ["tile", "stone", "wood", "metal"]) {
      if (a === b) continue;
      const d = +bandDistance(hit[a].bands, hit[b].bands).toFixed(2);
      add(`맞은 소리 ${MAT_NAME[a]}, ${MAT_NAME[b]}: 대역 지문 거리 ${minDist}dB 넘게`, d >= minDist, `${d}dB`);
    }
  }
}

// ------------------------------------------------------------ 한 판

const out = makeOutDir("mapspace");
const dir = join(out, "소리");
mkdirSync(dir, { recursive: true });
const dry = dryPistolLength(CLIENT_DIR);
const M = readTargets(readFileSync(DOC, "utf8"), "공간 울림 목표");
for (const k of ["space_tail_ratio", "space_same", "space_ms", "space_sound_dist", "space_indoor_ratio", "space_indoor_tail"]) if (!M[k]) throw new Error(`docs/맵.md 의 공간 울림 목표 표에 '${k}' 줄이 없다`);

const runs = [];
for (const m of MAPS) runs.push(await runMap(m, dir, dry));

const checks = [];
const add = (label, ok, got) => checks.push({ label, ok: Boolean(ok), got: String(got) });
for (const r of runs) {
  for (const s of r.spots) {
    add(`${r.id} ${s.id} (${s.at.join(", ")}): 공간을 '${SPACE_NAME[s.want]}' 로 고르고 그것으로 낸다`,
      s.space === s.want && s.played === s.want && (s.mix?.[s.want] ?? 0) > 0.99,
      `${SPACE_NAME[s.space]} (머리 위 덮인 몫 ${s.cover}, 폭 ${s.width}m, 낼 때 ${SPACE_NAME[s.played] ?? "?"})`);
  }
  add(`${r.id}: 공간 재기 장마다 ${M.space_ms.max}ms 안 (95번째 백분위)`, r.spaceMs > 0 && r.spaceMs <= M.space_ms.max, `95번째 ${r.spaceMs}ms, 가장 긴 ${r.spaceMsMax}ms`);
  add(`${r.id}: 콘솔 오류 없음`, r.errors.length === 0, r.errors.length ? r.errors.slice(0, 2).join(" / ") : "0");
}
// 넓은 길과 지붕 덮인 길이 다르게 들린다
const by = runs.find((r) => r.map === "byeotgol");
if (by) {
  const open = by.spots.find((s) => s.want === "open");
  const roof = by.spots.find((s) => s.want === "roof");
  // 2026-11-02 에 뒤집혔다: 긴 꼬리는 지붕 덮인 곳에만 둔다 (docs/맵.md 의 까닭)
  const ratio = roof.tail / Math.max(0.001, open.tail);
  add(`볕골: 지붕 덮인 시장 골목의 꼬리가 넓은 큰길의 ${M.space_tail_ratio.min}배 넘게 길다`, ratio >= M.space_tail_ratio.min,
    `${ratio.toFixed(2)}배 (${roof.tail}초 / ${open.tail}초)`);
  // 실내는 작은 방이라 지붕 덮인 골목보다 짧게 울린다 (docs/맵.md 3.13, 3.15)
  const inside = by.spots.filter((s) => s.want === "indoor");
  if (inside.length && roof) {
    const worstTail = Math.max(...inside.map((s) => s.tail));
    const r2 = worstTail / Math.max(0.001, roof.tail);
    add(`볕골: 실내의 꼬리가 지붕 덮인 골목의 ${M.space_indoor_ratio.max}배 아래다`, r2 <= M.space_indoor_ratio.max,
      `${r2.toFixed(2)}배 (실내 ${inside.map((s) => `${s.id} ${s.tail}초`).join(", ")} / 지붕 ${roof.tail}초)`);
    add(`볕골: 실내의 꼬리가 ${M.space_indoor_tail.min}초 이상이다 (트인 곳과 다르게 들린다)`,
      Math.min(...inside.map((s) => s.tail)) >= M.space_indoor_tail.min,
      inside.map((s) => `${s.id} ${s.tail}초`).join(", "));
  }
  // 같은 공간이면 시험장에서와 같게 들린다 (맵이 바뀌어도 공간의 소리는 그대로다)
  const block = runs.find((r) => r.map === "block");
  if (block) {
    for (const want of ["open", "alley", "roof"]) {
      const a = block.spots.find((s) => s.want === want);
      const b = by.spots.filter((s) => s.want === want);
      if (!a || !b.length) continue;
      const worst = Math.max(...b.map((s) => Math.abs(s.tail - a.tail)));
      add(`${SPACE_NAME[want]}: 볕골의 꼬리가 시험장과 ${M.space_same.max}초 안으로 같다`, worst <= M.space_same.max,
        `시험장 ${a.tail}초, 볕골 ${b.map((s) => `${s.id} ${s.tail}초`).join(", ")}`);
    }
  }
}

soundChecks(M.space_sound_dist.min, add);

// 울림 (docs/소리.md 3.2): 빈 방아쇠로 공간 응답을, 한 발로 실제 바깥 녹음과 견줄 꼬리를 잰다
const R = readReverbTargets();
// 견줄 바탕: 빈 방아쇠 소리 파일 홀로의 값 (공간이 더한 몫만 보려고)
const BASE = reverb(clipSamples("dry_pistol"), 48000);
for (const r of runs) {
  const open = r.spots.filter((s) => s.want === "open");
  const roof = r.spots.filter((s) => s.want === "roof");
  const longShot = open.filter((s) => s.shotTailS === null || s.shotTailS >= R.openShotTail || s.shotOver);
  add(`${r.id} 트인 곳: 한 발의 꼬리가 ${R.openShotTail}초 아래이고 ${R.shotWindow}초 창 끝에 남지 않는다 (${open.length} 자리)`,
    open.length > 0 && !longShot.length, open.map((s) => `${s.id} ${s.shotTailS ?? "-"}초${s.shotOver ? " (창 끝에 남았다)" : ""}`).join(", "));
  const longDry = open.filter((s) => s.tailS === null || s.tailS >= R.openTail);
  add(`${r.id} 트인 곳: 빈 방아쇠의 울림 시간 ${R.openTail}초 아래`, open.length > 0 && !longDry.length, open.map((s) => `${s.id} ${s.tailS ?? "-"}초`).join(", "));
  const wetOpen = open.filter((s) => s.reverbDb >= R.openReverbDb);
  add(`${r.id} 트인 곳: 빈 방아쇠의 직접음 대비 울림 ${R.openReverbDb}dB 아래`, open.length > 0 && !wetOpen.length, open.map((s) => `${s.id} ${s.reverbDb}dB`).join(", "));
  const quiet = open.filter((s) => s.earlyDb - BASE.earlyDb < R.openEarly);
  add(`${r.id} 트인 곳: 이른 되울림이 소리 파일 홀로보다 ${R.openEarly}dB 이상 크다 (담에서 되튄다)`, open.length > 0 && !quiet.length,
    open.map((s) => `${s.id} +${(s.earlyDb - BASE.earlyDb).toFixed(2)}dB (담 ${s.nearWall ?? "-"}m, 되튐 ${s.taps.join("/")}ms)`).join(", "));
  if (!roof.length) continue;
  const rt = roof.filter((s) => s.tailS === null || s.tailS < R.roofTailLo || s.tailS > R.roofTailHi);
  add(`${r.id} 지붕 덮인 곳: 빈 방아쇠의 울림 시간 ${R.roofTailLo}~${R.roofTailHi}초 (${roof.length} 자리)`, !rt.length, roof.map((s) => `${s.id} ${s.tailS ?? "-"}초`).join(", "));
  const ratio = Math.min(...roof.map((s) => s.tailS ?? 0)) / Math.max(...open.map((s) => s.tailS ?? 1e-9));
  add(`${r.id}: 지붕 덮인 곳의 울림 시간이 트인 곳의 ${R.roofTailRatio}배 이상`, ratio >= R.roofTailRatio, `${ratio.toFixed(2)}배 (지붕 ${roof.map((s) => s.tailS).join(", ")}초, 트임 ${open.map((s) => s.tailS).join(", ")}초)`);
  const diff = Math.min(...roof.map((s) => s.reverbDb)) - Math.max(...open.map((s) => s.reverbDb));
  add(`${r.id}: 지붕 덮인 곳이 트인 곳보다 ${R.roofOverOpen}dB 넘게 울린다`, diff >= R.roofOverOpen, `${diff.toFixed(2)}dB (지붕 ${roof.map((s) => s.reverbDb).join(", ")}dB, 트임 ${open.map((s) => s.reverbDb).join(", ")}dB)`);
}

for (const r of runs) {
  console.log(`\n${r.id} 공간 울림 (${r.gpu}, 빠진 토막 ${r.gaps})\n`);
  console.log(table(["자리", "고른 공간", "덮인 몫", "폭 (m)", "꼬리 (초)", "빈 방아쇠 울림", "직접음 대비", "이른 되울림 (파일보다)", "첫 되튐", "한 발 꼬리"],
    r.spots.map((s) => [s.id, SPACE_NAME[s.space], String(s.cover), s.width.toFixed(1), s.tail.toFixed(3), `${s.tailS ?? "-"}초`, `${s.reverbDb}dB`, `+${(s.earlyDb - BASE.earlyDb).toFixed(2)}dB`, `${s.slapMs ?? "없다"}ms`, `${s.shotTailS ?? "-"}초${s.shotOver ? "+" : ""}`])));
}
console.log();
console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
writeFileSync(join(out, `${LABEL}-결과.json`), JSON.stringify({ label: LABEL, client: CLIENT_DIR, dry, runs, checks }, null, 1));
console.log(`\n녹음과 그림: ${dir}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(failed ? `\n실패 ${failed}\n` : "\n모두 통과\n");
exitWith(failed ? 1 : 0, "공간 울림이 목표 밖이다");
