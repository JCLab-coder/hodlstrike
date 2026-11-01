// 처음 사용 검사 (편 마무리에서 돈다): 게임에 막 들어온 사람이 무기를 처음 꺼내고 쓸 때 화면이 멈추지 않는지 본다.
// 판마다 크롬을 새로 띄운다 (그래픽 카드의 셰이더 저장소가 비어 있어 처음 들어온 사람과 같다). 개발 빌드(코드 이름이 그대로
// 보인다)에서 하네스로 장면만 잡고(perf.mjs 와 같은 군인 다섯), 실제 시계로 흐르게 둔 채 무기를 꺼내고(숫자키, 수류탄은 G 까지)
// 쓴다. 그동안 화면 한 장마다 걸린 시간을 requestAnimationFrame 으로 재고, 하네스의 watchFirsts 로 장마다 처음 생기는 것
// (셰이더 프로그램, 텍스처, 모양 버퍼, 탄피, 구멍, 핏자국, 연기, 튀는 것, 소리, 일)을 적고, Long Animation Frame 을 받는다.
//
// 판정 (--part check, 기본):
//   1. 무기를 꺼내고 쓰는 동안 50ms(LONG_MS) 넘는 장이 없다. 소총 20판, 다른 무기 5판.
//   2. 같은 것을 CPU 를 3배 느리게 하고(DevTools 의 CPU 느리게 하기) 소총 5판, 다른 무기 3판. 이 맥이 한가하면 처음 한 번의
//      비용이 16ms 안에 묻혀 걸림이 드러나지 않는다 (2026-10-11 처음 머리를 맞힌 장의 133ms 는 6배 느리게 했을 때만 4판 모두 보였다).
//   3. 쓰는 동안 셰이더 프로그램, 텍스처, 모양 버퍼가 새로 생기지 않는다 (불러올 때 다 만들고 올리고 그려 둔다).
// 진단 (--part diag): 걸린 장마다 그 장에서 바뀐 것과 그 장의 Long Animation Frame(돈 스크립트, 그리기 시작, 배치)을 낸다.
//
//   cd harness && npm run firstuse
//   cd harness && npm run firstuse -- --part diag --weapons rifle --runs 20 --throttle 6
//   cd harness && npm run firstuse -- --client <다른 폴더>/client --label 고치기전

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

import { build, serveStatic } from "./playlive.mjs";
import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, startServer, table, VIEWPORT } from "./lib.mjs";
import { yard } from "./spots.mjs";

export const LONG_MS = 50; // 처음 쓰는 동안 이보다 오래 걸린 장이 없어야 한다

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const PART = opt("--part", "check");
const RUNS = Number(opt("--runs", "0")); // 0 이면 판정의 판 수
const WEAPONS_ = opt("--weapons", "rifle,pistol,sniper,knife,frag,flash,smoke").split(",");
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const THROTTLE = Number(opt("--throttle", "1")); // DevTools 의 CPU 느리게 하기 배수 (1 이면 그대로)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 페이지가 열리기 전에: 장마다 rAF 시각과 Long Animation Frame 을 적는다
function watchPage() {
  const w = (window.__first = { frames: [], loaf: [] });
  const f = (now) => {
    w.frames.push(now);
    requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        w.loaf.push({
          start: e.startTime,
          duration: e.duration,
          renderStart: e.renderStart,
          styleAndLayoutStart: e.styleAndLayoutStart,
          blocking: e.blockingDuration,
          scripts: e.scripts.map((s) => ({ fn: s.sourceFunctionName, url: (s.sourceURL || "").split("/").pop().split("?")[0], char: s.sourceCharPosition, invoker: s.invoker, duration: s.duration, forcedLayout: s.forcedStyleAndLayoutDuration })),
        });
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch (e) {
    w.loafError = String(e);
  }
}

// 걸린 장: dt > LONG_MS 인 장 (t 는 무기를 쓰기 시작한 때부터 ms)
const longFrames = (frames, t0) =>
  frames.slice(1).map((now, i) => ({ t: +(now - t0).toFixed(1), dt: +(now - frames[i]).toFixed(1), now })).filter((x) => x.t > -50);

// ------------------------------------------------------------ 진단 (개발 빌드, 하네스)

// 무기마다 처음 쓰기: 하네스로 자리만 잡고, 실제 시계로 쓴다
const DIAG = {
  rifle: { slot: 0, act: "hold", ms: 1500 },
  pistol: { slot: 2, act: "clicks", n: 4, gap: 220 },
  sniper: { slot: 1, act: "clicks", n: 1, gap: 0 },
  knife: { slot: 3, act: "hold", ms: 1200, near: true },
  frag: { slot: 4, act: "clicks", n: 1, gap: 0, wait: 3500 },
  flash: { slot: 4, cycle: 1, act: "clicks", n: 1, gap: 0, wait: 3500 },
  smoke: { slot: 4, cycle: 2, act: "clicks", n: 1, gap: 0, wait: 3500 },
  // perf.mjs 와 똑같이: 담에 구멍 150개를 낸 뒤 30발, 그동안 5ms 마다 하네스의 state() 로 쏜 발을 센다
  perf: { slot: 0, act: "perf", holes: 150 },
  // 구멍 150개는 내되, 쏜 발은 가벼운 방법(HUD 의 탄 숫자)으로 센다
  perfLight: { slot: 0, act: "perfLight", holes: 150 },
};

async function diagRun(url, id, throttle = THROTTLE) {
  const browser = await launchLive();
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${watchPage})()` });
  if (throttle > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: throttle });
  await page.goto(`${url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 60_000 });
  await liveGpu(page);
  const d = DIAG[id];
  await page.evaluate(({ d, place, wallY, x0 }) => {
    const h = window.__harness;
    h.pause();
    h.setShooting(false);
    h.resetTargets();
    // perf.mjs 와 같은 장면: 군인 다섯을 가운데 마당 남쪽 담 앞에, 플레이어는 북쪽에서 가운데 군인을 본다 (칼은 가까이)
    ["target_01", "target_02", "target_03", "target_04", "target_05"].forEach((tid, k) => {
      h.moveTarget(tid, { x: x0 + k, y: wallY + 1.35, yaw: 0 });
      h.setTargetHp(tid, 1e9);
    });
    h.placePlayer(place);
    h.step(90);
    for (let k = 0; k < (d.holes ?? 0); k++) {
      h.setAmmo(30);
      h.aimAt([x0 - 0.8 + (k % 15) * 0.4, wallY, 1.95 + Math.floor(k / 15) * 0.09]);
      h.shoot();
      h.step(8);
    }
    if (d.holes) h.step(60);
    h.aimAt([place.x, wallY + 1.35, 1.35]);
    h.step(1);
    h.resume();
  }, { d, place: yard(5, d.near ? 2.3 : 4.6, { yaw: 180, pitch: 0 }), wallY: 36.05, x0: 50 }); // 가운데 마당 (첫 블록 5, 2.3 / 5, 4.6)
  await sleep(1500); // 불러온 뒤 가라앉게
  const texBefore = await page.evaluate(() => window.__harness.textures?.() ?? []);
  const watching = await page.evaluate(() => typeof window.__harness.watchFirsts === "function" && window.__harness.watchFirsts(true));
  await sleep(300);
  const t0 = await page.evaluate(() => performance.now());
  // 무기를 꺼낸다 (실제 시계로, 사람이 숫자키를 누르듯). 수류탄은 G 로 종류를 고른다
  if (d.slot) {
    await page.evaluate((slot) => window.__harness.selectSlot(slot), d.slot);
    await sleep(800);
  }
  for (let i = 0; i < (d.cycle ?? 0); i++) {
    await page.evaluate(() => window.__harness.cycleGrenade());
    await sleep(700);
  }
  if (d.act === "perf" || d.act === "perfLight") {
    await page.evaluate(async (light) => {
      const h = window.__harness;
      h.setAmmo(30);
      const count = light ? () => 30 - Number(document.querySelector("#ammo").textContent) : (() => {
        const s0 = h.state().stats.shots;
        return () => h.state().stats.shots - s0;
      })();
      const t0 = performance.now();
      h.hold("fire", 600);
      while (count() < 30 && performance.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 5));
      h.hold("fire", 0);
    }, d.act === "perfLight");
    await sleep(1000);
  } else if (d.act === "hold") {
    await page.evaluate((ms) => window.__harness.hold("fire", Math.round((ms / 1000) * 60)), d.ms);
    await sleep(d.ms + 1500);
  } else {
    for (let k = 0; k < d.n; k++) {
      await page.evaluate(() => window.__harness.shoot());
      await sleep(d.gap);
    }
    await sleep(d.wait ?? 2000);
  }
  const firsts = watching ? await page.evaluate(() => window.__harness.watchFirsts(false)) : null;
  const texAfter = await page.evaluate(() => window.__harness.textures?.() ?? []);
  const was = new Set(texBefore.filter((t) => t.uploaded).map((t) => `${t.name}|${t.owner}|${t.slot}`));
  const newly = texAfter.filter((t) => t.uploaded && !was.has(`${t.name}|${t.owner}|${t.slot}`));
  const w = await page.evaluate(() => window.__first);
  await browser.close();
  return { t0, firsts, frames: w.frames, loaf: w.loaf, loafError: w.loafError, newly, notUploaded: texAfter.filter((t) => !t.uploaded) };
}

// 쓰는 동안 처음 생긴 것 모두: 셰이더 프로그램, 텍스처, 모양 버퍼가 늘어난 장과 탄피, 구멍, 핏자국, 연기, 튀는 것이 처음 생긴 장
export function firstsTimeline(r) {
  if (!r.firsts) return [];
  const fs = r.firsts.frames;
  const out = [];
  const seen = new Set();
  for (let k = 1; k < fs.length; k++) {
    const a = fs[k - 1];
    const b = fs[k];
    const t = +(b.now - r.t0).toFixed(1);
    for (const key of ["programs", "textures", "geometries"]) if (b[key] > a[key]) out.push({ t, what: `${key} ${a[key]}→${b[key]}` });
    const firstOf = (name, now, before) => {
      if (now > 0 && !(before > 0) && !seen.has(name)) {
        seen.add(name);
        out.push({ t, what: `처음 ${name}` });
      }
    };
    for (const [kind, n] of Object.entries(b.shells)) firstOf(`탄피 ${kind}`, n, a.shells[kind]);
    for (const [kind, n] of Object.entries(b.holes)) firstOf(`구멍 ${kind}`, n, a.holes[kind]);
    firstOf("핏자국", b.stains, a.stains);
    firstOf("연기", b.puffs, a.puffs);
    for (const [kind, n] of Object.entries(b.particles ?? {})) firstOf(`튀는 것 ${kind}`, n, (a.particles ?? {})[kind]);
  }
  return out;
}

// 걸린 장마다 그 장에서 바뀐 것 (watchFirsts 의 앞 장과 견준다)
function explain(r) {
  const fs = r.firsts?.frames ?? [];
  const out = [];
  for (const L of longFrames(r.frames, r.t0).filter((x) => x.dt > LONG_MS)) {
    // 걸린 장 바로 뒤에 적힌 watchFirsts 장 (그 앞 장까지 그린 결과) 과 그 앞 장
    const k = fs.findIndex((f) => f.now >= L.now - 0.5);
    const a = fs[k - 1];
    const b = fs[k];
    const changed = [];
    if (a && b) {
      for (const key of ["programs", "textures", "geometries"]) if (b[key] !== a[key]) changed.push(`${key} ${a[key]}→${b[key]}`);
      for (const [kind, n] of Object.entries(b.shells)) if (n !== a.shells[kind]) changed.push(`탄피 ${kind} ${a.shells[kind]}→${n}`);
      for (const [kind, n] of Object.entries(b.holes)) if (n !== a.holes[kind]) changed.push(`구멍 ${kind} ${a.holes[kind]}→${n}`);
      if (b.stains !== a.stains) changed.push(`핏자국 ${a.stains}→${b.stains}`);
      if (b.puffs !== a.puffs) changed.push(`연기 ${a.puffs}→${b.puffs}`);
      if (b.flash !== a.flash) changed.push(`총구 불꽃 ${a.flash}→${b.flash}`);
      if (JSON.stringify(b.particles) !== JSON.stringify(a.particles)) changed.push(`튀는 것 ${JSON.stringify(a.particles)}→${JSON.stringify(b.particles)}`);
      const sounds = (r.firsts?.sounds ?? []).filter((s) => s.tick >= a.tick - 1 && s.tick < b.tick).map((s) => s.name);
      if (sounds.length) changed.push(`소리 ${sounds.join(",")}`);
      const evs = (r.firsts?.events ?? []).filter((e) => e.tick >= a.tick - 1 && e.tick < b.tick).map((e) => e.type);
      if (evs.length) changed.push(`일 ${[...new Set(evs)].join(",")}`);
    }
    const lo = r.loaf.filter((e) => e.start < L.now && e.start + e.duration > L.now - L.dt).sort((x, y) => y.duration - x.duration)[0];
    const loaf = lo ? `LoAF ${lo.duration.toFixed(0)}ms (스크립트 ${lo.scripts.reduce((s, x) => s + x.duration, 0).toFixed(0)}ms, 그리기 시작 +${(lo.renderStart - lo.start).toFixed(0)}ms, 배치 +${(lo.styleAndLayoutStart - lo.start).toFixed(0)}ms) ${lo.scripts.slice().sort((x, y) => y.duration - x.duration).slice(0, 3).map((x) => `${x.fn || "?"}@${x.url}:${x.char} ${x.duration.toFixed(0)}ms`).join(" | ")}` : "LoAF 없음";
    out.push({ t: L.t, dt: L.dt, changed, loaf });
  }
  return out;
}

async function diag(out) {
  const server = await startServer(5300, CLIENT_DIR);
  const rows = [];
  const all = {};
  try {
    for (const id of WEAPONS_) {
      all[id] = [];
      for (let i = 0; i < (RUNS || 5); i++) {
        const r = await diagRun(server.url, id);
        const ex = explain(r);
        all[id].push({ ex, loafError: r.loafError, max: Math.max(...longFrames(r.frames, r.t0).map((x) => x.dt)) });
        for (const e of ex) console.log(`  ${id} ${i + 1}판: ${e.t}ms 에 ${e.dt}ms | ${e.changed.join(" / ") || "바뀐 것 없음"} | ${e.loaf}`);
        if (i === 0) {
          console.log(`  ${id} 처음 생긴 것: ${firstsTimeline(r).map((x) => `${x.t}ms ${x.what}`).join(" | ")}`);
          console.log(`  ${id} 쓰는 동안 처음 올린 텍스처: ${r.newly.map((t) => `${t.name} (${t.owner}, ${t.material}, ${t.slot})`).join(" | ") || "없음"}`);
          console.log(`  ${id} 끝까지 안 올린 텍스처: ${r.notUploaded.map((t) => `${t.name} (${t.owner}, ${t.slot}${t.visible ? "" : ", 숨김"})`).join(" | ") || "없음"}`);
        }
      }
      const hit = all[id].filter((x) => x.ex.length).length;
      rows.push([id, `${hit}/${RUNS || 5}`, Math.max(...all[id].map((x) => x.max)).toFixed(1) + "ms"]);
    }
  } finally {
    server.stop();
  }
  writeFileSync(join(out, "진단.json"), JSON.stringify(all, null, 1));
  console.log(table(["무기", `${LONG_MS}ms 넘는 장이 있는 판`, "가장 긴 장"], rows));
}

// ------------------------------------------------------------ 판정

// CPU 느리게 하기는 3배: 4배에서는 평소 장도 33.4ms(60Hz 두 장)로 그려져 맥이 조금 바쁘면 한 장이 밀려 50.1ms 가 되어, 처음 생긴
// 것이 없는 장도 걸렸다 (2026-10-11 편 마무리의 섬광탄, 연막탄). 3배에서도 고치기 전 판의 처음 연사 걸림은 6판 모두 66.6ms 로 잡힌다
const PLAN = { normal: { rifle: 20, other: 5, throttle: 1 }, slow: { rifle: 5, other: 3, throttle: 3 } };

async function check(out) {
  const server = await startServer(5300, CLIENT_DIR);
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const rows = [];
  const all = {};
  try {
    for (const [mode, p] of Object.entries(PLAN)) {
      for (const id of WEAPONS_) {
        const n = RUNS || (id === "rifle" ? p.rifle : p.other);
        const runs = [];
        for (let i = 0; i < n; i++) {
          const r = await diagRun(server.url, id, p.throttle);
          const lf = longFrames(r.frames, r.t0);
          runs.push({ long: lf.filter((x) => x.dt > LONG_MS), max: Math.max(...lf.map((x) => x.dt)), born: firstsTimeline(r).filter((x) => /^(programs|textures|geometries)/.test(x.what)), watched: !!r.firsts, ex: explain(r) });
          for (const e of runs.at(-1).ex) console.log(`  ${mode} ${id} ${i + 1}판: ${e.t}ms 에 ${e.dt}ms | ${e.changed.join(" / ") || "바뀐 것 없음"} | ${e.loaf}`);
        }
        all[`${mode}-${id}`] = runs;
        const hit = runs.filter((x) => x.long.length).length;
        const born = runs.filter((x) => x.born.length);
        const label = `${id}${p.throttle > 1 ? ` (CPU ${p.throttle}배 느리게)` : ""}`;
        rows.push([label, `${hit}/${n}`, `${Math.max(...runs.map((x) => x.max)).toFixed(1)}ms`, runs[0].watched ? `${born.length}/${n}` : "잴 통로 없음", born[0]?.born.map((x) => `${x.t}ms ${x.what}`).join(", ") ?? ""]);
        add(`${label}: 처음 꺼내고 쓰는 동안 ${LONG_MS}ms 넘는 장이 없다 (${n}판)`, hit === 0, `${hit}판에서 걸림, 가장 긴 장 ${Math.max(...runs.map((x) => x.max)).toFixed(1)}ms`);
        add(`${label}: 쓰는 동안 셰이더 프로그램, 텍스처, 모양 버퍼가 새로 생기지 않는다`, runs[0].watched && born.length === 0, runs[0].watched ? `${born.length}판에서 생김 ${born[0]?.born.map((x) => x.what).join(", ") ?? ""}` : "하네스에 watchFirsts 가 없다");
      }
    }
  } finally {
    server.stop();
  }
  writeFileSync(join(out, `${LABEL}-판정.json`), JSON.stringify(all, null, 1));
  console.log(table(["무기", `${LONG_MS}ms 넘는 장이 있는 판`, "가장 긴 장", "새로 생긴 것이 있는 판", "처음 판에서 생긴 것"], rows));
  return checks;
}

// ------------------------------------------------------------ 배포 빌드를 사람처럼

// 배포 빌드에서 클릭해 들어가 북쪽 모래 벽에 소총을 1.5초 누른 채 쏘고, 2(권총) 세 번, 1(저격총) 한 번, 3(칼) 휘두르기,
// 4(수류탄) 던지기를 사람처럼 한다. 게임 속을 읽는 통로가 없으므로 장마다 걸린 시간만 잰다. 판마다 크롬을 새로 띄운다.
async function liveRun(url, throttle) {
  const browser = await launchLive();
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  await page.addInitScript({ content: `(${watchPage})()` });
  if (throttle > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: throttle });
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 120_000 });
  await liveGpu(page);
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await sleep(1500);
  const t0 = await page.evaluate(() => performance.now());
  const press = (code) => page.keyboard.press(code, { delay: 90 });
  const click = async () => {
    await page.mouse.down();
    await sleep(50);
    await page.mouse.up();
  };
  await page.mouse.down();
  await sleep(1500);
  await page.mouse.up();
  await sleep(500);
  await press("Digit2");
  await sleep(700);
  for (let i = 0; i < 3; i++) {
    await click();
    await sleep(220);
  }
  await press("Digit1");
  await sleep(1200);
  await click();
  await sleep(600);
  await press("Digit3");
  await sleep(700);
  await click();
  await sleep(600);
  await press("Digit4");
  await sleep(800);
  await click();
  await sleep(3000);
  const w = await page.evaluate(() => window.__first);
  await browser.close();
  const lf = longFrames(w.frames, t0);
  const long = lf.filter((x) => x.dt > LONG_MS).map((L) => {
    const lo = w.loaf.filter((e) => e.start < L.now && e.start + e.duration > L.now - L.dt).sort((x, y) => y.duration - x.duration)[0];
    return { ...L, loaf: lo ? `LoAF ${lo.duration.toFixed(0)}ms (스크립트 ${lo.scripts.reduce((a, x) => a + x.duration, 0).toFixed(0)}ms, 그리기 시작 +${(lo.renderStart - lo.start).toFixed(0)}ms, 배치 +${(lo.styleAndLayoutStart - lo.start).toFixed(0)}ms) ${lo.scripts.slice().sort((x, y) => y.duration - x.duration).slice(0, 2).map((x) => `${x.fn || "?"} ${x.invoker} ${x.duration.toFixed(0)}ms`).join(" | ")}` : "LoAF 없음" };
  });
  for (const L of long) console.log(`  배포 빌드${throttle > 1 ? ` (CPU ${throttle}배)` : ""}: ${L.t}ms 에 ${L.dt}ms | ${L.loaf}`);
  return { long, max: Math.max(...lf.map((x) => x.dt)) };
}

async function live() {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-firstuse-"));
  await build(CLIENT_DIR, dist);
  const stat = await serveStatic(dist, 5302);
  const checks = [];
  try {
    for (const [throttle, n] of [[1, RUNS || 5], [3, RUNS || 3]]) {
      const runs = [];
      for (let i = 0; i < n; i++) runs.push(await liveRun(stat.url, throttle));
      const hit = runs.filter((r) => r.long.length);
      const label = `배포 빌드를 사람처럼 (소총 연사, 권총, 저격총, 칼, 수류탄을 차례로 처음 꺼내 씀${throttle > 1 ? `, CPU ${throttle}배 느리게` : ""})`;
      checks.push({ label: `${label}: ${LONG_MS}ms 넘는 장이 없다 (${n}판)`, ok: hit.length === 0, got: `${hit.length}판에서 걸림 ${hit.flatMap((r) => r.long.map((x) => `${x.t}ms 에 ${x.dt}ms`)).join(", ")} / 가장 긴 장 ${Math.max(...runs.map((r) => r.max)).toFixed(1)}ms` });
    }
  } finally {
    stat.stop();
  }
  return checks;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("firstuse");
  if (PART === "diag") {
    await diag(out);
    console.log(`기록: ${out}`);
  } else {
    const checks = PART === "live" ? await live() : PART === "check" ? [...(await check(out)), ...(await live())] : await check(out);
    console.log(`처음 사용 (${CLIENT_DIR})`);
    console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
    writeFileSync(join(out, `${LABEL}-결과.json`), JSON.stringify(checks, null, 1));
    const failed = checks.filter((c) => !c.ok).length;
    console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 기록: ${out}`);
    exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
  }
}
