// 어느 JS 엔진에서나 비트까지 같은 수학 함수 (기획서 3-11, docs/하네스.md 49.11).
// ECMAScript 는 Math.sin, cos, tan, atan, atan2, acos, exp, log, pow(**), hypot 를 '구현이 근사한다' 고 정해 엔진과 판마다 마지막 비트가
// 다르다 (2026-11-07 잰 값: 크롬 157 과 Node 25 와 Node 18 이 서로 sin 은 10만 개 가운데 수백 ~ 수천 개, atan2 는 2만 개, pow 는 1만 개
// 가까이 다르다). 같은 입력에 같은 상태여야 하는 sim(클라이언트가 먼저 돌리고 서버가 판정한다)은 그것을 쓰면 안 된다.
// 이 파일은 사칙연산, Math.sqrt (IEEE 754 가 올바른 반올림을 정한다), Math.round, Math.abs, 그리고 수의 비트를 읽고 쓰는 것만 쓴다.
// 셈의 차례와 계수는 fdlibm (Sun Microsystems 의 자유 수학 라이브러리, FreeBSD msun) 의 것을 옮겼다. 끝자리를 더 맞추는 꼬리 셈 몇은
// 뺐다 (오차는 dmath.test.js 와 harness/mathcheck.mjs 가 잰다).

const F = new Float64Array(1);
const U = new Uint32Array(F.buffer); // 작은 끝 (U[1] 이 높은 32비트)
const hiWord = (x) => ((F[0] = x), U[1]);
const fromWords = (hi, lo) => ((U[1] = hi), (U[0] = lo), F[0]);
// 2^k (k 가 정수, 정상 범위)
const pow2 = (k) => fromWords(((k + 1023) << 20) >>> 0, 0);

// ------------------------------------------------------------ sin, cos, tan

const INVPIO2 = 6.36619772367581382433e-1;
const PIO2_1 = 1.57079632673412561417e0; // π/2 의 앞 33비트 (정수 배가 2^20 까지는 곱이 정확하다)
const PIO2_2 = 6.07710050630396597660e-11;
const PIO2_3 = 2.02226624871116645580e-21;
const S1 = -1.66666666666666324348e-1, S2 = 8.33333333332248946124e-3, S3 = -1.98412698298579493134e-4, S4 = 2.75573137070700676789e-6, S5 = -2.50507602534068634195e-8, S6 = 1.58969099521155010221e-10;
const C1 = 4.16666666666666019037e-2, C2 = -1.38888888888741095749e-3, C3 = 2.48015872894767294178e-5, C4 = -2.75573143513906633035e-7, C5 = 2.08757232129817482790e-9, C6 = -1.13596475577881948265e-11;

// |x| <= π/4
function kSin(x) {
  const z = x * x;
  const v = z * x;
  const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  return x + v * (S1 + z * r);
}
function kCos(x) {
  const z = x * x;
  const r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  const hz = 0.5 * z;
  const w = 1 - hz;
  return w + ((1 - w - hz) + z * r);
}
// x = n·(π/2) + y, |y| <= π/4 남짓. π/2 를 세 토막으로 빼 (Cody-Waite) 큰 각에서도 자리를 잃지 않는다
function reduce(x) {
  const n = Math.round(x * INVPIO2);
  const y = x - n * PIO2_1 - n * PIO2_2 - n * PIO2_3;
  return [n, y];
}
export function sin(x) {
  if (!Number.isFinite(x)) return NaN;
  if (Math.abs(x) <= 0.7853981633974483) return kSin(x);
  const [n, y] = reduce(x);
  switch (((n % 4) + 4) % 4) {
    case 0:
      return kSin(y);
    case 1:
      return kCos(y);
    case 2:
      return -kSin(y);
    default:
      return -kCos(y);
  }
}
export function cos(x) {
  if (!Number.isFinite(x)) return NaN;
  if (Math.abs(x) <= 0.7853981633974483) return kCos(x);
  const [n, y] = reduce(x);
  switch (((n % 4) + 4) % 4) {
    case 0:
      return kCos(y);
    case 1:
      return -kSin(y);
    case 2:
      return -kCos(y);
    default:
      return kSin(y);
  }
}
export const tan = (x) => sin(x) / cos(x);

// ------------------------------------------------------------ atan, atan2, acos

const ATANHI = [4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1, 1.57079632679489655800e0];
const ATANLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.11111104054623557880e-1, 9.09088713343650656196e-2, -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2, 4.97687799461593236017e-2, -3.65315727442169155270e-2, 1.62858201153657823623e-2];
export function atan(x) {
  if (Number.isNaN(x)) return NaN;
  const neg = x < 0;
  let ax = Math.abs(x);
  if (ax >= 7.378697629483821e19) return neg ? -(ATANHI[3] + ATANLO[3]) : ATANHI[3] + ATANLO[3];
  let id = -1;
  if (ax < 0.4375) {
    if (ax < 1.862645149230957e-9) return x;
  } else if (ax < 1.1875) {
    if (ax < 0.6875) (id = 0), (ax = (2 * ax - 1) / (2 + ax));
    else (id = 1), (ax = (ax - 1) / (ax + 1));
  } else if (ax < 2.4375) (id = 2), (ax = (ax - 1.5) / (1 + 1.5 * ax));
  else (id = 3), (ax = -1 / ax);
  const z = ax * ax;
  const w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  if (id < 0) return neg ? -(ax - ax * (s1 + s2)) : ax - ax * (s1 + s2);
  const r = ATANHI[id] - (ax * (s1 + s2) - ATANLO[id] - ax);
  return neg ? -r : r;
}
const PI = 3.1415926535897931160e0;
const PI_LO = 1.2246467991473531772e-16;
export function atan2(y, x) {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (x === 1) return atan(y);
  if (y === 0) return x > 0 || Object.is(x, 0) ? y : Object.is(y, -0) ? -PI : PI;
  if (x === 0) return y > 0 ? PI / 2 : -PI / 2;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    if (!Number.isFinite(x) && !Number.isFinite(y)) return (x > 0 ? PI / 4 : (3 * PI) / 4) * (y > 0 ? 1 : -1);
    if (!Number.isFinite(y)) return y > 0 ? PI / 2 : -PI / 2;
    return x > 0 ? (y > 0 ? 0 : -0) : y > 0 ? PI : -PI;
  }
  let z = atan(Math.abs(y / x));
  if (x < 0 && Math.abs(y / x) < 1e-300) z = 0;
  if (x > 0) return y > 0 ? z : -z;
  return y > 0 ? PI - (z - PI_LO) : z - PI_LO - PI;
}
const PIO2_HI = 1.57079632679489655800e0, PIO2_LO = 6.12323399573676603587e-17;
const PS = [1.66666666666666657415e-1, -3.25565818622400915405e-1, 2.01212532134862925881e-1, -4.00555345006794114027e-2, 7.91534994289814532176e-4, 3.47933107596021167570e-5];
const QS = [-2.40339491173441421878e0, 2.02094576023350569471e0, -6.88283971605453293030e-1, 7.70381505559019352791e-2];
const rAcos = (z) => (z * (PS[0] + z * (PS[1] + z * (PS[2] + z * (PS[3] + z * (PS[4] + z * PS[5])))))) / (1 + z * (QS[0] + z * (QS[1] + z * (QS[2] + z * QS[3]))));
export function acos(x) {
  if (Number.isNaN(x) || x > 1 || x < -1) return NaN;
  if (x === 1) return 0;
  if (x === -1) return PI;
  if (Math.abs(x) < 0.5) return PIO2_HI - (x - (PIO2_LO - x * rAcos(x * x)));
  if (x < 0) {
    const z = (1 + x) * 0.5;
    const s = Math.sqrt(z);
    return PI - 2 * (s + (rAcos(z) * s - PIO2_LO));
  }
  const z = (1 - x) * 0.5;
  const s = Math.sqrt(z);
  const df = fromWords(hiWord(s), 0); // 낮은 32비트를 버린 s
  const c = (z - df * df) / (s + df);
  return 2 * (df + (rAcos(z) * s + c));
}

// ------------------------------------------------------------ exp, log, pow

const LN2_HI = 6.93147180369123816490e-1, LN2_LO = 1.90821492927058770002e-10, INVLN2 = 1.44269504088896338700e0;
const P1 = 1.66666666666666019037e-1, P2 = -2.77777777770155933842e-3, P3 = 6.61375632143793436117e-5, P4 = -1.65339022054652515390e-6, P5 = 4.13813679705723846039e-8;
export function exp(x) {
  if (Number.isNaN(x)) return NaN;
  if (x > 709.78) return Infinity;
  if (x < -745.13) return 0;
  const k = Math.abs(x) < 0.34657359027997264 ? 0 : Math.round(x * INVLN2);
  const hi = x - k * LN2_HI;
  const lo = k * LN2_LO;
  const r = hi - lo;
  const t = r * r;
  const c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  const y = 1 - (lo - (r * c) / (2 - c) - hi);
  if (k === 0) return y;
  // 2^k 를 둘로 나눠 곱한다 (아주 크거나 작은 k 에서도 정상 범위 안에서)
  const k1 = k > 0 ? Math.min(k, 1023) : Math.max(k, -1022);
  return y * pow2(k1) * (k - k1 ? pow2(k - k1) : 1);
}
const LG1 = 6.666666666666735130e-1, LG2 = 3.999999999940941908e-1, LG3 = 2.857142874366239149e-1, LG4 = 2.222219843214978396e-1, LG5 = 1.818357216161805012e-1, LG6 = 1.531383769920937332e-1, LG7 = 1.479819860511658591e-1;
export function log(x) {
  if (Number.isNaN(x) || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return Infinity;
  let k = 0;
  if (x < 2.2250738585072014e-308) (x *= 18014398509481984), (k -= 54); // 정상 범위로 (2^54)
  F[0] = x;
  let hx = U[1];
  k += (hx >>> 20) - 1023;
  hx &= 0x000fffff;
  const i = (hx + 0x95f64) & 0x100000;
  U[1] = hx | (i ^ 0x3ff00000); // x 를 [√2/2, √2) 로
  k += i >>> 20;
  const f = F[0] - 1;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  const R = t2 + t1;
  const hfsq = 0.5 * f * f;
  return k * LN2_HI - (hfsq - (s * (hfsq + R) + k * LN2_LO) - f);
}
// ---- 두 배 정밀도 (두 double 의 합 [hi, lo]). 사칙연산만 쓰므로 어디서나 같다 (Dekker, Knuth)
function twoSum(a, b) {
  const s = a + b;
  const bb = s - a;
  return [s, a - (s - bb) + (b - bb)];
}
function split(a) {
  const c = 134217729 * a;
  const hi = c - (c - a);
  return [hi, a - hi];
}
function twoProd(a, b) {
  const p = a * b;
  const [ah, al] = split(a);
  const [bh, bl] = split(b);
  return [p, ah * bh - p + ah * bl + al * bh + al * bl];
}
function ddAdd([ah, al], [bh, bl]) {
  const [s, e] = twoSum(ah, bh);
  return twoSum(s, e + al + bl);
}
function ddMul([ah, al], [bh, bl]) {
  const [p, e] = twoProd(ah, bh);
  return twoSum(p, e + ah * bl + al * bh);
}
function ddDiv([ah, al], [bh, bl]) {
  const q1 = ah / bh;
  const r = ddAdd([ah, al], ddMul([-q1, 0], [bh, bl]));
  const q2 = r[0] / bh;
  return twoSum(q1, q2);
}
const LN2_DD = [6.931471805599452862e-1, 2.319046813846299558e-17];
// log(x) 를 두 배 정밀도로: x = 2^k·m (m 은 [√2/2, √2)), log m = 2·atanh(s), s = (m-1)/(m+1) 의 홀수 거듭제곱 합
function logDD(x) {
  let k = 0;
  if (x < 2.2250738585072014e-308) (x *= 18014398509481984), (k -= 54);
  F[0] = x;
  let hx = U[1];
  k += (hx >>> 20) - 1023;
  hx &= 0x000fffff;
  const i = (hx + 0x95f64) & 0x100000;
  U[1] = hx | (i ^ 0x3ff00000);
  k += i >>> 20;
  const f = F[0] - 1; // m - 1 (Sterbenz 로 정확하다)
  const sDD = ddDiv([f, 0], twoSum(2, f));
  const s2 = ddMul(sDD, sDD);
  let term = sDD;
  let sum = sDD;
  for (let n = 1; n <= 24; n++) {
    term = ddMul(term, s2);
    sum = ddAdd(sum, ddDiv(term, [2 * n + 1, 0]));
  }
  return ddAdd(ddAdd(sum, sum), ddAdd(twoProd(k, LN2_DD[0]), [k * LN2_DD[1], 0]));
}
// x^y. sim 이 쓰는 것은 0 < x <= 1 의 소수 지수 (거리 감소) 다. exp(y·log x) 를 그냥 셈하면 지수가 클 때 log 의 끝자리 오차가 지수만큼
// 커져 원래 함수와 17 ulp 까지 벌어졌다 (2026-11-07, harness/mathcheck.mjs). log 와 곱을 두 배 정밀도로 셈하고 남은 꼬리를 exp 에 곱한다
export function pow(x, y) {
  if (y === 0) return 1;
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (x === 1) return 1;
  if (Number.isInteger(y) && Math.abs(y) <= 32) {
    let r = 1;
    let b = y < 0 ? 1 / x : x;
    for (let n = Math.abs(y); n > 0; n >>= 1) {
      if (n & 1) r *= b;
      b *= b;
    }
    return r;
  }
  if (x > 0) {
    const [h, l] = ddMul(logDD(x), [y, 0]);
    return exp(h) * (1 + l);
  }
  if (x === 0) return y > 0 ? 0 : Infinity;
  return NaN; // 음수의 소수 지수 (sim 은 쓰지 않는다)
}

// ------------------------------------------------------------ hypot

// sqrt(a² + b² + …). sim 이 다루는 크기(맵 100m, 빠르기 수십 m/s)에서는 넘치거나 모자라지 않는다
export function hypot(...v) {
  let s = 0;
  for (const x of v) s += x * x;
  return Math.sqrt(s);
}
