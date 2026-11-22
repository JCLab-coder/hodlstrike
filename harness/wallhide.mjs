// 벽 너머 정보 막기 (기획서 5-8, docs/하네스.md 56장). 금은 docs/봇.md 3.12 의 막기 목표 표, 수치는 막기 수치 표 (재기 전에 정함).
//  1) 봇 대 봇 (가상 시계, 워커 여덟, wallhidework.mjs): 보낸 상대 자리가 넓힌 눈에서 막혔는가, 소식 그대로, 막힌 상대의 발소리,
//     설치 해체 소리의 자리, 구경, 받는 양. 그리고 새 워커 하나가 혼자 막기 셈의 시간
//  2) 튀어나옴 (실제 서버 프로세스, 시험 자리 길, 중계로 왕복 100ms 흔들림 30ms): 모퉁이를 돌아 나오는 상대 200번, 모퉁이에서 내미는
//     받는 사람 200번. 받는 사람이 그린 장마다 그 눈에서 상대가 보이는데 그리지 않은 장이 있는 번
//
//   cd harness && npm run wallhide                              # 모두 (봇 대 봇 1,000라운드, 편 마무리, 20분쯤)
//   cd harness && npm run wallhide -- --rounds 80               # 짧게 (고치는 동안, 커밋 전)
//   cd harness && npm run wallhide -- --head --label 고치기전   # git HEAD 를 베낀 사본의 shared 와 server 로
//   cd harness && npm run wallhide -- --wrong nowiden           # 일부러 틀린 판: 넓힘 없이 지금 눈 하나로 거르는 사본
//   cd harness && npm run wallhide -- --wrong sound             # 일부러 틀린 판: 막힌 상대의 발소리, 총소리, 수류탄 터짐도 빼는 사본
//   cd harness && npm run wallhide -- --wrong spec              # 일부러 틀린 판: 구경하는 사람을 제 눈으로 거르는 사본
//   cd harness && npm run wallhide -- --wrong noat              # 일부러 틀린 판: round 의 설치 해체에 자리를 싣지 않는 사본
//   --only virtual | peek, --events 200 (튀어나옴 종류마다), --perf-ticks 20000

import { execSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
import { startRelayWorker } from "./relayworker.mjs";
import { bodyPoints, mulberry, rayBlockedOf, readSightTables, seenFrom, wideEyes, windowOf } from "./wallhidelib.mjs";

// 워커마다 힙 상한 (MB). 상한이 없으면 V8 이 쓰레기를 늦게 치우며 워커 여덟이 함께 힙을 키워, 이 맥 (16GB) 에서 다른 일과 함께 돌 때
// 메모리가 모자랐다 (2026-11-23 5-13, docs/하네스.md 52.2 '메모리'). 셈과 결과에는 닿지 않는다
const WORKER_HEAP_MB = 768;
const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const WRONG = opt("--wrong", null);
const HEAD = args.includes("--head");
const ONLY = opt("--only", null);
const ROUNDS = Number(opt("--rounds", 1000));
const EVENTS = Number(opt("--events", 200));
const PERF_TICKS = Number(opt("--perf-ticks", 20000));
const WORKERS = Number(opt("--workers", 8));
const LABEL = opt("--label", WRONG ? `일부러틀린판_${WRONG}` : HEAD ? "고치기전" : "지금");
const out = join(makeOutDir("wallhide"), LABEL);
mkdirSync(out, { recursive: true });
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const { params: P, gold: GOLD } = readSightTables(ROOT);
const rows = [];
const row = (key, value, ok, name = GOLD[key]?.name ?? key) => {
  const g = GOLD[key];
  const gold = g ? [g.min != null ? `${g.min} 이상` : null, g.max != null ? `${g.max} 이하` : null].filter(Boolean).join(", ") : "참고";
  rows.push({ key, name, value: String(value), gold, ok });
};
const within = (key, v) => v != null && Number.isFinite(v) && (GOLD[key].min == null || v >= GOLD[key].min) && (GOLD[key].max == null || v <= GOLD[key].max);

// ------------------------------------------------------------ 재는 사본 (지금 판, HEAD, 일부러 틀린 판)

let SRC = resolve(opt("--root", ROOT));
const copyTo = (dst) => {
  for (const d of ["shared", "server/src", "maps"]) cpSync(join(SRC, d), join(dst, d), { recursive: true });
  cpSync(join(SRC, "server", "package.json"), join(dst, "server", "package.json"));
  symlinkSync(join(ROOT, "server", "node_modules"), join(dst, "server", "node_modules"));
};
if (HEAD) {
  const dst = join(out, "사본");
  mkdirSync(dst, { recursive: true });
  execSync(`git -C "${ROOT}" archive HEAD shared server/src server/package.json maps | tar -x -C "${dst}"`);
  symlinkSync(join(ROOT, "server", "node_modules"), join(dst, "server", "node_modules"));
  SRC = dst;
  log(`HEAD (${execSync(`git -C "${ROOT}" rev-parse --short HEAD`).toString().trim()}) 를 베낀 사본으로 잰다`);
}
if (WRONG) {
  const dst = join(out, "사본");
  copyTo(dst);
  const swap = (rel, from, to) => {
    const f = join(dst, rel);
    const s = readFileSync(f, "utf8");
    if (!s.includes(from)) throw new Error(`바꿀 곳을 찾지 못했다 (${rel})`);
    writeFileSync(f, s.replace(from, to));
  };
  if (WRONG === "nowiden") swap("shared/net/sight.js", "export function wideEyes(m, p, eye, radius) {\n", "export function wideEyes(m, p, eye, radius) {\n  return singleEye(eye); // 일부러 틀린 판: 넓힘 없이 지금 눈 하나\n");
  else if (WRONG === "sound") {
    const keep = "(room.seats.get(s[0])?.team === seat.team || others.some((o) => o[0] === s[0]))";
    swap("server/src/room.js", "steps: room.steps.filter((s) => s[0] !== seat.id) };", `steps: room.steps.filter((s) => s[0] !== seat.id && ${keep}) };`);
    swap("server/src/room.js", "const shots = room.shots.filter((s) => s[0] !== seat.id);", `const shots = room.shots.filter((s) => s[0] !== seat.id && ${keep});`);
    swap("server/src/room.js", "const bursts = room.bursts.filter((s) => s[0] !== seat.id);", `const bursts = room.bursts.filter((s) => s[0] !== seat.id && ${keep});`);
  } else if (WRONG === "noat") swap("server/src/room.js", "    if (p) w.at = [cm(p.x), cm(p.y), cm(p.z)];", "    if (false) w.at = null;");
  else if (WRONG === "spec") swap("server/src/room.js", "  if (room.match && g.health.dead) {\n    let target = null;", "  if (false) {\n    let target = null;");
  else throw new Error(`모르는 --wrong ${WRONG}`);
  SRC = dst;
  log(`일부러 틀린 사본 (${WRONG}): ${relative(ROOT, dst)}`);
}
const imp = (rel) => import(pathToFileURL(join(SRC, rel)).href);
const record = { label: LABEL, root: relative(ROOT, SRC) || ".", wrong: WRONG, head: HEAD, params: P };

// 수치 표와 코드 (있으면)
if (existsSync(join(SRC, "shared", "net", "sight.js"))) {
  const { SIGHT } = await imp("shared/net/sight.js");
  const diff = Object.keys(P).filter((k) => JSON.stringify(P[k]) !== JSON.stringify(SIGHT[k]));
  row("table", diff.length ? `${diff.length} (${diff.map((k) => `${k}: 표 ${JSON.stringify(P[k])}, 코드 ${JSON.stringify(SIGHT[k])}`).join("; ")})` : "0", diff.length === 0, "막기 수치 표와 코드(shared/net/sight.js 의 SIGHT)가 다른 것 (0)");
} else row("table", "못 잼 (shared/net/sight.js 가 없다)", false, "막기 수치 표와 코드(shared/net/sight.js 의 SIGHT)가 다른 것 (0)");

// ------------------------------------------------------------ 1) 봇 대 봇 (가상 시계)

function runWorker(data, cap = true) {
  return new Promise((res, rej) => {
    const w = new Worker(new URL("./wallhidework.mjs", import.meta.url), { workerData: data, ...(cap ? { resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB } } : {}) });
    w.on("message", res);
    w.on("error", rej);
    w.on("exit", (c) => c && rej(new Error(`워커가 ${c} 로 끝났다`)));
  });
}

if (ONLY !== "peek") {
  const per = Math.ceil(ROUNDS / WORKERS);
  log(`봇 대 봇 ${per * WORKERS}라운드 (워커 ${WORKERS} × ${per})`);
  const res = await Promise.all(Array.from({ length: WORKERS }, (_, k) => runWorker({ root: SRC, rounds: per, seed: 9800 + k, P, bytesRounds: 10 })));
  const sum = (k) => res.reduce((s, r) => s + r.C[k], 0);
  const rounds = res.reduce((s, r) => s + r.rounds, 0);
  const ticks = res.reduce((s, r) => s + r.ticks, 0);
  record.virtual = { rounds, ticks, C: Object.fromEntries(Object.keys(res[0].C).filter((k) => k !== "newsDiffKinds").map((k) => [k, sum(k)])), newsKinds: res.reduce((a, r) => { for (const [k, v] of Object.entries(r.C.newsDiffKinds)) a[k] = (a[k] ?? 0) + v; return a; }, {}), bad: res.flatMap((r) => r.bad.sentHidden).slice(0, 30), badNews: res.flatMap((r) => r.bad.news).slice(0, 20), badBomb: res.flatMap((r) => r.bad.bomb).slice(0, 20), badSpec: res.flatMap((r) => r.bad.spec).slice(0, 20), records: res.map((r) => r.records) };
  const V = record.virtual.C;
  log(`봇 대 봇 끝: ${rounds}라운드 ${ticks}틱, snap ${V.snaps}`);
  const share = V.opp ? ((V.culled / V.opp) * 100).toFixed(1) : "-";
  row("sent_hidden", `${V.sentHidden}${V.capped ? ` 넘게 (워커 ${V.capped} 개가 1,000 에서 재기를 멈춤)` : ""} (보낸 상대 자리 ${V.sent}, 그 가운데 넓힌 눈에서 막힌 것 ${V.hiddenAny}, 상대 자리를 뺀 몫 ${share}%, ${rounds}라운드 snap ${V.snaps})`, rounds >= ROUNDS && within("sent_hidden", V.sentHidden));
  const stepPct = V.stepTotal ? (V.stepSame / V.stepTotal) * 100 : null;
  row("step_same", V.stepTotal >= 100 ? `${stepPct.toFixed(2)}% (${V.stepSame} / ${V.stepTotal})` : `못 잼 (막힌 상대의 20m 안 발소리 ${V.stepTotal}, 100 넘게 있어야 잰 것)`, V.stepTotal >= 100 && within("step_same", stepPct));
  row("news_diff", `${V.newsDiff} / ${V.snaps}${V.newsDiff ? ` (${Object.entries(record.virtual.newsKinds).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}`, within("news_diff", V.newsDiff));
  row("bomb_sound", V.bombTotal ? `${V.bombMiss} / ${V.bombTotal}` : "못 잼 (설치 해체 소리가 없었다)", V.bombTotal > 0 && within("bomb_sound", V.bombMiss));
  row("spec_diff", V.specChecks ? `${V.specDiff} / ${V.specChecks}` : "못 잼 (구경한 snap 이 없었다)", V.specChecks > 0 && within("spec_diff", V.specDiff));
  const kb = Math.max(...res.map((r) => r.maxBytes)) / 1024;
  row("recv_kb", `${kb.toFixed(1)}KB (워커마다 앞 10라운드, 자리 열)`, within("recv_kb", kb));
  log(`막기 셈 시간 (워커 하나, ${PERF_TICKS}틱)`);
  const perf = (await runWorker({ root: SRC, seed: 9900, P, perfOnly: PERF_TICKS }, false)).perf; // 시간을 재는 워커는 힙 상한 없이 (쓰레기 치우기 때가 시간에 끼지 않게)
  record.perf = perf;
  row("sight_p99_ms", perf.measured ? `${perf.p99.toFixed(3)}ms (가운데값 ${perf.p50.toFixed(3)}, 가장 큰 ${perf.max.toFixed(2)}ms, 봇 열 모두 사람처럼, 방 한 틱 99번째 ${perf.tickP99.toFixed(2)}ms)` : `못 잼 (서버가 막기 셈 시간을 적지 않는다, 방 한 틱 99번째 ${perf.tickP99.toFixed(2)}ms)`, perf.measured > 0 && within("sight_p99_ms", perf.p99));
}

// ------------------------------------------------------------ 2) 튀어나옴 (실제 서버, 중계)

if (ONLY !== "virtual") await peekPart();

async function peekPart() {
  const PLAN = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
  const protocol = await imp("shared/net/protocol.js");
  const { createInterp } = await imp("shared/net/interp.js");
  const { createPredictor } = await imp("shared/net/predict.js");
  const { eyePosition } = await imp("shared/sim/game.js");
  const { bodyHeight } = await imp("shared/sim/player.js");
  const COL = await imp("shared/sim/collision.js");
  const RAY = await imp("shared/sim/raycast.js");
  const MAP = await imp("shared/bot/map.js");
  const BOXES = COL.buildColliders(PLAN);
  const blocked = rayBlockedOf(COL, RAY, BOXES);
  const botMap = MAP.buildBotMap(PLAN);
  const walk = (a, b) => MAP.walkable(botMap, a, b);

  // 모퉁이 고르기: 움직이는 사람이 S 에서 E 로 3.2m 곧게 간다. 처음(S)에는 넓힌 눈(왕복 200ms 의 R)에서도 숨고, 끝(E)에는 몸 세 점이 모두 보인다
  const R_SEL = windowOf(P, 200).R;
  const feet = (x, y) => ({ x, y, z: 0 });
  const eyeAt = (x, y) => [x, y, 1.7];
  function corners(kind, n, seed) {
    const rng = mulberry(seed);
    const list = [];
    for (let k = 0; k < 400000 && list.length < n; k++) {
      const S = MAP.randomSpot(botMap, rng);
      const O = MAP.randomSpot(botMap, rng);
      if (!S || !O) continue;
      const a = rng() * 2 * Math.PI;
      const E = [S[0] + Math.cos(a) * 3.2, S[1] + Math.sin(a) * 3.2];
      const dO = Math.hypot(O[0] - E[0], O[1] - E[1]);
      if (dO < 5 || dO > 18 || !walk(S, E) || list.some((c) => Math.hypot(c.E[0] - E[0], c.E[1] - E[1]) < 6)) continue;
      const bodyAt = (x, y) => bodyPoints(P, feet(x, y), 1.8);
      if (kind === "emerge") {
        // 받는 사람 A 는 O 에 서 있고, 상대 B 가 S 에서 E 로
        if (seenFrom(wideEyes(P, feet(...O), eyeAt(...O), R_SEL, walk), bodyAt(...S), blocked)) continue;
        if (!bodyAt(...E).every((t) => !blocked(eyeAt(...O), t))) continue;
      } else {
        // 상대 B 는 O 에 서 있고, 받는 사람 A 가 S 에서 E 로
        if (seenFrom(wideEyes(P, feet(...S), eyeAt(...S), R_SEL, walk), bodyAt(...O), blocked)) continue;
        if (!bodyAt(...O).every((t) => !blocked(eyeAt(...E), t))) continue;
      }
      list.push({ S, E, O });
    }
    return list;
  }

  const STATS = join(out, "서버기록.jsonl");
  writeFileSync(STATS, "");
  const server = spawn(process.execPath, [...TEST_SEAT, join(SRC, "server", "src", "main.js"), "--stats", STATS], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 30초 안에 듣기 시작하지 않았다")), 30_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
    server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
  });
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  relay.set({ delay: 50, jitter: 30 }); // 왕복 100ms, 방향마다 0 ~ 30ms 흔들림
  const url = `ws://127.0.0.1:${relay.port}/ws`;

  const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
  const players = [];
  function player(name, where) {
    const b = { name, welcome: null, error: null, seq: 0, closed: false, view: createInterp(), pred: null, truth: new Map(), goal: null, look: null, rec: null };
    const ws = new WebSocket(url);
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name, ...where }));
    ws.onerror = () => {};
    ws.onclose = () => (b.closed = true);
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.t === "welcome" && !b.pred) (b.welcome = msg), (b.pred = createPredictor({ plan: PLAN, welcome: msg }));
      else if (msg.t === "error") b.error = msg;
      else if (msg.t === "ping") ws.send(JSON.stringify({ t: "pong", n: msg.n }));
      else if (msg.t === "snap" && b.pred) {
        b.pred.onSnap(msg);
        b.off = msg.tick - msg.rt; // 내 판 틱 - 방 시각
        const p = b.pred.confirmed.player;
        b.truth.set(msg.rt, { x: p.x, y: p.y, z: p.z, h: bodyHeight(p) });
        b.view.push(msg, performance.now());
      }
    };
    b.tick = (now) => {
      if (!b.pred || ws.readyState !== WebSocket.OPEN) return;
      const s = b.view.sample(now);
      const p = b.pred.game.player;
      if (b.rec) b.rec.frames.push({ r: s ? s.rt : null, has: !!s?.others.has(b.rec.other), eye: eyePosition(p), lead: s && b.off != null ? b.pred.game.tick - b.off - s.rt : null });
      let keys = {};
      let yaw = p.yaw;
      if (b.goal) {
        const d = Math.hypot(b.goal[0] - p.x, b.goal[1] - p.y);
        yaw = Math.atan2(-(b.goal[0] - p.x), b.goal[1] - p.y);
        if (d > 0.05) keys = { forward: true };
        b.arrived = d <= 0.08;
      } else if (b.look) yaw = Math.atan2(-(b.look[0] - p.x), b.look[1] - p.y);
      const input = { ...NEUTRAL, ...keys, yaw, pitch: 0 };
      const seq = b.seq++;
      b.pred.local(seq, input);
      ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input), ...(s ? { vt: s.at ?? s.rt } : {}) }));
    };
    b.close = () => ws.close();
    players.push(b);
    return b;
  }
  let pumpStart = 0;
  let ticks = 0;
  const pump = setInterval(() => {
    const now = performance.now();
    if (!pumpStart) pumpStart = now;
    const due = Math.floor(((now - pumpStart) / 1000) * 60);
    while (ticks < due) {
      ticks += 1;
      for (const b of players) if (!b.closed) b.tick(now);
    }
  }, 4);
  onShutdown(() => clearInterval(pump));
  const until = async (cond, ms) => {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      if (cond()) return true;
      await wait(10);
    }
    return false;
  };
  const yawDeg = (a, b) => ((Math.atan2(-(b[0] - a[0]), b[1] - a[1]) * 180) / Math.PI).toFixed(1);

  // 한 모퉁이: A 는 받는 사람, B 는 상대. emerge 는 B 가 S → E, peek 은 A 가 S → E
  async function corner(kind, c, cycles) {
    const aAt = kind === "emerge" ? c.O : c.S;
    const bAt = kind === "emerge" ? c.S : c.O;
    const A = player("A", { create: true, spawn: `at:${aAt[0]},${aAt[1]},${yawDeg(aAt, kind === "emerge" ? c.E : c.O)}` });
    if (!(await until(() => A.welcome || A.error, 8000)) || A.error) return { error: `A 들어가기 ${A.error?.code ?? "시간"}` };
    const B = player("B", { room: A.welcome.room, spawn: `at:${bAt[0]},${bAt[1]},${yawDeg(bAt, kind === "emerge" ? c.E : c.S)}` });
    if (!(await until(() => B.welcome || B.error, 8000)) || B.error) return { error: `B 들어가기 ${B.error?.code ?? "시간"}` };
    if (A.welcome.team === B.welcome.team) return { error: "같은 팀" };
    await until(() => A.view.sample(performance.now()) && B.truth.size > 4, 8000);
    await wait(800);
    const mover = kind === "emerge" ? B : A;
    A.look = kind === "emerge" ? c.E : c.O;
    B.look = kind === "emerge" ? null : aAt;
    const evs = [];
    for (let i = 0; i < cycles; i++) {
      const ev = { kind, corner: c, i, other: B.welcome.id, frames: [] };
      A.rec = ev;
      mover.arrived = false;
      mover.goal = c.E;
      await until(() => mover.arrived, 2500);
      mover.goal = null;
      await wait(700);
      A.rec = null;
      evs.push(ev);
      mover.arrived = false;
      mover.goal = c.S;
      await until(() => mover.arrived, 2500);
      mover.goal = null;
      await wait(900);
    }
    await wait(500);
    // 셈: 장마다 그 장이 그린 방 시각의 B 서버 자리 (B 가 서버 입력 차례대로 돌린 판, snap 마다)를 A 의 그 장 눈에서
    const res = [];
    for (const ev of evs) {
      let late = 0;
      let vis = 0;
      let miss = 0;
      let firstLate = null;
      for (const f of ev.frames) {
        if (f.r == null) continue;
        const k0 = Math.floor(f.r / 2) * 2;
        const t0 = B.truth.get(k0);
        const t1 = B.truth.get(k0 + 2) ?? (f.r === k0 ? t0 : null);
        if (!t0 || !t1) {
          miss++;
          continue;
        }
        const w = (f.r - k0) / 2;
        const q = { x: t0.x + (t1.x - t0.x) * w, y: t0.y + (t1.y - t0.y) * w, z: t0.z + (t1.z - t0.z) * w };
        const seen = seenFrom([f.eye], bodyPoints(P, q, t0.h), blocked);
        if (seen) vis++;
        if (seen && !f.has) (late++, firstLate ??= { r: +f.r.toFixed(2), lead: f.lead == null ? null : +f.lead.toFixed(1), eye: f.eye.map((v) => +v.toFixed(2)), at: [q.x, q.y].map((v) => +v.toFixed(2)) });
      }
      const engaged = ev.frames.slice(0, 5).every((f) => !f.has);
      const leads = ev.frames.map((f) => f.lead).filter((v) => v != null).sort((a, b) => a - b);
      res.push({ i: ev.i, frames: ev.frames.length, vis, late, miss, engaged, firstLate, leadMid: leads[leads.length >> 1] ?? null, leadMax: leads.at(-1) ?? null });
    }
    A.close();
    B.close();
    return { res, ping: null };
  }

  const out2 = {};
  for (const kind of ["emerge", "peek"]) {
    const PAIRS = 10;
    const list = corners(kind, PAIRS, kind === "emerge" ? 5801 : 5802);
    const cycles = Math.ceil((EVENTS * 1.2) / Math.max(1, list.length));
    log(`튀어나옴 ${kind === "emerge" ? "상대가 나옴" : "받는 사람이 내밈"}: 모퉁이 ${list.length}, 모퉁이마다 ${cycles}번`);
    const done = await Promise.all(list.map((c) => corner(kind, c, cycles)));
    const errors = done.filter((d) => d.error).map((d) => d.error);
    const evs = done.flatMap((d) => d.res ?? []);
    const valid = evs.filter((e) => e.vis > 0 && e.miss < e.frames / 2);
    const counted = valid.slice(0, Math.max(EVENTS, valid.length));
    const lateEv = counted.filter((e) => e.late > 0);
    const engaged = counted.filter((e) => e.engaged).length;
    out2[kind] = { corners: list, errors, events: evs.length, valid: valid.length, late: lateEv.length, lateFrames: lateEv.reduce((s, e) => s + e.late, 0), engaged, samples: lateEv.slice(0, 10) };
    const key = kind === "emerge" ? "late_emerge" : "late_peek";
    row(key, `${lateEv.length} / ${counted.length}번 (늦게 그린 장 ${out2[kind].lateFrames}, 상대 자리가 빠진 채 시작한 번 ${engaged}, 모퉁이 ${list.length}${errors.length ? `, 오류 ${errors.join(",")}` : ""})`, counted.length >= EVENTS && within(key, lateEv.length));
  }
  record.peek = out2;
  clearInterval(pump);
  for (const b of players) b.close();
  await relay.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}

writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
