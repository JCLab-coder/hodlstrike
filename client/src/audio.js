// 소리. 총소리와 손 소리(꺼내기, 빈 방아쇠, 장전, 칼)는 파일(assets/sounds, tools/sounds.py 가 CC0 실총 녹음과 합성으로
// 만든다)을 불러올 때 미리 풀어 두었다가 튼다. 나머지(맞은 소리, 탄피, 수류탄, 발소리 등)는 Web Audio 로 그 자리에서 만든다.
// 브라우저는 사용자가 누르기 전에는 소리를 막으므로, 처음 클릭할 때 unlock() 을 부른다.
// 목표와 까닭은 docs/기획서.md '2-1 더함. 총과 손의 소리', 재는 검사는 harness/soundtap.mjs.

let ctx = null;
let master = null;
let noise = null;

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

// 파일 소리 하나를 튼다. 변주가 여럿이면 바로 앞과 다른 것을 고르고, 빠르기(높이)를 rate 만큼 흔든다
const lastPick = {};
function play(name, gain, rate = 0) {
  const set = clips[name];
  if (!ctx || !set) return false;
  let k = Math.floor(Math.random() * set.length);
  if (set.length > 1 && k === lastPick[name]) k = (k + 1) % set.length;
  lastPick[name] = k;
  const src = ctx.createBufferSource();
  src.buffer = set[k];
  src.playbackRate.value = 1 + (Math.random() * 2 - 1) * rate;
  const g = ctx.createGain();
  g.gain.value = gain * (1 + (Math.random() * 2 - 1) * 0.06);
  src.connect(g).connect(master);
  src.start();
  return true;
}

// 무기마다 크기 (파일의 최고점은 모두 -1dBFS). 저격총이 가장 크고, 소총과 연사가 겹쳐도 찢어지지 않게 둔다
const SHOT_GAIN = { rifle: 0.42, pistol: 0.36, sniper: 0.85 };
const HAND_GAIN = 0.18; // 손 소리는 총소리보다 10dB 쯤 작게

export function unlock() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);
    // 1초짜리 흰 잡음. 모든 소리가 이걸 잘라 쓴다.
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === "suspended") ctx.resume();
}

// 잡음 한 토막: 필터를 거쳐 attack 동안 커졌다가 decay 동안 줄어든다
function burst({ at = 0, type = "bandpass", freq, q = 1, gain, attack = 0.002, decay, sweepTo }) {
  const t = ctx.currentTime + at;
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
  src.connect(filter).connect(g).connect(master);
  src.start(t, Math.random() * 0.5);
  src.stop(t + attack + decay + 0.05);
}

// 낮게 떨어지는 사인파: 총소리의 '쿵'
function thump({ at = 0, from, to, gain, decay }) {
  const t = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + decay);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + decay + 0.05);
}

// 사인파나 삼각파 한 음: 바로 울리고 decay 동안 줄어든다
function tone({ at = 0, type = "sine", freq, gain, decay }) {
  const t = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(g).connect(master);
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
  // 수류탄 던지기: 팔을 휘두르는 '휙'과 안전핀 빠지는 '팅'
  throw() {
    if (!ctx) return;
    click(0, 3400, 0.3);
    burst({ at: 0.05, type: "bandpass", freq: 600, sweepTo: 1800, q: 1.2, gain: 0.2, attack: 0.05, decay: 0.15 });
  },
  // 수류탄이 벽이나 바닥에 부딪침: 세게 부딪칠수록 크게
  bounce(speed) {
    if (!ctx) return;
    const gain = Math.min(0.6, 0.06 + speed * 0.04);
    click(0, 1900 + Math.random() * 600, gain);
  },
  // 수류탄이 터짐. 폭발: 낮고 긴 '쾅', 섬광: 날카롭게 찢는 '빵'과 높은 울림, 연막: 길게 새는 '쉬익'
  burst(type) {
    if (!ctx) return;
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
  impact(material = "stone", dist = 5) {
    const name = { stone: "impactStone", wood: "impactWood", metal: "impactMetal" }[material] ?? "impactStone";
    sounds[name](dist);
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
    const gain = Math.min(0.16, 0.03 + speed * 0.03);
    const f = base * (0.92 + Math.random() * 0.16);
    click(0, f, gain);
    tone({ at: 0.003, type: "triangle", freq: f * 1.48, gain: gain * 0.35, decay: 0.07 });
  },
  // 되쏘는 과녁의 총소리: 소총보다 멀고 둔하게
  enemyShot() {
    if (!ctx) return;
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
  // 안전핀 뽑기: 가는 쇳소리 '칭'
  pin() {
    if (!ctx) return;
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
