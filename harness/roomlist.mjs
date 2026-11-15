// 열린 방 목록이 서버의 방과 같은가 (기획서 5-7 둘째 지시, 5-11 에서 옮긴 줄, docs/하네스.md 54장).
// 실제 서버 프로세스 (배포처럼 시험 자리 길 없이) 에 가짜 사람들이 방을 열고 (봇과 함께인 자유 방, 봇 없는 폭탄전 방, 혼자 연습 방),
// 방 이름으로 들어가고, 나가기를 섞어 EVENTS 번 한다. 첫 화면처럼 따로 붙은 연결 하나가 ROOM_LIST_MS 마다 목록을 묻는다.
// 일마다: 하네스가 아는 방(사람 수, 봇 수, 판, 혼자 연습 방은 빼고)과 목록이 같아지기까지 걸린 시간 (2초 안), 일 뒤 2초가 지난 목록의
// 다른 칸 수 (0). 봇과 함께인 자유 방은 사람이 들고 날 때마다 서버가 팀마다 사람 + 봇 = 5 로 맞춘다 (5-7).
//
//   cd harness && npm run roomlist
//   cd harness && npm run roomlist -- --root <다른 작업 사본> --events 40

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const EVENTS = Number(opt("--events", 200));
const GOLD = { reflectSec: 2, diffs: 0 }; // 기획서 5-7 둘째 지시의 '열린 방 목록' 줄
const P = await import(pathToFileURL(join(SRC, "shared", "net", "protocol.js")).href);
const LIST_MS = P.ROOM_LIST_MS ?? 1000;
const out = makeOutDir("roomlist");
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const server = spawn(process.execPath, [join(SRC, "server", "src", "main.js")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 20초 안에 듣기 시작하지 않았다")), 20_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const URL_ = `ws://127.0.0.1:${port}/ws`;

// 첫 화면처럼 목록을 묻는 연결
const lists = []; // { at, rooms }
const watcher = new WebSocket(URL_);
let watchTimer = null;
watcher.onopen = () => {
  const ask = () => watcher.send('{"t":"rooms"}');
  ask();
  watchTimer = setInterval(ask, LIST_MS);
};
watcher.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === "rooms") lists.push({ at: Date.now(), rooms: m.rooms });
};
watcher.onerror = () => {};

// 가짜 사람
let nextId = 1;
const people = new Map(); // id → { ws, room, welcome }
const rooms = new Map(); // 이름 → { mode, fill, solo, humans: Set }
function person(hello) {
  const id = nextId++;
  const ws = new WebSocket(URL_);
  const p = { id, ws, room: null, welcome: null, error: null };
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: `목록${id}`, ...hello }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome") (p.welcome = m), (p.room = m.room);
    if (m.t === "error") p.error = m.code;
    if (m.t === "ping") ws.send(JSON.stringify({ t: "pong", n: m.n }));
  };
  ws.onerror = () => {};
  people.set(id, p);
  return p;
}
const until = async (cond, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await wait(10);
  }
  return false;
};
// 하네스가 아는 목록 (서버의 openRooms 와 같은 뜻: 붙어 있는 사람이 있는 방, 혼자 연습 방은 빼고)
function expected() {
  const outList = [];
  for (const [name, r] of rooms) {
    if (r.solo || !r.humans.size) continue;
    const humans = r.humans.size;
    outList.push({ name, mode: r.mode, people: humans, bots: r.fill ? Math.max(0, 10 - humans) : 0 });
  }
  return outList.sort((a, b) => (a.name < b.name ? -1 : 1));
}
function diff(list) {
  const want = expected();
  const got = (list ?? []).map((r) => ({ name: r.name, mode: r.mode, people: r.people, bots: r.bots })).sort((a, b) => (a.name < b.name ? -1 : 1));
  let n = 0;
  const notes = [];
  const byName = new Map(got.map((r) => [r.name, r]));
  for (const w of want) {
    const g = byName.get(w.name);
    if (!g) (n++, notes.push(`${w.name} 없음`));
    else for (const k of ["mode", "people", "bots"]) if (g[k] !== w[k]) (n++, notes.push(`${w.name} ${k} ${g[k]} (아는 값 ${w[k]})`));
    byName.delete(w.name);
  }
  for (const name of byName.keys()) (n++, notes.push(`${name} 남음`));
  return { n, notes };
}

const log = [];
try {
  if (!(await until(() => lists.length > 0, 5000))) throw new Error("서버가 목록을 돌려주지 않는다 (rooms 소식이 없다)");
  for (let k = 0; k < EVENTS; k++) {
    const open = [...rooms.entries()].filter(([, r]) => !r.solo && r.humans.size > 0 && r.humans.size < 4);
    const inRoom = [...people.values()].filter((p) => p.room && rooms.get(p.room)?.humans.has(p.id));
    let kind = rnd();
    kind = rooms.size < 2 || kind < 0.25 ? "create" : kind < 0.65 && open.length ? "join" : inRoom.length ? "leave" : "create";
    const t0 = Date.now();
    let what = kind;
    if (kind === "create") {
      const mode = pick(["free-bots", "bomb", "solo"]);
      const hello = mode === "free-bots" ? { create: true, mode: "free", bots: true } : mode === "bomb" ? { create: true, mode: "bomb" } : { create: true, mode: "free", bots: true, solo: true };
      const p = person(hello);
      await until(() => p.welcome || p.error, 5000);
      if (p.welcome) rooms.set(p.room, { mode: mode === "bomb" ? "bomb" : "free", fill: mode !== "bomb", solo: mode === "solo", humans: new Set([p.id]) });
      what = `${mode} 방 열기 ${p.room ?? p.error}`;
    } else if (kind === "join") {
      const [name, r] = pick(open);
      const p = person({ room: name });
      await until(() => p.welcome || p.error, 5000);
      if (p.welcome) r.humans.add(p.id);
      what = `${name} 들어가기 ${p.welcome ? "" : p.error}`;
    } else {
      const p = pick(inRoom);
      const r = rooms.get(p.room);
      // 페이지를 닫을 때처럼 나가기(bye). 연결만 끊으면 서버가 자리를 30초 비워 두어 (3-9) 그 사이 봇 수가 하나 적다
      p.ws.send('{"t":"bye"}');
      p.ws.close();
      r.humans.delete(p.id);
      what = `${p.room} 나가기`;
      p.room = null;
    }
    // 목록에 반영되기까지
    const from = lists.length;
    let at = null;
    for (const end = t0 + 5000; Date.now() < end; ) {
      const hit = lists.slice(from).find((l) => l.at >= t0 && diff(l.rooms).n === 0);
      if (hit) {
        at = hit.at;
        break;
      }
      await wait(20);
    }
    // 일 뒤 2초가 지난 목록
    await wait(Math.max(0, t0 + GOLD.reflectSec * 1000 + 50 - Date.now()));
    await until(() => lists.at(-1).at >= t0 + GOLD.reflectSec * 1000, LIST_MS + 500);
    const later = lists.at(-1);
    const d = diff(later.rooms);
    log.push({ k, what, delay: at === null ? null : (at - t0) / 1000, diffs: d.n, notes: d.notes.slice(0, 3) });
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
  console.error(e);
} finally {
  clearInterval(watchTimer);
  watcher.close();
  for (const p of people.values()) p.ws.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}

const delays = log.map((l) => l.delay);
const slow = log.filter((l) => l.delay === null || l.delay > GOLD.reflectSec);
const worst = Math.max(...delays.filter((v) => v !== null), 0);
const solos = log.filter((l) => l.what.startsWith("solo")).length;
row(`일 ${log.length}번 (방 열기, 들어가기, 나가기. 혼자 연습 방 ${solos}) 가운데 ${GOLD.reflectSec}초 안에 목록에 반영되지 않은 번`, `${slow.length} (가장 늦은 ${worst.toFixed(2)}초${slow.length ? `, 보기 ${JSON.stringify(slow.slice(0, 2))}` : ""})`, "0", log.length >= EVENTS && slow.length === 0);
const diffs = log.reduce((a, l) => a + l.diffs, 0);
row(`일 뒤 ${GOLD.reflectSec}초가 지난 목록의 다른 칸`, `${diffs}${diffs ? ` (${JSON.stringify(log.filter((l) => l.diffs).slice(0, 2))})` : ""}`, "0", log.length >= EVENTS && diffs === GOLD.diffs);
writeFileSync(join(out, "결과.json"), JSON.stringify({ events: EVENTS, listMs: LIST_MS, log, rows }, null, 1));
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
