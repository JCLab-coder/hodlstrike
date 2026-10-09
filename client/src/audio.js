// 소리는 받지 않고 Web Audio 로 그 자리에서 만든다. 잡음과 낮은 사인파를 거르고 줄여 총소리, 철컥 소리를 낸다.
// 브라우저는 사용자가 누르기 전에는 소리를 막으므로, 처음 클릭할 때 unlock() 을 부른다.

let ctx = null;
let master = null;
let noise = null;

export function unlock() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = 0.5;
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

export const sounds = {
  shot() {
    if (!ctx) return;
    burst({ type: "highpass", freq: 2500, gain: 0.6, attack: 0.001, decay: 0.03 }); // 날카로운 '탁'
    burst({ type: "lowpass", freq: 3000, sweepTo: 300, gain: 0.9, attack: 0.002, decay: 0.18 }); // 몸통
    thump({ from: 140, to: 45, gain: 0.8, decay: 0.12 }); // 낮은 울림
    burst({ at: 0.04, type: "bandpass", freq: 700, q: 0.7, gain: 0.12, attack: 0.02, decay: 0.35 }); // 골목에 울리는 꼬리
  },
  dry() {
    if (!ctx) return;
    click(0, 3200, 0.4);
  },
  // 재장전: 탄창 빼기 → (seconds 의 절반쯤) 탄창 끼우기
  reloadStart(seconds) {
    if (!ctx) return;
    click(0, 1800);
    burst({ at: 0.02, type: "bandpass", freq: 2500, sweepTo: 1200, q: 3, gain: 0.15, attack: 0.01, decay: 0.12 });
    click(seconds * 0.55, 1400, 0.6);
    click(seconds * 0.55 + 0.05, 2200, 0.5);
  },
  // 재장전 끝: 노리쇠를 당겼다 놓는 소리
  reloadEnd() {
    if (!ctx) return;
    burst({ type: "bandpass", freq: 1600, sweepTo: 3000, q: 4, gain: 0.25, attack: 0.01, decay: 0.08 });
    click(0.1, 2600, 0.6);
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
