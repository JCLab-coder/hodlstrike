// 배포가 사람에게 보이는 멈춤을 만드는가 (2026-11-19 감독 지시, 기획서 5-9, docs/하네스.md 57장).
// 배포(server/deploy/deploy.mjs)를 돌리는 동안 이 맥에서 사람처럼 서울 게임 서버를 찔러 본다.
//  - 0.2초마다: 첫 페이지(https)가 200 으로 오는가, 새 웹소켓이 열린 방 목록({ t: "rooms" })에 답하는가 (2초 안)
//  - 1초마다: 새 웹소켓이 방을 열어 welcome 을 받는가 (3초 안, 하네스 열쇠를 실어 목록에는 보이지 않는다)
//  - 배포 전부터 방에 붙어 60Hz 로 입력을 보내는 사람 둘: 배포가 끝나고 10초 뒤까지 끊기지 않는가, snap 이 1초 넘게 멎지 않는가
// 금 (재기 전에 정함, 2026-11-19):
//  1) 사람이 못 들어온 초 0: 찌른 것 가운데 하나라도 실패한 1초(벽시계 초) 수. 배포 시작 5초 전부터 끝난 뒤 10초까지
//  2) 미리 붙어 있던 사람의 끊김 0, snap 이 1초 넘게 멎은 번 0
//  3) 배포가 끝까지 성공 (welcome 확인까지)
// 일부러 틀린 판: --bad (deploy.mjs --hard, 지금 포트의 프로세스를 제자리에서 다시 켠다: 옛 배포와 같다). 1) 과 2) 가 떨어져야 한다.
//
//   cd harness && npm run deploylive
//   cd harness && npm run deploylive -- --bad
//   재기 서버: HS_ADDR_FILE=/tmp/hs-재기서버주소.txt HS_SITE=http://127.0.0.1:18080 npm run deploylive -- --test-server (터널은 testserver.mjs tunnel)

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { useUnlisted } from "./unlisted.mjs";

const BAD = process.argv.includes("--bad");
// --test-server: 재기 서버(harness/testserver.mjs)에서. HS_ADDR_FILE 과 HS_SITE(터널) 를 함께 준다
const TESTSRV = process.argv.includes("--test-server");
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
const protocol = await import(pathToFileURL(join(ROOT, "shared", "net", "protocol.js")).href);
await useUnlisted(remote);
const GOLD = { blockedSeconds: 0, drops: 0, stalls: 0 };
const out = makeOutDir("deploylive");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: remote.mask(String(value)), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
const URL_WS = remote.gameUrl();
const PAGE = remote.pageUrl();

// 찌르기 하나. 돌려주는 것: 성공 여부
const probes = []; // [벽시계 ms, 종류, 성공, 걸린 ms]
async function probePage() {
  const t = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2000);
  const ok = await fetch(PAGE, { signal: ctl.signal, cache: "no-store" }).then((r) => r.status === 200).catch(() => false);
  clearTimeout(timer);
  probes.push([t, "page", ok, Date.now() - t]);
}
function probeWs(kind) {
  const t = Date.now();
  return new Promise((res) => {
    const ws = new WebSocket(URL_WS);
    const done = (ok) => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      probes.push([t, kind, ok, Date.now() - t]);
      res(ok);
    };
    const timer = setTimeout(() => done(false), kind === "rooms" ? 2000 : 3000);
    ws.onopen = () => ws.send(JSON.stringify(kind === "rooms" ? { t: "rooms" } : { t: "hello", protocol: protocol.PROTOCOL, name: "배포찌르기", create: true }));
    let retried = false;
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (kind === "rooms" && m.t === "rooms") done(true);
      if (kind === "welcome" && m.t === "welcome") done(true);
      // 규약 판을 올리는 배포 (2026-11-20, 규약 20): 배포 전 서버는 옛 판으로만 받는다. 그 서버가 알려 준 판으로 한 번 더 인사한다 (그 판의 화면처럼)
      const v = m.t === "error" && m.code === "protocol" && !retried ? Number(String(m.reason).match(/서버 (\d+)/)?.[1]) : NaN;
      if (Number.isFinite(v)) (retried = true), ws.send(JSON.stringify({ t: "hello", protocol: v, name: "배포찌르기", create: true }));
      else if (m.t === "error") done(false);
    };
    ws.onerror = () => done(false);
  });
}

// 미리 붙어 있는 사람 둘 (같은 방)
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
const players = [];
function player(i, room) {
  const p = { i, ws: new WebSocket(URL_WS), welcome: null, closed: null, lastSnap: 0, stalls: 0, longest: 0, seq: 0 };
  const hello = (v) => p.ws.send(JSON.stringify({ t: "hello", protocol: v, name: `머문이${i}`, ...(room ? { room } : { create: true }) }));
  p.ws.onopen = () => hello(protocol.PROTOCOL);
  p.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    // 배포 전부터 놀던 사람은 배포 전 서버의 판으로 (규약을 올리는 배포에서 거절되면 서버가 알려 준 판으로 다시 인사한다)
    const v = m.t === "error" && m.code === "protocol" && !p.retried ? Number(String(m.reason).match(/서버 (\d+)/)?.[1]) : NaN;
    if (Number.isFinite(v)) (p.retried = true), hello(v);
    if (m.t === "welcome") p.welcome = m;
    else if (m.t === "snap") {
      const now = performance.now();
      if (p.lastSnap && p.counting) {
        const gap = now - p.lastSnap;
        p.longest = Math.max(p.longest, gap);
        if (gap > 1000) p.stalls += 1;
      }
      p.lastSnap = now;
    } else if (m.t === "ping") p.ws.send(JSON.stringify({ t: "pong", n: m.n }));
  };
  p.ws.onclose = (e) => (p.closed ??= { at: Date.now(), code: e.code });
  p.ws.onerror = () => {};
  players.push(p);
  return p;
}
let tick = 0;
const t0 = performance.now();
const pump = setInterval(() => {
  const due = Math.floor(((performance.now() - t0) / 1000) * 60);
  while (tick < due) {
    tick += 1;
    for (const p of players) if (p.welcome && p.ws.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "input", seq: p.seq++, input: protocol.wireInput({ ...NEUTRAL, forward: tick % 240 < 120, yaw: tick * 0.01, pitch: 0 }) }));
  }
}, 4);

const record = { bad: BAD };
let deployOk = false;
let deployFrom = null;
let deployTo = null;
let probing = true;
try {
  const a = player(1, null);
  for (let k = 0; k < 100 && !a.welcome; k++) await wait(100);
  if (!a.welcome) throw new Error("미리 붙을 사람이 방에 들어가지 못했다");
  player(2, a.welcome.room);
  for (let k = 0; k < 100 && !players[1].welcome; k++) await wait(100);
  for (const p of players) p.counting = true;
  log(`미리 붙은 사람 ${players.filter((p) => p.welcome).length}`);
  // 찌르기 고리
  const loops = [
    (async () => {
      while (probing) {
        probePage();
        probeWs("rooms");
        await wait(200);
      }
    })(),
    (async () => {
      while (probing) {
        probeWs("welcome");
        await wait(1000);
      }
    })(),
  ];
  await wait(5000);
  deployFrom = Date.now();
  log(`배포 시작${BAD ? " (--hard: 제자리 다시 켜기, 일부러 틀린 판)" : ""}`);
  const d = spawn(process.execPath, [join(ROOT, "server", "deploy", "deploy.mjs"), ...(BAD ? ["--hard"] : []), ...(TESTSRV ? ["--test-server"] : [])], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  let dout = "";
  d.stdout.on("data", (x) => (dout += x));
  d.stderr.on("data", (x) => (dout += x));
  const code = await new Promise((r) => d.on("close", r));
  deployTo = Date.now();
  deployOk = code === 0;
  record.deployLog = remote.mask(dout).split("\n").filter((l) => /^\[|판 넘기|포트|옮겼|비우|nginx|끝낸다|실패/.test(l));
  log(`배포 끝 (종료 코드 ${code}, ${((deployTo - deployFrom) / 1000).toFixed(1)}초)`);
  for (const l of record.deployLog) console.log("   ", l);
  await wait(10_000);
  probing = false;
  await Promise.all(loops);
  await wait(3500);
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
} finally {
  probing = false;
  clearInterval(pump);
  for (const p of players) p.ws.close();
}

// ------------------------------------------------------------ 셈
const from = (deployFrom ?? Date.now()) - 5000;
const to = (deployTo ?? Date.now()) + 10_000;
const inWin = probes.filter(([t]) => t >= from && t <= to);
const failSecs = new Map();
for (const [t, kind, ok] of inWin) if (!ok) failSecs.set(Math.floor(t / 1000), [...(failSecs.get(Math.floor(t / 1000)) ?? []), kind]);
const count = (k) => inWin.filter((p) => p[1] === k).length;
const fails = (k) => inWin.filter((p) => p[1] === k && !p[2]).length;
record.probes = inWin;
record.failSeconds = [...failSecs.entries()].map(([s, k]) => [new Date(s * 1000).toISOString().slice(11, 19), k.join(",")]);
row(
  "사람이 못 들어온 초 (배포 5초 전부터 끝난 뒤 10초까지, 찌른 것 하나라도 실패한 1초)",
  `${failSecs.size}초 (페이지 실패 ${fails("page")} / ${count("page")}, 방 목록 ${fails("rooms")} / ${count("rooms")}, 방 열기 welcome ${fails("welcome")} / ${count("welcome")})${failSecs.size ? `: ${record.failSeconds[0][0]} ~ ${record.failSeconds.at(-1)[0]} UTC` : ""}`,
  `${GOLD.blockedSeconds}초`,
  inWin.length > 100 && failSecs.size === GOLD.blockedSeconds,
);
const drops = players.filter((p) => p.closed && p.closed.at <= to).length;
row("배포 전부터 놀던 사람의 끊김", `${drops} / ${players.length}${players.filter((p) => p.closed).map((p) => ` (코드 ${p.closed.code})`).join("")}`, `${GOLD.drops}`, players.length === 2 && players.every((p) => p.welcome) && drops === GOLD.drops);
const stalls = players.reduce((s, p) => s + p.stalls, 0);
row("배포 전부터 놀던 사람의 snap 이 1초 넘게 멎은 번", `${stalls}번 (가장 긴 snap 사이 ${Math.max(...players.map((p) => p.longest)).toFixed(0)}ms)`, `${GOLD.stalls}번`, stalls === GOLD.stalls && drops === 0);
row("배포가 끝까지 (welcome 확인까지)", deployOk ? `성공, ${((deployTo - deployFrom) / 1000).toFixed(1)}초` : "실패", "성공", deployOk);
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify({ ...record, rows }, null, 1)));
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
