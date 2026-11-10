// 설정 화면 (기획서 4-8, docs/하네스.md 51.8). 배포 빌드 한 창, 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계로 사람처럼 누른다.
//  1) 자유 방에서 마우스를 300px 옮겨 돈 각(data-cam 의 yaw)을 감도 1.0 과 2.0 에서 견준다 (2배 ± 1%).
//     같은 자리에서 한 발 쏜 소리의 크기(RMS)를 소리 크기 100% 와 70% 에서 견주어 남긴다 (참고). 시야각 75 와 60 의 그림.
//  2) 첫 화면의 '설정' 에서 감도 → 10번, 시야각 ← 15번, 소리 크기 ← 6번(앞에서 바꾼 것은 기본값으로 돌린 뒤), 피해 표시 끔.
//     새로고침 뒤 다시 열어 네 칸과 화면이 쓰는 값(data-settings)이 바꾼 값과 같은가 (4 가운데 4).
//  3) 저장소를 막은 창 (localStorage 를 읽으면 SecurityError, 사이트 데이터를 막은 크롬과 같다): 페이지 오류 0, 네 칸이 기본값, 바꿔도 오류 0.
// 그림: 첫화면_720.png, 첫화면_1080.png, 설정.png, 시야각75.png, 시야각60.png 를 사람(Claude)이 연다.
//
//   cd harness && npm run setlive -- --label 고친뒤
//   cd harness && npm run setlive -- --root <다른 작업 사본> --label 고치기전

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { startServer } from "./hudlib.mjs";
import { audioTap, pull } from "./soundtap.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const GOLD = { sensRatio: 2, sensTol: 0.01, same: 4, defaults: 4, errors: 0 };
const DEFAULTS = { sens: 1, fov: 75, volume: 100, damage: true };
const WANT = { sens: 2, fov: 60, volume: 70, damage: false };

const out = join(makeOutDir("setlive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const human = () => wait(500); // 손짓 사이 (화면을 읽는 틈)

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-setlive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const { server, base: BASE } = await startServer(SRC, dist);
const browser = await launchLive();
const errors = { normal: [], blocked: [] };
const record = { label: LABEL, root: SRC, gold: GOLD };

// 사이트 데이터를 막은 창: localStorage 를 읽으면 SecurityError
function blockStorage() {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("The operation is insecure.", "SecurityError");
    },
  });
}
async function context(blocked = false, viewport = VIEWPORT) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(audioTap, { dry: false });
  if (blocked) await ctx.addInitScript(blockStorage);
  return ctx;
}
async function open(ctx, url, errs) {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errs.push(e.message));
  page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  await page.goto(url, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  return page;
}
// 설정 판의 네 칸 (없으면 null)
const readPanel = (pg) =>
  pg.evaluate(() => {
    const v = (id) => document.getElementById(id);
    if (!v("settings")) return null;
    return { sens: Number(v("opt-sens").value), fov: Number(v("opt-fov").value), volume: Number(v("opt-volume").value), damage: v("opt-dmg").checked };
  });
const readApplied = (pg) => pg.evaluate(() => (document.body.dataset.settings ? JSON.parse(document.body.dataset.settings) : null));
const same = (a, b) => (a ? Object.keys(b).filter((k) => a[k] === b[k]).length : 0);
// 설정 판을 연다 (그 판의 '설정' 줄을 누른다)
async function openSettings(pg, where) {
  const b = await pg.$(`${where} .open-settings`);
  if (!b) return false;
  await b.click();
  await human();
  return pg.evaluate(() => !document.getElementById("settings").hidden);
}
// 칸 이름(글자)을 눌러 그 슬라이더에 손을 대고 화살표를 누른다
async function slide(pg, label, key, n) {
  await pg.click(`#settings .row:has(#${label}) span`);
  for (let i = 0; i < n; i++) {
    await pg.keyboard.press(key);
    await wait(80);
  }
  await human();
}
const yawNow = (pg) => pg.evaluate(() => Number((document.body.dataset.cam ?? "").split(":")[4]));
async function turn(pg, px) {
  const y0 = await yawNow(pg);
  for (let i = 1; i <= 10; i++) {
    await pg.mouse.move(VIEWPORT.width / 2 + (px * i) / 10, VIEWPORT.height / 2);
    await wait(30);
  }
  await wait(300);
  const y1 = await yawNow(pg);
  // 마우스를 되돌릴 때는 잠금을 풀고 옮긴다 (돌지 않게)
  await pg.keyboard.press("Escape");
  await pg.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
  return y0 - y1;
}
async function lock(pg) {
  await pg.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await pg.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 });
  await wait(300);
}
// 한 발 쏘고 0.6초의 소리 크기 (RMS)
async function shotRms(pg) {
  await pg.evaluate(() => (window.__tap.chunks.length = 0));
  await pg.mouse.down();
  await wait(40);
  await pg.mouse.up();
  await wait(600);
  const rec = await pull(pg);
  let s = 0;
  for (let i = 0; i < rec.xl.length; i++) s += (rec.xl[i] ** 2 + rec.xr[i] ** 2) / 2;
  return Math.sqrt(s / Math.max(1, rec.xl.length));
}

const pics = [];
try {
  // 첫 화면 두 크기
  for (const vp of [VIEWPORT, { width: 1920, height: 1080 }]) {
    const c = await context(false, vp);
    const p = await open(c, `${BASE}/`, errors.normal);
    await wait(500);
    await p.screenshot({ path: join(out, `첫화면_${vp.height}.png`) });
    pics.push([join(out, `첫화면_${vp.height}.png`), `첫 화면 ${vp.width}×${vp.height}`]);
    if (vp === VIEWPORT) record.gpu = await liveGpu(p);
    await c.close();
  }

  // 1) 감도, 소리 크기, 시야각 (자유 방)
  const ctx = await context();
  const A = await open(ctx, `${BASE}/`, errors.normal);
  await A.click("#nick");
  await A.keyboard.type("가람", { delay: 150 });
  await human();
  await A.click("#make-room");
  await A.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  await human();
  await lock(A);
  const d1 = await turn(A, 300);
  await lock(A);
  const rms100 = await shotRms(A).catch(() => null);
  await A.keyboard.press("Escape");
  await human();
  const roomPanel = await openSettings(A, "#room");
  record.roomPanel = roomPanel;
  let d2 = null;
  let rms70 = null;
  if (roomPanel) {
    // 소리 크기를 먼저 바꿔 같은 시선에서 한 발 (처음 판은 두 번째 회전 뒤에 쏘아 탄이 다른 담에 맞아 크기를 견줄 수 없었다)
    await slide(A, "opt-volume", "ArrowLeft", 6);
    await A.click("#opt-close");
    await human();
    await lock(A);
    rms70 = await shotRms(A).catch(() => null);
    await A.keyboard.press("Escape");
    await openSettings(A, "#room");
    await slide(A, "opt-sens", "ArrowRight", 10);
    await A.click("#opt-close");
    await human();
    await lock(A);
    d2 = await turn(A, 300);
    await lock(A);
    await A.screenshot({ path: join(out, "시야각75.png") });
    await A.keyboard.press("Escape");
    await openSettings(A, "#room");
    await slide(A, "opt-fov", "ArrowLeft", 15);
    await A.click("#opt-close");
    await lock(A);
    await wait(500);
    await A.screenshot({ path: join(out, "시야각60.png") });
    pics.push([join(out, "시야각75.png"), "자유 방 시야각 75"], [join(out, "시야각60.png"), "같은 자리 시야각 60"]);
  }
  record.turn = { d1, d2 };
  const ratio = d1 && d2 ? d2 / d1 : null;
  row("감도 2.0 에서 같은 마우스 300px 에 도는 각 / 감도 1.0 에서", ratio == null ? `못 잼 (감도 1.0 에서 ${d1?.toFixed(4)} 라디안, 설정 ${roomPanel ? "있음" : "없음"})` : `${ratio.toFixed(4)} (${d1.toFixed(4)} → ${d2.toFixed(4)} 라디안)`, `${GOLD.sensRatio} ± ${GOLD.sensTol * 100}%`, ratio != null && Math.abs(ratio / GOLD.sensRatio - 1) <= GOLD.sensTol);
  record.rms = { rms100, rms70 };
  row("참고: 한 발 소리의 크기 (RMS) 소리 크기 70% / 100%", rms100 && rms70 ? `${(rms70 / rms100).toFixed(3)} (${rms100.toFixed(4)} → ${rms70.toFixed(4)})` : "못 잼", "0.7 언저리 (참고)", true);

  // 2) 첫 화면의 설정에서 넷을 바꾸고 새로고침
  await A.keyboard.press("Escape");
  await A.goto(`${BASE}/`);
  await A.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  const lobbyPanel = await openSettings(A, "#lobby");
  if (lobbyPanel) {
    await A.click("#opt-reset");
    await human();
    await A.screenshot({ path: join(out, "설정.png") });
    pics.push([join(out, "설정.png"), "첫 화면의 설정 (기본값)"]);
    await slide(A, "opt-sens", "ArrowRight", 10);
    await slide(A, "opt-fov", "ArrowLeft", 15);
    await slide(A, "opt-volume", "ArrowLeft", 6);
    await A.click("#opt-dmg");
    await human();
    record.before = await readPanel(A);
    await A.click("#opt-close");
  }
  await A.reload();
  await A.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  await openSettings(A, "#lobby");
  const panel = await readPanel(A);
  const applied = await readApplied(A);
  record.after = { panel, applied };
  await A.screenshot({ path: join(out, "새로고침뒤_설정.png") });
  pics.push([join(out, "새로고침뒤_설정.png"), "새로고침 뒤 설정"]);
  const nPanel = same(panel, WANT);
  const nApplied = same(applied, WANT);
  row("새로고침 뒤 설정 칸이 바꾼 값 (감도 2.0, 시야각 60, 소리 70, 피해 표시 끔)", panel ? `칸 ${nPanel} / 4, 화면이 쓰는 값 ${nApplied} / 4 (${JSON.stringify(panel)})` : "못 잼 (설정 화면 없음)", `${GOLD.same} / 4, ${GOLD.same} / 4`, nPanel === GOLD.same && nApplied === GOLD.same);
  await ctx.close();

  // 3) 저장소를 막은 창
  const bctx = await context(true);
  const Bp = await open(bctx, `${BASE}/`, errors.blocked);
  const bOpen = await openSettings(Bp, "#lobby");
  const bPanel = await readPanel(Bp);
  const bApplied = await readApplied(Bp);
  if (bOpen) {
    await slide(Bp, "opt-sens", "ArrowRight", 3);
    await Bp.click("#opt-close");
  }
  await wait(500);
  await Bp.screenshot({ path: join(out, "막힌창.png") });
  record.blocked = { bPanel, bApplied };
  row("저장소를 막은 창: 설정 칸과 화면이 쓰는 값이 기본값", bPanel ? `칸 ${same(bPanel, DEFAULTS)} / 4, 화면 ${same(bApplied, DEFAULTS)} / 4` : "못 잼 (설정 화면 없음)", `${GOLD.defaults} / 4`, same(bPanel, DEFAULTS) === GOLD.defaults && same(bApplied, DEFAULTS) === GOLD.defaults);
  row("저장소를 막은 창의 페이지 오류 (열기, 설정 바꾸기)", `${errors.blocked.length}${errors.blocked.length ? ` (${errors.blocked[0].slice(0, 80)})` : ""}`, String(GOLD.errors), errors.blocked.length === GOLD.errors);
  await bctx.close();
  await sheet(browser, pics.map((p) => p[0]), pics.map((p) => p[1]), join(out, "설정장면.png"), 3, 560);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류 (보통 창)", `${errors.normal.length}${errors.normal.length ? ` (${errors.normal[0].slice(0, 80)})` : ""}`, "0", errors.normal.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`그림: ${relative(ROOT, out)}/ (설정장면.png, 첫화면_720.png, 첫화면_1080.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
