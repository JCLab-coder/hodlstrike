// 처음 온 사람 판 (기획서 5-7 둘째 지시, docs/하네스.md 54장, 금은 docs/화풍.md 의 '길잡이 목표' 표).
// 배포 빌드를 실제 크롬 한 창(화면 없는 크롬, 그래픽 카드, 실제 시계)으로, 지도를 모르는 사람처럼 해 본다:
//  1) 폭탄전 방을 열고 (첫 공격 청랑, 폭탄 주인) 화면의 지점 표시만 읽어 간다. 표시가 화면 밖이면 그쪽으로 돌고, 화면 안이면 표시가
//     화면 가운데에 오게 돈 뒤 그쪽으로 표시의 거리만큼 앞의 자리를 갈 곳으로 삼는다 (사람이 표시를 보고 걷는 것). 걷는 길은 걸을 곳
//     지도로 찾는다 (사람이 담을 돌아가는 것). 화면에 E 안내가 뜬 뒤에만 E 를 누르고 있는다. 셋째 판은 진행 막대가 반쯤 찼을 때 E 를
//     일부러 1초 뗀다 (막대가 사라지는가). 설치하면 그 자리에 서 있어 폭탄에 쓰러진다 (쓰러짐 글자, 폭발 빛과 라운드 끝 판이 겹치는 장면).
//     상대는 사람 하나 (가짜, 시작 자리에 서 있기만 한다): 배포 빌드의 하네스 옛 길 ?mode=bomb 은 봇 없는 폭탄전 방을 연다
//     (상대 봇이 처음 온 사람을 먼저 쓰러뜨리면 길잡이를 잴 수 없다).
//  2) 열린 방 목록: 한 창이 폭탄전 방을 열고, 다른 창의 첫 화면 목록에 뜨기까지. 그 줄을 눌러 같은 방에 들어간다. 혼자 연습 방은 목록에 없다.
// 배포처럼 시험 자리 길 없이 띄운 서버. 장면 그림은 '장면/' 에 (사람이 연다).
//
//   cd harness && npm run newcomer -- --label 고친뒤
//   cd harness && npm run newcomer -- --root <작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { PLAN, steer } from "./bombplay.mjs";
import { measureOverlaps } from "./hudlib.mjs";
import { siteAt } from "../shared/sim/bomb.js";
import { BOMB } from "../shared/rules.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const RUNS = Number(opt("--runs", 3));
const P = await import(pathToFileURL(join(SRC, "shared", "net", "protocol.js")).href);
const SENS = 0.0022;
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const wrap = (a) => ((a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;

// ------------------------------------------------------------ 금 (docs/화풍.md 의 길잡이 목표)
const md = readFileSync(join(ROOT, "docs", "화풍.md"), "utf8");
const gm = md.match(/<!-- 길잡이 목표 시작 -->([\s\S]*?)<!-- 길잡이 목표 끝 -->/);
if (!gm) throw new Error("docs/화풍.md 에 '길잡이 목표' 표가 없다");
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

// ------------------------------------------------------------ 페이지 안: 받은 소식
function trace() {
  const tr = (window.__nc = { me: null, team: null, room: null, r: null, rounds: [], snapRt: null, snapAt: 0, players: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), (tr.room = m.room), m.round && (tr.r = m.round);
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ at: Date.now(), m });
          else if (m.t === "roster") tr.players = m.players;
          else if (m.t === "snap") (tr.snapRt = m.rt), (tr.snapAt = performance.now());
        } catch {}
      });
    }
  };
}

// ------------------------------------------------------------ 서버와 크롬
const out = join(makeOutDir("newcomer"), LABEL);
mkdirSync(join(out, "장면"), { recursive: true });
const dist0 = mkdtempSync(join(tmpdir(), "hodlstrike-newcomer-"));
onShutdown(() => rmSync(dist0, { recursive: true, force: true }));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist0, {}, { deploy: true });
const server = spawn(process.execPath, [join(SRC, "server", "src", "main.js"), "--static", dist0, "--stats", join(out, "서버기록.jsonl")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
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
const BASE = `http://127.0.0.1:${port}`;
const browser = await launchLive();
const errors = [];
const record = { label: LABEL, root: SRC, runs: [] };

async function openPage(query = "") {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(trace);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`${BASE}/${query}`, { timeout: 60_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  return { ctx, page };
}

// 상대 (가짜 사람 하나): 방 이름으로 적호에 들어와 시작 자리에 서 있기만 한다
function standIn(room) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const me = { ws, seq: 0, welcome: null };
  const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "상대", room, team: "tiger" }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome") me.welcome = m;
    if (m.t === "ping") ws.send(JSON.stringify({ t: "pong", n: m.n }));
  };
  ws.onerror = () => {};
  me.timer = setInterval(() => {
    if (me.welcome && ws.readyState === 1) ws.send(JSON.stringify({ t: "input", seq: me.seq++, input: P.wireInput({ ...NEUTRAL, yaw: 0, pitch: 0 }) }));
  }, 1000 / 60);
  me.close = () => (clearInterval(me.timer), ws.close());
  return me;
}

// 장면 그림용 화면 기록 (CDP), 사건 둘레만 남긴다
async function recorder(ctx, page, dir) {
  mkdirSync(dir, { recursive: true });
  const cdp = await ctx.newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(dir, String(shots.length + 1).padStart(6, "0") + ".jpg");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp * 1000 });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 720, everyNthFrame: 3 });
  return { shots, stop: () => cdp.send("Page.stopScreencast").catch(() => {}) };
}
async function sheets(rec, events, prefix, title) {
  const files = [];
  for (const [k, e] of events.entries()) {
    const win = rec.shots.filter((q) => q.t >= e.at - 1000 && q.t <= e.at + 6000);
    if (win.length < 4) continue;
    const pick = Array.from({ length: 8 }, (_, i) => win[Math.min(win.length - 1, Math.floor((i * win.length) / 8))]);
    const file = join(out, "장면", `${prefix}_${String(k + 1).padStart(2, "0")}_${e.kind.replace(/ /g, "")}.png`);
    await sheet(browser, pick.map((q) => q.file), pick.map((q) => `${title} ${e.kind} ${((q.t - e.at) / 1000).toFixed(1)}초`), file, 4, 400);
    files.push(relative(ROOT, file));
  }
  return files;
}

// 세상 자리를 화면에 (main.js 의 카메라와 같은 셈: three 좌표 (x, z, -y), 회전 YXZ (pitch, yaw), 세로 시야각)
function project(cam, at, fovDeg, W, H) {
  const [, cx, cy, cz, yaw, pitch] = cam;
  const dx = at[0] - cx;
  const dy = at[2] - cz;
  const dz = -at[1] - -cy;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const x1 = c * dx - s * dz;
  const z1 = s * dx + c * dz;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = cp * dy + sp * z1;
  const z2 = -sp * dy + cp * z1;
  if (z2 >= -0.01) return null;
  const t = Math.tan(((fovDeg * Math.PI) / 180) / 2);
  const nx = x1 / -z2 / (t * (W / H));
  const ny = y2 / -z2 / t;
  return [((nx + 1) / 2) * W, ((1 - ny) / 2) * H];
}

// ------------------------------------------------------------ 1) 처음 온 사람
async function newcomer(k) {
  const R = { k, planted: false, plantSec: null, progLow: false, progHigh: false, progDiff: 0, progSamples: 0, stale: 0, staleTest: false, hintBad: 0, hintSeen: false, siteIn: 0, siteOk: 0, siteOut: 0, siteOutN: 0, siteEx: [], eBeforeHint: 0, distDiff: 0, screenDiff: 0, markSamples: 0, task: false, bannerEnd: 0, bannerShown: 0, bannerTop: 0, events: [], notes: [], goals: [] };
  record.runs.push(R);
  const { ctx, page } = await openPage("?mode=bomb");
  if (k === 0) record.gpu = await liveGpu(page);
  const rec = await recorder(ctx, page, join(out, "장", `run${k}`));
  await page.click("#nick");
  await page.keyboard.type("새내기", { delay: 60 });
  await page.click("#make-room");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  const room = await page.evaluate(() => window.__nc.room);
  const foe = standIn(room);
  await page.waitForFunction(() => window.__nc.players.length >= 2, null, { timeout: 15_000 }).catch(() => R.notes.push("상대가 들어오지 않았다"));
  if ((await page.evaluate(() => window.__nc.team)) !== "wolf") await page.click("#team-wolf").catch(() => {});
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
  const st = { path: null, pathGoal: null, walkFrom: 1.0 };
  let goal = null;
  let lastXY = null;
  let fightAt = null;
  let endAt = null;
  let prevHintOk = true;
  let releasedAt = null;
  let lastPhase = null;
  const t0 = Date.now();
  for (;;) {
    const s = await page.evaluate(() => {
      const t = window.__nc;
      const vis = (e) => !!e && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      const marks = [...document.querySelectorAll("#marks .mark")].map((e) => {
        const b = e.getBoundingClientRect();
        return { id: e.dataset.id, shown: vis(e), name: e.querySelector("b")?.textContent, dist: Number((e.querySelector(".dist")?.textContent ?? "").replace("m", "")), screen: (e.dataset.screen ?? "").split(":").map(Number), cx: b.left + b.width / 2, cy: b.top + b.height / 2 };
      });
      const end = document.getElementById("round-end");
      let top = null;
      if (vis(end)) {
        // 화면 정보 칸은 pointer-events: none 이라 elementFromPoint 가 건너뛴다. 잠깐 모두 받게 하고 그 점의 맨 위 요소를 본다 (그리는 차례)
        const b = end.getBoundingClientRect();
        const st = document.createElement("style");
        st.textContent = "* { pointer-events: auto !important; }";
        document.head.appendChild(st);
        top = !!document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest("#round-end");
        st.remove();
      }
      const prog = document.getElementById("use-progress");
      return {
        cam: document.body.dataset.cam,
        fov: JSON.parse(document.body.dataset.settings ?? "{}").fov ?? 75,
        W: innerWidth,
        H: innerHeight,
        marks,
        hint: vis(document.getElementById("use-hint")) ? document.getElementById("use-hint").textContent : "",
        siteHere: vis(document.getElementById("site-here")) ? document.getElementById("site-here").textContent : "",
        prog: vis(prog) ? Number(prog.dataset.value) : null,
        task: vis(document.getElementById("task")) ? [document.getElementById("task-line").textContent, document.getElementById("task-rule").textContent] : null,
        banner: vis(end),
        top,
        down: vis(document.getElementById("down")),
        r: t.r,
        me: t.me,
        rtNow: t.snapRt == null ? null : t.snapRt + ((performance.now() - t.snapAt) / 1000) * 60,
        hp: Number(document.getElementById("hp")?.textContent ?? "0"),
        locked: !!document.pointerLockElement,
      };
    });
    const now = Date.now();
    const r = s.r;
    const cam = s.cam?.split(":").map(Number);
    if (!r || !cam) {
      await wait(100);
      continue;
    }
    if (r.phase !== lastPhase) (lastPhase = r.phase), log(`처음 온 사람 ${k + 1}: ${r.round}라운드 ${r.phase}${r.planted != null ? " (설치됨)" : ""}`);
    const [, x, y] = cam;
    const alive = s.hp > 0;
    // 준비: 할 일 줄과 규칙 줄
    if (r.phase === "prep") {
      if (s.task && s.task[0].startsWith("공격:") && s.task[1].includes(`${BOMB.winRounds}라운드`)) R.task = true;
      if (!R.events.some((e) => e.kind === "준비")) R.events.push({ kind: "준비", at: now });
    }
    if (r.phase === "fight" && fightAt === null) (fightAt = now), R.events.push({ kind: "지점 표시", at: now + 500 });
    // 지점 표시의 거리와 화면 자리 (싸움, 설치 전, 화면 안의 지점 표시)
    if (r.phase === "fight" && r.planted == null && alive) {
      for (const m of s.marks.filter((q) => q.shown && q.id?.startsWith("site-"))) {
        const site = PLAN.sites.find((q) => `site-${q.id}` === m.id);
        const c = [(site.rect[0] + site.rect[2]) / 2, (site.rect[1] + site.rect[3]) / 2];
        R.distDiff = Math.max(R.distDiff, Math.abs(m.dist - Math.hypot(c[0] - x, c[1] - y)));
        if (m.screen[2] === 0 && !m.screen[3]) {
          const p = project(cam, [c[0], c[1], 1.2], s.fov, s.W, s.H);
          if (p) {
            R.markSamples++;
            R.screenDiff = Math.max(R.screenDiff, (Math.hypot(p[0] - m.cx, p[1] - m.cy) / s.W) * 100);
          }
        }
      }
    }
    // 지점 이름 (5-7 셋째 지시): 산 몸으로 지점 네모 안 (가장자리 0.3m 안쪽) 에 선 장에 그 이름이 보이는가, 밖 (0.3m 바깥) 에서 칸이 보이는가.
    // 멈춰 선 장 (앞 장과 0.01m 안) 은 화면과 서버의 자리가 같아 가장자리 여유를 0.05m 로 둔다. 처음에는 모든 장을 0.3m 로 두었는데,
    // 걷는 사람이 장터 가장자리 (29.8, 51.1, 네모 끝 30 에서 0.2m 안) 에서 설치하고 라운드 끝까지 거기 서 있어 세 판 중 두 판이
    // 한 장도 들지 못했다 (0 / 0 장, 그 장들의 화면에는 '지금 자리: 장터' 가 떠 있었다. 2026-11-16)
    const still = lastXY && Math.hypot(x - lastXY[0], y - lastXY[1]) < 0.01;
    lastXY = [x, y];
    if (alive) {
      const pad = still ? 0.05 : 0.3;
      const inS = PLAN.sites.find((q) => x > q.rect[0] + pad && y > q.rect[1] + pad && x < q.rect[2] - pad && y < q.rect[3] - pad);
      const outS = !PLAN.sites.some((q) => x > q.rect[0] - pad && y > q.rect[1] - pad && x < q.rect[2] + pad && y < q.rect[3] + pad);
      if (inS) (R.siteIn++, s.siteHere.includes(inS.name) ? R.siteOk++ : R.siteEx.length < 3 && R.siteEx.push(`${inS.name} 안인데 '${s.siteHere}'`));
      if (outS) (R.siteOutN++, s.siteHere && R.siteOut++);
    }
    // 설치 안내: 싸움, 산 몸, 설치 전, 폭탄 주인, 지점 안일 때만 (바뀌는 두 장 사이는 빼고)
    const hintOk = r.phase === "fight" && alive && r.planted == null && r.bomb?.carrier === s.me && siteAt(PLAN.sites, x, y) !== null && !r.result;
    if (s.hint.includes("설치") && !hintOk && !prevHintOk) R.hintBad++;
    prevHintOk = hintOk;
    if (s.hint.includes("설치") && !R.hintSeen) (R.hintSeen = true), R.events.push({ kind: "설치 안내", at: now });
    // 진행 막대
    const pl = r.bomb?.planting;
    if (s.prog !== null && pl?.id === s.me && s.rtNow !== null) {
      const want = Math.max(0, Math.min(100, ((s.rtNow - pl.since) / (BOMB.plantSeconds * 60)) * 100));
      R.progDiff = Math.max(R.progDiff, Math.abs(s.prog - want));
      R.progSamples++;
      if (s.prog < 20) R.progLow = true;
      if (s.prog > 80) R.progHigh = true;
      if (!R.events.some((e) => e.kind === "설치 중")) R.events.push({ kind: "설치 중", at: now - 500 });
    }
    if (releasedAt && now - releasedAt > 500 && now - releasedAt < 1000 && s.prog !== null) R.stale++;
    if (r.planted != null && !R.planted) {
      R.planted = true;
      R.plantSec = fightAt ? (now - fightAt) / 1000 : null;
      log(`처음 온 사람 ${k + 1}: 설치 (싸움이 열리고 ${R.plantSec?.toFixed(1)}초)`);
    }
    // 라운드 끝
    if (r.phase === "end" && r.result) {
      R.bannerEnd++;
      if (s.banner) (R.bannerShown++, s.top && R.bannerTop++);
      if (endAt === null) (endAt = now), R.events.push({ kind: "라운드 끝", at: now - 500 }), (R.endDown = s.hp <= 0);
    }
    if ((endAt && now - endAt > 4500) || now - t0 > 180_000) break;
    if (!s.locked) await relock();

    // ---------------- 손
    if (r.phase !== "fight" || !alive || r.planted != null) {
      for (const c of [...keys]) await key(c, false);
      await wait(80);
      continue;
    }
    const [, , , , yaw] = cam;
    if (s.hint.includes("설치") || pl?.id === s.me) {
      await key("KeyW", false);
      // 셋째 판: 진행 막대가 반쯤 찼을 때 E 를 1초 뗀다 (막대가 사라지는가)
      if (k === 2 && !R.staleTest && s.prog !== null && s.prog > 45) {
        R.staleTest = true;
        await key("KeyE", false);
        releasedAt = Date.now();
        await wait(1000);
        continue;
      }
      // 설치가 끊겼는데 (움직이던 몸이 미끄러짐) E 를 쥐고 있으면 서버는 다시 누름으로 세지 않는다: 떼었다 서서 다시 (사람이 하듯)
      if (keys.has("KeyE") && pl?.id !== s.me && now - (R.eAt ?? 0) > 400) {
        await key("KeyE", false);
        R.retries = (R.retries ?? 0) + 1;
        await wait(350);
        continue;
      }
      if (s.hint.includes("설치") && !keys.has("KeyE")) (await key("KeyE", true), (R.eAt = Date.now()));
      await wait(60);
      continue;
    }
    if (keys.has("KeyE")) await key("KeyE", false);
    if (!goal) {
      // 가장 가까운 지점 표시를 고른다 (사람이 읽는 것: 이름과 거리)
      const m = s.marks.filter((q) => q.shown && q.id?.startsWith("site-")).sort((a, b) => a.dist - b.dist)[0];
      if (!m) {
        await wait(100);
        continue;
      }
      if (m.screen[2] === 1) await look(m.cx < s.W / 2 ? 0.5 : -0.5);
      else if (Math.abs(m.cx - s.W / 2) > 6) {
        const half = Math.atan(Math.tan(((s.fov * Math.PI) / 180) / 2) * (s.W / s.H));
        await look(-Math.atan(((m.cx - s.W / 2) / (s.W / 2)) * Math.tan(half)));
      } else {
        goal = [x - Math.sin(yaw) * m.dist, y + Math.cos(yaw) * m.dist];
        R.goals.push({ site: m.name, dist: m.dist, goal });
        log(`처음 온 사람 ${k + 1}: '${m.name} ${m.dist}m' 표시를 보고 갈 곳을 정함`);
      }
      await wait(80);
      continue;
    }
    const step = steer(st, [x, y], goal, now / 1000, 1.2);
    if (!step) {
      // 갈 곳에 닿았는데 안내가 없다: 표시를 다시 읽는다
      goal = null;
      st.path = null;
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
    if (Math.abs(dyaw) > 0.08) await look(dyaw, -cam[5]);
    await key("KeyW", Math.abs(dyaw) < 0.6);
    await wait(40);
  }
  for (const c of [...keys]) await key(c, false);
  await rec.stop();
  R.sheets = await sheets(rec, R.events, `처음온사람${k + 1}`, `처음 온 사람 ${k + 1}`);
  foe.close();
  await ctx.close().catch(() => {});
  rmSync(join(out, "장", `run${k}`), { recursive: true, force: true });
  return R;
}

// ------------------------------------------------------------ 2) 열린 방 목록
async function roomList() {
  const L = { delay: null, joined: false, solo: 0, soloSamples: 0, overlaps: [] };
  record.list = L;
  const B = await openPage(""); // 첫 화면에서 목록을 보는 창
  const A = await openPage("");
  await A.page.click("#nick");
  await A.page.keyboard.type("가람", { delay: 40 });
  await A.page.click("#make-bomb");
  await A.page.waitForFunction(() => !!window.__nc.room, null, { timeout: 20_000 });
  const t0 = Date.now();
  const room = await A.page.evaluate(() => window.__nc.room);
  for (;;) {
    const list = await B.page.evaluate(() => document.body.dataset.roomList ?? "");
    if (list.split(",").some((x) => x.startsWith(`${room}:`))) {
      L.delay = (Date.now() - t0) / 1000;
      break;
    }
    if (Date.now() - t0 > 10_000) break;
    await wait(50);
  }
  await wait(600);
  const shot = join(out, "장면", "방목록_첫화면.png");
  await B.page.screenshot({ path: shot });
  L.shot = relative(ROOT, shot);
  // 목록이 뜬 첫 화면의 겹침을 두 크기로 (화풍 2.7 의 두 크기, firstlive 는 하네스 빌드라 목록이 없다). 크기마다 사진
  L.overlaps = await measureOverlaps(B.page, "방목록 첫화면", [[1920, 1080], [1280, 720]], VIEWPORT, (p, name) => p.screenshot({ path: join(out, "장면", `겹침_${name.replace(/ /g, "")}.png`) }));
  // 혼자 연습 방은 목록에 없다
  const C = await openPage("");
  await C.page.click("#solo");
  await C.page.waitForFunction(() => !!window.__nc.room, null, { timeout: 20_000 });
  const solo = await C.page.evaluate(() => window.__nc.room);
  for (let q = 0; q < 30; q++) {
    const list = await B.page.evaluate(() => document.body.dataset.roomList ?? "");
    L.soloSamples++;
    if (list.split(",").some((x) => x.startsWith(`${solo}:`))) L.solo++;
    await wait(100);
  }
  // 목록의 줄을 눌러 들어간다
  await B.page.click("#nick");
  await B.page.keyboard.type("벼리", { delay: 40 });
  await B.page.click(`.room-row[data-room="${room}"]`);
  L.joined = await B.page.waitForFunction((want) => window.__nc.room === want, room, { timeout: 15_000 }).then(() => true).catch(() => false);
  await wait(1500);
  const shot2 = join(out, "장면", "방목록_들어감.png");
  await B.page.screenshot({ path: shot2 });
  L.shot2 = relative(ROOT, shot2);
  for (const x of [A, B, C]) await x.ctx.close().catch(() => {});
  log(`열린 방 목록: ${L.delay ?? "못 뜸"}초, 들어감 ${L.joined}, 혼자 연습 방이 뜬 장 ${L.solo} / ${L.soloSamples}`);
  return L;
}

try {
  for (let k = 0; k < RUNS; k++) await newcomer(k);
  await roomList();
} catch (e) {
  errors.push(`하네스 멈춤: ${e.message}`);
  console.error(e);
}
await browser.close();
if (server.exitCode == null) server.kill("SIGTERM");

// ------------------------------------------------------------ 판정
const R = record.runs;
check("nc_runs", R.length);
check("nc_planted", R.filter((r) => r.planted && r.hintSeen).length, R.map((r, i) => `${i + 1}: ${r.planted ? `${r.plantSec?.toFixed(1)}초` : "못 함"}`).join(", "));
check("nc_plant_s", R.length && R.every((r) => r.planted) ? Math.max(...R.map((r) => r.plantSec)) : NaN, R.map((r) => r.plantSec?.toFixed(1) ?? "-").join(", "));
check("nc_prog_runs", R.filter((r) => r.progLow && r.progHigh).length, `표본 ${R.reduce((a, r) => a + r.progSamples, 0)}`);
check("nc_prog_diff", R.some((r) => r.progSamples) ? Math.max(...R.map((r) => r.progDiff)) : NaN);
check("nc_prog_stale", R.some((r) => r.staleTest) ? R.reduce((a, r) => a + r.stale, 0) : NaN, R.some((r) => r.staleTest) ? "셋째 판에서 뗌" : "떼어 보지 못함");
check("nc_hint_bad", R.reduce((a, r) => a + r.hintBad, 0), `안내를 본 판 ${R.filter((r) => r.hintSeen).length}`);
check("nc_dist_diff", R.some((r) => r.markSamples) ? Math.max(...R.map((r) => r.distDiff)) : NaN, `화면 안 표본 ${R.reduce((a, r) => a + r.markSamples, 0)}`);
check("nc_screen_diff", R.some((r) => r.markSamples) ? Math.max(...R.map((r) => r.screenDiff)) : NaN);
check("nc_task", R.filter((r) => r.task).length);
const be = R.reduce((a, r) => a + r.bannerEnd, 0);
const bs = R.reduce((a, r) => a + r.bannerShown, 0);
check("nc_banner", be ? (100 * bs) / be : NaN, `${bs} / ${be} 장, 라운드 끝에 쓰러져 있던 판 ${R.filter((r) => r.endDown === true).length}`);
check("nc_banner_top", bs ? (100 * R.reduce((a, r) => a + r.bannerTop, 0)) / bs : NaN);
const L = record.list ?? {};
check("nc_list_s", L.delay ?? NaN);
check("nc_list_join", L.joined ? 1 : 0);
check("nc_list_solo", L.soloSamples ? L.solo : NaN, `표본 ${L.soloSamples ?? 0}`);
check("nc_list_overlap", L.delay != null ? (L.overlaps ?? []).length : NaN, (L.overlaps ?? []).slice(0, 3).join("; "));
const sIn = R.reduce((a, r) => a + r.siteIn, 0);
check("nc_site_name", sIn ? (100 * R.reduce((a, r) => a + r.siteOk, 0)) / sIn : NaN, `${R.reduce((a, r) => a + r.siteOk, 0)} / ${sIn} 장${R.some((r) => r.siteEx.length) ? `, 보기 ${R.flatMap((r) => r.siteEx).slice(0, 2).join(", ")}` : ""}`);
check("nc_site_name_out", R.reduce((a, r) => a + r.siteOutN, 0) ? R.reduce((a, r) => a + r.siteOut, 0) : NaN, `밖 ${R.reduce((a, r) => a + r.siteOutN, 0)} 장`);
check("nc_errors", errors.length, errors.slice(0, 3).join(" / "));
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows, failed, errors: errors.slice(0, 20) }, null, 1));
console.log(`장면 그림: ${[...R.flatMap((r) => r.sheets ?? []), L.shot, L.shot2].filter(Boolean).join(", ")}`);
console.log(`\n기록: ${relative(ROOT, out)}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/화풍.md 길잡이 목표)`);
