// 반동 검사 (편 마무리에서 돈다). 목표 숫자는 docs/기획서.md '2-1 더함. 반동이 무겁다' 의 두 표를 읽는다 (crosshairtargets.mjs).
//
// 배포 빌드 (--part live, 기본): `vite build` 로 만든 배포 빌드를 실제 크롬(화면 없음, 그래픽 카드)과 실제 시계로 띄우고, 시작 자리에서
//   북쪽 모래 벽을 보고 사람처럼 쏜다. 소총은 마우스를 누른 채 길게(그냥, 그리고 패턴만큼 마우스를 아래로 당기며), 권총과 저격총은
//   한 번 누른다. 크롬이 그린 장을 모두 받아, 쏘기 전 장의 벽 무늬 한 조각(조준선과 총을 피한 왼쪽 위)이 장마다 몇 px 움직였는지
//   맞대어 찾고 세로 시야각으로 각도로 바꾼다. 그것이 화면에서 본 시점의 오름이다. 배포 빌드에는 게임 속을 읽는 통로가 없으므로
//   화면 픽셀과 HUD 의 탄 숫자만 본다.
// 개발 빌드 (--part dev): 한 발마다 화면 튐을 켜고 끈 두 판의 카메라 각도 차이로 튐의 크기와 길이를 재고, 두 판의 탄과 조준이 같은지
//   본다. 그리고 곁에 수류탄을 터뜨려 맞은 뒤 시점 튐과 걸음 빠르기를 잰다.
//
//   cd harness && npm run recoil                        # 둘 다. harness-output/recoil-<시각>/
//   cd harness && npm run recoil -- --part live --client <다른 폴더>/client --label 고치기전

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import * as CONFIG from "../client/src/config.js";
import { readRecoil } from "./crosshairtargets.mjs";
import { build, serveStatic, sheet } from "./playlive.mjs";
import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, registerFrames, startServer, table, VIEWPORT } from "./lib.mjs";
import { place, SPOTS, yard, ypt } from "./spots.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const PART = opt("--part", "all");
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 무기 수치표는 --client 로 고른 판의 것 (사람은 그 판의 반동 패턴을 익혀 당긴다)
const { WEAPONS } = await import(pathToFileURL(join(CLIENT_DIR, "src", "weapons.js")).href);

const W = VIEWPORT.width;
const H = VIEWPORT.height;
const CX = W / 2;
const CY = H / 2;
const P = H / 2 / Math.tan((CONFIG.VIEW.fov * Math.PI) / 360); // 세로 시야각으로 1 라디안의 탄젠트가 몇 px 인지
const DEG = 180 / Math.PI;

// ------------------------------------------------------------ 벽이 움직인 양

// 장에서 오려 볼 곳 (회색). 쏘기 전 장의 조각(왼쪽 위, 조준선과 총과 탄 자국을 피함)이 시점이 오르면 아래로 내려간다.
const CROP = { x: 300, y: 120, w: 320, h: 500 };
const PATCH = { x: 40, y: 60, w: 200, h: 80 }; // CROP 안에서. 화면으로는 x 340~540, y 180~260
const SEARCH = { dy: [-60, 330], dx: [-40, 40] }; // 아래로 당겨 시점이 내려가면 조각이 위로 간다

function grayFrames(frameDir) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-framerate", "60", "-i", join(frameDir, "%05d.jpg"), "-vf", `crop=${CROP.w}:${CROP.h}:${CROP.x}:${CROP.y},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  const n = r.stdout.length / (CROP.w * CROP.h);
  return Array.from({ length: n }, (_, i) => r.stdout.subarray(i * CROP.w * CROP.h, (i + 1) * CROP.w * CROP.h));
}

// 기준 장의 조각이 이 장에서 어디 있는지 (px, 아래와 오른쪽이 +). 듬성듬성 맞대어 찾고 그 둘레를 촘촘히.
function findShift(ref, img, guess = [0, 0]) {
  const sad = (dx, dy, step) => {
    let s = 0;
    for (let y = 0; y < PATCH.h; y += step) {
      const ry = (PATCH.y + y) * CROP.w + PATCH.x;
      const iy = (PATCH.y + y + dy) * CROP.w + PATCH.x + dx;
      for (let x = 0; x < PATCH.w; x += step) s += Math.abs(ref[ry + x] - img[iy + x]);
    }
    return s;
  };
  const ok = (dx, dy) => PATCH.y + dy >= 0 && PATCH.y + dy + PATCH.h <= CROP.h && PATCH.x + dx >= 0 && PATCH.x + dx + PATCH.w <= CROP.w;
  let best = [Infinity, 0, 0];
  for (let dy = SEARCH.dy[0]; dy <= SEARCH.dy[1]; dy += 2)
    for (let dx = SEARCH.dx[0]; dx <= SEARCH.dx[1]; dx += 4) {
      if (!ok(dx, dy)) continue;
      const v = sad(dx, dy, 3);
      if (v < best[0]) best = [v, dx, dy];
    }
  let fine = [Infinity, 0, 0];
  for (let dy = best[2] - 3; dy <= best[2] + 3; dy++)
    for (let dx = best[1] - 5; dx <= best[1] + 5; dx++) {
      if (!ok(dx, dy)) continue;
      const v = sad(dx, dy, 1);
      if (v < fine[0]) fine = [v, dx, dy];
    }
  // 세로는 포물선으로 소수점까지
  const [, bx, by] = fine;
  const a = ok(bx, by - 1) ? sad(bx, by - 1, 1) : fine[0];
  const c = ok(bx, by + 1) ? sad(bx, by + 1, 1) : fine[0];
  const den = a - 2 * fine[0] + c;
  const sub = den > 0 ? (0.5 * (a - c)) / den : 0;
  void guess;
  return { dx: bx, dy: by + sub, err: fine[0] / (PATCH.w * PATCH.h) };
}

// 조각의 화면 세로 자리가 dy 만큼 내려갔을 때 시점이 오른 각도 (도)
const riseDeg = (dy) => {
  const y0 = CROP.y + PATCH.y + PATCH.h / 2;
  return (Math.atan((CY - y0) / P) - Math.atan((CY - y0 - dy) / P)) * DEG;
};

// ------------------------------------------------------------ 배포 빌드를 사람처럼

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
  await sleep(500);
  return { page, errors };
}

async function record(page, dir, fn) {
  mkdirSync(join(dir, "장"), { recursive: true });
  registerFrames(join(dir, "장"), join(dir, "화면.webm")); // 영상을 만든 뒤 끝날 때 지운다
  const cdp = await page.context().newCDPSession(page);
  const times = [];
  cdp.on("Page.screencastFrame", async (f) => {
    times.push(f.metadata.timestamp);
    writeFileSync(join(dir, "장", String(times.length).padStart(5, "0") + ".jpg"), Buffer.from(f.data, "base64"));
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  await sleep(400);
  const out = await fn();
  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await cdp.detach();
  const g = grayFrames(join(dir, "장"));
  const ref = g[0];
  const frames = g.map((img, i) => {
    const s = findShift(ref, img);
    return { i: i + 1, t: times[i], dy: s.dy, dx: s.dx, err: s.err, rise: riseDeg(s.dy) };
  });
  spawnSync("ffmpeg", ["-v", "error", "-y", "-framerate", "60", "-i", join(dir, "장", "%05d.jpg"), "-c:v", "libvpx-vp9", "-b:v", "2M", "-deadline", "realtime", join(dir, "화면.webm")]);
  return { ...out, frames, times };
}

const hudAmmo = (page) => page.evaluate(() => Number(document.querySelector("#ammo").textContent));
const press = (page, code) => page.keyboard.press(code, { delay: 90 });

// 누른 채 n 발: HUD 의 탄 숫자가 줄 때마다 그 때를 적는다. onShot(k) 는 k 발째가 나간 뒤 (마우스 당기기)
async function holdShots(page, n, onShot) {
  const shots = [];
  let ammo = await hudAmmo(page);
  await page.mouse.down();
  while (shots.length < n) {
    const a = await hudAmmo(page);
    if (a < ammo) {
      for (let k = 0; k < ammo - a; k++) shots.push(Date.now() / 1000);
      ammo = a;
      if (onShot) await onShot(shots.length);
    }
    await sleep(3);
  }
  await page.mouse.up();
  return { shots, release: Date.now() / 1000 };
}

async function clickOnce(page) {
  const a0 = await hudAmmo(page);
  const t = Date.now() / 1000;
  await page.mouse.down();
  await sleep(40);
  await page.mouse.up();
  const rel = Date.now() / 1000;
  await sleep(60);
  return { shots: (await hudAmmo(page)) < a0 ? [t] : [], release: rel };
}

async function live(out) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-recoil-"));
  await build(CLIENT_DIR, dist);
  const stat = await serveStatic(dist, 5298);
  const browser = await launchLive();
  const runs = {};
  try {
    // 소총: 그냥 길게 (20발), 그리고 패턴만큼 마우스를 아래로 당기며 (20발). 판마다 새 페이지 (시작 자리, 북쪽 모래 벽)
    for (const pull of [false, true]) {
      const { page, errors } = await openGame(browser, stat.url);
      await sleep(400);
      const r = await record(page, join(out, `${LABEL}-소총-${pull ? "당김" : "그냥"}`), async () => {
        const pattern = WEAPONS.rifle.recoil.pattern;
        let y = CY;
        const onShot = pull
          ? async (k) => {
              // 사람이 패턴을 익혔다고 치고, k 발째의 위쪽 반동만큼 마우스를 네 걸음에 나눠 아래로 끈다
              const up = pattern[Math.min(k - 1, pattern.length - 1)][1];
              const px = up / CONFIG.VIEW.mouseSensitivity;
              for (let s = 0; s < 4; s++) {
                y += px / 4;
                await page.mouse.move(CX, y);
              }
            }
          : null;
        if (pull) await page.mouse.move(CX, CY);
        const h = await holdShots(page, 20, onShot);
        await sleep(2600);
        return h;
      });
      runs[pull ? "pulled" : "loose"] = { ...r, errors };
      await page.close();
    }
    // 권총, 저격총: 한 번 누른다
    for (const id of ["pistol", "sniper"]) {
      const { page, errors } = await openGame(browser, stat.url);
      if (id === "pistol") await press(page, "Digit2");
      else await press(page, "Digit1");
      await sleep((WEAPONS[id].drawTicks / CONFIG.TICK_RATE) * 1000 + 500);
      const r = await record(page, join(out, `${LABEL}-${WEAPONS[id].name}`), async () => {
        const c = await clickOnce(page);
        await sleep(1500);
        return c;
      });
      runs[id] = { ...r, errors };
      await page.close();
    }
  } finally {
    await browser.close();
    stat.stop();
  }
  return runs;
}

// 표와 견준다
function judgeLive(runs, T) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const tol = (deg) => 0.25 + 0.15 * deg;
  const at = (r, t) => r.frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  // 그때의 오름: 둘레 ±25ms(장 서넛)의 가운데값. 한 장만 보면 조각 맞추기의 흔들림이 그대로 값이 된다
  // (2026-11-01: 저격총 첫 발이 판마다 2.21~2.69° 로 흔들려 상한에 걸쳤다. 같은 판 안에서도 이웃 장이 ±0.3° 다)
  const riseAt = (r, t, win = 0.025) => {
    const near = r.frames.filter((f) => Math.abs(f.t - t) <= win).map((f) => f.rise).sort((a, b) => a - b);
    return near.length ? near[Math.floor(near.length / 2)] : at(r, t).rise;
  };
  const within = (r, t0, t1) => r.frames.filter((f) => f.t >= t0 && f.t <= t1);
  const L = runs.loose;
  const rifle = T.weapons.rifle;
  add("소총 그냥: 20발이 나갔다", L.shots.length >= 20, L.shots.length);
  add("벽 무늬를 끝까지 맞대어 찾았다 (밝기 차이 평균 12 아래)", L.frames.every((f) => f.err < 12), Math.max(...L.frames.map((f) => f.err)).toFixed(1));
  // k 발 뒤 오름: k+1 발 직전 장 (누른 채라 돌아오기 전이고, 나눠 그린 반동과 화면 튐은 끝났다). HUD 로 안 때는 실제보다 조금 늦어 0.035초 앞
  const riseAfter = (k) => at(L, L.shots[k] - 0.035).rise;
  const rows = [];
  for (const [k, want] of [[1, rifle.first], [3, rifle.three], [10, rifle.ten]]) {
    const got = riseAfter(k);
    rows.push([`${k}발 뒤`, `${want}°`, `${got.toFixed(2)}°`, `${(got - want >= 0 ? "+" : "") + (got - want).toFixed(2)}°`, `${((got / want) * 100).toFixed(0)}%`]);
    add(`소총 ${k}발 뒤 오름 ${want}° (±${tol(want).toFixed(2)}°)`, Math.abs(got - want) <= tol(want), `${got.toFixed(2)}°`);
  }
  // 손 떼면 돌아오는 빠르기: 뗀 뒤 0.3~0.8초 사이 기울기
  const back = within(L, L.release + 0.3, L.release + 0.8);
  const slope = -(back.at(-1).rise - back[0].rise) / (back.at(-1).t - back[0].t);
  rows.push(["손 떼면 돌아오는 빠르기", `초당 ${rifle.recover}°`, `초당 ${slope.toFixed(2)}°`, "", `${((slope / rifle.recover) * 100).toFixed(0)}%`]);
  add(`소총 손 떼면 초당 ${rifle.recover}° 로 돌아온다 (±20%)`, Math.abs(slope - rifle.recover) <= rifle.recover * 0.2, `초당 ${slope.toFixed(2)}°`);
  // 당겨 누르면: 첫 발부터 20발째까지 시점이 제자리 (±1.2°)
  const Pl = runs.pulled;
  const span = within(Pl, Pl.shots[0], Pl.shots.at(-1) + 0.05).map((f) => f.rise);
  const worst = Math.max(...span.map(Math.abs));
  add("소총 패턴만큼 아래로 당겨 누르면 20발 내내 시점이 제자리 (±1.2°)", Pl.shots.length >= 20 && worst <= 1.2, `가장 먼 ${worst.toFixed(2)}° (그냥 쏘면 20발 뒤 ${at(L, L.shots[19] + 0.09).rise.toFixed(2)}°)`);
  // 권총, 저격총 한 발: 나눠 그린 반동이 끝난 때(0.1초) 오름 + 그때까지 돌아온 양(손을 뗀 다음 틱부터 표의 빠르기)
  for (const id of ["pistol", "sniper"]) {
    const r = runs[id];
    const want = T.weapons[id].first;
    if (!r.shots.length) {
      add(`${WEAPONS[id].name} 한 발이 나갔다`, false, 0);
      continue;
    }
    const t0 = r.shots[0];
    const shown = riseAt(r, t0 + 0.1);
    const got = shown + T.weapons[id].recover * Math.max(0, t0 + 0.1 - (r.release + 1 / 60));
    rows.push([`${WEAPONS[id].name} 첫 발`, `${want}°`, `${got.toFixed(2)}° (화면 ${shown.toFixed(2)}°)`, `${(got - want >= 0 ? "+" : "") + (got - want).toFixed(2)}°`, `${((got / want) * 100).toFixed(0)}%`]);
    add(`${WEAPONS[id].name} 첫 발 오름 ${want}° (±${tol(want).toFixed(2)}°)`, Math.abs(got - want) <= tol(want), `${got.toFixed(2)}° (0.1초에 화면 ${shown.toFixed(2)}° + 그때까지 돌아온 양)`);
  }
  for (const [k, r] of Object.entries(runs)) add(`${k}: 콘솔 오류 없음`, r.errors.length === 0, r.errors.length);
  console.log(table(["소총 오름", "표", "화면에서 잰 값", "차이", "표에 견준 몫"], rows));
  return checks;
}

// 고친 전후를 볼 그림: 소총 그냥 쏘기의 1, 3, 10, 20발 뒤와 손 떼고 2.5초, 당겨 누르기의 20발 뒤
async function liveSheet(browser, runs, out) {
  const files = [];
  const labels = [];
  const pick = (r, dir, t, label) => {
    const f = r.frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
    files.push(join(dir, "장", String(f.i).padStart(5, "0") + ".jpg"));
    labels.push(`${label} (오름 ${f.rise.toFixed(1)}°)`);
  };
  const L = runs.loose;
  const dl = join(out, `${LABEL}-소총-그냥`);
  pick(L, dl, L.shots[0] - 0.2, `${LABEL} 쏘기 전`);
  for (const k of [1, 3, 10, 20]) pick(L, dl, (L.shots[k] ?? L.shots.at(-1) + 0.09) - 0.035, `${LABEL} ${k}발 뒤`);
  pick(L, dl, L.release + 2.5, `${LABEL} 손 떼고 2.5초`);
  const Pl = runs.pulled;
  pick(Pl, join(out, `${LABEL}-소총-당김`), Pl.release + 0.05, `${LABEL} 당겨 누르며 20발`);
  await sheet(browser, files, labels, join(out, `${LABEL}-소총.png`), 7, 300);
}

// ------------------------------------------------------------ 개발 빌드: 화면 튐과 맞았을 때

async function dev(out, browser, url, T) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
  await page.evaluate(() => {
    const h = window.__harness;
    h.pause();
    h.setShooting(false);
    h.resetTargets();
  });
  const hasPunch = await page.evaluate(() => typeof window.__harness.setViewPunch === "function");
  add("하네스에 화면 튐 켜고 끄기가 있다 (setViewPunch)", hasPunch, hasPunch);
  // 화면 튐: 한 발 쏘고 반 틱마다 카메라 위아래 각도를 읽는다. 켠 판 - 끈 판 = 튐. 탄과 조준은 두 판이 같아야 한다
  const shotOnce = (slot, punch) =>
    page.evaluate(
      ({ slot, punch, place }) => {
        const h = window.__harness;
        h.releaseAll();
        h.resetWeapon();
        h.placePlayer(place); // 동쪽 큰길 (첫 블록 2, 1.5. harness/spots.mjs 의 run)
        if (slot) h.selectSlot(slot);
        h.step(100);
        if (h.setViewPunch) h.setViewPunch(punch);
        h.shoot();
        const evs = h.step(1);
        const shot = evs.find((e) => e.type === "shot");
        // 쏜 뒤 t = 0.5, 1, 1.5, ... 8 틱의 카메라 위아래 각도 (curve[i] 는 t = (i + 1) / 2)
        const curve = [];
        for (let i = 0; i < 16; i++) {
          if (i > 0 && i % 2 === 0) h.step(1);
          curve.push(h.probe(i % 2 === 0 ? 0.5 : 1).view.pitch);
        }
        const aimAfter = h.probe(1).aim;
        if (h.setViewPunch) h.setViewPunch(true);
        return { shot: shot && { aim: shot.aim }, curve, aimAfter };
      },
      { slot, punch, place: place(SPOTS.run) },
    );
  const rows = [];
  for (const [id, slot] of [["rifle", 0], ["pistol", 2], ["sniper", 1]]) {
    const on = await shotOnce(slot, true);
    const off = await shotOnce(slot, false);
    const diff = on.curve.map((v, i) => v - off.curve[i]);
    const peak = Math.max(...diff);
    const tOf = (i) => (i + 1) / 2;
    const peakAt = tOf(diff.indexOf(peak));
    const goneAt = diff.findIndex((v, i) => i > diff.indexOf(peak) && Math.abs(v) < 0.02);
    const gone = goneAt < 0 ? -1 : tOf(goneAt);
    const want = T.weapons[id].punch;
    rows.push([WEAPONS[id].name, `${want}°`, `${peak.toFixed(2)}°`, `${peakAt}틱`, gone < 0 ? "안 돌아옴" : `${gone}틱`]);
    add(`${WEAPONS[id].name} 한 발마다 화면 튐 ${want}° (±0.1°)`, Math.abs(peak - want) <= 0.1, `${peak.toFixed(2)}° (${peakAt}틱째)`);
    add(`${WEAPONS[id].name} 화면 튐이 0.05초(3틱) 안에 돌아온다`, gone > 0 && gone <= 3, gone < 0 ? "안 돌아옴" : `${gone}틱`);
    // 탄 방향은 퍼짐의 씨앗이 이어져 두 판이 다르다. 조준(탄이 나가는 가운데 방향)과 그다음 발의 조준을 견준다
    add(`${WEAPONS[id].name} 화면 튐을 켜도 끈 판과 조준이 같다 (튐은 탄에 영향이 없다)`, on.shot && off.shot && JSON.stringify(on.shot.aim) === JSON.stringify(off.shot.aim) && JSON.stringify(on.aimAfter) === JSON.stringify(off.aimAfter), on.shot ? `조준 ${on.shot.aim.pitch.toFixed(3)}° / ${off.shot?.aim.pitch.toFixed(3)}°, 8틱 뒤 ${on.aimAfter.pitch.toFixed(3)}° / ${off.aimAfter.pitch.toFixed(3)}°` : "안 나감");
  }
  console.log(table(["무기", "표", "잰 튐", "가장 큰 때", "돌아온 때"], rows));

  // 맞았을 때: 플레이어 곁(4.5m)에 폭발 수류탄을 터뜨린다. 시점 튐 = min(많아야, 피해/10 × 0.6°), 0.4초 동안 걷는 빠르기 0.65배
  const hurt = await page.evaluate(({ place, blast }) => {
    const h = window.__harness;
    h.releaseAll();
    h.resetWeapon();
    h.resetHealth();
    h.placePlayer(place); // 가운데 마당 (첫 블록 3, 2)
    h.step(30);
    const before = h.probe(1).aim;
    h.detonate("frag", blast); // 동쪽 4m, 사이에 아무것도 없다
    const evs = h.step(1);
    const hit = evs.find((e) => e.type === "playerHit");
    const after = h.probe(1).aim;
    // 동쪽으로 걷기(오른쪽, 앞에는 상자가 있다): 맞은 뒤 틱마다 간 거리
    const steps = [];
    let p = h.state().player;
    for (let i = 0; i < 50; i++) {
      h.hold("right", 1);
      h.step(1);
      const q = h.state().player;
      steps.push(Math.hypot(q.x - p.x, q.y - p.y));
      p = q;
    }
    return { hit, before, after, steps };
  }, { place: yard(3, 2, { yaw: 0, pitch: 0 }), blast: ypt(7, 2, 0.1) });
  const H_ = T.hurt;
  if (!hurt.hit) add("맞았을 때: 수류탄에 맞았다", false, "playerHit 없음");
  else {
    const want = Math.min(H_.max, (hurt.hit.damage / 10) * H_.per10);
    // 맞은 그 틱 끝에 반동이 한 틱만큼 돌아온다 (소총 recoverPerTick). 위아래와 좌우를 합친 크기에서 줄므로 크기로 견준다
    const back = WEAPONS.rifle.recoil.recoverPerTick * DEG;
    const dp = hurt.after.pitch - hurt.before.pitch;
    const dy = hurt.after.yaw - hurt.before.yaw;
    const len = Math.hypot(dp, dy) + back;
    const wantLen = want * Math.hypot(1, H_.yawShare);
    add(`맞았을 때 시점 튐: 피해 ${hurt.hit.damage.toFixed(1)} → 위로 ${want.toFixed(2)}°, 좌우 그 반 (크기 ±0.05°)`, dp > 0 && Math.abs(len - wantLen) <= 0.05 && Math.abs(Math.abs(dy) / dp - H_.yawShare) <= 0.05, `위 ${dp.toFixed(2)}°, 좌우 ${dy.toFixed(2)}° (한 틱 돌아온 ${back.toFixed(3)}° 를 더한 크기 ${len.toFixed(2)}°)`);
    const n = Math.round(H_.seconds * CONFIG.TICK_RATE);
    // 든 소총의 무게(기획서 '2-1 더함. 무기 무게와 칼 찌르기', 무게가 없던 판은 1)까지 곱한 빠르기가 기준이다
    const run = (CONFIG.MOVE.runSpeed * (WEAPONS.rifle.moveSpeedMultiplier ?? 1)) / CONFIG.TICK_RATE;
    // 걷기 시작 가속을 빼려고 맞은 뒤 8틱부터 n 틱 전까지, 그리고 n+8 틱부터의 빠르기
    const slow = hurt.steps.slice(8, n - 1);
    const fast = hurt.steps.slice(n + 8, n + 20);
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    add(`맞은 뒤 ${H_.seconds}초 동안 걷는 빠르기 ${H_.scale}배`, Math.abs(mean(slow) / run - H_.scale) <= 0.05, `${(mean(slow) / run).toFixed(2)}배`);
    add(`${H_.seconds}초가 지나면 원래 빠르기`, Math.abs(mean(fast) / run - 1) <= 0.05, `${(mean(fast) / run).toFixed(2)}배`);
  }
  add("개발 빌드: 콘솔 오류 없음", errors.length === 0, errors.length);
  writeFileSync(join(out, "개발빌드.json"), JSON.stringify({ rows, hurt }, null, 1));
  await page.close();
  return checks;
}

// ------------------------------------------------------------ 돌리기

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("recoil");
  const T = readRecoil();
  const checks = [];
  if (PART === "all" || PART === "live") {
    const runs = await live(out);
    checks.push(...judgeLive(runs, T));
    const browser = await launchLive();
    await liveSheet(browser, runs, out);
    await browser.close();
    writeFileSync(join(out, `${LABEL}-배포빌드.json`), JSON.stringify(Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, { shots: r.shots, release: r.release, frames: r.frames.map((f) => [f.i, +(f.t - r.frames[0].t).toFixed(3), +f.rise.toFixed(3), f.dx, +f.err.toFixed(1)]) }]))));
  }
  if (PART === "all" || PART === "dev") {
    const server = await startServer(5299);
    const browser = await launchLive();
    try {
      checks.push(...(await dev(out, browser, server.url, T)));
    } finally {
      await browser.close();
      server.stop();
    }
  }
  console.log(`반동 (${CLIENT_DIR}, 1° = ${(P * Math.tan(Math.PI / 180)).toFixed(2)}px)`);
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  writeFileSync(join(out, "결과.json"), JSON.stringify(checks, null, 1));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 사진과 기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
