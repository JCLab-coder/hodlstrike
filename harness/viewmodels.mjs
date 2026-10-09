// 1인칭 무기 사진: 게임 안에서 무기 일곱을 차례로 꺼내 1인칭 화면을 찍는다. 무기 모양이나 viewOffset 을 바꿨을 때 돌린다.
//   cd harness && npm run viewmodels   # harness-output/viewmodels-<시각>/<무기 id>.png
// 시작 자리에서 북쪽 골목을 보고 서서, 숫자키와 G 로 무기를 바꾸고 꺼내는 틱이 다 지난 뒤 찍는다.
// 든 무기가 바라던 것이 아니거나 콘솔 오류가 있으면 실패한다.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { WEAPONS } from "../client/src/weapons.js";
import { launch, makeOutDir, openHarness, plan, startServer, table } from "./lib.mjs";

// 무기 id 와 그 무기를 드는 누름 (소총을 든 채 시작한다)
const STEPS = [
  ["rifle", []],
  ["sniper", [["slot", 1]]],
  ["pistol", [["slot", 2]]],
  ["knife", [["slot", 3]]],
  ["frag", [["slot", 4]]],
  ["flash", [["grenade"]]],
  ["smoke", [["grenade"]]],
];

const server = await startServer(5197);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("viewmodels");
const rows = [];
let failed = 0;
try {
  await openHarness(page, server.url);
  const spawn = plan.spawns[0];
  await page.evaluate(([x, y]) => window.__harness.placePlayer({ x, y, yaw: 0, pitch: -4 }), spawn.at);
  for (const [id, presses] of STEPS) {
    for (const [kind, n] of presses) {
      await page.evaluate(([kind, n]) => (kind === "slot" ? window.__harness.selectSlot(n) : window.__harness.cycleGrenade()), [kind, n]);
      await page.evaluate(() => window.__harness.step(1));
    }
    await page.evaluate((t) => window.__harness.step(t), (WEAPONS[id].drawTicks ?? 30) + 2);
    await page.evaluate(() => window.__harness.frame());
    const held = await page.evaluate(() => window.__harness.state().weapon.id);
    const file = `${id}.png`;
    await page.screenshot({ path: join(out, file) });
    const ok = held === id;
    if (!ok) failed++;
    rows.push([id, WEAPONS[id].name, held, ok ? "통과" : "실패", file]);
  }
} finally {
  await browser.close();
  server.stop();
}
if (consoleErrors.length) failed++;
writeFileSync(join(out, "결과.json"), JSON.stringify({ rows, consoleErrors }, null, 2));
console.log("\n" + table(["무기", "이름", "든 무기", "결과", "사진"], rows));
console.log(`콘솔 오류 ${consoleErrors.length}개${consoleErrors.length ? ": " + consoleErrors.join(" / ") : ""}`);
console.log(`사진: ${out}`);
process.exit(failed ? 1 : 0);
