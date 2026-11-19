// 사람 판 (기획서 5-7, docs/하네스.md 54장). 사람이 실제 크롬 한 창(화면 없는 크롬, 그래픽 카드, 실제 시계)으로 배포 빌드를 마우스와 키보드로
// 해 본다: 혼자 연습, 자유 방, 폭탄전 청랑 (첫 공격, 폭탄을 직접 들고 가서 E 로 설치), 폭탄전 적호 (상자 뒤에서 머리만 내놓고 지키다가 직접
// 해체). 금은 docs/봇.md 3.10 의 '사람 판 목표' 표, 셈은 기획서 5-7 의 '정한 것'. 사람 쪽에서 받은 것만 쓴다 (크롬이 받은 소식과 화면의 기록).
//
//   cd harness && npm run humanplay -- --label 고친뒤
//   cd harness && npm run humanplay -- --root <작업 사본> --label 고치기전     # 그 사본의 client 로 만든 배포 빌드와 server
//   cd harness && npm run humanplay -- --seoul --label 서울                     # 배포한 서울 게임 서버와 그 페이지 (수업마다 배포 뒤, 주소는 찍지 않는다)
//   cd harness && npm run humanplay -- --harness-build --label 일부러틀린판      # 하네스 빌드(과녁이 있는 빌드)로: 과녁 줄이 떨어져야 한다
//   cd harness && npm run humanplay -- --bad                                    # 서버 쪽 일부러 틀린 사본 (자유 방에서 서 있는 봇): 서 있기만 한 봇 줄이 떨어져야 한다
//   cd harness && npm run humanplay -- --parts free,tiger --rounds 4            # 몇 판만, 폭탄전 라운드 상한
//   cd harness && npm run humanplay -- --parts direct --slide-e                 # 일부러 틀린 판: 서기 전에 E (같은 팀과 설치 판의 설치를 마친 몫 줄이 떨어져야 한다)
//
// 서버는 배포처럼 시험 자리 길 없이 띄운다 (harness/testseat.mjs 를 끼우지 않는다): hello 의 targets 와 spawn 을 받지 않는 서버다.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { aimAt, BOXES, PLAN, steer, targetOf } from "./bombplay.mjs";
import { atSpawn, isOpen } from "./bomblib.mjs";
import { clearLine } from "../shared/sim/grenade.js";
import { BOMB } from "../shared/rules.js";
import { useUnlisted } from "./unlisted.mjs";
const BOMB_TICKS = BOMB.bombSeconds * 60;

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
// --bad: 서버 쪽만 일부러 틀린 사본 (자유 방의 찾아다니기 한 줄을 지운 봇, 5-6 까지의 꼴). 클라이언트는 지금 판의 배포 빌드. 서 있기만 한 봇 줄이 떨어져야 한다
const BAD = args.includes("--bad");
const LABEL = opt("--label", BAD ? "일부러틀린판_서있는봇" : "지금");
const SEOUL = args.includes("--seoul");
// --slide-e: 일부러 틀린 판 (2026-11-18 까지의 꼴): 설치 자리에서 걷기를 떼자마자 E 를 누르고, 설치가 끊겨 밀리면 다시 걸어 들어간다. 설치를 마친 몫 줄이 떨어져야 한다
const SLIDE_E = args.includes("--slide-e");
const HARNESS_BUILD = args.includes("--harness-build");
// peek: 머리만 내놓기 판 (5-7 둘째 지시, 감독이 정함: 시험 자리 길로 봇 하나를 정한 자리에 세운다. 이 맥의 서버, 서울 판에서도 이 맥에서)
// level: 난이도 판 (5-7 셋째 지시: 시험 자리 길로 봇 하나를 15m 앞에 세우고 사람은 옆으로 나와 서 있는다. 난이도마다 LEVEL_TRIALS 판)
const PARTS = opt("--parts", args.includes("--bad") ? "solo,free" : "solo,free,wolf,tiger,peek,direct,level").split(",");
// 난이도마다 30판 (2026-11-16: 10판에서는 같은 코드의 보통 15m 첫 세 발이 82.8% 와 93.1% 로 금 너비 (60 ~ 85) 만큼 갈렸다)
const LEVEL_TRIALS = Number(opt("--level-trials", 30));
const TEAM_TRIALS = Number(opt("--team-trials", 10));
const PEEK_TRIALS = Number(opt("--peek-trials", 12));
const ROUNDS = Number(opt("--rounds", 7));
const FREE_S = Number(opt("--seconds", 180));
const remote = SEOUL ? await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href) : null;
if (remote) await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
const P = await import(pathToFileURL(join(SRC, "shared", "net", "protocol.js")).href);
const SENS = 0.0022;
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const wrap = (a) => ((a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
const bearing = (a, b) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const PART_NAME = { solo: "혼자 연습", free: "자유 방", wolf: "폭탄전 청랑", tiger: "폭탄전 적호" };

// ------------------------------------------------------------ 금 (docs/봇.md 3.10)
const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const gm = md.match(/<!-- 사람 판 목표 시작 -->([\s\S]*?)<!-- 사람 판 목표 끝 -->/);
if (!gm) throw new Error("docs/봇.md 에 '사람 판 목표' 표가 없다");
const GOLD = {};
for (const [name, key, min, max] of gm[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))) {
  const num = (s) => (s === "-" ? null : Number(s));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
}
const rows = [];
let failed = 0;
function check(key, value, note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}` : g.min !== null ? `${g.min} 이상` : `${g.max} 이하`;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${typeof value === "number" ? +value.toFixed(3) : value}${note ? ` (${note})` : ""}`, gt]);
}

// ------------------------------------------------------------ 맵: 지킬 상자 뒤 자리와 설치 자리
// 적호가 지킬 자리: 장터의 1.2m 상자(위에 쌓은 것이 없는 것)마다, 그 지점의 목 가운데에서 상자 너머 1.25m (상자가 목과 나 사이), 서서 딛고 눈에서
// 목이 보이는 자리. 우물터에는 상자가 없다
const lone = (c) => !(c.z > 0) && !PLAN.crates.some((d) => d !== c && `${d.at}` === `${c.at}`);
const PEEKS = [];
for (const site of PLAN.sites) {
  const r = site.rect;
  const chokes = PLAN.chokepoints.filter((c) => c.site === site.id).map((c) => [(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2]);
  for (const c of PLAN.crates.filter((c) => c.size === 1.2 && lone(c) && c.at[0] > r[0] && c.at[0] < r[2] && c.at[1] > r[1] && c.at[1] < r[3]))
    for (const mid of chokes) {
      const d = [c.at[0] - mid[0], c.at[1] - mid[1]];
      const L = Math.hypot(...d);
      const at = [c.at[0] + (d[0] / L) * 1.25, c.at[1] + (d[1] / L) * 1.25];
      if (isOpen(PLAN, BOXES, at[0], at[1], 0.5) && clearLine(BOXES, [at[0], at[1], 1.7], [mid[0], mid[1], 1.6])) PEEKS.push({ site: site.id, crate: c.id, at, look: bearing(at, mid) });
    }
}
// 혼자 연습과 자유 방의 엄폐 (5-7): 맵의 1.2m 상자마다 16 방향으로 상자 가운데에서 1.25m 의 서서 딛는 자리. 60초 뒤부터 30초마다, 가장 가까운
// 상대 봇 쪽에 상자가 오는 (그 봇 쪽 방향과 가장 반대인) 가까운 상자 뒤 자리에 서서 그쪽을 본다 (머리만 내놓음)
const HIDES = [];
for (const c of PLAN.crates.filter((c) => c.size === 1.2 && lone(c)))
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const at = [c.at[0] + Math.cos(a) * 1.25, c.at[1] + Math.sin(a) * 1.25];
    if (isOpen(PLAN, BOXES, at[0], at[1], 0.5)) HIDES.push({ crate: c.id, c: c.at, at });
  }
// 창턱 (1.1m 의 뚫린 창, 방 안에서 창 0.6m 뒤): 우물터에는 상자가 없다
for (const w of PLAN.windows ?? [])
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const at = [w.at[0] + Math.cos(a) * 0.6, w.at[1] + Math.sin(a) * 0.6];
    if (isOpen(PLAN, BOXES, at[0], at[1], 0.5)) HIDES.push({ crate: w.id, c: w.at, at });
  }
// 낮은 담 (5-7 둘째 지시, 엄폐 장면의 '낮은 담' 과 같은 것): 0.7m 자루 더미와 0.8m 상자. 사람은 그 뒤 0.3 ~ 0.6m 에 앉는다 (몸 1.15m).
// 서 있는 봇의 눈에서 앉은 몸 세 점(0.32, 0.70, 1.02m) 가운데 머리 점만 보이는 자리를 고른다 (1.2m 상자 뒤에 서는 것보다 봇의 눈 높이와
// 거리에 덜 민감하다. 지난 판들에서 1.2m 상자와 창턱으로는 머리만 보인 때가 끝내 나오지 않았다, docs/하네스.md 54장 (사))
const LOWS = [];
{
  const lowCovers = [...PLAN.props.filter((x) => x.kind === "sacks").map((x) => ({ at: x.at, half: 0.3 })), ...PLAN.crates.filter((c) => c.size === 0.8 && lone(c)).map((c) => ({ at: c.at, half: 0.4 }))];
  for (const c of lowCovers)
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const r = c.half + 0.45;
      const at = [c.at[0] + Math.cos(a) * r, c.at[1] + Math.sin(a) * r];
      if (isOpen(PLAN, BOXES, at[0], at[1], 0.45)) LOWS.push({ c: c.at, at });
    }
}
const CROUCH_PTS = [0.5, 1.1, 1.6].map((k) => (k * 1.15) / 1.8);
// 길목 상자 자리 (5-7 둘째 지시): 1.2m 상자 뒤 서는 자리 가운데, 상자 너머로 12m 가 트인 자리 (그 끝이 걸을 곳이고 눈 높이 줄이 트였다).
// 상자 너머 4.3m 보다 먼 서 있는 눈에서는 서 있는 내 다리와 가슴이 상자에 가리고 머리만 보인다 (0.85m 뒤, 상자 1.2m). 봇이 그 길로
// 오면 '머리만 내놓은' 때가 된다
const LANES = [];
for (const h of HIDES) {
  if (!PLAN.crates.some((c) => `${c.at}` === `${h.c}`)) continue; // 창턱은 빼고 상자만
  const u = [h.c[0] - h.at[0], h.c[1] - h.at[1]];
  const L = Math.hypot(...u);
  const far = [h.at[0] + (u[0] / L) * 13, h.at[1] + (u[1] / L) * 13];
  if (isOpen(PLAN, BOXES, far[0], far[1], 0.4) && clearLine(BOXES, [h.at[0], h.at[1], 1.6], [far[0], far[1], 1.6])) LANES.push({ ...h, look: bearing(h.at, far), far });
}
function crouchHeadOnly(at, eye) {
  const v = CROUCH_PTS.map((h) => clearLine(BOXES, eye, [at[0], at[1], h]));
  return !v[0] && !v[1] && v[2];
}
// 낮은 담 뒤 앉을 자리: 그 상대의 지금 눈에서 앉은 내 머리만 보이고, 상대에서 6 ~ 30m, 나에게서 가장 가까운 자리
function lowHeadOnly(me, foe) {
  const eye = [foe.x, foe.y, foe.z + (foe.h ?? 1.8) - 0.1];
  let best = null;
  for (const h of LOWS) {
    const d = dist(h.at, me);
    const df = dist(h.at, [foe.x, foe.y]);
    if (d > 35 || df < 6 || df > 30 || (best && d >= best.d)) continue;
    if (crouchHeadOnly(h.at, eye)) best = { ...h, d, look: bearing(h.at, [foe.x, foe.y]) };
  }
  return best;
}
function headOnlyFrom(at, eye) {
  const v = [0.5, 1.1, 1.6].map((k) => clearLine(BOXES, eye, [at[0], at[1], k]));
  return !v[0] && !v[1] && v[2];
}
// 상자 뒤 자리: 30m 안의 자리 가운데 상자가 그 상대와 나 사이에 오는 가까운 자리 (머리만 보이는지는 내다볼 때 그 상대의 지금 눈으로 본다)
function hideFrom(me, foe) {
  let best = null;
  for (const h of HIDES) {
    if (dist(h.c, me) > 30) continue;
    const u = [h.at[0] - h.c[0], h.at[1] - h.c[1]];
    const v = [h.c[0] - foe.x, h.c[1] - foe.y];
    const cos = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    const score = dist(h.at, me) - cos * 10;
    if (cos > 0.7 && (!best || score < best.score)) best = { ...h, score, look: bearing(h.at, [foe.x, foe.y]) };
  }
  return best;
}
// 머리만 내놓는 상자 뒤 자리: 그 상대(자리에 머무는 상대, 설치 뒤 폭탄을 지키는 봇)의 눈에서 다리와 가슴이 가리고 머리가 보이는 가장 가까운 자리
function hideHeadOnly(me, foe) {
  const eye = [foe.x, foe.y, foe.z + (foe.h ?? 1.8) - 0.1];
  let best = null;
  for (const h of HIDES) {
    const d = dist(h.at, me);
    if (d > 30 || dist(h.at, [foe.x, foe.y]) > 30 || (best && d >= best.d)) continue;
    if (headOnlyFrom(h.at, eye)) best = { ...h, d, look: bearing(h.at, [foe.x, foe.y]) };
  }
  return best;
}
// 설치 자리: 봇의 지도의 설치 자리 (지점마다 넷, 서버의 설치 조건을 넘는다. 5-1)
const MAPM = await import(pathToFileURL(join(ROOT, "shared", "bot", "map.js")).href);
const BOTMAP = MAPM.buildBotMap(PLAN);
// 적호의 숨을 자리 (5-7 둘째 지시, 앞장서 해체하기): 지점마다 그 가운데에서 6 ~ 16m (12 ~ 28m 에서는 같은 팀 봇이 먼저 닿았다), 지점 가운데의 눈 높이 (1.6m) 에서 서 있는 내
// 머리 (1.6m) 가 보이지 않는 걸을 곳 (1m 격자). 가까운 차례
const SAFE = {};
for (const site of PLAN.sites) {
  const c = [(site.rect[0] + site.rect[2]) / 2, (site.rect[1] + site.rect[3]) / 2];
  const list = [];
  for (let gx = Math.floor(c[0] - 16); gx <= c[0] + 16; gx++)
    for (let gy = Math.floor(c[1] - 16); gy <= c[1] + 16; gy++) {
      const d = Math.hypot(gx - c[0], gy - c[1]);
      if (d < 6 || d > 16) continue;
      if (!isOpen(PLAN, BOXES, gx, gy, 0.45)) continue;
      if (clearLine(BOXES, [c[0], c[1], 1.6], [gx, gy, 1.6])) continue;
      if (!MAPM.findRoute(BOTMAP, [gx, gy], c)) continue;
      list.push({ at: [gx, gy], d });
    }
  SAFE[site.id] = list.sort((a, b) => a.d - b.d);
}
const PLANTS = BOTMAP.plants;
// 찾아다닐 자리 (상대가 보이지 않을 때): 지점마다 설치 자리 하나와 시작 자리, 걸을 수 있는 자리만 (위 '찾아다니기')
const ROAM = [...PLAN.sites.map((q) => PLANTS.find((p) => p.site === q.id)?.at).filter(Boolean), ...PLAN.spawns.map((q) => q.at)].map((a) => a.slice(0, 2));
// 봇이 오는 길 위에서 머리만 보이는 상자 뒤 자리 (5-7 둘째 지시): 봇은 들은 총소리 자리로 길 찾기를 따라 온다 (2-6 의 찾아다니기, 같은 findRoute).
// 상자 뒤 자리마다 봇에서 그 자리까지의 길을 찾아, 그 길 위 1m 마다의 점 가운데 그 자리에서 6 ~ 25m 이고 그 점의 선 눈(1.7m)에서 서 있는 내
// 머리만 보이는 점이 있으면 후보. 나에게서 가까운 것
function laneFor(me, foes) {
  let best = null;
  for (const h of HIDES) {
    const dMe = dist(h.at, me);
    if (dMe > 40 || (best && dMe >= best.dMe)) continue;
    for (const f of foes) {
      const route = MAPM.findRoute(BOTMAP, [f.x, f.y], h.at);
      if (!route) continue;
      let hit = null;
      for (let k = 1; k < route.length && !hit; k++) {
        const a = route[k - 1];
        const b = route[k];
        const n = Math.max(1, Math.ceil(dist(a, b)));
        for (let q = 0; q <= n; q++) {
          const pt = [a[0] + ((b[0] - a[0]) * q) / n, a[1] + ((b[1] - a[1]) * q) / n];
          const d = dist(pt, h.at);
          if (d >= 6 && d <= 25 && headOnlyFrom(h.at, [pt[0], pt[1], 1.7])) {
            hit = pt;
            break;
          }
        }
      }
      if (hit) {
        best = { spot: h.at, dMe, look: bearing(h.at, hit), foe: f.id, hit };
        break;
      }
    }
  }
  return best;
}

// ------------------------------------------------------------ 페이지 안 (init script): 받은 소식과 받은 때
function trace() {
  const tr = (window.__hp = { me: null, team: null, r: null, rounds: [], players: [], others: [], snapRt: 0, shots: [], hits: [], welcomes: [], boards: [], opened: 0, closed: 0 });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      tr.opened++;
      this.addEventListener("close", () => tr.closed++);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          const now = Date.now();
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), tr.welcomes.push({ at: now, team: m.team, mode: m.mode, noTargets: !!m.noTargets }), m.round && (tr.r = m.round);
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ at: now, m });
          else if (m.t === "roster") tr.players = m.players;
          else if (m.t === "board") tr.boards.push({ at: now, mine: (m.players ?? []).find((p) => p[0] === tr.me)?.[1] ?? null });
          else if (m.t === "snap") {
            tr.others = m.others ?? [];
            tr.snapRt = m.rt;
            tr.snapAt = performance.now();
            for (const s of m.shots ?? []) tr.shots.push([s[0], s[5], now]);
            for (const h of m.hits ?? []) tr.hits.push([h[0], h[1], h[2], h[6], h[7], now]);
          }
        } catch {}
      });
    }
  };
}
const FRAME_PROBE = `(() => {
  let last = 0; window.__frames = [];
  const f = (t) => { if (last) window.__frames.push(t - last); last = t; requestAnimationFrame(f); };
  requestAnimationFrame(f);
})();`;

// ------------------------------------------------------------ 서버와 크롬
const out = join(makeOutDir("humanplay"), LABEL);
mkdirSync(join(out, "장면"), { recursive: true });
let BASE;
let DIST = null; // 이 맥의 배포 빌드 (머리만 내놓기 판의 시험 자리 서버도 이것을 내준다)
if (SEOUL) BASE = remote.SITE.replace(/\/$/, "");
if (!SEOUL || PARTS.includes("peek") || PARTS.includes("level")) {
  DIST = mkdtempSync(join(tmpdir(), "hodlstrike-humanplay-"));
  const d = DIST;
  onShutdown(() => rmSync(d, { recursive: true, force: true }));
  await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), DIST, {}, { deploy: !HARNESS_BUILD });
}
if (!SEOUL) {
  const dist0 = DIST;
  const statsFile = join(out, "서버기록.jsonl");
  let serverRoot = SRC;
  if (BAD) {
    const { cpSync, symlinkSync } = await import("node:fs");
    serverRoot = join(out, "사본");
    for (const d of ["shared", join("server", "src"), "maps"]) cpSync(join(SRC, d), join(serverRoot, d), { recursive: true });
    cpSync(join(SRC, "server", "package.json"), join(serverRoot, "server", "package.json"));
    symlinkSync(join(SRC, "server", "node_modules"), join(serverRoot, "server", "node_modules"));
    const f = join(serverRoot, "shared", "bot", "mind.js");
    const find = "if (pc.me && !pc.me.dead && !r) return hunt(m, pc);";
    const text = readFileSync(f, "utf8");
    if (!text.includes(find)) throw new Error("일부러 틀린 판: mind.js 에서 바꿀 곳을 찾지 못했다 (검사를 고친다)");
    writeFileSync(f, text.replace(find, "/* 일부러 틀리게 (harness/humanplay.mjs --bad): 자유 방에서 찾아다니지 않는다 */"));
  }
  // 배포처럼: 시험 자리 길(testseat.mjs)을 끼우지 않는다
  const server = spawn(process.execPath, [join(serverRoot, "server", "src", "main.js"), "--static", dist0, "--stats", statsFile], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 20초 안에 듣기 시작하지 않았다")), 20_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
    server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
  });
  BASE = `http://127.0.0.1:${port}`;
}
const browser = await launchLive();
const errors = [];
const record = { label: LABEL, root: SEOUL ? "서울" : SRC, seoul: SEOUL, harnessBuild: HARNESS_BUILD, bad: BAD, parts: {} };

async function openPage(query = "") {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(trace);
  await ctx.addInitScript(FRAME_PROBE);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`${BASE}/${query}`, { timeout: 60_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  return { ctx, page };
}

// ------------------------------------------------------------ 과녁을 켜 보려는 두 길 (배포에서는 켜지지 않아야 한다)
const extraTargets = {};
{
  // (가) 배포 빌드에 ?harness=1&targets=1 을 붙여 혼자 연습
  const { ctx, page } = await openPage("?harness=1&targets=1");
  record.gpu = await liveGpu(page);
  await page.click("#solo");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 15_000 }).catch(() => {});
  await wait(1500);
  extraTargets.query = await page.evaluate(() => (document.body.dataset.targets === undefined ? null : Number(document.body.dataset.targets)));
  // (나) 서버에 hello 로 targets 를 실어 자유 방을 연다 (페이지와 같은 웹소켓 주소)
  extraTargets.hello = await page.evaluate(
    ({ protocol, n }) =>
      new Promise((ok) => {
        const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
        const done = (v) => (ws.close(), ok(v));
        setTimeout(() => done(null), 8000);
        ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol, name: "과녁", create: true, mode: "free", targets: true }));
        ws.onmessage = (e) => {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") (ws.send(JSON.stringify({ t: "bye" })), done(m.noTargets ? 0 : n));
          if (m.t === "error") done(null);
        };
      }),
    { protocol: P.PROTOCOL, n: PLAN.targets.length },
  );
  await ctx.close();
  log(`과녁을 켜 보려는 길: 주소 ${extraTargets.query}, hello ${extraTargets.hello}`);
}

// ------------------------------------------------------------ 한 판
async function playPart(part, partKey = part) {
  const P_ = { part, targets: null, foes: null, eps: [], peeks: [], given: 0, taken: 0, plants: 0, defuses: 0, idle: [], segs: 0, rounds: 0, events: [], notes: [] };
  // 5-7 둘째 지시: 누운 몸, 쓰러뜨림 칸, 라운드 끝 판, 준비의 할 일, 지난 라운드 줄, 공수 바뀜
  Object.assign(P_, { body: { ids: {}, up: 0, samples: 0, ex: [] }, killSamples: [], myKills: [], banner: { end: 0, shown: 0, top: 0 }, task: { n: 0, bad: 0, ex: [] }, lastLine: {}, swap: { shown: 0, bad: 0 }, lows: 0, atLow: 0 });
  record.parts[partKey] = P_;
  const { ctx, page } = await openPage();
  const frameDir = join(out, "장", partKey);
  mkdirSync(frameDir, { recursive: true });
  const cdp = await ctx.newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(frameDir, String(shots.length + 1).padStart(6, "0") + ".jpg");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp * 1000, kept: true });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 720, everyNthFrame: 3 });
  const prune = setInterval(() => {
    const keep = P_.events.map((e) => [e.at - 1500, e.at + 6500]);
    const now = Date.now();
    for (const s of shots) if (s.kept && s.t < now - 15_000 && !keep.some(([a, b]) => s.t >= a && s.t <= b)) (s.kept = false), rmSync(s.file, { force: true });
  }, 10_000);

  // 들어가기: 닉네임, 그 판의 줄
  await page.click("#nick");
  await page.keyboard.type(part === "solo" ? "" : "가람", { delay: 60 });
  const button = { solo: "#solo", free: "#make-room", wolf: "#make-bomb", tiger: "#make-bomb" }[part];
  await page.click(button);
  const inRoom = await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 15_000 }).then(() => true).catch(() => false);
  if (!inRoom) {
    P_.notes.push("방에 들어가지 않았다 (이 빌드의 그 줄은 페이지 안의 혼자 하는 판)");
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await wait(3000);
    // 그 판의 화면 (사람이 보는 첫 장면): 페이지 안의 혼자 하는 판이면 연습 과녁이 서 있다
    await page.screenshot({ path: join(out, "장면", `${part}_방없음.jpg`), type: "jpeg", quality: 80 });
    P_.sheets = [relative(ROOT, join(out, "장면", `${part}_방없음.jpg`))];
    P_.targets = await page.evaluate(() => (document.body.dataset.targets === undefined ? null : Number(document.body.dataset.targets)));
    P_.foes = 0;
    clearInterval(prune);
    await cdp.send("Page.stopScreencast").catch(() => {});
    await ctx.close();
    return P_;
  }
  // 팀: 혼자 연습, 자유 방, 적호 판은 적호 (방 안의 팀 버튼. 폭탄전은 첫 준비 동안)
  const want = part === "wolf" ? "wolf" : "tiger";
  for (let k = 0; k < 6; k++) {
    const team = await page.evaluate(() => window.__hp.team);
    if (team === want) break;
    if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press("Escape");
    await page.click(`#team-${want}`).catch(() => {});
    await wait(800);
  }
  await wait(1500);
  const st0 = await page.evaluate(() => ({ team: window.__hp.team, players: window.__hp.players, welcomes: window.__hp.welcomes, targets: document.body.dataset.targets }));
  P_.team = st0.team;
  P_.foes = st0.players.filter((p) => p.bot && p.team !== st0.team).length;
  P_.roster = st0.players.map((p) => ({ team: p.team, bot: !!p.bot }));
  P_.targets = st0.targets === undefined ? null : Number(st0.targets);
  P_.noTargets = st0.welcomes.at(-1)?.noTargets ?? null;
  log(`${PART_NAME[part]}: 팀 ${st0.team}, 상대 봇 ${P_.foes}, 과녁 ${P_.targets}`);

  // 마우스 잠그기와 시선
  const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  const relock = async () => {
    if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press("Escape");
    await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
    mouse.x = VIEWPORT.width / 2;
    mouse.y = VIEWPORT.height / 2;
  };
  const look = async (dyaw, dpitch) => {
    const dx = Math.max(-220, Math.min(220, -dyaw / SENS));
    const dy = Math.max(-120, Math.min(120, -dpitch / SENS));
    if (mouse.x + dx < 30 || mouse.x + dx > VIEWPORT.width - 30 || mouse.y + dy < 120 || mouse.y + dy > VIEWPORT.height - 120) await relock();
    for (let k = 1; k <= 3; k++) await page.mouse.move(mouse.x + (dx * k) / 3, mouse.y + (dy * k) / 3);
    mouse.x += dx;
    mouse.y += dy;
  };
  const keys = new Set();
  const key = async (code, on) => {
    if (on === keys.has(code)) return;
    on ? (keys.add(code), await page.keyboard.down(code)) : (keys.delete(code), await page.keyboard.up(code));
  };
  const release = async () => {
    for (const c of [...keys]) await key(c, false);
  };
  await relock();

  // 재기: 봇이 나를 볼 수 있었던 토막, 머리만 내놓은 토막, 맞힘, 서 있기만 한 봇
  const t0 = Date.now();
  const cursor = { shots: 0, hits: 0, rounds: 0, boards: 0 };
  const boards = [];
  const eps = new Map(); // 봇 번호 → 열린 토막
  const segs = new Map(); // '봇:라운드나 목숨' → { first, last, x0, y0, maxD, yaw0, ymin, ymax, shots }
  const closeEp = (e) => {
    if (e.last - e.start >= 90 || e.shot !== null) P_.eps.push({ id: e.id, start: e.start, shot: e.shot, len: (e.last - e.start) / 60 });
    if (e.peek) P_.peeks.push({ id: e.id, start: e.peek.start, shot: e.peek.shot });
  };
  const st = { path: null, pathGoal: null, walkFrom: 1.0 };
  let lastShot = 0;
  let eHeld = false;
  let peekIdx = 0;
  let siteIdx = 0;
  let lastRoundKey = null;
  let roundStart = null;
  let firstContact = false;
  let bombGoal = null;
  let lastLog = "";
  const isBot = (id, players) => !!players.find((p) => p.id === id)?.bot;
  for (;;) {
    const s = await page.evaluate((c) => {
      const t = window.__hp;
      const vis = (id) => {
        const e = document.getElementById(id);
        return !!e && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      };
      const end = document.getElementById("round-end");
      let top = null;
      if (vis("round-end")) {
        // 화면 정보 칸은 pointer-events: none 이라 elementFromPoint 가 건너뛴다. 잠깐 모두 받게 하고 그 점의 맨 위 요소를 본다 (그리는 차례)
        const b = end.getBoundingClientRect();
        const st = document.createElement("style");
        st.textContent = "* { pointer-events: auto !important; }";
        document.head.appendChild(st);
        top = !!document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest("#round-end");
        st.remove();
      }
      const screen = { downs: document.body.dataset.downs ?? "", kills: document.getElementById("kills")?.textContent ?? null, killsShown: vis("kills"), banner: vis("round-end"), top, task: vis("task"), taskLine: document.getElementById("task-line")?.textContent ?? "", taskRule: document.getElementById("task-rule")?.textContent ?? "", taskLast: vis("task-last") ? document.getElementById("task-last").textContent : "", waiting: vis("waiting"), swap: vis("swap"), boards: t.boards.slice(c.boards), hint: vis("use-hint") ? document.getElementById("use-hint").textContent : "", prog: vis("use-progress") ? Number(document.getElementById("use-progress").dataset.value) : null, siteHere: vis("site-here") ? document.getElementById("site-here").textContent : "", rtNow: t.snapRt == null || !t.snapAt ? null : t.snapRt + ((performance.now() - t.snapAt) / 1000) * 60 };
      const o = { screen, cam: document.body.dataset.cam, hp: Number(document.getElementById("hp")?.textContent ?? "0"), ammo: document.getElementById("ammo")?.textContent, spec: !!document.body.dataset.spectate && document.getElementById("spectate") && !document.getElementById("spectate").hidden, locked: !!document.pointerLockElement, r: t.r, players: t.players, others: t.others, me: t.me, team: t.team, rt: t.snapRt, shots: t.shots.slice(c.shots), hits: t.hits.slice(c.hits), rounds: t.rounds.slice(c.rounds).map((x) => ({ at: x.at, m: x.m })) };
      return o;
    }, cursor).catch(() => null);
    if (!s) break;
    cursor.shots += s.shots.length;
    cursor.hits += s.hits.length;
    cursor.rounds += s.rounds.length;
    cursor.boards += s.screen.boards.length;
    const now = Date.now();
    const bomb = part === "wolf" || part === "tiger";
    const bomb0 = bomb;
    // 맞힘
    for (const h of s.hits) {
      if (h[0] === s.me && isBot(h[1], s.players)) P_.given++;
      if (h[1] === s.me && isBot(h[0], s.players)) {
        P_.taken++;
        if (P_.taken === 1) P_.events.push({ kind: "처음 맞음", at: h[5] });
      }
    }
    // 5-7 둘째 지시: 화면 쪽 재기
    for (const h of s.hits) if (h[0] === s.me && h[3] && h[1] !== s.me) {
      P_.myKills.push(h[5]);
      if (P_.myKills.length === 1 || (bomb0 && P_.myKills.length === 2)) P_.events.push({ kind: "쓰러뜨림", at: h[5] });
      P_.watch = { until: now + 6000, id: h[1] };
    }
    boards.push(...s.screen.boards);
    if (s.screen.kills !== null) P_.killSamples.push([now, Number(s.screen.kills)]);
    {
      const camTick = Number(s.cam?.split(":")[0] ?? 0);
      for (const d of s.screen.downs.split(";").filter(Boolean)) {
        const [id, ticks, head] = d.split(":");
        if (head === "-") continue;
        const tk = Number(ticks);
        P_.body.ids[`${id}:${Math.round((camTick - tk) / 60)}`] = true;
        P_.body.samples++;
        if (tk >= 60 && Number(head) > 0.9) (P_.body.up++, P_.body.ex.length < 5 && P_.body.ex.push({ id, ticks: tk, head: Number(head) }));
      }
    }
    const r0 = s.r;
    if (bomb0 && r0?.phase === "end" && r0.result) {
      // 사람이 이긴 라운드 (2026-11-18 감독, 재기 전에 더함): 라운드마다 한 번, 끝난 라운드의 이긴 팀이 내 팀인지
      (P_.won ??= {})[r0.round] ??= r0.result.winner === s.team;
      P_.banner.end++;
      if (s.screen.banner) (P_.banner.shown++, s.screen.top && P_.banner.top++);
      if (!P_.endShot) (P_.endShot = true), P_.events.push({ kind: "라운드 끝", at: now });
    }
    if (bomb0 && r0?.phase === "prep" && !s.screen.waiting) {
      P_.task.n++;
      const side = s.team === r0.attack ? "공격:" : "수비:";
      // 소식을 받은 장과 그린 장 사이 (준비가 막 열린 장) 를 빼려고 두 장 내리 틀린 것만 센다
      const bad = !s.screen.task || !s.screen.taskLine.startsWith(side) || !s.screen.taskRule.includes(`${BOMB.winRounds}라운드`);
      if (bad && P_.task.prevBad) (P_.task.bad++, P_.task.ex.length < 3 && P_.task.ex.push({ round: r0.round, line: s.screen.taskLine, task: s.screen.task }));
      P_.task.prevBad = bad;
      if (r0.round >= 2) {
        const L = (P_.lastLine[r0.round] ??= { seen: false, n: 0 });
        L.n++;
        L.seen ||= s.screen.taskLast.startsWith("지난 라운드");
      }
      if (!P_.prepShot) (P_.prepShot = true), P_.events.push({ kind: "준비", at: now });
    }
    if (bomb0) {
      const swapTime = r0?.phase === "prep" && r0.round === BOMB.halfRounds + 1;
      if (s.screen.swap && swapTime) {
        if (!P_.swap.shown) P_.events.push({ kind: "공수 바뀜", at: now });
        P_.swap.shown++;
      }
      if (s.screen.swap && !swapTime) P_.swap.bad++;
    }
    // 지점 이름 (5-7 셋째 지시): 산 몸으로 지점 네모 안에 선 장에 그 이름이 보이는가, 밖에서 칸이 보이는가 (가장자리 0.3m 는 빼고)
    if (bomb0 && r0 && s.hp > 0 && s.cam && !s.spec) {
      const [, cx, cy] = s.cam.split(":").map(Number);
      const inSite = PLAN.sites.find((q) => cx > q.rect[0] + 0.3 && cy > q.rect[1] + 0.3 && cx < q.rect[2] - 0.3 && cy < q.rect[3] - 0.3);
      const outSite = !PLAN.sites.some((q) => cx > q.rect[0] - 0.3 && cy > q.rect[1] - 0.3 && cx < q.rect[2] + 0.3 && cy < q.rect[3] + 0.3);
      P_.site ??= { inN: 0, inOk: 0, out: 0, outN: 0, ex: [] };
      if (inSite) (P_.site.inN++, s.screen.siteHere.includes(inSite.name) ? P_.site.inOk++ : P_.site.ex.length < 3 && P_.site.ex.push(`${inSite.name} 안인데 '${s.screen.siteHere}'`));
      if (outSite) (P_.site.outN++, s.screen.siteHere && (P_.site.out++, P_.site.ex.length < 3 && P_.site.ex.push(`밖인데 '${s.screen.siteHere}'`)));
    }
    // 해체 안내와 진행 막대 (적호 판): 수비, 설치됨, 폭탄 1.5m 안, 싸움, 산 몸일 때만 안내 (바뀌는 두 장 사이는 빼고)
    if (part === "tiger" && r0) {
      const camA = s.cam?.split(":").map(Number);
      const b = r0.bomb;
      const okHint = !!camA && r0.phase === "fight" && !r0.result && r0.planted != null && s.team !== r0.attack && s.hp > 0 && !!b?.at && dist([camA[1], camA[2]], b.at) <= BOMB.defuseReach;
      if (s.screen.hint.includes("해체") && !okHint && P_.prevHintBad) P_.hintBad = (P_.hintBad ?? 0) + 1;
      P_.prevHintBad = s.screen.hint.includes("해체") && !okHint;
      P_.hintChecked = (P_.hintChecked ?? 0) + 1;
      if (s.screen.prog !== null && b?.defusing?.id === s.me && s.screen.rtNow !== null) {
        const want = Math.max(0, Math.min(100, ((s.screen.rtNow - b.defusing.since) / (BOMB.defuseSeconds * 60)) * 100));
        P_.progDiff = Math.max(P_.progDiff ?? 0, Math.abs(s.screen.prog - want));
        P_.progN = (P_.progN ?? 0) + 1;
      }
    }
    // 설치와 해체 (설치된 소식 바로 앞의 planting, 해체로 끝난 소식 바로 앞의 defusing 이 나)
    for (const x of s.rounds) {
      const a = P_.prev;
      const b = x.m;
      if (a && b.planted != null && a.planted == null && a.bomb?.planting?.id === s.me) P_.plants++;
      // 적호 판: 설치된 때 내가 살아 있었는지와 폭탄까지 거리, 해체로 끝난 라운드에 누가 풀었는지 (진단)
      if (part === "tiger" && a && b.planted != null && a.planted == null && b.bomb?.at) {
        const c = s.cam?.split(":").map(Number);
        (P_.plantSeen ??= []).push({ round: b.round, alive: s.hp > 0, dist: c ? +dist([c[1], c[2]], b.bomb.at).toFixed(1) : null });
      }
      if (part === "tiger" && a && b.result?.reason === "defused" && !a.result) (P_.defusedBy ??= []).push({ round: b.round, me: a.bomb?.defusing?.id === s.me, alive: s.hp > 0 });
      if (a && b.result?.reason === "defused" && !a.result && a.bomb?.defusing?.id === s.me) P_.defuses++;
      if (b.bomb?.planting?.id === s.me && !(a?.bomb?.planting?.id === s.me)) P_.events.push({ kind: "설치 시작", at: x.at });
      if (b.bomb?.defusing?.id === s.me && !(a?.bomb?.defusing?.id === s.me)) P_.events.push({ kind: "해체 시작", at: x.at });
      P_.prev = b;
    }
    const r = s.r;
    const fight = !bomb || r?.phase === "fight";
    const phaseKey = bomb ? `${r?.round}:${r?.phase}` : "free";
    if (bomb && phaseKey !== lastLog) (lastLog = phaseKey), log(`${PART_NAME[part]} ${r?.round}라운드 ${r?.phase} ${JSON.stringify(r?.score ?? {})}${r?.result ? ` ${r.result.reason}` : ""} (설치 ${P_.plants}, 해체 ${P_.defuses})`);
    // 끝내기
    const elapsed = (now - t0) / 1000;
    if (!bomb && elapsed > FREE_S) break;
    if (bomb) {
      const rk = `${r?.round}:${r?.since}`;
      if (r?.phase === "prep" && rk !== lastRoundKey) {
        if (lastRoundKey !== null) P_.rounds++;
        lastRoundKey = rk;
        siteIdx++;
        peekIdx++;
        bombGoal = null;
        st.path = null;
      }
      // 청랑 판은 공수가 바뀌는 라운드(halfRounds + 1)의 준비까지 (공수 바뀜 알림을 본다, 5-7 둘째 지시), 적호 판은 해체하면 (적호가 수비인
      // halfRounds 라운드까지)
      if (part === "wolf") {
        if (r?.phase === "prep" && r.round === BOMB.halfRounds + 1) P_.swapSeenAt ??= now;
        if (P_.swapSeenAt && now - P_.swapSeenAt > 4000) break;
      } else {
        const enough = P_.defuses >= 1 && P_.rounds >= 2;
        if (r?.phase === "prep" && (P_.rounds >= ROUNDS || enough)) break;
      }
      if (elapsed > 20 * 60 || r?.phase === "over") break;
    }
    if (!s.locked) await relock();
    const cam = s.cam?.split(":").map(Number);
    const alive = s.hp > 0 && !s.spec && !!cam;
    // 목숨 번호 (다시 태어나면 길목 상자 자리를 다시 고른다)
    if (alive && P_.wasDead) P_.lifeKey = (P_.lifeKey ?? 0) + 1;
    P_.wasDead = !alive;
    if (!alive || !fight) {
      await release();
      eHeld = false;
      await wait(100);
      continue;
    }
    const [, x, y, z, yaw, pitch] = cam;
    const eye = [x, y, z];
    // 내 빠르기 (화면의 시점 자리, 앞 표본과의 차. 설치 E 는 선 뒤에 누른다)
    const speed = P_.lastCam && now > P_.lastCam.t ? Math.hypot(x - P_.lastCam.x, y - P_.lastCam.y) / ((now - P_.lastCam.t) / 1000) : 0;
    P_.lastCam = { x, y, t: now };
    // 내 몸: 앉기 키를 누르고 있으면 앉은 몸 (눈 1.05m, 몸 1.15m), 아니면 선 몸 (1.7m, 1.8m)
    const sitting = keys.has("KeyC");
    const feet = z - (sitting ? 1.05 : 1.7);
    const myH = sitting ? 1.15 : 1.8;
    const others = s.others.map((a) => ({ id: a[0], team: a[1] ? "tiger" : "wolf", x: a[2], y: a[3], z: a[4], yaw: a[5], pitch: a[6], h: a[7], dead: !!(a[8] & 1), life: a[10] }));
    const enemies = others.filter((o) => o.team !== s.team && !o.dead && isBot(o.id, s.players));
    // 찾아다니기 (2026-11-19 5-8 에서 더함): 서버가 벽 너머 상대 자리를 빼게 되어, snap 에 보이는 상대가 없으면 갈 곳이 없어 서 있기만 했다
    // (처음 값: 혼자 연습과 자유 방에서 내가 봇을 맞힌 발 0, 봇이 나를 맞힌 발 0). 사람처럼 마지막으로 본 자리로 가고, 거기에도 없으면
    // 지점과 시작 자리를 차례로 돈다
    if (enemies.length) {
      const nf = enemies.slice().sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y]))[0];
      P_.lastFoe = { at: [nf.x, nf.y], t: now };
    }
    const hunt = () => {
      if (P_.lastFoe && now - P_.lastFoe.t < 8000 && dist(P_.lastFoe.at, [x, y]) > 1.5) return P_.lastFoe.at;
      P_.lastFoe = null;
      P_.roam = P_.roam ?? { i: Math.floor(Math.random() * ROAM.length), t: now };
      if (dist(ROAM[P_.roam.i], [x, y]) < 2 || now - P_.roam.t > 25_000) P_.roam = { i: (P_.roam.i + 1) % ROAM.length, t: now };
      return ROAM[P_.roam.i];
    };
    // 봇의 눈 (5-2 와 같은 셈): 시야 가로 107.5도, 세로 75도, 40m, 탄 판정 선. 내 몸 세 점 (선 몸)
    for (const e of enemies) {
      const ey = [e.x, e.y, e.z + e.h - 0.1];
      const sy = Math.sin(e.yaw);
      const cy = Math.cos(e.yaw);
      const sp = Math.sin(e.pitch);
      const cp = Math.cos(e.pitch);
      const vis = [0.5, 1.1, 1.6].map((k) => {
        const v = [x - ey[0], y - ey[1], feet + (k * myH) / 1.8 - ey[2]];
        if (Math.hypot(...v) > 40) return false;
        const zz = v[0] * -sy * cp + v[1] * cy * cp + v[2] * sp;
        if (zz <= 0 || Math.abs(v[0] * cy + v[1] * sy) > zz * Math.tan((107.5 / 2) * (Math.PI / 180)) || Math.abs(v[0] * sy * sp - v[1] * cy * sp + v[2] * cp) > zz * Math.tan((75 / 2) * (Math.PI / 180))) return false;
        return clearLine(BOXES, ey, [x, y, feet + (k * myH) / 1.8]);
      });
      let ep = eps.get(e.id);
      if (vis.some(Boolean)) {
        if (!ep || s.rt - ep.last > 30) {
          if (ep) closeEp(ep);
          ep = { id: e.id, start: s.rt, last: s.rt, shot: null, head: null, peek: null };
          eps.set(e.id, ep);
          if (!firstContact) (firstContact = true), P_.events.push({ kind: "처음 마주침", at: now });
        }
        ep.last = s.rt;
        const headOnly = !vis[0] && !vis[1] && vis[2];
        P_.visSamples = P_.visSamples ?? {};
        P_.visSamples[vis.map((v) => (v ? 1 : 0)).join("")] = (P_.visSamples[vis.map((v) => (v ? 1 : 0)).join("")] ?? 0) + 1;
        if (headOnly) {
          if (!ep.head || s.rt - ep.head.last > 6) ep.head = { start: s.rt, last: s.rt };
          ep.head.last = s.rt;
          if (!ep.peek && ep.head.last - ep.head.start >= 60) (ep.peek = { start: ep.head.start, shot: null }), P_.peeks.length < 6 && P_.events.push({ kind: "머리만 내놓음", at: now });
        }
      }
      // 서 있기만 한 봇: 폭탄전은 라운드의 싸움마다, 자유 방과 혼자 연습은 목숨마다
      const sk = `${e.id}:${bomb ? r?.round : e.life}`;
      let sg = segs.get(sk);
      if (!sg) segs.set(sk, (sg = { id: e.id, first: s.rt, last: s.rt, x0: e.x, y0: e.y, maxD: 0, yaw0: e.yaw, ymin: 0, ymax: 0, shots: 0 }));
      sg.last = s.rt;
      sg.maxD = Math.max(sg.maxD, Math.hypot(e.x - sg.x0, e.y - sg.y0));
      const dy = wrap(e.yaw - sg.yaw0);
      sg.ymin = Math.min(sg.ymin, dy);
      sg.ymax = Math.max(sg.ymax, dy);
    }
    for (const [id, rt] of s.shots) {
      const ep = eps.get(id);
      if (ep && rt >= ep.start && rt <= ep.last + 30) {
        if (ep.shot === null) ep.shot = rt;
        if (ep.peek && ep.peek.shot === null && rt >= ep.peek.start) ep.peek.shot = rt;
        // 머리만 내놓은 동안 쏜 발: 1초가 되기 전이어도 토막으로 센다 (고친 봇은 0.5초 남짓에 머리를 맞혀 1초 넘게 이어지지 않는다)
        if (!ep.peek && ep.head && rt >= ep.head.start && rt <= ep.head.last + 6) (ep.peek = { start: ep.head.start, shot: rt }), P_.peeks.length < 6 && P_.events.push({ kind: "머리만 내놓음", at: now });
      }
      for (const [k, sg] of segs) if (sg.id === id && rt >= sg.first - 5 && rt <= sg.last + 30) sg.shots++;
    }
    for (const [id, ep] of eps) if (s.rt - ep.last > 30) (closeEp(ep), eps.delete(id));

    // ---------------- 사람의 손
    if (s.ammo === "0") await page.keyboard.press("KeyR");
    const me = s.me;
    const myBomb = r?.bomb;
    const busy = myBomb?.planting?.id === me || myBomb?.defusing?.id === me;
    const { target } = targetOf(s.team, s.players, others, eye);
    // 혼자 연습과 자유 방에서 머리만 내놓을 상자 자리를 골랐으면 그 자리에 닿을 때까지는 쏘지 않고 간다 (엄폐물로 먼저 뛰어든다, 5-7 둘째 지시)
    const toCover = !bomb && P_.near && !P_.near.none && dist([x, y], P_.near.spot) > 0.3;
    // 적호 판에서 설치되면 앞장서서 폭탄으로 곧장 간다: 6m 안의 상대가 아니면 서서 쏘지 않는다 (같은 팀 봇이 먼저 해체하던 일, 5-7 둘째 지시)
    // (지키는 상대가 폭탄 12m 안에 없을 때만. 있으면 싸우며 간다)
    const toBomb = part === "tiger" && r?.planted != null && !!myBomb?.at && dist([x, y], myBomb.at) > 1.0 && !enemies.some((e) => dist([e.x, e.y], myBomb.at) < 12);
    const fightNow = target && Math.hypot(target.x - x, target.y - y) < (toBomb ? 6 : 35) && !busy && !toCover;
    if (fightNow) {
      await key("KeyW", false);
      if (eHeld) (await key("KeyE", false), (eHeld = false));
      const a = aimAt(eye, target);
      const dyaw = wrap(a.yaw - yaw);
      const dp = a.pitch - pitch;
      if (Math.abs(dyaw) > 0.03 || Math.abs(dp) > 0.04) await look(dyaw, dp);
      else if (now - lastShot > 220) {
        lastShot = now;
        await page.mouse.down();
        await wait(30);
        await page.mouse.up();
      }
      await wait(25);
      continue;
    }
    // 쓰러뜨린 몸을 6초 본다 (누운 몸 사진, 5-7 둘째 지시): 싸울 상대가 없을 때만
    if (P_.watch?.until > now) {
      const v = others.find((o) => o.id === P_.watch.id);
      if (v && v.dead && dist([v.x, v.y], [x, y]) < 40) {
        await key("KeyW", false);
        const a = { yaw: bearing([x, y], [v.x, v.y]), pitch: Math.atan2(v.z + 0.2 - z, Math.max(0.5, dist([v.x, v.y], [x, y]))) };
        const dyaw = wrap(a.yaw - yaw);
        const dp = a.pitch - pitch;
        if (Math.abs(dyaw) > 0.04 || Math.abs(dp) > 0.05) await look(dyaw, dp);
        await wait(60);
        continue;
      }
    }
    // 갈 곳과 할 일
    let goal = null;
    let faceYaw = null;
    let facePitch = 0;
    let useE = false;
    let lowHold = false;
    if (!bomb) {
      const near = enemies.sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y]))[0];
      // 20초 뒤부터 (5-7 둘째 지시, 일부러 머리만 내놓기): 가까운 길목 상자 뒤 자리로 가서 앉아 숨고 (상자 너머를 본다), 4초마다
      // 하늘로 한 발 쏘아 봇을 꾀고, 30m 안 상대 봇의 지금 눈에서 서 있는 내 머리만 보이면 2.5초 일어서서 그쪽을 본다. 다시 태어나면 다시 고른다
      // 길목 상자 뒤에 숨어 기다리기는 봇이 거의 오지 않아 (판마다 3,400장 넘게 앉아 토막 1 ~ 2) 쓰지 않는다. 찾아다니다가 봇이 6 ~ 30m 에 있으면 아래 '가까운 상자'
      if (false) {
        const lane = LANES.filter((h) => dist(h.at, [x, y]) < 60).sort((a, b) => dist(a.at, [x, y]) - dist(b.at, [x, y]))[0];
        P_.low = lane ? { spot: lane.at, look: lane.look, at: now, life: P_.lifeKey } : { at: now, none: true, life: P_.lifeKey };
        if (lane) P_.lows++;
      }
      // 봇이 오는 길 위에서 머리만 보이는 상자 뒤 자리 (laneFor). 고른 자리는 다시 태어날 때까지 지키고, 없으면 3초마다 다시
      if (elapsed > 20 && enemies.length && (!P_.near || P_.near.life !== P_.lifeKey || (P_.near.none && now - P_.near.at > 3000))) {
        const foes = enemies.slice().sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y])).slice(0, 3);
        const c = laneFor([x, y], foes);
        P_.near = c ? { ...c, at: now, life: P_.lifeKey } : { at: now, none: true, life: P_.lifeKey };
        if (c) P_.nearPicks = (P_.nearPicks ?? 0) + 1;
      }
      const spot = P_.near && !P_.near.none ? P_.near.spot : P_.low && !P_.low.none ? P_.low.spot : null;
      if (spot && elapsed > 20) {
        if (dist([x, y], spot) > 0.3) goal = spot;
        else {
          lowHold = !(P_.near && !P_.near.none);
          // 그 자리에서: 40m 안 봇 가운데 서 있는 내 가슴까지 보는 봇이 있으면 앉아 숨고, 머리만 보는 봇만 있으면 일어선다 (머리만 내놓음),
          // 아무도 안 보면 앉아 기다린다
          if (!lowHold) {
            let head = false;
            let more = false;
            for (const e of enemies) {
              if (dist([e.x, e.y], [x, y]) > 40) continue;
              const v = [0.5, 1.1, 1.6].map((q) => clearLine(BOXES, [e.x, e.y, e.z + (e.h ?? 1.8) - 0.1], [x, y, q]));
              if (v[0] || v[1]) more = true;
              else if (v[2]) head = true;
            }
            P_.standUp = head && !more;
            if (P_.standUp) P_.standN = (P_.standN ?? 0) + 1;
          }
          P_.atLow++;
          faceYaw = P_.near && !P_.near.none ? P_.near.look : P_.low.look;
          // 3초마다 하늘로 한 발 (봇을 부른다). 보이는 봇이 없을 때만
          if (P_.near && !P_.near.none && !target && now - (P_.lureAt ?? 0) > 3000) {
            P_.lureAt = now;
            P_.lures = (P_.lures ?? 0) + 1;
            P_.lureShot = true;
          }
        }
      } else goal = near ? [near.x, near.y] : hunt();
    } else if (part === "wolf") {
      if (r.planted == null && myBomb?.carrier === me) {
        // 고른 지점의 설치 자리 (라운드마다 지점을 바꾼다)
        if (!bombGoal) {
          const sites = PLAN.sites.map((q) => q.id);
          const site = sites[siteIdx % sites.length];
          bombGoal = PLANTS.filter((p) => p.site === site)[0]?.at ?? PLANTS[0].at;
        }
        goal = bombGoal;
        // 설치 자리에 닿으면 (0.35m 안) 그 라운드에는 1m 안이면 걷지 않고 E (2026-11-18: 설치가 끊겨 0.35m 밖으로 밀리면 다시 걸어 들어가 미끄러지며 E 를
        // 눌러 또 끊기기를 되풀이했다)
        const rk = `${r.round}:${r.attack}`;
        if (dist([x, y], goal) < 0.35) P_.atPlant = rk;
        if (dist([x, y], goal) < 0.35 || (!SLIDE_E && P_.atPlant === rk && dist([x, y], goal) < 1.0)) (useE = true), (goal = null);
      } else if (r.planted != null && myBomb?.at) {
        goal = dist([x, y], myBomb.at) > 4 ? myBomb.at.slice(0, 2) : null;
      } else if (myBomb?.dropped?.at) goal = myBomb.dropped.at.slice(0, 2);
      else {
        const near = enemies.sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y]))[0];
        goal = near ? [near.x, near.y] : hunt();
      }
    } else {
      P_.hiding = false;
      // 설치 뒤: 폭탄 12m 안에 산 상대가 있고 폭탄 시계가 15초 넘게 남았으면 기다리며 (머리만 내놓는 상자 뒤에서) 싸우고, 없어지면 들어가 해체
      const left = r.planted != null ? (r.planted + BOMB_TICKS - s.rt) / 60 : null;
      const guards = r.planted != null && myBomb?.at ? enemies.filter((e) => dist([e.x, e.y], myBomb.at) < 12) : [];
      const near = enemies.sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y]))[0];
      // 지키는 봇이 둘 넘거나, 이 라운드에 아직 내다보지 않았으면 기다린다 (한 번 내다본 뒤에는 하나 남짓이면 들어간다)
      const peeked = P_.peekRound === r.round && P_.peekAt && now - P_.peekAt > 2500;
      // 5-7 둘째 지시: 앞장선다. 같은 팀 봇보다 먼저 해체하러 가도록, 지키는 봇이 셋 이상일 때만 기다린다 (서울 판에서 기다리는 동안 같은 팀 봇이
      // 넷 라운드를 먼저 해체했다)
      // 지키는 상대가 둘 이상이고 폭탄 시계가 12초 넘게 남았으면 숨은 자리에 앉아 기다린다 (같은 팀 봇이 싸우는 동안. 설치될 때 내가 쓰러져 있던 일이
      // 14번 가운데 13번, 곧장 달려가면 지키는 상대에게 쓰러졌다)
      const holdBack = r.planted != null && myBomb?.at && guards.length > 1 && left > 12 && !busy;
      if (r.planted != null && myBomb?.at && !holdBack) {
        const b = myBomb.at;
        if (dist([x, y], b) < 1.0) {
          useE = true;
          faceYaw = bearing([x, y], b);
          facePitch = Math.atan2((b[2] ?? 0) + 0.1 - z, Math.max(0.3, dist([x, y], b)));
        } else goal = b.slice(0, 2);
      } else {
        // 설치 전 (와 설치 뒤 기다림): 가장 가까운 상대 봇에게 머리만 내놓는 상자 뒤 자리 (3초마다 다시 본다), 없으면 장터의 지킬 자리
        P_.hide = null;
        if (holdBack) (P_.hiding = true), (P_.held = (P_.held ?? 0) + 1);
        // 앞장서기 (5-7 둘째 지시): 설치 전에는 상대들(산 상대 봇)의 가운데에서 가까운 지점의 설치 자리 둘레에서 기다린다. 설치되면 가장 가까이 있다
        let pk = holdBack ? { at: [x, y], look: bearing([x, y], myBomb.at) } : PEEKS[peekIdx % PEEKS.length];
        if (!holdBack && r.planted == null && enemies.length) {
          const cx = enemies.reduce((t, e) => t + e.x, 0) / enemies.length;
          const cy = enemies.reduce((t, e) => t + e.y, 0) / enemies.length;
          const site = PLAN.sites.slice().sort((p1, p2) => dist([cx, cy], [(p1.rect[0] + p1.rect[2]) / 2, (p1.rect[1] + p1.rect[3]) / 2]) - dist([cx, cy], [(p2.rect[0] + p2.rect[2]) / 2, (p2.rect[1] + p2.rect[3]) / 2]))[0];
          const spots = PLANTS.filter((q) => q.site === site.id);
          const mid = [spots.reduce((t, q) => t + q.at[0], 0) / spots.length, spots.reduce((t, q) => t + q.at[1], 0) / spots.length];
          // 그 지점 둘레의 숨을 자리 (지점 가운데에서 보이지 않는 곳) 가운데 상대들의 가운데에서 먼 쪽, 앉아 숨는다
          const safe = (SAFE[site.id] ?? []).slice(0, 40).sort((p1, p2) => dist(p2.at, [cx, cy]) - dist(p1.at, [cx, cy]))[0];
          if (safe) (pk = { at: safe.at, look: bearing(safe.at, mid) }), (P_.hiding = true);
          else if (isOpen(PLAN, BOXES, mid[0], mid[1], 0.4)) pk = { at: mid, look: bearing(mid, [cx, cy]) };
          else pk = { at: spots[0].at, look: bearing(spots[0].at, [cx, cy]) };
        }
        if (goal) {
          // 해체하러 간다 (위)
        } else if (dist([x, y], pk.at) > 0.3) goal = pk.at;
        else (faceYaw = pk.look), (P_.atHide = (P_.atHide ?? 0) + 1);
      }
    }
    if (useE) {
      await key("KeyW", false);
      if (faceYaw !== null) {
        const dyaw = wrap(faceYaw - yaw);
        const dp = facePitch - pitch;
        if (Math.abs(dyaw) > 0.05 || Math.abs(dp) > 0.06) {
          if (eHeld) (await key("KeyE", false), (eHeld = false));
          await look(dyaw, dp);
          await wait(30);
          continue;
        }
      }
      // 걷기를 뗀 뒤 미끄러지는 동안은 누르지 않는다 (2026-11-18: 설치 자리 0.35m 안에서 걷기를 떼자마자 E 를 눌러, 미끄러지며 설치가 시작되었다가
      // 0.1m (PLANT_MOVE_LIMIT) 를 넘어 끊겼다. 서울 청랑 판에서 설치 시도 75 가운데 마친 것 1. 사람은 서고 나서 누른다)
      if (!eHeld && speed > 0.2 && !SLIDE_E) {
        await wait(40);
        continue;
      }
      // E 는 서서 누르고 있는다. 끊겼으면 (맞음) 떼었다 다시 (4-2)
      if (eHeld && !busy && now - (P_.eAt ?? 0) > 600) (await key("KeyE", false), (eHeld = false), await wait(80));
      if (!eHeld) (await key("KeyE", true), (eHeld = true), (P_.eAt = now));
      await wait(60);
      continue;
    }
    if (eHeld) (await key("KeyE", false), (eHeld = false));
    // 내다보기 (상자 뒤 자리에 서 있을 때): 앉아 숨어 있다가, 30m 안 상대 봇 가운데 하나의 지금 눈에서 서 있는 내 머리만 보이면 2초 일어서서
    // 그쪽을 본다 (사람이 상자 위로 머리를 내미는 것). 그 밖에는 앉는다
    let wantPitch = 0;
    const atHide = !lowHold && !goal && faceYaw !== null && P_.hide && !P_.hide.none && P_.hide.at0 && dist([x, y], P_.hide.at0) < 0.4;
    if (part === "tiger" && P_.hiding && !goal) await key("KeyC", true);
    else if (!lowHold && !goal && P_.near && !P_.near.none && dist([x, y], P_.near.spot) <= 0.3) await key("KeyC", !P_.standUp);
    else if (lowHold) {
      if (!(P_.peekUntil > now) && now - (P_.peekAt ?? 0) > 1500) {
        const foe = enemies.find((e) => dist([e.x, e.y], [x, y]) < 30 && dist([e.x, e.y], [x, y]) > 4.5 && headOnlyFrom([x, y], [e.x, e.y, e.z + (e.h ?? 1.8) - 0.1]));
        if (foe) (P_.peekUntil = now + 2500), (P_.peekAt = now), (P_.peekYaw = bearing([x, y], [foe.x, foe.y])), (P_.peekTries = (P_.peekTries ?? 0) + 1);
      }
      const up = P_.peekUntil > now;
      await key("KeyC", !up);
      if (up) faceYaw = P_.peekYaw;
      else if (now - (P_.lureAt ?? 0) > 4000 && Math.abs(pitch - 0.9) < 0.1) {
        P_.lureAt = now;
        P_.lures = (P_.lures ?? 0) + 1;
        await page.mouse.down();
        await wait(40);
        await page.mouse.up();
      }
      if (!up) wantPitch = 0.9;
    } else if (atHide) {
      for (const e of enemies) {
        const ey = [e.x, e.y, e.z + (e.h ?? 1.8) - 0.1];
        const k = dist([e.x, e.y], [x, y]) >= 30 ? "far" : [0.5, 1.1, 1.6].map((q) => (clearLine(BOXES, ey, [x, y, q]) ? 1 : 0)).join("");
        (P_.peekCheck ??= {})[k] = (P_.peekCheck[k] ?? 0) + 1;
      }
      if (!(P_.peekUntil > now)) {
        const foe = enemies.find((e) => dist([e.x, e.y], [x, y]) < 30 && headOnlyFrom([x, y], [e.x, e.y, e.z + (e.h ?? 1.8) - 0.1]));
        if (foe && now - (P_.peekAt ?? 0) > 3000) (P_.peekUntil = now + 2000), (P_.peekAt = now), (P_.peekRound = r?.round), (P_.peekYaw = bearing([x, y], [foe.x, foe.y])), (P_.peekTries = (P_.peekTries ?? 0) + 1);
      }
      const up = P_.peekUntil > now;
      await key("KeyC", !up);
      if (up) faceYaw = P_.peekYaw;
      else if (!bomb && now - (P_.lureAt ?? 0) > 4000 && Math.abs(pitch - 0.9) < 0.1) {
        // 꾀기 (혼자 연습과 자유 방): 앉아 하늘로 한 발. 봇은 총소리를 쫓아온다 (2-6 의 찾아다니기)
        P_.lureAt = now;
        P_.lures = (P_.lures ?? 0) + 1;
        await page.mouse.down();
        await wait(40);
        await page.mouse.up();
      }
      if (!up && !bomb) wantPitch = 0.9;
    } else await key("KeyC", false);
    const step = goal ? steer(st, [x, y], goal, now / 1000, 0.3) : null;
    if (step?.back) {
      await key("KeyW", false);
      const side = step.side === "left" ? "KeyA" : "KeyD";
      await key("KeyS", true);
      await key(side, true);
      await wait(450);
      await key(side, false);
      await key("KeyS", false);
      continue;
    }
    if (step) {
      const dyaw = wrap(step.yaw - yaw);
      if (Math.abs(dyaw) > 0.08) await look(dyaw, -pitch);
      await key("KeyW", Math.abs(dyaw) < 0.6);
    } else {
      await key("KeyW", false);
      // 봇을 부르는 한 발: 하늘로 고개를 들어 쏘고 내린다
      if (P_.lureShot) {
        P_.lureShot = false;
        await look(0, 1.0 - pitch);
        await page.mouse.down();
        await wait(40);
        await page.mouse.up();
        await look(0, -1.0);
      }
      if (faceYaw !== null) {
        const dyaw = wrap(faceYaw - yaw);
        if (Math.abs(dyaw) > 0.05 || Math.abs(pitch - wantPitch) > 0.05) await look(dyaw, wantPitch - pitch);
      }
    }
    await wait(40);
  }
  await release();
  for (const [, ep] of eps) closeEp(ep);
  // 서 있기만 한 봇
  const minLen = part === "wolf" || part === "tiger" ? 20 : 30;
  for (const [k, sg] of segs) {
    if ((sg.last - sg.first) / 60 < minLen) continue;
    P_.segs++;
    if (sg.maxD < 1 && (sg.ymax - sg.ymin) * (180 / Math.PI) < 20 && sg.shots === 0) P_.idle.push({ key: k, sec: +((sg.last - sg.first) / 60).toFixed(1), maxD: +sg.maxD.toFixed(2) });
  }
  P_.boardsGot = boards;
  P_.frames = await page.evaluate(() => window.__frames.length).catch(() => null);
  clearInterval(prune);
  await cdp.send("Page.stopScreencast").catch(() => {});
  // 장면 그림 (처음 마주침, 머리만 내놓음, 설치 시작, 해체 시작, 처음 맞음)
  P_.sheets = [];
  const kept = shots.filter((q) => q.kept);
  for (const [k, e] of P_.events.entries()) {
    const win = kept.filter((q) => q.t >= e.at - 1000 && q.t <= e.at + 6000);
    if (win.length < 4) continue;
    const pick = Array.from({ length: 8 }, (_, i) => win[Math.min(win.length - 1, Math.floor((i * win.length) / 8))]);
    const name = `${partKey}_${String(k + 1).padStart(2, "0")}_${e.kind.replace(/ /g, "")}`;
    const file = join(out, "장면", `${name}.png`);
    await sheet(browser, pick.map((q) => q.file), pick.map((q) => `${PART_NAME[part]} ${e.kind} ${((q.t - e.at) / 1000).toFixed(1)}초`), file, 4, 400);
    P_.sheets.push(relative(ROOT, file));
  }
  await page.close({ runBeforeUnload: true }).catch(() => {});
  await ctx.close().catch(() => {});
  rmSync(frameDir, { recursive: true, force: true });
  const reacted = P_.eps.filter((e) => e.shot !== null && e.shot - e.start <= 90).length;
  log(`${PART_NAME[part]} 보인 표본 (다리 몸통 머리) ${JSON.stringify(P_.visSamples ?? {})}, 상자 뒤 고른 번 ${P_.hides ?? 0}, 상자 뒤에 선 표본 ${P_.atHide ?? 0}, 내다본 번 ${P_.peekTries ?? 0}, 꾀기 ${P_.lures ?? 0}, 길목 상자 고른 번 ${P_.lows}, 길 위 상자 고른 번 ${P_.nearPicks ?? 0}, 머리만 보여 일어선 표본 ${P_.standN ?? 0}, 상자 뒤에 머문 표본 ${P_.atLow}, 상자 뒤에서 상대 눈의 내 선 몸 ${JSON.stringify(P_.peekCheck ?? {})}`);
  if (part === "tiger") log(`${PART_NAME[part]} 설치된 때 ${JSON.stringify(P_.plantSeen ?? [])}, 해체로 끝난 라운드 ${JSON.stringify(P_.defusedBy ?? [])}`);
  log(`${PART_NAME[part]} 끝: 토막 ${P_.eps.length} (1.5초 안 쏨 ${reacted}), 머리만 ${P_.peeks.length}, 맞힘 ${P_.given}, 맞음 ${P_.taken}, 설치 ${P_.plants}, 해체 ${P_.defuses}, 서 있기만 ${P_.idle.length} / ${P_.segs}`);
  return P_;
}


// ------------------------------------------------------------ 머리만 내놓기 판 (5-7 둘째 지시, 감독이 정함)
// 실제 판에서는 봇의 길이 판마다 달라 사람이 상자 뒤로 가 머리만 내놓는 때가 잘 나오지 않았다 (열 번 남짓). 그래서 따로 판을 세운다:
// 시험 자리 길(testseat.mjs)로 띄운 이 맥의 서버 (같은 배포 빌드를 내준다) 에 폭탄전 방을 열 때 hello 에 botSpec 을 실어 상대 봇 하나를
// 정한 자리에 세운다 (장면 봇, 처음에는 반대쪽을 본다, 창턱 판은 앉은 봇). 사람은 배포 빌드 실제 크롬에서 정한 엄폐물 뒤 자리에서 시작한다
// (상자와 창턱은 서서, 낮은 담은 앉아서). 엄폐물과 거리는 판마다 씨앗으로 고른다 (엄폐 장면 botscene 의 고르기와 같다: 봇 8 ~ 16m, 그 눈에서
// 사람 몸 세 점 가운데 머리 점만 탄 판정 선이 트인 자리). 싸움이 열리고 1초 뒤 사람이 하늘로 한 발 쏜다. 봇은 소리를 듣고 돌아선다.
// 재는 것은 실제 판과 같다: 크롬이 받은 snap 의 봇 자리와 시선으로 봇 화면에 내 머리 점만 보인 때부터 (토막), 그 봇의 첫 총소리까지
// 시험 자리 길로 띄운 이 맥의 서버 (같은 배포 빌드를 내준다). 장면 판 둘 (머리만 내놓기, 직접 설치와 해체) 이 함께 쓴다
let TEST_SERVER = null;
async function testServer() {
  if (TEST_SERVER && TEST_SERVER.server.exitCode == null) return TEST_SERVER;
  const statsFile = join(out, "장면판_서버기록.jsonl");
  const server = spawn(process.execPath, [...TEST_SEAT, join(SRC, "server", "src", "main.js"), "--static", DIST, "--stats", statsFile], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("장면 판 서버가 20초 안에 듣기 시작하지 않았다")), 20_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
  });
  TEST_SERVER = { server, port };
  return TEST_SERVER;
}

async function peekPart() {
  const P_ = { part: "peek", targets: null, foes: null, eps: [], peeks: [], given: 0, taken: 0, plants: 0, defuses: 0, idle: [], segs: 0, rounds: 0, events: [], notes: [], trials: [], sheets: [] };
  record.parts.peek = P_;
  const { server, port } = await testServer();
  // 엄폐물 (botscene 의 coverList 와 같다)
  const covers = [];
  for (const c of PLAN.crates) if (c.size === 1.2 && lone(c)) covers.push({ kind: "crate", at: c.at, half: 0.6, crouch: false });
  for (const w of PLAN.windows ?? []) covers.push({ kind: "window", at: w.at, half: 0.05, crouch: false });
  for (const q of PLAN.props.filter((x) => x.kind === "sacks")) covers.push({ kind: "low", at: q.at, half: 0.3, crouch: true });
  for (const c of PLAN.crates) if (c.size === 0.8 && lone(c)) covers.push({ kind: "low", at: c.at, half: 0.4, crouch: true });
  const KIND = { crate: "상자", window: "창턱", low: "낮은 담" };
  let seed = 907;
  const rng = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const deg = (r) => Math.round((r * 180) / Math.PI);
  const shots = [];
  for (let n = 0; n < PEEK_TRIALS; n++) {
    const kind = ["crate", "window", "low"][n % 3];
    const cs = covers.filter((c) => c.kind === kind);
    let pick = null;
    for (let tries = 0; !pick && tries < 20000; tries++) {
      const c = cs[Math.floor(rng() * cs.length)];
      const th = rng() * Math.PI * 2;
      const back = c.half + 0.3 + rng() * (c.crouch ? 0.5 : 0.7);
      const hum = [c.at[0] + Math.cos(th) * back, c.at[1] + Math.sin(th) * back];
      if (!isOpen(PLAN, BOXES, hum[0], hum[1], 0.4)) continue;
      const d = 8 + rng() * 8;
      const ph = th + Math.PI + (rng() - 0.5) * 0.5;
      const bot = [hum[0] + Math.cos(ph) * d, hum[1] + Math.sin(ph) * d];
      if (!isOpen(PLAN, BOXES, bot[0], bot[1], 0.4)) continue;
      const botCrouch = kind === "window" ? true : n % 2 === 1;
      const eyeZ = botCrouch ? 1.05 : 1.7;
      const h = c.crouch ? 1.15 : 1.8;
      const vis = [0.5, 1.1, 1.6].map((k) => clearLine(BOXES, [bot[0], bot[1], eyeZ], [hum[0], hum[1], (k * h) / 1.8]));
      if (vis[0] || vis[1] || !vis[2]) continue;
      pick = { c, hum, bot, d, botCrouch, h };
    }
    if (!pick) {
      P_.notes.push(`${KIND[kind]} 판의 자리를 찾지 못했다`);
      continue;
    }
    const T = { n, kind, cover: pick.c.at, hum: pick.hum, bot: pick.bot, dist: +pick.d.toFixed(1), botCrouch: pick.botCrouch, headStart: null, headLast: null, shot: null, team: null, notes: [] };
    P_.trials.push(T);
    const spec = [{ team: "tiger", spawn: atSpawn(pick.bot[0], pick.bot[1], deg(bearing(pick.bot, pick.hum) + Math.PI)), stay: true, crouch: pick.botCrouch }];
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    await ctx.addInitScript(pointerLockStandIn);
    await ctx.addInitScript(trace);
    // 방을 여는 hello 에만 장면 봇과 내 시작 자리를 싣는다 (시험 자리 길이 켜진 서버만 받는다)
    await ctx.addInitScript(({ spec, spawn }) => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (d) {
        if (typeof d === "string" && d.includes('"t":"hello"') && d.includes('"create":true')) {
          const m = JSON.parse(d);
          Object.assign(m, { botSpec: spec, spawn });
          d = JSON.stringify(m);
        }
        return send.call(this, d);
      };
    }, { spec, spawn: atSpawn(pick.hum[0], pick.hum[1], deg(bearing(pick.hum, pick.bot))) });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(`http://127.0.0.1:${port}/`, { timeout: 60_000 });
    await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
    await page.click("#nick");
    await page.keyboard.type("가람", { delay: 40 });
    await page.click("#make-bomb");
    await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 }).catch(() => T.notes.push("방에 들어가지 않았다"));
    T.team = await page.evaluate(() => window.__hp.team);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
    if (pick.c.crouch) await page.keyboard.down("KeyC");
    await page.waitForFunction(() => window.__hp.r?.phase === "fight", null, { timeout: 20_000 }).catch(() => T.notes.push("싸움이 열리지 않았다"));
    await wait(1000);
    // 하늘로 한 발 (봇이 소리를 듣고 돌아선다): 고개를 들어 쏘고 내린다
    for (let k = 1; k <= 3; k++) await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 - (k * 1.0) / 3 / SENS);
    await page.mouse.down();
    await wait(40);
    await page.mouse.up();
    for (let k = 1; k <= 3; k++) await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 - 1.0 / SENS + (k * 1.0) / 3 / SENS);
    const until = Date.now() + 6000;
    let shotFile = null;
    let lastRt = null;
    while (Date.now() < until) {
      const sm = await page.evaluate(() => ({ cam: document.body.dataset.cam, others: window.__hp.others, shots: window.__hp.shots.slice(), rt: window.__hp.snapRt, hp: Number(document.getElementById("hp")?.textContent ?? "0") })).catch(() => null);
      if (!sm || !sm.cam) break;
      if (sm.rt === lastRt) {
        await wait(30);
        continue;
      }
      lastRt = sm.rt;
      const [, x, y, z] = sm.cam.split(":").map(Number);
      const myH = pick.c.crouch ? 1.15 : 1.8;
      const feet = z - (pick.c.crouch ? 1.05 : 1.7);
      const o = sm.others.map((a) => ({ id: a[0], x: a[2], y: a[3], z: a[4], yaw: a[5], pitch: a[6], h: a[7], dead: !!(a[8] & 1) })).find((q) => !q.dead);
      if (o) {
        T.botId = o.id;
        const ey = [o.x, o.y, o.z + o.h - 0.1];
        const sy = Math.sin(o.yaw), cy = Math.cos(o.yaw), sp = Math.sin(o.pitch), cp = Math.cos(o.pitch);
        const vis = [0.5, 1.1, 1.6].map((k) => {
          const v = [x - ey[0], y - ey[1], feet + (k * myH) / 1.8 - ey[2]];
          if (Math.hypot(...v) > 40) return false;
          const zz = v[0] * -sy * cp + v[1] * cy * cp + v[2] * sp;
          if (zz <= 0 || Math.abs(v[0] * cy + v[1] * sy) > zz * Math.tan((107.5 / 2) * (Math.PI / 180)) || Math.abs(v[0] * sy * sp - v[1] * cy * sp + v[2] * cp) > zz * Math.tan((75 / 2) * (Math.PI / 180))) return false;
          return clearLine(BOXES, ey, [x, y, feet + (k * myH) / 1.8]);
        });
        T.visSeen = T.visSeen ?? {};
        T.visSeen[vis.map((v) => (v ? 1 : 0)).join("")] = (T.visSeen[vis.map((v) => (v ? 1 : 0)).join("")] ?? 0) + 1;
        if (!vis[0] && !vis[1] && vis[2]) {
          if (T.headStart === null) T.headStart = sm.rt;
          T.headLast = sm.rt;
        }
      }
      const s0 = sm.shots.find(([id, rt]) => id === T.botId && T.headStart !== null && rt >= T.headStart);
      if (s0 && T.shot === null) {
        T.shot = s0[1];
        await wait(300);
        shotFile = join(out, "장면", `머리만_${String(n + 1).padStart(2, "0")}_${KIND[kind]}.jpg`);
        await page.screenshot({ path: shotFile, type: "jpeg", quality: 80 });
        break;
      }
      if (sm.hp <= 0) break;
      await wait(30);
    }
    if (!shotFile) {
      shotFile = join(out, "장면", `머리만_${String(n + 1).padStart(2, "0")}_${KIND[kind]}.jpg`);
      await page.screenshot({ path: shotFile, type: "jpeg", quality: 80 }).catch(() => {});
    }
    shots.push({ file: shotFile, label: `${n + 1} ${KIND[kind]} ${T.dist}m${T.botCrouch ? " 앉은 봇" : ""}: ${T.shot !== null && T.headStart !== null ? `${((T.shot - T.headStart) / 60).toFixed(2)}초에 쏨` : "쏘지 않음"}` });
    // 토막: 머리만 보인 때가 1초 넘게 이어졌거나 그 동안 그 봇이 쏜 것 (실제 판과 같은 셈)
    if (T.headStart !== null && (T.headLast - T.headStart >= 60 || T.shot !== null)) P_.peeks.push({ id: T.botId, start: T.headStart, shot: T.shot });
    log(`머리만 ${n + 1} (${KIND[kind]}, ${T.dist}m${T.botCrouch ? ", 앉은 봇" : ""}, 내 팀 ${T.team}): 머리만 보인 때 ${T.headStart !== null ? "있음" : "없음"}, 첫 발 ${T.shot !== null && T.headStart !== null ? `${((T.shot - T.headStart) / 60).toFixed(2)}초` : "없음"} ${JSON.stringify(T.visSeen ?? {})}`);
    await ctx.close().catch(() => {});
  }
  if (shots.length) {
    const file = join(out, "장면", "머리만_모음.png");
    await sheet(browser, shots.map((q) => q.file), shots.map((q) => q.label), file, 4, 400);
    P_.sheets.push(relative(ROOT, file));
  }
  return P_;
}

// ------------------------------------------------------------ 난이도 판 (5-7 셋째 지시, 재기 전에 정함)
// 시험 자리 길로 띄운 이 맥의 서버 (같은 배포 빌드). 방을 여는 hello 에만 장면 봇 (난이도, 15m 앞에 서서 사람이 나올 자리를 본다) 과 내 시작
// 자리를 싣는다. 사람 (방탄복 100, 체력 100) 은 봇 눈에서 몸 세 점이 모두 가린 자리에서 시작해, 싸움이 열리고 1초 뒤 옆걸음으로 1.5m 옆의
// 트인 자리로 나와 서 있는다 (쏘지 않는다). 봇이 처음 본 때는 화면이 받은 그 봇의 자리와 시선으로 셈한다 (봇의 감각과 같은 시야, 40m, 탄 판정 선)
async function levelPart() {
  const P_ = { part: "level", trials: [], sheets: [], notes: [] };
  record.parts.level = P_;
  const { port } = await testServer();
  let seed = 4242;
  const rng = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const deg = (r) => Math.round((r * 180) / Math.PI);
  const eyeLine = (a, b) => clearLine(BOXES, a, b);
  // 자리 찾기: 봇 B, 나올 자리 H1 (B 에서 15m, 서 있는 몸 세 점이 모두 보임), 숨은 자리 H0 (H1 에서 옆으로 1.5m, 몸 세 점이 모두 가림)
  const picks = [];
  for (let tries = 0; picks.length < 12 && tries < 200000; tries++) {
    const B = [4 + rng() * (PLAN.size[0] - 8), 4 + rng() * (PLAN.size[1] - 8)];
    if (!isOpen(PLAN, BOXES, B[0], B[1], 0.5) || picks.some((q) => dist(q.B, B) < 12)) continue;
    const th = rng() * Math.PI * 2;
    const H1 = [B[0] + Math.cos(th) * 15, B[1] + Math.sin(th) * 15];
    if (!isOpen(PLAN, BOXES, H1[0], H1[1], 0.5)) continue;
    const eye = [B[0], B[1], 1.7];
    if (![0.5, 1.1, 1.6].every((z) => eyeLine(eye, [H1[0], H1[1], z]))) continue;
    for (const side of [1, -1]) {
      const H0 = [H1[0] - Math.sin(th) * 1.5 * side, H1[1] + Math.cos(th) * 1.5 * side];
      if (!isOpen(PLAN, BOXES, H0[0], H0[1], 0.4) || !eyeLine([H0[0], H0[1], 1.0], [H1[0], H1[1], 1.0])) continue;
      if ([0.5, 1.1, 1.6].some((z) => eyeLine(eye, [H0[0], H0[1], z]))) continue;
      picks.push({ B, H0, H1, side, th });
      break;
    }
  }
  if (!picks.length) P_.notes.push("나올 자리를 찾지 못했다");
  const NAME = { easy: "쉬움", normal: "보통", hard: "어려움" };
  const shots = [];
  for (const level of ["easy", "normal", "hard"])
    for (let n = 0; n < LEVEL_TRIALS && picks.length; n++) {
      const pk = picks[n % picks.length];
      const T = { level, n, B: pk.B, H1: pk.H1, seen: null, shots: [], hits: 0, down: null, notes: [] };
      P_.trials.push(T);
      const spec = [{ team: "tiger", spawn: atSpawn(pk.B[0], pk.B[1], deg(bearing(pk.B, pk.H1))), stay: true, level }];
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      await ctx.addInitScript(pointerLockStandIn);
      await ctx.addInitScript(trace);
      await ctx.addInitScript(({ spec, spawn }) => {
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (d) {
          if (typeof d === "string" && d.includes('"t":"hello"') && d.includes('"create":true')) {
            const m = JSON.parse(d);
            Object.assign(m, { botSpec: spec, spawn });
            d = JSON.stringify(m);
          }
          return send.call(this, d);
        };
      }, { spec, spawn: atSpawn(pk.H0[0], pk.H0[1], deg(bearing(pk.H0, pk.B))) });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.goto(`http://127.0.0.1:${port}/`, { timeout: 60_000 });
      await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
      await page.click("#nick");
      await page.keyboard.type("가람", { delay: 30 });
      await page.click("#make-bomb");
      await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 }).catch(() => T.notes.push("방에 들어가지 않았다"));
      await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
      await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
      await page.waitForFunction(() => window.__hp.r?.phase === "fight", null, { timeout: 20_000 }).catch(() => T.notes.push("싸움이 열리지 않았다"));
      await wait(1000);
      // 시선은 봇 쪽 (시작 자리가 그쪽을 본다). 옆걸음: H1 이 내 왼쪽이면 A, 오른쪽이면 D
      const me0 = await page.evaluate(() => document.body.dataset.cam).catch(() => null);
      if (!me0) {
        T.notes.push("화면이 없다");
        await ctx.close().catch(() => {});
        continue;
      }
      const [, x0, y0, , yaw0] = me0.split(":").map(Number);
      const rel = Math.atan2(-(pk.H1[0] - x0), pk.H1[1] - y0) - yaw0;
      const keyName = Math.sin(rel) > 0 ? "KeyA" : "KeyD";
      await page.keyboard.down(keyName);
      const tEnd = Date.now() + 8500;
      let moving = true;
      let lastRt = null;
      let shotFile = null;
      while (Date.now() < tEnd) {
        const sm = await page.evaluate(() => ({ cam: document.body.dataset.cam, others: window.__hp.others, shots: window.__hp.shots.slice(), hits: window.__hp.hits.slice(), me: window.__hp.me, rt: window.__hp.snapRt })).catch(() => null);
        if (!sm || !sm.cam) break;
        const [, x, y, z] = sm.cam.split(":").map(Number);
        if (moving && dist([x, y], pk.H1) < 0.25) (await page.keyboard.up(keyName), (moving = false));
        if (moving && dist([x, y], pk.H0) > 2.2) (await page.keyboard.up(keyName), (moving = false), T.notes.push("지나쳤다"));
        if (sm.rt !== lastRt) {
          lastRt = sm.rt;
          const o = sm.others.map((a) => ({ id: a[0], x: a[2], y: a[3], z: a[4], yaw: a[5], pitch: a[6], h: a[7], dead: !!(a[8] & 1) })).find((q) => !q.dead);
          if (o && T.seen === null) {
            T.botId = o.id;
            const ey = [o.x, o.y, o.z + o.h - 0.1];
            const sy = Math.sin(o.yaw), cy = Math.cos(o.yaw), sp = Math.sin(o.pitch), cp = Math.cos(o.pitch);
            const feet = z - 1.7;
            const vis = [0.5, 1.1, 1.6].some((k) => {
              const v = [x - ey[0], y - ey[1], feet + k - ey[2]];
              if (Math.hypot(...v) > 40) return false;
              const zz = v[0] * -sy * cp + v[1] * cy * cp + v[2] * sp;
              if (zz <= 0 || Math.abs(v[0] * cy + v[1] * sy) > zz * Math.tan((107.5 / 2) * (Math.PI / 180)) || Math.abs(v[0] * sy * sp - v[1] * cy * sp + v[2] * cp) > zz * Math.tan((75 / 2) * (Math.PI / 180))) return false;
              return eyeLine(ey, [x, y, feet + k]);
            });
            if (vis) T.seen = sm.rt;
          }
        }
        if (T.seen !== null) {
          T.shots = sm.shots.filter(([id, rt]) => id === T.botId && rt >= T.seen).map(([, rt]) => rt);
          const first3 = T.shots.slice(0, 3);
          T.hits = sm.hits.filter((h) => h[0] === T.botId && h[1] === sm.me && first3.includes(h[4])).length;
          const d = sm.hits.find((h) => h[0] === T.botId && h[1] === sm.me && h[3] === 1);
          if (n < 2 && T.shots.length >= 2 && !shotFile) {
            shotFile = join(out, "장면", `난이도_${NAME[level]}_${n + 1}.jpg`);
            await page.screenshot({ path: shotFile, type: "jpeg", quality: 80 }).catch(() => {});
          }
          if (d && T.down === null) {
            T.down = d[4];
            break;
          }
        }
        await wait(15);
      }
      if (moving) await page.keyboard.up(keyName).catch(() => {});
      if (shotFile) shots.push({ file: shotFile, label: `${NAME[level]} ${n + 1}: 첫 발 ${T.shots.length && T.seen !== null ? ((T.shots[0] - T.seen) / 60).toFixed(2) : "-"}초, 첫 세 발 맞음 ${T.hits}, 쓰러뜨리기 ${T.down !== null ? ((T.down - T.seen) / 60).toFixed(2) + "초" : "없음"}` });
      log(`난이도 ${NAME[level]} ${n + 1}: 처음 봄 ${T.seen !== null ? "있음" : "없음"}, 첫 발 ${T.shots.length && T.seen !== null ? ((T.shots[0] - T.seen) / 60).toFixed(2) + "초" : "없음"}, 첫 세 발 맞음 ${T.hits} / ${Math.min(3, T.shots.length)}, 쓰러뜨리기 ${T.down !== null ? ((T.down - T.seen) / 60).toFixed(2) + "초" : "없음"}${T.notes.length ? ` (${T.notes.join(", ")})` : ""}`);
      await ctx.close().catch(() => {});
    }
  if (shots.length) {
    const file = join(out, "장면", "난이도_모음.png");
    await sheet(browser, shots.map((q) => q.file), shots.map((q) => q.label), file, 3, 400);
    P_.sheets.push(relative(ROOT, file));
  }
  return P_;
}

// ------------------------------------------------------------ 직접 설치와 해체 판 (5-7 둘째 지시, 감독이 정함)
// 실제 판에서는 같은 팀 봇이 먼저 해체해 (적호 판을 두 번 열고 손을 네 번 바꿔도 14라운드에 0) 사람이 직접 하는 것을 잴 수 없었다. 장면으로 세운다.
// 시험 자리 길로 띄운 이 맥의 서버 (같은 배포 빌드), '폭탄전 방 만들기' 의 hello 에만 장면 봇과 내 팀, 시작 자리를 싣는다.
//  - 설치 (청랑): 상대는 우물터 쪽에 반대쪽을 보고 서 있는 봇 하나 (stay). 사람은 공격 시작 자리에서 폭탄을 들고 화면의 장터 표시 쪽으로 걸어가
//    (걷는 길은 걸을 곳 지도로) 지점 안에서 E 안내가 뜨면 E 를 누르고 있는다
//  - 해체 (적호): 상대는 장터에 설치하러 오는 봇 하나 (spec.site), 같은 팀 봇은 없다. 사람은 장터 둘레의 지점 가운데에서 보이지 않는 자리에 앉아
//    숨어 있다가, 설치되면 화면의 폭탄 표시 쪽으로 걸어가 (상대가 보이면 쏜다) E 안내가 뜨면 E 를 누르고 있는다
// 판마다 새 방. 설치와 해체가 저마다 될 때까지 (판 넷까지). 화면의 지점 표시, E 안내, 진행 막대를 사진으로 남긴다
async function directPart() {
  const P_ = { part: "direct", eps: [], peeks: [], given: 0, taken: 0, plants: 0, defuses: 0, idle: [], segs: 0, rounds: 0, events: [], notes: [], trials: [], sheets: [] };
  record.parts.direct = P_;
  const { port } = await testServer();
  const deg = (r) => Math.round((r * 180) / Math.PI);
  const marketPlants = PLANTS.filter((q) => q.site === "market");
  const well = PLAN.sites.find((q) => q.id === "well").rect;
  const wellC = [(well[0] + well[2]) / 2, (well[1] + well[3]) / 2];
  const hide = (SAFE.market ?? [])[0]?.at ?? null;
  // team: 같은 팀 봇 넷과 설치 (2026-11-18 감독: 실제 판에서는 사람이 폭탄을 지점까지 드는 일이 7라운드에 0 ~ 1번이라 설치를 마친 몫과 같은 팀
  // 봇이 곁에 붙은 장을 잴 수 없어 장면으로 세운다). 설치 판과 같되 같은 팀 봇 넷 (실제 봇 머리) 을 더하고 TEAM_TRIALS 번 모두 되풀이한다
  for (const kind of ["plant", "defuse", "team"]) {
    for (let n = 0; n < (kind === "team" ? TEAM_TRIALS : 4); n++) {
      const plantLike = kind === "plant" || kind === "team";
      const T = { kind, n, ok: false, hintSeen: false, progSeen: false, markSeen: false, notes: [] };
      P_.trials.push(T);
      const stayFoe = { team: "tiger", spawn: atSpawn(wellC[0], wellC[1], deg(bearing(wellC, [wellC[0] + 10, wellC[1]]))), stay: true };
      const spec = kind === "plant" ? [stayFoe] : kind === "team" ? [stayFoe, ...[0, 1, 2, 3].map(() => ({ team: "wolf" }))] : [{ team: "wolf", site: "market" }];
      const extra = plantLike ? { botSpec: spec } : { botSpec: spec, team: "tiger", ...(hide ? { spawn: atSpawn(hide[0], hide[1], 0) } : {}) };
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      await ctx.addInitScript(pointerLockStandIn);
      await ctx.addInitScript(trace);
      await ctx.addInitScript((extra) => {
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (d) {
          if (typeof d === "string" && d.includes('"t":"hello"') && d.includes('"create":true')) d = JSON.stringify({ ...JSON.parse(d), ...extra });
          return send.call(this, d);
        };
      }, extra);
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      const frameDir = join(out, "장", `direct_${kind}${n}`);
      mkdirSync(frameDir, { recursive: true });
      const cdp = await ctx.newCDPSession(page);
      const frames = [];
      cdp.on("Page.screencastFrame", async (f) => {
        const file = join(frameDir, String(frames.length + 1).padStart(6, "0") + ".jpg");
        writeFileSync(file, Buffer.from(f.data, "base64"));
        frames.push({ file, t: f.metadata.timestamp * 1000 });
        await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      });
      await page.goto(`http://127.0.0.1:${port}/`, { timeout: 60_000 });
      await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 720, everyNthFrame: 3 });
      await page.click("#nick");
      await page.keyboard.type("가람", { delay: 40 });
      await page.click("#make-bomb");
      await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 }).catch(() => T.notes.push("방에 들어가지 않았다"));
      const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
      const relock = async () => {
        if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press("Escape");
        await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
        await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
        await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
        mouse.x = VIEWPORT.width / 2;
        mouse.y = VIEWPORT.height / 2;
      };
      const look = async (dyaw, dpitch = 0) => {
        const dx = Math.max(-220, Math.min(220, -dyaw / SENS));
        const dy = Math.max(-120, Math.min(120, -dpitch / SENS));
        if (mouse.x + dx < 30 || mouse.x + dx > VIEWPORT.width - 30 || mouse.y + dy < 120 || mouse.y + dy > VIEWPORT.height - 120) await relock();
        for (let q = 1; q <= 3; q++) await page.mouse.move(mouse.x + (dx * q) / 3, mouse.y + (dy * q) / 3);
        mouse.x += dx;
        mouse.y += dy;
      };
      const keys = new Set();
      const key = async (code, on) => {
        if (on === keys.has(code)) return;
        on ? (keys.add(code), await page.keyboard.down(code)) : (keys.delete(code), await page.keyboard.up(code));
      };
      await relock();
      T.team = await page.evaluate(() => window.__hp.team);
      const st = { path: null, pathGoal: null, walkFrom: 1.0 };
      let eAt = 0;
      let lastShot = 0;
      let endAt = null;
      const t0 = Date.now();
      for (;;) {
        const s = await page.evaluate(() => {
          const t = window.__hp;
          const vis = (id) => {
            const e = document.getElementById(id);
            return !!e && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
          };
          return {
            cam: document.body.dataset.cam,
            r: t.r,
            me: t.me,
            team: t.team,
            players: t.players,
            others: t.others,
            hp: Number(document.getElementById("hp")?.textContent ?? "0"),
            locked: !!document.pointerLockElement,
            hint: vis("use-hint") ? document.getElementById("use-hint").textContent : "",
            prog: vis("use-progress") ? Number(document.getElementById("use-progress").dataset.value) : null, siteHere: vis("site-here") ? document.getElementById("site-here").textContent : "",
            marks: [...document.querySelectorAll("#marks .mark")].filter((e) => e.checkVisibility()).map((e) => e.querySelector("b")?.textContent),
            rtNow: t.snapRt == null || !t.snapAt ? null : t.snapRt + ((performance.now() - t.snapAt) / 1000) * 60,
          };
        }).catch(() => null);
        const now = Date.now();
        if (!s || !s.cam || !s.r) {
          if (now - t0 > 30_000) break;
          await wait(100);
          continue;
        }
        const r = s.r;
        const b = r.bomb ?? {};
        if (r.phase === "fight" && !T.fightAt) (T.fightAt = now), P_.events.push({ kind: `${kind === "plant" ? "설치" : "해체"} 판 지점 표시`, at: now + 500, trial: `${kind}${n}` });
        if (s.marks.length) T.markSeen = true;
        if (s.hint && !T.hintSeen) (T.hintSeen = true), P_.events.push({ kind: `${s.hint.includes("설치") ? "설치" : "해체"} 안내`, at: now, trial: `${kind}${n}` });
        if (s.prog !== null && !T.progSeen) (T.progSeen = true), P_.events.push({ kind: `${kind === "plant" ? "설치" : "해체"} 중 진행 막대`, at: now, trial: `${kind}${n}` });
        if (kind === "plant" && r.planted != null && T.prev?.bomb?.planting?.id === s.me && !T.ok) (T.ok = true), P_.plants++;
        // 같은 팀과 설치 판의 셈: 내 설치를 시작한 번과 마친 번 (라운드가 갈리거나 내가 쓰러져 끝난 시도는 빼고), 설치하는 동안 같은 팀 봇이 1.5m 안에 든 장
        if (kind === "team") {
          const mineNow = b.planting?.id === s.me;
          T.starts ??= 0;
          T.done ??= 0;
          T.frames ??= 0;
          T.crowd ??= 0;
          if (mineNow && !T.on) (T.on = true), T.starts++;
          if (!mineNow && T.on) {
            T.on = false;
            if (r.planted != null) T.done++;
            else if (r.result || r.phase !== "fight" || s.hp <= 0) (T.starts--, (T.excused = (T.excused ?? 0) + 1));
          }
          if (mineNow && s.cam) {
            T.frames++;
            const [, mx, my] = s.cam.split(":").map(Number);
            if ((s.others ?? []).some((a) => (a[1] ? "tiger" : "wolf") === s.team && a[0] !== s.me && !(a[8] & 1) && Math.hypot(a[2] - mx, a[3] - my) < 1.5)) T.crowd++;
          }
        }
        if (kind === "defuse" && r.result?.reason === "defused" && T.prev?.bomb?.defusing?.id === s.me && !T.ok) (T.ok = true), P_.defuses++;
        if (kind === "defuse" && r.planted != null && !T.plantedAt) (T.plantedAt = now), P_.events.push({ kind: "폭탄 표시", at: now + 500, trial: `${kind}${n}` });
        // 해체 안내와 진행 막대 (적호 판의 셈과 같다)
        if (kind === "defuse") {
          const okHint = r.phase === "fight" && !r.result && r.planted != null && s.team !== r.attack && s.hp > 0 && !!b.at && dist([Number(s.cam.split(":")[1]), Number(s.cam.split(":")[2])], b.at) <= BOMB.defuseReach;
          if (s.hint.includes("해체") && !okHint && T.prevHintBad) P_.hintBad = (P_.hintBad ?? 0) + 1;
          T.prevHintBad = s.hint.includes("해체") && !okHint;
          P_.hintChecked = (P_.hintChecked ?? 0) + 1;
          if (s.prog !== null && b.defusing?.id === s.me && s.rtNow !== null) {
            const want = Math.max(0, Math.min(100, ((s.rtNow - b.defusing.since) / (BOMB.defuseSeconds * 60)) * 100));
            P_.progDiff = Math.max(P_.progDiff ?? 0, Math.abs(s.prog - want));
            P_.progN = (P_.progN ?? 0) + 1;
          }
        }
        T.prev = r;
        if (r.phase === "end" || r.phase === "over") endAt ??= now;
        if ((endAt && now - endAt > 2500) || now - t0 > 150_000) break;
        if (!s.locked) await relock();
        const cam = s.cam.split(":").map(Number);
        const [, x, y, z, yaw, pitch] = cam;
        if (r.phase !== "fight" || s.hp <= 0 || r.result) {
          for (const c of [...keys]) await key(c, false);
          await wait(80);
          continue;
        }
        const eye = [x, y, z];
        const others = s.others.map((a) => ({ id: a[0], team: a[1] ? "tiger" : "wolf", x: a[2], y: a[3], z: a[4], yaw: a[5], pitch: a[6], h: a[7], dead: !!(a[8] & 1) }));
        // 해체 판: 보이는 상대는 쏜다 (설치하러 온 봇)
        const { target } = targetOf(s.team, s.players, others, eye);
        if (kind === "defuse" && target && r.planted != null && Math.hypot(target.x - x, target.y - y) < 35 && !b.defusing) {
          await key("KeyW", false);
          await key("KeyC", false);
          const a = aimAt(eye, target);
          const dyaw = wrap(a.yaw - yaw);
          const dp = a.pitch - pitch;
          if (Math.abs(dyaw) > 0.03 || Math.abs(dp) > 0.04) await look(dyaw, dp);
          else if (now - lastShot > 200) {
            lastShot = now;
            await page.mouse.down();
            await wait(30);
            await page.mouse.up();
          }
          await wait(25);
          continue;
        }
        // 해체 판의 설치 전: 숨은 자리에 앉아 기다린다
        if (kind === "defuse" && r.planted == null) {
          await key("KeyC", true);
          await wait(100);
          continue;
        }
        await key("KeyC", false);
        // E: 안내가 뜬 뒤에만 누르고 있는다. 끊겼는데 쥐고 있으면 떼었다 다시
        const mine = plantLike ? b.planting?.id === s.me : b.defusing?.id === s.me;
        const speed = T.lastCam && now > T.lastCam.t ? Math.hypot(x - T.lastCam.x, y - T.lastCam.y) / ((now - T.lastCam.t) / 1000) : 0;
        T.lastCam = { x, y, t: now };
        if (s.hint || mine) {
          await key("KeyW", false);
          // 걷기를 뗀 뒤 미끄러지는 동안은 누르지 않는다 (2026-11-18, 실제 판의 설치와 같은 까닭)
          if (!keys.has("KeyE") && speed > 0.2 && !SLIDE_E) {
            await wait(40);
            continue;
          }
          if (kind === "defuse" && b.at) {
            const dyaw = wrap(bearing([x, y], b.at) - yaw);
            const dp = Math.atan2((b.at[2] ?? 0) + 0.1 - z, Math.max(0.3, dist([x, y], b.at))) - pitch;
            if (Math.abs(dyaw) > 0.1 || Math.abs(dp) > 0.1) await look(dyaw, dp);
          }
          if (keys.has("KeyE") && !mine && now - eAt > 500) {
            await key("KeyE", false);
            await wait(300);
            continue;
          }
          if (!keys.has("KeyE")) (await key("KeyE", true)), (eAt = now);
          await wait(60);
          continue;
        }
        if (keys.has("KeyE")) await key("KeyE", false);
        // 갈 곳: 설치 판은 장터의 설치 자리 (표시가 가리키는 지점), 해체 판은 폭탄
        const goal = plantLike ? marketPlants[n % marketPlants.length].at : b.at ? b.at.slice(0, 2) : null;
        if (!goal) {
          await wait(80);
          continue;
        }
        const step = steer(st, [x, y], goal, now / 1000, 0.5);
        if (!step) {
          await wait(60);
          continue;
        }
        if (step.back) {
          await key("KeyW", false);
          await key("KeyS", true);
          await key(step.side === "left" ? "KeyA" : "KeyD", true);
          await wait(450);
          await key("KeyS", false);
          await key(step.side === "left" ? "KeyA" : "KeyD", false);
          continue;
        }
        const dyaw = wrap(step.yaw - yaw);
        if (Math.abs(dyaw) > 0.08) await look(dyaw, -pitch);
        await key("KeyW", Math.abs(dyaw) < 0.6);
        await wait(40);
      }
      for (const c of [...keys]) await key(c, false);
      await cdp.send("Page.stopScreencast").catch(() => {});
      for (const [k, e] of P_.events.filter((q) => q.trial === `${kind}${n}`).entries()) {
        const win = frames.filter((q) => q.t >= e.at - 1000 && q.t <= e.at + 6000);
        if (win.length < 4) continue;
        const pick = Array.from({ length: 8 }, (_, i) => win[Math.min(win.length - 1, Math.floor((i * win.length) / 8))]);
        const file = join(out, "장면", `direct_${kind}${n + 1}_${String(k + 1).padStart(2, "0")}_${e.kind.replace(/ /g, "")}.png`);
        await sheet(browser, pick.map((q) => q.file), pick.map((q) => `직접 ${kind === "plant" ? "설치" : "해체"} ${n + 1} ${e.kind} ${((q.t - e.at) / 1000).toFixed(1)}초`), file, 4, 400);
        P_.sheets.push(relative(ROOT, file));
      }
      rmSync(frameDir, { recursive: true, force: true });
      delete T.prev;
      if (kind === "team") log(`같은 팀과 설치 ${n + 1}: 시작 ${T.starts ?? 0}, 마침 ${T.done ?? 0}, 뺀 시도 ${T.excused ?? 0}, 설치하는 장 ${T.frames ?? 0}, 같은 팀 1.5m 안 ${T.crowd ?? 0}`);
      log(`직접 ${kind === "plant" ? "설치" : "해체"} ${n + 1} (내 팀 ${T.team}): ${T.ok ? "됨" : "못 함"}, 지점 표시 ${T.markSeen ? "봄" : "못 봄"}, E 안내 ${T.hintSeen ? "봄" : "못 봄"}, 진행 막대 ${T.progSeen ? "봄" : "못 봄"}${T.notes.length ? `, ${T.notes.join(", ")}` : ""}`);
      await ctx.close().catch(() => {});
      if (T.ok && kind !== "team") break;
    }
  }
  return P_;
}
for (const part of PARTS) await (part === "peek" ? peekPart() : part === "direct" ? directPart() : part === "level" ? levelPart() : playPart(part));
await browser.close();

// ------------------------------------------------------------ 판정
const peekP = record.parts.peek ?? null;
const directP = record.parts.direct ?? null;
const levelP = record.parts.level ?? null;
const parts = Object.values(record.parts).filter((p) => p.part !== "peek" && p.part !== "direct" && p.part !== "level");
const name = (p) => PART_NAME[p.part];
const tgt = [...parts.map((p) => p.targets), extraTargets.query, extraTargets.hello];
check("hp_targets", tgt.some((v) => v === null || v === undefined) ? NaN : tgt.reduce((a, b) => a + b, 0), `${parts.map((p) => `${name(p)} ${p.targets ?? "모름"}`).join(", ")}, 주소로 켜 봄 ${extraTargets.query ?? "모름"}, hello 로 켜 봄 ${extraTargets.hello ?? "모름"}`);
check("hp_foes", Math.min(...parts.map((p) => p.foes ?? 0)), parts.map((p) => `${name(p)} ${p.foes}`).join(", "));
const eps = parts.flatMap((p) => p.eps);
// 머리만 내놓은 토막의 금은 머리만 내놓기 판으로 잰다 (5-7 둘째 지시, 감독이 정함). 실제 판의 것은 참고로
const peeks = peekP ? peekP.peeks : parts.flatMap((p) => p.peeks);
const realPeeks = parts.flatMap((p) => p.peeks);
const firsts = eps.filter((e) => e.shot !== null).map((e) => (e.shot - e.start) / 60).sort((a, b) => a - b);
check("hp_react_n", eps.length, parts.map((p) => `${name(p)} ${p.eps.length}`).join(", "));
check("hp_react", eps.length ? (100 * eps.filter((e) => e.shot !== null && e.shot - e.start <= 90).length) / eps.length : NaN, `${eps.filter((e) => e.shot !== null && e.shot - e.start <= 90).length} / ${eps.length}`);
check("hp_react_med", firsts.length ? firsts[Math.floor(firsts.length / 2)] : NaN, `쏜 토막 ${firsts.length}`);
check("hp_peek_n", peeks.length, peekP ? `머리만 내놓기 판 ${peekP.trials.length}판 (상자 ${peekP.trials.filter((t) => t.kind === "crate").length}, 창턱 ${peekP.trials.filter((t) => t.kind === "window").length}, 낮은 담 ${peekP.trials.filter((t) => t.kind === "low").length}). 참고: 실제 판 ${parts.map((p) => `${name(p)} ${p.peeks.length}`).join(", ")}` : parts.map((p) => `${name(p)} ${p.peeks.length}`).join(", "));
check("hp_peek", peeks.length ? (100 * peeks.filter((e) => e.shot !== null && e.shot - e.start <= 120).length) / peeks.length : NaN, `${peeks.filter((e) => e.shot !== null && e.shot - e.start <= 120).length} / ${peeks.length}${peekP ? `. 참고: 실제 판 ${realPeeks.filter((e) => e.shot !== null && e.shot - e.start <= 120).length} / ${realPeeks.length}` : ""}`);
check("hp_given", Math.min(...parts.map((p) => p.given)), parts.map((p) => `${name(p)} ${p.given}`).join(", "));
check("hp_taken", Math.min(...parts.map((p) => p.taken)), parts.map((p) => `${name(p)} ${p.taken}`).join(", "));
// 내가 설치, 해체한 번의 금은 직접 설치와 해체 판으로 잰다 (5-7 둘째 지시, 감독이 정함). 실제 판의 수는 참고로
// 같은 팀과 설치 판 (2026-11-18): 설치를 마친 몫과 같은 팀 봇이 1.5m 안에 든 장의 몫
if (directP) {
  const tt = directP.trials.filter((t) => t.kind === "team");
  const pS = tt.reduce((a, t) => a + (t.starts ?? 0), 0), pD = tt.reduce((a, t) => a + (t.done ?? 0), 0), pF = tt.reduce((a, t) => a + (t.frames ?? 0), 0), pC = tt.reduce((a, t) => a + (t.crowd ?? 0), 0), pE = tt.reduce((a, t) => a + (t.excused ?? 0), 0);
  check("hp_plant_done", pS ? (100 * pD) / pS : NaN, `${pD} / ${pS} 번, 판 ${tt.length} (라운드가 갈리거나 쓰러져 끝난 시도 ${pE} 은 빼고)`);
  check("hp_plant_crowd", pF ? (100 * pC) / pF : NaN, `${pC} / ${pF} 장`);
}
if (directP || record.parts.wolf) check("hp_plant", directP ? directP.plants : record.parts.wolf.plants, directP ? `직접 설치 판 ${directP.trials.filter((t) => t.kind === "plant").length}번 가운데. 참고: 실제 청랑 판 ${record.parts.wolf?.plants ?? "-"} (${record.parts.wolf?.rounds ?? "-"}라운드)` : `${record.parts.wolf.rounds}라운드`);
const tigers = parts.filter((p) => p.part === "tiger");
if (directP || tigers.length) check("hp_defuse", directP ? directP.defuses : tigers.reduce((a, p) => a + p.defuses, 0), (directP ? `직접 해체 판 ${directP.trials.filter((t) => t.kind === "defuse").length}번 가운데. 참고: 실제 적호 판 ${tigers.reduce((a, p) => a + p.defuses, 0)} (` : "") + tigers.map((p) => `${p.rounds}라운드`).join(", ") + (tigers.length > 1 ? ", 적호 판 두 번" : "") + (directP ? ")" : ""));
check("hp_idle", parts.reduce((a, p) => a + p.idle.length, 0), `잰 싸움과 목숨 ${parts.reduce((a, p) => a + p.segs, 0)}${parts.some((p) => p.idle.length) ? `: ${parts.flatMap((p) => p.idle.map((i) => `${name(p)} ${i.key} ${i.sec}초`)).join(", ")}` : ""}`);
check("hp_errors", errors.length, errors.slice(0, 3).join(" / "));
// 5-7 둘째 지시 (화면 쪽)
const bodyN = parts.reduce((a, p) => a + Object.keys(p.body?.ids ?? {}).length, 0);
check("hp_body_n", bodyN, parts.map((p) => `${name(p)} ${Object.keys(p.body?.ids ?? {}).length}`).join(", "));
check("hp_body_up", parts.reduce((a, p) => a + (p.body?.up ?? 0), 0), `표본 ${parts.reduce((a, p) => a + (p.body?.samples ?? 0), 0)}${parts.some((p) => p.body?.ex.length) ? `, 보기 ${JSON.stringify(parts.flatMap((p) => p.body.ex).slice(0, 3))}` : ""}`);
const bombParts = parts.filter((p) => p.part === "wolf" || p.part === "tiger");
if (bombParts.length) {
  let kn = 0;
  let kbad = 0;
  const kex = [];
  for (const p of bombParts) {
    const ks = p.myKills ?? [];
    for (const [i, tk] of ks.entries()) {
      if (ks[i + 1] !== undefined && ks[i + 1] < tk + 2500) continue; // 1초 셈 안에 다음 쓰러뜨림이 있으면 빼고 (그다음 것으로 센다)
      const b = (p.boardsGot ?? []).find((q) => q.at >= tk + 100 && q.mine !== null);
      const sm = (p.killSamples ?? []).find(([t]) => t >= tk + 1000);
      if (!b || !sm) continue;
      kn++;
      if (sm[1] !== b.mine) (kbad++, kex.push(`${name(p)} 칸 ${sm[1]} 점수판 ${b.mine}`));
    }
  }
  // 사람이 이긴 라운드 몫 (2026-11-18 감독: 실제로 해 본 사람이 '봇이 약하다' 고 했다. 사람 하나와 같은 팀 보통 봇 넷이 보통 봇 다섯과 싸운 폭탄전 두 판)
  const won = bombParts.flatMap((p) => Object.values(p.won ?? {}));
  check("hp_human_win", won.length ? (100 * won.filter(Boolean).length) / won.length : NaN, `${won.filter(Boolean).length} / ${won.length} 라운드 (${bombParts.map((p) => `${name(p)} ${Object.values(p.won ?? {}).filter(Boolean).length} / ${Object.keys(p.won ?? {}).length}`).join(", ")})`);
  check("hp_kills_n", kn, bombParts.map((p) => `${name(p)} ${(p.myKills ?? []).length}`).join(", "));
  check("hp_kills_bad", kn ? kbad : NaN, kex.slice(0, 3).join(", "));
  const end = bombParts.reduce((a, p) => a + p.banner.end, 0);
  const shownB = bombParts.reduce((a, p) => a + p.banner.shown, 0);
  const topB = bombParts.reduce((a, p) => a + p.banner.top, 0);
  check("hp_banner", end ? (100 * shownB) / end : NaN, `${shownB} / ${end} 장`);
  check("hp_banner_top", shownB ? (100 * topB) / shownB : NaN, `${topB} / ${shownB} 장`);
  check("hp_task_bad", bombParts.reduce((a, p) => a + p.task.n, 0) ? bombParts.reduce((a, p) => a + p.task.bad, 0) : NaN, `준비 장 ${bombParts.reduce((a, p) => a + p.task.n, 0)}${bombParts.some((p) => p.task.ex.length) ? `, 보기 ${JSON.stringify(bombParts.flatMap((p) => p.task.ex).slice(0, 2))}` : ""}`);
  // 판을 끝내는 준비처럼 표본이 몇 장뿐인 (화면이 그리기 전 장만 본) 라운드는 빼고 (준비 표본 3장 넘는 라운드)
  const lastR = bombParts.flatMap((p) => Object.values(p.lastLine ?? {})).filter((L) => L.n > 3);
  check("hp_last", lastR.length ? (100 * lastR.filter((L) => L.seen).length) / lastR.length : NaN, `${lastR.filter((L) => L.seen).length} / ${lastR.length} 라운드`);
  if (record.parts.wolf) check("hp_swap", record.parts.wolf.swap.shown ? 1 : 0, `${BOMB.halfRounds + 1}라운드 준비에 보인 장 ${record.parts.wolf.swap.shown}`);
  check("hp_swap_bad", bombParts.reduce((a, p) => a + p.swap.bad, 0), "");
  if (tigers.length || directP) {
    if (directP) tigers.push(directP);
    const hc = tigers.reduce((a, p) => a + (p.hintChecked ?? 0), 0);
    const pn = tigers.reduce((a, p) => a + (p.progN ?? 0), 0);
    check("hp_hint_bad", hc ? tigers.reduce((a, p) => a + (p.hintBad ?? 0), 0) : NaN, `잰 장 ${hc}`);
    check("hp_prog_diff", pn ? Math.max(...tigers.map((p) => p.progDiff ?? 0)) : NaN, `해체 중 표본 ${pn}`);
  }
}
// 5-7 셋째 지시: 지점 이름과 난이도 판
if (bombParts.length) {
  const si = bombParts.reduce((a, p) => ({ inN: a.inN + (p.site?.inN ?? 0), inOk: a.inOk + (p.site?.inOk ?? 0), out: a.out + (p.site?.out ?? 0), outN: a.outN + (p.site?.outN ?? 0) }), { inN: 0, inOk: 0, out: 0, outN: 0 });
  const ex = bombParts.flatMap((p) => p.site?.ex ?? []).slice(0, 2).join(", ");
  check("hp_site_name", si.inN ? (100 * si.inOk) / si.inN : NaN, `${si.inOk} / ${si.inN} 장${ex ? `, 보기 ${ex}` : ""}`);
  check("hp_site_name_out", si.outN ? si.out : NaN, `밖 ${si.outN} 장`);
}
if (levelP) {
  const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN);
  for (const lv of ["easy", "normal", "hard"]) {
    const ts = levelP.trials.filter((t) => t.level === lv);
    const seen = ts.filter((t) => t.seen !== null);
    const re = seen.filter((t) => t.shots.length).map((t) => (t.shots[0] - t.seen) / 60);
    const sh = seen.reduce((a, t) => a + Math.min(3, t.shots.length), 0);
    const hi = seen.reduce((a, t) => a + t.hits, 0);
    const tk = seen.map((t) => (t.down === null ? 7 : Math.min(7, (t.down - t.seen) / 60)));
    check(`hp_lv_react_${lv}`, med(re), `${ts.length}판, 처음 본 판 ${seen.length}, 쏜 판 ${re.length}`);
    check(`hp_lv_aim_${lv}`, sh ? (100 * hi) / sh : NaN, `${hi} / ${sh}발`);
    check(`hp_lv_ttk_${lv}`, med(tk), `7초 안에 못 쓰러뜨린 판 ${tk.filter((v) => v >= 7).length}`);
  }
}
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
const text = JSON.stringify({ ...record, extraTargets, rows, failed, errors: errors.slice(0, 20) }, null, 1);
writeFileSync(join(out, "결과.json"), SEOUL ? remote.mask(text) : text);
console.log(`장면 그림: ${Object.values(record.parts).flatMap((p) => p.sheets ?? []).join(", ")}`);
console.log(`\n기록: ${relative(ROOT, out)}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.10)`);
