// 방을 받을 문턱의 장면 판 (기획서 5-9, server/src/admit.js, docs/하네스.md 57장). 가상 시계 로비에서 서버를 띄우지 않고 본다.
// 금 (재기 전에 정함, 2026-11-19):
//  1) 짐이 가벼운 동안 새 봇 방은 봇 아홉 그대로 (줄인 방 0, 돌려보낸 방 0, 첫 세 방)
//  2) 셈한 짐이 상한에 다가가면 새 봇 방의 봇을 줄여 연다 (줄인 방 1 이상, 줄인 방도 봇 3 이상), 넘으면 busy 와 열린 방 목록으로 돌려보낸다
//  3) 어떤 때에도 문턱이 받은 뒤의 셈한 짐이 상한 이하 (방이 열린 모든 때)
//  4) 이미 하는 방은 그대로: 앞서 연 방의 봇 수가 바뀐 번 0, 줄인 방의 방장이 봇을 늘려도 받은 수를 넘지 않는다
//  5) 잰 짐: 지난 5초 CPU 몫이 상한을 넘거나, 1초마다 틱 일 99번째의 가운데값이 16.7ms 를 넘으면 사람만의 새 방도 받지 않는다
//  6) 문턱을 끈 로비(하네스의 이 맥 서버)는 예전 그대로 (모두 봇 아홉, 돌려보낸 방 0)
// 일부러 틀린 판: --bad (문턱을 끈 로비로 1) ~ 5) 를 잰다. 2), 3), 5) 가 떨어져야 한다)
//
//   cd harness && node admitscene.mjs
//   cd harness && node admitscene.mjs --bad

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const BAD = process.argv.includes("--bad");
const R = await import(pathToFileURL(join(ROOT, "server", "src", "lobby.js")).href);
const A = await import(pathToFileURL(join(ROOT, "server", "src", "admit.js")).href);
const P = await import(pathToFileURL(join(ROOT, "shared", "net", "protocol.js")).href);
const plan = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const out = makeOutDir("admitscene");
const rows = [];
const row = (name, value, gold, ok) => rows.push([ok ? "○" : "×", name, String(value), String(gold)]);
const record = { bad: BAD, admit: A.ADMIT };

function lobbyOf(admit) {
  return R.createLobby({ plan, map: "byeotgol", seed: 9100, admit });
}
function open(lobby, hello) {
  const got = [];
  const conn = R.connect(lobby, (m) => got.push(m));
  R.receive(lobby, conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "문턱", create: true, ...hello }));
  const err = got.find((m) => m.t === "error");
  return { conn, room: conn.room ?? null, err, bots: conn.room ? [...conn.room.seats.values()].filter((s) => s.bot).length : null };
}
const botsOf = (room) => [...room.seats.values()].filter((s) => s.bot).length;

// ------------------------------------------------------------ 1) ~ 4): 봇 방을 하나씩 (잰 짐은 가벼움: CPU 0.1, 틱 일 3ms)
const lobby = lobbyOf(!BAD);
for (let i = 0; i < 5; i++) A.noteLoad(lobby, 0.1, 3);
const opened = [];
let overAfter = 0;
let firstReduced = null;
let firstRefused = null;
for (let k = 1; k <= 8; k++) {
  const o = open(lobby, { mode: "bomb", bots: { fill: 5, level: "normal" } });
  for (let t = 0; t < 30; t++) R.stepLobby(lobby);
  const load = A.seatLoad(lobby);
  if (o.room && load > A.ADMIT.limit + 1e-9) overAfter++;
  opened.push({ k, bots: o.room ? botsOf(o.room) : null, refused: o.err?.code ?? null, listed: Array.isArray(o.err?.rooms) ? o.err.rooms.length : null, load: +load.toFixed(3) });
  if (o.room && botsOf(o.room) < 9 && firstReduced === null) firstReduced = k;
  if (!o.room && firstRefused === null) firstRefused = k;
  if (o.room) o.room._before = botsOf(o.room), (o.room._host = o.conn);
}
record.opened = opened;
console.log(table(["방", "봇", "돌려보냄", "열린 방 목록", "셈한 짐"], opened.map((o) => [o.k, o.bots ?? "-", o.refused ?? "-", o.listed ?? "-", o.load].map(String))));
const first3 = opened.slice(0, 3);
row("1) 가벼운 동안 첫 세 방은 봇 아홉 그대로", first3.map((o) => o.bots).join(", "), "9, 9, 9", first3.every((o) => o.bots === 9));
const reduced = opened.filter((o) => o.bots !== null && o.bots < 9);
const refused = opened.filter((o) => o.refused === "busy");
row(
  "2) 상한에 다가가면 봇을 줄여 열고 (줄인 방도 봇 3 이상), 넘으면 busy 와 열린 방 목록",
  `줄인 방 ${reduced.length} (${reduced.map((o) => `${o.k}번째 봇 ${o.bots}`).join(", ") || "-"}), 돌려보낸 방 ${refused.length} (${firstRefused ?? "-"}번째부터, 목록 ${refused[0]?.listed ?? "-"}방)`,
  "줄인 방 1 이상 (봇 3 이상), 돌려보낸 방 1 이상 (목록과 함께)",
  reduced.length >= 1 && reduced.every((o) => o.bots >= A.ADMIT.minBots) && refused.length >= 1 && refused.every((o) => o.listed > 0),
);
row("3) 받은 뒤 셈한 짐이 상한을 넘은 때", `${overAfter}번 (가장 큰 ${Math.max(...opened.map((o) => o.load)).toFixed(3)}, 상한 ${A.ADMIT.limit})`, "0번", overAfter === 0);
// 4) 앞서 연 방은 그대로, 줄인 방의 방장이 봇을 늘려도 받은 수까지
let changed = 0;
for (const room of lobby.rooms.values()) if (room._before !== undefined && botsOf(room) !== room._before) changed++;
let capOk = null;
const small = [...lobby.rooms.values()].find((r) => r._before !== undefined && r._before < 9);
if (small) {
  for (const team of P.TEAMS) R.receive(lobby, small._host, JSON.stringify({ t: "bots", team, fill: 5 }));
  for (let t = 0; t < 30; t++) R.stepLobby(lobby);
  capOk = botsOf(small) <= small._before;
  record.capAfter = botsOf(small);
}
row("4) 이미 하는 방: 봇 수가 바뀐 방, 줄인 방에서 방장이 팀마다 5로 늘린 뒤의 봇", `바뀐 방 ${changed}, 줄인 방 ${small ? `${small._before} → ${botsOf(small)}` : "줄인 방 없음"}`, "바뀐 방 0, 받은 수 이하", changed === 0 && capOk === true);

// ------------------------------------------------------------ 5) 잰 짐: 빈 로비에서 CPU 가 높거나 틱 일이 길면 사람만의 방도 받지 않는다
const cpuLobby = lobbyOf(!BAD);
for (let i = 0; i < 5; i++) A.noteLoad(cpuLobby, 0.6, 5);
const c1 = open(cpuLobby, { mode: "bomb" });
const tickLobby = lobbyOf(!BAD);
for (let i = 0; i < 5; i++) A.noteLoad(tickLobby, 0.2, 40);
const t1 = open(tickLobby, { mode: "bomb", bots: { fill: 5 } });
const fine = lobbyOf(!BAD);
for (let i = 0; i < 5; i++) A.noteLoad(fine, 0.2, i === 2 ? 40 : 5); // 한 초만 길었다: 가운데값은 5ms
const f1 = open(fine, { mode: "bomb", bots: { fill: 5 } });
row(
  "5) 잰 짐: CPU 0.6 에 사람만의 방, 틱 일 40ms 에 봇 방 / 한 초만 40ms 인 때의 봇 방",
  `${c1.err?.code ?? "열림"}, ${t1.err?.code ?? "열림"} / ${f1.room ? `열림 (봇 ${f1.bots})` : f1.err?.code}`,
  "busy, busy / 열림 (봇 9)",
  c1.err?.code === "busy" && t1.err?.code === "busy" && f1.bots === 9,
);

// ------------------------------------------------------------ 5') 끊긴 사람의 남은 자리는 짐이 아니다 (2026-11-19 운영 첫 배포에서 찾음:
// 배포 확인이 1초마다 연 방 100여 개의 남은 자리 때문에 새 방이 busy 로 막혔다)
const left = lobbyOf(!BAD);
for (let i = 0; i < 5; i++) A.noteLoad(left, 0.1, 3);
for (let k = 0; k < 120; k++) {
  const o = open(left, { mode: "bomb" });
  if (o.conn.seat) R.disconnect(left, o.conn);
}
const l1 = open(left, { mode: "bomb", bots: { fill: 5 } });
row("5') 끊긴 사람만 남은 방 120 뒤의 새 봇 방", l1.room ? `열림 (봇 ${l1.bots}, 셈한 짐 ${A.seatLoad(left).toFixed(3)})` : l1.err?.code, "열림 (봇 9)", l1.bots === 9);

// ------------------------------------------------------------ 6) 문턱을 끈 로비는 예전 그대로
const off = lobbyOf(false);
for (let i = 0; i < 5; i++) A.noteLoad(off, 0.9, 40);
const offs = [];
for (let k = 0; k < 8; k++) offs.push(open(off, { mode: "bomb", bots: { fill: 5 } }));
row("6) 문턱을 끈 로비: 봇 방 여덟", `봇 ${offs.map((o) => o.bots ?? o.err?.code).join(", ")}`, "모두 9", offs.every((o) => o.bots === 9));

writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(table(["", "줄", "잰 값", "금"], rows));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r[0] === "○") ? 0 : 1);
