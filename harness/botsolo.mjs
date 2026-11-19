// 혼자 연 폭탄전 방에서 봇과 한 판을 끝까지 (기획서 5-4, docs/하네스.md 52.5). 배포 빌드를 실제 크롬(화면 없는 크롬, 그래픽 카드) 한 창,
// 실제 시계로. 사람은 첫 화면의 '폭탄전 방 만들기'(#make-bomb) 로 혼자 연다. 금은 docs/봇.md 3.5 의 solo_ 줄, 셈은 기획서 5-4 의 '정한 것'.
//  - 사람의 손 (마우스와 키보드): 준비에는 서 있고, 싸움에는 공격이면 폭탄 주인(봇)을, 설치 뒤에는 폭탄을, 수비면 가까운 같은 팀을
//    따라 걷는다 (화면의 자리 data-cam 과 2-1 의 길찾기, seoulbomb.mjs 의 손과 같다). 상대가 보이면 겨눠 쏜다. 폭탄 주인이 되면 G 로 떨어뜨린다
//  - 정답: 서버의 1초 기록(--stats)의 tick 줄과 round 줄, 크롬이 받은 roster 와 round 소식 (설치한 사람과 해체한 사람이 봇 자리인가)
//  - 영상: 판 동안 화면을 받아(screencast), 설치와 해체가 시작된 때의 앞 1초 ~ 뒤 8초만 남기고 장면 그림을 만든다
//
//   cd harness && npm run botsolo -- --label 고친뒤
//   cd harness && npm run botsolo -- --root <작업 사본> --label 고치기전 --limit 90
//   cd harness && npm run botsolo -- --seoul --label 서울    # 배포한 서울 게임 서버와 그 페이지 (서버 기록은 remote.mjs 로, 주소는 찍지 않는다)

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { frameStats } from "./frametrace.mjs";
import { ruleTable, startServer, TEAM_NAME } from "./hudlib.mjs";
import { aimAt, steer, targetOf } from "./bombplay.mjs";
import { useUnlisted } from "./unlisted.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const LIMIT_S = Number(opt("--limit", 40 * 60));
// --seoul (5-5 더함): 배포한 서울 게임 서버에서 한 판. 페이지와 서버는 배포된 것 그대로, 서버의 1초 기록은 판이 끝난 뒤 ssh 로 읽는다
// (remote.mjs, 주소는 가린다). 서버 시계와 이 맥 시계의 차이를 재어 판의 창을 서버 시계로 옮긴다
const SEOUL = args.includes("--seoul");
const remote = SEOUL ? await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href) : null;
if (remote) await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
const STATS_REMOTE = "/var/lib/hodlstrike/stats.jsonl";
const SENS = 0.0022;
const DOC = ruleTable();
const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const GOLD = {};
for (const [name, key, min, max] of md.match(/<!-- 봇 팀 목표 시작 -->([\s\S]*?)<!-- 봇 팀 목표 끝 -->/)[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))) {
  const num = (s) => (s === "-" ? null : Number(s));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
}
const out = join(makeOutDir("botsolo"), LABEL);
mkdirSync(join(out, "장면"), { recursive: true });
const rows = [];
let failed = 0;
function check(key, value, note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? (g.min === g.max ? `${g.min}` : `${g.min} ~ ${g.max}`) : g.min !== null ? `${g.min} 이상` : `${g.max} 이하`;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${typeof value === "number" ? +value.toFixed(2) : value}${note ? ` (${note})` : ""}`, gt]);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ------------------------------------------------------------ 페이지 안
const FRAME_PROBE = `(() => {
  let last = 0; window.__frames = [];
  const f = (t) => { if (last) window.__frames.push(t - last); last = t; requestAnimationFrame(f); };
  requestAnimationFrame(f);
  window.__takeFrames = () => { const a = window.__frames; window.__frames = []; return a; };
})();`;
function trace() {
  const tr = (window.__solo = { r: null, rounds: [], players: [], firstPrep: null, others: [], me: null, team: null, opened: 0, closed: 0, waitSeen: 0, waitSamples: 0, events: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      // 게임 연결만 센다 (hello 를 보낸 연결). 첫 화면의 열린 방 목록 연결 (기획서 5-7 둘째 지시) 은 끊김이 아니다
      let game = false;
      const send = this.send.bind(this);
      this.send = (d) => {
        if (!game && typeof d === "string" && d.includes('"t":"hello"')) (game = true), tr.opened++;
        return send(d);
      };
      this.addEventListener("close", () => game && tr.closed++);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          const now = Date.now();
          const r0 = tr.r;
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), m.round && (tr.r = m.round);
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ at: now, m });
          else if (m.t === "roster") tr.players = m.players;
          else if (m.t === "snap") tr.others = m.others ?? [];
          const r = tr.r;
          // 첫 준비의 명단: 첫 준비 동안 받은 마지막 명단 (첫 싸움이 열리면 굳힌다)
          if (r && r.round === 1 && r.phase === "prep" && !tr.firstFight && tr.players.length) tr.firstPrep = tr.players.map((p) => ({ id: p.id, team: p.team, bot: !!p.bot, name: p.name }));
          if (r && r.phase === "fight") tr.firstFight = true;
          // 설치와 해체가 시작된 때 (영상 장면)
          if (r && r.bomb?.planting && !(r0?.bomb?.planting && r0.bomb.planting.since === r.bomb.planting.since)) tr.events.push({ kind: "설치 시작", at: now, id: r.bomb.planting.id, round: r.round });
          if (r && r.bomb?.defusing && !(r0?.bomb?.defusing && r0.bomb.defusing.since === r.bomb.defusing.since)) tr.events.push({ kind: "해체 시작", at: now, id: r.bomb.defusing.id, round: r.round });
        } catch {}
      });
    }
  };
  setInterval(() => {
    const w = document.getElementById("waiting");
    if (!w || !document.body.dataset.net) return;
    tr.waitSamples++;
    if (!w.hidden && getComputedStyle(w).display !== "none") tr.waitSeen++;
  }, 100);
}

// ------------------------------------------------------------ 서버와 크롬
const statsFile = join(out, "서버기록.jsonl");
writeFileSync(statsFile, "");
let BASE;
let clockOff = 0; // 서버 시계 - 이 맥 시계 (ms)
if (SEOUL) {
  BASE = remote.SITE.replace(/\/$/, "");
  const a = Date.now();
  const sv = Number((await remote.ssh("date +%s%3N", { quiet: true })).out.trim());
  clockOff = sv - (a + Date.now()) / 2;
  log(`서울 서버: 시계 차이 ${clockOff.toFixed(0)}ms`);
} else {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-botsolo-"));
  await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
  ({ base: BASE } = await startServer(SRC, dist, statsFile));
}
const browser = await launchLive();
const errors = [];
const ctx = await browser.newContext({ viewport: VIEWPORT });
await ctx.addInitScript(pointerLockStandIn);
await ctx.addInitScript(FRAME_PROBE);
await ctx.addInitScript(trace);
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.goto(`${BASE}/`, { timeout: 60_000 });
await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
const record = { label: LABEL, root: SEOUL ? "서울" : SRC, seoul: SEOUL, gpu: await liveGpu(page) };
await page.click("#nick");
await page.keyboard.type("가람", { delay: 60 });
await page.click("#make-bomb");
await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
const t0 = Date.now();
log("방을 열었다");

// 화면 받기: 장마다 파일, 30초마다 장면 둘레가 아닌 20초 지난 장은 지운다
const frameDir = join(out, "장");
mkdirSync(frameDir, { recursive: true });
const cdp = await ctx.newCDPSession(page);
const shots = [];
let keepWins = [];
const inWin = (t) => keepWins.some(([a, b]) => t >= a && t <= b);
cdp.on("Page.screencastFrame", async (f) => {
  const file = join(frameDir, String(shots.length + 1).padStart(6, "0") + ".jpg");
  writeFileSync(file, Buffer.from(f.data, "base64"));
  shots.push({ file, t: f.metadata.timestamp * 1000, kept: true });
  await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 720, everyNthFrame: 3 });
const prune = setInterval(async () => {
  const ev = await page.evaluate(() => window.__solo.events).catch(() => []);
  keepWins = ev.map((e) => [e.at - 1000, e.at + 8000]);
  const now = Date.now();
  for (const s of shots) if (s.kept && s.t < now - 20_000 && !inWin(s.t)) (s.kept = false), rmSync(s.file, { force: true });
}, 30_000);

// ------------------------------------------------------------ 사람의 손
const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
const st = { path: null, pathGoal: null, walkFrom: 1.5 };
let wDown = false;
let lastShot = 0;
let dropped = null;
const frames = [];
const relock = async () => {
  await page.keyboard.press("Escape");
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
const setW = async (on) => {
  if (on === wDown) return;
  wDown = on;
  on ? await page.keyboard.down("KeyW") : await page.keyboard.up("KeyW");
};
const wrap = (a) => ((a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
let over = null;
let n = 0;
let lastLog = "";
while (Date.now() - t0 < LIMIT_S * 1000) {
  const s = await page.evaluate(() => ({ cam: document.body.dataset.cam, r: window.__solo.r, players: window.__solo.players, others: window.__solo.others, me: window.__solo.me, team: window.__solo.team, locked: !!document.pointerLockElement, spectating: !!document.body.dataset.spectate, ammo: document.getElementById("ammo")?.textContent })).catch(() => null);
  if (++n % 50 === 0) frames.push(...(await page.evaluate(() => window.__takeFrames()).catch(() => [])));
  if (!s?.cam || !s.r) {
    await wait(100);
    continue;
  }
  const r = s.r;
  const key = `${r.round}:${r.phase}`;
  if (key !== lastLog) (lastLog = key), log(`${r.round}라운드 ${r.phase} ${JSON.stringify(r.score)}${r.result ? ` ${r.result.reason}` : ""}`);
  if (r.phase === "over" && !over) over = { at: Date.now(), final: r.final };
  // 판이 끝나고 새 판의 첫 준비까지 보면 끝
  if (over && r.phase === "prep" && r.round === 1) break;
  if (!s.locked) await relock();
  if (r.phase !== "fight" || s.spectating) {
    await setW(false);
    await wait(100);
    continue;
  }
  const [, x, y, z, yaw, pitch] = s.cam.split(":").map(Number);
  const pos = [x, y];
  const eye = [x, y, z];
  const others = s.others.map((a) => ({ id: a[0], team: a[1] ? "tiger" : "wolf", x: a[2], y: a[3], z: a[4], dead: !!(a[8] & 1) }));
  const attack = s.team === r.attack;
  // 폭탄 주인이 되면 G 로 떨어뜨려 봇에게 맡긴다
  if (attack && r.bomb?.carrier === s.me && dropped !== `${r.round}:${r.since}`) {
    dropped = `${r.round}:${r.since}`;
    await page.keyboard.press("KeyG");
    await wait(200);
    continue;
  }
  if (s.ammo === "0") await page.keyboard.press("KeyR");
  const { target } = targetOf(s.team, s.players, others, eye);
  if (target && Math.hypot(target.x - x, target.y - y) < 35) {
    await setW(false);
    const a = aimAt(eye, target);
    const dyaw = wrap(a.yaw - yaw);
    const dp = a.pitch - pitch;
    if (Math.abs(dyaw) > 0.03 || Math.abs(dp) > 0.04) await look(dyaw, dp);
    else if (Date.now() - lastShot > 250) {
      lastShot = Date.now();
      await page.mouse.down();
      await wait(30);
      await page.mouse.up();
    }
    await wait(30);
    continue;
  }
  // 갈 곳: 설치됐으면 폭탄, 공격이면 폭탄 주인, 아니면 가까운 같은 팀
  const mates = others.filter((o) => o.team === s.team && !o.dead);
  const carrier = attack ? others.find((o) => o.id === r.bomb?.carrier && !o.dead) : null;
  const nearMate = mates.sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
  const goal = r.planted != null && r.bomb?.at ? r.bomb.at.slice(0, 2) : carrier ? [carrier.x, carrier.y] : nearMate ? [nearMate.x, nearMate.y] : null;
  // 설치된 폭탄 6m 안이면 서서 폭탄을 내려다본다 (해체하는 봇이 화면에 들어오게)
  if (r.planted != null && r.bomb?.at && Math.hypot(r.bomb.at[0] - x, r.bomb.at[1] - y) < 6) {
    await setW(false);
    const d = Math.hypot(r.bomb.at[0] - x, r.bomb.at[1] - y);
    const dyaw = wrap(Math.atan2(-(r.bomb.at[0] - x), r.bomb.at[1] - y) - yaw);
    const dp = Math.atan2((r.bomb.at[2] ?? 0) - z, d) - pitch;
    if (Math.abs(dyaw) > 0.05 || Math.abs(dp) > 0.05) await look(dyaw, dp);
    await wait(60);
    continue;
  }
  const step = goal ? steer(st, pos, goal, Date.now() / 1000, 2.5) : null;
  if (step?.back) {
    await setW(false);
    const side = step.side === "left" ? "KeyA" : "KeyD";
    await page.keyboard.down("KeyS");
    await page.keyboard.down(side);
    await wait(450);
    await page.keyboard.up(side);
    await page.keyboard.up("KeyS");
    continue;
  }
  if (step) {
    const dyaw = wrap(step.yaw - yaw);
    if (Math.abs(dyaw) > 0.08) await look(dyaw, -pitch);
    await setW(Math.abs(dyaw) < 0.6);
  } else {
    await setW(false);
    // 다 왔으면 폭탄이나 같은 팀 쪽을 본다 (설치와 해체 장면이 화면에 들어오게)
    if (goal) {
      const dyaw = wrap(Math.atan2(-(goal[0] - x), goal[1] - y) - yaw);
      if (Math.abs(dyaw) > 0.15) await look(dyaw, -0.35 - pitch);
    }
  }
  await wait(40);
}
await setW(false);
clearInterval(prune);
frames.push(...(await page.evaluate(() => window.__takeFrames()).catch(() => [])));
await cdp.send("Page.stopScreencast").catch(() => {});
const tr = await page.evaluate(() => window.__solo);
record.playedMin = (Date.now() - t0) / 60000;
await page.close({ runBeforeUnload: true });
await wait(2500);

// ------------------------------------------------------------ 판정
if (SEOUL) {
  // 서울: 판이 끝난 뒤 서버 기록(이번 파일과 갈아 낸 앞 파일)을 읽어 이 판의 창만 남긴다. 다른 사람이 같은 때 연 방의 round 줄은 섞일 수
  // 있어 판의 창 안의 round 줄만 쓴다 (서버 기록은 방 이름을 적지 않는다)
  const txt = (await remote.ssh(`cat ${STATS_REMOTE}.1 ${STATS_REMOTE} 2>/dev/null`, { quiet: true })).out;
  writeFileSync(statsFile, remote.mask(txt));
}
const T0 = t0 + clockOff;
const T1 = T0 + record.playedMin * 60000;
const lines = readFileSync(statsFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const ticks = lines.filter((l) => l.t === "tick" && l.n && l.at >= T0 && l.at <= T1);
const rounds = lines.filter((l) => l.t === "round" && (!SEOUL || (l.at >= T0 && l.at <= T1 + 15000)));
const lost = lines.filter((l) => l.t === "tick" && l.at >= T0 && l.at <= T1).reduce((a, l) => a + (l.lost ?? 0), 0);
record.ticksSeen = ticks.length;
record.worstSeconds = ticks.filter((l) => l.max > 33).map((l) => ({ at: l.at - T0, max: l.max, work: l.work, late: l.late, cause: l.cause, cpuMs: l.cpuMs, load1: l.load1, rooms: l.rooms, seats: l.seats }));
const fp = tr.firstPrep ?? [];
const botIds = new Set([...(tr.firstPrep ?? []), ...tr.players].filter((p) => p.bot).map((p) => p.id));
// 설치한 사람: 설치된 소식 바로 앞의 planting, 해체한 사람: 해체로 끝난 소식 바로 앞의 defusing
const plants = [];
const defuses = [];
for (let i = 1; i < tr.rounds.length; i++) {
  const a = tr.rounds[i - 1].m;
  const b = tr.rounds[i].m;
  if (b.planted != null && a.planted == null && a.bomb?.planting) plants.push({ round: b.round, id: a.bomb.planting.id, bot: botIds.has(a.bomb.planting.id) });
  if (b.result?.reason === "defused" && !a.result && a.bomb?.defusing) defuses.push({ round: b.round, id: a.bomb.defusing.id, bot: botIds.has(a.bomb.defusing.id) });
}
const st2 = frames.length ? frameStats(frames) : null;
const overRound = rounds.find((l) => l.score && (l.score.wolf >= DOC.winRounds || l.score.tiger >= DOC.winRounds));
const waitS = (tr.waitSeen * 100) / 1000;
record.firstPrep = fp;
record.rounds = rounds;
record.plants = plants;
record.defuses = defuses;
record.events = tr.events;
record.frames = st2;
record.errors = errors.slice(0, 20);
check("solo_humans", fp.length ? fp.filter((p) => !p.bot).length : NaN, fp.length ? `청랑 ${fp.filter((p) => p.team === "wolf").length}, 적호 ${fp.filter((p) => p.team === "tiger").length}` : "첫 준비의 명단 없음");
check("solo_bots", fp.length ? fp.filter((p) => p.bot).length : NaN, fp.filter((p) => p.bot).map((p) => p.name).join(", "));
check("solo_over", overRound ? 1 : 0, `${rounds.length}라운드${overRound ? `, 판 끝 ${TEAM_NAME[overRound.winner]} ${overRound.score.wolf}:${overRound.score.tiger}` : ""}, ${record.playedMin.toFixed(1)}분`);
check("solo_lost", lost + Math.max(0, tr.opened - 1), `서버 기록 ${lost}, 크롬이 다시 연 웹소켓 ${Math.max(0, tr.opened - 1)}`);
const over33 = ticks.filter((l) => l.max > 33).length;
check("solo_tick", ticks.length ? over33 : NaN, `${ticks.length}초 가운데. 가장 늦은 틱 사이 ${ticks.length ? Math.max(...ticks.map((l) => l.max)).toFixed(1) : "-"}ms, 가장 긴 틱 일 ${ticks.length ? Math.max(...ticks.map((l) => l.work)).toFixed(2) : "-"}ms`);
check("solo_low1", st2 ? st2.low1 : NaN, st2 ? `평균 ${st2.fps.toFixed(1)}fps, 장 ${st2.frames}, 가장 긴 장 ${st2.worstMs.toFixed(1)}ms` : "");
check("solo_wait", waitS, `100ms 마다 본 ${tr.waitSamples}번 가운데 ${tr.waitSeen}번`);
check("solo_plant", plants.filter((p) => p.bot).length, `설치 ${plants.length} (봇 ${plants.filter((p) => p.bot).length})`);
check("solo_defuse", defuses.filter((p) => p.bot).length, `해체로 끝난 ${defuses.length} (봇 ${defuses.filter((p) => p.bot).length})`);
rows.push([errors.length ? "×" : "○", "(더함) 페이지 오류", String(errors.length), "0"]);
if (errors.length) failed++;

// ------------------------------------------------------------ 장면 (설치와 해체 시작 둘레의 장)
const kept = shots.filter((s) => s.kept);
const sheets = [];
for (const [k, e] of tr.events.entries()) {
  const win = kept.filter((s) => s.t >= e.at - 1000 && s.t <= e.at + 8000);
  if (win.length < 4) continue;
  const pick = Array.from({ length: 12 }, (_, i) => win[Math.min(win.length - 1, Math.floor((i * win.length) / 12))]);
  const name = `${String(k + 1).padStart(2, "0")}_${e.round}라운드_${e.kind.replace(/ /g, "")}_${botIds.has(e.id) ? "봇" : "사람"}`;
  const file = join(out, "장면", `${name}.png`);
  await sheet(browser, pick.map((s) => s.file), pick.map((s) => `${e.kind} ${((s.t - e.at) / 1000).toFixed(1)}초`), file, 4, 400);
  // 짧은 영상
  const listFile = join(out, "장면", `${name}.txt`);
  writeFileSync(listFile, win.map((s, i) => `file '${s.file}'\nduration ${i + 1 < win.length ? ((win[i + 1].t - s.t) / 1000).toFixed(3) : "0.05"}`).join("\n"));
  try {
    ffmpegSync(["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-vf", "fps=20,format=yuv420p", join(out, "장면", `${name}.mp4`)]);
  } catch {}
  rmSync(listFile, { force: true });
  sheets.push(file);
}
record.sheets = sheets.map((f) => relative(ROOT, f));
await browser.close();
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
writeFileSync(join(out, "결과.json"), SEOUL ? remote.mask(JSON.stringify({ ...record, rows, failed }, null, 1)) : JSON.stringify({ ...record, rows, failed }, null, 1));
console.log(`장면 그림 ${sheets.length}: ${sheets.map((f) => relative(ROOT, f)).join(", ")}`);
console.log(`\n기록: ${out}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.5)`);
