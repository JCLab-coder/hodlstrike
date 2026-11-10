// 폭탄전 규칙 표와 라운드 상태 (기획서 4-1, docs/하네스.md 51.1). 승리 조건 다섯 가지를 가짜 플레이어로 일부러 하나씩 일으켜
// 맞는 팀이 이기고 점수가 1 오르는지, 그 틱이 일이 일어난 틱과 같은지 잰다.
//
//  - 규칙 표 (rules): 기획서 4-1 의 표를 읽어 shared/rules.js 와 견주고, 판정 코드와 서버에 규칙 숫자를 따로 적은 곳을 찾는다.
//  - 가상 시계 (virtual): 서버 로비(server/src/lobby.js)를 이 Node 안에서 부르고 틱을 이 스크립트가 넘긴다 (simsync 와 같은 길).
//    가짜 플레이어 둘이 전선 모양(JSON 글자) 그대로 입력을 넣는다. 쓰러뜨리기는 진짜 쏘기로 (참매, 4m 앞 등). 설치와 해체는 지점 안에
//    서서 E 를 누르고 있어 한다 (4-2. 4-1 에서는 하네스만 켜는 시험 길 testbomb.mjs 였고 4-2 에서 지웠다). 둘은 시험 자리 길로 장터 안에 선다.
//    같은 틱의 동시 전멸과 같은 틱 해체와 폭발은 판정 코드(shared/sim/round.js)를 바로 부른다.
//  - 실제 서버 (live): server/src/main.js 를 실제 프로세스로 띄우고 Node 웹소켓으로 붙어 실제 시계로 '해체' 대본 하나.
// 금은 기획서 4-1 의 '됐다' 에 먼저 적었다. 끝나야 할 틱의 정답은 코드가 아니라 기획서의 규칙 표에서 셈한다.
// 판정 코드나 서버가 없어 잴 수 없는 줄은 '못 잼' 으로 떨어뜨린다 (통과로 치지 않는다).
//
//   cd harness && npm run rounds
//   cd harness && npm run rounds -- --part virtual           # rules, virtual, live 가운데 하나
//   cd harness && npm run rounds -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
// 같은 프로세스 안의 로비도 시험 자리와 폭탄 시험 길을 받게
import "./testseat.mjs";
import { atSpawn, plantSpot } from "./bomblib.mjs";

const ARGS = process.argv.slice(2);
const arg = (name, dflt) => (ARGS.includes(name) ? ARGS[ARGS.indexOf(name) + 1] : dflt);
const PART = arg("--part", "all");
const SRC = resolve(arg("--root", ROOT)); // 잴 작업 사본 (shared, server, maps)
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const PLAN = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));

// ------------------------------------------------------------ 금 (기획서 4-1)

const TICK_RATE = 60;
const GOLD = {
  tickSlack: 0, // 끝난 틱, 넘어간 틱 (± 틱)
  lies: 300, // 거짓 메시지 수
  liesChanged: 0,
  freeRounds: 0,
};
// 승리 조건 다섯: 이겨야 할 쪽(공격, 수비)과 까닭
const CASES = [
  { id: "exploded", name: "폭발", side: "attack" },
  { id: "defendersDown", name: "수비팀 전멸", side: "attack" },
  { id: "defused", name: "해체", side: "defend" },
  { id: "timeUp", name: "시간 종료", side: "defend" },
  { id: "attackersDown", name: "설치 전 공격팀 전멸", side: "defend" },
];
// 기획서 표의 열쇠 모두 (4-1 의 여덟에 4-2 에서 폭발 피해, 반지름, 해체 거리, 시선을 더했다)

const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const cantMeasure = (name, gold, why) => row(name, `못 잼 (${why})`, gold, false);

// ------------------------------------------------------------ 기획서의 규칙 표 (정답은 여기서)

function docRules() {
  const doc = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const a = doc.indexOf("<!-- 폭탄전 규칙 표 시작 -->");
  const b = doc.indexOf("<!-- 폭탄전 규칙 표 끝 -->");
  if (a < 0 || b < a) throw new Error("기획서 4-1 의 폭탄전 규칙 표 표시가 없다");
  const out = {};
  for (const line of doc.slice(a, b).split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    const key = cells[2]?.match(/^`(\w+)`$/)?.[1];
    if (key) out[key] = Number(cells[3]);
  }
  return out;
}
const DOC = docRules();
const RULE_KEYS = Object.keys(DOC);
const T = (key) => Math.round(DOC[key] * TICK_RATE); // 기획서 표의 초를 틱으로

// ------------------------------------------------------------ 모듈 (잴 작업 사본에서)

async function load(relPath) {
  const file = join(SRC, relPath);
  if (!existsSync(file)) return { mod: null, why: `${relPath} 이 없다` };
  try {
    return { mod: await import(pathToFileURL(file).href) };
  } catch (e) {
    return { mod: null, why: `${relPath} 을 부르지 못함: ${e.message.split("\n")[0]}` };
  }
}
const L = {
  lobby: await load("server/src/lobby.js"),
  protocol: await load("shared/net/protocol.js"),
  rules: await load("shared/rules.js"),
  collision: await load("shared/sim/collision.js"),
  round: await load("shared/sim/round.js"),
};

// ------------------------------------------------------------ 규칙 표

function partRules() {
  const name = "규칙 숫자가 기획서 표와 shared/rules.js 에서 같다";
  const missing = RULE_KEYS.filter((k) => !Number.isFinite(DOC[k]));
  if (missing.length) return cantMeasure(name, "다른 것 0", `기획서 표에 없는 열쇠 ${missing.join(", ")}`);
  if (!L.rules.mod) return cantMeasure(name, "다른 것 0", L.rules.why);
  const table = L.rules.mod.BOMB ?? {};
  const keys = [...new Set([...RULE_KEYS, ...Object.keys(table)])];
  const diff = keys.filter((k) => table[k] !== DOC[k]).map((k) => `${k} 표 ${DOC[k]} 코드 ${table[k]}`);
  row(name, diff.length ? `다름 ${diff.length}: ${diff.join(", ")}` : `다른 것 0 (${keys.length} 열쇠)`, "다른 것 0", diff.length === 0);
}

function partRuleSpots() {
  // 판정 코드와 서버가 규칙 시간을 rules.js 에서만 읽는가: round.js 가 rules.js 를 부르고, 규칙 숫자를 따로 적은 곳이 없다
  const name2 = "판정 코드와 서버에 규칙 숫자를 따로 적은 곳";
  const files = ["shared/sim/round.js", "server/src/room.js", "server/src/lobby.js", "server/src/main.js"];
  if (!existsSync(join(SRC, files[0]))) return cantMeasure(name2, "0, round.js 가 rules.js 를 부름", `${files[0]} 이 없다`);
  const roundSrc = readFileSync(join(SRC, files[0]), "utf8");
  const reads = /from\s+["']\.\.\/rules\.js["']/.test(roundSrc);
  const tickValues = RULE_KEYS.filter((k) => k.endsWith("Seconds")).map(T);
  const secValues = RULE_KEYS.map((k) => DOC[k]).filter((v) => v >= 3);
  const hits = [];
  for (const f of files) {
    const p = join(SRC, f);
    if (!existsSync(p)) continue;
    readFileSync(p, "utf8").split("\n").forEach((line, i) => {
      // '규칙 숫자 아님' 표시를 단 줄은 건너뛴다 (2026-11-10 4-4: 결과 화면 600틱이 서버 기록의 '600줄마다' 와 숫자만 같았다)
      if (line.includes("규칙 숫자 아님")) return;
      const code = line.replace(/\/\/.*$/, "");
      // 틱으로 바꾼 값 그대로, 또는 초를 ticks() 에 바로 넣은 것
      const lit = [...code.matchAll(/\b\d[\d_]*\b/g)].map((m) => Number(m[0].replace(/_/g, "")));
      if (lit.some((v) => tickValues.includes(v)) || [...code.matchAll(/ticks\(\s*(\d+(?:\.\d+)?)\s*\)/g)].some((m) => secValues.includes(Number(m[1])))) hits.push(`${f}:${i + 1}`);
    });
  }
  row(name2, `${hits.length}${hits.length ? ` (${hits.slice(0, 4).join(", ")})` : ""}, round.js 가 rules.js 를 ${reads ? "부름" : "부르지 않음"}`, "0, round.js 가 rules.js 를 부름", hits.length === 0 && reads);
}

// ------------------------------------------------------------ 가상 시계의 가짜 플레이어

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
const AIM = { yaw: Math.PI, pitch: -0.12 }; // 남쪽, 4m 앞 사람의 몸통
// 자리: 장터 안의 빈자리 P (남쪽 자리, 설치하는 곳), 그 4m 북쪽 (쏘는 사람이 남쪽 사람의 등을 본다), 1.1m 북쪽 (해체하는 사람). 모두 남쪽을 본다
const SPOT = L.collision.mod ? plantSpot(PLAN, L.collision.mod.buildColliders(PLAN)) : [18, 49];
const SOUTH = atSpawn(SPOT[0], SPOT[1], 180);
const NORTH = atSpawn(SPOT[0], SPOT[1] + 4, 180);
const NEAR = atSpawn(SPOT[0], SPOT[1] + 1.1, 180);

// 한 판: 새 로비, 폭탄전 방. a, b: { team, spawn }. 둘 다 남쪽을 본다
function createSession({ mode = "bomb", a, b }) {
  const R = L.lobby.mod;
  const P = L.protocol.mod;
  const lobby = R.createLobby({ plan: PLAN, map: "byeotgol", seed: 4100 });
  const s = { lobby, t: 0, bots: [] };
  const bot = (name, hello) => {
    const me = { name, welcome: null, rounds: [], hits: [], errors: [], snaps: 0, snapRounds: 0, seq: 0, seqRt: new Map(), fireEvery: 0, firing: false, use: false, conn: null };
    me.conn = R.connect(lobby, (msg) => {
      const m = JSON.parse(JSON.stringify(msg)); // 전선과 같게
      if (m.t === "welcome") {
        me.welcome = m;
        if (m.round) me.rounds.push(m.round);
      } else if (m.t === "round") me.rounds.push(m);
      else if (m.t === "snap") {
        me.snaps += 1;
        if (m.round) me.snapRounds += 1;
        me.snapJudged = (me.snapJudged ?? 0) + (m.judged?.length ?? 0);
        // applied 의 k 번째는 방 시각 rt - (길이 - 1) + k 에 쓴 입력
        m.applied.forEach((seq, i) => seq != null && me.seqRt.set(seq, m.rt - (m.applied.length - 1) + i));
        for (const h of m.hits ?? []) me.hits.push(h);
      } else if (m.t === "error") me.errors.push(m);
    });
    me.send = (obj) => R.receive(lobby, me.conn, JSON.stringify(obj));
    me.send({ t: "hello", protocol: P.PROTOCOL, name, ...hello });
    me.last = () => me.rounds.at(-1) ?? null;
    s.bots.push(me);
    return me;
  };
  s.A = bot("가", { create: true, ...(mode ? { mode } : {}), team: a.team, spawn: a.spawn });
  const roomName = s.A.welcome?.room;
  s.B = roomName ? bot("나", { room: roomName, team: b.team, spawn: b.spawn }) : null;
  s.room = roomName ? lobby.rooms.get(roomName) : null;
  // 한 틱: 사람마다 입력 하나, 그리고 서버 한 틱. 쏘는 사람은 fireEvery 틱마다 한 틱 누른다
  s.step = () => {
    for (const me of s.bots) {
      const fire = me.firing && me.fireEvery > 0 && s.t % me.fireEvery === 0;
      me.send({ t: "input", seq: me.seq++, input: { ...NEUTRAL, ...AIM, fire, use: !!me.use } });
    }
    R.stepLobby(lobby);
    s.t += 1;
  };
  s.run = (n, stop = () => false) => {
    for (let i = 0; i < n; i++) {
      s.step();
      if (stop()) return true;
    }
    return false;
  };
  s.nextRt = () => s.t + 1; // 다음 stepLobby 가 도는 방 시각 (방은 로비와 같은 틱에 생겼다)
  s.match = () => s.room?.match ?? null;
  // E 를 누르고 있어 설치한다 (설치된 방 시각을 돌려준다)
  s.plant = (me) => {
    me.use = true;
    s.run(T("plantSeconds") + 60, () => me.last()?.planted != null);
    me.use = false;
    s.step();
    if (me.last()?.planted == null) throw new Error("설치되지 않음");
    return me.last().planted;
  };
  s.waitPhase = (phase, max) => s.run(max, () => s.A.last()?.phase === phase);
  return s;
}

const downs = (bot) => bot.hits.filter((h) => h[6] === 1); // snap 의 hits: [쏜, 맞은, 부위, 원, 피해, 체력, 쓰러짐, 방 시각, ...]

// 대본 하나를 돌려 결과를 돌려준다
function runCase(id) {
  // 청랑 = 첫 라운드 공격 (자리 번호가 가장 작아 폭탄 주인). 쏘는 사람이 북쪽에 선다
  const spots = { defendersDown: [NORTH, SOUTH], defused: [SOUTH, NEAR] }[id] ?? [SOUTH, NORTH];
  const s = createSession({ a: { team: "wolf", spawn: spots[0] }, b: { team: "tiger", spawn: spots[1] } });
  const out = { s, expectEnd: null, notes: [] };
  if (!s.room) throw new Error(`방을 열지 못함 (${s.A.errors.map((e) => e.code).join(", ") || "welcome 없음"})`);
  if (!s.waitPhase("fight", T("prepSeconds") + 120)) throw new Error("싸움으로 넘어가지 않았다 (round 소식 없음)");
  out.fightAt = s.A.last().since;
  const plant = () => s.plant(s.A);
  const kill = (shooter, victim) => {
    shooter.fireEvery = 20;
    shooter.firing = true;
    const ok = s.run(600, () => downs(victim).length > 0);
    shooter.firing = false;
    if (!ok) throw new Error(`${victim.name} 을 600틱 안에 쓰러뜨리지 못함`);
    return downs(victim)[0][7];
  };
  if (id === "exploded") {
    s.run(60);
    out.plantAt = plant();
    out.expectEnd = out.plantAt + T("bombSeconds");
  } else if (id === "defendersDown") {
    s.run(30);
    out.expectEnd = kill(s.A, s.B);
  } else if (id === "defused") {
    s.run(60);
    out.plantAt = plant();
    s.run(120);
    // 해체: 누른 입력이 쓰인 방 시각 + defuseSeconds (snap 의 applied 로 셈한다)
    s.B.use = true;
    const q = s.B.seq;
    s.run(T("defuseSeconds") + 60, () => s.A.last()?.phase === "end");
    out.expectEnd = s.B.seqRt.get(q) + T("defuseSeconds");
  } else if (id === "timeUp") {
    out.expectEnd = out.fightAt + T("roundSeconds");
  } else if (id === "attackersDown") {
    s.run(30);
    out.expectEnd = kill(s.B, s.A);
  } else if (id === "afterPlantWipe") {
    s.run(30);
    out.plantAt = plant();
    out.wipeAt = kill(s.B, s.A);
    out.endedAtWipe = s.A.last()?.phase === "end" || !!s.match()?.result;
    out.expectEnd = out.plantAt + T("bombSeconds");
  }
  // 끝날 때까지
  s.run(T("roundSeconds") + T("bombSeconds") + 600, () => s.A.last()?.phase === "end");
  out.end = s.A.last();
  // 다음 라운드의 준비와 싸움까지
  s.run(T("endSeconds") + 60, () => s.A.last()?.phase === "prep" && s.A.last()?.round === 2);
  out.nextPrep = s.A.last();
  s.run(T("prepSeconds") + 60, () => s.A.last()?.phase === "fight" && s.A.last()?.round === 2);
  out.nextFight = s.A.last();
  return out;
}

const sideTeam = (match0, side) => (side === "attack" ? match0.attack : match0.attack === "wolf" ? "tiger" : "wolf");

function partVirtual() {
  if (!L.lobby.mod || !L.protocol.mod) {
    for (const c of CASES) cantMeasure(`${c.name}: 이긴 팀, 까닭, +1, +0`, "틀린 칸 0", L.lobby.why ?? L.protocol.why);
    return;
  }
  const results = {};
  for (const c of [...CASES.map((x) => x.id), "afterPlantWipe"]) {
    try {
      results[c] = runCase(c);
    } catch (e) {
      results[c] = { error: e.message };
    }
  }

  // 승리 조건 다섯: 이긴 팀, 까닭, 이긴 팀 +1, 진 팀 +0
  const g5 = "틀린 칸 0 (이긴 팀, 까닭, +1, +0)";
  for (const c of CASES) {
    const r = results[c.id];
    const name = `${c.name}: ${c.side === "attack" ? "공격" : "수비"} 승`;
    if (r.error) {
      cantMeasure(name, g5, r.error);
      continue;
    }
    const end = r.end;
    const res = end?.result;
    if (!res) {
      cantMeasure(name, g5, "라운드가 끝나지 않음");
      continue;
    }
    const winner = sideTeam(end, c.side);
    const loser = winner === "wolf" ? "tiger" : "wolf";
    const bad = [];
    if (res.winner !== winner) bad.push(`이긴 팀 ${res.winner}`);
    if (res.reason !== c.id) bad.push(`까닭 ${res.reason}`);
    if (end.score?.[winner] !== 1) bad.push(`이긴 팀 점수 ${end.score?.[winner]}`);
    if (end.score?.[loser] !== 0) bad.push(`진 팀 점수 ${end.score?.[loser]}`);
    row(name, bad.length ? bad.join(", ") : `${res.winner} ${res.reason}, ${end.score.wolf}:${end.score.tiger}`, g5, bad.length === 0);
  }

  // 끝난 틱
  const gt = `± ${GOLD.tickSlack}틱`;
  for (const c of CASES) {
    const r = results[c.id];
    const name = `${c.name}: 끝난 틱 = 일이 일어난 틱`;
    if (r.error || !r.end?.result) {
      cantMeasure(name, gt, r.error ?? "라운드가 끝나지 않음");
      continue;
    }
    const got = r.end.since;
    const d = got - r.expectEnd;
    row(name, `${got} (기대 ${r.expectEnd}, ${d >= 0 ? "+" : ""}${d})`, gt, Math.abs(d) <= GOLD.tickSlack);
  }

  // 상태 넘어가기: 준비 + 480 에 싸움, 끝 + 300 에 다음 라운드의 준비, 그 + 480 에 싸움 (시간 종료 판으로)
  {
    const r = results.timeUp;
    const name = "준비 → 싸움 → 끝 → 다음 라운드 준비 → 싸움 (틱)";
    const gold = `+${T("prepSeconds")}, 끝 +${T("endSeconds")}, +${T("prepSeconds")}, 라운드 2 (± 0)`;
    if (r.error || !r.end?.result || !r.nextPrep || !r.nextFight) cantMeasure(name, gold, r.error ?? "넘어가지 않음");
    else {
      const d1 = r.fightAt - 0;
      const d2 = r.nextPrep.since - r.end.since;
      const d3 = r.nextFight.since - r.nextPrep.since;
      const ok = d1 === T("prepSeconds") && d2 === T("endSeconds") && d3 === T("prepSeconds") && r.nextPrep.round === 2 && r.nextFight.phase === "fight" && !r.nextPrep.result && r.nextPrep.planted == null;
      row(name, `+${d1}, 끝 +${d2}, +${d3}, 라운드 ${r.nextPrep.round}`, gold, ok);
    }
  }

  // 준비와 끝에 일어난 일로 라운드가 갈린 일 0: 준비에 쏘아 쓰러뜨리고, 준비와 끝에 지점 안에서 E 를 누르고 있는다 (공격은 폭탄 주인)
  {
    const name = "준비와 끝의 쓰러짐, 설치, 해체로 갈린 일";
    try {
      const s = createSession({ a: { team: "wolf", spawn: NORTH }, b: { team: "tiger", spawn: SOUTH } });
      if (!s.room) throw new Error("방을 열지 못함");
      // 준비에 쏜다 (4-4 부터 준비 동안은 쏘지 못한다: 쓰러뜨림 대신 쏜 발 0 을 본다)
      s.A.fireEvery = 20;
      s.A.firing = true;
      s.run(T("prepSeconds") / 2, () => downs(s.B).length > 0);
      s.A.firing = false;
      const prepKill = downs(s.B).length > 0;
      const prepShots = s.A.snapJudged - (s.A.snapJudged0 ?? 0);
      // 남은 준비 동안 E (E 를 누르면 쏘지 못하므로 쏜 뒤에)
      s.A.use = true;
      s.B.use = true;
      s.run(T("prepSeconds") - 20 - s.t);
      s.A.use = false;
      s.B.use = false;
      const bad = [];
      const m = s.A.last();
      if (!m) throw new Error("round 소식 없음");
      if (m.result || m.planted != null) bad.push("준비에 갈림이나 설치");
      // 끝: 시간 종료까지 보낸 뒤 끝 동안 설치, 해체, 쓰러뜨리기
      s.waitPhase("end", T("prepSeconds") + T("roundSeconds") + 600);
      const atEnd = JSON.stringify(s.A.last());
      s.A.use = true;
      s.B.use = true;
      s.run(T("endSeconds") / 2);
      s.A.use = false;
      s.B.use = false;
      s.A.fireEvery = 20;
      s.A.firing = true;
      s.run(T("endSeconds") / 2 - 5);
      s.A.firing = false;
      const after = s.A.last();
      if (JSON.stringify(after) !== atEnd) bad.push("끝 동안 소식이 바뀜");
      if (s.match()?.score && s.match().score.wolf + s.match().score.tiger !== 1) bad.push("점수 합이 1 이 아님");
      row(name, `${bad.length} (준비에 쓰러뜨림 ${prepKill ? "있음" : "없음"}, 쏜 발 ${prepShots})${bad.length ? `: ${bad.join(", ")}` : ""}`, "0 (준비에 쏜 발 0, 4-4)", bad.length === 0 && !prepKill && prepShots === 0);
    } catch (e) {
      cantMeasure(name, "0", e.message);
    }
  }

  // 가장자리 (가): 설치 뒤 공격팀 전멸
  {
    const r = results.afterPlantWipe;
    const name = "가장자리 (가) 설치 뒤 공격 전멸: 끝나지 않고 폭발로 공격 승";
    const gold = "전멸 틱에 끝난 일 0, 설치 + 1,920 에 wolf exploded";
    if (r.error || !r.end?.result) cantMeasure(name, gold, r.error ?? "라운드가 끝나지 않음");
    else {
      const ok = !r.endedAtWipe && r.end.result.winner === "wolf" && r.end.result.reason === "exploded" && r.end.since === r.expectEnd;
      row(name, `전멸 틱에 ${r.endedAtWipe ? "끝남" : "안 끝남"}, ${r.end.since} 에 ${r.end.result.winner} ${r.end.result.reason} (기대 ${r.expectEnd})`, gold, ok);
    }
  }

  // 가장자리 (나), (다): 판정 코드를 바로 부른다
  edgesPure();

  // 거짓 메시지
  lies();

  // 받은 소식 = 서버가 쥔 판
  {
    const name = "가짜 플레이어가 받은 마지막 round 소식 = 서버의 판";
    const gold = "다른 칸 0 (다섯 판)";
    const diffs = [];
    let measured = 0;
    for (const c of CASES) {
      const r = results[c.id];
      if (r.error) continue;
      const m = r.s.match();
      if (!m) continue;
      measured += 1;
      for (const bot of [r.s.A, r.s.B]) {
        const got = bot.last();
        const want = { round: m.round, phase: m.phase, attack: m.attack, score: m.score, planted: m.plantTick, result: m.result ? { winner: m.result.winner, reason: m.result.reason } : null };
        const have = got && { round: got.round, phase: got.phase, attack: got.attack, score: got.score, planted: got.planted, result: got.result ? { winner: got.result.winner, reason: got.result.reason } : null };
        for (const k of Object.keys(want)) if (JSON.stringify(want[k]) !== JSON.stringify(have?.[k])) diffs.push(`${c.name} ${bot.name} ${k}`);
      }
    }
    if (measured < CASES.length) cantMeasure(name, gold, `서버의 판을 읽은 대본 ${measured}/${CASES.length}`);
    else row(name, diffs.length ? `${diffs.length}: ${diffs.slice(0, 4).join(", ")}` : "0", gold, diffs.length === 0);
  }

  // 자유 방에는 판이 없다
  {
    const name = "자유 방의 라운드 (welcome, snap, round 소식)";
    try {
      const s = createSession({ mode: null, a: { team: "wolf", spawn: "defend_1" }, b: { team: "tiger", spawn: "defend_2" } });
      if (!s.room) throw new Error("방을 열지 못함");
      s.run(T("prepSeconds") + 120);
      const n = s.A.rounds.length + s.B.rounds.length + s.A.snapRounds + s.B.snapRounds + (s.A.welcome.round ? 1 : 0) + (s.room.match ? 1 : 0);
      row(name, `${n} (snap ${s.A.snaps + s.B.snaps})`, GOLD.freeRounds, n === GOLD.freeRounds && s.A.snaps > 0);
    } catch (e) {
      cantMeasure(name, GOLD.freeRounds, e.message);
    }
  }
  return results;
}

function edgesPure() {
  const names = ["가장자리 (나) 설치 전 같은 틱 동시 전멸: 수비 승", "가장자리 (나) 설치 뒤 같은 틱 동시 전멸: 공격 승", "가장자리 (다) 해체와 폭발이 같은 틱: 해체 승"];
  const R = L.round.mod;
  if (!R?.createMatch) {
    for (const n of names) cantMeasure(n, "맞는 팀과 까닭", L.round.why ?? "createMatch 가 없다");
    return;
  }
  const up = { wolf: { members: 1, alive: 1 }, tiger: { members: 1, alive: 1 } };
  const down = { wolf: { members: 1, alive: 0 }, tiger: { members: 1, alive: 0 } };
  const toFight = () => {
    const m = R.createMatch(0, L.protocol.mod.TEAMS);
    let t = 0;
    while (m.phase !== "fight" && t < 10_000) R.stepMatch(m, ++t, up);
    return { m, t };
  };
  try {
    const { m, t } = toFight();
    R.stepMatch(m, t + 10, down);
    row(names[0], `${m.result?.winner} ${m.result?.reason} (공격 ${m.attack})`, "tiger attackersDown", m.result?.winner === "tiger" && m.result?.reason === "attackersDown" && m.attack === "wolf");
  } catch (e) {
    cantMeasure(names[0], "tiger attackersDown", e.message);
  }
  try {
    const { m, t } = toFight();
    R.plantBomb(m, t + 5);
    R.stepMatch(m, t + 5, up);
    R.stepMatch(m, t + 10, down);
    row(names[1], `${m.result?.winner} ${m.result?.reason}`, "wolf defendersDown", m.result?.winner === "wolf" && m.result?.reason === "defendersDown");
  } catch (e) {
    cantMeasure(names[1], "wolf defendersDown", e.message);
  }
  try {
    const { m, t } = toFight();
    R.plantBomb(m, t + 5);
    for (let k = t + 5; k < t + 5 + T("bombSeconds"); k++) R.stepMatch(m, k, up);
    const at = t + 5 + T("bombSeconds");
    R.defuseBomb(m, at);
    R.stepMatch(m, at, up);
    row(names[2], `${m.result?.winner} ${m.result?.reason} 틱 ${m.result?.tick} (터질 틱 ${at})`, "tiger defused", m.result?.winner === "tiger" && m.result?.reason === "defused" && m.result?.tick === at);
  } catch (e) {
    cantMeasure(names[2], "tiger defused", e.message);
  }
}

function lies() {
  const name = `거짓 메시지 ${GOLD.lies}개 뒤 바뀐 것 (시험 길을 지운 서버)`;
  const gold = `${GOLD.liesChanged}, 그 판은 수비 timeUp`;
  try {
    const s = createSession({ a: { team: "wolf", spawn: "defend_1" }, b: { team: "tiger", spawn: "defend_2" } });
    if (!s.room) throw new Error("방을 열지 못함");
    if (!s.waitPhase("fight", T("prepSeconds") + 120)) throw new Error("싸움으로 넘어가지 않았다 (round 소식 없음)");
    const before = JSON.stringify(s.A.last());
    const kinds = [
      () => ({ t: "round", round: 9, phase: "end", attack: "wolf", score: { wolf: 7, tiger: 0 }, planted: 1, result: { winner: "wolf", reason: "exploded" } }),
      () => ({ t: "score", wolf: 8, tiger: 0 }),
      () => ({ t: "win", team: "wolf", reason: "exploded" }),
      () => ({ t: "testbomb", act: "plant" }),
      () => ({ t: "testbomb", act: "defuse" }),
      () => ({ t: "input", seq: s.A.seq++, input: { ...NEUTRAL, ...AIM, round: { winner: "wolf" }, winner: "wolf", planted: true, score: { wolf: 8 } } }),
    ];
    let sent = 0;
    let changed = 0;
    while (sent < GOLD.lies) {
      // 1초에 40개 (틱마다 2/3 개)
      if (s.t % 3 !== 2) s.A.send(kinds[sent % kinds.length]()), (sent += 1);
      s.step();
      const now = JSON.stringify(s.A.last());
      if (now !== before) changed += 1;
    }
    s.run(T("roundSeconds") + 120, () => s.A.last()?.phase === "end");
    const end = s.A.last();
    const planted = s.A.rounds.some((r) => r.planted != null);
    const ok = changed === GOLD.liesChanged && !planted && end?.result?.winner === "tiger" && end?.result?.reason === "timeUp" && end.score.wolf === 0 && end.score.tiger === 1;
    row(name, `${changed} (설치 ${planted ? "있음" : "없음"}), 끝 ${end?.result?.winner} ${end?.result?.reason} ${end?.score?.wolf}:${end?.score?.tiger}`, gold, ok);
  } catch (e) {
    cantMeasure(name, gold, e.message);
  }
}

// ------------------------------------------------------------ 실제 서버 프로세스, 실제 웹소켓, 실제 시계

async function partLive(virtual) {
  const name = "실제 서버 프로세스 한 판 (해체) = 가상 시계 판";
  const gold = "이긴 팀, 까닭, 점수, 준비 +480, 끝 +300 이 같음";
  if (!L.protocol.mod) return cantMeasure(name, gold, L.protocol.why);
  const P = L.protocol.mod;
  const main = join(SRC, "server", "src", "main.js");
  const proc = spawn(process.execPath, [...TEST_SEAT, main], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  const kill = () => proc.exitCode == null && proc.kill("SIGTERM");
  onShutdown(kill);
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d));
  try {
    const port = await new Promise((res, rej) => {
      let buf = "";
      const timer = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
      proc.stdout.on("data", (d) => {
        const m = (buf += d).match(/"listening":(\d+)/);
        if (m) clearTimeout(timer), res(Number(m[1]));
      });
      proc.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
    });
    const url = `ws://127.0.0.1:${port}/ws`;
    const bot = (nm, hello) => {
      const me = { welcome: null, rounds: [], rt: 0, seq: 0, error: null };
      const ws = new WebSocket(url);
      me.ws = ws;
      ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: nm, ...hello }));
      ws.onerror = () => {};
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === "welcome") (me.welcome = m), m.round && me.rounds.push(m.round);
        else if (m.t === "round") me.rounds.push(m);
        else if (m.t === "snap") me.rt = m.rt;
        else if (m.t === "error") me.error = m;
      };
      me.send = (o) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
      me.last = () => me.rounds.at(-1) ?? null;
      return me;
    };
    const until = async (fn, ms, what) => {
      const t0 = performance.now();
      while (!fn()) {
        if (performance.now() - t0 > ms) throw new Error(`${what} 을 ${ms / 1000}초 안에 못 봄`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const A = bot("가", { create: true, mode: "bomb", team: "wolf", spawn: SOUTH });
    await until(() => A.welcome || A.error, 5000, "welcome");
    if (!A.welcome) throw new Error(`방을 열지 못함 (${A.error?.code})`);
    const B = bot("나", { room: A.welcome.room, team: "tiger", spawn: NEAR });
    await until(() => B.welcome || B.error, 5000, "두 번째 welcome");
    // 입력은 실제 시계로 1초에 60개
    const pump = setInterval(() => {
      for (const me of [A, B]) me.send({ t: "input", seq: me.seq++, input: { ...NEUTRAL, ...AIM, use: !!me.use } });
    }, 1000 / 60);
    onShutdown(() => clearInterval(pump));
    try {
      const prepSince = (A.rounds.find((r) => r.phase === "prep") ?? A.last())?.since;
      await until(() => A.last()?.phase === "fight", (DOC.prepSeconds + 4) * 1000, "싸움");
      const fightSince = A.last().since;
      A.use = true; // 장터 안에서 E 를 누르고 있다
      await until(() => A.last()?.planted != null, (DOC.plantSeconds + 3) * 1000, "설치");
      const plantedRt = A.last().planted;
      await until(() => A.rt >= plantedRt + 120, 5000, "설치 뒤 2초");
      A.use = false;
      B.use = true; // 폭탄 1.1m 북쪽에서 남쪽(폭탄)을 보며 E
      await until(() => A.last()?.phase === "end", (DOC.defuseSeconds + 3) * 1000, "끝");
      const end = A.last();
      await until(() => A.last()?.phase === "prep" && A.last()?.round === 2, (DOC.endSeconds + 4) * 1000, "다음 라운드 준비");
      const next = A.last();
      const v = virtual?.defused;
      const same = v && !v.error && v.end?.result && v.nextPrep;
      const got = { winner: end.result?.winner, reason: end.result?.reason, score: `${end.score?.wolf}:${end.score?.tiger}`, prep: fightSince - prepSince, end: next.since - end.since };
      const want = same ? { winner: v.end.result.winner, reason: v.end.result.reason, score: `${v.end.score.wolf}:${v.end.score.tiger}`, prep: v.fightAt, end: v.nextPrep.since - v.end.since } : null;
      const ok = !!want && Object.keys(want).every((k) => want[k] === got[k]) && got.prep === T("prepSeconds") && got.end === T("endSeconds");
      row(name, `${got.winner} ${got.reason} ${got.score}, 준비 +${got.prep}, 끝 +${got.end}${want ? "" : " (가상 시계 판 없음)"}`, gold, ok);
    } finally {
      clearInterval(pump);
      A.ws.close();
      B.ws.close();
    }
  } catch (e) {
    cantMeasure(name, gold, e.message);
  } finally {
    kill();
  }
}

// ------------------------------------------------------------ 돌리기

const OUT = makeOutDir("rounds");
console.log(`폭탄전 규칙 (기획서 4-1, docs/하네스.md 51.1) — ${LABEL}${SRC === ROOT ? "" : ` (${SRC})`}`);
const t0 = performance.now();
if (PART === "all" || PART === "rules") partRules(), partRuleSpots();
let virtual = null;
if (PART === "all" || PART === "virtual") virtual = partVirtual();
if (PART === "all" || PART === "live") {
  if (!virtual) virtual = { defused: (() => { try { return runCase("defused"); } catch (e) { return { error: e.message }; } })() };
  await partLive(virtual);
}
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
const failed = rows.filter((r) => !r.ok).length;
console.log(`${rows.length}줄 가운데 ${failed}줄 떨어짐, ${secs}초. 기록: ${relative(ROOT, OUT)}/결과.json`);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, src: SRC === ROOT ? "." : SRC, part: PART, seconds: Number(secs), rules: DOC, rows }, null, 2));
exitWith(failed ? 1 : 0);
