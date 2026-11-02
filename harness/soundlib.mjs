// 녹음한 소리를 재는 셈 (harness/soundtap.mjs 가 쓴다, docs/하네스.md 27장).
// 소리 하나: 길이, 최고 크기, 스펙트럼 무게중심, 200Hz 아래 저음 몫, 1/3 옥타브 대역 지문, 클리핑 수, 누른 뒤 늦음.
// 모두 모노 Float32 샘플(크기 1 이 0dBFS)과 표본율로 잰다. 숫자의 정의는 docs/기획서.md '2-1 더함. 총과 손의 소리' 에도 적었다.

export const BANDS = Array.from({ length: 26 }, (_, i) => 1000 * 2 ** ((i - 13) / 3)); // 1/3 옥타브 가운데 주파수 50Hz ~ 16kHz
export const LOW_HZ = 200;
export const TAIL_DB = 40; // 길이: 10ms 크기가 그 소리의 가장 큰 10ms 크기보다 이만큼 작아질 때까지
export const CLIP = 0.999; // 이 크기 넘는 샘플을 클리핑으로 센다
export const BAND_FLOOR = -40; // 대역 지문: 전체 힘보다 이만큼 작은 대역은 이 값으로 자른다 (거의 빈 대역의 잡음이 거리를 흔들지 않게)
export const LOW_FLOOR = 0.01; // 저음 몫 배율: 1% 아래는 1% 로 본다 (둘 다 거의 0 이면 같다)

const dB = (x) => 20 * Math.log10(Math.max(x, 1e-9));

// 반지름 2 FFT (제자리). re, im 길이는 2 의 거듭제곱
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    const wr = Math.cos(a);
    const wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const k = i + j + len / 2;
        const tr = re[k] * cr - im[k] * ci;
        const ti = re[k] * ci + im[k] * cr;
        re[k] = re[i + j] - tr;
        im[k] = im[i + j] - ti;
        re[i + j] += tr;
        im[i + j] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

// 한 토막의 힘 스펙트럼 합 (한 칸 2048, 한 걸음 512, Hann 창). [주파수, 힘] 배열
export function powerSpectrum(x, rate, N = 2048) {
  const hop = N / 4;
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const sum = new Float64Array(N / 2);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let s = 0; s === 0 || s + N <= x.length; s += hop) {
    for (let i = 0; i < N; i++) {
      re[i] = (x[s + i] ?? 0) * win[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < N / 2; k++) sum[k] += re[k] * re[k] + im[k] * im[k];
  }
  return { freq: (k) => (k * rate) / N, power: sum };
}

// 10ms 창의 RMS (5ms 걸음). [{t(초, 토막 처음부터), v}]
export function envelope(x, rate, winS = 0.01, hopS = 0.005) {
  const w = Math.round(winS * rate);
  const h = Math.round(hopS * rate);
  const out = [];
  for (let s = 0; s + w <= x.length; s += h) {
    let e = 0;
    for (let i = s; i < s + w; i++) e += x[i] * x[i];
    out.push({ t: s / rate, v: Math.sqrt(e / w) });
  }
  return out;
}

// 소리가 시작한 샘플: from 부터 크기가 문턱(그 토막 가장 큰 크기 × share, 적어도 -46dBFS)을 처음 넘는 곳. 없으면 null
export function onsetOf(x, rate, from = 0, to = x.length, share = 0.1) {
  let top = 0;
  for (let i = from; i < to; i++) top = Math.max(top, Math.abs(x[i]));
  const th = Math.max(0.005, top * share);
  if (top < 0.005) return null;
  for (let s = from; s < to; s++) if (Math.abs(x[s]) > th) return s;
  return null;
}

// 소리 하나를 잰다. x 는 소리가 시작한 곳(onset)부터의 토막. mode: "shot" 은 처음으로 문턱 아래로 떨어진 곳까지(이어진 꼬리),
// "span" 은 문턱 위인 마지막 곳까지(장전처럼 여러 소리가 이어진 것)
export function measure(x, rate, mode = "shot") {
  const env = envelope(x, rate);
  const top = Math.max(...env.map((e) => e.v), 1e-9);
  const th = top * 10 ** (-TAIL_DB / 20);
  const peakAt = env.findIndex((e) => e.v === top);
  let end = env.length - 1;
  if (mode === "shot") {
    // 30ms(여섯 걸음) 이어서 문턱 아래면 끝
    for (let i = peakAt; i < env.length; i++) {
      if (env.slice(i, i + 6).every((e) => e.v < th)) {
        end = i;
        break;
      }
    }
  } else {
    while (end > 0 && env[end].v < th) end--;
  }
  const length = env[end].t + 0.01;
  const n = Math.min(x.length, Math.round(length * rate));
  const body = x.subarray(0, n);
  let peak = 0;
  let clips = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > peak) peak = a;
    if (a > CLIP) clips++;
  }
  const { freq, power } = powerSpectrum(body, rate);
  let total = 0;
  let wsum = 0;
  let low = 0;
  const bands = new Float64Array(BANDS.length);
  for (let k = 1; k < power.length; k++) {
    const f = freq(k);
    const p = power[k];
    total += p;
    wsum += f * p;
    if (f < LOW_HZ) low += p;
    const b = BANDS.findIndex((c) => f >= c * 2 ** (-1 / 6) && f < c * 2 ** (1 / 6));
    if (b >= 0) bands[b] += p;
  }
  const bandTotal = bands.reduce((s, v) => s + v, 0) || 1e-30;
  return {
    length: +length.toFixed(3),
    peakDb: +dB(peak).toFixed(2),
    loudDb: +dB(top).toFixed(2), // 가장 큰 10ms RMS
    centroid: Math.round(wsum / (total || 1e-30)),
    lowShare: +(low / (total || 1e-30)).toFixed(4),
    bands: Array.from(bands, (v) => +Math.max(BAND_FLOOR, 10 * Math.log10(v / bandTotal + 1e-12)).toFixed(2)),
    clips,
  };
}

// 두 대역 지문의 거리 (dB, 대역마다 차이의 제곱평균제곱근)
export function bandDistance(a, b) {
  return Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length);
}

// 두 소리가 '다르다' 의 판정: 지문 거리가 기준 이상이고, 길이, 무게중심, 저음 몫 가운데 둘 이상이 1.25 배 넘게 다르다
export const RATIO = 1.25;
export function differ(a, b, minDist, over = RATIO) {
  const ratio = (p, q, floor = 1e-9) => Math.max(p, q, floor) / Math.max(Math.min(p, q), floor);
  const parts = { length: ratio(a.length, b.length), centroid: ratio(a.centroid, b.centroid), lowShare: ratio(a.lowShare, b.lowShare, LOW_FLOOR) };
  const many = Object.values(parts).filter((r) => r > over).length;
  const dist = bandDistance(a.bands, b.bands);
  return { dist: +dist.toFixed(2), parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, +v.toFixed(2)])), many, ok: dist >= minDist && many >= 2 };
}

// 두 파형의 비슷함: 처음 len 초를 ±2ms 어긋나게 해 보며 가장 큰 정규화 상관
export function similarity(a, b, rate, len = 0.1) {
  const n = Math.min(Math.round(len * rate), a.length, b.length);
  const lag = Math.round(0.002 * rate);
  let best = 0;
  for (let d = -lag; d <= lag; d++) {
    let s = 0;
    let ea = 0;
    let eb = 0;
    for (let i = Math.max(0, -d); i < n && i + d < b.length; i++) {
      s += a[i] * b[i + d];
      ea += a[i] * a[i];
      eb += b[i + d] * b[i + d];
    }
    best = Math.max(best, s / Math.sqrt(ea * eb || 1e-30));
  }
  return +best.toFixed(4);
}

// 모노 Float32 를 32비트 실수 WAV 로
export function wav(x, rate) {
  const b = Buffer.alloc(44 + x.length * 4);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + x.length * 4, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(3, 20); // IEEE float
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(32, 34);
  b.write("data", 36);
  b.writeUInt32LE(x.length * 4, 40);
  for (let i = 0; i < x.length; i++) b.writeFloatLE(x[i], 44 + i * 4);
  return b;
}

// ------------------------------------------------------------ 수류탄과 공간 소리 (harness/soundworld.mjs)

// 짧은 창(N 표본, 걸음 hop 초)마다 [lo, hi) Hz 대역의 힘을 dB 로. [{t, db}]
export function bandFrames(x, rate, lo, hi, hopS = 0.005, N = 1024) {
  const hop = Math.round(hopS * rate);
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const out = [];
  for (let s = 0; s + N <= x.length; s += hop) {
    for (let i = 0; i < N; i++) (re[i] = x[s + i] * win[i]), (im[i] = 0);
    fft(re, im);
    let p = 0;
    for (let k = Math.ceil((lo * N) / rate); k < Math.min(N / 2, (hi * N) / rate); k++) p += re[k] * re[k] + im[k] * im[k];
    out.push({ t: (s + N / 2) / rate, db: 10 * Math.log10(p + 1e-20) });
  }
  return out;
}

// 귀 울림: 50ms 창(4096 표본)마다 [lo, hi] 에서 가장 센 칸이 그 대역 가운데값보다 몇 dB 솟았는지와 그 주파수.
// 솟음이 문턱(dB) 넘고 주파수가 앞 창의 ±5% 안인 창이 이어진 가장 긴 시간(초)과 그 주파수
export function ringing(x, rate, lo = 2000, hi = 8000, threshold = 15) {
  const N = 4096;
  const hop = Math.round(0.05 * rate);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const frames = [];
  for (let s = 0; s + N <= x.length; s += hop) {
    for (let i = 0; i < N; i++) (re[i] = x[s + i] * win[i]), (im[i] = 0);
    fft(re, im);
    const k0 = Math.ceil((lo * N) / rate);
    const k1 = Math.floor((hi * N) / rate);
    const p = [];
    for (let k = k0; k <= k1; k++) p.push(re[k] * re[k] + im[k] * im[k]);
    const sorted = [...p].sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1] + 1e-30;
    let top = 0;
    for (let k = 1; k < p.length; k++) if (p[k] > p[top]) top = k;
    frames.push({ t: s / rate, f: ((k0 + top) * rate) / N, rise: 10 * Math.log10(p[top] / med) });
  }
  let best = { seconds: 0, f: null, from: null };
  let run = null;
  for (const fr of frames) {
    const ok = fr.rise >= threshold && (!run || Math.abs(fr.f - run.f) <= run.f * 0.05);
    if (ok) {
      run = run ?? { from: fr.t, f: fr.f, n: 0 };
      run.n++;
      const sec = run.n * 0.05;
      if (sec > best.seconds) best = { seconds: +sec.toFixed(2), f: Math.round(run.f), from: +run.from.toFixed(2) };
    } else run = fr.rise >= threshold ? { from: fr.t, f: fr.f, n: 1 } : null;
  }
  return best;
}

// 처음 len 초의 [lo, 끝) Hz 고음 크기 (dB, 대역 힘의 합)
export function highDb(x, rate, lo = 3000, len = 0.06) {
  const n = Math.min(x.length, Math.round(len * rate));
  const { freq, power } = powerSpectrum(x.subarray(0, n), rate, 1024);
  let p = 0;
  for (let k = 1; k < power.length; k++) if (freq(k) >= lo) p += power[k];
  return 10 * Math.log10(p + 1e-20);
}

// 크기가 가장 큰 표본의 10% 를 넘은 때부터 가장 큰 표본까지 (ms, 처음 len 초 안)
export function riseMs(x, rate, len = 0.05) {
  const n = Math.min(x.length, Math.round(len * rate));
  let top = 0;
  let at = 0;
  for (let i = 0; i < n; i++) if (Math.abs(x[i]) > top) (top = Math.abs(x[i])), (at = i);
  const first = x.findIndex((v) => Math.abs(v) > top * 0.1);
  return +(((at - first) / rate) * 1000).toFixed(2);
}

// 터짐의 앞소리 올라감 (폭발, 섬광): 1ms 크기(RMS)로 보고, 토막 시작(앞선 onsetOf 가 자른 자리)부터 처음 len 초에서
// 가장 센 1ms 에 within dB 안으로 들어가기까지 걸린 시간. riseMs 는 가장 큰 표본 하나까지를 재는데, 진짜 폭발 녹음의
// 터짐은 -11dB 과 -42dB 사이를 들쭉날쭉 오가는 잡음이라 그 표본이 어디 떨어지는지가 운이다: 같은 빌드를 두 번 녹음해
// 3.71ms 와 13.27ms 로 갈렸다 (2026-11-02). 걸음의 앞머리(footstep)는 홑 충격이고 파일에서 재므로 그대로 riseMs 로 잰다
export function burstRiseMs(x, rate, len = 0.05, within = 6) {
  const n = Math.max(1, Math.round(0.001 * rate));
  const end = Math.min(x.length, Math.round(len * rate));
  const db = [];
  for (let s = 0; s + n <= end; s += n) {
    let e = 0;
    for (let i = s; i < s + n; i++) e += x[i] * x[i];
    db.push(10 * Math.log10(e / n + 1e-20));
  }
  if (!db.length) return null;
  const top = Math.max(...db);
  const at = db.findIndex((v) => v >= top - within);
  return +(((at * n) / rate) * 1000).toFixed(2);
}

// 두 소리의 크기 차이 (dB, 제곱평균)
export function rmsDb(x) {
  let e = 0;
  for (const v of x) e += v * v;
  return 10 * Math.log10(e / Math.max(1, x.length) + 1e-20);
}

// ------------------------------------------------------------ 줄 음 몫 (손 소리가 몇 줄 음으로 울리지 않는가)

// 좁은 줄 음: 8192 표본 창(48kHz 에서 칸 5.9Hz, 걸음 2048, Hann)의 힘 스펙트럼을 더해, 그 둘레(±1/3 옥타브, 적어도 ±16 칸)
// 가운데값보다 LINE_DB 넘게 솟은 봉우리를 줄로 본다. 줄 하나의 힘은 봉우리 ±2 칸. 가장 센 줄 LINES 개의 힘이
// 50Hz~20kHz 전체 힘에서 차지하는 몫. 사인파 울림(줄어드는 사인 셋)은 거의 1, 넓은 띠의 '철컥' 은 작다.
// 기준은 진짜 녹음을 같은 셈으로 재서 정했다 (docs/기획서.md '2-1 더함. 총과 손의 소리')
export const LINE = { N: 8192, lines: 3, db: 10, halfBins: 2, lo: 50, hi: 20000 };
export function lineShare(x, rate, opt = LINE) {
  const { N } = opt;
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const sum = new Float64Array(N / 2);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let s = 0; s === 0 || s + N <= x.length; s += N / 4) {
    for (let i = 0; i < N; i++) (re[i] = (x[s + i] ?? 0) * win[i]), (im[i] = 0);
    fft(re, im);
    for (let k = 0; k < N / 2; k++) sum[k] += re[k] * re[k] + im[k] * im[k];
  }
  const k0 = Math.ceil((opt.lo * N) / rate);
  const k1 = Math.min(N / 2 - 1, Math.floor((opt.hi * N) / rate));
  let total = 0;
  for (let k = k0; k <= k1; k++) total += sum[k];
  const peaks = [];
  for (let k = k0 + 1; k < k1; k++) {
    if (!(sum[k] > sum[k - 1] && sum[k] >= sum[k + 1])) continue;
    const half = Math.max(16, Math.round(k * (2 ** (1 / 3) - 1)));
    const around = [];
    for (let j = Math.max(k0, k - half); j <= Math.min(k1, k + half); j++) around.push(sum[j]);
    around.sort((a, b) => a - b);
    const med = around[around.length >> 1] + 1e-30;
    if (10 * Math.log10(sum[k] / med) < opt.db) continue;
    let p = 0;
    for (let j = k - opt.halfBins; j <= k + opt.halfBins; j++) p += sum[j];
    peaks.push({ f: Math.round((k * rate) / N), p });
  }
  peaks.sort((a, b) => b.p - a.p);
  const top = [];
  for (const pk of peaks) {
    if (top.length === opt.lines) break;
    if (top.some((t) => Math.abs(t.f - pk.f) < ((2 * opt.halfBins + 1) * rate) / N)) continue;
    top.push(pk);
  }
  const share = top.reduce((s, t) => s + t.p, 0) / (total || 1e-30);
  return { share: +share.toFixed(4), lines: top.map((t) => t.f) };
}

// ------------------------------------------------------------ 발소리, 울림, 총소리를 재는 셈 (3장 소리 고치기, docs/소리.md)
//
// 저자가 들은 것을 숫자로 바꾼 것들이다. 셋 다 '같은 방법으로' 진짜 녹음과 게임 소리를 잰다:
//   발소리 '탁탁탁 하는 딱딱한 클릭' → 앞머리(attackMs, crest), 낮은 몸통 몫(bodyShare), 닿는 횟수(contacts), 걸음마다 다른 정도
//   '울려 퍼짐이 강하다'         → 울림 시간(T20)과 바로 들리는 소리 대비 울리는 소리 몫(reverbDb), 첫 되튐 늦음(slapMs)
//   총소리 '현실감이 떨어진다'    → 앞머리, 몸통, 꼬리의 몫(sections)과 거리마다의 차이

export const BODY_HZ = [80, 350]; // 신발 밑창과 바닥의 '몸통'
export const SHARP_HZ = [2000, 20000]; // 딱딱한 클릭이 들어 있는 높은 쪽

// [lo, hi) Hz 가 전체 힘에서 차지하는 몫
export function bandShare(x, rate, lo, hi, N = 2048) {
  const { freq, power } = powerSpectrum(x, rate, N);
  let p = 0;
  let all = 0;
  for (let k = 1; k < power.length; k++) {
    const f = freq(k);
    all += power[k];
    if (f >= lo && f < hi) p += power[k];
  }
  return +(p / (all || 1e-30)).toFixed(4);
}

// 발소리 하나: 앞머리(ms), 봉우리 솟음(dB, 클릭일수록 크다), 몸통 몫, 높은 쪽 몫, 길이, 닿는 자리
// 닿음: 2ms 창 크기에서 가장 큰 값의 contactShare 를 넘는 봉우리들 가운데 서로 contactGapMs 넘게 떨어진 것
export const CONTACT = { winS: 0.002, share: 0.3, gapMs: 18, maxMs: 200 };
export function footstep(x, rate) {
  const env = envelope(x, rate, CONTACT.winS, 0.001);
  const top = Math.max(...env.map((e) => e.v), 1e-9);
  const th = top * CONTACT.share;
  const peaks = [];
  for (let i = 0; i < env.length - 1; i++) {
    // 첫 칸은 왼쪽 이웃이 없다 (딱딱한 클릭은 첫 칸이 가장 크다. 왼쪽 이웃을 꼭 찾던 처음 판은 그런 소리의 닿음을 0 으로 셌다)
    if (env[i].v < th || (i > 0 && env[i].v < env[i - 1].v) || env[i].v < env[i + 1].v) continue;
    if (env[i].t * 1000 > CONTACT.maxMs) break;
    const last = peaks.at(-1);
    if (last && (env[i].t - last.t) * 1000 < CONTACT.gapMs) {
      if (env[i].v > last.v) peaks[peaks.length - 1] = { t: env[i].t, v: env[i].v };
      continue;
    }
    peaks.push({ t: env[i].t, v: env[i].v });
  }
  const m = measure(x, rate);
  return {
    attackMs: riseMs(x, rate, 0.03),
    crestDb: +(m.peakDb - m.loudDb).toFixed(2),
    bodyShare: bandShare(x, rate, ...BODY_HZ),
    sharpShare: bandShare(x, rate, ...SHARP_HZ),
    length: m.length,
    centroid: m.centroid,
    loudDb: m.loudDb,
    contacts: peaks.length,
    gapMs: peaks.length > 1 ? +((peaks[1].t - peaks[0].t) * 1000).toFixed(1) : null,
    bands: m.bands,
  };
}

// 걸음이 시작하는 자리들: 봉우리마다 그 둘레(±lookS)의 가장 조용한 값과 견주어 over dB 넘게 솟은 것만 걸음으로 보고,
// 봉우리에서 거꾸로 올라가 소리가 시작한 곳을 돌려준다. [{at(표본), seconds}]
//
// 2026-11-02 고침. 처음에는 문턱을 '그 토막에서 가장 큰 봉우리의 몫' 으로 두었다. 걸음마다 세기를 흔들고
// 변주 여덟의 크기가 벌어지자, 유별나게 큰 걸음 둘이 문턱을 끌어올려 조용한 걸음이 숨었다: 다진 흙 7초에서
// 걸음 열여섯 가운데 여덟에서 열만 찾았고(걸음 사이는 0.44초로 고르다), 철판은 같은 자리에서 판마다 1~3걸음으로 갈렸다.
// 바탕 소리에서 세는 쪽도 걸음 사이가 거의 무음이라 10% 칸이 −92~−122dB 로 판마다 30dB 넘게 흔들려 못 쓴다.
// 봉우리를 그 둘레와만 견주면 다른 곳의 큰 걸음이 조용한 걸음을 가리지 못한다. 저장해 둔 걷기 녹음 열두 개에서
// over 를 +8dB 에서 +18dB 로 바꾸어도 찾은 걸음 수가 같았다 (걸음은 둘레 바탕보다 34~118dB 솟아 있다).
export function stepOnsets(x, rate, { over = 12, minGapS = 0.14, lookS = 0.2, headS = 0.05, underDb = 40, onsetDb = 20 } = {}) {
  const hop = 0.002;
  const env = envelope(x, rate, 0.01, hop);
  const half = Math.max(1, Math.round(minGapS / 2 / hop));
  const look = Math.max(1, Math.round(lookS / hop));
  // 가장 큰 걸음보다 underDb 아래는 걸음으로 보지 않는다. 둘레와만 견주면 완전한 무음(표본 0) 둘레에서는 솟음 조건이
  // 늘 참이 되고(진짜 녹음에 그런 자리가 있다), 걷기 녹음에서도 꼬리의 둔덕을 걸음으로 세어 철판 두 걸음의 크기가
  // 52dB 벌어졌다. 재어 보니 진짜 걸음은 같은 토막 안에서 17dB 안에 들어 있다 (2026-11-02)
  const loudest = Math.max(...env.map((e) => e.v), 1e-12);
  const floor = loudest * 10 ** (-underDb / 20);
  const cand = [];
  for (let i = 1; i < env.length - 1; i++) {
    if (env[i].v < floor) continue;
    let top = true;
    for (let j = Math.max(0, i - half); j <= Math.min(env.length - 1, i + half) && top; j++) if (env[j].v > env[i].v) top = false;
    if (!top) continue;
    let quiet = Infinity;
    for (let j = Math.max(0, i - look); j <= Math.min(env.length - 1, i + look); j++) quiet = Math.min(quiet, env[j].v);
    if (env[i].v >= quiet * 10 ** (over / 20)) cand.push({ i, v: env[i].v, quiet: Math.max(quiet, floor * 10 ** (-over / 20)) });
  }
  const kept = [];
  for (const c of [...cand].sort((a, b) => b.v - a.v)) if (!kept.some((k) => Math.abs(k.i - c.i) * hop < minGapS)) kept.push(c); // 가까운 봉우리는 큰 쪽만 (뒤꿈치와 앞꿈치를 두 걸음으로 세지 않는다)
  const out = [];
  let lastT = -Infinity;
  for (const c of kept.sort((a, b) => a.i - b.i)) {
    // 시작은 그 걸음 봉우리보다 onsetDb 아래인 자리. 봉우리와 둘레 바탕의 가운데로 잡았더니, 바탕이 −100dB 인
    // 녹음에서는 소리가 나기 훨씬 앞을 시작으로 잡아 앞머리에 빈 앞머리가 섞였다 (진짜 걸음 앞머리가 13.0 → 21.81ms, 2026-11-02)
    const th = Math.max(c.v * 10 ** (-onsetDb / 20), c.quiet);
    let j = c.i;
    while (j > 0 && env[j].v > th) j--;
    if (env[j].t < headS) continue; // 앞머리가 토막 앞에서 시작한 걸음은 세지 않는다 (잘린 걸음을 재면 앞머리와 크기가 틀린다)
    // 시작끼리도 minGapS 는 떨어져 있어야 한다. 봉우리 사이만 보았더니 큰 걸음의 꼬리에 솟은 둔덕이 따로 봉우리로
    // 잡히고, 거기서 거꾸로 올라가다 앞 걸음과 같은 시작에 닿아 같은 걸음을 두 번 셌다 (5.838초가 두 번, 2026-11-02).
    // 그 둘은 재는 창이 똑같으니 '이어지는 두 걸음 파형 상관' 이 1 로 나온다
    if (env[j].t - lastT < minGapS) continue;
    lastT = env[j].t;
    out.push({ at: Math.max(0, Math.round((env[j].t - 0.004) * rate)), seconds: +env[j].t.toFixed(3) });
  }
  return out;
}

// 걸음마다 달라지는 정도: 크기(dB)와 무게중심(%)의 흩어짐, 이웃한 걸음 파형의 가장 큰 닮음, 같은 소리가 이어진 가장 긴 연속
export function stepSpread(steps, rate) {
  const sd = (v) => {
    const m = v.reduce((s, x) => s + x, 0) / Math.max(1, v.length);
    return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, v.length));
  };
  const loud = steps.map((s) => s.m.loudDb);
  const cent = steps.map((s) => s.m.centroid);
  const meanC = cent.reduce((s, x) => s + x, 0) / Math.max(1, cent.length);
  let pair = 0;
  let run = 1;
  let longest = 1;
  for (let i = 1; i < steps.length; i++) {
    const s = similarity(steps[i - 1].x, steps[i].x, rate, 0.08);
    pair = Math.max(pair, s);
    // 0.97 넘게 닮으면 같은 파일을 같은 높이로 되풀이한 것으로 본다
    run = s > 0.97 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  return { loudSd: +sd(loud).toFixed(2), centroidSpread: +((sd(cent) / (meanC || 1)) * 100).toFixed(1), pairTop: +pair.toFixed(3), sameRun: longest };
}

// 울림: 크기 봉우리 뒤로 줄어드는 기울기에서 T20(−5 → −25dB 을 60dB 로 늘인 초)과
// 바로 들리는 소리(앞 directMs) 대비 그 뒤 울림의 힘 몫(dB), 첫 되튐 늦음(ms, 봉우리 뒤 처음 다시 솟는 곳)
export const REVERB = { directMs: 8, earlyMs: 60, slapMinMs: 4, slapMaxMs: 120, slapRise: 1.6 };
export const TAIL_FLOOR = 35; // 울림 시간은 봉우리에서 이만큼 아래로 잦아들 때까지 (dB)
export function reverb(x, rate, directMs = REVERB.directMs) {
  const env = envelope(x, rate, 0.005, 0.001);
  const top = Math.max(...env.map((e) => e.v), 1e-9);
  const peak = env.findIndex((e) => e.v === top);
  // 울림 시간(tailS): 봉우리에서 TAIL_FLOOR dB 아래로 잦아들 때까지. 봉우리 뒤로 포락선이 그 금을 마지막으로 넘은 때다.
  // 크기 봉우리의 첫 20dB 만 보던 처음 판은 그 아래로 길게 끌리는 조용한 꼬리를 놓쳤고(트인 큰길의 1초 꼬리를 0.054초로),
  // 되적분(Schroeder)은 들판 녹음의 바람과 풀벌레가 끝없이 쌓여 11초로 쟀다 (2026-11-02). 그래서 잣대를 이것으로 두고,
  // 녹음의 바탕 잡음이 봉우리보다 TAIL_FLOOR + 10dB 아래가 아니면 잴 수 없다고 null 을 돌려준다.
  const med = (from, to) => {
    const v = env.slice(Math.floor(env.length * from), Math.floor(env.length * to)).map((e) => e.v).sort((a, b) => a - b);
    return v.length ? v[v.length >> 1] : 0;
  };
  const endLevel = med(0.9, 1);
  const beforeEnd = med(0.8, 0.9);
  const floor = top * 10 ** (-TAIL_FLOOR / 20);
  let last = null;
  for (let i = peak; i < env.length; i++) if (env[i].v > floor) last = env[i].t;
  // 끝까지 금 위면 꼬리가 토막보다 길다는 뜻이다. 그때 끝이 아직 줄고 있으면(앞 토막보다 3dB 아래) 꼬리로 보고
  // 토막 길이를 아래쪽 값으로 적고, 줄지 않으면 바탕 잡음이라 잴 수 없다고 한다 (들판 녹음의 바람과 풀벌레)
  const stillFalling = endLevel < beforeEnd / Math.SQRT2;
  const over = last !== null && last >= env.at(-1).t - 0.011;
  const tailS = last === null || (over && !stillFalling && endLevel > floor) ? null : +(last - env[peak].t).toFixed(3);
  // 직접음과 울림의 힘, 그리고 이른 되울림 몫 (직접음 뒤 earlyMs 까지: 담에서 되튀는 소리가 여기 들어온다).
  // 되튐을 봉우리로 하나씩 가려내던 처음 판은 소리 자체의 길이(빈 방아쇠 26ms)와 되튐 늦음(담 4m 이면 23ms)이
  // 겹쳐 판마다 잡히기도 하고 안 잡히기도 했다. 몫으로 재면 겹쳐 있어도 힘이 더해진 것이 보인다 (2026-11-02)
  const n0 = Math.round(peak * 0.001 * rate);
  const d = Math.round((directMs / 1000) * rate);
  const e = Math.round((REVERB.earlyMs / 1000) * rate);
  let direct = 0;
  let early = 0;
  let late = 0;
  for (let i = n0; i < x.length; i++) {
    const p = x[i] * x[i];
    if (i < n0 + d) direct += p;
    else {
      late += p;
      if (i < n0 + e) early += p;
    }
  }
  // 첫 되튐: 봉우리 뒤 slapMin~slapMax ms 에서 바로 앞 골보다 slapRise 배 넘게 솟는 첫 자리
  let slapMs = null;
  const from = peak + Math.round(REVERB.slapMinMs);
  const to = Math.min(env.length - 1, peak + Math.round(REVERB.slapMaxMs));
  let dip = env[from]?.v ?? 0;
  for (let i = from + 1; i < to; i++) {
    dip = Math.min(dip, env[i - 1].v);
    if (env[i].v > dip * REVERB.slapRise && env[i].v > top * 0.04) {
      slapMs = +((env[i].t - env[peak].t) * 1000).toFixed(1);
      break;
    }
  }
  return { tailS, tailOver: over, earlyDb: +(10 * Math.log10((early + 1e-20) / (direct + 1e-20))).toFixed(2), reverbDb: +(10 * Math.log10((late + 1e-20) / (direct + 1e-20))).toFixed(2), slapMs };
}

// 총소리의 세 토막: 앞머리(0~attackMs), 몸통(~bodyMs), 꼬리(그 뒤) 가 전체 힘에서 차지하는 몫
export const SECTION = { attackMs: 5, bodyMs: 60 };
export function sections(x, rate, { attackMs = SECTION.attackMs, bodyMs = SECTION.bodyMs } = {}) {
  const a = Math.round((attackMs / 1000) * rate);
  const b = Math.round((bodyMs / 1000) * rate);
  let p = [0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const e = x[i] * x[i];
    p[i < a ? 0 : i < b ? 1 : 2] += e;
  }
  const all = p[0] + p[1] + p[2] || 1e-30;
  return { attack: +(p[0] / all).toFixed(4), body: +(p[1] / all).toFixed(4), tail: +(p[2] / all).toFixed(4) };
}

// 변주(또는 걸음)끼리 파형이 얼마나 닮았는가: 모든 짝의 상관의 가운데값과 가장 큰 값.
// 가장 큰 값만 보면 진짜 걸음끼리도 0.94 까지 닮아(같은 사람이 같은 바닥을 걸으니) 가릴 수 없다.
// 가운데값은 '거의 같은 소리를 돌려 쓰는가' 를 가린다 (2026-11-02)
export function pairStats(clips, rate, len = 0.08) {
  const all = [];
  for (let i = 0; i < clips.length; i++) for (let j = i + 1; j < clips.length; j++) all.push(similarity(clips[i], clips[j], rate, len));
  if (!all.length) return { mid: null, top: null, pairs: 0 };
  const s = [...all].sort((a, b) => a - b);
  return { mid: +s[Math.floor((s.length - 1) / 2)].toFixed(3), top: +s.at(-1).toFixed(3), pairs: all.length };
}
