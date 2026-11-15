// 다른 노트북의 크롬 프레임 기록을 읽는다 (기획서 3-9 둘째 줄, docs/배포.md 7장, docs/하네스.md 49.13).
// 사람이 다른 노트북의 개발자 도구(성능 탭)로 기록해 저장한 파일(.json 또는 .json.gz)에서 화면에 그린 장(DrawFrame)의 때를 뽑아,
// perf.mjs 와 같은 셈으로 평균 fps 와 느린 1% (가장 느린 1% 장의 평균 길이를 fps 로) 를 낸다. 금은 기획서 3-9: 느린 1% 초당 50장.
// --self-check: 이 셈이 맞는지 이 맥에서 먼저 본다. 실제 크롬으로 배포 빌드를 열어 개발자 도구와 같은 갈래로 기록하면서 같은 동안
// 페이지 안에서 requestAnimationFrame 으로 장을 재어, 두 값이 맞는지 견준다. 금(재기 전에 정함): 평균 fps 차이 2% 이하, 느린 1%
// 차이 5fps 이하 (그린 장과 rAF 는 같은 장을 다른 자리에서 잰다).
//
//   cd harness && npm run frametrace -- <저장한 파일>
//   cd harness && npm run frametrace -- --self-check

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";

const GOLD = { low1: 50, selfMeanPct: 2, selfLow1: 5 };
// 개발자 도구의 성능 탭이 기록하는 갈래 가운데 장에 드는 것
const CATEGORIES = ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "blink.user_timing"];

export function frameStats(dt) {
  const sorted = [...dt].sort((a, b) => b - a);
  const mean = dt.reduce((s, v) => s + v, 0) / dt.length;
  const k = Math.max(1, Math.round(dt.length / 100));
  const low1 = sorted.slice(0, k).reduce((s, v) => s + v, 0) / k;
  return { frames: dt.length, fps: 1000 / mean, low1: 1000 / low1, worstMs: sorted[0], over20ms: dt.filter((v) => v > 20).length };
}

// 기록 파일 → 그린 장 사이(ms). 장이 가장 많은 프로세스의 DrawFrame 만 (개발자 도구 자신과 다른 탭은 뺀다)
export function framesFromTrace(buf) {
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  const j = JSON.parse(text);
  const events = Array.isArray(j) ? j : j.traceEvents ?? [];
  const draws = events.filter((e) => e.name === "DrawFrame" && typeof e.ts === "number");
  const byPid = new Map();
  for (const e of draws) byPid.set(e.pid, [...(byPid.get(e.pid) ?? []), e.ts]);
  const ts = [...byPid.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  ts.sort((a, b) => a - b);
  const dt = [];
  for (let i = 1; i < ts.length; i++) dt.push((ts[i] - ts[i - 1]) / 1000);
  return { dt, spanS: ts.length ? (ts.at(-1) - ts[0]) / 1e6 : 0, events: events.length };
}

// 기록 파일의 ts 를 가장 이른 ts 에서 잰 값으로 바꿔 다시 쓴다
export function rebaseTrace(file) {
  const j = JSON.parse(readFileSync(file, "utf8"));
  const events = Array.isArray(j) ? j : j.traceEvents ?? [];
  let t0 = Infinity;
  for (const e of events) if (typeof e.ts === "number" && e.ts > 0 && e.ts < t0) t0 = e.ts;
  if (!Number.isFinite(t0)) return;
  for (const e of events) if (typeof e.ts === "number" && e.ts > 0) e.ts -= t0;
  writeFileSync(file, JSON.stringify(j));
}

// 직접 돌릴 때만 (seoulplay.mjs 가 frameStats 만 가져다 쓴다)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const out = makeOutDir("frametrace");
  const rows = [];
  const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
  const fmt = (r) => `평균 ${r.fps.toFixed(1)}fps, 느린 1% ${r.low1.toFixed(1)}fps, 가장 긴 장 ${r.worstMs.toFixed(1)}ms, 20ms 넘은 장 ${r.over20ms}/${r.frames}`;

  if (args.includes("--self-check")) {
    const dist = mkdtempSync(join(tmpdir(), "hodlstrike-frametrace-"));
    await build(CLIENT, dist);
    const { spawn } = await import("node:child_process");
    const server = spawn(process.execPath, [join(ROOT, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise((res) => {
      let b = "";
      server.stdout.on("data", (d) => {
        const m = (b += d).match(/"listening":(\d+)/);
        if (m) res(Number(m[1]));
      });
    });
    const browser = await launchLive();
    try {
      const page = await browser.newPage({ viewport: VIEWPORT });
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
      const gpu = await liveGpu(page);
      await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
      await page.waitForTimeout(1000);
      const file = join(out, "기록.json");
      await browser.startTracing(page, { path: file, categories: CATEGORIES });
      const raf = await page.evaluate(
        (ms) =>
          new Promise((res) => {
            const at = [];
            const end = performance.now() + ms;
            const f = (t) => {
              at.push(t);
              if (t < end) requestAnimationFrame(f);
              else res(at);
            };
            requestAnimationFrame(f);
          }),
        10_000,
      );
      await browser.stopTracing();
      // 크롬 추적의 ts 는 이 맥을 켠 뒤 지난 마이크로초라, 켠 지 1.16일이 넘으면 12자리 숫자가 되어 커밋 전 검사의
      // '계정 번호 모양' 에 걸린다 (2026-11-15, 진짜 값은 아니다). 기록에는 첫 사건에서 잰 때를 적는다 (장 사이는 그대로)
      rebaseTrace(file);
      const rafDt = raf.slice(1).map((t, i) => t - raf[i]);
      const a = frameStats(rafDt);
      const { dt, spanS } = framesFromTrace(readFileSync(file));
      const b = dt.length ? frameStats(dt) : null;
      row("그리는 기계", gpu?.renderer ?? gpu ?? "모름", "참고", true);
      row("페이지 안 rAF (10초)", fmt(a), "참고", true);
      row(`기록 파일의 DrawFrame (${spanS.toFixed(1)}초)`, b ? fmt(b) : "장이 없다", "장이 있다", !!b);
      if (b) {
        const meanPct = (Math.abs(a.fps - b.fps) / a.fps) * 100;
        row("두 셈의 평균 fps 차이", `${meanPct.toFixed(2)}%`, `${GOLD.selfMeanPct}% 이하`, meanPct <= GOLD.selfMeanPct);
        row("두 셈의 느린 1% 차이", `${Math.abs(a.low1 - b.low1).toFixed(1)}fps`, `${GOLD.selfLow1}fps 이하`, Math.abs(a.low1 - b.low1) <= GOLD.selfLow1);
      }
    } finally {
      await browser.close();
      server.kill("SIGTERM");
    }
  } else {
    const file = args.find((a) => !a.startsWith("--"));
    if (!file) {
      console.error("저장한 성능 기록 파일을 주어야 한다: npm run frametrace -- <파일>");
      exitWith(1);
    }
    const { dt, spanS, events } = framesFromTrace(readFileSync(file));
    if (!dt.length) row("그린 장", `없음 (일 ${events}개 가운데 DrawFrame 0)`, "있다", false);
    else {
      const r = frameStats(dt);
      row(`기록 ${spanS.toFixed(1)}초`, fmt(r), "참고", spanS >= 30);
      row("느린 1% (다른 노트북의 실제 크롬, 기획서 3-9)", `${r.low1.toFixed(1)}fps`, `${GOLD.low1}fps 이상`, r.low1 >= GOLD.low1);
    }
  }
  console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
  writeFileSync(join(out, "결과.json"), JSON.stringify({ rows }, null, 1));
  console.log(`기록: ${relative(ROOT, out)}/`);
  exitWith(rows.every((r) => r.ok) ? 0 : 1);
}
