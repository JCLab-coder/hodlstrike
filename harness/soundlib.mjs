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
