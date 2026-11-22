// 봇의 감각 검사 (기획서 5-2, docs/하네스.md 52.2). 금은 docs/봇.md 3.2 의 '봇 감각 목표', 감각 수치는 2-2 의 '봇 감각 수치' 표.
//  - 장면 판 (가상 시계 폭탄전 방, 시험 자리 길로 자리를 정한다): 시야각, 거리, 벽과 기억, 연기, 섬광, 등 뒤 발소리 100번, Shift 걷기 100번
//  - 봇 대 봇 (워커 여럿, botsensework.mjs): 걷는 봇 열의 폭탄전 rounds 라운드
// 정답은 감각과 따로 서버 판을 직접 읽어 셈한다 (botsenselib.mjs 의 createJudge).
//
//   cd harness && npm run botsense                                  # 금의 1,000라운드
//   cd harness && npm run botsense -- --rounds 20                   # 봇 대 봇을 짧게 (커밋 전)
//   cd harness && npm run botsense -- --root <작업 사본> --label 고치기전
//   cd harness && npm run botsense -- --doc --no-png

import { writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join, relative, resolve } from "node:path";
import { Worker } from "node:worker_threads";

import "./testseat.mjs";
import { atSpawn, createBombSession, isOpen } from "./bomblib.mjs";
import { attachBot, botsTick, createJudge, loadSrc, readTables } from "./botsenselib.mjs";
import { exitWith, launch, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const WORKER_HEAP_MB = 768; // 워커 하나의 힙 상한 (MB, 아래 봇 대 봇 워커)
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const ROUNDS = Number(arg("--rounds", 1000));
const HEAR_TRIALS = Number(arg("--trials", 100));
const WORKERS = Math.max(1, Math.min(ROUNDS, Number(arg("--workers", Math.max(2, Math.min(8, cpus().length - 2))))));

const { gold: GOLD, params: PARAMS } = readTables(ROOT);
const KEYS = ["see_through", "see_outside", "see_miss", "hear_silent", "hear_turn", "mem_off", "mem_after", "flash_seen", "sense_p99_ms"];
for (const k of KEYS) if (!GOLD[k]) throw new Error(`docs/봇.md 의 봇 감각 목표 표에 '${k}' 줄이 없다`);
const P = PARAMS.normal;
const M = Math.round(P.seenMemory * 60);
const mods = await loadSrc(SRC);
const OUT = makeOutDir("botsense");
console.log(`봇의 감각 검사 (${LABEL}), 봇 대 봇 ${ROUNDS}라운드 (워커 ${WORKERS}), 등 뒤 발소리 ${HEAR_TRIALS}번`);

const rows = [];
let failed = 0;
function check(key, value, unit = "", fmt = (v) => String(v), note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  const ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  const goldText = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}${unit}` : g.min !== null ? `${g.min}${unit} 이상` : `${g.max}${unit} 이하`;
  if (!ok) failed++;
  rows.push([ok ? "○" : "×", g.name, bad ? "못 잼" : `${fmt(value)}${unit}${note ? ` (${note})` : ""}`, goldText]);
}
function finish(extra = {}) {
  console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
  writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, root: SRC, rounds: ROUNDS, rows, failed, ...extra }, null, 1));
  console.log(`\n기록: ${OUT}`);
  exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.2)`);
}

if (!mods.ready) {
  console.log(`감각이 없다: ${mods.missing.join(", ")} 이(가) 없어 봇이 아무것도 알아채지 못한다 (걷는 봇도 없다)`);
  for (const k of KEYS) check(k, null);
  finish({ missing: mods.missing });
  await new Promise(() => {});
}

// 감각 수치 표와 코드가 같은가 (표를 고치고 코드를 잊거나 거꾸로)
const codeP = mods.SENSES.SENSE;
const diffs = [];
for (const lv of Object.keys(PARAMS)) for (const [k, v] of Object.entries(PARAMS[lv])) if (Math.abs((codeP[lv]?.[k] ?? NaN) - v) > 1e-9) diffs.push(`${lv}.${k} 표 ${v} 코드 ${codeP[lv]?.[k]}`);
console.log(`감각 수치 표와 코드: 다른 것 ${diffs.length}${diffs.length ? ` (${diffs.join(", ")})` : ""}`);

const { plan, COL, G } = mods;
const boxes = COL.indexBoxes(COL.buildColliders(plan));
const botMap = mods.MAP.buildBotMap(plan);
const rad = (d) => (d * Math.PI) / 180;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (from, to) => Math.atan2(-(to[0] - from[0]), to[1] - from[1]); // yaw 꼴 (0 북쪽, 왼쪽 +)
const yawDeg = (dx, dy) => (Math.atan2(-dx, dy) * 180) / Math.PI;

// ------------------------------------------------------------ 자리 찾기 (평면도의 충돌 상자로)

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
const eyeAt = ([x, y]) => [x, y, 1.7];
const seesAll = (o, t) => [0.5, 1.1, 1.6].every((z) => !blocked(eyeAt(o), [t[0], t[1], z]));
const hidesAll = (o, t) => [0.5, 1.1, 1.6].every((z) => blocked(eyeAt(o), [t[0], t[1], z]));
const open = (p) => isOpen(plan, boxes, p[0], p[1], 0.5);
const walkLine = (a, b) => {
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5);
  for (let k = 0; k <= n; k++) if (!open([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])) return false;
  return true;
};
const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]];
function* grid() {
  for (let y = 4; y < plan.size[1] - 4; y += 1) for (let x = 4; x < plan.size[0] - 4; x += 1) yield [x + 0.5, y + 0.5];
}
// 앞 len m 에 상대가 보이는 트인 자리 (O 가 그 쪽을 본다)
function findFront(len) {
  for (const o of grid()) {
    if (!open(o)) continue;
    for (const [dx, dy] of DIRS) {
      const t = [o[0] + dx * len, o[1] + dy * len];
      if (open(t) && walkLine(o, t) && seesAll(o, t)) return { o, t, dir: [dx, dy] };
    }
  }
  throw new Error(`앞 ${len}m 가 트인 자리가 없다`);
}
// 곧은 길 44m 가 모두 트이고 34 ~ 44m 가 보이는 자리 (볕골의 가장 긴 직선이 49m 라 48m 는 없다)
function findLong() {
  for (const o of grid()) {
    if (!open(o)) continue;
    for (const [dx, dy] of DIRS) {
      let ok = true;
      for (let d = 1; d <= 44 && ok; d += 1) {
        const t = [o[0] + dx * d, o[1] + dy * d];
        ok = open(t) && (d < 34 || seesAll(o, t));
      }
      if (ok) return { o, dir: [dx, dy] };
    }
  }
  throw new Error("34 ~ 44m 가 트인 곧은 길이 없다");
}
// 앞 8 ~ 12m 옆으로 걷는 길: 처음은 담 뒤에 숨고(몸 세 점 모두 막힘), 4m 안에 보이게 되어 끝까지 보인다
function findWall() {
  for (const o of grid()) {
    if (!open(o)) continue;
    for (const [dx, dy] of DIRS)
      for (const len of [8, 10, 12])
        for (const side of [1, -1]) {
          const sx = -dy * side;
          const sy = dx * side;
          const start = [o[0] + dx * len, o[1] + dy * len];
          if (!open(start) || !hidesAll(o, start)) continue;
          const path = Array.from({ length: 13 }, (_, k) => [start[0] + sx * k * 0.5, start[1] + sy * k * 0.5]);
          if (!path.every(open)) continue;
          const first = path.findIndex((p) => seesAll(o, p));
          if (first < 0 || first > 8 || !path.slice(first).every((p) => seesAll(o, p))) continue;
          // 시야 안 (O 가 dir 쪽을 볼 때 가로 ±45 도 안)
          if (path.some((p) => Math.abs(wrap(bearing(o, p) - bearing(o, start))) > rad(40))) continue;
          return { o, dir: [dx, dy], start, end: path.at(-1) };
        }
  }
  throw new Error("담 뒤에서 걸어 나오는 자리가 없다");
}

// ------------------------------------------------------------ 장면 판

const sceneJ = createJudge(mods, PARAMS, { keepTrace: true });
const senseTimes = [];
const marks = []; // 그림에 연기, 섬광, 장면 이름
let sceneSeed = 5200;
function session(people) {
  const s = createBombSession(mods.R, mods.P, plan, people, { mode: "bomb", seed: sceneSeed++ });
  s.waitFight = () => s.run(2000, () => s.room?.match?.phase === "fight");
  sceneJ.reset();
  sceneJ.settle((me) => me.steps, Infinity);
  return s;
}
// 한 틱: 서버를 돌리고 봇 감각과 판단, 정답 견주기
function tick(s, bots, J = sceneJ) {
  s.step();
  const { senseMs } = botsTick(mods, s, bots);
  senseTimes.push(senseMs);
  J.tick(s.room, bots.map((me) => ({ id: s.seat(me)?.id, seat: s.seat(me), pc: me.bot.pc, me })).filter((b) => b.seat), s.t);
}
const settle = (J, bots) => J.settle((me) => me.steps, Infinity);
// 수류탄 고르고 던지기: kind 'flash' 나 'smoke'. 시선은 me.ctrl 그대로
function throwGrenade(s, me, kind, bots) {
  const seat = s.seat(me);
  me.once = { slot: 4 };
  tick(s, bots);
  for (let k = 0; k < 6 && seat.game.weapon.id !== kind; k++) {
    me.once = { cycleGrenade: true };
    tick(s, bots);
    for (let w = 0; w < 5; w++) tick(s, bots);
  }
  const before = seat.game.grenades.length;
  for (let w = 0; w < 60 && seat.game.tick < seat.game.weapon.drawEndTick; w++) tick(s, bots);
  me.ctrl.fire = true;
  for (let w = 0; w < 40 && seat.game.grenades.length === before; w++) tick(s, bots);
  me.ctrl.fire = false;
  tick(s, bots);
  return seat.game.grenades.length > before;
}

const scenes = {};
// (1) 시야각: 앞 10m 의 상대, 봇 시선을 -70 ~ +70 도로 돌린다
{
  const { o, t, dir } = findFront(10);
  const face = yawDeg(...dir);
  const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], face) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], face + 180) }]);
  attachBot(mods, botMap, s.O, { fixed: true });
  s.waitFight();
  const bots = [s.O];
  let saw = 0;
  let sawOut = 0;
  for (let a = -70; a <= 70; a += 0.5) {
    s.O.ctrl.yaw = rad(face + a);
    for (let k = 0; k < 3; k++) tick(s, bots);
    const seen = s.O.bot.pc.seen.length > 0;
    if (seen) (Math.abs(a) <= P.hfovDeg / 2 ? saw++ : sawOut++);
  }
  scenes.fov = { at: o, saw, sawOut, edge: P.hfovDeg / 2 };
  marks.push({ kind: "장면", name: "시야각", at: o });
  console.log(`장면 시야각: 앞 10m, 시선 -70 ~ +70 도 0.5 도씩. 반 시야(${P.hfovDeg / 2}도) 안에서 본 것 ${saw}, 밖에서 본 것 ${sawOut}`);
}
// (2) 거리: 곧은 길에서 상대가 34m 에서 44m 로 뒷걸음질
{
  const { o, dir } = findLong();
  const face = yawDeg(...dir);
  const t = [o[0] + dir[0] * 34, o[1] + dir[1] * 34];
  const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], face) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], face + 180) }]);
  attachBot(mods, botMap, s.O, { fixed: true });
  s.waitFight();
  const bots = [s.O];
  s.T.ctrl.back = true;
  s.T.ctrl.walk = true;
  let lastSeenDist = 0;
  let firstUnseen = null;
  for (let k = 0; k < 600; k++) {
    tick(s, bots);
    const tp = s.pos(s.T);
    const d = Math.hypot(tp.x - o[0], tp.y - o[1]);
    if (d > 44) break;
    if (s.O.bot.pc.seen.length) lastSeenDist = d;
    else if (firstUnseen === null && d > 34.5) firstUnseen = d;
  }
  scenes.distance = { at: o, lastSeenDist, firstUnseen };
  marks.push({ kind: "장면", name: "거리", at: o });
  console.log(`장면 거리: 마지막으로 본 거리 ${lastSeenDist.toFixed(2)}m (발 사이), 처음 못 본 거리 ${firstUnseen?.toFixed(2)}m`);
}
// (3) 벽과 기억: 담 뒤에서 걸어 나왔다가 다시 담 뒤로, 그 뒤 2M 틱 서 있는다
{
  const w = findWall();
  const face = yawDeg(...w.dir);
  const sideYaw = yawDeg(w.end[0] - w.start[0], w.end[1] - w.start[1]);
  const s = session([{ name: "O", team: "wolf", spawn: atSpawn(w.o[0], w.o[1], face) }, { name: "T", team: "tiger", spawn: atSpawn(w.start[0], w.start[1], sideYaw) }]);
  attachBot(mods, botMap, s.O, { fixed: true });
  s.waitFight();
  const bots = [s.O];
  for (let k = 0; k < 30; k++) tick(s, bots);
  const go = (fwd, n) => {
    s.T.ctrl.forward = fwd;
    s.T.ctrl.back = !fwd;
    s.T.ctrl.walk = true;
    for (let k = 0; k < n; k++) tick(s, bots);
    s.T.ctrl.forward = s.T.ctrl.back = false;
  };
  let sawOut = 0;
  const count = () => (sawOut += s.O.bot.pc.seen.length ? 1 : 0);
  const go2 = (fwd, n) => {
    s.T.ctrl.forward = fwd;
    s.T.ctrl.back = !fwd;
    s.T.ctrl.walk = true;
    for (let k = 0; k < n; k++) (tick(s, bots), count());
    s.T.ctrl.forward = s.T.ctrl.back = false;
  };
  go2(true, 150); // 6m 남짓 나온다
  for (let k = 0; k < 60; k++) (tick(s, bots), count());
  // 다시 숨는다: 정답이 '몸 세 점이 모두 막혔다' 고 할 때까지 뒤로 (걸음 수로 정하면 덜 돌아가 계속 보였다)
  s.T.ctrl.back = true;
  s.T.ctrl.walk = true;
  let hideTicks = 0;
  for (; hideTicks < 600 && sceneJ.truth(s.room, s.seat(s.O), s.seat(s.T)).clear; hideTicks++) (tick(s, bots), count());
  for (let k = 0; k < 20; k++) tick(s, bots); // 담 뒤로 조금 더
  s.T.ctrl.back = false;
  const tid = s.seat(s.T).id;
  // 숨는 동안 이미 기억으로 쥔 틱: 마지막 본 틱 뒤로 지난 틱
  const memNow = s.O.bot.pc.memory.seen.find((x) => x.id === s.seat(s.T).id);
  let held = memNow ? s.O.bot.pc.tick - memNow.tick : 0;
  let after = 0;
  let lastSeen = null;
  let gone = false;
  for (let k = 0; k < 2 * M + 60; k++) {
    tick(s, bots);
    const pc = s.O.bot.pc;
    if (pc.seen.some((x) => x.id === tid)) (lastSeen = s.t), (held = 0), (gone = false);
    else if (pc.memory.seen.some((x) => x.id === tid)) {
      if (gone) after++;
      else held++;
    } else gone = true;
  }
  scenes.wall = { at: w.o, start: w.start, end: w.end, held, after, M, sawOut };
  marks.push({ kind: "장면", name: "벽과 기억", at: w.o });
  console.log(`장면 벽과 기억 (봇 ${w.o}, 상대 ${w.start} → ${w.end}): 본 틱 ${sawOut}, 숨기까지 ${hideTicks}틱, 담 뒤로 숨은 뒤 기억으로 쥔 틱 ${held} (표 ${M}), 잊은 뒤 안 틱 ${after}`);
}
// (4) 연기: 앞 12m 의 상대, 가운데 옆에 선 사람이 발밑에 연막
{
  const { o, t, dir } = findFront(12);
  const face = yawDeg(...dir);
  const mid = [(o[0] + t[0]) / 2 - dir[1] * 1.0, (o[1] + t[1]) / 2 + dir[0] * 1.0];
  const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], face) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], face + 180) }, { name: "S", team: "wolf", spawn: atSpawn(mid[0], mid[1], face + 90 * (dir[0] || dir[1] ? 1 : 1)) }]);
  attachBot(mods, botMap, s.O, { fixed: true });
  s.waitFight();
  const bots = [s.O];
  s.S.ctrl.pitch = rad(-80);
  const thrown = throwGrenade(s, s.S, "smoke", bots);
  let hidden = 0;
  let seenWhileSmoke = 0;
  let seenAfter = 0;
  for (let k = 0; k < 15 * 60; k++) {
    tick(s, bots);
    const T = sceneJ.truth(s.room, s.seat(s.O), s.seat(s.T));
    const seen = s.O.bot.pc.seen.length > 0;
    if (!T.clear && T.view) (hidden++, seen && seenWhileSmoke++);
    else if (seen) seenAfter++;
  }
  scenes.smoke = { at: o, thrown, hidden, seenWhileSmoke, seenAfter };
  marks.push({ kind: "연기", at: mid });
  console.log(`장면 연기: 던짐 ${thrown}, 연기에 가린 틱 ${hidden} (그때 본 일 ${seenWhileSmoke}), 가리지 않은 틱에 본 일 ${seenAfter}`);
}
// (5) 섬광: 봇 옆 사람이 봇 앞에 섬광, 앞 10m 의 상대
{
  const { o, t, dir } = findFront(10);
  const face = yawDeg(...dir);
  const side = [o[0] - dir[1] * 1.2, o[1] + dir[0] * 1.2];
  const s = session([{ name: "O", team: "wolf", spawn: atSpawn(o[0], o[1], face) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], face + 180) }, { name: "F", team: "wolf", spawn: atSpawn(side[0], side[1], face) }]);
  attachBot(mods, botMap, s.O, { fixed: true });
  s.waitFight();
  const bots = [s.O];
  s.F.ctrl.pitch = rad(-35);
  const thrown = throwGrenade(s, s.F, "flash", bots);
  let white = 0;
  let seenWhite = 0;
  let seenAfter = 0;
  let maxWhite = 0;
  for (let k = 0; k < 8 * 60; k++) {
    tick(s, bots);
    const g = s.seat(s.O).game;
    const wv = mods.GR.flashWhite(g.blind, g.tick);
    maxWhite = Math.max(maxWhite, wv);
    const seen = s.O.bot.pc.seen.length > 0;
    if (wv >= P.blindWhite) (white++, seen && seenWhite++);
    else if (seen) seenAfter++;
  }
  scenes.flash = { at: o, thrown, white, seenWhite, seenAfter, maxWhite };
  marks.push({ kind: "섬광", at: [o[0] + dir[0] * 3, o[1] + dir[1] * 3] });
  console.log(`장면 섬광: 던짐 ${thrown}, 가장 하얀 ${maxWhite.toFixed(2)}, 하얀(0.5 이상) 틱 ${white} 에 본 일 ${seenWhite}, 그 뒤 본 틱 ${seenAfter}`);
}
// (6) 등 뒤 발소리: 봇은 북쪽을 보고 서 있고 (서서 돌아보는 걷는 봇), 상대가 뒤쪽 반 5 ~ 20m 에서 봇 쪽으로 2초 뛴다. 그리고 Shift 로 걷기
const plaza = (() => {
  // 둘레 20m 의 뒤쪽 반이 많이 트인 자리
  let best = null;
  for (const o of grid()) {
    if (!open(o)) continue;
    let n = 0;
    for (let b = 100; b <= 260; b += 20) for (const r of [6, 12, 18]) {
      const p = [o[0] - Math.sin(rad(b)) * r, o[1] + Math.cos(rad(b)) * r];
      if (open(p) && walkLine(p, o)) n++;
    }
    if (!best || n > best.n) best = { o, n };
  }
  return best.o;
})();
function hearTrials(n, walk, seed0) {
  let rnd = seed0 >>> 0;
  const rand = () => ((rnd = (Math.imul(rnd ^ (rnd >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
  let heardTrials = 0;
  let stepped = 0;
  let turned = 0;
  let heardAny = 0;
  const fails = [];
  const behind = (p) => Math.abs(wrap(bearing(plaza, p))) >= rad(95) && Math.hypot(p[0] - plaza[0], p[1] - plaza[1]) <= 20;
  for (let k = 0; k < n; k++) {
    // 뒤쪽 반 5 ~ 20m 에서 옆으로 6m 뛴다 (봇을 향해 뛰면 걸음 간격 2m 보다 덜 뛰고 멈춰 발소리가 나지 않는 판이 있었다)
    let t = null;
    let run = null;
    for (let tries = 0; tries < 400 && !t; tries++) {
      const yaw = rad((100 + rand() * 80) * (rand() < 0.5 ? 1 : -1));
      const r = 5 + rand() * 15;
      const p = [plaza[0] - Math.sin(yaw) * r, plaza[1] + Math.cos(yaw) * r];
      const sideYaw = yaw + (rand() < 0.5 ? 1 : -1) * rad(90);
      const q = [p[0] - Math.sin(sideYaw) * 6, p[1] + Math.cos(sideYaw) * 6];
      const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      if (open(p) && walkLine(p, q) && behind(p) && behind(q) && behind(mid)) (t = p), (run = sideYaw);
    }
    if (!t) continue;
    const s = session([{ name: "O", team: "wolf", spawn: atSpawn(plaza[0], plaza[1], 0) }, { name: "T", team: "tiger", spawn: atSpawn(t[0], t[1], (run * 180) / Math.PI) }]);
    attachBot(mods, botMap, s.O, { move: false, seed: 7000 + k });
    s.waitFight();
    const bots = [s.O];
    const tid = s.seat(s.T).id;
    s.T.ctrl.forward = true;
    s.T.ctrl.walk = walk;
    let first = null;
    let ok = false;
    for (let w = 0; w < 240; w++) {
      if (w > 120) s.T.ctrl.forward = false;
      tick(s, bots);
      const pc = s.O.bot.pc;
      if (first === null && pc.heard.some((h) => h.kind === "step")) first = pc.tick;
      if (first !== null && pc.tick - first <= 120 && !ok) {
        const o = s.seat(s.O).game.player;
        const want = bearing([o.x, o.y], [s.pos(s.T).x, s.pos(s.T).y]);
        if (Math.abs(wrap(o.yaw - want)) <= rad(45)) ok = true;
      }
    }
    if (s.O.steps.some((x) => x[0] === tid)) stepped++;
    if (first !== null) {
      heardTrials++;
      heardAny++;
      if (ok) turned++;
      else fails.push({ k, t });
    }
  }
  settle(sceneJ);
  return { heardTrials, stepped, turned, heardAny, fails };
}
scenes.hear = hearTrials(HEAR_TRIALS, false, 91);
console.log(`장면 등 뒤 발소리 (${plaza.map((v) => v.toFixed(1))}): ${HEAR_TRIALS}번 가운데 발소리가 난 판 ${scenes.hear.stepped}, 들은 판 ${scenes.hear.heardTrials}, 2초 안 45도 안으로 돌아본 판 ${scenes.hear.turned}`);
scenes.shift = hearTrials(HEAR_TRIALS, true, 92);
console.log(`장면 등 뒤 Shift 걷기: ${HEAR_TRIALS}번 가운데 발소리가 난 판 ${scenes.shift.stepped}, 들은 판 ${scenes.shift.heardAny} (발소리가 나지 않으니 둘 다 0 이어야)`);
marks.push({ kind: "장면", name: "등 뒤 발소리", at: plaza });
settle(sceneJ);

// ------------------------------------------------------------ 봇 대 봇 (워커)

const t0 = performance.now();
const per = Math.ceil(ROUNDS / WORKERS);
const results = await Promise.all(
  Array.from({ length: WORKERS }, (_, w) => {
    const rounds = Math.min(per, ROUNDS - per * w);
    if (rounds <= 0) return null;
    return new Promise((res, rej) => {
      // 워커마다 힙 상한 (2026-11-22 5-13: 상한이 없으면 V8 이 쓰레기를 늦게 치우며 워커 여덟이 함께 힙을 키워, 1,000라운드 판이 이 맥 (16GB) 에서
      // 13GB 남짓까지 가 메모리 부족으로 세워졌다. 셈과 결과에는 닿지 않는다. docs/하네스.md 52.2 '메모리')
      const wk = new Worker(new URL("./botsensework.mjs", import.meta.url), { workerData: { root: SRC, docsRoot: ROOT, rounds, seed: 9100 + w, trace: w === 0 }, resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB } });
      wk.on("message", res);
      wk.on("error", rej);
      wk.on("exit", (c) => c && rej(new Error(`워커 ${w} 종료 코드 ${c}`)));
    });
  }),
).then((r) => r.filter(Boolean));
const vs = { rounds: 0, ticks: 0, worldMs: 0, seen: 0, through: 0, outside: 0, flash: 0, streaks: 0, missed: 0, heard: 0, silent: 0, dirOff: 0, memOff: 0, memEvents: 0, memAfter: 0 };
const hist = new Float64Array(results[0].hist.length);
for (const r of results) {
  vs.rounds += r.rounds;
  vs.ticks += r.ticks;
  vs.worldMs += r.worldMs;
  for (const [k, v] of Object.entries(r.J)) vs[k] = k === "dirOff" || k === "memOff" ? Math.max(vs[k], v) : vs[k] + v;
  r.hist.forEach((c, i) => (hist[i] += c));
}
const wall = (performance.now() - t0) / 1000;
const pctHist = (p) => {
  const total = hist.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < hist.length; i++) if ((acc += hist[i]) >= (p / 100) * total) return (i + 1) * 0.005;
  return Infinity;
};
console.log(`봇 대 봇: ${vs.rounds}라운드, ${vs.ticks.toLocaleString()}틱 (워커 ${results.length}, ${wall.toFixed(0)}초). 본 일 ${vs.seen.toLocaleString()} (벽 너머 ${vs.through}, 시야 밖 ${vs.outside}), 보이는 토막 ${vs.streaks.toLocaleString()} (놓침 ${vs.missed}), 들은 소리 ${vs.heard.toLocaleString()} (크기 0 ${vs.silent}, 방향 어림이 가장 많이 어긋난 것 ${((vs.dirOff * 180) / Math.PI).toFixed(1)}도), 기억 ${vs.memEvents.toLocaleString()}번 (어긋남 가장 큰 ${vs.memOff}틱, 잊은 뒤 앎 ${vs.memAfter}). 감각 셈 한 틱 가운데 ${pctHist(50).toFixed(3)}ms, 99번째 ${pctHist(99).toFixed(3)}ms, 세상 만들기 평균 ${(vs.worldMs / vs.ticks).toFixed(3)}ms`);

// 감각 셈 시간: 워커가 다 끝난 뒤 새 워커 하나가 혼자, 깨끗한 힙에서 봇 열 방 하나를 두 라운드 (재는 법 고침 2026-11-12, 금은 그대로.
// 처음 판은 워커 여덟이 함께 도는 동안 재어 99번째 3.34ms, 그다음 판은 장면 판의 기록이 쌓인 이 스레드에서 재어 2.09ms 였다.
// 따로 돌린 스크립트로는 0.15 ~ 0.20ms. 둘 다 이 맥의 CPU 나 쓰레기 치우기를 나눠 쓴 값이라, 함께 돈 값은 참고로만 적는다)
const alone = await new Promise((res, rej) => {
  const wk = new Worker(new URL("./botsensework.mjs", import.meta.url), { workerData: { root: SRC, docsRoot: ROOT, seed: 9900, timing: 2 * 7980 } });
  wk.on("message", res);
  wk.on("error", rej);
});
alone.load = loadavg()[0];
console.log(`감각 셈 시간 (혼자, 봇 열 방 하나 ${alone.ticks.toLocaleString()}틱): 가운데 ${alone.p50.toFixed(3)}ms, 99번째 ${alone.p99.toFixed(3)}ms, 가장 느린 ${alone.max.toFixed(3)}ms (그때 이 맥의 부하 평균 ${alone.load.toFixed(1)}, 코어 ${cpus().length})`);

// ------------------------------------------------------------ 판정

const S = sceneJ;
const sceneSense = [...senseTimes].sort((a, b) => a - b);
console.log(`장면 판 정답 견주기: 본 일 ${S.seen} (벽 너머 ${S.through}, 시야 밖 ${S.outside}, 섬광 ${S.flash}), 보이는 토막 ${S.streaks} (놓침 ${S.missed}), 들은 소리 ${S.heard} (크기 0 ${S.silent}), 기억 ${S.memEvents}번 (어긋남 ${S.memOff}틱, 잊은 뒤 앎 ${S.memAfter})`);
check("see_through", vs.through + 0, "", String, `봇 대 봇 본 일 ${vs.seen.toLocaleString()}, 장면 ${S.through}`);
check("see_outside", vs.outside + S.outside + scenes.fov.sawOut, "", String, `봇 대 봇 ${vs.outside}, 장면 ${S.outside}`);
const streaks = vs.streaks + S.streaks;
check("see_miss", streaks ? ((vs.missed + S.missed) / streaks) * 100 : NaN, "%", (v) => v.toFixed(3), `토막 ${streaks.toLocaleString()} 가운데 ${vs.missed + S.missed}`);
check("hear_silent", vs.silent + S.silent, "", String, `들은 소리 ${(vs.heard + S.heard).toLocaleString()}`);
check("hear_turn", scenes.hear.heardTrials ? (scenes.hear.turned / scenes.hear.heardTrials) * 100 : NaN, "%", (v) => v.toFixed(1), `들은 판 ${scenes.hear.heardTrials} / ${HEAR_TRIALS}`);
check("mem_off", Math.max(vs.memOff, S.memOff, Math.abs(scenes.wall.held - M)), "틱", String, `장면 ${scenes.wall.held} / ${M}, 봇 대 봇 ${vs.memEvents.toLocaleString()}번`);
check("mem_after", vs.memAfter + S.memAfter + scenes.wall.after, "", String);
check("flash_seen", vs.flash + S.flash + scenes.flash.seenWhite, "", String, `하얀 틱 ${scenes.flash.white}`);
check("sense_p99_ms", alone.p99, "ms", (v) => v.toFixed(3), `혼자 ${alone.ticks.toLocaleString()}틱, 부하 평균 ${alone.load.toFixed(1)}. 워커 ${results.length} 와 함께는 ${pctHist(99).toFixed(3)}ms`);
rows.push([diffs.length ? "×" : "○", "(더함) 감각 수치 표와 코드 다른 것", String(diffs.length), "0"]);
if (diffs.length) failed++;

// ------------------------------------------------------------ 그림

const vsTrace = results[0].trace ?? [];
const svgs = { 장면: drawSvg("장면 판", S.trace, S.bad, marks), 봇대봇: drawSvg(`봇 대 봇 ${vs.rounds}라운드 판, 워커 0 의 첫 라운드`, vsTrace, results.flatMap((r) => r.bad), []) };
for (const [k, svg] of Object.entries(svgs)) writeFileSync(join(OUT, `봇감각_${k}.svg`), svg);
if (!flag("--no-png")) {
  const { browser, page } = await launch();
  for (const [k, svg] of Object.entries(svgs)) {
    const [w, h] = svg.match(/width="(\d+)" height="(\d+)"/).slice(1).map(Number);
    await page.setViewportSize({ width: w, height: h });
    await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
    await page.screenshot({ path: join(OUT, `봇감각_${k}.png`) });
    if (flag("--doc")) await page.screenshot({ path: join(ROOT, "docs", "실제화면", `봇감각_${k}_${LABEL}.png`) });
  }
  await browser.close();
}
finish({ scenes, vs, alone, sharedP99: pctHist(99), scene: { seen: S.seen, through: S.through, outside: S.outside, flash: S.flash, streaks: S.streaks, missed: S.missed, heard: S.heard, silent: S.silent, memOff: S.memOff, memAfter: S.memAfter }, bad: [...S.bad, ...results.flatMap((r) => r.bad)].slice(0, 400), wallSeconds: wall, diffs });

function drawSvg(title, trace, bad, marks) {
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
  for (let v = 0; v <= W; v += 5) out.push(`<line x1="${X(v)}" y1="${Y(0)}" x2="${X(v)}" y2="${Y(H)}" stroke="#000" stroke-opacity="0.07"/>`);
  for (let v = 0; v <= H; v += 5) out.push(`<line x1="${X(0)}" y1="${Y(v)}" x2="${X(W)}" y2="${Y(v)}" stroke="#000" stroke-opacity="0.07"/>`);
  const col = { wolf: "#1f5fa8", tiger: "#b5442b" };
  // 본 선 (10 개마다 하나), 들은 소리 (어림한 방향과 거리), 길
  let n = 0;
  for (const x of trace) {
    if (n++ % 10 !== 0) continue;
    for (const [sx, sy] of x.seen) out.push(`<line x1="${X(x.x)}" y1="${Y(x.y)}" x2="${X(sx)}" y2="${Y(sy)}" stroke="#2e7d32" stroke-opacity="0.35"/>`);
    for (const [dir, band] of x.heard) {
      const len = band === "near" ? 4 : band === "mid" ? 12 : 22;
      out.push(`<line x1="${X(x.x)}" y1="${Y(x.y)}" x2="${X(x.x - Math.sin(dir) * len)}" y2="${Y(x.y + Math.cos(dir) * len)}" stroke="#1565c0" stroke-opacity="0.5" stroke-dasharray="3 2"/>`);
    }
  }
  for (const x of trace) out.push(`<circle cx="${X(x.x)}" cy="${Y(x.y)}" r="1.4" fill="${col[x.team] ?? "#333"}"/>`);
  for (const m of marks) {
    if (m.kind === "연기") out.push(`<circle cx="${X(m.at[0])}" cy="${Y(m.at[1])}" r="${3 * Sx}" fill="#9e9e9e" fill-opacity="0.4"/>`);
    else if (m.kind === "섬광") out.push(`<circle cx="${X(m.at[0])}" cy="${Y(m.at[1])}" r="8" fill="#fdd835" stroke="#f57f17"/>`);
    else out.push(`<text x="${Number(X(m.at[0])) + 6}" y="${Number(Y(m.at[1])) - 6}" fill="#333">${m.name}</text>`);
  }
  for (const b of bad.slice(0, 300)) {
    out.push(`<circle cx="${X(b.at[0])}" cy="${Y(b.at[1])}" r="5" fill="none" stroke="#e53935" stroke-width="2"/>`);
    if (b.to) out.push(`<line x1="${X(b.at[0])}" y1="${Y(b.at[1])}" x2="${X(b.to[0])}" y2="${Y(b.to[1])}" stroke="#e53935"/>`);
  }
  const px = W * Sx + 2 * Pd + 10;
  let py = Pd + 10;
  const line = (t, color = "#222", size = 12) => {
    out.push(`<text x="${px}" y="${py}" fill="${color}" font-size="${size}">${t.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`);
    py += size + 6;
  };
  line(`봇의 감각: ${title} (${LABEL})`, "#222", 16);
  py += 6;
  for (const [ok, name, v, g] of rows) {
    line(`${ok} ${name}`, ok === "○" ? "#2e7d32" : "#c62828", 11);
    line(`   ${v}  (금 ${g})`, "#444", 11);
  }
  py += 6;
  line("점: 봇이 간 길 (청랑 파랑, 적호 빨강)", "#555", 11);
  line("초록 선: 본 상대까지, 파란 점선: 들은 소리 (어림한 방향과 거리), 둘 다 열에 하나", "#555", 11);
  line("회색 원: 연기, 노란 원: 섬광, 빨간 원: 걸린 일", "#555", 11);
  out.push("</svg>");
  return out.join("\n");
}
