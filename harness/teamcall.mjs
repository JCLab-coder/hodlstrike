// 같은 팀 던짐 알림 (기획서 5-9 더함, 2026-11-21 저자 지시). 금 (재기 전에 기획서에 적음): 같은 팀 화면에 1초 안에 뜸 (빠짐 0),
// 상대에게 간 알림 0, 한 번 던짐에 한 번만. 실제 크롬 한 창 (화면 없는 크롬, 그래픽 카드, 실제 시계) 이 중계 (왕복 100ms, 흔들림 30ms) 를 거쳐 붙는다.
//  1) 자유 방 판 (하네스 빌드, 봇 없음, 시험 자리 서버): 크롬 A, 같은 팀 가짜 T, 상대 가짜 E (하네스의 웹소켓 플레이어)
//     - A 가 던짐 (숫자 4, 왼쪽 버튼, G 로 종류 바꿈): T 의 snap 에 1초 안에 한 번, E 에는 없음
//     - T 가 던짐: A 화면의 알림 칸에 1초 안에 한 줄, E 에는 없음
//     - E 가 던짐: A 화면에도 T 에게도 없음
//  2) 폭탄전 판 (배포 빌드, 봇과 상대 팀 가짜 F): 크롬이 받은 snap 의 수류탄 (nades) 에 처음 나온 것이 던짐이다. 같은 팀 봇의 던짐마다
//     알림 칸에 1초 안에 한 줄, 상대 봇의 던짐은 줄도 받은 알림도 0, 상대 팀 자리 F 가 받은 내 팀 알림 0
//     (2026-11-21 첫 판들: 6분에 상대 봇 던짐이 0 이라 상대 쪽을 F 로 잰다. 사람 던짐은 던짐의 증거 (T 가 받은 새 수류탄) 가 있는 것만 센다)
// 알림 칸에 줄이 뜬 장의 사진을 남긴다.
//
//   cd harness && npm run teamcall
//   cd harness && npm run teamcall -- --wrong all       # 일부러 틀린 판: 서버가 알림을 팀을 가리지 않고 모두에게 보내는 사본
//   cd harness && npm run teamcall -- --wrong twice     # 일부러 틀린 판: 서버가 알림을 두 번 싣는 사본

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { startRelayWorker } from "./relayworker.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const WRONG = opt("--wrong", null);
const PER = Number(opt("--per", 6));
const BOMB_S = Number(opt("--bomb-seconds", 360));
// 사진: 알림 칸 둘레 (화면 왼쪽 위 절반) 를 잘라 크게
const CLIP = { x: 0, y: Math.round(VIEWPORT.height * 0.25), width: Math.round(VIEWPORT.width * 0.4), height: Math.round(VIEWPORT.height * 0.3) };
const LABEL = opt("--label", WRONG ? `일부러틀린판_${WRONG}` : "지금");
const LIMIT_MS = 1000;
const out = join(makeOutDir("teamcall"), LABEL);
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// 서버는 작업 사본 (일부러 틀린 판이면 한 곳만 바꾼 사본)
let SRV = ROOT;
if (WRONG) {
  const dst = mkdtempSync(join(tmpdir(), "hodlstrike-teamcall-"));
  onShutdown(() => rmSync(dst, { recursive: true, force: true }));
  for (const d of ["shared", "server/src", "maps"]) cpSync(join(ROOT, d), join(dst, d), { recursive: true });
  cpSync(join(ROOT, "server", "package.json"), join(dst, "server", "package.json"));
  if (!existsSync(join(dst, "server", "node_modules"))) symlinkSync(join(ROOT, "server", "node_modules"), join(dst, "server", "node_modules"));
  const swap = (rel, from, to) => {
    const f = join(dst, rel);
    const s = readFileSync(f, "utf8");
    if (!s.includes(from)) throw new Error(`바꿀 곳을 찾지 못했다 (${rel})`);
    writeFileSync(f, s.replace(from, to));
  };
  const line = "const calls = room.calls.filter((c) => c[0] !== seat.id && room.seats.get(c[0])?.team === seat.team);";
  if (WRONG === "all") swap("server/src/room.js", line, "const calls = room.calls.filter((c) => c[0] !== seat.id); // 일부러 틀린 판");
  else if (WRONG === "twice") swap("server/src/room.js", line, `${line}\n      calls.push(...calls); // 일부러 틀린 판`);
  else throw new Error(`모르는 --wrong ${WRONG}`);
  SRV = dst;
}

const at = (p) => pathToFileURL(join(ROOT, p)).href;
const plan = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const protocol = await import(at("shared/net/protocol.js"));
const { createPredictor } = await import(at("shared/net/predict.js"));

function startServer(testSeat, dist) {
  const srv = spawn(process.execPath, [...(testSeat ? TEST_SEAT : []), join(SRV, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
  onShutdown(() => srv.exitCode == null && srv.kill("SIGTERM"));
  return new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 30초 안에 듣기 시작하지 않았다")), 30_000);
    srv.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res({ srv, port: Number(m[1]) });
    });
    srv.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
  });
}

const browser = await launchLive();
onShutdown(() => browser.close().catch(() => {}));
const errors = [];
const record = { label: LABEL, wrong: WRONG, gpu: null };

// 크롬 안 기록: 알림 칸에 뜬 줄 [벽시계, 던진 사람, 종류], 받은 snap 의 calls 와 처음 나온 수류탄 [벽시계, 던진 사람, 번호, 종류]
const RECORDER = () => {
  const tc = (window.__tc = { lines: [], calls: [], nades: [], me: null, team: null, players: [] });
  const Orig = window.WebSocket;
  let prev = new Set();
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") (tc.me = m.id), (tc.team = m.team);
          if (m.t === "roster") tc.players = m.players;
          if (m.t !== "snap") return;
          const now = Date.now();
          for (const c of m.calls ?? []) tc.calls.push([now, c[0], c[1]]);
          const cur = new Set();
          for (const n of m.nades ?? []) {
            const k = `${n[0]}:${n[1]}`;
            cur.add(k);
            if (!prev.has(k)) tc.nades.push([now, n[0], n[1], n[2]]);
          }
          prev = cur;
        } catch {}
      });
    }
  };
  addEventListener("DOMContentLoaded", () => {
    const box = document.getElementById("teamcall");
    if (!box) return;
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.dataset?.by) tc.lines.push([Date.now(), Number(n.dataset.by), n.dataset.weapon, n.textContent]);
    }).observe(box, { childList: true });
  });
};

async function openPage(base, path, button) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(RECORDER);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}${path}`, { timeout: 60_000 });
  record.gpu ??= await liveGpu(page);
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  await page.click("#nick");
  await page.keyboard.type("가람", { delay: 30 });
  await page.click(button);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 30_000 });
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.mouse.up();
  return { ctx, page };
}

// 가짜 플레이어: 들어가 팀을 고르고, 서 있다가 시키면 던진다. 받은 snap 의 calls 를 적는다
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
function fake(port, room, name, team, spawnAt) {
  const b = { name, welcome: null, seq: 0, pred: null, calls: [], nades: [], next: [], seen: new Set() };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name, room, spawn: spawnAt }));
  ws.onerror = () => {};
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome") {
      b.pred = createPredictor({ plan, welcome: m });
      b.welcome = m;
      if (m.team !== team && !b.asked) (b.asked = true), ws.send(JSON.stringify({ t: "team", team }));
    } else if (m.t === "ping") ws.send(JSON.stringify({ t: "pong", n: m.n }));
    else if (m.t === "snap" && b.pred) {
      b.pred.onSnap(m);
      for (const c of m.calls ?? []) b.calls.push([Date.now(), c[0], c[1]]);
      // 처음 나온 남의 수류탄 (던짐의 증거)
      const cur = new Set();
      for (const n of m.nades ?? []) {
        const k = `${n[0]}:${n[1]}`;
        cur.add(k);
        if (!b.seen.has(k)) b.nades.push([Date.now(), n[0], n[1], n[2]]);
      }
      b.seen = cur;
    }
  };
  let t0 = 0;
  let n = 0;
  b.timer = setInterval(() => {
    if (!b.pred || ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    t0 ||= now;
    while (n < Math.floor(((now - t0) / 1000) * 60)) {
      n++;
      const p = b.pred.game.player;
      const input = { ...NEUTRAL, ...(b.next.shift() ?? {}), yaw: p.yaw, pitch: -0.2 };
      const seq = b.seq++;
      b.pred.local(seq, input);
      ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input) }));
    }
  }, 4);
  // 던지기: 수류탄을 꺼내 (숫자 4) 준비되면 방아쇠 한 틱, k 번째마다 G 로 종류를 바꾼다. 방아쇠를 넣은 벽시계를 돌려준다
  b.throw = async (k) => {
    b.next.push({ slot: 4 });
    if (k > 0) b.next.push({}, { cycleGrenade: true });
    await wait(1200);
    const sent = Date.now();
    b.next.push({ fire: true }, {});
    return sent;
  };
  b.id = () => b.welcome?.id;
  b.close = () => (clearInterval(b.timer), ws.close());
  return b;
}
const until = async (cond, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await wait(15);
  }
  return false;
};

const shots = [];
const res = { human: { n: 0, onTime: 0, twice: 0, toEnemy: 0, delays: [], noThrow: 0 }, mate: { n: 0, onTime: 0, twice: 0, toEnemy: 0, delays: [] }, enemy: { n: 0, shown: 0, toMate: 0 }, bots: { mate: 0, onTime: 0, twice: 0, enemy: 0, enemyShown: 0, enemyCalls: 0, delays: [] } };

// ------------------------------------------------------------ 1) 자유 방 판
{
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-teamcall-dist-"));
  onShutdown(() => rmSync(dist, { recursive: true, force: true }));
  await build(join(ROOT, "client"), dist);
  const { srv, port } = await startServer(true, dist);
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  relay.set({ delay: 50, jitter: 30 });
  try {
    const { ctx, page } = await openPage(`http://127.0.0.1:${relay.port}`, "/?spawn=at:42,8,0", "#make-room");
    void ctx;
    const link = await page.inputValue("#room-link");
    const room = new URL(link).searchParams.get("room") ?? link.split("/").at(-1);
    await until(async () => !!(await page.evaluate(() => window.__tc.team)), 8000);
    const myTeam = await page.evaluate(() => window.__tc.team);
    const other = myTeam === "wolf" ? "tiger" : "wolf";
    const me = await page.evaluate(() => window.__tc.me);
    const T = fake(port, room, "누리", myTeam, "at:44,8,0");
    const E = fake(port, room, "벼리", other, "at:50,10,0");
    if (!(await until(() => T.welcome && E.welcome, 8000))) throw new Error("가짜 플레이어가 들어가지 못했다");
    await wait(2500);
    // A 가 던짐
    await page.keyboard.press("Digit4");
    await wait(1000);
    for (let k = 0; k < PER + 2 && res.human.n < PER; k++) {
      if (k > 0) (await page.keyboard.press("KeyG"), await wait(1400));
      const t0 = Date.now();
      await page.mouse.down();
      await wait(60);
      await page.mouse.up();
      await wait(LIMIT_MS + 1500);
      const got = T.calls.filter((c) => c[0] >= t0 && c[1] === me);
      // 던지지 못했으면 (꺼내는 중 등) 셈에서 빼고 따로 센다: T 가 받은 수류탄에 내 새 수류탄이 나왔는가
      if (!T.nades.some((n) => n[0] >= t0 && n[1] === me)) {
        res.human.noThrow++;
        continue;
      }
      res.human.n++;
      if (got.length && got[0][0] - t0 <= LIMIT_MS) (res.human.onTime++, res.human.delays.push(got[0][0] - t0));
      if (got.length > 1) res.human.twice++;
      res.human.toEnemy += E.calls.filter((c) => c[0] >= t0 && c[1] === me).length;
    }
    log(`A 가 던짐 ${res.human.n} (던지지 못한 번 ${res.human.noThrow}): T 가 1초 안에 받음 ${res.human.onTime}, 두 번 ${res.human.twice}, E 가 받음 ${res.human.toEnemy}`);
    // T 가 던짐
    for (let k = 0; k < PER; k++) {
      const t0 = await T.throw(k);
      await wait(LIMIT_MS + 1500);
      const lines = (await page.evaluate(() => window.__tc.lines)).filter((l) => l[0] >= t0 && l[1] === T.id());
      res.mate.n++;
      if (lines.length && lines[0][0] - t0 <= LIMIT_MS) (res.mate.onTime++, res.mate.delays.push(lines[0][0] - t0));
      if (lines.length > 1) res.mate.twice++;
      res.mate.toEnemy += E.calls.filter((c) => c[0] >= t0 && c[1] === T.id()).length;
      if (k === 0 && lines.length) {
        const file = join(out, `자유방_같은팀_던짐.png`);
        await page.screenshot({ path: file, clip: CLIP });
        shots.push({ file, label: `같은 팀 누리가 던짐: ${lines[0][3]} (${lines[0][0] - t0}ms)` });
      }
    }
    log(`T 가 던짐 ${res.mate.n}: A 화면에 1초 안에 ${res.mate.onTime}, 두 번 ${res.mate.twice}, E 가 받음 ${res.mate.toEnemy}`);
    // E 가 던짐
    for (let k = 0; k < PER; k++) {
      const t0 = await E.throw(k);
      await wait(LIMIT_MS + 1500);
      res.enemy.n++;
      res.enemy.shown += (await page.evaluate(() => window.__tc.lines)).filter((l) => l[0] >= t0 && l[1] === E.id()).length;
      res.enemy.shown += (await page.evaluate(() => window.__tc.calls)).filter((l) => l[0] >= t0 && l[1] === E.id()).length;
      res.enemy.toMate += T.calls.filter((c) => c[0] >= t0 && c[1] === E.id()).length;
      if (k === 0) {
        const file = join(out, `자유방_상대_던짐.png`);
        await page.screenshot({ path: file, clip: CLIP });
        shots.push({ file, label: "상대 벼리가 던짐: 알림 없음이어야 한다" });
      }
    }
    log(`E 가 던짐 ${res.enemy.n}: A 에게 간 것 ${res.enemy.shown}, T 에게 간 것 ${res.enemy.toMate}`);
    T.close();
    E.close();
    await ctx.close();
  } catch (e) {
    errors.push(`자유 방 판 멈춤: ${e.message.split("\n")[0]}`);
    console.error(e);
  }
  await relay.close();
  srv.kill("SIGTERM");
}

// ------------------------------------------------------------ 2) 폭탄전 판 (봇)
{
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-teamcall-dist-"));
  onShutdown(() => rmSync(dist, { recursive: true, force: true }));
  await build(join(ROOT, "client"), dist, {}, { deploy: true });
  const { srv, port } = await startServer(false, dist);
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  relay.set({ delay: 50, jitter: 30 });
  try {
    const { ctx, page } = await openPage(`http://127.0.0.1:${relay.port}`, "/", "#make-bomb");
    // 상대 팀 자리 F (가짜 플레이어): 내 팀 봇의 던짐 알림이 가지 않아야 한다
    await until(async () => !!(await page.evaluate(() => window.__tc.team)), 8000);
    const link = await page.inputValue("#room-link");
    const room = new URL(link).searchParams.get("room") ?? link.split("/").at(-1);
    const myTeam = await page.evaluate(() => window.__tc.team);
    const F = fake(port, room, "가온", myTeam === "wolf" ? "tiger" : "wolf");
    const t0 = Date.now();
    let k = 0;
    let shot = false;
    while (Date.now() - t0 < BOMB_S * 1000) {
      await page.mouse.move(VIEWPORT.width / 2 + (k % 2 ? 160 : -160), VIEWPORT.height / 2, { steps: 12 });
      await page.keyboard.down("w");
      await wait(500);
      await page.keyboard.up("w");
      await wait(500);
      k++;
      if (!shot) {
        const l = await page.evaluate(() => window.__tc.lines.at(-1));
        if (l && Date.now() - l[0] < 1800) {
          const file = join(out, `폭탄전_같은팀봇_던짐.png`);
          await page.screenshot({ path: file, clip: CLIP });
          shots.push({ file, label: `폭탄전 같은 팀 봇: ${l[3]}` });
          shot = true;
        }
      }
    }
    await wait(LIMIT_MS + 500);
    const tc = await page.evaluate(() => window.__tc);
    const teamOf = new Map();
    // 사람 목록은 화면의 online.players 와 같은 roster 소식에서 (RECORDER 가 적은 것)
    for (const p of tc.players ?? []) teamOf.set(p.id, p.team);
    const used = new Set();
    for (const [tn, by, , type] of tc.nades) {
      const team = teamOf.get(by);
      if (team === tc.team) {
        res.bots.mate++;
        const i = tc.lines.findIndex((l, j) => !used.has(j) && l[1] === by && l[2] === type && l[0] >= tn - LIMIT_MS && l[0] - tn <= LIMIT_MS);
        if (i >= 0) (used.add(i), res.bots.onTime++, res.bots.delays.push(tc.lines[i][0] - tn));
      } else if (team) res.bots.enemy++;
    }
    res.bots.twice = tc.lines.filter((l, j) => !used.has(j) && teamOf.get(l[1]) === tc.team).length;
    res.bots.enemyShown = tc.lines.filter((l) => teamOf.get(l[1]) && teamOf.get(l[1]) !== tc.team).length;
    res.bots.enemyCalls = tc.calls.filter((c) => teamOf.get(c[1]) && teamOf.get(c[1]) !== tc.team).length;
    res.bots.people = teamOf.size;
    // F 가 받은 알림 가운데 내 팀 사람의 것 (상대에게 간 알림), F 가 자리에 있던 동안 F 가 본 내 팀 봇의 던짐
    const fTeam = F.welcome?.team;
    res.bots.fSeated = !!F.welcome && fTeam !== tc.team;
    res.bots.toF = F.calls.filter((c) => teamOf.get(c[1]) === tc.team).length;
    res.bots.fSawMate = F.nades.filter((n) => teamOf.get(n[1]) === tc.team).length;
    F.close();
    log(`폭탄전: 상대 팀 자리 F 가 받은 내 팀 알림 ${res.bots.toF} (F 가 본 내 팀 던짐 ${res.bots.fSawMate}, F 팀 ${fTeam}), 같은 팀 봇 던짐 ${res.bots.mate} (1초 안에 뜸 ${res.bots.onTime}, 짝 없는 줄 ${res.bots.twice}), 상대 봇 던짐 ${res.bots.enemy} (뜬 줄 ${res.bots.enemyShown}, 받은 알림 ${res.bots.enemyCalls}), 사람 목록 ${teamOf.size}`);
    await ctx.close();
  } catch (e) {
    errors.push(`폭탄전 판 멈춤: ${e.message.split("\n")[0]}`);
    console.error(e);
  }
  await relay.close();
  srv.kill("SIGTERM");
}

const sheetFile = join(out, `던짐알림_${LABEL}.png`);
if (shots.length) await sheet(browser, shots.map((s) => s.file), shots.map((s) => s.label), sheetFile, 3, 480);
for (const s of shots) rmSync(s.file, { force: true });
await browser.close();
const r = res;
const max = (a) => (a.length ? Math.max(...a) : "-");
const missed = r.human.n - r.human.onTime + (r.mate.n - r.mate.onTime) + (r.bots.mate - r.bots.onTime);
const toEnemy = r.human.toEnemy + r.mate.toEnemy + r.enemy.shown + r.enemy.toMate + r.bots.enemyShown + r.bots.enemyCalls + (r.bots.toF ?? 0);
const twice = r.human.twice + r.mate.twice + r.bots.twice;
const enough = r.human.n >= PER && r.mate.n >= PER && r.enemy.n >= PER && r.bots.mate >= 3 && r.bots.fSeated && r.bots.fSawMate >= 3;
const rows = [
  [missed === 0 ? "○" : "×", "같은 팀 던짐 가운데 같은 팀에게 1초 안에 뜨지 않은 것 (빠짐)", `${missed} (사람이 던짐 ${r.human.onTime} / ${r.human.n} 가장 늦은 ${max(r.human.delays)}ms, 같은 팀 가짜가 던짐 화면 ${r.mate.onTime} / ${r.mate.n} 가장 늦은 ${max(r.mate.delays)}ms, 같은 팀 봇 화면 ${r.bots.onTime} / ${r.bots.mate} 가장 늦은 ${max(r.bots.delays)}ms)`, "0"],
  [toEnemy === 0 ? "○" : "×", "상대에게 간 알림", `${toEnemy} (사람 던짐이 상대에게 ${r.human.toEnemy}, 같은 팀 가짜 던짐이 상대에게 ${r.mate.toEnemy}, 상대 가짜 던짐이 내 화면과 받은 것에 ${r.enemy.shown} 같은 팀에게 ${r.enemy.toMate}, 상대 봇 던짐이 화면에 ${r.bots.enemyShown} 받은 것에 ${r.bots.enemyCalls}, 내 팀 봇 던짐이 상대 팀 자리에 ${r.bots.toF ?? "-"})`, "0"],
  [twice === 0 ? "○" : "×", "한 번 던짐에 두 번 넘게 뜬 것 (짝 없는 줄 포함)", `${twice} (사람 ${r.human.twice}, 같은 팀 가짜 ${r.mate.twice}, 봇 ${r.bots.twice})`, "0"],
  [enough ? "○" : "×", "잰 던짐", `사람 ${r.human.n} (던지지 못한 번 ${r.human.noThrow}), 같은 팀 가짜 ${r.mate.n}, 상대 가짜 ${r.enemy.n}, 같은 팀 봇 ${r.bots.mate}, 상대 봇 ${r.bots.enemy}, 상대 팀 자리가 본 내 팀 던짐 ${r.bots.fSawMate ?? 0}`, `가짜와 사람 ${PER} 이상씩, 같은 팀 봇 3 이상, 상대 팀 자리가 본 내 팀 던짐 3 이상`],
  [errors.length === 0 ? "○" : "×", "페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" / ")})` : ""}`, "0"],
];
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
console.log(`사진: ${relative(ROOT, sheetFile)}`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, res, rows, errors: errors.slice(0, 10), sheet: relative(ROOT, sheetFile) }, null, 1));
exitWith(rows.every((x) => x[0] === "○") ? 0 : 1, "금 밖 (위 표의 × 줄)", "모두 통과");
