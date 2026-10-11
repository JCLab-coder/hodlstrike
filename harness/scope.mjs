// 저격총 확대 검사 (편 마무리에서 돈다). 목표는 docs/기획서.md '2-1 더함. 저격총 확대' 의 표 (crosshairtargets.mjs 의 readScope).
// 하네스 통로(aim())로 켜지 않는다. 실제 키와 마우스 오른쪽 버튼으로 켜고, 화면 픽셀과 HUD 글자로 잰다.
//
// 배포 빌드: `vite build` 로 만든 빌드를 실제 크롬(화면 없음, 그래픽 카드)과 실제 시계로 띄우고 사람처럼 클릭해 들어간다.
//   - 드는 길: 처음(소총)에서 1, 권총에서 1, 그다음 1. HUD 의 무기 이름과 무기 칸 안내(#slot-hint)를 읽는다. 휠로 바꿔도 본다.
//   - 확대: 저격총을 들고 북쪽 모래 벽을 보며 오른쪽 클릭을 한 번씩. 확대한 장의 가운데를 여러 배율로 줄여 확대 전 장의 가운데와
//     맞대어 가장 잘 맞는 배율을 찾는다. 세로 시야각 F 면 배율은 tan(75°/2) / tan(F/2). 조준경 그림은 네 귀퉁이가 검은지.
//   - 쏜 뒤: 2단계로 확대해 쏘고, 쏜 직후와 다음 발 준비가 끝난 뒤(1.5초 + 0.25초)의 배율.
//   - 흔들림: 1단계로 확대해 서 있다가, Shift + W 로 걷는다. 장마다 조준경 구멍(검지 않은 곳)의 가운데가 어디인지 찾아 흔들린 폭을 잰다.
// 개발 빌드 (자리만 하네스로, 확대는 실제 오른쪽 클릭): 남쪽 담 1m 앞에서 구멍 하나를 내고 2단계로 본다. 구멍이 보이는 곳(구멍을
//   내기 전 장과 다른 곳)의 너비를 구멍 그림의 불투명한 너비(png 의 알파)로 나누면 텍셀 하나의 화면 크기다. 3m 앞 벽은 가로 밝기
//   기울기를 텍셀 경계에 맞춘 자리와 그 사이로 나눠 평균을 견준다 (계단이면 경계에 몰린다).
//
//   cd harness && npm run scope
//   cd harness && npm run scope -- --client <다른 폴더>/client --label 고치기전

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import * as CONFIG from "../client/src/config.js";
import { readScope } from "./crosshairtargets.mjs";
import { build, serveStatic, sheet } from "./playlive.mjs";
import { CLIENT, ROOT, VIEWPORT, launchLive, liveGpu, makeOutDir, pointerLockStandIn, startServer, table } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { WEAPONS } = await import(pathToFileURL(join(CLIENT_DIR, "src", "weapons.js")).href);
const W = VIEWPORT.width;
const H = VIEWPORT.height;
const CX = W / 2;
const CY = H / 2;
const DEG = Math.PI / 180;
const T = readScope();
const scaleOf = (fov) => Math.tan((CONFIG.VIEW.fov / 2) * DEG) / Math.tan((fov / 2) * DEG);
const pxPerRad = (fov) => H / 2 / Math.tan((fov / 2) * DEG);

function decode(png, fmt = "gray") {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", "-", "-vf", `format=${fmt}`, "-f", "rawvideo", "-"], { input: png, maxBuffer: 1 << 27 });
  return r.stdout;
}

// 확대 배율: zoomed 의 가운데를 1/s 로 줄이면 base 의 (가운데에서 dy 만큼 어긋난) 곳과 같아야 한다. 쏜 직후처럼 반동으로 화면이
// 위로 튄 장도 재려고 위아래 어긋남(base 기준 px)도 함께 찾는다. 조준선과 십자선 줄은 뺀다
export function zoomScale(base, zoomed, R = 120) {
  const at = (img, x, y) => img[Math.round(y) * W + Math.round(x)];
  const sad = (s, dy, step) => {
    let sum = 0;
    let n = 0;
    for (let v = -R / s; v <= R / s; v += step / s)
      for (let u = -R / s; u <= R / s; u += step / s) {
        if (Math.abs(u * s) < 8 || Math.abs(v * s) < 8) continue;
        const by = CY + v + dy;
        if (by < 0 || by >= H - 1) continue;
        sum += Math.abs(at(base, CX + u, by) - at(zoomed, CX + u * s, CY + v * s));
        n++;
      }
    return n ? sum / n : Infinity;
  };
  let best = [Infinity, 1, 0];
  for (let s = 1; s <= 8.5; s += 0.05) for (let dy = -60; dy <= 60; dy += 3) {
    const v = sad(s, dy, 6);
    if (v < best[0]) best = [v, s, dy];
  }
  let fine = best;
  for (let s = Math.max(1, best[1] - 0.06); s <= best[1] + 0.06; s += 0.01) for (let dy = best[2] - 3; dy <= best[2] + 3; dy += 0.5) {
    const v = sad(s, dy, 2);
    if (v < fine[0]) fine = [v, s, dy];
  }
  return { scale: fine[1], err: fine[0], dy: fine[2] };
}
const cornersDark = (img) => [[8, 8], [W - 9, 8], [8, H - 9], [W - 9, H - 9]].every(([x, y]) => img[y * W + x] < 20);
// 조준경 구멍의 가운데: 검지 않은(밝기 25 넘는) 픽셀의 가운데 (HUD 가 있는 아래 90px 는 뺀다)
function holeCenter(img) {
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < H - 90; y += 2)
    for (let x = 0; x < W; x += 2)
      if (img[y * W + x] > 25) {
        sx += x;
        sy += y;
        n++;
      }
  return n ? [sx / n, sy / n] : [NaN, NaN];
}

async function openGame(browser, url) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
  await liveGpu(page);
  await page.mouse.click(CX, CY);
  await sleep(600);
  return { page, errors };
}
const hud = (page) => page.evaluate(() => {
  const h = document.querySelector("#slot-hint");
  return { weapon: document.querySelector("#weapon").textContent, hint: h && !h.hidden && getComputedStyle(h).display !== "none" ? h.textContent.replace(/\s+/g, " ").trim() : null };
});
const press = (page, code) => page.keyboard.press(code, { delay: 90 });
const rightClick = async (page) => {
  await page.mouse.down({ button: "right" });
  await sleep(60);
  await page.mouse.up({ button: "right" });
};
const shoot = async (page) => {
  await page.mouse.down();
  await sleep(50);
  await page.mouse.up();
};

// ------------------------------------------------------------ 배포 빌드

async function liveRun(out, browser, url) {
  const rec = { select: [], zoom: [], fire: [], sway: {}, shots: [] };
  const snapTo = (page, label) => async () => {
    const png = await page.screenshot({ type: "png" });
    const file = join(out, `${LABEL}-${String(rec.shots.length + 1).padStart(2, "0")}-${label.replace(/[\s()]/g, "_")}.png`);
    writeFileSync(file, png);
    rec.shots.push({ label, file });
    return decode(png);
  };
  // 드는 길
  {
    const { page } = await openGame(browser, url);
    const step = async (how, fn, wait = 250) => {
      await fn();
      await sleep(wait);
      rec.select.push({ how, ...(await hud(page)) });
    };
    rec.select.push({ how: "처음 든 무기", ...(await hud(page)) });
    await step("처음에서 1", () => press(page, "Digit1"));
    await sleep(1600);
    await step("권총(2)", () => press(page, "Digit2"));
    await sleep(1600);
    await step("권총에서 1", () => press(page, "Digit1"));
    await sleep(1600);
    await step("그다음 1 한 번 더", () => press(page, "Digit1"));
    await sleep(1600);
    await step("휠 아래로", () => page.mouse.wheel(0, 120));
    await sleep(1600);
    await step("4 (수류탄)", () => press(page, "Digit4"));
    rec.selectHintGone = await (async () => {
      await sleep(T.hintSeconds * 1000 + 400);
      return (await hud(page)).hint === null;
    })();
    await page.close();
  }
  // 확대, 쏜 뒤
  const { page, errors } = await openGame(browser, url);
  const snap = (label) => snapTo(page, label)();
  await press(page, "Digit1");
  await sleep(300);
  if ((await hud(page)).weapon !== WEAPONS.sniper.name) await press(page, "Digit1");
  await sleep(1300 + T.hintSeconds * 1000);
  // 영상: 확대 전부터 다시 확대될 때까지 크롬이 그린 장을 모두 받는다
  const vdir = join(out, `${LABEL}-영상장`);
  mkdirSync(vdir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  let vn = 0;
  const vtimes = [];
  cdp.on("Page.screencastFrame", async (f) => {
    vn += 1;
    vtimes.push(f.metadata.timestamp);
    writeFileSync(join(vdir, String(vn).padStart(5, "0") + ".jpg"), Buffer.from(f.data, "base64"));
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  const base = await snap("확대 전");
  const measure = (img) => ({ ...zoomScale(base, img), scopeArt: cornersDark(img) });
  for (const k of [1, 2, 3]) {
    await rightClick(page);
    await sleep(400);
    rec.zoom.push({ click: k, ...measure(await snap(`오른쪽 클릭 ${k}번`)) });
  }
  // 2단계로 확대해 쏜다
  await rightClick(page);
  await sleep(250);
  await rightClick(page);
  await sleep(400);
  rec.fire.push({ when: "쏘기 전 (2단계)", ...measure(await snap("쏘기 전 2단계")) });
  await shoot(page);
  await sleep(150);
  rec.fire.push({ when: "쏜 직후", ...measure(await snap("쏜 직후")) });
  const ready = (WEAPONS.sniper.fireIntervalTicks / CONFIG.TICK_RATE) * 1000;
  await sleep(ready + 100);
  rec.fire.push({ when: `다음 발 준비 뒤 (${((ready + 250) / 1000).toFixed(2)}초)`, ...measure(await snap("다시 확대")) });
  await sleep(400);
  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await cdp.detach();
  // 받은 시각 간격 그대로 영상으로
  const list = vtimes.map((t, i) => `file '${join(vdir, String(i + 1).padStart(5, "0") + ".jpg")}'\nduration ${((vtimes[i + 1] ?? t + 1 / 60) - t).toFixed(4)}`).join("\n");
  writeFileSync(join(vdir, "목록.txt"), list + "\n");
  spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", join(vdir, "목록.txt"), "-fps_mode", "vfr", "-c:v", "libvpx-vp9", "-b:v", "2M", "-deadline", "realtime", join(out, `${LABEL}-확대.webm`)]);
  // 1단계로 내려 흔들림: 서 있기 1초, Shift + W 로 걷기 1.4초 (장마다 조준경 구멍의 가운데)
  await rightClick(page); // 2단계 → 풀림
  await sleep(250);
  await rightClick(page); // → 1단계
  await sleep(600);
  const centers = async (ms) => {
    const t0 = Date.now();
    const out = [];
    while (Date.now() - t0 < ms) out.push(holeCenter(decode(await page.screenshot({ type: "png" }))));
    return out;
  };
  rec.sway.stand = await centers(1000);
  await page.keyboard.down("ShiftLeft");
  await page.keyboard.down("KeyW");
  await sleep(500); // 걷기 퍼짐이 다 벌어지게
  rec.sway.walk = await centers(1200);
  await snap("1단계로 걸으며 (흔들림)");
  await page.keyboard.up("KeyW");
  await page.keyboard.up("ShiftLeft");
  rec.errors = errors;
  await page.close();
  return rec;
}

// ------------------------------------------------------------ 개발 빌드: 확대해도 깨지지 않는지

async function sharpRun(out, browser, url) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  await page.goto(`${url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
  await liveGpu(page);
  // 하네스는 자리만: 남쪽 담에서 1m 앞, 저격총. 확대는 실제 오른쪽 클릭 (잠금은 하네스가 대신한 Pointer Lock)
  const place = (d) => page.evaluate((d) => {
    const h = window.__harness;
    h.pause();
    h.setShooting(false);
    h.resetTargets();
    h.releaseAll();
    h.placePlayer({ x: 7.5, y: 0.05 + d, yaw: 180, pitch: 0 });
    if (h.state().weapon.id !== "sniper") h.selectSlot(1); // 1 번 칸을 다시 누르면 소총으로 넘어간다
    h.step(90);
    h.look(180, 0);
    h.resume();
  }, d);
  await place(1);
  await page.mouse.click(CX, CY);
  await sleep(1500);
  const shot = async () => decode(await page.screenshot({ type: "png" }));
  // 그 판에서 가장 크게 확대되는 단계로 (고치기 전 판은 한 단계 20°, 두 번 누르면 풀렸다)
  const naked = await shot();
  await rightClick(page);
  await sleep(400);
  const s1 = zoomScale(naked, await shot()).scale;
  await rightClick(page);
  await sleep(400);
  const s2 = zoomScale(naked, await shot()).scale;
  if (s2 < s1) {
    await rightClick(page);
    await sleep(400);
  }
  const zoomUsed = Math.max(s1, s2);
  const before = await shot();
  // 구멍 하나: 조준점 바로 옆 (하네스로 쏘는 곳만 정한다)
  await page.evaluate(() => {
    const h = window.__harness;
    h.pause();
    h.aimAt([7.5 - 0.03, 0.05, 1.7 + 0.03]);
    h.setAmmo(5);
    h.shoot();
    h.step(1);
    h.look(180, 0);
    h.step(100);
    h.resume();
  });
  await sleep(500);
  const png = await page.screenshot({ type: "png" });
  writeFileSync(join(out, `${LABEL}-2단계_1m_구멍.png`), png);
  const after = decode(png);
  // 구멍은 조준점 왼쪽 위 3cm 에 있다: 조준점 둘레(왼쪽 400px, 오른쪽 200px, 위 340px, 아래 200px)에서만 찾는다
  let x0 = W, x1 = -1;
  for (let y = Math.max(0, CY - 340); y < CY + 200; y++)
    for (let x = CX - 400; x < CX + 200; x++) if (Math.abs(after[y * W + x] - before[y * W + x]) > 30 && Math.abs(x - CX) > 12 && Math.abs(y - CY) > 12) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
    }
  // 구멍 그림의 불투명한 너비 (png 알파 > 8)
  const holePng = join(CLIENT_DIR, "..", "assets", "fx", "hole_stone.png");
  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0", holePng], { encoding: "utf8" });
  const texW = Number(probe.stdout.trim());
  const alpha = spawnSync("ffmpeg", ["-v", "error", "-i", holePng, "-vf", "alphaextract,format=gray", "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 }).stdout;
  let a0 = texW, a1 = -1;
  for (let y = 0; y < texW; y++) for (let x = 0; x < texW; x++) if (alpha[y * texW + x] > 8) {
    a0 = Math.min(a0, x);
    a1 = Math.max(a1, x);
  }
  const hole = { screenW: x1 - x0 + 1, texW, opaqueW: a1 - a0 + 1, zoom: zoomUsed };
  hole.texelPx = hole.screenW / hole.opaqueW;
  // 3m 앞 벽: 가운데 400×200 에서 가로 밝기 기울기를 텍셀 주기의 자리로 나눈다
  await page.evaluate(() => window.__harness.clearImpacts());
  await place(3);
  await sleep(800);
  const wallPng = await page.screenshot({ type: "png" });
  writeFileSync(join(out, `${LABEL}-2단계_3m_벽.png`), wallPng);
  const wall = decode(wallPng);
  const texelsPerM = 512 / 2; // 모래벽: 512px 그림 한 장이 2m (blender/build_map_block.py 의 SURFACES)
  const fovUsed = (2 * Math.atan(Math.tan((CONFIG.VIEW.fov / 2) * DEG) / zoomUsed)) / DEG;
  const period = pxPerRad(fovUsed) / 3 / texelsPerM; // 3m 앞에서 텍셀 하나의 화면 크기
  const bins = Array.from({ length: 8 }, () => [0, 0]);
  let best = { ratio: Infinity };
  for (let phase = 0; phase < 1; phase += 0.125) {
    const b = [[0, 0], [0, 0]]; // [경계 근처, 그 사이]
    for (let y = CY - 100; y < CY + 100; y++)
      for (let x = CX - 200; x < CX + 200; x++) {
        if (Math.abs(x - CX) < 14 || Math.abs(y - CY) < 14) continue;
        const g = Math.abs(wall[y * W + x + 1] - wall[y * W + x]);
        const f = ((x + 0.5) / period + phase) % 1;
        const k = f < 0.25 || f > 0.75 ? 0 : 1;
        b[k][0] += g;
        b[k][1]++;
      }
    const r = b[0][0] / b[0][1] / (b[1][0] / b[1][1]);
    if (r > (best.ratio === Infinity ? -Infinity : best.ratio)) best = { ratio: r, phase };
  }
  void bins;
  await page.close();
  return { hole, wall: { period, ratio: best.ratio } };
}

// ------------------------------------------------------------ 판정

function judge(rec, sharp) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const S = WEAPONS.sniper.name;
  const sel = (how) => rec.select.find((s) => s.how === how);
  add("처음에서 1 을 누르면 저격총", sel("처음에서 1").weapon === S, sel("처음에서 1").weapon);
  const hintAfterPistol = sel("권총에서 1").hint ?? "";
  add("권총에서 1 을 누르면 무기 칸 안내가 뜨고 같은 칸의 저격총과 '한 번 더' 가 보인다", hintAfterPistol.includes(S) && hintAfterPistol.includes("저격총") && hintAfterPistol.includes("한 번 더"), hintAfterPistol || "안내 없음");
  add("휠로 바꿔도 무기 칸 안내가 뜬다", !!sel("휠 아래로").hint, sel("휠 아래로").hint ?? "안내 없음");
  add("수류탄 칸 안내에 G 로 바꾼다는 말이 있다", (sel("4 (수류탄)").hint ?? "").includes("G"), sel("4 (수류탄)").hint ?? "안내 없음");
  add(`무기 칸 안내는 ${T.hintSeconds}초 뒤 사라진다`, rec.selectHintGone, rec.selectHintGone);
  const want = [scaleOf(T.levels[0]), scaleOf(T.levels[1]), 1];
  rec.zoom.forEach((z, i) => {
    const ok = Math.abs(z.scale - want[i]) <= want[i] * 0.04 && z.scopeArt === (i < 2);
    add(`실제 오른쪽 클릭 ${i + 1}번: 배율 ${want[i].toFixed(2)}${i < 2 ? ` (시야각 ${T.levels[i]}°)` : " (풀림)"}, 조준경 그림 ${i < 2 ? "있음" : "없음"}`, ok, `배율 ${z.scale.toFixed(2)}, 조준경 그림 ${z.scopeArt ? "있음" : "없음"}`);
  });
  const [f0, f1, f2] = rec.fire;
  add("2단계로 확대해 쏘기 전 배율", Math.abs(f0.scale - want[1]) <= want[1] * 0.04, f0.scale.toFixed(2));
  add("쏜 직후 확대가 풀린다 (배율 1)", Math.abs(f1.scale - 1) < 0.05 && !f1.scopeArt, `배율 ${f1.scale.toFixed(2)}`);
  add("다음 발 준비가 끝나면 같은 단계(2단계)로 다시 확대", Math.abs(f2.scale - want[1]) <= want[1] * 0.04 && f2.scopeArt, `배율 ${f2.scale.toFixed(2)}`);
  const amp = (cs) => {
    const xs = cs.map((c) => c[0]).filter(Number.isFinite);
    const ys = cs.map((c) => c[1]).filter(Number.isFinite);
    return Math.max((Math.max(...xs) - Math.min(...xs)) / 2, (Math.max(...ys) - Math.min(...ys)) / 2);
  };
  const walkWant = (WEAPONS.sniper.spread.posture.walk.add + WEAPONS.sniper.spread.base) * pxPerRad(T.levels[0]) * T.swayShare;
  const aStand = amp(rec.sway.stand);
  const aWalk = amp(rec.sway.walk);
  add("1단계로 서 있으면 조준경이 흔들리지 않는다 (1.5px 안)", aStand <= 1.5, `${aStand.toFixed(1)}px (${rec.sway.stand.length}장)`);
  add(`1단계로 걸으면 조준경이 ${walkWant.toFixed(0)}px 안팎 흔들린다 (±35%)`, Math.abs(aWalk - walkWant) <= walkWant * 0.35, `${aWalk.toFixed(1)}px (${rec.sway.walk.length}장)`);
  add(`가장 큰 확대로 1m 앞 구멍: 그림 텍셀 하나가 화면 ${T.holeTexelPx}px 안`, sharp.hole.texelPx <= T.holeTexelPx, `${sharp.hole.texelPx.toFixed(2)}px (배율 ${sharp.hole.zoom.toFixed(2)}, 화면 너비 ${sharp.hole.screenW}px / 그림 불투명 너비 ${sharp.hole.opaqueW}px, 그림 ${sharp.hole.texW}px)`);
  add(`2단계 3m 앞 벽: 텍셀 경계와 그 사이의 밝기 기울기 비 ${T.wallRatio} 배 안`, sharp.wall.ratio <= T.wallRatio, `${sharp.wall.ratio.toFixed(2)}배 (텍셀 하나 ${sharp.wall.period.toFixed(1)}px)`);
  add("콘솔 오류 없음", rec.errors.length === 0, rec.errors.length);
  return checks;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("scope");
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-scope-"));
  await build(CLIENT_DIR, dist);
  const stat = await serveStatic(dist, 5303);
  const server = await startServer(5305, CLIENT_DIR);
  const browser = await launchLive();
  let rec, sharp;
  try {
    rec = await liveRun(out, browser, stat.url);
    sharp = await sharpRun(out, browser, server.url);
    await sheet(browser, rec.shots.map((s) => s.file), rec.shots.map((s) => s.label), join(out, `${LABEL}-확대.png`), 4, 320);
  } finally {
    await browser.close();
    stat.stop();
    server.stop();
  }
  console.log(table(["어떻게", "무기", "무기 칸 안내"], rec.select.map((s) => [s.how, s.weapon, s.hint ?? "없음"])));
  console.log(table(["때", "배율", "세로 시야각", "조준경 그림"], [...rec.zoom.map((z) => [`오른쪽 클릭 ${z.click}번`, z]), ...rec.fire.map((f) => [f.when, f])].map(([l, z]) => [l, z.scale.toFixed(2), `${((2 * Math.atan(Math.tan((CONFIG.VIEW.fov / 2) * DEG) / z.scale)) / DEG).toFixed(1)}°`, z.scopeArt ? "있음" : "없음"])));
  const checks = judge(rec, sharp);
  console.log(`저격총 확대 (${CLIENT_DIR})`);
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  writeFileSync(join(out, `${LABEL}-기록.json`), JSON.stringify({ rec: { ...rec, sway: rec.sway }, sharp, checks }, null, 1));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 사진과 기록: ${out}`);
  void ROOT;
  process.exit(failed ? 1 : 0);
}
