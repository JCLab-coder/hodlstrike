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
//
// 서버는 배포처럼 시험 자리 길 없이 띄운다 (harness/testseat.mjs 를 끼우지 않는다): hello 의 targets 와 spawn 을 받지 않는 서버다.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { aimAt, BOXES, PLAN, steer, targetOf } from "./bombplay.mjs";
import { isOpen } from "./bomblib.mjs";
import { clearLine } from "../shared/sim/grenade.js";
import { BOMB } from "../shared/rules.js";
const BOMB_TICKS = BOMB.bombSeconds * 60;

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
// --bad: 서버 쪽만 일부러 틀린 사본 (자유 방의 찾아다니기 한 줄을 지운 봇, 5-6 까지의 꼴). 클라이언트는 지금 판의 배포 빌드. 서 있기만 한 봇 줄이 떨어져야 한다
const BAD = args.includes("--bad");
const LABEL = opt("--label", BAD ? "일부러틀린판_서있는봇" : "지금");
const SEOUL = args.includes("--seoul");
const HARNESS_BUILD = args.includes("--harness-build");
const PARTS = opt("--parts", args.includes("--bad") ? "solo,free" : "solo,free,wolf,tiger").split(",");
const ROUNDS = Number(opt("--rounds", 7));
const FREE_S = Number(opt("--seconds", 150));
const remote = SEOUL ? await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href) : null;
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
const PLANTS = MAPM.buildBotMap(PLAN).plants;

// ------------------------------------------------------------ 페이지 안 (init script): 받은 소식과 받은 때
function trace() {
  const tr = (window.__hp = { me: null, team: null, r: null, rounds: [], players: [], others: [], snapRt: 0, shots: [], hits: [], welcomes: [], opened: 0, closed: 0 });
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
          else if (m.t === "snap") {
            tr.others = m.others ?? [];
            tr.snapRt = m.rt;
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
if (SEOUL) BASE = remote.SITE.replace(/\/$/, "");
else {
  const dist0 = mkdtempSync(join(tmpdir(), "hodlstrike-humanplay-"));
  onShutdown(() => rmSync(dist0, { recursive: true, force: true }));
  await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist0, {}, { deploy: !HARNESS_BUILD });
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
async function playPart(part) {
  const P_ = { part, targets: null, foes: null, eps: [], peeks: [], given: 0, taken: 0, plants: 0, defuses: 0, idle: [], segs: 0, rounds: 0, events: [], notes: [] };
  record.parts[part] = P_;
  const { ctx, page } = await openPage();
  const frameDir = join(out, "장", part);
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
  const cursor = { shots: 0, hits: 0, rounds: 0 };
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
      const o = { cam: document.body.dataset.cam, hp: Number(document.getElementById("hp")?.textContent ?? "0"), ammo: document.getElementById("ammo")?.textContent, spec: !!document.body.dataset.spectate && document.getElementById("spectate") && !document.getElementById("spectate").hidden, locked: !!document.pointerLockElement, r: t.r, players: t.players, others: t.others, me: t.me, team: t.team, rt: t.snapRt, shots: t.shots.slice(c.shots), hits: t.hits.slice(c.hits), rounds: t.rounds.slice(c.rounds).map((x) => ({ at: x.at, m: x.m })) };
      return o;
    }, cursor).catch(() => null);
    if (!s) break;
    cursor.shots += s.shots.length;
    cursor.hits += s.hits.length;
    cursor.rounds += s.rounds.length;
    const now = Date.now();
    const bomb = part === "wolf" || part === "tiger";
    // 맞힘
    for (const h of s.hits) {
      if (h[0] === s.me && isBot(h[1], s.players)) P_.given++;
      if (h[1] === s.me && isBot(h[0], s.players)) {
        P_.taken++;
        if (P_.taken === 1) P_.events.push({ kind: "처음 맞음", at: h[5] });
      }
    }
    // 설치와 해체 (설치된 소식 바로 앞의 planting, 해체로 끝난 소식 바로 앞의 defusing 이 나)
    for (const x of s.rounds) {
      const a = P_.prev;
      const b = x.m;
      if (a && b.planted != null && a.planted == null && a.bomb?.planting?.id === s.me) P_.plants++;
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
      const enough = part === "wolf" ? P_.plants >= 1 && P_.rounds >= 2 : P_.defuses >= 1 && P_.rounds >= 2;
      if ((r?.phase === "prep" && (P_.rounds >= ROUNDS || enough)) || elapsed > 20 * 60 || r?.phase === "over") break;
    }
    if (!s.locked) await relock();
    const cam = s.cam?.split(":").map(Number);
    const alive = s.hp > 0 && !s.spec && !!cam;
    if (!alive || !fight) {
      await release();
      eHeld = false;
      await wait(100);
      continue;
    }
    const [, x, y, z, yaw, pitch] = cam;
    const eye = [x, y, z];
    // 내 몸: 앉기 키를 누르고 있으면 앉은 몸 (눈 1.05m, 몸 1.15m), 아니면 선 몸 (1.7m, 1.8m)
    const sitting = keys.has("KeyC");
    const feet = z - (sitting ? 1.05 : 1.7);
    const myH = sitting ? 1.15 : 1.8;
    const others = s.others.map((a) => ({ id: a[0], team: a[1] ? "tiger" : "wolf", x: a[2], y: a[3], z: a[4], yaw: a[5], pitch: a[6], h: a[7], dead: !!(a[8] & 1), life: a[10] }));
    const enemies = others.filter((o) => o.team !== s.team && !o.dead && isBot(o.id, s.players));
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
    const fightNow = target && Math.hypot(target.x - x, target.y - y) < 35 && !busy;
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
    // 갈 곳과 할 일
    let goal = null;
    let faceYaw = null;
    let facePitch = 0;
    let useE = false;
    if (!bomb) {
      const near = enemies.sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y]))[0];
      // 60초 뒤부터는 상자 뒤에서 지킨다 (30초마다, 그리고 다시 태어나면 다시 고른다)
      // 30m 안에 상대가 있으면 2초마다 그 상대의 지금 눈에서 머리만 보이는 자리로 다시 고른다
      const close = near && dist([near.x, near.y], [x, y]) < 30;
      if (elapsed > 60 && close && (!P_.hide || now - P_.hide.at > 2000)) {
        const hh = hideHeadOnly([x, y], near);
        if (hh) (P_.hide = { ...hh, at0: hh.at, at: now }), (P_.hides = (P_.hides ?? 0) + 1);
      }
      if (elapsed > 60 && near && (!P_.hide || now - P_.hide.at > 30_000 || (P_.hide.at0 && dist([x, y], P_.hide.at0) > 25))) {
        const h = hideFrom([x, y], near);
        P_.hide = h ? { ...h, at0: h.at, at: now } : { at: now, none: true };
        if (h) P_.hides = (P_.hides ?? 0) + 1;
      }
      if (P_.hide && !P_.hide.none && elapsed > 60) {
        if (dist([x, y], P_.hide.at0) > 0.3) goal = P_.hide.at0;
        else (faceYaw = P_.hide.look), (P_.atHide = (P_.atHide ?? 0) + 1);
      } else goal = near ? [near.x, near.y] : null;
    } else if (part === "wolf") {
      if (r.planted == null && myBomb?.carrier === me) {
        // 고른 지점의 설치 자리 (라운드마다 지점을 바꾼다)
        if (!bombGoal) {
          const sites = PLAN.sites.map((q) => q.id);
          const site = sites[siteIdx % sites.length];
          bombGoal = PLANTS.filter((p) => p.site === site)[0]?.at ?? PLANTS[0].at;
        }
        goal = bombGoal;
        if (dist([x, y], goal) < 0.35) (useE = true), (goal = null);
      } else if (r.planted != null && myBomb?.at) {
        goal = dist([x, y], myBomb.at) > 4 ? myBomb.at.slice(0, 2) : null;
      } else if (myBomb?.dropped?.at) goal = myBomb.dropped.at.slice(0, 2);
      else {
        const near = enemies.sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y]))[0];
        goal = near ? [near.x, near.y] : null;
      }
    } else {
      // 설치 뒤: 폭탄 12m 안에 산 상대가 있고 폭탄 시계가 15초 넘게 남았으면 기다리며 (머리만 내놓는 상자 뒤에서) 싸우고, 없어지면 들어가 해체
      const left = r.planted != null ? (r.planted + BOMB_TICKS - s.rt) / 60 : null;
      const guards = r.planted != null && myBomb?.at ? enemies.filter((e) => dist([e.x, e.y], myBomb.at) < 12) : [];
      const near = enemies.sort((a, b) => dist([a.x, a.y], [x, y]) - dist([b.x, b.y], [x, y]))[0];
      // 지키는 봇이 둘 넘거나, 이 라운드에 아직 내다보지 않았으면 기다린다 (한 번 내다본 뒤에는 하나 남짓이면 들어간다)
      const peeked = P_.peekRound === r.round && P_.peekAt && now - P_.peekAt > 2500;
      const holdBack = r.planted != null && myBomb?.at && guards.length && left > 12 && !busy && (guards.length > 1 || !peeked);
      if (r.planted != null && myBomb?.at && !holdBack) {
        const b = myBomb.at;
        if (dist([x, y], b) < 1.0) {
          useE = true;
          faceYaw = bearing([x, y], b);
          facePitch = Math.atan2((b[2] ?? 0) + 0.1 - z, Math.max(0.3, dist([x, y], b)));
        } else goal = b.slice(0, 2);
      } else {
        // 설치 전 (와 설치 뒤 기다림): 가장 가까운 상대 봇에게 머리만 내놓는 상자 뒤 자리 (3초마다 다시 본다), 없으면 장터의 지킬 자리
        if (holdBack && (!P_.hide || now - P_.hide.at > 3000)) {
          const h = hideHeadOnly([x, y], guards[0]);
          if (h && (!P_.hide?.at0 || dist(h.at, P_.hide.at0) > 0.3)) P_.hides = (P_.hides ?? 0) + 1;
          P_.hide = h ? { ...h, at0: h.at, at: now } : { at: now, none: true };
        }
        if (!holdBack) P_.hide = null;
        // 설치 뒤 기다림인데 머리만 내놓을 자리가 없으면 기다리지 않고 해체하러 간다
        if (holdBack && P_.hide?.none) (goal = myBomb.at.slice(0, 2)), (P_.hide = null);
        const pk = P_.hide && !P_.hide.none ? { at: P_.hide.at0, look: P_.hide.look } : PEEKS[peekIdx % PEEKS.length];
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
    const atHide = !goal && faceYaw !== null && P_.hide && !P_.hide.none && P_.hide.at0 && dist([x, y], P_.hide.at0) < 0.4;
    if (atHide) {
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
    const name = `${part}_${String(k + 1).padStart(2, "0")}_${e.kind.replace(/ /g, "")}`;
    const file = join(out, "장면", `${name}.png`);
    await sheet(browser, pick.map((q) => q.file), pick.map((q) => `${PART_NAME[part]} ${e.kind} ${((q.t - e.at) / 1000).toFixed(1)}초`), file, 4, 400);
    P_.sheets.push(relative(ROOT, file));
  }
  await page.close({ runBeforeUnload: true }).catch(() => {});
  await ctx.close().catch(() => {});
  rmSync(frameDir, { recursive: true, force: true });
  const reacted = P_.eps.filter((e) => e.shot !== null && e.shot - e.start <= 90).length;
  log(`${PART_NAME[part]} 보인 표본 (다리 몸통 머리) ${JSON.stringify(P_.visSamples ?? {})}, 상자 뒤 고른 번 ${P_.hides ?? 0}, 상자 뒤에 선 표본 ${P_.atHide ?? 0}, 내다본 번 ${P_.peekTries ?? 0}, 꾀기 ${P_.lures ?? 0}, 상자 뒤에서 상대 눈의 내 선 몸 ${JSON.stringify(P_.peekCheck ?? {})}`);
  log(`${PART_NAME[part]} 끝: 토막 ${P_.eps.length} (1.5초 안 쏨 ${reacted}), 머리만 ${P_.peeks.length}, 맞힘 ${P_.given}, 맞음 ${P_.taken}, 설치 ${P_.plants}, 해체 ${P_.defuses}, 서 있기만 ${P_.idle.length} / ${P_.segs}`);
  return P_;
}

for (const part of PARTS) await playPart(part);
await browser.close();

// ------------------------------------------------------------ 판정
const parts = PARTS.map((p) => record.parts[p]);
const name = (p) => PART_NAME[p.part];
const tgt = [...parts.map((p) => p.targets), extraTargets.query, extraTargets.hello];
check("hp_targets", tgt.some((v) => v === null || v === undefined) ? NaN : tgt.reduce((a, b) => a + b, 0), `${parts.map((p) => `${name(p)} ${p.targets ?? "모름"}`).join(", ")}, 주소로 켜 봄 ${extraTargets.query ?? "모름"}, hello 로 켜 봄 ${extraTargets.hello ?? "모름"}`);
check("hp_foes", Math.min(...parts.map((p) => p.foes ?? 0)), parts.map((p) => `${name(p)} ${p.foes}`).join(", "));
const eps = parts.flatMap((p) => p.eps);
const peeks = parts.flatMap((p) => p.peeks);
const firsts = eps.filter((e) => e.shot !== null).map((e) => (e.shot - e.start) / 60).sort((a, b) => a - b);
check("hp_react_n", eps.length, parts.map((p) => `${name(p)} ${p.eps.length}`).join(", "));
check("hp_react", eps.length ? (100 * eps.filter((e) => e.shot !== null && e.shot - e.start <= 90).length) / eps.length : NaN, `${eps.filter((e) => e.shot !== null && e.shot - e.start <= 90).length} / ${eps.length}`);
check("hp_react_med", firsts.length ? firsts[Math.floor(firsts.length / 2)] : NaN, `쏜 토막 ${firsts.length}`);
check("hp_peek_n", peeks.length, parts.map((p) => `${name(p)} ${p.peeks.length}`).join(", "));
check("hp_peek", peeks.length ? (100 * peeks.filter((e) => e.shot !== null && e.shot - e.start <= 120).length) / peeks.length : NaN, `${peeks.filter((e) => e.shot !== null && e.shot - e.start <= 120).length} / ${peeks.length}`);
check("hp_given", Math.min(...parts.map((p) => p.given)), parts.map((p) => `${name(p)} ${p.given}`).join(", "));
check("hp_taken", Math.min(...parts.map((p) => p.taken)), parts.map((p) => `${name(p)} ${p.taken}`).join(", "));
if (record.parts.wolf) check("hp_plant", record.parts.wolf.plants, `${record.parts.wolf.rounds}라운드`);
if (record.parts.tiger) check("hp_defuse", record.parts.tiger.defuses, `${record.parts.tiger.rounds}라운드`);
check("hp_idle", parts.reduce((a, p) => a + p.idle.length, 0), `잰 싸움과 목숨 ${parts.reduce((a, p) => a + p.segs, 0)}${parts.some((p) => p.idle.length) ? `: ${parts.flatMap((p) => p.idle.map((i) => `${name(p)} ${i.key} ${i.sec}초`)).join(", ")}` : ""}`);
check("hp_errors", errors.length, errors.slice(0, 3).join(" / "));
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
const text = JSON.stringify({ ...record, extraTargets, rows, failed, errors: errors.slice(0, 20) }, null, 1);
writeFileSync(join(out, "결과.json"), SEOUL ? remote.mask(text) : text);
console.log(`장면 그림: ${parts.flatMap((p) => p.sheets ?? []).join(", ")}`);
console.log(`\n기록: ${relative(ROOT, out)}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.10)`);
