// 시작 자리와 팀을 주소로 고를 수 없는가 (기획서 3-7, docs/하네스.md 49.8). 시작 자리는 서버가 정한다. 들어갈 때 보낸 spawn 은 하네스가
// 서버를 띄울 때만 끼워 넣는 길(testseat.mjs)에서만 받고, 화면은 주소의 ?team= 을 싣지 않는다 (팀은 방 안의 팀 버튼으로).
//  1) 배포 빌드 + 배포하는 방식 그대로 띄운 서버 (node server/src/main.js --static, 시험 자리 길 꺼짐), 실제 크롬:
//     주소 없이 방을 만들어 들어간 사람과, 주소에 ?spawn=attack_3&team=<기본과 다른 팀> 을 넣고 방을 만든 사람의 시작 자리와 팀이 같다.
//  2) 같은 서버에 Node 로 hello 에 spawn 을 직접 실어 보내도 그 자리에 서지 않는다 (화면을 고쳐 보내는 사람).
//  3) 서버가 시작할 때 '시험 자리 길이 켜져 있다' 경고를 찍지 않는다.
//  4) 대조: 시험 자리 길을 켠 서버에서는 같은 주소의 ?spawn= 을 받는다 (길이 살아 있어 이 검사가 재는 것이 맞다).
//
//   cd harness && npm run seatgate
//   cd harness && npm run seatgate -- --root <다른 작업 사본>   # 그 사본의 client 와 server 로 (고치기 전과 견주기)

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";
import { PROTOCOL } from "../shared/net/protocol.js";

const args = process.argv.slice(2);
const SRC = resolve(args.includes("--root") ? args[args.indexOf("--root") + 1] : ROOT);
const out = makeOutDir("seatgate");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-seatgate-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);

async function startServer(testSeat) {
  const proc = spawn(process.execPath, [...(testSeat ? TEST_SEAT : []), join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  onShutdown(() => proc.exitCode == null && proc.kill("SIGTERM"));
  let err = "";
  proc.stderr.on("data", (d) => (err += d));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
    proc.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
  });
  return { proc, port, stderr: () => err, stop: () => proc.exitCode == null && proc.kill("SIGTERM") };
}

const browser = await launchLive();
// 실제 크롬으로 방을 만들어 들어가 서버가 정한 시작 자리와 팀을 읽는다 (화면의 data-spawn, data-team)
async function enter(port, query) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/${query}`, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  await page.click("#nick");
  await page.keyboard.type("가람", { delay: 30 });
  await page.click("#make-room");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  const got = await page.evaluate(() => ({ spawn: document.body.dataset.spawn, team: document.body.dataset.team }));
  await ctx.close();
  return got;
}
// Node 로 hello 를 직접 (spawn 과 팀을 실어)
function hello(port, extra) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const t = setTimeout(() => rej(new Error("welcome 이 5초 안에 오지 않았다")), 5000);
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: "나", create: true, ...extra }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t !== "welcome") return;
      clearTimeout(t);
      ws.close();
      res({ spawn: m.spawn, team: m.team });
    };
  });
}

const record = {};
try {
  // ---------------------------------------------------- 배포하는 방식 그대로 (시험 자리 길 꺼짐)
  const live = await startServer(false);
  const plain = await enter(live.port, "");
  const other = plain.team === "tiger" ? "wolf" : "tiger";
  const want = "attack_3" === plain.spawn ? "defend_3" : "attack_3";
  const asked = await enter(live.port, `?spawn=${want}&team=${other}`);
  record.live = { plain, asked, want, other };
  row(
    `배포 빌드, 배포 서버: 주소에 ?spawn=${want}&team=${other} 를 넣고 방을 만들었을 때`,
    `시작 자리 ${asked.spawn}, 팀 ${asked.team} (주소 없이 ${plain.spawn}, ${plain.team})`,
    "주소 없이 들어간 것과 같다",
    asked.spawn === plain.spawn && asked.team === plain.team && asked.spawn !== want,
  );
  const direct = await hello(live.port, { spawn: want });
  record.direct = direct;
  row(`배포 서버: Node 로 hello 에 spawn: ${want} 를 직접 실어 보냈을 때`, `시작 자리 ${direct.spawn}`, `${want} 가 아니다`, direct.spawn !== want);
  const warned = /시험 자리 길이 켜져 있다/.test(live.stderr());
  row("배포 서버가 시작할 때 '시험 자리 길' 경고", warned ? "찍었다" : "없다", "없다", !warned);
  live.stop();

  // ---------------------------------------------------- 대조: 시험 자리 길을 켠 서버
  const test = await startServer(true);
  const asked2 = await enter(test.port, `?spawn=${want}&team=${other}`);
  record.test = asked2;
  row(`대조: 시험 자리 길을 켠 서버에서 같은 주소`, `시작 자리 ${asked2.spawn}, 팀 ${asked2.team}`, `시작 자리는 ${want} (팀은 주소로 고르지 않는다: ${plain.team})`, asked2.spawn === want && asked2.team === plain.team);
  const warned2 = /시험 자리 길이 켜져 있다/.test(test.stderr());
  row("대조: 시험 자리 길을 켠 서버의 경고", warned2 ? "찍었다" : "없다", "찍었다", warned2);
  test.stop();
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
}
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
