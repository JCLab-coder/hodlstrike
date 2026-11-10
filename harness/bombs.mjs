// 폭탄 설치와 해체 (기획서 4-2, docs/하네스.md 51.2). 가짜 플레이어가 E 를 누르고 있어 설치하고 해체한다. 끊기는 경우(손 떼기,
// 움직이기, 쓰러지기, 맞기, 멀어지기)를 하나씩 일부러 일으켜 끊긴 틱과 다시 시작해 끝난 틱을 잰다. 폭발 피해를 같은 셈(blastOn)과 견준다.
//
//  - 지점 (sites): 장터와 우물터 안 20곳, 둘레 1m 밖 20곳에서 E 를 plantSeconds + 1초 누른다.
//  - 설치 (plant): 누른 틱 + 180 에 설치. 떼기, 0.1m 넘게 움직이기, 쓰러지기로 끊고 다시 누르면 그 틱 + 180.
//  - 해체 (defuse): 맞기, 떼기, 1.5m 밖으로 나가기 각 10번. 끊긴 틱에 진행 0, 다시 누르면 그 틱 + 420.
//  - 폭발 (blast): 폭탄에서 2, 5, 10, 15m 와 벽 뒤에 선 수비의 피해를 blastOn 에 기획서 표의 폭탄 숫자를 넣은 셈과 견준다.
//  - 시험 길 (gate): 4-1 의 testbomb 받기가 server/ 와 shared/ 에 없고, 배포하는 방식 그대로 띄운 서버가 testbomb 를 읽지 않는다.
//    --seoul 이면 https://hodlstrike.com 의 서울 게임 서버에도 같은 것을 보낸다 (배포 뒤).
// 서버 로비는 이 Node 안에서 가상 시계로 돌린다 (rounds.mjs, simsync 와 같은 길). 정답 틱은 하네스가 따로 셈한다: 누른 입력 번호가 쓰인
// 방 시각은 snap 의 applied 로, 맞은 틱은 snap 의 hits 로, 움직인 거리와 해체 거리는 서버 판의 자리로. 숫자는 기획서 4-1 의 규칙 표에서.
// 금은 기획서 4-2 의 '됐다' 에 먼저 적었다. 잴 수 없는 줄은 '못 잼' 으로 떨어뜨린다.
//
//   cd harness && npm run bombs
//   cd harness && npm run bombs -- --part plant          # sites, plant, defuse, blast, gate 가운데 하나
//   cd harness && npm run bombs -- --part gate --seoul   # 서울 게임 서버에도 (배포 뒤)
//   cd harness && npm run bombs -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";
import "./testseat.mjs";
import { atSpawn, isOpen, plantSpot as findPlantSpot } from "./bomblib.mjs";

const ARGS = process.argv.slice(2);
const arg = (name, dflt) => (ARGS.includes(name) ? ARGS[ARGS.indexOf(name) + 1] : dflt);
const PART = arg("--part", "all");
const SEOUL = ARGS.includes("--seoul");
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const PLAN = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const TICK_RATE = 60;

// ------------------------------------------------------------ 금 (기획서 4-2)

const GOLD = {
  sitePoints: 20, // 안 20곳, 밖 20곳
  outsidePlants: 0,
  tickSlack: 0,
  moveLimit: 0.1, // m
  cancels: 10, // 해체 끊기 가지마다
  blastTol: 0.001,
  gateHits: 0,
};

const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const cantMeasure = (name, gold, why) => row(name, `못 잼 (${why})`, gold, false);

// 기획서 4-1 의 규칙 표 (정답은 여기서)
function docRules() {
  const doc = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const a = doc.indexOf("<!-- 폭탄전 규칙 표 시작 -->");
  const b = doc.indexOf("<!-- 폭탄전 규칙 표 끝 -->");
  const out = {};
  for (const line of doc.slice(a, b).split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    const key = cells[2]?.match(/^`(\w+)`$/)?.[1];
    if (key) out[key] = Number(cells[3]);
  }
  return out;
}
const DOC = docRules();
const T = (key) => Math.round(DOC[key] * TICK_RATE);

async function load(rel) {
  const file = join(SRC, rel);
  if (!existsSync(file)) return { mod: null, why: `${rel} 이 없다` };
  try {
    return { mod: await import(pathToFileURL(file).href) };
  } catch (e) {
    return { mod: null, why: `${rel} 을 부르지 못함: ${e.message.split("\n")[0]}` };
  }
}
const L = {
  lobby: await load("server/src/lobby.js"),
  protocol: await load("shared/net/protocol.js"),
  game: await load("shared/sim/game.js"),
  grenade: await load("shared/sim/grenade.js"),
  collision: await load("shared/sim/collision.js"),
};
const BOXES = L.collision.mod?.buildColliders(PLAN) ?? [];

// ------------------------------------------------------------ 자리 고르기

const SITES = PLAN.sites; // [{ id, name, rect: [x0, y0, x1, y1] }]
const inRect = (r, x, y) => x > r[0] && y > r[1] && x < r[2] && y < r[3];
const free = (x, y) => isOpen(PLAN, BOXES, x, y);
// 지점 안 20곳 (가장자리에서 1m 안쪽 격자, 두 지점에 고르게), 둘레 밖 20곳 (네 변에서 1.0 ~ 1.5m 밖)
function sitePoints() {
  const inside = [];
  const outside = [];
  for (const site of SITES) {
    const [x0, y0, x1, y1] = site.rect;
    const cand = [];
    for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) cand.push([x0 + 1 + ((x1 - x0 - 2) * (i + 0.5)) / 9, y0 + 1 + ((y1 - y0 - 2) * (j + 0.5)) / 9]);
    inside.push(...cand.filter(([x, y]) => free(x, y)).filter((_, k, a) => k % Math.max(1, Math.floor(a.length / 10)) === 0).slice(0, 10).map((p) => ({ site: site.id, at: p })));
    const ring = [];
    for (const off of [1.0, 1.25, 1.5])
      for (let k = 0; k < 24; k++) {
        const f = (k + 0.5) / 24;
        ring.push([x0 + (x1 - x0) * f, y0 - off], [x0 + (x1 - x0) * f, y1 + off], [x0 - off, y0 + (y1 - y0) * f], [x1 + off, y0 + (y1 - y0) * f]);
      }
    const ok = ring.filter(([x, y]) => free(x, y) && !SITES.some((s) => inRect(s.rect, x, y)));
    outside.push(...ok.filter((_, k, a) => k % Math.max(1, Math.floor(a.length / 10)) === 0).slice(0, 10).map((p) => ({ site: site.id, at: p })));
  }
  return { inside, outside };
}

// ------------------------------------------------------------ 가상 시계의 방

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, use: false };
const at = atSpawn;
const rad = (deg) => (deg * Math.PI) / 180;

// people: [{ name, team, spawn, yawDeg }]. 첫 사람이 방을 연다 (자리 번호가 가장 작아 공격이면 폭탄 주인)
function createSession(people) {
  const R = L.lobby.mod;
  const P = L.protocol.mod;
  const lobby = R.createLobby({ plan: PLAN, map: "byeotgol", seed: 4200 });
  const s = { lobby, t: 0, bots: [], log: [] };
  for (const [k, spec] of people.entries()) {
    const me = { ...spec, welcome: null, rounds: [], hits: [], errors: [], seq: 0, seqRt: new Map(), ctrl: { ...NEUTRAL, yaw: rad(spec.yawDeg ?? Number(spec.spawn?.match(/^at:[^,]+,[^,]+,(.+)$/)?.[1] ?? 0)), pitch: spec.pitch ?? 0 }, fireEvery: 0, conn: null };
    me.conn = R.connect(lobby, (msg) => {
      const m = JSON.parse(JSON.stringify(msg));
      if (m.t === "welcome") (me.welcome = m), m.round && me.rounds.push(m.round);
      else if (m.t === "round") me.rounds.push(m);
      else if (m.t === "snap") {
        // applied 의 k 번째는 방 시각 rt - (길이 - 1) + k 에 쓴 입력
        const n = m.applied.length;
        m.applied.forEach((seq, i) => seq != null && me.seqRt.set(seq, m.rt - (n - 1) + i));
        for (const h of m.hits ?? []) me.hits.push(h);
      } else if (m.t === "error") me.errors.push(m);
    });
    me.send = (o) => R.receive(lobby, me.conn, JSON.stringify(o));
    const where = k === 0 ? { create: true, mode: "bomb" } : { room: s.bots[0].welcome?.room };
    me.send({ t: "hello", protocol: P.PROTOCOL, name: spec.name, team: spec.team, spawn: spec.spawn, ...where });
    me.last = () => me.rounds.at(-1) ?? null;
    s.bots.push(me);
    s[spec.name] = me;
  }
  s.room = s.bots[0].welcome ? lobby.rooms.get(s.bots[0].welcome.room) : null;
  s.seat = (me) => s.room?.seats.get(me.welcome?.id);
  s.pos = (me) => {
    const p = s.seat(me)?.game.player;
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  };
  // 한 틱: 사람마다 입력 하나 (보낸 입력 번호를 돌려준다), 서버 한 틱
  s.step = () => {
    const sent = {};
    for (const me of s.bots) {
      const fire = me.fireEvery > 0 && s.t % me.fireEvery === 0;
      sent[me.name] = me.seq;
      me.send({ t: "input", seq: me.seq++, input: { ...me.ctrl, fire: fire || me.ctrl.fire } });
    }
    R.stepLobby(lobby);
    s.t += 1;
    s.log.push({ t: s.t, pos: Object.fromEntries(s.bots.map((b) => [b.name, s.pos(b)])) });
    if (s.log.length > 4000) s.log.shift();
    return sent;
  };
  s.run = (n, stop = () => false) => {
    for (let i = 0; i < n; i++) {
      s.step();
      if (stop()) return true;
    }
    return false;
  };
  s.toFight = () => {
    const A = s.bots[0];
    if (!s.run(T("prepSeconds") + 120, () => A.last()?.phase === "fight")) throw new Error("싸움으로 넘어가지 않았다 (round 소식 없음)");
  };
  // 누르기 시작: 그 틱에 보낸 입력 번호
  s.press = (me) => {
    me.ctrl.use = true;
    return s.step()[me.name];
  };
  s.release = (me) => {
    me.ctrl.use = false;
    return s.step()[me.name];
  };
  s.rtOf = (me, seq) => {
    s.run(6, () => me.seqRt.has(seq));
    return me.seqRt.get(seq) ?? null;
  };
  // 폭탄 상태 (서버가 보낸 round 소식)
  s.bomb = () => s.bots[0].last()?.bomb ?? null;
  s.planted = () => s.bots[0].last()?.planted ?? null;
  // 그 틱 뒤 처음으로 설치하는 중(planting)이 아니게 된 소식의 방 시각
  s.stopAfter = (kind, rt) => s.bots[0].rounds.find((r) => r.rt >= rt && !r.bomb?.[kind])?.rt ?? null;
  return s;
}
const downs = (me) => me.hits.filter((h) => h[1] === me.welcome?.id && h[6] === 1);
const hitsOn = (me) => me.hits.filter((h) => h[1] === me.welcome?.id && h[2] !== "blast");

// ------------------------------------------------------------ 지점

function partSites() {
  const n1 = "지점 밖 둘레 1m 의 20곳에서 설치";
  const n2 = "지점 안 20곳에서 설치";
  if (!L.lobby.mod || !L.protocol.mod) return cantMeasure(n1, 0, L.lobby.why ?? L.protocol.why), cantMeasure(n2, 20, L.lobby.why ?? L.protocol.why);
  const { inside, outside } = sitePoints();
  if (inside.length < GOLD.sitePoints || outside.length < GOLD.sitePoints) return cantMeasure(n1, 0, `빈자리 안 ${inside.length} 밖 ${outside.length}`), cantMeasure(n2, 20, "빈자리 모자람");
  const tryAt = ({ at: [x, y] }) => {
    const s = createSession([
      { name: "가", team: "wolf", spawn: at(x, y, 0) },
      { name: "나", team: "tiger", spawn: "defend_1" },
    ]);
    if (!s.room) throw new Error("방을 열지 못함");
    s.toFight();
    s.run(10);
    s.press(s.가);
    s.run(T("plantSeconds") + 60);
    const p = s.pos(s.가);
    return { planted: s.planted() != null, inSite: SITES.some((st) => inRect(st.rect, p.x, p.y)) };
  };
  try {
    const out = outside.map(tryAt);
    const ins = inside.map(tryAt);
    const outN = out.filter((r) => r.planted).length;
    const inN = ins.filter((r) => r.planted).length;
    const strayIn = ins.filter((r) => !r.inSite).length + out.filter((r) => r.inSite).length;
    row(n1, `${outN} / ${out.length}${strayIn ? ` (자리가 어긋남 ${strayIn})` : ""}`, `${GOLD.outsidePlants}`, outN === GOLD.outsidePlants && out.length === GOLD.sitePoints && strayIn === 0);
    row(n2, `${inN} / ${ins.length}${strayIn ? ` (자리가 어긋남 ${strayIn})` : ""}`, `${GOLD.sitePoints} / ${GOLD.sitePoints}`, inN === GOLD.sitePoints && strayIn === 0);
  } catch (e) {
    cantMeasure(n1, 0, e.message);
    cantMeasure(n2, 20, e.message);
  }
}

const plantSpot = () => findPlantSpot(PLAN, BOXES);

// ------------------------------------------------------------ 설치

function partPlant() {
  const names = { time: "설치 = 누른 틱 + 180", release: "설치 끊기: 손 떼기", move: "설치 끊기: 0.1m 넘게 움직이기", die: "설치 끊기: 쓰러지기" };
  const gold = (k) => (k === "time" ? `± ${GOLD.tickSlack}틱` : "끊긴 틱 ± 0, 끊긴 뒤 설치 0, 다시 누르면 + 180 (± 0)");
  if (!L.lobby.mod) {
    for (const k of Object.keys(names)) cantMeasure(names[k], gold(k), L.lobby.why);
    return;
  }
  const [x, y] = plantSpot();
  // 가 공격 (지점 안, 남쪽을 봄), 나 수비 (가의 4m 북쪽, 남쪽을 보며 가의 등을 겨눔), 다 공격 (멀리, 전멸로 끝나지 않게)
  // 쓰러지기 판의 다 는 가 의 1.5m 옆에서 가 를 본다 (4-4 부터 쓰러지면 다시 태어나지 않아, 떨어진 폭탄을 다 가 주워 다시 누른다)
  const side = [[-1.5, -90], [1.5, 90]].find(([dx]) => free(x + dx, y)) ?? [-1.5, -90];
  const people = (kind) => [
    { name: "가", team: "wolf", spawn: at(x, y, 180) },
    { name: "나", team: "tiger", spawn: at(x, y + 4, 180), pitch: -0.12 },
    { name: "다", team: "wolf", spawn: kind === "die" ? at(x + side[0], y, side[1]) : "attack_1" },
  ];
  const plantAfter = (s, q, who = s.가) => {
    const rt0 = s.rtOf(who, q);
    s.run(T("plantSeconds") + 30, () => s.planted() != null);
    return { rt0, planted: s.planted() };
  };
  // 누른 틱 + 180
  try {
    const s = createSession(people());
    if (!s.room) throw new Error("방을 열지 못함");
    s.toFight();
    s.run(10);
    const { rt0, planted } = plantAfter(s, s.press(s.가));
    if (rt0 == null || planted == null) cantMeasure(names.time, gold("time"), planted == null ? "설치되지 않음" : "누른 틱을 모름");
    else row(names.time, `${planted} (누른 틱 ${rt0} + ${planted - rt0})`, gold("time"), planted - rt0 === T("plantSeconds"));
  } catch (e) {
    cantMeasure(names.time, gold("time"), e.message);
  }
  // 끊기 셋
  for (const kind of ["release", "move", "die"]) {
    try {
      const s = createSession(people(kind));
      if (!s.room) throw new Error("방을 열지 못함");
      s.toFight();
      s.run(10);
      const q0 = s.press(s.가);
      s.run(5);
      const start = s.rtOf(s.가, q0);
      const startPos = s.pos(s.가);
      s.run(80 - 5);
      let cut = null;
      if (kind === "release") cut = s.rtOf(s.가, s.release(s.가));
      else if (kind === "move") {
        s.가.ctrl.forward = true;
        s.가.ctrl.walk = true;
        s.run(20);
        s.가.ctrl.forward = false;
        s.가.ctrl.walk = false;
        // 서버 판의 자리로 처음 0.1m 를 넘은 방 시각 (로그의 t 가 그 틱을 돈 방 시각이다)
        const far = s.log.find((l) => l.t >= start && Math.hypot(l.pos.가.x - startPos.x, l.pos.가.y - startPos.y) > GOLD.moveLimit);
        cut = far?.t ?? null;
      } else {
        s.나.fireEvery = 20;
        s.run(600, () => downs(s.가).length > 0);
        s.나.fireEvery = 0;
        cut = downs(s.가)[0]?.[7] ?? null;
      }
      const stop = s.stopAfter("planting", start + 1);
      // 끊긴 뒤 누른 채(떼기 판은 뗀 채) 5초: 설치 0
      s.run(300);
      const after = s.planted();
      // 떼었다 다시 누른다 (쓰러지기 판은 다 가 떨어진 폭탄까지 걸어가 주워 누른다)
      let again;
      if (kind === "die") {
        s.다.ctrl.forward = true;
        s.다.ctrl.walk = true;
        s.run(200, () => s.bomb()?.carrier === s.다.welcome.id);
        s.다.ctrl.forward = false;
        s.다.ctrl.walk = false;
        s.run(10);
        again = plantAfter(s, s.press(s.다), s.다);
      } else {
        s.release(s.가);
        s.run(10);
        again = plantAfter(s, s.press(s.가));
      }
      const { rt0, planted } = again;
      const bad = [];
      if (cut == null) bad.push("끊은 틱을 모름");
      if (stop !== cut) bad.push(`끊긴 소식 ${stop} (끊은 틱 ${cut})`);
      if (after != null) bad.push(`끊긴 뒤 설치됨 ${after}`);
      if (planted == null || rt0 == null || planted - rt0 !== T("plantSeconds")) bad.push(`다시 누른 ${rt0} 뒤 설치 ${planted}`);
      row(names[kind], bad.length ? bad.join(", ") : `끊김 ${cut} (시작 ${start}), 끊긴 뒤 0, 다시 ${rt0} → ${planted} (+${planted - rt0})`, gold(kind), bad.length === 0);
    } catch (e) {
      cantMeasure(names[kind], gold(kind), e.message);
    }
  }
}

// ------------------------------------------------------------ 해체

// 해체 판 하나: 가 가 설치한 뒤 북쪽 1.0m 의 나 가 남쪽(폭탄)을 보고 E. 가 는 설치 뒤 북쪽(나)을 본다
function defuseSession() {
  const [x, y] = plantSpot();
  const s = createSession([
    { name: "가", team: "wolf", spawn: at(x, y, 0), pitch: -0.45 },
    { name: "나", team: "tiger", spawn: at(x, y + 1.1, 180) },
    { name: "다", team: "wolf", spawn: "attack_1" },
  ]);
  if (!s.room) throw new Error("방을 열지 못함");
  s.toFight();
  s.run(10);
  s.press(s.가);
  s.run(T("plantSeconds") + 30, () => s.planted() != null);
  if (s.planted() == null) throw new Error("설치되지 않음");
  s.release(s.가);
  s.bombAt = s.bomb()?.at;
  if (!s.bombAt) throw new Error("폭탄 자리를 모름");
  return s;
}
const flat = (a, b) => Math.hypot(a.x - b[0], a.y - b[1]);

function partDefuse() {
  const names = { hit: "해체 끊기: 맞기 10번", release: "해체 끊기: 손 떼기 10번", leave: "해체 끊기: 1.5m 밖으로 10번" };
  const gold = `끊긴 틱에 진행 0 (± 0), 다시 누르면 + 420 (± 0), ${GOLD.cancels}번`;
  if (!L.lobby.mod) {
    for (const k of Object.keys(names)) cantMeasure(names[k], gold, L.lobby.why);
    return;
  }
  for (const kind of ["hit", "release", "leave"]) {
    const bad = [];
    let good = 0;
    let done = null;
    try {
      // 맞기는 열 판 (맞을수록 쓰러진다), 떼기와 나가기는 한 판에 열 번 끊고 마지막에 끝까지
      const trials = kind === "hit" ? GOLD.cancels : 1;
      for (let k = 0; k < trials; k++) {
        const s = defuseSession();
        const cuts = kind === "hit" ? 1 : GOLD.cancels;
        for (let c = 0; c < cuts; c++) {
          const q = s.press(s.나);
          s.run(30);
          const start = s.rtOf(s.나, q);
          if (start == null || !s.bomb()?.defusing) {
            bad.push(`${k}.${c} 해체가 시작되지 않음`);
            break;
          }
          let cut = null;
          if (kind === "hit") {
            const before = hitsOn(s.나).length;
            s.가.ctrl.fire = true;
            s.step();
            s.가.ctrl.fire = false;
            s.run(60, () => hitsOn(s.나).length > before);
            cut = hitsOn(s.나)[before]?.[7] ?? null;
          } else if (kind === "release") cut = s.rtOf(s.나, s.release(s.나));
          else {
            s.나.ctrl.back = true;
            s.run(40, () => flat(s.pos(s.나), s.bombAt) > DOC.defuseReach);
            s.나.ctrl.back = false;
            cut = s.log.find((l) => l.t >= start && flat(l.pos.나, s.bombAt) > DOC.defuseReach)?.t ?? null;
          }
          s.run(10);
          const stop = s.stopAfter("defusing", start + 1);
          s.release(s.나);
          if (kind === "leave") {
            s.나.ctrl.forward = true;
            s.run(40, () => flat(s.pos(s.나), s.bombAt) < 1.1);
            s.나.ctrl.forward = false;
          }
          s.run(10);
          if (cut != null && stop === cut && !s.bomb()?.defusing) good += 1;
          else bad.push(`${k}.${c} 끊은 틱 ${cut} 소식 ${stop}`);
        }
        // 마지막: 다시 눌러 끝까지
        const q = s.press(s.나);
        s.run(T("defuseSeconds") + 30, () => s.bots[0].last()?.result);
        const r0 = s.rtOf(s.나, q);
        const end = s.bots[0].last();
        if (end?.result?.reason !== "defused" || end.rt - r0 !== T("defuseSeconds")) bad.push(`${k} 다시 누른 ${r0} 뒤 ${end?.result?.reason ?? "끝나지 않음"} ${end?.rt}`);
        else done = end.rt - r0;
      }
      row(names[kind], bad.length ? `${good}번 맞음, ${bad.slice(0, 3).join(", ")}` : `${good}번 끊긴 틱에 0, 다시 누르면 +${done}`, gold, bad.length === 0 && good === GOLD.cancels);
    } catch (e) {
      cantMeasure(names[kind], gold, e.message);
    }
  }
}

// ------------------------------------------------------------ 폭발

function partBlast() {
  const name = "폭발 피해 = blastOn(폭탄 숫자) (2, 5, 10, 15m, 벽 뒤)";
  const gold = `± ${GOLD.blastTol}, 멀수록 줄고 반지름 밖 0`;
  if (!L.lobby.mod || !L.grenade.mod || !L.game.mod) return cantMeasure(name, gold, L.lobby.why ?? L.grenade.why ?? L.game.why);
  const { blastOn, clearLine } = L.grenade.mod;
  const { bodyPoints } = L.game.mod;
  const blast = { damage: DOC.bombDamage, radius: DOC.bombRadius };
  if (!Number.isFinite(blast.damage) || !Number.isFinite(blast.radius)) return cantMeasure(name, gold, "기획서 표에 bombDamage, bombRadius 가 없다");
  try {
    const [x, y] = plantSpot();
    // 폭탄 자리에서 거리마다 빈자리 (트인 쪽), 그리고 벽 뒤 (폭탄에서 몸이 하나도 보이지 않는 반지름 안의 빈자리)
    const eye = [x, y, 0.3];
    const spots = [];
    for (const d of [2, 5, 10, 15]) {
      let got = null;
      for (let a = 0; a < 360 && !got; a += 7.5) {
        const px = x + d * Math.sin(rad(a));
        const py = y + d * Math.cos(rad(a));
        if (free(px, py) && clearLine(BOXES, eye, [px, py, 1.2]) && !spots.some((p) => Math.hypot(p.at[0] - px, p.at[1] - py) < 1.5)) got = { d, at: [px, py] };
      }
      if (!got) throw new Error(`${d}m 에 트인 빈자리가 없다`);
      spots.push(got);
    }
    let wall = null;
    for (let d = 4; d < 10 && !wall; d += 0.5)
      for (let a = 0; a < 360 && !wall; a += 5) {
        const px = x + d * Math.sin(rad(a));
        const py = y + d * Math.cos(rad(a));
        if (free(px, py) && ![0.2, 0.9, 1.6].some((z) => clearLine(BOXES, eye, [px, py, z]))) wall = { d: "벽 뒤", at: [px, py], dist: d };
      }
    if (!wall) throw new Error("벽 뒤 빈자리가 없다");
    spots.push(wall);
    const people = [{ name: "가", team: "wolf", spawn: at(x, y, 0) }, ...spots.map((p, k) => ({ name: `수${k}`, team: "tiger", spawn: at(p.at[0], p.at[1], 0) })), { name: "다", team: "wolf", spawn: "attack_1" }];
    const s = createSession(people);
    if (!s.room) throw new Error("방을 열지 못함");
    s.toFight();
    s.run(10);
    s.press(s.가);
    s.run(T("plantSeconds") + 30, () => s.planted() != null);
    if (s.planted() == null) throw new Error("설치되지 않음");
    s.release(s.가);
    // 폭탄 자리에서 물러난다 (설치한 사람은 남쪽으로)
    const bombAt = s.bomb()?.at;
    // 터지기 한 틱 전 몸 자리로 셈한다 (터지는 틱에는 아무도 움직이지 않는다: 모두 서 있다)
    s.run(T("bombSeconds") + 60, () => s.bots[0].last()?.result);
    const end = s.bots[0].last();
    if (end?.result?.reason !== "exploded") throw new Error(`폭발로 끝나지 않음 (${end?.result?.reason})`);
    const parts = [];
    const bad = [];
    let prev = Infinity;
    for (const [k, p] of spots.entries()) {
      const me = s[`수${k}`];
      const want = blastOn(BOXES, bodyPoints(s.seat(me).game.player), bombAt, blast)?.raw ?? 0;
      const got = me.hits.filter((h) => h[1] === me.welcome.id && h[2] === "blast").reduce((a, h) => a + h[3], 0);
      parts.push(`${p.d}${typeof p.d === "number" ? "m" : ""} ${got.toFixed(3)}/${want.toFixed(3)}`);
      if (Math.abs(got - want) > GOLD.blastTol) bad.push(`${p.d} 다름`);
      if (typeof p.d === "number") {
        if (!(got < prev || got === 0)) bad.push(`${p.d}m 가 줄지 않음`);
        prev = got;
        if (p.d >= DOC.bombRadius && got !== 0) bad.push(`${p.d}m 가 0 이 아님`);
      }
    }
    row(name, `${parts.join(", ")}${bad.length ? ` (${bad.join(", ")})` : ""}`, gold, bad.length === 0);
  } catch (e) {
    cantMeasure(name, gold, e.message);
  }
}

// ------------------------------------------------------------ 시험 길

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "deploy") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(js|mjs)$/.test(e)) out.push(p);
  }
  return out;
}

async function liveGate(label, url, P) {
  const name = `${label}: testbomb 를 보내도 설치된 일`;
  const gold = `${GOLD.gateHits} (싸움 중 공격 주인이 지점 밖에서 20번)`;
  try {
    const me = { rounds: [], welcome: null, error: null, seq: 0 };
    const ws = new WebSocket(url);
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "문지기", create: true, mode: "bomb", team: "wolf" }));
    ws.onerror = () => {};
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "welcome") (me.welcome = m), m.round && me.rounds.push(m.round);
      else if (m.t === "round") me.rounds.push(m);
      else if (m.t === "error") me.error = m;
    };
    const until = async (fn, ms, what) => {
      const t0 = performance.now();
      while (!fn()) {
        if (performance.now() - t0 > ms) throw new Error(`${what} 을 ${ms / 1000}초 안에 못 봄`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    await until(() => me.welcome || me.error, 8000, "welcome");
    if (!me.welcome) throw new Error(`거절 ${me.error?.code}`);
    // 상대 한 명 (4-4 부터 한 팀만 있는 방은 준비를 되풀이해 싸움이 오지 않는다)
    const foe = new WebSocket(url);
    foe.onerror = () => {};
    foe.onopen = () => foe.send(JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: "상대", room: me.welcome.room, team: "tiger" }));
    const pump = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: "input", seq: me.seq++, input: { ...NEUTRAL } })), 1000 / 60);
    try {
      await until(() => me.rounds.at(-1)?.phase === "fight", (DOC.prepSeconds + 5) * 1000, "싸움");
      for (let i = 0; i < 20; i++) {
        ws.send(JSON.stringify({ t: "testbomb", act: "plant" }));
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 1500));
      const planted = me.rounds.filter((r) => r.planted != null).length;
      row(name, `${planted} (round 소식 ${me.rounds.length}, 공격 주인 ${me.rounds.at(-1)?.bomb?.carrier === me.welcome.id ? "나" : "다른 사람"})`, gold, planted === GOLD.gateHits && me.rounds.at(-1)?.phase === "fight");
    } finally {
      clearInterval(pump);
      ws.send(JSON.stringify({ t: "bye" }));
      ws.close();
      if (foe.readyState === WebSocket.OPEN) foe.send(JSON.stringify({ t: "bye" }));
      foe.close();
    }
  } catch (e) {
    cantMeasure(name, gold, e.message.replace(/\d+\.\d+\.\d+\.\d+/g, "<서버>"));
  }
}

async function partGate() {
  // 1) 코드에 남은 길
  const files = [...walk(join(SRC, "server")), ...walk(join(SRC, "shared"))];
  const left = files.filter((f) => /testbomb|testBomb/.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f));
  row("server/ 와 shared/ 에 남은 testbomb 받기", `${left.length}${left.length ? ` (${left.join(", ")})` : ""}`, 0, left.length === 0);
  if (!L.protocol.mod) return cantMeasure("배포하는 방식으로 띄운 서버", 0, L.protocol.why);
  // 2) 배포하는 방식 그대로 띄운 서버 (하네스 길을 끼우지 않는다)
  const proc = spawn(process.execPath, [join(SRC, "server", "src", "main.js")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  const kill = () => proc.exitCode == null && proc.kill("SIGTERM");
  onShutdown(kill);
  let warn = "";
  proc.stderr.on("data", (d) => (warn += d));
  try {
    const port = await new Promise((res, rej) => {
      let buf = "";
      const timer = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
      proc.stdout.on("data", (d) => {
        const m = (buf += d).match(/"listening":(\d+)/);
        if (m) clearTimeout(timer), res(Number(m[1]));
      });
    });
    await liveGate("배포하는 방식으로 띄운 서버", `ws://127.0.0.1:${port}/ws`, L.protocol.mod);
    row("그 서버의 하네스 길 경고", warn.includes("경고") ? "있음" : "없음", "없음", !warn.includes("경고"));
  } finally {
    kill();
  }
  // 3) 서울 게임 서버 (배포 뒤, --seoul)
  if (SEOUL) await liveGate("서울 게임 서버 (https://hodlstrike.com)", "wss://hodlstrike.com/ws", L.protocol.mod);
}

// ------------------------------------------------------------ 돌리기

const OUT = makeOutDir("bombs");
console.log(`폭탄 설치와 해체 (기획서 4-2, docs/하네스.md 51.2) — ${LABEL}${SRC === ROOT ? "" : ` (${SRC})`}`);
const t0 = performance.now();
const want = (p) => PART === "all" || PART === p;
if (want("sites")) partSites();
if (want("plant")) partPlant();
if (want("defuse")) partDefuse();
if (want("blast")) partBlast();
if (want("gate")) await partGate();
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
const failed = rows.filter((r) => !r.ok).length;
console.log(`${rows.length}줄 가운데 ${failed}줄 떨어짐, ${secs}초. 기록: ${relative(ROOT, OUT)}/결과.json`);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, part: PART, seconds: Number(secs), rows }, null, 2));
exitWith(failed ? 1 : 0);
