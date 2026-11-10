// 첫 화면에서 싸움까지 (기획서 4-8, docs/하네스.md 51.8). 배포 빌드, 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계로 사람처럼 누른다.
// 재는 법은 기획서 4-8 의 '정한 것' 에 먼저 적었다.
//  1) 30초: 처음 보는 사람 A 가 첫 화면을 연 때(페이지 이동 시작)부터 첫 싸움의 round 소식을 받은 때까지. A 는 닉네임을 치고 '폭탄전 방
//     만들기', '링크 복사', 화면 가운데. 링크를 복사한 그때 친구 B 가 그 링크를 새 창으로 열어 닉네임, '방에 들어가기', 화면 가운데.
//     글자마다 0.15초, 손짓 사이 0.5초.
//  2) 혼자 연 폭탄전 방: 방에 들어간 뒤 기다림 판이 뜨기까지, 혼자 20초 동안의 싸움 수, 준비가 다시 열린 틱(welcome) 앞뒤의 시선(yaw),
//     B 가 들어온 뒤 기다림 판이 사라지는가와 그 뒤 처음 끝나는 준비에 싸움. 이 판은 하네스의 옛 길(?mode=bomb 과 #make-room)로 방을 만든다
//     (고치기 전 판에서도 같은 방을 만들어 기다림 판과 시선을 잴 수 있게).
// 그림: 첫화면.png, 혼자_기다림.png, 둘_싸움.png 를 사람(Claude)이 연다.
//
//   cd harness && npm run firstlive -- --label 고친뒤
//   cd harness && npm run firstlive -- --root <다른 작업 사본> --label 고치기전

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { measureOverlaps, ruleTable, startServer } from "./hudlib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const DOC = ruleTable();
const GOLD = { fightSec: 30, waitShowMs: 1000, aloneSec: 20, aloneFights: 0, yawTol: 0.01, waitHideMs: 1000, overlaps: 0 };
// 겹침을 재는 창 크기 (화풍 2.7 의 두 크기와 같다. 2026-11-10 4-10 에서 더함, 금은 재기 전에)
const SIZES = [[1920, 1080], [1280, 720]];
const overlapLog = [];
const sizeShot = async (p, name) => shot(p, `겹침_${name.replace(/ /g, "")}.png`, name);

const out = join(makeOutDir("firstlive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const human = () => wait(500);

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-firstlive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const { server, base: BASE } = await startServer(SRC, dist);
const browser = await launchLive();
const errors = [];
const record = { label: LABEL, root: SRC, gold: GOLD };

// 페이지 안: 받은 round 와 welcome 의 때, 기다림 판이 보이는 때, 장마다의 시선(data-cam 의 yaw)
function trace() {
  const tr = (window.__first = { rounds: [], welcomes: [], waiting: [], cams: [], roster: [], moves: [] });
  // 마우스 움직임 (잠긴 동안): 그 사이 사람이 돌린 만큼은 시선이 바뀌어야 한다
  document.addEventListener("mousemove", (e) => document.pointerLockElement && e.movementX && tr.moves.push([performance.now(), e.movementX]), true);
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        const t = performance.now();
        try {
          const m = JSON.parse(e.data);
          if (m.t === "round") tr.rounds.push({ t, phase: m.phase, round: m.round, since: m.since });
          if (m.t === "welcome") tr.welcomes.push({ t, keepView: !!m.keepView, phase: m.round?.phase ?? null });
          if (m.t === "roster") tr.roster.push({ t, n: m.players.length });
        } catch {}
      });
    }
  };
  const loop = () => {
    const w = document.getElementById("waiting");
    const shown = !!w && !w.hidden;
    const last = tr.waiting.at(-1);
    if (!last || last.shown !== shown) tr.waiting.push({ t: performance.now(), shown });
    const c = document.body.dataset.cam;
    if (c) tr.cams.push([performance.now(), Number(c.split(":")[4])]);
    if (tr.cams.length > 20000) tr.cams.splice(0, 10000);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
async function context() {
  const ctx = await browser.newContext({ viewport: VIEWPORT, permissions: ["clipboard-read", "clipboard-write"] });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(trace);
  return ctx;
}
async function page(ctx, url) {
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await p.goto(url, { timeout: 30_000 });
  return p;
}
const loaded = (p) => p.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
const inRoom = (p) => p.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
async function typeName(p, name) {
  await p.click("#nick");
  await p.keyboard.type(name, { delay: 150 });
  await human();
}
async function enter(p) {
  await p.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await p.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 });
}
const pics = [];
const shot = async (p, name, label) => {
  await p.screenshot({ path: join(out, name) });
  pics.push([join(out, name), label]);
};

try {
  // 1) 30초 (판마다 따로 멈춘다: 앞 판이 멈춰도 뒤 판을 잰다)
  try {
    const cA = await context();
    const A = await page(cA, `${BASE}/`);
    record.gpu = await liveGpu(A);
    await loaded(A);
    await shot(A, "첫화면.png", "A 첫 화면");
    overlapLog.push(...(await measureOverlaps(A, "첫 화면", SIZES, VIEWPORT, sizeShot)));
    await human();
    await typeName(A, "가람");
    const made = await A.$("#make-bomb");
    if (!made || !(await made.isVisible())) throw new Error("첫 화면에 '폭탄전 방 만들기' 가 없다");
    await made.click();
    await inRoom(A);
    await human();
    overlapLog.push(...(await measureOverlaps(A, "방에 선 화면", SIZES, VIEWPORT, sizeShot)));
    await A.click("#copy-link");
    const link = await A.inputValue("#room-link");
    // 친구 B 가 그 링크를 바로 연다 (A 는 그동안 들어간다)
    const cB = await context();
    const bJob = (async () => {
      const B = await page(cB, link);
      await loaded(B);
      await human();
      await typeName(B, "벼리");
      await B.click("#join-room");
      await inRoom(B);
      await human();
      await enter(B);
      return B;
    })();
    await human();
    await enter(A);
    const B = await bJob;
    const fight = await A.waitForFunction(() => window.__first.rounds.find((r) => r.phase === "fight")?.t ?? null, null, { timeout: 60_000 }).then((h) => h.jsonValue(), () => null);
    record.fightMs = fight;
    await wait(800);
    await shot(A, "둘_싸움.png", "A 첫 싸움 (B 가 링크로 들어온 뒤)");
    row("첫 화면을 연 때부터 첫 싸움까지 (A 의 페이지 이동 시작 → 첫 싸움 소식, 친구 B 가 링크로)", fight == null ? "못 잼 (싸움이 오지 않음)" : `${(fight / 1000).toFixed(1)}초 (준비 ${DOC.prepSeconds}초 포함)`, `${GOLD.fightSec}초 이하`, fight != null && fight / 1000 <= GOLD.fightSec);
    await cA.close();
    await cB.close();
  } catch (e) {
    row("첫 화면을 연 때부터 첫 싸움까지", `못 잼: ${e.message.split("\n")[0]}`, `${GOLD.fightSec}초 이하`, false);
  }

  // 2) 혼자 연 폭탄전 방
  try {
    const cA = await context();
    const A = await page(cA, `${BASE}/?mode=bomb`);
    await loaded(A);
    await typeName(A, "가람");
    await A.click("#make-room");
    await inRoom(A);
    const inAt = await A.evaluate(() => window.__first.welcomes[0]?.t ?? performance.now());
    await human();
    await enter(A);
    // 둘러본다: 1초에 한 번 마우스를 오른쪽으로 40px (20초 동안)
    const t0 = await A.evaluate(() => performance.now());
    for (let i = 1; i <= 20; i++) {
      for (let k = 1; k <= 4; k++) {
        await A.mouse.move(VIEWPORT.width / 2 + i * 40 - 40 + k * 10, VIEWPORT.height / 2);
        await wait(25);
      }
      await wait(900);
      if (i === 10) await shot(A, "혼자_기다림.png", "A 혼자 (기다림)");
    }
    const tr = await A.evaluate(() => window.__first);
    const firstShow = tr.waiting.find((w) => w.shown);
    const showLag = firstShow ? firstShow.t - inAt : null;
    row("혼자 연 폭탄전 방: 방에 들어간 뒤 기다림 판이 뜨기까지", showLag == null ? "뜨지 않음" : `${showLag.toFixed(0)}ms`, `${GOLD.waitShowMs}ms 안`, showLag != null && showLag <= GOLD.waitShowMs);
    const fights = tr.rounds.filter((r) => r.phase === "fight" && r.t >= t0).length;
    const reps = tr.welcomes.filter((w) => w.t > t0);
    row(`혼자인 ${GOLD.aloneSec}초 동안 싸움`, `${fights}번 (준비가 다시 열림 ${reps.length}번)`, `${GOLD.aloneFights}번`, fights === GOLD.aloneFights && reps.length >= 2);
    // 준비가 다시 열린 때 앞뒤의 시선
    const yawAt = (t, after) => (after ? tr.cams.find(([x]) => x > t + 120)?.[1] : tr.cams.filter(([x]) => x < t).at(-1)?.[1]);
    // 그 사이 마우스로 돌린 만큼(감도 1, 0.0022 라디안/px)은 빼고 견준다. 2026-11-10 4-9 에서 고침: 처음에는 빼지 않아, 1초마다 40px 를
    // 10px 씩 옮기는 하네스의 마우스 걸음이 재는 120ms 사이에 끼면 0.022 라디안이 '튐' 으로 세어졌다 (판마다 0 이나 0.022). 금은 그대로
    const camAt = (t, after) => (after ? tr.cams.find(([x]) => x > t + 120) : tr.cams.filter(([x]) => x < t).at(-1));
    const jumps = reps.map((w) => {
      const a = camAt(w.t, false);
      const b = camAt(w.t, true);
      if (!a || !b) return NaN;
      const mouse = tr.moves.filter(([t]) => t > a[0] && t <= b[0]).reduce((s, [, dx]) => s + dx, 0);
      return Math.abs(b[1] - a[1] + mouse * 0.0022);
    });
    record.yawJumps = jumps;
    const worst = jumps.length ? Math.max(...jumps) : null;
    row("준비가 다시 열린 때 앞뒤로 둘러본 시선의 차이 (yaw)", worst == null || Number.isNaN(worst) ? "못 잼" : `가장 크게 ${worst.toFixed(4)} 라디안 (${jumps.length}번)`, `${GOLD.yawTol} 라디안 안`, worst != null && !Number.isNaN(worst) && worst <= GOLD.yawTol);
    overlapLog.push(...(await measureOverlaps(A, "혼자 기다림", SIZES, VIEWPORT, sizeShot)));
    // B 가 들어온다
    const link = await A.inputValue("#room-link");
    const cB = await context();
    const B = await page(cB, link);
    await loaded(B);
    await typeName(B, "벼리");
    await B.click("#join-room");
    await inRoom(B);
    const joinAt = await A.evaluate(() => window.__first.roster.at(-1)?.t ?? performance.now());
    const fight = await A.waitForFunction(() => window.__first.rounds.find((r) => r.phase === "fight")?.t ?? null, null, { timeout: (DOC.prepSeconds + 5) * 1000 }).then((h) => h.jsonValue(), () => null);
    const tr2 = await A.evaluate(() => window.__first);
    const hide = tr2.waiting.find((w) => !w.shown && w.t >= joinAt - 5);
    const hideLag = hide ? hide.t - joinAt : null;
    record.join = { joinAt, fight, hideLag };
    row("상대가 들어오면 기다림 판이 사라지고 그 뒤 처음 끝나는 준비에 싸움", `사라짐 ${hideLag == null ? "없음" : hideLag.toFixed(0) + "ms"}, 싸움 ${fight == null ? "없음" : ((fight - joinAt) / 1000).toFixed(1) + "초 뒤"}`, `${GOLD.waitHideMs}ms 안, ${DOC.prepSeconds}초 안`, hideLag != null && hideLag <= GOLD.waitHideMs && fight != null && fight - joinAt <= DOC.prepSeconds * 1000 + 200);
    await cA.close();
    await cB.close();
  } catch (e) {
    row("혼자 연 폭탄전 방", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
  }
  record.overlaps = overlapLog;
  row(`겹침: 화면 글자와 칸끼리, 창 밖 (첫 화면, 방에 선 화면, 혼자 기다림 × ${SIZES.map((s) => s.join("x")).join(", ")})`, overlapLog.length ? `${overlapLog.length}곳: ${overlapLog.slice(0, 4).join("; ")}${overlapLog.length > 4 ? " …" : ""}` : "0곳", `${GOLD.overlaps}곳`, overlapLog.length === GOLD.overlaps);
  await sheet(browser, pics.map((p) => p[0]), pics.map((p) => p[1]), join(out, "첫화면장면.png"), 3, 560);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors[0].slice(0, 80)})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`그림: ${relative(ROOT, out)}/ (첫화면장면.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
