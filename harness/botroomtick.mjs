// 서버 한 틱의 무거운 셈 가르기 장면 판 (기획서 5-12 의 '서울 33ms 줄', docs/하네스.md 60장). 서버를 띄우지 않고 가상 시계 로비에서
// 서울 공개 판과 같은 꼴 (폭탄전 방 셋, 방마다 서 있는 사람 셋 + 봇 일곱) 을 돌려, 틱마다 로비 한 걸음 (모든 방) 의 벽시계 ms 와
// 그 틱에 수류탄 미리 굴리기 (shared/bot/body.js 의 simLandRaw) 를 몇 번 했는지를 센다. 같은 씨앗이면 봇이 하는 일은 같다
// (봇의 시간과 난수는 게임 시계와 씨앗, 5단계 약속). 그래서 무거운 틱 번호를 찾은 뒤 --profile <틱> 으로 그 틱만 V8 프로파일러로 가른다.
//
//   cd harness && node botroomtick.mjs [--minutes 10] [--seed 1] [--rooms 3]
//   cd harness && node botroomtick.mjs --seed 1 --profile 1697      # 그 틱만 프로파일 (자기 시간이 큰 함수)
//   --trace <파일>: 틱마다 봇의 입력, 자리, 시선을 글자로 남긴다 (고치기 전과 뒤의 '같음' 견줌)

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = opt("--root", ROOT);
const MINUTES = Number(opt("--minutes", 10));
const SEED = Number(opt("--seed", 1));
const ROOMS = Number(opt("--rooms", 3));
const HUMANS = Number(opt("--humans", 3));
const PROFILE = opt("--profile", null) == null ? null : Number(opt("--profile"));
const TRACE = opt("--trace", null);
const R = await import(pathToFileURL(join(SRC, "server", "src", "lobby.js")).href);
const P = await import(pathToFileURL(join(SRC, "shared", "net", "protocol.js")).href);
const B = await import(pathToFileURL(join(SRC, "shared", "bot", "body.js")).href);
const plan = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const out = makeOutDir("botroomtick");

const lobby = R.createLobby({ plan, map: "byeotgol", seed: SEED });
// 서버가 켜질 때처럼 봇을 데운다 (server/src/main.js 와 같게, 있으면)
const bots = await import(pathToFileURL(join(SRC, "server", "src", "bots.js")).href);
if (bots.warmBots) bots.warmBots(plan, lobby.boxes);
// --think-cap N: 판단 미루기의 상한 (server/src/bots.js 의 BOT_THINK_ROUTES, 기획서 5-12). off 면 끈 판 (고치기 전과 같은 셈)
if (opt("--think-cap", null) != null && bots.BOT_THINK_ROUTES) bots.BOT_THINK_ROUTES.cap = opt("--think-cap") === "off" ? Infinity : Number(opt("--think-cap"));
const rooms = [];
// 방을 연다 (서울 판처럼 방 사이 20초). 여는 동안의 틱도 센다: 서버가 켜진 뒤 첫 방의 첫 싸움 (5-9 의 69ms 틱) 이 여기 든다
function openRoom(k) {
  const host = R.connect(lobby, () => {});
  R.receive(lobby, host, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: `서있음${k}0`, create: true, mode: "bomb", bots: true }));
  const room = host.room;
  for (let h = 1; h < HUMANS; h++) {
    const c = R.connect(lobby, () => {});
    R.receive(lobby, c, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: `서있음${k}${h}`, room: room.name }));
  }
  rooms.push(room);
}
const TICKS = MINUTES * 3600;
const sims = () => B.SIM_STATS?.raw ?? null;
const per = [];
const trace = [];
let session = null;
let profiled = null;
for (let t = 0; t < TICKS; t++) {
  if (t % 1200 === 0 && rooms.length < ROOMS) openRoom(rooms.length);
  if (PROFILE === t) {
    session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 50 });
    await session.post("Profiler.start");
  }
  const s0 = sims();
  const a = performance.now();
  R.stepLobby(lobby);
  const ms = performance.now() - a;
  if (session) {
    const { profile } = await session.post("Profiler.stop");
    session.disconnect();
    session = null;
    const self = new Map();
    const dt = profile.timeDeltas ?? [];
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    profile.samples.forEach((id, i) => {
      const n = byId.get(id);
      const key = `${n.callFrame.functionName || "(이름 없음)"} ${n.callFrame.url.split("/").slice(-2).join("/")}:${n.callFrame.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
    });
    const top = [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 15);
    console.log(`틱 ${t}: ${ms.toFixed(2)}ms (프로파일러를 켠 채), 미리 굴리기 ${sims() - s0}번`);
    console.log(table(["함수", "자기 시간 ms"], top.map(([k, v]) => [k, v.toFixed(2)])));
    // 프로파일 원본은 남기지 않는다: 시각과 번호의 긴 숫자가 비밀값 검사의 계정 번호 모양에 걸렸다 (2026-11-22). 자기 시간 표만 결과에
    profiled = { tick: t, ms, top };
  }
  // 방마다 이 틱의 봇 나눔 (server/src/bots.js 의 botPart): 판단과 몸이 가장 큰 방의 판단 ms, 새로 셈한 길, 한도에 막힌 길
  const bp = rooms.map((r) => r.botPart ?? {});
  const big = bp.reduce((w, x) => ((x.think ?? 0) > (w.think ?? 0) ? x : w), {});
  per.push([t, ms, s0 == null ? null : sims() - s0, rooms.map((r) => r.match?.phase ?? "-").join(""), +(big.think ?? 0).toFixed(2), bp.reduce((a, x) => a + (x.routeNew ?? 0), 0), bp.reduce((a, x) => a + (x.routeDenied ?? 0), 0), bp.reduce((a, x) => a + (x.deferred ?? 0), 0)]);
  if (TRACE) for (const r of rooms) for (const s of r.seats.values()) if (s.bot) trace.push(`${t} ${rooms.indexOf(r)} ${s.id} ${JSON.stringify(s.last ?? null)} ${s.game?.player ? [s.game.player.x, s.game.player.y, s.game.player.z, s.game.player.yaw, s.game.player.pitch].map((v) => v?.toFixed?.(5)).join(",") : "-"}`);
}
const sorted = [...per].sort((x, y) => y[1] - x[1]);
const q = (k) => [...per].map((x) => x[1]).sort((x, y) => x - y)[Math.floor(per.length * k)];
const heavy = per.filter((x) => x[1] > 8);
const avgSims = (xs) => (xs.length && xs[0][2] != null ? (xs.reduce((a, x) => a + x[2], 0) / xs.length).toFixed(1) : "-");
console.log(table(["틱", "ms", "미리 굴리기", "방 상태", "가장 큰 방 판단 ms", "새로 셈한 길 (방 셋 합)", "한도에 막힌 길"], sorted.slice(0, 15).map(([t, ms, s, ph, th, rn, rd]) => [t, ms.toFixed(2), s ?? "-", ph, th ?? "-", rn ?? "-", rd ?? "-"].map(String))));
const routeTicks = per.filter((x) => x[5] > 0);
console.log(`새로 셈한 길이 있는 틱 ${routeTicks.length}, 한 틱에 가장 많이 ${Math.max(0, ...per.map((x) => x[5] ?? 0))}, 모두 ${per.reduce((a, x) => a + (x[5] ?? 0), 0)}, 한도에 막힌 길 모두 ${per.reduce((a, x) => a + (x[6] ?? 0), 0)}, 판단을 미룬 봇 틱 ${per.reduce((a, x) => a + (x[7] ?? 0), 0)}, 첫 방이 연 뒤 첫 싸움 (틱 2215 언저리) 의 가장 긴 틱 ${Math.max(...per.slice(2150, 2300).map((x) => x[1])).toFixed(2)}ms`);
console.log(`틱 ${per.length}, 99번째 ${q(0.99).toFixed(2)}ms, 99.9번째 ${q(0.999).toFixed(2)}ms, 가장 긴 ${sorted[0][1].toFixed(2)}ms, 8ms 넘은 틱 ${heavy.length} (그 틱의 미리 굴리기 평균 ${avgSims(heavy)}번, 모든 틱 ${avgSims(per)}번)`);
const result = { seed: SEED, rooms: ROOMS, humans: HUMANS, minutes: MINUTES, ticks: per.length, p99: q(0.99), p999: q(0.999), max: sorted[0][1], over8: heavy.length, top: sorted.slice(0, 30), simsHeavy: avgSims(heavy), simsAll: avgSims(per), profiled };
if (TRACE) {
  writeFileSync(TRACE, trace.join("\n"));
  result.traceHash = createHash("sha256").update(trace.join("\n")).digest("hex").slice(0, 16);
  console.log(`봇 자취 ${trace.length}줄, 해시 ${result.traceHash}`);
}
writeFileSync(join(out, "결과.json"), JSON.stringify(result, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(0);
