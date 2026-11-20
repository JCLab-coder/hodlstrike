// 봇 따라가기 (2026-11-19 저자 지시 '봇이 움직일 때 막 헛돈다', 기획서 5-9 더함, docs/하네스.md 57장).
// 배포 빌드를 실제 크롬 한 창 (화면 없는 크롬, 그래픽 카드) 과 실제 시계로. 이 맥의 서버 (배포처럼 시험 자리 길 없이) 에 botfollowtap.mjs 를
// 끼워 봇마다 세 틱에 한 번 자리, 시선, 할 일, 의도, 몸 상태를 적는다. 사람은 '폭탄전 방 만들기' (봇 보통, 팀마다 5) 로 방을 열고,
// 싸움이 열리면 제 발 앞에 세열을 던져 쓰러진 뒤 같은 팀 봇을 구경한다 (구경은 그 봇의 눈). 화면을 장마다 받는다.
// 셈: 봇 검증 (botteamwork.mjs) 과 같은 '갈 곳이 있는데 2초 제자리' (몸에 길이 있고 싸우지 않는데 2초 동안 0.3m 도 못 간 일) 를 서버 기록에서
// 찾아, 그때의 의도로 까닭을 가른다: 섬광 등지기 (가는 곳 없음, 볼 곳, noAlert), 판단의 기다림 (가는 곳 없음), 간격 기다림, 비켜 기다림,
// 던지기, 막힘 (키를 누르는데 못 감), 그 밖. 제자리 동안 시선이 돈 크기 (도) 를 함께 적는다 ('헛돎' 은 서서 도는 것).
// 구경하던 봇의 제자리는 그 2초의 장 여덟을 그림판으로 (사람이 연다).
//
//   cd harness && node botfollow.mjs [--rounds 6] [--root <작업 사본> --label 고치기전]

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", SRC === resolve(ROOT) ? "지금" : "사본");
const ROUNDS = Number(opt("--rounds", 6));
const OUT = join(makeOutDir("botfollow"), LABEL);
mkdirSync(join(OUT, "장면"), { recursive: true });
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const DIST = mkdtempSync(join(tmpdir(), "hodlstrike-botfollow-"));
onShutdown(() => rmSync(DIST, { recursive: true, force: true }));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), DIST, {}, { deploy: true });
const TAP = join(OUT, "봇기록.jsonl");
const server = spawn(process.execPath, ["--import", join(ROOT, "harness", "botfollowtap.mjs"), join(SRC, "server", "src", "main.js"), "--static", DIST, "--stats", join(OUT, "서버기록.jsonl")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1", HODL_BOTTAP_FILE: TAP, HODL_BOTFOLLOW_DOWN: "1" }, stdio: ["ignore", "pipe", "ignore"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 20초 안에 듣기 시작하지 않았다")), 20_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
});
const BASE = `http://127.0.0.1:${port}`;
const browser = await launchLive();
const errors = [];

function trace() {
  const tr = (window.__bf = { me: null, team: null, r: null, rounds: [], spec: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team);
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ at: Date.now(), phase: m.phase, round: m.round, result: m.result ?? null });
        } catch {}
      });
    }
  };
  // 구경 대상 (data-spectate 의 첫 칸) 이 바뀔 때마다 [벽시계, 대상]
  // (문서가 생긴 뒤에 붙인다: init script 는 문서보다 먼저 돈다)
  const watch = () =>
    new MutationObserver(() => {
      const v = document.body?.dataset.spectate?.split(":")[0] ?? null;
      if (v !== (tr.spec.at(-1)?.[1] ?? null)) tr.spec.push([Date.now(), v]);
    }).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ["data-spectate"] });
  if (document.documentElement) watch();
  else document.addEventListener("DOMContentLoaded", watch);
}

const ctx = await browser.newContext({ viewport: VIEWPORT });
await ctx.addInitScript(pointerLockStandIn);
await ctx.addInitScript(trace);
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${BASE}/`, { timeout: 60_000 });
await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
await page.click("#nick");
await page.keyboard.type("따라가기", { delay: 30 });
await page.click("#make-bomb");
await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
log("방에 들어감");

// 화면 받기
mkdirSync(join(OUT, "장"), { recursive: true });
registerFrames(join(OUT, "장"), join(OUT, "화면.webm"));
const cdp = await ctx.newCDPSession(page);
const frames = [];
cdp.on("Page.screencastFrame", async (f) => {
  const file = join(OUT, "장", String(frames.length + 1).padStart(5, "0") + ".jpg");
  writeFileSync(file, Buffer.from(f.data, "base64"));
  frames.push({ file, t: f.metadata.timestamp * 1000 });
  await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });

let done = 0;
let lastFight = null;
const tEnd = Date.now() + (ROUNDS + 2) * 150_000;
while (done < ROUNDS && Date.now() < tEnd) {
  const st = await page.evaluate(() => ({ r: window.__bf.r, hp: Number(document.getElementById("hp")?.textContent ?? "0") }));
  if (st.r?.phase === "fight" && !st.r.result && lastFight !== st.r.round) {
    lastFight = st.r.round;
    log(`라운드 ${st.r.round}: 싸움 (60틱 뒤 서버 시험 길이 사람을 쓰러뜨린다)`);
  }
  if (st.r?.result && st.r.round === lastFight) (done += 1), (lastFight = -st.r.round), log(`라운드 ${st.r.round} 끝 (${JSON.stringify(st.r.result)})`);
  await wait(300);
}
await cdp.send("Page.stopScreencast").catch(() => {});
const tr = await page.evaluate(() => window.__bf);
await ctx.close();
server.kill("SIGTERM");
await new Promise((r) => server.on("exit", r));

// ------------------------------------------------------------ 셈
const lines = readFileSync(TAP, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const byBot = new Map();
for (const l of lines) (byBot.get(l[2]) ?? byBot.set(l[2], []).get(l[2])).push(l);
const WIN = 40; // 세 틱마다 한 줄이라 2초 = 40줄
const stands = [];
for (const [id, L] of byBot) {
  let hold = 0;
  for (let i = WIN; i < L.length; i++) {
    if (hold > 0) {
      hold--;
      continue;
    }
    const w = L.slice(i - WIN, i);
    if (w.at(-1)[1] - w[0][1] > WIN * 3 + 6) continue; // 쓰러졌다 다시 태어남 등으로 끊긴 창
    // 싸움 동안만 (할 일 wait 는 준비와 라운드 끝. 봇 검증 botteamwork 도 싸움 동안만 센다. 2026-11-20 처음 판은 라운드 끝의 기다림까지 세었다)
    if (w.some((x) => x[7] === "wait")) continue;
    if (!w.every((x) => x[12] && !x[15] && !x[19] && !x[20])) continue; // 길이 있고 싸우지 않고 E 를 누르지 않고 상대가 안 보임 (봇 검증과 같다)
    if (!w.every((x) => Math.hypot(x[4] - w[0][4], x[5] - w[0][5]) < 0.3)) continue;
    const mid = w[WIN >> 1];
    // 갈래 (2026-11-20 저자 지시): 섬광 기다리기, 던질 칸 찾기와 옮기기, 겨누기 (던지기 준비), 길 막힘, 같은 팀 기다림, 다른 것
    const k = (x) =>
      x[16] && x[18] && (x[18].spot || x[18].move) ? "던질 칸 찾기와 옮기기"
      : x[16] ? "겨누기 (던지기 준비)"
      : x[10].includes("noAlert") ? "섬광 기다리기"
      : x[13] || x[14] ? "같은 팀 기다림 (비켜, 간격)"
      : x[17] || (x[8] && x[11] !== "0000") ? "길 막힘 (키를 누름)"
      : !x[8] ? "다른 것: 판단의 기다림 (가는 곳 없음)"
      : "다른 것";
    const kinds = {};
    for (const x of w) kinds[k(x)] = (kinds[k(x)] ?? 0) + 1;
    const kind = Object.entries(kinds).sort((a, b) => b[1] - a[1])[0][0];
    let turn = 0;
    for (let j = 1; j < w.length; j++) turn += Math.abs(Math.atan2(Math.sin(w[j][6] - w[j - 1][6]), Math.cos(w[j][6] - w[j - 1][6])));
    stands.push({ id, team: mid[3], from: w[0][0], to: w.at(-1)[0], rt: w[0][1], at: [mid[4], mid[5]], task: mid[7], kind, kinds, turnDeg: +((turn * 180) / Math.PI).toFixed(0), flags: mid[10] });
    hold = WIN;
  }
}
// 걸으면서 도는 것 (2026-11-20 저자 지시: '움직일 때 헛돈다' 가 제자리 셈과 같은 것인지): 싸움 동안 봇마다 세 틱 줄을 이어 본다.
//  돎: 0.5초 (10줄) 동안 1m 넘게 움직이면서 시선이 모두 180도 넘게 돈 창 (겹치지 않게 센다)
//  엇갈림: 움직이는 줄 (세 틱에 0.1m 넘게) 가운데 걷는 쪽과 몸이 보는 쪽이 90도 넘게 엇갈린 몫
const spin = { windows: 0, byTask: {}, moving: 0, cross: 0 };
const ang = (a) => Math.atan2(Math.sin(a), Math.cos(a));
for (const [id, L] of byBot) {
  let hold = 0;
  for (let i = 1; i < L.length; i++) {
    const a = L[i - 1];
    const b = L[i];
    if (b[7] === "wait" || b[1] - a[1] > 6) continue;
    const dx = b[4] - a[4];
    const dy = b[5] - a[5];
    if (Math.hypot(dx, dy) > 0.1) {
      spin.moving++;
      const heading = Math.atan2(-dx, dy);
      if (Math.abs(ang(heading - b[6])) > Math.PI / 2) spin.cross++;
    }
    if (hold > 0) {
      hold--;
      continue;
    }
    if (i >= 10) {
      const w = L.slice(i - 10, i + 1);
      if (w.some((x) => x[7] === "wait") || w.at(-1)[1] - w[0][1] > 36) continue;
      let turn = 0;
      for (let j = 1; j < w.length; j++) turn += Math.abs(ang(w[j][6] - w[j - 1][6]));
      if (Math.hypot(w.at(-1)[4] - w[0][4], w.at(-1)[5] - w[0][5]) > 1 && turn > Math.PI) {
        spin.windows++;
        spin.byTask[w[5][7]] = (spin.byTask[w[5][7]] ?? 0) + 1;
        hold = 10;
      }
    }
  }
}
const rounds = tr.rounds.filter((r) => r.result).length || 1;
log(`걸으면서 0.5초에 180도 넘게 돈 창 ${spin.windows} (라운드마다 ${(spin.windows / rounds).toFixed(2)}, 할 일 ${JSON.stringify(spin.byTask)}), 움직이는 줄 가운데 걷는 쪽과 몸이 90도 넘게 엇갈린 몫 ${((100 * spin.cross) / Math.max(1, spin.moving)).toFixed(1)}% (${spin.cross} / ${spin.moving})`);
const byKind = {};
for (const s of stands) byKind[s.kind] = (byKind[s.kind] ?? 0) + 1;
log(`봇 제자리 ${stands.length} (라운드 ${rounds}, 라운드마다 ${(stands.length / rounds).toFixed(2)}): ${JSON.stringify(byKind)}`);
// 구경하던 봇의 제자리 장면
const specAt = (t) => {
  let v = null;
  for (const [at, x] of tr.spec) if (at <= t) v = x;
  return v;
};
const seen = stands.filter((s) => String(specAt(s.from)) === String(s.id) && String(specAt(s.to)) === String(s.id));
const sheets = [];
for (const [n, s] of seen.slice(0, 8).entries()) {
  const picks = [];
  for (let k = 0; k < 8; k++) {
    const t = s.from - 500 + (k * (s.to - s.from + 1000)) / 7;
    const f = frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a), frames[0]);
    picks.push([f.file, `${((t - s.from) / 1000).toFixed(1)}초`]);
  }
  const file = join(OUT, "장면", `제자리${n + 1}_${s.kind}.png`);
  await sheet(browser, picks.map((p) => p[0]), picks.map((p, k) => `${p[1]} 봇 ${s.id} ${s.task} ${k === 0 ? s.kind : ""} ${k === 0 ? `시선 ${s.turnDeg}도 돎` : ""}`), file, 4, 320);
  sheets.push(relative(ROOT, file));
}
if (frames.length) makeVideo(join(OUT, "장"), frames.map((f) => f.t / 1000), join(OUT, "화면.webm"));
await browser.close();
const rows = Object.entries(byKind).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v), (v / rounds).toFixed(2), String(Math.round(stands.filter((s) => s.kind === k).reduce((a, s) => a + s.turnDeg, 0) / v))]);
console.log(table(["까닭", "제자리", "라운드마다", "제자리 동안 시선이 돈 평균 (도)"], rows));
console.log(`구경하던 봇의 제자리 ${seen.length} 가운데 그림판 ${sheets.length}: ${sheets.join(", ")}`);
// 금 (docs/봇.md 3.13 '봇 따라가기 목표', 2026-11-20 재기 전에 정함)
const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const gm = md.match(/<!-- 봇 따라가기 목표 시작 -->([\s\S]*?)<!-- 봇 따라가기 목표 끝 -->/);
if (!gm) throw new Error("docs/봇.md 에 '봇 따라가기 목표' 표가 없다");
const GOLD = {};
for (const [name, key, min, max] of gm[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))) {
  const num = (v) => (v === "-" ? null : Number(v));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
}
// 구경한 라운드: 싸움이 열린 때부터 그 라운드가 갈린 때까지 구경 대상이 봇 (자리 번호) 이었던 때가 있는 라운드
const fights = [];
for (const r of tr.rounds) {
  if (r.phase === "fight" && !r.result && !fights.some((f) => f.round === r.round)) fights.push({ round: r.round, from: r.at, to: Infinity });
  if (r.result) for (const f of fights) if (f.round === r.round && f.to === Infinity) f.to = r.at;
}
const specRounds = fights.filter((f) => tr.spec.some(([at, v], i) => v && v !== "overhead" && at < f.to && (tr.spec[i + 1]?.[0] ?? Infinity) > f.from)).length;
const vals = { follow_cross: (100 * spin.cross) / Math.max(1, spin.moving), follow_spec_rounds: specRounds, follow_walk_spin: spin.windows / rounds, follow_stand: stands.length / rounds };
const notes = { follow_cross: `${spin.cross} / ${spin.moving}`, follow_spec_rounds: `라운드 ${fights.length} 가운데`, follow_walk_spin: `${spin.windows} / ${rounds}라운드`, follow_stand: `${stands.length} / ${rounds}라운드` };
let failed = 0;
const goldRows = Object.entries(GOLD).map(([k, g]) => {
  const v = vals[k];
  const ok = Number.isFinite(v) && (g.min === null || v >= g.min) && (g.max === null || v <= g.max);
  const ref = g.min === null && g.max === null;
  if (!ok && !ref) failed++;
  return [ref ? "-" : ok ? "○" : "×", g.name, `${Number.isFinite(v) ? +v.toFixed(3) : "못 잼"} (${notes[k]})`, ref ? "참고" : g.min !== null ? `${g.min} 이상` : `${g.max} 이하`];
});
console.log(table(["", "잰 것", "잰 값", "금"], goldRows));
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, rounds, stands, byKind, spin, seen: seen.length, sheets, spec: tr.spec, errors, frames: frames.length, gold: goldRows, specRounds }, null, 1));
console.log(`기록: ${relative(ROOT, OUT)}/`);
exitWith(errors.length || failed ? 1 : 0, errors.length ? `페이지 오류 ${errors.length}` : failed ? `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.13)` : undefined);
