// sim 의 수학 함수가 어느 JS 엔진에서나 비트까지 같은가 (shared/sim/dmath.js, 기획서 3-11, docs/하네스.md 49.11).
// 같은 씨앗의 입력(함수마다 sim 이 쓰는 범위)을 세 곳에서 dmath 로 셈한다: 이 맥의 Node, 실제 크롬(화면 없는 크롬), 서울 게임 서버의 Node 18.
//  1) 세 곳의 dmath 값이 모두 비트까지 같다 (다른 값 0).
//  2) 원래 함수(이 맥의 Math)와의 차이: 가장 큰 ulp(마지막 자리 칸 수)와 가장 큰 상대 오차. 금: 2 ulp 이하 (fdlibm 의 1 ulp 에 꼬리 셈을
//     뺀 몫. 게임에서 1 ulp 는 1m 에 1e-16m 이다).
//  3) 대조: 같은 입력을 세 곳의 Math 로 셈하면 다른 값이 나온다 (이 검사가 엔진 차이를 잡는다).
//  --no-seoul: 서울 서버 없이 둘만.
//
//   cd harness && npm run mathcheck

import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, launchLive, makeOutDir, ROOT, table } from "./lib.mjs";

const SEOUL = !process.argv.includes("--no-seoul");
const N = 20000;
const GOLD = { ulp: 2, engineDiff: 0 };
const out = makeOutDir("mathcheck");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });

// 어디서나 같은 입력과 셈 (이 함수 하나를 그대로 세 곳에서 돌린다. M 은 dmath 나 Math)
function compute(M, N) {
  let s = 20261107;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const cases = {
    sin: () => [(r() - 0.5) * 100],
    sinBig: () => [(r() - 0.5) * 2e4],
    cos: () => [(r() - 0.5) * 100],
    tan: () => [(r() - 0.5) * 3.1],
    atan2: () => [(r() - 0.5) * 40, (r() - 0.5) * 40],
    acos: () => [(r() - 0.5) * 2],
    pow: () => [0.5 + r() * 0.5, r() * 30],
    exp: () => [(r() - 0.5) * 60],
    log: () => [r() * 1000],
    hypot: () => [(r() - 0.5) * 200, (r() - 0.5) * 200, (r() - 0.5) * 50],
  };
  const fn = { sinBig: M.sin };
  const res = {};
  for (const [k, gen] of Object.entries(cases)) {
    const f = fn[k] ?? M[k];
    const v = [];
    for (let i = 0; i < N; i++) v.push(f(...gen()));
    res[k] = v;
  }
  return res;
}

const dmathSrc = readFileSync(join(ROOT, "shared", "sim", "dmath.js"), "utf8");
const dmath = await import(pathToFileURL(join(ROOT, "shared", "sim", "dmath.js")).href);
const local = { d: compute(dmath, N), m: compute(Math, N) };

// 크롬: dmath 를 모듈로 넣고 같은 셈
const browser = await launchLive();
let chrome = null;
let chromeVer = "";
try {
  const page = await browser.newPage();
  await page.setContent("<html><body></body></html>");
  chromeVer = await page.evaluate(() => navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0]);
  chrome = await page.evaluate(
    async ([src, computeSrc, n]) => {
      const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      const d = await import(url);
      const compute = new Function(`return (${computeSrc})`)();
      return { d: compute(d, n), m: compute(Math, n) };
    },
    [dmathSrc, compute.toString(), N],
  );
} finally {
  await browser.close();
}

// 서울 서버의 Node 18: 이 셈 파일을 올려 돌린다
let seoul = null;
if (SEOUL) {
  const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
  const tmp = join(out, "mathrun.mjs");
  writeFileSync(tmp, `${dmathSrc.replace(/^export /gm, "")}\nconst dm = { sin, cos, tan, atan2, acos, pow, exp, log, hypot };\nconst compute = ${compute.toString()};\nconsole.log(JSON.stringify({ d: compute(dm, ${N}), m: compute(Math, ${N}), v: process.versions.node }));\n`);
  await remote.scp(tmp, "/tmp/hs-mathrun.mjs", { quiet: true });
  const r = await remote.ssh("node /tmp/hs-mathrun.mjs; rm -f /tmp/hs-mathrun.mjs", { quiet: true });
  seoul = JSON.parse(r.out);
}

// ulp 거리 (같은 부호의 두 수)
const bits = new Float64Array(1);
const big = new BigInt64Array(bits.buffer);
const ord = (x) => ((bits[0] = x), big[0] < 0n ? -(big[0] & 0x7fffffffffffffffn) : big[0]);
const ulp = (a, b) => (Object.is(a, b) || (a === b) ? 0 : Number.isNaN(a) || Number.isNaN(b) ? Infinity : Math.abs(Number(ord(a) - ord(b))));
const diffCount = (a, b) => a.reduce((n, v, i) => n + (Object.is(v, b[i]) ? 0 : 1), 0);

const record = { node: process.versions.node, chrome: chromeVer, seoulNode: seoul?.v ?? null, functions: {} };
for (const k of Object.keys(local.d)) {
  const a = local.d[k];
  const engDiff = diffCount(a, chrome.d[k]) + (seoul ? diffCount(a, seoul.d[k]) : 0);
  let maxUlp = 0;
  let maxRel = 0;
  for (let i = 0; i < a.length; i++) {
    const ref = local.m[k][i];
    maxUlp = Math.max(maxUlp, ulp(a[i], ref));
    if (ref !== 0) maxRel = Math.max(maxRel, Math.abs((a[i] - ref) / ref));
  }
  const mathDiff = diffCount(local.m[k], chrome.m[k]) + (seoul ? diffCount(local.m[k], seoul.m[k]) : 0);
  record.functions[k] = { engDiff, maxUlp, maxRel, mathDiff };
  row(`${k}: dmath 가 세 곳에서 다른 값 / 원래 Math 와 가장 큰 차이 (${N}개)`, `${engDiff}개 / ${maxUlp} ulp (상대 ${maxRel.toExponential(1)}) (대조: Math 는 세 곳에서 ${mathDiff}개 다름)`, `0개 / ${GOLD.ulp} ulp 이하`, engDiff === GOLD.engineDiff && maxUlp <= GOLD.ulp);
}
row("세 곳", `이 맥 Node ${process.versions.node}, ${chromeVer}${seoul ? `, 서울 Node ${seoul.v}` : ""}`, SEOUL ? "셋" : "둘", true);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
