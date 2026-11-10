// 폭탄이 다른 사람 화면에 보이고 똑딱임이 빨라지는가 (기획서 4-2, docs/하네스.md 51.2). 배포 빌드 두 창, 실제 크롬(화면 없는 크롬,
// 그래픽 카드로 그린다), 실제 시계. 게임 서버가 배포 빌드를 --static 으로 내주고 시험 자리 길(testseat.mjs)을 켠다.
// A(청랑 공격, 폭탄 주인)는 주소 ?mode=bomb&spawn=at:... 로 폭탄전 방을 만들어 장터 안에 서고, B(적호 수비)는 방 링크로 들어와 폭탄 자리에서
// 5m 떨어져 그쪽을 보고 마우스로 내려다본다. 싸움이 되면 A 가 E 를 누르고 있어 설치한다 (크롬 안으로 넣는 키보드, 사람처럼). 둘 다
// 그대로 서서 터질 때까지 기다린다. B 의 두 귀를 녹음하고(soundtap.mjs 의 audioTap) 두 창의 화면을 장마다 받는다.
// 금은 기획서 4-2 의 '두 창 검사의 재는 법'.
//  1) B 화면의 기록(data-bomb, 사람에게는 보이지 않는다)이 그린 폭탄 자리 = 서버의 폭탄 자리 (0.01m 안)
//  2) 설치 소식을 받고 100ms 안에 그림
//  3) B 화면 가운데 둘레 160×120 이 설치 전 장과 견주어 200px 넘게 바뀜
//  4) 터지기 전 10초의 1초 칸 열이 모두 똑딱임 3번 이상, 그 앞 10초의 칸은 1 ~ 2번
// 사진: 폭탄장면.png (A 와 B 의 설치 전, 설치 뒤, 터지기 전, 터짐) 를 사람(Claude)이 연다. 영상은 A화면.webm, B화면.webm.
//
//   cd harness && npm run bomblive
//   cd harness && npm run bomblive -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { readFileSync } from "node:fs";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { atSpawn, isOpen, plantSpot } from "./bomblib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { audioTap, pull } from "./soundtap.mjs";
import { buildColliders } from "../shared/sim/collision.js";
import { clearLine } from "../shared/sim/grenade.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const GOLD = { drawTol: 0.01, drawMs: 100, changedPx: 200, fastMin: 3, slowMin: 1, slowMax: 2 };
const SENS = 0.0022; // 마우스 1px 에 도는 각 (라디안, 기본 감도)
const BEEP_HZ = 2300;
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

const out = join(makeOutDir("bomblive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 자리: 폭탄 자리 P 는 장터 안. B 는 P 에서 5m 떨어진 트인 빈자리에서 P 쪽을 내려다본다 (P 에서 B 로 단위 벡터 u).
// A 는 B 의 눈길과 직각인 쪽(v)으로 P 에서 2m 떨어져 P 를 보고 서 있다가 Shift 로 걸어 들어와 설치하고, 뒤로 걸어 처음 자리로 비켜선다.
// 폭탄 위에 서 있으면 다리가 폭탄을 가리고, B 쪽으로 비켜서면 A 몸이 화면을 덮는다 (2026-11-10 처음 판에서 그랬다)
const P = plantSpot(PLAN, BOXES);
const yawToward = (from, to) => (Math.atan2(-(to[0] - from[0]), to[1] - from[1]) * 180) / Math.PI;
let Bspot = null;
let A_SPOT = null;
for (let a = 180; a < 540 && !(Bspot && A_SPOT); a += 15) {
  const r = (a * Math.PI) / 180;
  const u = [Math.sin(r), Math.cos(r)];
  const b = [P[0] + 5 * u[0], P[1] + 5 * u[1]];
  if (!isOpen(PLAN, BOXES, ...b) || !clearLine(BOXES, [b[0], b[1], 1.7], [P[0], P[1], 0.1])) continue;
  for (const sgn of [1, -1]) {
    const a2 = [P[0] - sgn * 2 * u[1], P[1] + sgn * 2 * u[0]];
    if (isOpen(PLAN, BOXES, ...a2) && isOpen(PLAN, BOXES, (a2[0] + P[0]) / 2, (a2[1] + P[1]) / 2)) {
      Bspot = b;
      A_SPOT = a2;
      break;
    }
  }
}
if (!Bspot) throw new Error("B 와 A 가 설 자리가 없다");
const B_YAW = yawToward(Bspot, P);
const B_PITCH = Math.atan2(1.7 - 0.08, 5); // 내려다보는 각

// 페이지 안: 받은 round 소식과 폭탄 기록이 바뀐 시각
function bombTrace() {
  const tr = (window.__bomb = { rounds: [], dom: [] });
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
  const start = () =>
    new MutationObserver(() => tr.dom.push({ t: performance.now(), bomb: document.body.dataset.bomb ?? null, beeps: document.body.dataset.bombBeeps ?? null })).observe(document.body, { attributes: true, attributeFilter: ["data-bomb", "data-bomb-beeps"] });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-bomblive-"));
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
// 두 장의 화면 가운데 둘레 w×h 에서 RGB 차이가 40 넘는 픽셀 수
function changedPx(a, b, w = 160, h = 120) {
  const crop = (f) => ffmpegSync(["-v", "error", "-i", f, "-vf", `crop=${w}:${h}:${VIEWPORT.width / 2 - w / 2}:${VIEWPORT.height / 2 - h / 2}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).stdout;
  const x = crop(a);
  const y = crop(b);
  let n = 0;
  for (let i = 0; i + 2 < Math.min(x.length, y.length); i += 3) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 40) n += 1;
  return n;
}
// 녹음에서 BEEP_HZ 의 소리가 시작한 자리 (초): 5ms 창의 Goertzel 세기가 문턱을 넘는 곳, 120ms 안에 다시 세지 않는다.
// 처음 판(2026-11-10)은 60ms 로 두어 담에서 되튀는 소리(30 ~ 100ms 뒤)를 한 번 더 세어 모든 칸이 두 배였다. 120ms 는 똑딱임의 가장
// 짧은 간격(0.15초)보다 짧다. 센 수가 화면이 낸 수(data-bomb-beeps)와 같은지 따로 본다
function beepOnsets(mono, rate, from, to) {
  const win = Math.round(rate * 0.005);
  const k = (2 * Math.PI * BEEP_HZ) / rate;
  const pow = [];
  for (let s = from; s + win <= to; s += win) {
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < win; i++) {
      const v = mono[s + i] + 2 * Math.cos(k) * s1 - s2;
      s2 = s1;
      s1 = v;
    }
    pow.push(s1 * s1 + s2 * s2 - 2 * Math.cos(k) * s1 * s2);
  }
  const sorted = [...pow].sort((a, b) => a - b);
  const top = sorted[Math.floor(sorted.length * 0.995)] ?? 0;
  const th = top * 0.15;
  const onsets = [];
  let last = -Infinity;
  // 솟음: 문턱을 넘고, 바로 앞 50ms(창 열 개, 바로 앞 창 하나는 뺀다) 평균의 4배를 넘는다. 지붕 덮인 곳의 꼬리(0.7초)는 서서히 줄어
  // 문턱을 다시 넘어도 솟지 않는다 (60ms 만 두었을 때 꼬리와 되튐을 더 세어 84 / 60 이었다)
  for (let i = 11; i < pow.length; i++) {
    if (pow[i] <= th || i - last <= 24) continue;
    let m = 0;
    for (let j = i - 11; j < i - 1; j++) m += pow[j];
    if (pow[i] > (4 * m) / 10) onsets.push((from + i * win) / rate), (last = i);
  }
  return { onsets, top, pow, th, from, win };
}

const record = { gold: GOLD, label: LABEL, root: SRC, spot: P, B: Bspot };
try {
  const A = await open(`${BASE}/?mode=bomb&spawn=${atSpawn(A_SPOT[0], A_SPOT[1], Math.round(yawToward(A_SPOT, P)))}`, false);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  const B = await open(`${link}?spawn=${atSpawn(Bspot[0], Bspot[1], Math.round(B_YAW))}`, true);
  await join_(B, "벼리", "#join-room");
  record.teams = [await A.evaluate(() => document.body.dataset.team), await B.evaluate(() => document.body.dataset.team)];
  // 둘 다 화면을 눌러 마우스를 잠근다. B 는 폭탄 자리를 내려다본다
  await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await A.waitForFunction(() => !!document.pointerLockElement);
  await B.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await B.waitForFunction(() => !!document.pointerLockElement && window.__tap?.ready, null, { timeout: 10_000 });
  for (let k = 0; k < 6; k++) {
    await B.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 + ((k + 1) * B_PITCH) / SENS / 6);
    await wait(16);
  }
  const dir = join(out, "장");
  registerFrames(join(dir, "A"), join(out, "A화면.webm"));
  registerFrames(join(dir, "B"), join(out, "B화면.webm"));
  const castA = await screencast(A, join(dir, "A"));
  const castB = await screencast(B, join(dir, "B"));
  // 싸움까지
  // (고치기 전 판은 폭탄전 방이 없어 round 소식이 오지 않는다. 준비 시간만큼 기다리고 같은 손짓을 한다)
  record.fight = await A.waitForFunction(() => window.__bomb.rounds.at(-1)?.phase === "fight", null, { timeout: (DOC.prepSeconds + 10) * 1000 }).then(() => true, () => false);
  await wait(500);
  const walkAt = Date.now();
  await A.keyboard.down("ShiftLeft");
  await A.keyboard.down("KeyW");
  await wait(900);
  await A.keyboard.up("KeyW");
  await A.keyboard.up("ShiftLeft");
  await wait(400);
  const pressAt = Date.now();
  await A.keyboard.down("KeyE");
  let planted = null;
  try {
    await B.waitForFunction(() => window.__bomb.rounds.some((r) => r.planted != null), null, { timeout: (DOC.plantSeconds + 3) * 1000 });
    planted = await B.evaluate(() => window.__bomb.rounds.find((r) => r.planted != null));
  } catch {}
  await A.keyboard.up("KeyE");
  record.planted = planted;
  // 비켜선다 (뒤로, 동쪽)
  await A.keyboard.down("ShiftLeft");
  await A.keyboard.down("KeyS");
  await wait(1500);
  await A.keyboard.up("KeyS");
  await A.keyboard.up("ShiftLeft");
  const clearAt = Date.now();
  // 터질 때까지 (고치기 전 판은 설치가 없어 그만큼만 기다린다)
  let ended = null;
  try {
    await B.waitForFunction(() => window.__bomb.rounds.some((r) => r.result), null, { timeout: (DOC.bombSeconds + 5) * 1000 });
    ended = await B.evaluate(() => window.__bomb.rounds.find((r) => r.result));
  } catch {}
  await wait(1500);
  await castA.stop();
  await castB.stop();
  await wait(300);
  const trB = await B.evaluate(() => window.__bomb);
  record.ended = ended;
  record.dom = trB.dom.slice(0, 5);

  // 1) 2) 그린 자리와 때
  const drawn = trB.dom.find((d) => d.bomb);
  if (!planted) {
    row("B 화면의 폭탄 자리 = 서버의 폭탄 자리", "못 잼 (설치되지 않음)", `${GOLD.drawTol}m 안`, false);
    row("설치 소식을 받고 그리기까지", "못 잼", `${GOLD.drawMs}ms 안`, false);
  } else {
    const at = planted.bomb?.at;
    const d = drawn ? drawn.bomb.split(":").slice(1).map(Number) : null;
    const off = d && at ? Math.hypot(d[0] - at[0], d[1] - at[1], d[2] - at[2]) : null;
    row("B 화면의 폭탄 자리 = 서버의 폭탄 자리", off == null ? "못 잼 (그린 기록 없음)" : `${off.toFixed(4)}m (서버 ${at.map((v) => v.toFixed(2)).join(", ")})`, `${GOLD.drawTol}m 안`, off != null && off <= GOLD.drawTol);
    const lag = drawn ? drawn.t - planted.t : null;
    row("설치 소식을 받고 그리기까지", lag == null ? "못 잼" : `${lag.toFixed(0)}ms`, `${GOLD.drawMs}ms 안`, lag != null && lag >= 0 && lag <= GOLD.drawMs);
  }
  // 3) 화면에서 바뀐 픽셀: A 가 걸어 들어오기 전 장과 설치하고 A 가 비켜선 0.4초 뒤 장 (둘 다 A 는 가운데 네모 밖)
  const offB = await B.evaluate(() => Date.now() - performance.now());
  const frameAt = (shots, ms) => shots.find((s) => s.t * 1000 >= ms) ?? shots.at(-1);
  const before = frameAt(castB.shots, walkAt - 200);
  const after = frameAt(castB.shots, clearAt + 400);
  const px = changedPx(before.file, after.file);
  row("B 화면 가운데 160×120 이 설치 전보다 바뀐 픽셀", `${px}px`, `${GOLD.changedPx}px 넘게`, !!planted && px > GOLD.changedPx);

  // 4) 똑딱임
  const rec = await pull(B);
  const mono = rec.xl.map((v, i) => (v + rec.xr[i]) / 2);
  const idx = (perf) => Math.round((rec.ctxOf(perf) - rec.t0) * rec.rate);
  if (!planted || !ended || ended.result?.reason !== "exploded") {
    row("터지기 전 10초의 1초 칸마다 똑딱임", `못 잼 (${!planted ? "설치되지 않음" : "폭발로 끝나지 않음"})`, `모두 ${GOLD.fastMin}번 이상`, false);
    row("그 앞 10초의 1초 칸마다 똑딱임 (대조)", "못 잼", `${GOLD.slowMin} ~ ${GOLD.slowMax}번`, false);
  } else {
    const boom = ended.t; // 폭발 소식을 받은 때 (페이지)
    const plantT = planted.t;
    // 똑딱임은 화면이 낸 때(녹음 대역이 적은 버퍼 시작, tap.starts)마다 그 자리 녹음에 2.3kHz 띠가 솟았는지로 센다 (들림).
    // 2026-11-10 4-8 에서 고침: 처음에는 녹음에서 아무 솟음이나 '앞 50ms 평균의 4배' 로 셌다. 지붕 덮인 골목의 울림 꼬리와 되튐이
    // 0.15초 간격의 똑딱임 사이 바닥을 올려, 진짜 똑딱임의 비가 판마다 3.1 ~ 6.0 으로 흩어지고 문턱 4 에 걸려 판마다 하나 둘이 빠졌다
    // (진단 열두 판: 화면은 67 을 모두 149ms 넘는 간격으로 냈고, 녹음 셈이 64 ~ 66). 바탕을 '앞 골' 로 바꾸면 되튐 솟음을 더 셌다.
    // 낸 때를 알면 되튐을 셀 일이 없다. 녹음 시각과의 어긋남은 1초 간격의 느린 똑딱임들의 가운데 값으로 한 번 맞춘다. 금은 그대로
    const from = idx(plantT + 100);
    const bo = beepOnsets(mono, rec.rate, from, idx(boom - 60));
    const { top } = bo;
    const emitted = (await B.evaluate(() => window.__tap.starts.filter((s) => s.made && s.kind.startsWith("버퍼")).map((s) => s.t))).filter((t) => t > plantT + 100 && t < boom - 60);
    const kOf = (t) => (idx(t) - from) / bo.win;
    const lonely = emitted.filter((t, i) => (emitted[i + 1] ?? Infinity) - t > 600 && t - (emitted[i - 1] ?? -Infinity) > 600);
    const shifts = lonely.map((t) => {
      const k = Math.round(kOf(t));
      let best = k;
      for (let j = Math.max(0, k - 30); j <= Math.min(bo.pow.length - 1, k + 30); j++) if (bo.pow[j] > bo.pow[best]) best = j;
      return best - k;
    }).sort((x, y) => x - y);
    const shift = shifts[Math.floor(shifts.length / 2)] ?? 0;
    const ratios = [];
    const heard = emitted.filter((t) => {
      const k0 = Math.round(kOf(t)) + shift;
      const peak = Math.max(...bo.pow.slice(Math.max(0, k0 - 4), k0 + 5));
      const before = bo.pow.slice(Math.max(0, k0 - 14), Math.max(1, k0 - 5));
      const base = before.reduce((x, y) => x + y, 0) / Math.max(1, before.length);
      ratios.push(peak / Math.max(base, 1e-12));
      return peak > bo.th && peak > 2 * base;
    });
    // 칸은 똑딱임마다 화면이 적은 방 시각(data-bomb-beeps 의 예정 틱)과 터질 틱(설치 틱 + bombSeconds)으로 나눈다.
    // 2026-11-10 4-8 에서 고침: 처음에는 페이지 시각으로 나눴다. 느린 똑딱임은 설치 틱부터 정확히 60틱마다라 터지기 정확히 11.000초,
    // 12.000초 전에 나고 칸 경계도 그 초에 있어, 소식 도착과 화면 장의 흔들림(몇십 ms)에 따라 판마다 앞 칸이나 뒤 칸으로 갈렸다
    // (다섯 판 가운데 한 판의 느린 칸이 1, 2, 1, 0, 2). 금은 그대로
    const beepDom = trB.dom.filter((d) => d.beeps).map((d) => ({ t: d.t, rt: Number(d.beeps.split(":")[1]) }));
    const rtOf = (t) => beepDom.find((d) => d.t >= t - 1)?.rt ?? null;
    const explodeRt = planted.planted + DOC.bombSeconds * 60;
    const before = (t) => {
      const rt = rtOf(t);
      return rt == null ? (boom - t) / 1000 : (explodeRt - rt) / 60;
    };
    const bins = (lo, hi) => Array.from({ length: hi - lo }, (_, k) => heard.filter((t) => before(t) <= hi - k && before(t) > hi - k - 1).length);
    // 마지막 칸은 폭발 소식 60ms 전까지만 센다 (폭발 소리를 빼려고). 그 칸은 0.94초다
    const fast = bins(0, 10);
    const slow = bins(10, 20);
    const madeAll = trB.dom.filter((d) => d.beeps).map((d) => ({ t: d.t, n: Number(d.beeps.split(":")[0]) }));
    const made = (madeAll.filter((d) => d.t < boom - 60).at(-1)?.n ?? 0) - (madeAll.filter((d) => d.t < plantT + 100).at(-1)?.n ?? 0);
    const sortedR = [...ratios].sort((x, y) => x - y);
    record.beeps = { top, fast, slow, heard: heard.length, emitted: emitted.length, made, shiftMs: (shift * bo.win * 1000) / rec.rate, ratioMin: sortedR[0], ratioMedian: sortedR[Math.floor(sortedR.length / 2)] };
    row("재는 법: 녹음에서 들린 똑딱임 = 화면이 낸 똑딱임 (설치 +0.1초 ~ 폭발 소식 -60ms)", `들림 ${heard.length} / 낸 것 ${emitted.length} (화면 기록 ${made}), 가장 작은 솟음 비 ${sortedR[0]?.toFixed(1)}`, "± 2", Math.abs(heard.length - made) <= 2 && Math.abs(emitted.length - made) <= 2);
    row("터지기 전 10초의 1초 칸마다 똑딱임 (먼 칸부터)", fast.join(", "), `모두 ${GOLD.fastMin}번 이상`, fast.every((n) => n >= GOLD.fastMin));
    row("그 앞 10초의 1초 칸마다 똑딱임 (대조)", slow.join(", "), `모두 ${GOLD.slowMin} ~ ${GOLD.slowMax}번`, slow.every((n) => n >= GOLD.slowMin && n <= GOLD.slowMax));
  }

  // 사진과 영상
  makeVideo(join(dir, "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  makeVideo(join(dir, "B"), castB.shots.map((s) => s.t), join(out, "B화면.webm"));
  const offA = await A.evaluate(() => Date.now() - performance.now());
  const pics = [];
  const labels = [];
  const add = (shots, ms, label) => {
    pics.push(frameAt(shots, ms).file);
    labels.push(label);
  };
  add(castA.shots, walkAt - 200, "A 걸어 들어가기 전");
  add(castA.shots, pressAt + 1500, "A 누르는 중 1.5초");
  add(castA.shots, planted ? planted.t + offA + 500 : pressAt + 4000, planted ? "A 설치 +0.5초" : "A 누른 뒤 4초");
  add(castB.shots, walkAt - 200, "B 설치 전 (A 가 오기 전)");
  add(castB.shots, pressAt + 1500, "B A 가 누르는 중");
  add(castB.shots, clearAt + 400, "B 설치 뒤 A 가 비켜섬");
  if (ended) {
    add(castB.shots, ended.t + offB - 3000, "B 터지기 3초 전");
    add(castB.shots, ended.t + offB + 150, "B 터짐 +0.15초");
    add(castB.shots, ended.t + offB + 700, "B 터짐 +0.7초");
  }
  await sheet(browser, pics, labels, join(out, "폭탄장면.png"), 4, 400);
  // B 화면 가운데를 잘라 크게: 설치 전과 뒤
  const crops = [];
  for (const [name, f] of [["전", before.file], ["뒤", after.file]]) {
    const to = join(out, `가운데_${name}.png`);
    ffmpegSync(["-v", "error", "-y", "-i", f, "-vf", `crop=320:240:${VIEWPORT.width / 2 - 160}:${VIEWPORT.height / 2 - 120},scale=640:480`, to]);
    crops.push(to);
  }
  await sheet(browser, crops, ["B 가운데 설치 전", "B 가운데 설치 뒤"], join(out, "폭탄_가까이.png"), 2, 480);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진과 영상: ${relative(ROOT, out)}/ (폭탄장면.png, 폭탄_가까이.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
