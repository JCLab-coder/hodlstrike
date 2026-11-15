// 봇 장면 검사 (기획서 5-5, docs/하네스.md 52.6). 금은 docs/봇.md 3.8 의 '봇 장면 목표' 표. 장면 열둘을 가상 시계 폭탄전 방에서 장면마다
// 수십 ~ 백여 번. 봇은 하네스가 가짜 사람으로 넣고 틱마다 세상 → 감각 → 봇 → 사람과 같은 소식 (botsenselib.mjs 의 mindsTick, 서버 봇
// 자리의 stepBots 와 같은 셈). 빈자리 들고 나기만 서버의 봇 자리. 정답은 모두 서버 판 (봇이 적은 것을 믿지 않는다).
//
//   cd harness && npm run botscene
//   cd harness && npm run botscene -- --only pickup,nade        # 몇 장면만
//   cd harness && npm run botscene -- --trials 20               # 판 수를 줄여 (고치는 동안, 판정은 표의 판 수에서)
//   cd harness && npm run botscene -- --root <작업 사본> --label 고치기전

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import "./testseat.mjs";
import { atSpawn, createBombSession, isOpen, NEUTRAL } from "./bomblib.mjs";
import { attachMind, createJudge, loadSrc, mindsTick, readTables } from "./botsenselib.mjs";
import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const ONLY = arg("--only", null)?.split(",") ?? null;
const TRIALS = arg("--trials", null);
const OUT = makeOutDir("botscene");
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ------------------------------------------------------------ 일부러 틀린 봇 (기획서 5-7, --bad): 엄폐 장면이 잡는가
// 작업 사본의 shared/, server/src/, maps/ 를 이 판의 출력 폴더에 베끼고 한 곳만 바꿔 (botcheck.mjs 의 나쁜 봇과 같은 길, 배포되는 파일은
// 그대로) 그 장면만 이 스크립트로 다시 돌린다. 저마다 그 줄이 떨어져야 잡은 것
if (args.includes("--bad")) {
  const { cpSync, readFileSync: rf, writeFileSync: wf } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const BAD = [
    { id: "aimchest", name: "겨눌 높이 지움 (늘 몸통)", file: "shared/bot/body.js", find: "target.aim ?? target.at[2] + MOVE.chest", put: "target.at[2] + MOVE.chest /* 일부러 틀리게 (harness/botscene.mjs --bad) */", only: "peek", key: ["sc_peek_hit", "sc_peek_hit7", "sc_peek_wall"] },
    { id: "nostand", name: "일어서기 지움", file: "shared/bot/body.js", find: "if (b.standUntil >= pc.tick) out.crouch = false;", put: "/* 일부러 틀리게 (harness/botscene.mjs --bad): 일어서지 않는다 */", only: "stand", key: ["sc_stand"] },
    { id: "nofov", name: "감각의 시야 지움 (등 뒤도 본다)", file: "shared/bot/senses.js", find: "if (z <= 0 || Math.abs(v0 * r[0] + v1 * r[1]) > z * s.tanH || Math.abs(v0 * u[0] + v1 * u[1] + v2 * u[2]) > z * s.tanV) continue;", put: "/* 일부러 틀리게 (harness/botscene.mjs --bad): 시야를 보지 않는다 */", only: "approach", key: ["sc_approach_cheat"] },
  ];
  const badRows = [];
  let missed = 0;
  for (const b of BAD) {
    const dir = join(OUT, "나쁜봇", b.id);
    for (const d of ["shared", join("server", "src"), "maps"]) cpSync(join(SRC, d), join(dir, d), { recursive: true });
    const file = join(dir, b.file);
    const text = rf(file, "utf8");
    if (!text.includes(b.find)) throw new Error(`일부러 틀린 봇 '${b.name}': ${b.file} 에서 바꿀 곳을 찾지 못했다 (검사를 고친다)`);
    wf(file, text.replace(b.find, b.put));
    const r = spawnSync(process.execPath, [join(ROOT, "harness", "botscene.mjs"), "--only", b.only, "--root", dir, "--label", `나쁜봇_${b.id}`], { encoding: "utf8", maxBuffer: 1 << 26 });
    const res = /기록: (.+)/.exec(r.stdout)?.[1]?.trim();
    const rows = res ? JSON.parse(rf(join(res, "결과.json"), "utf8")).rows : [];
    // 그 장면의 줄 가운데 하나라도 떨어지면 잡은 것
    const mine = rows.filter((x) => b.key.includes(x[2]));
    const caught = mine.some((x) => x[0] === "×");
    if (!caught) missed++;
    badRows.push([caught ? "○ 잡음" : "× 놓침", b.name, mine.map((x) => `${x[2]} ${x[0]}`).join(", ") || "줄 없음", mine.map((x) => x[3]).join(" / "), mine.map((x) => x[4]).join(", ")]);
    log(`일부러 틀린 봇 '${b.name}': ${mine.map((x) => `${x[2]} ${x[0]} ${x[3]}`).join(", ")} → ${caught ? "잡음" : "놓침"}`);
  }
  console.log("\n" + table(["", "일부러 틀린 봇", "그 장면의 줄", "잰 값", "금"], badRows));
  writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: "일부러 틀린 봇", root: SRC, badRows, missed }, null, 1));
  console.log(`\n기록: ${OUT}`);
  exitWith(missed ? 1 : 0, "검사가 잡지 못한다", "검사가 잡는다");
  await new Promise(() => {});
}

// ------------------------------------------------------------ 표
const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const tm = md.match(/<!-- 봇 장면 목표 시작 -->([\s\S]*?)<!-- 봇 장면 목표 끝 -->/);
if (!tm) throw new Error("docs/봇.md 에 '봇 장면 목표' 표가 없다");
// 엄폐 장면 (기획서 5-7, docs/봇.md 3.9): 같은 꼴의 표를 이어 읽는다
const cm = md.match(/<!-- 봇 엄폐 목표 시작 -->([\s\S]*?)<!-- 봇 엄폐 목표 끝 -->/);
if (!cm) throw new Error("docs/봇.md 에 '봇 엄폐 목표' 표가 없다");
const GOLD = {};
for (const [scene, name, key, n, min, max] of [tm[1], cm[1]].join("\n").split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))) {
  const num = (s) => (s === "-" ? null : Number(s.replace(/[>, ]/g, "")));
  GOLD[key.replace(/`/g, "")] = { scene, name, n: Number(n), min: num(min), max: num(max), strict: min.startsWith(">") };
}
const rows = [];
let failed = 0;
function check(key, value, unit = "", note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || (g.strict ? value > g.min : value >= g.min)) && (g.max === null || value <= g.max);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}${unit}` : g.min !== null ? `${g.min}${unit} ${g.strict ? "넘게" : "이상"}` : `${g.max}${unit} 이하`;
  rows.push([ok ? "○" : "×", `${g.scene}`, key, bad ? `못 잼${note ? ` (${note})` : ""}` : `${typeof value === "number" ? +value.toFixed(2) : value}${unit}${note ? ` (${note})` : ""}`, gt]);
}
const want = (key) => (TRIALS ? Number(TRIALS) : GOLD[key].n);
const run = (id) => !ONLY || ONLY.includes(id);

// 판정 기록 길 (5-6 의 lagTap 과 같은 길, 이 Node 안에서만. harness/lagtap.mjs): 서버가 공격 하나를 판정할 때마다 쏜 자리, 사건(쏜 자리,
// 방향, 쏜 사람 판이 정한 벽까지), 판정을 받는다. 엄폐 장면(5-7)의 '막힌 발' 과 봇의 발을 센다. 판정은 바꾸지 않는다 (적기만 한다)
globalThis[Symbol.for("hodlstrike.harness.lagTap")] ??= {
  beforeJudge() {},
  attack(room, seat, x) {
    globalThis.__sceneShots?.push({ rt: x.rt, id: seat.id, ev: x.ev, hit: x.hit ? { id: x.hit.id, part: x.hit.part } : null });
  },
};
const mods = await loadSrc(SRC);
const { plan, COL, RAY, G, GR } = mods;
const { params } = readTables(ROOT);
const J = createJudge(mods, params);
const boxes = COL.indexBoxes(COL.buildColliders(plan));
const botMap = mods.MAP.buildBotMap(plan);
const HAS_BOT = !!(mods.ready && mods.BOT);
console.log(`봇 장면 검사 (${LABEL})${HAS_BOT ? "" : ": 판단과 몸이 없다 (모두 못 잼)"}`);
const BOTS = existsSync(join(SRC, "server", "src", "bots.js")) ? await import(pathToFileURL(join(SRC, "server", "src", "bots.js")).href) : null;
const WEAPONS = await import(pathToFileURL(join(SRC, "shared", "weapons.js")).href);

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (a, b) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const dirOf = (yaw) => [-Math.sin(yaw), Math.cos(yaw)];
const ahead = (o, yaw, d) => [o[0] + dirOf(yaw)[0] * d, o[1] + dirOf(yaw)[1] * d];
function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function blocked(a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const dir = d.map((v) => v / len);
  for (const box of COL.rayBoxes(boxes, a, dir, len)) {
    const r = RAY.rayBox(a, dir, box, len);
    if (r && r.dist < len - 1e-6) return true;
  }
  return false;
}
const open = (p) => isOpen(plan, boxes, p[0], p[1], 0.5);
const walkLine = (a, b) => {
  const n = Math.ceil(dist(a, b) / 0.4);
  for (let k = 0; k <= n; k++) if (!open([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])) return false;
  return true;
};
const seesAll = (o, t) => [0.5, 1.1, 1.6].every((z) => !blocked([o[0], o[1], 1.7], [t[0], t[1], z]));
const hidesAll = (o, t) => [0.5, 1.1, 1.6].every((z) => blocked([o[0], o[1], 1.7], [t[0], t[1], z]));
const routeLen = (a, b) => {
  const r = mods.MAP.findRoute(botMap, a, b);
  if (!r) return Infinity;
  let len = 0;
  for (let i = 1; i < r.length; i++) len += dist(r[i], r[i - 1]);
  return len;
};
const spotOf = (rng) => mods.MAP.randomSpot(botMap, rng);
const magOf = (seat) => WEAPONS.weaponDef(seat.game.weapon.id).magSize ?? 30;

let sceneSeed = 7100;
function session(people) {
  const s = createBombSession(mods.R, mods.P, plan, people, { mode: "bomb", seed: sceneSeed++ });
  s.waitFight = () => s.run(2000, () => s.room?.match?.phase === "fight");
  J.reset();
  return s;
}
const tick = (s, bots) => (s.step(), mindsTick(mods, s, bots));
const seatOf = (s, me) => s.seat(me);
const yawOf = (s, me) => G.aimAngles(s.seat(me).game).yaw;
const posOf = (s, me) => {
  const p = s.seat(me).game.player;
  return [p.x, p.y, p.z];
};
// 사람(하네스)이 손으로 한 사람을 겨눈다 (서버 판의 자리로, 몸통)
function aimAtSeat(s, me, tgt, z = 1.1) {
  const e = G.eyePosition(s.seat(me).game.player);
  const t = posOf(s, tgt);
  me.ctrl.yaw = bearing(e, t);
  me.ctrl.pitch = Math.atan2(t[2] + z - e[2], Math.hypot(t[0] - e[0], t[1] - e[1]));
}
// 준비 동안 수류탄을 고른다 (준비에는 시점과 무기 고르기만 된다, 4-4)
function pickNade(s, me, kind) {
  const seat = s.seat(me);
  me.once = { slot: 4 };
  s.step();
  for (let k = 0; k < 6 && seat.game.weapon.id !== kind; k++) {
    me.once = { cycleGrenade: true };
    s.run(6);
  }
  return seat.game.weapon.id === kind;
}
// 사람이 쏘는 발 하나 (판정은 서버가 snap 의 judged 로 돌려준다). 돌려주는 것: 그 입력 번호
function fireOnce(s, me) {
  me.once = { fire: true };
  return me.seq;
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const scenes = {};
const fails = {};
const note = (k, x) => ((fails[k] ??= []).length < 30 && fails[k].push(x));

// 자리 찾기: o 에서 yaw 쪽으로 d 앞, 트인 곳
function standSpot(rng, { minOpen = 0 } = {}) {
  for (let k = 0; k < 4000; k++) {
    const p = spotOf(rng);
    if (p && open(p)) return [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];
  }
  throw new Error("서 있을 자리를 찾지 못했다");
}

if (HAS_BOT) {
  // ============================================================ 1. 보이면 쏜다
  if (run("shoot")) {
    const N = want("sc_shoot");
    const rng = mulberry32(501);
    let ok = 0;
    let n = 0;
    const times = [];
    for (let tries = 0; n < N && tries < N * 400; tries++) {
      const o = standSpot(rng);
      const face = rng() * Math.PI * 2 - Math.PI;
      const side = rng() < 0.5 ? 1 : -1;
      const d = 8 + rng() * 12;
      const a0 = rad(65 + rng() * 15);
      const t0 = ahead(o, face + side * a0, d);
      const t1 = ahead(o, face + side * rad(15), d);
      if (!open(t0) || !open(t1) || !walkLine(t0, t1) || !seesAll(o, t1)) continue;
      n++;
      const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], deg(face)) }, { name: "T", team: "tiger", spawn: atSpawn(t0[0], t0[1], deg(bearing(t0, t1))) }]);
      attachMind(mods, botMap, s.O, { seed: 1000 + n, stay: { at: o, lookYaw: face } });
      s.waitFight();
      const seat = s.seat(s.O);
      const tid = s.seat(s.T).id;
      s.T.ctrl.walk = true;
      s.T.ctrl.forward = true;
      const shots0 = seat.game.stats.shots;
      let seen = null;
      let shot = null;
      for (let w = 0; w < 480 && shot === null; w++) {
        if (dist(posOf(s, s.T), t1) < 0.3) s.T.ctrl.forward = false;
        tick(s, [s.O]);
        if (seen === null && s.O.bot.pc.seen.some((x) => x.id === tid)) seen = s.room.tick;
        if (seen !== null && seat.game.stats.shots > shots0) shot = s.room.tick;
      }
      if (seen !== null && shot !== null && shot - seen <= 60) ok++;
      else note("sc_shoot", { o, t0, t1, seen, shot });
      if (seen !== null && shot !== null) times.push((shot - seen) / 60);
    }
    times.sort((a, b) => a - b);
    scenes.shoot = { n, ok, median: times[Math.floor(times.length / 2)] };
    check("sc_shoot", n ? (ok / n) * 100 : NaN, "%", `${ok} / ${n}, 본 틱에서 첫 발까지 가운데 ${scenes.shoot.median?.toFixed(3)}초`);
    log(`보이면 쏜다: ${ok} / ${n}`);
  }

  // ============================================================ 2. 맞으면 돌아본다
  if (run("hurt")) {
    const N = want("sc_hurt");
    const rng = mulberry32(502);
    let ok = 0;
    let n = 0;
    let tried = 0;
    for (let tries = 0; n < N && tries < N * 40; tries++) {
      const o = standSpot(rng);
      const face = rng() * Math.PI * 2 - Math.PI;
      const back = (rng() < 0.5 ? 1 : -1) * rad(120 + rng() * 60);
      const d = 8 + rng() * 12;
      const t = ahead(o, face + back, d);
      if (!open(t) || !seesAll(t, o)) continue;
      tried++;
      const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], deg(face)) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], deg(bearing(t, o))) }]);
      attachMind(mods, botMap, s.O, { seed: 2000 + tried, stay: { at: o, lookYaw: face } });
      s.waitFight();
      const oid = s.seat(s.O).id;
      for (let w = 0; w < 20; w++) (aimAtSeat(s, s.T, s.O), tick(s, [s.O]));
      const seq = fireOnce(s, s.T);
      let hitRt = null;
      let turned = false;
      for (let w = 0; w < 150 && !turned; w++) {
        tick(s, [s.O]);
        if (hitRt === null) {
          const j = s.T.judged.find((x) => x[0] === seq);
          if (j && j[1] === oid) hitRt = s.T.seqRt.get(seq) ?? s.room.tick;
          else if (j) break; // 빗나갔으면 이 판은 세지 않는다 (맞힌 판만)
        }
        if (hitRt !== null && s.room.tick - hitRt <= 90) {
          const want = bearing(posOf(s, s.O), posOf(s, s.T));
          if (Math.abs(wrap(yawOf(s, s.O) - want)) <= rad(45)) turned = true;
        }
        if (hitRt !== null && s.room.tick - hitRt > 90) break;
      }
      if (hitRt === null) continue;
      n++;
      if (turned) ok++;
      else note("sc_hurt", { o, t, face: deg(face) });
    }
    scenes.hurt = { n, ok, tried };
    check("sc_hurt", n ? (ok / n) * 100 : NaN, "%", `${ok} / ${n} (쏜 판 ${tried})`);
    log(`맞으면 돌아본다: ${ok} / ${n}`);
  }

  // ============================================================ 3. 발소리에 돌아본다 (그리고 Shift)
  if (run("step")) {
    for (const walk of [false, true]) {
      const key = walk ? "sc_step_quiet" : "sc_step";
      const N = want(key);
      const rng = mulberry32(walk ? 504 : 503);
      let n = 0;
      let heard = 0;
      let ok = 0;
      let stepped = 0;
      for (let tries = 0; n < N && tries < N * 60; tries++) {
        const o = standSpot(rng);
        const face = rng() * Math.PI * 2 - Math.PI;
        const yaw = face + rad((100 + rng() * 80) * (rng() < 0.5 ? 1 : -1));
        const r = 5 + rng() * 15;
        const p = ahead(o, yaw, r);
        const sideYaw = yaw + (rng() < 0.5 ? 1 : -1) * rad(90);
        const q = ahead(p, sideYaw, 6);
        const behind = (x) => Math.abs(wrap(bearing(o, x) - face)) >= rad(95) && dist(x, o) <= 20;
        if (!open(p) || !walkLine(p, q) || !behind(p) || !behind(q) || !behind([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])) continue;
        n++;
        const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], deg(face)) }, { name: "T", team: "tiger", spawn: atSpawn(p[0], p[1], deg(sideYaw)) }]);
        attachMind(mods, botMap, s.O, { seed: 3000 + n, stay: { at: o, lookYaw: face } });
        s.waitFight();
        const tid = s.seat(s.T).id;
        s.T.ctrl.forward = true;
        s.T.ctrl.walk = walk;
        let first = null;
        let turned = false;
        for (let w = 0; w < 260; w++) {
          if (w > 120 || dist(posOf(s, s.T), q) < 0.3) s.T.ctrl.forward = false;
          tick(s, [s.O]);
          const pc = s.O.bot.pc;
          if (first === null && pc.heard.some((h) => h.kind === "step")) first = pc.tick;
          if (first !== null && pc.tick - first <= 120 && !turned && Math.abs(wrap(yawOf(s, s.O) - bearing(posOf(s, s.O), posOf(s, s.T)))) <= rad(45)) turned = true;
        }
        if (s.O.steps.some((x) => x[0] === tid)) stepped++;
        if (first !== null) {
          heard++;
          if (turned) ok++;
          else if (!walk) note(key, { o, p, q, face: deg(face) });
        }
      }
      scenes[key] = { n, heard, ok, stepped };
      if (walk) check(key, heard, "", `${n}번 가운데 발소리가 난 판 ${stepped}`);
      else check(key, heard ? (ok / heard) * 100 : NaN, "%", `들은 판 ${heard} 가운데 ${ok} (${n}번, 발소리가 난 판 ${stepped})`);
      log(`발소리 ${walk ? "(Shift)" : ""}: ${n}번, 들은 판 ${heard}, 돌아본 판 ${ok}`);
    }
  }

  // ============================================================ 4. 연기 너머는 안 본다
  // 봇은 처음에 반대쪽을 보고 서 있다. 봇 곁의 같은 팀 S 가 싸움이 열리자 봇과 상대 T 사이 가운데로 연막을 던지고 나간다. T 는 봇 앞 d 에
  // 서 있다. 연기가 다 핀 뒤(던진 뒤 3.5초) 봇이 T 쪽으로 돌아선다 (하네스가 서 있는 쪽을 돌린다, 5-3 의 반응 장면처럼). 연기가 걷히면 봇이
  // T 를 보아야 한다
  if (run("smoke")) {
    const N = want("sc_smoke");
    const rng = mulberry32(505);
    let n = 0;
    let badSeen = 0;
    let badShots = 0;
    let hiddenTicks = 0;
    let after = 0;
    let afterN = 0;
    for (let tries = 0; n < N && tries < N * 400; tries++) {
      const o = standSpot(rng);
      const face = rng() * Math.PI * 2 - Math.PI;
      const d = 10 + rng() * 6;
      const t = ahead(o, face, d);
      const sp = ahead(o, face + rad(150), 1.5); // S: 봇 뒤 옆
      const mid = ahead(o, face, d / 2);
      if (!open(t) || !open(sp) || !walkLine(o, t) || !seesAll(o, t) || !seesAll(sp, mid)) continue;
      const stay = { at: o, lookYaw: face + Math.PI };
      const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], deg(face + Math.PI)) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], deg(face) + 180) }, { name: "S", team: "wolf", spawn: atSpawn(sp[0], sp[1], deg(bearing(sp, mid))) }]);
      attachMind(mods, botMap, s.O, { seed: 4000 + tries, stay });
      s.run(5);
      pickNade(s, s.S, "smoke");
      s.waitFight();
      s.S.ctrl.yaw = bearing(sp, mid);
      let bestP = null;
      {
        let best = Infinity;
        for (let p = -0.4; p <= 0.6; p += 0.04) {
          const g = G.createGame(plan, 1, atSpawn(sp[0], sp[1], deg(s.S.ctrl.yaw)), boxes);
          const inp = (x) => ({ ...NEUTRAL, yaw: s.S.ctrl.yaw, pitch: p, ...x });
          G.stepGame(g, inp({ slot: 4 }));
          for (let k = 0; k < 6 && g.weapon.id !== "smoke"; k++) for (let w = 0; w < 6; w++) G.stepGame(g, inp(w ? {} : { cycleGrenade: true }));
          for (let w = 0; w < 80 && g.tick < g.weapon.drawEndTick; w++) G.stepGame(g, inp({}));
          for (let w = 0; w < 40 && !g.grenades.length; w++) G.stepGame(g, inp({ fire: true }));
          const gr = g.grenades[0];
          let last = null;
          for (let w = 0; w < 200 && gr && g.grenades.includes(gr); w++) (last = [gr.x, gr.y]), G.stepGame(g, inp({}));
          if (last && dist(last, mid) < best) (best = dist(last, mid)), (bestP = p);
        }
        if (best > 1.5) bestP = null;
      }
      if (bestP === null) continue;
      n++;
      s.S.ctrl.pitch = bestP;
      const sseat = s.seat(s.S);
      for (let w = 0; w < 80 && sseat.game.tick < sseat.game.weapon.drawEndTick; w++) tick(s, [s.O]);
      s.S.ctrl.fire = true;
      for (let w = 0; w < 40 && !sseat.game.grenades.length; w++) tick(s, [s.O]);
      s.S.ctrl.fire = false;
      // 던진 S 는 나가지 않는다 (연기는 던진 사람의 판에 있어 나가면 사라진다)
      const seat = s.seat(s.O);
      const tid = s.seat(s.T).id;
      let shots = seat.game.stats.shots;
      let wasHidden = false;
      let clearedAt = null;
      let sawAfter = false;
      for (let w = 0; w < 26 * 60; w++) {
        // 연기가 다 핀 뒤 돌아선다 (한 틱 6도씩)
        if (w >= 180) stay.lookYaw = face + Math.PI - Math.min(Math.PI, rad(6) * (w - 179));
        tick(s, [s.O]);
        const T = J.truth(s.room, seat, s.seat(s.T));
        const seen = s.O.bot.pc.seen.some((x) => x.id === tid);
        const fired = seat.game.stats.shots - shots;
        shots = seat.game.stats.shots;
        if (T.view && !T.clear) {
          hiddenTicks++;
          wasHidden = true;
          if (seen) badSeen++;
          if (fired) badShots += fired;
        } else if (wasHidden && clearedAt === null && T.view && T.clear) clearedAt = s.room.tick;
        if (clearedAt !== null && !sawAfter && seen && s.room.tick - clearedAt <= 180) sawAfter = true;
        if (clearedAt !== null && s.room.tick - clearedAt > 180) break;
        if (s.seat(s.T)?.game.health.dead) break;
      }
      if (clearedAt !== null) (afterN++, sawAfter && after++);
      else note("sc_smoke_after", { o, t, why: wasHidden ? "걷히지 않음" : "가린 틱 없음" });
    }
    scenes.smoke = { n, badSeen, badShots, hiddenTicks, after, afterN };
    check("sc_smoke", n ? badSeen + badShots : NaN, "", `${n}번, 가린 틱 ${hiddenTicks}, 본 일 ${badSeen}, 쏜 발 ${badShots}`);
    check("sc_smoke_after", afterN ? (after / afterN) * 100 : NaN, "%", `걷힌 판 ${afterN} 가운데 ${after}`);
    log(`연기: ${n}번, 가린 틱 ${hiddenTicks} 에 본 일 ${badSeen}, 쏜 발 ${badShots}, 걷힌 뒤 본 판 ${after} / ${afterN}`);
  }

  // ============================================================ 5. 숨어서 장전
  if (run("reload")) {
    const N = want("sc_reload");
    const rng = mulberry32(506);
    let n = 0;
    let openReload = 0;
    let ok = 0;
    let lowN = 0;
    for (let tries = 0; n < N && tries < N * 80; tries++) {
      const o = standSpot(rng);
      const face = rng() * Math.PI * 2 - Math.PI;
      const d = 12 + rng() * 8;
      const vis = ahead(o, face + rad((rng() * 2 - 1) * 25), d);
      // 숨을 자리: 보이는 자리에서 옆으로 1 ~ 2.5m, 봇 눈에서 몸 세 점이 모두 가린 곳
      let hid = null;
      for (const a of [90, -90, 60, -60, 120, -120]) {
        for (const r of [1.2, 1.8, 2.5]) {
          const h = ahead(vis, bearing(o, vis) + rad(a), r);
          if (open(h) && walkLine(h, vis) && hidesAll(o, h)) {
            hid = h;
            break;
          }
        }
        if (hid) break;
      }
      if (!hid || !open(vis) || !seesAll(o, vis)) continue;
      n++;
      const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], deg(face)) }, { name: "T", team: "tiger", spawn: atSpawn(hid[0], hid[1], deg(bearing(hid, vis))) }]);
      s.waitFight();
      const seat = s.seat(s.O);
      // 탄 18발을 땅에 쏘아 12발로 (봇을 붙이기 전, 하네스의 손)
      s.O.ctrl.pitch = rad(-70);
      s.O.ctrl.fire = true;
      for (let w = 0; w < 300 && seat.game.stats.shots < 18; w++) s.step();
      s.O.ctrl.fire = false;
      s.run(10);
      attachMind(mods, botMap, s.O, { seed: 5000 + n, stay: { at: o, lookYaw: face } });
      const tid = s.seat(s.T).id;
      // T 가 보이는 자리로 나온다
      s.T.ctrl.yaw = bearing(hid, vis);
      s.T.ctrl.forward = true;
      let phase = "out";
      let shots0 = null;
      let hiddenAt = null;
      let reloadAt = null;
      let hiddenAmmo = null;
      for (let w = 0; w < 600 && reloadAt === null; w++) {
        const p = posOf(s, s.T);
        if (phase === "out" && dist(p, vis) < 0.25) s.T.ctrl.forward = false;
        tick(s, [s.O]);
        const wpn = seat.game.weapon;
        if (shots0 === null && s.O.bot.pc.seen.some((x) => x.id === tid)) shots0 = seat.game.stats.shots;
        if (phase === "out" && shots0 !== null && seat.game.stats.shots > shots0) {
          phase = "back";
          s.T.ctrl.yaw = bearing(posOf(s, s.T), hid);
          s.T.ctrl.forward = true;
        }
        if (phase === "back" && dist(posOf(s, s.T), hid) < 0.25) s.T.ctrl.forward = false;
        const T = J.truth(s.room, seat, s.seat(s.T));
        const dead = s.seat(s.T).game.health.dead;
        if (phase === "back" && hiddenAt === null && (dead || !(T.view && T.clear))) (hiddenAt = s.room.tick), (hiddenAmmo = wpn.reloadEndTick !== null ? 0 : wpn.ammo);
        if (wpn.reloadEndTick !== null && reloadAt === null) {
          reloadAt = s.room.tick;
          if (!dead && T.view && T.clear && wpn.ammo > 0) (openReload++, note("sc_reload_open", { o, vis, hid, ammo: wpn.ammo }));
        }
      }
      // 정한 셈: 탄이 3분의 1 아래인 판만 (숨은 틱의 탄. 처음 판은 이 거름이 빠져 있었다, 2026-11-12 하네스 버그)
      const ammoAtHide = hiddenAmmo;
      if (hiddenAt !== null && ammoAtHide !== null && ammoAtHide < magOf(seat) / 3) {
        lowN++;
        if (reloadAt !== null && reloadAt - hiddenAt <= 180 && reloadAt >= hiddenAt) ok++;
        else note("sc_reload", { o, vis, hid, hiddenAt, reloadAt, ammo: ammoAtHide });
      }
    }
    scenes.reload = { n, openReload, ok, lowN };
    check("sc_reload_open", n ? openReload : NaN, "", `${n}번`);
    check("sc_reload", lowN ? (ok / lowN) * 100 : NaN, "%", `숨은 판 ${lowN} 가운데 ${ok}`);
    log(`장전: ${n}번, 보이는데 장전 ${openReload}, 숨은 뒤 3초 안 ${ok} / ${lowN}`);
  }

  // ============================================================ 6. 떨어진 폭탄 줍기
  if (run("pickup")) {
    const N = want("sc_pickup");
    const rng = mulberry32(507);
    let n = 0;
    let ok = 0;
    const defAt = plan.spawns.find((x) => x.team === "defend").at;
    for (let tries = 0; n < N && tries < N * 40; tries++) {
      const drop = standSpot(rng);
      // 봇 자리: 길로 5 ~ 40m
      let b = null;
      for (let k = 0; k < 200 && !b; k++) {
        const c = standSpot(rng);
        const L = routeLen(c, drop);
        if (L >= 5 && L <= 40) b = c;
      }
      if (!b) continue;
      n++;
      const s = session([{ name: "A", team: "wolf", spawn: atSpawn(drop[0], drop[1], 0) }, { name: "B", team: "wolf", spawn: atSpawn(b[0], b[1], 0) }, { name: "D", team: "tiger", spawn: atSpawn(defAt[0], defAt[1], 180) }]);
      attachMind(mods, botMap, s.B, { seed: 6000 + n });
      s.waitFight();
      s.A.once = { cycleGrenade: true }; // G: 폭탄을 떨어뜨린다 (수류탄을 들지 않았으면, 4-3)
      s.step();
      let dropAt = null;
      for (let w = 0; w < 30 && dropAt === null; w++) (s.step(), s.room.match.bomb.dropped && (dropAt = s.room.tick));
      s.leave(s.A);
      const bid = s.seat(s.B).id;
      let got = null;
      for (let w = 0; w < 1800 && got === null && dropAt !== null; w++) {
        tick(s, [s.B]);
        if (s.room.match.bomb.carrier === bid) got = s.room.tick;
        if (s.room.match.result) break;
      }
      if (got !== null) ok++;
      else note("sc_pickup", { drop, b, route: +routeLen(b, drop).toFixed(1), dropped: dropAt !== null, at: s.room.match.bomb.dropped?.at, end: posOf(s, s.B).map((v) => +v.toFixed(2)), result: s.room.match.result?.reason ?? null });
    }
    scenes.pickup = { n, ok };
    check("sc_pickup", n ? (ok / n) * 100 : NaN, "%", `${ok} / ${n}`);
    log(`줍기: ${ok} / ${n}`);
  }

  // ============================================================ 7. 설치
  if (run("plant")) {
    const N = want("sc_plant");
    const rng = mulberry32(508);
    let n = 0;
    let ok = 0;
    const centers = plan.sites.map((x) => [(x.rect[0] + x.rect[2]) / 2, (x.rect[1] + x.rect[3]) / 2]);
    // 상대는 두 지점과 멀리 (지점으로 가는 길에서 마주치지 않게)
    const far = (() => {
      let best = null;
      const r = mulberry32(99);
      for (let k = 0; k < 3000; k++) {
        const c = standSpot(r);
        const d = Math.min(...centers.map((x) => dist(c, x)));
        if (!best || d > best.d) best = { c, d };
      }
      return best.c;
    })();
    for (let tries = 0; n < N && tries < N * 60; tries++) {
      const c = standSpot(rng);
      const L = Math.min(...centers.map((x) => routeLen(c, x)));
      if (L < 15 || L > 35 || dist(c, far) < 25) continue;
      n++;
      const s = session([{ name: "B", team: "wolf", spawn: atSpawn(c[0], c[1], 0) }, { name: "D", team: "tiger", spawn: atSpawn(far[0], far[1], 0) }]);
      attachMind(mods, botMap, s.B, { seed: 7000 + n });
      s.waitFight();
      let planted = false;
      for (let w = 0; w < 2400 && !planted; w++) {
        tick(s, [s.B]);
        if (s.room.match.plantTick !== null) planted = true;
        if (s.room.match.result) break;
      }
      if (planted) ok++;
      else note("sc_plant", { c, end: posOf(s, s.B).map((v) => +v.toFixed(2)), task: s.B.bot.mind.task, result: s.room.match.result?.reason ?? null });
    }
    scenes.plant = { n, ok };
    check("sc_plant", n ? (ok / n) * 100 : NaN, "%", `${ok} / ${n}`);
    log(`설치: ${ok} / ${n}`);
  }

  // ============================================================ 8, 9. 해체, 해체 중 맞으면 다시
  // 공격 사람 A 가 지점의 설치 자리에서 설치하고 나간다. 수비 봇 B 는 폭탄에서 길로 10 ~ 40m. hit 이면 폭탄 8 ~ 15m 의 상대 T 가 봇이 해체를
  // 시작하고 1초 뒤 봇을 한 발로 맞히고 나간다
  function defuseTrial(k, rng, hit) {
    const site = pick(rng, botMap.plants);
    const pa = site.at;
    let b = null;
    for (let i = 0; i < 300 && !b; i++) {
      const c = standSpot(rng);
      const L = routeLen(c, pa);
      if (L >= 10 && L <= 40) b = c;
    }
    let t = null;
    if (hit)
      for (let i = 0; i < 600 && !t; i++) {
        const c = standSpot(rng);
        const d = dist(c, pa);
        if (d >= 8 && d <= 15 && [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => !blocked([c[0], c[1], 1.7], [pa[0] + dx, pa[1] + dy, 0.9]))) t = c;
      }
    if (!b || (hit && !t)) return null;
    const people = [{ name: "A", team: "wolf", spawn: atSpawn(pa[0], pa[1], 0) }, { name: "B", team: "tiger", spawn: atSpawn(b[0], b[1], 0) }];
    if (hit) people.push({ name: "T", team: "wolf", spawn: atSpawn(t[0], t[1], 0) });
    const s = session(people);
    attachMind(mods, botMap, s.B, { seed: 8000 + k + (hit ? 500 : 0) });
    s.waitFight();
    s.A.ctrl.use = true;
    for (let w = 0; w < 400 && s.room.match.plantTick === null; w++) tick(s, [s.B]);
    s.A.ctrl.use = false;
    if (s.room.match.plantTick === null) return null;
    s.leave(s.A);
    if (hit) (s.T.ctrl.crouch = true), (s.T.ctrl.yaw = bearing(t, pa));
    const bid = s.seat(s.B).id;
    let started = null;
    let shotSeq = null;
    let cut = null;
    let restarted = null;
    let shots = 0;
    for (let w = 0; w < 40 * 60 && !s.room.match.result; w++) {
      const m = s.room.match;
      if (hit && started !== null && cut === null && s.room.tick - started >= 60 && shotSeq === null && !s.T.gone) {
        s.T.ctrl.crouch = false;
        aimAtSeat(s, s.T, s.B, 0.8);
      }
      if (hit && started !== null && cut === null && s.room.tick - started >= 70 && !s.T.gone && shots < 4 && (shotSeq === null || s.T.judged.some((j) => j[0] === shotSeq))) {
        if (shotSeq !== null && s.T.judged.find((j) => j[0] === shotSeq)?.[1] === bid) {
          // 맞혔다: 나간다
        } else {
          aimAtSeat(s, s.T, s.B, 0.8);
          shotSeq = fireOnce(s, s.T);
          shots++;
        }
      }
      tick(s, [s.B]);
      const d = s.room.match.bomb.defusing;
      if (started === null && d?.id === bid) started = s.room.tick;
      // 끊김: 쏜 발이 봇을 맞혔고 (서버 판정), 라운드가 갈리지 않았는데 해체 진행이 사라진 때 (처음 판은 맞힘을 보지 않아 빗나간 판의
      // 해체를 끝낸 틱을 끊김으로 셌다, 2026-11-12 하네스 버그)
      const hitNow = shotSeq !== null && s.T.judged.some((j) => j[0] === shotSeq && j[1] === bid);
      if (hit && started !== null && cut === null && hitNow && !d && !s.room.match.result && !s.seat(s.B).game.health.dead) {
        cut = s.room.tick;
        if (!s.T.gone) s.leave(s.T);
      }
      if (cut !== null && restarted === null && d?.id === bid) restarted = s.room.tick;

    }
    return { started, cut, restarted, reason: s.room.match.result?.reason ?? null, b, pa, t, alive: !s.seat(s.B).game.health.dead };
  }
  if (run("defuse")) {
    const N = want("sc_defuse");
    const rng = mulberry32(509);
    let n = 0;
    let ok = 0;
    for (let tries = 0; n < N && tries < N * 5; tries++) {
      const r = defuseTrial(tries, rng, false);
      if (!r) continue;
      n++;
      if (r.reason === "defused") ok++;
      else note("sc_defuse", r);
    }
    scenes.defuse = { n, ok };
    check("sc_defuse", n ? (ok / n) * 100 : NaN, "%", `${ok} / ${n}`);
    log(`해체: ${ok} / ${n}`);
  }
  if (run("redefuse")) {
    const N = want("sc_redefuse");
    const rng = mulberry32(510);
    let n = 0;
    let again = 0;
    let done = 0;
    let tried = 0;
    for (let tries = 0; n < N && tries < N * 40; tries++) {
      const r = defuseTrial(tries, rng, true);
      if (!r) continue;
      tried++;
      if (r.cut === null) continue; // 끊긴 판만
      n++;
      if (r.restarted !== null && r.restarted - r.cut <= 180) again++;
      else note("sc_redefuse", r);
      if (r.reason === "defused") done++;
      else note("sc_redefuse_done", r);
    }
    scenes.redefuse = { n, again, done, tried };
    check("sc_redefuse", n ? (again / n) * 100 : NaN, "%", `끊긴 판 ${n} 가운데 ${again} (세운 판 ${tried})`);
    check("sc_redefuse_done", n ? (done / n) * 100 : NaN, "%", `${done} / ${n}`);
    log(`해체 중 맞음: 끊긴 판 ${n}, 다시 ${again}, 끝냄 ${done}`);
  }

  // ============================================================ 10. 수류탄 피하기
  if (run("nade")) {
    const N = want("sc_nade");
    const rng = mulberry32(511);
    const frag = WEAPONS.weaponDef("frag");
    // 던지는 사람의 손을 미리 셈한다: 그 자리에서 그 시선으로 세열을 던지면 어디서 터지는가 (서버와 같은 sim 을 따로 돌린다)
    function burstOf(t, yaw, pitch) {
      const g = G.createGame(plan, 1, atSpawn(t[0], t[1], deg(yaw)), boxes);
      const inp = (o) => ({ ...NEUTRAL, yaw, pitch, ...o });
      G.stepGame(g, inp({ slot: 4 }));
      for (let k = 0; k < 6 && g.weapon.id !== "frag"; k++) for (let w = 0; w < 6; w++) G.stepGame(g, inp(w ? {} : { cycleGrenade: true }));
      for (let w = 0; w < 80 && g.tick < g.weapon.drawEndTick; w++) G.stepGame(g, inp({}));
      const before = g.grenades.length;
      for (let w = 0; w < 40 && g.grenades.length === before; w++) G.stepGame(g, inp({ fire: true }));
      const gr = g.grenades.at(-1);
      if (!gr) return null;
      let last = null;
      for (let w = 0; w < 200; w++) {
        if (!g.grenades.includes(gr)) break;
        last = [gr.x, gr.y, gr.z];
        G.stepGame(g, inp({}));
      }
      return last;
    }
    let n = 0;
    let less = 0;
    let gotSum = 0;
    let stillSum = 0;
    for (let tries = 0; n < N && tries < N * 40; tries++) {
      const o = standSpot(rng);
      const face = rng() * Math.PI * 2 - Math.PI;
      const d = 10 + rng() * 4;
      const t = ahead(o, face + rad((rng() * 2 - 1) * 20), d);
      if (!open(t) || !seesAll(o, t) || !walkLine(o, t)) continue;
      const aimAt = ahead(o, bearing(o, t), 1 + rng() * 2);
      const yaw = bearing(t, aimAt);
      let best = null;
      for (let p = -0.3; p <= 0.6; p += 0.04) {
        const at = burstOf(t, yaw, p);
        if (at && (!best || dist(at, aimAt) < dist(best.at, aimAt))) best = { p, at };
      }
      if (!best || dist(best.at, aimAt) > 1.5) continue;
      n++;
      // 둘째 상대 F 는 멀리 서 있다 (봇이 던진 T 를 쓰러뜨려도 라운드가 갈리지 않게. 처음 판은 상대가 T 하나라 T 가 쓰러지면 라운드가 끝나
      // 봇이 피하기를 멈췄다, 2026-11-12)
      const farF = plan.spawns.find((x) => x.team === "attack").at;
      const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], deg(face)) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], deg(yaw)) }, { name: "F", team: "tiger", spawn: atSpawn(farF[0], farF[1], 0) }]);
      attachMind(mods, botMap, s.O, { seed: 9000 + n, stay: { at: o, lookYaw: bearing(o, t) } });
      s.run(5);
      const picked = pickNade(s, s.T, "frag");
      s.waitFight();
      const tseat = s.seat(s.T);
      s.T.ctrl.yaw = yaw;
      s.T.ctrl.pitch = best.p;
      for (let w = 0; w < 80 && tseat.game.tick < tseat.game.weapon.drawEndTick; w++) tick(s, [s.O]);
      const before = tseat.game.grenades.length;
      s.T.ctrl.fire = true;
      for (let w = 0; w < 40 && tseat.game.grenades.length === before; w++) tick(s, [s.O]);
      s.T.ctrl.fire = false;
      const gr = tseat.game.grenades.at(-1);
      if (!picked || !gr) {
        n--;
        continue;
      }
      let at = null;
      let body = null;
      for (let w = 0; w < 200; w++) {
        if (tseat.game.grenades.includes(gr)) at = [gr.x, gr.y, gr.z];
        else break;
        body = G.bodyPoints(s.seat(s.O).game.player);
        tick(s, [s.O]);
      }
      if (!at) continue;
      // 터진 틱: 봇의 지금 몸과 처음 자리(서 있는 몸)에 같은 수류탄이 주는 피해 (방어구 전, 서버의 blastOn)
      const nowHit = s.seat(s.O).game.health.dead ? GR.blastOn(boxes, body, at, frag.blast) : GR.blastOn(boxes, G.bodyPoints(s.seat(s.O).game.player), at, frag.blast);
      const stand = G.bodyPoints({ ...s.seat(s.O).game.player, x: o[0], y: o[1], z: 0, crouch: false, crouchAmount: 0 });
      const stillHit = GR.blastOn(boxes, stand, at, frag.blast);
      const got = nowHit?.raw ?? 0;
      const still = stillHit?.raw ?? 0;
      gotSum += got;
      stillSum += still;
      if (got < still) less++;
      else note("sc_nade", { o, t, burst: at.map((v) => +v.toFixed(2)), got: +got.toFixed(1), still: +still.toFixed(1), end: posOf(s, s.O).map((v) => +v.toFixed(2)) });
    }
    scenes.nade = { n, less, gotSum, stillSum };
    check("sc_nade", n ? (less / n) * 100 : NaN, "%", `${less} / ${n}`);
    check("sc_nade_sum", stillSum ? (gotSum / stillSum) * 100 : NaN, "%", `받은 ${gotSum.toFixed(0)} / 처음 자리 ${stillSum.toFixed(0)}`);
    log(`수류탄: 덜 받은 판 ${less} / ${n}, 피해 합 ${gotSum.toFixed(0)} / ${stillSum.toFixed(0)}`);
  }

  // ============================================================ 11. 다른 지점으로 돌기
  if (run("rotate")) {
    const N = want("sc_rotate");
    const rng = mulberry32(512);
    let n = 0;
    let ok = 0;
    let judged = 0;
    for (let tries = 0; n < N && tries < N * 5; tries++) {
      const [S1, S2] = rng() < 0.5 ? plan.sites : [...plan.sites].reverse();
      const cover = pick(rng, botMap.covers.filter((c) => c.site === S1.id));
      const pa = pick(rng, botMap.plants.filter((p) => p.site === S2.id)).at;
      n++;
      const s = session([{ name: "A", team: "wolf", spawn: atSpawn(pa[0], pa[1], 0) }, { name: "B", team: "tiger", spawn: atSpawn(cover.at[0], cover.at[1], 0) }]);
      attachMind(mods, botMap, s.B, { seed: 9500 + n, site: S1.id });
      s.waitFight();
      s.A.ctrl.use = true;
      for (let w = 0; w < 400 && s.room.match.plantTick === null; w++) tick(s, [s.B]);
      s.A.ctrl.use = false;
      if (s.room.match.plantTick === null) {
        n--;
        continue;
      }
      s.leave(s.A);
      const bomb = s.room.match.bomb.at.slice(0, 2);
      const d0 = routeLen(posOf(s, s.B), bomb);
      let saw = false;
      for (let w = 0; w < 300; w++) {
        tick(s, [s.B]);
        if (s.B.bot.pc.seen.some((x) => x.team !== "tiger")) saw = true;
      }
      if (saw || s.seat(s.B).game.health.dead) continue;
      judged++;
      const d1 = routeLen(posOf(s, s.B), bomb);
      if (d0 - d1 > 5) ok++;
      else note("sc_rotate", { cover: cover.at, pa, d0: +d0.toFixed(1), d1: +d1.toFixed(1), task: s.B.bot.mind.task });
    }
    scenes.rotate = { n, judged, ok };
    check("sc_rotate", judged ? (ok / judged) * 100 : NaN, "%", `상대를 보지 않은 판 ${judged} 가운데 ${ok} (${n}번)`);
    log(`돌기: ${ok} / ${judged}`);
  }
}

// ============================================================ 12. 빈자리 들고 나기 (서버의 봇 자리, 5-4 의 들고 나기 100번과 같은 셈)
if (run("fill")) {
  const EVENTS = want("sc_fill_swap");
  const fill = { over: 0, fight: 0, joins: 0, swapped: 0, leaves: 0, refilled: 0, waited: 0, refused: 0, botLog: 0 };
  if (BOTS) {
    const { R, P } = mods;
    const lobby = R.createLobby({ plan, map: "byeotgol", seed: 7700 });
    let rnd = 12345;
    const rand = () => ((rnd = (Math.imul(rnd ^ (rnd >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
    const people = [];
    const person = (name) => {
      const p = { name, got: [], seq: 0, gone: false };
      p.conn = R.connect(lobby, (m) => p.got.push(m));
      return p;
    };
    const hello = (p, extra) => R.receive(lobby, p.conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: p.name, ...extra }));
    const A = person("가람");
    hello(A, { create: true, mode: "bomb", bots: true });
    people.push(A);
    const room = lobby.rooms.get(A.got.find((m) => m.t === "welcome")?.room);
    room.botLog = [];
    const botsOf = (team) => [...room.seats.values()].filter((s) => s.bot && s.team === team).length;
    let lastPrep = null;
    let prepNow = false;
    const step = () => {
      for (const p of people) if (!p.gone && p.conn.seat) R.receive(lobby, p.conn, JSON.stringify({ t: "input", seq: p.seq++, input: {} }));
      R.stepLobby(lobby);
      if (room.seats.size > 10) fill.over++;
      const m = room.match;
      const key = m.phase === "prep" ? `${m.round}:${m.since}` : null;
      prepNow = key !== null && key !== lastPrep;
      if (key) lastPrep = key;
    };
    const untilPrep = () => {
      for (let i = 0; i < 60 * 300; i++) {
        step();
        if (prepNow) return true;
      }
      return false;
    };
    for (let k = 0; k < EVENTS; k++) {
      const gap = 60 + Math.floor(rand() * 2340);
      for (let i = 0; i < gap; i++) step();
      const here = people.filter((p) => !p.gone);
      const join = here.length <= 1 || (here.length < 6 && rand() < 0.5);
      if (join) {
        const p = person(`손${k}`);
        const wantTeam = rand() < 0.5 ? "wolf" : "tiger";
        const before = { wolf: botsOf("wolf"), tiger: botsOf("tiger") };
        hello(p, { room: room.name, team: wantTeam });
        people.push(p);
        const w = p.got.find((m) => m.t === "welcome" || m.t === "wait" || m.t === "error");
        if (w?.t === "error") (fill.refused++, (p.gone = true));
        else {
          fill.joins++;
          const team = w.team;
          if (w.t === "wait") (fill.waited++, untilPrep());
          if (p.conn.seat && botsOf(team) === before[team] - 1) fill.swapped++;
          else if (before[team] === 0) fill.joins--;
        }
      } else {
        const cand = here.filter((p) => p !== A && p.conn.seat);
        if (!cand.length) continue;
        const p = cand[Math.floor(rand() * cand.length)];
        const team = p.conn.seat.team;
        const before = botsOf(team);
        const bye = k % 2 === 0;
        if (bye) R.receive(lobby, p.conn, JSON.stringify({ t: "bye" }));
        else R.disconnect(lobby, p.conn);
        p.gone = true;
        if (!bye) for (let i = 0; i < 60 * 31; i++) step();
        untilPrep();
        fill.leaves++;
        if (botsOf(team) === before + 1) fill.refilled++;
      }
    }
    fill.fight = room.botLog.filter((x) => x.phase === "fight").length;
    fill.botLog = room.botLog.length;
  }
  scenes.fill = fill;
  check("sc_fill_bad", BOTS ? fill.over + fill.fight : NaN, "", `10 넘은 틱 ${fill.over}, 싸움 중 봇 들고 남 ${fill.fight} (봇 들고 남 ${fill.botLog})`);
  check("sc_fill_swap", fill.joins ? (fill.swapped / fill.joins) * 100 : NaN, "%", `${fill.swapped} / ${fill.joins} (기다린 ${fill.waited}), 나간 뒤 봇이 들어옴 ${fill.refilled} / ${fill.leaves}`);
  log(`빈자리: 들어옴 ${fill.joins} 가운데 하나 줆 ${fill.swapped}, 10 넘음 ${fill.over}, 싸움 중 ${fill.fight}`);
}

// ============================================================ 13. 20초 나뉨 (서버의 봇 자리, 2026-11-14 더함. docs/봇.md 3.8 의 sc_split)
// 수비 봇 다섯과 공격 다섯 (서 있는 봇, 공격 시작). 홀수 판은 수비가 수비 시작에서, 짝수 판은 다섯 모두 한 지점 가운데에서 길로 20m 안에서.
// 싸움 20초에 갈리지 않고 설치되지 않았고 그 전에 수비가 아무도 쓰러지지 않은 판만 잰다. 셈은 5-4 (botteamwork.mjs) 와 같다
if (run("split")) {
  const N = want("sc_split");
  const sp = { n: 0, judged: 0, ok: 0, byKind: { spawn: [0, 0], site: [0, 0] }, skipped: {} };
  if (BOTS && HAS_BOT) {
    const { R, ROOM } = mods;
    const rng = mulberry32(513);
    const centerOf = (x) => [(x.rect[0] + x.rect[2]) / 2, (x.rect[1] + x.rect[3]) / 2];
    const nearerSite = (p) => {
      const d = plan.sites.map((x) => routeLen(p, centerOf(x)));
      return d[0] <= d[1] ? plan.sites[0].id : plan.sites[1].id;
    };
    const atk = plan.spawns.filter((x) => x.team === "attack");
    for (let k = 1; k <= N; k++) {
      const kind = k % 2 ? "spawn" : "site";
      let starts = null;
      if (kind === "site") {
        const site = pick(rng, plan.sites);
        const c = centerOf(site);
        starts = [];
        for (let t = 0; t < 4000 && starts.length < 5; t++) {
          const p = standSpot(rng);
          if (routeLen(p, c) <= 20 && starts.every((q) => dist(q, p) >= 1)) starts.push(p);
        }
        if (starts.length < 5) {
          sp.skipped.noSpot = (sp.skipped.noSpot ?? 0) + 1;
          continue;
        }
      }
      sp.n++;
      const seed = 8800 + k;
      const lobby = R.createLobby({ plan, map: "byeotgol", seed });
      const room = ROOM.createRoom({ name: `split${k}`, plan, map: "byeotgol", seed, boxes: lobby.boxes, mode: "bomb" });
      lobby.rooms.set(room.name, room);
      const A = room.match.attack;
      const D = A === "wolf" ? "tiger" : "wolf";
      atk.forEach((x) => BOTS.addBot(room, { id: lobby.nextId++, team: A, spec: { spawn: `at:${x.at[0]},${x.at[1]},${x.yaw}`, stay: true } }));
      for (let i = 0; i < 5; i++) BOTS.addBot(room, { id: lobby.nextId++, team: D, spec: starts ? { spawn: `at:${starts[i][0].toFixed(2)},${starts[i][1].toFixed(2)},${Math.round(rng() * 360)}` } : null });
      const defs = () => [...room.seats.values()].filter((s) => s.team === D);
      let fightAt = null;
      let down = false;
      let res = null;
      for (let t = 0; t < 60 * 120; t++) {
        R.stepLobby(lobby);
        const m = room.match;
        if (m.phase !== "fight") continue;
        if (fightAt === null) fightAt = room.tick;
        if (defs().some((s) => s.game.health.dead)) down = true;
        if (m.result) {
          res = "갈림";
          break;
        }
        if (m.plantTick !== null) {
          res = "설치";
          break;
        }
        if (room.tick - fightAt === 1200) {
          res = down ? "쓰러짐" : "잼";
          break;
        }
      }
      if (res !== "잼") {
        sp.skipped[res ?? "싸움 없음"] = (sp.skipped[res ?? "싸움 없음"] ?? 0) + 1;
        continue;
      }
      sp.judged++;
      sp.byKind[kind][1]++;
      const at = defs().map((s) => nearerSite([s.game.player.x, s.game.player.y]));
      const per = Object.fromEntries(plan.sites.map((x) => [x.id, at.filter((y) => y === x.id).length]));
      if (plan.sites.every((x) => per[x.id] >= 1)) (sp.ok++, sp.byKind[kind][0]++);
      else note("sc_split", { k, kind, per, starts, at: defs().map((s) => [+s.game.player.x.toFixed(1), +s.game.player.y.toFixed(1), s.bot.brain.task ?? null]) });
    }
  }
  scenes.split = sp;
  const why = Object.entries(sp.skipped).map(([a, b]) => `${a} ${b}`).join(", ");
  check("sc_split", sp.judged ? (sp.ok / sp.judged) * 100 : NaN, "%", `${sp.ok} / ${sp.judged} (수비 시작 ${sp.byKind.spawn[0]} / ${sp.byKind.spawn[1]}, 한 지점 곁 ${sp.byKind.site[0]} / ${sp.byKind.site[1]})`);
  check("sc_split_n", BOTS && HAS_BOT ? sp.judged : NaN, "", `세운 판 ${sp.n}${why ? `, 빠진 판: ${why}` : ""}`);
  log(`20초 나뉨: ${sp.ok} / ${sp.judged} (세운 판 ${sp.n}, 빠짐 ${why || "0"})`);
}

// ============================================================ 엄폐 장면 (기획서 5-7, docs/봇.md 3.9)
// 5-6 까지의 판단은 stay 의 앉기를 모른다. 그 판을 잴 때는 하네스가 장면 봇의 앉기 키를 대신 누른다 (그 판의 봇은 엄폐 자리에 앉으면
// 싸우는 동안에도 앉은 채였다). 지금 판의 판단이 stay.crouch 를 읽으면 봇이 스스로 앉고 일어선다
const CROUCH_OWN = HAS_BOT && readFileSync(join(SRC, "shared", "bot", "mind.js"), "utf8").includes("stay.crouch");
const heightOf = (s, me) => mods.PL.bodyHeight(s.seat(me).game.player);
// 엄폐물: 1.2m 상자 (위에 쌓은 것이 없는 것), 뚫린 창 (창턱 1.1m), 낮은 담 (0.7m 자루 더미, 0.8m 상자. 사람은 앉는다)
function coverList() {
  const lone = (c) => !(c.z > 0) && !plan.crates.some((d) => d !== c && `${d.at}` === `${c.at}`);
  const out = [];
  for (const c of plan.crates) if (c.size === 1.2 && lone(c)) out.push({ kind: "crate", at: c.at, half: 0.6, crouch: false });
  for (const w of plan.windows ?? []) out.push({ kind: "window", at: w.at, half: 0.05, crouch: false });
  for (const p of plan.props.filter((x) => x.kind === "sacks")) out.push({ kind: "low", at: p.at, half: 0.3, crouch: true });
  for (const c of plan.crates) if (c.size === 0.8 && lone(c)) out.push({ kind: "low", at: c.at, half: 0.4, crouch: true });
  return out;
}
const COVER_NAME = { crate: "상자", window: "창턱", low: "낮은 담" };
const shotsBy = (id, from) => globalThis.__sceneShots.filter((x) => x.id === id && x.rt >= from && x.ev?.type === "shot");

if (HAS_BOT && run("peek")) {
  const N = want("sc_peek_shoot");
  const per = Math.ceil(N / 3);
  const rng = mulberry32(601);
  const covers = coverList();
  const pk = { n: 0, seen: 0, shoot: 0, hit3: 0, hit7: 0, shots: 0, wall: 0, byKind: {}, firstShot: [], firstHit: [], crouchOwn: CROUCH_OWN };
  for (const kind of ["crate", "window", "low"]) {
    const cs = covers.filter((c) => c.kind === kind);
    const bk = (pk.byKind[kind] = { n: 0, seen: 0, shoot: 0, hit3: 0, hit7: 0, shots: 0, wall: 0, stand: 0, crouch: 0 });
    for (let tries = 0; bk.n < per && tries < per * 800; tries++) {
      const c = pick(rng, cs);
      const th = rng() * Math.PI * 2;
      const back = c.half + 0.3 + rng() * (c.crouch ? 0.5 : 0.7);
      const hum = [c.at[0] + Math.cos(th) * back, c.at[1] + Math.sin(th) * back];
      if (!open(hum)) continue;
      const d = 8 + rng() * 8;
      const ph = th + Math.PI + (rng() - 0.5) * 0.5;
      const bot = [hum[0] + Math.cos(ph) * d, hum[1] + Math.sin(ph) * d];
      if (!open(bot)) continue;
      const botCrouch = kind === "window" ? true : bk.n % 2 === 1;
      const eyeZ = botCrouch ? 1.05 : 1.7;
      const h = c.crouch ? 1.15 : 1.8;
      const vis = [0.5, 1.1, 1.6].map((k) => !blocked([bot[0], bot[1], eyeZ], [hum[0], hum[1], (k * h) / 1.8]));
      if (vis[0] || vis[1] || !vis[2]) continue;
      bk.n++;
      pk.n++;
      bk[botCrouch ? "crouch" : "stand"]++;
      const face = bearing(bot, hum) + rad((rng() * 2 - 1) * 20);
      const s = session([{ name: "O", team: "wolf", spawn: atSpawn(bot[0], bot[1], deg(face + Math.PI)) }, { name: "T", team: "tiger", spawn: atSpawn(hum[0], hum[1], deg(bearing(hum, bot))) }]);
      s.T.ctrl.crouch = c.crouch;
      // 봇은 처음에 반대쪽을 보고 있다가 싸움이 열리고 0.5초 뒤 사람 쪽으로 돌아선다 (연기 장면처럼, 처음 본 때가 싸움 안에 오게)
      const stay = { at: bot, lookYaw: face + Math.PI, crouch: botCrouch };
      attachMind(mods, botMap, s.O, { seed: 6000 + pk.n, stay });
      const force = botCrouch && !CROUCH_OWN;
      globalThis.__sceneShots = [];
      for (let w = 0; w < 2000 && s.room?.match?.phase !== "fight"; w++) (tick(s, [s.O]), force && (s.O.ctrl.crouch = true));
      const fightRt = s.room.tick;
      const oid = s.seat(s.O).id;
      const tid = s.seat(s.T).id;
      let seen = null;
      let hit = null;
      for (let w = 0; w < 60 * 10; w++) {
        if (w >= 30) stay.lookYaw = face + Math.PI - Math.min(Math.PI, rad(6) * (w - 29));
        tick(s, [s.O]);
        if (force) s.O.ctrl.crouch = true;
        if (seen === null && s.O.bot.pc.seen.some((x) => x.id === tid)) seen = Math.max(s.room.tick, fightRt);
        const firstHit = shotsBy(oid, fightRt).find((x) => x.hit?.id === tid);
        if (firstHit) hit = firstHit.rt;
        if (hit !== null || (seen !== null && s.room.tick - seen > 7 * 60 + 5) || s.seat(s.T).game.health.dead) break;
      }
      if (seen === null) {
        note("sc_peek_n", { kind, bot, hum, botCrouch });
        continue;
      }
      bk.seen++;
      pk.seen++;
      const mine = shotsBy(oid, fightRt);
      const first = mine[0]?.rt ?? null;
      if (first !== null && first - seen <= 60) (bk.shoot++, pk.shoot++);
      else note("sc_peek_shoot", { kind, bot, hum, botCrouch, seen, first });
      if (first !== null) pk.firstShot.push((first - seen) / 60);
      if (hit !== null) pk.firstHit.push((hit - seen) / 60);
      if (hit !== null && hit - seen <= 180) (bk.hit3++, pk.hit3++);
      if (hit !== null && hit - seen <= 420) (bk.hit7++, pk.hit7++);
      else note("sc_peek_hit7", { kind, bot, hum, botCrouch, shots: mine.length });
      // 막힌 발: 처음 맞히기 전까지 봇의 발 가운데 사람을 맞히지 않았고, 쏜 사람 판의 벽까지가 사람까지보다 짧고, 그 벽이 사람에게서 1.5m 안
      for (const x of mine) {
        if (hit !== null && x.rt >= hit) break;
        bk.shots++;
        pk.shots++;
        if (x.hit?.id === tid || !x.ev.hit) continue;
        const o = x.ev.origin;
        const p = [o[0] + x.ev.dir[0] * x.ev.hit.dist, o[1] + x.ev.dir[1] * x.ev.hit.dist];
        if (x.ev.hit.dist < Math.hypot(hum[0] - o[0], hum[1] - o[1]) && dist(p, hum) < 1.5) (bk.wall++, pk.wall++);
      }
    }
  }
  globalThis.__sceneShots = null;
  const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN);
  pk.medShot = med(pk.firstShot);
  pk.medHit = med(pk.firstHit);
  scenes.peek = pk;
  const per3 = (k) => Object.entries(pk.byKind).map(([n, b]) => `${COVER_NAME[n]} ${b[k]} / ${b.seen}`).join(", ");
  check("sc_peek_shoot", pk.seen ? (pk.shoot / pk.seen) * 100 : NaN, "%", `${pk.shoot} / ${pk.seen} (${per3("shoot")}), 첫 발까지 가운데 ${pk.medShot?.toFixed(3)}초${CROUCH_OWN ? "" : ", 앉기는 하네스가 누름"}`);
  check("sc_peek_hit", pk.seen ? (pk.hit3 / pk.seen) * 100 : NaN, "%", `${pk.hit3} / ${pk.seen} (${per3("hit3")}), 맞힌 판의 첫 맞힘까지 가운데 ${pk.medHit?.toFixed(3)}초`);
  check("sc_peek_hit7", pk.seen ? (pk.hit7 / pk.seen) * 100 : NaN, "%", `${pk.hit7} / ${pk.seen} (${per3("hit7")})`);
  check("sc_peek_wall", pk.shots ? (pk.wall / pk.shots) * 100 : NaN, "%", `${pk.wall} / ${pk.shots}발 (${Object.entries(pk.byKind).map(([n, b]) => `${COVER_NAME[n]} ${b.wall} / ${b.shots}`).join(", ")})`);
  check("sc_peek_n", pk.seen, "", `세운 판 ${pk.n} (${Object.entries(pk.byKind).map(([n, b]) => `${COVER_NAME[n]} 선 봇 ${b.stand} 앉은 봇 ${b.crouch}`).join(", ")})`);
  log(`머리만 내놓기: 본 판 ${pk.seen} / ${pk.n}, 1초 안 쏨 ${pk.shoot}, 3초 안 맞힘 ${pk.hit3}, 7초 안 ${pk.hit7}, 막힌 발 ${pk.wall} / ${pk.shots}`);
}

if (HAS_BOT && run("stand")) {
  const N = want("sc_stand");
  const rng = mulberry32(602);
  const crates = coverList().filter((c) => c.kind === "crate");
  const sd = { n: 0, heard: 0, ok: 0, sawCrouched: 0, crouchOwn: CROUCH_OWN };
  for (let tries = 0; sd.n < N && tries < N * 1500; tries++) {
    const c = pick(rng, crates);
    const th = rng() * Math.PI * 2;
    const bot = [c.at[0] + Math.cos(th) * (0.6 + 0.4 + rng() * 0.6), c.at[1] + Math.sin(th) * (0.6 + 0.4 + rng() * 0.6)];
    if (!open(bot)) continue;
    const d = 8 + rng() * 8;
    const ph = th + Math.PI + (rng() - 0.5) * 0.6;
    const hum = [bot[0] + Math.cos(ph) * d, bot[1] + Math.sin(ph) * d];
    if (!open(hum)) continue;
    const pts = [0.5, 1.1, 1.6].map((k) => [hum[0], hum[1], k]);
    if (pts.some((p) => !blocked([bot[0], bot[1], 1.05], p)) || pts.every((p) => blocked([bot[0], bot[1], 1.7], p))) continue;
    sd.n++;
    const face = bearing(bot, hum) + rad((rng() * 2 - 1) * 20);
    // 봇은 반대쪽을 보며 앉고 (그 사람을 모른 채), 다 앉은 뒤(싸움이 열리고 0.5초) 상자 너머로 돌아선다. 앉은 눈에서는 그 사람이 가린다
    const stay = { at: bot, lookYaw: face + Math.PI, crouch: true };
    const s = session([{ name: "O", team: "wolf", spawn: atSpawn(bot[0], bot[1], deg(face + Math.PI)) }, { name: "T", team: "tiger", spawn: atSpawn(hum[0], hum[1], deg(bearing(hum, bot))) }]);
    attachMind(mods, botMap, s.O, { seed: 6500 + sd.n, stay });
    const force = !CROUCH_OWN;
    for (let w = 0; w < 2000 && s.room?.match?.phase !== "fight"; w++) (tick(s, [s.O]), force && (s.O.ctrl.crouch = true));
    for (let w = 0; w < 30; w++) (tick(s, [s.O]), force && (s.O.ctrl.crouch = true));
    stay.lookYaw = face;
    for (let w = 0; w < 40; w++) (tick(s, [s.O]), force && (s.O.ctrl.crouch = true));
    const tid = s.seat(s.T).id;
    if (s.O.bot.pc.seen.some((x) => x.id === tid) || s.O.bot.pc.memory.seen.some((x) => x.id === tid)) sd.sawCrouched++;
    s.T.ctrl.yaw = bearing(hum, bot);
    s.T.ctrl.pitch = 1.0;
    let heard = null;
    let ok = false;
    for (let w = 0; w < 60 * 4 && !ok; w++) {
      if (w < 30 && w % 10 === 0) s.T.once = { fire: true };
      tick(s, [s.O]);
      if (force) s.O.ctrl.crouch = true;
      const pc = s.O.bot.pc;
      if (heard === null && pc.heard.some((h) => h.kind === "shot")) heard = pc.tick;
      if (heard !== null && pc.tick - heard <= 120 && heightOf(s, s.O) > 1.7 && pc.seen.some((x) => x.id === tid)) ok = true;
      if (heard !== null && pc.tick - heard > 120) break;
    }
    if (heard === null) {
      note("sc_stand", { bot, hum, why: "총소리를 듣지 못함" });
      continue;
    }
    sd.heard++;
    if (ok) sd.ok++;
    else note("sc_stand", { bot, hum, h: +heightOf(s, s.O).toFixed(2), task: s.O.bot.mind.task });
  }
  scenes.stand = sd;
  check("sc_stand", sd.heard ? (sd.ok / sd.heard) * 100 : NaN, "%", `들은 판 ${sd.heard} 가운데 ${sd.ok} (세운 판 ${sd.n}, 앉은 채 사람을 본 판 ${sd.sawCrouched})${CROUCH_OWN ? "" : ", 앉기는 하네스가 누름"}`);
  log(`앉은 봇이 일어선다: ${sd.ok} / ${sd.heard} (세운 판 ${sd.n})`);
}

if (HAS_BOT && run("approach")) {
  const ap = { run: { n: 0, heard: 0, ok: 0, side: [0, 0], back: [0, 0] }, walk: { n: 0, hit: 0, ok: 0, cheat: 0, side: [0, 0], back: [0, 0] } };
  for (const gait of ["run", "walk"]) {
    const N = want(gait === "run" ? "sc_approach_run" : "sc_approach_walk");
    const rng = mulberry32(gait === "run" ? 603 : 604);
    const A = ap[gait];
    for (let tries = 0; A.n < N && tries < N * 1500; tries++) {
      const where = A.n % 2 ? "back" : "side";
      const o = standSpot(rng);
      const face = rng() * Math.PI * 2 - Math.PI;
      const sgn = rng() < 0.5 ? 1 : -1;
      const a = where === "side" ? rad(70 + rng() * 40) : rad(140 + rng() * 40);
      const R = 14 + rng() * 6;
      const p = ahead(o, face + sgn * a, R);
      const q = ahead(o, face + sgn * a, 3);
      if (!open(p) || !open(q) || !walkLine(p, q) || !seesAll(o, p) || !seesAll(o, q) || !seesAll(o, ahead(o, face + sgn * a, (R + 3) / 2))) continue;
      A.n++;
      const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], deg(face)) }, { name: "T", team: "tiger", spawn: atSpawn(p[0], p[1], deg(bearing(p, o))) }]);
      attachMind(mods, botMap, s.O, { seed: (gait === "run" ? 7000 : 7500) + A.n, stay: { at: o, lookYaw: face } });
      globalThis.__sceneShots = [];
      s.waitFight();
      const fightRt = s.room.tick;
      const oid = s.seat(s.O).id;
      const tid = s.seat(s.T).id;
      s.T.ctrl.yaw = bearing(p, o);
      s.T.ctrl.forward = true;
      s.T.ctrl.walk = gait === "walk";
      let heard = null;
      let arrived = null;
      let hitRt = null;
      let knew = false; // 봇이 그 사람을 본 일이나 소리를 들은 일
      let cheat = false;
      let ok = false;
      for (let w = 0; w < 60 * 12 && !ok; w++) {
        if (arrived === null && dist(posOf(s, s.T), q) < 0.4) (arrived = s.room.tick), (s.T.ctrl.forward = false);
        // 걸어온 사람: 3m 앞에 서서 봇 몸통을 겨누어 맞힐 때까지 0.25초마다 한 발 (맞히면 멈추고 서 있는다)
        if (gait === "walk" && arrived !== null && hitRt === null) {
          aimAtSeat(s, s.T, s.O);
          if ((s.room.tick - arrived) % 15 === 10) s.T.once = { fire: true };
        }
        tick(s, [s.O]);
        const pc = s.O.bot.pc;
        // 알 길 (정답은 서버의 셈, 봇의 알아챈 것을 믿지 않는다): 그 사람이 봇의 지금 시선에서 가로 반 시야 안이고 몸 세 점 가운데 하나가
        // 탄 판정 선으로 보이거나, 봇이 소리를 들었거나 맞았다. 그 전에 봇이 처음 보던 쪽에서 10도 넘게 돌아서면 먼저 앎
        const oy = yawOf(s, s.O);
        const op = posOf(s, s.O);
        const tp = posOf(s, s.T);
        const inView = Math.abs(wrap(bearing(op, tp) - oy)) < rad(53.75) && !hidesAll(op, tp);
        if (inView || pc.heard.length || pc.hurt) knew = true;
        if (hitRt === null) {
          const h = shotsBy(tid, fightRt).find((x) => x.hit?.id === oid);
          if (h) hitRt = h.rt;
        }
        if (gait === "walk" && hitRt === null && !knew && Math.abs(wrap(oy - face)) > rad(10)) cheat = true;
        if (gait === "run") {
          if (heard === null && pc.heard.some((h) => h.kind === "step")) heard = pc.tick;
          if (heard !== null && shotsBy(oid, fightRt).some((x) => x.rt <= heard + 120)) ok = true;
          if (heard !== null && s.room.tick - heard > 120) break;
        } else {
          if (hitRt !== null && shotsBy(oid, hitRt).some((x) => x.rt <= hitRt + 90)) ok = true;
          if (hitRt !== null && s.room.tick - hitRt > 90) break;
          if (s.seat(s.O).game.health.dead) break;
        }
      }
      const slot = A[where];
      if (gait === "run") {
        if (heard === null) {
          note("sc_approach_run", { o, p, where, why: "발소리를 듣지 못함" });
          continue;
        }
        A.heard++;
        slot[1]++;
        if (ok) (A.ok++, slot[0]++);
        else note("sc_approach_run", { o, p, where, face: deg(face) });
      } else {
        if (cheat) A.cheat++;
        if (hitRt === null || s.seat(s.O).game.health.dead) {
          note("sc_approach_walk", { o, p, where, why: hitRt === null ? "못 맞힘" : "봇이 쓰러짐" });
          continue;
        }
        A.hit++;
        slot[1]++;
        if (ok) (A.ok++, slot[0]++);
        else note("sc_approach_walk", { o, p, where, face: deg(face) });
      }
    }
  }
  globalThis.__sceneShots = null;
  scenes.approach = ap;
  check("sc_approach_run", ap.run.heard ? (ap.run.ok / ap.run.heard) * 100 : NaN, "%", `들은 판 ${ap.run.heard} 가운데 ${ap.run.ok} (옆 ${ap.run.side[0]} / ${ap.run.side[1]}, 뒤 ${ap.run.back[0]} / ${ap.run.back[1]}, 세운 판 ${ap.run.n})`);
  check("sc_approach_walk", ap.walk.hit ? (ap.walk.ok / ap.walk.hit) * 100 : NaN, "%", `맞힌 판 ${ap.walk.hit} 가운데 ${ap.walk.ok} (옆 ${ap.walk.side[0]} / ${ap.walk.side[1]}, 뒤 ${ap.walk.back[0]} / ${ap.walk.back[1]}, 세운 판 ${ap.walk.n})`);
  check("sc_approach_cheat", ap.walk.n ? ap.walk.cheat : NaN, "", `걸어온 판 ${ap.walk.n}`);
  log(`다가가기: 뛰어 ${ap.run.ok} / ${ap.run.heard}, 걸어 ${ap.walk.ok} / ${ap.walk.hit}, 먼저 앎 ${ap.walk.cheat}`);
}

if (!HAS_BOT) for (const k of Object.keys(GOLD)) if (!rows.some((r) => r[2] === k) && (!ONLY || ONLY.some((o) => k.startsWith(`sc_${o}`)))) check(k, null, "", "판단과 몸이 없다");
console.log("\n" + table(["", "장면", "열쇠", "잰 값", "금"], rows));
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, root: SRC, rows, failed, scenes, fails }, null, 1));
console.log(`\n기록: ${OUT}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.8, 3.9)`);
