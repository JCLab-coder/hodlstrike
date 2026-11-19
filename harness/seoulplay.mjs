// 3단계 마무리: 서울 서버(https://hodlstrike.com)에 8명이 30분 (기획서 3-13, docs/하네스.md 49.15).
// 배포 빌드를 실제 크롬(화면 없는 크롬, 그래픽 카드로 그린다) 2창이 사람처럼 놀고(걷기, 시점, 쏘기, 장전, 수류탄), 가짜 플레이어 6명
// (클라이언트의 연결 모듈 shared/net/connection.js 로 붙어 ping 에 답한다)이 같은 방에서 걷고 쏜다. 그 뒤 새 방에서 창 닫기를 잰다.
// 금은 재기 전에 정했다:
//  - 서버가 멈추지 않는다: 판 동안 서비스가 다시 켜진 수 0, 같은 프로세스, 1초 기록이 빠진 곳 0, 끊김(서버 기록 lost) 0,
//    크롬이 웹소켓을 다시 연 수 0, 가짜 플레이어가 다시 붙은 수 0, 끝까지 붙어 있는 사람 8
//  - 크롬 두 창 모두 0단계 프레임 금: 판 30분 동안 requestAnimationFrame 사이의 느린 1% 가 초당 50장 이상 (perf.mjs 와 같은 셈)
//  - 창 닫기: 새 방에서 서로 4m 앞에 선 두 창 가운데 한 창을 사람처럼 닫으면(pagehide), 남은 창의 화면 가운데 상자에서 그 몸이
//    사라지기(바뀐 픽셀이 https.mjs 와 같은 금 2,500px 이상)까지 30초 안. 그 뒤 10초 동안 남은 창이 서버의 snap 을 계속 받고
//    서버 기록이 이어진다. 참고: 탭이 갑자기 죽으면(CDP Page.crash, 나가기를 못 보낸다) 서버가 자리를 30초 비워 둔 뒤 지운다
//  - 참고: 서버 틱(3-11 의 줄, 판정은 3-11), 게임 안 왕복(이 맥에서 서울)
// 서버에 닿는 일은 server/deploy/remote.mjs 를 거친다 (주소는 찍지 않는다).
//
//   cd harness && npm run seoulplay                 # 30분
//   cd harness && npm run seoulplay -- --minutes 2  # 짧게 (판 길이 줄은 떨어진다)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { sheet } from "./playlive.mjs";
import { frameStats } from "./frametrace.mjs";
import { summarize } from "./lanserve.mjs";
import { PROTOCOL, wireInput } from "../shared/net/protocol.js";
import { createConnection } from "../shared/net/connection.js";
import { useUnlisted } from "./unlisted.mjs";

const args = process.argv.slice(2);
const MINUTES = args.includes("--minutes") ? Number(args[args.indexOf("--minutes") + 1]) : 30;
const GOLD = { minutes: 30, people: 8, low1: 50, goneS: 30, seen: 2500 };
const BOX = { dx: 100, top: -60, bottom: 240, diff: 48 };
const SERVICE = "hodlstrike@$(cat /var/lib/hodlstrike/port)"; // 지금 판의 포트 (server/deploy/switch.sh, 2026-11-19)
const STATS = "/var/lib/hodlstrike/stats.jsonl";
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
const out = makeOutDir("seoulplay");
mkdirSync(join(out, "사진"), { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: remote.mask(String(value)), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const record = { minutes: MINUTES };
const svc = async (p) => (await remote.ssh(`systemctl show -p ${p} --value ${SERVICE}`, { quiet: true })).out.trim();
const serverNow = async () => Number((await remote.ssh("date +%s%3N", { quiet: true })).out.trim());

// 페이지 안의 장 재기: rAF 사이를 모았다가 하네스가 가져간다
const FRAME_PROBE = `(() => {
  let last = 0; window.__frames = [];
  const f = (t) => { if (last) window.__frames.push(t - last); last = t; requestAnimationFrame(f); };
  requestAnimationFrame(f);
  window.__takeFrames = () => { const a = window.__frames; window.__frames = []; return a; };
})();`;

const browser = await launchLive();
const errors = [];
const sockets = { opened: 0, closedEarly: 0 };
async function open(url, name) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(FRAME_PROBE);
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
const joinRoom = async (page, nick, how, team) => {
  await page.click("#nick");
  await page.keyboard.type(nick, { delay: 40 });
  await page.click(how);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  if (team) {
    await page.click(`#team-${team}`);
    await page.waitForFunction((t) => document.body.dataset.team === t, team, { timeout: 5000 });
  }
};
const shot = (page, name) => page.screenshot({ path: join(out, "사진", `${name}.jpg`), type: "jpeg", quality: 70 });

// 크롬의 사람 손: 걷고 돌고 쏘고, 가끔 장전과 수류탄
async function play(page, seed, until, frames) {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  const look = async (dx, dy) => {
    for (let k = 0; k < 6; k++) {
      mouse.x = Math.max(20, Math.min(VIEWPORT.width - 20, mouse.x + dx / 6));
      mouse.y = Math.max(200, Math.min(VIEWPORT.height - 200, mouse.y + dy / 6));
      await page.mouse.move(mouse.x, mouse.y);
      await wait(16);
    }
  };
  let n = 0;
  while (Date.now() < until) {
    const r = rand();
    if (r < 0.45) {
      const keys = [["w"], ["w", "a"], ["w", "d"], ["s"], ["a"], ["d"], ["w", "Shift"], ["c", "w"]][Math.floor(rand() * 8)];
      for (const k of keys) await page.keyboard.down(k);
      await look((rand() - 0.5) * 300, (rand() - 0.5) * 40);
      await wait(400 + rand() * 1400);
      for (const k of [...keys].reverse()) await page.keyboard.up(k);
    } else if (r < 0.75) {
      await page.mouse.down();
      await wait(150 + rand() * 600);
      await page.mouse.up();
    } else if (r < 0.85) {
      await page.keyboard.down("r");
      await wait(120);
      await page.keyboard.up("r");
      await wait(1500);
    } else if (r < 0.9) {
      await page.keyboard.press("4");
      await wait(600);
      if (rand() < 0.5) await page.keyboard.press("g"), await wait(300);
      await page.mouse.down();
      await wait(80);
      await page.mouse.up();
      await wait(1800);
      await page.keyboard.press("1");
      await wait(500);
    } else {
      await page.keyboard.down(" ");
      await wait(100);
      await page.keyboard.up(" ");
      await wait(600);
    }
    if (++n % 40 === 0) frames.push(...(await page.evaluate(() => window.__takeFrames())));
  }
  frames.push(...(await page.evaluate(() => window.__takeFrames())));
}

// 가짜 플레이어: 정한 시간마다 누르는 키를 바꾸고 시점을 돌린다. 가끔 장전
function bot(i, room) {
  let s = 0x3c00 + i;
  const rand = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const b = { i, retries: 0, welcome: null, seq: 0, held: {}, yaw: rand() * 6.28, change: 0, t: 0 };
  b.conn = createConnection({
    url: remote.gameUrl(),
    hello: () => ({ t: "hello", protocol: PROTOCOL, name: `봇${i}`, room }),
    onStatus: (st) => st === "retry" && (b.retries += 1),
    onMessage: (m) => m.t === "welcome" && (b.welcome = m),
  });
  b.tick = () => {
    if (!b.conn.open) return;
    b.t += 1;
    if (b.t >= b.change) {
      for (const k of ["forward", "back", "left", "right", "walk", "jump", "crouch"]) b.held[k] = rand() < (k === "forward" ? 0.6 : 0.15);
      b.held.fire = rand() < 0.3;
      b.change = b.t + 30 + Math.floor(rand() * 90);
    }
    b.yaw += (rand() - 0.5) * 0.06;
    b.conn.send({ t: "input", seq: b.seq++, input: wireInput({ ...b.held, aim: false, reload: b.t % 600 === 300, slot: null, wheel: 0, cycleGrenade: false, yaw: b.yaw, pitch: 0 }) });
  };
  return b;
}

// 가운데 상자의 바뀐 픽셀 (https.mjs 와 같은 셈)
async function changed(page, a, b) {
  return page.evaluate(
    async ([a, b, box]) => {
      const load = (x) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = "data:image/png;base64," + x; });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const w = ia.width, h = ia.height;
      const px = (img) => { const c = new OffscreenCanvas(w, h); const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, w, h).data; };
      const da = px(ia), db = px(ib);
      let n = 0;
      for (let y = Math.max(0, h / 2 + box.top); y < Math.min(h, h / 2 + box.bottom); y++)
        for (let x = w / 2 - box.dx; x < w / 2 + box.dx; x++) {
          const k = (y * w + x) * 4;
          if (Math.max(Math.abs(da[k] - db[k]), Math.abs(da[k + 1] - db[k + 1]), Math.abs(da[k + 2] - db[k + 2])) > box.diff) n++;
        }
      return n;
    },
    [a.toString("base64"), b.toString("base64"), BOX],
  );
}
async function turn(page, dyaw) {
  let px = Math.round(-dyaw / 0.0022);
  const y = VIEWPORT.height - 120;
  while (px !== 0) {
    const dir = Math.sign(px);
    const start = dir > 0 ? 20 : VIEWPORT.width - 20;
    if (await page.evaluate(() => !!document.pointerLockElement)) {
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.pointerLockElement);
    }
    await page.mouse.click(start, y);
    await page.waitForFunction(() => !!document.pointerLockElement);
    let x = start;
    let left = Math.min(Math.abs(px), VIEWPORT.width - 40);
    px -= dir * left;
    while (left > 0) {
      const step = Math.min(40, left);
      x += dir * step;
      left -= step;
      await page.mouse.move(x, y);
      await wait(16);
    }
  }
}
// 남은 창(watcher)이 그 몸이 사라진 것을 볼 때까지 (바뀐 픽셀이 금 이상인 첫 장). 돌려주는 것: 걸린 초
async function untilGone(watcher, before, kill, limitS = 45) {
  const t0 = Date.now();
  await kill();
  for (;;) {
    const s = (Date.now() - t0) / 1000;
    if (s > limitS) return { s: Infinity, px: 0 };
    const now = await watcher.screenshot({ type: "png" });
    const px = await changed(watcher, before, now);
    if (px >= GOLD.seen) return { s: (Date.now() - t0) / 1000, px, now };
    await wait(250);
  }
}

let bots = [];
let pump = null;
try {
  // ---------------------------------------------------- 8명 30분
  const restarts0 = await svc("NRestarts");
  const pid0 = await svc("MainPID");
  const A = await open(`${remote.SITE}/`, "A");
  record.gpu = await liveGpu(A);
  await joinRoom(A, "가람", "#make-room", "tiger");
  const link = await A.inputValue("#room-link");
  const room = link.match(/\/r\/([^/?#]+)/)[1];
  const B = await open(link, "B");
  await joinRoom(B, "벼리", "#join-room", "wolf");
  bots = Array.from({ length: 6 }, (_, i) => bot(i, room));
  let ticks = 0;
  const start = performance.now();
  pump = setInterval(() => {
    const due = Math.floor(((performance.now() - start) / 1000) * 60);
    while (ticks < due) {
      ticks += 1;
      for (const b of bots) b.tick();
    }
  }, 4);
  for (let k = 0; k < 200 && bots.some((b) => !b.welcome); k++) await wait(50);
  for (const p of [A, B]) {
    await p.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await p.waitForFunction(() => !!document.pointerLockElement);
    await p.evaluate(() => window.__takeFrames());
  }
  const from = await serverNow();
  const until = Date.now() + MINUTES * 60_000;
  log(`8명 (크롬 2, 가짜 플레이어 ${bots.filter((b) => b.welcome).length}) ${MINUTES}분`);
  const frames = { A: [], B: [] };
  const shots = setInterval(async () => {
    const m = Math.round((MINUTES * 60_000 - (until - Date.now())) / 60_000);
    await shot(A, `A_${String(m).padStart(2, "0")}분`).catch(() => {});
    await shot(B, `B_${String(m).padStart(2, "0")}분`).catch(() => {});
    log(`${m}분`);
  }, 5 * 60_000);
  await Promise.all([play(A, 11, until, frames.A), play(B, 23, until, frames.B)]);
  clearInterval(shots);
  const to = await serverNow();
  record.playedMin = (to - from) / 60000;
  const alive = bots.filter((b) => b.conn.open).length + [A, B].filter((p) => !p.isClosed()).length;
  const restarts1 = await svc("NRestarts");
  const pid1 = await svc("MainPID");
  const raw = (await remote.ssh(`cat ${STATS}.1 ${STATS} 2>/dev/null`, { quiet: true })).out;
  const lines = raw.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.t === "tick" && l.at >= from && l.at <= to);
  const gaps = lines.slice(1).filter((l, i) => l.at - lines[i].at > 1500).length;
  const s = summarize(lines);
  const short = lines.filter((l) => l.at > from + 5000 && l.connected < GOLD.people).length;
  record.server = { lines: lines.length, gaps, restarts: [restarts0, restarts1], pid: pid0 === pid1, lost: s.lost, rtt: s, short };
  row(`판 길이`, `${record.playedMin.toFixed(1)}분`, `${GOLD.minutes}분 이상`, record.playedMin >= GOLD.minutes);
  row("서버가 멈추지 않는다", `다시 켜짐 ${Number(restarts1) - Number(restarts0)}번, 같은 프로세스 ${pid0 === pid1 ? "예" : "아니오"}, 1초 기록 ${lines.length}줄 (빠진 곳 ${gaps})`, "0번, 예, 빠진 곳 0", restarts0 === restarts1 && pid0 === pid1 && gaps === 0 && lines.length >= MINUTES * 60 - 5);
  row("끊김: 서버 기록, 크롬이 웹소켓을 다시 연 수, 가짜 플레이어가 다시 붙은 수", `${s.lost}번, ${sockets.opened - 2}번, ${bots.reduce((a, b) => a + b.retries, 0)}번`, "0, 0, 0", s.lost === 0 && sockets.opened === 2 && sockets.closedEarly === 0 && bots.every((b) => b.retries === 0));
  row("끝까지 붙어 있는 사람 (서버 기록에서 8명 밑으로 내려간 초)", `${alive}명 (${short}초)`, `${GOLD.people}명 (0초)`, alive === GOLD.people && short === 0);
  for (const [name, f] of Object.entries(frames)) {
    const st = frameStats(f);
    record[`frames${name}`] = st;
    row(`크롬 ${name} 프레임 (${MINUTES}분, 0단계 금)`, `평균 ${st.fps.toFixed(1)}fps, 느린 1% ${st.low1.toFixed(1)}fps, 가장 긴 장 ${st.worstMs.toFixed(1)}ms, 20ms 넘은 장 ${st.over20ms}/${st.frames}`, `느린 1% ${GOLD.low1}fps 이상`, st.low1 >= GOLD.low1 && st.frames > MINUTES * 60 * 40);
  }
  const ticksAll = lines.filter((l) => l.n);
  row("참고: 서버 틱 (판정은 3-11)", ticksAll.length ? `평균 ${(ticksAll.reduce((a, l) => a + l.sum, 0) / ticksAll.reduce((a, l) => a + l.n, 0)).toFixed(2)}ms, 가장 늦은 ${Math.max(...ticksAll.map((l) => l.max)).toFixed(1)}ms, 33ms 넘은 1초 ${ticksAll.filter((l) => l.max > 33).length}` : "없음", "참고", true);
  row("참고: 게임 안 왕복 (이 맥과 가짜 플레이어에서 서울)", s.pongs ? `평균 ${s.mean.toFixed(1)}ms, 가장 큰 ${s.max.toFixed(1)}ms (pong ${s.pongs})` : "없음", "참고", true);
  await shot(A, "A_끝");
  await shot(B, "B_끝");
  // 8명 방을 닫는다 (사람처럼 창을 닫는다)
  for (const p of [A, B]) (p.__closing = true), await p.close({ runBeforeUnload: true });
  clearInterval(pump);
  for (const b of bots) b.conn.close();
  pump = null;

  // ---------------------------------------------------- 창 닫기 (새 방, 서로 4m 앞)
  const C = await open(`${remote.SITE}/`, "C");
  await joinRoom(C, "다래", "#make-room", "tiger");
  const link2 = await C.inputValue("#room-link");
  const D = await open(link2, "D");
  await joinRoom(D, "바다", "#join-room", "tiger");
  await C.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await wait(1500);
  const withD = await C.screenshot({ type: "png" });
  writeFileSync(join(out, "사진", "닫기전_C화면.png"), withD);
  const snapBefore = await C.evaluate(() => document.body.dataset.simCheck ?? "0:0");
  D.__closing = true;
  const gone = await untilGone(C, withD, () => D.close({ runBeforeUnload: true }));
  if (gone.now) writeFileSync(join(out, "사진", "닫은뒤_C화면.png"), gone.now);
  const rosterAfter = await C.evaluate(() => document.querySelectorAll("#roster li").length);
  await wait(10_000);
  const snapAfter = await C.evaluate(() => document.body.dataset.simCheck ?? "0:0");
  const stillTicking = (await remote.ssh(`tail -n 3 ${STATS}`, { quiet: true })).out.trim().split("\n").map((l) => JSON.parse(l)).every((l) => Date.now() - l.at < 15_000);
  row("창 닫기 (사람처럼, 나가기를 보낸다): 남은 창에서 그 몸이 사라지기까지", Number.isFinite(gone.s) ? `${gone.s.toFixed(1)}초 (바뀐 픽셀 ${gone.px}px), 남은 창의 사람 목록 ${rosterAfter}줄` : "45초 안에 사라지지 않음", `${GOLD.goneS}초 안 (바뀐 픽셀 ${GOLD.seen}px 이상)`, gone.s <= GOLD.goneS);
  row("닫은 뒤 서버는 계속 돈다 (10초 뒤)", `남은 창이 견준 snap ${snapBefore.split(":")[0]} → ${snapAfter.split(":")[0]}, 서버 1초 기록 ${stillTicking ? "이어짐" : "끊김"}`, "늘어남, 이어짐", Number(snapAfter.split(":")[0]) > Number(snapBefore.split(":")[0]) && stillTicking);
  // 참고: 갑자기 죽은 탭 (나가기를 못 보낸다)
  const E = await open(link2, "E");
  await joinRoom(E, "새봄", "#join-room", "tiger");
  await wait(2500);
  const withE = await C.screenshot({ type: "png" });
  const cdp = await E.context().newCDPSession(E);
  E.__closing = true;
  // Page.crash 는 페이지가 죽어 답이 오지 않는다: 기다리지 않고 보낸다 (처음 판은 기다리다 멈췄다)
  const crashed = await untilGone(C, withE, () => void cdp.send("Page.crash").catch(() => {}), 60);
  row("참고: 탭이 갑자기 죽으면 (CDP Page.crash) 남은 창에서 사라지기까지", Number.isFinite(crashed.s) ? `${crashed.s.toFixed(1)}초 (서버가 자리를 30초 비워 둔다)` : "60초 안에 사라지지 않음", "참고", true);
  await sheet(browser, [join(out, "사진", "A_끝.jpg"), join(out, "사진", "B_끝.jpg"), join(out, "사진", "닫기전_C화면.png"), join(out, "사진", "닫은뒤_C화면.png")], ["A 끝 (8명 30분)", "B 끝", "C: 4m 앞의 D", `C: D 가 창을 닫은 뒤 ${gone.s?.toFixed?.(1)}초`], join(out, "장면.png"), 2, 640);
  C.__closing = true;
  await C.close({ runBeforeUnload: true });
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  if (pump) clearInterval(pump);
  for (const b of bots) b.conn.close();
  await browser.close();
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify({ ...record, rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
