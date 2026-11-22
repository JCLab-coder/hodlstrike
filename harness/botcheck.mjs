// 봇 검증 (기획서 5-5, docs/하네스.md 52.6). 금은 docs/봇.md 3.6 의 '봇 검증 목표' 표, 기준판과 나빠짐 금은 3.7 의 '봇 기준판' 표.
//  ① 봇 대 봇 2,000라운드 두 번 (워커 여덟, 씨앗 9700 ~ 9707, 서버의 봇 자리): 벽시계, 라운드 기록 해시가 같은가, 숫자 표, 기준판과 견줌
//  ② 일부러 나쁘게 만든 봇 셋 (작업 사본을 harness-output 에 베끼고 한 곳만 바꾼다): 저마다 그 줄이 떨어지는가
//  ③ 경로 기록 그림: 첫 판의 앞 1,000라운드 봇 자리를 평면도 위에 (지도 밖 점, 29장의 그림 확인)
//  ④ 성능: 새 워커 하나가 혼자 봇 열 방을 20,000틱 (한 틱, 봇 한 명 한 틱의 99번째 백분위)
// 셈은 기획서 5-5 의 '정한 것'.
//
//   cd harness && npm run botcheck                                  # 모두 (10 ~ 20분)
//   cd harness && npm run botcheck -- --rounds 400 --runs 1         # 짧게 (고치는 동안. 기준판, 되풀이 줄은 2,000라운드에서만)
//   cd harness && npm run botcheck -- --root <작업 사본> --label 고치기전
//   cd harness && npm run botcheck -- --write-base                  # 이 판을 기준판으로 docs/봇.md 3.7 에 적는다 (저자가 받아들인 판만)

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadavg } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { exitWith, ffmpegSync, launch, makeOutDir, ROOT, table } from "./lib.mjs";

// 워커마다 힙 상한 (MB). 상한이 없으면 V8 이 쓰레기를 늦게 치우며 워커 여덟이 함께 힙을 키워, 이 맥 (16GB) 에서 다른 일과 함께 돌 때
// 메모리가 모자랐다 (2026-11-23 5-13, docs/하네스.md 52.2 '메모리'). 셈과 결과에는 닿지 않는다
const WORKER_HEAP_MB = 768;
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const ROUNDS = Number(arg("--rounds", 2000));
const RUNS = Number(arg("--runs", 2));
const FULL = ROUNDS === 2000;
const WORKERS = 8; // 늘 여덟 (이 맥의 CPU 수와 상관없이 같은 판)
const BAD_ROUNDS = Number(arg("--bad-rounds", 40)); // 워커마다
const TRACE_ROUNDS = Math.round(1000 / WORKERS); // 워커마다 앞 125라운드 (모두 1,000라운드)
const OUT = makeOutDir("botcheck");
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

// ------------------------------------------------------------ 표
const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const tableOf = (name) => {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/봇.md 에 '${name}' 표가 없다`);
  return m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
};
const num = (s) => (s === "-" ? null : Number(s.replace(/[>, ]/g, "")));
const GOLD = {};
for (const [name, key, min, max] of tableOf("봇 검증 목표")) GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
const BASE = {};
for (const [name, key, abs, worse, base] of tableOf("봇 기준판")) BASE[key.replace(/`/g, "")] = { name, abs, worse, base: base === "-" ? null : Number(base) };
const baseHash = md.match(/<!-- 기준판 해시: 기록 ([0-9a-f]+) 파일 ([0-9a-f]+) -->/);
const KEYS = ["run_seconds", "run_diff", "base_repeat", "regress", "attack_win", "site_gap", "bad_missed", "path_off", "path_near", "path_back", "perf_tick", "perf_bot"];
for (const k of KEYS) if (!GOLD[k]) throw new Error(`봇 검증 목표 표에 '${k}' 줄이 없다`);
const NUM_KEYS = ["share_defendersDown", "share_attackersDown", "share_defused", "share_exploded", "share_timeUp", "attack_win", "round_sec", "plant", "defuse", "stuck", "ff", "see_through"];
for (const k of NUM_KEYS) if (!BASE[k]) throw new Error(`봇 기준판 표에 '${k}' 줄이 없다`);

const rows = [];
let failed = 0;
function check(key, value, unit = "", note = "", late = false) {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  let ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  if (late) (note = `${note}${note ? ". " : ""}판정은 2,000라운드 두 판에서`), (ok = true);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}${unit}` : g.min !== null ? `${g.min}${unit} 이상` : `${g.max}${unit} 이하`;
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${typeof value === "number" ? +value.toFixed(3) : value}${unit}${note ? ` (${note})` : ""}`, gt]);
}

// ------------------------------------------------------------ 판
function runBots(root, rounds, { traceRounds = 0 } = {}) {
  const per = Math.ceil(rounds / WORKERS);
  return Promise.all(
    Array.from({ length: WORKERS }, (_, w) => {
      const n = Math.min(per, rounds - per * w);
      if (n <= 0) return null;
      return new Promise((res, rej) => {
        const wk = new Worker(new URL("./botcheckwork.mjs", import.meta.url), { workerData: { root, rounds: n, seed: 9700 + w, traceRounds }, resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB } });
        wk.on("message", res);
        wk.on("error", rej);
        wk.on("exit", (c) => c && rej(new Error(`워커 ${w} 종료 코드 ${c}`)));
      });
    }),
  ).then((r) => r.filter(Boolean));
}
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
// 봇, 규칙, 맵 파일의 해시 (shared/, server/src/, maps/byeotgol.json)
function srcHash(root) {
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|json)$/.test(f)) files.push(p);
    }
  };
  walk(join(root, "shared"));
  walk(join(root, "server", "src"));
  files.push(join(root, "maps", "byeotgol.json"));
  const h = createHash("sha256");
  for (const f of files) h.update(relative(root, f)).update("\0").update(readFileSync(f)).update("\0");
  return h.digest("hex").slice(0, 16);
}

// 숫자 표 (기획서 5-5 의 숫자 표의 셈)
function numbers(R, results) {
  const n = R.length;
  const pct = (a, b) => (b ? (a / b) * 100 : NaN);
  const by = (reason) => pct(R.filter((r) => r.reason === reason).length, n);
  const reached = R.filter((r) => r.reached);
  const walkOpp = R.filter((r) => r.planted && r.walkOpp);
  const shots = R.reduce((a, r) => a + r.shots, 0);
  const mate = R.reduce((a, r) => a + r.mate, 0);
  const seen = results.reduce((a, r) => a + r.seeChecks, 0);
  const sites = {};
  for (const r of R) {
    if (!r.site) continue;
    const s = (sites[r.site] ??= { chosen: 0, planted: 0, plantedHere: 0 });
    s.chosen++;
    if (r.planted) s.planted++;
  }
  for (const r of R) if (r.plantSite && sites[r.plantSite]) sites[r.plantSite].plantedHere++;
  const sitePct = Object.fromEntries(Object.entries(sites).map(([k, v]) => [k, pct(v.planted, v.chosen)]));
  const sv = Object.values(sitePct);
  return {
    n,
    v: {
      share_defendersDown: by("defendersDown"),
      share_attackersDown: by("attackersDown"),
      share_defused: by("defused"),
      share_exploded: by("exploded"),
      share_timeUp: by("timeUp"),
      attack_win: pct(R.filter((r) => r.attackWon).length, n),
      round_sec: R.reduce((a, r) => a + r.fightTicks, 0) / 60 / n,
      plant: pct(reached.filter((r) => r.planted).length, reached.length),
      defuse: pct(walkOpp.filter((r) => r.defuseStarted).length, walkOpp.length),
      stuck: R.reduce((a, r) => a + r.stuck, 0) / n,
      ff: pct(mate, shots),
      see_through: R.reduce((a, r) => a + r.through, 0),
    },
    note: {
      plant: `${reached.filter((r) => r.planted).length} / ${reached.length}`,
      defuse: `${walkOpp.filter((r) => r.defuseStarted).length} / ${walkOpp.length}`,
      stuck: `${R.reduce((a, r) => a + r.stuck, 0)} / ${n}라운드`,
      ff: `${mate} / ${shots}`,
      see_through: `잰 본 일 ${seen.toLocaleString()}`,
      attack_win: `${R.filter((r) => r.attackWon).length} / ${n}`,
    },
    sites,
    sitePct,
    siteGap: sv.length === 2 ? Math.abs(sv[0] - sv[1]) : NaN,
    picked: `${R.filter((r) => r.dropped && r.picked).length} / ${R.filter((r) => r.dropped).length}`,
  };
}

// 나빠짐 금: 기준판보다 금 넘게 나빠졌는가. 돌려주는 것 { bad, why } (기준이 없으면 null)
function worse(key, v) {
  const b = BASE[key];
  if (b.base === null || b.base === undefined || Number.isNaN(b.base)) return null;
  const w = b.worse;
  let m;
  if ((m = w.match(/^±(\d+(?:\.\d+)?)p$/))) return { bad: Math.abs(v - b.base) > Number(m[1]), why: `기준 ${b.base} 에서 ${(v - b.base).toFixed(2)}%p` };
  if ((m = w.match(/^-(\d+(?:\.\d+)?)p$/))) return { bad: b.base - v > Number(m[1]), why: `기준 ${b.base} 에서 ${(v - b.base).toFixed(2)}%p` };
  if ((m = w.match(/^±(\d+(?:\.\d+)?)%$/))) return { bad: Math.abs(v - b.base) > (b.base * Number(m[1])) / 100, why: `기준 ${b.base} 에서 ${(((v - b.base) / b.base) * 100).toFixed(1)}%` };
  if ((m = w.match(/^x(\d+(?:\.\d+)?)\+(\d+(?:\.\d+)?)$/))) return { bad: v > b.base * Number(m[1]) && v - b.base > Number(m[2]), why: `기준 ${b.base} 의 ${b.base ? (v / b.base).toFixed(2) : "∞"}배` };
  if (w === ">") return { bad: v > b.base, why: `기준 ${b.base}` };
  throw new Error(`나빠짐 금 '${w}' 을 읽지 못한다 (${key})`);
}
// 절대 금 ('40 ~ 60', '80 이상', '0.1 이하', '0')
function absBad(key, v) {
  const a = BASE[key].abs;
  if (a === "-") return null;
  let m;
  if ((m = a.match(/^([\d.]+) ~ ([\d.]+)$/))) return v < Number(m[1]) || v > Number(m[2]);
  if ((m = a.match(/^([\d.]+) 이상$/))) return v < Number(m[1]);
  if ((m = a.match(/^([\d.]+) 이하$/))) return v > Number(m[1]);
  if (/^[\d.]+$/.test(a)) return v !== Number(a);
  throw new Error(`절대 금 '${a}' 을 읽지 못한다 (${key})`);
}

// ------------------------------------------------------------ ① 봇 대 봇 두 판
console.log(`봇 검증 (${LABEL}): 봇 대 봇 ${ROUNDS}라운드 × ${RUNS}판 (워커 ${WORKERS}), 부하 평균 ${loadavg()[0].toFixed(1)}`);
const hasBots = existsSync(join(SRC, "server", "src", "bots.js"));
const runs = [];
if (hasBots && !flag("--perf-only"))
  for (let k = 0; k < RUNS; k++) {
    const t0 = performance.now();
    const results = await runBots(SRC, ROUNDS, { traceRounds: k === 0 ? TRACE_ROUNDS : 0 });
    const sec = (performance.now() - t0) / 1000;
    const R = results.flatMap((r) => r.R);
    const hash = sha(JSON.stringify(R));
    runs.push({ results, R, sec, hash, load: loadavg()[0] });
    log(`판 ${k + 1}: ${R.length}라운드 ${sec.toFixed(0)}초 (부하 평균 ${loadavg()[0].toFixed(1)}), 기록 해시 ${hash}`);
  }
const src = srcHash(SRC);
const A = runs[0];
const N = A ? numbers(A.R, A.results) : null;
if (N) {
  log(`숫자 표: ${Object.entries(N.v).map(([k, v]) => `${k} ${+v.toFixed(3)}`).join(", ")}`);
  log(`지점마다 (고른 라운드, 설치, 그 지점에 설치): ${JSON.stringify(N.sites)}, 떨어짐 뒤 주움 ${N.picked}`);
}
check("run_seconds", runs.length ? Math.max(...runs.map((r) => r.sec)) : NaN, "초", runs.map((r) => `${r.sec.toFixed(0)}초 (부하 ${r.load.toFixed(1)})`).join(", "), !FULL);
check("run_diff", runs.length >= 2 ? new Set(runs.map((r) => r.hash)).size - 1 : NaN, "", runs.map((r) => r.hash).join(", "), !FULL);
const baseRepeat = baseHash && A ? (baseHash[2] === src ? (A.hash === baseHash[1] ? 0 : 1) : 0) : NaN;
check("base_repeat", FULL ? baseRepeat : 0, "", baseHash ? `파일 해시 ${src} (기준판 ${baseHash[2]}${baseHash[2] === src ? ", 같다" : ", 고친 판이라 견주지 않는다"}), 기록 ${A?.hash} (기준판 ${baseHash[1]})` : `기준판이 없다. 파일 해시 ${src}`, !FULL);
// 나빠짐 줄
const numRows = [];
let regress = 0;
let regressUnknown = 0;
if (N)
  for (const k of NUM_KEYS) {
    const v = N.v[k];
    const w = worse(k, v);
    const ab = absBad(k, v);
    if (w === null) regressUnknown++;
    else if (w.bad) regress++;
    numRows.push([w === null ? "?" : w.bad ? "×" : "○", BASE[k].name, `${+v.toFixed(3)}${N.note[k] ? ` (${N.note[k]})` : ""}`, String(BASE[k].base ?? "-"), BASE[k].worse, w ? w.why : "기준판 없음", ab === null ? "-" : ab ? `× (${BASE[k].abs})` : `○ (${BASE[k].abs})`]);
  }
console.log("\n" + table(["", "숫자 표의 줄", "잰 값", "기준판", "나빠짐 금", "견줌", "절대 금"], numRows));
check("regress", N && !regressUnknown ? regress : NaN, "", N ? (regressUnknown ? `기준판이 없는 줄 ${regressUnknown}` : `${NUM_KEYS.length}줄 가운데`) : "봇 자리가 없다", !FULL);
check("attack_win", N ? N.v.attack_win : NaN, "%", N?.note.attack_win);
check("site_gap", N ? N.siteGap : NaN, "%p", N ? Object.entries(N.sitePct).map(([k, v]) => `${k} ${v.toFixed(1)}% (${N.sites[k].planted} / ${N.sites[k].chosen})`).join(", ") + `. 설치된 지점 나뉨 ${Object.entries(N.sites).map(([k, v]) => `${k} ${v.plantedHere}`).join(", ")}` : "");

// ------------------------------------------------------------ ② 일부러 나쁘게 만든 봇 셋
const BAD = [
  { id: "noroute", name: "길 찾기 지움", file: "shared/bot/map.js", find: /export function findRoute\(m, from, to\) \{/, put: "export function findRoute(m, from, to) {\n  return [[from[0], from[1]], [to[0], to[1]]]; // 일부러 나쁘게 (harness/botcheck.mjs): 길을 찾지 않고 곧은 줄\n", line: "stuck" },
  { id: "nocover", name: "감각에서 가림 지움", file: "shared/bot/senses.js", find: /if \(lineBlocked\(s\.map, eye, pt\) \|\| \(world\.smokes\.length && smoked\(world\.smokes, eye, pt\)\)\) continue;/, put: "// 일부러 나쁘게 (harness/botcheck.mjs): 담과 연기에 가리는지 보지 않는다", line: "see_through" },
  { id: "noplant", name: "설치 잊음", file: "shared/bot/mind.js", find: /use: atSpot, keepUse: b\.planting\?\.id === me\.id/, put: "use: false, keepUse: false /* 일부러 나쁘게 (harness/botcheck.mjs) */", line: "plant" },
];
const badRows = [];
let badMissed = flag("--no-bad") ? NaN : 0;
if (!flag("--no-bad") && !flag("--perf-only") && hasBots)
  for (const b of BAD) {
    const dir = join(OUT, "나쁜봇", b.id);
    for (const d of ["shared", join("server", "src"), "maps"]) cpSync(join(SRC, d), join(dir, d), { recursive: true });
    const f = join(dir, b.file);
    const text = readFileSync(f, "utf8");
    if (!b.find.test(text)) throw new Error(`나쁜 봇 '${b.name}': ${b.file} 에서 바꿀 곳을 찾지 못했다 (검사를 고친다)`);
    writeFileSync(f, text.replace(b.find, b.put));
    const t0 = performance.now();
    const results = await runBots(dir, BAD_ROUNDS * WORKERS);
    const R = results.flatMap((r) => r.R);
    const M = numbers(R, results);
    const v = M.v[b.line];
    const ab = absBad(b.line, v);
    const w = worse(b.line, v);
    const caught = ab === true || w?.bad === true;
    if (!caught) badMissed++;
    badRows.push([caught ? "○ 잡음" : "× 놓침", b.name, BASE[b.line].name, `${+v.toFixed(3)}${M.note[b.line] ? ` (${M.note[b.line]})` : ""}`, `절대 ${BASE[b.line].abs}${ab ? " 떨어짐" : ""}, 나빠짐 ${w ? (w.bad ? `떨어짐 (${w.why})` : `통과 (${w.why})`) : "기준판 없음"}`, `공격 승 ${M.v.attack_win.toFixed(1)}%, 끼임 ${M.v.stuck.toFixed(3)}, 설치 ${M.v.plant.toFixed(1)}%, 벽 너머 ${M.v.see_through}`]);
    log(`나쁜 봇 '${b.name}': ${R.length}라운드 ${((performance.now() - t0) / 1000).toFixed(0)}초, ${BASE[b.line].name} ${+v.toFixed(3)} → ${caught ? "잡음" : "놓침"}`);
  }
if (badRows.length) console.log("\n" + table(["", "나쁜 봇", "떨어져야 할 줄", "잰 값", "금", "참고"], badRows));
check("bad_missed", hasBots ? badMissed : NaN, "", badRows.length ? badRows.map((r) => `${r[1]}: ${r[0]}`).join(", ") : "");

// ------------------------------------------------------------ ③ 경로 기록 그림
let pathInfo = null;
if (A && !flag("--no-path")) pathInfo = await drawPaths(A.results);
check("path_off", pathInfo ? pathInfo.off : NaN, "", pathInfo ? `기록된 자리 ${pathInfo.points.toLocaleString()} (${pathInfo.rounds}라운드)` : "");
check("path_near", pathInfo ? pathInfo.near * 100 : NaN, "%", pathInfo ? `${pathInfo.points.toLocaleString()}점` : "");
check("path_back", pathInfo ? pathInfo.back * 100 : NaN, "%", pathInfo ? `선 픽셀 ${pathInfo.pixels.toLocaleString()}` : "");

// ------------------------------------------------------------ ④ 성능 (혼자)
let perf = null;
if (hasBots && !flag("--no-perf"))
  perf = await new Promise((res, rej) => {
    const wk = new Worker(new URL("./botcheckwork.mjs", import.meta.url), { workerData: { root: SRC, seed: 9800, perfOnly: 20000 } });
    wk.on("message", (m) => res(m.perf));
    wk.on("error", rej);
  });
const together = A ? { tick: Math.max(...A.results.map((r) => r.perf.tickP99)), bot: Math.max(...A.results.map((r) => r.perf.botP99 ?? 0)) } : null;
check("perf_tick", perf ? perf.tickP99 : NaN, "ms", perf ? `혼자 ${perf.ticks.toLocaleString()}틱, 가운데 ${perf.tickP50.toFixed(3)}, 가장 긴 ${perf.tickMax.toFixed(2)}ms. 워커 여덟과 함께 ${together?.tick.toFixed(2)}ms. 부하 평균 ${loadavg()[0].toFixed(1)}` : "");
check("perf_bot", perf?.bots ? perf.botP99 : NaN, "ms", perf?.bots ? `${perf.bots.toLocaleString()}번, 가운데 ${perf.botP50.toFixed(4)}, 가장 긴 ${perf.botMax.toFixed(2)}ms. 워커 여덟과 함께 ${together?.bot.toFixed(3)}ms` : "봇 한 명의 시간을 적는 칸이 없다 (server/src/bots.js 의 room.botTimes)");

// ------------------------------------------------------------ 기준판 적기 (--write-base, 저자가 받아들인 판만)
if (flag("--write-base") && N && FULL && runs.length >= 2 && new Set(runs.map((r) => r.hash)).size === 1) {
  let doc = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
  const m = doc.match(/<!-- 봇 기준판 시작 -->([\s\S]*?)<!-- 봇 기준판 끝 -->/);
  const lines = m[1].split("\n").map((l) => {
    const c = l.trim().replace(/^\||\|$/g, "").split("|").map((x) => x.trim());
    const k = c[1]?.replace(/`/g, "");
    if (!l.trim().startsWith("|") || !NUM_KEYS.includes(k)) return l;
    c[4] = String(+N.v[k].toFixed(k === "ff" ? 4 : 3));
    return `| ${c.join(" | ")} |`;
  });
  doc = doc.replace(m[1], lines.join("\n")).replace(/<!-- 기준판 해시: [^>]*-->/, `<!-- 기준판 해시: 기록 ${A.hash} 파일 ${src} -->`);
  writeFileSync(join(ROOT, "docs", "봇.md"), doc);
  log(`기준판을 docs/봇.md 3.7 에 적었다 (기록 ${A.hash}, 파일 ${src})`);
}

console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, root: SRC, rounds: ROUNDS, runs: runs.map((r) => ({ sec: r.sec, hash: r.hash, load: r.load })), src, numbers: N && { ...N.v, sites: N.sites, sitePct: N.sitePct, note: N.note }, numRows, badRows, path: pathInfo, perf, together, rows, failed, seeBad: A ? A.results.flatMap((r) => r.seeBad).slice(0, 40) : [] }, null, 1));
console.log(`\n기록: ${OUT}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.6)`);

// ------------------------------------------------------------ 경로 그림 (평면도 위, 크롬의 canvas)
async function drawPaths(results) {
  const plan = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
  const MAP = await import(pathToFileURL(join(SRC, "shared", "bot", "map.js")).href);
  const m = MAP.buildBotMap(plan);
  // 지도의 걷는 칸 (끝 칸은 지도가 고른 자리) 을 0.5m 통에
  const BIN = 0.5;
  const bins = new Map();
  for (let k = 0; k < m.nx * m.ny; k++) {
    if (m.reach[k] !== 1) continue;
    const [x, y] = MAP.pointOf(m, k);
    const key = `${Math.floor(x / BIN)},${Math.floor(y / BIN)}`;
    (bins.get(key) ?? bins.set(key, []).get(key)).push(x, y);
  }
  const nearWalk = (x, y, r) => {
    const bi = Math.floor(x / BIN);
    const bj = Math.floor(y / BIN);
    for (let a = bi - 1; a <= bi + 1; a++)
      for (let b = bj - 1; b <= bj + 1; b++) {
        const list = bins.get(`${a},${b}`);
        if (list) for (let n = 0; n < list.length; n += 2) if (Math.hypot(list[n] - x, list[n + 1] - y) <= r) return true;
      }
    return false;
  };
  // 줄: (워커, 라운드, 자리) 마다 이어진 점
  const lines = new Map();
  let points = 0;
  const off = [];
  results.forEach((r, w) => {
    const t = r.trace;
    for (let i = 0; i < t.length; i += 5) {
      const key = `${w}:${t[i]}:${t[i + 1]}`;
      let L = lines.get(key);
      if (!L) lines.set(key, (L = { team: t[i + 2], pts: [] }));
      L.pts.push(t[i + 3], t[i + 4]);
      points++;
      if (!nearWalk(t[i + 3], t[i + 4], 0.3)) off.push([t[i + 3], t[i + 4]]);
    }
  });
  const S = 12;
  const PAD = 24;
  const PANEL = 420;
  const [W, H] = plan.size;
  const width = W * S + 2 * PAD + PANEL;
  const height = H * S + 2 * PAD;
  const data = { S, PAD, W, H, width, height, module: plan.module, layout: plan.layout, sites: plan.sites, chokes: plan.chokepoints ?? [], lines: [...lines.values()].map((L) => [L.team, L.pts]), off, note: [`봇 대 봇 ${ROUNDS}라운드의 첫 판, 앞 ${results.length * TRACE_ROUNDS}라운드 (${LABEL})`, `봇 자리 ${points.toLocaleString()}점 (0.25초마다), 줄 ${lines.size.toLocaleString()}`, `파랑: 청랑, 빨강: 적호 (옅은 선이 겹칠수록 짙다)`, `빨간 원: 지도 밖 점 (0.3m 안에 걷는 칸 없음) ${off.length}`, `점선 네모: 지점`] };
  const { browser, page } = await launch();
  await page.setViewportSize({ width, height });
  // 그리기: canvas 하나에 (pathOnly 면 흰 바탕에 경로 선만 빨강, 29장의 그림 확인 층)
  const draw = ({ D, P }) => {
    document.body.style.margin = "0";
    document.body.innerHTML = `<canvas id="c" width="${D.width}" height="${D.height}"></canvas>`;
    const c = document.getElementById("c").getContext("2d");
    const X = (x) => D.PAD + x * D.S;
    const Y = (y) => D.PAD + (D.H - y) * D.S;
    c.fillStyle = P ? "#ffffff" : "#f7f3ea";
    c.fillRect(0, 0, D.width, D.height);
    if (!P) {
      c.fillStyle = "#cfc6b4";
      D.layout.forEach((row, r) => [...row].forEach((ch, k) => ch === "#" && c.fillRect(X(k * D.module), Y(D.H - r * D.module), D.module * D.S, D.module * D.S)));
      c.strokeStyle = "#c0392b";
      c.setLineDash([6, 4]);
      for (const s of D.sites) c.strokeRect(X(s.rect[0]), Y(s.rect[3]), (s.rect[2] - s.rect[0]) * D.S, (s.rect[3] - s.rect[1]) * D.S);
      c.setLineDash([]);
    }
    c.lineWidth = P ? 2 : 1;
    c.lineJoin = "round";
    c.lineCap = "round";
    for (const [team, pts] of D.lines) {
      c.strokeStyle = P ? "rgb(255,0,0)" : team ? "rgba(181,68,43,0.10)" : "rgba(31,95,168,0.10)";
      c.beginPath();
      for (let i = 0; i < pts.length; i += 2) i ? c.lineTo(X(pts[i]), Y(pts[i + 1])) : c.moveTo(X(pts[i]), Y(pts[i + 1]));
      if (pts.length === 2) c.lineTo(X(pts[0]) + 0.01, Y(pts[1]));
      c.stroke();
    }
    if (!P) {
      c.strokeStyle = "#d50000";
      c.lineWidth = 2;
      for (const [x, y] of D.off) {
        c.beginPath();
        c.arc(X(x), Y(y), 6, 0, 7);
        c.stroke();
      }
      c.fillStyle = "#222";
      c.font = "15px Apple SD Gothic Neo, Noto Sans KR, sans-serif";
      let py = D.PAD + 14;
      const px = D.W * D.S + 2 * D.PAD + 10;
      c.fillText("경로 기록 그림", px, py);
      py += 26;
      c.font = "12px Apple SD Gothic Neo, Noto Sans KR, sans-serif";
      for (const n of D.note) (c.fillText(n, px, py), (py += 20));
    }
    return true;
  };
  const file = join(OUT, "봇경로_1000라운드.png");
  const only = join(OUT, "봇경로_선만.png");
  for (const [p, f] of [[false, file], [true, only]]) {
    await page.setContent("<html><body></body></html>");
    await page.evaluate(draw, { D: data, P: p });
    await page.screenshot({ path: f });
  }
  await browser.close();
  if (flag("--doc")) cpSync(file, join(ROOT, "docs", "실제화면", `봇경로_1000라운드_${LABEL}.png`));
  // 그림 확인 (29장의 셈)
  const raw = ffmpegSync(["-v", "error", "-i", only, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 28 }).stdout;
  const red = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) red[i] = raw[i * 3] > 180 && raw[i * 3 + 1] < 120 && raw[i * 3 + 2] < 120 ? 1 : 0;
  const X = (x) => PAD + x * S;
  const Y = (y) => PAD + (H - y) * S;
  let near = 0;
  for (const L of lines.values())
    for (let i = 0; i < L.pts.length; i += 2) {
      const cx = X(L.pts[i]);
      const cy = Y(L.pts[i + 1]);
      let ok = false;
      for (let y = Math.floor(cy - 1.5); y <= Math.ceil(cy + 1.5) && !ok; y++)
        for (let x = Math.floor(cx - 1.5); x <= Math.ceil(cx + 1.5) && !ok; x++) if (x >= 0 && y >= 0 && x < width && y < height && red[y * width + x] && Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= 1.5 + 0.71) ok = true;
      if (ok) near++;
    }
  // 기록된 길(점과 점 사이 선분)에서 2px 안인 픽셀: 선분을 0.5px 마다 밟아 둘레 픽셀 가운데를 표시
  const close = new Uint8Array(width * height);
  const mark = (px, py) => {
    for (let y = Math.floor(py - 2.5); y <= Math.ceil(py + 2.5); y++)
      for (let x = Math.floor(px - 2.5); x <= Math.ceil(px + 2.5); x++) if (x >= 0 && y >= 0 && x < width && y < height && Math.hypot(x + 0.5 - px, y + 0.5 - py) <= 2) close[y * width + x] = 1;
  };
  for (const L of lines.values()) {
    if (L.pts.length === 2) mark(X(L.pts[0]), Y(L.pts[1]));
    for (let i = 2; i < L.pts.length; i += 2) {
      const ax = X(L.pts[i - 2]);
      const ay = Y(L.pts[i - 1]);
      const bx = X(L.pts[i]);
      const by = Y(L.pts[i + 1]);
      const len = Math.hypot(bx - ax, by - ay);
      const n = Math.max(1, Math.ceil(len / 0.5));
      for (let k = 0; k <= n; k++) mark(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n);
    }
  }
  let pixels = 0;
  let back = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < W * S + 2 * PAD; x++)
      if (red[y * width + x]) {
        pixels++;
        if (close[y * width + x]) back++;
      }
  log(`경로 그림: ${relative(ROOT, file)} (점 ${points.toLocaleString()}, 지도 밖 ${off.length}, 1.5px 안 ${((near / points) * 100).toFixed(2)}%, 선 픽셀 ${pixels.toLocaleString()} 가운데 2px 안 ${((back / Math.max(1, pixels)) * 100).toFixed(2)}%)`);
  return { file: relative(ROOT, file), points, rounds: results.length * TRACE_ROUNDS, off: off.length, offAt: off.slice(0, 40), near: near / points, pixels, back: pixels ? back / pixels : 0 };
}
