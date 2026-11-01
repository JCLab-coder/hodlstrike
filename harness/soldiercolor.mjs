// 두 팀 군복 색 고르기 (검사가 아니라 고를 때 쓰는 도구. docs/하네스.md 15장)
//
// soldiers.mjs 가 볕골의 바탕 다섯 자리에서 잰 값으로 '군복 albedo -> 30m 에서 보이는 평균 색' 모형을 맞추고,
// 아무 군복 색이나 넣어 바탕과의 ΔE 와 두 팀 사이의 ΔE 를 어림한다. 금(docs/화풍.md 의 '30m 군인 목표' 와
// '군복 맑기 금' 표)을 함께 넘을 수 있는 짝이 있는지 훑어보려고 만들었다. 브라우저를 열지 않는다.
//
//   npm run soldiercolor                                # 모형이 잰 값을 얼마나 맞히는지, 맑기 금, 되는 짝, 지금 색
//   node soldiercolor.mjs --teams '#5b2b2e' '#3f7fa4'   # 두 군복 색에서 TEAMS 부위 색을 만들어 적는다
//
// 모형: 보이는 색(선형) = 자리의 빛 x 팀 색 부위의 albedo + 팀 색이 아닌 것(맨팔, 얼굴, 소총)의 몫.
// 자리마다 채널마다 기울기(빛) 하나와 더하는 값 하나다. 지어서 잰 판들(모래빛, 벽돌빛, 진홍, 짙은 흙빛, …)로
// 최소제곱으로 맞춘다. 잰 판에서 멀리 떨어진 색은 더하는 값이 음수로 내려가 엉뚱한 색이 나올 수 있다.
// 여유를 두고 고르고, 마지막 판정은 언제나 soldiers.mjs 가 실제로 지어서 잰 값으로 한다 (흙빛이 되는지도 그렇게 쟀다).
import { ROOT, table } from "./lib.mjs";
import { albedoOf, chromaOf, dE, fromHex, fromLch, labOf, lch, OLD, partsFrom, readTeams, TEAM_NAMES, toHex, toLinear, toSrgb, WEAPON } from "./teamcolors.mjs";

const lin = (h) => fromHex(h).map(toLinear);
const deg = (d) => (d * Math.PI) / 180;
const worst = (xs) => Math.min(...xs);
const hueOf = (rgb) => (((lch(rgb)[2] * 180) / Math.PI + 360) % 360).toFixed(0);

// soldiers.mjs 가 잰 값 (30m 크기에서 군인 픽셀의 평균 색). 바탕은 어느 판에서나 같은 자리라 한 번만 적는다
const SPOTS = ["해 받는 담", "그늘 진 담", "돌 (우물터)", "트인 길 바닥", "지붕 덮인 골목"];
const BG = ["#55422f", "#86715a", "#56493b", "#68594a", "#150f0a"].map((h) => labOf(lin(h)));
const MEAS = [
  { when: "2026-10-10 판 (모래빛, 짙은 남색)", uni: { tiger: "#947650", wolf: "#363b47" }, orig: true, tiger: ["#8c836f", "#575349", "#6b6555", "#8b826f", "#5d584c"], wolf: ["#3d4655", "#353b46", "#2b3341", "#3f4755", "#2d3542"] },
  { when: "2026-11-01 중간 판 (벽돌빛, 강청빛)", uni: { tiger: "#9c4a52", wolf: "#226a93" }, capC: 22, tiger: ["#845f6b", "#624752", "#634653", "#845f6b", "#5b424d"], wolf: ["#40637d", "#30516b", "#274c69", "#41647d", "#244865"] },
  { when: "2026-11-01 분홍 판 (진홍, 강청빛)", uni: { tiger: "#8b0032", wolf: "#2a6f96" }, tiger: ["#793f5b", "#5d364a", "#582f46", "#7a415c", "#522c43"], wolf: ["#4d738a", "#365f7a", "#2e5a78", "#4e7389", "#2a5572"] },
  // 흙빛으로 되는지 보려고 한 판 더 지어 쟀다 (짙은 흙빛). 바탕 다섯 가운데 가장 나쁜 값 9.4 로, 모래빛(11.5)보다도 나빴다
  { when: "2026-11-01 시험 판 (짙은 흙빛)", uni: { tiger: "#4a3a26", wolf: "#2a6f96" }, tiger: ["#52514b", "#3a3a37", "#47494b", "#53514c", "#3b3c39"], wolf: ["#4d738a", "#365f7a", "#2e5a78", "#4e7389", "#2a5572"] },
  // 맑기 금 아래에서 '짙은 적갈 + 짙은 강철빛 남색' 을 먼저 시험한 판. 둘 다 짙어 바탕과도(13.4) 서로도(15.1) 못 갈렸다
  { when: "2026-11-01 시험 판 (짙은 적갈, 짙은 강철남)", uni: { tiger: "#592c25", wolf: "#2a4f65" }, capC: 26.5, tiger: ["#5e4649", "#433537", "#423a3f", "#5c4447", "#403337"], wolf: ["#3a5367", "#304455", "#273e52", "#3c5466", "#263c4f"] },
  // 여기부터는 새 부위 규칙(천은 군복 물을 먹고 장비는 짙게. teamcolors.mjs 의 SOAK, KIT)으로 지었다
  { when: "2026-11-01 고친 판 (짙은 벽돌빛, 강철빛)", uni: { tiger: "#642b35", wolf: "#4f99ba" }, capC: 27.5, soak: true, tiger: ["#63414e", "#49363e", "#442f3c", "#64424f", "#44303b"], wolf: ["#4f7b8f", "#396982", "#316580", "#507b8e", "#2c607c"] },
];
const albedoAt = (m, team) => (m.orig ? albedoOf(OLD[team]) : albedoOf(partsFrom(team, m.uni[team], 60, m.capC ?? null, m.soak === true)));
// 자리마다 채널마다 보이는 색 = k x albedo + f. 잰 판들로 최소제곱 (k 는 그 자리의 빛, f 는 팀 색이 아닌 몫)
const FIT = {};
for (const team of ["tiger", "wolf"]) {
  FIT[team] = SPOTS.map((_, i) => [0, 1, 2].map((c) => {
    const xs = MEAS.map((m) => albedoAt(m, team)[c]), ys = MEAS.map((m) => lin(m[team][i])[c]), n = xs.length;
    const sx = xs.reduce((a, b) => a + b, 0), sy = ys.reduce((a, b) => a + b, 0);
    const k = (n * xs.reduce((a, b, j) => a + b * ys[j], 0) - sx * sy) / (n * xs.reduce((a, b) => a + b * b, 0) - sx * sx);
    return { k, f: (sy - k * sx) / n };
  }));
}
const seen = (team, hex, capC) => {
  const a = albedoOf(partsFrom(team, hex, 60, capC));
  return FIT[team].map((sp) => sp.map((p, c) => Math.max(0, Math.min(1, p.k * a[c] + p.f))));
};
const bgDeltas = (team, hex, capC) => seen(team, hex, capC).map((p, i) => dE(labOf(p), BG[i]));

// --teams: 군복 색 둘에서 부위 색을 만들어 적는다 (blender/soldier_v1.py 의 TEAMS 에 그대로 넣는다)
const teamsAt = process.argv.indexOf("--teams");
if (teamsAt > 0) {
  const [tigerHex, wolfHex] = process.argv.slice(teamsAt + 1, teamsAt + 3);
  const capC = Number(process.argv[teamsAt + 3] ?? 26.5);
  for (const [team, hex] of [["wolf", wolfHex], ["tiger", tigerHex]]) {
    console.log(`    "${team}": {  # ${TEAM_NAMES[team]} 군복 ${hex}, 맑기 금 ${capC}`);
    for (const [k, rgb] of Object.entries(partsFrom(team, hex, 60, capC))) {
      const r = rgb.map((v) => Math.round(v * 1000) / 1000);
      console.log(`        "${k}": (${r.join(", ")}),`.padEnd(46) + `# ${toHex(r)} L${lch(r)[0].toFixed(1)} C${lch(r)[1].toFixed(1)} h${hueOf(r)}`);
    }
  }
  process.exit(0);
}

// 1) 모형이 잰 값을 얼마나 맞히는가
const fit = [];
for (const m of MEAS) for (const team of ["tiger", "wolf"]) {
  const pred = seen(team, m.uni[team], m.capC ?? null).map((p) => toHex(p.map(toSrgb)));
  const err = pred.map((h, i) => dE(labOf(lin(h)), labOf(lin(m[team][i]))));
  fit.push([m.when, TEAM_NAMES[team], pred.join(" "), m[team].join(" "), `${Math.max(...err).toFixed(1)}`]);
}
console.log("모형과 잰 값 (30m 에서 보이는 평균 색, 자리 다섯)");
console.log(table(["판", "팀", "모형", "잰 값", "가장 큰 차이 ΔE"], fit));

// 2) 맑기 금이 어디서 나왔는가 (1, 2 편의 옛 군복과 무기 색 가운데 가장 맑은 것)
const chromaRows = [];
for (const [team, parts] of Object.entries(OLD)) for (const [k, rgb] of Object.entries(parts)) chromaRows.push([`옛 ${TEAM_NAMES[team]} ${k}`, toHex(rgb), lch(rgb)[1]]);
for (const [k, rgb] of Object.entries(WEAPON)) chromaRows.push([`무기 ${k}`, toHex(rgb), lch(rgb)[1]]);
chromaRows.sort((a, b) => b[2] - a[2]);
console.log("\n맑기 금을 잰 곳 (1, 2 편에서 가장 맑은 다섯)");
console.log(table(["것", "색", "맑기 C"], chromaRows.slice(0, 5).map((r) => [r[0], r[1], r[2].toFixed(1)])));

// 3) 맑기 금 아래에서 세 금을 함께 넘는 짝 찾기
const capC = Number(process.argv[2] ?? 28), [tigerMin, wolfMin, teamsMin] = [18, 18, 30];
const grid = (team, lo, hi) => {
  const out = [];
  for (let L = 16; L <= 60; L += 2) for (let C = 10; C <= capC; C += 2) for (let h = lo; h <= hi; h += 5) {
    const r = fromLch([L, C, deg(h)]);
    if (!r.ok) continue;
    const hex = toHex(r.rgb);
    out.push({ hex, L, C, h, bg: worst(bgDeltas(team, hex, capC)), s: seen(team, hex, capC) });
  }
  return out;
};
const T = grid("tiger", 0, 60), W = grid("wolf", 200, 290);
let best = null;
for (const t of T) {
  if (t.bg < tigerMin) continue;
  for (const w of W) {
    if (w.bg < wolfMin) continue;
    const x = worst(t.s.map((p, i) => dE(labOf(p), labOf(w.s[i]))));
    const m = Math.min(t.bg - tigerMin, w.bg - wolfMin, x - teamsMin);
    if (!best || m > best.m) best = { m, t, w, x };
  }
}
console.log(`\n맑기 C ${capC} 아래에서 세 금(적호 바탕 ${tigerMin}, 청랑 바탕 ${wolfMin}, 두 팀 ${teamsMin})을 가장 여유 있게 넘는 짝 (어림)`);
console.log(table(["팀", "군복", "L C h", "바탕 가장 나쁨", "두 팀 가장 나쁨", "금까지 여유"], [
  [TEAM_NAMES.tiger, best.t.hex, `L${best.t.L} C${best.t.C} h${best.t.h}`, best.t.bg.toFixed(1), best.x.toFixed(1), best.m.toFixed(1)],
  [TEAM_NAMES.wolf, best.w.hex, `L${best.w.L} C${best.w.C} h${best.w.h}`, best.w.bg.toFixed(1), best.x.toFixed(1), best.m.toFixed(1)],
]));
if (best.m < 0) console.log("여유가 음수면 모형으로는 세 금을 함께 넘을 수 없다는 뜻이다. 그래도 실제로 지어서 재 본다 (모형은 ΔE 몇까지 틀린다).");

// 4) 지금 색 (blender/soldier_v1.py 의 TEAMS)
const teams = readTeams(), top = chromaOf(teams);
const now = { tiger: toHex(teams.tiger.uniform), wolf: toHex(teams.wolf.uniform) };
const nowSeen = { tiger: seen("tiger", now.tiger, capC), wolf: seen("wolf", now.wolf, capC) };
const t5 = bgDeltas("tiger", now.tiger, capC), w5 = bgDeltas("wolf", now.wolf, capC);
const x5 = nowSeen.tiger.map((p, i) => dE(labOf(p), labOf(nowSeen.wolf[i])));
console.log(`\n지금 색 (blender/soldier_v1.py 의 TEAMS. 적호 ${now.tiger}, 청랑 ${now.wolf})`);
console.log(table(["보는 것 (어림)", ...SPOTS, "가장 나쁨"], [
  ["적호와 바탕", ...t5.map((v) => v.toFixed(1)), worst(t5).toFixed(1)],
  ["청랑과 바탕", ...w5.map((v) => v.toFixed(1)), worst(w5).toFixed(1)],
  ["두 팀 사이", ...x5.map((v) => v.toFixed(1)), worst(x5).toFixed(1)],
]));
console.log(table(["팀", "가장 맑은 부위", "맑기 C"], Object.entries(top).map(([k, v]) => [TEAM_NAMES[k], `${v.name} ${v.hex}`, v.C.toFixed(1)])));
console.log(`잰 값은 ${ROOT}/harness-output/soldiers-*/결과.json 에 있다. 판정은 언제나 soldiers.mjs 가 한다.`);
