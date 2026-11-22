// 서울 공개 판 (기획서 5-12, docs/하네스.md 60장). 폭탄전 방 셋을 30분: 방마다 배포 빌드 실제 크롬 한 창이 첫 화면에서
// '폭탄전 방 만들기' 로 열고 (하네스 열쇠로 숨긴 방, 서버가 봇 아홉을 채운다), 가짜 사람 둘이 방 이름으로 들어와 봇과 바뀐다.
// 그래서 방마다 크롬 1 + 가짜 2 + 봇 7 = 10명. 대본 없이 봇과 함께 저절로 흐르는 판에서 크롬과 가짜는 자기 쪽 장터 줄로 걷고 보이는
// 상대를 쏜다 (bombplay.mjs 의 freeRole). 재는 것과 금은 기획서 5-12 의 '됐다' 첫 줄과 '정한 것'.
//
//   재기 서버: HS_ADDR_FILE=/tmp/hs-재기서버주소.txt HS_SITE=http://127.0.0.1:18080 node seoulopen.mjs   (testserver.mjs tunnel 이 켜진 채)
//   운영 서울: node seoulopen.mjs                    (지킴이 켜진다: 사람이 못 들어온 초나 busy 로 돌려보낸 사람이 생기면 바로 멈춘다)
//   --local: 이 맥에서 띄운 서버로 같은 판 (판 맞추기, 참고). --minutes 30, --rooms 3, --fakes 2
//
// 서버 주소, 키, 계정 번호, 하네스 열쇠는 찍지 않는다 (remote.mask, CLAUDE.md 9번).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, sheet } from "./playlive.mjs";
import { frameStats } from "./frametrace.mjs";
import { summarize } from "./lanserve.mjs";
import { startServer } from "./hudlib.mjs";
import { freeRole } from "./bombplay.mjs";
import { CHROME, FRAME_PROBE, chromeHand, sockTrace, trace } from "./chromehand.mjs";
import { listRooms, useUnlisted } from "./unlisted.mjs";
import { followStats, gapsOf } from "./statsfollow.mjs";
import { classify, stealOverlap } from "./tickcause.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const LOCAL = args.includes("--local");
const MEASURE = !LOCAL && /재기/.test(process.env.HS_ADDR_FILE ?? "");
const PROD = !LOCAL && !MEASURE;
const MINUTES = Number(opt("--minutes", 30));
const ROOMS = Number(opt("--rooms", 3));
const FAKES = Number(opt("--fakes", 2));
const LABEL = LOCAL ? "이맥" : MEASURE ? "재기서버" : "운영서울";
// 금 (기획서 5-12 의 됐다 첫 줄, 재기 전에): 다시 켜짐 0, 끊김 0, 빠진 곳 0, 33ms 넘은 1초 0, 왕복 평균 50ms 이하, 크롬 느린 1% 50fps 이상
const GOLD = { tickMs: 33, tickOver: 0, rttMean: 50, low1: 50, perRoom: 10 };
const PEOPLE = ROOMS * (1 + FAKES);
const INSTANCE = MEASURE ? "hodlstrike-measure" : "hodlstrike-game";
const SERVICE = "hodlstrike@$(cat /var/lib/hodlstrike/port)";
const TAP_REMOTE = "/tmp/hs-machinetap";
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
const out = join(makeOutDir("seoulopen"), LABEL);
mkdirSync(join(out, "사진"), { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: LOCAL ? String(value) : remote.mask(String(value)), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const record = { label: LABEL, minutes: MINUTES, rooms: ROOMS, fakes: FAKES, people: PEOPLE };

// ------------------------------------------------------------ 서버
let SITE;
let localServer = null;
let statsLocal = null;
if (LOCAL) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-seoulopen-"));
  await build(CLIENT, dist);
  statsLocal = join(out, "서버기록_이맥.jsonl");
  writeFileSync(statsLocal, "");
  const s = await startServer(ROOT, dist, statsLocal);
  localServer = s.server;
  SITE = s.base;
  onShutdown(() => localServer.exitCode == null && localServer.kill("SIGTERM"));
} else {
  SITE = remote.SITE;
  const keyed = await useUnlisted(remote);
  record.keyed = keyed;
  if (!keyed) {
    console.error("하네스 열쇠를 받지 못했다: 하네스 방이 사람의 열린 방 목록에 보이게 되므로 돌리지 않는다");
    process.exit(1);
  }
}
const WS_URL = `${SITE.replace(/^http/, "ws")}/ws`;
const svc = async (p) => (LOCAL ? "로컬" : (await remote.ssh(`systemctl show -p ${p} --value ${SERVICE}`, { quiet: true })).out.trim());
const serverNow = async () => (LOCAL ? Date.now() : Number((await remote.ssh("date +%s%3N", { quiet: true })).out.trim()));

// ------------------------------------------------------------ 지킴이 (운영): 사람이 못 들어온 초, busy 로 돌려보낸 사람
const guard = { probes: 0, failedSeconds: [], busy: [], cut: [], others: [], admitSeen: 0, stopped: null };
let harnessAdmits = 0; // 하네스가 연 방의 문턱 줄 (방마다 하나)
function onLines(lines) {
  for (const l of lines) {
    if (l.t === "admit") {
      guard.admitSeen += 1;
      if (guard.admitSeen <= harnessAdmits) {
        (record.harnessAdmit ??= []).push(l);
        continue;
      }
      // 하네스는 판 처음 셋만 연다. 그 뒤의 문턱 줄은 하네스 밖 사람이 방을 연 것
      if (l.got === null) guard.busy.push(l);
      else if (l.got < l.want) guard.cut.push(l);
      else guard.others.push(l);
      if (PROD && l.got === null) guard.stopped ??= `busy 로 돌려보낸 사람 (문턱 짐 ${l.load}, ${l.reason})`;
    }
  }
}
const follow2 = followStats(remote, { everyMs: PROD ? 10_000 : 30_000, file: join(out, "서버기록.jsonl"), local: statsLocal, onLines });
async function probeOnce() {
  guard.probes += 1;
  const sec = Math.floor(Date.now() / 1000);
  const page = await fetch(`${SITE}/`, { signal: AbortSignal.timeout(5000) })
    .then((r) => r.status)
    .catch(() => 0);
  const list = await listRooms(WS_URL, protocol.PROTOCOL, 5000);
  if (page !== 200 || !list) {
    guard.failedSeconds.push({ sec, page, list: !!list });
    if (PROD) guard.stopped ??= `사람이 못 들어온 초 (페이지 ${page}, 방 목록 ${list ? "받음" : "못 받음"})`;
  } else (record.listedSeen ??= 0), (record.listedSeen += list.filter((n) => names.includes(n)).length);
}
const protocol = await import(pathToFileURL(join(ROOT, "shared", "net", "protocol.js")).href);
const names = []; // 하네스가 연 방

// ------------------------------------------------------------ 가짜 사람 (워커 하나씩, harness/bombbot.mjs 의 대본 없는 판)
const fakes = [];
function makeFake(i, team, room) {
  const b = { i, team, id: null, room: null, retries: 0, opens: 0 };
  b.worker = new Worker(new URL("./bombbot.mjs", import.meta.url), { workerData: { i, team, where: { room }, url: WS_URL, name: `손${i}`, free: true } });
  b.worker.on("message", (m) => {
    if (m.t === "welcome") (b.id = m.id), (b.room = m.room);
    if (m.t === "status") m.open ? (b.opens += 1) : (b.retries += 1); // open 은 welcome 마다 (준비마다), retry 는 끊겨서 다시 붙음
    if (m.t === "done") b.done?.(m);
  });
  b.worker.on("error", (e) => errors.push(`가짜${i}: ${e.message}`));
  fakes.push(b);
  return b;
}
function stopFake(b) {
  b.stopped = true;
  return new Promise((res) => {
    b.done = res;
    b.worker.postMessage({ t: "stop" });
    setTimeout(() => res(null), 3000);
  });
}

// ------------------------------------------------------------ 크롬 (창마다 따로 띄운 크롬: 사람마다 자기 컴퓨터)
const errors = [];
const browsers = [];
const pages = [];
const NICKS = ["가람", "벼리", "나래", "다솜", "미르"];
async function openRoom(k) {
  const browser = await launchLive();
  browsers.push(browser);
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(FRAME_PROBE);
  await ctx.addInitScript(sockTrace);
  await ctx.addInitScript(trace);
  const page = await ctx.newPage();
  const name = "ABCDE"[k];
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(`${SITE}/`, { timeout: 60_000 });
  await page.waitForSelector("#make-bomb", { state: "visible", timeout: 60_000 });
  await page.click("#nick");
  await page.keyboard.type(NICKS[k], { delay: 120 });
  await page.click("#make-bomb");
  await page.waitForFunction(() => document.body.dataset.net === "in-room" && window.__sb.room, null, { timeout: 30_000 });
  const room = await page.evaluate(() => window.__sb.room);
  const team = await page.evaluate(() => document.body.dataset.team);
  names.push(room);
  harnessAdmits += LOCAL ? 0 : 1;
  pages.push({ page, name, room });
  if (k === 0) record.gpu = await liveGpu(page);
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 10_000 }).catch(() => {});
  // 가짜 둘: 크롬과 같은 팀 하나, 다른 팀 하나 (서버는 사람 수로 팀을 고른다, 기획서 5-4)
  for (let f = 0; f < FAKES; f++) makeFake(k * FAKES + f, f % 2 === 0 ? team : team === "wolf" ? "tiger" : "wolf", room), await wait(300);
  log(`방 ${name}: 열었다 (크롬 ${team}, 가짜 ${FAKES})`);
  return page;
}

// ------------------------------------------------------------ 판
let fromAt = null;
let toAt = null;
const frames = {};
const stop = { done: false };
let tapOn = false;
const stopTap = async () => tapOn && ((tapOn = false), await remote.ssh(`pkill -f ${TAP_REMOTE}.mjs; rm -f ${TAP_REMOTE}.mjs ${TAP_REMOTE}.jsonl`, { quiet: true }));
onShutdown(() => stopTap());
let restarts0, pid0, version0;
let hands = [];
try {
  if (!LOCAL) {
    // 시작 전: 지금 사람 수 (봇 아님). 운영은 사람이 적은 시간에만 (기획서 5-12: 0 ~ 2)
    const last = JSON.parse((await remote.ssh("tail -n 1 /var/lib/hodlstrike/stats.jsonl", { quiet: true })).out.trim() || "{}");
    record.before = { people: last.people, bots: last.bots, seats: last.seats };
    log(`시작 전 서버: 사람 ${last.people}, 봇 ${last.bots}`);
    if (PROD && !(last.people <= 2)) throw new Error(`사람이 적은 시간이 아니다 (사람 ${last.people})`);
    version0 = (await remote.ssh("readlink /opt/hodlstrike/current", { quiet: true })).out.trim().split("/").pop();
    record.version = version0;
    record.node = (await remote.ssh(`systemctl show -p ExecStart --value ${SERVICE} | grep -o 'node/v[0-9.]*' | head -1`, { quiet: true })).out.trim();
    // 서버 기계의 20ms 기록 (steal, 주 스레드 줄 선 시간): 5-9 의 (가) 와 같은 셈 (harness/machinetap.mjs)
    const tapSeconds = MINUTES * 60 + 600;
    if ((await remote.scp(join(ROOT, "harness", "machinetap.mjs"), `${TAP_REMOTE}.mjs`, { quiet: true })).code !== 0) throw new Error("기계 기록 스크립트 올리기");
    const st = await remote.ssh(`PID=$(systemctl show -p MainPID --value ${SERVICE}); setsid nohup timeout ${tapSeconds + 30} /usr/bin/node ${TAP_REMOTE}.mjs --pid $PID --out ${TAP_REMOTE}.jsonl --seconds ${tapSeconds} >/dev/null 2>&1 < /dev/null & echo 기록시작`, { quiet: true });
    if (!/기록시작/.test(st.out)) throw new Error("기계 기록 시작");
    tapOn = true;
  }
  restarts0 = await svc("NRestarts");
  pid0 = await svc("MainPID");
  fromAt = await serverNow();
  await follow2.start();
  // 지킴이: 5초마다 첫 페이지와 열린 방 목록
  const guardTimer = setInterval(() => void probeOnce(), 5000);
  onShutdown(() => clearInterval(guardTimer));
  for (let k = 0; k < ROOMS; k++) {
    if (guard.stopped) throw new Error(`지킴이가 멈춤: ${guard.stopped}`);
    await openRoom(k);
    if (k < ROOMS - 1) await wait(20_000);
  }
  // 방마다 10명 (가짜는 다음 준비에 봇과 바뀐다)
  const t0 = Date.now();
  let full = false;
  while (Date.now() - t0 < 4 * 60_000 && !guard.stopped) {
    const counts = await Promise.all(pages.map((p) => p.page.evaluate(() => ({ n: window.__sb.players.length, bots: window.__sb.players.filter((x) => x.bot).length })).catch(() => null)));
    full = counts.every((c) => c && c.n === GOLD.perRoom && c.bots === GOLD.perRoom - 1 - FAKES);
    if (full) break;
    await wait(2000);
  }
  record.fullAt = Date.now();
  log(full ? `방 ${ROOMS} 모두 10명 (크롬 1 + 가짜 ${FAKES} + 봇 ${GOLD.perRoom - 1 - FAKES})` : "방이 다 차지 않았다 (그대로 잰다)");
  const until = Date.now() + MINUTES * 60_000;
  // 5분마다 창마다 사진 한 장
  const shots = [];
  const shooter = setInterval(async () => {
    const m = Math.round((Date.now() - record.fullAt) / 60_000);
    for (const p of pages) {
      const f = join(out, "사진", `${p.name}_${String(m).padStart(2, "0")}분.jpg`);
      await p.page.screenshot({ path: f, type: "jpeg", quality: 70 }).catch(() => {});
      shots.push([f, `${p.name} ${m}분`]);
    }
    const last = follow2.st.lines.filter((l) => l.t === "tick").at(-1);
    log(`${m}분: 서버 사람 ${last?.people} 봇 ${last?.bots}, 끊김 가짜 ${fakes.reduce((a, b) => a + b.retries, 0)}, 지킴이 실패 ${guard.failedSeconds.length}, busy ${guard.busy.length}`);
  }, 5 * 60_000);
  const watcher = (async () => {
    while (!stop.done) {
      if (guard.stopped) {
        stop.done = true;
        record.guardStop = guard.stopped;
        log(`지킴이가 멈춤: ${guard.stopped}`);
      }
      await wait(1000);
    }
  })();
  hands = pages.map((p) => chromeHand(p.page, p.name, until, (frames[p.name] = []), stop, freeRole));
  const timer = wait(Math.max(0, until - Date.now())).then(() => (stop.done = true));
  await Promise.race([Promise.all(hands), timer]);
  stop.done = true;
  await Promise.all(hands);
  await watcher;
  clearInterval(shooter);
  clearInterval(guardTimer);
  toAt = await serverNow();
  record.playedMin = (Date.now() - record.fullAt) / 60_000;
  record.shots = shots;
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
  console.error(e);
}
stop.done = true;
await Promise.allSettled(hands); // 손이 멈춘 뒤에 창을 닫는다
toAt ??= await serverNow().catch(() => Date.now());
// 끝: 붙어 있던 수, 연결 기록, 닫기
const trs = {};
for (const p of pages) trs[p.name] = await p.page.evaluate(() => ({ players: window.__sb.players, socks: window.__socks ?? [] })).catch(() => null);
const fakeSnap = fakes.map((b) => ({ retries: b.retries, opens: b.opens })); // 닫기 전에 (닫는 것은 끊김이 아니다)
const dones = await Promise.all(fakes.map((b) => stopFake(b)));
const alive = dones.filter((d) => d?.open).length + pages.filter((p) => !p.page.isClosed() && trs[p.name]).length;
const restarts1 = await svc("NRestarts").catch(() => "?");
const pid1 = await svc("MainPID").catch(() => "?");
for (const p of pages) await p.page.close({ runBeforeUnload: true }).catch(() => {});
await wait(4000);
const st = await follow2.stop();
for (const b of browsers) await b.close().catch(() => {});
let taps = null;
let burst = null;
let cpuUtil = null;
if (!LOCAL) {
  const got = await remote.ssh(`cat ${TAP_REMOTE}.jsonl`, { quiet: true });
  await stopTap();
  const all = got.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const tn = new Map(all.filter((t) => t[0] === "name").map((t) => [t[1], t[2]]));
  taps = all.filter((t) => t[0] !== "name" && t[0] !== "unit" && t[0] >= fromAt - 5000 && t[0] <= toAt + 5000);
  taps.names = tn;
  taps.us = all.some((t) => t[0] === "unit" && t[1] === "us");
  writeFileSync(join(out, "기계기록.jsonl"), taps.map((t) => JSON.stringify(t)).join("\n"));
  const metric = (name, unit) => {
    const r = spawnSync("aws", ["lightsail", "get-instance-metric-data", "--region", "ap-northeast-2", "--instance-name", INSTANCE, "--metric-name", name, "--period", "60", "--start-time", new Date(fromAt - 120_000).toISOString(), "--end-time", new Date(toAt + 120_000).toISOString(), "--unit", unit, "--statistics", "Average", "Minimum", "--query", "metricData[].[timestamp,average,minimum]", "--output", "json"], { env: { ...process.env, AWS_PROFILE: "hodlstrike", AWS_PAGER: "" }, encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0) return { error: r.stderr?.match(/An error occurred \(([A-Za-z.]+)\)/)?.[1] ?? "읽지 못함" };
    return JSON.parse(r.stdout).map(([ts, avg, min]) => ({ at: new Date(ts).getTime(), pct: avg, min })).sort((a, b) => a.at - b.at);
  };
  record.lightsail = { burst: metric("BurstCapacityPercentage", "Percent"), cpuUtil: metric("CPUUtilization", "Percent"), burstTime: metric("BurstCapacityTime", "Seconds") };
  burst = Array.isArray(record.lightsail.burst) ? record.lightsail.burst : null;
  cpuUtil = Array.isArray(record.lightsail.cpuUtil) ? record.lightsail.cpuUtil : null;
}

// ------------------------------------------------------------ 셈
const full = record.fullAt ?? toAt;
const ticksAll = st.lines.filter((l) => l.t === "tick");
const lines = ticksAll.filter((l) => l.at >= full && l.at <= toAt); // 방 셋이 찬 때부터
const s = summarize(ticksAll.filter((l) => l.at >= fromAt && l.at <= toAt));
const gaps = gapsOf(ticksAll.filter((l) => l.at >= fromAt && l.at <= toAt));
record.server = { lines: lines.length, linesAll: ticksAll.length, gaps, follow: { polls: st.polls, failed: st.failed, rotations: st.rotations, switches: st.switches }, rtt: { mean: s.mean, max: s.max, pongs: s.pongs }, lost: s.lost };
record.guard = guard;
const played = record.playedMin ?? 0;
row(`판 (방 ${ROOMS}, 방마다 크롬 1 + 가짜 ${FAKES} + 봇, ${MINUTES}분)`, `${played.toFixed(1)}분${record.guardStop ? `, 지킴이가 멈춤: ${record.guardStop}` : ""}`, `${MINUTES}분`, played >= MINUTES - 0.2 && !record.guardStop);
row("서버 다시 켜짐 (같은 프로세스)", `${LOCAL ? "-" : `${restarts0} → ${restarts1}`}, 같은 프로세스 ${pid0 === pid1 ? "예" : "아니오"}, 판 넘김 ${st.switches.length}`, "같다, 예, 0", restarts0 === restarts1 && pid0 === pid1 && st.switches.length === 0);
row("1초 기록 빠진 곳 (이웃한 두 줄 사이 1.5초 넘음, 판 처음부터 끝까지)", `${gaps.length} (줄 ${ticksAll.filter((l) => l.at >= fromAt && l.at <= toAt).length}, 받기 ${st.polls}번 실패 ${st.failed}, 밀림 ${st.rotations})`, "0", gaps.length === 0 && ticksAll.length > 60);
const socks = Object.entries(trs).flatMap(([nm, t]) => (t?.socks ?? []).map((r) => ({ page: nm, ...r })));
record.sockets = socks;
const game = socks.filter((r) => r.first === "hello");
const gameEarly = game.filter((r) => r.closed !== null).length;
const fakeRetries = fakeSnap.reduce((a, b) => a + b.retries, 0);
const fakeReopen = 0; // welcome 은 준비마다 다시 온다 (다시 붙음이 아니다). 다시 붙음은 연결 모듈의 retry 만 센다
row("끊김: 서버 기록 lost, 크롬이 게임 연결을 다시 연 수, 가짜가 다시 붙은 수", `${s.lost}, ${game.length - ROOMS} (판 중에 닫힌 게임 연결 ${gameEarly}), ${fakeRetries + fakeReopen}`, "0, 0, 0", s.lost === 0 && game.length === ROOMS && gameEarly === 0 && fakeRetries + fakeReopen === 0);
row("끝까지 붙어 있는 사람", `${alive} / ${PEOPLE}`, `${PEOPLE}`, alive === PEOPLE);
// 방마다 사람과 봇 (1초 기록의 방 틱 일에 실린 수, 끝 무렵)
const lastRw = lines.filter((l) => l.roomWork).at(-1)?.roomWork ?? {};
const perRoom = names.map((n) => lastRw[n]).map((w) => (w ? `${w.people}+${w.bots}` : "없음"));
row("방마다 사람 + 봇 (끝 무렵 1초 기록)", perRoom.join(", "), `방마다 ${1 + FAKES}+${GOLD.perRoom - 1 - FAKES}`, names.length === ROOMS && names.every((n) => lastRw[n]?.people === 1 + FAKES && lastRw[n]?.bots === GOLD.perRoom - 1 - FAKES));
const over = lines.filter((l) => l.max > GOLD.tickMs);
const maxGap = lines.reduce((m, l) => Math.max(m, l.max), 0);
const w99 = lines.map((l) => l.work99).filter((v) => v != null).sort((a, b) => a - b);
const q = (a, k) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * k))] : null);
row(`서버 틱 사이가 ${GOLD.tickMs}ms 를 넘은 1초 (방 셋이 찬 때부터)`, `${over.length} / ${lines.length}초 (가장 늦은 ${maxGap.toFixed(1)}ms${over.length ? `, 넘은 때 ${over.map((l) => new Date(l.at).toISOString().slice(11, 19)).slice(0, 8).join(", ")}` : ""})`, `${GOLD.tickOver}`, lines.length > 60 && over.length === GOLD.tickOver);
row(`게임 안 왕복 평균 (크롬 ${ROOMS}와 가짜 ${ROOMS * FAKES}, 이 맥에서 ${LABEL})`, s.pongs ? `${s.mean.toFixed(1)}ms (가장 큰 ${s.max.toFixed(1)}ms, pong ${s.pongs})` : "없음", `${GOLD.rttMean}ms 이하`, s.pongs > 0 && s.mean <= GOLD.rttMean);
for (const p of pages) {
  const f = frames[p.name] ?? [];
  const fs = f.length ? frameStats(f) : null;
  record[`frames${p.name}`] = fs;
  row(`크롬 ${p.name} 프레임 (판 동안, 0단계 금)`, fs ? `평균 ${fs.fps.toFixed(1)}fps, 느린 1% ${fs.low1.toFixed(1)}fps, 가장 긴 장 ${fs.worstMs.toFixed(1)}ms (장 ${fs.frames})` : "없음", `느린 1% ${GOLD.low1}fps 이상`, !!fs && fs.low1 >= GOLD.low1 && fs.frames > played * 60 * 40);
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
if (!LOCAL) {
  row("열린 방 목록에 하네스 방이 보인 번 (5초마다 실제 사람처럼 물음)", `${record.listedSeen ?? 0} (물은 ${guard.probes}번)`, "0", (record.listedSeen ?? 0) === 0 && guard.probes > 0);
  row("지킴이: 사람이 못 들어온 초 (첫 페이지와 방 목록이 실패한 초), busy 로 돌려보낸 사람, 봇을 줄여 연 방 (하네스 밖)", `${guard.failedSeconds.length}, ${guard.busy.length}, ${guard.cut.length} (하네스 밖 새 방 ${guard.busy.length + guard.cut.length + guard.others.length})`, "0, 0 (줄인 방은 참고)", guard.failedSeconds.length === 0 && guard.busy.length === 0);
}
// 저자에게 줄 표의 참고 줄
const cpuPct = lines.length ? lines.reduce((a, l) => a + (l.cpuMs ?? 0), 0) / lines.length / 10 : null;
const cpuMax = lines.reduce((m, l) => Math.max(m, (l.cpuMs ?? 0) / 10), 0);
const last = lines.at(-1);
const seatLoad = last ? 0.08 + (last.bots ?? 0) * 0.009 + (last.people ?? 0) * 0.013 : null;
// 잰 짐: 5초 이동 평균 CPU 몫의 가장 큰 것 (문턱과 같은 셈, server/src/admit.js)
let measured5 = 0;
for (let i = 4; i < lines.length; i++) measured5 = Math.max(measured5, lines.slice(i - 4, i + 1).reduce((a, l) => a + (l.cpuMs ?? 0), 0) / 5000);
const roomOver16 = Object.fromEntries(names.map((n) => [n, lines.reduce((a, l) => a + (l.roomWork?.[n]?.over16 ?? 0), 0)]));
const roomMax = Object.fromEntries(names.map((n) => [n, lines.reduce((m, l) => Math.max(m, l.roomWork?.[n]?.max ?? 0), 0)]));
const roomTicks = Object.fromEntries(names.map((n) => [n, lines.reduce((a, l) => a + (l.roomWork?.[n]?.n ?? 0), 0)]));
record.table = { maxGap, work99Median: q(w99, 0.5), work99P99: q(w99, 0.99), cpuPct, cpuMax, seatLoad, measured5, roomOver16, roomMax, roomTicks, over33: over.length, seconds: lines.length };
row("참고: 서버 틱 일 (1초마다 99번째의 가운데값, 99번째), 방 틱 16.7ms 넘은 틱, 방마다 가장 긴 틱", `${q(w99, 0.5)?.toFixed(2)}ms, ${q(w99, 0.99)?.toFixed(2)}ms; ${names.map((n, k) => `${pages[k]?.name} ${roomOver16[n]} / ${roomTicks[n]} (가장 긴 ${roomMax[n].toFixed(1)}ms)`).join(", ")}`, "참고", true);
row("참고: 프로세스 CPU (vCPU 하나 100%) 평균과 가장 큰 1초, 문턱 짐 (셈한 짐, 잰 짐 5초 가장 큰 것, 상한 0.45)", `${cpuPct?.toFixed(1)}%, ${cpuMax.toFixed(1)}%; ${seatLoad?.toFixed(3)}, ${measured5.toFixed(3)}`, "참고", true);
const fmtM = (m) => (Array.isArray(m) ? (m.length ? `${Math.min(...m.map((x) => x.min ?? x.pct)).toFixed(1)} ~ ${Math.max(...m.map((x) => x.pct)).toFixed(1)} (처음 ${m[0].pct.toFixed(1)}, 끝 ${m.at(-1).pct.toFixed(1)})` : "점 없음") : `못 읽음 (${m?.error})`);
if (record.lightsail) row("참고: Lightsail 지표 (1분, 판 동안)", `버스트 여유 ${fmtM(record.lightsail.burst)}%, CPU 사용 ${fmtM(record.lightsail.cpuUtil)}%, 버스트 남은 시간 ${fmtM(record.lightsail.burstTime)}초`, "참고", true);
// 33ms 넘은 1초의 까닭 (기획서 5-9 의 (가))
const cls = classify(lines, { taps, burst, cpuUtil });
record.causes = cls;
const byCause = {};
for (const r of cls.rows) byCause[r.cause] = (byCause[r.cause] ?? 0) + 1;
row("참고: 33ms 넘은 1초의 까닭 (가장 긴 틱 사이마다)", cls.rows.length ? `${Object.entries(byCause).map(([k, v]) => `${k} ${v}`).join(", ")} (틱 사이 CPU 가운데값 ${cls.base?.toFixed(2)}ms${taps ? `, 기계 기록 ${taps.length}줄` : ""})` : "넘은 1초 없음", "참고", true);
// 넘은 1초마다 가장 무거운 방 틱의 나눔 (방 진행, 봇 판단과 몸, 길 찾기 수, 미리 굴리기 수 sims: 2026-11-22 더함)
const heavyParts = over.map((l) => Object.values(l.roomWork ?? {}).reduce((w, x) => (!w || (x.worst?.total ?? 0) > (w.total ?? 0) ? x.worst : w), null)).filter(Boolean);
record.heavyParts = heavyParts;
if (heavyParts.length) {
  const thinkLed = heavyParts.filter((w) => (w.think ?? 0) >= 0.5 * (w.total ?? 0));
  const avg = (xs, k) => (xs.length ? (xs.reduce((a, w) => a + (w[k] ?? 0), 0) / xs.length).toFixed(1) : "-");
  row("참고: 33ms 넘은 1초의 가장 무거운 방 틱 (판단과 몸이 절반 넘는 것, 그 틱의 길 찾기와 미리 굴리기 평균)", `${thinkLed.length} / ${heavyParts.length} (판단과 몸 평균 ${avg(thinkLed, "think")}ms, 길 찾기 ${avg(thinkLed, "route")}번, 미리 굴리기 ${thinkLed.some((w) => w.sims != null) ? avg(thinkLed, "sims") : "기록에 없음"}번)`, "참고", true);
}
const ov = stealOverlap(taps, lines);
record.stealOverlap = ov;
if (ov) row("참고: steal 과 느린 틱 사이 (앞뒤 1초)", `steal 10ms 넘은 1초 ${ov.stealSecs10} (분 정각 00 ~ 03초 ${ov.stealAtMinuteTop}), 25ms 넘은 틱 사이가 든 1초 ${ov.slowSecs} 가운데 steal 과 겹침 ${ov.slowSecsWithSteal}, 판 전체 steal ${ov.stealTotalMs}ms / ${ov.seconds.toFixed(0)}초`, "참고", true);
const f1 = (v, d = 1) => (v == null ? "-" : Number(v).toFixed(d));
writeFileSync(
  join(out, "근거.md"),
  (LOCAL ? (x) => x : remote.mask)(
    [
      `# 33ms 넘은 1초의 까닭 (${LABEL}, ${new Date(full).toISOString()} 부터)`,
      "",
      `틱 사이 CPU 가운데값 ${f1(cls.base, 2)}ms. X = 틱 사이 - 16.67, U = 그 사이 CPU - 가운데값, S = 그 창의 steal (CPU 마다 큰 것), Q = 주 스레드가 줄 서서 기다린 시간.`,
      "",
      "| 시각 (UTC) | 분 안의 초 | 틱 사이 ms | X | 그 사이 CPU | U | 앞 틱 계산 (CPU) | GC (종류) | steal S | 줄 선 Q | 버스트 여유 % | 까닭 |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|",
      ...cls.rows.map((r) => `| ${r.utc ?? "-"} | ${f1(r.secOfMinute, 2)} | ${f1(r.gap)} | ${f1(r.X)} | ${f1(r.gapCpu, 2)} | ${f1(r.U, 2)} | ${f1(r.prevWork, 2)} (${f1(r.prevWorkCpu, 2)}) | ${f1(r.gc)} (${r.gcKinds ?? "-"}) | ${f1(r.S, 0)} | ${f1(r.Q)} | ${f1(r.burst)} | ${r.cause} |`),
      "",
    ].join("\n"),
  ),
);
if (record.shots?.length) {
  const b = await launchLive();
  await sheet(b, record.shots.map((x) => x[0]), record.shots.map((x) => x[1]), join(out, "판장면.png"), ROOMS, 420).catch(() => {});
  await b.close();
}
record.chrome = CHROME;
record.over = over.map((l) => ({ at: l.at, max: l.max, cause: l.cause, gc: l.gc, cpuMs: l.cpuMs, slow: l.slow }));
writeFileSync(join(out, "결과.json"), (LOCAL ? (x) => x : remote.mask)(JSON.stringify({ ...record, rows }, null, 1)));
if (localServer?.exitCode == null) localServer?.kill("SIGTERM");
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`기록: ${relative(ROOT, out)}/ (판장면.png 를 사람이 연다)`);
exitWith(rows.filter((r) => r.gold !== "참고").every((r) => r.ok) ? 0 : 1);
