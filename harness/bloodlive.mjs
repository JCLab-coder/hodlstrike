// 다른 사람을 맞힌 피를 화면에서 잰다 (docs/화풍.md 2.6, 기획서 3-7, docs/하네스.md 49.8). 금은 화풍의 '피 기준표' 에서 읽는다.
// 배포 빌드 두 창: 게임 서버가 배포 빌드를 --static 으로 내주고, 실제 크롬(화면 없는 크롬, 그래픽 카드로 그린다)의 두 창이 같은 방에
// 들어간다. A 는 attack_2 (50, 6), B 는 attack_3 (50, 10) 에서 둘 다 북쪽을 본다 (주소의 ?spawn= 은 하네스가 서버를 띄울 때 켜는
// 시험 자리 길(testseat.mjs)에서만 받는다). B 가 Shift 로
// 걸어가 거리를 벌리고(가까이 4m, 중간 10m, 멀리 15m), A 는 B 의 몸통 가운데를 겨누고 참매를 한 발씩 쏜다 (크롬 안으로 넣는 마우스).
// B 의 군복은 적호와 청랑 둘 (B 창을 팀마다 새로 열고, 필요하면 팀 버튼을 누른다. 시작 자리는 시험 자리 길로 지킨다). 칸(거리, 군복)마다 세 번 맞힌 뒤 B 를 쓰러뜨려 시작 자리로 돌려보낸다.
// A 의 화면을 장마다 받아, 맞힘마다 피를 그리기 시작한 때(data-hit-shown, 맞힌 거리도)의 바로 전 장을 바탕으로 두고
// 조준점 둘레 그 거리의 0.8m 안 픽셀을 CIE Lab 으로 견준다: 바탕보다 ΔE 6 넘게 바뀌고 피의 색(색상각 0~50도, 맑기 25 넘게)이면 피.
//  1) 그린 뒤 0.1초 안의 장 가운데 가장 큰 피 넓이 / 그 거리의 머리 앞면 넓이 >= blood_head_share
//  2) 그린 뒤 0.5초 안의 가장 큰 피 넓이 / 그 거리의 몸 앞면 넓이 <= blood_body_share
//  3) 1) 의 장에서 피 픽셀과 바탕의 평균 ΔE >= blood_de
// 사진: 피_<군복>_<거리>.png (맞힘마다 바탕, 0.05, 0.1, 0.2, 0.3초 장을 잘라 늘어놓고, 피로 센 픽셀을 자홍으로 칠한 장을 함께).
//
//   cd harness && npm run bloodlive
//   cd harness && npm run bloodlive -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, VIEWPORT, TEST_SEAT } from "./lib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const SENS = 0.0022;

// ------------------------------------------------------------ 금 (docs/화풍.md 2.6)
const md = readFileSync(join(ROOT, "docs", "화풍.md"), "utf8");
const tm = md.match(/<!-- 피 기준표 시작 -->([\s\S]*?)<!-- 피 기준표 끝 -->/);
if (!tm) throw new Error("docs/화풍.md 에 '피 기준표' 표시가 없다");
const num = (v) => (v === "-" ? null : Number(v));
const T = {};
for (const l of tm[1].split("\n").filter((x) => x.trim().startsWith("|")).slice(2)) {
  const [label, key, min, max] = l.split("|").slice(1, -1).map((c) => c.trim());
  T[key.replace(/`/g, "")] = { label, min: num(min), max: num(max) };
}
for (const k of ["blood_head_share", "blood_body_share", "blood_de", "blood_hits"]) if (!T[k]) throw new Error(`피 기준표에 ${k} 줄이 없다`);
// 셈 (docs/화풍.md 2.6): 1m 앞 1m 가 화면에서 몇 px (세로 시야각 75도, 화면 높이 720)
const FOCAL = VIEWPORT.height / 2 / Math.tan(((75 / 2) * Math.PI) / 180);
const HEAD_M2 = 0.22 * 0.28;
const BODY_M2 = 0.5 * 1.78;
const px2 = (m2, d) => (m2 * FOCAL * FOCAL) / (d * d);
const BANDS = [
  { name: "가까이", want: 4, lo: 3, hi: 5, walk: 0 },
  { name: "중간", want: 10, lo: 9, hi: 11, walk: 6 },
  { name: "멀리", want: 15, lo: 14, hi: 16, walk: 11 },
];
const WALK = 2.2 * 0.92; // Shift 로 걷기, 참매를 든 무게 (m/s)
const EYE = 1.7;
const AIM_Z = (0.85 + 1.5) / 2; // 몸통 가운데 높이
const PIXEL_DE = 6;

const out = join(makeOutDir("bloodlive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 페이지 안: 화면 기록과 조준점 맞힘 표시가 바뀐 때 (hitlive.mjs 와 같은 기록의 줄임)
function trace() {
  const tr = (window.__blood = { dom: [] });
  const start = () => {
    const note = (k, v) => tr.dom.push({ t: performance.now(), k, v });
    new MutationObserver(() => note("hitShown", document.body.dataset.hitShown)).observe(document.body, { attributes: true, attributeFilter: ["data-hit-shown"] });
    const cross = document.getElementById("crosshair");
    new MutationObserver(() => cross.classList.contains("hit") && note("cross", 1)).observe(cross, { attributes: true, attributeFilter: ["class"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-bloodlive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const server = spawn(process.execPath, [...TEST_SEAT, join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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
async function open(url, init) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  return page;
}
async function enter(page, name, how) {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 40 });
  await page.click(how);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
}
async function screencast(page, dir) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(dir, String(shots.length + 1).padStart(5, "0") + ".png");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  // PNG 로 받는다: JPEG 는 색을 가로세로 반으로 줄여 담아(4:2:0), 옅은 파랑 군복 위의 몇 px 붉은 덩이가 둘레와 번져 보랏빛으로
  // 읽혔다 (청랑 멀리에서 눈에 같은 덩이가 적호의 절반 아래로 세어졌다, 2026-11-07)
  await cdp.send("Page.startScreencast", { format: "png", maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  return { shots, stop: () => cdp.send("Page.stopScreencast") };
}

// ------------------------------------------------------------ 픽셀
const SRGB = Float64Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const labF = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
// 장 하나의 조준점 둘레 정사각형(한 변 side px)을 Lab 으로
function labCrop(file, side) {
  const x = Math.round(VIEWPORT.width / 2 - side / 2);
  const y = Math.round(VIEWPORT.height / 2 - side / 2);
  const r = ffmpegSync(["-v", "error", "-i", file, "-vf", `crop=${side}:${side}:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 24 });
  const b = r.stdout;
  const L = new Float32Array(side * side * 3);
  for (let i = 0, j = 0; i < side * side; i++, j += 3) {
    const R = SRGB[b[j]], G = SRGB[b[j + 1]], B = SRGB[b[j + 2]];
    const fx = labF((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
    const fy = labF(0.2126 * R + 0.7152 * G + 0.0722 * B);
    const fz = labF((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
    L[j] = 116 * fy - 16;
    L[j + 1] = 500 * (fx - fy);
    L[j + 2] = 200 * (fy - fz);
  }
  return { L, rgb: b, side, x, y };
}
// 피로 센 픽셀 수와 그 평균 ΔE (바탕과), 그리고 센 자리
// 조준점의 선과 테는 세지 않는다: 맞힘 표시의 짙은 빨강 테(#8a0000, Lab 28, 52, 41)가 피 안개 색(33, 51, 39)과 거의 같아, 표시가
// 바뀌는 자리가 피로 세어졌다 (처음 판의 중간, 멀리, 2026-11-07). 바탕 장이나 지금 장에서 조준점의 색(초록, 흰색)인 픽셀에 둘레
// CROSS_GROW px 를 더해 뺀다 (가운데에서 가로세로 CROSS_REACH px 안). 선만 빼고 가운데 틈은 남긴다 (십자 띠를 통째로 빼 보니 사람이
// 피를 보는 가운데 틈까지 빠졌다)
const CROSS_REACH = 40;
const CROSS_GROW = 2;
const crossy = (L, j) => (L[j] > 50 && L[j + 1] < -20) || (L[j] > 88 && Math.hypot(L[j + 1], L[j + 2]) < 12);
function crossMask(base, now) {
  const s = base.side;
  const c = s / 2;
  const hit = new Uint8Array(s * s);
  for (let i = 0, j = 0; i < hit.length; i++, j += 3) {
    const dx = Math.abs((i % s) + 0.5 - c);
    const dy = Math.abs(Math.floor(i / s) + 0.5 - c);
    if (dx <= CROSS_REACH && dy <= CROSS_REACH && (crossy(base.L, j) || crossy(now.L, j))) hit[i] = 1;
  }
  const out = new Uint8Array(s * s);
  for (let i = 0; i < hit.length; i++) {
    if (!hit[i]) continue;
    const x = i % s;
    const y = Math.floor(i / s);
    for (let v = -CROSS_GROW; v <= CROSS_GROW; v++)
      for (let u = -CROSS_GROW; u <= CROSS_GROW; u++) {
        const xx = x + u, yy = y + v;
        if (xx >= 0 && yy >= 0 && xx < s && yy < s) out[yy * s + xx] = 1;
      }
  }
  return out;
}
function bloodOf(base, now) {
  let n = 0;
  let sum = 0;
  const mask = new Uint8Array(base.side * base.side);
  const cross = crossMask(base, now);
  for (let i = 0, j = 0; i < mask.length; i++, j += 3) {
    if (cross[i]) continue;
    const de = Math.hypot(now.L[j] - base.L[j], now.L[j + 1] - base.L[j + 1], now.L[j + 2] - base.L[j + 2]);
    if (de <= PIXEL_DE) continue;
    const a = now.L[j + 1], bb = now.L[j + 2];
    const hue = (Math.atan2(bb, a) * 180) / Math.PI;
    if (Math.hypot(a, bb) <= 25 || hue < 0 || hue > 50) continue;
    mask[i] = 1;
    n += 1;
    sum += de;
  }
  return { n, de: n ? sum / n : 0, mask };
}
// 칠한 그림: 바탕 잘라낸 것 위에 피로 센 픽셀을 자홍으로
function paintFile(now, mask, file) {
  const b = Buffer.from(now.rgb);
  for (let i = 0; i < mask.length; i++) if (mask[i]) b.set([255, 0, 255], i * 3);
  const raw = file + ".rgb";
  writeFileSync(raw, b);
  ffmpegSync(["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${now.side}x${now.side}`, "-i", raw, "-vf", `scale=200:200:flags=neighbor`, file]);
}
function cropFile(src, side, file) {
  ffmpegSync(["-v", "error", "-y", "-i", src, "-vf", `crop=${side}:${side}:${Math.round(VIEWPORT.width / 2 - side / 2)}:${Math.round(VIEWPORT.height / 2 - side / 2)},scale=200:200:flags=neighbor`, file]);
}

// 시점 돌리기: 마우스의 실제 자리에서 이어 움직인다 (처음에는 늘 화면 가운데에서 시작한다고 보아, 칸이 바뀔 때마다 앞 칸에서
// 내린 만큼 시점이 튀어 중간과 멀리를 하나도 맞히지 못했다, 2026-11-07). 창 끝에 가까워지면 잠금을 풀고 가운데에서 다시 잠근다
const mouse = new Map(); // page → { x, y }
async function look(page, dyaw, dpitch) {
  let px = Math.round(-dyaw / SENS);
  let py = Math.round(-dpitch / SENS);
  let m = mouse.get(page);
  if (!m || !(await page.evaluate(() => !!document.pointerLockElement))) {
    m = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
    await page.mouse.click(m.x, m.y);
    await page.waitForFunction(() => !!document.pointerLockElement);
    mouse.set(page, m);
  }
  while (px !== 0 || py !== 0) {
    const sx = Math.sign(px) * Math.min(20, Math.abs(px));
    const sy = Math.sign(py) * Math.min(20, Math.abs(py));
    m.x += sx;
    m.y += sy;
    px -= sx;
    py -= sy;
    await page.mouse.move(m.x, m.y);
    await wait(16);
  }
}
const fire = async (page) => {
  const m = mouse.get(page);
  await page.mouse.move(m.x, m.y);
  await page.mouse.down();
  await wait(30);
  await page.mouse.up();
};

const record = { label: LABEL, root: SRC, gold: T, cells: [] };
try {
  // 시작 자리는 하네스의 시험 자리 길(testseat.mjs)로만 고른다. 팀은 방 안의 팀 버튼으로 (주소로 고르지 않는다)
  const A = await open(`${BASE}/?spawn=attack_2`, trace);
  record.gpu = await liveGpu(A);
  await enter(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  await look(A, 0, 0);
  const cast = await screencast(A, join(out, "장"));
  registerFrames(join(out, "장"), join(out, "A화면.webm"));
  let pitch = 0;
  const hp = (page) => page.evaluate(() => Number(document.querySelector("#hp").textContent));
  for (const team of ["tiger", "wolf"]) {
    const B = await open(`${link}?spawn=attack_3`);
    await enter(B, team === "tiger" ? "벼리" : "누리", "#join-room");
    if ((await B.evaluate(() => document.body.dataset.team)) !== team) {
      await B.click(`#team-${team}`);
      await B.waitForFunction((t) => document.body.dataset.team === t, team, { timeout: 5000 });
    }
    if ((await B.evaluate(() => document.body.dataset.spawn)) !== "attack_3") throw new Error("B 의 시작 자리가 attack_3 이 아니다");
    await B.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await wait(800);
    for (const band of BANDS) {
      // B 가 그 거리로 걸어간다 (시작 자리에서 4m + walk)
      if (band.walk) {
        await B.keyboard.down("Shift");
        await B.keyboard.down("w");
        await wait((band.walk / WALK) * 1000);
        await B.keyboard.up("w");
        await B.keyboard.up("Shift");
      }
      // 탄이 모자라면 장전 (칸마다 다섯 발과 쓰러뜨릴 몇 발)
      if (Number(await A.evaluate(() => document.querySelector("#ammo").textContent)) < 18) {
        await A.keyboard.down("r");
        await wait(100);
        await A.keyboard.up("r");
        await A.waitForFunction(() => Number(document.querySelector("#ammo").textContent) === 30, null, { timeout: 5000 });
      }
      await wait(600);
      const want = -Math.atan((EYE - AIM_Z) / band.want);
      await look(A, 0, want - pitch);
      pitch = want;
      await wait(400);
      const from = await A.evaluate(() => performance.now());
      const shots = [];
      for (let i = 0; i < T.blood_hits.min + 2; i++) {
        await fire(A);
        await wait(900);
        shots.push(i);
      }
      const to = await A.evaluate(() => performance.now());
      record.cells.push({ team, band: band.name, from, to });
      // B 를 쓰러뜨려 시작 자리로 돌려보낸다
      for (let k = 0; k < 12 && (await hp(B)) > 0; k++) {
        await fire(A);
        await wait(250);
      }
      await B.waitForFunction(() => Number(document.querySelector("#hp").textContent) === 100, null, { timeout: 8000 });
      await wait(500);
    }
    await B.context().close();
    // 끊긴 자리는 30초 동안 멈춘 채 남는다 (3-4). 그동안 다음 B 가 같은 시작 자리에 들어오면 둘이 겹쳐 그려지고, 멈춘 군인이 앞에서
    // 가린다 (처음 판의 청랑 칸이 그랬다, 2026-11-07). 지워질 때까지 기다린다
    if (team === "tiger") await wait(31_000);
  }
  await wait(300);
  await cast.stop();
  await wait(300);
  const tr = await A.evaluate(() => window.__blood);
  record.trace = tr.dom.length;
  makeVideo(join(out, "장"), cast.shots.map((s) => s.t), join(out, "A화면.webm"), "png");

  // 화면 전송의 시각과 페이지 시각 잇기 (hitlive.mjs 와 같다: 조준점 선이 처음 하얘진 장)
  const off0 = await A.evaluate(() => Date.now() - performance.now());
  const frameAt = (ms) => cast.shots.find((s) => s.t * 1000 >= ms) ?? cast.shots.at(-1);
  const ONE_FRAME_MS = 17;
  const whiteAt = (file) => {
    const r = ffmpegSync(["-v", "error", "-i", file, "-vf", `crop=48:48:${VIEWPORT.width / 2 - 24}:${VIEWPORT.height / 2 - 24}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    let n = 0;
    for (let i = 0; i + 2 < r.stdout.length; i += 3) if (r.stdout[i] > 215 && r.stdout[i + 1] > 215 && r.stdout[i + 2] > 215) n += 1;
    return n >= 8;
  };
  let off = off0;
  const cross0 = tr.dom.find((d) => d.k === "cross");
  if (cross0) {
    const k0 = cast.shots.indexOf(frameAt(cross0.t + off0 - 400));
    const w = cast.shots.slice(k0, k0 + 60).find((f) => whiteAt(f.file));
    if (w) off = w.t * 1000 - cross0.t;
  }
  record.clock = { off0, off, shift: off - off0 };

  // 맞힘마다 재기
  const hits = tr.dom.filter((d) => d.k === "hitShown").map((d) => {
    const [n, victim, rt, drawn, dm] = d.v.split(":").map(Number);
    return { t: d.t, n, victim, rt, drawn, dist: dm };
  });
  record.hits = hits.map((h) => ({ t: Math.round(h.t), dist: h.dist, victim: h.victim }));
  const results = [];
  for (const cell of record.cells) {
    const band = BANDS.find((b) => b.name === cell.band);
    const mine = hits.filter((h) => h.t >= cell.from && h.t <= cell.to && h.dist >= band.lo && h.dist <= band.hi);
    const cellRows = [];
    const skipped = [];
    const pics = [];
    const labels = [];
    for (const h of mine) {
      const side = Math.max(32, Math.round(((2 * 0.8 * FOCAL) / h.dist) / 2) * 2);
      const drawMs = h.t + off;
      const k = cast.shots.indexOf(frameAt(drawMs));
      // 바탕: 그리기 시작 60ms 전의 장 (바로 전 장은 화면 전송과 페이지 시계를 맞춘 것이 한 장쯤 어긋나면 이미 피가 든 장이라,
      // 청랑 가까이에서 바탕에 피가 들어 색 차이가 작게 세어졌다, 2026-11-07. B 는 서 있고 움찔은 그린 뒤에 시작한다)
      const baseShot = [...cast.shots].reverse().find((f) => f.t * 1000 < drawMs - 60) ?? cast.shots[Math.max(0, k - 1)];
      const base = labCrop(baseShot.file, side);
      let best = { n: 0, de: 0, mask: null, file: null };
      let most = 0;
      let early = 0; // 0.1초 안에 받은 장 수
      const earlyLags = []; // 그 장들이 그리기 시작에서 몇 ms 뒤인가 (기록)
      for (let i = k; i < cast.shots.length && cast.shots[i].t * 1000 <= drawMs + 500; i++) {
        const now = labCrop(cast.shots[i].file, side);
        const b = bloodOf(base, now);
        most = Math.max(most, b.n);
        // 그리기 시작한 rAF 의 장면은 다음 vsync 부터 화면 전송 장에 실린다. 그 한 장(17ms) 안에 찍힌 장은 피가 있을 수 없어 0.1초 안의
        // 장으로 세지 않는다 (2026-11-10 4-10 에서 고침, 금은 그대로: 편 마무리에서 청랑 15m 의 한 맞힘이 0.1초 안 장이 그것 하나뿐이라
        // 0px 로 세어졌다. 0.05초와 0.1초 그림에는 피가 또렷했다)
        const lag = cast.shots[i].t * 1000 - drawMs;
        if (lag > ONE_FRAME_MS && lag <= 100) {
          early += 1;
          earlyLags.push(Math.round(lag));
          if (b.n > best.n) best = { ...b, now, file: cast.shots[i].file };
        }
      }
      // 화면 전송이 그 0.1초 안에 장을 하나도 보내지 않았으면 '0' 이 아니라 못 잼 (PNG 전송은 느려 장 사이가 벌어질 때가 있다.
      // 처음에는 0px 로 세어, 0.05초와 0.1초 그림에 붉은 덩이가 또렷한 맞힘이 떨어졌다, 2026-11-07)
      if (!early) {
        skipped.push({ team: cell.team, band: cell.band, dist: h.dist, firstLag: Math.round(cast.shots[k].t * 1000 - drawMs) });
        continue;
      }
      const headPx = px2(HEAD_M2, h.dist);
      const bodyPx = px2(BODY_M2, h.dist);
      const r = { team: cell.team, band: cell.band, dist: h.dist, earlyLags, area: best.n, headShare: best.n / headPx, de: best.de, most, bodyShare: most / bodyPx, minPx: Math.ceil(headPx * T.blood_head_share.min), maxPx: Math.floor(bodyPx * T.blood_body_share.max) };
      r.ok = r.headShare >= T.blood_head_share.min && r.bodyShare <= T.blood_body_share.max && r.de >= T.blood_de.min;
      cellRows.push(r);
      // 사진: 바탕, 0.05, 0.1, 0.2, 0.3초 장, 그리고 0.1초 안 가장 큰 장의 칠한 그림
      const at = (ms) => frameAt(drawMs + ms).file;
      for (const [ms, name] of [[-20, "바탕"], [50, "0.05초"], [100, "0.1초"], [200, "0.2초"], [300, "0.3초"]]) {
        const f = join(out, "잘라냄", `${cell.team}_${cell.band}_${h.n}_${name}.png`);
        mkdirSync(join(out, "잘라냄"), { recursive: true });
        cropFile(ms < 0 ? baseShot.file : at(ms), side, f);
        pics.push(f);
        labels.push(`${h.dist.toFixed(1)}m ${name}`);
      }
      const pf = join(out, "잘라냄", `${cell.team}_${cell.band}_${h.n}_칠함.png`);
      if (best.now) paintFile(best.now, best.mask, pf);
      else cropFile(cast.shots[k].file, side, pf);
      pics.push(pf);
      labels.push(`피로 센 ${best.n}px (하한 ${r.minPx})`);
    }
    if (pics.length) await sheet(browser, pics, labels, join(out, `피_${cell.team === "tiger" ? "적호" : "청랑"}_${cell.band}.png`), 6, 200);
    results.push(...cellRows);
    record.skipped = [...(record.skipped ?? []), ...skipped];
    const team = cell.team === "tiger" ? "적호" : "청랑";
    const worstHead = cellRows.reduce((m, r) => Math.min(m, r.headShare), Infinity);
    const worstBody = cellRows.reduce((m, r) => Math.max(m, r.bodyShare), 0);
    const worstDe = cellRows.reduce((m, r) => Math.min(m, r.de), Infinity);
    const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : "-");
    row(
      `피 (${team} 군복, ${cell.band} ${band.want}m): 0.1초 안 넓이 / 머리, 0.5초 안 가장 큰 넓이 / 몸, ΔE`,
      cellRows.length ? `${cellRows.length}번${skipped.length ? ` (0.1초 안에 받은 장이 없어 못 잰 ${skipped.length}번 뺌)` : ""}: ${f2(worstHead)} (${cellRows.map((r) => r.area).join(", ")}px, 하한 ${cellRows[0].minPx}px), ${f2(worstBody)} (${cellRows.map((r) => r.most).join(", ")}px), ΔE ${f2(worstDe)}` : "못 잼 (그 거리의 맞힘이 없다)",
      `머리 ${T.blood_head_share.min} 이상, 몸 ${T.blood_body_share.max} 이하, ΔE ${T.blood_de.min} 이상, ${T.blood_hits.min}번 이상`,
      cellRows.length >= T.blood_hits.min && cellRows.every((r) => r.ok),
    );
  }
  record.results = results;
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진: ${relative(ROOT, out)}/피_*.png (사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
