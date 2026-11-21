// '아무 방이나 들어가기' 장면 판 (기획서 5-11 의 '정한 것', docs/하네스.md 59장, 커밋 전 검사). 금은 기획서 5-11 의 '됐다' 줄, 재기 전에 정했다.
// 서버의 고르는 함수를 쓰지 않는다: 하네스가 방의 상태를 따로 읽어 기획서의 기준으로 셈한 답과 서버가 보낸 welcome 의 방을 견준다.
//  1) 가상 시계 로비 (server/src/lobby.js 를 프로세스 안에서): 방 차림을 씨앗을 정한 난수로 200가지 만들고 '아무 방이나' 를 보낸다.
//     빼야 할 방 (자유 방, 비밀 방 = 혼자 연습, 하네스 방, 강퇴된 방, 사람 없는 방, 끝나 가는 방, 꽉 찬 방, 곧 싸울 수 없는 방) 으로 간 일 0,
//     셈한 답과 다른 방으로 간 일 0, 하네스 열쇠 섞임 0. 싸움 중 봇 방으로 간 사람이 산 채로 시작한 몫 100%, 폭탄 든 봇을 뺀 일 0,
//     팀의 사람 + 봇 수가 바뀐 일 0. 빼는 방 여덟 가지를 저마다 그 방 하나만 둔 로비로도 (새 방을 열어야 한다).
//  2) 문턱 (5-9) 을 켠 로비: 짐이 무거워 새 방을 받지 않을 때 '아무 방이나' 는 busy 와 열린 방 목록, 그때 사람 방이 있으면 그리로 간다.
//  3) 실제 서버 프로세스: 사람 방 하나 (가짜 사람 하나 + 봇) 가 있을 때 가짜 사람 60명이 한꺼번에 '아무 방이나' 를 보낸다.
//     정원을 넘은 방 0 (자리 10 이하, 팀마다 5 이하), 앉지 못한 사람 0, 사람 방에 빈자리가 남았는데 새 방을 연 일 0 (10 아래인 방 1 이하).
//
//   cd harness && node quickscene.mjs
//   cd harness && node quickscene.mjs --bad nofilter     # 일부러 틀린 판 (harness/quickbad.mjs 의 이름)

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { newDevice, person, startOpsServer, until, wait } from "./opslib.mjs";

const BAD = process.argv.includes("--bad") ? process.argv[process.argv.indexOf("--bad") + 1].split(",") : [];
globalThis[Symbol.for("hodlstrike.harness.quickBad")] = new Set(BAD);
const R = await import(pathToFileURL(join(ROOT, "server", "src", "lobby.js")).href);
const A = await import(pathToFileURL(join(ROOT, "server", "src", "admit.js")).href);
const P = await import(pathToFileURL(join(ROOT, "shared", "net", "protocol.js")).href);
const { BOMB } = await import(pathToFileURL(join(ROOT, "shared", "rules.js")).href);
const { TICK_RATE } = await import(pathToFileURL(join(ROOT, "shared", "config.js")).href);
const plan = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));

const GOLD = { trials: 200, excluded: 0, mismatch: 0, mixed: 0, alivePct: 100, carrier: 0, teamChanged: 0, people: 60, over: 0, unseated: 0, partial: 1, waitMax: 20 };
const out = makeOutDir(BAD.length ? `quickscene-bad-${BAD.join("-")}` : "quickscene");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok: !!ok });
const record = { gold: GOLD, bad: BAD };
const KEY = "k".repeat(40); // 하네스 열쇠 (가상 로비 안에서만)
const T = (s) => Math.round(s * TICK_RATE);

// ------------------------------------------------------------ 하네스가 따로 셈하는 기준 (기획서 5-11 의 '고르는 기준')
const humansOf = (room) => [...room.seats.values()].filter((s) => !s.bot);
const peopleOf = (room) => humansOf(room).filter((s) => s.conn).length;
function teamsOpen(room) {
  const seats = [...room.seats.values()];
  return P.TEAMS.filter((t) => (room.fill ? seats.filter((s) => !s.bot && s.team === t).length : seats.filter((s) => s.team === t).length) < P.TEAM_MAX);
}
// 사람이 움직일 수 있기까지 남은 초 (방 시각으로)
function waitSec(room) {
  const m = room.match;
  const left = (from, sec) => Math.max(0, from + T(sec) - room.tick) / TICK_RATE;
  if (m.phase === "prep") return left(m.since, BOMB.prepSeconds);
  if (m.phase === "end") return left(m.since, BOMB.endSeconds) + BOMB.prepSeconds;
  // 싸움: 사람이 고를 수 있는 팀에 살아 있고 폭탄을 들지 않은 봇이 있으면 0
  const steal = room.fill && teamsOpen(room).some((t) => [...room.seats.values()].some((s) => s.bot && s.team === t && !s.game.health.dead && s.id !== m.bomb.carrier));
  if (steal) return 0;
  const fight = m.plantTick !== null ? left(m.plantTick, BOMB.bombSeconds) : left(m.since, BOMB.roundSeconds);
  return fight + BOMB.endSeconds + BOMB.prepSeconds;
}
function reasonOf(room, device, harness) {
  if (room.solo) return "secret";
  if (room.mode !== "bomb") return "mode";
  if (!!room.unlisted !== harness) return "hidden";
  if (device && room.bans?.has(device)) return "banned";
  if (peopleOf(room) === 0) return "empty";
  const m = room.match;
  if (m.phase === "over" || Math.max(...Object.values(m.score)) >= BOMB.winRounds - 1) return "ending";
  const seats = [...room.seats.values()];
  if (room.fill ? humansOf(room).length + (room.waiting?.length ?? 0) >= P.ROOM_MAX : seats.length >= P.ROOM_MAX) return "full";
  if (!teamsOpen(room).length) return "full";
  if (waitSec(room) > GOLD.waitMax) return "late";
  return null;
}
function expected(lobby, device, harness) {
  const cand = [];
  const why = {};
  for (const room of lobby.rooms.values()) {
    const r = reasonOf(room, device, harness);
    why[room.name] = r;
    if (!r) cand.push({ room, people: peopleOf(room), wait: waitSec(room) });
  }
  cand.sort((a, b) => b.people - a.people || a.wait - b.wait || (a.room.name < b.room.name ? -1 : 1));
  return { pick: cand[0] ?? null, why };
}

// ------------------------------------------------------------ 가상 시계 로비와 방 차림
let s = 0x5011;
const rnd = (k) => {
  s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * k);
};
const lobbyOf = (admit = false) => R.createLobby({ plan, map: "byeotgol", seed: 9200 + rnd(1000), harnessKey: KEY, admit });
let nameN = 0;
function hello(lobby, extra, name = `사람${++nameN}`) {
  const got = [];
  const conn = R.connect(lobby, (m) => got.push(m), () => {}, () => {});
  R.receive(lobby, conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name, device: newDevice(), ...extra }));
  return { conn, got, welcome: got.find((m) => m.t === "welcome") ?? null, err: got.find((m) => m.t === "error") ?? null, wait: got.find((m) => m.t === "wait") ?? null };
}
const BOTS = { mode: "bomb", bots: { fill: 5, level: "normal" } };
// 방 하나를 연다. 사람 n 명 (봇 방이면 나머지는 봇). 방 시각을 앞으로 옮겨 판의 때를 정한다 (장면: 판 상태를 직접 놓는다)
function makeRoom(lobby, kind) {
  const n = 1 + rnd(3);
  const bots = !kind.startsWith("human") && kind !== "full10";
  const extra = kind === "free" ? { mode: "free", bots: { fill: 5 } } : kind === "solo" ? { mode: "free", bots: { fill: 5 }, solo: true } : kind === "hidden" ? { ...BOTS, unlisted: KEY } : bots ? BOTS : { mode: "bomb" };
  const first = hello(lobby, { create: true, ...extra });
  const room = first.conn.room;
  if (!room) return null;
  const others = kind === "full" || kind === "full10" ? 9 : kind === "solo" ? 0 : n - 1;
  for (let i = 0; i < others; i++) hello(lobby, { room: room.name });
  if (kind === "free" || kind === "solo") return room;
  room.tick = 6000 + rnd(6000);
  const m = room.match;
  const ph = kind.split("-")[1] ?? ["prep", "fight", "fight", "end"][rnd(4)];
  m.phase = ph;
  if (ph === "prep") m.since = room.tick - rnd(T(BOMB.prepSeconds));
  if (ph === "end") (m.since = room.tick - rnd(T(BOMB.endSeconds))), (m.result = { winner: m.attack, side: "attack", reason: "exploded", tick: m.since });
  if (ph === "fight") {
    m.since = room.tick - rnd(T(BOMB.roundSeconds));
    if (rnd(4) === 0) m.plantTick = room.tick - rnd(T(BOMB.bombSeconds));
    const attackBots = [...room.seats.values()].filter((x) => x.bot && x.team === m.attack);
    if (attackBots.length && rnd(2)) m.bomb.carrier = attackBots[rnd(attackBots.length)].id;
    // 쓰러진 봇: 고루, 가끔 한 팀 모두
    const allTeam = rnd(6) === 0 ? P.TEAMS[rnd(2)] : null;
    for (const x of room.seats.values()) if (x.bot && (x.team === allTeam || rnd(10) < 3)) x.game.health.dead = true;
  }
  if (kind === "over") (m.phase = "over"), (m.since = room.tick), (m.score[m.attack] = BOMB.winRounds);
  if (kind === "score7") m.score[P.TEAMS[rnd(2)]] = BOMB.winRounds - 1;
  if (kind === "empty") for (const x of humansOf(room)) R.disconnect(lobby, x.conn);
  return room;
}
const KINDS = ["bot", "bot", "bot", "bot", "human", "human", "free", "solo", "hidden", "banned", "empty", "over", "score7", "full", "full10"];

const trials = [];
const excludedHits = {};
let mismatch = 0;
let mixed = 0;
let excluded = 0;
let steals = 0;
let alive = 0;
let carrierGone = 0;
let teamChanged = 0;
let overCap = 0;
function quickOnce(lobby, { device, harness, label }) {
  const exp = expected(lobby, device, harness);
  const before = new Map([...lobby.rooms.values()].map((r) => [r.name, { teams: Object.fromEntries(P.TEAMS.map((t) => [t, [...r.seats.values()].filter((x) => x.team === t).length])), carrier: r.match?.bomb?.carrier ?? null, unlisted: !!r.unlisted, fight: r.match?.phase === "fight" }]));
  const h = hello(lobby, { quick: true, device, ...(harness ? { unlisted: KEY } : {}) }, `빠른${++nameN}`);
  const got = h.conn.room?.name ?? null;
  const want = exp.pick?.room.name ?? null;
  const went = got && before.has(got) ? got : got ? "새 방" : `못 들어감 (${h.err?.code ?? "답 없음"})`;
  const t = { label, rooms: before.size, want: want ?? "새 방", went, why: exp.why, harness };
  if (got && before.has(got) && exp.why[got]) (excluded += 1), (excludedHits[exp.why[got]] = (excludedHits[exp.why[got]] ?? 0) + 1);
  if (got && before.has(got) && before.get(got).unlisted !== harness) mixed += 1;
  const ok = want ? got === want : !!got && !before.has(got) && h.conn.room.mode === "bomb" && !!h.conn.room.fill;
  if (!ok) mismatch += 1;
  // 싸움 중 봇 방에서 바로 바꿀 수 있어야 했던 때
  if (want && exp.pick.wait === 0 && before.get(want).fight && exp.pick.room.fill) {
    steals += 1;
    const seat = h.conn.seat;
    const live = !!seat && !seat.game.health.dead && !seat.rules?.spectate && !(seat.rules?.frozenUntil > seat.game.tick) && !h.wait;
    if (live) alive += 1;
    const b = before.get(want);
    if (b.carrier != null && !exp.pick.room.seats.has(b.carrier)) carrierGone += 1;
    const now = Object.fromEntries(P.TEAMS.map((x) => [x, [...exp.pick.room.seats.values()].filter((y) => y.team === x).length]));
    if (P.TEAMS.some((x) => now[x] !== b.teams[x])) teamChanged += 1;
    t.steal = { live, teams: now };
  }
  for (const r of lobby.rooms.values()) {
    const seats = [...r.seats.values()];
    if (seats.length > P.ROOM_MAX || P.TEAMS.some((x) => seats.filter((y) => y.team === x).length > P.TEAM_MAX)) overCap += 1;
  }
  t.ok = ok;
  trials.push(t);
  return t;
}

try {
  // ---------------------------------------------------- 1) 난수 차림 200가지
  for (let i = 0; i < GOLD.trials; i++) {
    const lobby = lobbyOf();
    const device = newDevice();
    const nRooms = rnd(7);
    for (let k = 0; k < nRooms; k++) {
      const kind = KINDS[rnd(KINDS.length)];
      const room = makeRoom(lobby, kind);
      if (room && kind === "banned") room.bans = new Set([device]);
    }
    quickOnce(lobby, { device, harness: rnd(5) === 0, label: `난수${i + 1}` });
  }
  // 빼는 방 여덟 가지: 그 방 하나만 둔 로비 (새 방을 열어야 한다)
  const single = {};
  for (const kind of ["free", "solo", "hidden", "banned", "empty", "over", "score7", "full", "full10", "human-fight"]) {
    let tries = 0;
    for (;;) {
      const lobby = lobbyOf();
      const device = newDevice();
      const room = makeRoom(lobby, kind);
      if (kind === "banned") room.bans = new Set([device]);
      if (kind === "human-fight") room.match.since = room.tick - T(30); // 남은 싸움 90초: 곧 싸울 수 없는 방
      const exp = expected(lobby, device, false);
      if (exp.pick && tries++ < 20) continue; // 이 차림이 우연히 빼는 방이 아니면 다시 (끝나 가는 방 등은 늘 뺀다)
      const t = quickOnce(lobby, { device, harness: false, label: `빼는방_${kind}` });
      single[kind] = { why: Object.values(exp.why)[0], went: t.went };
      break;
    }
  }
  record.single = single;
  const kindsSeen = {};
  for (const t of trials) for (const w of Object.values(t.why)) kindsSeen[w ?? "후보"] = (kindsSeen[w ?? "후보"] ?? 0) + 1;
  record.kindsSeen = kindsSeen;
  record.trials = trials;
  const n = trials.length;
  // 앉지 못하면 빼야 할 방에도 가지 않는다: 아래 줄들은 모두 앉은 때에만 통과로 본다
  const seated = trials.filter((t) => !t.went.startsWith("못 들어감")).length;
  record.seated = seated;
  row("'아무 방이나' 로 앉은 몫", `${seated} / ${n}${seated < n ? ` (${[...new Set(trials.filter((t) => t.went.startsWith("못 들어감")).map((t) => t.went))].join(", ")})` : ""}`, `${n} / ${n}`, seated === n);
  row(`빼야 할 방으로 간 일 (${n}번, 본 방의 까닭 ${Object.entries(kindsSeen).map(([k, v]) => `${k} ${v}`).join(", ")})`, `${excluded}${excluded ? ` (${Object.entries(excludedHits).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}`, GOLD.excluded, excluded === GOLD.excluded && n >= GOLD.trials && seated === n);
  row("빼는 방 열 차림을 저마다 혼자 둔 로비에서 새 방을 연 몫", `${Object.values(single).filter((v) => v.went === "새 방").length} / ${Object.keys(single).length} (${Object.entries(single).map(([k, v]) => `${k}:${v.why}→${v.went}`).join(", ")})`, "10 / 10", Object.values(single).every((v) => v.went === "새 방"));
  const toHuman = trials.filter((t) => t.want !== "새 방");
  row(`셈한 답과 다른 방으로 간 일 (사람 방이 답인 ${toHuman.length}번, 새 방이 답인 ${n - toHuman.length}번)`, mismatch, GOLD.mismatch, mismatch === GOLD.mismatch);
  row("빈자리 있는 사람 방이 있을 때 그 방으로 간 몫", `${toHuman.filter((t) => t.went === t.want).length} / ${toHuman.length}`, "100%", toHuman.length > 0 && toHuman.every((t) => t.went === t.want));
  row(`하네스 열쇠 섞임 (하네스 ${trials.filter((t) => t.harness).length}번)`, mixed, GOLD.mixed, mixed === GOLD.mixed && seated === n);
  row(`싸움 중 봇 방으로 간 사람이 산 채로 바로 시작한 몫 (${steals}번)`, steals ? `${((alive / steals) * 100).toFixed(1)}%` : "못 잼", `${GOLD.alivePct}%`, steals >= 10 && alive === steals);
  row("폭탄 든 봇을 뺀 일, 팀의 사람 + 봇 수가 바뀐 일", `${carrierGone}, ${teamChanged}`, "0, 0", steals >= 10 && carrierGone === 0 && teamChanged === 0 && alive === steals);
  row("들어간 뒤 정원을 넘은 방 (자리 10, 팀마다 5)", overCap, GOLD.over, overCap === GOLD.over && seated === n);

  // ---------------------------------------------------- 2) 문턱을 켠 로비
  {
    const lobby = lobbyOf(true);
    for (let i = 0; i < 5; i++) A.noteLoad(lobby, 0.1, 3);
    const room = makeRoom(lobby, "bot-prep");
    for (let i = 0; i < 5; i++) A.noteLoad(lobby, 0.6, 3); // 잰 짐이 상한을 넘었다
    const toRoom = hello(lobby, { quick: true }, "붐빌때1");
    // 그 방도 막힌 뒤 (꽉 참): 새 방이 필요하다
    for (let i = 0; i < 9; i++) hello(lobby, { room: room.name });
    const busy = hello(lobby, { quick: true }, "붐빌때2");
    record.busy = { toRoom: toRoom.conn.room?.name === room.name, err: busy.err?.code ?? null, listed: Array.isArray(busy.err?.rooms) ? busy.err.rooms.length : null };
    row("붐빌 때 사람 방에 빈자리가 있으면 그 방으로", toRoom.conn.room?.name === room.name ? "그 방" : `못 감 (${toRoom.err?.code ?? toRoom.conn.room?.name ?? "-"})`, "그 방", toRoom.conn.room?.name === room.name);
    row("붐빌 때 갈 방이 없으면 busy 와 열린 방 목록", busy.err ? `${busy.err.code}, 목록 ${record.busy.listed ?? "없음"}` : busy.conn.room ? "새 방을 엶" : "답 없음", "busy, 목록 1 이상", busy.err?.code === "busy" && record.busy.listed >= 1);
  }

  // ---------------------------------------------------- 3) 실제 서버 프로세스, 60명이 한꺼번에
  {
    const srv = await startOpsServer({ out, imports: BAD.length ? ["quickbad.mjs"] : [], env: { HODL_QUICK_BAD: BAD.join(",") } });
    const people = [];
    try {
      const host = person(srv.ws, { name: "방주인", device: newDevice(), where: { create: true, ...BOTS } });
      await host.ready();
      const first = host.welcome?.room ?? null;
      for (let i = 0; i < GOLD.people; i++) people.push(person(srv.ws, { name: `동시${i + 1}`, device: newDevice(), where: { quick: true } }));
      await Promise.all(people.map((p) => p.ready()));
      await wait(1500); // 마지막 명단까지
      const rooms = new Map();
      for (const p of [host, ...people]) if (p.roster) {
        const prev = rooms.get(p.roster.room);
        if (!prev || p.roster.players.length >= prev.players.length) rooms.set(p.roster.room, p.roster);
      }
      // 방마다 마지막 명단: 가장 늦게 받은 것 (사람마다 받은 마지막 명단 가운데 그 방 사람이 가장 많은 것은 모두 같은 때의 것이 아닐 수 있다. 사람 수로 센다)
      const byRoom = {};
      for (const p of [host, ...people]) if (p.welcome) byRoom[p.welcome.room] = (byRoom[p.welcome.room] ?? 0) + 1;
      let over = 0;
      const shapes = [];
      for (const [name, r] of rooms) {
        const teams = Object.fromEntries(P.TEAMS.map((t) => [t, r.players.filter((x) => x.team === t).length]));
        const humans = r.players.filter((x) => !x.bot).length;
        if (r.players.length > P.ROOM_MAX || P.TEAMS.some((t) => teams[t] > P.TEAM_MAX) || (byRoom[name] ?? 0) > P.ROOM_MAX) over += 1;
        shapes.push({ name, seats: r.players.length, humans, people: byRoom[name] ?? 0, ...teams });
      }
      const unseated = people.filter((p) => !p.welcome).length;
      const partial = Object.values(byRoom).filter((v) => v < P.ROOM_MAX).length;
      record.burst = { first, rooms: shapes, unseated, refused: people.filter((p) => p.refused).map((p) => p.refused.code), firstGot: byRoom[first] ?? 0 };
      row(`60명이 한꺼번에 누른 뒤 정원을 넘은 방 (방 ${Object.keys(byRoom).length}, 사람 수 ${Object.values(byRoom).join(", ")})`, over, GOLD.over, over === GOLD.over && unseated === 0);
      row("앉지 못한 사람", `${unseated}${unseated ? ` (${[...new Set(record.burst.refused)].join(", ") || "답 없음"})` : ""}`, GOLD.unseated, unseated === GOLD.unseated);
      row("사람 방에 빈자리가 남았는데 새 방을 연 일 (사람 10 아래인 방, 먼저 있던 방의 사람)", `${partial}, 먼저 있던 방 ${byRoom[first] ?? 0}`, `1 이하, 10`, partial <= GOLD.partial && byRoom[first] === P.ROOM_MAX);
    } finally {
      for (const p of people) p.close();
      srv.stop();
    }
  }
} catch (e) {
  row("검사가 끝까지 돌았다", String(e.stack ?? e).split("\n").slice(0, 3).join(" / "), "끝까지", false);
}

record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 1));
console.log(table(["줄", "값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`결과: ${relative(ROOT, join(out, "결과.json"))}`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
