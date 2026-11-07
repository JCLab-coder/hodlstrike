// 발 미끄러짐 (기획서 3-6, docs/하네스.md 49.7): 다른 사람의 군인이 걷고, 뛰고, 앉아 걸을 때 땅에 닿은 발이 미끄러진 거리가 몸이 간 거리의
// 10% 이하인가. 개발 빌드의 하네스 통로 strideProbe(걸음) 이 다른 사람 그림과 같은 길(view/peers.js 의 createPeers)로 군인 하나를
// 그 걸음의 빠르기(수치표의 MOVE, 소총을 든 무게)로 1/60초씩 8초 옮기며, 발마다 발목과 발가락 가운데 낮은 점(그 발이 땅에 닿은 점)의
// 월드 자리를 장마다 읽는다. 두 발 가운데 낮은 발이 그 판의 가장 낮은 높이에서 3cm 안이면 '닿음' 으로 보고, 닿은 채로 이어지는 장 사이
// 그 점의 수평 이동을 더한다. 닿은 장이 30 넘게 있어야 잰 것으로 친다.
// 재는 법을 고친 것 (2026-11-07): 처음에는 발목만 보아 발가락으로 땅을 차는 동안 발목이 들리는 것을 미끄러짐으로 셌고, 처음 4초는
// 뛰기의 닿은 장이 23장뿐이라 8초로 늘렸다. 금(10%)은 그대로다. 배포 빌드 영상은 synclive.mjs.
//
//   cd harness && npm run stride

import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, launchLive, makeOutDir, ROOT, startServer, table, VIEWPORT } from "./lib.mjs";

const GOLD = { slide: 0.1 };
const GAITS = [["walk", "Shift 로 천천히 걷기"], ["run", "뛰기 (그냥 걷기)"], ["crouch_walk", "앉아 걷기"]];

const out = makeOutDir("stride");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const server = await startServer(5361);
const browser = await launchLive();
const record = { gold: GOLD, gaits: {} };
try {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.goto(`${server.url}?harness=1`, { timeout: 120_000 });
  await page.waitForFunction(() => window.__harness, null, { timeout: 120_000 });
  const has = await page.evaluate(() => typeof window.__harness.strideProbe === "function");
  for (const [gait, label] of GAITS) {
    if (!has) {
      row(`발 미끄러짐: ${label}`, "못 잼 (하네스 통로에 strideProbe 가 없다)", `${GOLD.slide * 100}% 이하`, false);
      continue;
    }
    const r = await page.evaluate((g) => window.__harness.strideProbe(g, { seconds: 8 }), gait);
    record.gaits[gait] = r;
    if (r.error) {
      row(`발 미끄러짐: ${label}`, `못 잼 (${r.error})`, `${GOLD.slide * 100}% 이하`, false);
      continue;
    }
    row(`발 미끄러짐: ${label} (${r.speed.toFixed(2)}m/s, ${r.seconds}초)`, `${(r.slide * 100).toFixed(1)}% (닿은 채 미끄러진 ${r.slid.toFixed(2)}m / 간 거리 ${r.walked.toFixed(2)}m, 닿은 장 ${r.contact})`, `${GOLD.slide * 100}% 이하`, r.contact > 30 && r.slide <= GOLD.slide);
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  server.stop();
}
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
