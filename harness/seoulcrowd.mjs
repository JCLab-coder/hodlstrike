// 모르는 사람 20명의 시간 (기획서 5-12 의 (사람) 줄, docs/하네스.md 60장). 사람이 모이는 일은 저자가 한다. 이 하네스는 그 시간을 잰다.
// 운영 서버의 1초 기록은 8MB 마다 밀려 나가므로 (harness/statsfollow.mjs) 그 시간 동안 1분마다 새 줄을 이 맥으로 받아 쌓고,
// 끝에 (Ctrl+C 또는 --hours 가 지나면) 아래를 낸다. 10분마다 중간 표도 낸다.
//  - 같은 시각 사람 (봇 아님, 1초 기록의 people) 의 가장 많은 수와 그 시각, 그때 사람이 든 방 수 (방 틱 일의 people 이 1 이상)
//  - 사람 20 이상인 초, 그 가운데 사람이 든 방 2 이상인 초
//  - 다시 켜짐: 서비스 NRestarts 와 프로세스 번호 (1분마다 봄), 판 넘김 (stats.jsonl 이 다른 판을 가리킴)
//  - 1초 기록 빠진 곳 (이웃한 두 줄 사이 1.5초 넘음)
//
//   cd harness && node seoulcrowd.mjs --watch [--hours 3]                 # 공개 시간 동안 켜 둔다
//   cd harness && node seoulcrowd.mjs --file <받은 서버기록.jsonl> [--from 2026-11-29T11:00 --to ...]   # 받은 기록으로 다시 셈
//   cd harness && node seoulcrowd.mjs --from <ISO> --to <ISO>             # 서버에 아직 남은 지난 시간 (밀려 나가지 않았을 때만)
// 서버 주소와 키는 찍지 않는다 (remote.mask, CLAUDE.md 9번). 1초 기록에는 IP 와 닉네임이 없다 (기획서 5-10).

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { followStats, gapsOf } from "./statsfollow.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const WATCH = args.includes("--watch");
const FILE = opt("--file", null);
const FROM = opt("--from", null) ? Date.parse(opt("--from")) : null;
const TO = opt("--to", null) ? Date.parse(opt("--to")) : null;
const HOURS = Number(opt("--hours", 3));
// 금 (기획서 5-12 의 (사람) 줄, 재기 전에): 같은 시각 사람 20 이상, 방 둘 이상, 그동안 다시 켜짐 0, 1초 기록 빠진 곳 0
const GOLD = { people: 20, rooms: 2 };
const SERVICE = "hodlstrike@$(cat /var/lib/hodlstrike/port)";
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
const out = makeOutDir("seoulcrowd");
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const svcState = async () => {
  // 이름=값 꼴로 받는다 (--value 는 systemd 의 차례로 내놓아, 처음 판은 프로세스 번호를 다시 켜짐 수로 읽었다)
  const r = await remote.ssh(`systemctl show -p NRestarts -p MainPID ${SERVICE}; echo "Version=$(readlink /opt/hodlstrike/current)"`, { quiet: true });
  const kv = Object.fromEntries(r.out.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return { at: Date.now(), restarts: kv.NRestarts, pid: kv.MainPID, version: kv.Version?.split("/").pop() };
};

// 잰 값 셈 (받은 줄과 1분마다 본 서비스 상태)
function crowd(lines, states = [], switches = []) {
  const ticks = lines.filter((l) => l.t === "tick" && (FROM == null || l.at >= FROM) && (TO == null || l.at <= TO));
  const roomsWithPeople = (l) => Object.values(l.roomWork ?? {}).filter((w) => (w.people ?? 0) >= 1).length;
  let peak = null;
  for (const l of ticks) if (!peak || (l.people ?? 0) > (peak.people ?? 0)) peak = l;
  const over = ticks.filter((l) => (l.people ?? 0) >= GOLD.people);
  const overRooms = over.filter((l) => roomsWithPeople(l) >= GOLD.rooms);
  const gaps = gapsOf(ticks);
  const restarts = new Set(states.map((s) => s.restarts));
  const pids = new Set(states.map((s) => s.pid));
  const versions = new Set(states.map((s) => s.version));
  return {
    seconds: ticks.length,
    from: ticks[0]?.at,
    to: ticks.at(-1)?.at,
    peak: peak ? { at: peak.at, people: peak.people, rooms: roomsWithPeople(peak), bots: peak.bots } : null,
    over: over.length,
    overRooms: overRooms.length,
    roomsMax: ticks.reduce((m, l) => Math.max(m, roomsWithPeople(l)), 0),
    gaps,
    states: states.length,
    restarts: [...restarts],
    pids: pids.size,
    versions: [...versions],
    switches,
  };
}

function report(c) {
  const t = (ms) => (ms ? new Date(ms).toISOString().slice(0, 19) : "-");
  const rows = [
    { name: "잰 시간 (1초 기록 줄)", value: `${t(c.from)} ~ ${t(c.to)} (${c.seconds}줄)`, gold: "-", ok: c.seconds > 0 },
    { name: `같은 시각 사람 (봇 아님) 가장 많은 때`, value: c.peak ? `${c.peak.people}명, 그때 사람이 든 방 ${c.peak.rooms} (봇 ${c.peak.bots}), ${t(c.peak.at)}` : "없음", gold: `${GOLD.people} 이상, 방 ${GOLD.rooms} 이상`, ok: !!c.peak && c.peak.people >= GOLD.people && c.overRooms > 0 },
    { name: `사람 ${GOLD.people} 이상인 초, 그 가운데 사람이 든 방 ${GOLD.rooms} 이상인 초`, value: `${c.over}, ${c.overRooms} (사람이 든 방 가장 많은 때 ${c.roomsMax})`, gold: "1 이상", ok: c.overRooms > 0 },
    { name: "다시 켜짐 (1분마다 본 NRestarts, 프로세스 번호, 판), 판 넘김", value: c.states ? `NRestarts ${c.restarts.join(" → ")}, 프로세스 ${c.pids}개, 판 ${c.versions.length}개, 판 넘김 ${c.switches.length}` : "서비스 상태를 보지 않음 (--file)", gold: "한 값, 1개, 1개, 0", ok: c.states > 0 && c.restarts.length === 1 && c.pids === 1 && c.versions.length === 1 && c.switches.length === 0 },
    { name: "1초 기록 빠진 곳 (1.5초 넘음)", value: `${c.gaps.length}${c.gaps.length ? ` (${c.gaps.slice(0, 3).map((g) => `${t(g.at)} ${g.ms}ms`).join(", ")})` : ""}`, gold: "0", ok: c.seconds > 0 && c.gaps.length === 0 },
  ];
  console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, remote.mask(r.value), r.gold, r.ok ? "○" : "×"])));
  return rows;
}

let lines = [];
const states = [];
let switches = [];
if (FILE) {
  lines = readFileSync(FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
} else if (!WATCH) {
  // 서버에 아직 남은 지난 시간: .1 과 지금 파일
  const f = followStats(remote, { file: join(out, "서버기록.jsonl") });
  await f.start({ since: FROM ?? Date.now() - 3600_000 });
  await f.stop();
  lines = f.st.lines;
  states.push(await svcState());
} else {
  const f = followStats(remote, { everyMs: 60_000, file: join(out, "서버기록.jsonl") });
  await f.start();
  states.push(await svcState());
  log(`받기 시작 (1분마다, ${HOURS}시간 또는 Ctrl+C 까지). 기록: ${relative(ROOT, out)}/서버기록.jsonl`);
  const end = Date.now() + HOURS * 3600_000;
  let stopping = false;
  process.on("SIGINT", () => (stopping = true));
  let n = 0;
  while (!stopping && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 60_000));
    states.push(await svcState().catch(() => ({ at: Date.now(), restarts: "?", pid: "?", version: "?" })));
    const last = f.st.lines.filter((l) => l.t === "tick").at(-1);
    log(`사람 ${last?.people ?? "-"}, 봇 ${last?.bots ?? "-"}, 받은 줄 ${f.st.lines.length}, 받기 실패 ${f.st.failed}`);
    if (++n % 10 === 0) report(crowd(f.st.lines, states, f.st.switches));
  }
  await f.stop();
  lines = f.st.lines;
  switches = f.st.switches;
}
const c = crowd(lines, states, switches);
const rows = report(c);
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify({ ...c, rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
