// 라운드 흐름과 전반 후반 (기획서 4-4, docs/하네스.md 51.4). 가상 시계의 서버 로비(rounds, bombs, bombteam 과 같은 길)에서 가짜 플레이어가
//  - 준비 (prep): 10명이 시작 자리 그대로(시험 자리 없이) 시간 종료로 8라운드까지. 준비가 시작된 틱마다 모두 그 라운드에 맡은 쪽의 시작 자리,
//    체력 100, 방탄 100 이고, 준비 동안 W, 뛰기, 쏘기를 누르고 있어도 움직인 거리 0, 쏜 발 0. 8라운드 준비에 공수가 바뀐다
//  - 판 셋 (matches): 10명이 다섯 짝으로 4m 떨어져 마주 선다 (시험 자리). 하네스가 정한 라운드 차례대로 이겨야 할 팀이 짝의 상대를 쏜다.
//    한 방에서 판 셋을 이어서: 8 대 0 (청랑), 8 대 7 (청랑, 적호가 7 대 0 으로 앞서다가), 7 대 7 다음 15라운드 (적호). 판 끝과 새 판, 공수,
//    다시 태어나지 않음, 결과의 쓰러뜨린 수와 쓰러진 수
//  - 자유 방 대조 (free): 3-7 그대로 쓰러진 틱 + 180 에 다시 태어남
//  - 들어오기 (join): 싸움 중에 들어온 사람은 그 라운드 내내 쓰러진 채, 다음 준비에 산다. 끊겼다 10초 뒤 돌아온 사람은 같은 자리
//  - 모자람 (short): 한 팀만 있으면 준비를 되풀이하고 싸움으로 넘어가지 않는다. 상대가 들어오면 그 뒤 처음 끝나는 준비에 싸움
//  - 지연 (delay): 왕복 100ms 흔들림 30ms 의 메모리 안 통로 아래에서 4-1 의 대본 다섯을 실제 설치와 해체로
// 정답은 하네스가 따로 셈한다: 시작 자리는 평면도, 쓰러짐은 snap 의 hits, 누른 틱은 snap 의 applied, 시간은 기획서의 규칙 표.
// 금은 기획서 4-4 의 '됐다' 와 '정한 것'. 잴 수 없는 줄은 '못 잼'.
//
//   cd harness && npm run roundflow
//   cd harness && npm run roundflow -- --part matches      # prep, matches, free, join, short, delay 가운데 하나
//   cd harness && npm run roundflow -- --root <다른 작업 사본> --label 고치기전

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import "./testseat.mjs";
import { atSpawn, createBombSession, isOpen, plantSpot } from "./bomblib.mjs";

const ARGS = process.argv.slice(2);
const arg = (name, dflt) => (ARGS.includes(name) ? ARGS[ARGS.indexOf(name) + 1] : dflt);
const PART = arg("--part", "all");
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const PLAN = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const GOLD = { spawnTol: 0.01, moved: 1e-9, prepShots: 0, respawns: 0, tickSlack: 0, statDiff: 0, freeRespawn: 180 };

const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const cantMeasure = (name, gold, why) => row(name, `못 잼 (${String(why).split("\n")[0]})`, gold, false);

function docRules() {
  const doc = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const out = {};
  for (const line of doc.slice(doc.indexOf("<!-- 폭탄전 규칙 표 시작 -->"), doc.indexOf("<!-- 폭탄전 규칙 표 끝 -->")).split("\n")) {
    const c = line.split("|").map((x) => x.trim());
    const k = c[2]?.match(/^`(\w+)`$/)?.[1];
    if (k) out[k] = Number(c[3]);
  }
  return out;
}
const DOC = docRules();
const T = (k) => Math.round(DOC[k] * 60);

async function load(rel) {
  const file = join(SRC, rel);
  if (!existsSync(file)) return { mod: null, why: `${rel} 이 없다` };
  try {
    return { mod: await import(pathToFileURL(file).href) };
  } catch (e) {
    return { mod: null, why: `${rel} 을 부르지 못함: ${e.message.split("\n")[0]}` };
  }
}
const L = { lobby: await load("server/src/lobby.js"), protocol: await load("shared/net/protocol.js"), collision: await load("shared/sim/collision.js") };
const BOXES = L.collision.mod.buildColliders(PLAN);
const P = plantSpot(PLAN, BOXES);
const session = (people, opts) => createBombSession(L.lobby.mod, L.protocol.mod, PLAN, people, opts);
const SPAWN = new Map(PLAN.spawns.map((s) => [s.id, s]));
const lastOf = (s) => s.bots[0].last();
const prepStarts = (me) => me.rounds.filter((r, i, a) => r.phase === "prep" && (i === 0 || a[i - 1].phase !== "prep" || a[i - 1].since !== r.since));
const downs = (s) => s.bots[0].hits.filter((h) => h[6] === 1);

// 다섯 짝: 청랑 i 는 (x, y) 에서 북쪽을, 적호 i 는 (x, y + 4) 에서 남쪽을 본다. 한 줄(y 같음)에 3m 넘게 떨어진 빈자리 다섯
let PAIRS = null;
for (let y = 10; y < 90 && !PAIRS; y++) {
  const row5 = [];
  for (let x = 6; x < 96 && row5.length < 5; x++) {
    if (row5.length && x - row5.at(-1)[0] < 3) continue;
    if (isOpen(PLAN, BOXES, x, y) && isOpen(PLAN, BOXES, x, y + 4) && isOpen(PLAN, BOXES, x, y + 2)) row5.push([x, y]);
  }
  if (row5.length === 5) PAIRS = row5;
}

function pairPeople() {
  const ppl = [];
  PAIRS.forEach(([x, y], i) => {
    ppl.push({ name: `청${i}`, team: "wolf", spawn: atSpawn(x, y, 0), pitch: -0.12 });
    ppl.push({ name: `적${i}`, team: "tiger", spawn: atSpawn(x, y + 4, 180), pitch: -0.12 });
  });
  return ppl;
}

// ------------------------------------------------------------ 준비 (시작 자리 그대로)

function partPrep() {
  const names = { spawn: "준비가 시작된 틱에 모두 맡은 쪽의 시작 자리, 체력 100, 방탄 100 (1 ~ 8라운드)", frozen: "준비 480틱 동안 W, 뛰기, 쏘기를 누르고 있어도 움직인 거리와 쏜 발", swap: "8라운드 준비에 공격이 적호, 시작 자리의 쪽이 바뀜" };
  const golds = { spawn: `${GOLD.spawnTol}m 안, 어긋난 사람 0`, frozen: "0m, 0발", swap: "1 ~ 7 청랑, 8 적호, 쪽 바뀜 10/10" };
  if (!L.lobby.mod) return Object.keys(names).forEach((k) => cantMeasure(names[k], golds[k], L.lobby.why));
  try {
    const ppl = [];
    for (let i = 0; i < 5; i++) ppl.push({ name: `청${i}`, team: "wolf" }, { name: `적${i}`, team: "tiger" });
    const s = session(ppl, { seed: 4500 });
    if (!s.room) throw new Error("방을 열지 못함");
    // 모두 늘 W, 뛰기, 쏘기를 누르고 있다 (준비가 아닐 때는 움직이고 쏜다. 상대는 멀다)
    for (const b of s.bots) Object.assign(b.ctrl, { forward: true, jump: true, fire: true });
    const bad = [];
    const moved = [];
    let shots = 0;
    const attack = [];
    const sides = {};
    let rounds = 0;
    const checkPrep = (since) => {
      const r = lastOf(s);
      attack.push(r.attack);
      const log = s.log.find((l) => l.t === since);
      for (const b of s.bots) {
        const seat = s.seat(b);
        const sp = SPAWN.get(b.welcome.spawn);
        const side = b.team === r.attack ? "attack" : "defend";
        const pos = log?.pos[b.name];
        if (!sp || sp.team !== side) bad.push(`${r.round}라 ${b.name} 쪽 ${sp?.team}`);
        else if (!pos || Math.hypot(pos.x - sp.at[0], pos.y - sp.at[1]) > GOLD.spawnTol) bad.push(`${r.round}라 ${b.name} 자리`);
        if (seat.game.health.hp !== 100 || seat.game.health.armor !== 100) bad.push(`${r.round}라 ${b.name} 체력`);
        (sides[r.round] ??= {})[b.name] = sp?.team;
      }
      // 준비 동안
      const start = Object.fromEntries(s.bots.map((b) => [b.name, s.pos(b)]));
      const j0 = s.bots.reduce((n, b) => n + b.judged.length, 0);
      s.run(T("prepSeconds") - 1);
      for (const b of s.bots) {
        const p = s.pos(b);
        moved.push(Math.hypot(p.x - start[b.name].x, p.y - start[b.name].y, p.z - start[b.name].z));
      }
      shots += s.bots.reduce((n, b) => n + b.judged.length, 0) - j0;
    };
    // 1라운드 준비는 방을 연 틱(0)에 시작했다
    s.step();
    s.log.unshift({ t: 0, pos: Object.fromEntries(s.bots.map((b) => [b.name, s.pos(b)])) });
    for (let k = 0; k < 8; k++) {
      const r = lastOf(s);
      if (r?.phase !== "prep") throw new Error(`준비가 아니다 (${r?.phase})`);
      checkPrep(r.since);
      rounds += 1;
      if (k === 7) break;
      // 시간 종료와 끝까지
      const want = r.round + 1;
      if (!s.run(T("roundSeconds") + T("endSeconds") + 200, () => lastOf(s)?.phase === "prep" && lastOf(s)?.round === want)) throw new Error(`${want}라운드 준비로 넘어가지 않음 (${lastOf(s)?.phase} ${lastOf(s)?.round})`);
    }
    row(names.spawn, bad.length ? `어긋남 ${bad.length}: ${bad.slice(0, 3).join(", ")}` : `${rounds}라운드 × 10명 모두 맞음`, golds.spawn, bad.length === 0 && rounds === 8);
    const mx = Math.max(...moved);
    row(names.frozen, `가장 멀리 ${mx.toFixed(6)}m, 쏜 발 ${shots}`, golds.frozen, mx <= GOLD.moved && shots === GOLD.prepShots);
    const flipped = s.bots.filter((b) => sides[1]?.[b.name] && sides[8]?.[b.name] && sides[1][b.name] !== sides[8][b.name]).length;
    const okSwap = attack.slice(0, 7).every((a) => a === "wolf") && attack[7] === "tiger" && flipped === 10;
    row(names.swap, `${attack.map((a) => (a === "wolf" ? "청" : "적")).join("")}, 쪽 바뀜 ${flipped}/10`, golds.swap, okSwap);
  } catch (e) {
    for (const k of Object.keys(names)) if (!rows.some((r) => r.name === names[k])) cantMeasure(names[k], golds[k], e.message);
  }
}

// ------------------------------------------------------------ 판 셋

// 라운드 차례: 'w' 청랑이 이김, 't' 적호가 이김
const MATCHES = [
  { name: "8 대 0 (청랑)", plan: "wwwwwwww", winner: "wolf", score: [8, 0] },
  { name: "8 대 7 (적호가 7 대 0 으로 앞서다 청랑)", plan: "tttttttwwwwwwww", winner: "wolf", score: [8, 7] },
  { name: "7 대 7 다음 15라운드 (적호)", plan: "wtwtwtwtwtwtwtt", winner: "tiger", score: [7, 8] },
];

function playRound(s, who) {
  const winners = s.bots.filter((b) => b.team === who);
  const losers = s.bots.filter((b) => b.team !== who);
  if (!s.run(T("prepSeconds") + 200, () => lastOf(s)?.phase === "fight")) throw new Error(`싸움으로 넘어가지 않음 (${lastOf(s)?.phase})`);
  let k = 0;
  const ok = s.run(1500, () => {
    k += 1;
    for (const b of winners) b.once = k % 20 === 0 ? { fire: true } : {};
    return !!lastOf(s)?.result || lastOf(s)?.phase === "over";
  });
  if (!ok) throw new Error(`라운드가 갈리지 않음 (${losers.filter((b) => !s.seat(b).game.health.dead).length}명 살아 있음)`);
  return lastOf(s);
}

function partMatches() {
  const names = {
    results: "판 셋의 라운드마다 이긴 팀 (하네스가 정한 차례)",
    attack: "라운드마다 공격팀 (1 ~ 7 청랑, 8 ~ 15 적호)",
    noRespawn: "싸움 중 쓰러진 사람이 그 라운드에 다시 태어난 일 (폭탄전 방)",
    prep: "준비가 시작된 틱에 모두 시험 자리, 체력 100, 방탄 100 (판 셋의 모든 라운드)",
    over: "판 끝: 이긴 팀과 점수, 들어간 틱 = 갈린 틱",
    restart: "결과 화면 600틱 뒤 0 대 0 의 1라운드 준비 (공격 청랑)",
    stats: "결과의 쓰러뜨린 수와 쓰러진 수 = snap 의 hits 로 센 것",
  };
  const golds = { results: "틀린 라운드 0", attack: "틀린 라운드 0", noRespawn: `${GOLD.respawns}`, prep: "어긋난 사람 0", over: "판 셋 모두 맞음, ± 0틱", restart: "± 0틱, 판 셋", stats: `다른 칸 ${GOLD.statDiff}` };
  if (!L.lobby.mod || !PAIRS) return Object.keys(names).forEach((k) => cantMeasure(names[k], golds[k], L.lobby.why ?? "짝 자리가 없다"));
  const bad = Object.fromEntries(Object.keys(names).map((k) => [k, []]));
  const seen = { rounds: 0, overs: 0, restarts: 0, statCells: 0 };
  try {
    const s = session(pairPeople(), { seed: 4600 });
    if (!s.room) throw new Error("방을 열지 못함");
    const byId = new Map(s.bots.map((b) => [b.welcome.id, b]));
    for (const m of MATCHES) {
      const hits0 = s.bots[0].hits.length;
      for (const [i, c] of [...m.plan].entries()) {
        const who = c === "w" ? "wolf" : "tiger";
        // 준비가 시작된 틱의 자리와 체력
        const r0 = lastOf(s);
        if (r0.phase !== "prep" || r0.round !== i + 1) bad.prep.push(`${m.name} ${i + 1}라 준비가 아님 (${r0.phase} ${r0.round})`);
        const log = s.log.find((l) => l.t === r0.since);
        for (const b of s.bots) {
          const [x, y] = b.spawn.slice(3).split(",").map(Number);
          const pos = log?.pos[b.name] ?? s.pos(b);
          if (Math.hypot(pos.x - x, pos.y - y) > GOLD.spawnTol || s.seat(b).game.health.hp !== 100 || s.seat(b).game.health.armor !== 100) bad.prep.push(`${m.name} ${i + 1}라 ${b.name}`);
        }
        const wantAttack = i + 1 <= DOC.halfRounds ? "wolf" : "tiger";
        if (r0.attack !== wantAttack) bad.attack.push(`${m.name} ${i + 1}라 ${r0.attack}`);
        const spawns0 = s.bots[0].spawns.length;
        const r = playRound(s, who);
        seen.rounds += 1;
        if (r.result?.winner !== who) bad.results.push(`${m.name} ${i + 1}라 ${r.result?.winner}`);
        // 끝(또는 판 끝) 동안 다시 태어난 일
        const last = i === m.plan.length - 1;
        if (!last) {
          const want = i + 2;
          s.run(T("endSeconds") + 100, () => lastOf(s)?.phase === "prep" && lastOf(s)?.round === want);
          const resp = s.bots[0].spawns.length - spawns0;
          if (resp) bad.noRespawn.push(`${m.name} ${i + 1}라 ${resp}`);
          continue;
        }
        // 판 끝
        const over = lastOf(s);
        if (over.phase !== "over") {
          bad.over.push(`${m.name} 판 끝이 아님 (${over.phase})`);
          throw new Error(`${m.name}: 판 끝으로 들어가지 않음 (${over.phase}, ${JSON.stringify(over.score)})`);
        }
        seen.overs += 1;
        const fin = over.final;
        const scoreOk = over.score?.wolf === m.score[0] && over.score?.tiger === m.score[1] && fin?.winner === m.winner;
        if (!scoreOk || over.since !== over.rt) bad.over.push(`${m.name} ${fin?.winner} ${over.score?.wolf}:${over.score?.tiger} 틱 ${over.since}/${over.rt}`);
        // 쓰러뜨린 수와 쓰러진 수: 이 판의 hits 로 센다
        const count = new Map();
        for (const h of s.bots[0].hits.slice(hits0)) {
          if (h[6] !== 1) continue;
          const k = (id) => count.get(id) ?? count.set(id, { kills: 0, deaths: 0 }).get(id);
          if (h[0] && h[0] !== h[1]) k(h[0]).kills += 1;
          k(h[1]).deaths += 1;
        }
        for (const b of s.bots) {
          const want = count.get(b.welcome.id) ?? { kills: 0, deaths: 0 };
          const got = fin?.players?.find((p) => p.id === b.welcome.id);
          seen.statCells += 2;
          if (!got || got.kills !== want.kills || got.deaths !== want.deaths) bad.stats.push(`${m.name} ${b.name} ${got?.kills}/${got?.deaths} (셈 ${want.kills}/${want.deaths})`);
        }
        // 새 판
        if (!s.run(T("overSeconds") + 100, () => lastOf(s)?.phase === "prep")) bad.restart.push(`${m.name} 새 판이 오지 않음`);
        else {
          const n = lastOf(s);
          if (n.since - over.since !== T("overSeconds") || n.round !== 1 || n.score.wolf !== 0 || n.score.tiger !== 0 || n.attack !== "wolf") bad.restart.push(`${m.name} +${n.since - over.since} ${n.round}라 ${n.score.wolf}:${n.score.tiger} ${n.attack}`);
          else seen.restarts += 1;
        }
        void byId;
      }
    }
  } catch (e) {
    bad.results.push(e.message);
  }
  const fmt = (k, okText) => (bad[k].length ? `${bad[k].length}: ${bad[k].slice(0, 2).join(", ")}` : okText);
  row(names.results, fmt("results", `라운드 ${seen.rounds}개 모두 맞음`), golds.results, bad.results.length === 0 && seen.rounds === 38);
  row(names.attack, fmt("attack", "모두 맞음"), golds.attack, bad.attack.length === 0 && seen.rounds === 38);
  row(names.noRespawn, bad.noRespawn.length ? `${bad.noRespawn.length}라운드: ${bad.noRespawn.slice(0, 2).join(", ")}` : "0", golds.noRespawn, bad.noRespawn.length === 0 && seen.rounds === 38);
  row(names.prep, fmt("prep", `라운드 ${seen.rounds}개 × 10명 모두 맞음`), golds.prep, bad.prep.length === 0 && seen.rounds === 38);
  row(names.over, fmt("over", `판 끝 ${seen.overs}번 모두 맞음`), golds.over, bad.over.length === 0 && seen.overs === 3);
  row(names.restart, fmt("restart", `새 판 ${seen.restarts}번 모두 +${T("overSeconds")}, 0 대 0, 1라운드, 청랑 공격`), golds.restart, bad.restart.length === 0 && seen.restarts === 3);
  row(names.stats, fmt("stats", `칸 ${seen.statCells}개 모두 같음`), golds.stats, bad.stats.length === 0 && seen.statCells === 60);
}

// ------------------------------------------------------------ 자유 방 대조

function partFree() {
  const name = "대조: 자유 방에서 쓰러진 틱 + 180 에 다시 태어남";
  const gold = `+${GOLD.freeRespawn} (± 0)`;
  if (!L.lobby.mod) return cantMeasure(name, gold, L.lobby.why);
  try {
    const [x, y] = PAIRS[0];
    const s = session([{ name: "가", team: "wolf", spawn: atSpawn(x, y, 0), pitch: -0.12 }, { name: "나", team: "tiger", spawn: atSpawn(x, y + 4, 180) }], { mode: null, seed: 4700 });
    let k = 0;
    s.run(1200, () => {
      s.가.once = k++ % 20 === 0 ? { fire: true } : {};
      return downs(s).length > 0;
    });
    const d = downs(s)[0];
    if (!d) throw new Error("쓰러뜨리지 못함");
    s.run(260, () => s.bots[0].spawns.some((x) => x[0] === s.나.welcome.id));
    const sp = s.bots[0].spawns.find((x) => x[0] === s.나.welcome.id);
    // 3-7 의 hits.mjs 와 같은 셈: 맞은 사람 판의 틱 (hits 의 쓰러진 틱 h[8], spawns 의 그 사람 판의 틱). 방 시각으로 재면 쓰러짐은 그 틱을
    // 돈 뒤의 판정이라 한 틱 어긋난다 (처음 판이 +181 이었다)
    row(name, sp ? `+${sp[1] - d[8]} (쓰러진 판 틱 ${d[8]}, 다시 ${sp[1]})` : "다시 태어나지 않음", gold, !!sp && sp[1] - d[8] === GOLD.freeRespawn);
  } catch (e) {
    cantMeasure(name, gold, e.message);
  }
}

// ------------------------------------------------------------ 들어오기와 돌아오기

function partJoin() {
  const n1 = "싸움 중에 들어온 사람: 그 라운드 내내 쓰러진 채, 다음 준비에 시작 자리에서 삶";
  const n2 = "끊겼다 10초 뒤 돌아온 사람: 같은 자리 (같은 라운드, 라운드가 넘어간 뒤)";
  if (!L.lobby.mod) return cantMeasure(n1, "살아 있던 틱 0, 다음 준비 틱에 삶", L.lobby.why), cantMeasure(n2, "같은 id 2/2", L.lobby.why);
  const R = L.lobby.mod;
  const P = L.protocol.mod;
  try {
    const [x, y] = PAIRS[0];
    const [x2, y2] = PAIRS[1];
    const s = session([
      { name: "가", team: "wolf", spawn: atSpawn(x, y, 0), pitch: -0.12 },
      { name: "나", team: "tiger", spawn: atSpawn(x, y + 4, 180) },
      { name: "라", team: "wolf", spawn: atSpawn(x2, y2, 0) },
    ], { seed: 4800 });
    if (!s.run(T("prepSeconds") + 100, () => lastOf(s)?.phase === "fight")) throw new Error("싸움으로 넘어가지 않음");
    s.run(30);
    // 다 가 적호로 들어온다 (방 이름으로, 시험 자리 나의 옆)
    const c = { name: "다", rounds: [], welcomes: [], seq: 0 };
    c.conn = R.connect(s.lobby, (msg) => {
      const m = JSON.parse(JSON.stringify(msg));
      if (m.t === "welcome") c.welcomes.push(m);
      if (m.t === "round") c.rounds.push(m);
    });
    R.receive(s.lobby, c.conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "다", room: s.bots[0].welcome.room, team: "tiger", spawn: atSpawn(x2, y2 + 4, 180) }));
    const cId = c.welcomes[0]?.id;
    const cSeat = () => s.room.seats.get(cId);
    const aliveTicks = [];
    const round0 = lastOf(s).round;
    // 라 가 끊긴다 (bye 없이)
    const 라 = s.라;
    const token = 라.welcome.token;
    R.disconnect(s.lobby, 라.conn);
    라.gone = true;
    // 가 가 나 를 쏜다 (다 는 쓰러진 채라 적호가 전멸)
    let k = 0;
    const sendC = () => R.receive(s.lobby, c.conn, JSON.stringify({ t: "input", seq: c.seq++, input: { forward: true, yaw: 0, pitch: 0 } }));
    // 10초 기다린 뒤 라 가 같은 라운드에 돌아온다 (쏘기 전에. 쏘면 라운드가 80틱 만에 갈린다)
    s.run(600, () => {
      sendC();
      if (cSeat() && !cSeat().game.health.dead) aliveTicks.push(s.t);
      return false;
    });
    라.connect();
    라.gone = false;
    R.receive(s.lobby, 라.conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "라", resume: token }));
    s.run(1500, () => {
      sendC();
      if (cSeat() && !cSeat().game.health.dead) aliveTicks.push(s.t);
      s.가.once = k++ % 20 === 0 ? { fire: true } : {};
      return lastOf(s)?.phase === "end";
    });
    const sameRound = 라.welcomes.at(-1)?.m;
    // 다음 준비
    s.run(T("endSeconds") + 100, () => {
      sendC();
      return lastOf(s)?.phase === "prep" && lastOf(s)?.round === round0 + 1;
    });
    const prep = lastOf(s);
    const cAlive = cSeat() && !cSeat().game.health.dead;
    const sp = c.welcomes.at(-1);
    const [cx, cy] = [x2, y2 + 4];
    const cp = cSeat()?.game.player;
    const atSpawnOk = cp && Math.hypot(cp.x - cx, cp.y - cy) <= GOLD.spawnTol;
    row(n1, `살아 있던 틱 ${aliveTicks.length} (구경 welcome ${c.welcomes[0]?.spectate ? "있음" : "없음"}), 다음 준비 ${prep.round}라에 ${cAlive ? "삶" : "쓰러짐"}, 시작 자리 ${atSpawnOk ? "맞음" : "어긋남"}, welcome ${c.welcomes.length}번`, "살아 있던 틱 0, 다음 준비 틱에 삶", aliveTicks.length === 0 && cAlive && atSpawnOk && !!c.welcomes[0]?.spectate && sp !== c.welcomes[0]);
    // 라운드가 넘어간 뒤 돌아오기: 다음 라운드의 싸움에서 라 가 끊기고, 다 는 나가고, 가 가 나 를 쏘아 라운드가 갈린다.
    // 다음 준비가 시작된 뒤 (끊긴 지 30초 안에) 라 가 돌아온다
    s.run(T("prepSeconds") + 200, () => lastOf(s)?.phase === "fight");
    R.disconnect(s.lobby, 라.conn);
    라.gone = true;
    const goneAt = s.t;
    R.receive(s.lobby, c.conn, JSON.stringify({ t: "bye" }));
    let k2 = 0;
    s.run(1200, () => {
      s.가.once = k2++ % 20 === 0 ? { fire: true } : {};
      return lastOf(s)?.phase === "prep";
    });
    s.run(60);
    const backAfter = s.t - goneAt;
    라.connect();
    라.gone = false;
    R.receive(s.lobby, 라.conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "라", resume: token }));
    const back2 = 라.welcomes.at(-1)?.m;
    const id0 = 라.welcomes[0].m.id;
    // 같은 라운드는 끊기기 전 판 그대로 (resumed), 라운드가 넘어간 뒤는 같은 자리에 새 판 (resumed 아님)
    const ok2 = sameRound?.id === id0 && sameRound?.resumed === true && back2?.id === id0 && back2?.resumed === false && backAfter < 30 * 60;
    row(n2, `같은 라운드 ${sameRound ? `id ${sameRound.id === id0 ? "같음" : "다름"}, 이어서 ${sameRound.resumed}` : "돌아오지 못함"}, 넘어간 뒤 (${(backAfter / 60).toFixed(1)}초) ${back2 ? `id ${back2.id === id0 ? "같음" : "다름"}, 새 판 ${back2.resumed === false}` : "못함"}`, "같은 id 2/2 (같은 라운드는 이어서, 넘어간 뒤는 새 판)", ok2);
  } catch (e) {
    for (const n of [n1, n2]) if (!rows.some((r) => r.name === n)) cantMeasure(n, "", e.message);
  }
}

// ------------------------------------------------------------ 모자람

function partShort() {
  const name = "한 팀만 있으면 준비를 다시 시작 (± 0틱), 싸움 0. 상대가 들어온 뒤 처음 끝나는 준비에 싸움";
  const gold = "다시 3번 모두 +480, 싸움 0, 들어온 뒤 싸움";
  if (!L.lobby.mod) return cantMeasure(name, gold, L.lobby.why);
  try {
    const [x, y] = PAIRS[0];
    const s = session([{ name: "가", team: "wolf", spawn: atSpawn(x, y, 0) }], { seed: 4900 });
    s.run(T("prepSeconds") * 3 + 30);
    const preps = prepStarts(s.가).map((r) => r.since);
    const fights = s.가.rounds.filter((r) => r.phase === "fight").length;
    const gaps = preps.slice(1).map((v, i) => v - preps[i]);
    // 상대가 들어온다
    const R = L.lobby.mod;
    const c = R.connect(s.lobby, () => {});
    R.receive(s.lobby, c, JSON.stringify({ t: "hello", protocol: L.protocol.mod.PROTOCOL, name: "나", room: s.가.welcome.room, team: "tiger", spawn: atSpawn(x, y + 4, 180) }));
    const joinT = s.t;
    s.run(T("prepSeconds") + 30, () => lastOf(s)?.phase === "fight");
    const f = lastOf(s);
    const lastPrep = preps.at(-1);
    const wantFight = lastPrep + Math.ceil((joinT - lastPrep + 1) / T("prepSeconds")) * T("prepSeconds");
    const ok = preps.length >= 4 && gaps.every((g) => g === T("prepSeconds")) && fights === 0 && f?.phase === "fight" && f.since === wantFight;
    row(name, `준비 ${preps.join(", ")} (간격 ${gaps.join(", ")}), 싸움 ${fights}, 들어온 틱 ${joinT} 뒤 싸움 ${f?.phase === "fight" ? f.since : "없음"} (기대 ${wantFight})`, gold, ok);
  } catch (e) {
    cantMeasure(name, gold, e.message);
  }
}

// ------------------------------------------------------------ 지연 아래 대본 다섯

function partDelay() {
  const CASES = [
    { id: "exploded", name: "폭발", side: "attack" },
    { id: "defendersDown", name: "수비팀 전멸", side: "attack" },
    { id: "defused", name: "해체", side: "defend" },
    { id: "timeUp", name: "시간 종료", side: "defend" },
    { id: "attackersDown", name: "설치 전 공격팀 전멸", side: "defend" },
  ];
  const gold = "이긴 팀, 까닭, +1, +0, 끝난 틱 ± 0 (설치 +180, 해체 +420)";
  if (!L.lobby.mod) return CASES.forEach((c) => cantMeasure(`지연 아래 ${c.name}`, gold, L.lobby.why));
  const SOUTH = atSpawn(P[0], P[1], 180);
  const NORTH = atSpawn(P[0], P[1] + 4, 180);
  const NEAR = atSpawn(P[0], P[1] + 1.1, 180);
  for (const c of CASES) {
    const name = `지연 아래 ${c.name} (왕복 100ms 흔들림 30ms)`;
    try {
      const spots = { defendersDown: [NORTH, SOUTH], defused: [SOUTH, NEAR] }[c.id] ?? [SOUTH, NORTH];
      const s = session([{ name: "가", team: "wolf", spawn: spots[0], pitch: -0.12 }, { name: "나", team: "tiger", spawn: spots[1], pitch: -0.12 }], { seed: 5000, delay: { ms: 50, jitter: 15 } });
      if (!s.run(T("prepSeconds") + 200, () => lastOf(s)?.phase === "fight")) throw new Error("싸움으로 넘어가지 않음");
      const fightAt = lastOf(s).since;
      s.run(30);
      const notes = [];
      let expect = null;
      const plant = () => {
        const q = s.가.seq;
        s.가.ctrl.use = true;
        s.run(T("plantSeconds") + 60, () => lastOf(s)?.planted != null);
        s.가.ctrl.use = false;
        s.run(10);
        const pressed = s.가.seqRt.get(q);
        const planted = lastOf(s)?.planted;
        notes.push(`설치 ${planted} (누름 ${pressed} +${planted - pressed})`);
        if (planted == null || planted - pressed !== T("plantSeconds")) throw new Error(`설치 ${planted} 누름 ${pressed}`);
        return planted;
      };
      const kill = (shooter) => {
        let k = 0;
        s.run(800, () => {
          shooter.once = k++ % 20 === 0 ? { fire: true } : {};
          return downs(s).length > 0;
        });
        return downs(s)[0]?.[7] ?? null;
      };
      if (c.id === "exploded") expect = plant() + T("bombSeconds");
      else if (c.id === "defendersDown") expect = kill(s.가);
      else if (c.id === "attackersDown") expect = kill(s.나);
      else if (c.id === "timeUp") expect = fightAt + T("roundSeconds");
      else {
        plant();
        s.run(60);
        const q = s.나.seq;
        s.나.ctrl.use = true;
        s.run(T("defuseSeconds") + 60, () => !!lastOf(s)?.result);
        expect = s.나.seqRt.get(q) + T("defuseSeconds");
        notes.push(`해체 누름 ${s.나.seqRt.get(q)}`);
      }
      s.run(T("roundSeconds") + T("bombSeconds") + 300, () => !!lastOf(s)?.result);
      const end = lastOf(s);
      const winner = c.side === "attack" ? end.attack : end.attack === "wolf" ? "tiger" : "wolf";
      const loser = winner === "wolf" ? "tiger" : "wolf";
      const ok = end.result?.winner === winner && end.result?.reason === c.id && end.score?.[winner] === 1 && end.score?.[loser] === 0 && end.since === expect;
      row(name, `${end.result?.winner} ${end.result?.reason} ${end.score?.wolf}:${end.score?.tiger}, 끝 ${end.since} (기대 ${expect})${notes.length ? `, ${notes.join(", ")}` : ""}`, gold, ok);
    } catch (e) {
      cantMeasure(name, gold, e.message);
    }
  }
}

// ------------------------------------------------------------ 돌리기

const OUT = makeOutDir("roundflow");
console.log(`라운드 흐름과 전반 후반 (기획서 4-4, docs/하네스.md 51.4) — ${LABEL}${SRC === ROOT ? "" : ` (${SRC})`}`);
const t0 = performance.now();
const want = (p) => PART === "all" || PART === p;
if (want("prep")) partPrep();
if (want("matches")) partMatches();
if (want("free")) partFree();
if (want("join")) partJoin();
if (want("short")) partShort();
if (want("delay")) partDelay();
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
const failed = rows.filter((r) => !r.ok).length;
console.log(`${rows.length}줄 가운데 ${failed}줄 떨어짐, ${secs}초. 기록: ${relative(ROOT, OUT)}/결과.json`);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, part: PART, seconds: Number(secs), rows }, null, 2));
exitWith(failed ? 1 : 0);
