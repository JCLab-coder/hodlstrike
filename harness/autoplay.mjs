// 클로드 한 판 (편 마무리에서 돈다, docs/하네스.md 29장). 목표는 docs/기획서.md '2-1 더함. 클로드 한 판' 의 표.
// 클로드는 목표만 준다. 플레이 프로그램(client/src/bot/)이 매 틱 보고 판단해 사람과 같은 입력 통로로 키와 마우스를 넣는다.
//   1) 배포 빌드를 화면 없는 크롬에서 실제 시계로 (주소 ?play=목표&seed=씨앗). 마우스를 잠그는 클릭만 하네스가 한다.
//   2) 같은 시드와 목표를 client/src/sim 만으로 Node 에서 (client/src/bot/headless.js): 마우스가 잠긴 틱까지 아무것도 누르지
//      않고 돈 뒤 같은 판단. 두 곳의 틱마다 몸 자리를 견준다. Node 가 실제 시간의 몇 배인지 잰다.
//   3) Node 에서 wander 를 여러 판(기본 300판, 판마다 60초) 돌며 끼임을 찾는다: 이동 키를 누르는데 2초 동안 0.3m 안.
//      찾는 법이 맞는지는 시험용 끼임 자리(샛골목 문을 플레이어가 모르는 닫힌 문짝으로 막은 판)를 찾는지로 본다.
//   4) 내려다본 기록 그림: 평면도 위에 경로(시간 눈금, 팀 색), 쏜 선, 맞힘과 쓰러짐, 수류탄 자리, 오래 머문 곳 열지도.
//      정지 그림(png)과 시간 따라 그려지는 움직이는 그림(webm, 전체 그대로). 경로만 그린 층으로 그림 좌표를 확인한다.
//
//   cd harness && npm run autoplay                       # 모두 (편 마무리)
//   cd harness && npm run autoplay -- --runs 50          # 끼임 찾기 판 수
//   cd harness && npm run autoplay -- --doc              # 그림을 docs/실제화면/ 에도
//   cd harness && npm run autoplay -- --goal goto:12,18 --seed 3   # 다른 목표로 한 판 (그림과 견주기만)

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runHeadless } from "../client/src/bot/headless.js";
import { build, makeVideo, serveStatic } from "./playlive.mjs";
import { exitWith, launchLive, liveGpu, makeOutDir, plan, pointerLockStandIn, registerFrames, ROOT, setPhase, table, VIEWPORT } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const GOAL = opt("--goal", "hunt");
const SEED = Number(opt("--seed", 1));
const RUNS = Number(opt("--runs", 300));
const DOC = args.includes("--doc");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TICK_RATE = 60;

// ------------------------------------------------------------ 기준 (기획서 표)

export function readPlayTargets() {
  const md = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const from = md.indexOf("#### 2-1 더함. 클로드 한 판");
  if (from < 0) throw new Error("기획서에 클로드 한 판 표가 없다");
  const rows = md.slice(from, md.indexOf("**됐다 확인:**", from)).split("\n").filter((l) => l.startsWith("| ")).slice(1);
  const nums = (name) => {
    const row = rows.find((l) => l.split("|")[1].trim() === name);
    if (!row) throw new Error(`기획서 클로드 한 판 표에 '${name}' 줄이 없다`);
    return [...row.split("|")[2].matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  };
  return {
    sameMeters: nums("두 곳의 경로")[0],
    speedUp: nums("Node 빠르기")[0],
    trapMeters: nums("끼임 찾기 확인")[0],
    trapShare: nums("끼임 찾기 확인")[1] / 100,
    picPx: nums("기록 그림")[1],
    picShare: nums("기록 그림")[0] / 100,
    picBackPx: nums("기록 그림")[3],
  };
}

// ------------------------------------------------------------ 끼임 찾기

export const STUCK = { seconds: 2, meters: 0.3, moving: 0.9 };

// 기록(ticks: [틱, x, y, z, yaw, 이동 키, 쏘기, 노린 적])에서 끼임: 이동 키를 누른 틱이 90% 넘고 2초 동안 0.3m 안에서만 움직인
// 구간. 이어진 구간은 하나로. [{ tick, at: [x, y], seconds }]
export function findStuck(ticks) {
  const n = STUCK.seconds * TICK_RATE;
  const out = [];
  for (let i = 0; i + n <= ticks.length; i++) {
    let moving = 0;
    let far = 0;
    const [, x0, y0] = ticks[i];
    for (let k = i; k < i + n; k++) {
      moving += ticks[k][5];
      far = Math.max(far, Math.hypot(ticks[k][1] - x0, ticks[k][2] - y0));
    }
    if (moving >= STUCK.moving * n && far < STUCK.meters) {
      const lastOut = out.at(-1);
      if (lastOut && ticks[i][0] - lastOut.endTick <= 1) {
        lastOut.endTick = ticks[i + n - 1][0];
        lastOut.seconds = +((lastOut.endTick - lastOut.tick) / TICK_RATE).toFixed(2);
      } else out.push({ tick: ticks[i][0], endTick: ticks[i + n - 1][0], at: [+x0.toFixed(2), +y0.toFixed(2)], seconds: STUCK.seconds });
    }
  }
  return out;
}

// 시험용 끼임 자리: 평면도의 병목 하나를 막는, 평면도에 없는 널문. 플레이어는 평면도대로 지나갈 수 있다고 안다.
// 첫 블록에서는 샛골목 문(14, 9)을 문짝으로 막았다. 볕골에는 열린 문이 없어 가장 좁은 병목(시장 골목 끝)을 막는다
const narrowest = [...(plan.chokepoints ?? [])].sort((a, b) => Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1]) - Math.hypot(b.to[0] - b.from[0], b.to[1] - b.from[1]))[0]
  ?? { from: [13.55, 9], to: [14.45, 9] };
const GATE = {
  cx: (narrowest.from[0] + narrowest.to[0]) / 2,
  cy: (narrowest.from[1] + narrowest.to[1]) / 2,
  hx: Math.max(0.05, Math.abs(narrowest.to[0] - narrowest.from[0]) / 2),
  hy: Math.max(0.05, Math.abs(narrowest.to[1] - narrowest.from[1]) / 2),
};
export const TRAP = [{ ...GATE, yaw: 0, zMin: 0, zMax: 2.1, material: "metal" }];
// 기록이 그 자리를 지나갔는지 (널문 너비 안에서 가로지르는 선을 건넜다)
export const crossesGate = (ticks) => {
  const across = GATE.hx > GATE.hy ? 1 : 0; // 1 이면 y 를 건넌다
  const [line, side, half] = across ? [GATE.cy, GATE.cx, GATE.hx] : [GATE.cx, GATE.cy, GATE.hy];
  return ticks.some((t, i) => i && (t[1 + across] - line) * (ticks[i - 1][1 + across] - line) <= 0 && t[1 + across] !== ticks[i - 1][1 + across] && Math.abs(t[2 - across] - side) < half);
};
export const nearTrap = ([x, y]) => Math.min(...TRAP.map((b) => Math.hypot(Math.max(0, Math.abs(x - b.cx) - b.hx), Math.max(0, Math.abs(y - b.cy) - b.hy))));

export function searchStuck(runs, extraBoxes = []) {
  const found = [];
  const per = [];
  const t0 = performance.now();
  let simTicks = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = runHeadless({ plan, goal: "wander", seed, maxTicks: 60 * TICK_RATE, extraBoxes, until: () => false });
    simTicks += r.ticks;
    const st = findStuck(r.log.ticks);
    per.push({ seed, stuck: st, crosses: crossesGate(r.log.ticks) });
    for (const s of st) found.push({ seed, ...s });
  }
  const wall = (performance.now() - t0) / 1000;
  // 1m 칸으로 모은 끼임 자리
  const cells = {};
  for (const f of found) {
    const k = `${Math.floor(f.at[0])},${Math.floor(f.at[1])}`;
    (cells[k] ??= { cell: k, count: 0, runs: new Set(), seconds: 0, at: f.at }).count++;
    cells[k].runs.add(f.seed);
    cells[k].seconds += f.seconds;
  }
  const spots = Object.values(cells).map((c) => ({ cell: c.cell, at: c.at, count: c.count, runs: c.runs.size, seconds: +c.seconds.toFixed(1) })).sort((a, b) => b.runs - a.runs);
  return { found, spots, per, wall, simSeconds: simTicks / TICK_RATE };
}

// ------------------------------------------------------------ 배포 빌드 한 판 (실제 시계)

// 한 판을 지켜보는 가장 긴 시간. 볕골(96m)에서 hunt 로 다섯을 모두 쓰러뜨리는 데 Node 로 189초가 걸린다
// (첫 블록 20m 에서는 42초였다). 넉넉히 300초까지 기다린다
async function browserRun(goal, seed, maxSeconds = plan.size[0] > 40 ? 300 : 180, videoDir = null) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-autoplay-"));
  await build(join(ROOT, "client"), dist);
  const stat = await serveStatic(dist, 5315);
  const browser = await launchLive();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript({ content: `(${pointerLockStandIn})()` });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    // 맵은 게임과 같은 볕골이다 (2-2-7 에서 옮겼다)
    await page.goto(`${stat.url}?play=${encodeURIComponent(goal)}&seed=${seed}`);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
    const gpu = await liveGpu(page);
    // 한 판 동안 크롬이 그린 화면을 한 장도 빼지 않고 받아 영상으로 묶는다 (playlive 와 같은 길)
    let cdp = null;
    const times = [];
    if (videoDir) {
      mkdirSync(join(videoDir, "장"), { recursive: true });
      registerFrames(join(videoDir, "장"), join(videoDir, "한판_화면.webm"));
      cdp = await page.context().newCDPSession(page);
      cdp.on("Page.screencastFrame", async (f) => {
        times.push(f.metadata.timestamp);
        writeFileSync(join(videoDir, "장", String(times.length).padStart(5, "0") + ".jpg"), Buffer.from(f.data, "base64"));
        await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      });
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
    }
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    const t0 = Date.now();
    await page.waitForFunction(() => window.__autoplay?.startTick !== null && window.__autoplay?.startTick !== undefined, null, { timeout: 30_000 });
    while (Date.now() - t0 < maxSeconds * 1000) {
      if (await page.evaluate(() => window.__autoplay.done)) break;
      await sleep(250);
    }
    const realSeconds = (Date.now() - t0) / 1000;
    await sleep(300);
    const log = await page.evaluate(() => window.__autoplay);
    let video = null;
    if (cdp) {
      await cdp.send("Page.stopScreencast");
      await sleep(200);
      await cdp.detach();
      if (times.length) {
        video = join(videoDir, "한판_화면.webm");
        makeVideo(join(videoDir, "장"), times, video);
      }
    }
    return { log, gpu, errors, realSeconds, video, frames: times.length };
  } finally {
    await browser.close();
    stat.stop();
  }
}

// 두 기록의 틱마다 몸 자리 차이 (같은 틱끼리)
function compareLogs(a, b) {
  const byTick = new Map(b.ticks.map((t) => [t[0], t]));
  let worst = 0;
  let worstTick = null;
  let common = 0;
  for (const t of a.ticks) {
    const u = byTick.get(t[0]);
    if (!u) continue;
    common++;
    const d = Math.hypot(t[1] - u[1], t[2] - u[2], t[3] - u[3]);
    if (d > worst) (worst = d), (worstTick = t[0]);
  }
  return { worst: +worst.toFixed(5), worstTick, common, endA: a.ticks.at(-1)?.[0], endB: b.ticks.at(-1)?.[0] };
}

// ------------------------------------------------------------ 내려다본 기록 그림

const S = plan.size[0] > 40 ? 12 : 30; // 1m 당 픽셀 (볕골 96m 는 12, 첫 블록 20m 는 30)
const PAD = 24;
const PANEL = 380;
const [W, H] = plan.size;
const X = (x) => +(PAD + x * S).toFixed(2);
const Y = (y) => +(PAD + (H - y) * S).toFixed(2);
const PLAYER_COLOR = "#23864a"; // 플레이어 경로. 시험 골목의 플레이어는 팀이 없어 두 팀 색과 다른 색 (팀이 생기면 그 팀 색)
const TEAM = { wolf: "#2e6db4", tiger: "#d9822b" };

function planLayer() {
  const out = [];
  out.push(`<rect width="100%" height="100%" fill="#f7f3ea"/>`);
  for (const a of plan.areas) {
    const [x0, y0, x1, y1] = a.rect;
    out.push(`<rect x="${X(x0)}" y="${Y(y1)}" width="${(x1 - x0) * S}" height="${(y1 - y0) * S}" fill="#ece2cc"/>`);
  }
  // 건물 덩어리: 네모로 적은 평면도(buildings)거나 글자 배치(layout, 한 글자가 module 칸)
  for (const b of plan.buildings ?? []) {
    const [x0, y0, x1, y1] = b.rect;
    out.push(`<rect x="${X(x0)}" y="${Y(y1)}" width="${(x1 - x0) * S}" height="${(y1 - y0) * S}" fill="#b8a888"/>`);
  }
  (plan.layout ?? []).forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch !== ".") out.push(`<rect x="${X(c * plan.module)}" y="${Y(H - r * plan.module)}" width="${plan.module * S}" height="${plan.module * S}" fill="#b8a888"/>`);
  }));
  out.push(`<defs><pattern id="roof" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="#6b4f2a22"/><line x1="0" y1="0" x2="0" y2="7" stroke="#6b4f2a" stroke-width="1.5"/></pattern></defs>`);
  for (const c of [...(plan.canopies ?? []), ...(plan.roofs ?? [])]) {
    const [x0, y0, x1, y1] = c.rect;
    out.push(`<rect x="${X(x0)}" y="${Y(y1)}" width="${(x1 - x0) * S}" height="${(y1 - y0) * S}" fill="url(#roof)"/>`);
  }
  for (let v = 0; v <= W; v += 5) out.push(`<line x1="${X(v)}" y1="${Y(0)}" x2="${X(v)}" y2="${Y(H)}" stroke="#00000012"/><text x="${X(v)}" y="${Y(0) + 14}" text-anchor="middle" fill="#8a7d66" font-size="10">${v}</text>`);
  for (let v = 0; v <= H; v += 5) out.push(`<line x1="${X(0)}" y1="${Y(v)}" x2="${X(W)}" y2="${Y(v)}" stroke="#00000012"/><text x="${PAD - 4}" y="${Y(v) + 3}" text-anchor="end" fill="#8a7d66" font-size="10">${v}</text>`);
  for (const c of plan.crates) {
    const s = c.size;
    out.push(`<rect x="${X(c.at[0] - s / 2)}" y="${Y(c.at[1] + s / 2)}" width="${s * S}" height="${s * S}" fill="${c.z ? "#5b3a1e" : "#9a6a3c"}" transform="rotate(${-(c.yaw ?? 0)} ${X(c.at[0])} ${Y(c.at[1])})"/>`);
  }
  for (const w of plan.walls) out.push(`<line x1="${X(w.from[0])}" y1="${Y(w.from[1])}" x2="${X(w.to[0])}" y2="${Y(w.to[1])}" stroke="#4a3b28" stroke-width="3" stroke-linecap="square"/>`);
  for (const d of plan.doors) {
    const [x, y] = d.at;
    const along = plan.walls.find((w) => (w.from[0] === w.to[0] ? Math.abs(w.from[0] - x) < 0.01 : Math.abs(w.from[1] - y) < 0.01));
    const vertical = along && along.from[0] === along.to[0];
    const [dx, dy] = vertical ? [0, 0.45] : [0.45, 0];
    out.push(`<line x1="${X(x - dx)}" y1="${Y(y - dy)}" x2="${X(x + dx)}" y2="${Y(y + dy)}" stroke="${d.kind === "closed" ? "#7d8a93" : "#f7f3ea"}" stroke-width="${d.kind === "closed" ? 5 : 4}"/>`);
  }
  out.push(`<text x="${X(W) - 6}" y="${PAD + 14}" text-anchor="end" font-size="12" fill="#5a4a35">↑ 북</text>`);
  return out;
}

// 그림 하나 (upTo 틱까지). onlyPath 면 경로 선만 (그림 좌표 확인용, 다른 것 없이 같은 자리에)
function playSvg(log, { upTo = Infinity, onlyPath = false, title = "클로드 한 판", note = [] } = {}) {
  const ticks = log.ticks.filter((t) => t[0] <= upTo);
  const width = W * S + 2 * PAD + PANEL;
  const height = H * S + 2 * PAD;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-size="12">`];
  const path = ticks.map((t, i) => `${i ? "L" : "M"}${X(t[1])} ${Y(t[2])}`).join(" ");
  if (onlyPath) {
    out.push(`<rect width="100%" height="100%" fill="#ffffff"/>`);
    out.push(`<path d="${path}" fill="none" stroke="#ff0000" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
    out.push("</svg>");
    return out.join("\n");
  }
  out.push(...planLayer());
  // 오래 머문 곳: 1m 칸마다 머문 시간 (가장 오래 머문 칸을 진하게)
  const dwell = {};
  for (const t of ticks) {
    const k = `${Math.floor(t[1])},${Math.floor(t[2])}`;
    dwell[k] = (dwell[k] ?? 0) + 1;
  }
  const top = Math.max(1, ...Object.values(dwell));
  for (const [k, n] of Object.entries(dwell)) {
    const [cx, cy] = k.split(",").map(Number);
    out.push(`<rect x="${X(cx)}" y="${Y(cy + 1)}" width="${S}" height="${S}" fill="#e0452b" opacity="${(0.08 + 0.55 * Math.sqrt(n / top)).toFixed(3)}"/>`);
  }
  // 군인 (처음 자리, 팀 색)
  for (const t of plan.targets) out.push(`<circle cx="${X(t.at[0])}" cy="${Y(t.at[1])}" r="6" fill="${TEAM[t.team] ?? "#888"}" stroke="#fff" stroke-width="1.5"/><text x="${X(t.at[0]) + 8}" y="${Y(t.at[1]) - 6}" font-size="10" fill="#5a4a35">${t.id.replace("target_", "")}</text>`);
  // 쏜 선
  for (const e of log.events.filter((e) => e.type === "shot" && e.tick <= upTo)) out.push(`<line x1="${X(e.origin[0])}" y1="${Y(e.origin[1])}" x2="${X(e.to[0])}" y2="${Y(e.to[1])}" stroke="#c0392b" stroke-width="0.8" opacity="0.45"/>`);
  // 경로 (시간 눈금 5초마다)
  out.push(`<path d="${path}" fill="none" stroke="${PLAYER_COLOR}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
  const t0 = log.startTick;
  // 눈금 점과 글자: 기본은 점의 오른쪽 아래. 경로가 같은 곳을 다시 지나 앞 글자나 다른 눈금 점과 겹치면 둘레의 다른 자리로
  // 비켜 놓는다 (시간 차례로 놓으니 움직이는 그림에서도 앞 글자는 자리가 바뀌지 않는다). 점을 다 그린 뒤 글자를 그려 점이 글자를
  // 가리지 않는다. 겹침은 그림 검사가 크롬의 실제 글자 상자로 다시 잰다
  const marks = ticks.filter((t) => t[0] > t0 && (t[0] - t0) % (5 * TICK_RATE) === 0).map((t) => ({ sec: (t[0] - t0) / TICK_RATE, cx: X(t[1]), cy: Y(t[2]) }));
  const placed = marks.map((m) => ({ x: m.cx - 4, y: m.cy - 4, w: 8, h: 8 }));
  const labels = [];
  for (const m of marks) {
    const w = 6.5 * String(m.sec).length + 11; // 글자 폭 어림 (숫자 6.5px, '초' 11px, 10px 글꼴)
    const h = 12;
    const spots = [[5, 12], [5, -5], [-w - 5, 12], [-w - 5, -5], [5, 24], [5, -17], [-w - 5, 24], [-w - 5, -17], [8, 3], [-w - 8, 3], [-w / 2, 26], [-w / 2, -18]];
    const boxAt = ([dx, dy]) => ({ x: m.cx + dx - 2, y: m.cy + dy - 10 - 2, w: w + 4, h: h + 4 });
    const hits = (q) => placed.some((o) => q.x < o.x + o.w && o.x < q.x + q.w && q.y < o.y + o.h && o.y < q.y + q.h);
    const at = spots.find((d) => !hits(boxAt(d))) ?? spots[0];
    placed.push(boxAt(at));
    labels.push(`<text class="tick" x="${+(m.cx + at[0]).toFixed(1)}" y="${+(m.cy + at[1]).toFixed(1)}" font-size="10" fill="${PLAYER_COLOR}" stroke="#fff" stroke-width="3" paint-order="stroke">${m.sec}초</text>`);
  }
  for (const m of marks) out.push(`<circle class="tickdot" cx="${m.cx}" cy="${m.cy}" r="3" fill="#fff" stroke="${PLAYER_COLOR}" stroke-width="1.5"/>`);
  out.push(...labels);
  // 맞힘과 쓰러짐 (맞은 군인 자리에)
  for (const e of log.events.filter((e) => e.type === "hit" && e.tick <= upTo)) {
    const t = plan.targets.find((x) => x.id === e.targetId);
    if (!t) continue;
    const [x, y] = [X(t.at[0]), Y(t.at[1])];
    out.push(e.killed ? `<path d="M${x - 9} ${y - 9} L${x + 9} ${y + 9} M${x + 9} ${y - 9} L${x - 9} ${y + 9}" stroke="#111" stroke-width="3"/>` : `<circle cx="${x}" cy="${y}" r="9" fill="none" stroke="#c0392b" stroke-width="1.2"/>`);
  }
  // 수류탄 자리
  // 수류탄: 던진 자리에서 터진 자리까지 점선, 터진 자리에 노란 원 (던진 차례대로 짝짓는다)
  const throws = log.events.filter((e) => e.type === "throw" && e.tick <= upTo);
  const bursts = log.events.filter((e) => e.type === "burst" && e.tick <= upTo && e.at);
  bursts.forEach((e, i) => {
    const t = throws[i];
    if (t) out.push(`<line x1="${X(t.at[0])}" y1="${Y(t.at[1])}" x2="${X(e.at[0])}" y2="${Y(e.at[1])}" stroke="#b7950b" stroke-width="1.5" stroke-dasharray="4 3"/>`);
    out.push(`<circle cx="${X(e.at[0])}" cy="${Y(e.at[1])}" r="10" fill="#f1c40f88" stroke="#b7950b" stroke-width="1.5"/>`);
  });
  // 시작과 지금 자리
  if (ticks.length) {
    out.push(`<circle cx="${X(ticks[0][1])}" cy="${Y(ticks[0][2])}" r="5" fill="#fff" stroke="${PLAYER_COLOR}" stroke-width="2.5"/>`);
    const l = ticks.at(-1);
    out.push(`<circle cx="${X(l[1])}" cy="${Y(l[2])}" r="5" fill="${PLAYER_COLOR}"/>`);
  }
  // 오른쪽 설명
  const px = W * S + 2 * PAD + 8;
  let py = PAD + 4;
  const text = (s, opts = "") => (out.push(`<text x="${px}" y="${py}" ${opts}>${s}</text>`), (py += 17));
  text(title, `font-size="20" font-weight="700" fill="#3b2f20"`);
  text(`${plan.name ?? "맵"} ${W}m × ${H}m`, `fill="#6b5d48"`);
  const lastTick = ticks.at(-1)?.[0] ?? t0;
  text(`목표 ${log.goal}, 씨앗 ${log.seed}, ${((lastTick - t0) / TICK_RATE).toFixed(1)}초`, `fill="#6b5d48"`);
  py += 6;
  const key = (color, label, kind = "line") => {
    out.push(kind === "line" ? `<line x1="${px}" y1="${py - 4}" x2="${px + 22}" y2="${py - 4}" stroke="${color}" stroke-width="3"/>` : kind === "dot" ? `<circle cx="${px + 11}" cy="${py - 4}" r="5" fill="${color}"/>` : `<rect x="${px}" y="${py - 11}" width="22" height="11" fill="${color}"/>`);
    out.push(`<text x="${px + 30}" y="${py}">${label}</text>`);
    py += 17;
  };
  key(PLAYER_COLOR, "플레이어가 간 길 (흰 점은 5초마다, 팀 없음)");
  key("#c0392b", "쏜 선 (맞은 곳까지)");
  key("#e0452b", "오래 머문 곳 (1m 칸, 진할수록 오래)", "box");
  key(TEAM.wolf, "군인 청랑 (처음 자리)", "dot");
  key(TEAM.tiger, "군인 적호 (처음 자리)", "dot");
  key("#111", "쓰러뜨린 군인 (×), 맞힌 군인 (빨간 원)", "line");
  key("#f1c40f", "수류탄이 터진 곳 (점선은 던진 자리에서)", "dot");
  key("url(#roof)", "지붕(차양) 아래", "box");
  py += 8;
  const shots = log.events.filter((e) => e.type === "shot" && e.tick <= upTo).length;
  const kills = new Set(log.events.filter((e) => e.type === "hit" && e.killed && e.tick <= upTo).map((e) => e.targetId)).size;
  text(`쏜 탄 ${shots}발, 던진 수류탄 ${throws.length}, 쓰러뜨린 군인 ${kills}`, `fill="#3b2f20"`);
  for (const n of note) text(n, `fill="#3b2f20" font-size="11.5"`);
  out.push("</svg>");
  return out.join("\n");
}

// 끼임 지도: 시험 골목에서 찾은 끼임(빨강)과 시험용 끼임 자리를 둔 판에서 찾은 끼임(보라), 1m 칸마다 판 수만큼 큰 원
function stuckSvg(real, trap, runs) {
  const width = W * S + 2 * PAD + PANEL;
  const height = H * S + 2 * PAD;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-size="12">`, ...planLayer()];
  const r = (n) => 4 + 14 * Math.sqrt(n / runs);
  for (const b of TRAP) out.push(`<rect x="${X(b.cx - b.hx)}" y="${Y(b.cy + b.hy)}" width="${2 * b.hx * S}" height="${2 * b.hy * S}" fill="#7a3fa0"/>`);
  for (const sp of trap.spots) out.push(`<circle cx="${X(sp.at[0])}" cy="${Y(sp.at[1])}" r="${r(sp.runs).toFixed(1)}" fill="#7a3fa044" stroke="#7a3fa0"/>`);
  for (const sp of real.spots) out.push(`<circle cx="${X(sp.at[0])}" cy="${Y(sp.at[1])}" r="${r(sp.runs).toFixed(1)}" fill="#e0452b66" stroke="#c0392b"/>`);
  for (const t of plan.targets) out.push(`<circle cx="${X(t.at[0])}" cy="${Y(t.at[1])}" r="5" fill="${TEAM[t.team] ?? "#888"}" stroke="#fff"/>`);
  const px = W * S + 2 * PAD + 8;
  let py = PAD + 4;
  const text = (s, opts = "") => (out.push(`<text x="${px}" y="${py}" ${opts}>${s}</text>`), (py += 17));
  text("끼임 찾기", `font-size="20" font-weight="700" fill="#3b2f20"`);
  text(`wander ${runs}판 (판마다 60초), 같은 씨앗으로 두 번`, `fill="#6b5d48"`);
  text(`끼임: 이동 키를 누르는데 ${STUCK.seconds}초 동안 ${STUCK.meters}m 안`, `fill="#6b5d48"`);
  py += 6;
  text(`<tspan fill="#c0392b">●</tspan> ${plan.name} 그대로: 끼임 ${real.found.length}번`);
  text(`<tspan fill="#7a3fa0">●</tspan> 샛골목 문을 모르는 문짝으로 막은 판: ${trap.found.length}번`);
  text(`<tspan fill="#7a3fa0">■</tspan> 시험용 끼임 자리 (플레이어는 모른다)`);
  text("원 크기: 그 1m 칸에서 끼인 판 수", `fill="#6b5d48"`);
  out.push("</svg>");
  return out.join("\n");
}

async function renderPng(browser, svg, file) {
  const [w, h] = svg.match(/width="(\d+)" height="(\d+)"/).slice(1).map(Number);
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
  await page.screenshot({ path: file });
  await page.close();
}

// 눈금 글자끼리 겹치지 않는지: 그림을 크롬에 그려 글자(class="tick")마다 실제 그려진 상자(getBBox)를 받아 둘씩 견준다
async function checkLabels(browser, svg) {
  const page = await browser.newPage();
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
  const box = (sel) => page.evaluate((q) => [...document.querySelectorAll(q)].map((t) => {
    const b = t.getBBox();
    return { text: t.textContent || "점", x: b.x, y: b.y, w: b.width, h: b.height };
  }), sel);
  const boxes = await box("text.tick");
  const dots = await box("circle.tickdot");
  await page.close();
  const meet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const onDots = boxes.filter((a) => dots.some((d) => meet(a, d))).map((a) => a.text);
  const overlaps = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (meet(a, b)) overlaps.push(`${a.text}과 ${b.text}`);
    }
  return { labels: boxes.length, overlaps, onDots };
}

// 그림 좌표 확인: 경로만 그린 층에서 (가) 기록된 자리 마다 1.5px 안에 경로 픽셀이 있는 몫, (나) 경로 픽셀 마다 기록된 길에서 2px
// 안인 몫
function checkPicture(file, log, maxPx, backPx) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 28 });
  const width = W * S + 2 * PAD + PANEL;
  const height = H * S + 2 * PAD;
  const px = r.stdout;
  const red = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const i = (y * width + x) * 3;
    return px[i] > 180 && px[i + 1] < 120 && px[i + 2] < 120;
  };
  let near = 0;
  for (const t of log.ticks) {
    const cx = X(t[1]);
    const cy = Y(t[2]);
    let ok = false;
    for (let y = Math.floor(cy - maxPx); y <= Math.ceil(cy + maxPx) && !ok; y++)
      for (let x = Math.floor(cx - maxPx); x <= Math.ceil(cx + maxPx) && !ok; x++) if (red(x, y) && Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= maxPx + 0.71) ok = true;
    if (ok) near++;
  }
  // 경로 픽셀이 기록된 길(점과 점 사이 선분)에서 떨어진 거리
  const segs = log.ticks.slice(1).map((t, i) => [X(log.ticks[i][1]), Y(log.ticks[i][2]), X(t[1]), Y(t[2])]);
  const distToPath = (x, y) => {
    let best = Infinity;
    for (const [ax, ay, bx, by] of segs) {
      const dx = bx - ax;
      const dy = by - ay;
      const L = dx * dx + dy * dy;
      const u = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0;
      best = Math.min(best, Math.hypot(ax + u * dx - x, ay + u * dy - y));
      if (best < 0.5) break;
    }
    return best;
  };
  let pixels = 0;
  let close = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < W * S + 2 * PAD; x++)
      if (red(x, y)) {
        pixels++;
        if (distToPath(x + 0.5, y + 0.5) <= backPx) close++;
      }
  return { points: log.ticks.length, nearShare: near / log.ticks.length, pixels, closeShare: pixels ? close / pixels : 0 };
}

// 움직이는 그림: 시간 따라 그려지는 장 (sim 0.25초마다, 초당 8장, 실제의 2배 빠르기), 전체 그대로
async function renderMovie(browser, log, file, dir) {
  mkdirSync(dir, { recursive: true });
  registerFrames(dir, file); // 영상을 만든 뒤 끝날 때 지운다
  const step = Math.round(0.25 * TICK_RATE);
  const end = log.ticks.at(-1)[0];
  let n = 0;
  for (let t = log.startTick; t <= end + step; t += step) {
    await renderPng(browser, playSvg(log, { upTo: t }), join(dir, `${String(++n).padStart(5, "0")}.png`));
  }
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-framerate", "8", "-i", join(dir, "%05d.png"), "-c:v", "libvpx-vp9", "-b:v", "800k", "-pix_fmt", "yuv420p", file]);
  if (r.status !== 0) throw new Error(`ffmpeg: ${String(r.stderr).slice(0, 300)}`);
  return n;
}

// ------------------------------------------------------------ 한 판

// 끝나는 길마다 까닭을 찍는다: 단계마다 이름을 두고, 어느 단계에서 오류가 나도 그 이름과 오류를 찍고 실패로 끝낸다
// (2026-10-12 한 번 오류 글 없이 종료 코드 1 로 끝났다. 그때 출력은 표 줄만 거른 것이라 까닭이 찍혔는지 모른다)
let phase = setPhase("시작");
async function main() {
  const out = makeOutDir("autoplay");
  const T = readPlayTargets();
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });

  phase = setPhase("배포 빌드 한 판 (실제 시계)");
  // 1) 배포 빌드, 실제 시계
  const b = await browserRun(GOAL, SEED, undefined, out);
  writeFileSync(join(out, "브라우저-기록.json"), JSON.stringify(b.log));
  add("배포 빌드 콘솔 오류 없음", b.errors.length === 0, b.errors.join(" / ") || 0);
  if (b.video) console.log(`배포 빌드 한 판 영상 ${b.frames}장: ${b.video}`);
  const bTicks = b.log.ticks.length;
  phase = setPhase("Node 로 다시 돌리기");
  // 2) Node, 같은 시드와 목표 (마우스가 잠긴 틱까지 아무것도 누르지 않고)
  const n = runHeadless({ plan, goal: GOAL, seed: SEED, startTick: b.log.startTick, maxTicks: bTicks, until: () => false });
  writeFileSync(join(out, "node-기록.json"), JSON.stringify(n.log));
  const cmp = compareLogs(b.log, n.log);
  add(`두 곳의 경로: 틱마다 몸 자리 차이 ${T.sameMeters}m 안, 끝난 틱이 같다`, cmp.worst <= T.sameMeters && cmp.common === bTicks && b.log.done === n.log.done, `가장 큰 차이 ${cmp.worst}m (틱 ${cmp.worstTick ?? "없음"}), 같은 틱 ${cmp.common}/${bTicks}, 끝 ${cmp.endA}/${cmp.endB}, 마침 ${b.log.done}/${n.log.done}`);
  const bShots = b.log.shotChecks;
  add("속임 없음: 쏜 발마다 쏜 순간 노린 적까지 가리는 것이 없었다 (배포 빌드)", bShots.length > 0 && bShots.every((s) => s.aimed && s.clear), `${bShots.filter((s) => s.aimed && s.clear).length}/${bShots.length}발`);
  if (GOAL === "hunt") {
    const kills = new Set(b.log.kills);
    const stuck = findStuck(b.log.ticks);
    add("클로드 한 판 (배포 빌드, 실제 시계, hunt): 다섯 군인을 모두 쓰러뜨렸다", kills.size === plan.targets.length, `${kills.size} (${[...kills].join(", ")}), ${((b.log.ticks.at(-1)[0] - b.log.startTick) / TICK_RATE).toFixed(1)}초 (실제 ${b.realSeconds.toFixed(1)}초)`);
    add("클로드 한 판: 끼임 0", stuck.length === 0, stuck.length ? JSON.stringify(stuck) : 0);
  }
  phase = setPhase("Node 빠르기");
  // Node 빠르기 (같은 목표 한 판을 길게)
  const sp = runHeadless({ plan, goal: "wander", seed: SEED, maxTicks: 600 * TICK_RATE, until: () => false });
  const speed = sp.ticks / TICK_RATE / (sp.wallMs / 1000);
  add(`Node 빠르기: 실제 시간의 ${T.speedUp}배 넘게`, speed > T.speedUp, `${speed.toFixed(0)}배 (sim ${(sp.ticks / TICK_RATE).toFixed(0)}초를 ${(sp.wallMs / 1000).toFixed(2)}초에)`);

  phase = setPhase("끼임 찾기");
  // 3) 끼임 찾기: 시험 골목 그대로, 그리고 시험용 끼임 자리를 둔 판 (같은 씨앗). 끼임 자리가 없으면 그 문을 지났을 판(같은 씨앗의
  //    시험 골목 판이 문을 지났다)마다 끼임 자리 1.5m 안에서 끼임을 찾았는지 본다. 그 문에 닿기 전까지는 두 판이 똑같다
  const real = searchStuck(RUNS);
  const trap = searchStuck(RUNS, TRAP);
  const passing = trap.per.filter((p) => real.per[p.seed - 1].crosses);
  const caught = passing.filter((p) => p.stuck.some((s) => nearTrap(s.at) <= T.trapMeters));
  add(`끼임 찾기 확인: 시험용 끼임 자리를 ${T.trapMeters}m 안에서 찾는다 (그 문을 지났을 판의 ${T.trapShare * 100}% 넘게)`, passing.length >= 10 && caught.length / passing.length > T.trapShare, `${caught.length}/${passing.length}판 (${((caught.length / Math.max(1, passing.length)) * 100).toFixed(1)}%), 시험 판 ${trap.per.length}`);
  const realNear = real.found.filter((f) => nearTrap(f.at) <= T.trapMeters).length;
  add("끼임 찾기 확인: 끼임 자리가 없는 판에서는 그 자리에서 끼임을 찾지 않는다", realNear === 0, realNear);
  writeFileSync(join(out, "끼임.json"), JSON.stringify({ stuck: STUCK, trap: { spots: trap.spots, passing: passing.length, caught: caught.length }, real: { runs: RUNS, simSeconds: real.simSeconds, wall: real.wall, spots: real.spots, found: real.found } }, null, 1));
  console.log(`${plan.name} wander ${RUNS}판 (sim ${real.simSeconds.toFixed(0)}초, ${real.wall.toFixed(1)}초에): 끼임 ${real.found.length}번`);
  console.log(table(["1m 칸", "자리", "번", "판", "모두 초"], real.spots.slice(0, 15).map((s) => [s.cell, s.at.join(", "), String(s.count), String(s.runs), String(s.seconds)])));

  phase = setPhase("기록 그림");
  // 4) 기록 그림
  const browser = await launchLive();
  try {
    const note = [`배포 빌드(실제 시계)와 Node 의 틱마다 차이 가장 큰 ${cmp.worst}m`, `Node 빠르기 ${speed.toFixed(0)}배`];
    const still = join(out, "한판_내려다봄.png");
    await renderPng(browser, playSvg(b.log, { note }), still);
    writeFileSync(join(out, "한판_내려다봄.svg"), playSvg(b.log, { note }));
    const pathOnly = join(out, "경로만.png");
    await renderPng(browser, playSvg(b.log, { onlyPath: true }), pathOnly);
    const pc = checkPicture(pathOnly, b.log, T.picPx, T.picBackPx);
    add(`기록 그림: 기록된 자리의 ${T.picShare * 100}% 넘게 경로 선에서 ${T.picPx}px 안, 경로 선의 ${T.picShare * 100}% 넘게 기록된 길에서 ${T.picBackPx}px 안`, pc.nearShare > T.picShare && pc.closeShare > T.picShare, `${(pc.nearShare * 100).toFixed(2)}% (${pc.points}점), ${(pc.closeShare * 100).toFixed(2)}% (${pc.pixels}픽셀)`);
    await renderPng(browser, stuckSvg(real, trap, RUNS), join(out, "끼임_지도.png"));
    const lc = await checkLabels(browser, playSvg(b.log, { note }));
    add("기록 그림: 눈금 글자끼리 겹치지 않는다", lc.labels > 0 && lc.overlaps.length === 0, `글자 ${lc.labels}개, 겹친 짝 ${lc.overlaps.length}${lc.overlaps.length ? ` (${lc.overlaps.join(", ")})` : ""}`);
    add("기록 그림: 눈금 글자가 눈금 점에 걸치지 않는다", lc.onDots.length === 0, `걸친 글자 ${lc.onDots.length}${lc.onDots.length ? ` (${lc.onDots.join(", ")})` : ""}`);
    const movie = join(out, "한판_내려다봄.webm");
    const frames = await renderMovie(browser, b.log, movie, join(out, "장"));
    console.log(`움직이는 그림 ${frames}장: ${movie}`);
    if (DOC) {
      const doc = join(ROOT, "docs", "실제화면");
      spawnSync("cp", [still, join(doc, "클로드한판_내려다봄.png")]);
      spawnSync("cp", [movie, join(doc, "클로드한판_내려다봄.webm")]);
      spawnSync("cp", [join(out, "끼임_지도.png"), join(doc, "클로드한판_끼임지도.png")]);
    }
  } finally {
    await browser.close();
  }
  writeFileSync(join(out, "결과.json"), JSON.stringify({ goal: GOAL, seed: SEED, cmp, speed, checks, realSeconds: b.realSeconds }, null, 1));
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 기록: ${out}`);
  exitWith(failed ? 1 : 0, `실패 ${failed}: ${checks.filter((c) => !c.ok).map((c) => c.label).join(", ")}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`${phase} 단계에서 멈췄다: ${e?.stack ?? e}`);
    exitWith(1, `${phase} 단계에서 오류: ${e?.message ?? e}`);
  });
}
