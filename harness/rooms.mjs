// 로비와 방 (기획서 3-4, docs/하네스.md 49.5): 실제 서버 프로세스에 가짜 플레이어를 붙여 3-4 '됐다' 가운데 서버가 지키는 것을 잰다.
//  1) 섞임: 40명이 방 8개(방마다 5명)에 나눠 들어가 노는 동안, 받은 것(welcome, 방 사람 목록, 틱의 다른 사람 자리)에 다른 방 사람이
//     나온 번 0. 같음이 공짜가 아니도록 방마다 서로를 실제로 보았는지도 센다 (모두가 같은 방 4명을 틱의 다른 사람 자리에서 봄).
//  2) 꽉 참: 10명이 찬 방에 11번째가 들어오면 '꽉 찼다' (error full) 를 받고, 그 방 사람 목록에 섞이지 않는다.
//  3) 빈 방: 모두 나간(bye) 방이 57초 뒤에는 남아 있고 63초 뒤에는 사라지며, 그 링크로 들어오면 '방이 없다' (error noroom).
//  4) 닉네임 (서버 쪽): 빈 이름, 13자, 제어 문자는 거절(error badname). '<b>굵게</b>' 와 이모지는 받아 방 사람 목록에 글자 그대로.
//     화면에 HTML 로 해석되지 않는지는 배포 빌드를 실제 크롬으로 쓰는 lobby.mjs 가 본다.
// 짧은 판(커밋 전): 섞임 20초. 긴 판(--long, 편 마무리): 섞임 10분.
//
//   cd harness && npm run rooms
//   cd harness && npm run rooms -- --long

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";
import { PROTOCOL, wireInput } from "../shared/net/protocol.js";

const LONG = process.argv.includes("--long");
const MIX_S = LONG ? 600 : 20;
// 기획서 3-4 의 금
const GOLD = { rooms: 8, perRoom: 5, roomMax: 10, emptyS: 60 };

const out = makeOutDir("rooms");
const STATS = join(out, "서버기록.jsonl");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
const until = async (cond, ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await wait(10);
  }
  return cond();
};

// ------------------------------------------------------------ 서버

const server = spawn(process.execPath, [join(ROOT, "server", "src", "main.js"), "--stats", STATS], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const URL_WS = `ws://127.0.0.1:${port}/ws`;
const readStats = () => (existsSync(STATS) ? readFileSync(STATS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const roomsAt = (t) => readStats().filter((s) => s.t === "tick" && s.at <= t).at(-1)?.rooms;

// ------------------------------------------------------------ 가짜 플레이어 (하네스의 간단한 클라이언트)

let pumpTicks = 0;
const pumps = new Set();
const pumpStart = performance.now();
const pumpTimer = setInterval(() => {
  const due = Math.floor(((performance.now() - pumpStart) / 1000) * 60);
  while (pumpTicks < due) {
    pumpTicks += 1;
    for (const p of pumps) p(pumpTicks);
  }
}, 4);

// hello: 이름과 방 (create 또는 room). 받은 것을 모두 적는다
function bot(name, where) {
  const b = { name, welcome: null, error: null, rosters: [], ticks: 0, othersSeen: new Map(), closed: false, seq: 0 };
  const ws = new WebSocket(URL_WS);
  b.ws = ws;
  let yaw = 0;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name, ...where }));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome") b.welcome = msg;
    if (msg.t === "error") b.error = msg;
    if (msg.t === "roster") b.rosters.push(msg);
    if (msg.t === "snap") {
      b.ticks += 1;
      for (const o of msg.others ?? []) b.othersSeen.set(o[0], (b.othersSeen.get(o[0]) ?? 0) + 1); // encodeOther 의 첫 칸이 id
    }
  };
  ws.onclose = () => {
    b.closed = true;
    pumps.delete(pump);
  };
  ws.onerror = () => {};
  const pump = (t) => {
    if (!b.welcome || ws.readyState !== WebSocket.OPEN) return;
    yaw += 0.01;
    ws.send(JSON.stringify({ t: "input", seq: b.seq++, input: wireInput({ forward: t % 240 < 120, yaw, pitch: 0 }) }));
  };
  pumps.add(pump);
  b.bye = () => {
    pumps.delete(pump);
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "bye" }));
    ws.close();
  };
  return b;
}
const answered = (b) => b.welcome || b.error || b.closed;

// ------------------------------------------------------------ 돌리기

const record = { long: LONG, gold: GOLD };
const all = [];
try {
  // 1) 섞임: 방 8개, 방마다 만든 사람 1명과 링크로 들어온 4명
  const rooms = [];
  for (let r = 0; r < GOLD.rooms; r++) {
    const head = bot(`r${r}p0`, { create: true });
    all.push(head);
    await until(() => answered(head), 5000);
    const name = head.welcome?.room;
    const members = [head];
    for (let k = 1; k < GOLD.perRoom; k++) members.push(bot(`r${r}p${k}`, { room: name }));
    all.push(...members.slice(1));
    await until(() => members.every(answered), 5000);
    rooms.push({ r, name, members });
  }
  log(`방 ${rooms.length}개, ${all.length}명 (들어온 ${all.filter((b) => b.welcome).length})`);
  const mixFrom = performance.now();

  // 2) 꽉 참: 그동안 새 방 하나를 10명으로 채우고 11번째
  const fullHead = bot("full0", { create: true });
  await until(() => answered(fullHead), 5000);
  const fullRoom = fullHead.welcome?.room;
  const fullMembers = [fullHead];
  for (let k = 1; k < GOLD.roomMax; k++) fullMembers.push(bot(`full${k}`, { room: fullRoom }));
  await until(() => fullMembers.every(answered), 5000);
  const eleventh = bot("full10", { room: fullRoom });
  await until(() => answered(eleventh), 5000);
  await wait(500);
  const lastRoster = fullHead.rosters.at(-1)?.players ?? [];

  // 3) 빈 방: 꽉 찬 방 사람이 모두 나간다 (bye)
  for (const b of [...fullMembers, eleventh]) b.bye();
  const emptyAt = Date.now(); // 서버 기록과 맞추는 벽시계 (규칙 시간이 아니다)

  // 4) 닉네임 (서버 쪽)
  const names = [
    ["빈 이름", "", false],
    ["13자", "가나다라마바사아자차카타파", false],
    ["제어 문자", "a\u0007b", false],
    ["<b>굵게</b>", "<b>굵게</b>", true],
    ["이모지", "🐯호랑이", true],
  ];
  const nameBots = [];
  for (const [label, name, ok] of names) {
    const b = bot(name, { create: true });
    await until(() => answered(b), 5000);
    await until(() => b.rosters.length > 0 || !b.welcome, 2000);
    nameBots.push({ label, name, want: ok, b });
  }
  for (const { b } of nameBots) b.bye();

  // 섞임 시간을 채우고 끝을 본다
  await wait(Math.max(0, MIX_S * 1000 - (performance.now() - mixFrom)));
  const mixS = (performance.now() - mixFrom) / 1000;

  // 빈 방이 57초 뒤 남고 63초 뒤 사라지는지 (서버 기록은 1초마다)
  await wait(Math.max(0, emptyAt + 57_000 + 1200 - Date.now()));
  const at57 = roomsAt(emptyAt + 57_000);
  await wait(Math.max(0, emptyAt + 63_000 + 1200 - Date.now()));
  const at63 = roomsAt(emptyAt + 63_000);
  const late = bot("late", { room: fullRoom });
  await until(() => answered(late), 5000);
  late.bye();

  // ---------------------------------------------------- 줄

  // 섞임: 방마다 그 방 사람의 id 와 이름
  const idsOf = new Map(rooms.map((x) => [x.r, new Set(x.members.map((b) => b.welcome?.id).filter((v) => v != null))]));
  let foreign = 0;
  let wrongRoom = 0;
  let sawAll = 0;
  for (const x of rooms) {
    const mine = idsOf.get(x.r);
    for (const b of x.members) {
      if (b.welcome?.room !== x.name) wrongRoom += 1;
      for (const id of b.othersSeen.keys()) if (!mine.has(id)) foreign += 1;
      for (const ro of b.rosters) for (const p of ro.players ?? []) if (!p.name.startsWith(`r${x.r}p`)) foreign += 1;
      const mates = [...mine].filter((id) => id !== b.welcome?.id);
      // 같은 팀은 snap 의 자리로, 상대는 snap 의 자리나 방 사람 목록으로 (2026-11-19 기획서 5-8: 서버가 벽 너머 상대의 자리를 빼므로
      // 상대는 snap 에 없을 수 있다. 처음 셈 '모두 snap 의 자리' 는 막기 뒤 0 / 40 으로 떨어졌다. 섞이지 않았는지는 위 줄이 지킨다)
      const last = b.rosters.at(-1)?.players ?? [];
      const teamOf = (id) => last.find((p) => p.id === id)?.team;
      const mine2 = teamOf(b.welcome?.id);
      const known = (id) => b.othersSeen.get(id) > 0 || (teamOf(id) != null && teamOf(id) !== mine2);
      if (mates.length === GOLD.perRoom - 1 && mates.every(known)) sawAll += 1;
    }
  }
  const joined = all.filter((b) => b.welcome).length;
  const distinct = new Set(rooms.map((x) => x.name)).size;
  row(`섞임: ${GOLD.rooms * GOLD.perRoom}명이 방 ${GOLD.rooms}개에 들어옴`, `들어옴 ${joined}, 다른 방 이름 ${distinct}개`, `${GOLD.rooms * GOLD.perRoom}, ${GOLD.rooms}개`, joined === GOLD.rooms * GOLD.perRoom && distinct === GOLD.rooms);
  row(`섞임: ${mixS.toFixed(0)}초 동안 다른 방 사람이 나온 번`, `${foreign} (다른 방으로 들어간 사람 ${wrongRoom})`, "0, 0", foreign === 0 && wrongRoom === 0 && joined > 0);
  row("섞임: 같은 방 4명을 모두 앎 (같은 팀은 snap 의 자리, 상대는 snap 의 자리나 방 사람 목록)", `${sawAll} / ${joined}`, `${GOLD.rooms * GOLD.perRoom} / ${GOLD.rooms * GOLD.perRoom}`, sawAll === GOLD.rooms * GOLD.perRoom);

  const fullJoined = fullMembers.filter((b) => b.welcome).length;
  row(`꽉 참: ${GOLD.roomMax}명이 찬 방에 11번째`, `찬 사람 ${fullJoined}, 11번째 ${eleventh.welcome ? "들어감" : eleventh.error ? `거절 (${eleventh.error.code})` : "답 없음"}`, `${GOLD.roomMax}, 거절 (full)`, fullJoined === GOLD.roomMax && !eleventh.welcome && eleventh.error?.code === "full");
  row("꽉 참: 그 방 사람 목록", `${lastRoster.length}명${lastRoster.some((p) => p.name === "full10") ? ", 11번째가 섞임" : ""}`, `${GOLD.roomMax}명, 11번째 없음`, lastRoster.length === GOLD.roomMax && !lastRoster.some((p) => p.name === "full10"));

  const has = (rs) => (rs == null ? null : Object.hasOwn(rs, fullRoom ?? "?"));
  row(`빈 방: 모두 나간 방이 ${GOLD.emptyS}초 뒤 사라짐`, at57 == null ? "못 잼 (서버 기록에 방 목록이 없다)" : `57초 뒤 ${has(at57) ? "남음" : "없음"}, 63초 뒤 ${has(at63) ? "남음" : "없음"}, 그 뒤 링크로 들어오기 ${late.welcome ? "들어감" : late.error ? `거절 (${late.error.code})` : "답 없음"}`, "57초 뒤 남음, 63초 뒤 없음, 거절 (noroom)", has(at57) === true && has(at63) === false && late.error?.code === "noroom");

  for (const { label, name, want, b } of nameBots) {
    const shown = b.rosters.at(-1)?.players?.find((p) => p.id === b.welcome?.id)?.name;
    const got = b.welcome ? `받음, 목록의 이름 ${JSON.stringify(shown)}` : b.error ? `거절 (${b.error.code})` : "답 없음";
    const ok = want ? !!b.welcome && shown === name : !b.welcome && b.error?.code === "badname";
    row(`닉네임 (서버): ${label}`, got, want ? `받음, 목록에 ${JSON.stringify(name)} 그대로` : "거절 (badname)", ok);
  }
  record.rooms = rooms.map((x) => ({ r: x.r, name: x.name, ids: [...idsOf.get(x.r)] }));
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
} finally {
  clearInterval(pumpTimer);
  for (const b of all) b.bye?.();
  if (server.exitCode == null) server.kill("SIGTERM");
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
