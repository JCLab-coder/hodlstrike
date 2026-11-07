// 지연 시험 페이지가 정말 재는가 (기획서 3-2, docs/하네스.md 50장). 서울에서 잰 숫자를 믿기 전에, 이 맥에서 돌려주는 서버
// (server/echo.js)를 띄우고 사이에 일부러 나쁜 망(netbad.mjs)을 두어, 넣은 지연과 끊김을 페이지가 그만큼 읽는지 잰다.
// 페이지는 사람이 쓰는 그대로 쓴다: 중계 주소로 열고, 환경 칸을 채우고, '재기 시작' 을 누르고, 끝나면 'JSON 내려받기' 를
// 눌러 내려받은 파일과 화면의 표를 함께 읽는다. 넣은 지연을 못 읽으면 그 페이지의 숫자는 믿을 수 없다.
//
// 판 (한 판 20초, 페이지 주소의 ?seconds=20 으로 줄인다):
//   바탕     중계만 (넣는 것 없음). 다른 판에서 이 판의 값을 빼서 '페이지가 읽은 더한 값' 을 셈한다
//   왕복 40   한 방향 20ms
//   왕복 80   한 방향 40ms
//   끊김      넣는 지연 없이 8초째에 1.5초 멈춤
// --full: 사람이 쓰는 길 그대로(주소에 seconds 없이 5분) 왕복 40ms 와 150초째 1.5초 끊김을 한 판에 넣는다 (5분 걸린다).
//
//   cd harness && npm run latencypage
//   cd harness && npm run latencypage -- --full

import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, launch, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";
import { createRelay } from "./netbad.mjs";

const FULL = process.argv.includes("--full");
// --wrong: 일부러 틀린 페이지 (검사가 틀린 것을 잡는지). 서버의 파일은 그대로 두고, 출력 폴더에 echo.js 와 틀리게 고친 echo.html 을
//   한 벌 복사해 그것을 띄운다: 왕복을 반으로 (한 방향으로 잘못 셈), 끊김 금을 2초로 (1.5초 끊김을 못 셈).
//   하네스가 받은 페이지를 가로채 바꿔 넣으면 안 된다: 크롬이 가로채 내준 페이지를 바깥 주소의 것으로 보고 127.0.0.1 로 붙는
//   웹소켓을 막는다 (net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS, 2026-11-07 처음 그렇게 해 보고 찾았다).
const WRONG = process.argv.includes("--wrong");
const MUTATIONS = [
  ["samples.push([at - t0, now - at]);", "samples.push([at - t0, (now - at) / 2]);"],
  ["const STALL_MS = 1000;", "const STALL_MS = 2000;"],
];
const SECONDS = 20;
const RATE = 20;

// 금 (기획서 3-2 의 '페이지 검사')
const GOLD = {
  meanTol: 2, // 페이지가 읽은 더한 평균과 중계가 실제로 붙잡은 왕복 시간의 차이 (ms)
  p95Tol: 3, // 같은 것을 95번째 백분위로 (ms)
  injectTol: 3, // 중계가 실제로 붙잡은 것이 정한 값보다 이만큼 넘게 길면 중계를 믿을 수 없다 (ms)
  stallGap: [1450, 1600], // 1.5초 끊김에서 가장 길게 답이 없던 시간 (ms). 보내는 간격 50ms 와 왕복만큼 앞뒤
  sentTol: 0.02, // 보낸 수가 초당 20 × 초 의 ±2%
};

const out = makeOutDir("latencypage");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const f1 = (v) => (v == null ? "-" : v.toFixed(1));

// ------------------------------------------------------------ echo 서버와 중계

let echoFile = join(ROOT, "server", "echo.js");
if (WRONG) {
  const dir = join(out, "틀린서버");
  mkdirSync(dir);
  let html = readFileSync(join(ROOT, "server", "echo.html"), "utf8");
  for (const [a, b] of MUTATIONS) {
    if (!html.includes(a)) throw new Error(`틀리게 바꿀 자리가 페이지에 없다: ${a}`);
    html = html.replace(a, b);
  }
  writeFileSync(join(dir, "echo.html"), html);
  copyFileSync(echoFile, join(dir, "echo.js"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  symlinkSync(join(ROOT, "server", "node_modules"), join(dir, "node_modules"));
  echoFile = join(dir, "echo.js");
}
const echo = spawn(process.execPath, [echoFile], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
const killEcho = () => echo.exitCode == null && echo.kill("SIGTERM");
onShutdown(killEcho);
const echoPort = await new Promise((res, rej) => {
  let buf = "";
  const timer = setTimeout(() => rej(new Error("echo 가 10초 안에 듣기 시작하지 않았다")), 10_000);
  echo.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(timer), res(Number(m[1]));
  });
  echo.on("exit", (c) => rej(new Error(`echo 가 꺼졌다 (종료 코드 ${c})`)));
});

const { browser } = await launch();

// 한 판: 중계를 새로 세우고 페이지를 사람처럼 쓴다. setup(relay, startedAt) 로 판마다 넣을 것을 정한다
async function run(name, { delayOneWay = 0, stallAt = null, stallMs = 1500, seconds = SECONDS, query = true }) {
  const relay = await createRelay({ target: { host: "127.0.0.1", port: echoPort } });
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(`http://127.0.0.1:${relay.port}/${query ? `?seconds=${seconds}` : ""}`);
    await page.fill("#env", `하네스 ${name}`);
    relay.set({ delay: delayOneWay });
    relay.resetStats();
    await page.click("#start");
    const started = performance.now();
    if (stallAt != null) setTimeout(() => relay.stall(stallMs), stallAt * 1000);
    await page.waitForFunction(() => !document.querySelector("#save").disabled, null, { timeout: (seconds + 30) * 1000, polling: 500 });
    const wallS = (performance.now() - started) / 1000;
    const relayStats = relay.stats();
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#save")]);
    const file = join(out, `${name}.json`);
    await download.saveAs(file);
    const json = JSON.parse(readFileSync(file, "utf8"));
    const shown = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("td[id^=v-]")].map((td) => [td.id.slice(2), td.textContent])));
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
    return { name, delayOneWay, stallAt, seconds, wallS, json, shown, relay: relayStats, errors, fileName: download.suggestedFilename() };
  } finally {
    await ctx.close();
    await relay.close();
  }
}

// 화면의 표가 내려받은 JSON 과 같은가 (사람이 보는 숫자와 저자에게 보내는 숫자)
function sameAsShown(r) {
  const s = r.json.summary;
  const ms = (v) => (v == null ? "-" : `${v.toFixed(1)} ms`);
  const want = { count: `${s.sent} / ${s.received}`, mean: ms(s.meanMs), p95: ms(s.p95Ms), worst: ms(s.worstMs), jitter: ms(s.jitterMs), stalls: `${s.stalls} 번`, gap: ms(s.longestGapMs), lost: `${s.lost}` };
  return Object.keys(want).filter((k) => r.shown[k] !== want[k]);
}

// 판 하나의 공통 줄: 보낸 수, 화면과 JSON, 페이지 오류, 늦은 보내기
function common(r) {
  const s = r.json.summary;
  const expect = RATE * r.seconds;
  row(`${r.name}: 보낸 수`, `${s.sent} (받은 수 ${s.received}, 못 받음 ${s.lost})`, `${expect} ± ${GOLD.sentTol * 100}%, 못 받음 0`, Math.abs(s.sent / expect - 1) <= GOLD.sentTol && s.lost === 0);
  const diff = sameAsShown(r);
  row(`${r.name}: 화면 표 = 내려받은 JSON`, diff.length ? `다름 (${diff.join(", ")})` : "같음", "같음", diff.length === 0 && r.json.env === `하네스 ${r.name}`);
  row(`${r.name}: 페이지 오류, 늦은 보내기`, `${r.errors.length}, ${r.json.notes.lateSends}`, "0, 0", r.errors.length === 0 && r.json.notes.lateSends === 0);
}

const relayRt = (r) => r.relay.up.meanMs + r.relay.down.meanMs; // 중계가 실제로 붙잡은 왕복 (평균)

// 지연 판: 바탕 판을 뺀 값이 중계가 더 붙잡은 것과 같은가
function delayRows(r, base) {
  const s = r.json.summary;
  const b = base.json.summary;
  const added = relayRt(r) - relayRt(base);
  const nominal = 2 * r.delayOneWay;
  row(`${r.name}: 중계가 실제로 넣은 왕복`, `${f1(added)} ms`, `${nominal} ~ ${nominal + GOLD.injectTol} ms`, added >= nominal - 0.5 && added <= nominal + GOLD.injectTol);
  const dMean = s.meanMs - b.meanMs;
  row(`${r.name}: 페이지가 읽은 더한 평균`, `${f1(dMean)} ms (평균 ${f1(s.meanMs)})`, `${f1(added)} ± ${GOLD.meanTol} ms`, Math.abs(dMean - added) <= GOLD.meanTol);
  const dP95 = s.p95Ms - b.p95Ms;
  row(`${r.name}: 페이지가 읽은 더한 95번째 백분위`, `${f1(dP95)} ms (95번째 ${f1(s.p95Ms)})`, `${f1(added)} ± ${GOLD.p95Tol} ms`, Math.abs(dP95 - added) <= GOLD.p95Tol);
  row(`${r.name}: 끊김`, `${s.stalls} 번`, "0 번", s.stalls === 0);
}

function stallRows(r, label) {
  const s = r.json.summary;
  row(`${label}: 끊김`, `${s.stalls} 번`, "1 번", s.stalls === 1);
  row(`${label}: 가장 길게 답이 없던 시간`, `${f1(s.longestGapMs)} ms`, `${GOLD.stallGap[0]} ~ ${GOLD.stallGap[1]} ms`, s.longestGapMs >= GOLD.stallGap[0] && s.longestGapMs <= GOLD.stallGap[1]);
  row(`${label}: 가장 나쁜 값`, `${f1(s.worstMs)} ms`, `${GOLD.stallGap[0]} ms 이상`, s.worstMs >= GOLD.stallGap[0]);
}

const record = { full: FULL, wrong: WRONG, gold: GOLD, runs: [] };
try {
  const base = await run("바탕", {});
  record.runs.push(base);
  common(base);
  row("바탕: 끊김", `${base.json.summary.stalls} 번 (평균 ${f1(base.json.summary.meanMs)} ms)`, "0 번", base.json.summary.stalls === 0);
  if (FULL) {
    const r = await run("5분_왕복40_끊김", { delayOneWay: 20, stallAt: 150, seconds: 300, query: false });
    record.runs.push(r);
    common(r);
    const s = r.json.summary;
    const added = relayRt(r) - relayRt(base);
    row("5분: 주소에 초 없이 5분 잼", `${r.json.seconds}초, 걸린 시간 ${r.wallS.toFixed(1)}초`, "300초", r.json.seconds === 300);
    // 끊김이 들어간 판이라 평균 대신 가운데 값으로 더한 지연을 본다
    const median = (j) => {
      const a = j.samples.map((x) => x[1]).sort((p, q) => p - q);
      return a[Math.floor(a.length / 2)];
    };
    const dMed = median(r.json) - median(base.json);
    // 기준은 정한 40ms 가 아니라 중계가 실제로 붙잡은 시간의 가운데 값이다 (타이머가 늦게 깨 42ms 남짓. 평균은 끊김에 끌려 쓸 수 없다).
    // 2026-11-07 처음에는 정한 40ms 와 견줘 42.3ms 로 떨어졌다. 금(±2ms)은 그대로 두고 기준을 20초 판과 같게 실제 값으로 바로잡았다.
    const relayMed = (x) => x.relay.up.medianMs + x.relay.down.medianMs;
    const addedMed = relayMed(r) - relayMed(base);
    row("5분: 중계가 실제로 넣은 왕복 (가운데 값)", `${f1(addedMed)} ms`, `40 ~ ${40 + GOLD.injectTol} ms`, addedMed >= 39.5 && addedMed <= 40 + GOLD.injectTol);
    row("5분: 페이지가 읽은 더한 가운데 값", `${f1(dMed)} ms`, `${f1(addedMed)} ± ${GOLD.meanTol} ms (중계 평균은 끊김 포함 ${f1(added)})`, Math.abs(dMed - addedMed) <= GOLD.meanTol);
    stallRows(r, "5분");
  } else {
    for (const [name, oneWay] of [["왕복40", 20], ["왕복80", 40]]) {
      const r = await run(name, { delayOneWay: oneWay });
      record.runs.push(r);
      common(r);
      delayRows(r, base);
    }
    const r = await run("끊김", { stallAt: 8 });
    record.runs.push(r);
    common(r);
    stallRows(r, "끊김");
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
} finally {
  await browser.close();
  killEcho();
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
for (const r of record.runs) delete r.json.samples; // 판마다 내려받은 JSON 파일에 있다
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`내려받은 JSON 과 화면 사진: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
