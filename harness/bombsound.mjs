// 폭탄 폭발 소리 검사 (기획서 5-7 넷째 지시, docs/소리.md 3.5, docs/하네스.md 54.4). 금은 docs/소리.md 3.5 의 표에서 읽는다.
// 배포 빌드를 실제 크롬 두 창과 실제 시계로 돌린다. 봇 없는 폭탄전 방 하나에 공격 창 A (청랑) 와 수비 창 B (적호).
// 하네스는 시작 자리를 정하지 않는다 (서울에서도 같은 판이 돌게): 두 창 모두 걸어서 간다 (harness/bombplay.mjs 의 steer).
// A 는 라운드마다 우물터의 설치 자리로 걸어가 E 를 눌러 설치하고 그 자리에 앉아 있다. 폭탄은 서버 시계대로 터지고, 라운드 끝 판과
// 다음 준비로 그대로 넘어간다 (하네스가 터뜨리지 않는다). B 는 듣는 자리로 걸어가 audioTap (soundtap.mjs) 으로 두 귀를 녹음한다.
//   1라운드 '가까이': B 가 폭탄 자리 10m 에서 A 의 소총 세 발을 듣고 (견줄 총소리), 5m 로 다가가 등 뒤로 세열 하나를 던져 듣고,
//                     A 가 설치한 폭탄을 5m 에서 듣는다 (낮은 쪽 몫, 수류탄과 다름, 귀 울림)
//   2라운드 '먼 자리': 폭탄에서 길로 가장 먼 시작 자리에서 폭탄을 왼쪽 90도에 두고 선다 (크기, 방향, 먼 느낌)
//   3라운드 '벽 너머': 폭탄과 귀 사이 곧은 줄이 담에 막힌 25 ~ 40m 자리
//   4라운드 '죽어서': 같은 벽 너머 자리에서 설치된 뒤 제 발밑에 세열을 던져 쓰러지고 구경 화면에서 듣는다
// 모든 라운드에서 끝 판 (#round-end) 이 처음 보인 때와 폭발 소리 첫머리, 꼬리, 끊김 (다음 준비가 열리는 5초를 넘어), 클리핑을 잰다.
//
//   cd harness && npm run bombsound                     # 이 맥의 서버 (배포처럼 시험 자리 길 없이)
//   cd harness && npm run bombsound -- --seoul          # 서울 배포본 (주소는 찍지 않는다)
//   cd harness && npm run bombsound -- --root <사본>    # 다른 폴더 (고치기 전 사본)

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { BOXES, NAV, PLAN, steer, yawTo } from "./bombplay.mjs";
import { isOpen } from "./bomblib.mjs";
import { audioTap, pull } from "./soundtap.mjs";
import { bandShare, measure, ringing, wav } from "./soundlib.mjs";
import { clearLine } from "../shared/sim/grenade.js";
import { findPath } from "../client/src/bot/nav.js";
import { buildBotMap } from "../shared/bot/map.js";
import { useUnlisted } from "./unlisted.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SEOUL = args.includes("--seoul");
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", SEOUL ? "서울" : SRC === resolve(ROOT) ? "지금" : relative(ROOT, SRC) || "사본");
const SENS = 0.0022; // 마우스 한 칸의 시선 (humanplay.mjs 와 같다)
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const db = (p) => 10 * Math.log10(p + 1e-20);

// ------------------------------------------------------------ 금 (docs/소리.md 3.5)
const md = readFileSync(join(ROOT, "docs", "소리.md"), "utf8");
const gm = md.match(/<!-- 폭탄 폭발 목표 시작 -->([\s\S]*?)<!-- 폭탄 폭발 목표 끝 -->/);
if (!gm) throw new Error("docs/소리.md 에 폭탄 폭발 목표 표가 없다");
const GOLD = {};
for (const line of gm[1].split("\n").filter((l) => l.startsWith("| ") && l.includes("`"))) {
  const c = line.split("|").map((s) => s.trim());
  const key = c[2].replace(/`/g, "");
  const m = c[3].match(/(-?\d+(?:\.\d+)?)\s*(이상|이하)?/);
  if (!m) continue;
  GOLD[key] = { name: c[1], v: Number(m[1]), dir: m[2] === "이하" ? "le" : m[2] === "이상" ? "ge" : "eq" };
}
const rows = [];
function check(key, value, note = "") {
  const g = GOLD[key];
  if (!g) throw new Error(`금 표에 ${key} 가 없다`);
  const ok = value != null && Number.isFinite(value) && (g.dir === "ge" ? value >= g.v : g.dir === "le" ? value <= g.v : value === g.v);
  rows.push({ key, ok, name: g.name, value: value == null || !Number.isFinite(value) ? "못 잼" : `${+value.toFixed(3)}${note ? ` (${note})` : ""}`, gold: `${g.v} ${g.dir === "ge" ? "이상" : g.dir === "le" ? "이하" : ""}`.trim() });
}

// ------------------------------------------------------------ 자리 (평면도와 봇 지도로)
const BOTMAP = buildBotMap(PLAN);
const wellPlants = BOTMAP.plants.filter((p) => p.site === "well").map((p) => p.at);
let P0 = wellPlants[0];
const pathLen = (a, b) => {
  const p = findPath(NAV, a, b);
  if (!p) return Infinity;
  let L = dist(a, p[0]);
  for (let i = 1; i < p.length; i++) L += dist(p[i - 1], p[i]);
  return L;
};
const eyeAt = (q) => [q[0], q[1], 1.6];
const sees = (q, bomb) => clearLine(BOXES, eyeAt(q), [bomb[0], bomb[1], 0.4]);
// 걷는 칸 후보 (1m 걸음, 몸 반지름 0.4 가 비고 길에서 닿는 곳)
const cands = [];
for (let x = 1; x < PLAN.size[0]; x += 1) for (let y = 1; y < PLAN.size[1]; y += 1) if (isOpen(PLAN, BOXES, x, y, 0.4)) cands.push([x, y]);
const reach = (q) => pathLen(PLAN.spawns.find((s) => s.team === "defend").at, q) < Infinity;
const pick = (lo, hi, ok, near) => cands.filter((q) => dist(q, P0) >= lo && dist(q, P0) <= hi && ok(q) && reach(q)).sort((a, b) => Math.abs(dist(a, P0) - near) - Math.abs(dist(b, P0) - near))[0] ?? null;
// 설치 자리: 우물터 설치 자리 가운데 10m 와 5m 에 폭탄이 보이는 걷는 칸이 있는 첫 자리 (우물터는 좁아 첫 자리는 10m 에서 보이는 칸이 없다)
const SPOT = {};
for (const q of wellPlants) {
  P0 = q;
  SPOT.ref = pick(9, 11, (c) => sees(c, P0) && clearLine(BOXES, eyeAt(c), eyeAt(P0)), 10);
  SPOT.near = pick(4.5, 5.5, (c) => sees(c, P0) && clearLine(BOXES, eyeAt(c), eyeAt(P0)), 5);
  if (SPOT.ref && SPOT.near) break;
}
SPOT.far = PLAN.spawns.map((s) => s.at).sort((a, b) => pathLen(b, P0) - pathLen(a, P0))[0];
// 벽 너머: 곧은 줄이 눈 높이와 무릎 높이 모두 막힌 자리 (담 하나 넘게)
SPOT.wall = pick(25, 40, (q) => !sees(q, P0) && !clearLine(BOXES, [q[0], q[1], 0.5], [P0[0], P0[1], 0.5]) && !clearLine(BOXES, eyeAt(q), eyeAt(P0)), 32);
const ROUNDS = [
  { n: 1, key: "near", name: "가까이", at: SPOT.near },
  { n: 2, key: "far", name: "먼 자리", at: SPOT.far },
  { n: 3, key: "wall", name: "벽 너머", at: SPOT.wall },
  { n: 4, key: "dead", name: "죽어서", at: SPOT.wall },
];
for (const [k, v] of Object.entries(SPOT)) if (!v) throw new Error(`듣는 자리 ${k} 를 찾지 못했다`);
log(`설치 자리 (${P0.map((v) => v.toFixed(1))}), 견줄 총소리 ${dist(SPOT.ref, P0).toFixed(1)}m, 가까이 ${dist(SPOT.near, P0).toFixed(1)}m, 먼 자리 곧은 ${dist(SPOT.far, P0).toFixed(1)}m 길 ${pathLen(SPOT.far, P0).toFixed(1)}m, 벽 너머 ${dist(SPOT.wall, P0).toFixed(1)}m`);

// ------------------------------------------------------------ 서버와 크롬
const out = join(makeOutDir("bombsound"), LABEL);
mkdirSync(join(out, "소리"), { recursive: true });
mkdirSync(join(out, "장면"), { recursive: true });
let BASE;
if (SEOUL) {
  const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
  await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
  BASE = remote.SITE.replace(/\/$/, "");
} else {
  const DIST = mkdtempSync(join(tmpdir(), "hodlstrike-bombsound-"));
  onShutdown(() => rmSync(DIST, { recursive: true, force: true }));
  await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), DIST, {}, { deploy: true });
  const server = spawn(process.execPath, [join(SRC, "server", "src", "main.js"), "--static", DIST], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 20초 안에 듣기 시작하지 않았다")), 20_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
  });
  BASE = `http://127.0.0.1:${port}`;
}
const browser = await launchLive();
const errors = [];

// 페이지 안: 라운드 소식, 남의 수류탄 자리 (snap), 끝 판이 처음 보인 때
function bsTrace() {
  const tr = (window.__bs = { me: null, team: null, room: null, r: null, rounds: [], nades: {}, panel: [], ws: null });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      const self = this;
      const send = this.send.bind(this);
      this.send = (d) => {
        if (typeof d === "string" && d.includes('"t":"hello"')) tr.ws = self;
        return send(d);
      };
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), (tr.room = m.room);
          else if (m.t === "roster" && tr.me != null) {
            const mine = (m.players ?? []).find((p) => p.id === tr.me);
            if (mine?.team) tr.team = mine.team;
          }
          else if (m.t === "round") {
            if (!tr.r || tr.r.phase !== m.phase || tr.r.round !== m.round || !!tr.r.result !== !!m.result || tr.r.planted !== m.planted) tr.rounds.push({ at: performance.now(), round: m.round, phase: m.phase, planted: m.planted, result: m.result?.reason ?? null });
            tr.r = m;
          } else if (m.t === "snap" && m.nades) for (const n of m.nades) tr.nades[`${n[0]}:${n[1]}`] = { by: n[0], type: n[2], at: [n[3], n[4], n[5]], t: performance.now() };
        } catch {}
      });
    }
  };
  let shown = false;
  const look = () => {
    const el = document.getElementById("round-end");
    // 끝 판은 position: fixed 라 offsetParent 가 늘 null 이다. hidden 과 계산된 display, visibility 로 본다
    const vis = !!el && !el.hidden && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden";
    if (vis && !shown) tr.panel.push({ at: performance.now(), round: tr.r?.round ?? null, text: el.textContent });
    shown = vis;
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
async function openPage(name, query = "", tap = false) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(bsTrace);
  if (tap) await ctx.addInitScript(audioTap, {});
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  await page.goto(`${BASE}/${query}`, { timeout: 60_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  return { ctx, page };
}
// 한 창의 손: 마우스로 고개를 돌리고 키를 누른다 (humanplay.mjs 와 같은 셈)
function hands(page) {
  const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  const keys = new Set();
  const h = {
    async lock() {
      if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press("Escape");
      await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
      await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
      await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
      mouse.x = VIEWPORT.width / 2;
      mouse.y = VIEWPORT.height / 2;
    },
    async look(dyaw, dpitch) {
      const dx = Math.max(-220, Math.min(220, -dyaw / SENS));
      const dy = Math.max(-120, Math.min(120, -dpitch / SENS));
      if (mouse.x + dx < 30 || mouse.x + dx > VIEWPORT.width - 30 || mouse.y + dy < 120 || mouse.y + dy > VIEWPORT.height - 120) await h.lock();
      for (let k = 1; k <= 3; k++) await page.mouse.move(mouse.x + (dx * k) / 3, mouse.y + (dy * k) / 3);
      mouse.x += dx;
      mouse.y += dy;
    },
    async key(code, on) {
      if (on === keys.has(code)) return;
      on ? (keys.add(code), await page.keyboard.down(code)) : (keys.delete(code), await page.keyboard.up(code));
    },
    async release() {
      for (const c of [...keys]) await h.key(c, false);
    },
    async state() {
      return page.evaluate(() => {
        const c = (document.body.dataset.cam ?? "").split(":").map(Number);
        const vis = (id) => {
          const el = document.getElementById(id);
          return !!el && !el.hidden && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden";
        };
        return { cam: c.length >= 6 ? { x: c[1], y: c[2], z: c[3], yaw: c[4], pitch: c[5] } : null, hp: Number(document.getElementById("hp")?.textContent ?? "0"), hint: vis("use-hint"), r: window.__bs.r, me: window.__bs.me, team: window.__bs.team };
      });
    },
    // 시선을 yaw, pitch 로 (몇 번 나눠 맞춘다)
    async face(yaw, pitch = 0) {
      for (let k = 0; k < 6; k++) {
        const s = await h.state();
        if (!s.cam) return;
        const dy = wrap(yaw - s.cam.yaw);
        const dp = pitch - s.cam.pitch;
        if (Math.abs(dy) < 0.03 && Math.abs(dp) < 0.03) return;
        await h.look(dy, dp);
        await wait(60);
      }
    },
    // goal 까지 걷는다 (steer). 다 오면 true
    async walk(st, goal, until) {
      while (Date.now() < until) {
        const s = await h.state();
        if (!s.cam || s.hp <= 0) return (h.why = `cam ${!!s.cam}, hp ${s.hp}`), false;
        if (s.r?.phase !== "fight" || s.r?.result) return (h.why = `phase ${s.r?.phase} ${s.r?.result?.reason ?? ""}`), false;
        const step = steer(st, [s.cam.x, s.cam.y], goal, Date.now() / 1000, 0.4);
        if (!step) {
          await h.key("KeyW", false);
          return true;
        }
        if (step.back) {
          await h.key("KeyW", false);
          await h.key("KeyS", true);
          await h.key(step.side === "left" ? "KeyA" : "KeyD", true);
          await wait(450);
          await h.key("KeyS", false);
          await h.key(step.side === "left" ? "KeyA" : "KeyD", false);
          continue;
        }
        const dy = wrap(step.yaw - s.cam.yaw);
        if (Math.abs(dy) > 0.08 || Math.abs(s.cam.pitch) > 0.1) await h.look(dy, -s.cam.pitch);
        await h.key("KeyW", Math.abs(dy) < 0.6);
        await wait(40);
      }
      await h.key("KeyW", false);
      const s = await h.state();
      h.why = `시간, 자리 (${s.cam?.x?.toFixed(1)}, ${s.cam?.y?.toFixed(1)}) 목표 (${goal.map((v) => v.toFixed(1))}) 걸림 ${st.stucks ?? 0}`;
      return false;
    },
    async click() {
      await page.mouse.down();
      await wait(50);
      await page.mouse.up();
    },
  };
  return h;
}
const shot = async (page, name) => {
  const f = join(out, "장면", `${name}.png`);
  await page.screenshot({ path: f }).catch(() => {});
  return f;
};

// ------------------------------------------------------------ 방 열기
const A = await openPage("공격 A");
const gpu = await liveGpu(A.page).catch(() => null);
await A.page.click("#nick");
await A.page.keyboard.type("가람", { delay: 30 });
const on = await A.page.$("#bot-on");
if (on && (await on.isChecked())) await on.click();
await A.page.click("#make-bomb");
await A.page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
const link = await A.page.inputValue("#room-link");
const B = await openPage("수비 B", link.replace(/^https?:\/\/[^/]+\//, ""), true);
await B.page.click("#nick");
await B.page.keyboard.type("나루", { delay: 30 });
await B.page.click("#join-room");
await B.page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
// C: 두 번째 수비. 시작 자리에 서 있기만 한다 (4라운드에 B 가 쓰러져도 라운드가 폭발까지 이어지게. 수비가 B 하나면 B 가 쓰러진 틱에 갈린다)
const C = await openPage("수비 C", link.replace(/^https?:\/\/[^/]+\//, ""));
await C.page.click("#nick");
await C.page.keyboard.type("다솜", { delay: 30 });
await C.page.click("#join-room");
await C.page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
// 팀 맞추기가 C 를 청랑에 앉히면 방 안의 적호 단추로 옮긴다
if ((await C.page.evaluate(() => window.__bs.team)) !== (await B.page.evaluate(() => window.__bs.team))) {
  await C.page.click("#team-tiger").catch(() => {});
  await C.page.waitForFunction(() => window.__bs.team === "tiger" || [...document.querySelectorAll("#roster li, #roster tr")].length > 0, null, { timeout: 5000 }).catch(() => {});
  await wait(800);
}
const hA = hands(A.page);
const hB = hands(B.page);
await hA.lock();
await hB.lock();
const timeOriginB = await B.page.evaluate(() => performance.timeOrigin);
const perfB = (wall) => wall - timeOriginB;
await hands(C.page).lock();
const teams = { A: (await hA.state()).team, B: (await hB.state()).team, C: await C.page.evaluate(() => window.__bs.team) };
if (teams.B === teams.A || teams.C !== teams.B) throw new Error(`팀이 뜻과 다르다 (A ${teams.A}, B ${teams.B}, C ${teams.C})`);
log(`방 ${await A.page.evaluate(() => window.__bs.room)}: A ${teams.A}, B ${teams.B}${gpu ? `, ${gpu.renderer ?? ""}` : ""}`);

// ------------------------------------------------------------ 라운드마다
const R = {};
const notes = [];
async function waitPhase(page, round, phase, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const r = await page.evaluate(() => window.__bs.r);
    if (r && r.round === round && r.phase === phase && !r.result) return true;
    if (r && r.round > round) return false;
    await wait(100);
  }
  return false;
}
// A: 설치 자리로 걸어가 설치한다. 설치되면 앉아 있는다
async function attacker(round, before) {
  const st = {};
  const until = Date.now() + 90_000;
  if (!(await hA.walk(st, P0, until))) notes.push(`${round}라운드: A 가 설치 자리에 닿지 못했다 (${hA.why})`), log(`${round}라운드 A 걷기 멈춤: ${hA.why}`);
  {
    const s = await hA.state();
    log(`${round}라운드 A (${s.cam?.x?.toFixed(1)}, ${s.cam?.y?.toFixed(1)}) 설치 자리까지 ${s.cam ? dist([s.cam.x, s.cam.y], P0).toFixed(1) : "?"}m, 안내 ${s.hint}, 폭탄 주인 ${s.r?.bomb?.carrier} (나 ${s.me}), 단계 ${s.r?.phase}`);
    await shot(A.page, `A_${round}_설치자리`);
  }
  if (before) await before();
  for (let k = 0; Date.now() < until && k < 600; k++) {
    const s = await hA.state();
    if (s.r?.planted != null) break;
    if (s.r?.result || s.hp <= 0) break;
    if (s.hint || s.r?.bomb?.planting?.id === s.me) await hA.key("KeyE", true);
    else {
      await hA.key("KeyE", false);
      // 안내가 뜨지 않으면 설치 자리 둘레로 조금 옮긴다
      await hA.walk(st, wellPlants[(k >> 4) % wellPlants.length], Date.now() + 2500);
    }
    await wait(80);
  }
  await hA.key("KeyE", false);
  await hA.key("KeyC", true);
  const s = await hA.state();
  return s.r?.planted != null;
}
// 폭발 소식부터 끝 판과 다음 준비 (5 + 4초) 를 지나 녹음을 받는다
async function harvest(round, photos = false) {
  const until = Date.now() + 60_000;
  let res = null;
  while (Date.now() < until) {
    res = await B.page.evaluate(() => window.__bs.r);
    if (res?.round === round && res.result) break;
    await wait(100);
  }
  const reason = res?.result?.reason ?? null;
  const me = await hB.state();
  // 가까운 폭발의 화면 (흔들림과 불덩이): 결과 소식 뒤 0 ~ 1.2초에 여섯 장
  if (photos) {
    const files = [];
    for (let k = 0; k < 6; k++) files.push(await shot(B.page, `1_가까이_폭발_${k + 1}`)), await wait(150);
    await sheet(browser, files, files.map((_, k) => `가까이 5m 폭발 ${k + 1}`), join(out, "장면", "1_가까이_폭발.png"), 3, 427).catch(() => {});
  }
  await wait(9500);
  const rec = await pull(B.page);
  const info = await B.page.evaluate((n) => ({ panel: window.__bs.panel.filter((p) => p.round === n), rounds: window.__bs.rounds.filter((x) => x.round === n || x.round === n + 1) }), round);
  await B.page.evaluate(() => (window.__tap.chunks.length = 0));
  return { rec, reason, me, ...info };
}

// 1라운드: 가까이 (견줄 총소리, 세열, 폭탄 5m)
const ref = { shots: [], frag: null };
{
  const n = 1;
  await waitPhase(A.page, n, "fight", 40_000);
  const r1 = await A.page.evaluate(() => window.__bs.r);
  if (r1?.attack !== teams.A) throw new Error(`1라운드 공격이 A (${teams.A}) 가 아니라 ${r1?.attack} 다 (검사를 고친다)`);
  const bWalk = (async () => {
    const st = {};
    await hB.walk(st, SPOT.ref, Date.now() + 60_000);
    await hB.face(yawTo(SPOT.ref, P0), 0);
  })();
  const plantP = attacker(n, async () => {
    await bWalk;
    // 견줄 총소리: A 가 하늘로 소총 세 발 (1.5초 사이)
    const s = await hA.state();
    await hA.face(s.cam.yaw, 0.7);
    for (let k = 0; k < 3; k++) {
      const sa = await hA.state();
      const sb = await hB.state();
      ref.shots.push({ wall: Date.now(), d: sa.cam && sb.cam ? dist([sa.cam.x, sa.cam.y], [sb.cam.x, sb.cam.y]) : null });
      await hA.click();
      await wait(1500);
    }
    await hA.face(s.cam.yaw, 0);
    // B: 5m 로 다가가 등 뒤로 세열 하나
    const st = {};
    await hB.walk(st, SPOT.near, Date.now() + 20_000);
    await hB.face(wrap(yawTo(SPOT.near, P0) + Math.PI), -0.25);
    await B.page.keyboard.press("Digit4");
    await wait(800);
    ref.frag = { wall: Date.now() };
    await hB.click();
    await wait(3500);
    const nades = await A.page.evaluate(() => window.__bs.nades);
    const sb = await hB.state();
    const mine = Object.values(nades).filter((x) => x.by === sb.me);
    const last = mine.filter((x) => x.type === "frag").sort((a, b) => b.t - a.t)[0];
    ref.frag.at = last?.at ?? null;
    ref.frag.d = last && sb.cam ? Math.hypot(last.at[0] - sb.cam.x, last.at[1] - sb.cam.y) : null;
    ref.frag.n = mine.length;
    // 다시 소총으로, 폭탄을 본다
    await B.page.keyboard.press("Digit1");
    await hB.face(yawTo(SPOT.near, P0), 0);
  });
  const planted = await plantP;
  log(`1라운드 가까이: 설치 ${planted}, 견줄 총소리 ${ref.shots.map((x) => x.d?.toFixed(1)).join(", ")}m, 세열 ${ref.frag?.d?.toFixed(1) ?? "?"}m`);
  R.near = await harvest(n, true);
  R.near.planted = planted;
}
// 2 ~ 4라운드
const LAST = Number(opt("--rounds", 4));
for (const rd of ROUNDS.slice(1, LAST)) {
  const n = rd.n;
  if (!(await waitPhase(A.page, n, "fight", 40_000))) {
    notes.push(`${n}라운드 싸움이 열리지 않았다`);
    break;
  }
  const bJob = (async () => {
    const st = {};
    const ok = await hB.walk(st, rd.at, Date.now() + 60_000);
    if (!ok) notes.push(`${n}라운드 B 가 듣는 자리에 닿지 못했다 (${hB.why})`), log(`${n}라운드 B 걷기 멈춤: ${hB.why}`);
    // 먼 자리는 폭탄을 왼쪽 90도에, 나머지는 폭탄 쪽을 본다
    await hB.face(rd.key === "far" ? wrap(yawTo(rd.at, P0) - Math.PI / 2) : yawTo(rd.at, P0), 0);
  })();
  const planted = await attacker(n);
  await bJob;
  if (rd.key === "dead" && planted) {
    // A 가 B 에게 걸어가 쏜다 (B 는 벽 너머 자리에 서 있다). 수비 C 가 살아 있어 라운드는 폭발까지 간다
    const st = {};
    await hA.key("KeyC", false);
    const before = await hB.state(); // 쓰러지기 전 B 의 자리 (쓰러진 뒤의 눈은 구경하는 사람의 것이다)
    const until = Date.now() + 25_000;
    while (Date.now() < until) {
      const a = await hA.state();
      const bb = await hB.state();
      if (bb.hp <= 0 || !a.cam || !bb.cam || a.r?.result) break;
      const eye = [a.cam.x, a.cam.y, a.cam.z];
      const chest = [bb.cam.x, bb.cam.y, bb.cam.z - 0.45];
      if (dist(eye, chest) < 25 && clearLine(BOXES, eye, chest)) {
        await hA.key("KeyW", false);
        await hA.face(yawTo(eye, chest), Math.atan2(chest[2] - eye[2], dist(eye, chest)));
        for (let k = 0; k < 4; k++) await hA.click(), await wait(110);
        await wait(250);
      } else await hA.walk(st, [bb.cam.x, bb.cam.y], Date.now() + 600);
    }
    await hA.key("KeyW", false);
    await wait(800);
    R.deadAt = { at: before.cam ? [+before.cam.x.toFixed(1), +before.cam.y.toFixed(1)] : null, hp: (await hB.state()).hp, spectate: await B.page.evaluate(() => { const el = document.getElementById("spectate"); return !!el && !el.hidden; }) };
  }
  log(`${n}라운드 ${rd.name}: 설치 ${planted}${R.deadAt && rd.key === "dead" ? `, B 체력 ${R.deadAt.hp}, 구경 ${R.deadAt.spectate}` : ""}`);
  R[rd.key] = await harvest(n);
  R[rd.key].planted = planted;
  if (rd.key === "dead") R[rd.key].shot = await shot(B.page, "4_죽어서_끝판뒤");
}
await hA.release();
await hB.release();

// ------------------------------------------------------------ 재기
const M = {};
const WIN = 0.4;
// 400ms 창 크기 (두 귀 힘의 평균) 의 가장 큰 값 (dBFS). [from, to) 표본
function loud400(rec, from, to) {
  const w = Math.round(WIN * rec.rate);
  const h = Math.round(0.01 * rec.rate);
  let best = -Infinity;
  for (let s = Math.max(0, from); s + w <= Math.min(rec.x.length, to); s += h) {
    let e = 0;
    for (let i = s; i < s + w; i++) e += (rec.xl[i] * rec.xl[i] + rec.xr[i] * rec.xr[i]) / 2;
    best = Math.max(best, db(e / w));
  }
  return best;
}
const env50 = (rec, from, to) => {
  const w = Math.round(0.05 * rec.rate);
  const outv = [];
  for (let s = Math.max(0, from); s + w <= Math.min(rec.x.length, to); s += w) {
    let e = 0;
    for (let i = s; i < s + w; i++) e += (rec.xl[i] * rec.xl[i] + rec.xr[i] * rec.xr[i]) / 2;
    outv.push(db(e / w));
  }
  return outv;
};
const idxOfPerf = (rec, perf) => Math.round((rec.ctxOf(perf) - rec.t0) * rec.rate);
// 폭발 첫머리: 끝 판 -1.5 ~ +3초 안에서 50ms 크기가 그 창의 가장 큰 값 -20dB 를 처음 넘는 곳
function blast(key) {
  const g = R[key];
  if (!g?.rec) return null;
  const rec = g.rec;
  const panelPerf = g.panel[0]?.at ?? null;
  const resultPerf = g.rounds.find((x) => x.result)?.at ?? null;
  const ref0 = panelPerf ?? resultPerf;
  if (ref0 == null) return { key, error: "끝 판도 결과 소식도 없다" };
  const p = idxOfPerf(rec, ref0);
  const e = env50(rec, p - Math.round(1.5 * rec.rate), p + Math.round(3 * rec.rate));
  const top = Math.max(...e);
  // 가장 큰 50ms 에서 앞으로, 그 크기 -20dB 위가 이어지는 첫 창 (폭탄의 빨라진 똑딱임은 사이가 끊겨 넘지 않는다)
  let k0 = e.indexOf(top);
  while (k0 > 0 && e[k0 - 1] >= top - 20) k0--;
  const onset = p - Math.round(1.5 * rec.rate) + k0 * Math.round(0.05 * rec.rate);
  const loud = loud400(rec, p - Math.round(0.5 * rec.rate), p + Math.round(3 * rec.rate));
  // 꼬리와 끊김: 첫머리부터 12초
  const tailEnv = env50(rec, onset, onset + Math.round(12 * rec.rate));
  const peak = Math.max(...tailEnv);
  let last = 0;
  for (let i = 0; i < tailEnv.length; i++) if (tailEnv[i] >= peak - 40) last = i;
  const tail = (last + 1) * 0.05;
  let cuts = 0;
  const cutAt = [];
  for (let i = 1; i <= last; i++) if (tailEnv[i] < tailEnv[i - 1] - 15) cuts++, cutAt.push(+(i * 0.05).toFixed(2));
  const seg = (s) => rec.x.subarray(onset, Math.min(rec.x.length, onset + Math.round(s * rec.rate)));
  const segL = rec.xl.subarray(onset, Math.min(rec.x.length, onset + Math.round(1 * rec.rate)));
  const segR = rec.xr.subarray(onset, Math.min(rec.x.length, onset + Math.round(1 * rec.rate)));
  const pw = (a) => a.reduce((s, v) => s + v * v, 0) / Math.max(1, a.length);
  let clips = 0;
  for (const ch of [rec.xl, rec.xr]) for (const v of ch) if (Math.abs(v) > 0.999) clips++;
  // 다음 라운드의 준비가 열린 때 (끝 판이 뜬 뒤의 첫 준비)
  const prepPerf = g.rounds.find((x) => x.phase === "prep" && x.at > ref0)?.at ?? null;
  const m2 = measure(seg(2), rec.rate, "burst");
  writeFileSync(join(out, "소리", `${key}.wav`), wav(rec.x.subarray(Math.max(0, onset - rec.rate), Math.min(rec.x.length, onset + 12 * rec.rate)), rec.rate));
  return {
    key,
    loud: +loud.toFixed(2),
    onsetVsPanel: panelPerf != null ? +((rec.perfOf(rec.t0 + onset / rec.rate) - panelPerf) / 1000).toFixed(3) : null,
    panelSeen: panelPerf != null,
    tail: +tail.toFixed(2),
    cuts,
    cutAt,
    prepAfter: prepPerf != null ? +((prepPerf - rec.perfOf(rec.t0 + onset / rec.rate)) / 1000).toFixed(2) : null,
    low: bandShare(seg(2), rec.rate, 0, 200),
    high: bandShare(seg(2), rec.rate, 2000, 20000),
    side: +(db(pw(segL)) - db(pw(segR))).toFixed(2),
    ring: ringing(seg(6), rec.rate),
    bands: m2.bands,
    clips,
    gaps: rec.gaps,
    reason: g.reason,
    planted: g.planted,
    me: g.me?.cam ? { x: +g.me.cam.x.toFixed(1), y: +g.me.cam.y.toFixed(1), hp: g.me.hp } : null,
  };
}
for (const k of ["near", "far", "wall", "dead"]) M[k] = blast(k);
// 견줄 총소리와 세열 (1라운드 녹음)
{
  const rec = R.near?.rec;
  if (rec) {
    M.shots = ref.shots.map((s) => {
      const i = idxOfPerf(rec, perfB(s.wall));
      const e = env50(rec, i - Math.round(0.2 * rec.rate), i + Math.round(1.2 * rec.rate));
      const top = Math.max(...e);
      const k0 = e.findIndex((v) => v >= top - 20);
      const on = i - Math.round(0.2 * rec.rate) + k0 * Math.round(0.05 * rec.rate);
      return { d: s.d, loud: +loud400(rec, on - Math.round(0.1 * rec.rate), on + Math.round(0.6 * rec.rate)).toFixed(2) };
    });
    if (ref.frag) {
      const i = idxOfPerf(rec, perfB(ref.frag.wall));
      const e = env50(rec, i, i + Math.round(3.5 * rec.rate));
      const top = Math.max(...e);
      const k0 = e.findIndex((v) => v >= top - 20);
      const on = i + k0 * Math.round(0.05 * rec.rate);
      const seg = rec.x.subarray(on, on + Math.round(2 * rec.rate));
      M.frag = { d: ref.frag.d, loud: +loud400(rec, on - Math.round(0.1 * rec.rate), on + Math.round(1.5 * rec.rate)).toFixed(2), bands: measure(seg, rec.rate, "burst").bands, low: bandShare(seg, rec.rate, 0, 200) };
      writeFileSync(join(out, "소리", "frag.wav"), wav(rec.x.subarray(Math.max(0, on - rec.rate), on + 4 * rec.rate), rec.rate));
    }
  }
}
const shotLoud = M.shots?.length ? M.shots.map((s) => s.loud).sort((a, b) => a - b)[Math.floor(M.shots.length / 2)] : null;
const bandDist = (a, b) => (a && b ? Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length) : null);

const over = (k) => (M[k]?.loud != null && shotLoud != null ? M[k].loud - shotLoud : null);
const where = (k) => (M[k]?.me ? `B (${M[k].me.x}, ${M[k].me.y}) 폭탄까지 ${dist([M[k].me.x, M[k].me.y], P0).toFixed(1)}m, 폭발 ${M[k].loud}dBFS, 총소리 ${shotLoud}dBFS` : "못 잼");
check("far_over_shot", over("far"), where("far"));
check("wall_over_shot", over("wall"), where("wall"));
check("dead_over_shot", M.dead?.me?.hp > 0 ? null : over("dead"), `${where("dead")} (구경하는 사람의 눈), 쓰러진 자리 ${R.deadAt?.at ? `(${R.deadAt.at}) 폭탄까지 ${dist(R.deadAt.at, P0).toFixed(1)}m` : "?"}${R.deadAt ? `, 쓰러짐 ${R.deadAt.hp <= 0}, 구경 화면 ${R.deadAt.spectate}` : ""}`);
const all = ["near", "far", "wall", "dead"].map((k) => M[k]).filter(Boolean);
const gaps = all.map((m) => m.onsetVsPanel).filter((v) => v != null);
check("panel_gap", all.length === 4 && gaps.length === 4 ? Math.max(...gaps.map(Math.abs)) : null, `${all.map((m) => `${m.key} ${m.onsetVsPanel}초`).join(", ")}`);
check("tail", all.length === 4 ? Math.min(...all.map((m) => m.tail)) : null, `${all.map((m) => `${m.key} ${m.tail}초 (다음 준비 ${m.prepAfter}초)`).join(", ")}`);
check("cut", all.length === 4 ? all.reduce((s, m) => s + m.cuts, 0) : null, all.filter((m) => m.cuts).map((m) => `${m.key} ${m.cutAt.join(", ")}초`).join("; "));
check("near_low", M.near ? M.near.low * 100 : null, `세열 ${M.frag ? (M.frag.low * 100).toFixed(1) : "?"}%`);
check("vs_frag", bandDist(M.near?.bands, M.frag?.bands), `세열 ${M.frag?.d?.toFixed(1) ?? "?"}m, 폭탄 ${M.near?.me ? dist([M.near.me.x, M.near.me.y], P0).toFixed(1) : "?"}m`);
check("near_over_frag", M.near && M.frag ? M.near.loud - M.frag.loud : null, `폭탄 ${M.near?.loud}, 세열 ${M.frag?.loud}dBFS`);
check("far_side", M.far ? M.far.side : null, "왼쪽 귀 - 오른쪽 귀, 폭탄이 왼쪽");
check("far_high_ratio", M.far && M.near && M.near.high > 0 ? M.far.high / M.near.high : null, `먼 ${(M.far?.high * 100).toFixed(2)}%, 가까이 ${(M.near?.high * 100).toFixed(2)}%`);
check("near_ring", M.near ? M.near.ring.seconds : null, M.near?.ring?.f ? `${M.near.ring.f}Hz` : "");
check("clip", all.length ? all.reduce((s, m) => s + m.clips, 0) : null);

// 장면 (가까이 판의 끝 판, 죽어서 판의 구경 화면)
const sheetFiles = [R.dead?.shot].filter(Boolean);
await sheet(browser, sheetFiles, ["죽어서 보는 중, 끝 판 뒤"], join(out, "장면", "모음.png"), 1, 640).catch(() => {});

writeFileSync(join(out, "결과.json"), JSON.stringify({ label: LABEL, seoul: SEOUL, spots: SPOT, plant: P0, shots: M.shots, frag: M.frag, measures: Object.fromEntries(Object.entries(M).filter(([k]) => !["shots", "frag"].includes(k))), notes, errors, rows }, null, 1));
console.log(table(["", "잰 것", "잰 값", "금"], rows.map((r) => [r.ok ? "○" : "×", r.name, r.value, r.gold])));
if (notes.length) console.log(`적어 둘 것: ${notes.join("; ")}`);
if (errors.length) console.log(`페이지 오류 ${errors.length}: ${errors.slice(0, 3).join(" / ")}`);
console.log(`기록: ${out}`);
await browser.close();
const failed = rows.filter((r) => !r.ok).length;
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/소리.md 3.5)`);
