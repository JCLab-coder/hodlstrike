// 쓰러뜨림 칸과 점수판의 차례 검사 (2026-11-18, 기획서 5-7 다섯째 지시의 배포 뒤 서울, docs/하네스.md 55장). 금은 docs/하네스.md 55장의 표에서 읽는다.
// 서울 사람 판에서 화면의 쓰러뜨림 칸이 한 번의 쓰러뜨림에 4 에서 6 으로 올랐다가 1초 뒤 점수판에 5 로 내려왔다. 서버가 같은 틱에 점수판을
// snap 앞에 보내, 쓰러뜨린 수를 이미 센 점수판이 먼저 닿고 그 쓰러뜨림의 맞힘이 실린 snap 이 뒤에 닿았다. 사람 판은 쓰러뜨림이 점수판 틱에
// 걸칠 때만 잡아 (서울 한 판에 한 번) 일부러 틀린 사본으로 떨어뜨려 보일 수 없어, 서버 방을 봇으로 돌려 자리마다 받은 소식을 받은 차례대로
// 화면의 쓰러뜨림 칸과 같은 셈 (client/src/view/guide.js 의 hits 와 board) 에 넣고, 칸이 서버의 쓰러뜨린 수보다 앞선 번을 센다.
//
//   cd harness && npm run killboard                 # 지금 판
//   cd harness && npm run killboard -- --bad        # 일부러 틀린 사본 (점수판을 snap 앞에 보내던 꼴): 앞선 번 줄이 떨어져야 한다
//   cd harness && npm run killboard -- --rounds 60  # 짧게

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { loadSrc } from "./botsenselib.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const BAD = args.includes("--bad");
const ROUNDS = Number(opt("--rounds", 300));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ------------------------------------------------------------ 금 (docs/하네스.md 55장)
const md = readFileSync(join(ROOT, "docs", "하네스.md"), "utf8");
const gm = md.match(/<!-- 쓰러뜨림 칸 목표 시작 -->([\s\S]*?)<!-- 쓰러뜨림 칸 목표 끝 -->/);
if (!gm) throw new Error("docs/하네스.md 에 '쓰러뜨림 칸 목표' 표가 없다");
const GOLD = {};
for (const [name, key, min, max] of gm[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))) {
  const num = (s) => (s === "-" ? null : Number(s));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
}
const rows = [];
let failed = 0;
function check(key, value, note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}` : g.min !== null ? `${g.min} 이상` : `${g.max} 이하`;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${value}${note ? ` (${note})` : ""}`, gt]);
}

const out = makeOutDir(BAD ? "killboard-bad" : "killboard");

// ------------------------------------------------------------ 일부러 틀린 사본: 점수판을 같은 틱의 snap 앞에 보낸다
let SRC = ROOT;
let tmp = null;
if (BAD) {
  tmp = mkdtempSync(join(tmpdir(), "killboard-bad-"));
  for (const d of ["shared", "server/src", "maps"]) cpSync(join(ROOT, d), join(tmp, d), { recursive: true });
  const f = join(tmp, "server", "src", "room.js");
  let s = readFileSync(f, "utf8");
  const start = s.indexOf("  if (room.match && rt % BOARD_TICKS === 0) {");
  const end = s.indexOf("  }\n", start) + 4;
  const snapAt = s.indexOf("  if (rt % SNAP_TICKS === 0) {");
  if (start < 0 || snapAt < 0 || start < snapAt) throw new Error("room.js 에서 점수판과 snap 보내기를 찾지 못했다 (이미 snap 앞이면 틀린 사본이 아니다)");
  const block = s.slice(start, end);
  s = s.slice(0, start) + s.slice(end);
  s = s.replace("  if (rt % SNAP_TICKS === 0) {", block + "  if (rt % SNAP_TICKS === 0) {");
  writeFileSync(f, s);
  SRC = tmp;
}

// ------------------------------------------------------------ 돌리기
const mods = await loadSrc(SRC);
const BOTS = await import(pathToFileURL(join(SRC, "server", "src", "bots.js")).href);
const { plan, R, ROOM } = mods;
let kills = 0;
let over = 0;
let boards = 0;
const ex = [];
let rounds = 0;
const per = Math.ceil(ROUNDS / 3);
for (const seed of [9700, 9701, 9702]) {
  const lobby = R.createLobby({ plan, map: "byeotgol", seed });
  const room = ROOM.createRoom({ name: `k${seed}`, plan, map: "byeotgol", seed, boxes: lobby.boxes, mode: "bomb" });
  lobby.rooms.set(room.name, room);
  for (let k = 0; k < 10; k++) BOTS.addBot(room, { id: lobby.nextId++, team: k % 2 ? "tiger" : "wolf", level: "normal" });
  const seats = [...room.seats.values()];
  const teamOf = new Map(seats.map((s) => [s.id, s.team]));
  for (const seat of seats) {
    // 화면의 쓰러뜨림 칸과 같은 셈 (client/src/view/guide.js): 새 판 (1라운드 준비) 에 0, snap 의 맞힘 가운데 내가 상대를 쓰러뜨린 것마다 +1,
    // 점수판이 오면 점수판의 내 쓰러뜨린 수로
    let cell = 0;
    let ahead = false;
    const truth = () => room.stats?.get(seat.id)?.kills ?? 0;
    const orig = seat.conn.send;
    seat.conn.send = (m) => {
      orig?.call(seat.conn, m);
      if (m.t === "round" && m.round === 1 && m.phase === "prep") cell = 0;
      else if (m.t === "board") {
        boards++;
        const mine = (m.players ?? []).find((p) => p[0] === seat.id);
        if (mine) cell = mine[1];
      } else if (m.t === "snap") {
        for (const h of m.hits ?? []) {
          const [shooter, victim, , , , , killed] = h;
          if (!killed || shooter !== seat.id || victim === seat.id || teamOf.get(victim) === seat.team) continue;
          cell += 1;
          kills++;
        }
      }
      // 소식 하나를 받은 뒤 칸이 서버의 쓰러뜨린 수보다 앞서게 된 번 (앞선 채 이어지는 동안은 한 번. 서버는 맞힘을 판정한 틱에 센다: 칸은 늦을 수는
      // 있어도 앞설 수는 없다)
      // 쓰러뜨린 수를 싣는 소식 (snap, board) 을 받은 뒤에만 견준다 (새 판의 welcome 은 서버의 수를 0 으로 되돌린 틱에 오고, 칸은 그 틱의 1라운드 준비
      // 소식에 0 이 된다. 같은 틱의 소식 사이다)
      if (m.t !== "snap" && m.t !== "board") return;
      const now = cell > truth();
      if (now && !ahead) {
        over++;
        if (ex.length < 3) ex.push(`${seat.id}번 방 시각 ${room.tick} 칸 ${cell} 서버 ${truth()} (${m.t})`);
      }
      ahead = now;
    };
  }
  let last = null;
  let n = 0;
  while (n < per) {
    R.stepLobby(lobby);
    const m = room.match;
    const k = m ? `${m.round}:${m.attack}` : null;
    if (k && k !== last) {
      if (last) n++;
      last = k;
    }
  }
  rounds += n;
  log(`씨앗 ${seed}: ${n}라운드, 쓰러뜨림 ${kills}, 앞선 번 ${over}`);
}
if (tmp) rmSync(tmp, { recursive: true, force: true });

check("kb_kills", kills, `${rounds}라운드, 점수판 ${boards}`);
check("kb_over", over, ex.join(" / "));
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
writeFileSync(join(out, "결과.json"), JSON.stringify({ bad: BAD, rounds, kills, over, boards, ex, rows, failed }, null, 1));
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/하네스.md 55장)`);
