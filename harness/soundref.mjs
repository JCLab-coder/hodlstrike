// 진짜 녹음과 실제 바깥 공간을 재서 기준을 정한다 (docs/소리.md, 3장 소리 고치기).
//
// 저자가 들은 세 가지('발소리가 탁탁탁 하는 클릭 같다', '울려 퍼짐이 강하다', '총소리가 현실감이 떨어진다')를
// 숫자로 바꾸려면, 그 숫자를 진짜 녹음에서 먼저 재야 한다. 게임 소리를 재는 셈(harness/soundlib.mjs)으로
// 녹음을 똑같이 잰다. 게임 소리 쪽은 harness/soundstep.mjs, soundworld.mjs, soundtap.mjs 가 같은 셈으로 잰다.
//
//   1) 발소리: 바닥마다 사람이 걸은 CC0 녹음에서 걸음을 하나씩 잘라, 앞머리(ms), 봉우리 솟음(dB), 몸통 몫,
//      높은 쪽 몫, 닿는 횟수와 사이(ms), 그리고 걸음마다 달라지는 정도를 잰다.
//   2) 울림: 실제 바깥에서 녹음한 폭발과 총소리에서 울림 시간(T20), 바로 들리는 소리 대비 울림 몫(dB),
//      첫 되튐 늦음(ms)을 잰다. 트인 들판, 담과 건물이 있는 길, 바위로 둘러싸인 곳이 서로 다르다.
//   3) 총소리: 같은 총을 가까이(near)와 멀리(mid)에서 녹음한 짝으로, 앞머리와 몸통과 꼬리의 몫이 거리에 따라
//      어떻게 바뀌는지 잰다. 수류탄도 가까이와 멀리를 잰다.
//
// 녹음 원본은 저장소 밖(~/bookwork/sounds-raw)에 있다 (docs/출처.md). 그래서 이 검사는 커밋 전 검사와
// 편 마무리에 넣지 않는다. 잰 값은 docs/소리.md 의 표에 적고, 게임 검사는 그 표를 읽어 견준다.
//
//   cd harness && npm run soundref
//   cd harness && npm run soundref -- --raw ~/다른곳

import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { exitWith, makeOutDir, table } from "./lib.mjs";
import { bandDistance, bandShare, footstep, measure, pairStats, reverb, sections, stepOnsets, stepSpread, wav } from "./soundlib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const RAW = opt("--raw", join(homedir(), "bookwork", "sounds-raw"));
const FFSL = join(RAW, "ffsl", "x", "Prepared SFX Library");
const FREE = join(RAW, "freesound");
const KENNEY = join(RAW, "kenney", "x", "Audio");
const RATE = 48000;

// ------------------------------------------------------------ 녹음 읽기

function load(path) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", path, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg 실패 ${path}: ${r.stderr}`);
  const out = new Float32Array(r.stdout.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = r.stdout.readFloatLE(i * 4);
  return out;
}

const fs = (id) => join(FREE, `${id}.ogg`);
const ff = (rel) => join(FFSL, rel);
const ken = (name) => join(KENNEY, `${name}.ogg`);

// 가장 큰 소리 하나를 잘라 온다 (앞은 봉우리의 10% 를 넘는 곳까지 되짚는다)
function loudest(x, seconds = 3) {
  let top = 0;
  let at = 0;
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > top) (top = Math.abs(x[i])), (at = i);
  let from = at;
  const back = Math.round(0.06 * RATE);
  while (from > 0 && from > at - back && Math.abs(x[from]) > top * 0.1) from--;
  return x.subarray(from, Math.min(x.length, from + Math.round(seconds * RATE)));
}

// ------------------------------------------------------------ 1) 발소리

// 바닥마다 사람이 걸은 녹음 (docs/출처.md. 모두 CC0, 파일마다 라이선스를 확인하고 받았다)
const WALKS = {
  "다진 흙": [fs(556002), fs(505831), fs(429182), fs(352870), fs(488070), fs(487866)],
  "돌": [fs(637555), fs(811375), fs(677069), fs(521590)],
  "닳은 타일": [fs(117631), fs(868548), fs(459964)],
  "녹슨 철판": [fs(466618), fs(749712), fs(749713), fs(834029), fs(463811)],
  "나무": [fs(463670), fs(543685), fs(682774), fs(459970)],
};
// 견줄 바탕: 게임 묶음에서 만든 발소리 (Kenney Impact Sounds, CC0). 사람이 걸은 녹음과 같은 셈으로 재 본다
const PACKS = { "Kenney concrete": [0, 1, 2, 3, 4].map((i) => ken(`footstep_concrete_00${i}`)), "Kenney wood": [0, 1, 2, 3, 4].map((i) => ken(`footstep_wood_00${i}`)) };

const STEP_S = 0.3;
const safe = (s) => s.replace(/[/\\]/g, "-");
function stepsOf(paths, limit = 24) {
  const out = [];
  const have = paths.filter((p) => existsSync(p));
  const quota = Math.max(2, Math.ceil(limit / Math.max(1, have.length)));
  for (const p of have) {
    const x = load(p);
    // 짧은 녹음(걸음 하나)은 시작을 따로 찾지 않고 통째로 한 걸음으로 본다.
    // 걸음 사이 금은 재는 창(STEP_S)과 같게 둔다. 0.14초로 두었더니 한 걸음을 두 번 잘라 창이 겹치고,
    // 그 두 토막의 파형 상관이 1 로 나왔다 (2026-11-02. 사람이 걷는 녹음의 걸음 사이는 0.44초쯤이다)
    const found = stepOnsets(x, RATE, { minGapS: STEP_S });
    const list = found.length ? found : [{ at: 0, seconds: 0 }];
    for (const o of list.slice(0, quota)) {
      const seg = x.subarray(o.at, Math.min(x.length, o.at + Math.round(STEP_S * RATE)));
      if (seg.length < Math.round(0.08 * RATE)) continue;
      out.push({ file: p.split("/").at(-1), x: seg, m: footstep(seg, RATE), r: reverb(seg, RATE) });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

const mid = (v) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const lo = (v, q = 0.1) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) * q)];
const hi = (v, q = 0.9) => [...v].sort((a, b) => a - b)[Math.ceil((v.length - 1) * q)];
const r2 = (v) => +v.toFixed(2);
const r3 = (v) => +v.toFixed(3);

function stepSummary(steps) {
  const pick = (k) => steps.map((s) => s.m[k]);
  const spread = stepSpread(steps, RATE);
  const pairs = pairStats(steps.map((s) => s.x), RATE);
  const two = steps.filter((s) => s.m.contacts >= 2);
  return {
    n: steps.length,
    files: new Set(steps.map((s) => s.file)).size,
    attackMs: [r2(lo(pick("attackMs"))), r2(mid(pick("attackMs"))), r2(hi(pick("attackMs")))],
    crestDb: [r2(lo(pick("crestDb"))), r2(mid(pick("crestDb"))), r2(hi(pick("crestDb")))],
    bodyShare: [r3(lo(pick("bodyShare"))), r3(mid(pick("bodyShare"))), r3(hi(pick("bodyShare")))],
    sharpShare: [r3(lo(pick("sharpShare"))), r3(mid(pick("sharpShare"))), r3(hi(pick("sharpShare")))],
    centroid: Math.round(mid(pick("centroid"))),
    twoShare: r2(two.length / Math.max(1, steps.length)),
    gapMs: two.length ? r2(mid(two.map((s) => s.m.gapMs))) : null,
    tailS: r3(mid(steps.map((s) => s.r.tailS ?? 0))),
    pairMid: pairs.mid,
    pairAllTop: pairs.top,
    reverbDb: r2(mid(steps.map((s) => s.r.reverbDb))),
    ...spread,
  };
}

// ------------------------------------------------------------ 2) 울림 (실제 바깥 공간)

const OUTDOOR = [
  ["트인 들판, 수류탄", fs(752629), "modusmogulus, Grenade Open Field"],
  ["트인 들판, 섬광", fs(752628), "modusmogulus, Flashbang Open Field"],
  ["바위로 둘러싼 노천광, 폭발", fs(475780), "felix.blume, dynamite in an open mine"],
  ["건물 사이 길, 먼 폭발", fs(613671), "unfa, Outdoor Distant Explosions"],
  ["먼 폭발", fs(517747), "danlucaz, Distant Explosion"],
  ["숲, 폭발", fs(530162), "wyskoj, Light explosion near in forest"],
  ["바깥, 소총 가까이", ff("AK-47/C_28P.wav"), "FFSL, AK-47 near"],
  ["바깥, 소총 멀리", ff("AK-47/C_31P.wav"), "FFSL, AK-47 mid"],
  ["바깥, 저격총 가까이", ff("1917/B_24P.wav"), "FFSL, Springfield 1917 near"],
  ["바깥, 저격총 멀리", ff("1917/B_16P.wav"), "FFSL, Springfield 1917 mid"],
  // 둘러싸인 곳 (지붕 덮인 길의 기준): 담으로 둘러싼 돌계단과 안쪽 쇠바닥을 걷는 녹음
  ["둘러싼 돌계단, 걸음", fs(811375), "Sadiquecat, Walking up stone staircase"],
  ["안쪽 쇠바닥, 걸음", fs(466618), "pepotx, Walk on metal floor, iron, tin"],
];

// ------------------------------------------------------------ 3) 총소리와 수류탄, 가까이와 멀리

const PAIRS = [
  ["소총 (AK-47)", ff("AK-47/C_28P.wav"), ff("AK-47/C_31P.wav")],
  ["권총 (Walther PPQ)", ff("Walther PPQ/X_39P.wav"), ff("Walther PPQ/X_31P.wav")],
  ["저격총 (Springfield 1917)", ff("1917/B_24P.wav"), ff("1917/B_16P.wav")],
  ["저격총 (Tikka T3)", ff("Tikka/W_29P.wav"), ff("Tikka/W_24P.wav")],
  ["산탄총 (Mossberg)", ff("Mossberg/N_30P.wav"), ff("Mossberg/N_26P.wav")],
  ["수류탄 (들판 / 먼 폭발)", fs(752629), fs(613671)],
];

// ------------------------------------------------------------ 돌리기

const out = makeOutDir("soundref");
const result = { 발소리: {}, 울림: [], 총소리: [] };
const checks = [];

console.log("\n1) 발소리: 사람이 걸은 CC0 녹음에서 걸음을 하나씩 잘라 잰다\n");
const stepRows = [];
for (const [name, paths] of Object.entries({ ...WALKS, ...PACKS })) {
  const steps = stepsOf(paths);
  if (!steps.length) {
    stepRows.push([name, "녹음 없음", "", "", "", "", "", "", ""]);
    continue;
  }
  const s = stepSummary(steps);
  result.발소리[name] = s;
  stepRows.push([
    `${name} (녹음 ${s.files}개, 걸음 ${s.n})`,
    `${s.attackMs[1]} (${s.attackMs[0]}~${s.attackMs[2]})`,
    `${s.crestDb[1]} (${s.crestDb[0]}~${s.crestDb[2]})`,
    `${s.bodyShare[1]} (${s.bodyShare[0]}~${s.bodyShare[2]})`,
    `${s.sharpShare[1]} (${s.sharpShare[0]}~${s.sharpShare[2]})`,
    `${s.twoShare} / ${s.gapMs ?? "-"}ms`,
    `${s.loudSd}dB, ${s.centroidSpread}%`,
    `${s.pairMid} / ${s.pairAllTop}`,
    `${s.tailS}초, ${s.reverbDb}dB`,
  ]);
  writeFileSync(join(out, `걸음_${safe(name)}.wav`), wav(steps[0].x, RATE));
}
console.log(table(["녹음 (가운데값, 10~90%)", "앞머리 ms", "봉우리 솟음 dB", "몸통 몫 80~350Hz", "높은 쪽 몫 2kHz+", "두 번 닿은 몫 / 사이", "걸음마다 크기, 무게중심", "짝 닮음 가운데/가장 큰", "울림 시간, 직접음 대비"], stepRows));

console.log("\n2) 울림: 실제 바깥에서 녹음한 폭발과 총소리\n");
const revRows = [];
for (const [name, path, note] of OUTDOOR) {
  if (!existsSync(path)) {
    revRows.push([name, "녹음 없음", "", "", "", note]);
    continue;
  }
  const x = loudest(load(path), 4);
  const r = reverb(x, RATE);
  const m = measure(x, RATE);
  result.울림.push({ name, note, ...r, length: m.length, centroid: m.centroid });
  revRows.push([name, r.tailS === null ? "잴 수 없다" : `${r.tailS}초`, `${r.reverbDb}dB`, `${r.earlyDb}dB`, r.slapMs === null ? "없다" : `${r.slapMs}ms`, note]);
  writeFileSync(join(out, `울림_${safe(name)}.wav`), wav(x, RATE));
}
console.log(table(["녹음", "울림 시간", "직접음 대비 울림", "이른 되울림 8~60ms", "첫 되튐", "출처"], revRows));

console.log("\n3) 총소리와 수류탄: 같은 소리를 가까이와 멀리에서 녹음한 짝\n");
const shotRows = [];
for (const [name, nearPath, farPath] of PAIRS) {
  if (!existsSync(nearPath) || !existsSync(farPath)) {
    shotRows.push([name, "녹음 없음", "", "", "", "", "", ""]);
    continue;
  }
  const a = loudest(load(nearPath), 3);
  const b = loudest(load(farPath), 3);
  const ma = measure(a, RATE);
  const mb = measure(b, RATE);
  const sa = sections(a, RATE);
  const sb = sections(b, RATE);
  const ra = reverb(a, RATE);
  const rb = reverb(b, RATE);
  const ha = bandShare(a, RATE, 2000, 20000);
  const hb = bandShare(b, RATE, 2000, 20000);
  result.총소리.push({ name, near: { ...ma, ...sa, ...ra, sharpShare: ha }, far: { ...mb, ...sb, ...rb, sharpShare: hb } });
  shotRows.push([
    name,
    `${(sa.attack * 100).toFixed(1)}% → ${(sb.attack * 100).toFixed(1)}%`,
    `${(sa.tail * 100).toFixed(1)}% → ${(sb.tail * 100).toFixed(1)}%`,
    `${(ma.lowShare * 100).toFixed(1)}% → ${(mb.lowShare * 100).toFixed(1)}%`,
    `${(ha * 100).toFixed(1)}% → ${(hb * 100).toFixed(1)}%`,
    `${ma.centroid} → ${mb.centroid}Hz`,
    `${ra.reverbDb} → ${rb.reverbDb}dB`,
    `${ra.slapMs ?? "없다"} → ${rb.slapMs ?? "없다"}ms`,
  ]);
  writeFileSync(join(out, `총_${safe(name)}_가까이.wav`), wav(a, RATE));
  writeFileSync(join(out, `총_${safe(name)}_멀리.wav`), wav(b, RATE));
}
console.log(table(["가까이 → 멀리", "앞머리 몫", "꼬리 몫", "낮은 쪽 200Hz-", "높은 쪽 2kHz+", "무게중심", "직접음 대비 울림", "첫 되튐"], shotRows));

// 멀리서는 총마다의 차이가 줄어드는가: 먼 녹음끼리 대역 지문 거리 (가까운 녹음끼리와 견준다)
const pairNames = [["소총 (AK-47)", "권총 (Walther PPQ)"], ["소총 (AK-47)", "저격총 (Springfield 1917)"], ["권총 (Walther PPQ)", "저격총 (Springfield 1917)"]];
const distRows = [];
for (const [a, b] of pairNames) {
  const A = result.총소리.find((x) => x.name === a);
  const B = result.총소리.find((x) => x.name === b);
  if (!A || !B) continue;
  distRows.push([`${a.split(" ")[0]}, ${b.split(" ")[0]}`, `${bandDistance(A.near.bands, B.near.bands).toFixed(2)}dB`, `${bandDistance(A.far.bands, B.far.bands).toFixed(2)}dB`]);
}
console.log();
console.log(table(["짝", "가까이끼리 지문 거리", "멀리끼리 지문 거리"], distRows));
result.지문거리 = distRows;

// 꼬리: 가까이와 멀리의 울림 시간
console.log();
console.log(table(["가까이 → 멀리", "울림 시간", "직접음 대비 울림", "이른 되울림"], result.총소리.map((x) => [x.name, `${x.near.tailS ?? "-"}초 → ${x.far.tailS ?? "-"}초`, `${x.near.reverbDb} → ${x.far.reverbDb}dB`, `${x.near.earlyDb} → ${x.far.earlyDb}dB`])));

checks.push(["바닥 다섯 재질마다 사람이 걸은 녹음이 있다", Object.keys(WALKS).every((k) => result.발소리[k]?.files >= 3), Object.entries(result.발소리).filter(([k]) => WALKS[k]).map(([k, v]) => `${k} ${v.files}개`).join(", ")]);
checks.push(["실제 바깥 공간 녹음을 넷 넘게 쟀다", result.울림.length >= 4, `${result.울림.length}개`]);
checks.push(["같은 소리를 가까이와 멀리에서 녹음한 짝을 넷 넘게 쟀다", result.총소리.length >= 4, `${result.총소리.length}짝`]);

console.log();
console.log(table(["확인", "결과", "값"], checks.map((c) => [c[0], c[1] ? "○" : "×", c[2]])));
writeFileSync(join(out, "결과.json"), JSON.stringify(result, null, 1));
console.log(`결과: ${out}`);
exitWith(checks.every((c) => c[1]) ? 0 : 1);
