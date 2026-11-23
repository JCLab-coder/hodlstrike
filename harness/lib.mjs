// 하네스 스크립트들이 함께 쓰는 것: 개발 서버 띄우기, 화면 없는 크롬 열기, 출력 폴더, 표 출력, 뒷정리.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { get as httpGet } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const CLIENT = join(ROOT, "client");
// 서버를 띄울 때 넣는 인자: 하네스의 시험 자리 길 (들어갈 때 보낸 시작 자리를 받는다, testseat.mjs). 배포 서버에는 없다
export const TEST_SEAT = ["--import", pathToFileURL(join(ROOT, "harness", "testseat.mjs")).href];
export const VITE = join(CLIENT, "node_modules", "vite", "bin", "vite.js");
export const VIEWPORT = { width: 1280, height: 720 };
// 검사가 쓰는 평면도. 2-2-7 에서 첫 블록(시험장)에서 볕골로 옮겼다 (기획서 2-2-7, docs/하네스.md 41장)
export const plan = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));

export const f2 = (v) => (typeof v === "number" ? v.toFixed(2) : String(v));

// ------------------------------------------------------------ 뒷정리 (docs/하네스.md 30장)
// 오래 돌리는 검사를 매일 돌려도 출력과 브라우저가 쌓이지 않게 한다.
//  - 임시 폴더: 이 프로세스의 TMPDIR 를 <원래 임시 폴더>/hodlstrike-harness/<pid>/ 로 바꾼다. 크롬의 프로필과 내려받기 폴더
//    (playwright 가 os.tmpdir() 에 만든다), 배포 빌드 폴더가 모두 여기 생기고, 끝날 때 지운다. 시작할 때 주인 프로세스가 없는
//    옛 폴더를 지우고, 그 폴더를 쓰던 크롬이 남아 있으면 끈다. SIGKILL 처럼 뒷정리를 못 하고 죽으면 지킴이(cleanwatch.mjs)가
//    곧바로 치운다.
//  - 브라우저와 개발 서버: 연 것을 모아 두고, 끝나는 길(정상, 실패, 예외, SIGINT, SIGTERM)마다 닫는다. 'exit' 에서는 그래도 남은
//    크롬(이 프로세스의 임시 폴더를 프로필로 쓰는 것)을 끈다.
//  - 출력 (2026-11-23 5-13 감독 결정: 3판 → 2판, 디스크 하한에 두 번 걸림, docs/하네스.md 30장): 검사마다 최근 CLEAN.keep 판과 harness-output/기준.txt 에 적은 폴더만 남기고 나머지는 검사를 시작할 때 지운다.
//    영상을 만든 낱장 그림은 끝날 때 지운다 (registerFrames).
//  - 디스크: 시작할 때 남은 공간이 CLEAN.minFreeBytes 아래면 까닭을 말하고 시작하지 않는다 (종료 코드 2).
//  - 끝: 어느 길로 끝나든 '[끝] 종료 코드, 까닭' 을 찍고, 출력 폴더의 결과.json 에 run(출력 크기, 시작 때 남은 공간, 종료 코드,
//    까닭)을 적는다.
export const CLEAN = { keep: 2, minFreeBytes: Number(process.env.HARNESS_MIN_FREE_GB ?? 10) * 1e9 }; // HARNESS_MIN_FREE_GB: 거절하는 길을 시험할 때만. 처음 30, 2026-11-21 20, 2026-11-22 10 (docs/하네스.md 30장)
const OUT_ROOT = join(ROOT, "harness-output");
const REAL_TMP = process.env.HODLSTRIKE_REAL_TMP || tmpdir();
const TMP_ROOT = join(REAL_TMP, "hodlstrike-harness");
const MY_TMP = join(TMP_ROOT, String(process.pid));
const RUN = { out: null, freeAtStart: null, reason: null, browsers: new Set(), servers: new Set(), frames: [], shutdown: [], phase: null, closing: false };
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
// 이 임시 폴더를 프로필로 쓰는 크롬을 끈다 (명령줄의 --user-data-dir 에 폴더 길이 들어 있다)
const killChromesUsing = (dir) => spawnSync("pkill", ["-KILL", "-f", `user-data-dir=${dir}/`]);
export const harnessChromes = () => {
  const r = spawnSync("pgrep", ["-fl", `user-data-dir=${TMP_ROOT}/`], { encoding: "utf8" });
  return r.stdout.split("\n").filter(Boolean);
};

// 시작할 때: 주인 프로세스가 없는 크롬(명령줄의 임시 폴더 길에서 주인 pid 를 읽는다)을 끄고, 주인이 없는 임시 폴더를 지운다
for (const line of harnessChromes()) {
  const m = new RegExp(`user-data-dir=${TMP_ROOT}/(\\d+)/`).exec(line);
  if (m && !alive(Number(m[1]))) spawnSync("kill", ["-KILL", line.split(" ")[0]]);
}
for (const name of existsSync(TMP_ROOT) ? readdirSync(TMP_ROOT) : []) {
  if (alive(Number(name))) continue;
  killChromesUsing(join(TMP_ROOT, name));
  rmSync(join(TMP_ROOT, name), { recursive: true, force: true });
}
mkdirSync(MY_TMP, { recursive: true });
process.env.HODLSTRIKE_REAL_TMP = REAL_TMP;
process.env.TMPDIR = MY_TMP; // os.tmpdir() 는 부를 때마다 이 값을 읽는다. 자식 프로세스(vite 빌드, 크롬)도 물려받는다
// 주인(이 프로세스)이 SIGKILL 로 죽어도 크롬과 임시 폴더를 치우는 지킴이 (harness/cleanwatch.mjs). 따로 떼어 띄운다
const WATCH = spawn(process.execPath, [join(ROOT, "harness", "cleanwatch.mjs"), String(process.pid), MY_TMP, join(ROOT, "harness-output")], { detached: true, stdio: "ignore" });
WATCH.unref();

// 끝나는 까닭. 검사는 결과를 낸 뒤 exitWith(코드, 실패일 때 까닭, 통과일 때 까닭) 으로 끝낸다
export function exitWith(code, failReason = "실패가 있다 (위 표의 × 줄)", okReason = "모두 통과") {
  if (RUN.closing) return; // 신호로 닫는 중이면, 닫다 생긴 오류로 끝나는 길이 까닭과 종료 코드를 덮지 않는다
  RUN.reason = code ? failReason : okReason;
  // 출력이 크면 process.exit 가 파이프에 아직 쓰지 못한 출력을 버린다 (2026-10-12). 다 내보내고 끝낸다
  process.stdout.write("", () => process.exit(code));
}
export const setExitReason = (reason) => (RUN.reason = reason);
// 지금 하는 단계 이름. 신호나 잡지 못한 오류로 끝날 때 까닭에 붙는다
export const setPhase = (name) => (RUN.phase = name);
const inPhase = () => (RUN.phase ? ` (${RUN.phase} 단계)` : "");

// 영상을 만들려고 모은 낱장 그림 폴더. 끝날 때 영상 파일이 있으면 지운다 (영상이 없으면 까닭을 보도록 남긴다)
export const registerFrames = (dir, video) => RUN.frames.push({ dir, video });

const dirBytes = (dir) => {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    try {
      n += e.isDirectory() ? dirBytes(p) : e.isFile() ? statSync(p).size : 0;
    } catch {} // 세는 동안 없어진 파일
  }
  return n;
};
const freeBytes = () => {
  const f = statfsSync(existsSync(OUT_ROOT) ? OUT_ROOT : ROOT);
  return f.bavail * f.bsize;
};
const GB = (b) => `${(b / 1e9).toFixed(1)}GB`;

// 끊길 때(신호, 잡지 못한 오류) 브라우저를 닫기 전에 할 일. 편 마무리는 돌고 있는 검사에 같은 신호를 보내고 끝나기를 기다린다
export const onShutdown = (fn) => RUN.shutdown.push(fn);

async function closeAll(sig = "SIGTERM") {
  RUN.closing = true;
  await Promise.allSettled(RUN.shutdown.map((fn) => fn(sig)));
  const done = Promise.allSettled([...RUN.browsers].map((b) => b.close()));
  await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
  for (const s of RUN.servers) s.kill?.();
}

const SIGNAL_CODE = { SIGINT: 130, SIGTERM: 143 };
for (const sig of Object.keys(SIGNAL_CODE))
  process.on(sig, async () => {
    if (RUN.closing) return;
    RUN.reason = `${sig} 를 받아 끊었다${inPhase()}`;
    await closeAll(sig);
    process.exit(SIGNAL_CODE[sig]);
  });
for (const ev of ["uncaughtException", "unhandledRejection"])
  process.on(ev, async (e) => {
    if (RUN.closing) return;
    RUN.reason = `잡지 못한 오류${inPhase()}: ${e?.stack ?? e}`;
    console.error(RUN.reason);
    await closeAll();
    process.exit(1);
  });
// 이 프로세스가 띄운 자식(검사 서버, vite, ffmpeg 등)을 모두 끈다. 지킴이는 빼고 (2026-11-14 5-6 더함, docs/하네스.md 53장 (라)).
// 검사마다 onShutdown 에 건 서버 끄기는 신호와 잡지 못한 오류로 끝날 때만 돌고 exitWith 로 끝나는 길에서는 돌지 않아, 서버가 부모 1
// 로 남았다. 그 서버가 편 마무리의 stderr 파이프를 물려받았으면 편 마무리가 그 검사의 close 를 끝없이 기다렸다
const killChildren = () => {
  const r = spawnSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" });
  for (const pid of (r.stdout ?? "").split("\n").map(Number).filter((n) => n && n !== WATCH.pid))
    try {
      process.kill(pid, "SIGTERM");
    } catch {} // 그새 끝난 자식
};
process.on("exit", (code) => {
  for (const s of RUN.servers) s.kill?.();
  killChildren();
  killChromesUsing(MY_TMP);
  for (const f of RUN.frames) if (existsSync(f.video)) rmSync(f.dir, { recursive: true, force: true });
  rmSync(MY_TMP, { recursive: true, force: true });
  const reason = RUN.reason ?? (code === 0 ? "끝까지 돌았다" : code === 13 ? "끝나지 않은 기다림(top-level await)이 남은 채 끝났다" : "까닭을 적지 않고 실패로 끝났다");
  if (RUN.out && existsSync(RUN.out)) {
    rmSync(join(RUN.out, ".돌고있음"), { force: true });
    const file = join(RUN.out, "결과.json");
    let json = {};
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch {}
    json.run = { outputBytes: dirBytes(RUN.out), freeBytesAtStart: RUN.freeAtStart, exitCode: code, reason };
    writeFileSync(file, JSON.stringify(json, null, 2));
  }
  process.stderr.write(`[끝] ${basename(process.argv[1] ?? "")} 종료 코드 ${code}: ${reason}${RUN.out ? ` (출력 ${basename(RUN.out)})` : ""}\n`);
});

// harness-output/기준.txt 에 적은 폴더 이름 (한 줄에 하나, # 뒤는 설명)
export function baselineDirs() {
  try {
    return new Set(readFileSync(join(OUT_ROOT, "기준.txt"), "utf8").split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

// 옛 출력을 지운다: 검사(이름)마다 최근 keep 판(지금 시작하는 검사는 이제 만들 판까지 keep 판)과 기준, 지금 돌고 있는 판
// (.돌고있음 의 프로세스가 살아 있다)만 남긴다. 이름과 시각 꼴이 아닌 것(손으로 둔 파일)은 건드리지 않는다
export function pruneOutputs(starting, keep = CLEAN.keep) {
  if (!existsSync(OUT_ROOT)) return [];
  const base = baselineDirs();
  const running = (d) => {
    try {
      return alive(Number(readFileSync(join(OUT_ROOT, d, ".돌고있음"), "utf8")));
    } catch {
      return false;
    }
  };
  const byName = {};
  // 편 마무리는 검사 둘을 같은 때 시작해 둘이 함께 지운다. 목록을 읽은 뒤 다른 쪽이 지운 폴더가 있어도 넘어간다 (stat 하지 않고
  // 목록의 종류를 쓴다, 지우기는 force). 2026-10-12 편 마무리에서 stat 이 ENOENT 로 던져 실사용 검증 한 묶음이 시작하지 못했다
  for (const e of readdirSync(OUT_ROOT, { withFileTypes: true })) {
    const m = /^(.+?)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})(?:-(\d+))?$/.exec(e.name);
    if (m && e.isDirectory()) (byName[m[1]] ??= []).push({ d: e.name, key: `${m[2]}-${String(m[3] ?? 1).padStart(3, "0")}` });
  }
  const removed = [];
  for (const [name, list] of Object.entries(byName)) {
    const left = list.filter((x) => !base.has(x.d) && !running(x.d)).sort((a, b) => (a.key < b.key ? -1 : 1));
    const n = name === starting ? keep - 1 : keep;
    for (const x of left.slice(0, Math.max(0, left.length - n))) {
      rmSync(join(OUT_ROOT, x.d), { recursive: true, force: true });
      removed.push(x.d);
    }
  }
  return removed;
}

// harness-output/<이름>-<시각>/ 을 만들어 돌려준다. 만들기 전에 옛 출력을 지우고 남은 디스크를 본다
// 같은 초에 둘이 만들면(편 마무리가 나눠 돌린 검증 묶음) 뒤에 -2, -3 을 붙인다. 겹쳐 서로의 결과.json 을 덮었다 (2026-10-12)
export function makeOutDir(name) {
  pruneOutputs(null); // 모든 검사를 최근 keep 판으로
  RUN.freeAtStart = freeBytes();
  if (RUN.freeAtStart < CLEAN.minFreeBytes) {
    RUN.reason = `디스크 남은 공간이 ${GB(RUN.freeAtStart)} 로 ${GB(CLEAN.minFreeBytes)} 아래라 시작하지 않는다 (harness-output 은 ${existsSync(OUT_ROOT) ? GB(dirBytes(OUT_ROOT)) : "0GB"})`;
    console.error(RUN.reason);
    process.exit(2);
  }
  pruneOutputs(name); // 시작하니 이 검사는 이제 만들 판까지 keep 판으로
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  for (let k = 1; ; k++) {
    const dir = join(OUT_ROOT, `${name}-${stamp}${k > 1 ? `-${k}` : ""}`);
    try {
      mkdirSync(dir); // 이미 있으면 던진다
      writeFileSync(join(dir, ".돌고있음"), String(process.pid));
      RUN.out = dir;
      return dir;
    } catch (e) {
      if (e.code === "ENOENT") mkdirSync(OUT_ROOT, { recursive: true });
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
    if (await ping(url)) {
      RUN.servers.add(proc);
      return { url, stop: () => (RUN.servers.delete(proc), proc.kill()) };
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error(`개발 서버가 20초 안에 뜨지 않았다:\n${output}`);
}

// 화면 없는 크롬과 게임 페이지. 그래픽 카드 없이 WebGL 을 그리도록 소프트웨어 렌더러(SwiftShader)를 켠다.
// 콘솔 오류는 consoleErrors 에 모인다.
// 페이지 열기와 재료 불러오기 기다림은 120초 (게임 판정과 상관없다). 편 마무리에서 사진과 게임 시계 검사를 동시에 셋 돌리면
// 소프트웨어 렌더러가 나뉘어, 처음 여는 페이지가 30초를 넘겼다 (2026-10-12, docs/하네스.md 17장 '나눠 돌리기')
// ffmpeg 를 부른다 (spawnSync("ffmpeg", args, opts) 와 같은 결과를 돌려준다). 제한 시간(기본 5분) 안에 끝나지 않으면 끄고
// 한 번 다시 부르며 그 일을 적는다. 다시 불러도 멈추면 던져 검사를 실패로 끝낸다 (재는 값은 바꾸지 않는다).
// 2026-11-07 편 마무리에서 조준경 검사(scope.mjs)가 부른 한 장 변환(표준 입력으로 PNG 를 받는 ffmpeg)이 CPU 0 으로 20분 넘게
// 멈춰 편 마무리째 붙잡혔다. 같은 호출을 300번 되풀이해도 다시 나지 않았고(가장 긴 183ms), 그때 기계는 빈 메모리 80MB 안팎에
// 쉬지 않고 page-in 하고 있었다 (스왑 15.4GB 가운데 14.6GB). 원인을 가리지 못했으므로, 멈춤이 끝없는 기다림이 되지 않게 한다
export const FFMPEG_TIMEOUT = 300_000;
export function ffmpegSync(args, opts = {}) {
  const { timeout = FFMPEG_TIMEOUT, ...rest } = opts;
  for (let attempt = 1; ; attempt++) {
    const r = spawnSync("ffmpeg", args, { ...rest, timeout, killSignal: "SIGKILL" });
    if (r.error?.code !== "ETIMEDOUT") return r;
    process.stderr.write(`  [ffmpeg] ${timeout / 1000}초 안에 끝나지 않아 껐다 (${attempt}번째): ffmpeg ${args.slice(0, 8).join(" ")}\n`);
    if (attempt >= 2) throw new Error(`ffmpeg 가 두 번 모두 ${timeout / 1000}초 안에 끝나지 않았다`);
  }
}

export const LOAD_TIMEOUT = 120_000;
// 연 브라우저를 모아 두고 닫히면 뺀다 (뒷정리)
// 하네스 열쇠 (harness/unlisted.mjs 의 useUnlisted 가 HS_UNLISTED 에 넣는다): 크롬의 모든 창이 sessionStorage 에 넣고, 화면이 방을 열 때
// hello 에 싣는다 (client/src/net/online.js). 서울에서 하네스가 연 방이 실제 사람의 열린 방 목록에 보이지 않게
function track(browser) {
  RUN.browsers.add(browser);
  browser.on("disconnected", () => RUN.browsers.delete(browser));
  const keyed = async (ctx) => {
    const key = process.env.HS_UNLISTED;
    if (key) await ctx.addInitScript((k) => sessionStorage.setItem("hodlstrike.unlisted", k), key);
    return ctx;
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => keyed(await newContext(...a));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    if (!process.env.HS_UNLISTED) return newPage(...a);
    const ctx = await browser.newContext(...a);
    const p = await ctx.newPage();
    p.on("close", () => ctx.close().catch(() => {}));
    return p;
  };
  return browser;
}

export async function launch() {
  const browser = track(await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  }));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const p = await newPage(...a);
    p.setDefaultNavigationTimeout(LOAD_TIMEOUT);
    return p;
  };
  const page = await browser.newPage({ viewport: VIEWPORT });
  // 사진 모음처럼 하네스가 setContent 로 만든 페이지는 아이콘 줄이 없어 크롬이 개발 서버의 /favicon.ico 를 찾다 404 를 콘솔 오류로 낸다
  // (2026-11-22 5-13 편 마무리: 사진 검사 여섯이 이것 하나로 떨어졌다. 게임 페이지는 index.html 의 빈 아이콘이라 묻지 않는다). 빈 답을 준다
  await page.route("**/favicon.ico", (r) => r.fulfill({ status: 204, body: "" }));
  const consoleErrors = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`${m.text()} ${m.location().url ?? ""}`.trim());
  });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  // 끝날 때 모인 콘솔 오류 글을 찍는다 (2026-11-22 5-13: 결과 파일을 쓴 뒤에 생긴 오류는 '콘솔 오류 1개' 로만 보여 까닭을 볼 수 없었다)
  process.once("exit", () => {
    for (const e of consoleErrors) process.stderr.write(`[콘솔 오류] ${e.slice(0, 300)}\n`);
  });
  return { browser, page, consoleErrors };
}

// 실제 시계로 사람처럼 쓰는 검사(livefire, playlive)의 크롬. 기본은 화면 없는 크롬이다 (그래픽 카드로 그리고 초당 60장쯤 그린다).
// --headed 를 주면 화면 있는 창으로 띄운다 (따로 부르는 선택, 하네스.md 20장).
export const HEADED = process.argv.includes("--headed");
export async function launchLive(headed = HEADED) {
  return track(await chromium.launch({
    channel: "chrome",
    headless: !headed,
    args: ["--ignore-gpu-blocklist", ...(headed ? [`--window-size=${VIEWPORT.width},${VIEWPORT.height + 120}`] : [])],
  }));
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

// 하네스 통로를 열고 게임 시계를 멈춘다. 맵은 게임과 같은 볕골이다 (2-2-7 에서 옮겼다).
// 첫 블록(시험장)으로 열려면 map 을 준다 (map: "block"). 지금은 아무 검사도 쓰지 않는다
export async function openHarness(page, url, { map = "byeotgol" } = {}) {
  await page.goto(`${url}?harness=1${map === "block" ? "&map=block" : ""}`);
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

// 게임 서버 없이 배포 빌드를 정적으로 띄운 하네스 (perf.mjs 의 첫 로딩): 첫 화면이 여는 열린 방 목록 연결 (기획서 5-7 둘째 지시,
// client/src/net/online.js 의 listRooms) 에 빈 목록으로 답한다. 실제 서버처럼 /ws 를 받아 주어 콘솔에 연결 실패가 찍히지 않게.
// 웹소켓의 아주 작은 부분만 (가면 쓴 짧은 글 틀을 읽고, 'rooms' 에 빈 목록, 닫기에 닫기)
export function answerRoomList(httpServer) {
  httpServer.on("upgrade", (req, socket) => {
    if (new URL(req.url, "http://x").pathname !== "/ws") return socket.destroy();
    const key = req.headers["sec-websocket-key"];
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (text) => {
      const body = Buffer.from(text);
      socket.write(Buffer.concat([Buffer.from([0x81, body.length]), body]));
    };
    let buf = Buffer.alloc(0);
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 6) {
        const op = buf[0] & 0x0f;
        const len = buf[1] & 0x7f; // 짧은 글만 ('rooms' 묻기와 닫기)
        if (len > 125 || buf.length < 6 + len) return;
        const mask = buf.subarray(2, 6);
        const data = Buffer.from(buf.subarray(6, 6 + len).map((b, i) => b ^ mask[i % 4]));
        buf = buf.subarray(6 + len);
        if (op === 8) return socket.end(Buffer.from([0x88, 0]));
        if (op === 1 && data.toString().includes('"rooms"')) send('{"t":"rooms","rooms":[]}');
      }
    });
    socket.on("error", () => {});
  });
  return httpServer;
}
