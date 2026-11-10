// 폭탄 줍기와 같은 팀 사격 (기획서 4-3, docs/하네스.md 51.3). 가상 시계의 서버 로비(rounds, bombs 와 같은 길)에서 가짜 플레이어가
//  - 떨어짐 (drop): 폭탄 주인을 쏘아 쓰러뜨려 떨어진 틱과 자리, 상대가 그 자리에 3초 서 있기, 같은 팀이 걸어가 줍기 20번과 G 로 떨어뜨리기 20번
//  - 같은 팀 (team): 참매, 수리, 물총새, 부리, 천둥, 폭탄으로 같은 팀을 10번 넘게 맞히고, 같은 자리의 상대 팀으로 대조 판을 돈다
//  - 섬광 (flash): 섬광을 터뜨려 다른 사람(같은 팀과 상대 팀) 눈이 먼 세기를, 같은 자리와 시선의 혼자 하는 판(burst)이 낸 세기와 견준다
// 정답은 하네스가 따로 셈한다: 쓰러진 틱은 snap 의 hits, 누른 틱은 snap 의 applied, 0.8m 에 들어간 틱은 서버 판의 자리를 틱마다 적은 것,
// 대조의 피해는 rawDamage 와 blastOn. 금은 기획서 4-3 의 '됐다' 와 '정한 것'. 잴 수 없는 줄은 '못 잼'.
//
//   cd harness && npm run bombteam
//   cd harness && npm run bombteam -- --part team         # drop, team, flash 가운데 하나
//   cd harness && npm run bombteam -- --root <다른 작업 사본> --label 고치기전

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

const GOLD = { dropTicks: 0, dropDist: 0.5, pickups: 20, reach: 0.8, enemyHold: 180, enemyPickups: 0, attacks: 10, teamHpDrops: 0, rawTol: 0.01, flashTol: 0.001, flashSeen: 2 };

const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const cantMeasure = (name, gold, why) => row(name, `못 잼 (${why})`, gold, false);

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
const L = {
  lobby: await load("server/src/lobby.js"),
  protocol: await load("shared/net/protocol.js"),
  game: await load("shared/sim/game.js"),
  grenade: await load("shared/sim/grenade.js"),
  collision: await load("shared/sim/collision.js"),
  damage: await load("shared/sim/damage.js"),
  weapons: await load("shared/weapons.js"),
  player: await load("shared/sim/player.js"),
};
const BOXES = L.collision.mod.buildColliders(PLAN);
const P = plantSpot(PLAN, BOXES);
const at = atSpawn;
const session = (people, opts) => createBombSession(L.lobby.mod, L.protocol.mod, PLAN, people, opts);
const flat = (a, b) => Math.hypot(a.x - b[0], a.y - b[1]);
const downOf = (s, me) => s.bots[0].hits.filter((h) => h[1] === me.welcome.id && h[6] === 1);
// 공격팀이 받은 폭탄 상태
const attackView = (s, me) => me.last()?.bomb ?? null;
const toFight = (s) => {
  if (!s.run(T("prepSeconds") + 120, () => s.bots[0].last()?.phase === "fight")) throw new Error("싸움으로 넘어가지 않았다 (round 소식 없음)");
};

// ------------------------------------------------------------ 떨어짐과 줍기

function partDrop() {
  const names = { drop: "주인이 쓰러진 틱에 떨어짐 (자리)", enemy: "상대 팀이 떨어진 폭탄 위에 3초 서 있어 주운 일", pick: "같은 팀이 0.8m 안에 들어간 틱에 주움", g: "G 로 떨어뜨림 = 누른 틱" };
  const golds = { drop: `± ${GOLD.dropTicks}틱, ${GOLD.dropDist}m 안`, enemy: `${GOLD.enemyPickups}`, pick: `${GOLD.pickups} / ${GOLD.pickups} (± 0틱)`, g: `${GOLD.pickups} / ${GOLD.pickups} (± 0틱)` };
  if (!L.lobby.mod) return Object.keys(names).forEach((k) => cantMeasure(names[k], golds[k], L.lobby.why));
  try {
    // 가 공격 (폭탄 주인, P), 나 수비 (P 의 4m 북쪽에서 가의 등을 겨눔), 다 공격 (P 의 2.5m 동쪽에서 서쪽을 봄), 라 수비 (멀리)
    // 다 는 P 의 동쪽이나 서쪽 2.5m 빈자리에서 P 를 본다 (나 의 쏘는 줄 밖)
    const C = [[2.5, 90], [-2.5, -90]].map(([dx, yaw]) => [P[0] + dx, P[1], yaw]).find((c) => isOpen(PLAN, BOXES, c[0], c[1]) && isOpen(PLAN, BOXES, (c[0] + P[0]) / 2, P[1]));
    if (!C) throw new Error("다 가 설 자리가 없다");
    const s = session([
      { name: "가", team: "wolf", spawn: at(P[0], P[1], 180) },
      { name: "나", team: "tiger", spawn: at(P[0], P[1] + 4, 180), pitch: -0.12 },
      { name: "다", team: "wolf", spawn: at(C[0], C[1], C[2]) },
      { name: "라", team: "tiger", spawn: "defend_1" },
    ]);
    if (!s.room) throw new Error("방을 열지 못함");
    toFight(s);
    s.run(10);
    if (attackView(s, s.다)?.carrier !== s.가.welcome.id) throw new Error(`주인이 가 가 아니다 (${attackView(s, s.다)?.carrier})`);
    // 나 가 가 를 쏜다
    s.나.ctrl.fire = false;
    let k = 0;
    s.run(600, () => {
      s.나.once = k++ % 20 === 0 ? { fire: true } : {};
      return downOf(s, s.가).length > 0;
    });
    const down = downOf(s, s.가)[0];
    if (!down) throw new Error("가 를 쓰러뜨리지 못함");
    const downRt = down[7];
    const deadAt = s.log.find((l) => l.t === downRt)?.pos.가;
    s.run(4);
    const dv = attackView(s, s.다)?.dropped;
    if (!dv) cantMeasure(names.drop, golds.drop, "떨어진 폭탄이 없다 (공격팀 소식)");
    else {
      const d = Math.hypot(dv.at[0] - deadAt.x, dv.at[1] - deadAt.y);
      row(names.drop, `${dv.since} (쓰러진 틱 ${downRt}), ${d.toFixed(3)}m`, golds.drop, dv.since - downRt === GOLD.dropTicks && d <= GOLD.dropDist);
    }
    // 가 는 나간다 (다시 태어나 같은 자리에 서면 그 자리에서 줍는다)
    s.leave(s.가);
    if (!dv) throw new Error("떨어지지 않아 줍기를 잴 수 없다");
    const B = dv.at;
    // 상대: 나 가 걸어가 폭탄 위에 3초
    s.나.ctrl.forward = true;
    s.나.ctrl.walk = true;
    s.run(300, () => flat(s.pos(s.나), B) < 0.3);
    s.나.ctrl.forward = false;
    s.나.ctrl.walk = false;
    const onIt = flat(s.pos(s.나), B);
    s.run(GOLD.enemyHold);
    const stillDropped = !!attackView(s, s.다)?.dropped && attackView(s, s.다)?.carrier == null;
    row(names.enemy, `${stillDropped ? 0 : 1} (폭탄에서 ${onIt.toFixed(2)}m 에 ${GOLD.enemyHold}틱)`, golds.enemy, stillDropped && onIt < GOLD.reach);
    s.나.ctrl.back = true;
    s.run(60);
    s.나.ctrl.back = false;
    // 다 가 줍고 G 로 떨어뜨리기를 20번
    let picks = 0;
    let gs = 0;
    const bad = [];
    for (let i = 0; i < GOLD.pickups; i++) {
      const target = attackView(s, s.다)?.dropped?.at;
      if (!target) {
        bad.push(`${i} 떨어진 폭탄 없음`);
        break;
      }
      const from = s.t;
      s.다.ctrl.forward = true;
      s.다.ctrl.walk = true;
      s.run(200, () => attackView(s, s.다)?.carrier === s.다.welcome.id);
      s.다.ctrl.forward = false;
      s.다.ctrl.walk = false;
      const got = s.다.rounds.find((r) => r.rt > from && r.bomb?.carrier === s.다.welcome.id)?.rt;
      const enter = s.log.find((l) => l.t > from && flat(l.pos.다, target) <= GOLD.reach)?.t;
      if (got != null && got === enter) picks += 1;
      else bad.push(`${i} 주움 ${got} 들어감 ${enter}`);
      // 처음 폭탄 자리까지 마저 걸어가 떨어뜨린다 (주운 자리에서 떨어뜨리면 폭탄이 판마다 0.8m 씩 밀려간다)
      s.다.ctrl.forward = true;
      s.다.ctrl.walk = true;
      s.run(60, () => flat(s.pos(s.다), B) < 0.2);
      s.다.ctrl.forward = false;
      s.다.ctrl.walk = false;
      s.run(5);
      // G (수류탄을 들고 있지 않다)
      const q = s.다.seq;
      s.다.once = { cycleGrenade: true };
      s.step();
      s.run(4);
      const gRt = s.다.seqRt.get(q);
      const dropped = attackView(s, s.다)?.dropped;
      if (dropped && dropped.since === gRt) gs += 1;
      else bad.push(`${i} G ${gRt} 떨어짐 ${dropped?.since}`);
      // 뒤로 1.2m 넘게
      s.다.ctrl.back = true;
      s.다.ctrl.walk = true;
      s.run(120, () => dropped && flat(s.pos(s.다), dropped.at) > 1.2);
      s.다.ctrl.back = false;
      s.다.ctrl.walk = false;
      s.run(5);
    }
    row(names.pick, `${picks} / ${GOLD.pickups}${bad.length ? ` (${bad.slice(0, 2).join(", ")})` : ""}`, golds.pick, picks === GOLD.pickups);
    row(names.g, `${gs} / ${GOLD.pickups}`, golds.g, gs === GOLD.pickups);
  } catch (e) {
    for (const k of Object.keys(names)) if (!rows.some((r) => r.name === names[k])) cantMeasure(names[k], golds[k], e.message);
  }
}

// ------------------------------------------------------------ 같은 팀

// 한 무기의 판: same 이면 맞는 사람이 쏘는 사람과 같은 팀. 돌려주는 것: 맞힘마다 { reached, hpDrop, raw, want }
// attacks: 쏘는 번. 상대 팀 대조는 판마다 한 번 (4-4 부터 폭탄전 방에서 쓰러진 사람은 그 라운드에 다시 태어나지 않는다)
function gunCase(weapon, same, attacks = GOLD.attacks, seed = 4300) {
  const near = weapon === "knife";
  const dist = near ? 1.0 : 4;
  const victimTeam = same ? "wolf" : "tiger";
  const s = session([
    { name: "쏘", team: "wolf", spawn: at(P[0], P[1] + dist, 180), pitch: near ? -0.35 : -0.12 },
    { name: "맞", team: victimTeam, spawn: at(P[0], P[1], 180) },
    { name: "곁공", team: "wolf", spawn: "attack_1" },
    { name: "곁수", team: "tiger", spawn: "defend_1" },
  ], { seed });
  if (!s.room) throw new Error("방을 열지 못함");
  // 주무기(참매, 수리)는 준비에 고른다 (4-6 부터 폭탄전 판은 고른 주무기 하나만 든다)
  if (weapon === "sniper") s.쏘.send({ t: "pick", weapon });
  toFight(s);
  // 무기 꺼내기: 소총 1, 저격총 1 (고른 주무기), 권총 2, 칼 3
  const slot = { rifle: 1, sniper: 1, pistol: 2, knife: 3 }[weapon];
  for (let k = 0; k < 3 && s.seat(s.쏘).game.weapon.id !== weapon; k++) {
    s.쏘.once = { slot };
    s.run(50);
  }
  if (s.seat(s.쏘).game.weapon.id !== weapon) throw new Error(`${weapon} 을 꺼내지 못함`);
  const out = [];
  const wait = { rifle: 30, sniper: 100, pistol: 30, knife: 60 }[weapon];
  for (let i = 0; i < attacks; i++) {
    // 맞는 사람이 쓰러져 있으면 다시 태어날 때까지
    s.run(400, () => !s.seat(s.맞).game.health.dead);
    // 탄창이 비었으면 장전 (수리는 5발)
    if (s.seat(s.쏘).game.weapon.ammo === 0) {
      s.쏘.ctrl.reload = true;
      s.step();
      s.쏘.ctrl.reload = false;
      s.run(300, () => s.seat(s.쏘).game.weapon.ammo > 0);
    }
    s.run(20);
    const hp0 = s.hp(s.맞);
    const q = s.쏘.seq;
    const nHits = s.쏘.hits.length;
    s.쏘.once = { fire: true };
    s.step();
    s.run(wait);
    const j = s.쏘.judged.find((x) => x[0] === q);
    const h = s.쏘.hits.slice(nHits).find((x) => x[1] === s.맞.welcome.id && x[9] === q);
    const reached = j?.[1] === s.맞.welcome.id;
    let want = null;
    if (h && weapon !== "knife") {
      const sp = s.seat(s.쏘).game.player;
      const eye = [sp.x, sp.y, sp.z + L.player.mod.eyeHeight(sp)];
      const d = Math.hypot(h[10] - eye[0], h[11] - eye[1], h[12] - eye[2]);
      want = L.damage.mod.rawDamage(L.weapons.mod.weaponDef(weapon), h[2], d);
    }
    out.push({ reached, hpDrop: h ? 1 : s.hp(s.맞) < hp0 ? 1 : 0, raw: h?.[3] ?? null, want });
  }
  return out;
}

// 폭발 판: 천둥(던지는 사람이 발밑에) 이나 폭탄(가 가 설치). 둘레 2.5 ~ 3m 의 네 자리에 맞는 사람 넷. 돌려주는 것: 사람마다 { hpDrop, raw, want }
function blastCase(kind, same, round) {
  const r = kind === "frag" ? 2.5 : 3;
  // 여덟 쪽 가운데 빈자리 넷
  const spots = Array.from({ length: 8 }, (_, k) => [P[0] + r * Math.sin((k * Math.PI) / 4), P[1] + r * Math.cos((k * Math.PI) / 4)]).filter((p) => isOpen(PLAN, BOXES, ...p)).slice(0, 4);
  const victimTeam = same ? "wolf" : "tiger";
  const people = [{ name: "던", team: "wolf", spawn: at(P[0], P[1], 0), pitch: -1.5 }, ...spots.map((p, k) => ({ name: `맞${k}`, team: victimTeam, spawn: at(p[0], p[1], 0) }))];
  if (same) people.push({ name: "곁수", team: "tiger", spawn: "defend_1" });
  else people.push({ name: "곁공", team: "wolf", spawn: "attack_1" });
  const s = session(people, { seed: 4300 + round });
  if (!s.room) throw new Error("방을 열지 못함");
  toFight(s);
  const victims = spots.map((_, k) => s[`맞${k}`]);
  const hp0 = victims.map((v) => s.hp(v));
  const n0 = s.던.hits.length;
  let blastAt = null;
  if (kind === "frag") {
    s.던.once = { slot: 4 };
    s.run(50);
    if (s.seat(s.던).game.weapon.id !== "frag") throw new Error(`천둥을 꺼내지 못함 (${s.seat(s.던).game.weapon.id})`);
    s.던.once = { fire: true };
    s.step();
    // 터질 때까지 (수류탄의 자리는 서버 판에서)
    let gr = null;
    s.run(200, () => {
      const g = s.seat(s.던).game.grenades.find((x) => x.type === "frag");
      if (g) gr = [g.x, g.y, g.z];
      return gr && !s.seat(s.던).game.grenades.some((x) => x.type === "frag");
    });
    blastAt = gr;
  } else {
    s.던.ctrl.use = true;
    s.run(T("plantSeconds") + 30, () => s.던.last()?.planted != null);
    s.던.ctrl.use = false;
    blastAt = s.던.last()?.bomb?.at ?? null;
    if (!blastAt) throw new Error("설치되지 않음");
    s.run(T("bombSeconds") + 30, () => s.던.last()?.result);
  }
  s.run(10);
  if (!blastAt) throw new Error("터진 자리를 모름");
  const def = kind === "frag" ? L.weapons.mod.weaponDef("frag").blast : { damage: DOC.bombDamage, radius: DOC.bombRadius };
  return victims.map((v, k) => {
    const h = s.던.hits.slice(n0).filter((x) => x[1] === v.welcome.id && x[2] === "blast");
    const want = L.grenade.mod.blastOn(BOXES, L.game.mod.bodyPoints(s.seat(v).game.player), blastAt, def)?.raw ?? 0;
    return { hpDrop: h.length || s.hp(v) < hp0[k] ? 1 : 0, raw: h.reduce((a, x) => a + x[3], 0), want };
  });
}

function partTeam() {
  const weapons = ["rifle", "sniper", "pistol", "knife"];
  const name = { rifle: "참매", sniper: "수리", pistol: "물총새", knife: "부리", frag: "천둥", bomb: "폭탄" };
  const gold1 = `닿음 ${GOLD.attacks} 넘게, 체력이 준 일 ${GOLD.teamHpDrops}`;
  const gold2 = `맞음 ${GOLD.attacks} 넘게, 방어구 전 피해 = 셈 (± ${GOLD.rawTol})`;
  if (!L.lobby.mod) {
    for (const w of [...weapons, "frag", "bomb"]) cantMeasure(`같은 팀 ${name[w]}`, gold1, L.lobby.why), cantMeasure(`대조: 상대 팀 ${name[w]}`, gold2, L.lobby.why);
    return;
  }
  for (const w of weapons) {
    try {
      const t = gunCase(w, true);
      const reached = t.filter((x) => x.reached).length;
      const drops = t.filter((x) => x.hpDrop).length;
      row(`같은 팀 ${name[w]} (${GOLD.attacks}번)`, `닿음 ${reached}, 체력이 준 일 ${drops}`, gold1, reached >= GOLD.attacks && drops === GOLD.teamHpDrops);
    } catch (e) {
      cantMeasure(`같은 팀 ${name[w]}`, gold1, e.message);
    }
    try {
      const e = Array.from({ length: GOLD.attacks }, (_, i) => gunCase(w, false, 1, 4300 + i)).flat();
      const hit = e.filter((x) => x.hpDrop && x.raw > 0).length;
      const off = e.filter((x) => x.want != null && Math.abs(x.raw - x.want) > GOLD.rawTol).length;
      row(`대조: 상대 팀 ${name[w]} (${GOLD.attacks}번)`, `맞음 ${hit}, 셈과 다름 ${off}`, gold2, hit >= GOLD.attacks && off === 0);
    } catch (err) {
      cantMeasure(`대조: 상대 팀 ${name[w]}`, gold2, err.message);
    }
  }
  // 폭발: 판 넷 × 빈자리 셋 넷 (여덟 쪽 가운데 빈자리 넷까지) = 12 번 넘게
  for (const kind of ["frag", "bomb"]) {
    for (const same of [true, false]) {
      const label = same ? `같은 팀 ${name[kind]}` : `대조: 상대 팀 ${name[kind]}`;
      try {
        const all = [0, 1, 2, 3].flatMap((r) => blastCase(kind, same, r));
        const exposed = all.filter((x) => x.want > 0);
        if (same) {
          const drops = all.filter((x) => x.hpDrop).length;
          row(`${label} (판 넷, 폭발이 닿는 사람 ${exposed.length})`, `닿음 ${exposed.length}, 체력이 준 일 ${drops}`, gold1, exposed.length >= GOLD.attacks && drops === GOLD.teamHpDrops);
        } else {
          const hit = exposed.filter((x) => x.hpDrop && x.raw > 0).length;
          const off = all.filter((x) => Math.abs(x.raw - x.want) > GOLD.rawTol).length;
          row(`${label} (판 넷)`, `맞음 ${hit}, 셈과 다름 ${off}`, gold2, hit >= GOLD.attacks && off === 0);
        }
      } catch (e) {
        cantMeasure(label, same ? gold1 : gold2, e.message);
      }
    }
  }
}

// ------------------------------------------------------------ 섬광

function partFlash() {
  const name = "섬광이 다른 사람 눈을 멀게 한 세기 = 혼자 하는 판 (같은 팀 둘, 상대 팀 둘, 판 둘)";
  const gold = `± ${GOLD.flashTol}, 0 넘은 사람 ${GOLD.flashSeen} 넘게`;
  if (!L.lobby.mod || !L.game.mod?.burst) return cantMeasure(name, gold, L.lobby.why ?? "burst 가 없다");
  try {
    const parts = [];
    let bad = 0;
    let seen = 0;
    let measured = 0;
    for (const round of [0, 1]) {
      // 던지는 사람은 P 에서 발밑에. 둘레 3m 넷: 둘은 터지는 쪽을 보고 둘은 등지거나 옆을 본다
      const spots = [[3, 0, 90], [-3, 0, round ? -90 : 0], [0, 3, 180], [0, -3, round ? 90 : 180]].map(([dx, dy, yaw]) => ({ x: P[0] + dx, y: P[1] + dy, yaw })).filter((p) => isOpen(PLAN, BOXES, p.x, p.y));
      const people = [{ name: "던", team: "wolf", spawn: at(P[0], P[1], 0), pitch: -1.5 }, ...spots.map((p, k) => ({ name: `봄${k}`, team: k % 2 ? "tiger" : "wolf", spawn: at(p.x, p.y, p.yaw) }))];
      const s = session(people, { seed: 4400 + round });
      if (!s.room) throw new Error("방을 열지 못함");
      toFight(s);
      s.던.once = { slot: 4 };
      s.run(50);
      s.던.once = { cycleGrenade: true }; // 천둥 → 번개
      s.run(40);
      if (s.seat(s.던).game.weapon.id !== "flash") throw new Error(`번개를 꺼내지 못함 (${s.seat(s.던).game.weapon.id})`);
      s.던.once = { fire: true };
      s.step();
      let gr = null;
      s.run(200, () => {
        const g = s.seat(s.던).game.grenades.find((x) => x.type === "flash");
        if (g) gr = { x: g.x, y: g.y, z: g.z };
        return gr && !s.seat(s.던).game.grenades.some((x) => x.type === "flash");
      });
      s.run(10);
      if (!gr) throw new Error("섬광이 터지지 않음");
      for (const [k] of spots.entries()) {
        const v = s[`봄${k}`];
        const got = v.blinds.at(-1)?.b[1] ?? 0;
        // 혼자 하는 판: 같은 자리와 시선의 판 하나에 같은 자리에서 섬광이 터지게 한다
        const sp = s.seat(v).game.player;
        const solo = L.game.mod.createGame(PLAN, 1, null, BOXES);
        Object.assign(solo.player, { x: sp.x, y: sp.y, z: sp.z, yaw: sp.yaw, pitch: sp.pitch, crouch: sp.crouch });
        const evs = [];
        L.game.mod.burst(solo, { id: 1, type: "flash", ...gr }, solo.tick, evs);
        const want = evs.find((e) => e.type === "flash")?.strength ?? 0;
        measured += 1;
        if (want > 0) seen += 1;
        if (Math.abs(got - want) > GOLD.flashTol) bad += 1;
        parts.push(`${got.toFixed(3)}/${want.toFixed(3)}`);
      }
    }
    row(name, `${parts.join(", ")} (다름 ${bad}, 0 넘음 ${seen}/${measured})`, gold, bad === 0 && seen > GOLD.flashSeen);
  } catch (e) {
    cantMeasure(name, gold, e.message);
  }
}

// ------------------------------------------------------------ 돌리기

const OUT = makeOutDir("bombteam");
console.log(`폭탄 줍기와 같은 팀 사격 (기획서 4-3, docs/하네스.md 51.3) — ${LABEL}${SRC === ROOT ? "" : ` (${SRC})`}`);
const t0 = performance.now();
const want = (p) => PART === "all" || PART === p;
if (want("drop")) partDrop();
if (want("team")) partTeam();
if (want("flash")) partFlash();
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
const failed = rows.filter((r) => !r.ok).length;
console.log(`${rows.length}줄 가운데 ${failed}줄 떨어짐, ${secs}초. 기록: ${relative(ROOT, OUT)}/결과.json`);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, part: PART, seconds: Number(secs), rows }, null, 2));
exitWith(failed ? 1 : 0);
