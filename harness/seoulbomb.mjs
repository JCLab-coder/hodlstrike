// 서울 10명 라운드 판 (기획서 4-9, docs/하네스.md 51.9). 서울 게임 서버(https://hodlstrike.com)의 폭탄전 방 하나에서 배포 빌드 실제 크롬
// 2창(화면 없는 크롬, 그래픽 카드)과 가짜 플레이어 8명이 판 하나를 끝까지 한다. 3-13 의 seoulplay.mjs 를 폭탄전으로 늘린 것.
// 재는 법과 대본은 기획서 4-9 의 '정한 것' 에 먼저 적었다:
//  - 가짜 플레이어는 클라이언트와 같은 연결 모듈과 예측(shared/net/predict.js)으로 자기 판을 돌려 자기 자리를 알고, 플레이 프로그램의
//    길 찾기(client/src/bot/nav.js)로 실제 시작 자리에서 장터의 모이는 줄까지 걷는다. 하네스가 정한 라운드 대본대로 설치, 해체, 쏘기를 한다.
//  - 크롬 두 창은 data-cam 의 자리와 시선으로 마우스를 돌리고 W 를 누르고 쏜다 (사람의 손).
//  - 정답은 서버의 1초 기록(stats)의 round 줄과 tick 줄, 그리고 서버가 보낸 round 소식.
// 서버에 닿는 일은 server/deploy/remote.mjs 를 거친다 (주소는 찍지 않는다). --local 이면 이 맥에서 띄운 서버로 같은 판 (대본 맞추기용).
//
//   cd harness && npm run seoulbomb             # 서울
//   cd harness && npm run seoulbomb -- --local  # 이 맥의 서버 (참고)

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { frameStats } from "./frametrace.mjs";
import { summarize } from "./lanserve.mjs";
import { ruleTable, startServer, TEAM_NAME, REASON_TEXT } from "./hudlib.mjs";
import { Worker } from "node:worker_threads";
import { SPOTS, aimAt, near, roleOf, scriptCheck, scriptOf, steer, targetOf } from "./bombplay.mjs";
import { useUnlisted } from "./unlisted.mjs";

const args = process.argv.slice(2);
const LOCAL = args.includes("--local");
const GOLD = { people: 10, low1: 50, tickMs: 33, tickOver: 0, rttMean: 50, plantTicks: 180, defuseTicks: 420, eachReason: 2, maxRounds: 15 };
const DOC = ruleTable();
// 판을 돌리기 전에 대본부터 본다: 10분짜리 서울 판을 돌리고 나서 대본이 금에 못 미친 것을 알지 않게
const PLAN_CHECK = scriptCheck(DOC, GOLD.eachReason, GOLD.maxRounds);
if (!PLAN_CHECK.ok) {
  console.error(`대본이 금에 못 미친다 (${GOLD.maxRounds}라운드 안에 다섯 조건이 저마다 ${GOLD.eachReason}번 이상, 맞는 팀이 이김): ${JSON.stringify(PLAN_CHECK)}`);
  process.exit(1);
}
const SERVICE = "hodlstrike@$(cat /var/lib/hodlstrike/port)"; // 지금 판의 포트 (server/deploy/switch.sh, 2026-11-19)
const STATS_REMOTE = "/var/lib/hodlstrike/stats.jsonl";
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
if (!LOCAL) await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
const out = makeOutDir(LOCAL ? "seoulbomb-local" : "seoulbomb");
mkdirSync(join(out, "사진"), { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: remote.mask(String(value)), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const SENS = 0.0022;

// ------------------------------------------------------------ 가짜 플레이어 (본 스레드, 60Hz 펌프)
// ------------------------------------------------------------ 크롬의 손
const FRAME_PROBE = `(() => {
  let last = 0; window.__frames = [];
  const f = (t) => { if (last) window.__frames.push(t - last); last = t; requestAnimationFrame(f); };
  requestAnimationFrame(f);
  window.__takeFrames = () => { const a = window.__frames; window.__frames = []; return a; };
})();`;
// 연결마다의 기록 (2026-11-19 5-8 에서 더함: '크롬이 웹소켓을 다시 연 수' 가 처음으로 2 가 된 판의 근거를 남기려고). 연 때, 주소 꼴
// (호스트는 가린다), 처음 보낸 메시지의 종류, 닫힌 때와 코드와 까닭과 깨끗이 닫혔는가. 창이 닫히기 전에 하네스가 읽는다
function sockTrace() {
  const list = (window.__socks = []);
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(url, ...rest) {
      super(url, ...rest);
      const u = new URL(String(url), location.href);
      const rec = { opened: Date.now(), url: `${u.protocol}//<호스트>${u.pathname}`, first: null, sent: 0, got: 0, closed: null, code: null, reason: null, clean: null, by: null };
      list.push(rec);
      const send = this.send.bind(this);
      this.send = (d) => {
        rec.sent += 1;
        if (rec.first === null) {
          try {
            rec.first = JSON.parse(d).t ?? "?";
          } catch {
            rec.first = "글자 아님";
          }
        }
        return send(d);
      };
      const close = this.close.bind(this);
      this.close = (...a) => ((rec.by = rec.by ?? "페이지가 닫음"), close(...a));
      this.addEventListener("message", () => (rec.got += 1));
      this.addEventListener("close", (e) => Object.assign(rec, { closed: Date.now(), code: e.code, reason: e.reason, clean: e.wasClean, by: rec.by ?? "서버나 망" }));
    }
  };
}

function trace() {
  const tr = (window.__sb = { r: null, players: [], others: [], me: null, team: null, ends: [], result: null, rounds: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), m.round && (tr.r = m.round);
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ round: m.round, phase: m.phase, t: performance.now() });
          else if (m.t === "roster") tr.players = m.players;
          else if (m.t === "snap") tr.others = m.others ?? [];
        } catch {}
      });
    }
  };
  const start = () => {
    const box = document.getElementById("round-end");
    const res = document.getElementById("result");
    const note = () => {
      if (box && !box.hidden) tr.ends.push({ round: document.getElementById("rb-round")?.textContent, winner: document.getElementById("round-end-winner")?.textContent, reason: document.getElementById("round-end-reason")?.textContent });
      if (res && !res.hidden) tr.result = { winner: document.getElementById("result-winner")?.textContent, score: document.getElementById("result-score")?.textContent };
    };
    if (box) new MutationObserver(note).observe(box, { attributes: true, attributeFilter: ["hidden"], subtree: true, childList: true, characterData: true });
    if (res) new MutationObserver(note).observe(res, { attributes: true, attributeFilter: ["hidden"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}
const CHROME = {}; // 크롬 손의 라운드마다: 싸움이 열린 때부터 자기 자리에 닿기까지(초), 걸림, 쏜 수
async function chromeHand(page, name, until, frames, stop) {
  const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  // 크롬 손은 80ms 남짓마다 한 번 고치므로 가짜보다 넓게 닿고 (0.5m) 일찍 Shift 로 걷는다 (2m). 처음 판은 0.25m 에 Shift 없이 달려 지나쳤다
  // 돌아오기를 되풀이해, 이 맥의 판에서 A 가 12라운드 가운데 6, B 가 3라운드만 자리에 닿았다 (2026-11-10)
  const st = { path: null, pathGoal: null, walkFrom: 2 };
  let shiftDown = false;
  const setShift = async (on) => {
    if (on === shiftDown) return;
    shiftDown = on;
    on ? await page.keyboard.down("ShiftLeft") : await page.keyboard.up("ShiftLeft");
  };
  const per = (CHROME[name] = {});
  const cur = (r) => (per[r.round] ??= { fightAt: null, arrived: null, stucks0: st.stucks ?? 0, shots: 0, dead: null });
  let wDown = false;
  let lastShot = 0;
  let picked = false;
  let tabbed = 0;
  const relock = async () => {
    await page.keyboard.press("Escape");
    await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
    mouse.x = VIEWPORT.width / 2;
    mouse.y = VIEWPORT.height / 2;
  };
  const look = async (dyaw, dpitch) => {
    let dx = Math.max(-220, Math.min(220, -dyaw / SENS));
    let dy = Math.max(-120, Math.min(120, -dpitch / SENS));
    if (mouse.x + dx < 30 || mouse.x + dx > VIEWPORT.width - 30 || mouse.y + dy < 120 || mouse.y + dy > VIEWPORT.height - 120) await relock();
    for (let k = 1; k <= 3; k++) await page.mouse.move(mouse.x + (dx * k) / 3, mouse.y + (dy * k) / 3);
    mouse.x += dx;
    mouse.y += dy;
  };
  const setW = async (on) => {
    if (on === wDown) return;
    wDown = on;
    on ? await page.keyboard.down("KeyW") : await page.keyboard.up("KeyW");
  };
  let n = 0;
  while (Date.now() < until && !stop.done) {
    const s = await page.evaluate(() => ({ cam: document.body.dataset.cam, tr: { r: window.__sb.r, players: window.__sb.players, others: window.__sb.others, me: window.__sb.me, team: window.__sb.team }, locked: !!document.pointerLockElement, spectating: !!document.body.dataset.spectate, ammo: document.getElementById("ammo")?.textContent, picking: !document.getElementById("pick")?.hidden }));
    if (++n % 50 === 0) frames.push(...(await page.evaluate(() => window.__takeFrames())));
    const r = s.tr.r;
    if (!s.cam || !r) {
      await wait(100);
      continue;
    }
    if (!s.locked && !s.picking) await relock();
    const [, x, y, z, yaw, pitch] = s.cam.split(":").map(Number);
    // 라운드가 바뀌면 길을 지운다 (시작 자리로 돌아갔다. 처음 판은 지난 라운드 끝에 점 하나만 남은 길을 목표가 같다고 그대로 써,
    // 시작 자리에서 목표로 곧게 달려 담에 막혔다. 2026-11-10 이 맥의 판, 크롬의 0.5초 자취)
    const key = `${r.round}:${r.phase === "prep" ? "p" : "f"}`;
    if (st.roundKey !== key) (st.roundKey = key), (st.path = null), (st.mark = null), (st.unstickUntil = 0);
    // 1라운드 준비: 무기 고르기를 열어 참매를 고른다 (사람처럼)
    if (r.phase === "prep" && !picked && r.round === 1) {
      picked = true;
      await page.keyboard.press("KeyB");
      await wait(400);
      const btn = await page.$('#pick button[data-weapon="rifle"]');
      if (btn) await btn.click();
      await wait(400);
      continue;
    }
    // 라운드 끝에 가끔 Tab
    if (r.phase === "end" && tabbed !== r.round && r.round % 3 === 0) {
      tabbed = r.round;
      await page.keyboard.down("Tab");
      await wait(900);
      await page.keyboard.up("Tab");
    }
    const players = s.tr.players;
    const others = s.tr.others.map((a) => ({ id: a[0], team: a[1] ? "tiger" : "wolf", x: a[2], y: a[3], z: a[4], dead: !!(a[8] & 1) }));
    const role = s.spectating ? null : roleOf({ id: s.tr.me, team: s.tr.team }, r, players);
    if (r.phase === "fight") {
      const c = cur(r);
      c.fightAt ??= Date.now();
      if (s.spectating && c.dead == null) c.dead = +((Date.now() - c.fightAt) / 1000).toFixed(1);
      c.stucks = (st.stucks ?? 0) - c.stucks0;
      c.trail ??= [];
      const tt = +((Date.now() - c.fightAt) / 1000).toFixed(1);
      if (!c.trail.length || tt - c.trail.at(-1)[0] >= 0.5) c.trail.push([tt, +Number(s.cam.split(":")[1]).toFixed(2), +Number(s.cam.split(":")[2]).toFixed(2), wDown ? 1 : 0, shiftDown ? 1 : 0, st.path?.length ?? -1]);
    }
    if (!role) {
      await setW(false);
      await wait(100);
      continue;
    }
    const pos = [x, y];
    const eye = [x, y, z];
    // 탄이 비면 R (사람처럼)
    if (s.ammo === "0" && Date.now() - (st.reloadAt ?? 0) > 2500) {
      st.reloadAt = Date.now();
      await page.keyboard.press("KeyR");
    }
    if (role.shoot) {
      const { target } = targetOf(s.tr.team, players, others, eye);
      // 자기 줄에 닿은 뒤에만 서서 쏜다 (골목과 어귀를 막지 않게, 가짜와 같다)
      if (target && near(pos, role.goal, 1.0)) {
        await setW(false);
        const a = aimAt(eye, target);
        const dyaw = ((a.yaw - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        const dp = a.pitch - pitch;
        if (Math.abs(dyaw) > 0.02 || Math.abs(dp) > 0.03) await look(dyaw, dp);
        else if (Date.now() - lastShot > 220) {
          lastShot = Date.now();
          cur(r).shots += 1;
          await page.mouse.down();
          await wait(30);
          await page.mouse.up();
        }
        await wait(30);
        continue;
      }
    }
    const step = steer(st, pos, role.goal, Date.now() / 1000, 0.5);
    await setShift(!!step?.walk);
    if (step?.back) {
      await setW(false);
      const side = step.side === "left" ? "KeyA" : "KeyD";
      await page.keyboard.down("KeyS");
      await page.keyboard.down(side);
      await page.keyboard.press("Space");
      await wait(450);
      await page.keyboard.up(side);
      await page.keyboard.up("KeyS");
      continue;
    }
    if (step) {
      const dyaw = ((step.yaw - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      if (Math.abs(dyaw) > 0.08) await look(dyaw, -pitch);
      await setW(Math.abs(dyaw) < 0.6);
    } else {
      await setShift(false);
      const c = cur(r);
      if (c.arrived == null && c.fightAt) c.arrived = +((Date.now() - c.fightAt) / 1000).toFixed(1);
      await setW(false);
      const dyaw = ((role.face - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      if (Math.abs(dyaw) > 0.1) await look(dyaw, -pitch);
    }
    await wait(30);
  }
  await setW(false);
  await setShift(false);
  frames.push(...(await page.evaluate(() => window.__takeFrames())));
}

// ------------------------------------------------------------ 판
let SITE = remote.SITE;
let WS_URL = null;
let localServer = null;
let statsLocal = null;
if (LOCAL) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-seoulbomb-"));
  await build(CLIENT, dist);
  statsLocal = join(out, "서버기록.jsonl");
  writeFileSync(statsLocal, "");
  const s = await startServer(ROOT, dist, statsLocal);
  localServer = s.server;
  SITE = s.base;
}
WS_URL = LOCAL ? `${SITE.replace(/^http/, "ws")}/ws` : remote.gameUrl();
const svc = async (p) => (LOCAL ? "로컬" : (await remote.ssh(`systemctl show -p ${p} --value ${SERVICE}`, { quiet: true })).out.trim());
const serverNow = async () => (LOCAL ? Date.now() : Number((await remote.ssh("date +%s%3N", { quiet: true })).out.trim()));
const readStats = async () => (LOCAL ? readFileSync(statsLocal, "utf8") : (await remote.ssh(`cat ${STATS_REMOTE}.1 ${STATS_REMOTE} 2>/dev/null`, { quiet: true })).out).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

const browser = await launchLive();
const errors = [];
const sockets = { opened: 0, closedEarly: 0 };
const record = { local: LOCAL, spots: SPOTS };
async function open(url, name) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(FRAME_PROBE);
  await ctx.addInitScript(sockTrace);
  await ctx.addInitScript(trace);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("websocket", (ws) => {
    sockets.opened += 1;
    ws.on("close", () => !page.__closing && (sockets.closedEarly += 1));
  });
  await page.goto(url, { timeout: 60_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  return page;
}
async function joinTeam(page, nick, team) {
  await page.click("#nick");
  await page.keyboard.type(nick, { delay: 120 });
  await page.click("#join-room");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  if ((await page.evaluate(() => document.body.dataset.team)) !== team) {
    await page.click(`#team-${team}`);
    await page.waitForFunction((t) => document.body.dataset.team === t, team, { timeout: 5000 });
  }
}

let bots = [];
// 가짜 플레이어 하나를 워커로 (harness/bombbot.mjs)
function makeBot(i, team, where) {
  const b = { i, team, id: null, room: null, retries: 0 };
  b.worker = new Worker(new URL("./bombbot.mjs", import.meta.url), { workerData: { i, team, where, url: WS_URL, name: `봇${i}` } });
  b.worker.on("message", (m) => {
    if (m.t === "welcome") (b.id = m.id), (b.room = m.room);
    if (m.t === "status" && !m.open) b.retries += 1;
    if (m.t === "done") b.done?.(m);
  });
  b.worker.on("error", (e) => errors.push(`봇${i}: ${e.message}`));
  return b;
}
function stopBot(b) {
  b.stopped = true;
  return new Promise((res) => {
    b.done = res;
    b.worker.postMessage({ t: "stop" });
    setTimeout(() => res(null), 3000);
  });
}
const stop = { done: false };
const pages = [];
try {
  const restarts0 = await svc("NRestarts");
  const pid0 = await svc("MainPID");
  const from = await serverNow();
  // 가짜 0 이 폭탄전 방을 연다
  const b0 = makeBot(0, "wolf", { create: true, mode: "bomb" });
  bots.push(b0);
  for (let k = 0; k < 200 && !b0.room; k++) await wait(50);
  if (!b0.room) throw new Error("방을 열지 못했다");
  const room = b0.room;
  record.room = room;
  log(`방을 열었다`);
  for (let i = 1; i < 8; i++) bots.push(makeBot(i, i < 4 ? "wolf" : "tiger", { room }));
  for (let k = 0; k < 200 && bots.some((b) => !b.id); k++) await wait(50);
  // 크롬 두 창 (첫 화면에서 링크로)
  const link = `${SITE}/r/${room}`;
  const A = await open(link, "A");
  record.gpu = await liveGpu(A);
  await joinTeam(A, "가람", "wolf");
  const B = await open(link, "B");
  await joinTeam(B, "벼리", "tiger");
  pages.push(A, B);
  for (const p of [A, B]) {
    await p.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await p.waitForFunction(() => !!document.pointerLockElement);
    await p.evaluate(() => window.__takeFrames());
  }
  log(`10명: 크롬 2, 가짜 ${bots.filter((b) => b.id).length}`);
  const until = Date.now() + 25 * 60_000;
  const frames = { A: [], B: [] };
  const shots = [];
  const shooter = setInterval(async () => {
    const r = await A.evaluate(() => window.__sb.r).catch(() => null);
    if (!r) return;
    if (r.phase === "fight") record.firstFight ??= Date.now(); // 첫 싸움을 본 때 (첫 화면 연결 줄)
    const key = `${r.round}_${r.phase}`;
    if (shots.includes(key) || !["fight", "end", "over"].includes(r.phase)) return;
    shots.push(key);
    await wait(r.phase === "fight" ? 9000 : 600);
    for (const [p, nm] of [[A, "A"], [B, "B"]]) await p.screenshot({ path: join(out, "사진", `${nm}_${String(r.round).padStart(2, "0")}_${r.phase}.jpg`), type: "jpeg", quality: 70 }).catch(() => {});
    log(`${r.round}라운드 ${r.phase}`);
  }, 500);
  // 판 끝 → 새 판의 1라운드 준비까지
  const overSeen = (async () => {
    await A.waitForFunction(() => window.__sb.r?.phase === "over", null, { timeout: 25 * 60_000 });
    record.overAt = Date.now();
    await A.waitForFunction(() => window.__sb.r?.phase === "prep" && window.__sb.r.round === 1, null, { timeout: (DOC.overSeconds + 10) * 1000 });
    stop.done = true;
  })().catch((e) => ((stop.done = true), (record.overError = e.message)));
  await Promise.all([chromeHand(A, "A", until, frames.A, stop), chromeHand(B, "B", until, frames.B, stop), overSeen]);
  clearInterval(shooter);
  const to = await serverNow();
  record.playedMin = (to - from) / 60000;
  const trA = await A.evaluate(() => window.__sb);
  const trB = await B.evaluate(() => window.__sb);
  // 가짜를 멈추고 끝의 기록을 받는다 (멈출 때 나가기를 보낸다). 그 전에 붙어 있던 수를 센다
  const dones = await Promise.all(bots.map((b) => stopBot(b)));
  const alive = dones.filter((d) => d?.open).length + pages.filter((p) => !p.isClosed()).length;
  const restarts1 = await svc("NRestarts");
  const pid1 = await svc("MainPID");
  // 닫는다: 크롬은 사람처럼, 가짜는 bye
  record.sockets = [];
  for (const [i, p] of pages.entries()) for (const r of await p.evaluate(() => window.__socks ?? []).catch(() => [])) record.sockets.push({ page: "AB"[i] ?? i, ...r });
  for (const r of record.sockets)
    log(`연결 ${r.page}: 연 때 ${new Date(r.opened).toISOString()}, ${r.url}, 처음 보낸 것 ${r.first}, 보냄 ${r.sent} 받음 ${r.got}, 닫힘 ${r.closed ? new Date(r.closed).toISOString() : "열림"} 코드 ${r.code} 까닭 ${JSON.stringify(r.reason)} 깨끗이 ${r.clean} (${r.by ?? "-"})`);
  for (const p of pages) (p.__closing = true), await p.close({ runBeforeUnload: true });
  await wait(4000);
  const all = await readStats();
  const lines = all.filter((l) => l.t === "tick" && l.at >= from && l.at <= to);
  const rounds = all.filter((l) => l.t === "round" && l.room === room);
  const after = all.filter((l) => l.t === "tick" && l.at > to + 2500).at(-1);
  const gaps = lines.slice(1).filter((l, i) => l.at - lines[i].at > 1500).length;
  const s = summarize(lines);
  record.server = { lines: lines.length, gaps, restarts: [restarts0, restarts1], pid: pid0 === pid1, lost: s.lost, rtt: { mean: s.mean, max: s.max, pongs: s.pongs }, rounds };
  record.botRetries = bots.map((b) => b.retries);
  record.pump = { worstMs: Math.max(...dones.map((d) => d?.worstMs ?? 0)), skippedTicks: dones.reduce((a, d) => a + (d?.skipped ?? 0), 0) };
  const ROUND_LOG = dones[0]?.roundLog ?? [];

  // 1) 판 끝까지, 승리 조건 다섯, 라운드 끝 글자
  const over = rounds.find((l) => l.score?.wolf >= DOC.winRounds || l.score?.tiger >= DOC.winRounds);
  row("판 하나를 끝까지 (서버 기록의 라운드, 판 끝, 새 판의 준비)", `${rounds.length}라운드, 판 끝 ${over ? `${TEAM_NAME[over.winner]} ${over.score.wolf}:${over.score.tiger}` : "없음"}, 새 판 ${stop.done && !record.overError ? "봄" : "못 봄"}, ${record.playedMin.toFixed(1)}분`, "판 끝과 새 판", !!over && !record.overError);
  row("서버가 멈추지 않는다", `다시 켜짐 ${LOCAL ? "-" : Number(restarts1) - Number(restarts0)}번, 같은 프로세스 ${pid0 === pid1 ? "예" : "아니오"}, 1초 기록 ${lines.length}줄 (빠진 곳 ${gaps})`, "0번, 예, 빠진 곳 0", restarts0 === restarts1 && pid0 === pid1 && gaps === 0 && lines.length >= record.playedMin * 60 - 5);
  // 크롬의 연결은 게임 연결 (hello 를 보낸 것) 만 센다. 첫 화면의 방 목록 연결 (기획서 5-7 둘째 지시, rooms 하나를 주고받고 방에 들어갈 때
  // 페이지가 닫는다) 은 끊김이 아니다 (2026-11-19 5-8 에서 바꿈: 목록 연결이 생긴 뒤 처음 서울로 돈 판에서 이 줄이 '2번' 으로 떨어졌다.
  // 연결마다 남긴 기록으로 둘이 창마다 하나씩의 목록 연결 (0.35초, 코드 1005, 페이지가 닫음) 이었음을 본 뒤 바꿨다. botsolo, lanplay 와 같은 셈).
  // 대신 싸움 중에 열려 있던 첫 화면 연결을 따로 센다 (아래 줄, 금 0)
  const socks = record.sockets ?? [];
  const game = socks.filter((r) => r.first === "hello");
  const gameEarly = game.filter((r) => r.closed !== null).length;
  const front = socks.filter((r) => r.first !== "hello");
  const fightFrom = record.firstFight ?? Infinity;
  const fightTo = record.overAt ?? Date.now();
  const frontInFight = front.filter((r) => r.opened <= fightTo && (r.closed ?? Infinity) >= fightFrom);
  row("끊김: 서버 기록, 크롬이 게임 연결을 다시 연 수 (hello 를 보낸 연결), 가짜 플레이어가 다시 붙은 수", `${s.lost}번, ${game.length - 2}번 (판 중에 닫힌 게임 연결 ${gameEarly}), ${bots.reduce((a, b) => a + b.retries, 0)}번`, "0, 0, 0", s.lost === 0 && game.length === 2 && gameEarly === 0 && bots.every((b) => b.retries === 0));
  row("(더함) 크롬의 첫 화면 연결 (방 목록 등 hello 를 보내지 않은 연결) 가운데 싸움 중 (첫 싸움에서 판 끝까지) 에 열려 있던 것", `${frontInFight.length} (첫 화면 연결 ${front.length}: ${front.map((r) => `${r.page} ${r.first} ${r.closed ? ((r.closed - r.opened) / 1000).toFixed(2) + "초, 코드 " + r.code : "열림"}`).join(", ")})`, "0", Number.isFinite(fightFrom) && frontInFight.length === 0);
  row("끝까지 붙어 있는 사람", `${alive}명`, `${GOLD.people}명`, alive === GOLD.people);
  const kinds = {};
  for (const l of rounds) kinds[l.reason] = (kinds[l.reason] ?? 0) + 1;
  const five = ["exploded", "defendersDown", "defused", "timeUp", "attackersDown"];
  // 금 '한 번 넘게' 는 두 번 이상이다 (2026-11-10 4-10 에서 고침: 처음에는 '>= 1' 로 재어, 해체 1 과 시간 종료 1 인 판이 통과로 적혔다)
  row("승리 조건 다섯이 판 안에서 저마다 한 번 넘게 (두 번 이상)", five.map((k) => `${k} ${kinds[k] ?? 0}`).join(", "), `모두 ${GOLD.eachReason} 이상`, five.every((k) => (kinds[k] ?? 0) >= GOLD.eachReason));
  const scriptOk = rounds.filter((l) => scriptOf(l.round)[0] === l.winner && scriptOf(l.round)[1] === l.reason).length;
  row("재는 법: 서버 기록의 라운드가 대본과 같다", `${scriptOk} / ${rounds.length}`, "모두", scriptOk === rounds.length && rounds.length > 0);
  const attackOf = (round) => (round <= DOC.halfRounds ? "wolf" : "tiger");
  const endCheck = (tr) => {
    let bad = [];
    for (const l of rounds) {
      const want = `${TEAM_NAME[l.winner]} 이김`;
      if (l === over) {
        if (tr.result?.winner !== want) bad.push(`${l.round} 결과 '${tr.result?.winner}'`);
        continue;
      }
      const seen = tr.ends.filter((e) => e.round === `${l.round}라운드` && e.winner).at(-1);
      if (!seen || seen.winner !== want || seen.reason !== REASON_TEXT(l.reason, attackOf(l.round))) bad.push(`${l.round} '${seen?.winner ?? "없음"} / ${seen?.reason ?? ""}'`);
    }
    return bad;
  };
  const eA = endCheck(trA);
  const eB = endCheck(trB);
  row("서버의 라운드 기록과 두 크롬 화면의 라운드 끝 글자가 다른 라운드 (판 끝은 결과 화면)", `A ${eA.length}, B ${eB.length}${[...eA, ...eB].length ? ` (${[...eA, ...eB].slice(0, 3).join(", ")})` : ""}`, "0, 0", eA.length === 0 && eB.length === 0 && rounds.length > 0);
  for (const [name, f] of Object.entries(frames)) {
    const st = frameStats(f);
    record[`frames${name}`] = st;
    row(`크롬 ${name} 프레임 (판 동안, 0단계 금)`, `평균 ${st.fps.toFixed(1)}fps, 느린 1% ${st.low1.toFixed(1)}fps, 가장 긴 장 ${st.worstMs.toFixed(1)}ms`, `느린 1% ${GOLD.low1}fps 이상`, st.low1 >= GOLD.low1 && st.frames > record.playedMin * 60 * 40);
  }
  // 2) 서버 틱, 게임 안 왕복
  const ticked = lines.filter((l) => l.n);
  const over33 = ticked.filter((l) => l.max > GOLD.tickMs).length;
  row(`서버 틱: 틱 사이가 ${GOLD.tickMs}ms 를 넘은 1초`, ticked.length ? `${over33} / ${ticked.length}초 (평균 ${(ticked.reduce((a, l) => a + l.sum, 0) / ticked.reduce((a, l) => a + l.n, 0)).toFixed(2)}ms, 가장 늦은 ${Math.max(...ticked.map((l) => l.max)).toFixed(1)}ms)` : "없음", `${GOLD.tickOver}`, ticked.length > 0 && over33 === GOLD.tickOver);
  row(`게임 안 왕복 평균 (크롬 2와 가짜 8, 이 맥에서 ${LOCAL ? "이 맥" : "서울"})`, s.pongs ? `${s.mean.toFixed(1)}ms (가장 큰 ${s.max.toFixed(1)}ms, pong ${s.pongs})` : "없음", `${GOLD.rttMean}ms 이하`, s.pongs > 0 && s.mean <= GOLD.rttMean);
  // 3) 진짜 망에서 지연 아래 설치와 해체
  // 라운드마다 처음 실린 설치 시작과 해체 시작 (round 소식의 bomb.planting, bomb.defusing), 설치된 틱, 그 사람이 E 를 처음 누른 입력이 쓰인 틱
  const pl = [];
  for (const l of rounds.filter((x) => x.reason === "exploded" || x.reason === "defused")) {
    const msgs = ROUND_LOG.filter((m) => m.round === l.round && m.phase === "fight");
    for (const kind of ["plant", "defuse"]) {
      if (kind === "defuse" && l.reason !== "defused") continue;
      const key = kind === "plant" ? "planting" : "defusing";
      const first = msgs.find((m) => m.bomb?.[key])?.bomb[key];
      if (!first) {
        pl.push({ kind, round: l.round, since: null, pressRt: null });
        continue;
      }
      const k = bots.findIndex((b) => b.id === first.id);
      const who = k >= 0 ? { i: k, uses: dones[k]?.uses ?? [] } : null;
      const press = (who?.uses ?? []).map(([, t]) => t).filter((t) => t != null && t <= first.since).sort((x, y) => y - x)[0] ?? null;
      const planted = msgs.find((m) => m.planted != null)?.planted ?? null;
      pl.push({ kind, round: l.round, who: who?.i, id: first.id, since: first.since, pressRt: press, planted, end: kind === "defuse" ? l.rt : null, presses: (who?.uses ?? []).slice(-6) });
    }
  }
  record.bombLog = pl;
  const okPlant = pl.filter((x) => x.kind === "plant" && x.since === x.pressRt && x.planted === x.since + GOLD.plantTicks).length;
  const okDefuse = pl.filter((x) => x.kind === "defuse" && x.since === x.pressRt && x.end === x.since + GOLD.defuseTicks).length;
  const nPlant = pl.filter((x) => x.kind === "plant").length;
  const nDefuse = pl.filter((x) => x.kind === "defuse").length;
  row("진짜 망에서 설치: 시작 틱 = E 를 누른 입력이 쓰인 틱, 설치 = 시작 + 180 (± 0틱)", nPlant ? `${okPlant} / ${nPlant} (${pl.filter((x) => x.kind === "plant").map((x) => `누름 ${x.pressRt} 시작 ${x.since} 설치 ${x.planted}`).join(", ")})` : "못 잼", "모두", nPlant >= 3 && okPlant === nPlant);
  row("진짜 망에서 해체: 시작 틱 = 누른 입력이 쓰인 틱, 해체로 갈린 틱 = 시작 + 420 (± 0틱)", nDefuse ? `${okDefuse} / ${nDefuse} (${pl.filter((x) => x.kind === "defuse").map((x) => `누름 ${x.pressRt} 시작 ${x.since} 갈림 ${x.end}`).join(", ")})` : "못 잼", "모두", nDefuse >= 1 && okDefuse === nDefuse);
  row("끝나고 닫음: 크롬 창과 가짜 플레이어", `크롬 ${pages.filter((p) => p.isClosed()).length} / 2 닫음, 가짜 ${dones.filter(Boolean).length} / 8 나감, 그 뒤 서버의 자리 ${after?.seats ?? "?"}`, "2 / 2, 8 / 8", pages.every((p) => p.isClosed()) && dones.every(Boolean));
  // 그림: 라운드마다 두 창
  const pics = shots.flatMap((k) => ["A", "B"].map((nm) => [join(out, "사진", `${nm}_${k.split("_")[0].padStart(2, "0")}_${k.split("_")[1]}.jpg`), `${nm} ${k.split("_")[0]}라운드 ${k.split("_")[1]}`]));
  await sheet(browser, pics.map((p) => p[0]), pics.map((p) => p[1]), join(out, "판장면.png"), 4, 420).catch(() => {});
  record.trA = { ends: trA.ends, result: trA.result };
  record.chrome = CHROME;
  for (const nm of ["A", "B"]) {
    const rs = Object.values(CHROME[nm] ?? {});
    const arr = rs.filter((c) => c.arrived != null).map((c) => c.arrived);
    row(`참고: 크롬 ${nm} 의 손 (라운드마다 자기 자리에 닿은 수, 닿기까지, 걸림, 쏜 발)`, `${arr.length} / ${rs.length}라운드, 가운데 ${arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)] ?? "-"}초, 걸림 ${rs.reduce((a, c) => a + (c.stucks ?? 0), 0)}, 쏜 발 ${rs.reduce((a, c) => a + c.shots, 0)}`, "참고", true);
  }
  record.trB = { ends: trB.ends, result: trB.result };
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  stop.done = true;
  for (const b of bots) if (!b.stopped) await stopBot(b).catch(() => {});
  for (const p of pages) if (!p.isClosed()) await p.close({ runBeforeUnload: true }).catch(() => {});
  await browser.close();
  if (localServer?.exitCode == null) localServer?.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify({ ...record, rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/ (판장면.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
