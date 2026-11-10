// 결과 화면 (기획서 4-4, docs/하네스.md 51.4). 배포 빌드 두 창, 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계로 판 하나를 끝까지.
// 게임 서버가 배포 빌드를 --static 으로 내주고 시험 자리 길(testseat.mjs)을 켠다. A(청랑)는 ?mode=bomb&spawn=at:... 로 폭탄전 방을 만들고,
// B(적호)는 방 링크로 들어와 A 의 4m 앞에서 마주 본다. 라운드마다 싸움이 되면 A 가 왼쪽 버튼을 짧게 눌러 B 를 쓰러뜨린다. 1 ~ 7라운드는
// 수비 전멸, 8라운드는 공수가 바뀌어 설치 전 공격 전멸로 청랑이 이겨 8 대 0 으로 판이 끝난다 (2분쯤).
// 금은 기획서 4-4 의 '됐다' 다섯째 줄: 결과 화면의 글자(이긴 팀, 점수, 사람마다 쓰러뜨림과 쓰러짐)가 서버의 결과와 같다.
// 사진: 결과장면.png, A_결과화면.png, B_결과화면.png 를 사람(Claude)이 연다.
//
//   cd harness && npm run resultlive
//   cd harness && npm run resultlive -- --root <다른 작업 사본> --label 고치기전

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
const GOLD = { cellDiff: 0 };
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

const out = join(makeOutDir("resultlive"), LABEL);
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
  const tr = (window.__bomb = { rounds: [], dom: [], note: [], result: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        const t = performance.now();
        try {
          const m = JSON.parse(e.data);
          if (m.t === "round") tr.rounds.push({ ...m, t });
          if (m.t === "welcome" && m.round) tr.rounds.push({ ...m.round, t });
        } catch {}
      });
    }
  };
  const start = () => {
    new MutationObserver(() => tr.dom.push({ t: performance.now(), bomb: document.body.dataset.bomb ?? null, dropped: document.body.dataset.bombDropped ?? null })).observe(document.body, { attributes: true, attributeFilter: ["data-bomb", "data-bomb-dropped"] });
    const box = document.getElementById("result");
    if (box) new MutationObserver(() => tr.result.push({ t: performance.now(), shown: !box.hidden })).observe(box, { attributes: true, attributeFilter: ["hidden"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-resultlive-"));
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
// 결과 화면의 글자를 읽는다
const readResult = (page) =>
  page.evaluate(() => {
    const box = document.getElementById("result");
    if (!box || box.hidden) return null;
    return {
      winner: document.getElementById("result-winner")?.textContent,
      score: document.getElementById("result-score")?.textContent,
      rows: [...box.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((td) => td.textContent)),
    };
  });

const record = { gold: GOLD, label: LABEL, root: SRC, pair: PAIR };
try {
  const [x, y] = PAIR;
  const A = await open(`${BASE}/?mode=bomb&spawn=${atSpawn(x, y, 0)}`, false);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  const B = await open(`${link}?spawn=${atSpawn(x, y + 4, 180)}`, false);
  await join_(B, "벼리", "#join-room");
  record.teams = [await A.evaluate(() => document.body.dataset.team), await B.evaluate(() => document.body.dataset.team)];
  for (const pg of [B, A]) {
    await pg.bringToFront();
    await pg.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await pg.waitForFunction(() => !!document.pointerLockElement);
  }
  const dir = join(out, "장");
  registerFrames(join(dir, "A"), join(out, "A화면.webm"));
  registerFrames(join(dir, "B"), join(out, "B화면.webm"));
  const castA = await screencast(A, join(dir, "A"));
  const castB = await screencast(B, join(dir, "B"));
  const last = (pg) => pg.evaluate(() => window.__bomb.rounds.at(-1) ?? null);
  const marks = {};
  let downText = null;
  for (let k = 1; k <= 8; k++) {
    await A.waitForFunction((k) => { const r = window.__bomb.rounds.at(-1); return r?.phase === "fight" && r.round === k; }, k, { timeout: (DOC.prepSeconds + 15) * 1000 });
    if (k === 1) marks.fight1 = Date.now();
    // A 가 B 를 쏜다 (사람처럼 왼쪽 버튼을 짧게, B 가 쓰러질 때까지)
    await A.bringToFront();
    for (let i = 0; i < 40; i++) {
      const r = await last(A);
      if (r?.result || r?.phase === "over") break;
      await A.mouse.down();
      await wait(40);
      await A.mouse.up();
      await wait(160);
    }
    await A.waitForFunction(() => { const r = window.__bomb.rounds.at(-1); return !!r?.result; }, null, { timeout: 15000 });
    if (k === 1) {
      await wait(400);
      marks.down1 = Date.now();
      downText = await B.evaluate(() => ({ round: !!document.getElementById("down-round") && !document.getElementById("down-round").hidden && !document.getElementById("down")?.hidden, respawn: !document.getElementById("down-respawn")?.hidden, text: document.getElementById("down")?.innerText }));
    }
  }
  // 판 끝
  // 판 끝 (고치기 전 판은 오지 않는다: 그때의 화면을 찍고 줄은 떨어뜨린다)
  record.overReached = await A.waitForFunction(() => window.__bomb.rounds.at(-1)?.phase === "over", null, { timeout: 5000 }).then(() => true, () => false);
  await wait(1500);
  marks.over = Date.now();
  const overA = await last(A);
  const shownA = await readResult(A);
  const shownB = await readResult(B);
  await A.screenshot({ path: join(out, "A_결과화면.png") });
  await B.screenshot({ path: join(out, "B_결과화면.png") });
  // 새 판
  record.nextReached = await A.waitForFunction(() => { const r = window.__bomb.rounds.at(-1); return r?.phase === "prep" && r.round === 1 && r.score.wolf === 0; }, null, { timeout: (DOC.overSeconds + 5) * 1000 }).then(() => true, () => false);
  await wait(1000);
  marks.next = Date.now();
  const afterA = await readResult(A);
  const afterB = await readResult(B);
  await castA.stop();
  await castB.stop();
  await wait(300);
  const trA = await A.evaluate(() => window.__bomb);
  record.final = overA?.final;
  record.shown = { A: shownA, B: shownB };
  record.downText = downText;

  // 결과 화면의 글자 = 서버의 결과
  const TN = { wolf: "청랑", tiger: "적호" };
  const f = overA?.final;
  const check = (shown) => {
    const bad = [];
    if (!f) return ["서버 결과 없음"];
    if (!shown) return ["결과 화면이 없음"];
    if (shown.winner !== `${TN[f.winner]} 이김`) bad.push(`이긴 팀 '${shown.winner}'`);
    if (shown.score !== `청랑 ${f.score.wolf} : ${f.score.tiger} 적호`) bad.push(`점수 '${shown.score}'`);
    for (const p of f.players) {
      const r = shown.rows.find((row) => row[0] === p.name);
      if (!r) bad.push(`${p.name} 줄 없음`);
      else {
        if (r[1] !== TN[p.team]) bad.push(`${p.name} 팀`);
        if (Number(r[2]) !== p.kills) bad.push(`${p.name} 쓰러뜨림 ${r[2]}/${p.kills}`);
        if (Number(r[3]) !== p.deaths) bad.push(`${p.name} 쓰러짐 ${r[3]}/${p.deaths}`);
      }
    }
    if (shown.rows.length !== f.players.length) bad.push(`줄 수 ${shown.rows.length}/${f.players.length}`);
    return bad;
  };
  const badA = check(shownA);
  const badB = check(shownB);
  row("A(이긴 팀) 결과 화면 글자 = 서버 결과 (이긴 팀, 점수, 사람마다 쓰러뜨림과 쓰러짐)", badA.length ? badA.join(", ") : `${shownA.winner}, ${shownA.score}, ${shownA.rows.map((r) => r.join(" ")).join(" / ")}`, `다른 칸 ${GOLD.cellDiff}`, badA.length === 0);
  row("B(진 팀) 결과 화면 글자 = 서버 결과", badB.length ? badB.join(", ") : "같음", `다른 칸 ${GOLD.cellDiff}`, badB.length === 0);
  const sane = f && f.winner === "wolf" && f.score.wolf === 8 && f.score.tiger === 0 && f.players.find((p) => p.name === "가람")?.kills === 8 && f.players.find((p) => p.name === "벼리")?.deaths === 8;
  row("재는 법: 서버 결과가 이 판의 대본(A 가 B 를 여덟 라운드 쏨)과 같다", f ? `${f.winner} ${f.score.wolf}:${f.score.tiger}, 가람 ${f.players.find((p) => p.name === "가람")?.kills}/${f.players.find((p) => p.name === "가람")?.deaths}, 벼리 ${f.players.find((p) => p.name === "벼리")?.kills}/${f.players.find((p) => p.name === "벼리")?.deaths}` : "결과 없음", "wolf 8:0, 가람 8/0, 벼리 0/8", !!sane);
  row("새 판(0 대 0, 1라운드 준비)에 결과 화면이 사라짐", record.nextReached ? `A ${afterA ? "남음" : "사라짐"}, B ${afterB ? "남음" : "사라짐"}` : "못 잼 (새 판이 오지 않음)", "둘 다 사라짐", !!record.nextReached && !afterA && !afterB && !!f);
  row("B 의 쓰러진 화면 글자 (폭탄전 방)", downText ? `${downText.round ? "'다음 라운드에 다시 시작' 보임" : "안 보임"}, 초 세기 ${downText.respawn ? "보임" : "숨음"} ('${downText.text}')` : "못 잼", "'쓰러졌다. 다음 라운드에 다시 시작' 보임, 초 세기 숨음", !!downText?.round && !downText.respawn);

  // 사진과 영상
  makeVideo(join(dir, "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  makeVideo(join(dir, "B"), castB.shots.map((s) => s.t), join(out, "B화면.webm"));
  const frameAt = (shots, ms) => shots.find((s) => s.t * 1000 >= ms) ?? shots.at(-1);
  const pics = [];
  const labels = [];
  const add = (shots, ms, label) => (pics.push(frameAt(shots, ms).file), labels.push(label));
  add(castA.shots, marks.fight1 - 1500, "A 1라운드 준비");
  add(castB.shots, marks.down1, "B 1라운드 쓰러짐");
  add(castA.shots, marks.over, "A 판 끝 결과");
  add(castB.shots, marks.over, "B 판 끝 결과");
  add(castA.shots, marks.next, "A 새 판 1라운드 준비");
  add(castB.shots, marks.next, "B 새 판 1라운드 준비");
  await sheet(browser, pics, labels, join(out, "결과장면.png"), 3, 480);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진과 영상: ${relative(ROOT, out)}/ (결과장면.png, A_결과화면.png, B_결과화면.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
