// 배포 빌드를 사람처럼 써 보고 영상으로 확인한다 (편 마무리에서 돈다, CLAUDE.md 7번, 8번).
// 화면에 보이는 것을 고쳤으면 하네스 통로로 게임 속 숫자를 읽는 것만으로는 고친 것이 아니다. 사람이 하는 그대로:
//  - `vite build` 로 만든 배포 빌드(하네스 통로가 없다)를 정적 서버로 띄워, 실제 크롬(그래픽 카드로 그린다)과 실제 시계로 돌린다.
//    기본은 화면 없는 크롬이고 마우스와 키는 크롬 안으로 넣는다. 화면 없는 크롬은 마우스 잠금을 거절하므로 하네스가 Pointer Lock
//    API 자리를 대신한다 (lib.mjs 의 pointerLockStandIn, 못 재는 것은 docs/하네스.md 20장). --headed 면 화면 있는 창으로 띄운다.
//  - 화면을 클릭해 마우스를 잠그고, 마우스를 누른 채 연사하고, R 로 장전하고, 숫자키와 휠로 무기를 바꾸고, 칼을 휘두르고 오른쪽 버튼으로 찌르고,
//    수류탄을 던진다. 마우스도 조금씩 움직인다.
//  - 그동안 크롬이 그린 화면을 한 장도 빼지 않고 받아(DevTools 의 화면 전송) 영상(화면.webm)으로 묶는다.
//  - 숫자: 화면 픽셀만으로 장마다 '튐 지수' 를 잰다. 배포 빌드에는 게임 속을 읽는 통로가 없으므로 사람 눈과 같은 것만 본다.
//      d(a, b) = 두 장의 밝기 차이 평균 (0~255, 가로 160 세로 90 으로 줄여서)
//      튐 지수(i) = k = 1, 2, 3 장 가운데 가장 큰 min(d(i, i-k), d(i, i+k)) - d(i-k, i+k)
//    한 장이 앞뒤 장과 모두 크게 다른데 앞뒤 장끼리는 비슷하면(잠깐 나타났다 사라짐) 크고, 이어지는 움직임은 0 근처다.
//    상한(POP_MAX)은 docs/하네스.md 20장. 총구 불꽃(2틱)도 잠깐 나타나지만 화면에서 작아 상한보다 훨씬 작다.
//  - 사진: 구간마다 장면을 늘어놓은 그림(구간_*.png)과 가장 튄 장들의 앞뒤(가장_튄_장.png). 사람(또는 Claude)이 직접 열어 본다.
//  숫자와 영상이 둘 다 맞아야 통과다. 숫자는 이 스크립트가, 영상은 사람이 본다.
//
//   cd harness && npm run playlive                                   # 이 작업 폴더의 client 를 빌드해 화면 없는 크롬의 주기로
//   cd harness && npm run playlive -- --headed                       # 화면 있는 창, 진짜 커서 (따로 부르는 선택)
//   cd harness && npm run playlive -- --modes display,60,jitter       # 화면 주기 (livefire.mjs 와 같다)
//   cd harness && npm run playlive -- --client ../../ep2/client --label 고치기전   # 다른 폴더의 client 를 빌드해서
// 결과: harness-output/playlive-<시각>/<label>-<주기>/ 에 화면.webm, 장/, 기록.json, 구간_*.png, 가장_튄_장.png

import { spawn, spawnSync } from "node:child_process";
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";

import { frameSchedule } from "./livefire.mjs";
import { CLIENT, exitWith, ffmpegSync, HEADED, launchLive, liveGpu, makeOutDir, pointerLockStandIn, registerFrames, table, VIEWPORT } from "./lib.mjs";

export const POP_MAX = 6; // 튐 지수 상한 (docs/하네스.md 20장)
// 구간마다 화면이 이만큼(밝기 차이 평균, 0~255) 넘게 바뀌어야 한다. 넘지 못하면 화면이 멈춘 것.
// 2026-11-01 볕골로 바꾸며 3 에서 2 로 내렸다: 하늘과 민무늬 모래빛 담을 보고 선 채 칼을 찌르는 구간이 2.55 다
// (칼은 또렷이 움직이지만 화면의 절반이 하늘이라 평균이 작다. 사진 harness-output/playlive-*/구간_08.png).
// 같은 판의 다른 열 구간은 4.7~134 이고 정말 멈춘 화면은 0 이므로, 2 로도 멈춤은 잡는다
export const ALIVE_MIN = 2;
const SMALL = [160, 90];

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const MODES = opt("--modes", "display").split(",");

// ------------------------------------------------------------ 배포 빌드와 정적 서버

// env: 빌드에만 넣는 환경 변수 (하네스의 일부러 틀린 빌드, pauselive.mjs 의 VITE_HARNESS_NO_SMOOTH)
// 하네스 빌드 (기획서 5-7): 늘 VITE_HARNESS=1 을 넣는다. 배포 빌드와 같은 코드에 연습 과녁, 페이지 안의 혼자 하는 판, 봇 없는 자유 방만 더해
// 2단계부터의 검사가 그대로 잰다. deploy: true 면 넣지 않는다 (server/deploy/deploy.mjs 와 같은 빌드, harness/humanplay.mjs)
export function build(clientDir, outDir, env = {}, { deploy = false } = {}) {
  const vite = join(clientDir, "node_modules", "vite", "bin", "vite.js");
  const all = deploy ? { ...env } : { VITE_HARNESS: "1", ...env };
  return new Promise((ok, fail) => {
    const p = spawn(process.execPath, [vite, "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], { cwd: clientDir, env: { ...process.env, VITE_HARNESS: "", ...all } });
    let log = "";
    p.stdout.on("data", (d) => (log += d));
    p.stderr.on("data", (d) => (log += d));
    p.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`빌드 실패:\n${log}`))));
  });
}
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".glb": "model/gltf-binary", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json", ".svg": "image/svg+xml", ".m4a": "audio/mp4" };
export function serveStatic(dir, port) {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(dir, path);
    try {
      if (statSync(file).isDirectory()) file = join(file, "index.html");
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-length": statSync(file).size, "cache-control": "no-store" });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${port}/`, stop: () => server.close() })));
}

// ------------------------------------------------------------ 사람처럼 하기

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function play(page, mark, expect) {
  const m = page.mouse;
  // 키는 사람처럼 잠깐 누르고 뗀다. 누르고 떼는 사이가 0 이면 한 틱보다 짧아 게임이 R 을 놓친다
  // (2026-10-11 장전 두 번이 다 빠졌는데 화면 변화와 튐 지수는 통과했다. 그래서 아래 expect 로 화면의 탄 숫자도 본다)
  const k = { press: (code) => page.keyboard.press(code, { delay: 90 }) };
  // 화면에 보이는 무기 이름과 탄 숫자 (사람이 읽는 것을 읽는다)
  const hud = () => page.evaluate(() => ({ weapon: document.querySelector("#weapon").textContent, ammo: document.querySelector("#ammo").textContent, mag: document.querySelector("#mag").textContent.replace("/", "").trim() }));
  const full = (h) => h.mag !== "" && h.ammo === h.mag;
  const center = [VIEWPORT.width / 2, VIEWPORT.height / 2];
  // 연사하는 동안 반동을 누르듯 마우스를 조금씩 아래로 끈다
  const holdFire = async (ms) => {
    await m.down();
    const t0 = Date.now();
    let y = center[1];
    while (Date.now() - t0 < ms) {
      y += 2;
      await m.move(center[0] + Math.sin(y / 9) * 3, y);
      await sleep(40);
    }
    await m.up();
    // 사람처럼 천천히 가운데로 되돌린다 (한 번에 옮기면 화면이 한 장 만에 크게 돌아간다)
    await m.move(...center, { steps: 12 });
  };
  const click = async () => {
    await m.down();
    await sleep(60);
    await m.up();
  };
  // 처음 꺼내기는 마우스를 잠그는 동안 끝나 버려 찍히지 않는다 (2026-10-11 이 구간이 서 있는 화면뿐이었다). 권총을 거쳐 다시 꺼낸다
  mark("소총 꺼내기 (2 에서 1 로)");
  await k.press("Digit2");
  await sleep(700);
  await k.press("Digit1");
  await sleep(1500);
  const rifle = await hud();
  expect("소총을 꺼냄 (탄창이 가득)", full(rifle), rifle);
  mark("소총 연사 (한 탄창 다 쏘고 빈 방아쇠)");
  await holdFire(3800);
  await sleep(300);
  let h = await hud();
  expect("연사로 탄창을 비움", h.ammo === "0", h);
  mark("소총 빈 탄창 장전 (R)");
  await k.press("KeyR");
  await sleep(2700);
  h = await hud();
  expect("빈 탄창 장전이 끝남", full(h), h);
  mark("소총 짧게 끊어 쏘기와 장전");
  for (let n = 0; n < 3; n++) {
    await holdFire(350);
    await sleep(250);
  }
  h = await hud();
  expect("끊어 쏘기로 탄이 줆", !full(h), h);
  await k.press("KeyR");
  await sleep(2600);
  h = await hud();
  expect("장전이 끝남", full(h), h);
  mark("권총으로 바꿔 여러 번 당기기와 장전 (2)");
  await k.press("Digit2");
  await sleep(700);
  for (let n = 0; n < 8; n++) {
    await click();
    await sleep(170);
  }
  h = await hud();
  expect("권총으로 바꿔 쏨", h.weapon !== rifle.weapon && !full(h), h);
  await k.press("KeyR");
  await sleep(2000);
  h = await hud();
  expect("권총 장전이 끝남", full(h), h);
  mark("저격총 두 발과 장전 (1 두 번)");
  await k.press("Digit1");
  await sleep(400);
  await k.press("Digit1");
  await sleep(1400);
  for (let n = 0; n < 2; n++) {
    await click();
    await sleep(1600);
  }
  h = await hud();
  expect("저격총으로 바꿔 두 발", h.weapon !== rifle.weapon && Number(h.mag) - Number(h.ammo) === 2, h);
  await k.press("KeyR");
  await sleep(3300);
  h = await hud();
  expect("저격총 장전이 끝남", full(h), h);
  mark("칼 휘두르기 (3, 누른 채)");
  await k.press("Digit3");
  await sleep(700);
  h = await hud();
  expect("칼로 바꿈 (탄 없음)", h.ammo === "-", h);
  await holdFire(1800);
  await sleep(400);
  mark("칼 찌르기 둘 (오른쪽 버튼)");
  for (let n = 0; n < 2; n++) {
    await m.down({ button: "right" });
    await sleep(60);
    await m.up({ button: "right" });
    await sleep(1150);
  }
  mark("수류탄 던지기 둘 (4)");
  await k.press("Digit4");
  await sleep(1000);
  for (let n = 0; n < 2; n++) {
    await click();
    await sleep(1500);
  }
  mark("휠로 무기 바꾸기");
  for (let n = 0; n < 3; n++) {
    await m.wheel(0, 120);
    await sleep(900);
  }
  mark("소총으로 돌아와 연사 (1)");
  await k.press("Digit1");
  await sleep(700);
  // 1번 칸은 마지막에 든 총(저격총)을 꺼낸다. 사람처럼 소총이 나올 때까지 1 을 한 번 더 누른다
  if ((await hud()).weapon !== rifle.weapon) await k.press("Digit1");
  await sleep(1300);
  h = await hud();
  expect("소총으로 돌아옴", h.weapon === rifle.weapon && full(h), h);
  await holdFire(1500);
  await sleep(500);
  h = await hud();
  expect("돌아와 연사로 탄이 줆", h.weapon === rifle.weapon && !full(h), h);
  mark("끝");
}

// 판 바깥에서 끼어든 것: 마우스 잠금이 풀림, 잠금 거절, 창이 초점을 잃음, 한 번에 아주 큰 마우스 움직임.
// 이 기록이 있어야 '게임이 틀렸다' 와 '판이 오염됐다' 를 가른다.
function watchInput() {
  const live = (window.__live = { events: [] });
  const add = (kind, extra = {}) => live.events.push({ kind, t: Date.now() / 1000, ...extra });
  document.addEventListener("pointerlockchange", () => add(document.pointerLockElement ? "잠김" : "잠금 풀림"));
  document.addEventListener("pointerlockerror", () => add("잠금 거절"));
  window.addEventListener("blur", () => add("창 초점 잃음"));
  window.addEventListener("focus", () => add("창 초점 얻음"));
  document.addEventListener("visibilitychange", () => add(document.hidden ? "숨겨짐" : "보임"));
  document.addEventListener("mousemove", (e) => {
    // 120 픽셀: 사람처럼 하기의 움직임은 한 번에 많아야 20 픽셀쯤이다 (이 함수는 페이지에서 돌아 바깥 상수를 못 쓴다)
    if (Math.abs(e.movementX) > 120 || Math.abs(e.movementY) > 120) add("큰 움직임", { dx: e.movementX, dy: e.movementY });
  }, true);
}

// ------------------------------------------------------------ 영상과 튐 지수

export function grayFrames(frameDir, count) {
  const r = ffmpegSync(["-v", "error", "-i", join(frameDir, "%05d.jpg"), "-vf", `scale=${SMALL[0]}:${SMALL[1]},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  const n = SMALL[0] * SMALL[1];
  return Array.from({ length: Math.min(count, r.stdout.length / n) }, (_, i) => r.stdout.subarray(i * n, (i + 1) * n));
}
// 두 장의 차이 (픽셀 밝기 차이의 평균). 화면이 멈추지 않았는지 보는 데 쓴다
const diff = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
};
// 튐 지수가 쓰는 차이: 장마다 평균 밝기를 뺀 뒤 잰다. 평균을 빼는 까닭은 화면 전체가 한꺼번에 밝아지거나 어두워지는 것
// (수류탄 폭발 섬광, 섬광탄, 맞았을 때 붉은 화면)은 '튀는 것' 이 아니라 게임이 그리려는 것이기 때문이다. 손과 총이 튀면
// 화면의 일부만 바뀌므로 평균을 빼도 그대로 남는다. (2026-11-01: 고르지 않은 주기 판에서 50ms 멈춤 뒤 장 하나에 폭발
// 섬광이 통째로 들어 튐 지수 14.63 이 나왔다. 볕골의 공격 시작 자리는 담에 둘려 있어 던진 수류탄이 코앞에서 터진다)
const localDiff = (a, b) => {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < a.length; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= a.length;
  mb /= b.length;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - ma - (b[i] - mb));
  return s / a.length;
};
export function popIndex(g) {
  return g.map((_, i) => {
    let best = 0;
    for (let k = 1; k <= 3; k++) {
      if (i - k < 0 || i + k >= g.length) continue;
      best = Math.max(best, Math.min(localDiff(g[i], g[i - k]), localDiff(g[i], g[i + k])) - localDiff(g[i - k], g[i + k]));
    }
    return best;
  });
}

export function makeVideo(frameDir, times, out, ext = "jpg") {
  // 받은 장의 실제 시각 간격을 그대로 둔 영상
  const list = times.map((t, i) => `file '${join(frameDir, String(i + 1).padStart(5, "0") + "." + ext)}'\nduration ${Math.max(0.001, (times[i + 1] ?? t + 0.016) - t).toFixed(4)}`).join("\n");
  writeFileSync(join(frameDir, "..", "장목록.txt"), list + `\nfile '${join(frameDir, String(times.length).padStart(5, "0") + "." + ext)}'\n`);
  const r = ffmpegSync(["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", join(frameDir, "..", "장목록.txt"), "-fps_mode", "vfr", "-c:v", "libvpx-vp9", "-b:v", "2M", "-deadline", "realtime", out]);
  if (r.status !== 0) throw new Error(`ffmpeg 영상: ${r.stderr}`);
}

export async function sheet(browser, files, labels, out, cols = 6, width = 320) {
  const page = await browser.newPage({ viewport: { width: cols * (width + 4), height: 400 } });
  const html = `<body style="margin:0;background:#222;color:#eee;font:12px sans-serif;display:grid;grid-template-columns:repeat(${cols},${width}px);gap:4px">` +
    files.map((f, i) => `<div><img width=${width} src="data:image/jpeg;base64,${readFileSync(f).toString("base64")}"><div>${labels[i]}</div></div>`).join("") + "</body>";
  await page.setContent(html);
  await page.screenshot({ path: out, fullPage: true });
  await page.close();
}

// ------------------------------------------------------------ 한 판

// 창 하나를 끝까지 쓴다. 새로 연 창은 macOS 의 포커스를 못 받을 때가 있어 크롬이 마우스 잠금을 거절했다 (2026-10-11).
// 화면 주기는 주소의 ?frames= 로 고른다 (배포 빌드는 모르는 주소 값을 무시한다).
async function runOnce(browser, page, url, mode, dir) {
  mkdirSync(join(dir, "장"), { recursive: true });
  registerFrames(join(dir, "장"), join(dir, "화면.webm")); // 영상을 만든 뒤 끝날 때 지운다
  const errors = [];
  const onErr = (e) => errors.push(e.message);
  const onCon = (m) => m.type() === "error" && errors.push(m.text());
  page.on("pageerror", onErr);
  page.on("console", onCon);
  await page.goto(`${url}?frames=${mode}`);
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
  const gpu = await liveGpu(page);
  // 그린 장을 모두 받는다
  const cdp = await page.context().newCDPSession(page);
  const times = [];
  let n = 0;
  cdp.on("Page.screencastFrame", async (f) => {
    n += 1;
    writeFileSync(join(dir, "장", String(n).padStart(5, "0") + ".jpg"), Buffer.from(f.data, "base64"));
    times.push(f.metadata.timestamp);
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  // 마우스 잠금: 창을 앞으로 가져와 화면을 클릭한다 (뒤에 열린 창은 클릭해도 잠기지 않았다)
  let locked = false;
  for (let k = 0; k < 5 && !locked; k++) {
    if (HEADED) {
      await page.bringToFront();
      await warpCursor(page);
    }
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await sleep(500);
    // 브라우저의 잠금만이 아니라 게임이 잠금을 받아 시작 안내를 치웠는지도 본다 (안내가 남은 채 화면이 멈춘 판이 있었다)
    locked = await page.evaluate(() => !!document.pointerLockElement && document.querySelector("#overlay")?.hidden === true);
  }
  await page.evaluate(() => (window.__live.events.length = 0));
  const marks = [];
  const mark = (name) => marks.push({ name, t: Date.now() / 1000 });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  const expects = [];
  await play(page, mark, (what, ok, h) => expects.push({ what, ok, hud: h }));
  await cdp.send("Page.stopScreencast");
  const events = await page.evaluate(() => window.__live.events.splice(0));
  await sleep(300);
  await cdp.detach();
  await page.keyboard.press("Escape"); // 마우스 잠금을 푼다
  page.off("pageerror", onErr);
  page.off("console", onCon);

  const g = grayFrames(join(dir, "장"), times.length);
  const pop = popIndex(g);
  const segOf = (t) => [...marks].reverse().find((mk) => mk.t <= t)?.name ?? "(시작 전)";
  const frames = times.slice(0, g.length).map((t, i) => ({ i: i + 1, t: +(t - times[0]).toFixed(3), seg: segOf(t), pop: +pop[i].toFixed(2) }));
  makeVideo(join(dir, "장"), times.slice(0, g.length), join(dir, "화면.webm"));
  const dts = times.slice(1).map((t, i) => (t - times[i]) * 1000);
  // 사진: 구간마다 고르게 18장, 그리고 가장 튄 장 넷의 앞뒤
  const file = (i) => join(dir, "장", String(i).padStart(5, "0") + ".jpg");
  const segs = [...new Set(frames.map((f) => f.seg))].filter((s) => s !== "끝");
  for (const [si, s] of segs.entries()) {
    const fs = frames.filter((f) => f.seg === s);
    const pick = Array.from({ length: Math.min(18, fs.length) }, (_, k) => fs[Math.floor((k * fs.length) / Math.min(18, fs.length))]);
    await sheet(browser, pick.map((f) => file(f.i)), pick.map((f) => `${f.i}장 ${f.t.toFixed(2)}초 튐 ${f.pop}`), join(dir, `구간_${String(si + 1).padStart(2, "0")}.png`));
  }
  const top = [...frames].sort((a, b) => b.pop - a.pop).slice(0, 4);
  const around = top.flatMap((f) => [-2, -1, 0, 1, 2].map((d) => frames[f.i - 1 + d]).filter(Boolean));
  await sheet(browser, around.map((f) => file(f.i)), around.map((f) => `${f.i}장 ${f.seg.slice(0, 10)} 튐 ${f.pop}`), join(dir, "가장_튄_장.png"), 5);
  const maxPop = Math.max(...pop);
  // 화면이 멈추지 않았는지: 구간마다 그 구간 첫 장과 가장 많이 달라진 장의 차이 (튐 지수가 0 인 것이 '고르게 움직여서' 인지
  // '멈춰서' 인지 가른다. 2026-10-11 고르지 않은 주기 판이 시작 안내에 멈춘 채 튐 지수 0 으로 통과할 뻔했다)
  // '(시작 전)' 은 마우스를 잠그기 전이라 게임이 시작 안내를 띄운 채 멈춰 있는 것이 맞다. 그래서 이 구간만 뺀다
  // (시작 안내에 멈춘 채 끝나는 판은 마우스 잠금 확인과 나머지 구간이 잡는다. 2026-11-01)
  const alive = segs.filter((s) => s !== "(시작 전)").map((s) => {
    const idx = frames.filter((f) => f.seg === s).map((f) => f.i - 1);
    return { seg: s, change: idx.length ? Math.max(...idx.map((i) => diff(g[i], g[idx[0]]))) : 0 };
  });
  writeFileSync(join(dir, "기록.json"), JSON.stringify({ mode, headed: HEADED, gpu, locked, marks, frames, errors, segments: segs, alive, events, expects }, null, 1));
  return { mode, locked, events, missed: expects.filter((e) => !e.ok), t0: times[0], alive, frozen: alive.filter((a) => a.change < ALIVE_MIN), count: g.length, meanDt: dts.reduce((s, v) => s + v, 0) / dts.length, maxDt: Math.max(...dts), maxPop, top, over: frames.filter((f) => f.pop > POP_MAX), errors, segs };
}

// 화면 있는 창(--headed)에서만: 실제 맥 커서를 게임 화면 가운데로 옮긴다. 하네스가 보내는 마우스 자리와 실제 커서 자리가
// 다르면 크롬이 두 자리를 번갈아 받아 한 장마다 화면이 수백 픽셀씩 오갔다 ('큰 움직임' +282, -282, ...).
async function warpCursor(page) {
  const [x, y] = await page.evaluate(() => [
    window.screenX + (window.outerWidth - window.innerWidth) / 2 + window.innerWidth / 2,
    window.screenY + (window.outerHeight - window.innerHeight) + window.innerHeight / 2,
  ]);
  spawnSync("osascript", ["-l", "JavaScript", "-e", `ObjC.import("CoreGraphics"); $.CGWarpMouseCursorPosition({x: ${Math.round(x)}, y: ${Math.round(y)}}); ""`]);
}

// 이 맥의 화면이 잠겨 있으면 어떤 창도 입력을 받는 창이 될 수 없어, 크롬이 마우스 잠금을 WrongDocumentError 로 거절한다.
// 그때는 사람처럼 쓸 수 없으니 실패로 헷갈리게 두지 않고 바로 알린다 (2026-10-11 화면이 잠긴 동안 0/4 잠김).
export function screenLocked() {
  const r = spawnSync("ioreg", ["-n", "Root", "-d1", "-a"], { encoding: "utf8" });
  return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(r.stdout ?? "");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (HEADED && screenLocked()) {
    console.error("이 맥의 화면이 잠겨 있어 사람처럼 쓸 수 없다 (마우스 잠금이 거절된다). 화면을 풀고 다시 돌린다.");
    exitWith(2, "화면이 잠겨 있어 사람처럼 쓸 수 없다");
  }
  const out = makeOutDir("playlive");
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-playlive-"));
  await build(CLIENT_DIR, dist);
  const stat = await serveStatic(dist, 5295);
  const browser = await launchLive();
  const rows = [];
  let failed = 0;
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${frameSchedule})(new URLSearchParams(location.search).get("frames") || "display")` });
  await page.addInitScript({ content: `(${watchInput})()` });
  if (!HEADED) await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  try {
    for (const mode of MODES) {
      const dir = join(out, `${LABEL}-${mode}`);
      const r = await runOnce(browser, page, stat.url, mode, dir);
      const outside = r.events.filter((e) => e.kind !== "잠김" && e.kind !== "창 초점 얻음" && e.kind !== "보임");
      for (const e of outside.slice(0, 8)) console.log(`  ${LABEL} ${mode} 끼어듦: ${e.kind}${e.dx !== undefined ? ` (${e.dx}, ${e.dy})` : ""} ${(e.t - r.t0).toFixed(2)}초`);
      for (const e of r.missed) console.log(`  ${LABEL} ${mode} 화면 글자가 다름: ${e.what} (무기 ${e.hud.weapon}, 탄 ${e.hud.ammo} / ${e.hud.mag})`);
      const ok = !r.missed.length && r.locked && !r.over.length && !r.errors.length && !r.frozen.length && !outside.length;
      for (const a of r.frozen) console.log(`  ${LABEL} ${mode} 화면이 멈춤: ${a.seg} (바뀐 양 ${a.change.toFixed(2)})`);
      if (!ok) failed++;
      rows.push([`${LABEL} ${mode} (${HEADED ? "화면 있는 창" : "화면 없음"})`, r.missed.length ? `${r.missed.length} 틀림` : "맞음", outside.length ? `${outside.length} (${[...new Set(outside.map((e) => e.kind))].join(", ")})` : "없음", `${r.count}장, 평균 ${r.meanDt.toFixed(1)}ms (가장 긴 ${r.maxDt.toFixed(1)}ms)`, r.locked ? "잠김" : "안 잠김", `${Math.min(...r.alive.map((a) => a.change)).toFixed(1)}`, `${r.maxPop.toFixed(2)} (${r.top[0].seg}, ${r.top[0].i}장)`, String(r.over.length), r.errors.length ? `오류 ${r.errors.length}` : ok ? "통과 (영상은 사람이 본다)" : "실패"]);
      for (const f of r.over.slice(0, 8)) console.log(`  ${LABEL} ${mode} ${f.i}장 ${f.t}초 ${f.seg} 튐 ${f.pop}`);
    }
  } finally {
    await browser.close();
    stat.stop();
  }
  console.log(`배포 빌드를 사람처럼 (${CLIENT_DIR}, 튐 지수 상한 ${POP_MAX})`);
  console.log(table(["판", "한 일 (무기, 탄 숫자)", "끼어듦", "받은 장", "마우스", "구간마다 화면이 바뀐 양 (가장 작은)", "가장 큰 튐 지수", "상한 넘은 장", "결과"], rows));
  console.log(`영상과 사진: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
