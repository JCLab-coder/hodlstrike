// 두 팀 군복 색 고르기 (검사가 아니라 고를 때 쓰는 도구. docs/하네스.md 15장)
//
// soldiers.mjs 가 볕골의 바탕 다섯 자리에서 잰 값으로 '군복 albedo -> 30m 에서 보이는 평균 색' 모형을 맞추고,
// 아무 군복 색이나 넣어 바탕과의 ΔE 와 두 팀 사이의 ΔE 를 어림한다. 어떤 색이 금(docs/화풍.md 의
// '30m 군인 목표' 표)을 넘을 수 있는지 훑어보려고 만들었다. 브라우저를 열지 않는다.
//
//   npm run soldiercolor               # 모형이 잰 값을 얼마나 맞히는지, 범위마다 갈 수 있는 끝, 지금 색
//   node soldiercolor.mjs 30 70 28     # 색상 30~70도, 맑기 28 아래에서 가장 좋은 색
//
// 모형: 보이는 색(선형) = 자리의 빛 x 팀 색 부위의 albedo + 팀 색이 아닌 것(맨팔, 얼굴, 소총)의 몫.
// 자리마다 채널마다 기울기(빛) 하나와 더하는 값 하나다. 지어서 잰 판 넷(모래빛, 벽돌빛, 진홍, 짙은 흙빛)으로 최소제곱으로 맞춘다.
// 잰 판에서 멀리 떨어진 색(아주 흐리거나 아주 짙은 색)은 더하는 값이 음수로 내려가 엉뚱한 색이 나올 수 있다.
// 여유를 두고 고르고, 마지막 판정은 언제나 soldiers.mjs 가 실제로 지어서 잰 값으로 한다 (흙빛이 되는지도 그렇게 쟀다).
import { table } from "./lib.mjs";

const S = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const Sinv = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const hx = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = (h) => hx(h).map(S);
const toHex = (rgb) => "#" + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
const labOf = ([R, G, B]) => {
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
};
const dE = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
const lch = (rgb) => { const [L, a, b] = labOf(rgb.map(S)); return [L, Math.hypot(a, b), Math.atan2(b, a)]; };
const fromLch = ([L, C, h]) => {
  const [a, b] = [C * Math.cos(h), C * Math.sin(h)];
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200, g = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const X = g(fx) * 0.95047, Y = g(fy), Z = g(fz) * 1.08883;
  const rgb = [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z];
  return { ok: Math.min(...rgb) >= -0.004 && Math.max(...rgb) <= 1.004, rgb: rgb.map((v) => Sinv(Math.min(1, Math.max(0, v)))) };
};

// 2026-10-10 판의 부위 색 (여기서부터 옮겼다)
const OLD = {
  wolf: { uniform: [0.21, 0.23, 0.28], pants: [0.18, 0.2, 0.24], band: [0.34, 0.39, 0.45], gloves: [0.07, 0.07, 0.08], boots: [0.08, 0.08, 0.09], belt: [0.09, 0.09, 0.1], gear: [0.11, 0.11, 0.12], vest: [0.14, 0.15, 0.17], helmet: [0.15, 0.16, 0.19], helmet_band: [0.08, 0.08, 0.09], cap: [0.09, 0.09, 0.11], lens: [0.32, 0.42, 0.46] },
  tiger: { uniform: [0.58, 0.46, 0.31], pants: [0.52, 0.41, 0.28], band: [0.5, 0.33, 0.22], gloves: [0.33, 0.25, 0.17], boots: [0.3, 0.22, 0.15], belt: [0.38, 0.3, 0.2], gear: [0.42, 0.35, 0.25], vest: [0.46, 0.4, 0.28], helmet: [0.54, 0.45, 0.32], helmet_band: [0.42, 0.35, 0.25], cap: [0.56, 0.46, 0.32], pack: [0.46, 0.4, 0.29] },
};
// 헬멧을 쓰고 조끼를 입은 모습에서 눈에 보이는 넓이 어림 (모자는 안 보인다). 맨팔, 얼굴, 소총은 팀 색이 아니다
const AREA = { uniform: 0.3, pants: 0.22, helmet: 0.08, vest: 0.1, boots: 0.06, gear: 0.05, band: 0.02, gloves: 0.03, belt: 0.02, helmet_band: 0.02, cap: 0, lens: 0.01, pack: 0.05 };

// 군복 색에서 부위 색을 만드는 규칙 (blender/soldier_v1.py 의 TEAMS 를 이렇게 만들었다):
// 밝기는 비율로, 맑기는 비율로 (capC 를 넘지 않게), 색상은 같은 각만큼 돌린다. capC 가 null 이면 군복 맑기까지
function parts(team, hex, capL = 60, capC = null) {
  const old = OLD[team], U = lch(old.uniform), Un = lch(hx(hex));
  const kL = Un[0] / U[0], kC = Un[1] / U[1], cap = capC ?? Un[1], out = {};
  for (const [k, v] of Object.entries(old)) {
    if (k === "uniform") { out[k] = hx(hex); continue; }
    const [L, C, h] = lch(v);
    out[k] = fromLch([Math.min(L * kL, capL), Math.min(C * kC, cap), h + (Un[2] - U[2])]).rgb;
  }
  return out;
}
// 팀 색 부위만 넓이로 가중한 albedo (맨팔과 얼굴, 소총은 팀 색이 아니라 모형의 '더하는 값' 에 들어간다)
const albedoOf = (P) => {
  const a = [0, 0, 0];
  let w = 0;
  for (const [k, v] of Object.entries(P)) { const ww = AREA[k] ?? 0; w += ww; for (let c = 0; c < 3; c++) a[c] += ww * S(v[c]); }
  return a.map((v) => v / w);
};

// soldiers.mjs 가 잰 값 (30m 크기에서 군인 픽셀의 평균 색). 바탕은 셋 다 같은 자리라 한 번만 적는다
const SPOTS = ["해 받는 담", "그늘 진 담", "돌 (우물터)", "트인 길 바닥", "지붕 덮인 골목"];
const BG = ["#55422f", "#86715a", "#56493b", "#68594a", "#150f0a"].map((h) => labOf(lin(h)));
const MEAS = [
  { when: "2026-10-10 판 (모래빛, 짙은 남색)", uni: { tiger: "#947650", wolf: "#363b47" }, orig: true, tiger: ["#8c836f", "#575349", "#6b6555", "#8b826f", "#5d584c"], wolf: ["#3d4655", "#353b46", "#2b3341", "#3f4755", "#2d3542"] },
  { when: "2026-11-01 중간 판 (벽돌빛, 강청빛)", uni: { tiger: "#9c4a52", wolf: "#226a93" }, capC: 22, tiger: ["#845f6b", "#624752", "#634653", "#845f6b", "#5b424d"], wolf: ["#40637d", "#30516b", "#274c69", "#41647d", "#244865"] },
  { when: "2026-11-01 지금 판 (진홍, 강청빛)", uni: { tiger: "#8b0032", wolf: "#2a6f96" }, tiger: ["#793f5b", "#5d364a", "#582f46", "#7a415c", "#522c43"], wolf: ["#4d738a", "#365f7a", "#2e5a78", "#4e7389", "#2a5572"] },
  // 흙빛으로 되는지 보려고 한 판 더 지어 쟀다 (짙은 흙빛). 바탕 다섯 가운데 가장 나쁜 값 9.4 로, 모래빛(11.5)보다도 나빴다
  { when: "2026-11-01 시험 판 (짙은 흙빛)", uni: { tiger: "#4a3a26", wolf: "#2a6f96" }, tiger: ["#52514b", "#3a3a37", "#47494b", "#53514c", "#3b3c39"], wolf: ["#4d738a", "#365f7a", "#2e5a78", "#4e7389", "#2a5572"] },
];
const albedoAt = (m, team) => (m.orig ? albedoOf(OLD[team]) : albedoOf(parts(team, m.uni[team], 60, m.capC ?? null)));
// 자리마다 채널마다 보이는 색 = k x albedo + f. 잰 판 셋으로 최소제곱 (k 는 그 자리의 빛, f 는 팀 색이 아닌 몫)
const FIT = {};
for (const team of ["tiger", "wolf"]) {
  FIT[team] = SPOTS.map((_, i) => [0, 1, 2].map((c) => {
    const xs = MEAS.map((m) => albedoAt(m, team)[c]), ys = MEAS.map((m) => lin(m[team][i])[c]), n = xs.length;
    const sx = xs.reduce((a, b) => a + b, 0), sy = ys.reduce((a, b) => a + b, 0);
    const k = (n * xs.reduce((a, b, j) => a + b * ys[j], 0) - sx * sy) / (n * xs.reduce((a, b) => a + b * b, 0) - sx * sx);
    return { k, f: (sy - k * sx) / n };
  }));
}
const seen = (team, hex, capC = null) => {
  const a = albedoOf(parts(team, hex, 60, capC));
  return FIT[team].map((sp) => sp.map((p, c) => Math.max(0, Math.min(1, p.k * a[c] + p.f))));
};
const bgDeltas = (team, hex, capC = null) => seen(team, hex, capC).map((p, i) => dE(labOf(p), BG[i]));
const teamDeltas = (tHex, wHex) => { const T = seen("tiger", tHex), W = seen("wolf", wHex); return T.map((p, i) => dE(labOf(p), labOf(W[i]))); };
const worst = (xs) => Math.min(...xs);

// 1) 모형이 잰 값을 얼마나 맞히는가
const fit = [];
for (const m of MEAS) for (const team of ["tiger", "wolf"]) {
  const pred = seen(team, m.uni[team], m.capC ?? null).map((p) => toHex(p.map(Sinv)));
  const err = pred.map((h, i) => dE(labOf(lin(h)), labOf(lin(m[team][i]))));
  fit.push([m.when, team === "tiger" ? "적호" : "청랑", pred.join(" "), m[team].join(" "), `${Math.max(...err).toFixed(1)}`]);
}
console.log("모형과 잰 값 (30m 에서 보이는 평균 색, 자리 다섯)");
console.log(table(["판", "팀", "모형", "잰 값", "가장 큰 차이 ΔE"], fit));

// 2) 색상과 맑기의 범위를 주면 그 안에서 바탕과 가장 잘 갈리는 군복 색
const [h0, h1, cMax] = process.argv.slice(2, 5).map(Number);
const best = (team, lo, hi, maxC) => {
  let top = null;
  for (let L = 14; L <= 74; L += 2) for (let C = 6; C <= maxC; C += 2) for (let h = lo; h <= hi; h += 5) {
    const r = fromLch([L, C, (h * Math.PI) / 180]);
    if (!r.ok) continue;
    const hex = toHex(r.rgb), w = worst(bgDeltas(team, hex));
    if (!top || w > top.w) top = { hex, L, C, h, w };
  }
  return top;
};
const rows = [];
const ranges = Number.isFinite(h0) ? [[h0, h1, cMax]] : [[30, 70, 28], [0, 25, 56], [200, 290, 36]];
for (const [lo, hi, maxC] of ranges) {
  for (const team of ["tiger", "wolf"]) {
    const t = best(team, lo, hi, maxC);
    rows.push([`색상 ${lo}~${hi}도, 맑기 ${maxC} 아래`, team === "tiger" ? "적호" : "청랑", t.hex, `L${t.L} C${t.C} h${t.h}`, t.w.toFixed(1), seen(team, t.hex).map((q) => toHex(q.map(Sinv))).join(" ")]);
  }
}
console.log("\n범위 안에서 바탕 다섯 가운데 가장 나쁜 값이 가장 큰 군복 색 (어림, 금은 24.1)");
console.log(table(["범위", "팀", "군복", "L C h", "가장 나쁜 ΔE", "30m 에서 보이는 색"], rows));
console.log("잰 판에서 먼 색은 '보이는 색' 이 엉뚱하게 나온다. 그 줄은 믿지 말고 실제로 지어서 재 본다.");

// 3) 지금 색
const now = { tiger: "#8b0032", wolf: "#2a6f96" };
const t5 = bgDeltas("tiger", now.tiger), w5 = bgDeltas("wolf", now.wolf), x5 = teamDeltas(now.tiger, now.wolf);
console.log("\n지금 색 (모형. 잰 값은 harness-output/soldiers-*/결과.json)");
console.log(table(["보는 것", ...SPOTS, "가장 나쁨"], [
  ["적호와 바탕", ...t5.map((v) => v.toFixed(1)), worst(t5).toFixed(1)],
  ["청랑과 바탕", ...w5.map((v) => v.toFixed(1)), worst(w5).toFixed(1)],
  ["두 팀 사이", ...x5.map((v) => v.toFixed(1)), worst(x5).toFixed(1)],
]));
