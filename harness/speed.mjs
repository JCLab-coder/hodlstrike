// 무기 무게 검사 (편 마무리에서 돈다). 목표는 docs/기획서.md '2-1 더함. 무기 무게와 칼 찌르기' 의 표.
// 개발 빌드 페이지에서(마우스 잠금은 하네스가 대신한다) 무기는 실제 숫자키로 바꾸고, 저격총 확대는 실제 오른쪽 클릭, 달리기는 실제 W
// 키로 한다. 하네스는 자리를 잡고(마당 서쪽, 동쪽을 봄) 몸의 위치를 읽는 데에만 쓴다. 가속이 끝난 뒤 같은 거리(출발점에서 3m 부터
// 7m 까지, 4m)를 지나는 데 걸린 실제 시간으로 빠르기를 잰다.
//
//   cd harness && npm run speed
//   cd harness && npm run speed -- --client <다른 폴더>/client --label 고치기전

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import * as CONFIG from "../client/src/config.js";
import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, startServer, table, VIEWPORT } from "./lib.mjs";
import { place, SPOTS } from "./spots.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CX = VIEWPORT.width / 2;
const CY = VIEWPORT.height / 2;

// 기획서 표: '칼, 권총', '소총', '저격총', '저격총을 확대한 채' 줄의 배율
function readTable() {
  const md = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const from = md.indexOf("#### 2-1 더함. 무기 무게와 칼 찌르기");
  if (from < 0) throw new Error("기획서에 무기 무게 표가 없다");
  const rows = md.slice(from).split("\n").filter((l) => l.startsWith("| ")).slice(1);
  const mult = (test) => Number(/([\d.]+)배/.exec(rows.find((l) => test(l.split("|")[1].trim())).split("|")[2])[1]);
  const knife = mult((n) => n.startsWith("칼, 권총"));
  return { knife, pistol: knife, rifle: mult((n) => n === "소총"), sniper: mult((n) => n === "저격총"), scoped: mult((n) => n === "저격총을 확대한 채") };
}

const CASES = [
  { id: "knife", label: "칼 (3)", keys: ["Digit3"] },
  { id: "pistol", label: "권총 (2)", keys: ["Digit2"] },
  { id: "rifle", label: "소총 (처음 무기)", keys: [] },
  { id: "sniper", label: "저격총 (1)", keys: ["Digit1"] },
  { id: "scoped", label: "저격총 확대 (1, 오른쪽 클릭)", keys: ["Digit1"], scope: true },
];

async function runCase(browser, url, c) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  await page.goto(`${url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
  await liveGpu(page);
  await page.evaluate((spot) => {
    const h = window.__harness;
    h.pause();
    h.setShooting(false);
    h.resetTargets();
    h.placePlayer(spot); // 동쪽 큰길에서 북쪽을 본다, 앞이 30m 트였다 (첫 블록 마당 1.0, 2.5. harness/spots.mjs 의 run)
    h.step(10);
    h.resume();
  }, place(SPOTS.run));
  await page.mouse.click(CX, CY);
  await sleep(500);
  for (const k of c.keys) {
    await page.keyboard.press(k, { delay: 90 });
    await sleep(1300);
  }
  if (c.scope) {
    await page.mouse.down({ button: "right" });
    await sleep(60);
    await page.mouse.up({ button: "right" });
    await sleep(400);
  }
  const held = await page.evaluate(() => ({ id: window.__harness.state().weapon.id, scoped: window.__harness.state().weapon.scoped, x: window.__harness.state().player.x, y: window.__harness.state().player.y }));
  await page.keyboard.down("KeyW");
  const track = [];
  const t0 = Date.now();
  // 간 거리로 잰다 (첫 블록에서는 동쪽으로 달려 x 만 보았다. 볕골 동쪽 큰길에서는 북쪽으로 달린다)
  while (Date.now() - t0 < 3000) {
    const p = await page.evaluate(() => ({ x: window.__harness.state().player.x, y: window.__harness.state().player.y }));
    const gone = Math.hypot(p.x - held.x, p.y - held.y);
    track.push([performance.now(), gone]);
    if (gone > 7.5) break;
    await sleep(4);
  }
  await page.keyboard.up("KeyW");
  await page.close();
  // 3m, 7m 를 지난 때 (사이 값으로)
  const cross = (d) => {
    const goal = d;
    for (let i = 1; i < track.length; i++)
      if (track[i][1] >= goal) {
        const [ta, xa] = track[i - 1];
        const [tb, xb] = track[i];
        return ta + ((goal - xa) / (xb - xa || 1)) * (tb - ta);
      }
    return NaN;
  };
  const seconds = (cross(7) - cross(3)) / 1000;
  return { ...c, held, seconds, speed: 4 / seconds };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("speed");
  const T = readTable();
  const server = await startServer(5306, CLIENT_DIR);
  const browser = await launchLive();
  const rows = [];
  const checks = [];
  try {
    for (const c of CASES) {
      const r = await runCase(browser, server.url, c);
      const want = CONFIG.MOVE.runSpeed * T[c.id];
      const wantId = c.id === "scoped" ? "sniper" : c.id;
      const ok = r.held.id === wantId && r.held.scoped === !!c.scope && Math.abs(r.speed - want) <= want * 0.03;
      rows.push([c.label, `${T[c.id]}배 (${want.toFixed(2)}m/s)`, `${r.seconds.toFixed(3)}초`, `${r.speed.toFixed(2)}m/s`, `${(r.speed / CONFIG.MOVE.runSpeed).toFixed(3)}배`, `${r.held.id}${r.held.scoped ? " 확대" : ""}`]);
      checks.push({ label: `${c.label}: 4m 를 ${want.toFixed(2)}m/s 로 (3% 안)`, ok, got: `${r.speed.toFixed(2)}m/s (${r.seconds.toFixed(3)}초, 든 무기 ${r.held.id}${r.held.scoped ? " 확대" : ""})` });
    }
  } finally {
    await browser.close();
    server.stop();
  }
  console.log(`무기 무게 (${CLIENT_DIR}, 달리기 ${CONFIG.MOVE.runSpeed}m/s 기준)`);
  console.log(table(["든 무기", "표", "4m 에 걸린 시간", "잰 빠르기", "배", "든 것"], rows));
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  writeFileSync(join(out, `${LABEL}-결과.json`), JSON.stringify({ rows, checks }, null, 1));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
