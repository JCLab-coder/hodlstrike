// 하네스 스크립트들이 함께 쓰는 것: 개발 서버 띄우기, 화면 없는 크롬 열기, 출력 폴더, 표 출력.

import { spawn } from "node:child_process";
import { get as httpGet } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const CLIENT = join(ROOT, "client");
export const VITE = join(CLIENT, "node_modules", "vite", "bin", "vite.js");
export const VIEWPORT = { width: 1280, height: 720 };
export const plan = JSON.parse(readFileSync(join(ROOT, "maps", "map_block.json"), "utf8"));

export const f2 = (v) => (typeof v === "number" ? v.toFixed(2) : String(v));

// harness-output/<이름>-<시각>/ 을 만들어 돌려준다
// 같은 초에 둘이 만들면(편 마무리가 나눠 돌린 검증 묶음) 뒤에 -2, -3 을 붙인다. 겹쳐 서로의 결과.json 을 덮었다 (2026-10-12)
export function makeOutDir(name) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  for (let k = 1; ; k++) {
    const dir = join(ROOT, "harness-output", `${name}-${stamp}${k > 1 ? `-${k}` : ""}`);
    try {
      mkdirSync(dir); // 이미 있으면 던진다
      return dir;
    } catch (e) {
      if (e.code === "ENOENT") mkdirSync(join(ROOT, "harness-output"), { recursive: true });
      else if (e.code !== "EEXIST") throw e;
    }
  }
}

// 주소가 200 으로 답하는지 (오류는 모두 '아직' 으로 친다)
function ping(url) {
  return new Promise((resolve) => {
    const req = httpGet(url, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1000, () => (req.destroy(), resolve(false)));
  });
}

// 개발 서버를 띄운다. HARNESS_URL 을 주면 이미 떠 있는 서버를 쓴다.
// 스크립트마다 다른 포트를 써서 둘이 함께 돌아도 부딪히지 않게 한다.
// clientDir 를 주면 그 폴더의 client 로 띄운다 (고치기 전 판을 같은 검사로 돌릴 때)
export async function startServer(port, clientDir = CLIENT) {
  if (process.env.HARNESS_URL) return { url: process.env.HARNESS_URL, stop() {} };
  const proc = spawn(process.execPath, [join(clientDir, "node_modules", "vite", "bin", "vite.js"), "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
    cwd: clientDir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stdout.on("data", (d) => (output += d));
  proc.stderr.on("data", (d) => (output += d));
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`개발 서버가 꺼졌다:\n${output}`);
    // fetch(undici) 대신 node:http 로 묻는다. 이 맥의 node 25 에서 fetch 의 소켓 설정(setTypeOfService)이 가끔 EINVAL 을 던졌고,
    // 그 오류는 잡히지 않아 스크립트가 시작하자마자 죽었다 (2026-10-10 편 마무리의 '두 팀 군인 사진')
    if (await ping(url)) return { url, stop: () => proc.kill() };
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error(`개발 서버가 20초 안에 뜨지 않았다:\n${output}`);
}

// 화면 없는 크롬과 게임 페이지. 그래픽 카드 없이 WebGL 을 그리도록 소프트웨어 렌더러(SwiftShader)를 켠다.
// 콘솔 오류는 consoleErrors 에 모인다.
// 페이지 열기와 재료 불러오기 기다림은 120초 (게임 판정과 상관없다). 편 마무리에서 사진과 게임 시계 검사를 동시에 셋 돌리면
// 소프트웨어 렌더러가 나뉘어, 처음 여는 페이지가 30초를 넘겼다 (2026-10-12, docs/하네스.md 17장 '나눠 돌리기')
export const LOAD_TIMEOUT = 120_000;
export async function launch() {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const p = await newPage(...a);
    p.setDefaultNavigationTimeout(LOAD_TIMEOUT);
    return p;
  };
  const page = await browser.newPage({ viewport: VIEWPORT });
  const consoleErrors = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`${m.text()} ${m.location().url ?? ""}`.trim());
  });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  return { browser, page, consoleErrors };
}

// 실제 시계로 사람처럼 쓰는 검사(livefire, playlive)의 크롬. 기본은 화면 없는 크롬이다 (그래픽 카드로 그리고 초당 60장쯤 그린다).
// --headed 를 주면 화면 있는 창으로 띄운다 (따로 부르는 선택, 하네스.md 20장).
export const HEADED = process.argv.includes("--headed");
export function launchLive(headed = HEADED) {
  return chromium.launch({
    channel: "chrome",
    headless: !headed,
    args: ["--ignore-gpu-blocklist", ...(headed ? [`--window-size=${VIEWPORT.width},${VIEWPORT.height + 120}`] : [])],
  });
}

// 페이지가 그래픽 카드로 그리는지. 소프트웨어 렌더러면 실제 그리기가 아니므로 검사를 멈춘다.
export async function liveGpu(page) {
  const name = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "?";
  });
  if (/swiftshader|llvmpipe|software|\?/i.test(name)) throw new Error(`그래픽 카드로 그리지 않는다: ${name}`);
  return name;
}

// 화면 없는 크롬은 requestPointerLock 을 WrongDocumentError 로 거절한다 (입력을 받는 창이 없다). 게임 코드는 그대로 두고,
// 페이지가 열리기 전에 이 함수를 넣어 Pointer Lock API 자리를 하네스가 대신한다. 잠그라 하면 잠긴 것으로 하고 pointerlockchange 를
// 보내며, Esc 를 누르거나 exitPointerLock 을 부르면 푼다. 마우스 움직임은 크롬 안으로 넣는 진짜 mousemove 의 movementX 를 게임이
// 그대로 읽는다. 못 재는 것은 하네스.md 20장 '화면 없는 크롬으로 못 재는 것'.
export function pointerLockStandIn() {
  let locked = null;
  const tell = (type) => queueMicrotask(() => document.dispatchEvent(new Event(type)));
  Object.defineProperty(Document.prototype, "pointerLockElement", { configurable: true, get: () => locked });
  Element.prototype.requestPointerLock = function () {
    if (locked !== this) {
      locked = this;
      tell("pointerlockchange");
    }
    return Promise.resolve();
  };
  Document.prototype.exitPointerLock = function () {
    if (locked) {
      locked = null;
      tell("pointerlockchange");
    }
  };
  document.addEventListener("keydown", (e) => e.code === "Escape" && document.exitPointerLock(), true);
}

// 하네스 통로를 열고 게임 시계를 멈춘다
export async function openHarness(page, url) {
  await page.goto(`${url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: LOAD_TIMEOUT });
  await page.evaluate(() => window.__harness.pause());
}

// ------------------------------------------------------------ 표 출력

// 한글은 터미널에서 두 칸을 차지한다
const width = (s) => [...s].reduce((n, ch) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/.test(ch) ? 2 : 1), 0);
const pad = (s, n) => s + " ".repeat(Math.max(0, n - width(s)));

export function table(header, rows) {
  const cols = header.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i]))));
  const line = (cells) => `| ${cells.map((c, i) => pad(c, cols[i])).join(" | ")} |`;
  return [line(header), `|${cols.map((n) => "-".repeat(n + 2)).join("|")}|`, ...rows.map(line)].join("\n");
}
