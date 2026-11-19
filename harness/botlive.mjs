// 봇 장면 영상 (기획서 5-5, docs/하네스.md 52.6). 배포 빌드를 실제 크롬 한 창(화면 없는 크롬, 그래픽 카드)과 실제 시계로, 장면 열둘을
// 하나씩. 서버는 시험 자리 길(harness/testseat.mjs)을 켠다: 그 길이 켜졌을 때만 '봇과 함께' 방을 열며 봇의 자리와 서 있기를 hello 에
// 실을 수 있다 (botSpec, 배포 서버는 받지 않는다). 사람은 마우스와 키보드로 그 장면의 상대나 같은 팀이 되고, 설치하는 공격이나 쏘는 상대
// 같은 다른 사람은 하네스의 가짜 사람(웹소켓)이 맡는다. 장면마다 화면을 받아(screencast) 그 일 둘레의 장면 그림과 짧은 영상을 만들고,
// 받은 소식(snap 의 다른 사람, 총소리, 수류탄, round)으로 봇이 그 일을 했는지 함께 적는다. 정답과 금은 가상 시계의 botscene.mjs 이고,
// 이 검사는 사람 눈으로 보는 것 (CLAUDE.md 8번): 장면 그림을 열어 본다.
//
//   cd harness && npm run botlive
//   cd harness && npm run botlive -- --only shoot,nade
//   cd harness && npm run botlive -- --root <작업 사본> --label 고치기전

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { startServer } from "./hudlib.mjs";
import "./testseat.mjs";
import { isOpen, NEUTRAL } from "./bomblib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", SRC === ROOT ? "지금" : "고치기전");
const ONLY = opt("--only", null)?.split(",") ?? null;
const out = join(makeOutDir("botlive"), LABEL);
mkdirSync(out, { recursive: true });
const SENS = 0.0022;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const at = (p) => pathToFileURL(join(SRC, p)).href;
const P = await import(at("shared/net/protocol.js"));
const G = await import(at("shared/sim/game.js"));
const COL = await import(at("shared/sim/collision.js"));
const RAY = await import(at("shared/sim/raycast.js"));
const MAP = await import(at("shared/bot/map.js"));
const plan = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const boxes = COL.indexBoxes(COL.buildColliders(plan));
const botMap = MAP.buildBotMap(plan);

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (a, b) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ahead = (o, yaw, d) => [o[0] - Math.sin(yaw) * d, o[1] + Math.cos(yaw) * d];
const spawnOf = (p, yaw) => `at:${p[0].toFixed(2)},${p[1].toFixed(2)},${Math.round(deg(yaw))}`;
function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function blocked(a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const dir = d.map((v) => v / len);
  for (const box of COL.rayBoxes(boxes, a, dir, len)) {
    const r = RAY.rayBox(a, dir, box, len);
    if (r && r.dist < len - 1e-6) return true;
  }
  return false;
}
// 트였고 지도의 걷는 칸(공격 시작에서 닿는 곳)인가. 처음에는 트임만 보아 담 너머 막힌 구석에 봇을 세운 장면이 있었다 (2026-11-12)
const reach = (p) => {
  const i = Math.floor(p[0] / botMap.cell);
  const j = Math.floor(p[1] / botMap.cell);
  return i >= 0 && j >= 0 && i < botMap.nx && j < botMap.ny && botMap.reach[j * botMap.nx + i] === 1;
};
const open = (p) => isOpen(plan, boxes, p[0], p[1], 0.6) && reach(p);
const walkLine = (a, b) => {
  const n = Math.ceil(dist(a, b) / 0.4);
  for (let k = 0; k <= n; k++) if (!open([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])) return false;
  return true;
};
const seesAll = (o, t) => [0.5, 1.1, 1.6].every((z) => !blocked([o[0], o[1], 1.7], [t[0], t[1], z]));
const hidesAll = (o, t) => [0.5, 1.1, 1.6].every((z) => blocked([o[0], o[1], 1.7], [t[0], t[1], z]));
const routeLen = (a, b) => {
  const r = MAP.findRoute(botMap, a, b);
  if (!r) return Infinity;
  let len = 0;
  for (let i = 1; i < r.length; i++) len += dist(r[i], r[i - 1]);
  return len;
};
// 트인 자리 (둘레 6m 가 많이 트인 곳을 먼저: 사람의 화면에 봇이 잘 보이게)
const spots = (() => {
  const rng = mulberry32(42);
  const out = [];
  for (let k = 0; k < 6000 && out.length < 1500; k++) {
    const p = MAP.randomSpot(botMap, rng);
    if (!p || !open(p)) continue;
    let n = 0;
    for (let a = 0; a < 360; a += 30) if (open(ahead(p, rad(a), 5)) && walkLine(p, ahead(p, rad(a), 5))) n++;
    out.push({ p: [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100], n });
  }
  return out.sort((a, b) => b.n - a.n).map((x) => x.p);
})();
function findFirst(fn, test = null) {
  let tried = 0;
  for (const o of spots) for (let a = -180; a < 180; a += 30) {
    const r = fn(o, rad(a));
    if (!r) continue;
    // 미리 돌려 보기 (줍기, 설치): 그 자리를 서버 로비(가상 시계)로 먼저 돌려 봇이 그 일을 해내는 자리만 쓴다. 장면의 금은 botscene.mjs
    // 가 맵 곳곳에서 잰다. 이 영상은 사람 눈으로 보는 것이라, 처음 고른 자리가 담 턱 너머 같은 데라 봇이 닿지 못하면 볼 것이 없었다
    if (test && ++tried <= 40 && !test(r)) continue;
    if (test) log(`미리 돌려 보기: ${tried}번째 자리 ${tried <= 40 ? "통과" : "(40번 모두 못 넘어 처음 꼴 그대로)"}`);
    return r;
  }
  throw new Error("장면 자리를 찾지 못했다");
}
// 서버 로비를 이 Node 안에서 (시험 자리 길): 사람 하나(team, spawn)가 방을 열고 botSpec 의 봇, 가짜 수비 하나. 싸움이 열리면 사람이 G.
// until(room, botId) 가 참이 될 때까지 ticks 안
const LOBBY = await import(at("server/src/lobby.js"));
function rehearse({ human, team, bots, defender, ticks, until }) {
  const lobby = LOBBY.createLobby({ plan, map: "byeotgol", seed: 5 });
  const H = LOBBY.connect(lobby, () => {});
  LOBBY.receive(lobby, H, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "가람", create: true, mode: "bomb", bots: true, team, spawn: human, botSpec: bots }));
  const room = [...lobby.rooms.values()][0];
  const D = LOBBY.connect(lobby, () => {});
  LOBBY.receive(lobby, D, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "수비", room: room.name, team: team === "wolf" ? "tiger" : "wolf", spawn: defender }));
  const bot = [...room.seats.values()].find((x) => x.bot)?.id;
  let seq = 0;
  let fightAt = null;
  for (let t = 0; t < 600 + ticks; t++) {
    const g = fightAt !== null && room.tick === fightAt + 30;
    LOBBY.receive(lobby, H, JSON.stringify({ t: "input", seq, input: P.wireInput({ ...NEUTRAL, cycleGrenade: g }) }));
    LOBBY.receive(lobby, D, JSON.stringify({ t: "input", seq: seq++, input: P.wireInput({ ...NEUTRAL }) }));
    LOBBY.stepLobby(lobby);
    if (fightAt === null && room.match.phase === "fight") fightAt = room.tick;
    if (fightAt !== null && until(room, bot)) return true;
    if (fightAt !== null && room.tick - fightAt > ticks) {
      return false;
    }
  }
  return false;
}
// 수류탄을 그 자리 그 시선으로 던지면 어디서 터지는가 (서버와 같은 sim 을 따로)
function landOf(p, yaw, pitch, kind) {
  const g = G.createGame(plan, 1, spawnOf(p, yaw), boxes);
  const inp = (o) => ({ ...NEUTRAL, yaw, pitch, ...o });
  G.stepGame(g, inp({ slot: 4 }));
  for (let k = 0; k < 6 && g.weapon.id !== kind; k++) for (let w = 0; w < 6; w++) G.stepGame(g, inp(w ? {} : { cycleGrenade: true }));
  for (let w = 0; w < 80 && g.tick < g.weapon.drawEndTick; w++) G.stepGame(g, inp({}));
  for (let w = 0; w < 40 && !g.grenades.length; w++) G.stepGame(g, inp({ fire: true }));
  const gr = g.grenades[0];
  let last = null;
  for (let w = 0; w < 200 && gr && g.grenades.includes(gr); w++) (last = [gr.x, gr.y, gr.z]), G.stepGame(g, inp({}));
  return last;
}
function pitchFor(p, yaw, target, kind) {
  let best = null;
  for (let q = -0.4; q <= 0.7; q += 0.03) {
    const l = landOf(p, yaw, q, kind);
    if (l && (!best || dist(l, target) < best.d)) best = { q, d: dist(l, target), at: l };
  }
  return best;
}

// ------------------------------------------------------------ 페이지 안
function trace({ patch }) {
  const tr = (window.__live = { r: null, others: [], me: null, team: null, room: null, players: [], shots: [], bursts: [], rounds: [], snaps: 0, hurt: 0 });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          const now = Date.now();
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), (tr.room = m.room), m.round && (tr.r = m.round);
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ at: now, m });
          else if (m.t === "roster") tr.players = m.players;
          else if (m.t === "snap") {
            tr.snaps++;
            tr.others = m.others ?? [];
            tr.rt = m.rt;
            tr.snapAt = now;
            (tr.track ??= []).push({ at: now, rt: m.rt, o: (m.others ?? []).map((x) => [x[0], x[2], x[3], x[5], x[8] & 1]) });
            if (tr.track.length > 3000) tr.track.shift();
            for (const s of m.shots ?? []) tr.shots.push({ at: now, s });
            for (const b of m.bursts ?? []) tr.bursts.push({ at: now, b });
            if (m.hurts?.length) tr.hurt += m.hurts.length;
          }
        } catch {}
      });
    }
    send(data) {
      try {
        const m = JSON.parse(data);
        if (m.t === "hello" && window.__patch) data = JSON.stringify({ ...m, ...window.__patch });
      } catch {}
      super.send(data);
    }
  };
  window.__patch = patch;
}

// ------------------------------------------------------------ 가짜 사람 (웹소켓, 하네스의 손)
function fake(base, { name, team, spawn, room }) {
  const f = { name, id: null, ctrl: { ...NEUTRAL, yaw: 0, pitch: 0 }, once: {}, seq: 0, others: [], r: null, judged: [], open: false };
  f.ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws`);
  f.ws.onopen = () => {
    f.open = true;
    f.ws.send(JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name, team, spawn, room }));
  };
  f.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome") f.id = m.id;
    else if (m.t === "round") f.r = m;
    else if (m.t === "snap") {
      f.others = m.others ?? [];
      for (const j of m.judged ?? []) f.judged.push(j);
      for (const b of m.bursts ?? []) (f.bursts ??= []).push({ at: Date.now(), b });
    }
  };
  f.timer = setInterval(() => {
    if (!f.id || f.ws.readyState !== 1) return;
    f.ws.send(JSON.stringify({ t: "input", seq: f.seq++, input: P.wireInput({ ...f.ctrl, ...f.once }) }));
    f.once = {};
  }, 1000 / 60);
  f.leave = () => {
    clearInterval(f.timer);
    try {
      f.ws.send(JSON.stringify({ t: "bye" }));
      f.ws.close();
    } catch {}
  };
  f.pos = (id) => f.others.find((o) => o[0] === id);
  return f;
}

// ------------------------------------------------------------ 서버와 크롬
const dist0 = mkdtempSync(join(tmpdir(), "hodlstrike-botlive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist0);
const { base: BASE } = await startServer(SRC, dist0, join(out, "서버기록.jsonl"));
const browser = await launchLive();
const rows = [];
let failed = 0;
const record = { label: LABEL, scenes: {} };

async function scene(id, title, setup, script) {
  if (ONLY && !ONLY.includes(id)) return;
  log(`장면 ${id}: ${title}`);
  const S = setup();
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(trace, { patch: { team: S.humanTeam, ...(S.bots ? { botSpec: S.bots } : {}) } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  record.gpu ??= null;
  await page.goto(`${BASE}/?spawn=${encodeURIComponent(S.human)}`, { timeout: 60_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  record.gpu ??= await liveGpu(page);
  await page.click("#nick");
  await page.keyboard.type("가람", { delay: 40 });
  await page.click("#make-bomb");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
  const room = await page.evaluate(() => window.__live.room);
  const fakes = Object.fromEntries((S.fakes ?? []).map((f) => [f.name, fake(BASE, { ...f, room })]));
  // 화면 받기
  const frameDir = join(out, id, "장");
  mkdirSync(frameDir, { recursive: true });
  const cdp = await ctx.newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(frameDir, String(shots.length + 1).padStart(5, "0") + ".jpg");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp * 1000 });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 75, maxWidth: 1280, maxHeight: 720, everyNthFrame: 2 });
  // 사람의 손
  const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  const relock = async () => {
    await page.keyboard.press("Escape");
    await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
    mouse.x = VIEWPORT.width / 2;
    mouse.y = VIEWPORT.height / 2;
  };
  const cam = async () => {
    const c = await page.evaluate(() => document.body.dataset.cam);
    if (!c) return null;
    const [, x, y, z, yaw, pitch] = c.split(":").map(Number);
    return { x, y, z, yaw, pitch };
  };
  const look = async (dyaw, dpitch) => {
    const dx = Math.max(-220, Math.min(220, -dyaw / SENS));
    const dy = Math.max(-120, Math.min(120, -dpitch / SENS));
    if (mouse.x + dx < 30 || mouse.x + dx > VIEWPORT.width - 30 || mouse.y + dy < 120 || mouse.y + dy > VIEWPORT.height - 120) await relock();
    for (let k = 1; k <= 3; k++) await page.mouse.move(mouse.x + (dx * k) / 3, mouse.y + (dy * k) / 3);
    mouse.x += dx;
    mouse.y += dy;
  };
  // 그 점을 본다 (시선이 tol 안이 될 때까지)
  const lookAt = async (pt, tol = 0.02, tries = 30) => {
    for (let k = 0; k < tries; k++) {
      const c = await cam();
      if (!c) return;
      const yaw = Math.atan2(-(pt[0] - c.x), pt[1] - c.y);
      const pitch = Math.atan2((pt[2] ?? 1.1) - c.z, dist(pt, [c.x, c.y]));
      const dy = wrap(yaw - c.yaw);
      const dp = pitch - c.pitch;
      if (Math.abs(dy) < tol && Math.abs(dp) < tol) return;
      await look(dy, dp);
      await wait(25);
    }
  };
  const lookYawPitch = async (yaw, pitch, tol = 0.01) => {
    for (let k = 0; k < 40; k++) {
      const c = await cam();
      const dy = wrap(yaw - c.yaw);
      const dp = pitch - c.pitch;
      if (Math.abs(dy) < tol && Math.abs(dp) < tol) return;
      await look(dy, dp);
      await wait(25);
    }
  };
  const held = new Set();
  const keys = async (want) => {
    for (const k of [...held]) if (!want.includes(k)) (await page.keyboard.up(k), held.delete(k));
    for (const k of want) if (!held.has(k)) (await page.keyboard.down(k), held.add(k));
  };
  // goal 로 걷는다 (face 를 보며, 여덟 방향 키). walk: Shift
  const moveTo = async (goal, face = null, { walk = false, reach = 0.35, maxMs = 8000 } = {}) => {
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const c = await cam();
      if (!c) break;
      if (dist(goal, [c.x, c.y]) < reach) break;
      if (face) await lookAt(face, 0.05, 2);
      const c2 = await cam();
      const rel = wrap(bearing([c2.x, c2.y], goal) - c2.yaw);
      const a = Math.abs(rel);
      const k = [];
      if (a < rad(67.5)) k.push("KeyW");
      if (a > rad(112.5)) k.push("KeyS");
      if (rel > rad(22.5) && rel < rad(157.5)) k.push("KeyA");
      if (rel < -rad(22.5) && rel > -rad(157.5)) k.push("KeyD");
      if (walk) k.push("ShiftLeft");
      await keys(k);
      await wait(30);
    }
    await keys([]);
  };
  const L = () => page.evaluate(() => ({ r: window.__live.r, others: window.__live.others, me: window.__live.me, players: window.__live.players, rt: window.__live.rt, hurt: window.__live.hurt, weapon: document.getElementById("weapon")?.textContent }));
  const untilFight = async (ms = 20000) => page.waitForFunction(() => window.__live.r?.phase === "fight", null, { timeout: ms });
  const botIds = async () => (await L()).players.filter((p) => p.bot).map((p) => p.id);
  const other = async (id) => (await L()).others.find((o) => o[0] === id);
  const events = [];
  const mark = (kind) => events.push({ kind, at: Date.now() });
  const ctx2 = { page, S, fakes, cam, look, lookAt, lookYawPitch, moveTo, keys, L, untilFight, botIds, other, mark, wait, relock, BASE, room };
  let fact = null;
  try {
    fact = await script(ctx2);
  } catch (e) {
    fact = { ok: false, note: `오류: ${e.message}` };
  }
  await keys([]);
  for (const f of Object.values(fakes)) f.leave();
  await cdp.send("Page.stopScreencast").catch(() => {});
  const tr = await page.evaluate(() => ({ shots: window.__live.shots, bursts: window.__live.bursts, track: window.__live.track, rounds: window.__live.rounds.map((x) => ({ at: x.at, m: x.m })) }));
  await page.close({ runBeforeUnload: true });
  await ctx.close();
  // 장면 그림: 첫 일 앞 1초 ~ 뒤 7초에서 열둘
  const ev = events[0] ?? { kind: "시작", at: shots[0]?.t ?? Date.now() };
  const win = shots.filter((s) => s.t >= ev.at - 1000 && s.t <= ev.at + 7000);
  let sheetFile = null;
  if (win.length >= 4) {
    const pick = Array.from({ length: 12 }, (_, i) => win[Math.min(win.length - 1, Math.floor((i * win.length) / 12))]);
    sheetFile = join(out, `${id}_${title.replace(/ /g, "")}.png`);
    await sheet(browser, pick.map((s) => s.file), pick.map((s) => `${ev.kind} ${((s.t - ev.at) / 1000).toFixed(1)}초`), sheetFile, 4, 400);
    const listFile = join(out, id, "list.txt");
    writeFileSync(listFile, win.map((s, i) => `file '${s.file}'\nduration ${i + 1 < win.length ? ((win[i + 1].t - s.t) / 1000).toFixed(3) : "0.05"}`).join("\n"));
    try {
      ffmpegSync(["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-vf", "fps=20,format=yuv420p", join(out, `${id}_${title.replace(/ /g, "")}.mp4`)]);
    } catch {}
  }
  rmSync(frameDir, { recursive: true, force: true });
  const ok = !!fact?.ok && !errors.length;
  if (!ok) failed++;
  rows.push([ok ? "○" : "×", title, `${fact?.note ?? "-"}${errors.length ? `, 페이지 오류 ${errors.length}` : ""}`, sheetFile ? relative(ROOT, sheetFile) : "장면 그림 없음"]);
  record.scenes[id] = { title, fact, events, errors: errors.slice(0, 5), sheet: sheetFile && relative(ROOT, sheetFile), shots: tr.shots.length, bursts: tr.bursts };
}

// 봇의 시선 (snap 의 다른 사람 yaw) 이 그 점 쪽 tol 안이 된 첫 때 (from 이후)
async function turnedBy(L, botId, target, fromMs, withinMs, tolDeg = 45) {
  while (Date.now() - fromMs < withinMs) {
    const o = (await L()).others.find((x) => x[0] === botId);
    if (o && Math.abs(wrap(o[5] - bearing([o[2], o[3]], target))) <= rad(tolDeg)) return Date.now() - fromMs;
    await wait(30);
  }
  return null;
}

// ============================================================ 장면들
// 1. 보이면 쏜다: 봇(적호)이 서서 보고, 사람(청랑)이 시야 밖 70도 12m 에서 시야 안으로 걸어 들어와 선다
await scene("shoot", "보이면 쏜다", () => {
  const r = findFirst((o, face) => {
    const t0 = ahead(o, face + rad(70), 12);
    const t1 = ahead(o, face + rad(15), 12);
    return open(t0) && open(t1) && walkLine(t0, t1) && seesAll(o, t1) ? { o, face, t0, t1 } : null;
  });
  return { r, human: spawnOf(r.t0, bearing(r.t0, r.o)), humanTeam: "wolf", bots: [{ team: "tiger", spawn: spawnOf(r.o, r.face), stay: true }] };
}, async ({ S, untilFight, moveTo, lookAt, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  mark("걸어 들어옴");
  const before = (await L()).hurt;
  await moveTo(r.t1, [r.o[0], r.o[1], 1.2], { walk: true, maxMs: 6000 });
  const t0 = Date.now();
  while (Date.now() - t0 < 4000 && (await L()).hurt === before) await wait(30);
  const hurt = (await L()).hurt > before;
  return { ok: hurt, note: hurt ? `봇 ${bot} 이 사람을 맞혔다 (멈춘 뒤 ${((Date.now() - t0) / 1000).toFixed(2)}초 안)` : "봇이 쏘지 않았다" };
});

// 2. 맞으면 돌아본다: 봇(적호)의 등 뒤 12m 에서 사람(청랑)이 한 발로 맞힌다
await scene("hurt", "맞으면 돌아본다", () => {
  const r = findFirst((o, face) => {
    const t = ahead(o, face + rad(160), 12);
    return open(t) && seesAll(t, o) ? { o, face, t } : null;
  });
  return { r, human: spawnOf(r.t, bearing(r.t, r.o)), humanTeam: "wolf", bots: [{ team: "tiger", spawn: spawnOf(r.o, r.face), stay: true }] };
}, async ({ S, page, untilFight, lookAt, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  await lookAt([r.o[0], r.o[1], 1.15], 0.006);
  mark("쏨");
  const t0 = Date.now();
  await page.mouse.down();
  await wait(40);
  await page.mouse.up();
  const turned = await turnedBy(L, bot, r.t, t0, 2500);
  await wait(2500);
  return { ok: turned !== null && turned <= 1500 + 400, note: turned !== null ? `쏜 뒤 ${(turned / 1000).toFixed(2)}초에 봇 시선이 사람 쪽 45도 안 (화면에서 받은 snap, 그린 지연 포함)` : "돌아보지 않았다" };
});

// 3. 발소리에 돌아본다: 봇 등 뒤 10m 에서 사람이 봇을 보며 옆으로 6m 를 뛴다
await scene("step", "발소리에 돌아본다", () => {
  const r = findFirst((o, face) => {
    const p = ahead(o, face + rad(150), 10);
    const q = ahead(p, face + rad(150) + rad(90), 6);
    const behind = (x) => Math.abs(wrap(bearing(o, x) - face)) >= rad(100);
    return open(p) && walkLine(p, q) && behind(p) && behind(q) ? { o, face, p, q } : null;
  });
  return { r, human: spawnOf(r.p, bearing(r.p, r.o)), humanTeam: "wolf", bots: [{ team: "tiger", spawn: spawnOf(r.o, r.face), stay: true }] };
}, async ({ S, untilFight, moveTo, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  await wait(500);
  mark("뜀");
  const t0 = Date.now();
  const turn = turnedBy(L, bot, r.q, t0, 4000);
  await moveTo(r.q, [r.o[0], r.o[1], 1.2], { maxMs: 3000 });
  const t = await turn;
  await wait(1500);
  return { ok: t !== null && t <= 2400, note: t !== null ? `뛰기 시작하고 ${(t / 1000).toFixed(2)}초에 봇이 사람 쪽 45도 안` : "돌아보지 않았다" };
});

// 4. 연기 너머는 안 본다: 봇(적호)은 반대쪽을 보고 서 있다. 사람(봇과 같은 팀)이 봇 곁에서 봇 앞 7m 로 연막을 던진다. 가짜 상대는 처음부터
// 연기 뒤 14m 에 서 있다가 연기가 다 핀 뒤 발소리를 내고 (봇이 돌아본다) 선다. 연기가 걷히면 봇이 쏜다 (botscene.mjs 의 장면과 같은 뜻)
await scene("smoke", "연기 너머는 안 본다", () => {
  const r = findFirst((o, face) => {
    const t = ahead(o, face, 14);
    const sp = ahead(o, face + rad(150), 1.6);
    const t2 = ahead(t, face + rad(90), 2.4);
    if (!(open(t) && open(t2) && open(sp) && walkLine(o, t) && walkLine(t, t2) && seesAll(o, t) && seesAll(sp, ahead(o, face, 7)))) return null;
    const best = pitchFor(sp, bearing(sp, ahead(o, face, 7)), ahead(o, face, 7), "smoke");
    return best && best.d < 1.5 ? { o, face, t, t2, sp, pitch: best.q, yaw: bearing(sp, ahead(o, face, 7)) } : null;
  });
  return { r, human: spawnOf(r.sp, r.yaw), humanTeam: "tiger", bots: [{ team: "tiger", spawn: spawnOf(r.o, r.face + Math.PI), stay: true }], fakes: [{ name: "적", team: "wolf", spawn: spawnOf(r.t, bearing(r.t, r.o)) }] };
}, async ({ S, page, fakes, untilFight, lookYawPitch, lookAt, L, botIds, mark, wait }) => {
  const { r } = S;
  // 준비 동안 4 와 G 로 안개(연막)를 고르고 겨눠 둔다
  await page.keyboard.press("Digit4");
  for (let k = 0; k < 4 && (await L()).weapon !== "안개"; k++) (await page.keyboard.press("KeyG"), await wait(250));
  await lookYawPitch(r.yaw, r.pitch, 0.006);
  await untilFight();
  const [bot] = await botIds();
  await page.mouse.down();
  await wait(60);
  await page.mouse.up();
  const t0 = Date.now();
  await wait(300);
  await lookAt([r.o[0], r.o[1], 1.2], 0.05);
  await wait(3500);
  // 연기가 핀 뒤: 가짜 상대가 옆으로 1.2m 를 뛰었다 돌아온다 (발소리), 그리고 선다
  mark("연기 뒤 발소리");
  const hidAt = Date.now();
  const F = fakes["적"];
  const noise = async () => {
    for (let k = 0; k < 3; k++) {
      F.ctrl.yaw = bearing(r.t, r.t2);
      F.ctrl.forward = true;
      await wait(500);
      F.ctrl.yaw = bearing(r.t2, r.t);
      await wait(500);
    }
    F.ctrl.forward = false;
    F.ctrl.yaw = bearing(r.t, r.o);
  };
  const turnP = turnedBy(L, bot, r.t, hidAt, 3500);
  await noise();
  const turned = await turnP;
  const shotsAt = async () => await page.evaluate((id) => window.__live.shots.filter((x) => x.s[0] === id).map((x) => x.at), bot);
  // 연막은 손을 떠나 1.6초에 터지고 12초 남는다: 던진 뒤 13초까지는 연기 속, 그 뒤 걷힘
  while (Date.now() - t0 < 13000) await wait(100);
  const during = (await shotsAt()).filter((a) => a >= hidAt && a < t0 + 13000).length;
  // 걷힌 뒤: 상대가 한 번 더 발소리를 낸다 (봇은 서 있는 쪽으로 돌아가 있다)
  mark("걷힘");
  await noise();
  while (Date.now() - t0 < 21000) await wait(100);
  const after = (await shotsAt()).filter((a) => a >= t0 + 13000).length;
  return { ok: turned !== null && during === 0 && after > 0, note: `발소리에 ${turned !== null ? `${(turned / 1000).toFixed(2)}초에 돌아봄` : "돌아보지 않음"}, 연기 속(던진 뒤 13초까지) 봇이 쏜 발 ${during}, 걷힌 뒤 ${after}` };
});

// 5. 숨어서 장전: 봇(적호)이 땅에 18발을 쏘아 12발 남기고 서 있다. 가짜 상대가 숨은 자리에서 나와 섰다가 봇이 쏘면 숨는다. 사람은 봇 옆
await scene("reload", "숨어서 장전", () => {
  const r = findFirst((o, face) => {
    const vis = ahead(o, face, 14);
    if (!open(vis) || !seesAll(o, vis)) return null;
    for (const a of [90, -90]) for (const d of [1.5, 2.2]) {
      const hid = ahead(vis, bearing(o, vis) + rad(a), d);
      const hp = ahead(o, face + rad(120), 2);
      if (open(hid) && walkLine(hid, vis) && hidesAll(o, hid) && open(hp)) return { o, face, vis, hid, hp };
    }
    return null;
  });
  return { r, human: spawnOf(r.hp, r.face), humanTeam: "tiger", bots: [{ team: "tiger", spawn: spawnOf(r.o, r.face), stay: true, spend: 18 }], fakes: [{ name: "적", team: "wolf", spawn: spawnOf(r.hid, bearing(r.hid, r.vis)) }] };
}, async ({ S, page, fakes, untilFight, lookAt, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  await lookAt([r.o[0], r.o[1], 1.0], 0.05);
  await wait(2600); // 봇이 땅에 쏘는 동안
  const F = fakes["적"];
  // 가짜 상대의 자리는 사람 창이 받은 snap 에서 읽는다. (2026-11-19 5-8 에서 바꿈) 서버가 벽 너머 상대 자리를 빼게 되어 숨은 자리의 상대는
  // 사람 창에 없다. 처음 판은 자리를 모르면 방향을 정하지 않고 걸어 엉뚱한 쪽으로 가, 봇이 쏜 발이 0 이 되었다 (처음 값: '봇이 나온 상대에게
  // 쏜 발 0'). 자리를 모르면 숨은 자리에서 나올 자리로 곧게 걷고 (walkLine 으로 고른 길), 숨으러 갈 때는 사람 창에서 사라지면 숨은 것으로 본다
  const go = async (to, from) => {
    const t0 = Date.now();
    let seen = false;
    F.ctrl.yaw = bearing(from, to);
    while (Date.now() - t0 < 4000) {
      const o = (await L()).others.find((x) => x[0] === F.id);
      if (o) (F.ctrl.yaw = bearing([o[2], o[3]], to)), (seen = true);
      else if (seen && to === r.hid) break;
      F.ctrl.forward = true;
      if (o && dist([o[2], o[3]], to) < 0.3) break;
      await wait(20);
    }
    F.ctrl.forward = false;
  };
  const shotsOf = async () => (await page.evaluate((id) => window.__live.shots.filter((x) => x.s[0] === id).length, bot));
  const s0 = await shotsOf();
  await go(r.vis, r.hid);
  const t1 = Date.now();
  while (Date.now() - t1 < 3000 && (await shotsOf()) === s0) await wait(20);
  await go(r.hid, r.vis);
  mark("상대가 숨음");
  await wait(5000);
  const fired = (await shotsOf()) - s0;
  return { ok: fired > 0, note: `봇이 나온 상대에게 쏜 발 ${fired}, 숨은 뒤 장면 (장전은 군인 모양으로 본다)` };
});

// 6. 떨어진 폭탄 줍기: 사람(청랑, 폭탄 주인)이 G 로 떨어뜨리고 물러난다. 같은 팀 봇이 12m 남짓에서 와서 줍는다
await scene("pickup", "떨어진 폭탄 줍기", () => {
  const r = findFirst((o, face) => {
    const b = ahead(o, face, 12);
    const back = ahead(o, face + Math.PI, 3);
    return open(b) && open(back) && walkLine(o, back) && seesAll(back, b) && routeLen(b, o) < 16 ? { o, face, b, back } : null;
  }, (r) => rehearse({ human: spawnOf(r.o, r.face), team: "wolf", bots: [{ team: "wolf", spawn: spawnOf(r.b, r.face + Math.PI) }], defender: spawnOf(plan.spawns.find((x) => x.team === "defend").at, 0), ticks: 900, until: (room, bot) => room.match.bomb.carrier === bot }));
  const far = plan.spawns.find((x) => x.team === "defend").at;
  return { r, human: spawnOf(r.o, r.face), humanTeam: "wolf", bots: [{ team: "wolf", spawn: spawnOf(r.b, r.face + Math.PI) }], fakes: [{ name: "수비", team: "tiger", spawn: spawnOf(far, 0) }] };
}, async ({ S, page, untilFight, moveTo, lookAt, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  await page.keyboard.press("KeyG");
  mark("떨어뜨림");
  await moveTo(r.back, [r.o[0], r.o[1], 0.2], { maxMs: 2500 });
  await lookAt([r.o[0], r.o[1], 0.3], 0.05);
  const t0 = Date.now();
  let got = null;
  while (Date.now() - t0 < 15000 && got === null) {
    const x = await L();
    if (x.r?.bomb?.carrier === bot) got = Date.now() - t0;
    await wait(50);
  }
  await wait(1500);
  return { ok: got !== null, note: got !== null ? `봇 ${bot} 이 ${(got / 1000).toFixed(1)}초에 주웠다 (round 소식의 폭탄 주인)` : "줍지 않았다" };
});

// 7. 설치: 사람(청랑, 폭탄 주인)이 지점을 내려다보는 자리(지점 가운데 4 ~ 9m, 설치 자리 둘 넘게 보이는 곳)에서 폭탄을 떨어뜨리고 2m 비켜서서
// 봇을 바라본다. 같은 팀 봇이 와서 주워 지점에 설치한다 (처음에는 사람이 봇을 따라가게 했는데 담과 상자를 보고 서 있어 봇이 화면에 없었다)
await scene("plant", "설치", () => {
  for (const site of plan.sites) {
    const c = [(site.rect[0] + site.rect[2]) / 2, (site.rect[1] + site.rect[3]) / 2];
    const plants = botMap.plants.filter((p) => p.site === site.id).map((p) => p.at);
    try {
      const r = findFirst((o, face) => {
        const dc = dist(o, c);
        if (dc < 4 || dc > 9 || plants.filter((p) => seesAll(o, p)).length < 2) return null;
        const side = ahead(o, face, 2);
        const b = ahead(o, face + Math.PI, 12);
        const L = routeLen(b, o);
        return open(side) && walkLine(o, side) && open(b) && L > 8 && L < 16 && seesAll(side, c) ? { o, side, b, c, site: site.id } : null;
      }, (r) => rehearse({ human: spawnOf(r.o, 0), team: "wolf", bots: [{ team: "wolf", spawn: spawnOf(r.b, bearing(r.b, r.o)), site: r.site }], defender: spawnOf(plan.spawns.find((x) => x.team === "defend").at, 0), ticks: 2400, until: (room) => room.match.plantTick !== null }));
      const far = plan.spawns.find((x) => x.team === "defend").at;
      return { r, human: spawnOf(r.o, bearing(r.o, r.b)), humanTeam: "wolf", bots: [{ team: "wolf", spawn: spawnOf(r.b, bearing(r.b, r.o)), site: r.site }], fakes: [{ name: "수비", team: "tiger", spawn: spawnOf(far, 0) }] };
    } catch {}
  }
  throw new Error("설치 장면 자리를 찾지 못했다");
}, async ({ S, page, untilFight, moveTo, lookAt, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  await page.keyboard.press("KeyG");
  await moveTo(r.side, null, { maxMs: 2000 });
  const t0 = Date.now();
  let planting = null;
  let planted = null;
  while (Date.now() - t0 < 40000 && planted === null) {
    const x = await L();
    const o = x.others.find((q) => q[0] === bot);
    if (x.r?.bomb?.planting?.id === bot && planting === null) (planting = Date.now() - t0), mark("설치 시작");
    if (x.r?.planted != null) planted = Date.now() - t0;
    if (o) await lookAt([o[2], o[3], 0.9], 0.05, 2);
    await wait(40);
  }
  await wait(1500);
  return { ok: planted !== null && planting !== null, note: planted !== null ? `봇 ${bot} 이 ${(planting / 1000).toFixed(1)}초에 설치를 시작해 ${(planted / 1000).toFixed(1)}초에 설치` : "설치하지 않았다" };
});

// 8, 9. 해체 (그리고 해체 중 맞으면 다시): 가짜 공격이 한 지점에 설치하고 나간다. 봇(적호)은 다른 지점을 지키다 와서 해체. 사람(적호)은 폭탄 곁에서 본다
for (const hit of [false]) {
  await scene(hit ? "redefuse" : "defuse", hit ? "해체 중 맞으면 다시" : "해체", () => {
    // 두 지점과 설치 자리를 차례로 돌며 장면의 조건(사람 자리, 쏘는 상대 자리)을 넘는 첫 꼴
    for (const [S1, S2] of [plan.sites, [...plan.sites].reverse()])
      for (const plant of botMap.plants.filter((p) => p.site === S1.id)) {
        const pa = plant.at;
        const cover = botMap.covers.filter((c) => c.site === S2.id)[0].at;
        let hp = null;
        let t = null;
        try {
          hp = findFirst((o) => (dist(o, pa) > 5 && dist(o, pa) < 8 && seesAll(o, pa) ? o : null));
          // 쏘는 가짜 상대: 폭탄 6 ~ 12m 에서, 봇이 오는 길(지도의 길) 어디에서도 앉은 몸이 보이지 않고, 일어서면 폭탄 둘레의 설 칸에 선
          // 몸이 모두 보이는 자리에 앉아 있다가 쏜다 (따라가게 했을 때와 폭탄 둘레에 그냥 숨겼을 때는 봇이 먼저 보고 쓰러뜨렸다)
          if (hit) {
            const route = MAP.findRoute(botMap, cover, pa) ?? [cover, pa];
            const pts = [];
            for (let i = 1; i < route.length; i++) {
              const n = Math.ceil(dist(route[i - 1], route[i]));
              for (let k = 0; k <= n; k++) {
                const q = [route[i - 1][0] + ((route[i][0] - route[i - 1][0]) * k) / n, route[i - 1][1] + ((route[i][1] - route[i - 1][1]) * k) / n];
                if (dist(q, pa) > 3) pts.push(q);
              }
            }
            const ring = MAP.spotsNear(botMap, pa, 1.35);
            t = findFirst((o) => {
              const d = dist(o, pa);
              if (d < 6 || d > 12 || dist(o, hp) < 3) return null;
              if (ring.filter((c) => !blocked([o[0], o[1], 1.7], [c[0], c[1], 1.0])).length < ring.length * 0.6) return null;
              return pts.every((q) => [0.4, 0.7, 1.0].every((z) => blocked([q[0], q[1], 1.7], [o[0], o[1], z]))) ? o : null;
            });
          }
        } catch {
          continue;
        }
    const fakes = [{ name: "설치", team: "wolf", spawn: spawnOf(pa, 0) }];
    if (hit) fakes.push({ name: "쏘기", team: "wolf", spawn: spawnOf(t, bearing(t, pa)) });
    return { r: { pa, cover, hp, t }, human: spawnOf(hp, bearing(hp, pa)), humanTeam: "tiger", bots: [{ team: "tiger", spawn: spawnOf(cover, 0), site: S2.id }], fakes };
      }
    throw new Error("해체 장면 자리를 찾지 못했다");
  }, async ({ S, fakes, untilFight, lookAt, L, botIds, mark, wait }) => {
    const { r } = S;
    await untilFight();
    const [bot] = await botIds();
    const A = fakes["설치"];
    A.ctrl.use = true;
    const t0 = Date.now();
    while (Date.now() - t0 < 6000 && (await L()).r?.planted == null) await wait(30);
    A.ctrl.use = false;
    A.leave();
    if ((await L()).r?.planted == null) return { ok: false, note: "가짜 공격이 설치하지 못했다" };
    const T = fakes["쏘기"];
    if (T) T.ctrl.crouch = true;
    let started = null;
    let cut = null;
    let again = null;
    let result = null;
    let shot = false;
    const t1 = Date.now();
    while (Date.now() - t1 < 40000 && !result) {
      const x = await L();
      const d = x.r?.bomb?.defusing;
      if (d?.id === bot && started === null) (started = Date.now()), mark("해체 시작");
      const tp = T ? x.others.find((q) => q[0] === T.id) : null;
      const bp = x.others.find((q) => q[0] === bot);
      // 쏘기: 해체를 시작하고 1초 뒤, 봇이 보이면 0.8m 를 겨눠 한 발. 빗나가면 (서버 판정) 네 발까지 다시
      if (T && tp && started !== null && cut === null && (T.shots ?? 0) < 4 && T.ws.readyState === 1 && !(T.lastShot && Date.now() - T.lastShot < 400)) {
        const o = bp;
        // 봇 몸이 보이지 않으면 봇 10m 안에서 봇 몸이 보이는 칸 가운데 길로 가장 가까운 칸으로 뛰어간다 (닿으면 쏜다)
        if (o && blocked([tp[2], tp[3], 1.7], [o[2], o[3], 1.0]) && !(T.peek && dist([tp[2], tp[3]], T.peek) < 0.8)) {
          T.peek ??= MAP.spotsNear(botMap, [o[2], o[3]], 10)
            .filter((c) => dist(c, [o[2], o[3]]) > 4 && dist(c, [tp[2], tp[3]]) > 1 && [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]].every(([dx, dy]) => [0.8, 1.1].every((z) => !blocked([c[0] + dx, c[1] + dy, 1.6], [o[2], o[3], z]))))
            .map((c) => [routeLen([tp[2], tp[3]], c), c])
            .sort((a, c) => a[0] - c[0])[0]?.[1] ?? null;
          T.ctrl.crouch = false;
          T.ctrl.walk = false;
          T.stoodAt = Date.now();
          if (T.peek) {
            const step = MAP.findRoute(botMap, [tp[2], tp[3]], T.peek)?.[1] ?? T.peek;
            T.ctrl.yaw = bearing([tp[2], tp[3]], step);
            T.ctrl.forward = dist([tp[2], tp[3]], T.peek) > 0.8;
          }
        } else if (o && T.ctrl.crouch) (T.ctrl.crouch = false), (T.stoodAt = Date.now());
        else if (o && Date.now() - T.stoodAt > 600) {
          T.ctrl.forward = false;
          // 일어선 뒤 0.6초 (앉은 눈에서 선 눈으로 오르는 동안 쏘면 빗나갔다)
          const eye = [tp[2], tp[3], 1.7];
          T.ctrl.yaw = bearing(eye, [o[2], o[3]]);
          T.ctrl.pitch = Math.atan2(1.0 - 1.7, dist(eye, [o[2], o[3]]));
          T.ctrl.forward = false;
          await wait(150);
          T.once = { fire: true };
          T.shots = (T.shots ?? 0) + 1;
          T.lastShot = Date.now();
          shot = true;
        }
      }
      // 끊김: 라운드가 갈리지 않았는데 해체 진행이 사라졌다 (해체가 끝나 사라진 것은 끊김이 아니다)
      if (shot && started !== null && cut === null && !d && !x.r?.result) cut = Date.now();
      if (cut !== null && again === null && d?.id === bot) again = Date.now();
      if (cut !== null && T && T.ws.readyState === 1) T.leave();
      if (x.r?.result) result = x.r.result.reason;
      await lookAt([r.pa[0], r.pa[1], 0.5], 0.08, 1);
      await wait(40);
    }
    await wait(1000);
    if (!hit) return { ok: result === "defused" && started !== null, note: `봇 ${bot} 해체 시작 ${started ? "있음" : "없음"}, 라운드 ${result ?? "갈리지 않음"}` };
    const tLast = (await L()).others.find((q) => q[0] === T?.id);
    return { ok: cut !== null && again !== null && again - cut <= 3000 && result === "defused", note: `옮길 칸 ${JSON.stringify(T?.peek)}, 쏜 발 ${T?.shots ?? 0} (판정 ${JSON.stringify(T?.judged?.slice(0, 4))}, 상대 마지막 자리 ${tLast ? `${tLast[2].toFixed(1)}, ${tLast[3].toFixed(1)}${tLast[8] & 1 ? " 쓰러짐" : ""}` : "없음"}), 끊김 ${cut ? "있음" : "없음 (맞히지 못함)"}, 다시 ${again && cut ? `${((again - cut) / 1000).toFixed(2)}초 뒤` : "없음"}, 라운드 ${result ?? "갈리지 않음"}` };
  });
}

// 9. 해체 중 맞으면 다시: 사람(청랑, 폭탄 주인)이 한 지점에 E 로 설치하고, 봇이 오는 길에서 보이지 않는 곳에 숨는다. 봇(적호)은 다른 지점을
// 지키다 돌아와 해체한다. 해체가 시작되면 사람이 폭탄이 보이는 칸으로 나와 마우스로 겨눠 한 발 (해체가 끊긴다), 그 자리에서 본다.
// 처음에는 쏘는 쪽을 하네스의 가짜 사람이 맡았는데, 하네스의 손이 느려 옮길 칸을 지나치거나 담에 막혀 맞히지 못했다
await scene("redefuse", "해체 중 맞으면 다시", () => {
  for (const [S1, S2] of [plan.sites, [...plan.sites].reverse()])
    for (const plant of botMap.plants.filter((p) => p.site === S1.id))
      for (const cv of botMap.covers.filter((c) => c.site === S2.id)) {
        const pa = plant.at;
        const cover = cv.at;
        const route = MAP.findRoute(botMap, cover, pa);
        if (!route) continue;
        const pts = [];
        for (let i = 1; i < route.length; i++) {
          const n = Math.ceil(dist(route[i - 1], route[i]));
          for (let k = 0; k <= n; k++) {
            const q = [route[i - 1][0] + ((route[i][0] - route[i - 1][0]) * k) / n, route[i - 1][1] + ((route[i][1] - route[i - 1][1]) * k) / n];
            if (dist(q, pa) > 4) pts.push(q);
          }
        }
        // 봇은 폭탄 둘레의 가까운 넷 가운데 자리 번호로 고른 칸에 선다 (shared/bot/body.js): 그 넷이 모두 보이는 칸
        const ring = MAP.spotsNear(botMap, pa, 1.35).slice(0, 4);
        const sees = (c) => ring.every((g) => [[0, 0], [0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]].every(([dx, dy]) => !blocked([c[0] + dx, c[1] + dy, 1.6], [g[0], g[1], 1.0])));
        let r = null;
        try {
          r = findFirst((o) => {
            // 숨는 칸: 폭탄 둘레(넷)에서 몸 세 점이 모두 가리고, 봇이 오는 길에서 3m 넘게 떨어진 곳 (길 전체에서 가린 곳은 없었다)
            if (dist(o, pa) < 4 || dist(o, pa) > 12 || routeLen(pa, o) > 16) return null;
            if (!ring.every((g) => [0.5, 1.1, 1.6].every((z) => blocked([g[0], g[1], 1.7], [o[0], o[1], z])))) return null;
            if (pts.some((q) => dist(q, o) < 3)) return null;
            for (let a = 0; a < 360; a += 30)
              for (const d of [1.5, 2.5]) {
                const pk = ahead(o, rad(a), d);
                if (open(pk) && walkLine(o, pk) && sees(pk)) return { hide: o, peek: pk };
              }
            return null;
          });
        } catch {
          continue;
        }
        return { r: { pa, cover, ...r }, human: spawnOf(pa, 0), humanTeam: "wolf", bots: [{ team: "tiger", spawn: spawnOf(cover, 0), site: S2.id }] };
      }
  throw new Error("해체 중 맞음 장면 자리를 찾지 못했다");
}, async ({ S, page, untilFight, moveTo, lookAt, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  // 설치 (E 를 누르고 있는다)
  await page.keyboard.down("KeyE");
  const t0 = Date.now();
  while (Date.now() - t0 < 6000 && (await L()).r?.planted == null) await wait(50);
  await page.keyboard.up("KeyE");
  if ((await L()).r?.planted == null) return { ok: false, note: "사람이 설치하지 못했다" };
  // 지도의 길을 따라 숨는 칸으로
  for (const q of (MAP.findRoute(botMap, r.pa, r.hide) ?? [r.hide]).slice(1)) await moveTo(q, null, { maxMs: 4000 });
  let started = null;
  let cut = null;
  let again = null;
  let result = null;
  let shots = 0;
  let sinces = null;
  const t1 = Date.now();
  while (Date.now() - t1 < 40000 && !result) {
    const x = await L();
    const d = x.r?.bomb?.defusing;
    if (d?.id === bot && started === null) (started = Date.now()), mark("해체 시작");
    if (started !== null && cut === null && shots < 4) {
      for (const q of (MAP.findRoute(botMap, r.hide, r.peek) ?? [r.peek]).slice(1)) await moveTo(q, [r.pa[0], r.pa[1], 0.6], { maxMs: 2500 });
      const o = (await L()).others.find((q) => q[0] === bot);
      if (o) {
        await lookAt([o[2], o[3], 1.05], 0.006);
        await page.mouse.down();
        await wait(40);
        await page.mouse.up();
        shots++;
        await wait(350);
      }
    }
    const y = await L();
    // 끊김과 다시 시작: 해체 진행의 시작 틱(since)이 바뀌었으면 그 사이에 끊겼다가 다시 시작한 것 (봇은 E 를 3틱 떼었다 다시 눌러 끊긴 틈이
    // 0.1초 안이라, 받은 소식을 0.1초 남짓마다 보는 하네스가 '진행 없음' 을 놓쳤다). 진행이 사라진 채 보이면 그때를 끊김으로
    const dd = y.r?.bomb?.defusing;
    if (dd?.id === bot) (sinces ??= new Set()).add(dd.since);
    if (started !== null && cut === null && shots && !dd && !y.r?.result) (cut = Date.now()), mark("맞아 끊김");
    if (started !== null && cut === null && shots && sinces?.size > 1) (cut = Date.now()), (again = Date.now()), mark("맞아 끊김");
    if (cut !== null && again === null && dd?.id === bot) again = Date.now();
    if (y.r?.result) result = y.r.result.reason;
    if (cut !== null) {
      const o = y.others.find((q) => q[0] === bot);
      if (o) await lookAt([o[2], o[3], 0.8], 0.08, 1);
    }
    await wait(40);
  }
  await wait(1000);
  return { ok: cut !== null && again !== null && again - cut <= 3000 && result === "defused", note: `사람이 쏜 발 ${shots}, 끊김 ${cut ? "있음" : "없음"}, 다시 ${again && cut ? `${((again - cut) / 1000).toFixed(2)}초 뒤` : "없음"}, 라운드 ${result ?? "갈리지 않음"}` };
});

// 10. 수류탄 피하기: 사람(청랑)이 봇 앞 12m 에서 봇 발 앞 2m 로 세열을 던진다. 봇은 사람 쪽을 보고 서 있다
await scene("nade", "수류탄 피하기", () => {
  // 사람은 봇 옆 70도 12m (봇 시야 밖, 봇이 사람을 먼저 쏘지 않게. 처음에는 마주 보게 두어 봇이 0.2초에 사람을 쓰러뜨렸다), 봇 앞 3.5m 로 던진다 (2m 면 떨어진 수류탄이 봇의 세로 시야 아래로 벗어났다)
  const r = findFirst((o, face) => {
    const t = ahead(o, face + rad(70), 12);
    if (!open(t) || !seesAll(o, t) || !walkLine(o, t)) return null;
    const aim = ahead(o, face, 3.5);
    if (!open(aim) || !seesAll(t, aim)) return null;
    const yaw = bearing(t, aim);
    const best = pitchFor(t, yaw, aim, "frag");
    return best && best.d < 1.2 ? { o, face, t, yaw, pitch: best.q, land: best.at } : null;
  });
  // 멀리 같은 팀 하나 (사람이 던진 뒤 봇에게 쓰러져도 라운드가 이어지게)
  const far = plan.spawns.find((x) => x.team === "attack").at;
  return { r, human: spawnOf(r.t, r.yaw), humanTeam: "wolf", bots: [{ team: "tiger", spawn: spawnOf(r.o, r.face), stay: true }], fakes: [{ name: "멀리", team: "wolf", spawn: spawnOf(far, 0) }] };
}, async ({ S, page, fakes, untilFight, lookYawPitch, L, botIds, mark, wait }) => {
  const { r } = S;
  await page.keyboard.press("Digit4");
  for (let k = 0; k < 4 && (await L()).weapon !== "천둥"; k++) (await page.keyboard.press("KeyG"), await wait(250));
  // 준비 동안 겨눠 두고, 싸움이 열리자마자 던진다 (봇은 0.3초 남짓이면 쏜다)
  await lookYawPitch(r.yaw, r.pitch, 0.006);
  await untilFight();
  const [bot] = await botIds();
  await page.mouse.down();
  await wait(60);
  await page.mouse.up();
  mark("던짐");
  const t0 = Date.now();
  let burst = null;
  // 던진 사람의 화면은 제 수류탄의 터짐을 snap 으로 받지 않는다: 멀리 선 가짜 같은 팀이 받은 터짐으로
  while (Date.now() - t0 < 4000 && !burst) {
    burst = fakes["멀리"].bursts?.find((x) => x.b[1] === "frag") ?? null;
    await wait(30);
  }
  await wait(2000);
  if (!burst) return { ok: false, note: "터진 것을 받지 못했다" };
  // 터진 snap 의 방 시각 둘레의 봇 자리
  const tr = await page.evaluate(() => window.__live.track);
  const rt = burst.b[5];
  const near = tr.reduce((a, s) => (Math.abs(s.rt - rt) < Math.abs((a?.rt ?? Infinity) - rt) ? s : a), null);
  const o = near?.o.find((x) => x[0] === bot);
  const b = [burst.b[2], burst.b[3]];
  const d0 = dist(r.o, b);
  const d1 = o ? dist([o[1], o[2]], b) : null;
  return { ok: d1 !== null && d1 > d0, note: `터진 자리에서 봇까지 처음 자리 ${d0.toFixed(2)}m, 터질 때 ${d1?.toFixed(2)}m${o?.[4] ? " (쓰러짐)" : ""}` };
});

// 11. 다른 지점으로 돌기: 봇(적호)이 한 지점의 엄폐 자리를 지키고, 가짜 공격이 다른 지점에 설치하고 나간다. 사람(적호)은 봇 곁에서 본다
await scene("rotate", "다른 지점으로 돌기", () => {
  const [S1, S2] = plan.sites;
  const cover = botMap.covers.filter((c) => c.site === S1.id)[1].at;
  const pa = botMap.plants.filter((p) => p.site === S2.id)[0].at;
  const hp = findFirst((o) => (dist(o, cover) > 2.5 && dist(o, cover) < 5 && seesAll(o, cover) ? o : null));
  return { r: { cover, pa, hp }, human: spawnOf(hp, bearing(hp, cover)), humanTeam: "tiger", bots: [{ team: "tiger", spawn: spawnOf(cover, 0), site: S1.id }], fakes: [{ name: "설치", team: "wolf", spawn: spawnOf(pa, 0) }] };
}, async ({ S, fakes, untilFight, lookAt, moveTo, L, botIds, mark, wait }) => {
  const { r } = S;
  await untilFight();
  const [bot] = await botIds();
  const A = fakes["설치"];
  A.ctrl.use = true;
  const t0 = Date.now();
  while (Date.now() - t0 < 6000 && (await L()).r?.planted == null) {
    const o = (await L()).others.find((q) => q[0] === bot);
    if (o) await lookAt([o[2], o[3], 1.0], 0.06, 1);
    await wait(30);
  }
  A.ctrl.use = false;
  A.leave();
  const x0 = await L();
  if (x0.r?.planted == null) return { ok: false, note: "가짜 공격이 설치하지 못했다" };
  mark("설치됨");
  const o0 = x0.others.find((q) => q[0] === bot);
  const d0 = routeLen([o0[2], o0[3]], r.pa);
  const t1 = Date.now();
  while (Date.now() - t1 < 5000) {
    const o = (await L()).others.find((q) => q[0] === bot);
    if (o) await moveTo([o[2], o[3]], [o[2], o[3], 1.0], { reach: 3, maxMs: 200 });
    await wait(30);
  }
  const o1 = (await L()).others.find((q) => q[0] === bot);
  const d1 = routeLen([o1[2], o1[3]], r.pa);
  return { ok: d0 - d1 > 5, note: `설치된 때 폭탄까지 길 ${d0.toFixed(1)}m, 5초 뒤 ${d1.toFixed(1)}m` };
});

// 12. 빈자리 들고 나기: 사람 A 가 봇과 함께 연 방에 싸움 중 두 번째 크롬 B 가 들어온다. 다음 준비에 같은 팀 봇 하나가 나가고 B 가 앉는다 (A 는 Tab 점수판)
await scene("fill", "빈자리 들고 나기", () => ({ human: "", humanTeam: "wolf", bots: null }), async ({ page, room, untilFight, L, mark, wait }) => {
  await untilFight();
  const before = (await L()).players;
  const ctxB = await browser.newContext({ viewport: VIEWPORT });
  await ctxB.addInitScript(pointerLockStandIn);
  await ctxB.addInitScript(trace, { patch: { team: "wolf" } });
  const pb = await ctxB.newPage();
  await pb.goto(`${BASE}/r/${room}`, { timeout: 60_000 });
  await pb.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  await pb.click("#nick");
  await pb.keyboard.type("나래", { delay: 40 });
  await pb.click("#join-room");
  mark("B 가 들어옴");
  await page.keyboard.down("Tab");
  const t0 = Date.now();
  let seated = null;
  while (Date.now() - t0 < 150000 && seated === null) {
    const x = await L();
    if (x.players.some((p) => !p.bot && p.name === "나래")) seated = x.players;
    await wait(200);
  }
  await wait(2500);
  await page.keyboard.up("Tab");
  await pb.close();
  await ctxB.close();
  if (!seated) return { ok: false, note: "B 가 앉지 못했다" };
  const bots0 = before.filter((p) => p.bot && p.team === "wolf").length;
  const bots1 = seated.filter((p) => p.bot && p.team === "wolf").length;
  return { ok: bots1 === bots0 - 1 && seated.length <= 10, note: `청랑 봇 ${bots0} → ${bots1}, 방 ${seated.length}자리` };
});

await browser.close();
console.log("\n" + table(["", "장면", "받은 소식으로 본 것", "장면 그림"], rows));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows, failed }, null, 1));
console.log(`\n기록: ${out}`);
exitWith(failed ? 1 : 0, `떨어진 장면 ${failed} (위 표의 × 줄)`);
