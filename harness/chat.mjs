// 채팅 (기획서 3-5, docs/하네스.md 49.6): 실제 서버 프로세스에 가짜 플레이어 10명(청랑 5, 적호 5)이 한 방에 들어가 1,000줄을 섞어 보낸다.
//  1) 새기와 빠짐: 팀 채팅이 상대 팀에게 닿은 번 0, 전체 채팅이 방 사람(보낸 사람 포함)에게 닿지 않은 번 0, 팀 채팅이 같은 팀에게 닿지
//     않은 번 0. 받은 줄의 보낸 사람, 팀, 범위가 보낸 것과 같은지.
//  2) 거절: 121자는 거절(error chattext)되고 아무에게도 닿지 않는다. 1초 안에 4줄을 보내면 넷째가 거절(error chatfast)되고 앞의 셋은
//     닿는다. '<img src=x onerror=alert(1)>' 는 받아서 글자 그대로 닿는다 (화면에 HTML 로 해석되지 않는지는 chatlive.mjs 가 본다).
//  3) 참고: 가짜 플레이어 사이에서 보낸 때부터 받은 때까지 (같은 Node, 화면을 거치지 않는다). 금은 배포 빌드 두 창으로 chatlive.mjs 가 잰다.
//
//   cd harness && npm run chat

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, onShutdown, ROOT, table } from "./lib.mjs";
import { PROTOCOL } from "../shared/net/protocol.js";

// 기획서 3-5 의 금
const GOLD = { bots: 10, lines: 1000, perSecond: 3, maxLen: 120 };
const SEND_EVERY_MS = 400; // 가짜 플레이어마다 0.4초에 한 줄 (1초에 2.5줄, 상한 3줄 아래)

const out = makeOutDir("chat");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await wait(10);
  }
  return cond();
};

const server = spawn(process.execPath, [join(ROOT, "server", "src", "main.js")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const URL_WS = `ws://127.0.0.1:${port}/ws`;

// 가짜 플레이어: 받은 채팅과 거절을 모두 적는다 (틱의 입력은 보내지 않는다. 채팅만 본다)
function bot(i, where) {
  const b = { i, welcome: null, error: null, chats: [], errors: [] };
  const ws = new WebSocket(URL_WS);
  b.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: `c${i}`, ...where }));
  ws.onmessage = (e) => {
    const at = performance.now();
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome") b.welcome = msg;
    if (msg.t === "error") {
      if (b.welcome) b.errors.push(msg);
      else b.error = msg;
    }
    if (msg.t === "chat") b.chats.push({ ...msg, at });
  };
  ws.onerror = () => {};
  b.say = (text, team) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: "chat", text, team }));
  b.close = () => ws.close();
  return b;
}

const record = { gold: GOLD };
const bots = [];
try {
  // 10명: 첫 사람이 청랑으로 방을 열고, 나머지는 청랑과 적호를 번갈아 바라며 들어온다 (5 대 5)
  bots.push(bot(0, { create: true, team: "wolf" }));
  await until(() => bots[0].welcome || bots[0].error, 5000);
  const room = bots[0].welcome?.room;
  for (let i = 1; i < GOLD.bots; i++) bots.push(bot(i, { room, team: i % 2 ? "tiger" : "wolf" }));
  await until(() => bots.every((b) => b.welcome || b.error), 5000);
  record.teams = bots.map((b) => b.welcome?.team);

  // 1,000줄: 가짜 플레이어마다 0.4초에 한 줄, 반은 팀 채팅. 줄 이름이 줄 번호다
  const sent = [];
  let n = 0;
  let k = 0;
  await new Promise((res) => {
    // 40ms 마다 한 사람씩 차례로: 가짜 플레이어마다 0.4초에 한 줄
    const timer = setInterval(() => {
      const b = bots[k % GOLD.bots];
      k += 1;
      const team = n % 2 === 0;
      const text = `L${n} 안녕 ${"가나다라마"[n % 5]}`;
      sent.push({ n, from: b.welcome?.id, fromTeam: b.welcome?.team, team, text, at: performance.now() });
      b.say(text, team);
      n += 1;
      if (n >= GOLD.lines) {
        clearInterval(timer);
        res();
      }
    }, SEND_EVERY_MS / GOLD.bots);
  });
  await wait(1000);

  // 거절과 HTML 글자
  const long = "가".repeat(GOLD.maxLen + 1);
  const fast = bots[2];
  const before = fast.errors.length;
  bots[1].say(long, false);
  const img = "<img src=x onerror=alert(1)>";
  await wait(1100);
  bots[3].say(img, false);
  await wait(1100);
  for (let j = 0; j < 4; j++) fast.say(`F${j} 빠르게`, false);
  await wait(1000);

  // ---------------------------------------------------- 줄
  let leak = 0;
  let miss = 0;
  let wrongMeta = 0;
  const lat = [];
  for (const s of sent) {
    for (const b of bots) {
      const got = b.chats.find((c) => c.text === s.text);
      const sameTeam = b.welcome?.team === s.fromTeam;
      const should = !s.team || sameTeam;
      if (got && !should) leak += 1;
      if (!got && should) miss += 1;
      if (got && (got.from !== s.from || got.scope !== (s.team ? "team" : "all") || got.team !== s.fromTeam)) wrongMeta += 1;
      if (got && b.welcome?.id !== s.from) lat.push(got.at - s.at);
    }
  }
  const teamLines = sent.filter((s) => s.team).length;
  const delivered = bots.reduce((a, b) => a + b.chats.filter((c) => /^L\d+ /.test(c.text)).length, 0);
  row(`새기: ${GOLD.lines}줄 가운데 팀 채팅 ${teamLines}줄이 상대 팀에게 닿은 번`, `${leak}`, "0", leak === 0 && delivered > 0);
  row("빠짐: 닿아야 할 사람에게 닿지 않은 번 (전체는 방 전원, 팀은 같은 팀)", `${miss} (닿은 줄 ${delivered})`, "0", miss === 0 && delivered > 0);
  row("받은 줄의 보낸 사람, 팀, 범위가 보낸 것과 같음", `다른 번 ${wrongMeta}`, "0", wrongMeta === 0 && delivered > 0);

  const longGot = bots.filter((b) => b.chats.some((c) => c.text === long)).length;
  const longErr = bots[1].errors.find((e) => e.code === "chattext");
  row(`거절: ${GOLD.maxLen + 1}자`, `${longErr ? "거절 (chattext)" : "거절 없음"}, 닿은 사람 ${longGot}`, "거절 (chattext), 닿은 사람 0", !!longErr && longGot === 0);
  const fastGot = [0, 1, 2, 3].map((j) => bots.filter((b) => b.chats.some((c) => c.text === `F${j} 빠르게`)).length);
  const fastErr = fast.errors.slice(before).filter((e) => e.code === "chatfast").length;
  row("거절: 1초 안에 4줄", `닿은 사람 ${fastGot.join(", ")}, 거절 ${fastErr}번`, `앞의 셋은 ${GOLD.bots}명, 넷째 0명, 거절 1번 (chatfast)`, fastGot.slice(0, 3).every((v) => v === GOLD.bots) && fastGot[3] === 0 && fastErr === 1);
  const imgGot = bots.filter((b) => b.chats.some((c) => c.text === img)).length;
  row("'<img src=x onerror=alert(1)>' 가 글자 그대로", `닿은 사람 ${imgGot}`, `${GOLD.bots}명`, imgGot === GOLD.bots);

  lat.sort((a, b) => a - b);
  const p95 = lat.length ? lat[Math.floor(0.95 * (lat.length - 1))] : NaN;
  record.latency = { n: lat.length, p50: lat[Math.floor(0.5 * (lat.length - 1))], p95, max: lat.at(-1) };
  row("참고: 가짜 플레이어 사이 보낸 때부터 받은 때까지 (화면 없음)", lat.length ? `95번째 ${p95.toFixed(1)}ms, 가장 긴 ${lat.at(-1).toFixed(1)}ms (${lat.length}번)` : "못 잼 (받은 줄이 없다)", "참고 (금은 chatlive.mjs)", true);
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
} finally {
  for (const b of bots) b.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
