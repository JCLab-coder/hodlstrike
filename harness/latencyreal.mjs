// 서울 시험 서버의 지연 시험 페이지를 이 맥의 실제 크롬으로 사람처럼 써서 5분 잰다 (기획서 3-2, docs/하네스.md 50장).
// 페이지가 넣은 만큼 읽는지는 latencypage.mjs 가 먼저 보았다. 여기서는 그 페이지를 진짜 서버에 대고 쓴다.
//
//   cd harness && node latencyreal.mjs --addr-file <주소 파일> --env "집 A, 와이파이"
//
// 서버 주소는 저장소 밖 파일에서만 읽고, 화면, 기록, 내려받은 JSON 어디에도 찍지 않는다 (CLAUDE.md 9번). 오류 메시지에 섞이면 지운다.
// 주소 파일에는 'http://주소:8090/' 이나 '주소' 한 줄 (주소만 있으면 http 와 8090 을 붙인다).

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, launch, makeOutDir, ROOT, table } from "./lib.mjs";

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const addrFile = arg("--addr-file");
const env = arg("--env");
if (!addrFile || !env) {
  console.error("--addr-file 과 --env 가 있어야 한다");
  process.exit(2);
}
const raw = readFileSync(addrFile, "utf8").trim().split(/\s+/)[0];
const url = /^https?:\/\//.test(raw) ? raw : `http://${raw}:8090/`;
const host = new URL(url).hostname;
const hide = (text) => String(text).split(url).join("<서버>/").split(host).join("<서버>");

const out = makeOutDir("latencyreal");
let code = 1;
const { browser } = await launch();
try {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(hide(e.message)));
  await page.goto(url, { timeout: 30_000 });
  await page.fill("#env", env);
  await page.click("#start");
  console.log("재는 중 (5분)");
  await page.waitForFunction(() => !document.querySelector("#save").disabled, null, { timeout: 330_000, polling: 1000 });
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#save")]);
  const file = join(out, download.suggestedFilename());
  await download.saveAs(file);
  await page.screenshot({ path: join(out, "결과.png"), fullPage: true });
  const json = JSON.parse(readFileSync(file, "utf8"));
  if (JSON.stringify(json).includes(host)) throw new Error("내려받은 JSON 에 서버 주소가 들어 있다");
  const s = json.summary;
  const f = (v) => (v == null ? "-" : v.toFixed(1));
  console.log(table(["환경", "보낸/받은", "평균", "95번째", "가장 나쁨", "튀는 정도", "끊김", "가장 긴 빈 시간", "늦은 보내기", "페이지 오류"], [[json.env, `${s.sent}/${s.received}`, f(s.meanMs), f(s.p95Ms), f(s.worstMs), f(s.jitterMs), String(s.stalls), f(s.longestGapMs), String(json.notes.lateSends), String(errors.length)]]));
  console.log(`내려받은 JSON 과 화면 사진: ${relative(ROOT, out)}/`);
  code = errors.length || json.notes.lateSends ? 1 : 0;
} catch (e) {
  console.error(`멈춤: ${hide(e.message)}`);
} finally {
  await browser.close();
}
exitWith(code, "실패가 있다 (페이지 오류, 늦은 보내기, 멈춤)", "끝까지 쟀다");
