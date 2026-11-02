// 빛 굽기 검사 (기획서 2-2-5): 구운 라이트맵이 제대로 들어갔는지 실제 크롬에서 잰다.
// Blender 렌더가 아니라 게임이 쓰는 길(three.js + glb + 라이트맵)로 재는 것이 요점이다.
//  - 맵만 띄운 화면에서 라이트맵을 켠 판과 끈 판을 같은 자리에서 찍어 나란히 남긴다.
//  - 숫자는 담 면마다 라이트맵을 찍어 본다: 해를 받는 담과 그늘진 담의 밝기 차이, 같은 담 면 안에서 튀는 밝기,
//    담 아래 구석이 어두워지는 정도, 라이트맵 한 텍셀이 몇 cm 인지, 이웃한 면이 라이트맵에서 이어져 있는지.
// 목표는 docs/맵.md 3.9 의 '빛 굽기 목표' 표에서 읽는다.
//
//   cd harness && npm run maplight              # 표 출력, 그림은 harness-output/maplight-<시각>/
//   cd harness && npm run maplight -- --doc     # docs/맵/빛_*.png 에도 쓴다
//   cd harness && npm run maplight -- <다른.glb>  # 라이트맵 끈 판을 재 본다

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { glbArg, openMap, readTargets, SHOTS, SUN } from "./mapview.mjs";

const GLB = glbArg(process.argv.slice(2));
const DOC = join(ROOT, "docs", "맵.md");

const T = readTargets(readFileSync(DOC, "utf8"), "빛 굽기 목표");

// 실내 칸 (배치의 'o') 을 사각형으로. 실내를 향한 담 면의 밝기를 따로 재는 데 쓴다 (docs/맵.md 3.9, 3.15)
const plan = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const indoorRects = [];
if (plan.layout) {
  const S = plan.module;
  const H = plan.size[1];
  plan.layout.forEach((line, r) => [...line].forEach((ch, c) => {
    if (ch === "o") indoorRects.push([c * S, H - (r + 1) * S, (c + 1) * S, H - r * S]);
  }));
}

const out = makeOutDir("maplight");
const { page, gpu, hasLight, shoot, close } = await openMap(GLB, 5184);
const chan = hasLight ? await page.evaluate(() => window.__lightChannel) : 0;
let m = hasLight ? await page.evaluate(([s, c, rr]) => window.__measure(s, c, rr), [SUN, chan, indoorRects]) : null;
if (!hasLight) {
  // 라이트맵을 끈 판: 어디나 같은 밝기인 1픽셀 라이트맵으로 같은 검사를 돌린다
  await page.evaluate(() => window.__flat());
  m = await page.evaluate(([s, rr]) => window.__measure(s, 0, rr), [SUN, indoorRects]);
} else {
  console.log(`라이트맵이 쓰는 UV: ${chan}번 (glb 가 적어 둔 값). 잰 이음 ${m.seams}개`);
}

for (const on of [true, false]) {
  await page.evaluate((v) => window.__setLight(v), on);
  for (const [name, x, y, yaw] of SHOTS) await shoot(x, y, yaw, join(out, `${on ? "켠" : "끈"}_${name}.png`));
}
await close();

const rows = [];
let failed = 0;
const check = (label, value, t, unit = "", digits = 2) => {
  const ok = Number.isFinite(value) && (t.min === null || value >= t.min - 1e-9) && (t.max === null || value <= t.max + 1e-9);
  if (!ok) failed++;
  const range = t.min !== null && t.max !== null ? `${t.min}~${t.max}${unit}` : t.max !== null ? `${t.max}${unit} 이하` : `${t.min}${unit} 이상`;
  rows.push([label, Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : "없음", range, ok ? "통과" : "넘음"]);
};
console.log(`빛 굽기 검사: ${relative(ROOT, GLB)} (${gpu}), 라이트맵 ${hasLight ? `있음 ${m.lmW}px` : "없음 (고른 밝기 1px 로 재기)"}, 담 면 ${m.faces}개`);
check("해를 받는 담 / 그늘진 담 밝기", m ? m.lit / m.dark : NaN, T.light_contrast, "배");
check("이웃한 같은 평면 두 면이 라이트맵에서 끊긴 몫", m ? m.seam : NaN, T.light_seam, "%", 1);
check("담 아래 / 담 가운데 밝기", m ? m.low / m.mid : NaN, T.light_corner, "배");
check("실내 담 / 바깥 그늘진 담 밝기", m ? m.indoor / m.dark : NaN, T.light_indoor, "배");
if (m) rows.at(-1)[1] += ` (실내 면 ${m.indoorFaces}개)`;
check("라이트맵 한 텍셀", m ? m.texelCm : NaN, T.light_texel, "cm", 1);
console.log(table(["잰 것", "값", "목표 (docs/맵.md 3.9)", "결과"], rows));
console.log(`\n그림: ${out} (켠_*.png, 끈_*.png)`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ gpu, hasLight, m, rows }, null, 2));
exitWith(failed ? 1 : 0, "빛 굽기가 목표 밖이다");
