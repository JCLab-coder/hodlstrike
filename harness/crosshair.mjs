// 조준선 틈 검사 (편 마무리에서 돈다). 조준선의 네 갈래가 가운데에서 떨어진 거리(틈)가 탄이 퍼지는 만큼 벌어지고 모이는지 잰다.
// 목표 숫자는 docs/기획서.md '2-1 더함. 조준선이 벌어지고 모인다' 의 표를 읽는다 (표를 고치면 검사도 바뀐다).
//
// 배포 빌드 (--part live, 기본): `vite build` 로 만든 배포 빌드를 실제 크롬(화면 없음, 그래픽 카드)과 실제 시계로 띄우고, 무기마다
//   새 페이지에서 사람처럼 서고, 앉고(C), 걷고(Shift + W), 뛰고(D), 멈추고, 점프하고(Space), 연사하고(마우스를 누른 채), 손을 뗀다.
//   크롬이 그린 화면을 장마다 받아(DevTools 화면 전송) 가운데 줄의 픽셀에서 조준선 틈을 잰다. 배포 빌드에는 게임 속을 읽는 통로가
//   없으므로 화면 픽셀과 HUD 글자만 본다. 표의 각도는 화면 세로 시야각으로 픽셀로 옮긴다 (가장 작은 틈은 client/src/config.js 의
//   CROSSHAIR.minGapPx).
// 개발 빌드 (--part dev): 하네스로 게임 시계를 멈추고 자세와 연사를 만든 뒤, sim 의 퍼짐(shotSpread)을 픽셀로 옮긴 값과 화면에
//   그려진 틈이 1px 안인지, 그리고 벽에 연사해 남은 구멍이 그 발을 쏜 순간의 조준선 안에 드는지 본다.
//
//   cd harness && npm run crosshair                       # 둘 다. harness-output/crosshair-<시각>/
//   cd harness && npm run crosshair -- --part live        # 배포 빌드만
//   cd harness && npm run crosshair -- --client <다른 폴더>/client --part live   # 다른 판의 배포 빌드
//   cd harness && npm run crosshair -- --headed           # 화면 있는 창으로

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import * as CONFIG from "../client/src/config.js";
import { WEAPONS } from "../client/src/weapons.js";
import { aimDirection } from "../client/src/sim/game.js";
import { shotSpread } from "../client/src/sim/weapon.js";
import { readLook, readTargets } from "./crosshairtargets.mjs";
import { build, serveStatic, sheet } from "./playlive.mjs";
import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, startServer, table, VIEWPORT } from "./lib.mjs";
import { place, SPOTS } from "./spots.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const PART = opt("--part", "all");
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const MIN_GAP = CONFIG.CROSSHAIR?.minGapPx ?? 3; // 조준선만 쓰는 숫자 (없던 판은 3)
const W = VIEWPORT.width;
const H = VIEWPORT.height;
const CX = W / 2;
const CY = H / 2;

// ------------------------------------------------------------ 목표 (기획서 표, crosshairtargets.mjs 가 읽는다)

// 각도(도)를 화면 픽셀 틈으로 (화면 세로 시야각 fovDeg, 높이 H). 가장 작은 틈보다 작아지지 않는다.
export const pxPerTan = (fovDeg) => H / 2 / Math.tan((fovDeg * Math.PI) / 360);
export const gapPx = (deg, fovDeg = CONFIG.VIEW.fov) => Math.max(MIN_GAP, Math.tan((deg * Math.PI) / 180) * pxPerTan(fovDeg));
export const tol = (px) => 1.5 + 0.1 * px; // 사람 손으로 하는 판의 허용 (틈이 클수록 넓게)

// ------------------------------------------------------------ 픽셀에서 틈 재기

const isMark = (r, g, b) => g > 190 && g - r > 45 && g - b > 45; // 조준선 빛깔 (밝은 초록)
const isHitMark = (r, g, b) => r > 215 && g > 215 && b > 215; // 맞혔을 때 가운데 선 (하양)
export const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// 가운데 가로 두 줄(rowA)과 세로 두 줄(colA)에서 조준선 틈을 잰다. 갈래 넷의 안쪽 끝까지 거리, 가운데 점이 있는지.
export function measureGap(rowA, colA, mark = isMark) {
  const hx = (x) => [0, 1].some((k) => mark(rowA[(k * W + x) * 3], rowA[(k * W + x) * 3 + 1], rowA[(k * W + x) * 3 + 2]));
  const vy = (y) => [0, 1].some((k) => mark(colA[(y * 2 + k) * 3], colA[(y * 2 + k) * 3 + 1], colA[(y * 2 + k) * 3 + 2]));
  const first = (f, from, to, d) => {
    for (let i = from; d > 0 ? i <= to : i >= to; i += d) if (f(i)) return i;
    return null;
  };
  const R = first(hx, CX + 3, W - 1, 1);
  const L = first(hx, CX - 4, 0, -1);
  const D = first(vy, CY + 3, H - 1, 1);
  const U = first(vy, CY - 4, 0, -1);
  const arms = [R === null ? null : R - CX, L === null ? null : CX - 1 - L, D === null ? null : D - CY, U === null ? null : CY - 1 - U];
  const dot = hx(CX) || hx(CX - 1);
  const got = arms.filter((v) => v !== null).sort((a, b) => a - b);
  // 틈은 찾은 갈래(셋 이상) 가운데 가장 작은 값. 화면 전송 그림(JPEG)은 색을 2×2 칸씩 묶어 줄여, 칸 경계에 걸친 2px 폭 갈래의
  // 끝이 옅어져 그 갈래만 1~2px 짧게(틈은 크게) 잡혔다 (2026-10-11 권총 뛰기: 가로 10, 10, 세로 12, 12). 흐려지면 짧게 보일 뿐
  // 길게 보이지는 않으므로 가장 작은 값이 그린 틈이다. PNG 로 찍는 개발 빌드 판은 넷이 같다.
  const gap = got.length >= 3 ? got[0] : null;
  // 오른쪽 갈래 길이: 안쪽 끝부터 이어진 조준선 픽셀 수
  let arm = 0;
  if (R !== null) while (R + arm < W && hx(R + arm)) arm += 1;
  return { arms, gap, arm, dot: dot && got.length === 0 };
}

// 확대 중 표시: 조준경 십자선(검은 2px 네 갈래, 가운데 틈이 다음 발의 퍼짐). 확대한 채 움직이면 십자선이 흔들림만큼 가운데에서
// 비켜나므로(main.js) 먼저 세로 갈래가 지나는 열과 가로 갈래가 지나는 행을 찾고, 둘이 만나는 점에서 measureGap 처럼 네 갈래의
// 안쪽 끝까지 잰다. cov 는 화면 가운데를 가운데로 오린 RETICLE × RETICLE 그림의 픽셀마다 십자선이 덮은 몫(0~1).
// 흔들림으로 옮긴 자리는 픽셀 사이에 걸치므로 갈래 가운데와 끝을 덮은 몫으로 픽셀보다 잘게 잰다.
export const RETICLE = 600;
export function measureReticle(cov, size = RETICLE) {
  const c = size / 2;
  const at = (x, y) => (x < 0 || y < 0 || x >= size || y >= size ? 0 : cov[y * size + x]);
  const BAND = 220; // 갈래를 세는 폭 (조준경 둥근 테두리 44vh 가 흔들려 들어오지 않는 안쪽)
  const SEARCH = 140; // 십자선 가운데를 찾는 범위 (흔들림)
  const line = (sum) => {
    const n = [];
    for (let k = -SEARCH; k < SEARCH; k++) n.push(sum(c + k));
    const top = Math.max(...n);
    const i = n.indexOf(top);
    if (top < 40) return null;
    // 가장 많이 덮인 열(행)과 둘레 2칸의 무게 중심 (픽셀 가운데가 +0.5)
    let s = 0;
    let w = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(n.length - 1, i + 2); j++) if (n[j] >= top * 0.2) (s += (j - SEARCH + c + 0.5) * n[j]), (w += n[j]);
    return s / w;
  };
  const vx = line((x) => { let n = 0; for (let y = c - BAND; y < c + BAND; y++) n += at(x, y); return n; });
  const hy = line((y) => { let n = 0; for (let x = c - BAND; x < c + BAND; x++) n += at(x, y); return n; });
  if (vx === null || hy === null) return { gap: null, center: null, arms: [] };
  const rx = Math.round(vx);
  const ry = Math.round(hy);
  const hx = (x) => Math.max(at(x, ry - 1), at(x, ry));
  const vy = (y) => Math.max(at(rx - 1, y), at(rx, y));
  const first = (f, from, to, d) => {
    for (let i = from; d > 0 ? i <= to : i >= to; i += d) if (f(i) > 0.1) return i;
    return null;
  };
  // 갈래 끝: 처음 닿은 픽셀에서 덮인 몫만큼 (오른쪽 갈래는 그 픽셀의 오른쪽 몫을 덮는다)
  const R = first(hx, rx + 2, size - 1, 1);
  const L = first(hx, rx - 3, 0, -1);
  const D = first(vy, ry + 2, size - 1, 1);
  const U = first(vy, ry - 3, 0, -1);
  const arms = [
    R === null ? null : R + 1 - hx(R) - vx,
    L === null ? null : vx - (L + hx(L)),
    D === null ? null : D + 1 - vy(D) - hy,
    U === null ? null : hy - (U + vy(U)),
  ].map((v) => (v === null ? null : +v.toFixed(1)));
  const got = arms.filter((v) => v !== null).sort((a, b) => a - b);
  return { gap: got.length >= 3 ? Math.round(got[0]) : null, center: [+(vx - c).toFixed(1), +(hy - c).toFixed(1)], arms };
}

// 장 파일들에서 화면 가운데를 오린 밝기 그림마다 조준경 십자선 틈 (from 번째 장부터)
function reticleStrips(frameDir, from) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-framerate", "60", "-start_number", String(from), "-i", join(frameDir, "%05d.jpg"), "-vf", `crop=${RETICLE}:${RETICLE}:${CX - RETICLE / 2}:${CY - RETICLE / 2}`, "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  const n = r.stdout.length / (RETICLE * RETICLE);
  // 조준경이 덮인 장만 잰다: 오린 그림의 네 모서리(가운데에서 424px)는 조준경 둥근 테두리(44vh, 317px) 밖이라 검다. 흔들림으로
  // 한 모서리는 테두리 안에 들 수 있어 셋 넘게 검으면 덮인 것이다 (쏘느라 확대가 풀린 장에서 총과 군인의 어두운 곳을 십자선으로
  // 잡았다, 2026-10-11)
  const cov = new Float32Array(RETICLE * RETICLE);
  return Array.from({ length: n }, (_, i) => {
    const g = r.stdout.subarray(i * cov.length, (i + 1) * cov.length);
    const corner = (x0, y0) => {
      let s = 0;
      for (let y = y0; y < y0 + 8; y++) for (let x = x0; x < x0 + 8; x++) s += g[y * RETICLE + x];
      return s / 64 < 20;
    };
    const e = RETICLE - 8;
    if ([corner(0, 0), corner(e, 0), corner(0, e), corner(e, e)].filter(Boolean).length < 3) return { gap: null, center: null, arms: [] };
    // 화면 전송 그림에는 십자선을 숨긴 장이 없으므로, 십자선이 덮은 픽셀을 그림 하나에서 가려내야 한다. 십자선은
    // '어두운 곳' 이 아니라 '가는 검은 줄' 이라, 두 가지를 함께 본다: (1) 배경 밝기(가운데 300px 네모의 가운데값)의
    // 절반보다 어둡고, (2) 양옆(또는 위아래) NEAR px 이 둘 다 배경 밝기의 1/4(적어도 10)만큼 밝다. 어둡기만 보면
    // 넓고 어두운 것(문짝, 들보)을 갈래로 잡고, 가늘기만 보면 담의 이음매를 잡는다 (2026-11-02 볕골에 실내가
    // 생긴 뒤 틈이 23.5px 대신 2px 로 읽혔다). 바탕은 아래로 내려다본 바닥이라 고르다 (liveWeapon 의 GROUND_DEG)
    const mid = [];
    for (let y = RETICLE / 2 - 150; y < RETICLE / 2 + 150; y += 3) for (let x = RETICLE / 2 - 150; x < RETICLE / 2 + 150; x += 3) mid.push(g[y * RETICLE + x]);
    mid.sort((a, b) => a - b);
    const thr = Math.max(20, Math.min(100, mid[mid.length >> 1] * 0.5));
    const step = Math.max(10, Math.min(60, (mid[mid.length >> 1] * 0.25) | 0));
    const NEAR = 6; // 갈래 굵기 2px 와 JPEG 번짐 밖
    const px = (x, y) => (x < 0 || y < 0 || x >= RETICLE || y >= RETICLE ? 255 : g[y * RETICLE + x]);
    for (let y = 0; y < RETICLE; y++)
      for (let x = 0; x < RETICLE; x++) {
        const v = g[y * RETICLE + x];
        cov[y * RETICLE + x] = 0;
        if (v >= thr) continue;
        const across = Math.min(px(x - NEAR, y), px(x + NEAR, y)) - v >= step; // 세로 갈래
        const down = Math.min(px(x, y - NEAR), px(x, y + NEAR)) - v >= step; // 가로 갈래
        cov[y * RETICLE + x] = across || down ? 1 : 0;
      }
    return measureReticle(cov);
  });
}

// 화면 전송 장의 크기 (JPEG 머리의 SOF 토막에서 읽는다)
function jpegSize(b) {
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xd8 || m === 0xd9 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

// 장 파일들에서 가운데 가로 두 줄, 세로 두 줄을 뽑는다
function strips(frameDir) {
  const run = (crop) => {
    const r = spawnSync("ffmpeg", ["-v", "error", "-framerate", "60", "-i", join(frameDir, "%05d.jpg"), "-vf", `crop=${crop}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 30 });
    if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
    return r.stdout;
  };
  const rows = run(`${W}:2:0:${CY - 1}`);
  const cols = run(`2:${H}:${CX - 1}:0`);
  const n = rows.length / (W * 2 * 3);
  return Array.from({ length: n }, (_, i) => measureGap(rows.subarray(i * W * 6, (i + 1) * W * 6), cols.subarray(i * H * 6, (i + 1) * H * 6)));
}

// ------------------------------------------------------------ 배포 빌드를 사람처럼

// 아래로 내려다볼 각 (도) 과 그만큼 움직일 마우스 픽셀. 45도면 눈 높이 1.7m 에서 1.7m 앞 바닥이 가운데에 와, 옆으로 걸어도 바닥만 보인다.
// 더 내리지 않는 까닭: 마우스는 화면 안에서만 움직일 수 있어 가운데에서 360px(46도)까지다
const GROUND_DEG = 45;
const GROUND_PX = Math.round(((GROUND_DEG * Math.PI) / 180) / CONFIG.VIEW.mouseSensitivity);
// 바탕이 얼마나 어두운가: 조준경 구멍 안(가운데에서 220px 테두리 안, 구멍 반지름 317px 보다 안쪽)에서
// 밝기 40 아래인 픽셀의 몫. 네모로 재면 구멍 밖 검은 테두리가 모서리에 들어 늘 어둡게 나온다
async function backdropDark(page) {
  const R = 220;
  const png = await page.screenshot({ clip: { x: CX - R, y: CY - R, width: 2 * R, height: 2 * R }, type: "png" });
  const g = spawnSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { input: png, maxBuffer: 1 << 26 }).stdout;
  let dark = 0;
  let n = 0;
  for (let y = 0; y < 2 * R; y++)
    for (let x = 0; x < 2 * R; x++) {
      if ((x - R) ** 2 + (y - R) ** 2 > R * R) continue;
      n++;
      if (g[y * 2 * R + x] < 40) dark++;
    }
  return +(dark / n).toFixed(4);
}

// 무기 하나: 새 페이지에서 게임이 세우는 공격 시작 자리(볕골은 42, 8, 북쪽을 봄)부터. 사람처럼 키와 마우스만 쓴다
async function liveWeapon(browser, url, id, dir) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
  const gpu = await liveGpu(page);
  await page.mouse.click(CX, CY);
  await sleep(500);
  const k = page.keyboard;
  const m = page.mouse;
  const press = (code) => k.press(code, { delay: 90 });
  const hud = () => page.evaluate(() => ({ weapon: document.querySelector("#weapon").textContent, ammo: document.querySelector("#ammo").textContent }));
  const def = WEAPONS[id];
  if (id === "pistol") await press("Digit2");
  if (id === "sniper") {
    await press("Digit1");
    await sleep(200);
    if ((await hud()).weapon !== def.name) await press("Digit1");
  }
  if (id === "knife") await press("Digit3");
  if (def.kind === "grenade") await press("Digit4");
  await sleep(def.drawTicks * 1000 / CONFIG.TICK_RATE + 400);
  const held = await hud();

  mkdirSync(join(dir, "장"), { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const times = [];
  let odd = 0;
  cdp.on("Page.screencastFrame", async (f) => {
    const jpg = Buffer.from(f.data, "base64");
    const sz = jpegSize(jpg);
    // 크롬은 드물게 창 크기와 다른 작은 장을 보낸다 (2026-11-03 편 마무리에서 저격총 648장 가운데 119번째가
    // 440×248). 크기가 섞인 장 묶음은 ffmpeg 의 crop 이 다시 잡히지 않아 재기가 멈추므로, 그 장은 버리고 센다.
    // 많이 버려지면 아래 '화면 전송 장 크기가 고르다' 줄이 떨어진다
    if (!sz || sz.w !== W || sz.h !== H) odd++;
    else {
      times.push(f.metadata.timestamp);
      writeFileSync(join(dir, "장", String(times.length).padStart(5, "0") + ".jpg"), jpg);
    }
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  const marks = [];
  let backdrop = null;
  const mark = (name) => marks.push({ name, t: Date.now() / 1000 });
  const shots = [];
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  await sleep(300);

  const moveSet = async (prefix = "") => {
    mark(prefix + "서기");
    await sleep(900);
    mark(prefix + "앉기");
    await k.down("KeyC");
    await sleep(900);
    await k.up("KeyC");
    mark(prefix + "일어남");
    await sleep(600);
    // 공격 시작 자리에서 왼쪽(서쪽)으로 뛰고 오른쪽으로 걸어 돌아온다. 볕골의 시작 자리는 담에 둘린 좁은 자리라
    // 앞으로는 3.9m 밖에 못 가 0.8초를 다 뛰지 못한다 (옆으로는 8m 넘게 트였다). 퍼짐은 빠르기로 정해지므로
    // 어느 쪽으로 뛰든 같고, 보는 쪽(북쪽 4m 담)이 그대로라 화면 배경도 내내 같은 담이다
    mark(prefix + "뛰기");
    await k.down("KeyA");
    await sleep(800);
    await k.up("KeyA");
    mark(prefix + "뛰다 멈춤");
    await sleep(900);
    mark(prefix + "걷기");
    await k.down("ShiftLeft");
    await k.down("KeyD");
    await sleep(1000);
    await k.up("KeyD");
    await k.up("ShiftLeft");
    mark(prefix + "걷다 멈춤");
    await sleep(600);
    mark(prefix + "점프");
    await press("Space");
    await sleep(1100);
    mark(prefix + "점프 뒤 쉼"); // 공중 퍼짐이 다 모인 뒤 쏜다 (확대한 저격총은 0.8초쯤)
    await sleep(800);
  };

  if (id === "sniper") {
    mark("확대 안 함 서기");
    await sleep(900);
    mark("확대 (오른쪽 버튼)");
    await m.down({ button: "right" });
    await sleep(60);
    await m.up({ button: "right" });
    await sleep(400);
    // 확대한 십자선은 가는 검은 줄이라, 바탕에 어두운 것(문짝, 들보, 열린 출입구)이 들면 갈래를 찾지 못한다.
    // 볕골은 '민무늬로 이어지는 담' 에 상한이 있고(docs/맵.md 3.8) 2026-11-02 에 실내가 생겨 문짝과 어두운
    // 방이 늘어, 2.86배로 확대해 옆으로 3.7m 를 걸으면 어느 쪽을 보아도 담에 어두운 것이 든다 (틈이 2px 로
    // 읽혔다). 그래서 바탕을 바닥으로 삼는다: 실제 마우스로 시점을 아래로 내려 바닥을 보고 잰다. 퍼짐은
    // 보는 쪽과 상관없으므로 재는 것은 그대로다. 바탕이 고른지는 아래 '바탕' 줄이 숫자로 확인한다
    await m.move(CX, CY + GROUND_PX);
    await sleep(300);
    backdrop = await backdropDark(page);
  }
  if (def.kind === "gun") {
    await moveSet();
    mark("연사");
    if (id === "rifle") {
      // 마우스를 누른 채 10발이 나갈 때까지 (HUD 의 탄 숫자로 센다)
      const a0 = Number((await hud()).ammo);
      await m.down();
      while (a0 - Number((await hud()).ammo) < 10) await sleep(5);
      await m.up();
    } else if (id === "pistol") {
      // 빨리 여섯 번 누른다 (권총 연사 간격 0.15초에 맞춰). 연사 간격이 끝나기 전에 눌린 누름은 발이 나가지 않으니
      // (게임 규칙) HUD 의 탄 숫자로 실제로 나갔는지 적는다 (2026-10-11 편 마무리에서 한 누름이 안 나가 4 < 6 < 6 < 10)
      let ammo = Number((await hud()).ammo);
      for (let n = 0; n < 6; n++) {
        const t = Date.now() / 1000;
        await m.down();
        await sleep(40);
        await m.up();
        await sleep(115);
        const now = Number((await hud()).ammo);
        shots.push({ t, fired: now < ammo });
        ammo = now;
      }
    } else {
      await m.down();
      await sleep(60);
      await m.up();
    }
    mark("손 뗌");
    await sleep(1000);
  } else {
    // 칼과 수류탄: 서기, 뛰기 (점만 보이면 된다)
    mark("서기");
    await sleep(900);
    mark("뛰기");
    await k.down("KeyA");
    await sleep(800);
    await k.up("KeyA");
    mark("뛰다 멈춤");
    await sleep(600);
  }
  const fired = await hud();
  mark("끝");
  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await cdp.detach();
  await page.close();

  const g = strips(join(dir, "장"));
  const frames = g.map((v, i) => ({ i: i + 1, t: times[i], ...v }));
  // 저격총은 확대한 뒤로 조준경 십자선을 잰다 (확대 중에는 초록 조준선이 숨고 조준경 십자선 하나가 표시다).
  // 쏘느라 확대가 풀린 장은 십자선이 없어 초록 조준선을 그대로 쓴다
  if (id === "sniper") {
    const t0 = marks.find((mk) => mk.name === "확대 (오른쪽 버튼)").t;
    const from = frames.find((f) => f.t >= t0)?.i;
    if (from) {
      reticleStrips(join(dir, "장"), from).forEach((v, k) => {
        const f = frames[from - 1 + k];
        if (f && v.gap !== null) Object.assign(f, { gap: v.gap, arms: v.arms, dot: false, reticle: v.center });
      });
    }
  }
  return { id, gpu, held, fired, marks, frames, shots, errors, backdrop, odd };
}

// 표의 목표와 견준다
function judgeLive(r, tg) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label: `${WEAPONS[r.id].name}: ${label}`, ok: !!ok, got: String(got) });
  const at = (name) => r.marks.find((mk) => mk.name === name)?.t;
  const next = (name) => {
    const i = r.marks.findIndex((mk) => mk.name === name);
    return r.marks[i + 1]?.t;
  };
  const inWin = (t0, t1) => r.frames.filter((f) => f.t >= t0 && f.t < t1);
  const median = (fs) => {
    const v = fs.map((f) => f.gap).filter((x) => x !== null).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : null;
  };
  const scopedFov = WEAPONS[r.id].scope?.levels[0]; // 오른쪽 클릭 한 번 (1단계)
  const fovOf = (name) => (r.id === "sniper" && !name.startsWith("확대 안 함") ? scopedFov : CONFIG.VIEW.fov);
  add("HUD 의 무기가 맞다", r.held.weapon === WEAPONS[r.id].name, r.held.weapon);
  add("콘솔 오류 없음", r.errors.length === 0, r.errors.length);
  // 크기가 다른 장은 버린다 (위 Page.screencastFrame). 한두 장이 비어도 60장/초로 찍으니 재기는 그대로지만,
  // 많이 버려졌으면 화면 전송이 흔들린 것이라 떨어뜨린다. 2026-11-03 에 잰 값은 648장 가운데 1장(0.2%)이다
  const allFrames = r.frames.length + r.odd;
  add("화면 전송 장 크기가 고르다 (버린 장 1% 아래)", allFrames > 0 && r.odd / allFrames < 0.01, `${r.odd}/${allFrames}장`);
  // 확대한 십자선은 바탕이 고를 때만 잴 수 있다 (내려다본 바닥). 바탕이 어두워지면 이 줄이 먼저 떨어진다.
  // 금 16% 는 2026-11-02 에 재어 그은 선이다: 어두운 픽셀 13.9% 인 바닥에서는 네 자세를 모두 제대로 쟀고
  // (23, 82, 165px), 19.7% (덜 내려다보아 담 아래가 든 판)와 34.6% (내려다보지 못한 판)에서는 2px 로 읽혔다
  if (r.backdrop !== null) add("바탕이 고르다 (내려다본 바닥, 어두운 픽셀 16% 아래)", r.backdrop < 0.16, `${(r.backdrop * 100).toFixed(1)}%`);

  if (tg.dot) {
    for (const name of ["서기", "뛰기"]) {
      const fs = inWin(at(name), next(name));
      const dots = fs.filter((f) => f.dot).length;
      add(`${name}: 갈래 없이 가운데 점만 보인다`, fs.length && dots === fs.length, `${dots}/${fs.length}장`);
    }
    return checks;
  }
  // 자리 잡은 자세: 그 자세의 마지막 0.3초 틈 가운데값
  const settle = (name, deg) => {
    const t1 = next(name);
    const fs = inWin(t1 - 0.3, t1);
    const want = gapPx(deg, fovOf(name));
    const got = median(fs);
    add(`${name}: 틈 ${want.toFixed(1)}px (${deg}°)`, got !== null && Math.abs(got - want) <= tol(want), got === null ? `조준선이 안 보임 (${fs.length}장)` : `${got}px`);
    return got;
  };
  // 갈래 길이, 굵기, 테두리, 밝기 차이는 개발 빌드 판(PNG)에서 잰다. 화면 전송 그림(JPEG)은 검은 테두리와 맞닿은 갈래 끝이
  // 옅어져 12px 갈래가 10px 로 잡혔다 (2026-10-11)
  if (tg.unscoped !== null) settle("확대 안 함 서기", tg.unscoped);
  settle("서기", tg.stand);
  settle("앉기", tg.crouch);
  settle("걷기", tg.walk);
  settle("뛰기", tg.run);
  // 점프: 공중에서 가장 크게 벌어진 틈
  {
    const fs = inWin(at("점프"), next("점프"));
    const want = gapPx(tg.jump, fovOf("점프"));
    const got = Math.max(...fs.map((f) => f.gap ?? 0));
    add(`점프: 가장 큰 틈 ${want.toFixed(1)}px (${tg.jump}°)`, Math.abs(got - want) <= tol(want), `${got}px`);
  }
  const standPx = gapPx(tg.stand, fovOf("서기"));
  // 모이는 시간: 그 때부터 틈이 서기 틈(허용 안)으로 돌아오기까지
  const back = (t0, t1) => {
    const f = inWin(t0, t1).find((x) => x.gap !== null && x.gap <= standPx + tol(standPx));
    return f ? f.t - t0 : null;
  };
  if (tg.stop !== null) {
    const s = back(at("뛰다 멈춤"), next("뛰다 멈춤"));
    add(`뛰다 멈추면 ${tg.stop}초 안에 모인다 (+0.1초)`, s !== null && s <= tg.stop + 0.1, s === null ? "안 모임" : `${s.toFixed(2)}초`);
  }
  // 연사
  const rel = at("손 뗌");
  if (r.id === "rifle") {
    const n = Number(r.held.ammo) - Number(r.fired.ammo);
    const deg = Math.min(tg.max, tg.stand + n * tg.step);
    const want = gapPx(deg);
    const got = Math.max(...inWin(rel - 0.05, rel + 0.08).map((f) => f.gap ?? 0));
    add(`연사 ${n}발 뒤 틈 ${want.toFixed(1)}px (${deg.toFixed(2)}°)`, Math.abs(got - want) <= tol(want), `${got}px`);
  }
  if (r.id === "pistol") {
    // 누를 때마다 조금씩 벌어진다: 누르는 동안 '지금까지 가장 큰 틈' 이 커진 때를 센다. 실제 시계에서는 발 사이에 1~2틱씩
    // 모이는 틱이 끼어(한 틱 0.097°) 한 발이 더한 2.5px 가운데 1~1.6px 가 도로 줄고, 누름과 나간 발이 늘 짝지어지지도 않아
    // (연사 간격 끝 무렵 누름은 발이 늦게 나간다) 장마다 한 단계씩 세는 판정은 반올림에 따라 흔들렸다 (2026-10-11)
    const fired = r.shots.filter((x) => x.fired).length;
    const fs = inWin(r.shots[0].t, rel + 0.05).filter((f) => f.gap !== null);
    const steps = [];
    let top = fs[0]?.gap ?? 0;
    for (const f of fs) if (f.gap > top) steps.push((top = f.gap));
    add(`누르는 동안 가장 큰 틈이 세 번 이상 커진다 (나간 발 ${fired})`, fired >= 4 && steps.length >= 3, steps.join(" < ") || "커진 때 없음");
    const s4 = tg.shots.find((s) => s.n === 4);
    if (s4) {
      const want = gapPx(s4.deg);
      add(`누르기를 마친 틈이 4발째 틈 ${want.toFixed(1)}px (${s4.deg}°) 넘게`, top >= want - tol(want), `${top}px`);
    }
  }
  if (tg.release !== null) {
    const s = back(rel, rel + 1);
    add(`손 떼면 ${tg.release}초 안에 모인다 (+0.1초)`, s !== null && s <= tg.release + 0.1, s === null ? "안 모임" : `${s.toFixed(2)}초`);
    const f4 = median(inWin(rel + 0.38, rel + 0.45));
    add("손 떼고 0.4초에 서기 틈", f4 !== null && Math.abs(f4 - standPx) <= tol(standPx), `${f4}px (서기 ${standPx.toFixed(1)}px)`);
  }
  return checks;
}

// 무기마다 서기, 뛰기, 연사 끝, 손 떼고 0.4초 장면을 가운데만 오려 나란히
async function liveSheet(browser, results, out) {
  const files = [];
  const labels = [];
  for (const r of results) {
    const pick = (label, t) => {
      const f = r.frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
      const src = join(out, r.id, "장", String(f.i).padStart(5, "0") + ".jpg");
      const crop = join(out, r.id, `오림_${label.replace(/\s/g, "_")}.jpg`);
      spawnSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vf", `crop=480:360:${CX - 240}:${CY - 180}`, "-q:v", "3", crop]);
      files.push(crop);
      labels.push(`${WEAPONS[r.id].name} ${label} (틈 ${f.gap ?? (f.dot ? "점" : "-")})`);
    };
    const at = (name) => r.marks.find((mk) => mk.name === name)?.t;
    const after = (name) => r.marks[r.marks.findIndex((mk) => mk.name === name) + 1]?.t;
    pick("서기", after("서기") - 0.05);
    pick("뛰기", after("뛰기") - 0.05);
    if (at("손 뗌")) {
      pick("연사 끝", at("손 뗌") + 0.03);
      pick("손 떼고 0.4초", at("손 뗌") + 0.4);
    } else {
      pick("뛰다 멈춤 0.4초", at("뛰다 멈춤") + 0.4);
      pick("끝", at("끝") - 0.05);
    }
  }
  await sheet(browser, files, labels, join(out, "조준선_나란히.png"), 4, 360);
}

async function live(out) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-crosshair-"));
  await build(CLIENT_DIR, dist);
  const stat = await serveStatic(dist, 5296);
  const browser = await launchLive();
  const results = [];
  const checks = [];
  try {
    const targets = readTargets();
    for (const id of ["rifle", "pistol", "sniper", "knife", "frag"]) {
      const r = await liveWeapon(browser, stat.url, id, join(out, id));
      results.push(r);
      checks.push(...judgeLive(r, targets[id]));
    }
    await liveSheet(browser, results, out);
  } finally {
    await browser.close();
    stat.stop();
  }
  writeFileSync(join(out, "배포빌드.json"), JSON.stringify(results.map(({ frames, ...r }) => ({ ...r, frames: frames.map((f) => [f.i, +(f.t - r.marks[0].t).toFixed(3), f.gap, f.dot ? 1 : 0, ...f.arms]) }))));
  return checks;
}


// ------------------------------------------------------------ 개발 빌드: 그림과 판정이 같은지

// 화면에서 가운데 가로 두 줄, 세로 두 줄을 찍어 틈을 잰다
const rgbOf = async (page, clip) => {
  const png = await page.screenshot({ clip, type: "png" });
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png, maxBuffer: 1 << 26 });
  return r.stdout;
};
async function screenGap(page, mark = isMark) {
  return measureGap(await rgbOf(page, { x: 0, y: CY - 1, width: W, height: 2 }), await rgbOf(page, { x: CX - 1, y: 0, width: 2, height: H }), mark);
}
// 확대 중: 조준경 십자선의 틈 (measureReticle). 게임 시계가 멈춰 있으니 십자선을 보이고, 숨기고 찍어 십자선 픽셀만 고른다
// (앞 무기로 벽에 쏜 구멍이 틈 안에 들어 갈래로 잡혔다, 2026-10-11). 덮인 몫 = 1 - 보인 밝기 / 숨긴 밝기 (십자선은 검정)
async function scopeGap(page, file) {
  const clip = { x: CX - RETICLE / 2, y: CY - RETICLE / 2, width: RETICLE, height: RETICLE };
  const grab = async () => {
    const png = await page.screenshot({ clip, type: "png" });
    return { png, gray: spawnSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { input: png, maxBuffer: 1 << 26 }).stdout };
  };
  const show = await grab();
  if (file) writeFileSync(file, show.png);
  await page.evaluate(() => document.querySelectorAll("#scope i").forEach((i) => (i.style.visibility = "hidden")));
  const hide = await grab();
  await page.evaluate(() => document.querySelectorAll("#scope i").forEach((i) => (i.style.visibility = "")));
  const cov = new Float32Array(show.gray.length);
  for (let i = 0; i < cov.length; i++) cov[i] = hide.gray[i] > 20 ? Math.min(1, Math.max(0, 1 - show.gray[i] / hide.gray[i])) : 0;
  return measureReticle(cov);
}

// ------------------------------------------------------------ 개발 빌드: 잘 보이는지

const BOX = 100; // 가운데에서 위아래 좌우로 이만큼 찍어 본다 (px)
const setCrossVisible = (page, on) => page.evaluate((on) => (document.querySelector("#crosshair").style.visibility = on ? "" : "hidden"), on);

// 같은 장면을 조준선을 보이고, 숨기고 찍는다 (게임 시계는 멈춰 있다)
async function showHide(page) {
  const clip = { x: CX - BOX, y: CY - BOX, width: 2 * BOX, height: 2 * BOX };
  await page.evaluate(() => window.__harness.frame());
  const show = await rgbOf(page, clip);
  await setCrossVisible(page, false);
  const hide = await rgbOf(page, clip);
  await setCrossVisible(page, true);
  return { show, hide };
}

// 기준 표대로 잰다: 갈래 길이, 가운데 선 굵기, 테두리 밝기, 갈래를 따라 자리마다 조준선 픽셀과 뒤 배경의 밝기 차이
export function judgeLook({ show, hide }, gap, look, label) {
  const at = (buf, x, y) => {
    const i = ((y - (CY - BOX)) * 2 * BOX + (x - (CX - BOX))) * 3;
    return [buf[i], buf[i + 1], buf[i + 2]];
  };
  const L = (buf, x, y) => luma(...at(buf, x, y));
  const changed = (x, y) => {
    const a = at(show, x, y);
    const b = at(hide, x, y);
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 40;
  };
  // 갈래 넷: 안쪽 끝에서 t 만큼 간 자리의 가운데 두 픽셀(굵기 방향 k = 0, 1)과 그 둘레
  const arms = {
    오른쪽: (t, k) => [CX + t, CY - 1 + k],
    왼쪽: (t, k) => [CX - 1 - t, CY - 1 + k],
    아래: (t, k) => [CX - 1 + k, CY + t],
    위: (t, k) => [CX - 1 + k, CY - 1 - t],
  };
  const out = {};
  for (const [name, P] of Object.entries(arms)) {
    // 길이: 안쪽 끝부터 가운데 두 픽셀이 바뀐(조준선이 그려진) 자리가 이어진 만큼
    let len = 0;
    while (gap + len < BOX - 4 && (changed(...P(gap + len, 0)) || changed(...P(gap + len, 1))) && L(show, ...P(gap + len, 0)) > look.outlineMax) len += 1;
    // 굵기: 갈래 가운데 자리에서 밝은 가운데 선 픽셀 수, 그 바깥 한 픽셀씩이 테두리
    const mid = gap + Math.floor(len / 2);
    let thick = 0;
    let lo = 0;
    let hi = 1;
    for (let k = -4; k <= 5; k++) {
      const [x, y] = P(mid, k);
      // 가운데 선: 바뀌었고 조준선 빛깔(초록, 맞혔을 때 하양)인 픽셀. 밝기로 고르면 밝기가 같은 모래 벽 앞에서 놓치고,
      // 흐린 그림자처럼 배경을 어둡게만 한 픽셀을 셀 수 있다
      if (changed(x, y) && (isMark(...at(show, x, y)) || isHitMark(...at(show, x, y)))) {
        thick += 1;
        lo = Math.min(lo, k);
        hi = Math.max(hi, k);
      }
    }
    const edge = [P(mid, lo - 1), P(mid, hi + 1)].map(([x, y]) => L(show, x, y));
    // 밝기 차이: 자리마다 그 자리 단면(테두리 포함 여덟 픽셀)에서 가장 큰 |보인 밝기 - 숨긴 밝기|
    const per = [];
    for (let t = gap; t < gap + Math.max(len, 1); t++) {
      let best = 0;
      for (let k = -3; k <= 4; k++) {
        const [x, y] = P(t, k);
        best = Math.max(best, Math.abs(L(show, x, y) - L(hide, x, y)));
      }
      per.push(best);
    }
    out[name] = { len, thick, edge, share: per.filter((v) => v >= look.contrastMin).length / per.length, low: Math.min(...per) };
  }
  const bg = (() => {
    let s = 0;
    for (let y = CY - 30; y < CY + 30; y++) for (let x = CX - 30; x < CX + 30; x++) s += L(hide, x, y);
    return s / 3600;
  })();
  return { label, bg, arms: out };
}

// 둘러보며 밝은 담, 그늘, 하늘을 고른다 (조준선을 숨긴 가운데 60px 의 평균 밝기와 빛깔, 고른지)
async function findBackdrops(page) {
  // 밝은 담의 금(135): 볕골은 빛을 구워 담이 첫 블록(밝기 185 넘음)보다 어둡다. 2026-11-01 에 여섯 자리를 돌며 재니
  // 가장 밝은 고른 담이 140.6 이었다 (동쪽 큰길에서 북서쪽 담). 하늘 238, 그늘 15
  const want = { "밝은 담": null, 그늘: null, 하늘: null };
  // 볕골에서 둘러볼 자리 (첫 블록에서는 마당과 골목 여섯 곳이었다. harness/spots.mjs)
  const spots = [SPOTS.run.at, SPOTS.wall10.at, [52, 41], [16, 27], [78, 66], [40, 88]];
  await setCrossVisible(page, false);
  for (const [x, y] of spots) {
    for (const pitch of [0, 35]) {
      for (let yaw = 0; yaw < 360; yaw += 20) {
        if (Object.values(want).every(Boolean)) break;
        await page.evaluate(({ x, y, yaw, pitch }) => {
          const h = window.__harness;
          h.placePlayer({ x, y, yaw, pitch });
          h.look(yaw, pitch);
          return h.frame();
        }, { x, y, yaw, pitch });
        const px = await rgbOf(page, { x: CX - 30, y: CY - 30, width: 60, height: 60 });
        let sl = 0, sl2 = 0, sr = 0, sb = 0;
        for (let i = 0; i < px.length; i += 3) {
          const l = luma(px[i], px[i + 1], px[i + 2]);
          sl += l;
          sl2 += l * l;
          sr += px[i];
          sb += px[i + 2];
        }
        const n = px.length / 3;
        const mean = sl / n;
        const sd = Math.sqrt(sl2 / n - mean * mean);
        const blue = sb / n - sr / n;
        if (sd > 18) continue;
        const v = { x, y, yaw, pitch, mean: +mean.toFixed(1), blue: +blue.toFixed(1) };
        if (!want.하늘 && pitch > 0 && blue > 20 && mean > 140) want.하늘 = v;
        else if (!want["밝은 담"] && pitch === 0 && blue < 0 && mean >= 135) want["밝은 담"] = v;
        else if (!want.그늘 && pitch === 0 && mean <= 120) want.그늘 = v;
      }
    }
  }
  await setCrossVisible(page, true);
  return want;
}

async function lookChecks(page, out, add) {
  const look = readLook();
  const minArm = Math.ceil(look.armOfHeight * H);
  const minThick = look.thickPer720 * Math.max(1, Math.round(H / 720));
  const rows = [];
  const judgeAll = (r, what) => {
    const a = Object.values(r.arms);
    rows.push([what, r.label, r.bg.toFixed(0), a.map((v) => v.len).join(","), a.map((v) => v.thick).join(","), a.map((v) => v.edge.map((e) => e.toFixed(0)).join("/")).join(" "), a.map((v) => `${(v.share * 100).toFixed(0)}%`).join(",")]);
    add(`${what} ${r.label}(배경 밝기 ${r.bg.toFixed(0)}): 갈래 길이 ${minArm}px(화면 높이의 ${(look.armOfHeight * 100).toFixed(1)}%) 이상`, a.every((v) => v.len >= minArm), a.map((v) => v.len).join(", ") + "px");
    add(`${what} ${r.label}: 가운데 선 굵기 ${minThick}px 이상`, a.every((v) => v.thick >= minThick), a.map((v) => v.thick).join(", ") + "px");
    add(`${what} ${r.label}: 테두리 밝기 ${look.outlineMax} 아래 (가운데 선 양쪽)`, a.every((v) => v.edge.every((e) => e < look.outlineMax)), a.map((v) => v.edge.map((e) => e.toFixed(0)).join("/")).join(", "));
    add(`${what} ${r.label}: 갈래를 따라 ${look.contrastShare * 100}% 넘는 자리에서 배경과 밝기 차이 ${look.contrastMin} 이상`, a.every((v) => v.share > look.contrastShare), a.map((v) => `${(v.share * 100).toFixed(0)}%`).join(", "));
  };
  await page.evaluate(() => {
    const h = window.__harness;
    h.releaseAll();
    h.resetWeapon();
    h.resetTargets();
    h.step(60);
  });
  const backs = await findBackdrops(page);
  const crops = [];
  for (const [label, v] of Object.entries(backs)) {
    if (!v) {
      add(`잘 보이는지: '${label}' 장면을 찾았다`, false, "못 찾음");
      continue;
    }
    await page.evaluate(({ x, y, yaw, pitch }) => {
      const h = window.__harness;
      h.placePlayer({ x, y, yaw, pitch });
      h.look(yaw, pitch);
    }, v);
    const cross = await page.evaluate(() => window.__harness.crosshair());
    const sh = await showHide(page);
    judgeAll(judgeLook(sh, cross.gap, look, label), "소총 서기");
    const file = join(out, `잘보이기_${label.replace(/\s/g, "_")}.png`);
    await page.screenshot({ path: file, clip: { x: CX - 60, y: CY - 60, width: 120, height: 120 } });
    crops.push([file, `${label} (배경 밝기 ${v.mean})`]);
  }
  // 칼의 점: 밝은 담 앞
  if (backs["밝은 담"]) {
    await page.evaluate(({ x, y, yaw, pitch }) => {
      const h = window.__harness;
      h.placePlayer({ x, y, yaw, pitch });
      h.look(yaw, pitch);
      h.selectSlot(3);
    }, backs["밝은 담"]);
    await page.evaluate(() => window.__harness.step(40));
    const sh = await showHide(page);
    const r = judgeLook(sh, 0, look, "밝은 담");
    let best = 0;
    for (let y = CY - 3; y < CY + 3; y++) for (let x = CX - 3; x < CX + 3; x++) {
      const i = ((y - (CY - BOX)) * 2 * BOX + (x - (CX - BOX))) * 3;
      best = Math.max(best, Math.abs(luma(sh.show[i], sh.show[i + 1], sh.show[i + 2]) - luma(sh.hide[i], sh.hide[i + 1], sh.hide[i + 2])));
    }
    add(`칼의 점 밝은 담(배경 밝기 ${r.bg.toFixed(0)}): 점이나 테두리가 배경과 밝기 차이 ${look.contrastMin} 이상`, best >= look.contrastMin, best.toFixed(0));
    const file = join(out, "잘보이기_칼의_점.png");
    await page.screenshot({ path: file, clip: { x: CX - 60, y: CY - 60, width: 120, height: 120 } });
    crops.push([file, "칼의 점 (밝은 담)"]);
    await page.evaluate(() => window.__harness.selectSlot(1));
    await page.evaluate(() => window.__harness.step(60));
  }
  // 맞혔을 때: 군인을 실제로 맞히고, 조준선 애니메이션을 그 순간(30ms)에 멈춰 잰다. 틈은 맞히기 전과 같아야 한다
  {
    const before = await page.evaluate(() => {
      const h = window.__harness;
      h.releaseAll();
      h.resetWeapon();
      h.resetTargets();
      h.placePlayer({ x: 52, y: 40.6, yaw: 180, pitch: 0 }); // 가운데 마당 (첫 블록 5, 4.6)
      h.moveTarget("target_01", { x: 52, y: 37.4, yaw: 0 });
      h.setTargetHp("target_01", 1e9);
      h.step(60);
      h.aimPart("target_01", "body");
      return h.frame().then(() => h.crosshair());
    });
    const gap0 = (await screenGap(page)).gap;
    const hit = await page.evaluate(() => {
      const h = window.__harness;
      h.shoot();
      const evs = h.step(1);
      const got = evs.some((e) => e.type === "hit");
      for (const a of document.querySelector("#crosshair").getAnimations({ subtree: true })) {
        a.pause();
        a.currentTime = 30;
      }
      return got;
    });
    add("맞혔을 때: 군인을 맞혔다", hit, hit);
    const shown = await page.evaluate(() => window.__harness.frame().then(() => window.__harness.crosshair()));
    const g1 = (await screenGap(page, isHitMark)).gap;
    add("맞혔을 때: 가운데 선이 하얗게 바뀌고 틈은 맞히기 전과 같다", g1 !== null && g1 === gap0 && shown.gap === before.gap, `맞히기 전 ${gap0}px, 맞힌 순간 하얀 선 ${g1 ?? "없음"}px`);
    const sh = await showHide(page);
    judgeAll(judgeLook(sh, shown.gap, look, "군인 앞"), "맞혔을 때");
    const file = join(out, "잘보이기_맞혔을_때.png");
    await page.screenshot({ path: file, clip: { x: CX - 60, y: CY - 60, width: 120, height: 120 } });
    crops.push([file, "맞혔을 때 (멈춘 순간)"]);
    await page.evaluate(() => document.querySelector("#crosshair").getAnimations({ subtree: true }).forEach((a) => a.finish()));
  }
  console.log(table(["무엇", "배경", "배경 밝기", "갈래 길이(px)", "가운데 선 굵기(px)", "테두리 밝기", "밝기 차이 100 넘는 자리"], rows));
  console.log("고른 장면:", JSON.stringify(backs));
  return crops;
}

// sim 의 퍼짐을 따로 픽셀로 옮긴다 (화면을 그린 코드가 아니라 sim 의 shotSpread 와 이 파일의 gapPx 로)
const simGap = (st, cross) => {
  const def = WEAPONS[st.weapon.id];
  const rad = shotSpread(def, st.weapon.spread, st.player.posture, st.weapon.scoped, st.weapon.postureAdd);
  return { deg: (rad * 180) / Math.PI, px: gapPx((rad * 180) / Math.PI, cross.fov) };
};

async function dev(out, browser, url) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`${url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
  await liveGpu(page);
  const H_ = (fn, arg) => page.evaluate(fn, arg);
  await H_(() => {
    const h = window.__harness;
    h.pause();
    h.setShooting(false);
    h.setSway(false);
    h.resetTargets();
  });
  const step = (n, holds = []) =>
    H_(({ n, holds }) => {
      const h = window.__harness;
      const evs = [];
      for (let i = 0; i < n; i++) {
        for (const b of holds) h.hold(b, 1);
        evs.push(...h.step(1));
      }
      return evs;
    }, { n, holds });
  const look = async (label) => {
    await H_(() => window.__harness.frame());
    const st = await H_(() => window.__harness.state());
    const cross = await H_(() => window.__harness.crosshair());
    // 확대 중에는 초록 조준선이 숨고 조준경 십자선이 표시다. 초록 조준선은 보이지 않아야 한다
    const got = st.weapon.scoped ? { ...(await scopeGap(page, join(out, `개발_확대_${label.replace(/[\s()]/g, "_")}.png`))), green: (await screenGap(page)).gap } : await screenGap(page);
    return { label, st, cross, got };
  };
  const rows = [];
  const compare = (r, weaponName) => {
    const want = simGap(r.st, r.cross);
    const drawn = r.got.gap;
    rows.push([weaponName, r.label, r.st.player.posture, r.st.weapon.scoped ? "확대" : "", want.deg.toFixed(3), want.px.toFixed(2), String(r.cross.gap), String(drawn ?? "-")]);
    const where = r.st.weapon.scoped ? `조준경 십자선, 가운데에서 ${r.got.center?.join(", ") ?? "-"}px, 초록 조준선 ${r.got.green ?? "없음"}` : "조준선";
    add(`${weaponName} ${r.label}: 화면 틈과 sim 퍼짐(${want.deg.toFixed(2)}°)을 옮긴 ${want.px.toFixed(1)}px 이 1px 안`, drawn !== null && Math.abs(drawn - want.px) <= 1 && !(r.st.weapon.scoped && r.got.green != null), `화면 ${drawn ?? "안 보임"}px (${where}, 조준선이 적은 틈 ${r.cross.gap}px)`);
  };
  const spawn = () => H_((spawn_) => {
    const h = window.__harness;
    h.releaseAll();
    h.placePlayer(spawn_); // 마당 남쪽 담에서 7.35m (첫 블록 2, 1.5. harness/spots.mjs 의 wallClose)
  }, place(SPOTS.wallClose));
  for (const id of ["rifle", "pistol", "sniper"]) {
    const name = WEAPONS[id].name;
    await H_(() => window.__harness.resetWeapon());
    await spawn();
    await step(5);
    if (id === "pistol") await H_(() => window.__harness.selectSlot(2));
    if (id === "sniper") await H_(() => window.__harness.selectSlot(1));
    await step(90);
    if (id === "sniper") {
      compare(await look("확대 안 함 서기"), name);
      await H_(() => window.__harness.aim());
      await step(2);
    }
    compare(await look("서기"), name);
    await step(40, ["crouch"]);
    compare(await look("앉기"), name);
    await step(40);
    await step(3, ["forward"]);
    compare(await look("뛰기 3틱째 (벌어지는 중)"), name);
    await step(37, ["forward"]);
    compare(await look("뛰기"), name);
    await step(6);
    compare(await look("뛰다 멈추고 6틱 (모이는 중)"), name);
    await step(40);
    await step(50, ["walk", "back"]);
    compare(await look("걷기"), name);
    await step(30);
    await step(1, ["jump"]);
    await step(10);
    compare(await look("점프 10틱째"), name);
    await step(60);
    if (id === "rifle" || id === "pistol") {
      const n = id === "rifle" ? 10 : 4;
      let shots = 0;
      while (shots < n) {
        const evs = await step(1, ["fire"]);
        shots += evs.filter((e) => e.type === "shot").length;
        if (id === "pistol") {
          await step(1);
          const st = await H_(() => window.__harness.state());
          if (st.weapon.nextFireTick > st.tick) await step(st.weapon.nextFireTick - st.tick);
        }
      }
      compare(await look(`연사 ${n}발 뒤`), name);
      await step(12);
      compare(await look("손 떼고 12틱 (모이는 중)"), name);
    }
  }
  console.log(table(["무기", "때", "자세", "", "sim 퍼짐(°)", "sim 을 옮긴 틈(px)", "조준선이 적은 틈", "화면에서 잰 틈"], rows));

  // 칼과 수류탄: 점
  for (const [slot, label] of [[3, "칼"], [4, "수류탄"]]) {
    await H_((s) => window.__harness.selectSlot(s), slot);
    await step(60);
    const r = await look(label);
    add(`${label}: 갈래 없이 가운데 점`, r.got.dot && r.cross.mode === "dot", `점 ${r.got.dot}, 모양 ${r.cross.mode}`);
  }

  // 벽에 연사해 남은 구멍이 그 발을 쏜 순간(바로 앞 화면)의 조준선 안에 드는지. 남쪽 담에서 10m.
  const holes = [];
  const shoot = async (label, n, holds, between = 0) => {
    let got = 0;
    let guard = 0;
    while (got < n && guard++ < 600) {
      await H_(() => window.__harness.frame());
      const cross = await H_(() => window.__harness.crosshair());
      const evs = await step(1, holds);
      for (const e of evs.filter((x) => x.type === "shot")) {
        got += 1;
        const a = aimDirection((e.aim.yaw * Math.PI) / 180, (e.aim.pitch * Math.PI) / 180);
        const c = Math.max(-1, Math.min(1, a[0] * e.dir[0] + a[1] * e.dir[1] + a[2] * e.dir[2]));
        const px = Math.tan(Math.acos(c)) * pxPerTan(cross.fov);
        holes.push({ label, n: got, wall: e.hit?.kind === "world", px, gap: cross.gap, spreadPx: Math.tan(e.spread) * pxPerTan(cross.fov) });
      }
      if (between) await step(between);
    }
  };
  const wall = (yaw = SPOTS.wall10.yaw) => H_(({ yaw, at }) => {
    const h = window.__harness;
    h.releaseAll();
    h.resetWeapon();
    h.placePlayer({ x: at[0], y: at[1], yaw, pitch: 0 }); // 담에서 10m (첫 블록 6.5, 10.05)
    h.setViewKick(false);
  }, { yaw, at: SPOTS.wall10.at });
  await H_(() => window.__harness.clearImpacts());
  await wall();
  await step(70);
  await shoot("소총 서서 30발", 30, ["fire"]);
  await wall();
  await step(70);
  await step(20, ["left"]);
  await shoot("소총 뛰며 8발", 8, ["fire", "left"]);
  await wall();
  await H_(() => window.__harness.selectSlot(2));
  await step(70);
  await shoot("권총 빨리 8발", 8, ["fire"], 9);
  await wall();
  await H_(() => window.__harness.selectSlot(2));
  await step(70);
  await step(1, ["jump"]);
  await step(8);
  await shoot("권총 점프 2발", 2, ["fire"], 9);
  await wall();
  await H_(() => window.__harness.selectSlot(1));
  await step(90);
  await shoot("저격총 확대 안 함 3발", 3, ["fire"], 90);
  const inside = holes.filter((x) => x.px <= x.gap + 1);
  const onWall = holes.filter((x) => x.wall);
  add(`벽에 쏜 ${holes.length}발이 모두 그 순간 조준선 안 (구멍까지 거리 <= 틈 + 1px)`, inside.length === holes.length, `${inside.length}/${holes.length}, 가장 바깥 몫 ${Math.max(...holes.map((x) => x.px / x.gap)).toFixed(2)}`);
  const holesLeft = (await H_(() => window.__harness.state())).impacts.holes.length;
  add("그 발들이 벽에 맞아 구멍을 남겼다 (모서리에 걸친 것은 붙이지 않는다)", onWall.length >= holes.length * 0.9 && holesLeft >= onWall.length * 0.9, `벽에 맞은 발 ${onWall.length}/${holes.length}, 남은 구멍 ${holesLeft}`);
  const byLabel = [...new Set(holes.map((x) => x.label))].map((l) => {
    const hs = holes.filter((x) => x.label === l);
    return [l, String(hs.length), Math.max(...hs.map((x) => x.px)).toFixed(1), String(Math.max(...hs.map((x) => x.gap))), Math.max(...hs.map((x) => x.px / x.gap)).toFixed(2)];
  });
  console.log(table(["쏜 것", "발", "가장 먼 구멍(px)", "가장 큰 틈(px)", "구멍/틈 가장 큰 몫"], byLabel));
  const crops = await lookChecks(page, out, add);
  await sheet(browser, crops.map((c) => c[0]), crops.map((c) => c[1]), join(out, "잘보이기.png"), crops.length, 240);
  add("개발 빌드: 콘솔 오류 없음", errors.length === 0, errors.length);
  writeFileSync(join(out, "개발빌드.json"), JSON.stringify({ rows, holes }, null, 1));
  await page.close();
  return checks;
}

// ------------------------------------------------------------ 돌리기

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("crosshair");
  const checks = [];
  if (PART === "all" || PART === "dev") {
    const server = await startServer(5297);
    const browser = await launchLive();
    try {
      checks.push(...(await dev(out, browser, server.url)));
    } finally {
      await browser.close();
      server.stop();
    }
  }
  if (PART === "all" || PART === "live") checks.push(...(await live(out)));
  console.log(`조준선 틈 (${CLIENT_DIR}, 가장 작은 틈 ${MIN_GAP}px, 세로 시야각 ${CONFIG.VIEW.fov}°, 화면 높이 ${H}px)`);
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  writeFileSync(join(out, "결과.json"), JSON.stringify(checks, null, 1));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 사진과 기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
