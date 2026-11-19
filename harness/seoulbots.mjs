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
//
// 서버 주소와 키는 찍지 않는다 (remote.mask, CLAUDE.md 9번).

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const LOCAL = args.includes("--local");
const SRC = resolve(opt("--root", ROOT));
const MINUTES = Number(opt("--minutes", 10));
const LABEL = opt("--label", LOCAL ? "이맥" : "서울");
const ROOMS = 2;
const PEOPLE = Number(opt("--people", 1)); // 방마다 가짜 사람 수 (1 이면 봇 아홉이 채운다)
// 금 (기획서 5-7 둘째 지시의 됐다, 재기 전에): 방 하나의 틱 일 99번째 8ms 이하 (5-5), 서버 틱 사이 33ms 넘은 1초 0
const GOLD = { roomP99: 8, tickMs: 33, tickOver: 0 };
const SERVICE = "hodlstrike";
const STATS_REMOTE = "/var/lib/hodlstrike/stats.jsonl";
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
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
  server = spawn(process.execPath, [join(SRC, "server", "src", "main.js"), "--stats", statsLocal], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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

const record = { local: LOCAL, minutes: MINUTES, label: LABEL };
let fromAt;
let toAt;
try {
  record.service = { active: await svc("ActiveState"), restartsBefore: await svc("NRestarts") };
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
  while (performance.now() < until && !people.every((p) => p.roster)) await wait(100);
  for (const p of people.filter((x) => x.lead)) log(`방 ${p.i}: ${p.welcome ? "들어감" : "못 들어감"}, 명단 ${p.roster?.length ?? 0} (봇 ${(p.roster ?? []).filter((x) => x.bot).length})`);
  const endAt = performance.now() + MINUTES * 60_000;
  while (performance.now() < endAt) {
    await wait(30_000);
    log(`${Math.round((MINUTES * 60_000 - (endAt - performance.now())) / 1000)}초, 라운드 ${people.filter((p) => p.lead).map((p) => p.rounds).join(", ")}, 끊김 ${people.filter((p) => p.closed).length}`);
  }
  toAt = await serverNow();
  record.service.restartsAfter = await svc("NRestarts");
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
  console.error(e);
} finally {
  clearInterval(pump);
  for (const p of people) p.ws.close();
}
await wait(2500);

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
row("서버 다시 켜짐", `${record.service.restartsBefore ?? "-"} → ${record.service.restartsAfter ?? "-"}`, "같다", LOCAL || record.service.restartsBefore === record.service.restartsAfter);
row(PEOPLE > 1 ? "방에 사람이 찼다" : "방에 봇이 찼다", leads.map((p) => `${p.roster?.length ?? 0} (봇 ${(p.roster ?? []).filter((x) => x.bot).length})`).join(", "), PEOPLE > 1 ? `방마다 ${PEOPLE} (봇 0)` : "방마다 10 (봇 9)", leads.every((p) => p.roster?.length === (PEOPLE > 1 ? PEOPLE : 10)));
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
record.over = over.map((l) => ({ at: l.at, max: l.max, cause: l.cause, gc: l.gc, cpuMs: l.cpuMs }));
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify({ ...record, rows, per }, null, 1)));
if (server && server.exitCode == null) server.kill("SIGTERM");
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
