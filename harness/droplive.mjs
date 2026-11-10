// 떨어진 폭탄이 같은 팀 화면에만 (기획서 4-3, docs/하네스.md 51.3). 배포 빌드 두 창, 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계.
// 게임 서버가 배포 빌드를 --static 으로 내주고 시험 자리 길(testseat.mjs)을 켠다. A(청랑 공격, 폭탄 주인)는 ?mode=bomb&spawn=at:... 로
// 폭탄전 방을 만들어 장터 안에서 발밑을 내려다보고, B(적호 수비)는 방 링크로 들어와 5m 떨어져 A 를 본다. 싸움이 되면 A 가 G 로 폭탄을
// 떨어뜨리고, Shift 와 S 로 뒤로 걸었다가 W 로 돌아와 줍는다 (크롬 안으로 넣는 키보드). 금은 기획서 4-3 의 '두 창 검사의 재는 법'.
//  (1) A 화면에 '폭탄 떨어짐' 이 떨어진 소식을 받고 100ms 안에 뜨고, 주운 소식을 받고 100ms 안에 사라진다
//  (2) B 화면에는 0번, B 가 받은 소식에 떨어진 자리와 주인 0번, B 화면의 폭탄 기록 0
//  (3) A 화면이 그린 떨어진 폭탄 자리 = 서버의 자리 (0.01m 안), A 화면 아래 가운데 320×360 이 떨어뜨리기 전보다 200px 넘게 바뀜
// 사진: 떨어짐장면.png 를 사람(Claude)이 연다.
//
//   cd harness && npm run droplive
//   cd harness && npm run droplive -- --root <다른 작업 사본> --label 고치기전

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
const GOLD = { noteMs: 100, enemyNotes: 0, enemyDropped: 0, drawTol: 0.01, changedPx: 200 };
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

const out = join(makeOutDir("droplive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 자리: A(공격, 폭탄 주인)는 장터 안 P 에서 남쪽을 보며 발밑을 내려다본다. B(수비)는 P 에서 5m 떨어진 트인 자리에서 A 쪽을 본다
const P = plantSpot(PLAN, BOXES);
const yawToward = (from, to) => (Math.atan2(-(to[0] - from[0]), to[1] - from[1]) * 180) / Math.PI;
let Bspot = null;
for (let a = 0; a < 360 && !Bspot; a += 15) {
  const r = (a * Math.PI) / 180;
  const b = [P[0] + 5 * Math.sin(r), P[1] + 5 * Math.cos(r)];
  // A 의 뒤(북쪽)는 피한다: A 가 뒤로 걸어 비켜선다
  if (Math.cos(r) > 0.3) continue;
  if (isOpen(PLAN, BOXES, ...b) && clearLine(BOXES, [b[0], b[1], 1.7], [P[0], P[1], 0.3])) Bspot = b;
}
if (!Bspot) throw new Error("B 가 설 자리가 없다");
const B_YAW = yawToward(Bspot, P);
// 발밑을 내려다본다: 고개 한도(바로 아래)를 넘게 내려 한도에 닿게 한다. 1.2 라디안만 내렸을 때는 발밑이 화면 아래 끝에 걸려 어두운 바닥에
// 묻혔고, 견준 두 장의 차이 254px 는 폭탄이 아니라 마우스를 움직인 뒤의 손과 총의 흔들림이었다 (2026-11-10 처음 판, 그림을 열어 보고 알았다)
const A_PITCH = 2.0;

// 페이지 안: 받은 round 소식과 폭탄 기록이 바뀐 시각
function bombTrace() {
  const tr = (window.__bomb = { rounds: [], dom: [], note: [] });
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
    const note = document.getElementById("bomb-note");
    if (note) new MutationObserver(() => tr.note.push({ t: performance.now(), shown: !note.hidden, text: note.textContent })).observe(note, { attributes: true, attributeFilter: ["hidden"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-droplive-"));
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
// 견주는 네모 [x, y, 너비, 높이]: 발밑을 내려다본 A 화면에서 떨어진 폭탄이 놓이는 조준점 둘레 (가로 520 ~ 760, 세로 300 ~ 480).
// 2026-11-10 4-8 에서 고침: 처음 네모(가로 480 ~ 800, 세로 360 ~ 720)는 오른쪽 끝에 1인칭 왼팔 소매 가장자리가 걸쳐, 가만히 서 있어도
// 숨쉬기 흔들림으로 그 가장자리가 오가며 잡음이 판마다 8 ~ 66px 로 흔들렸다 (금 50px 아래를 넘나듦. 다섯 판을 칠해 보니 바뀐 픽셀이
// 모두 가로 760 ~ 800, 세로 600 ~ 720 의 소매 끝이었다). 폭탄은 조준점 바로 아래에 눕는다 (4-3 의 그림). 금은 그대로
const BOX = [520, 300, 240, 180];
// 두 장의 같은 네모에서 RGB 차이가 40 넘는 픽셀 수
function changedPx(a, b, x, y, w, h) {
  const crop = (f) => ffmpegSync(["-v", "error", "-i", f, "-vf", `crop=${w}:${h}:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).stdout;
  const p = crop(a);
  const q = crop(b);
  let n = 0;
  for (let i = 0; i + 2 < Math.min(p.length, q.length); i += 3) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 40) n += 1;
  return n;
}

const record = { gold: GOLD, label: LABEL, root: SRC, spot: P, B: Bspot };
try {
  const A = await open(`${BASE}/?mode=bomb&spawn=${atSpawn(P[0], P[1], 180)}`, false);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  const B = await open(`${link}?spawn=${atSpawn(Bspot[0], Bspot[1], Math.round(B_YAW))}`, false);
  await join_(B, "벼리", "#join-room");
  record.teams = [await A.evaluate(() => document.body.dataset.team), await B.evaluate(() => document.body.dataset.team)];
  for (const pg of [A, B]) {
    await pg.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await pg.waitForFunction(() => !!document.pointerLockElement);
  }
  const dir = join(out, "장");
  registerFrames(join(dir, "A"), join(out, "A화면.webm"));
  registerFrames(join(dir, "B"), join(out, "B화면.webm"));
  const castA = await screencast(A, join(dir, "A"));
  const castB = await screencast(B, join(dir, "B"));
  record.fight = await A.waitForFunction(() => window.__bomb.rounds.at(-1)?.phase === "fight", null, { timeout: (DOC.prepSeconds + 10) * 1000 }).then(() => true, () => false);
  // 발밑을 내려다본다 (싸움이 시작된 뒤에). 마우스는 창 아래 끝에서 멈춰 한 번에 가운데에서 360px (0.79 라디안)까지만 끌린다.
  // 처음 판들은 그래서 A 가 벽을 보고 있었다 (2026-11-10, 그림을 열어 보고 알았다). 사람이 마우스를 들어 옮기듯 끌고, Esc 로 잠금을 풀고,
  // 가운데로 옮겨 다시 눌러 잠그고(잠기지 않은 화면을 누르면 쏘지 않고 잠근다), 또 끈다
  await A.bringToFront();
  let left = A_PITCH / SENS;
  while (left > 0) {
    const d = Math.min(left, 300);
    for (let k = 1; k <= 6; k++) {
      await A.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 + (d * k) / 6);
      await wait(16);
    }
    left -= d;
    if (left <= 0) break;
    await A.keyboard.press("Escape");
    await A.waitForFunction(() => !document.pointerLockElement);
    await A.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await A.waitForFunction(() => !!document.pointerLockElement);
  }
  // 손과 총의 흔들림이 가라앉게
  await wait(1500);
  await A.screenshot({ path: join(out, "A_내려다봄.png") });
  const quietAt = Date.now();
  await wait(1000);
  const meId = await A.evaluate(() => window.__bomb.rounds.at(-1)?.bomb?.carrier ?? null);
  record.carrier = meId;
  // G 로 떨어뜨린다
  const gAt = Date.now();
  await A.keyboard.press("KeyG");
  const dropMsg = await A.waitForFunction(() => window.__bomb.rounds.find((r) => r.bomb?.dropped), null, { timeout: 3000 }).then((h) => h.jsonValue(), () => null);
  await wait(1000);
  const afterDropAt = Date.now();
  // 뒤로 걸었다가 돌아와 줍는다 (떨어뜨린 사람은 한 번 나갔다 들어와야 줍는다)
  await A.keyboard.down("ShiftLeft");
  await A.keyboard.down("KeyS");
  await wait(700);
  await A.keyboard.up("KeyS");
  await wait(400);
  const backAt = Date.now();
  await A.keyboard.down("KeyW");
  const pickMsg = dropMsg ? await A.waitForFunction(() => { const r = window.__bomb.rounds; const k = r.findIndex((x) => x.bomb?.dropped); return k >= 0 && r.slice(k + 1).find((x) => x.bomb && !x.bomb.dropped && x.bomb.carrier != null); }, null, { timeout: 4000 }).then((h) => h.jsonValue(), () => null) : null;
  await A.keyboard.up("KeyW");
  await A.keyboard.up("ShiftLeft");
  await wait(1200);
  await castA.stop();
  await castB.stop();
  await wait(300);
  const trA = await A.evaluate(() => window.__bomb);
  const trB = await B.evaluate(() => window.__bomb);
  record.dropMsg = dropMsg;
  record.pickMsg = pickMsg;
  record.notes = { A: trA.note, B: trB.note };

  // (1) A 화면의 글자
  const shownA = trA.note.find((n) => n.shown);
  const hiddenA = pickMsg ? trA.note.find((n) => !n.shown && n.t >= pickMsg.t) : null;
  row("A(같은 팀) 화면에 '폭탄 떨어짐': 떨어진 소식을 받고", dropMsg && shownA ? `${(shownA.t - dropMsg.t).toFixed(0)}ms ('${shownA.text}')` : `못 잼 (${dropMsg ? "글자가 뜨지 않음" : "떨어지지 않음"})`, `${GOLD.noteMs}ms 안`, !!dropMsg && !!shownA && shownA.t - dropMsg.t >= 0 && shownA.t - dropMsg.t <= GOLD.noteMs);
  row("A 화면의 글자가 주운 소식을 받고 사라짐", pickMsg && hiddenA ? `${(hiddenA.t - pickMsg.t).toFixed(0)}ms` : `못 잼 (${pickMsg ? "사라지지 않음" : "줍지 않음"})`, `${GOLD.noteMs}ms 안`, !!pickMsg && !!hiddenA && hiddenA.t - pickMsg.t <= GOLD.noteMs);
  // (2) B(상대) 화면
  const bShown = trB.note.filter((n) => n.shown).length;
  const bDropped = trB.rounds.filter((r) => r.bomb && "dropped" in r.bomb && r.bomb.dropped).length + trB.rounds.filter((r) => r.bomb && r.bomb.carrier != null).length;
  const bDrawn = trB.dom.filter((d) => d.dropped || d.bomb).length;
  row("B(상대) 화면에 '폭탄 떨어짐' 이 뜬 번", `${bShown}`, `${GOLD.enemyNotes}`, !!dropMsg && bShown === GOLD.enemyNotes);
  row("B 가 받은 소식에 떨어진 자리나 주인, B 화면의 폭탄 기록", `${bDropped}, ${bDrawn} (B 가 받은 round 소식 ${trB.rounds.length})`, `${GOLD.enemyDropped}, 0`, !!dropMsg && trB.rounds.length > 0 && bDropped === 0 && bDrawn === 0);
  // (3) A 화면이 그린 자리와 픽셀
  const drawn = trA.dom.find((d) => d.dropped);
  if (!dropMsg) row("A 화면이 그린 떨어진 폭탄 자리 = 서버의 자리", "못 잼 (떨어지지 않음)", `${GOLD.drawTol}m 안`, false);
  else {
    const at = dropMsg.bomb.dropped.at;
    const d = drawn ? drawn.dropped.split(":").slice(1).map(Number) : null;
    const off = d ? Math.hypot(d[0] - at[0], d[1] - at[1], d[2] - at[2]) : null;
    row("A 화면이 그린 떨어진 폭탄 자리 = 서버의 자리", off == null ? "못 잼 (그린 기록 없음)" : `${off.toFixed(4)}m`, `${GOLD.drawTol}m 안`, off != null && off <= GOLD.drawTol);
  }
  const offA = await A.evaluate(() => Date.now() - performance.now());
  const offB = await B.evaluate(() => Date.now() - performance.now());
  const frameAt = (shots, ms) => shots.find((s) => s.t * 1000 >= ms) ?? shots.at(-1);
  const beforeA = frameAt(castA.shots, gAt - 200);
  const afterA = frameAt(castA.shots, afterDropAt - 100);
  const px = changedPx(beforeA.file, afterA.file, ...BOX);
  // 재는 법: 떨어뜨리기 전 두 장(1초 사이)의 같은 네모의 차이가 잡음이다. 금의 4분의 1 아래여야 그 금이 폭탄을 잰다
  const noise = changedPx(frameAt(castA.shots, quietAt).file, beforeA.file, ...BOX);
  row("재는 법: 떨어뜨리기 전 두 장(1초 사이)의 같은 네모 차이", `${noise}px`, `${GOLD.changedPx / 4}px 아래`, noise < GOLD.changedPx / 4);
  ffmpegSync(["-v", "error", "-y", "-i", frameAt(castA.shots, quietAt).file, join(out, "A_잡음앞장.png")]);
  // 견준 두 장을 통째로 남긴다 (사람이 연다)
  ffmpegSync(["-v", "error", "-y", "-i", beforeA.file, join(out, "A_떨어뜨리기전.png")]);
  ffmpegSync(["-v", "error", "-y", "-i", afterA.file, join(out, "A_떨어뜨린뒤.png")]);
  row(`A 화면 조준점 둘레 ${BOX[2]}×${BOX[3]} 이 떨어뜨리기 전보다 바뀐 픽셀`, `${px}px`, `${GOLD.changedPx}px 넘게`, !!dropMsg && px > GOLD.changedPx);

  // 사진과 영상
  makeVideo(join(dir, "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  makeVideo(join(dir, "B"), castB.shots.map((s) => s.t), join(out, "B화면.webm"));
  const pics = [];
  const labels = [];
  const add = (shots, ms, label) => (pics.push(frameAt(shots, ms).file), labels.push(label));
  add(castA.shots, gAt - 200, "A 떨어뜨리기 전 (발밑)");
  add(castA.shots, afterDropAt - 100, "A 떨어뜨린 뒤 0.9초");
  add(castA.shots, backAt, "A 뒤로 걸은 뒤");
  add(castA.shots, pickMsg ? pickMsg.t + offA + 300 : backAt + 1500, pickMsg ? "A 주운 뒤 0.3초" : "A 돌아온 뒤");
  add(castB.shots, gAt - 200, "B 떨어뜨리기 전");
  add(castB.shots, afterDropAt - 100, "B 떨어뜨린 뒤 0.9초");
  add(castB.shots, backAt, "B A 가 뒤로 걸은 뒤");
  add(castB.shots, pickMsg ? pickMsg.t + offB + 300 : backAt + 1500, "B 끝");
  await sheet(browser, pics, labels, join(out, "떨어짐장면.png"), 4, 400);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진과 영상: ${relative(ROOT, out)}/ (떨어짐장면.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
