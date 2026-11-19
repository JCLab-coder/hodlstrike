// 실제 크롬(배포 빌드)과 서버가 같은 입력에 틱마다 같은 상태인가 (기획서 3-11 에서 더함, docs/하네스.md 49.11).
// 화면의 확인된 판은 서버가 알려 준 입력 차례대로 다시 돌린 판이다 (shared/net/predict.js). snap 마다 그 판의 상태 지문을 서버의
// 지문과 견준다. 배포 빌드에도 있는 화면 기록(data-sim-check: 견준 수와 다른 수, 사람에게는 보이지 않는다)으로 읽는다.
// 실제 크롬(화면 없는 크롬, 그래픽 카드로 그린다)에서 배포 빌드로 방을 만들어 1분 논다: 걷고, 뛰고, Shift 로 걷고, 앉고, 뛰어오르고,
// 시점을 돌리고(위아래도), 소총을 연사하고, 권총을 쏘고, 칼을 휘두르고 찌르고, 수류탄 셋(천둥, 번개, 안개)을 던진다 (크롬 안으로 넣는
// 키와 마우스). 금: 견준 snap 1,000 넘게, 다른 것 0.
//  서버: 기본은 이 맥에서 띄운 서버 (하네스의 Node). --seoul 이면 서울 게임 서버 (Node 18, 배포된 판. 먼저 server/deploy/deploy.mjs).
// 3-1 의 simsync 는 클라이언트 쪽 sim 과 서버를 모두 같은 Node(같은 V8)로 돌려 엔진마다 다른 수학 함수를 잡지 못했다.
//
//   cd harness && npm run enginesync
//   cd harness && npm run enginesync -- --seoul

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";
import { useUnlisted } from "./unlisted.mjs";

const SEOUL = process.argv.includes("--seoul");
const GOLD = { checked: 1000, mismatch: 0 };
const SENS = 0.0022;
const out = makeOutDir("enginesync");
const rows = [];
const remote = SEOUL ? await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href) : null;
if (remote) await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
const mask = (t) => (remote ? remote.mask(String(t)) : String(t));
const row = (name, value, gold, ok) => rows.push({ name, value: mask(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let base;
let server = null;
if (SEOUL) base = remote.pageUrl();
else {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-enginesync-"));
  await build(CLIENT, dist);
  server = spawn(process.execPath, [join(ROOT, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
  });
  base = `http://127.0.0.1:${port}/`;
}

const browser = await launchLive();
const errors = [];
const record = { seoul: SEOUL, node: process.versions.node };
try {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base, { timeout: 60_000 });
  record.gpu = await liveGpu(page);
  record.chrome = await page.evaluate(() => navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0]);
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  await page.click("#nick");
  await page.keyboard.type("엔진", { delay: 30 });
  await page.click("#make-room");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  await page.mouse.click(mouse.x, mouse.y);
  await page.waitForFunction(() => !!document.pointerLockElement);
  const look = async (dx, dy) => {
    for (let k = 0; k < 8; k++) {
      mouse.x = Math.max(20, Math.min(VIEWPORT.width - 20, mouse.x + dx / 8));
      mouse.y = Math.max(20, Math.min(VIEWPORT.height - 20, mouse.y + dy / 8));
      await page.mouse.move(mouse.x, mouse.y);
      await wait(16);
    }
  };
  const hold = async (keys, ms) => {
    for (const k of keys) await page.keyboard.down(k);
    await wait(ms);
    for (const k of [...keys].reverse()) await page.keyboard.up(k);
  };
  const fire = async (ms) => {
    await page.mouse.down();
    await wait(ms);
    await page.mouse.up();
  };
  const t0 = Date.now();
  // 한 바퀴: 걷기와 시점, 연사, 권총, 칼, 수류탄 셋. 1분이 될 때까지 되풀이
  while (Date.now() - t0 < 60_000) {
    await hold(["w"], 600);
    await look(140, -40);
    await hold(["w", "a"], 500);
    await hold(["Shift", "s"], 500);
    await hold(["c", "d"], 500);
    await hold([" "], 120);
    await wait(500);
    await look(-90, 60);
    await page.keyboard.press("1");
    await wait(400);
    await fire(700); // 연사 (반동, 퍼짐)
    await look(30, -30);
    await page.keyboard.press("2");
    await wait(500);
    for (let k = 0; k < 3; k++) await fire(60), await wait(250);
    await page.keyboard.press("3");
    await wait(500);
    await fire(60);
    await wait(500);
    await page.mouse.down({ button: "right" });
    await wait(60);
    await page.mouse.up({ button: "right" });
    await wait(900);
    for (let g = 0; g < 3; g++) {
      await page.keyboard.press("4");
      await wait(500);
      if (g) await page.keyboard.press("g"), await wait(300);
      await look(0, -60);
      await fire(80);
      await wait(800);
      await look(0, 60);
    }
    await hold(["r"], 120);
  }
  await wait(1500);
  const chk = await page.evaluate(() => document.body.dataset.simCheck ?? "0:0");
  const [checked, mismatch] = chk.split(":").map(Number);
  record.checked = checked;
  record.mismatch = mismatch;
  row(`${SEOUL ? "서울 서버 (Node 18)" : `이 맥의 서버 (Node ${process.versions.node})`} 와 ${record.chrome} 배포 빌드: 같은 입력에 상태 지문이 다른 snap`, `${mismatch}번 (견준 snap ${checked})`, `${GOLD.mismatch}번, 견준 snap ${GOLD.checked} 넘게`, checked > GOLD.checked && mismatch === GOLD.mismatch);
  await ctx.close();
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server && server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), mask(JSON.stringify({ ...record, rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
