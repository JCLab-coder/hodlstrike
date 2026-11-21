// 소리. 게임 안 소리(총, 손, 칼, 맞는 소리, 쓰러짐, 발소리, 탄 맞는 소리, 탄피, 수류탄, 조준경)는 모두 파일이다
// (assets/sounds, tools/sounds.py 가 CC0 녹음을 잘라 다듬는다). 불러올 때 미리 풀어 두었다가 튼다. 그 자리에서 만드는 소리는
// 귀 울림(높은 사인 하나) 하나뿐이다: 귀가 우는 것은 귀 안에서 나는 순음이라 녹음으로 바꿀 것이 없다.
// 2026-10-12 고침: 맞히거나 쓰러뜨릴 때의 '띵' 전자음, 사인파 '쿵', 잡음으로 만든 맞는 소리와 발소리를 녹음으로 바꿨다.
// 브라우저는 사용자가 누르기 전에는 소리를 막으므로, 처음 클릭할 때 unlock() 을 부른다.
// 목표와 까닭은 docs/기획서.md '2-1 더함. 총과 손의 소리', 재는 검사는 harness/soundtap.mjs, harness/soundscene.mjs.

import { resolveSound } from "./soundalias.js";
import { AIR, BOMB_GAIN, BOMB_HEAR, BURST_GAIN, HAND_GAIN, SHOT_GAIN, STEP_GAIN } from "../../shared/hearing.js";
import { FAR, SLAP, SOUND_SPEED, farMix, slapTaps } from "./view/acoustics.js";

let ctx = null;
// 소리 길: 소리 → world → muffle(먹먹함, 낮은 소리만 통과) → out → limit(부드러운 한계) → 스피커.
// 울림: 소리 → send → (1) 담에서 되튀는 소리(늦음 네 개, 맵 모양에서 계산) (2) 길게 우는 꼬리(convolver 하나) → muffle.
// 먹먹하게 만든 폭발이나 섬광 자체와 귀 울림은 muffle 을 거치지 않고 out 으로 간다 ('다른 소리' 만 먹먹하다).
let world = null;
let muffle = null;
let out = null;
let send = null;
let tailConv = null; // 길게 우는 꼬리
let tailWet = null; // 그 꼬리의 몫 (공간마다)
let slapIn = null; // 되튐으로 보내는 곳
const slaps = []; // 되튐 늦음들 [{ d, g }]

// 소리 파일: 이름 → 변주들의 AudioBuffer. 풀기는 OfflineAudioContext 로 (사용자가 누르기 전에도 된다)
const FILES = import.meta.glob("../../assets/sounds/*.m4a", { query: "?url", import: "default", eager: true });
const clips = {};
export async function loadSounds() {
  const dec = new OfflineAudioContext(1, 1, 48000);
  await Promise.all(
    Object.entries(FILES).map(async ([path, url]) => {
      const file = path.split("/").at(-1).replace(/\.m4a$/, "");
      const name = file.replace(/_\d+$/, ""); // shot_rifle_2 → shot_rifle (변주)
      const buf = await dec.decodeAudioData(await (await fetch(url)).arrayBuffer());
      (clips[name] ??= []).push(buf);
    }),
  );
  // 폭탄 속 전자 장치의 삑 소리 (기획서 4-2): 녹음이 아니라 여기서 만든 짧은 순음이다 (직접 만든 것. tools/sounds.py 의 '순음은 쓰지
  // 않는다' 는 손과 총의 녹음 소리에 대한 것이다). 똑딱임 하나와 숫자판 버튼 셋(높이가 다른 변주)
  clips.bomb_beep = [toneBuffer(2300, 0.075)];
  clips.bomb_key = [toneBuffer(1450, 0.05), toneBuffer(1650, 0.05), toneBuffer(1850, 0.05)];
  // 같은 팀 던짐 알림의 짧은 외침 (기획서 5-9 더함, 2026-11-21): 녹음이 아니라 여기서 만든 목소리 꼴 소리 (직접 만든 것)
  clips.team_call = [shoutBuffer()];
}

// 짧은 외침 '어!' 하나 (같은 팀 던짐 알림, 직접 만든 소리): 성대의 떨림 (높이 SHOUT.f0 에서 내려가는 톱니 꼴 펄스) 을 모음 'ㅓ' 의
// 울림 셋 (SHOUT.formants, 2극 공진) 에 통과시키고, 무전처럼 300 ~ 3400Hz 만 남긴다. 2.0ms 에 커져 SHOUT.seconds 동안 줄어든다
export const SHOUT = { seconds: 0.3, f0: [250, 190], formants: [[650, 90, 1], [1100, 110, 0.6], [2500, 160, 0.25]], band: [300, 3400], peak: 0.89 };
function shoutBuffer(rate = 48000) {
  const n = Math.round(SHOUT.seconds * rate);
  const buf = new AudioBuffer({ length: n, sampleRate: rate, numberOfChannels: 1 });
  const x = buf.getChannelData(0);
  // 2극 공진 (가운데 f, 너비 bw) 의 계수
  const res = (f, bw) => {
    const r = Math.exp((-Math.PI * bw) / rate);
    return [2 * r * Math.cos((2 * Math.PI * f) / rate), -r * r, 1 - r];
  };
  const fs = SHOUT.formants.map(([f, bw, g]) => ({ c: res(f, bw), g, y1: 0, y2: 0 }));
  let phase = 0;
  let hp = 0, hpx = 0, lp = 0;
  const aH = rate / (rate + 2 * Math.PI * SHOUT.band[0]);
  const aL = (2 * Math.PI * SHOUT.band[1]) / (rate + 2 * Math.PI * SHOUT.band[1]);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const f0 = SHOUT.f0[0] + (SHOUT.f0[1] - SHOUT.f0[0]) * u;
    phase += f0 / rate;
    if (phase >= 1) phase -= 1;
    const src = phase < 0.6 ? Math.sin((Math.PI * phase) / 0.6) ** 2 : 0; // 열렸다 닫히는 성대
    let y = 0;
    for (const r of fs) {
      const v = r.c[2] * src + r.c[0] * r.y1 + r.c[1] * r.y2;
      (r.y2 = r.y1), (r.y1 = v);
      y += v * r.g;
    }
    hp = aH * (hp + y - hpx);
    hpx = y;
    lp += aL * (hp - lp);
    const t = i / rate;
    const env = Math.min(1, t / 0.02) * Math.min(1, (SHOUT.seconds - t) / 0.03) * Math.exp(-t / (SHOUT.seconds * 0.7));
    x[i] = lp * env;
    peak = Math.max(peak, Math.abs(x[i]));
  }
  for (let i = 0; i < n; i++) x[i] = (x[i] / (peak || 1)) * SHOUT.peak;
  return buf;
}

// 짧은 순음 하나: 2ms 에 커져 seconds 동안 줄어든다. 끝 5ms 는 0 으로 (딸깍 없이)
export const TONE = { attack: 0.002, release: 0.005, peak: 0.89 };
function toneBuffer(freq, seconds, rate = 48000) {
  const n = Math.round(seconds * rate);
  const buf = new AudioBuffer({ length: n, sampleRate: rate, numberOfChannels: 1 });
  const x = buf.getChannelData(0);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.min(1, t / TONE.attack) * Math.min(1, (seconds - t) / TONE.release) * Math.exp(-t / (seconds * 0.6));
    x[i] = TONE.peak * env * Math.sin(2 * Math.PI * freq * t);
  }
  return buf;
}

// 하네스가 재는 소리 파일 정보 (harness/verify.mjs 의 '볕골 바닥 재질'): 이름마다 변주 수, 길이(초), 그리고
// '높은 쪽 몫' = 2kHz 위만 남긴 소리의 실효값 / 전체 실효값 (밝은 소리일수록 크다. 2kHz 한 극 고역 통과는
// 공간 꼬리에 쓰는 것과 같은 꼴이라 DFT 없이 셀 수 있다). 재질마다 소리가 얼마나 다른지는 파일을 직접 재는
// harness/mapspace.mjs 가 대역 지문으로 본다.
export function clipInfo() {
  const out = {};
  for (const [name, bufs] of Object.entries(clips)) {
    const b = bufs[0];
    const x = b.getChannelData(0);
    const a = Math.exp((-2 * Math.PI * 2000) / b.sampleRate); // 2kHz 한 극
    let lp = 0;
    let hi = 0;
    let all = 0;
    for (let i = 0; i < x.length; i++) {
      lp = (1 - a) * x[i] + a * lp;
      const h = x[i] - lp;
      hi += h * h;
      all += x[i] * x[i];
    }
    out[name] = { variants: bufs.length, seconds: +(b.length / b.sampleRate).toFixed(3), high: +Math.sqrt(hi / Math.max(all, 1e-12)).toFixed(4) };
  }
  return out;
}

// ------------------------------------------------------------ 공간, 거리, 방향

// 울림 (2026-11-02 다시 지음, docs/소리.md 2.2 와 3.2).
//
// 앞의 판은 공간마다(좁은 골목, 트임, 지붕 아래) 방 하나씩의 응답을 만들어 모든 소리에 걸었다. 트임의 꼬리가 3초로
// 가장 길어서, 저자가 시험 서버에서 '왜 이렇게 울려 퍼짐 증상이 강하지?' 라고 했다. 실제 바깥 녹음을 재 보니
// 트인 바깥에서 가까이 들리는 총소리의 꼬리는 0.24초이고 울림이 직접음보다 4.8dB 작다 (docs/소리.md 2.2).
//
// 그래서 둘로 나눈다.
//   되튐: 담에서 짧게 되튀는 소리. 듣는 자리에서 둘레 담까지 거리(view/acoustics.js 의 measureSpace 가 재는 12 방향)
//         가운데 가까운 넷으로 늦음(2d/340 초)과 크기(1/(ref+2d))를 정한다. 트인 길에서 들리는 울림은 이것뿐이다.
//   꼬리: 길게 우는 울림. 지붕 덮인 곳에 크게, 좁은 골목에 조금, 트인 곳에는 거의 걸지 않는다.
export const TAIL = {
  pre: 0.008,
  tau: 0.26, // 1/e 초
  seconds: 1.1,
  lowpass: 3000,
  // 공간마다 꼬리 몫 (mapspace.mjs 로 재서 정했다). 트인 곳은 0 이다: 하늘로 빠져 되돌아오지 않는다.
  // 담 사이 좁은 골목도 위가 열려 있어 조금만 둔다 (그 대신 담까지 4m 쯤이라 되튐이 23ms 로 또렷하다).
  // 길게 우는 꼬리는 지붕 덮인 곳에만 (docs/소리.md 2.2: 둘러싸인 곳에서 비로소 울림이 직접음보다 8dB 크다)
  // 실내(사방이 막힌 1층 방)는 긴 꼬리를 지붕 덮인 골목보다 짧게 둔다. 진짜 녹음에서 안쪽 쇠바닥의 걸음은
  // 꼬리를 잴 수 없을 만큼 짧고 그 대신 이른 되울림이 세다 (docs/소리.md 2.2). 실내의 '울림' 은 담이
  // 가까워 되튐이 10~20ms 로 빨리 돌아오는 데서 온다 (slapTaps 가 그 자리의 담까지 거리로 낸다)
  wet: { open: 0, alley: 0.06, roof: 1.45, indoor: 0.9 },
};

// 꼬리 응답: 두 귀에 따로 만든 잡음을 tau 로 줄이고, 귀마다 에너지 합을 1 로 맞춘다 (크기는 wet 이 정한다).
// 난수는 씨앗을 정해 늘 같다 (mulberry32: 처음에 쓴 큰 곱셈은 JS 의 정밀도를 넘어 짧은 주기로 되풀이됐다)
function makeTail(r) {
  const n = Math.round(r.seconds * ctx.sampleRate);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  let seed = 9;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
  const a = Math.exp((-2 * Math.PI * r.lowpass) / ctx.sampleRate); // 한 극 저역 통과
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / ctx.sampleRate;
      lp = (1 - a) * rand() + a * lp;
      d[i] = t < r.pre ? 0 : lp * Math.exp(-(t - r.pre) / r.tau);
    }
    let e = 0;
    for (let i = 0; i < n; i++) e += d[i] * d[i];
    const k = 1 / Math.sqrt(e || 1);
    for (let i = 0; i < n; i++) d[i] *= k;
  }
  return buf;
}

// 듣는 자리와 방향 (평면도 좌표: x 동쪽, y 북쪽, z 위). main.js 가 화면 한 장마다 부른다
export function setListener([x, y, z], yaw, pitch = 0) {
  if (!ctx) return;
  const L = ctx.listener;
  const f = [-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  if (L.positionX) {
    L.positionX.value = x;
    L.positionY.value = y;
    L.positionZ.value = z;
    L.forwardX.value = f[0];
    L.forwardY.value = f[1];
    L.forwardZ.value = f[2];
    L.upX.value = 0;
    L.upY.value = 0;
    L.upZ.value = 1;
  } else {
    L.setPosition(x, y, z);
    L.setOrientation(f[0], f[1], f[2], 0, 0, 1);
  }
  listener = [x, y, z];
  facing = yaw;
}
let listener = [0, 0, 0];

// 소리가 듣는 사람의 오른쪽(+1)인지 왼쪽(-1)인지 (옆으로 간 정도, 듣는 사람이 보는 방향 기준)
const SHADOW_DB = 8;
let facing = 0;
function sideOf(at) {
  const d = [at[0] - listener[0], at[1] - listener[1]];
  const n = Math.hypot(...d) || 1;
  return (d[0] * Math.cos(facing) + d[1] * Math.sin(facing)) / n; // 오른쪽 = (cos yaw, sin yaw)
}

// 공간 몫 (view/acoustics.js 의 stepMixer, 합 1)과 그 자리에서 잰 담까지 거리(measureSpace 의 dists).
// 꼬리 몫은 공간 몫으로, 되튐은 담까지 거리로 정한다. main.js 가 화면 한 장마다 부른다
export function setSpace(mix, space = null) {
  if (!ctx) return;
  const now = ctx.currentTime;
  let wet = 0;
  for (const [name, w] of Object.entries(TAIL.wet)) wet += (mix[name] ?? 0) * w;
  tailWet.gain.setTargetAtTime(wet, now, SLAP.glide);
  if (!space?.dists) return;
  const taps = slapTaps(space.dists);
  for (let i = 0; i < slaps.length; i++) {
    const t = taps[i];
    if (!t) {
      slaps[i].g.gain.setTargetAtTime(0, now, SLAP.glide);
      continue;
    }
    slaps[i].d.delayTime.setTargetAtTime(t.seconds, now, SLAP.glide);
    slaps[i].g.gain.setTargetAtTime(t.gain, now, SLAP.glide);
  }
}

// 먹먹함 0 ~ 1: 낮은 소리만 통과시키는 곳을 20kHz 에서 400Hz 로 (로그로) 내린다
export const MUFFLE = { open: 20000, shut: 400 };
export function setMuffle(amount) {
  if (!ctx) return;
  const a = Math.min(1, Math.max(0, amount));
  muffle.frequency.value = Math.exp(Math.log(MUFFLE.open) * (1 - a) + Math.log(MUFFLE.shut) * a);
}

// 거리에 따른 고음 줄임 (공기와 먼 길): 3m 넘는 거리마다 16kHz × e^(-(거리-3)/5m), 1kHz 아래로는 거르지 않는다.
// 5m 10.7kHz, 15m 1.4kHz, 25m 1kHz. 바닥을 200Hz 로 두었을 때는 25m 폭발이 낮은 울림만 남아 150Hz 아래를 못 내는
// 노트북과 폰 스피커로는 들리지 않을 수 있었다 (2026-10-12)
// 크기는 PannerNode 의 inverse 감쇠 (3m 에서 1, rolloff 1.2: 5m 0.56, 15m 0.17, 25m 0.10)
export { AIR }; // 수치는 shared/hearing.js (봇의 귀와 같은 셈, 기획서 5-2)
const SPEED = SOUND_SPEED; // 소리는 1초에 340m (view/acoustics.js 와 같은 값)
const HRTF_MS = 6; // 크롬의 HRTF 패너가 더하는 처리 지연 (2026-10-12 OfflineAudioContext 로 잼). 거리 늦음에서 미리 뺀다

// 소리 하나의 입구. at 이 있으면 그 자리에서 난 소리: 거리 / 340 초 늦게, 고음을 거르고, HRTF 로 두 귀에 놓는다.
// 돌려주는 것: { node: 소리를 이을 곳, delay: 늦출 초 }
function entry({ at = null, wet = 0.6, dry = true, bypass = false, rolloff = AIR.rolloff } = {}) {
  const g = ctx.createGain();
  const into = bypass ? out : world;
  let delay = 0;
  if (at) {
    const d = Math.hypot(at[0] - listener[0], at[1] - listener[1], at[2] - listener[2]);
    delay = Math.max(0, d / SPEED - HRTF_MS / 1000);
    // 두 단 (24dB/옥타브): 한 단으로는 저음이 많은 총소리의 무게중심이 15m 에서 0.88배밖에 내려가지 않았다
    const lp = ctx.createBiquadFilter();
    const lp2 = ctx.createBiquadFilter();
    for (const f of [lp, lp2]) {
      f.type = "lowpass";
      f.frequency.value = Math.max(AIR.floor, AIR.top * Math.exp(-Math.max(0, d - AIR.ref) / AIR.meters));
      f.Q.value = 0.6;
    }
    lp2.connect(lp);
    const p = ctx.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "inverse";
    p.refDistance = AIR.ref;
    p.rolloffFactor = rolloff;
    p.maxDistance = 200;
    if (p.positionX) (p.positionX.value = at[0]), (p.positionY.value = at[1]), (p.positionZ.value = at[2]);
    else p.setPosition(...at);
    g.connect(lp2);
    lp.connect(p);
    // 머리 그늘: 크롬의 HRTF 는 저음이 많은 총소리에 두 귀 차이를 3dB 쯤만 준다 (2026-10-12 harness/soundworld.mjs).
    // 소리가 옆으로 갈수록 먼 쪽 귀를 SHADOW_DB 까지 더 줄인다
    const side = sideOf(at);
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const gl = ctx.createGain();
    const gr = ctx.createGain();
    gl.gain.value = side > 0 ? 10 ** ((-SHADOW_DB * side) / 20) : 1;
    gr.gain.value = side < 0 ? 10 ** ((SHADOW_DB * side) / 20) : 1;
    p.connect(split);
    split.connect(gl, 0).connect(merge, 0, 0);
    split.connect(gr, 1).connect(merge, 0, 1);
    if (dry) merge.connect(into);
    // 먼 소리도 공간 꼬리는 남는다 (곧게 오는 소리만 줄어든다)
    const w = ctx.createGain();
    w.gain.value = wet * Math.min(1, AIR.ref / Math.max(AIR.ref, d)) ** 0.5;
    lp.connect(w).connect(send);
  } else {
    if (dry) g.connect(into);
    const w = ctx.createGain();
    w.gain.value = wet;
    g.connect(w).connect(send);
  }
  return { node: g, delay };
}

// 변주 고르기: 섞어 놓은 자루에서 하나씩 꺼낸다. 자루가 비면 다시 섞고, 자루가 바뀌는 자리에서도 같은 것이 이어지지 않게 한다.
// 무작위로 뽑으면 변주 여덟 가운데 크기가 비슷한 몇 개만 연달아 나오는 판이 생긴다. 걸음 여섯인 돌바닥에서 걸음마다
// 크기 흩어짐이 1.34dB 까지 내려갔다 (금 1.5dB, 2026-11-02). 자루로 꺼내면 걸음 여섯에 서로 다른 변주 여섯이
// 반드시 나오니 귀에도 되풀이가 덜하고 재는 값도 판마다 흔들리지 않는다.
const bags = {};
const lastPick = {};
function pickVariant(name, n) {
  if (n <= 1) return 0;
  let bag = bags[name];
  if (!bag || !bag.length) {
    bag = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    if (bag[n - 1] === lastPick[name]) [bag[n - 1], bag[0]] = [bag[0], bag[n - 1]]; // 자루의 끝에서 꺼낸다
    bags[name] = bag;
  }
  const k = bag.pop();
  lastPick[name] = k;
  return k;
}

// 파일 소리 하나를 튼다. 변주가 여럿이면 자루에서 꺼내 고르고, 빠르기(높이)를 rate 만큼 흔든다.
// opts: at(난 자리), wet(공간 꼬리로 보내는 몫), bypass(먹먹함을 거치지 않음), speed(빠르기 가운데, 기본 1), after(늦출 초)
function play(raw, gain, rate = 0, opts = {}) {
  // 녹음이 따로 없는 무기는 다른 무기의 녹음을 빠르기와 크기를 바꿔 낸다 (soundalias.js, 기획서 4-6)
  const alias = resolveSound(raw);
  const name = alias.name;
  if (alias.speed !== 1) opts = { ...opts, speed: (opts.speed ?? 1) * alias.speed };
  gain *= alias.gain;
  const set = clips[name];
  if (!ctx || !set) return false;
  const k = pickVariant(name, set.length);
  const src = ctx.createBufferSource();
  src.buffer = set[k];
  src.playbackRate.value = (opts.speed ?? 1) * (1 + (Math.random() * 2 - 1) * rate);
  const { node, delay } = entry(opts);
  node.gain.value = gain * (1 + (Math.random() * 2 - 1) * 0.06);
  src.connect(node);
  src.start(ctx.currentTime + delay + (opts.after ?? 0));
  return true;
}

// 무기마다 크기 (파일의 최고점은 모두 -1dBFS). 저격총이 가장 크고, 소총과 연사가 겹쳐도 찢어지지 않게 둔다
// 총소리 한 발의 10ms 크기는 같은 무기 손 소리보다 6dB 넘게 크다 (기획서 '총과 손의 소리', 2-16 판 권총은 손 소리와 같았다)
// SHOT_GAIN 은 shared/hearing.js

// 걸음마다 흔드는 정도 (높낮이와 세기). 변주가 여덟이어도 늘 같은 세기로 틀면 '탁탁탁' 이 남는다 (2026-11-02)
export const STEP_JITTER = { rate: 0.1, gain: 0.25 };
// HAND_GAIN (손 소리는 총소리보다 12dB 쯤 작게) 은 shared/hearing.js

// 부드러운 한계: 0.7 까지는 그대로, 그 위는 0.94 에 다가가게 휜다 (모든 소리가 겹쳐도 클리핑 0.
// 0.98 로 두었더니 4배 오버샘플의 거르개가 살짝 넘쳐 0.999 넘는 표본이 몇 개 나왔다)
function limiterCurve() {
  const n = 4096;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= 0.7 ? a : 0.7 + 0.24 * Math.tanh((a - 0.7) / 0.24);
    c[i] = Math.sign(x) * y;
  }
  return c;
}

// 소리 크기 (설정, 기획서 4-8): 0 ~ 1. 막음 곡선(limiter) 뒤의 마지막 자리에서 곱한다. 처음에는 막음 곡선 앞에 걸어, 큰 총소리가
// 100% 에서는 눌리고 70% 에서는 덜 눌려 한 발의 크기가 0.9 배밖에 줄지 않았다 (harness/setlive.mjs, 2026-11-10)
let volume = 1;
let master = null;
export function setVolume(v) {
  volume = Math.max(0, Math.min(1, v));
  if (master) master.gain.value = volume;
}

export function unlock() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    const limit = ctx.createWaveShaper();
    limit.curve = limiterCurve();
    limit.oversample = "4x";
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
    limit.connect(master);
    out = ctx.createGain();
    out.connect(limit);
    muffle = ctx.createBiquadFilter();
    muffle.type = "lowpass";
    muffle.frequency.value = MUFFLE.open;
    muffle.Q.value = 0.7;
    muffle.connect(out);
    world = ctx.createGain();
    world.connect(muffle);
    send = ctx.createGain();
    // 담에서 되튀는 소리: 늦음 네 개 (늦음과 크기는 setSpace 가 맵 모양으로 정한다)
    slapIn = ctx.createGain();
    send.connect(slapIn);
    for (let i = 0; i < SLAP.taps; i++) {
      const d = ctx.createDelay(0.5);
      d.delayTime.value = 0.03 + i * 0.01;
      const g = ctx.createGain();
      g.gain.value = 0;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = SLAP.lowpass;
      lp.Q.value = 0.7;
      slapIn.connect(d).connect(g).connect(lp).connect(muffle);
      slaps.push({ d, g });
    }
    // 길게 우는 꼬리 하나 (몫은 공간마다, setSpace)
    tailConv = ctx.createConvolver();
    tailConv.normalize = false;
    tailConv.buffer = makeTail(TAIL);
    tailWet = ctx.createGain();
    tailWet.gain.value = TAIL.wet.open;
    send.connect(tailConv).connect(tailWet).connect(muffle);
  }
  if (ctx.state === "suspended") ctx.resume();
}

// 귀 울림: 높은 사인 하나가 seconds 동안 줄어든다. 먹먹함을 거치지 않는다. 게임 안에서 그 자리에서 만드는 소리는 이것 하나다
// (귀가 우는 것은 귀 안에서 나는 순음이다. harness/soundworld.mjs 가 길이와 높이를 잰다)
function ringing(freq, gain, seconds) {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.04);
  g.gain.setValueAtTime(gain, t + seconds * 0.45);
  g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
  osc.connect(g).connect(out);
  osc.start(t);
  osc.stop(t + seconds + 0.05);
}

// 탄피 소리의 빠르기 (같은 녹음을 권총은 높게, 저격총은 낮게)
const SHELL_SPEED = { pistol: 1.25, rifle: 1, sniper: 0.82, smg: 1.2 };
// 쓰러지는 몸이 바닥에 닿기까지 (config.js 의 SOLDIER fallTicks 0.35초 가운데쯤)
const FALL_AFTER = 0.3;

export const sounds = {
  shot(weaponId = "rifle") {
    if (!ctx) return;
    play(`shot_${weaponId}`, SHOT_GAIN[weaponId] ?? 0.4, 0.035);
  },
  // 칼 휘두르기: 바람 가르는 '휙'. 무엇엔가 닿았으면(hitKind) 닿는 소리를 더한다 (사람: 멜론을 찌른 녹음, 벽: 칼이 벽에 박힌 녹음)
  swing(hitKind) {
    if (!ctx) return;
    play("swing_knife", HAND_GAIN * 1.2, 0.05);
    if (hitKind === "world") play("knifehit_world", 0.3, 0.05, { after: 0.05 });
    if (hitKind === "target") play("knifehit_body", 0.4, 0.05, { after: 0.05 });
  },
  // 칼 찌르기: 휘두르기보다 낮고 짧게 '훅' 내지르는 소리. 닿으면 더 무겁게
  stab(hitKind) {
    if (!ctx) return;
    play("stab_knife", HAND_GAIN * 1.3, 0.05);
    if (hitKind === "world") play("knifehit_world", 0.36, 0.05, { after: 0.14, speed: 0.9 });
    if (hitKind === "target") play("knifehit_body", 0.5, 0.05, { after: 0.14, speed: 0.9 });
  },
  // 같은 팀이 수류탄을 던졌다는 짧은 외침 (자리 없이, 같은 팀에게만 온다. 기획서 5-9 더함)
  teamCall() {
    if (!ctx) return false;
    return play("team_call", 0.35, 0.03);
  },
  // 수류탄 던지기: 팔을 휘두르는 낮은 '휙'
  throw() {
    if (!ctx) return;
    play("grenade_throw", HAND_GAIN * 2, 0.04);
  },
  // 수류탄이 벽이나 바닥에 부딪침: 둔한 '텅', 세게 부딪칠수록 크게. at: 부딪친 자리
  bounce(speed, at = null) {
    if (!ctx) return;
    play("grenade_bounce", Math.min(0.5, 0.05 + speed * 0.035), 0.06, { at });
  },
  // 수류탄이 터짐. 폭발: 숲에서 터진 폭발 녹음과 그 낮은 울림, 파편, 2초 넘는 꼬리. 섬광: 찢는 앞소리와 섬광 화약. 연막: 깡통 '퐁' 뒤 쉬익.
  // at: 터진 자리. deaf: 이 폭발이나 섬광으로 귀가 먹먹해졌다 (자기 소리는 먹먹함을 거치지 않고, 귀가 운다)
  burst(type, at = null, deaf = false) {
    if (!ctx) return 0;
    // 연막은 쉬익이 같은 자리 권총 한 발보다 24dB 안으로 들리게 (2026-10-12, 0.4 에서는 쉬익이 -25dB 쯤으로 거의 안 들렸다)
    const gain = BURST_GAIN[type] ?? 0.5;
    // 멀리 터진 폭발은 멀리에서 녹음한 폭발로 건너간다 (2026-11-02, docs/소리.md 2.3: 낮은 쪽이 사라지고 꼬리가 길다)
    const d = at ? Math.hypot(at[0] - listener[0], at[1] - listener[1], at[2] - listener[2]) : 0;
    const k = type === "frag" && clips.grenade_fragfar ? farMix(d) : 0;
    const opts = { at, bypass: deaf, wet: 0.5 };
    let played = false;
    if (k < 1) played = play(`grenade_${type}`, gain * Math.sqrt(1 - k), 0.03, opts) || played;
    if (k > 0) played = play("grenade_fragfar", gain * Math.sqrt(k), 0.03, opts) || played;
    if (played && deaf) ringing(type === "flash" ? 4200 : 3600, 0.06, type === "flash" ? 2.8 : 3.0);
    return +k.toFixed(3);
  },
  // 폭탄 폭발 (2026-11-17, 기획서 5-7 넷째 지시, docs/소리.md 3.5): 수류탄과 다른 큰 다이너마이트 녹음 바탕의 소리 (낮은 쿵, 긴 울림,
  // 떨어지는 잔해, 9.5초). 처음에는 수류탄 폭발을 같은 크기로 불러 거리만큼 줄고 먼 녹음으로 건너가, 지점에서 먼 곳에서는 거의 들리지
  // 않았다. 거리 감쇠는 BOMB_HEAR.rolloff 로 천천히 (방향과 고음 거르기는 다른 소리와 같다). deaf: 가까워 귀가 먹먹하다 (귀가 운다)
  bombExplode(at = null, deaf = false) {
    if (!ctx) return false;
    const played = play("bomb_explode", BOMB_GAIN.explode, 0.02, { at, bypass: deaf, wet: 0.35, rolloff: BOMB_HEAR.rolloff });
    // 귀 울림은 세열보다 길게 (3.6초): 같은 3.0초로 두니 더 크고 긴 폭발과 떨어지는 잔해가 2 ~ 8kHz 를 덮어 들리는 울림이 2.4초였다
    // (세열 3.1초, harness/bombsound.mjs, 2026-11-17)
    if (played && deaf) ringing(3600, 0.06, 3.6);
    return played;
  },
  // 탄이 벽, 바닥, 상자, 문에 맞음: 재질마다 다른 녹음 (dist: 귀에서 맞은 곳까지 m, 멀수록 작게).
  // 하네스가 이름으로 셀 수 있게 재질마다 따로 부른다 (impactStone, impactWood, impactMetal)
  // at 이 있으면 그 자리에서 난 소리 (거리만큼 늦고 작고 고음이 준다, 방향은 HRTF). 크기는 거리 대신 그 자리의 감쇠가 정한다
  impact(material = "stone", dist = 5, at = null) {
    const name = { stone: "impactStone", wood: "impactWood", metal: "impactMetal", dirt: "impactDirt", tile: "impactTile" }[material] ?? "impactStone";
    // 재질마다 함수를 늘 부른다 (하네스가 이름으로 센다, 소리가 막혀 있어도)
    if (at && ctx) sounds[name](AIR.ref, at);
    else sounds[name](dist);
  },
  impactStone(dist = 5, at = null) {
    if (!ctx) return;
    play("impact_stone", Math.min(0.5, 1.4 / (1 + dist * 0.35)), 0.06, at ? { at, wet: 0.25 } : {});
  },
  impactWood(dist = 5, at = null) {
    if (!ctx) return;
    play("impact_wood", Math.min(0.5, 1.4 / (1 + dist * 0.35)), 0.06, at ? { at, wet: 0.25 } : {});
  },
  impactMetal(dist = 5, at = null) {
    if (!ctx) return;
    play("impact_metal", Math.min(0.5, 1.4 / (1 + dist * 0.35)), 0.06, at ? { at, wet: 0.25 } : {});
  },
  // 새 바닥 재질 (기획서 2-2-6): 다진 흙은 둔한 '툭' 과 흙먼지, 닳은 타일은 날카로운 '딱' 과 깨진 조각
  impactDirt(dist = 5, at = null) {
    if (!ctx) return;
    play("impact_dirt", Math.min(0.5, 1.4 / (1 + dist * 0.35)), 0.06, at ? { at, wet: 0.25 } : {});
  },
  impactTile(dist = 5, at = null) {
    if (!ctx) return;
    play("impact_tile", Math.min(0.5, 1.4 / (1 + dist * 0.35)), 0.06, at ? { at, wet: 0.25 } : {});
  },
  // 탄피가 바닥이나 벽에 부딪침: 권총이 가장 높고 저격총이 가장 낮다. 세게 부딪칠수록 크게
  shell(kind = "rifle", speed = 1) {
    if (!ctx) return;
    // 총소리보다 훨씬 작게 (2-16 판은 다음 권총 소리의 무게중심을 끌고 갔다)
    play("shell", Math.min(0.08, 0.015 + speed * 0.015), 0.08, { speed: SHELL_SPEED[kind] ?? 1 });
  },
  // 남이 쏜 총소리 (weapon: 그 사람의 총, 되쏘는 군인은 소총). origin: 쏜 자리.
  // 멀면 같은 총을 멀리에서 녹음한 소리로 건너간다 (FAR, farMix). 돌려주는 것: 먼 소리의 몫 (하네스가 본다)
  enemyShot(origin = null, weapon = "rifle") {
    if (!ctx) return 0;
    const d = origin ? Math.hypot(origin[0] - listener[0], origin[1] - listener[1], origin[2] - listener[2]) : 0;
    const k = clips[`shotfar_${weapon}`] ? farMix(d) : 0;
    const g = SHOT_GAIN[weapon] ?? 0.42;
    const opts = origin ? { at: origin, wet: 0.3 } : {};
    if (k < 1) play(`shot_${weapon}`, g * Math.sqrt(1 - k), 0.05, opts);
    if (k > 0) play(`shotfar_${weapon}`, g * Math.sqrt(k), 0.05, opts);
    return +k.toFixed(3);
  },
  // 내가 맞음: 탄이 몸에 박히는 둔한 소리. 머리면 헬멧에 맞는 소리를 더한다
  hurt(head) {
    if (!ctx) return;
    play("hit_body", 0.35, 0.05);
    if (head) play("hit_head", 0.3, 0.04);
  },
  // 내가 쓰러짐: 몸과 장비가 바닥에 떨어진다
  down() {
    if (!ctx) return;
    play("fall_body", 0.4, 0.03, { after: FALL_AFTER });
  },
  // 발소리: 밟은 바닥 재질마다 다른 녹음 (기획서 2-2-6, 재질은 sim 이 평면도의 floors 구역에서 고른다).
  // 다진 흙은 자갈과 흙, 닳은 타일과 돌은 마른 '탁', 철판은 쇠, 나무는 판자. 발마다 높이가 조금 다르다
  // at: 다른 사람의 발소리면 그 자리 (방향과 거리로 들린다, 기획서 3-6). 없으면 내 발소리
  footstep(material = "dirt", at = null) {
    const name = clips[`footstep_${material}`] ? `footstep_${material}` : "footstep_dirt";
    if (!ctx) return name;
    const g = (name === "footstep_metal" ? STEP_GAIN.metal : STEP_GAIN.other) * (1 + (Math.random() * 2 - 1) * STEP_JITTER.gain);
    // 발소리는 꼬리로 조금만 보낸다 (걸음마다 방 울림이 붙으면 그것이 '울려 퍼짐' 으로 들린다)
    play(name, g, STEP_JITTER.rate, at ? { wet: 0.25, at } : { wet: 0.25 });
    return name; // 고른 파일 이름 (하네스가 재질마다 다른 파일인지 본다)
  },
  // 무기 꺼내기: 무기마다 파일
  draw(weaponId) {
    if (!ctx) return;
    play(`draw_${weaponId}`, HAND_GAIN);
  },
  // 조준경 켜고 끄기: 작은 '딸깍'
  scope(on) {
    if (!ctx) return;
    play(on ? "scope_on" : "scope_off", HAND_GAIN * 1.2);
  },
  dry(weaponId) {
    if (!ctx) return;
    play(`dry_${weaponId}`, HAND_GAIN);
  },
  // 폭탄 (기획서 4-2, view/bomb.js): 똑딱임과 숫자판 버튼은 그 자리의 짧은 삑, 해체 중은 빈 방아쇠 녹음을 낮춰 딸깍. at: 그 자리
  bombBeep(at) {
    if (!ctx) return;
    play("bomb_beep", BOMB_GAIN.beep, 0, { at });
  },
  bombKey(at) {
    if (!ctx) return;
    play("bomb_key", BOMB_GAIN.key, 0, { at });
  },
  bombDefuse(at) {
    if (!ctx) return;
    play("dry_pistol", BOMB_GAIN.defuse, 0.05, { at, speed: 1.3 });
  },
  // 손 동작 소리: 손 동작이 그 진행도에 닿는 틱에 낸다 (view/viewmodel.js, 진행도는 blender/arms_actions.py)
  magOut(weaponId) {
    if (!ctx) return;
    play(`magout_${weaponId}`, HAND_GAIN);
  },
  magIn(weaponId) {
    if (!ctx) return;
    play(`magin_${weaponId}`, HAND_GAIN);
  },
  // 노리쇠(장전 손잡이, 슬라이드)를 당겼다 놓기
  bolt(weaponId) {
    if (!ctx) return;
    play(`bolt_${weaponId}`, HAND_GAIN);
  },
  // 손으로 돌리는 노리쇠 열기와 닫기 (저격총)
  boltOpen(weaponId = "sniper") {
    if (!ctx) return;
    play(`boltopen_${weaponId}`, HAND_GAIN);
  },
  boltClose(weaponId = "sniper") {
    if (!ctx) return;
    play(`boltclose_${weaponId}`, HAND_GAIN);
  },
  // 안전핀 뽑기: 쇠고리가 '찰칵'
  pin() {
    if (!ctx) return;
    play("grenade_pin", HAND_GAIN * 1.5);
  },
  // 군인(머리 말고)을 맞혔다: 탄이 몸에 박히는 둔한 소리를 맞은 자리에서. 쓰러뜨렸으면 몸과 장비가 바닥에 떨어지는 소리.
  // 그 시절 총싸움에는 맞혔다는 전자음이 없다 (2026-10-12 까지는 삼각파 '틱' 이었다). at: 맞은 군인의 자리
  hit(killed, at = null) {
    if (!ctx) return;
    play("hit_body", 0.5, 0.05, at ? { at, wet: 0.2 } : {});
    if (killed) play("fall_body", 0.45, 0.03, at ? { at, wet: 0.3, after: FALL_AFTER } : { after: FALL_AFTER });
  },
  // 머리를 맞혔다: 헬멧에 맞는 짧은 소리 하나를 더한다
  headshot(killed, at = null) {
    if (!ctx) return;
    play("hit_body", 0.35, 0.05, at ? { at, wet: 0.2 } : {});
    play("hit_head", 0.5, 0.04, at ? { at, wet: 0.2 } : {});
    if (killed) play("fall_body", 0.45, 0.03, at ? { at, wet: 0.3, after: FALL_AFTER } : { after: FALL_AFTER });
  },
};
