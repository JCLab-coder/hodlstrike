// 봇의 판단과 몸 검사 (기획서 5-3, docs/하네스.md 52.3). 금은 docs/봇.md 3.3 의 '봇 판단 목표' 표 (net_ 줄은 netshots.mjs),
// 몸 수치는 2-3 의 '봇 몸 수치' 표.
//  - 장면 판 (가상 시계 폭탄전 방, 시험 자리 길): 반응 (난이도마다 100번), 겨누기 (난이도마다 100번, 첫 세 발)
//  - 같은 입력: 봇 대 봇 두 라운드의 소식을 적어 같은 씨앗의 새 방에 가짜 사람으로 다시 보내 지문을 견준다. 봇 파일이 부르는 것
//  - 봇 대 봇 (워커 여럿, botmindwork.mjs): 보통 다섯 대 쉬움 다섯 rounds 라운드
//
//   cd harness && npm run botmind
//   cd harness && npm run botmind -- --rounds 40
//   cd harness && npm run botmind -- --root <작업 사본> --label 고치기전
//   cd harness && npm run botmind -- --doc --no-png

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join, relative, resolve } from "node:path";
import { Worker } from "node:worker_threads";

import "./testseat.mjs";
import { atSpawn, createBombSession, isOpen, NEUTRAL } from "./bomblib.mjs";
import { attachMind, loadSrc, mindsTick } from "./botsenselib.mjs";
import { exitWith, launch, makeOutDir, ROOT, table } from "./lib.mjs";

// 워커마다 힙 상한 (MB). 상한이 없으면 V8 이 쓰레기를 늦게 치우며 워커 여덟이 함께 힙을 키워, 이 맥 (16GB) 에서 다른 일과 함께 돌 때
// 메모리가 모자랐다 (2026-11-23 5-13, docs/하네스.md 52.2 '메모리'). 셈과 결과에는 닿지 않는다
const WORKER_HEAP_MB = 768;
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
// --quick (커밋 전): 봇 대 봇 40라운드. 라운드 수가 적으면 몫이 크게 흔들리는 줄(난이도 갈림, 폭탄 일)은 판정하지 않고 값만 적는다
// (금의 1,000라운드는 편 마무리). 소리, 끼임, 장면, 같은 입력, 봇 파일은 판정한다
const QUICK = flag("--quick");
const ROUNDS = Number(arg("--rounds", QUICK ? 40 : 1000));
const LATE = new Set(QUICK ? ["split_normal", "split_hard", "bomb_plant", "bomb_defuse", "bomb_defuse_walk", "bomb_pickup", "bot_shot_heard"] : []);
const TRIALS = Number(arg("--trials", 100));
const WORKERS = Math.max(1, Math.min(ROUNDS, Number(arg("--workers", Math.max(2, Math.min(8, cpus().length - 2))))));

// ------------------------------------------------------------ 표
const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const tableOf = (name) => {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/봇.md 에 '${name}' 표가 없다`);
  return m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
};
const GOLD = {};
for (const [name, key, min, max] of tableOf("봇 판단 목표")) {
  const num = (s) => (s === "-" ? null : Number(s.replace(/[>, ]/g, "")));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max), strict: min.startsWith(">") };
}
// 몸 수치 표: 머리줄의 난이도 칸을 읽는다 (5-7 셋째 지시에서 어려움 칸을 더함)
const LV_NAME = { 쉬움: "easy", 보통: "normal", 어려움: "hard" };
const bodyHead = md.match(/<!-- 봇 몸 수치 시작 -->\s*\n(\|[^\n]*)/)[1].replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const BODYT = {};
for (const row of tableOf("봇 몸 수치")) bodyHead.forEach((h, i) => LV_NAME[h] && ((BODYT[LV_NAME[h]] ??= {})[row[1].replace(/`/g, "")] = Number(row[i])));
const KEYS = ["bot_shot_silent", "bot_shot_heard", "same_digest", "same_paths", "stuck_per_round", "react_easy", "react_normal", "react_hard", "aim_easy", "aim_normal", "aim15_easy", "aim15_normal", "aim15_hard", "ttk_easy", "ttk_normal", "ttk_hard", "aim_damage", "split_normal", "split_hard", "bomb_plant", "bomb_defuse", "bomb_defuse_walk", "bomb_pickup"];
for (const k of KEYS) if (!GOLD[k]) throw new Error(`docs/봇.md 의 봇 판단 목표 표에 '${k}' 줄이 없다`);

const rows = [];
let failed = 0;
function check(key, value, unit = "", note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  let ok = !bad && (g.min === null || (g.strict ? value > g.min : value >= g.min)) && (g.max === null || value <= g.max);
  if (LATE.has(key)) (note = `${note}${note ? ". " : ""}판정은 편 마무리 1,000라운드`), (ok = true);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}${unit}` : g.min !== null ? `${g.min}${unit} ${g.strict ? "넘게" : "이상"}` : g.max !== null ? `${g.max}${unit} 이하` : "참고";
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${typeof value === "number" ? +value.toFixed(3) : value}${unit}${note ? ` (${note})` : ""}`, gt]);
}
const OUT = makeOutDir("botmind");
function finish(extra = {}) {
  console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
  writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, root: SRC, rounds: ROUNDS, rows, failed, ...extra }, null, 1));
  console.log(`\n기록: ${OUT}`);
  exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.3)`);
}

const mods = await loadSrc(SRC);
console.log(`봇의 판단과 몸 검사 (${LABEL}), 봇 대 봇 ${ROUNDS}라운드 (워커 ${WORKERS}), 장면 난이도마다 ${TRIALS}번`);
// 봇 파일이 서버, 하네스, 판을 바꾸는 sim 함수를 부르는가 (판단이 없어도 잴 수 있다)
const botDir = join(SRC, "shared", "bot");
const FORBID = /from\s+["'][^"']*(server\/|harness\/|sim\/game\.js|sim\/health\.js|sim\/round\.js|sim\/bomb\.js|sim\/versus\.js)["']|\b(stepGame|stepRoom|stepLobby|hurtByOther|hurtPlayer|blindByOther|plantBomb|defuseBomb|senseWorld)\s*\(/;
const pathFiles = existsSync(botDir) ? readdirSync(botDir).filter((f) => f.endsWith(".js") && f !== "senses.js") : [];
const badPaths = pathFiles.filter((f) => FORBID.test(readFileSync(join(botDir, f), "utf8").replace(/^\s*\/\/.*$/gm, "")));
if (!mods.ready || !mods.BOT) {
  console.log(`판단과 몸이 없다: ${[...mods.missing, ...(mods.BOT ? [] : ["shared/bot/bot.js"])].join(", ")}`);
  for (const k of KEYS) k === "same_paths" ? check(k, badPaths.length, "", `봇 파일 ${pathFiles.length}: ${pathFiles.join(", ")}`) : check(k, null);
  finish({ missing: mods.missing });
  await new Promise(() => {});
}

// 몸 수치 표와 코드
const diffs = [];
for (const lv of Object.keys(BODYT)) for (const [k, v] of Object.entries(BODYT[lv])) if (Math.abs((mods.BOT.BODY?.[lv]?.[k] ?? NaN) - v) > 1e-9) diffs.push(`${lv}.${k} 표 ${v} 코드 ${mods.BOT.BODY?.[lv]?.[k]}`);
console.log(`몸 수치 표와 코드: 다른 것 ${diffs.length}${diffs.length ? ` (${diffs.join(", ")})` : ""}`);

const { plan, COL } = mods;
const boxes = COL.indexBoxes(COL.buildColliders(plan));
const botMap = mods.MAP.buildBotMap(plan);
const rad = (d) => (d * Math.PI) / 180;
const bearing = (a, b) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
const yawDeg = (dx, dy) => (Math.atan2(-dx, dy) * 180) / Math.PI;
function blocked(a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const dir = d.map((v) => v / len);
  for (const box of COL.rayBoxes(boxes, a, dir, len)) {
    const r = mods.RAY.rayBox(a, dir, box, len);
    if (r && r.dist < len - 1e-6) return true;
  }
  return false;
}
const open = (p) => isOpen(plan, boxes, p[0], p[1], 0.5);
const seesAll = (o, t) => [0.5, 1.1, 1.6].every((z) => !blocked([o[0], o[1], 1.7], [t[0], t[1], z]));
// 서로 보이는 짝 (거리 len): 자리 열 곳까지
function frontPairs(lens, n) {
  const out = [];
  for (let y = 4; y < plan.size[1] - 4 && out.length < n; y += 3)
    for (let x = 4; x < plan.size[0] - 4 && out.length < n; x += 3) {
      const o = [x + 0.5, y + 0.5];
      if (!open(o) || out.some((q) => Math.hypot(q.o[0] - o[0], q.o[1] - o[1]) < 10)) continue;
      for (const len of lens) {
        let got = null;
        for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
          const t = [o[0] + dx * len, o[1] + dy * len];
          if (open(t) && seesAll(o, t)) {
            got = { o, t, len };
            break;
          }
        }
        if (got) {
          out.push(got);
          break;
        }
      }
    }
  return out;
}

let sceneSeed = 6100;
function session(people) {
  const s = createBombSession(mods.R, mods.P, plan, people, { mode: "bomb", seed: sceneSeed++ });
  s.waitFight = () => s.run(2000, () => s.room?.match?.phase === "fight");
  return s;
}
const median = (a) => {
  const b = [...a].sort((x, y) => x - y);
  return b.length ? (b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2) : NaN;
};
const damageBad = [];
function checkDamage(s, me) {
  // 봇이 맞힌 발: 서버의 방어구 전 피해 = 수치표의 셈 (쏜 자리에서 맞은 점까지 거리)
  const id = s.seat(me)?.id;
  for (const h of me.hits) {
    if (h[0] !== id || h[2] === "blast") continue;
    const [, , part, raw, , , , , , , px, py, pz, , , , weapon] = h;
    const shooter = me.shotFrom?.get(h[9]);
    if (!shooter) continue;
    const dist = Math.hypot(px - shooter[0], py - shooter[1], pz - shooter[2]);
    const want = mods.DAMAGE.rawDamage(mods.WEAPONS.weaponDef(weapon), part, dist);
    me.dmgChecked = (me.dmgChecked ?? 0) + 1;
    if (Math.abs(want - raw) > 0.01) damageBad.push({ part, raw, want, dist });
  }
}
mods.DAMAGE = await import(new URL(`file://${join(SRC, "shared", "sim", "damage.js")}`).href);
mods.WEAPONS = await import(new URL(`file://${join(SRC, "shared", "weapons.js")}`).href);
let dmgChecked = 0;

// ------------------------------------------------------------ 장면: 반응 (상대는 서 있고 봇의 쉬는 시선이 등 뒤에서 돌아온다)
const reactPairs = frontPairs([12, 16, 20, 9], 10);
// 난이도 셋 (5-7 셋째 지시에서 어려움을 더함). 그 판의 몸 수치에 없는 난이도는 재지 않는다 (못 잼)
const LEVELS = ["easy", "normal", "hard"];
const hasLevel = (lv) => !!mods.BOT.BODY?.[lv];
const react = { easy: [], normal: [], hard: [] };
for (const level of LEVELS.filter(hasLevel))
  for (let k = 0; k < TRIALS; k++) {
    const P = reactPairs[k % reactPairs.length];
    const face = yawDeg(P.t[0] - P.o[0], P.t[1] - P.o[1]);
    const side = k % 2 ? 1 : -1;
    const s = session([{ name: "O", team: "wolf", spawn: atSpawn(P.o[0], P.o[1], face + 180) }, { name: "T", team: "tiger", spawn: atSpawn(P.t[0], P.t[1], face + 180) }]);
    const stay = { at: P.o, lookYaw: rad(face + 180) };
    attachMind(mods, botMap, s.O, { level, seed: 300 + k, stay });
    s.waitFight();
    for (let w = 0; w < 30; w++) (s.step(), mindsTick(mods, s, [s.O]));
    const seat = s.seat(s.O);
    const tid = s.seat(s.T).id;
    const shots0 = seat.game.stats.shots;
    let seen = null;
    let shot = null;
    // 쉬는 시선을 한 틱에 3도씩 상대 쪽으로 (좌우를 번갈아)
    for (let w = 0; w < 360 && shot === null; w++) {
      stay.lookYaw = rad(face + 180 - side * Math.min(180, 3 * (w + 1)));
      s.step();
      mindsTick(mods, s, [s.O]);
      if (seen === null && s.O.bot.pc.seen.some((x) => x.id === tid)) seen = s.O.bot.pc.tick;
      if (seen !== null && seat.game.stats.shots > shots0) shot = s.room.tick;
    }
    react[level].push(seen !== null && shot !== null ? (shot - seen) / 60 : Infinity);
  }
console.log(`장면 반응 (자리 ${reactPairs.length} 곳): ${LEVELS.map((lv) => `${lv} 가운데 ${median(react[lv]).toFixed(3)}초 (못 쏜 판 ${react[lv].filter((v) => !Number.isFinite(v)).length})`).join(", ")}`);

// ------------------------------------------------------------ 장면: 겨누기 (20m 앞에 서 있는 상대, 첫 세 발)
const aimPairs = frontPairs([20], 10);
const aim = { easy: { shots: 0, hits: 0 }, normal: { shots: 0, hits: 0 } };
for (const level of ["easy", "normal"])
  for (let k = 0; k < TRIALS; k++) {
    const P = aimPairs[k % aimPairs.length];
    const face = yawDeg(P.t[0] - P.o[0], P.t[1] - P.o[1]);
    const s = session([{ name: "O", team: "wolf", spawn: atSpawn(P.o[0], P.o[1], face) }, { name: "T", team: "tiger", spawn: atSpawn(P.t[0], P.t[1], face + 180) }]);
    attachMind(mods, botMap, s.O, { level, seed: 700 + k, stay: { at: P.o, lookYaw: rad(face) } });
    s.O.shotFrom = new Map();
    s.waitFight();
    const seat = s.seat(s.O);
    const tid = s.seat(s.T).id;
    const seqs = [];
    for (let w = 0; w < 300 && seqs.length < 3; w++) {
      const before = seat.game.stats.shots;
      s.step();
      mindsTick(mods, s, [s.O]);
      if (seat.game.stats.shots > before) {
        const p = seat.game.player;
        s.O.shotFrom.set(seat.appliedSeq, [p.x, p.y, p.z + 1.7]);
        seqs.push(seat.appliedSeq);
      }
    }
    s.run(10);
    for (const seq of seqs) {
      aim[level].shots++;
      if (s.O.judged.some((j) => j[0] === seq && j[1] === tid)) aim[level].hits++;
    }
    checkDamage(s, s.O);
    dmgChecked += s.O.dmgChecked ?? 0;
  }
const pct = (a) => (a.shots ? (a.hits / a.shots) * 100 : NaN);

// ------------------------------------------------------------ 장면: 15m 첫 세 발과 쓰러뜨리기까지 (5-7 셋째 지시, 사람 기준)
// 봇은 15m 앞의 사람(방탄복 100, 체력 100, 서 있고 쏘지 않는다)을 보고 선다. 처음 본 틱에서 첫 세 발 (서버 판정) 과 서버가 쓰러뜨린 틱까지 (7초까지)
const near15 = frontPairs([15], 10);
const aim15 = { easy: { shots: 0, hits: 0 }, normal: { shots: 0, hits: 0 }, hard: { shots: 0, hits: 0 } };
const ttk = { easy: [], normal: [], hard: [] };
for (const level of LEVELS.filter(hasLevel))
  for (let k = 0; k < TRIALS; k++) {
    const P = near15[k % near15.length];
    const face = yawDeg(P.t[0] - P.o[0], P.t[1] - P.o[1]);
    const s = session([{ name: "O", team: "wolf", spawn: atSpawn(P.o[0], P.o[1], face) }, { name: "T", team: "tiger", spawn: atSpawn(P.t[0], P.t[1], face + 180) }]);
    attachMind(mods, botMap, s.O, { level, seed: 1500 + k, stay: { at: P.o, lookYaw: rad(face) } });
    s.waitFight();
    const seat = s.seat(s.O);
    const tseat = s.seat(s.T);
    const tid = tseat.id;
    const seqs = [];
    let seen = null;
    let down = null;
    for (let w = 0; w < 600 && down === null; w++) {
      const before = seat.game.stats.shots;
      s.step();
      mindsTick(mods, s, [s.O]);
      if (seen === null && s.O.bot.pc.seen.some((x) => x.id === tid)) seen = s.O.bot.pc.tick;
      if (seat.game.stats.shots > before && seqs.length < 3) seqs.push(seat.appliedSeq);
      if (seen !== null && tseat.game.health.dead) down = s.room.tick;
    }
    s.run(10);
    for (const seq of seqs) {
      aim15[level].shots++;
      if (s.O.judged.some((j) => j[0] === seq && j[1] === tid)) aim15[level].hits++;
    }
    ttk[level].push(seen === null ? 7 : down === null ? 7 : Math.min(7, (down - seen) / 60));
  }
console.log(`장면 15m (자리 ${near15.length} 곳): ${LEVELS.map((lv) => `${lv} 첫 세 발 ${aim15[lv].hits} / ${aim15[lv].shots}, 쓰러뜨리기 가운데 ${median(ttk[lv]).toFixed(3)}초`).join("; ")}`);
console.log(`장면 겨누기 (20m, 자리 ${aimPairs.length} 곳): 쉬움 ${aim.easy.hits} / ${aim.easy.shots}, 보통 ${aim.normal.hits} / ${aim.normal.shots}. 피해를 견준 발 ${dmgChecked} (다른 것 ${damageBad.length})`);

// ------------------------------------------------------------ 같은 입력을 다시 돌리기 (봇 대 봇 두 라운드)
const people = [];
for (let k = 0; k < 5; k++) people.push({ name: `n${k}`, team: "wolf", level: "normal" }, { name: `e${k}`, team: "tiger", level: "easy" });
const sameSeed = 8800;
const rec = [];
const digA = [];
{
  const s = createBombSession(mods.R, mods.P, plan, people, { mode: "bomb", seed: sameSeed });
  s.bots.forEach((me, k) => attachMind(mods, botMap, me, { level: people[k].level, seed: 5000 + k }));
  let rounds = 0;
  let last = null;
  for (let t = 0; t < 40000 && rounds < 2; t++) {
    s.step();
    digA.push(s.bots.map((me) => s.seat(me)?.lastDigest ?? null));
    mindsTick(mods, s, s.bots, rec);
    const m = s.room.match;
    if (m.result && last !== m.round) (last = m.round), rounds++;
  }
}
let digDiff = 0;
{
  const s = createBombSession(mods.R, mods.P, plan, people, { mode: "bomb", seed: sameSeed });
  const byT = new Map();
  for (const r of rec) (byT.get(r.t) ?? byT.set(r.t, []).get(r.t)).push(r);
  for (let i = 0; i < digA.length; i++) {
    s.step();
    const dig = s.bots.map((me) => s.seat(me)?.lastDigest ?? null);
    if (JSON.stringify(dig) !== JSON.stringify(digA[i])) digDiff++;
    for (const r of byT.get(s.t) ?? []) {
      const me = s[r.name];
      me.ctrl = { ...NEUTRAL, ...r.input };
      if (r.pick) me.send({ t: "pick", weapon: r.pick });
    }
  }
}
console.log(`같은 입력: 두 라운드 ${digA.length.toLocaleString()}틱을 가짜 사람으로 다시 돌려 지문이 다른 틱 ${digDiff}`);

// ------------------------------------------------------------ 봇 대 봇 (워커)
const t0 = performance.now();
const per = Math.ceil(ROUNDS / WORKERS);
const results = (
  await Promise.all(
    Array.from({ length: WORKERS }, (_, w) => {
      const rounds = Math.min(per, ROUNDS - per * w);
      if (rounds <= 0) return null;
      return new Promise((res, rej) => {
        const wk = new Worker(new URL("./botmindwork.mjs", import.meta.url), { workerData: { root: SRC, docsRoot: ROOT, rounds, seed: 9300 + w, trace: w === 0, normalTeam: w % 2 ? "tiger" : "wolf" }, resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB } });
        wk.on("message", res);
        wk.on("error", rej);
        wk.on("exit", (c) => c && rej(new Error(`워커 ${w} 종료 코드 ${c}`)));
      });
    }),
  )
).filter(Boolean);
const Rall = results.flatMap((r) => r.R);
// 어려움 다섯 대 보통 다섯 (5-7 셋째 지시): 같은 수의 라운드를 따로 (팀 셈만, 폭탄 일은 위 판으로)
const hardRes = hasLevel("hard")
  ? (
      await Promise.all(
        Array.from({ length: WORKERS }, (_, w) => {
          const rounds = Math.min(per, ROUNDS - per * w);
          if (rounds <= 0) return null;
          return new Promise((res, rej) => {
            const wk = new Worker(new URL("./botmindwork.mjs", import.meta.url), { workerData: { root: SRC, docsRoot: ROOT, rounds, seed: 9400 + w, trace: false, normalTeam: w % 2 ? "tiger" : "wolf", hi: "hard", lo: "normal" }, resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB } });
            wk.on("message", res);
            wk.on("error", rej);
            wk.on("exit", (c) => c && rej(new Error(`워커 ${w} 종료 코드 ${c}`)));
          });
        }),
      )
    ).filter(Boolean)
  : [];
const Hall = hardRes.flatMap((r) => r.R);
const hardWins = Hall.filter((r) => r.normalWon).length;
const wall = (performance.now() - t0) / 1000;
const stuck = results.reduce((a, r) => a + r.stuck, 0);
const stand = results.reduce((a, r) => a + (r.stand ?? 0), 0);
const ticksAll = results.reduce((a, r) => a + r.ticks, 0);
const normalWins = Rall.filter((r) => r.normalWon).length;
const normalAttack = Rall.filter((r) => r.normalAttack).length;
const reached = Rall.filter((r) => r.reached);
const plantedOfReached = reached.filter((r) => r.planted).length;
// 해체 시작의 셈 (2026-11-12 고침, 금은 그대로): '설치 뒤 라운드가 갈릴 때까지 수비가 하나 넘게 살아 있었던 라운드' 가운데.
// 처음 셈('설치된 틱에 수비가 살아 있던 라운드')은 설치 직후 수비가 모두 쓰러진 라운드까지 세어, 해체할 줄 아는가가 아니라 싸움의 셈이
// 되었다 (160라운드 판 31 / 125, 그 가운데 갈릴 때까지 수비가 산 라운드는 28 / 30). 처음 셈도 함께 적는다
const defOppPlant = Rall.filter((r) => r.planted && r.defAliveAtPlant > 0);
const defStartedPlant = defOppPlant.filter((r) => r.defuseStarted).length;
const defOpp = Rall.filter((r) => r.planted && r.defAliveAtEnd > 0);
const byAttack = { normal: Rall.filter((r) => r.normalAttack), easy: Rall.filter((r) => !r.normalAttack) };
const defStarted = defOpp.filter((r) => r.defuseStarted).length;
// 셋째 셈 (2026-11-12 더함, 금 90% 는 같다): 설치 뒤 수비 봇 하나가 폭탄까지 지도의 길로 뛰어갈 시간보다 오래 살아 있었던 라운드 가운데.
// 둘째 셈은 설치 뒤 오래 살다가 해체하지 않고 싸우다 쓰러진 라운드를 빼서 너그러울 수 있다
const defOppWalk = Rall.filter((r) => r.planted && r.walkOpp);
const defStartedWalk = defOppWalk.filter((r) => r.defuseStarted).length;
// 줍기의 셈 (2026-11-12 재는 법 고침, 금 80% 는 그대로): 처음 셈 '떨어진 뒤 공격 봇이 하나 넘게 살아 있었던 라운드' 는 떨어진 뒤 0.7초 만에
// 마지막 공격이 쓰러진 라운드(폭탄까지 4.2m 넘게)까지 세었다 (1,000라운드 판 2 / 3). 해체 셋째 셈과 같은 원리로, 떨어진 틱에 산 공격 하나가
// 폭탄까지 길로 뛰어갈 시간보다 오래 산 라운드 (주운 라운드는 들어간다) 로 판정하고 처음 셈도 함께 적는다
const dropOpp1 = Rall.filter((r) => r.dropped && r.dropAlive);
const picked1 = dropOpp1.filter((r) => r.picked).length;
const dropOpp = Rall.filter((r) => r.dropped && r.dropOppWalk);
const picked = dropOpp.filter((r) => r.picked).length;
const heard = {};
const silent = {};
for (const r of results) {
  for (const [k, v] of Object.entries(r.heard)) heard[k] = (heard[k] ?? 0) + v;
  for (const [k, v] of Object.entries(r.silent)) silent[k] = (silent[k] ?? 0) + v;
}
const reasons = {};
for (const r of Rall) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
console.log(`봇 대 봇: ${Rall.length}라운드, ${ticksAll.toLocaleString()}틱 (워커 ${results.length}, ${wall.toFixed(0)}초, 부하 평균 ${loadavg()[0].toFixed(1)}). 보통 팀 이김 ${normalWins} (보통이 공격한 라운드 ${normalAttack} 에서 ${byAttack.normal.filter((r) => r.normalWon).length}, 수비한 ${byAttack.easy.length} 에서 ${byAttack.easy.filter((r) => r.normalWon).length}), 까닭 ${JSON.stringify(reasons)}, 끼임 ${stuck} (참고: 갈 곳이 있는데 2초 제자리 ${stand}). 폭탄: 지점에 닿음 ${reached.length} 가운데 설치 ${plantedOfReached}, 설치 뒤 갈릴 때까지 수비가 산 ${defOpp.length} 가운데 해체 시작 ${defStarted} (처음 셈: 설치된 틱에 수비가 산 ${defOppPlant.length} 가운데 ${defStartedPlant}, 셋째 셈: 폭탄까지 뛰어갈 시간보다 오래 산 ${defOppWalk.length} 가운데 ${defStartedWalk}), 주울 수 있던 ${dropOpp.length} 가운데 주움 ${picked} (처음 셈 ${picked1} / ${dropOpp1.length}). 들은 소리 ${JSON.stringify(heard)}, 크기 0 ${JSON.stringify(silent)}`);

// ------------------------------------------------------------ 판정
const shotHeard = (heard.shot ?? 0) + (heard.burst ?? 0);
check("bot_shot_silent", (silent.shot ?? 0) + (silent.burst ?? 0), "", `들은 총소리 ${(heard.shot ?? 0).toLocaleString()}, 수류탄 ${(heard.burst ?? 0).toLocaleString()}`);
check("bot_shot_heard", heard.shot ?? 0);
check("same_digest", digA.length ? digDiff : NaN, "", `${digA.length.toLocaleString()}틱`);
check("same_paths", badPaths.length, "", `봇 파일 ${pathFiles.length}${badPaths.length ? `: ${badPaths.join(", ")}` : ""}`);
check("stuck_per_round", Rall.length ? stuck / Rall.length : NaN, "", `끼임 ${stuck}, ${Rall.length}라운드. 참고 제자리 ${stand} (라운드마다 ${(stand / Math.max(1, Rall.length)).toFixed(3)})`);
check("react_easy", median(react.easy), "초", `${TRIALS}번`);
check("react_normal", median(react.normal), "초", `${TRIALS}번`);
check("react_hard", react.hard.length ? median(react.hard) : NaN, "초", react.hard.length ? `${TRIALS}번` : "어려움이 없다");
check("aim_easy", pct(aim.easy), "%", `${aim.easy.hits} / ${aim.easy.shots}발`);
check("aim_normal", pct(aim.normal), "%", `${aim.normal.hits} / ${aim.normal.shots}발`);
for (const lv of LEVELS) check(`aim15_${lv}`, pct(aim15[lv]), "%", aim15[lv].shots ? `${aim15[lv].hits} / ${aim15[lv].shots}발` : "그 난이도가 없다");
for (const lv of LEVELS) check(`ttk_${lv}`, ttk[lv].length ? median(ttk[lv]) : NaN, "초", ttk[lv].length ? `${ttk[lv].length}번, 7초 안에 못 쓰러뜨린 판 ${ttk[lv].filter((v) => v >= 7).length}` : "그 난이도가 없다");
check("aim_damage", dmgChecked ? damageBad.length : NaN, "", `견준 발 ${dmgChecked}`);
check("split_normal", Rall.length ? (normalWins / Rall.length) * 100 : NaN, "%", `${normalWins} / ${Rall.length}, 보통이 공격 ${normalAttack}`);
check("split_hard", Hall.length ? (hardWins / Hall.length) * 100 : NaN, "%", Hall.length ? `${hardWins} / ${Hall.length}` : "어려움이 없다");
check("bomb_plant", reached.length ? (plantedOfReached / reached.length) * 100 : NaN, "%", `${plantedOfReached} / ${reached.length}`);
check("bomb_defuse", defOpp.length ? (defStarted / defOpp.length) * 100 : NaN, "%", `${defStarted} / ${defOpp.length}, 처음 셈 ${defStartedPlant} / ${defOppPlant.length}`);
const walkBy = (easyDef) => defOppWalk.filter((r) => r.normalAttack === easyDef);
check("bomb_defuse_walk", defOppWalk.length ? (defStartedWalk / defOppWalk.length) * 100 : NaN, "%", `${defStartedWalk} / ${defOppWalk.length}. 쉬움 수비 ${walkBy(true).filter((r) => r.defuseStarted).length} / ${walkBy(true).length}, 보통 수비 ${walkBy(false).filter((r) => r.defuseStarted).length} / ${walkBy(false).length}`);
check("bomb_pickup", dropOpp.length ? (picked / dropOpp.length) * 100 : NaN, "%", `${picked} / ${dropOpp.length}, 처음 셈 ${picked1} / ${dropOpp1.length}`);
rows.push([diffs.length ? "×" : "○", "(더함) 몸 수치 표와 코드 다른 것", String(diffs.length), "0"]);
if (diffs.length) failed++;

// ------------------------------------------------------------ 그림
const trc = results[0].trace;
const svg = drawSvg(trc);
writeFileSync(join(OUT, "봇판단_봇대봇.svg"), svg);
if (!flag("--no-png")) {
  const { browser, page } = await launch();
  const [w, h] = svg.match(/width="(\d+)" height="(\d+)"/).slice(1).map(Number);
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
  await page.screenshot({ path: join(OUT, "봇판단_봇대봇.png") });
  if (flag("--doc")) await page.screenshot({ path: join(ROOT, "docs", "실제화면", `봇판단_봇대봇_${LABEL}.png`) });
  await browser.close();
}
finish({ aim15, ttk, hardWins, hardRounds: Hall.length, drops: dropOpp.map((r) => ({ picked: r.picked, reason: r.reason, winner: r.winner, normalAttack: r.normalAttack, ...r.drop })), stand, react, aim, digDiff, sameTicks: digA.length, R: Rall.length, normalWins, normalAttack, stuck, reasons, bomb: { reached: reached.length, plantedOfReached, defOpp: defOpp.length, defStarted, defOppPlant: defOppPlant.length, defStartedPlant, defOppWalk: defOppWalk.length, defStartedWalk, missedWalk: defOppWalk.filter((r) => !r.defuseStarted).slice(0, 40).map((r) => ({ reason: r.reason, walk: r.walk, normalAttack: r.normalAttack })), dropOpp: dropOpp.length, picked }, heard, silent, damageBad: damageBad.slice(0, 20), diffs, wallSeconds: wall, bad: results.flatMap((r) => r.bad).slice(0, 50), stuckAt: results.flatMap((r) => r.stuckAt ?? []), standAt: results.flatMap((r) => r.standAt ?? []) });

function drawSvg(t) {
  const Sx = 12;
  const Pd = 24;
  const PANEL = 470;
  const [W, H] = plan.size;
  const X = (x) => (Pd + x * Sx).toFixed(1);
  const Y = (y) => (Pd + (H - y) * Sx).toFixed(1);
  const out = [];
  const width = W * Sx + 2 * Pd + PANEL;
  const height = H * Sx + 2 * Pd;
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-size="12">`);
  out.push(`<rect width="${width}" height="${height}" fill="#f7f3ea"/>`);
  plan.layout.forEach((row, r) => [...row].forEach((ch, c) => ch === "#" && out.push(`<rect x="${X(c * plan.module)}" y="${Y(H - r * plan.module)}" width="${plan.module * Sx}" height="${plan.module * Sx}" fill="#cfc6b4"/>`)));
  for (const s of plan.sites) out.push(`<rect x="${X(s.rect[0])}" y="${Y(s.rect[3])}" width="${(s.rect[2] - s.rect[0]) * Sx}" height="${(s.rect[3] - s.rect[1]) * Sx}" fill="none" stroke="#c0392b" stroke-dasharray="6 4"/>`);
  const col = { wolf: "#1f5fa8", tiger: "#b5442b" };
  if (t) {
    const last = new Map();
    for (const [name, team, level, x, y, dead] of t.pos) {
      out.push(`<circle cx="${X(x)}" cy="${Y(y)}" r="${level === "normal" ? 1.8 : 1.3}" fill="${col[team]}" fill-opacity="${level === "normal" ? 0.95 : 0.45}"/>`);
      if (dead && !last.get(name)) out.push(`<path d="M${Number(X(x)) - 5},${Number(Y(y)) - 5} l10,10 m0,-10 l-10,10" stroke="#111" stroke-width="2"/>`);
      last.set(name, dead);
    }
    // 쏜 자리 (작은 점), 맞힌 발 (쏜 자리에서 맞은 점까지 빨강)
    for (const sh of t.shots) out.push(`<circle cx="${X(sh[2])}" cy="${Y(sh[3])}" r="2.2" fill="#f9a825"/>`);
    for (const h of t.hits) {
      const from = t.shots.find((sh) => sh[0] === h[0] && sh[5] === h[7]);
      if (from) out.push(`<line x1="${X(from[2])}" y1="${Y(from[3])}" x2="${X(h[10])}" y2="${Y(h[11])}" stroke="#e53935" stroke-width="1.2"/>`);
    }
    for (const m of t.marks) out.push(m.kind === "끼임" ? `<circle cx="${X(m.at[0])}" cy="${Y(m.at[1])}" r="6" fill="none" stroke="#6a1b9a" stroke-width="2"/>` : `<rect x="${Number(X(m.at[0])) - 7}" y="${Number(Y(m.at[1])) - 7}" width="14" height="14" fill="${m.kind === "설치" ? "#ef6c00" : "#2e7d32"}" stroke="#fff"/>`);
  }
  const px = W * Sx + 2 * Pd + 10;
  let py = Pd + 10;
  const line = (s, color = "#222", size = 12) => {
    out.push(`<text x="${px}" y="${py}" fill="${color}" font-size="${size}">${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`);
    py += size + 6;
  };
  line(`봇의 판단과 몸: 봇 대 봇 ${Rall.length}라운드 판, 워커 0 의 첫 라운드 (${LABEL})`, "#222", 15);
  py += 6;
  for (const [ok, name, v, g] of rows) {
    line(`${ok} ${name}`, ok === "○" ? "#2e7d32" : "#c62828", 11);
    line(`   ${v}  (금 ${g})`, "#444", 11);
  }
  py += 6;
  line("점: 봇이 간 길 (청랑 보통 파랑 짙게, 적호 쉬움 빨강 옅게), ×: 쓰러짐", "#555", 11);
  line("노란 점: 쏜 자리, 빨간 선: 맞힌 발 (쏜 자리에서 맞은 점까지)", "#555", 11);
  line("주황 네모: 설치, 초록 네모: 해체 시작, 보라 원: 끼임", "#555", 11);
  out.push("</svg>");
  return out.join("\n");
}
