// 방 수와 봇 수마다 서버 틱 일 (2026-11-19 감독 지시, 기획서 5-9 의 '문턱', docs/하네스.md 57장).
// 운영과 같은 등급의 재기 서버(harness/testserver.mjs)에서 seoulbots.mjs 를 차림마다 세 판씩, 한 번에 하나씩 돌려 표를 만든다.
// 이 표로 서버가 받을 방의 문턱을 정하고 (기획서 5-9), 저자가 서버 등급을 올릴지 정할 근거로 쓴다.
// 운영 서버(hodlstrike-game)에서는 돌리지 않는다: HS_ADDR_FILE 이 재기 서버를 가리키지 않으면 멈춘다.
//
//   HS_ADDR_FILE=/tmp/hs-재기서버주소.txt HS_SITE=http://127.0.0.1:18080 node loadtable.mjs [--only 봇방3,사람방2] [--runs 3]

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const RUNS = Number(opt("--runs", 3));
if (!/재기/.test(process.env.HS_ADDR_FILE ?? "")) {
  console.error("loadtable: 재기 서버에서만 돈다 (HS_ADDR_FILE=/tmp/hs-재기서버주소.txt, 운영 서버를 멈추지 않는다)");
  process.exit(1);
}
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
// 차림: 봇 방 = 첫 화면의 '폭탄전 방 만들기' 처럼 사람 하나가 열고 봇 아홉이 채운다. 사람 방 = 가짜 사람 열 (봇 없음)
const CONFIGS = [
  ...[1, 2, 3, 4, 5].map((n) => ({ key: `봇방${n}`, rooms: n, people: 1, minutes: 3 })),
  ...[1, 2, 3, 4].map((n) => ({ key: `사람방${n}`, rooms: n, people: 10, minutes: 2 })),
];
const only = opt("--only", null)?.split(",");
const out = makeOutDir("loadtable");
const results = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 앞 판의 자리가 다 비워질 때까지 (길어야 90초)
async function idle() {
  for (let i = 0; i < 45; i++) {
    const r = await remote.ssh("tail -n 1 /var/lib/hodlstrike/stats.jsonl", { quiet: true });
    if (/"seats":0[,}]/.test(r.out)) return true;
    await wait(2000);
  }
  return false;
}
for (const c of CONFIGS.filter((x) => !only || only.includes(x.key))) {
  results[c.key] = { ...c, runs: [] };
  for (let k = 1; k <= RUNS; k++) {
    await idle();
    console.log(`[${new Date().toISOString().slice(11, 19)}] ${c.key} ${k}/${RUNS}`);
    const r = spawnSync(process.execPath, [join(ROOT, "harness", "seoulbots.mjs"), "--rooms", String(c.rooms), "--people", String(c.people), "--minutes", String(c.minutes), "--no-machine", "--label", `${c.key}-${k}`], { env: process.env, encoding: "utf8", timeout: (c.minutes + 3) * 60_000 });
    const dir = r.stdout.match(/기록: (harness-output\/\S+)\//)?.[1];
    let rec = null;
    try {
      rec = JSON.parse(readFileSync(join(ROOT, dir, "결과.json"), "utf8"));
    } catch {}
    const s = rec?.server ?? null;
    results[c.key].runs.push(s ? { ...s, dir } : { error: "결과 없음", dir });
    if (s) console.log(`   틱 일 99번째 가운데 ${s.work99Median?.toFixed(2)}ms, 99번째 ${s.work99P99?.toFixed(2)}ms, 33ms 넘은 1초 ${s.over33}, CPU ${s.cpuPct?.toFixed(0)}%, 봇 ${s.bots}, 사람 ${s.people}`);
    writeFileSync(join(out, "결과.json"), JSON.stringify(results, null, 1));
  }
}
const f = (v, d = 2) => (v == null ? "-" : Number(v).toFixed(d));
const md = [
  "| 차림 (재기 서버 small_3_0) | 방 | 봇 | 사람 | 서버 틱 일 1초마다 99번째 가운데값 ms | 그 99번째 ms | 방 틱 8ms 넘은 몫 % | 33ms 넘은 1초 | 가장 늦은 틱 사이 ms | CPU % (vCPU 하나 100) |",
  "|---|---|---|---|---|---|---|---|---|---|",
  ...Object.values(results).map((c) => {
    const R = c.runs;
    const j = (k, d) => R.map((x) => f(x[k], d)).join(", ");
    return `| ${c.key} (${c.minutes}분 × ${R.length}) | ${c.rooms} | ${j("bots", 0)} | ${j("people", 0)} | ${j("work99Median")} | ${j("work99P99")} | ${R.map((x) => f(x.roomTickOver8 * 100, 2)).join(", ")} | ${j("over33", 0)} | ${j("maxGap", 1)} | ${j("cpuPct", 0)} |`;
  }),
];
writeFileSync(join(out, "표.md"), md.join("\n"));
console.log(md.join("\n"));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(0);
