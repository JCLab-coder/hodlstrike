// 이 맥의 실제 크롬을 그래픽 카드로 켜서 프레임과 첫 로딩을 잰다. 기본은 화면 없는 크롬이다 (그래픽 카드로 그린다, 소프트웨어
// 렌더러면 실패). 화면 없는 크롬은 모니터 주기가 아니라 크롬이 정하는 주기(60Hz 쯤)로 그린다. 못 재는 것은 docs/하네스.md 18장.
// 편을 마무리할 때 돌린다.
//   cd harness && npm run perf          # harness-output/perf-<시각>/
//   cd harness && npm run perf -- --headed   # 화면 있는 창으로 (모니터 주기, 따로 부르는 선택)
//
// 1) 첫 로딩: 배포 빌드(vite build)를 이 스크립트가 띄운 정적 서버로 열어, 캐시 없는 새 창에서 '화면을 클릭하면 시작합니다'
//    가 뜰 때까지의 시간과 받은 용량을 세 번 잰다. 서버가 같은 맥이라 내려받는 시간은 거의 없다 (풀고, 올리고, 그리는 시간).
// 2) 프레임: 개발 서버의 하네스로 장면을 만든다. 군인 다섯을 담 앞에 한 줄로 세우고(체력을 크게 둬 쓰러지지 않게) 담에
//    구멍 150개를 낸 뒤, 시계를 실제 시간으로 풀고 가운데 군인에게 소총 30발을 연사한다. 그동안 화면 한 장마다 걸린 시간을
//    requestAnimationFrame 으로 잰다. 연사 전 3초(서 있는 장면)도 잰다. 크롬이 그리는 주기(화면 없으면 60Hz 쯤, --headed 면 모니터 주사율)가 위 끝이다.
// 3) 볕골 여러 자리의 프레임: 배포 빌드를 실제 크롬에서 실제 시계로 돌려, 플레이 프로그램(?play=goto:x,y)이 사람처럼 키와
//    마우스로 그 자리까지 걸어가게 하고, 선 자리에서 좌우로 둘러보며 화면 한 장마다 걸린 시간을 잰다. 배포 빌드에는 하네스
//    통로가 없어 자리를 옮겨 놓을 수 없으므로 걸어서 간다 (기획서 2-2-8, docs/화풍.md 3.4).
// 기준: docs/화풍.md 3.2 의 '프레임이 50 아래로 떨어지지 않는다', 첫 로딩은 2.2 의 전체 10MB 와 기획서 2-2 의 '첫 화면 5초'
// (20Mbps 로 받는 시간에 같은 맥에서 잰 시간을 더한다).

import { spawn } from "node:child_process";
import { createReadStream, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";

import { answerRoomList, CLIENT, exitWith, HEADED, launchLive, makeOutDir, pointerLockStandIn, startServer, table, VIEWPORT, VITE } from "./lib.mjs";
import { yard } from "./spots.mjs";

const out = makeOutDir("perf");
const MIN_FPS = 50;
// 프레임을 잴 볕골의 자리 (눈높이 그림과 같은 자리, blender/preview_byeotgol.py 의 SHOTS)
const SPOTS = [["시장 골목", 26, 12], ["장터 안", 9, 47], ["가운데 마당", 38, 38], ["동쪽 큰길", 74, 16], ["우물터 남문에서", 84, 57], ["수비 광장", 40, 88]];
const LOOK_MS = 4000; // 자리마다 재는 시간 (그동안 좌우로 둘러본다)
const rows = [];
const checks = [];

// ------------------------------------------------------------ 배포 빌드와 정적 서버

async function build(dir) {
  await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [VITE, "build", "--outDir", dir, "--emptyOutDir", "--logLevel", "error"], { cwd: CLIENT });
    let log = "";
    p.stdout.on("data", (d) => (log += d));
    p.stderr.on("data", (d) => (log += d));
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`빌드 실패:\n${log}`))));
  });
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".glb": "model/gltf-binary", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json", ".svg": "image/svg+xml" };

function serveStatic(dir, port) {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(dir, path);
    try {
      if (statSync(file).isDirectory()) file = join(file, "index.html");
      const size = statSync(file).size;
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-length": size, "cache-control": "no-store" });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  answerRoomList(server);
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${port}/`, stop: () => server.close() })));
}

// ------------------------------------------------------------ 시작

const browser = await launchLive();
const consoleErrors = [];
const watch = (page) => {
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
};
const dist = mkdtempSync(join(tmpdir(), "hodlstrike-perf-"));
let dev = null;
let stat = null;
let result = {};
try {
  // 그래픽 카드
  const probe = await browser.newPage();
  const gpu = await probe.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return { vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null };
  });
  const refresh = await probe.evaluate(
    () =>
      new Promise((resolve) => {
        const t = [];
        const f = (now) => {
          t.push(now);
          if (t.length < 121) requestAnimationFrame(f);
          else resolve(1000 / ((t.at(-1) - t[0]) / (t.length - 1)));
        };
        requestAnimationFrame(f);
      }),
  );
  await probe.close();
  rows.push(["그래픽 카드", `${gpu.renderer} (${gpu.vendor})`]);
  rows.push(["크롬", HEADED ? "화면 있는 창 (--headed)" : "화면 없음"]);
  rows.push(["빈 페이지의 그리는 주기", `${refresh.toFixed(1)}Hz${HEADED ? " (모니터 주사율)" : " (화면 없는 크롬이 정하는 주기)"}`]);
  checks.push(["그래픽 카드로 그린다 (소프트웨어 렌더러가 아니다)", gpu.renderer && !/swiftshader|llvmpipe|software/i.test(gpu.renderer), gpu.renderer]);

  // 1) 첫 로딩 (배포 빌드)
  await build(dist);
  stat = await serveStatic(dist, 5291);
  const loads = [];
  for (let k = 0; k < 3; k++) {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    const page = await ctx.newPage();
    watch(page);
    const t0 = Date.now();
    await page.goto(stat.url);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
    const ms = Date.now() - t0;
    const bytes = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0];
      // blob: 과 data: 는 그물로 받은 것이 아니다 (three.js 가 glb 안의 그림을 blob 으로 푼다). http 로 받은 것만 센다
      const res = performance.getEntriesByType("resource").filter((r) => /^https?:/.test(r.name));
      const size = (r) => r.encodedBodySize || r.transferSize || 0;
      const kindOf = (u) => (/\.(js|css)$/.test(u) ? "코드" : /\.glb$/.test(u) ? "모양" : /\.(png|jpe?g|webp)$/.test(u) ? "그림" : /\.(m4a|ogg|mp3|wav)$/.test(u) ? "소리" : "그 밖");
      const byKind = {};
      for (const r of res) (byKind[kindOf(r.name)] ??= { bytes: 0, n: 0 }), (byKind[kindOf(r.name)].bytes += size(r)), byKind[kindOf(r.name)].n++;
      return {
        total: (nav?.encodedBodySize ?? 0) + res.reduce((s, r) => s + size(r), 0),
        files: res.length + 1,
        byKind,
        // 시험장 맵(map_block)은 주소에 ?map=block 을 줄 때만 받는다 (기획서 2-2-6). 첫 로딩에 들면 안 된다
        testbed: res.filter((r) => /map_block/.test(r.name)).map((r) => r.name.split("/").pop()),
      };
    });
    loads.push({ ms, ...bytes });
    await ctx.close();
  }
  const mb = loads[0].total / 1024 / 1024;
  rows.push(["첫 로딩 (배포 빌드, 같은 맥, 캐시 없음)", `${loads.map((l) => `${(l.ms / 1000).toFixed(2)}초`).join(", ")}, 받은 것 ${mb.toFixed(2)}MB (파일 ${loads[0].files}개)`]);
  rows.push(["첫 로딩 종류마다", Object.entries(loads[0].byKind).map(([k, v]) => `${k} ${v.n}개 ${(v.bytes / 1024 / 1024).toFixed(2)}MB`).join(", ")]);
  checks.push(["첫 로딩 받은 것 10MB 안 (docs/화풍.md 2장)", mb <= 10, `${mb.toFixed(2)}MB`]);
  checks.push(["첫 로딩에 시험장 맵(map_block)을 받지 않는다 (기획서 2-2-6)", loads[0].testbed.length === 0, loads[0].testbed.join(", ") || "0개"]);
  // 첫 화면 5초 (기획서 2-2): 같은 맥에서 잰 시간(풀고 올리고 그리기)에 20Mbps 로 받는 시간을 더한다 (docs/화풍.md 2.2)
  const slow = Math.max(...loads.map((l) => l.ms)) / 1000;
  const dl = (loads[0].total * 8) / 20e6;
  rows.push(["20Mbps 로 받는다 치면", `받기 ${dl.toFixed(2)}초 + 같은 맥에서 잰 ${slow.toFixed(2)}초 = ${(dl + slow).toFixed(2)}초`]);
  checks.push(["첫 화면 5초 안 (20Mbps 로 받는 시간 + 같은 맥에서 잰 가장 긴 시간, 기획서 2-2)", dl + slow <= 5, `${(dl + slow).toFixed(2)}초`]);
  result.loads = loads;

  // 2) 프레임 (개발 서버의 하네스)
  dev = await startServer(5292);
  const page = await browser.newPage({ viewport: VIEWPORT });
  watch(page);
  await page.goto(`${dev.url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
  const setup = await page.evaluate(async ({ place, wallY, x0 }) => {
    const h = window.__harness;
    h.pause();
    h.setShooting(false);
    h.resetTargets();
    h.resetWeapon();
    h.clearImpacts();
    // 군인 다섯을 담 앞(담에서 1.3m)에 한 줄로, 북쪽(플레이어)을 보게
    ["target_01", "target_02", "target_03", "target_04", "target_05"].forEach((id, k) => {
      h.moveTarget(id, { x: x0 + k, y: wallY + 1.35, yaw: 0 });
      h.setTargetHp(id, 1e9);
    });
    h.placePlayer(place);
    h.step(30);
    // 담에 구멍 150개: 군인 머리 위 담을 줄줄이 (한 발씩, 퍼짐이 가라앉게 쉬며)
    for (let k = 0; k < 150; k++) {
      h.setAmmo(30);
      h.aimAt([x0 - 0.8 + (k % 15) * 0.4, wallY, 1.95 + Math.floor(k / 15) * 0.09]);
      h.shoot();
      h.step(8);
    }
    h.step(60);
    h.aimAt([place.x, wallY + 1.35, 1.35]);
    h.step(1);
    await h.frame();
    return { holes: h.state().impacts.holes.length, render: h.state().render };
  }, { place: yard(5, 4.6, { yaw: 180, pitch: 0 }), wallY: 36.05, x0: 50 }); // 가운데 마당 남쪽 담 (첫 블록 마당의 5, 4.6)
  rows.push(["장면", `군인 다섯, 담의 구멍 ${setup.holes}개, 그리기 호출 ${setup.render.calls}, 삼각형 ${setup.render.triangles}, 셰이더 프로그램 ${setup.render.programs}`]);
  await page.screenshot({ path: join(out, "장면.png") });

  // 화면 한 장마다 걸린 시간을 잰다 (ms 동안)
  const framesOn = (p, ms) =>
    p.evaluate(
      (ms) =>
        new Promise((resolve) => {
          const t = [];
          const start = performance.now();
          const f = (now) => {
            t.push(now);
            if (now - start < ms) requestAnimationFrame(f);
            else resolve({ dt: t.slice(1).map((v, i) => v - t[i]), at: t.slice(1).map((v) => v - start) });
          };
          requestAnimationFrame(f);
        }),
      ms,
    );
  const frames = (ms) => framesOn(page, ms);
  const summarize = ({ dt, at }) => {
    const sorted = [...dt].sort((a, b) => b - a);
    const mean = dt.reduce((s, v) => s + v, 0) / dt.length;
    const low1 = sorted.slice(0, Math.max(1, Math.round(dt.length / 100))).reduce((s, v) => s + v, 0) / Math.max(1, Math.round(dt.length / 100));
    return { frames: dt.length, fps: 1000 / mean, low1: 1000 / low1, worstMs: sorted[0], over20ms: dt.filter((v) => v > 20).length, long: dt.map((v, i) => [Math.round(at[i]), +v.toFixed(1)]).filter(([, v]) => v > 20) };
  };
  await page.evaluate(() => window.__harness.resume());
  const idle = summarize(await frames(3000));
  // 30발 연사 (방아쇠를 30발이 나갈 때까지, 소총 연사 간격으로 3.5초 남짓). 그동안과 놓은 뒤 1초. 두 번 잰다:
  // 처음 연사에만 길게 걸리는 장이 있으면 처음 그리는 것(셰이더를 만드는 일 등) 때문이다
  const shoot30 = () =>
    page.evaluate(async () => {
      const h = window.__harness;
      h.setAmmo(30); // 연사마다 탄창 가득
      const s0 = h.state().stats.shots;
      const t0 = performance.now();
      h.hold("fire", 600);
      while (h.state().stats.shots - s0 < 30 && performance.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 5));
      h.hold("fire", 0);
      return h.state().stats.shots - s0;
    });
  const burstP = frames(4500);
  const burstShots = await shoot30();
  const burst = summarize(await burstP);
  await page.waitForTimeout(1500);
  const burst2P = frames(4500);
  await shoot30();
  const burst2 = summarize(await burst2P);
  const after = await page.evaluate(async () => {
    const h = window.__harness;
    h.pause();
    await h.frame();
    const s = h.state();
    return { shots: s.stats.shots, holes: s.impacts.holes.length, stains: s.impacts.stains.length, shells: s.shotfx.live.length, render: s.render };
  });
  await page.screenshot({ path: join(out, "연사 뒤.png") });
  const fmt = (r) => `평균 ${r.fps.toFixed(1)}fps, 느린 1% ${r.low1.toFixed(1)}fps, 가장 긴 장 ${r.worstMs.toFixed(1)}ms, 20ms 넘은 장 ${r.over20ms}/${r.frames}`;
  rows.push(["서 있는 장면 3초", fmt(idle)]);
  rows.push(["30발 연사 3.5초와 놓은 뒤 1초 (처음)", `${fmt(burst)}. 긴 장 (연사 시작부터 ms, 길이) ${JSON.stringify(burst.long)}`]);
  rows.push(["30발 연사 (두 번째)", `${fmt(burst2)}. 긴 장 ${JSON.stringify(burst2.long)}`]);
  rows.push(["연사 뒤", `쏜 발 ${after.shots - 150}(연사 둘), 구멍 ${after.holes}, 핏자국 ${after.stains}, 탄피 ${after.shells}, 그리기 호출 ${after.render.calls}, 셰이더 프로그램 ${after.render.programs}`]);
  // 게임 중에 셰이더를 새로 만들면(처음 그리는 효과) 그 장이 길게 걸린다. 장면을 준비한 뒤로 늘지 않아야 한다
  checks.push(["연사하는 동안 셰이더 프로그램을 새로 만들지 않는다 (처음 그리는 효과가 없다)", after.render.programs === setup.render.programs, `${setup.render.programs} → ${after.render.programs}`]);
  checks.push([`서 있는 장면이 ${MIN_FPS}fps 아래로 떨어지지 않는다 (느린 1%)`, idle.low1 >= MIN_FPS, idle.low1.toFixed(1)]);
  checks.push([`연사하는 동안 ${MIN_FPS}fps 아래로 떨어지지 않는다 (느린 1%, 처음과 두 번째)`, burst.low1 >= MIN_FPS && burst2.low1 >= MIN_FPS, `${burst.low1.toFixed(1)}, ${burst2.low1.toFixed(1)}`]);
  checks.push(["연사마다 30발이 나갔다", burstShots === 30 && after.shots - 150 === 60, `${burstShots}, 둘 합 ${after.shots - 150}`]);
  // 3) 볕골 여러 자리의 프레임 (배포 빌드, 실제 크롬, 실제 시계)
  const spots = [];
  for (const [name, x, y] of SPOTS) {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    const sp = await ctx.newPage();
    watch(sp);
    await sp.addInitScript({ content: `(${pointerLockStandIn})()` });
    await sp.goto(`${stat.url}?play=${encodeURIComponent(`goto:${x},${y}`)}&seed=1`);
    await sp.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
    await sp.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    const t0 = Date.now();
    await sp.waitForFunction(() => window.__autoplay?.done === true, null, { timeout: 180_000 });
    const walked = (Date.now() - t0) / 1000;
    // 선 자리에서 좌우로 둘러보며 잰다 (사람이 자리에 서서 두리번거리듯). 마우스는 크롬 안으로 넣는 진짜 움직임이다
    const tick0 = await sp.evaluate(() => window.__autoplay.ticks.length);
    const measuring = framesOn(sp, LOOK_MS);
    const half = Math.round(LOOK_MS / 2 / 100);
    const px = 1000 / half;
    for (let k = 0; k < half * 2; k++) {
      const t = k < half ? k : half * 2 - k; // 오른쪽으로 쓸고 다시 왼쪽으로
      await sp.mouse.move(VIEWPORT.width / 2 - 500 + t * px, VIEWPORT.height / 2);
      await sp.waitForTimeout(80);
    }
    const f = summarize(await measuring);
    const at = await sp.evaluate(() => window.__autoplay.ticks.at(-1));
    // 둘러본 각도: 재는 동안 틱 사이 고개가 돈 각을 모두 더한다 (플레이 프로그램이 적어 둔 틱 기록에서)
    const turned = await sp.evaluate((i) => {
      const yaws = window.__autoplay.ticks.slice(i).map((t) => t[4]);
      let sum = 0;
      for (let k = 1; k < yaws.length; k++) {
        let d = yaws[k] - yaws[k - 1];
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        sum += Math.abs(d);
      }
      return (sum * 180) / Math.PI;
    }, tick0);
    await sp.screenshot({ path: join(out, `자리_${name}.png`) });
    spots.push({ name, want: [x, y], at: [at[1], at[2]], walked, turnedDeg: turned, ...f });
    rows.push([`${name} (${x}, ${y})`, `${fmt(f)}. 걸어간 시간 ${walked.toFixed(1)}초, 선 자리 (${at[1].toFixed(1)}, ${at[2].toFixed(1)}), 둘러본 각 ${turned.toFixed(0)}도`]);
    await ctx.close();
  }
  const worst = spots.reduce((a, b) => (a.low1 <= b.low1 ? a : b));
  checks.push([`볕골 ${spots.length} 자리가 모두 ${MIN_FPS}fps 아래로 떨어지지 않는다 (배포 빌드, 느린 1%)`, worst.low1 >= MIN_FPS, `가장 나쁜 자리 ${worst.name} ${worst.low1.toFixed(1)}fps`]);
  checks.push(["자리마다 걸어가 섰고 좌우로 둘러봤다 (모두 목표에서 2m 안, 둘러본 각 90도 넘음)", spots.every((s) => Math.hypot(s.at[0] - s.want[0], s.at[1] - s.want[1]) <= 2 && s.turnedDeg > 90), spots.map((s) => `${s.name} ${Math.hypot(s.at[0] - s.want[0], s.at[1] - s.want[1]).toFixed(1)}m ${s.turnedDeg.toFixed(0)}도`).join(", ")]);
  result = { ...result, gpu, refresh, setup, idle, burst, burst2, after, spots };
} finally {
  await browser.close();
  stat?.stop();
  dev?.stop();
  rmSync(dist, { recursive: true, force: true });
}
checks.push(["콘솔 오류 없음", consoleErrors.length === 0, consoleErrors.length ? consoleErrors[0].slice(0, 100) : "0개"]);
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...result, rows, checks, consoleErrors }, null, 2));
console.log("\n" + table(["잰 것", "값"], rows));
console.log("\n" + table(["확인", "결과", "값"], checks.map(([a, ok, v]) => [a, ok ? "○" : "×", String(v)])));
console.log(`결과: ${out}`);
exitWith(checks.every(([, ok]) => ok) ? 0 : 1, "실패가 있다 (위 표의 × 줄)");
