// 하네스 스크립트들이 함께 쓰는 것: 개발 서버 띄우기, 화면 없는 크롬 열기, 출력 폴더, 표 출력.

import { spawn } from "node:child_process";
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
export function makeOutDir(name) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = join(ROOT, "harness-output", `${name}-${stamp}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// 개발 서버를 띄운다. HARNESS_URL 을 주면 이미 떠 있는 서버를 쓴다.
// 스크립트마다 다른 포트를 써서 둘이 함께 돌아도 부딪히지 않게 한다.
export async function startServer(port) {
  if (process.env.HARNESS_URL) return { url: process.env.HARNESS_URL, stop() {} };
  const proc = spawn(process.execPath, [VITE, "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
    cwd: CLIENT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stdout.on("data", (d) => (output += d));
  proc.stderr.on("data", (d) => (output += d));
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`개발 서버가 꺼졌다:\n${output}`);
    try {
      if ((await fetch(url)).ok) return { url, stop: () => proc.kill() };
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error(`개발 서버가 20초 안에 뜨지 않았다:\n${output}`);
}

// 화면 없는 크롬과 게임 페이지. 그래픽 카드 없이 WebGL 을 그리도록 소프트웨어 렌더러(SwiftShader)를 켠다.
// 콘솔 오류는 consoleErrors 에 모인다.
export async function launch() {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: VIEWPORT });
  const consoleErrors = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`${m.text()} ${m.location().url ?? ""}`.trim());
  });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  return { browser, page, consoleErrors };
}

// 하네스 통로를 열고 게임 시계를 멈춘다
export async function openHarness(page, url) {
  await page.goto(`${url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 30_000 });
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
