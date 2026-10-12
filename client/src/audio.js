// 소리. 총소리와 손 소리(꺼내기, 빈 방아쇠, 장전, 칼)는 파일(assets/sounds, tools/sounds.py 가 CC0 실총 녹음과 합성으로
// 만든다)을 불러올 때 미리 풀어 두었다가 튼다. 나머지(맞은 소리, 탄피, 수류탄, 발소리 등)는 Web Audio 로 그 자리에서 만든다.
// 브라우저는 사용자가 누르기 전에는 소리를 막으므로, 처음 클릭할 때 unlock() 을 부른다.
// 목표와 까닭은 docs/기획서.md '2-1 더함. 총과 손의 소리', 재는 검사는 harness/soundtap.mjs.

let ctx = null;
let noise = null;
// 소리 길: 소리 → world → muffle(먹먹함, 낮은 소리만 통과) → out → limit(부드러운 한계) → 스피커.
// 공간 꼬리: 소리 → send → 공간마다 convolver(코드로 만든 응답) → 공간 몫 → muffle.
// 먹먹하게 만든 폭발이나 섬광 자체와 귀 울림은 muffle 을 거치지 않고 out 으로 간다 ('다른 소리' 만 먹먹하다).
let world = null;
let muffle = null;
let out = null;
let send = null;
const rooms = {}; // 공간 이름 → 몫 gain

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
}

// ------------------------------------------------------------ 공간, 거리, 방향

// 공간마다 꼬리: 처음 늦음(pre), 이른 되울림(벽 사이를 오가는 소리, 초와 크기), 줄어드는 빠르기(tau, 1/e 초), 길이, 고음을 거르는 곳.
// 녹음한 빈 방아쇠의 꼬리가 기획서 목표(골목 0.6, 트임 1.2, 지붕 아래 0.4초)에 맞게 harness/soundworld.mjs 로 재서 정했다
export const ROOMS = {
  alley: { pre: 0.006, early: [[0.012, 0.7], [0.024, 0.5], [0.036, 0.35], [0.048, 0.25]], tau: 0.225, seconds: 1.4, lowpass: 7000, wet: 0.8 },
  open: { pre: 0.03, early: [[0.06, 0.35], [0.11, 0.25], [0.17, 0.2]], tau: 0.5, seconds: 3.0, lowpass: 5000, wet: 0.7 },
  roof: { pre: 0.003, early: [[0.007, 0.6], [0.014, 0.4]], tau: 0.145, seconds: 0.9, lowpass: 2500, wet: 0.8 },
};

// 공간 응답: 두 귀에 따로 만든 잡음을 tau 로 줄이고 이른 되울림을 더한 뒤, 귀마다 에너지 합을 1 로 맞춘다
// (크기는 wet 이 정한다. 맞추지 않았더니 응답이 입력보다 30dB 쯤 커서 꼬리가 곧게 오는 소리와 방향을 덮었다, 2026-10-12).
// 난수는 씨앗을 정해 늘 같다
function makeRoom(r) {
  const n = Math.round(r.seconds * ctx.sampleRate);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  // 32비트 곱셈으로 도는 난수 (mulberry32). 처음에 쓴 큰 곱셈은 JS 의 정밀도를 넘어 짧은 주기로 되풀이되어, 응답이
  // 주기를 가진 잡음이 되고 공간마다 꼬리 크기가 들쭉날쭉했다 (2026-10-12)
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
      d[i] = t < r.pre ? 0 : lp * Math.exp(-(t - r.pre) / r.tau) * 0.5;
    }
    for (const [t, g] of r.early) {
      const k = Math.round((t + (c ? 0.0013 : 0)) * ctx.sampleRate);
      if (k < n) d[k] += g * (c ? 0.9 : 1);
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

// 공간 몫 (view/acoustics.js 의 stepMixer, 합 1)
export function setSpace(mix) {
  if (!ctx) return;
  for (const [name, g] of Object.entries(rooms)) g.gain.value = mix[name] ?? 0;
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
export const AIR = { top: 16000, meters: 5, ref: 3, rolloff: 1.2, floor: 1000 };
const SPEED = 340; // 소리는 1초에 340m
const HRTF_MS = 6; // 크롬의 HRTF 패너가 더하는 처리 지연 (2026-10-12 OfflineAudioContext 로 잼). 거리 늦음에서 미리 뺀다

// 소리 하나의 입구. at 이 있으면 그 자리에서 난 소리: 거리 / 340 초 늦게, 고음을 거르고, HRTF 로 두 귀에 놓는다.
// 돌려주는 것: { node: 소리를 이을 곳, delay: 늦출 초 }
function entry({ at = null, wet = 0.6, dry = true, bypass = false } = {}) {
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
    p.rolloffFactor = AIR.rolloff;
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

// 파일 소리 하나를 튼다. 변주가 여럿이면 바로 앞과 다른 것을 고르고, 빠르기(높이)를 rate 만큼 흔든다.
// opts: at(난 자리), wet(공간 꼬리로 보내는 몫), bypass(먹먹함을 거치지 않음)
const lastPick = {};
function play(name, gain, rate = 0, opts = {}) {
  const set = clips[name];
  if (!ctx || !set) return false;
  let k = Math.floor(Math.random() * set.length);
  if (set.length > 1 && k === lastPick[name]) k = (k + 1) % set.length;
  lastPick[name] = k;
  const src = ctx.createBufferSource();
  src.buffer = set[k];
  src.playbackRate.value = 1 + (Math.random() * 2 - 1) * rate;
  const { node, delay } = entry(opts);
  node.gain.value = gain * (1 + (Math.random() * 2 - 1) * 0.06);
  src.connect(node);
  src.start(ctx.currentTime + delay);
  return true;
}

// 무기마다 크기 (파일의 최고점은 모두 -1dBFS). 저격총이 가장 크고, 소총과 연사가 겹쳐도 찢어지지 않게 둔다
// 총소리 한 발의 10ms 크기는 같은 무기 손 소리보다 6dB 넘게 크다 (기획서 '총과 손의 소리', 2-16 판 권총은 손 소리와 같았다)
const SHOT_GAIN = { rifle: 0.42, pistol: 0.7, sniper: 0.85 };
const HAND_GAIN = 0.09; // 손 소리는 총소리보다 12dB 쯤 작게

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

export function unlock() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    const limit = ctx.createWaveShaper();
    limit.curve = limiterCurve();
    limit.oversample = "4x";
    limit.connect(ctx.destination);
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
    for (const [name, r] of Object.entries(ROOMS)) {
      const conv = ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = makeRoom(r);
      const g = ctx.createGain();
      g.gain.value = name === "open" ? 1 : 0;
      const w = ctx.createGain();
      w.gain.value = r.wet;
      send.connect(conv).connect(w).connect(g).connect(muffle);
      rooms[name] = g;
    }
    // 1초짜리 흰 잡음. 그 자리에서 만드는 소리가 이걸 잘라 쓴다.
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === "suspended") ctx.resume();
}

// 그 자리에서 만드는 소리가 이어질 곳과 늦출 초 (spatial 로 잠깐 바꾼다)
let dest = null;
let lag = 0;
function spatial(opts, fn) {
  const e = entry(opts);
  const [d0, l0] = [dest, lag];
  [dest, lag] = [e.node, e.delay];
  try {
    fn();
  } finally {
    [dest, lag] = [d0, l0];
  }
}
const into = () => dest ?? world;

// 귀 울림: 높은 사인 하나가 seconds 동안 줄어든다. 먹먹함을 거치지 않는다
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

// 잡음 한 토막: 필터를 거쳐 attack 동안 커졌다가 decay 동안 줄어든다
function burst({ at = 0, type = "bandpass", freq, q = 1, gain, attack = 0.002, decay, sweepTo }) {
  const t = ctx.currentTime + at + lag;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.playbackRate.value = 0.9 + Math.random() * 0.2;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.setValueAtTime(freq, t);
  if (sweepTo) filter.frequency.exponentialRampToValueAtTime(sweepTo, t + attack + decay);
  filter.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  src.connect(filter).connect(g).connect(into());
  src.start(t, Math.random() * 0.5);
  src.stop(t + attack + decay + 0.05);
}

// 낮게 떨어지는 사인파: 총소리의 '쿵'
function thump({ at = 0, from, to, gain, decay }) {
  const t = ctx.currentTime + at + lag;
  const osc = ctx.createOscillator();
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + decay);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(g).connect(into());
  osc.start(t);
  osc.stop(t + decay + 0.05);
}

// 사인파나 삼각파 한 음: 바로 울리고 decay 동안 줄어든다
function tone({ at = 0, type = "sine", freq, gain, decay }) {
  const t = ctx.currentTime + at + lag;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(g).connect(into());
  osc.start(t);
  osc.stop(t + decay + 0.05);
}

function click(at, freq, gain = 0.5) {
  burst({ at, type: "bandpass", freq, q: 8, gain, attack: 0.001, decay: 0.025 });
}

// 파일이 없을 때(불러오기 전)의 총소리. 같은 만들기 방식에 크기, 높이, 길이만 다르다
const SHOT_VOICE = {
  rifle: { crack: 2500, body: 3000, decay: 0.18, thump: 140, tail: 0.35, gain: 1 },
  pistol: { crack: 3400, body: 4200, decay: 0.1, thump: 190, tail: 0.22, gain: 0.75 },
  sniper: { crack: 1800, body: 2200, decay: 0.32, thump: 95, tail: 0.7, gain: 1.15 },
};

export const sounds = {
  shot(weaponId = "rifle") {
    if (!ctx) return;
    if (play(`shot_${weaponId}`, SHOT_GAIN[weaponId] ?? 0.4, 0.035)) return;
    const v = SHOT_VOICE[weaponId] ?? SHOT_VOICE.rifle;
    burst({ type: "highpass", freq: v.crack, gain: 0.6 * v.gain, attack: 0.001, decay: 0.03 }); // 날카로운 '탁'
    burst({ type: "lowpass", freq: v.body, sweepTo: 300, gain: 0.9 * v.gain, attack: 0.002, decay: v.decay }); // 몸통
    thump({ from: v.thump, to: v.thump / 3, gain: 0.8 * v.gain, decay: v.decay * 0.7 }); // 낮은 울림
    burst({ at: 0.04, type: "bandpass", freq: 700, q: 0.7, gain: 0.12 * v.gain, attack: 0.02, decay: v.tail }); // 골목에 울리는 꼬리
  },
  // 칼 휘두르기: 바람 가르는 '휙'. 무엇엔가 닿았으면(hitKind) 둔탁한 소리를 더한다.
  swing(hitKind) {
    if (!ctx) return;
    if (!play("swing_knife", HAND_GAIN * 1.2, 0.05)) burst({ type: "bandpass", freq: 900, sweepTo: 3500, q: 1.5, gain: 0.25, attack: 0.04, decay: 0.12 });
    if (hitKind === "world") click(0.05, 2400, 0.5);
    if (hitKind === "target") thump({ at: 0.05, from: 220, to: 90, gain: 0.5, decay: 0.08 });
  },
  // 칼 찌르기: 휘두르기보다 낮고 짧게 '훅' 내지르는 소리. 닿으면 더 무겁게
  stab(hitKind) {
    if (!ctx) return;
    if (!play("stab_knife", HAND_GAIN * 1.3, 0.05)) burst({ at: 0.08, type: "bandpass", freq: 500, sweepTo: 1600, q: 1.2, gain: 0.3, attack: 0.03, decay: 0.1 });
    if (hitKind === "world") click(0.14, 1800, 0.6);
    if (hitKind === "target") thump({ at: 0.14, from: 160, to: 60, gain: 0.7, decay: 0.12 });
  },
  // 수류탄 던지기: 팔을 휘두르는 낮은 '휙' (파일, 2-17)
  throw() {
    if (!ctx) return;
    if (play("grenade_throw", HAND_GAIN * 2, 0.04)) return;
    click(0, 3400, 0.3);
    burst({ at: 0.05, type: "bandpass", freq: 600, sweepTo: 1800, q: 1.2, gain: 0.2, attack: 0.05, decay: 0.15 });
  },
  // 수류탄이 벽이나 바닥에 부딪침: 둔한 '텅', 세게 부딪칠수록 크게. at: 부딪친 자리
  bounce(speed, at = null) {
    if (!ctx) return;
    const gain = Math.min(0.5, 0.05 + speed * 0.035);
    if (play("grenade_bounce", gain, 0.06, { at })) return;
    click(0, 1900 + Math.random() * 600, gain);
  },
  // 수류탄이 터짐 (파일, 2-17). 폭발: 30~60Hz 의 긴 충격, 파편, 2초 넘는 꼬리. 섬광: 찢는 앞소리. 연막: 깡통 '퉁' 뒤 쉬익.
  // at: 터진 자리. deaf: 이 폭발이나 섬광으로 귀가 먹먹해졌다 (자기 소리는 먹먹함을 거치지 않고, 귀가 운다)
  burst(type, at = null, deaf = false) {
    if (!ctx) return;
    // 연막은 쉬익이 같은 자리 권총 한 발보다 24dB 안으로 들리게 (2026-10-12, 0.4 에서는 쉬익이 -25dB 쯤으로 거의 안 들렸다)
    const gain = { frag: 0.95, flash: 0.75, smoke: 1.1 }[type] ?? 0.5;
    if (play(`grenade_${type}`, gain, 0.03, { at, bypass: deaf, wet: 0.5 })) {
      if (deaf) ringing(type === "flash" ? 4200 : 3600, 0.06, type === "flash" ? 2.8 : 3.0);
      return;
    }
    if (type === "frag") {
      thump({ from: 110, to: 30, gain: 1.2, decay: 0.6 });
      burst({ type: "lowpass", freq: 2400, sweepTo: 150, gain: 1.0, attack: 0.003, decay: 0.7 });
      burst({ at: 0.06, type: "bandpass", freq: 500, q: 0.6, gain: 0.25, attack: 0.03, decay: 1.0 });
    } else if (type === "flash") {
      burst({ type: "highpass", freq: 3000, gain: 1.0, attack: 0.001, decay: 0.12 });
      thump({ from: 220, to: 80, gain: 0.6, decay: 0.15 });
      tone({ at: 0.05, freq: 3800, gain: 0.08, decay: 1.6 });
    } else {
      click(0, 1500, 0.3);
      burst({ at: 0.05, type: "bandpass", freq: 3500, q: 0.8, gain: 0.18, attack: 0.3, decay: 2.5 });
    }
  },
  // 탄이 벽, 바닥, 상자, 문에 맞음: 재질마다 다른 소리 (dist: 귀에서 맞은 곳까지 m, 멀수록 작게).
  // 돌과 회벽은 마른 '탁'과 부스러지는 소리, 나무는 속이 빈 낮은 '톡', 쇠는 높게 울리는 '깡'.
  // 하네스가 이름으로 셀 수 있게 재질마다 따로 부른다 (impactStone, impactWood, impactMetal)
  // at 이 있으면 그 자리에서 난 소리 (거리만큼 늦고 작고 고음이 준다, 방향은 HRTF). 크기는 거리 대신 그 자리의 감쇠가 정한다
  impact(material = "stone", dist = 5, at = null) {
    const name = { stone: "impactStone", wood: "impactWood", metal: "impactMetal" }[material] ?? "impactStone";
    // 재질마다 함수를 늘 부른다 (하네스가 이름으로 센다, 소리가 막혀 있어도)
    if (at && ctx) spatial({ at, wet: 0.25 }, () => sounds[name](AIR.ref));
    else sounds[name](dist);
  },
  impactStone(dist = 5) {
    if (!ctx) return;
    const g = Math.min(0.5, 1.4 / (1 + dist * 0.35));
    burst({ type: "bandpass", freq: 2600, q: 0.9, gain: g, attack: 0.001, decay: 0.05 });
    burst({ at: 0.01, type: "highpass", freq: 4000, gain: g * 0.35, attack: 0.004, decay: 0.12 }); // 부스러지는 '사르르'
    thump({ from: 260, to: 120, gain: g * 0.4, decay: 0.05 });
  },
  impactWood(dist = 5) {
    if (!ctx) return;
    const g = Math.min(0.5, 1.4 / (1 + dist * 0.35));
    burst({ type: "bandpass", freq: 900, q: 1.6, gain: g * 0.9, attack: 0.001, decay: 0.07 });
    thump({ from: 330, to: 170, gain: g * 0.7, decay: 0.09 });
  },
  impactMetal(dist = 5) {
    if (!ctx) return;
    const g = Math.min(0.5, 1.4 / (1 + dist * 0.35));
    click(0, 3200, g * 0.8);
    tone({ at: 0.002, type: "triangle", freq: 2350 * (0.97 + Math.random() * 0.06), gain: g * 0.35, decay: 0.35 });
    tone({ at: 0.002, type: "sine", freq: 3710, gain: g * 0.18, decay: 0.25 });
  },
  // 탄피가 바닥이나 벽에 부딪침: 작고 높은 쇳소리 '팅'. 권총이 가장 높고 저격총이 가장 낮다. 세게 부딪칠수록 크게
  shell(kind = "rifle", speed = 1) {
    if (!ctx) return;
    const base = { pistol: 5600, rifle: 4600, sniper: 3500 }[kind] ?? 4600;
    const gain = Math.min(0.08, 0.015 + speed * 0.015); // 총소리보다 훨씬 작게 (2-16 판은 다음 권총 소리의 무게중심을 끌고 갔다)
    const f = base * (0.92 + Math.random() * 0.16);
    click(0, f, gain);
    tone({ at: 0.003, type: "triangle", freq: f * 1.48, gain: gain * 0.35, decay: 0.07 });
  },
  // 되쏘는 과녁의 총소리: 소총보다 멀고 둔하게
  // 남이 쏜 총소리 (weapon: 그 사람의 총, 되쏘는 군인은 소총). origin: 쏜 자리
  enemyShot(origin = null, weapon = "rifle") {
    if (!ctx) return;
    if (origin && play(`shot_${weapon}`, SHOT_GAIN[weapon] ?? 0.42, 0.05, { at: origin, wet: 0.3 })) return;
    burst({ type: "lowpass", freq: 1600, sweepTo: 250, gain: 0.55, attack: 0.002, decay: 0.2 });
    thump({ from: 110, to: 40, gain: 0.5, decay: 0.12 });
  },
  // 내가 맞음: 둔한 '퍽'. 머리면 높은 울림을 더한다.
  hurt(head) {
    if (!ctx) return;
    thump({ from: 160, to: 60, gain: 0.7, decay: 0.12 });
    burst({ type: "lowpass", freq: 900, gain: 0.35, attack: 0.002, decay: 0.08 });
    if (head) tone({ at: 0.02, freq: 2400, gain: 0.08, decay: 0.5 });
  },
  // 쓰러짐: 길게 떨어지는 낮은 소리
  down() {
    if (!ctx) return;
    thump({ from: 220, to: 35, gain: 0.6, decay: 0.9 });
  },
  // 발소리: 짧고 낮은 잡음 '툭' (발마다 높이가 조금 다르다)
  footstep() {
    if (!ctx) return;
    burst({ type: "lowpass", freq: 500 + Math.random() * 250, gain: 0.35, attack: 0.003, decay: 0.07 });
    click(0.01, 900 + Math.random() * 300, 0.12);
  },
  // 무기 꺼내기: 무기마다 파일 (수류탄은 아직 짧은 쇳소리 둘, 2-17)
  draw(weaponId) {
    if (!ctx) return;
    if (play(`draw_${weaponId}`, HAND_GAIN)) return;
    click(0, 1500, 0.35);
    click(0.08, 2600, 0.3);
  },
  // 조준경 켜고 끄기: 작은 '찰칵'
  scope(on) {
    if (!ctx) return;
    click(0, on ? 3000 : 2200, 0.25);
  },
  dry(weaponId) {
    if (!ctx) return;
    if (play(`dry_${weaponId}`, HAND_GAIN)) return;
    click(0, 3200, 0.4);
  },
  // 손 동작 소리: 손 동작이 그 진행도에 닿는 틱에 낸다 (view/viewmodel.js, 진행도는 blender/arms_actions.py)
  // 탄창 빼기: 걸쇠 '딸깍'과 미끄러지는 소리
  magOut(weaponId) {
    if (!ctx) return;
    if (play(`magout_${weaponId}`, HAND_GAIN)) return;
    click(0, 1800);
    burst({ at: 0.02, type: "bandpass", freq: 2500, sweepTo: 1200, q: 3, gain: 0.15, attack: 0.01, decay: 0.12 });
  },
  // 탄창 끼우기: 두 번의 '철컥'
  magIn(weaponId) {
    if (!ctx) return;
    if (play(`magin_${weaponId}`, HAND_GAIN)) return;
    click(0, 1400, 0.6);
    click(0.05, 2200, 0.5);
  },
  // 노리쇠(장전 손잡이, 슬라이드)를 당겼다 놓기
  bolt(weaponId) {
    if (!ctx) return;
    if (play(`bolt_${weaponId}`, HAND_GAIN)) return;
    burst({ type: "bandpass", freq: 1600, sweepTo: 3000, q: 4, gain: 0.25, attack: 0.01, decay: 0.08 });
    click(0.1, 2600, 0.6);
  },
  // 손으로 돌리는 노리쇠 열기와 닫기 (저격총)
  boltOpen(weaponId = "sniper") {
    if (!ctx) return;
    if (play(`boltopen_${weaponId}`, HAND_GAIN)) return;
    click(0, 1300, 0.5);
    burst({ at: 0.03, type: "bandpass", freq: 1400, sweepTo: 2600, q: 4, gain: 0.2, attack: 0.01, decay: 0.07 });
  },
  boltClose(weaponId = "sniper") {
    if (!ctx) return;
    if (play(`boltclose_${weaponId}`, HAND_GAIN)) return;
    burst({ type: "bandpass", freq: 2600, sweepTo: 1500, q: 4, gain: 0.2, attack: 0.01, decay: 0.06 });
    click(0.06, 2100, 0.6);
  },
  // 안전핀 뽑기: 가는 쇠고리가 오래 우는 '칭' (파일, 2-17)
  pin() {
    if (!ctx) return;
    if (play("grenade_pin", HAND_GAIN * 1.5)) return;
    tone({ freq: 3400, gain: 0.06, decay: 0.12 });
    click(0, 4200, 0.3);
  },
  // 과녁(머리 말고)을 맞혔을 때 짧은 '틱'
  hit(killed) {
    if (!ctx) return;
    tone({ type: "triangle", freq: killed ? 660 : 1200, gain: 0.15, decay: killed ? 0.25 : 0.06 });
  },
  // 머리를 맞혔을 때: 쇠를 친 듯 높게 울리는 '팅'. 쓰러뜨렸으면 한 옥타브 아래 음이 뒤따른다.
  headshot(killed) {
    if (!ctx) return;
    tone({ freq: 1760, gain: 0.16, decay: 0.32 });
    tone({ freq: 2650, gain: 0.07, decay: 0.2 }); // 쇠 울림의 맞지 않는 배음
    burst({ type: "highpass", freq: 5000, gain: 0.2, attack: 0.001, decay: 0.02 }); // 맞는 순간의 '딱'
    if (killed) tone({ at: 0.07, type: "triangle", freq: 880, gain: 0.14, decay: 0.3 });
  },
};
