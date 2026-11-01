// 두 팀 군복 색을 다루는 공통 조각: 색 셈(sRGB, Lab, LCh), blender/soldier_v1.py 의 TEAMS 읽기,
// 군복 색에서 부위 색을 만드는 규칙. harness/soldiers.mjs 가 맑기 금 검사에, harness/soldiercolor.mjs 가
// 색을 고를 때 쓴다. 팀 색의 원본은 언제나 blender/soldier_v1.py 의 TEAMS 다 (텍스처는 거기서 칠한다).

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "./lib.mjs";

export const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
export const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
export const toHex = (rgb) => "#" + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
export const labOf = ([R, G, B]) => {
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
};
export const dE = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
// 화면에 보이는 sRGB(0~1) -> [밝기 L, 맑기 C, 색상 h(라디안)]
export const lch = (rgb) => { const [L, a, b] = labOf(rgb.map(toLinear)); return [L, Math.hypot(a, b), Math.atan2(b, a)]; };
export const fromLch = ([L, C, h]) => {
  const [a, b] = [C * Math.cos(h), C * Math.sin(h)];
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200, g = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const X = g(fx) * 0.95047, Y = g(fy), Z = g(fz) * 1.08883;
  const rgb = [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z];
  return { ok: Math.min(...rgb) >= -0.004 && Math.max(...rgb) <= 1.004, rgb: rgb.map((v) => toSrgb(Math.min(1, Math.max(0, v)))) };
};

export const TEAM_NAMES = { wolf: "청랑", tiger: "적호" };
// 부위 이름 (TEAMS 의 열쇠). 맑기 금은 이 가운데 가장 맑은 부위로 잰다
export const PART_NAMES = {
  uniform: "군복 윗옷", pants: "바지", band: "팀 표시", gloves: "장갑", boots: "군화", belt: "허리띠",
  gear: "장비 묶음", vest: "방탄조끼", helmet: "헬멧", helmet_band: "헬멧 띠", cap: "모자", lens: "고글 렌즈", pack: "배낭",
};

// blender/soldier_v1.py 의 TEAMS 를 읽는다 (팀마다 {부위: [r, g, b]}, 화면에 보이는 sRGB 0~1)
export function readTeams() {
  const src = readFileSync(join(ROOT, "blender", "soldier_v1.py"), "utf8");
  const block = src.match(/^TEAMS = \{$([\s\S]*?)^\}$/m);
  if (!block) throw new Error("blender/soldier_v1.py 에서 TEAMS 를 찾지 못했다");
  const out = {};
  for (const m of block[1].matchAll(/^ {4}"(\w+)": \{$([\s\S]*?)^ {4}\},$/gm)) {
    const parts = {};
    for (const p of m[2].matchAll(/^ {8}"(\w+)": \(([^)]*)\),/gm)) {
      const nums = p[2].split(",").map((v) => Number(v.trim()));
      if (nums.length === 3 && nums.every((v) => Number.isFinite(v))) parts[p[1]] = nums;
    }
    out[m[1]] = parts;
  }
  for (const team of Object.keys(TEAM_NAMES)) if (!out[team]?.uniform) throw new Error(`TEAMS 에서 ${team} 의 색을 읽지 못했다`);
  return out;
}

// 팀마다 가장 맑은 부위 (맑기 금 검사가 본다)
export function chromaOf(teams) {
  const out = {};
  for (const [team, parts] of Object.entries(teams)) {
    let top = null;
    for (const [k, rgb] of Object.entries(parts)) {
      const [L, C, h] = lch(rgb);
      if (!top || C > top.C) top = { part: k, name: PART_NAMES[k] ?? k, hex: toHex(rgb), L, C, h: ((h * 180) / Math.PI + 360) % 360 };
    }
    out[team] = top;
  }
  return out;
}

// 2026-10-10 판의 부위 색 (여기서부터 지금 색을 옮겼다. 맑기 금도 여기서 쟀다)
export const OLD = {
  wolf: { uniform: [0.21, 0.23, 0.28], pants: [0.18, 0.2, 0.24], band: [0.34, 0.39, 0.45], gloves: [0.07, 0.07, 0.08], boots: [0.08, 0.08, 0.09], belt: [0.09, 0.09, 0.1], gear: [0.11, 0.11, 0.12], vest: [0.14, 0.15, 0.17], helmet: [0.15, 0.16, 0.19], helmet_band: [0.08, 0.08, 0.09], cap: [0.09, 0.09, 0.11], lens: [0.32, 0.42, 0.46] },
  tiger: { uniform: [0.58, 0.46, 0.31], pants: [0.52, 0.41, 0.28], band: [0.5, 0.33, 0.22], gloves: [0.33, 0.25, 0.17], boots: [0.3, 0.22, 0.15], belt: [0.38, 0.3, 0.2], gear: [0.42, 0.35, 0.25], vest: [0.46, 0.4, 0.28], helmet: [0.54, 0.45, 0.32], helmet_band: [0.42, 0.35, 0.25], cap: [0.56, 0.46, 0.32], pack: [0.46, 0.4, 0.29] },
};
// 1, 2 편 무기 색 (blender/weapons_v1.py 의 tint 와 soldier_v1.py 의 RIFLE_COLORS). 맑기 금을 여기서도 쟀다.
// 연막탄의 노란 띠(C 77)는 뺀다. 눈에 띄라고 칠한 경고 띠라 '가라앉은 색' 의 본보기가 아니다
export const WEAPON = {
  "총 쇠": [0.42, 0.43, 0.46], "총 홈과 총구": [0.16, 0.16, 0.17], "개머리 호두나무": [0.5, 0.34, 0.24],
  "수류탄 국방색": [0.26, 0.3, 0.16], "연막탄 회녹색": [0.3, 0.36, 0.32], "안전핀 쇠": [0.6, 0.6, 0.62],
  "소총 쇠": [0.16, 0.16, 0.17], "소총 개머리": [0.33, 0.2, 0.11], "소총 폴리머": [0.08, 0.08, 0.08],
};

// 헬멧을 쓰고 조끼를 입은 모습에서 눈에 보이는 넓이 어림 (모자는 안 보인다). 맨팔, 얼굴, 소총은 팀 색이 아니다
export const AREA = { uniform: 0.3, pants: 0.22, helmet: 0.08, vest: 0.1, boots: 0.06, gear: 0.05, band: 0.02, gloves: 0.03, belt: 0.02, helmet_band: 0.02, cap: 0, lens: 0.01, pack: 0.05 };

// 부위가 군복 색을 얼마나 머금는가 (0~1). 천은 군복과 같은 물을 들이고, 가죽과 고무는 거의 들지 않는다.
// 30m 에서 보이는 평균 색의 맑기는 군복 한 자리가 아니라 팀 색이 칠해진 넓이 전체로 정해져서, 맑기 금을
// 넘지 않고도 이 몫으로 바탕과의 차이를 벌 수 있다 (2026-11-01, docs/화풍.md 3.3)
export const SOAK = { uniform: 1, pants: 0.95, band: 1, cap: 0.95, helmet: 0.9, vest: 0.85, pack: 0.85, lens: 0.9, gear: 0.3, belt: 0.3, helmet_band: 0.3, gloves: 0.25, boots: 0.25 };
// 장비(장갑, 군화, 허리띠, 띠와 주머니)는 군복이 밝아져도 따라 밝아지지 않는다. 옛 판처럼 짙게 두어야
// 군인이 한 가지 색 옷을 뒤집어쓴 것처럼 보이지 않는다 (2026-11-01 밝게 따라가게 했더니 잠옷 같았다)
export const KIT = ["gloves", "boots", "belt", "gear", "helmet_band"];

// 맑기를 낮춰 가며 화면에 낼 수 있는 색으로 맞춘다 (짙은 색은 맑기를 끝까지 올릴 수 없다)
export function inGamut([L, C, h]) {
  for (let c = C; c > 0.5; c -= 0.5) { const r = fromLch([L, c, h]); if (r.ok) return r.rgb; }
  return fromLch([L, 0, h]).rgb;
}

// 군복 색에서 부위 색을 만드는 규칙 (blender/soldier_v1.py 의 TEAMS 를 이렇게 만들었다):
// 밝기는 옛 판과 같은 비율로(capL 까지), 색상은 같은 각만큼 돌리고, 맑기는 옛 판의 비율과 '머금는 몫' 가운데
// 큰 쪽으로 하되 맑기 금(capC)을 넘지 않는다
// (soak 가 false 면 2026-11-01 아침까지 쓰던 옛 규칙. 그때 지어서 잰 판을 다시 셈할 때만 쓴다)
export function partsFrom(team, hex, capL = 60, capC = null, soak = true) {
  const old = OLD[team], U = lch(old.uniform), Un = lch(fromHex(hex));
  const kL = Un[0] / U[0], kC = Un[1] / U[1], cap = capC ?? Un[1], out = {};
  for (const [k, v] of Object.entries(old)) {
    if (k === "uniform") { out[k] = fromHex(hex); continue; }
    const [L, C, h] = lch(v);
    const want = soak ? Math.max(C * kC, (SOAK[k] ?? 0.5) * Un[1]) : C * kC;
    const L2 = Math.min(L * kL, capL, soak && KIT.includes(k) ? L : 999); // 장비는 군복이 밝아져도 따라 밝아지지 않는다
    out[k] = inGamut([L2, Math.min(want, cap), h + (Un[2] - U[2])]);
  }
  return out;
}

// 팀 색 부위만 넓이로 가중한 albedo (맨팔과 얼굴, 소총은 팀 색이 아니라 모형의 '더하는 값' 에 들어간다)
export function albedoOf(P) {
  const a = [0, 0, 0];
  let w = 0;
  for (const [k, v] of Object.entries(P)) { const ww = AREA[k] ?? 0; w += ww; for (let c = 0; c < 3; c++) a[c] += ww * toLinear(v[c]); }
  return a.map((v) => v / w);
}
