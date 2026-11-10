// 무기 고르기 메뉴 (기획서 4-6, docs/하네스.md 51.6). 배포 빌드 두 창, 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계.
// A(청랑)와 B(적호)가 4m 떨어져 마주 선다. 라운드마다 준비에 A 가 키보드로 B 를 눌러 메뉴를 열고 마우스로 한 줄을 누른다
// (차례로 제비, 수리, 참매). 싸움이 시작된 첫 장의 A 화면 무기 이름(HUD)과 A 가 받은 welcome 의 주무기를 고른 것과 견준다. 1라운드
// 싸움에서 B 를 눌러 메뉴가 열리지 않는지, 페이지의 웹소켓으로 고르기를 직접 보내도 바뀌지 않는지 보고, 제비로 짧게 이어 쏜다 (영상).
// A 가 B 를 쏘아 라운드를 끝낸다. 금과 재는 법은 기획서 4-6. 사진: A_메뉴.png, 제비쏘기.png, A화면.webm 을 사람(Claude)이 연다.
//
//   cd harness && npm run picklive
//   cd harness && npm run picklive -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { readFileSync } from "node:fs";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { atSpawn, isOpen, plantSpot } from "./bomblib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { buildColliders } from "../shared/sim/collision.js";
import { clearLine } from "../shared/sim/grenade.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const GOLD = { picks: 3, fightOpen: 0, fightChanged: 0 };
const SENS = 0.0022; // 마우스 1px 에 도는 각 (라디안, 기본 감도)
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const BOXES = buildColliders(PLAN);
const DOC = (() => {
  const doc = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const out = {};
  for (const line of doc.slice(doc.indexOf("<!-- 폭탄전 규칙 표 시작 -->"), doc.indexOf("<!-- 폭탄전 규칙 표 끝 -->")).split("\n")) {
    const c = line.split("|").map((x) => x.trim());
    const k = c[2]?.match(/^`(\w+)`$/)?.[1];
    if (k) out[k] = Number(c[3]);
  }
  return out;
})();

const out = join(makeOutDir("picklive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 자리: 한 줄에 빈자리 (x, y), (x, y + 4). A(청랑)는 북쪽을, B(적호)는 남쪽을 본다. 고개 0 이면 A 의 조준점이 B 의 머리 높이다
let PAIR = null;
for (let y = 10; y < 90 && !PAIR; y++) for (let x = 6; x < 96 && !PAIR; x++) if (isOpen(PLAN, BOXES, x, y) && isOpen(PLAN, BOXES, x, y + 4) && isOpen(PLAN, BOXES, x, y + 2) && clearLine(BOXES, [x, y, 1.7], [x, y + 4, 1.5])) PAIR = [x, y];
if (!PAIR) throw new Error("마주 설 자리가 없다");

// 페이지 안: 받은 round 소식과 폭탄 기록이 바뀐 시각
function bombTrace() {
  const tr = (window.__bomb = { rounds: [], dom: [], note: [], result: [], welcomes: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      window.__ws = this;
      this.addEventListener("message", (e) => {
        const t = performance.now();
        try {
          const m = JSON.parse(e.data);
          if (m.t === "round") tr.rounds.push({ ...m, t });
          if (m.t === "welcome") tr.welcomes.push({ t, primary: m.primary ?? null, keepView: !!m.keepView });
          if (m.t === "welcome" && m.round) tr.rounds.push({ ...m.round, t });
        } catch {}
      });
    }
  };
  const start = () => {
    new MutationObserver(() => tr.dom.push({ t: performance.now(), bomb: document.body.dataset.bomb ?? null, dropped: document.body.dataset.bombDropped ?? null })).observe(document.body, { attributes: true, attributeFilter: ["data-bomb", "data-bomb-dropped"] });
    const box = document.getElementById("pick");
    if (box) new MutationObserver(() => tr.note.push({ t: performance.now(), shown: !box.hidden })).observe(box, { attributes: true, attributeFilter: ["hidden"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-picklive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const server = spawn(process.execPath, [...TEST_SEAT, join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const BASE = `http://127.0.0.1:${port}`;

const browser = await launchLive();
const errors = [];
async function open(url, tap) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(bombTrace);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  return page;
}
const join_ = async (page, name, how) => {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 60 });
  await page.click(how);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
};
async function screencast(page, dir) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(dir, String(shots.length + 1).padStart(5, "0") + ".jpg");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  return { shots, stop: () => cdp.send("Page.stopScreencast") };
}
const record = { gold: GOLD, label: LABEL, root: SRC, pair: PAIR };
const PICKS = ["smg", "sniper", "rifle"];
const NAME = { smg: "제비", sniper: "수리", rifle: "참매" };
try {
  const [x, y] = PAIR;
  const A = await open(`${BASE}/?mode=bomb&spawn=${atSpawn(x, y, 0)}`, false);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  const B = await open(`${link}?spawn=${atSpawn(x, y + 4, 180)}`, false);
  await join_(B, "벼리", "#join-room");
  for (const pg of [B, A]) {
    await pg.bringToFront();
    await pg.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await pg.waitForFunction(() => !!document.pointerLockElement);
  }
  const dir = join(out, "장");
  registerFrames(join(dir, "A"), join(out, "A화면.webm"));
  const castA = await screencast(A, join(dir, "A"));
  const results = [];
  const marks = {};
  let fightOpen = null;
  let fightChanged = null;
  const phaseIs = (p, k) => A.waitForFunction(([p, k]) => { const r = window.__bomb.rounds.at(-1); return r?.phase === p && r.round === k; }, [p, k], { timeout: 40000 });
  for (const [i, w] of PICKS.entries()) {
    const k = i + 1;
    await phaseIs("prep", k);
    await wait(800);
    await A.bringToFront();
    // 사람처럼: 키보드로 B, 마우스로 그 줄
    await A.keyboard.press("KeyB");
    // 메뉴 요소가 있고 보일 때만 열림 (고치기 전 판에는 메뉴가 없다)
    const opened = await A.waitForFunction(() => { const p = document.getElementById("pick"); return !!p && !p.hidden; }, null, { timeout: 2000 }).then(() => true, () => false);
    if (k === 1) {
      await wait(200);
      await A.screenshot({ path: join(out, "A_메뉴.png") });
      marks.menu = Date.now();
    }
    if (opened) await A.click(`#pick button[data-weapon="${w}"]`);
    await wait(500);
    const closed = await A.evaluate(() => { const p = document.getElementById("pick"); return !!p && p.hidden; });
    const locked = await A.evaluate(() => !!document.pointerLockElement);
    await phaseIs("fight", k);
    // 싸움 첫 장의 무기 이름 (HUD) 과 마지막 welcome 의 주무기
    const hud = await A.evaluate(() => document.getElementById("weapon")?.textContent ?? null);
    const prim = await A.evaluate(() => window.__bomb.welcomes.at(-1)?.primary ?? null);
    results.push({ w, opened, closed, locked, hud, prim });
    if (k === 1) {
      // 싸움 중: B 를 눌러도 메뉴가 열리지 않고, 웹소켓으로 직접 보낸 고르기도 무기를 바꾸지 않는다
      const wn = await A.evaluate(() => window.__bomb.welcomes.length);
      await A.keyboard.press("KeyB");
      await wait(400);
      fightOpen = await A.evaluate(() => { const p = document.getElementById("pick"); return !!p && !p.hidden; });
      await A.evaluate(() => window.__ws?.send(JSON.stringify({ t: "pick", weapon: "rifle" })));
      await wait(600);
      const hud2 = await A.evaluate(() => document.getElementById("weapon")?.textContent ?? null);
      fightChanged = (hud2 !== hud ? 1 : 0) + ((await A.evaluate(() => window.__bomb.welcomes.length)) - wn);
      // 제비로 쏜다: 짧게 세 번 이어 쏘기 (영상)
      marks.fire0 = Date.now();
      for (let b = 0; b < 3; b++) {
        await A.mouse.down();
        await wait(350);
        await A.mouse.up();
        await wait(350);
      }
      marks.fire1 = Date.now();
    }
    // 라운드를 끝낸다: A 가 B 를 쏜다
    for (let n = 0; n < 60; n++) {
      const r = await A.evaluate(() => window.__bomb.rounds.at(-1));
      if (r?.result) break;
      await A.mouse.down();
      await wait(60);
      await A.mouse.up();
      await wait(200);
    }
  }
  await castA.stop();
  await wait(300);
  record.results = results;
  const okN = results.filter((r) => r.opened && r.closed && r.hud === NAME[r.w] && r.prim === r.w).length;
  row("준비에 B 를 눌러 메뉴로 고른 무기를 싸움 첫 장에 든다 (제비, 수리, 참매)", `${okN} / ${PICKS.length} (${results.map((r) => `${r.w}: 메뉴 ${r.opened ? "열림" : "안 열림"}, 닫힘 ${r.closed}, 잠금 ${r.locked}, HUD '${r.hud}', welcome ${r.prim}`).join(" / ")})`, `${GOLD.picks} / ${GOLD.picks}`, okN === GOLD.picks);
  row("싸움 중 B 로 메뉴가 열린 일", fightOpen == null ? "못 잼" : fightOpen ? "1" : "0", `${GOLD.fightOpen}`, fightOpen === false);
  row("싸움 중 웹소켓으로 직접 보낸 고르기로 바뀐 무기와 새 welcome", fightChanged == null ? "못 잼" : `${fightChanged}`, `${GOLD.fightChanged}`, fightChanged === 0);

  // 사진과 영상: 메뉴, 제비로 쏘는 장면
  makeVideo(join(dir, "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  const frameAt = (shots, ms) => shots.find((s) => s.t * 1000 >= ms) ?? shots.at(-1);
  const pics = [];
  const labels = [];
  if (marks.fire0) for (let f = 0; f < 8; f++) {
    const ms = marks.fire0 + ((marks.fire1 - marks.fire0) * f) / 8;
    pics.push(frameAt(castA.shots, ms).file);
    labels.push(`제비 쏘기 +${Math.round(ms - marks.fire0)}ms`);
  }
  await sheet(browser, pics, labels, join(out, "제비쏘기.png"), 4, 400);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진과 영상: ${relative(ROOT, out)}/ (A_메뉴.png, 제비쏘기.png, A화면.webm 을 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
