// 총알 구멍이 거리마다 몇 픽셀로 보이는지 재기: 재질(돌, 나무, 쇠) 셋 x 거리(3, 6, 10m) 셋. 재는 방법은 harness/holelib.mjs.
// 상한 검사는 verify.mjs 의 '맞은 자리' 단계가 커밋마다 한다. 구멍 그림이나 크기를 바꿨을 때 이것으로 표와 사진을 본다.
//   cd harness && npm run holes                                   # harness-output/holes-<시각>/
//   cd harness && npm run holes -- --before ../harness-output/holes-<앞 판> [--before ...]   # 앞 판들과 나란히 (비교.png, 비교 표)

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DISTANCES, HOLE_LIMITS, MATERIALS, judgeHoles, limitsAt, measureHoleSizes, setupPanels } from "./holelib.mjs";
import { exitWith, launch, makeOutDir, openHarness, startServer, table } from "./lib.mjs";

const NAMES = { stone: "돌 (모래벽)", wood: "나무", metal: "쇠" };
// --before 를 여러 번 주면 그 차례대로 앞 판들 (가장 오래된 것부터)
const beforeDirs = process.argv.flatMap((a, i) => (a === "--before" ? [process.argv[i + 1]] : []));
const befores = beforeDirs.map((dir) => ({ dir, res: JSON.parse(readFileSync(join(dir, "결과.json"), "utf8")).res, size: null }));
const server = await startServer(5190);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("holes");
let res;
try {
  await openHarness(page, server.url);
  const panels = await setupPanels(page);
  if (!panels.every((p) => p.found)) throw new Error("맵에서 시험 판의 재질을 찾지 못했다");
  res = await measureHoleSizes(page);
  // 사진: 재질 x 거리 (가운데 64px 를 4배로)
  const grid = (r, title) => `<div style="font:16px sans-serif;color:#eee;margin:6px 0">${title}</div><div style="display:grid;grid-template-columns:120px repeat(${DISTANCES.length}, 256px);gap:4px;color:#eee;font:14px sans-serif">
    <div></div>${DISTANCES.map((d) => `<div>${d}m</div>`).join("")}
    ${MATERIALS.map((m) => `<div>${NAMES[m]}</div>${DISTANCES.map((d) => `<div><img src="${r[m][d].crop}" width="256" height="256" style="image-rendering:pixelated;display:block"><div>보이는 ${r[m][d].visibleD.toFixed(1)}px, 어두운 ${r[m][d].darkD.toFixed(1)}px</div></div>`).join("")}`).join("")}</div>`;
  await page.setViewportSize({ width: 1000, height: 1000 });
  await page.setContent(`<body style="margin:8px;background:#222">${grid(res, "구멍 (화면 가운데 64px 를 4배로)")}</body>`);
  await page.screenshot({ path: join(out, "구멍.png"), fullPage: true });
  if (befores.length) {
    const all = [...befores.map((x, i) => ({ res: x.res, title: `${i + 1}판: ${x.dir.split("/").pop()}` })), { res, title: `${befores.length + 1}판: 이번` }];
    await page.setViewportSize({ width: all.length * 920, height: 1000 });
    await page.setContent(`<body style="margin:8px;background:#222;display:flex;gap:16px">${all.map((x) => `<div>${grid(x.res, x.title)}</div>`).join("")}</body>`);
    await page.screenshot({ path: join(out, "비교.png"), fullPage: true });
  }
} finally {
  await browser.close();
  server.stop();
}
writeFileSync(join(out, "결과.json"), JSON.stringify({ res, limits: HOLE_LIMITS, consoleErrors }, null, 2));
const rows = MATERIALS.flatMap((m) => DISTANCES.map((d) => [NAMES[m], `${d}m`, `${res[m][d].visibleD.toFixed(1)}px (${res[m][d].visible})`, `${res[m][d].darkD.toFixed(1)}px (${res[m][d].dark})`, `${res[m][d].hole?.size ?? "-"}m`]));
console.log("\n" + table(["재질", "거리", "보이는 지름 (픽셀 수)", "어두운 가운데 지름 (픽셀 수)", "구멍 한 변"], rows));
if (befores.length) {
  const cell = (r, m, d) => `${r[m][d].visibleD.toFixed(1)} / ${r[m][d].darkD.toFixed(1)}`;
  const cmp = MATERIALS.flatMap((m) => DISTANCES.map((d) => [NAMES[m], `${d}m`, `${limitsAt(d).visible.map((v) => v.toFixed(1)).join("~")} / ${limitsAt(d).dark.map((v) => v.toFixed(1)).join("~")}`, ...befores.map((x) => cell(x.res, m, d)), cell(res, m, d)]));
  console.log("\n앞 판들과 견줌 (보이는 지름 / 어두운 가운데, px)\n" + table(["재질", "거리", "기준", ...befores.map((_, i) => `${i + 1}판`), `${befores.length + 1}판 (이번)`], cmp));
}
const fails = judgeHoles(res).filter((c) => !c.ok);
console.log(fails.length ? "\n기준 밖:\n- " + fails.map((c) => `${c.label}: ${c.got}`).join("\n- ") : "\n모두 기준 안 (HOLE_LIMITS)");
console.log(`콘솔 오류 ${consoleErrors.length}개`);
console.log(`결과: ${out}`);
exitWith(consoleErrors.length ? 1 : 0, "콘솔 오류가 있다");
