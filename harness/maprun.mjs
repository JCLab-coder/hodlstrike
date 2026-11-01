// 게임 안에서 실제로 달린 시간 (기획서 2-2-7). 평면도 검사(mapplan.mjs)는 격자 위의 가장 짧은 길을 달리기 빠르기로 나눠
// '닿는 시간' 을 어림한다. 이 검사는 그 숫자가 게임에서도 맞는지, 배포 빌드를 실제 크롬(화면 없음, 그래픽 카드)에서
// 실제 시계로 띄우고 플레이 프로그램(?play=goto:x,y)에게 달리게 해 재서 견준다.
//
//   두 팀 시작 자리에서 두 지점(장터, 우물터)과 가운데 마당까지, 팀의 다섯 자리 가운데 가장 빠른 자리로 (평면도 검사도
//   팀의 다섯 자리 가운데 가장 가까운 것으로 잰다). 어느 자리가 가장 빠른지는 먼저 Node 로 다 돌려 고른다 (빠르다).
//   닿은 때는 평면도 검사와 같게 '그 네모 안에 처음 들어간 때' 다.
//
//   cd harness && npm run maprun          # 표와 harness-output/maprun-<시각>/결과.json
//   cd harness && npm run maprun -- --no-live   # 실제 크롬 없이 Node 판만 (빠르게 보려고)
//
// 10% 가 넘게 어긋나면 어느 쪽이 틀렸는지 적는다. 2026-11-01 에 처음 재서 알게 된 것: 평면도 검사는 맨몸 달리기
// 빠르기(MOVE.runSpeed)로 나누는데, 게임에서는 처음부터 소총을 들고 있어 무기 무게만큼 느리다 (docs/맵.md 3.3).

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { MOVE } from "../client/src/config.js";
import { WEAPONS } from "../client/src/weapons.js";
import { createNav, isFree, markReach } from "../client/src/bot/nav.js";
import { runHeadless } from "../client/src/bot/headless.js";
import { build, serveStatic } from "./playlive.mjs";
import { exitWith, launchLive, liveGpu, makeOutDir, plan, pointerLockStandIn, ROOT, setPhase, table, VIEWPORT } from "./lib.mjs";

const args = process.argv.slice(2);
const LIVE = !args.includes("--no-live");
const TOL = 0.1; // 평면도 숫자와 이만큼 안으로 같아야 한다 (10%)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = makeOutDir("maprun");

// 갈 곳: 두 지점과 가운데 마당 (평면도의 네모)
const PLACES = [
  { id: "market", name: plan.sites[0].name, rect: plan.sites[0].rect },
  { id: "well", name: plan.sites[1].name, rect: plan.sites[1].rect },
  { id: "mid", name: plan.areas.find((a) => a.id === "mid").name, rect: plan.areas.find((a) => a.id === "mid").rect },
];
const TEAMS = [{ id: "attack", name: "공격", subject: "공격이" }, { id: "defend", name: "수비", subject: "수비가" }];

const nav = markReach(createNav(plan), plan.spawns[0].at);
const reachable = (x, y) => {
  const i = Math.floor(x / 0.25);
  const j = Math.floor(y / 0.25);
  return isFree(nav, i, j) && !!nav.reach[j * nav.nx + i];
};
// 네모 안에서 가운데에 가장 가까운, 걸어 닿는 자리 (네모 가운데가 건물 안일 수 있다: 장터 가게, 마당 물탱크 집)
function aimPointIn(rect) {
  const c = [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2];
  let best = null;
  for (let y = rect[1] + 0.5; y <= rect[3] - 0.5; y += 0.5) {
    for (let x = rect[0] + 0.5; x <= rect[2] - 0.5; x += 0.5) {
      if (!reachable(x, y)) continue;
      const d = Math.hypot(x - c[0], y - c[1]);
      if (!best || d < best.d) best = { at: [x, y], d };
    }
  }
  return best?.at ?? null; // 걸어 닿는 칸이 없으면 null (길이 막힌 판)
}
const inRect = (x, y, r) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];

// Node 로 한 판: 그 자리에서 goto 로 달려 네모에 처음 들어간 때 (초). 못 닿으면 null
function nodeRun(spawnId, place, goal) {
  const r = runHeadless({
    plan,
    goal: `goto:${goal[0]},${goal[1]}`,
    seed: 1,
    spawnId,
    maxTicks: 60 * 120,
    until: (log) => {
      const t = log.ticks.at(-1);
      return !!t && inRect(t[1], t[2], place.rect);
    },
  });
  const t = r.log.ticks.at(-1);
  return t && inRect(t[1], t[2], place.rect) ? (t[0] - r.log.startTick) / 60 : null;
}

// 배포 빌드 한 판: 실제 크롬, 실제 시계. 돌려주는 것은 게임 시계로 잰 초와 실제 시계로 잰 초
async function liveRun(browser, url, spawnId, place, goal) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  try {
    await page.goto(`${url}?play=${encodeURIComponent(`goto:${goal[0]},${goal[1]}`)}&seed=1&spawn=${spawnId}`);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
    const gpu = await liveGpu(page);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => window.__autoplay?.startTick != null, null, { timeout: 30_000 });
    const t0 = Date.now();
    let got = null;
    while (Date.now() - t0 < 120_000 && !got) {
      got = await page.evaluate((rect) => {
        const log = window.__autoplay;
        const hit = log.ticks.find((t) => t[1] >= rect[0] && t[1] <= rect[2] && t[2] >= rect[1] && t[2] <= rect[3]);
        return hit ? { tick: hit[0], startTick: log.startTick, at: [hit[1], hit[2]] } : null;
      }, place.rect);
      if (!got) await sleep(200);
    }
    const real = (Date.now() - t0) / 1000;
    return { gpu, errors, real, seconds: got ? (got.tick - got.startTick) / 60 : null, at: got?.at ?? null };
  } finally {
    await page.close();
  }
}

const rows = [];
const checks = [];
const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
let browser = null;
let stat = null;
try {
  // 1) Node 로 팀마다 가장 빠른 시작 자리를 고른다 (평면도 검사도 팀의 다섯 자리 가운데 가장 가까운 것으로 잰다)
  setPhase("Node 로 가장 빠른 시작 자리 고르기");
  const cases = [];
  for (const team of TEAMS) {
    for (const place of PLACES) {
      const goal = aimPointIn(place.rect);
      if (!goal) {
        cases.push({ team, place, goal: null, spawn: plan.spawns.find((s) => s.team === team.id).id, node: null });
        continue;
      }
      let best = null;
      for (const sp of plan.spawns.filter((s) => s.team === team.id)) {
        const sec = nodeRun(sp.id, place, goal);
        if (sec !== null && (!best || sec < best.node)) best = { spawn: sp.id, node: sec };
      }
      cases.push({ team, place, goal, ...(best ?? { spawn: plan.spawns.find((s) => s.team === team.id).id, node: null }) });
    }
  }

  // 2) 배포 빌드, 실제 크롬, 실제 시계
  if (LIVE) {
    setPhase("배포 빌드 빌드와 띄우기");
    const dist = join(ROOT, "harness-output", "maprun-dist");
    await build(join(ROOT, "client"), dist);
    stat = await serveStatic(dist, 5321);
    browser = await launchLive();
    for (const c of cases) {
      if (!c.goal) continue; // 걸어 닿는 자리가 없다 (일부러 틀린 판)
      setPhase(`${c.team.name} → ${c.place.name}`);
      const r = await liveRun(browser, stat.url, c.spawn, c.place, c.goal);
      Object.assign(c, { live: r.seconds, real: r.real, gpu: r.gpu, errors: r.errors });
    }
  }

  // 3) 평면도 검사의 숫자 (mapplan 이 쓴 표를 읽는다)
  setPhase("평면도 검사와 견주기");
  // 평면도 검사를 한 번 돌려 그 표를 읽는다 (같은 숫자를 두 번 재지 않는다). 그 검사가 떨어져도(일부러 틀린 판)
  // 표는 쓰므로 종료 코드는 보지 않는다
  const { spawnSync } = await import("node:child_process");
  spawnSync(process.execPath, ["mapplan.mjs", "--no-png"], { cwd: import.meta.dirname, stdio: "ignore" });
  const { readdirSync, readFileSync } = await import("node:fs");
  const dirs = readdirSync(join(ROOT, "harness-output")).filter((d) => d.startsWith("mapplan-")).sort();
  const planRows = JSON.parse(readFileSync(join(ROOT, "harness-output", dirs.at(-1), "결과.json"), "utf8")).rows;
  const planSec = (label) => {
    const row = planRows.find((r) => r[0] === label);
    const v = row ? Number(String(row[1]).replace("초", "")) : NaN;
    return Number.isFinite(v) ? v : null; // '닿지 못함' 이면 null
  };
  const labelOf = (c) => `${c.place.name}: ${c.team.subject} 닿는 시간`; // 평면도 검사 표의 줄 이름과 같게

  for (const c of cases) {
    const want = planSec(labelOf(c));
    const got = LIVE ? c.live : c.node;
    const off = want && got ? (got - want) / want : null;
    rows.push([
      `${c.team.name} 시작 → ${c.place.name}`,
      c.spawn,
      want === null ? "-" : `${want.toFixed(1)}초`,
      c.node === null ? "못 닿음" : `${c.node.toFixed(1)}초`,
      c.live == null ? (LIVE && c.goal ? "못 닿음" : "-") : `${c.live.toFixed(1)}초 (실제 시계 ${c.real.toFixed(1)}초)`,
      off === null ? "-" : `${(off * 100).toFixed(1)}%`,
    ]);
    add(`${c.team.name} 시작 → ${c.place.name}: 평면도 ${want === null ? "닿지 못함" : `${want.toFixed(1)}초`}와 ${TOL * 100}% 안`, off !== null && Math.abs(off) <= TOL,
      off !== null ? `${got.toFixed(1)}초 (평면도 ${want.toFixed(1)}초, ${(off * 100).toFixed(1)}%)` : !c.goal ? "걸어 닿는 자리가 없다" : got === null ? "못 닿음" : "평면도 검사에 그 줄이 없다");
  }
  if (LIVE) {
    add("배포 빌드 콘솔 오류 없음", cases.every((c) => (c.errors ?? []).length === 0), cases.flatMap((c) => c.errors ?? []).join(" / ") || 0);
    const gpu = cases.find((c) => c.gpu)?.gpu;
    add("그래픽 카드로 그렸다", !!gpu && !/swiftshader|software/i.test(gpu), gpu ?? "-");
  }
  writeFileSync(join(out, "결과.json"), JSON.stringify({ cases, rows, checks, runSpeed: MOVE.runSpeed, rifle: WEAPONS.rifle.moveSpeedMultiplier }, null, 2));
} finally {
  await browser?.close();
  stat?.stop();
}

console.log(`\n달린 시간 (배포 빌드, 실제 크롬, 실제 시계. 평면도 검사는 소총을 든 달리기 ${(MOVE.runSpeed * (WEAPONS.rifle.moveSpeedMultiplier ?? 1)).toFixed(1)}m/s 로 어림한다)`);
console.log(table(["길", "시작 자리", "평면도 어림", "Node 플레이 프로그램", "배포 빌드 (게임 시계)", "어긋남"], rows));
console.log("");
console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
const bad = checks.filter((c) => !c.ok).length;
console.log(`\n기록: ${out}`);
exitWith(bad ? 1 : 0, `${bad}개가 어긋났다`);
