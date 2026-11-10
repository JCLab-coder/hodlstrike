// 게임에 들어간 볕골을 눈높이 여덟 자리에서 찍는다 (기획서 2-2-6, 사람이 눈으로 볼 그림).
// 2-2-5 의 빛 그림(maplight)은 맵만 띄운 것이고, 이것은 게임 그대로다: 손과 총, 과녁 군인, 화면 숫자까지 들어 있다.
// 자리는 blender/preview_byeotgol.py 의 여덟 자리와 같아, 미리보기 → 세운 맵 → 빛 → 게임을 같은 자리에서 견줄 수 있다.
//
//   cd harness && npm run mapshots            # harness-output/mapshots-<시각>/
//   cd harness && npm run mapshots -- --doc   # docs/맵/게임_눈높이.png 에도 묶어 쓴다

import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { exitWith, launch, makeOutDir, openHarness, ROOT, startServer } from "./lib.mjs";
import { SHOTS } from "./mapview.mjs";

const DOC = process.argv.includes("--doc");
const out = makeOutDir("mapshots");
const server = await startServer(5319);
const { page, consoleErrors } = await launch();
try {
  await openHarness(page, server.url, { map: "byeotgol" });
  await page.evaluate(() => window.__harness.setShooting(false));
  // 첫 화면의 메뉴 판(#net)은 숨긴다: 맵을 보는 그림이다. 4-8 에서 메뉴 판이 커져 왼쪽 가운데로 오자 열 장 모두 맵의 한 쪽을 가렸다
  // (2026-11-10 4-10, 편 마무리가 다시 그린 그림에서 알았다). 손과 총, 군인, 화면 숫자는 그대로 둔다
  await page.addStyleTag({ content: "#net { display: none !important; }" });
  const files = [];
  for (const [name, x, y, yaw] of SHOTS) {
    await page.evaluate(([x, y, yaw]) => window.__harness.placePlayer({ x, y, yaw, pitch: -3 }), [x, y, yaw]);
    await page.evaluate(() => window.__harness.frame());
    const f = join(out, `${name}.png`);
    await page.screenshot({ path: f });
    files.push([f, name]);
  }
  if (DOC) {
    // tools/sheet.py 가 이름표를 달아 한 장으로 묶는다 (docs 의 다른 눈높이 그림과 같은 틀)
    const sheet = join(ROOT, "docs", "맵", "게임_눈높이.png");
    const args = [join(ROOT, "tools", "sheet.py"), sheet, "4", ...files.flatMap(([f, n]) => [f, n])];
    const r = spawnSync("python3", args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`그림 묶기 실패: ${r.stderr}`);
    console.log(`묶은 그림: ${sheet}`);
  }
  console.log(`눈높이 ${files.length}자리: ${out}`);
  console.log(consoleErrors.length ? `콘솔 오류 ${consoleErrors.length}개: ${consoleErrors.slice(0, 2).join(" / ")}` : "콘솔 오류 0");
  exitWith(consoleErrors.length ? 1 : 0, "콘솔 오류가 있다");
} finally {
  await page.close();
  server.stop();
}
