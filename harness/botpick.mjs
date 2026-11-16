// 봇 고르기 검사 (기획서 5-7 셋째 지시, docs/봇.md 3.11). 금은 '봇 고르기 목표' 표.
//  - 가상 시계 로비: 봇과 함께 연 폭탄전 방에서 방장이 팀마다 채울 수를 바꾸는 소식 100번 (준비, 싸움, 라운드 끝에 고루). 사람 + 봇 10 넘은 틱,
//    싸움 중 봇이 들고 남, 준비에 보낸 것이 그 자리에서, 싸움에 보낸 것이 다음 준비에 반영되는가
//  - 배포 빌드 실제 크롬 (이 맥의 서버, 배포처럼 시험 자리 길 없이):
//    (1) 첫 화면 고르기 칸의 기본값  (2) 쉬움, 보통, 어려움으로 연 방 셋 (팀마다 3) 의 명단  (3) 보통 방에서 준비 동안 방장이 청랑 2, 적호 4 로
//    바꾸기 (누를 때마다 1초 안에 명단), 싸움 중에 한 번 (다음 준비에)  (4) 그 방을 판 끝까지 (사람은 서 있다)  (5) 사람끼리만 고른 방을 두 창으로
//    세 라운드 (라운드마다 한 사람이 제 발 앞에 세열을 던져 빨리 갈린다), 방장이 봇 더하기 소식 열 번  (6) 다른 창의 첫 화면 목록
//  장면마다 사진 (고르기 칸, 방 안의 봇 칸, 목록, 판 끝).
//
//   cd harness && npm run botpick
//   cd harness && npm run botpick -- --root <작업 사본> --label 고치기전

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, launchLive, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", SRC === resolve(ROOT) ? "지금" : relative(ROOT, SRC) || "사본");
const EVENTS = Number(opt("--events", 100));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const gm = md.match(/<!-- 봇 고르기 목표 시작 -->([\s\S]*?)<!-- 봇 고르기 목표 끝 -->/);
if (!gm) throw new Error("docs/봇.md 에 '봇 고르기 목표' 표가 없다");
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
  const gt = g.min !== null && g.max !== null ? (g.min === g.max ? `${g.min}` : `${g.min} ~ ${g.max}`) : g.min !== null ? `${g.min} 이상` : `${g.max} 이하`;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${typeof value === "number" ? +value.toFixed(3) : value}${note ? ` (${note})` : ""}`, gt]);
}
const OUT = join(makeOutDir("botpick"), LABEL);
mkdirSync(join(OUT, "장면"), { recursive: true });
const record = { label: LABEL, root: SRC };
const P = await import(pathToFileURL(join(SRC, "shared", "net", "protocol.js")).href);
const RULES = await import(pathToFileURL(join(SRC, "shared", "rules.js")).href);
const LV_NAME = { easy: "쉬움", normal: "보통", hard: "어려움" };

// ------------------------------------------------------------ 가상 시계 로비: 방장의 바꾸기 100번
{
  const R = await import(pathToFileURL(join(SRC, "server", "src", "lobby.js")).href);
  const plan = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
  const lobby = R.createLobby({ plan, map: "byeotgol", seed: 7300 });
  const got = [];
  const conn = R.connect(lobby, (m) => got.push(m));
  R.receive(lobby, conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "가람", create: true, mode: "bomb", bots: { fill: 3, level: "hard" } }));
  const room = conn.room;
  const V = { over: 0, fightMoves: 0, prepSent: 0, prepOk: 0, nextSent: 0, nextOk: 0, refused: 0, levelBad: 0, list: [] };
  if (!room) V.note = "방이 열리지 않았다";
  else {
    room.botLog = [];
    let seq = 0;
    let rnd = 4321;
    const rand = () => ((rnd = (Math.imul(rnd ^ (rnd >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
    const count = (team) => [...room.seats.values()].filter((s) => s.team === team).length;
    const step = () => {
      if (conn.seat) R.receive(lobby, conn, JSON.stringify({ t: "input", seq: seq++, input: {} }));
      R.stepLobby(lobby);
      if (room.seats.size > 10) V.over++;
      for (const s of room.seats.values()) if (s.bot && s.bot.level !== "hard") V.levelBad++;
    };
    let pending = null;
    let lastPrep = null;
    for (let k = 0; k < EVENTS; k++) {
      const gap = 30 + Math.floor(rand() * 900);
      for (let i = 0; i < gap; i++) {
        step();
        const m = room.match;
        const key = m.phase === "prep" ? `${m.round}:${m.since}` : null;
        if (key && key !== lastPrep) {
          lastPrep = key;
          if (pending) {
            V.nextSent++;
            if (count(pending.team) === pending.fill) V.nextOk++;
            else V.list.push({ kind: "다음 준비에 안 바뀜", ...pending, now: count(pending.team) });
            pending = null;
          }
        }
      }
      const team = rand() < 0.5 ? "wolf" : "tiger";
      const humansIn = [...room.seats.values()].filter((s) => s.team === team && !s.bot).length;
      const fill = Math.max(humansIn, 1 + Math.floor(rand() * 5));
      const phase = room.match.phase;
      got.length = 0;
      R.receive(lobby, conn, JSON.stringify({ t: "bots", team, fill }));
      if (got.some((m) => m.t === "error")) V.refused++;
      if (phase === "prep") {
        V.prepSent++;
        for (let i = 0; i < 60 && count(team) !== fill; i++) step();
        if (count(team) === fill) V.prepOk++;
        else V.list.push({ kind: "준비에 안 바뀜", team, fill, now: count(team) });
      } else pending = { team, fill, phase };
    }
    V.fightMoves = room.botLog.filter((x) => x.phase === "fight").length;
    V.botLog = room.botLog.length;
  }
  record.virtual = V;
  log(`가상 시계: 바꾸기 ${EVENTS}번 (준비 ${V.prepSent}, 그 밖 ${V.nextSent}), 준비에 바뀜 ${V.prepOk}, 다음 준비에 바뀜 ${V.nextOk}, 거절 ${V.refused}, 10 넘은 틱 ${V.over}, 싸움 중 봇 들고 남 ${V.fightMoves} / ${V.botLog ?? 0}, 난이도 다른 봇 틱 ${V.levelBad}${V.note ? ` (${V.note})` : ""}`);
}

// ------------------------------------------------------------ 배포 빌드와 이 맥의 서버
const DIST = mkdtempSync(join(tmpdir(), "hodlstrike-botpick-"));
onShutdown(() => rmSync(DIST, { recursive: true, force: true }));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), DIST, {}, { deploy: true });
const server = spawn(process.execPath, [join(SRC, "server", "src", "main.js"), "--static", DIST, "--stats", join(OUT, "서버기록.jsonl")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 20초 안에 듣기 시작하지 않았다")), 20_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
});
const BASE = `http://127.0.0.1:${port}`;
const browser = await launchLive();
const errors = [];

// 페이지 안: 받은 명단과 라운드, 게임 연결 (hello 를 보낸 연결)
function trace() {
  const tr = (window.__bp = { me: null, team: null, room: null, rosters: [], rounds: [], r: null, errors: [], ws: null });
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
          const at = performance.now();
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), (tr.room = m.room);
          else if (m.t === "roster") tr.rosters.push({ at, rt: tr.r?.since ?? null, phase: tr.r?.phase ?? null, players: m.players, room: m.room ?? null });
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ at, phase: m.phase, round: m.round, result: m.result ?? null });
          else if (m.t === "error") tr.errors.push({ at, code: m.code });
        } catch {}
      });
    }
  };
}
async function openPage(name, query = "") {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(trace);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  await page.goto(`${BASE}/${query}`, { timeout: 60_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  return { ctx, page };
}
const shot = async (page, name) => {
  const f = join(OUT, "장면", `${name}.png`);
  await page.screenshot({ path: f }).catch(() => {});
  return f;
};
const shots = [];
const lastRoster = (page) => page.evaluate(() => window.__bp.rosters.at(-1) ?? null);
const teamCount = (ro, team) => (ro?.players ?? []).filter((p) => p.team === team).length;
const botsOf = (ro) => (ro?.players ?? []).filter((p) => p.bot);
// 고르기 칸을 고르고 방을 연다 (폭탄전 방 만들기)
async function makeRoom(page, name, pick) {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 30 });
  if (pick) {
    const on = await page.$("#bot-on");
    if (!on) throw new Error("첫 화면에 봇 고르기 칸이 없다");
    if ((await on.isChecked()) !== pick.on) await on.click();
    if (pick.on) {
      await page.selectOption("#bot-fill", String(pick.fill));
      await page.selectOption("#bot-level", pick.level);
    }
  }
  await page.click("#make-bomb");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  await page.waitForFunction(() => window.__bp.rosters.length > 0, null, { timeout: 10_000 }).catch(() => {});
  return page.evaluate(() => window.__bp.room);
}

const L = { defaults: null, levelBad: 0, fillBad: 0, levelRooms: [], prep: { sent: 0, ok: 0, list: [] }, next: { sent: 0, ok: 0 }, fightMoves: 0, end: 0, none: { ticks: 0, bot: 0, refused: 0, sent: 0, rounds: 0 }, list: { bad: 0, rows: [] }, notes: [] };
record.live = L;
const rooms = [];
try {
  // (1) 첫 화면 고르기 칸의 기본값
  {
    const { ctx, page } = await openPage("기본");
    L.defaults = await page.evaluate(() => {
      const on = document.getElementById("bot-on");
      const fill = document.getElementById("bot-fill");
      const lv = document.getElementById("bot-level");
      return on && fill && lv ? { on: on.checked, fill: fill.value, level: lv.value } : null;
    });
    shots.push({ file: await shot(page, "1_첫화면_고르기"), label: "첫 화면의 봇 고르기 칸 (기본)" });
    await ctx.close();
    log(`첫 화면 기본: ${JSON.stringify(L.defaults)}`);
  }
  // (2) 쉬움, 보통, 어려움 방 (팀마다 3)
  const levelPages = {};
  // 보통 방을 먼저 열고 그 첫 준비 (8초) 안에서 방장의 바꾸기 열 번 (방을 연 때가 준비다)
  for (const level of ["normal", "easy", "hard"]) {
    const w = await openPage(`난이도 ${level}`);
    const name = await makeRoom(w.page, "가람", { on: true, fill: 3, level });
    const ro = await lastRoster(w.page);
    const bots = botsOf(ro);
    const bad = bots.filter((b) => b.level !== level).length;
    const fillBad = ["wolf", "tiger"].filter((t) => teamCount(ro, t) !== 3).length;
    L.levelBad += bots.length ? bad : 1;
    L.fillBad += fillBad;
    L.levelRooms.push({ level, name, bots: bots.length, bad, teams: { wolf: teamCount(ro, "wolf"), tiger: teamCount(ro, "tiger") } });
    rooms.push({ name, botsOn: true, level });
    levelPages[level] = w;
    log(`${LV_NAME[level]} 방 ${name}: 봇 ${bots.length} (난이도 다른 ${bad}), 청랑 ${teamCount(ro, "wolf")}, 적호 ${teamCount(ro, "tiger")}`);
    if (level === "normal") {
      const page = w.page;
    const panel = await page.$("#bot-panel");
    if (!panel || !(await panel.isVisible())) L.notes.push("방 안에 봇 칸이 없다");
    shots.push({ file: await shot(page, "4_방안_봇칸"), label: "방 안의 봇 칸 (방장, 준비)" });
    const plan = [["wolf", "minus"], ["tiger", "plus"]];
    const clickAndSee = async (team, dir) => {
      const before = teamCount(await lastRoster(page), team);
      const want = Math.max(1, Math.min(5, before + (dir === "plus" ? 1 : -1)));
      const phase = await page.evaluate(() => window.__bp.r?.phase);
      await page.click(`#bot-${team}-${dir}`, { timeout: 2000 }).catch(() => L.notes.push(`#bot-${team}-${dir} 를 누르지 못했다`));
      const t0 = Date.now();
      let ok = false;
      while (Date.now() - t0 < 1000) {
        if (teamCount(await lastRoster(page), team) === want) {
          ok = true;
          break;
        }
        await wait(50);
      }
      return { phase, ok, want };
    };
    // 청랑 3 → 2 (한 번), 적호 3 → 4 (한 번), 그다음 오르내리기 여덟 번 (청랑 2 ↔ 1, 적호 4 ↔ 5) 으로 열 번, 끝은 청랑 2 적호 4
    const seq = [["wolf", "minus"], ["tiger", "plus"], ["wolf", "minus"], ["wolf", "plus"], ["tiger", "plus"], ["tiger", "minus"], ["wolf", "minus"], ["wolf", "plus"], ["tiger", "plus"], ["tiger", "minus"]];
    for (const [team, dir] of seq) {
      const r = await clickAndSee(team, dir);
      if (r.phase !== "prep") {
        L.prep.list.push({ team, dir, phase: r.phase, note: "준비가 지나 누름" });
        continue;
      }
      L.prep.sent++;
      if (r.ok) L.prep.ok++;
      else L.prep.list.push({ team, dir, want: r.want });
    }
    void plan;
    log(`준비 동안 바꾸기: ${L.prep.ok} / ${L.prep.sent}${L.prep.list.length ? ` ${JSON.stringify(L.prep.list)}` : ""}`);
    }
  }
  // (6) 목록 (사람끼리 방까지 연 뒤 아래에서 다시 본다)
  // (5) 사람끼리만 고른 방: 두 창
  const A = await openPage("사람끼리 A");
  const nameH = await makeRoom(A.page, "벼리", { on: false });
  rooms.push({ name: nameH, botsOn: false, level: null });
  const link = await A.page.inputValue("#room-link");
  const B = await openPage("사람끼리 B", link.replace(/^https?:\/\/[^/]+\//, ""));
  await B.page.click("#nick");
  await B.page.keyboard.type("나래", { delay: 30 });
  await B.page.click("#join-room");
  await B.page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 }).catch(() => L.notes.push("사람끼리 방에 B 가 들어가지 않았다"));
  // 목록: 다른 창의 첫 화면
  {
    const C = await openPage("목록");
    await C.page.waitForFunction((n) => (document.body.dataset.roomList ?? "").split(",").filter(Boolean).length >= n, rooms.length, { timeout: 8000 }).catch(() => {});
    await wait(1200);
    const list = await C.page.evaluate(() => [...document.querySelectorAll(".room-row")].map((e) => ({ room: e.dataset.room, text: e.textContent })));
    for (const r of rooms) {
      const row = list.find((x) => x.room === r.name);
      const want = r.botsOn ? `봇 ${LV_NAME[r.level]}` : "봇 없음";
      const ok = !!row && row.text.includes(want);
      if (!ok) L.list.bad++;
      L.list.rows.push({ room: r.name, want, text: row?.text ?? null, ok });
    }
    shots.push({ file: await shot(C.page, "2_목록"), label: "첫 화면 목록 (봇 칸)" });
    await C.ctx.close();
    log(`목록: ${L.list.rows.map((x) => `${x.room} '${x.text}' ${x.ok ? "맞음" : `다름 (${x.want})`}`).join(", ")}`);
  }
  // 사람끼리 방: 세 라운드, 방장 (A) 이 봇 더하기 소식 열 번
  {
    const pages = [A.page, B.page];
    for (const p of pages) {
      await p.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
      await p.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
    }
    const sent = await A.page.evaluate(async (P18) => {
      const ws = window.__bp.ws;
      if (!ws) return 0;
      for (let k = 0; k < 10; k++) {
        ws.send(JSON.stringify({ t: "bots", team: k % 2 ? "tiger" : "wolf", fill: 5 }));
        await new Promise((r) => setTimeout(r, 120));
      }
      return 10;
    }, P.PROTOCOL);
    L.none.sent = sent;
    const tEnd = Date.now() + 240_000;
    let lastRound = null;
    while (Date.now() < tEnd && L.none.rounds < 3) {
      const st = await A.page.evaluate(() => ({ r: window.__bp.r, ro: window.__bp.rosters.at(-1) ?? null, errors: window.__bp.errors.length }));
      L.none.ticks++;
      if (botsOf(st.ro).length) L.none.bot++;
      if (st.r?.result && st.r.round !== lastRound) (lastRound = st.r.round), L.none.rounds++;
      // 라운드를 빨리 가른다: 싸움이 열리면 공격 쪽 사람이 제 발 앞에 세열을 던진다 (4 를 누르고 아래를 보고 왼쪽 버튼)
      if (st.r?.phase === "fight" && !st.r.result) {
        for (const p of pages) {
          const mine = await p.evaluate(() => ({ team: window.__bp.team, attack: window.__bp.r?.attack, hp: Number(document.getElementById("hp")?.textContent ?? "0") }));
          if (mine.team !== mine.attack || mine.hp <= 0) continue;
          await p.keyboard.press("Digit4");
          await wait(700);
          for (let k = 0; k < 3; k++) await p.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2 + 200 * (k + 1));
          await p.mouse.down();
          await wait(60);
          await p.mouse.up();
          await wait(2500);
        }
      }
      await wait(500);
    }
    L.none.refused = await A.page.evaluate(() => window.__bp.errors.length);
    // 모든 명단 소식 가운데 봇이 든 것
    const all = await A.page.evaluate(() => window.__bp.rosters.map((r) => r.players.filter((p) => p.bot).length));
    L.none.bot += all.filter((n) => n > 0).length;
    L.none.rosters = all.length;
    shots.push({ file: await shot(A.page, "3_사람끼리"), label: `사람끼리 방 (${L.none.rounds}라운드)` });
    log(`사람끼리 방 ${nameH}: ${L.none.rounds}라운드, 표본 ${L.none.ticks} + 명단 ${all.length} 가운데 봇이 있던 것 ${L.none.bot}, 더하기 ${sent}번 가운데 거절 소식 ${L.none.refused}`);
    await A.ctx.close();
    await B.ctx.close();
  }
  for (const lv of ["easy", "hard"]) await levelPages[lv].ctx.close();
  // (3 뒤쪽) 보통 방: 싸움 중에 한 번 누르기, 그리고 판 끝까지
  {
    const { page } = levelPages.normal;
    // 싸움 중에 한 번 (적호 + 1): 그 싸움 동안 명단이 바뀌지 않고 다음 준비에 바뀌는가
    await page.waitForFunction(() => window.__bp.r?.phase === "fight", null, { timeout: 30_000 }).catch(() => {});
    const beforeFight = teamCount(await lastRoster(page), "tiger");
    const fightRound = await page.evaluate(() => window.__bp.r?.round);
    await page.click("#bot-tiger-plus", { timeout: 2000 }).catch(() => L.notes.push("싸움 중에 봇 칸을 누르지 못했다"));
    L.next.sent = 1;
    await page.waitForFunction((n) => window.__bp.r?.phase === "prep" && window.__bp.r.round === n + 1, fightRound, { timeout: 200_000 }).catch(() => {});
    await wait(1200);
    const afterPrep = teamCount(await lastRoster(page), "tiger");
    L.next.ok = afterPrep === Math.min(5, beforeFight + 1) ? 1 : 0;
    L.next.detail = { beforeFight, afterPrep };
    // 싸움 중에 명단이 바뀐 일 (봇이 들고 남): 받은 명단 소식 가운데 싸움 동안 온 것의 봇 수가 바로 앞과 다른 것
    const ros = await page.evaluate(() => window.__bp.rosters.map((r) => ({ phase: r.phase, bots: r.players.filter((p) => p.bot).map((p) => p.id).sort().join(",") })));
    for (let i = 1; i < ros.length; i++) if (ros[i].phase === "fight" && ros[i].bots !== ros[i - 1].bots) L.fightMoves++;
    log(`싸움 중에 누른 것: 싸움 전 적호 ${beforeFight}, 다음 준비 ${afterPrep} (${L.next.ok ? "반영" : "안 됨"}), 싸움 중 명단의 봇이 바뀐 일 ${L.fightMoves}`);
    // (4) 판 끝까지 (사람은 서 있다)
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    const tEnd = Date.now() + 25 * 60_000;
    let over = false;
    while (Date.now() < tEnd && !over) {
      over = await page.evaluate(() => window.__bp.rounds.some((r) => r.phase === "over"));
      if (!over) await wait(2000);
    }
    L.end = over ? 1 : 0;
    await wait(1500);
    shots.push({ file: await shot(page, "5_판끝"), label: over ? "판 끝" : "판 끝 못 봄" });
    const ros2 = await page.evaluate(() => window.__bp.rosters.map((r) => ({ phase: r.phase, bots: r.players.filter((p) => p.bot).map((p) => p.id).sort().join(",") })));
    L.fightMoves = 0;
    for (let i = 1; i < ros2.length; i++) if (ros2[i].phase === "fight" && ros2[i].bots !== ros2[i - 1].bots) L.fightMoves++;
    log(`판 끝: ${over ? "봄" : "못 봄"}, 싸움 중 명단의 봇이 바뀐 일 ${L.fightMoves}`);
    await levelPages.normal.ctx.close();
  }
} catch (e) {
  L.notes.push(`멈춤: ${e.message}`);
  log(`멈춤: ${e.message}`);
}
if (shots.length) {
  const file = join(OUT, "장면", "봇고르기_모음.png");
  await sheet(browser, shots.map((q) => q.file), shots.map((q) => q.label), file, 3, 480).catch(() => {});
  record.sheet = relative(ROOT, file);
}
await browser.close();

// ------------------------------------------------------------ 판정
const V = record.virtual;
check("bp_default", L.defaults ? (L.defaults.on === true && L.defaults.fill === "5" && L.defaults.level === "normal" ? 1 : 0) : NaN, L.defaults ? JSON.stringify(L.defaults) : "고르기 칸이 없다");
check("bp_level", L.levelRooms.length === 3 ? L.levelBad : NaN, L.levelRooms.map((r) => `${LV_NAME[r.level]} 봇 ${r.bots} 다른 ${r.bad}`).join(", "));
check("bp_fill", L.levelRooms.length === 3 ? L.fillBad : NaN, L.levelRooms.map((r) => `${LV_NAME[r.level]} 청랑 ${r.teams.wolf} 적호 ${r.teams.tiger}`).join(", "));
check("bp_prep", L.prep.sent ? (100 * L.prep.ok) / L.prep.sent : NaN, `${L.prep.ok} / ${L.prep.sent}. 가상 시계 ${V.prepOk} / ${V.prepSent}`);
check("bp_fight", V.botLog !== undefined ? L.fightMoves + V.fightMoves : NaN, `실제 크롬 ${L.fightMoves}, 가상 시계 ${V.fightMoves} / 봇 들고 남 ${V.botLog ?? 0}`);
check("bp_next", L.next.sent && V.nextSent ? (100 * (L.next.ok + V.nextOk)) / (L.next.sent + V.nextSent) : NaN, `실제 크롬 ${L.next.ok} / ${L.next.sent} ${JSON.stringify(L.next.detail ?? {})}, 가상 시계 ${V.nextOk} / ${V.nextSent}`);
check("bp_none", L.none.ticks ? L.none.bot : NaN, `${L.none.rounds}라운드, 표본 ${L.none.ticks}, 명단 ${L.none.rosters ?? 0}, 더하기 ${L.none.sent}번 가운데 거절 소식 ${L.none.refused}`);
check("bp_list", L.list.rows.length ? L.list.bad : NaN, L.list.rows.map((x) => `${x.want}: ${x.ok ? "맞음" : x.text ?? "없음"}`).join(", "));
check("bp_over", V.botLog !== undefined ? V.over : NaN, `바꾸기 ${EVENTS}번`);
check("bp_end", L.end, "");
check("bp_errors", errors.length, errors.slice(0, 3).join(" / "));
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
if (L.notes.length) console.log(`적어 둘 것: ${L.notes.join(", ")}`);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ ...record, rows, failed, errors: errors.slice(0, 20) }, null, 1));
console.log(`장면 그림: ${record.sheet ?? "없음"}`);
console.log(`\n기록: ${relative(ROOT, OUT)}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.11)`);
