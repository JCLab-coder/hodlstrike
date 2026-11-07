// 맞은 표시 (기획서 3-7, docs/하네스.md 49.8). 배포 빌드 두 창: 게임 서버가 배포 빌드를 --static 으로 내주고, 실제 크롬(화면 없는 크롬,
// 그래픽 카드로 그린다)의 두 창이 같은 방에 들어간다. A 는 적호 수비 시작 자리 defend_1 (36, 88), B 는 defend_2 (36, 84). 둘 다 남쪽을
// 보고 서므로 A 는 4m 앞 B 의 등을 본다. A 는 마우스를 조금 내려 B 의 몸통을 겨누고 왼쪽 버튼을 한 번씩 눌러 쏜다 (사람처럼, 크롬 안으로
// 넣는 마우스). B 는 그대로 선다.
// 페이지가 열리기 전에 넣는 스크립트(hitTrace)가 웹소켓으로 받은 snap 의 시각과, 화면의 기록(배포 빌드에도 있는 data-hit-shown,
// data-hurt-got, 사람에게는 보이지 않는다)과 체력 숫자, 붉은 가장자리, 피해 방향 화살표가 바뀐 시각을 performance.now 로 적는다.
// B 의 두 귀는 녹음 갈림길(soundtap.mjs 의 audioTap)로 받는다. 두 창의 화면을 장마다 받아 맞은 때의 장을 그림으로 늘어놓는다.
//  1) A 화면의 B 몸의 피: 그 장의 이어 그리는 방 시각 - 판정의 방 시각이 0 이상 1.5틱 미만
//  2) B 화면의 체력 숫자, 붉은 가장자리, 화살표: 판정이 담긴 snap 을 받고 50ms 안에 바뀐다
//  3) B 의 맞은 소리: 받고 50ms 안에 들린다 (녹음에서 소리가 시작한 때)
//  4) 화살표가 A 쪽(B 의 뒤, 180도)을 20도 안으로 가리킨다
// A 가 B 를 10번 넘게 맞혀야 잰 것으로 친다. 사진: 맞은장면.png (위 줄 A 화면, 아래 줄 B 화면) 을 사람(Claude)이 연다.
//
//   cd harness && npm run hitlive
//   cd harness && npm run hitlive -- --root <다른 작업 사본> --label 고치기전   # 그 사본의 client 와 server 로 (고치기 전과 견주기)

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { onsetOf } from "./soundlib.mjs";
import { audioTap, pull } from "./soundtap.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const GOLD = { hitsMin: 10, lagTicks: 1.5, hudMs: 50, soundMs: 50, arrowDeg: 20 };
const SHOTS = 30; // B 는 서너 발에 쓰러져 3초 동안 맞지 않는다 (18발로는 10번만 맞혔다)
const SENS = 0.0022;

const out = join(makeOutDir("hitlive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 페이지 안: 받은 snap 과 화면이 바뀐 시각을 적는다
function hitTrace() {
  const tr = (window.__hit = { ws: [], dom: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        const t = performance.now();
        try {
          const m = JSON.parse(e.data);
          if (m.t === "snap" && (m.hurts || m.hits)) tr.ws.push({ t, rt: m.rt, hurts: m.hurts?.length ?? 0, hits: (m.hits ?? []).map((h) => [h[0], h[1], h[7], h[6]]) });
        } catch {}
      });
    }
  };
  const start = () => {
    const $ = (id) => document.getElementById(id);
    const note = (k, v) => tr.dom.push({ t: performance.now(), k, v });
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.attributeName === "data-hit-shown") note("hitShown", document.body.dataset.hitShown);
        if (m.attributeName === "data-hurt-got") note("hurtGot", document.body.dataset.hurtGot);
      }
    }).observe(document.body, { attributes: true, attributeFilter: ["data-hit-shown", "data-hurt-got"] });
    const hp = $("hp");
    new MutationObserver(() => note("hp", hp.textContent)).observe(hp, { childList: true, characterData: true, subtree: true });
    const hurt = $("hurt");
    new MutationObserver(() => note("hurt", Number(hurt.style.opacity || 0))).observe(hurt, { attributes: true, attributeFilter: ["style"] });
    // 조준점의 맞힘 표시가 뜬 때 (사진의 장을 고를 때 화면 전송의 시각과 맞추는 데만 쓴다)
    const cross = $("crosshair");
    new MutationObserver(() => cross.classList.contains("hit") && note("cross", 1)).observe(cross, { attributes: true, attributeFilter: ["class"] });
    const arrow = $("hurt-arrow");
    new MutationObserver(() => note("arrow", arrow.hidden ? null : arrow.style.transform)).observe(arrow, { attributes: true, attributeFilter: ["style", "hidden"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-hitlive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const server = spawn(process.execPath, [join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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
  await ctx.addInitScript(hitTrace);
  if (tap) await ctx.addInitScript(audioTap, { dry: false });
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
// 화면을 장마다 받는다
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
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  return { shots, stop: () => cdp.send("Page.stopScreencast") };
}
const angle = (tf) => Number(/rotate\((-?[\d.]+)deg\)/.exec(tf ?? "")?.[1] ?? NaN);
const angDiff = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

const record = { gold: GOLD, label: LABEL, root: SRC };
try {
  const A = await open(`${BASE}/`, false);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  await A.click("#team-tiger");
  await A.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const link = await A.inputValue("#room-link");
  const B = await open(link, true);
  await join_(B, "벼리", "#join-room");
  await B.click("#team-tiger");
  await B.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const spawns = [await A.evaluate(() => document.body.dataset.spawn), await B.evaluate(() => document.body.dataset.spawn)];
  if (spawns[0] !== "defend_1" || spawns[1] !== "defend_2") throw new Error(`시작 자리가 defend_1, defend_2 가 아니다 (${spawns})`);
  await B.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await B.waitForFunction(() => window.__tap?.ready, null, { timeout: 10_000 });
  // A: 화면을 눌러 마우스를 잠그고, 아래로 0.12 라디안 (눈 1.6m 에서 4m 앞 몸통 1.1m 쯤)
  await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await A.waitForFunction(() => !!document.pointerLockElement);
  for (let k = 0; k < 6; k++) {
    await A.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 + ((k + 1) * 0.12) / SENS / 6);
    await wait(16);
  }
  await wait(1200);

  const dir = join(out, "장");
  registerFrames(join(dir, "A"), join(out, "A화면.webm"));
  registerFrames(join(dir, "B"), join(out, "B화면.webm"));
  const castA = await screencast(A, join(dir, "A"));
  const castB = await screencast(B, join(dir, "B"));
  await wait(500);
  const clicks = [];
  for (let i = 0; i < SHOTS; i++) {
    clicks.push(Date.now());
    await A.mouse.down();
    await wait(40);
    await A.mouse.up();
    await wait(700);
  }
  await wait(800);
  await castA.stop();
  await castB.stop();
  await wait(300);
  const trA = await A.evaluate(() => window.__hit);
  const trB = await B.evaluate(() => window.__hit);
  const rec = await pull(B);
  record.trace = { A: trA, B: trB };

  // 1) A 화면의 피
  const shown = trA.dom.filter((d) => d.k === "hitShown").map((d) => {
    const [n, victim, rt, drawn] = d.v.split(":").map(Number);
    return { t: d.t, n, victim, rt, drawn, lag: drawn - rt };
  });
  const badLag = shown.filter((s) => !(s.lag >= 0 && s.lag < GOLD.lagTicks));
  row(`A 화면의 B 몸의 피: 그린 장의 이어 그리는 방 시각 - 판정의 방 시각`, shown.length ? `${shown.length}번, ${Math.min(...shown.map((s) => s.lag)).toFixed(2)} ~ ${Math.max(...shown.map((s) => s.lag)).toFixed(2)}틱, 벗어난 것 ${badLag.length}` : "못 잼 (그린 맞힘이 없다)", `0 이상 ${GOLD.lagTicks}틱 미만, ${GOLD.hitsMin}번 넘게`, shown.length > GOLD.hitsMin && badLag.length === 0);

  // 2), 3), 4) B 화면: 내가 맞은 snap 을 받은 때부터
  const got = trB.ws.filter((w) => w.hurts > 0);
  const after = (t0, k, pred) => trB.dom.find((d) => d.t >= t0 && d.k === k && pred(d));
  const idx = (perf) => Math.round((rec.ctxOf(perf) - rec.t0) * rec.rate);
  const mono = rec.xl.map((v, i) => (v + rec.xr[i]) / 2);
  const each = got.map((w) => {
    const hpPrev = [...trB.dom].reverse().find((d) => d.k === "hp" && d.t < w.t)?.v;
    const hp = after(w.t, "hp", (d) => d.v !== hpPrev);
    const hurt = after(w.t, "hurt", (d) => d.v > 0);
    const arrow = after(w.t, "arrow", (d) => d.v !== null);
    const a = idx(w.t);
    const s = onsetOf(mono, rec.rate, a - Math.round(rec.rate * 0.02), a + Math.round(rec.rate * 0.3));
    return { rt: w.rt, hp: hp ? hp.t - w.t : null, hurt: hurt ? hurt.t - w.t : null, arrow: arrow ? arrow.t - w.t : null, arrowDeg: arrow ? angle(arrow.v) : null, sound: s == null ? null : ((s - a) / rec.rate) * 1000 };
  });
  record.B = each;
  const worst = (k) => each.reduce((m, e) => Math.max(m, e[k] ?? Infinity), 0);
  const fmt = (v) => (Number.isFinite(v) ? `${v.toFixed(0)}ms` : "못 봄");
  // 쓰러진 뒤의 맞음은 없다 (쓰러진 사람은 맞지 않는다). 쓰러지는 발은 화살표 대신 쓰러짐 화면 (화살표는 숨는다)
  const alive = each.filter((e, i) => trB.ws.filter((w) => w.hurts > 0)[i].hits.every((h) => h[1] !== undefined && !h[3]));
  row(`B 화면의 체력 숫자: 판정이 담긴 snap 을 받고`, got.length ? `가장 늦은 ${fmt(worst("hp"))} (${got.length}번)` : "못 잼 (맞은 snap 이 없다)", `${GOLD.hudMs}ms 안, ${GOLD.hitsMin}번 넘게`, got.length > GOLD.hitsMin && worst("hp") <= GOLD.hudMs);
  row(`B 화면의 붉은 가장자리: 받고`, got.length ? `가장 늦은 ${fmt(worst("hurt"))}` : "못 잼", `${GOLD.hudMs}ms 안`, got.length > GOLD.hitsMin && worst("hurt") <= GOLD.hudMs);
  const arrowWorst = alive.reduce((m, e) => Math.max(m, e.arrow ?? Infinity), 0);
  const degs = alive.map((e) => e.arrowDeg).filter((v) => v != null);
  const degWorst = degs.reduce((m, v) => Math.max(m, angDiff(v, 180)), 0);
  row(`B 화면의 피해 방향 화살표: 받고 (쓰러지지 않은 맞음 ${alive.length}번)`, alive.length ? `가장 늦은 ${fmt(arrowWorst)}` : "못 잼", `${GOLD.hudMs}ms 안`, alive.length > 3 && arrowWorst <= GOLD.hudMs);
  row(`화살표가 가리키는 쪽: A 는 B 의 뒤 (180도)`, degs.length ? `가장 벗어난 ${degWorst.toFixed(1)}도 (${degs.length}번)` : "못 잼", `${GOLD.arrowDeg}도 안`, degs.length > 3 && degWorst <= GOLD.arrowDeg);
  const soundWorst = worst("sound");
  row(`B 의 맞은 소리 (두 귀 녹음에서 소리가 시작한 때): 받고`, got.length ? `가장 늦은 ${fmt(soundWorst)}, 가장 이른 ${fmt(each.reduce((m, e) => Math.min(m, e.sound ?? Infinity), Infinity))}` : "못 잼", `0 ~ ${GOLD.soundMs}ms`, got.length > GOLD.hitsMin && each.every((e) => e.sound != null && e.sound >= -5) && soundWorst <= GOLD.soundMs);

  // 사진과 영상: 맞힘마다 A 화면(피를 그린 장)과 B 화면(받은 뒤 첫 장), 앞의 여섯
  makeVideo(join(dir, "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  makeVideo(join(dir, "B"), castB.shots.map((s) => s.t), join(out, "B화면.webm"));
  // 화면 전송의 시각과 페이지의 performance.now 를 잇는다. 벽시계 차이(Date.now - performance.now)만으로는 고른 장이 100ms 넘게
  // 일렀다 (맞힘 표시가 붉은 동안의 장만 골라 피가 없어 보였다, 2026-11-07). 그래서 A 조준점의 맞힘 표시가 처음 뜬 때(페이지)와
  // 화면 전송에서 조준점 선이 처음 하얘진 장을 맞춘다 (사진 고르기에만 쓴다. 판정 줄은 페이지 안의 시각만 쓴다)
  const offA0 = await A.evaluate(() => Date.now() - performance.now());
  const offB = await B.evaluate(() => Date.now() - performance.now());
  const frameAt = (shots, ms) => shots.find((s) => s.t * 1000 >= ms) ?? shots.at(-1);
  const whiteAt = (file) => {
    // 맞힘 표시는 0.15초 동안 초록 선이 하얗게 (style.css 의 hitmark)
    const r = ffmpegSync(["-v", "error", "-i", file, "-vf", `crop=48:48:${VIEWPORT.width / 2 - 24}:${VIEWPORT.height / 2 - 24}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    let n = 0;
    for (let i = 0; i + 2 < r.stdout.length; i += 3) if (r.stdout[i] > 215 && r.stdout[i + 1] > 215 && r.stdout[i + 2] > 215) n += 1;
    return n >= 8;
  };
  let offA = offA0;
  const cross0 = trA.dom.find((d) => d.k === "cross");
  if (cross0) {
    const from = castA.shots.indexOf(frameAt(castA.shots, cross0.t + offA0 - 400));
    const red = castA.shots.slice(from, from + 60).find((f) => whiteAt(f.file));
    if (red) offA = red.t * 1000 - cross0.t;
  }
  record.photoClock = { offA0, offA, shift: offA - offA0 };
  const pics = [];
  const labels = [];
  for (const s of shown.slice(0, 6)) {
    const f = frameAt(castA.shots, s.t + offA + 17);
    pics.push(f.file);
    labels.push(`A ${s.n}번째 피 (판정 ${s.rt}, 그림 ${s.drawn.toFixed(1)})`);
  }
  for (const [i, w] of got.slice(0, 6).entries()) {
    const f = frameAt(castB.shots, w.t + offB + 40);
    pics.push(f.file);
    labels.push(`B ${i + 1}번째 맞음 (체력 ${each[i].hp == null ? "?" : "바뀜"})`);
  }
  // 맞힘이 없는 판(고치기 전)은 쏜 때부터 0.1초 뒤의 두 화면
  if (!pics.length)
    for (const [i, c] of clicks.slice(0, 6).entries()) {
      pics.push(frameAt(castA.shots, c + 100).file);
      labels.push(`A ${i + 1}번째 쏨 +0.1초`);
    }
  if (pics.length <= 6)
    for (const [i, c] of clicks.slice(0, 6).entries()) {
      pics.push(frameAt(castB.shots, c + 150).file);
      labels.push(`B ${i + 1}번째 쏨 +0.15초`);
    }
  await sheet(browser, pics, labels, join(out, "맞은장면.png"), 6, 320);
  // A 화면의 조준점 둘레(B 의 몸)를 잘라: 맞힘 셋마다 피를 그린 장의 앞 2장부터 두 장 걸러 뒤 12장까지
  const crops = [];
  const cropLabels = [];
  mkdirSync(join(out, "잘라냄"), { recursive: true });
  const marks = shown.length ? shown.slice(0, 3).map((s) => ({ ms: s.t + offA, name: `${s.n}번째 피` })) : clicks.slice(0, 3).map((c, i) => ({ ms: c + 100, name: `${i + 1}번째 쏨` }));
  for (const m of marks) {
    const k = castA.shots.indexOf(frameAt(castA.shots, m.ms));
    for (let d = -2; d <= 12; d += 2) {
      const f = castA.shots[k + d];
      if (!f) continue;
      const to = join(out, "잘라냄", `${crops.length}.jpg`);
      ffmpegSync(["-v", "error", "-y", "-i", f.file, "-vf", `crop=320:240:${VIEWPORT.width / 2 - 160}:${VIEWPORT.height / 2 - 140}`, to]);
      crops.push(to);
      cropLabels.push(`${m.name} ${d >= 0 ? "+" : ""}${d}장`);
    }
  }
  await sheet(browser, crops, cropLabels, join(out, "피_가까이.png"), 8, 240);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진과 영상: ${relative(ROOT, out)}/ (맞은장면.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
