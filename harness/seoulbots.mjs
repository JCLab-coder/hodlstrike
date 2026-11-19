// 서울의 봇 방 틱 일 (기획서 5-7 둘째 지시, docs/하네스.md 54장).
// 지난 서울 견줌에서 사람 하나와 봇 아홉인 방이 둘 함께 돌 때 틱 일이 20 ~ 34ms 까지 튀었다. 같은 꼴을 만든다: 가짜 사람 하나가
// 첫 화면의 '폭탄전 방 만들기' 와 같은 hello (bots) 로 방을 열면 서버가 봇 아홉을 채운다. 그런 방 둘을 함께 MINUTES 분 돌리고,
// 서버의 1초 기록(--stats, 배포 서버도 늘 켜 둔다)에서 방마다 틱 일(roomWork: 99번째, 가장 긴 것, 8ms 와 16.7ms 를 넘은 틱 수, 가장 긴
// 틱의 나눔)과 서버 틱 사이를 읽는다. 가짜 사람은 사람의 화면처럼 60Hz 로 입력을 보낸다 (걷다 서다, 둘레를 본다. 쏘지 않는다).
//
//   cd harness && npm run seoulbots -- --local           # 이 맥 (배포처럼 시험 자리 길 없이 띄운 서버)
//   cd harness && npm run seoulbots                      # 서울 게임 서버 (배포한 판)
//   --minutes 10, --label 이름, --root <다른 작업 사본> (이 맥 판만)
//   --people 10: 봇 없이 가짜 사람 열이 든 방 둘 (기획서 5-8 의 서울 틱 일. 모두 사람이라 벽 너머 정보 막기가 거르는 짝이 가장 많다)
//   33ms 넘은 1초의 까닭 가르기 (기획서 5-9 의 (가), docs/하네스.md 57장, harness/tickcause.mjs): 서울 판은 판 동안 서버 기계에서
//   machinetap.mjs (20ms 마다 steal 과 주 스레드의 줄 선 시간) 를 돌리고 Lightsail 의 CPU 와 버스트 지표를 받아, 넘은 1초마다 코드 탓,
//   기계 탓 (steal), 기계 안 다른 일, 가르지 못함으로 가르고 근거 표 (근거.md) 를 남긴다. --no-machine 이면 기계 기록 없이.
//   셈이 가르는지 보는 이 맥 판: --local --slowtick (5초마다 한 틱을 40ms 붙잡는다, 모두 코드 탓이어야), --local --stop-test (7초마다 서버
//   프로세스를 40ms SIGSTOP, 하나도 코드 탓이 아니어야)
//
// 서버 주소와 키는 찍지 않는다 (remote.mask, CLAUDE.md 9번).

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";
import { classify, stealOverlap } from "./tickcause.mjs";
import { spawnSync } from "node:child_process";
import { listRooms, useUnlisted } from "./unlisted.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const LOCAL = args.includes("--local");
const SRC = resolve(opt("--root", ROOT));
const MINUTES = Number(opt("--minutes", 10));
const LABEL = opt("--label", LOCAL ? "이맥" : "서울");
const ROOMS = Number(opt("--rooms", 2)); // 방 수 (문턱 표, harness/loadtable.mjs)
const PEOPLE = Number(opt("--people", 1)); // 방마다 가짜 사람 수 (1 이면 봇 아홉이 채운다)
const SLOWTICK = LOCAL && args.includes("--slowtick");
const STOPTEST = LOCAL && args.includes("--stop-test");
const MACHINE = !LOCAL && !args.includes("--no-machine");
// --admit: 서버의 문턱 (server/src/admit.js, 기획서 5-9) 을 본다. 방을 서버가 감당할 만큼보다 많이 열어, 넘친 방은 busy 로 돌려보내고
// 줄인 방도 봇 3 이상인지 ('방에 봇이 찼다' 대신). 받은 방들의 틱은 아래 줄들이 그대로 잰다
const ADMIT = args.includes("--admit");
const INSTANCE = process.env.HS_INSTANCE ?? "hodlstrike-game"; // Lightsail 인스턴스 이름 (docs/배포.md). 지표의 값만 받는다
const TAP_REMOTE = "/tmp/hs-machinetap";
// 금 (기획서 5-7 둘째 지시의 됐다, 재기 전에): 방 하나의 틱 일 99번째 8ms 이하 (5-5), 서버 틱 사이 33ms 넘은 1초 0
const GOLD = { roomP99: 8, tickMs: 33, tickOver: 0 };
const SERVICE = "hodlstrike@$(cat /var/lib/hodlstrike/port)"; // 지금 판의 포트 (server/deploy/switch.sh, 2026-11-19)
const STATS_REMOTE = "/var/lib/hodlstrike/stats.jsonl";
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
const KEYED = !LOCAL && (await useUnlisted(remote));
if (!LOCAL) void 0; // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
const protocol = await import(pathToFileURL(join(SRC, "shared", "net", "protocol.js")).href);

const out = join(makeOutDir("seoulbots"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: remote.mask(String(value)), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ------------------------------------------------------------ 서버
let url;
let statsLocal = null;
let server = null;
if (LOCAL) {
  statsLocal = join(out, "서버기록.jsonl");
  writeFileSync(statsLocal, "");
  const pre = SLOWTICK ? ["--import", join(ROOT, "harness", "slowtick.mjs")] : [];
  server = spawn(process.execPath, [...pre, join(SRC, "server", "src", "main.js"), "--stats", statsLocal], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1", HODL_SLOW_TICK_MS: "40", HODL_SLOW_TICK_EVERY_S: "5" }, stdio: ["ignore", "pipe", "inherit"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 30초 안에 듣기 시작하지 않았다")), 30_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
    server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
  });
  url = `ws://127.0.0.1:${port}/ws`;
} else url = remote.gameUrl();
const readStats = async () => (LOCAL ? readFileSync(statsLocal, "utf8") : (await remote.ssh(`cat ${STATS_REMOTE}.1 ${STATS_REMOTE} 2>/dev/null`, { quiet: true })).out).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const serverNow = async () => (LOCAL ? Date.now() : Number((await remote.ssh("date +%s%3N", { quiet: true })).out.trim()));
const svc = async (p) => (LOCAL ? "로컬" : (await remote.ssh(`systemctl show -p ${p} --value ${SERVICE}`, { quiet: true })).out.trim());

// ------------------------------------------------------------ 가짜 사람 (방마다 하나)
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
const people = [];
function person(i, room = null) {
  const p = { i, ws: new WebSocket(url), welcome: null, room: null, seq: 0, closed: false, roster: null, rounds: 0, lead: !room };
  // --people 1: 첫 화면의 '폭탄전 방 만들기' 와 같은 hello (봇이 채운다). 그 밖: 첫 사람이 봇 없이 열고 나머지는 방 이름으로 들어간다
  const hello = room ? { room } : PEOPLE > 1 ? { create: true, mode: "bomb" } : { create: true, mode: "bomb", bots: true };
  p.ws.onopen = () => p.ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name: `틱재기${i}`, ...hello }));
  p.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome") (p.welcome = m), (p.room = m.room);
    else if (m.t === "error") p.error = m.code;
    else if (m.t === "roster") p.roster = m.players;
    else if (m.t === "round" && m.phase === "fight") p.rounds += 1;
    else if (m.t === "ping") p.ws.send(JSON.stringify({ t: "pong", n: m.n }));
  };
  p.ws.onclose = () => (p.closed = true);
  p.ws.onerror = () => {};
  people.push(p);
  return p;
}
const T0 = performance.now();
let ticks = 0;
const pump = setInterval(() => {
  const due = Math.floor(((performance.now() - T0) / 1000) * 60);
  while (ticks < due) {
    ticks += 1;
    for (const p of people) {
      if (!p.welcome || p.ws.readyState !== WebSocket.OPEN) continue;
      // 4초 걷고 2초 서며 천천히 둘레를 본다
      const phase = (ticks + p.i * 97) % 360;
      const input = { ...NEUTRAL, forward: phase < 240, yaw: ((ticks + p.i * 500) * 0.004) % (Math.PI * 2), pitch: 0 };
      p.ws.send(JSON.stringify({ t: "input", seq: p.seq++, input: protocol.wireInput(input) }));
    }
  }
}, 4);
onShutdown(() => clearInterval(pump));

const record = { local: LOCAL, minutes: MINUTES, label: LABEL, slowtick: SLOWTICK, stopTest: STOPTEST, machine: MACHINE };
let fromAt;
let toAt;
// 일부러 만든 기계 멈춤 (이 맥): 서버 프로세스를 7초마다 40ms 멈춘다
let stopTimer = null;
if (STOPTEST)
  stopTimer = setInterval(() => {
    if (server?.exitCode != null) return;
    server.kill("SIGSTOP");
    const t = performance.now();
    while (performance.now() - t < 40);
    server.kill("SIGCONT");
  }, 7000);
onShutdown(() => {
  clearInterval(stopTimer);
  if (server?.exitCode == null) server?.kill("SIGCONT");
});
const tapSeconds = MINUTES * 60 + 90;
const stopTap = async () => MACHINE && (await remote.ssh(`pkill -f ${TAP_REMOTE}.mjs; rm -f ${TAP_REMOTE}.mjs ${TAP_REMOTE}.jsonl`, { quiet: true }));
if (MACHINE) onShutdown(() => stopTap());
try {
  record.service = { active: await svc("ActiveState"), restartsBefore: await svc("NRestarts") };
  if (MACHINE) {
    if ((await remote.scp(join(ROOT, "harness", "machinetap.mjs"), `${TAP_REMOTE}.mjs`, { quiet: true })).code !== 0) throw new Error("기계 기록 스크립트 올리기");
    const st = await remote.ssh(`PID=$(systemctl show -p MainPID --value ${SERVICE}); setsid nohup timeout ${tapSeconds + 30} /usr/bin/node ${TAP_REMOTE}.mjs --pid $PID --out ${TAP_REMOTE}.jsonl --seconds ${tapSeconds} >/dev/null 2>&1 < /dev/null & echo 기록시작`, { quiet: true });
    if (!/기록시작/.test(st.out)) throw new Error("기계 기록 시작");
    log("서버 기계 기록 시작 (20ms 마다 steal, 줄 선 시간)");
  }
  fromAt = await serverNow();
  for (let i = 0; i < ROOMS; i++) {
    const lead = person(i * PEOPLE + 1);
    if (PEOPLE > 1) {
      const t = performance.now() + 10_000;
      while (performance.now() < t && !lead.room) await wait(50);
      for (let k = 1; k < PEOPLE; k++) person(i * PEOPLE + 1 + k, lead.room), await wait(150);
    }
  }
  const until = performance.now() + 20_000;
  while (performance.now() < until && !people.every((p) => p.roster || p.error)) await wait(100);
  for (const p of people.filter((x) => x.lead)) log(`방 ${p.i}: ${p.welcome ? "들어감" : `못 들어감${p.error ? ` (${p.error})` : ""}`}, 명단 ${p.roster?.length ?? 0} (봇 ${(p.roster ?? []).filter((x) => x.bot).length})`);
  const endAt = performance.now() + MINUTES * 60_000;
  record.listed = { asks: 0, seen: 0, failed: 0 };
  while (performance.now() < endAt) {
    await wait(30_000);
    // 실제 사람처럼 열린 방 목록을 묻는다: 하네스가 연 방이 보이면 안 된다 (2026-11-19 감독 지시)
    const listed = await listRooms(url, protocol.PROTOCOL);
    record.listed.asks += 1;
    if (!listed) record.listed.failed += 1;
    else record.listed.seen += listed.filter((n) => people.some((p) => p.room === n)).length;
    log(`${Math.round((MINUTES * 60_000 - (endAt - performance.now())) / 1000)}초, 라운드 ${people.filter((p) => p.lead).map((p) => p.rounds).join(", ")}, 끊김 ${people.filter((p) => p.closed).length}`);
  }
  toAt = await serverNow();
  record.service.restartsAfter = await svc("NRestarts");
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
  console.error(e);
} finally {
  clearInterval(pump);
  clearInterval(stopTimer);
  for (const p of people) p.ws.close();
}
await wait(2500);
// 기계 기록 받기와 지우기, Lightsail 지표 (값만)
let taps = null;
let burst = null;
let cpuUtil = null;
if (MACHINE) {
  const got = await remote.ssh(`cat ${TAP_REMOTE}.jsonl`, { quiet: true });
  await stopTap();
  const all = got.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const names = new Map(all.filter((t) => t[0] === "name").map((t) => [t[1], t[2]]));
  taps = all.filter((t) => t[0] !== "name" && t[0] !== "unit" && t[0] >= fromAt - 5000 && t[0] <= (toAt ?? Infinity) + 5000);
  taps.names = names;
  taps.us = all.some((t) => t[0] === "unit" && t[1] === "us");
  record.threadNames = Object.fromEntries(names);
  writeFileSync(join(out, "기계기록.jsonl"), taps.map((t) => JSON.stringify(t)).join("\n"));
  const metric = (name, unit) => {
    const r = spawnSync("aws", ["lightsail", "get-instance-metric-data", "--region", "ap-northeast-2", "--instance-name", INSTANCE, "--metric-name", name, "--period", "60", "--start-time", new Date(fromAt - 120_000).toISOString(), "--end-time", new Date((toAt ?? Date.now()) + 120_000).toISOString(), "--unit", unit, "--statistics", "Average", "Minimum", "--query", "metricData[].[timestamp,average,minimum]", "--output", "json"], { env: { ...process.env, AWS_PROFILE: "hodlstrike", AWS_PAGER: "" }, encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0) return { error: r.stderr?.match(/An error occurred \(([A-Za-z.]+)\)/)?.[1] ?? "읽지 못함" };
    return JSON.parse(r.stdout).map(([ts, avg, min]) => ({ at: new Date(ts).getTime(), pct: avg, min })).sort((a, b) => a.at - b.at);
  };
  const b = metric("BurstCapacityPercentage", "Percent");
  const c = metric("CPUUtilization", "Percent");
  const bt = metric("BurstCapacityTime", "Seconds");
  record.lightsail = { burst: b, cpuUtil: c, burstTime: bt };
  burst = Array.isArray(b) ? b : null;
  cpuUtil = Array.isArray(c) ? c : null;
}

// ------------------------------------------------------------ 서버 기록 읽기
const lines = (await readStats()).filter((l) => l.t === "tick" && l.at >= fromAt + 5000 && l.at <= toAt);
const names = new Set(people.map((p) => p.room).filter(Boolean));
const leads = people.filter((p) => p.lead);
const per = {}; // 방 → 1초 줄들
for (const l of lines) for (const [name, w] of Object.entries(l.roomWork ?? {})) if (names.has(name)) (per[name] ??= []).push({ at: l.at, ...w });
record.lines = lines.length;
record.rooms = {};
const fmt = (v) => (v == null ? "-" : v.toFixed(2));
const measured = lines.some((l) => l.roomWork);
let worstRoom = null;
for (const name of names) {
  const L = per[name] ?? [];
  const n = L.reduce((s, x) => s + x.n, 0);
  const over8 = L.reduce((s, x) => s + (x.over8 ?? 0), 0);
  const over16 = L.reduce((s, x) => s + (x.over16 ?? 0), 0);
  const p99s = L.map((x) => x.p99).sort((a, b) => a - b);
  const worst = L.reduce((w, x) => (!w || x.max > w.max ? x : w), null);
  record.rooms[name] = { seconds: L.length, ticks: n, over8, over16, p99Median: p99s[Math.floor(p99s.length / 2)] ?? null, p99Max: p99s.at(-1) ?? null, worst, people: L.at(-1)?.people, bots: L.at(-1)?.bots };
  if (!worstRoom || (worst?.max ?? 0) > (worstRoom.worst?.max ?? 0)) worstRoom = { name, worst };
}
const roomsList = Object.values(record.rooms);
const allTicks = roomsList.reduce((s, r) => s + r.ticks, 0);
const allOver8 = roomsList.reduce((s, r) => s + r.over8, 0);
// 99번째 백분위가 8ms 이하 = 8ms 를 넘은 틱이 1% 이하 (방마다)
const okRooms = roomsList.length === ROOMS && roomsList.every((r) => r.ticks > 0 && r.over8 <= r.ticks * 0.01);
row(
  `방 하나의 틱 일 99번째 백분위 (방 ${ROOMS}, ${PEOPLE > 1 ? `가짜 사람 ${PEOPLE}` : "사람 하나 + 봇 아홉"}, ${MINUTES}분, 8ms 를 넘은 틱이 1% 이하인가)`,
  measured ? roomsList.map((r) => `${r.people}+${r.bots}: 8ms 넘은 틱 ${r.over8} / ${r.ticks} (${((r.over8 / Math.max(1, r.ticks)) * 100).toFixed(2)}%), 16.7ms 넘은 ${r.over16}, 1초마다 99번째 가운데값 ${fmt(r.p99Median)}ms 가장 큰 ${fmt(r.p99Max)}ms, 가장 긴 틱 ${fmt(r.worst?.max)}ms`).join("; ") || "방 없음" : "못 잼 (1초 기록에 방마다 틱 일이 없다)",
  `${GOLD.roomP99}ms 이하`,
  measured && okRooms,
);
const over = lines.filter((l) => l.max > GOLD.tickMs);
const maxGap = lines.reduce((m, l) => Math.max(m, l.max), 0);
const work99 = lines.map((l) => l.work99).filter((v) => v != null).sort((a, b) => a - b);
row(`서버 틱 사이가 ${GOLD.tickMs}ms 를 넘은 1초`, `${over.length} / ${lines.length}초 (가장 늦은 ${maxGap.toFixed(1)}ms, 서버 전체 틱 일 1초마다 99번째 가운데값 ${work99.length ? work99[Math.floor(work99.length / 2)].toFixed(2) : "-"}ms, 가장 긴 틱 일 ${lines.reduce((m, l) => Math.max(m, l.work), 0).toFixed(1)}ms)`, `${GOLD.tickOver}`, lines.length > 30 && over.length === GOLD.tickOver);
if (!LOCAL) row("열린 방 목록에 하네스가 연 방이 보인 번 (30초마다 실제 사람처럼 물음)", `${record.listed?.seen ?? "-"} (물은 ${record.listed?.asks ?? 0}번, 못 받은 ${record.listed?.failed ?? 0}번, 열쇠 ${KEYED ? "있음" : "없음"})`, "0, 물은 번 모두 받음", record.listed?.asks > 0 && record.listed.failed === 0 && record.listed.seen === 0);
row("서버 다시 켜짐", `${record.service.restartsBefore ?? "-"} → ${record.service.restartsAfter ?? "-"}`, "같다", LOCAL || record.service.restartsBefore === record.service.restartsAfter);
if (ADMIT) {
  const got = leads.map((p) => (p.roster ? (p.roster ?? []).filter((x) => x.bot).length : null));
  const busy = leads.filter((p) => p.error === "busy").length;
  const firstNine = got.findIndex((b) => b !== 9);
  row(
    "문턱: 방마다 받은 봇 (차례대로, busy 는 돌려보냄)",
    leads.map((p, k) => (got[k] !== null ? `${got[k]}` : p.error ?? "없음")).join(", "),
    "앞 방들은 9, 줄인 방은 3 이상, 넘친 방은 busy (1 이상)",
    busy >= 1 && firstNine > 0 && got.every((b, k) => (b === null ? leads[k].error === "busy" : b >= 3)) && got.slice(0, firstNine).every((b) => b === 9),
  );
} else row(PEOPLE > 1 ? "방에 사람이 찼다" : "방에 봇이 찼다", leads.map((p) => `${p.roster?.length ?? 0} (봇 ${(p.roster ?? []).filter((x) => x.bot).length})`).join(", "), PEOPLE > 1 ? `방마다 ${PEOPLE} (봇 0)` : "방마다 10 (봇 9)", leads.every((p) => p.roster?.length === (PEOPLE > 1 ? PEOPLE : 10)));
// 가장 긴 틱의 나눔 (참고): 방 진행, 봇 (세상 만들기, 감각, 판단과 몸), 길 찾기와 시선 셈 부른 수
if (worstRoom?.worst?.worst) {
  const w = worstRoom.worst.worst;
  row("가장 긴 방 틱의 나눔 (참고)", `${fmt(w.total)}ms = 방 진행 ${fmt(w.room)} (sim ${fmt(w.sim)}, 판정 ${fmt(w.judge)}, 라운드 ${fmt(w.rounds)}, snap ${fmt(w.snap)}${w.sight != null ? ` 가운데 막기 ${fmt(w.sight)}` : ""}) + 봇 ${fmt(w.bots)} (세상 ${fmt(w.world)}, 감각 ${fmt(w.sense)}, 판단과 몸 ${fmt(w.think)}, 길 찾기 ${w.route ?? "-"}번, 시선 ${w.line ?? "-"}번), 상태 ${w.phase}, 틱 ${w.tick}`, "참고", true);
}
// 16.7ms 넘은 틱의 나눔 (1초마다 가장 긴 틱 가운데 16.7ms 를 넘은 것들, 참고)
const big = Object.values(per).flat().filter((x) => x.max > 1000 / 60).map((x) => x.worst);
record.bigTicks = big;
if (big.length) {
  const sum = (k) => big.reduce((s, w) => s + (w[k] ?? 0), 0) / big.length;
  row("16.7ms 넘은 1초 가장 긴 틱의 나눔 평균 (참고)", `${big.length}개: 방 진행 ${fmt(sum("room"))}, 세상 ${fmt(sum("world"))}, 감각 ${fmt(sum("sense"))}, 판단과 몸 ${fmt(sum("think"))}ms, 길 찾기 ${sum("route").toFixed(1)}번, 시선 ${sum("line").toFixed(0)}번, 상태 ${[...new Set(big.map((w) => w.phase))].join(",")}`, "참고", true);
}
// 서버 전체 요약 (문턱 표, harness/loadtable.mjs): 1초마다 틱 일 99번째의 가운데값과 99번째, 8ms 넘은 틱 몫, CPU 몫 (vCPU 하나 = 100%)
{
  const w99 = lines.map((l) => l.work99).filter((v) => v != null).sort((a, b) => a - b);
  const q = (a, k) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * k))] : null);
  const allRooms = Object.values(per).flat();
  const nTicks = allRooms.reduce((a, x) => a + x.n, 0);
  record.server = {
    seconds: lines.length,
    work99Median: q(w99, 0.5),
    work99P99: q(w99, 0.99),
    over33: over.length,
    maxGap,
    cpuPct: lines.length ? lines.reduce((a, l) => a + (l.cpuMs ?? 0), 0) / lines.length / 10 : null,
    roomTickOver8: nTicks ? allRooms.reduce((a, x) => a + (x.over8 ?? 0), 0) / nTicks : null,
    bots: Object.values(record.rooms).reduce((a, r) => a + (r.bots ?? 0), 0),
    people: Object.values(record.rooms).reduce((a, r) => a + (r.people ?? 0), 0),
  };
}
record.over = over.map((l) => ({ at: l.at, max: l.max, cause: l.cause, gc: l.gc, cpuMs: l.cpuMs, slow: l.slow }));
// 33ms 넘은 1초의 까닭 (기획서 5-9 의 (가))
const cls = classify(lines, { taps, burst, cpuUtil });
record.causes = cls;
const kinds = (k) => cls.rows.filter((r) => r.kind === k).length;
const byCause = {};
for (const r of cls.rows) byCause[r.cause] = (byCause[r.cause] ?? 0) + 1;
const measuredCpu = lines.some((l) => l.slow !== undefined);
row(
  "33ms 넘은 1초의 까닭 (가장 긴 틱 사이마다, 판단 근거)",
  !measuredCpu ? "못 잼 (서버 기록에 틱 사이 CPU 가 없다: 이 판의 서버가 5-9 전 판)" : cls.rows.length ? `${Object.entries(byCause).map(([k, v]) => `${k} ${v}`).join(", ")} (틱 사이 CPU 가운데값 ${cls.base?.toFixed(2)}ms${taps ? `, 기계 기록 ${taps.length}줄` : ""})` : "넘은 1초 없음",
  SLOWTICK ? "모두 코드 탓" : STOPTEST ? "코드 탓 0" : "참고 (판가름은 기획서 5-9)",
  !measuredCpu ? false : SLOWTICK ? cls.rows.length > 0 && kinds("code") === cls.rows.length : STOPTEST ? cls.rows.length > 0 && kinds("code") === 0 : true,
);
const ov = stealOverlap(taps, lines);
record.stealOverlap = ov;
if (ov) row("steal 과 느린 틱 사이가 같은 때 (앞뒤 1초)", `steal 10ms 넘은 1초 ${ov.stealSecs10} (그 가운데 25ms 넘은 틱 사이와 겹침 ${ov.stealSecs10WithSlow}, 분 정각 00 ~ 03초 ${ov.stealAtMinuteTop}), 25ms 넘은 틱 사이가 든 1초 ${ov.slowSecs} 가운데 steal 과 겹침 ${ov.slowSecsWithSteal}, 33ms 넘은 ${ov.overSecs} 가운데 ${ov.overSecsWithSteal}, 판 전체 steal ${ov.stealTotalMs}ms / ${ov.seconds.toFixed(0)}초`, "참고", true);
if (record.lightsail) {
  const fmtM = (m) => (Array.isArray(m) ? (m.length ? `${Math.min(...m.map((x) => x.min ?? x.pct)).toFixed(1)} ~ ${Math.max(...m.map((x) => x.pct)).toFixed(1)}` : "점 없음") : `못 읽음 (${m.error})`);
  row("Lightsail 지표 (1분, 판 동안)", `버스트 여유 ${fmtM(record.lightsail.burst)}%, CPU 사용 ${fmtM(record.lightsail.cpuUtil)}%, 버스트 남은 시간 ${fmtM(record.lightsail.burstTime)}초`, "참고", true);
}
// 근거 표 (사람이 읽는다): 넘은 1초마다
const f1 = (v, d = 1) => (v == null ? "-" : Number(v).toFixed(d));
const md = [
  `# 33ms 넘은 1초의 까닭 (${LABEL}, ${new Date(fromAt).toISOString()} 부터 ${MINUTES}분)`,
  "",
  `틱 사이 CPU 가운데값 ${f1(cls.base, 2)}ms. X = 틱 사이 - 16.67, U = 그 사이 CPU - 가운데값, S = 그 창의 steal (CPU 마다 큰 것), Q = 주 스레드가 줄 서서 기다린 시간.`,
  "",
  "| 시각 (UTC) | 분 안의 초 | 틱 사이 ms | X | 그 사이 CPU | U | 앞 틱 계산 (CPU) | 깨어남 늦음 | GC (종류) | steal S (CPU마다) | 줄 선 Q | 스레드마다 돈 시간 ms | 버스트 여유 % | CPU 사용 % | 까닭 |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...cls.rows.map((r) => `| ${r.utc ?? "-"} | ${f1(r.secOfMinute, 2)} | ${f1(r.gap)} | ${f1(r.X)} | ${f1(r.gapCpu, 2)} | ${f1(r.U, 2)} | ${f1(r.prevWork, 2)} (${f1(r.prevWorkCpu, 2)}) | ${f1(r.late)} | ${f1(r.gc)} (${r.gcKinds ?? "-"}) | ${f1(r.S, 0)} (${r.steal ? r.steal.join(", ") : "-"}) | ${f1(r.Q)} | ${r.threads ? Object.entries(r.threads).filter(([, v]) => v >= 0.5).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", ") : "-"} | ${f1(r.burst)} | ${f1(r.cpuUtil)} | ${r.cause} |`),
  "",
];
writeFileSync(join(out, "근거.md"), remote.mask(md.join("\n")));
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify({ ...record, rows, per }, null, 1)));
if (server && server.exitCode == null) server.kill("SIGTERM");
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
