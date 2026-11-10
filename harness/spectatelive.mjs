// 구경 시점이 그 사람의 화면과 같은가 (기획서 4-5, docs/하네스.md 51.5). 배포 빌드 세 창(산 A, 구경하는 같은 팀 B, 상대 C)과 가짜 플레이어
// 둘(같은 팀 D, 상대 E), 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계. 시험 자리 길(testseat.mjs)을 켠 서버가 배포 빌드를 내준다.
// C 가 B 를 쏘아 쓰러뜨린다. A 가 Shift 로 걸으며 마우스로 오른쪽으로 천천히(1초에 15도) 돈다. B 의 장마다 구경 시점(data-spectate)을
// 같은 서버 틱의 A 카메라(data-cam, A 가 받은 snap 의 판 틱 - 방 시각으로 잇는다)와 견준다. 그 뒤 B 가 왼쪽, 오른쪽 버튼을 섞어 50번 누르고,
// D 와 A 가 나가 같은 팀이 남지 않으면 B 가 쓰러진 자리 위에서 내려다보는지 본다. 금과 재는 법은 기획서 4-5.
// 사진: 구경장면.png (같은 때의 A 와 B), B_내려다봄.png 를 사람(Claude)이 연다.
//
//   cd harness && npm run spectatelive
//   cd harness && npm run spectatelive -- --root <다른 작업 사본> --label 고치기전

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { readFileSync } from "node:fs";

import { CLIENT, exitWith, ffmpegSync, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, registerFrames, ROOT, table, TEST_SEAT, VIEWPORT } from "./lib.mjs";
import { atSpawn, isOpen, plantSpot } from "./bomblib.mjs";
import { PROTOCOL } from "../shared/net/protocol.js";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { buildColliders } from "../shared/sim/collision.js";
import { clearLine } from "../shared/sim/grenade.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const GOLD = { posTol: 0.1, degTol: 2, samplesMin: 150, presses: 50, enemyPicks: 0 };
const SENS = 0.0022; // 마우스 1px 에 도는 각 (라디안, 기본 감도)
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const BOXES = buildColliders(PLAN);
const DOC = (() => {
  const doc = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const out = {};
  for (const line of doc.slice(doc.indexOf("<!-- 폭탄전 규칙 표 시작 -->"), doc.indexOf("<!-- 폭탄전 규칙 표 끝 -->")).split("\n")) {
    const c = line.split("|").map((x) => x.trim());
    const k = c[2]?.match(/^`(\w+)`$/)?.[1];
    if (k) out[k] = Number(c[3]);
  }
  return out;
})();

const out = join(makeOutDir("spectatelive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 자리: A (x, y) 북쪽을 봄, B (x + 3, y) 북쪽, C (x + 3, y + 4) 남쪽에서 B 를 본다. A 가 북쪽으로 8m 걸을 빈 길
let SPOT = null;
for (let y = 10; y < 80 && !SPOT; y++)
  for (let x = 6; x < 90 && !SPOT; x++) {
    const pts = [[x, y], [x + 3, y], [x + 3, y + 4], [x + 3, y + 2], ...Array.from({ length: 8 }, (_, k) => [x, y + 1 + k])];
    if (pts.every(([a, b]) => isOpen(PLAN, BOXES, a, b)) && clearLine(BOXES, [x + 3, y + 4, 1.7], [x + 3, y, 1.5])) SPOT = [x, y];
  }
if (!SPOT) throw new Error("설 자리가 없다");

// 페이지 안: 받은 round 소식과 폭탄 기록이 바뀐 시각
function bombTrace() {
  const tr = (window.__bomb = { rounds: [], dom: [], note: [], result: [], snaps: [], cam: [], spec: [], pool: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        const t = performance.now();
        try {
          const m = JSON.parse(e.data);
          if (m.t === "round") tr.rounds.push({ ...m, t });
          if (m.t === "snap") tr.snaps.push({ t, rt: m.rt, tick: m.tick });
          if (m.t === "welcome") tr.me = m.id;
          if (m.t === "welcome" && m.round) tr.rounds.push({ ...m.round, t });
        } catch {}
      });
    }
  };
  const start = () => {
    new MutationObserver(() => tr.dom.push({ t: performance.now(), bomb: document.body.dataset.bomb ?? null, dropped: document.body.dataset.bombDropped ?? null })).observe(document.body, { attributes: true, attributeFilter: ["data-bomb", "data-bomb-dropped"] });
    // 장마다의 카메라(data-cam), 구경 시점(data-spectate), 고를 수 있는 사람(data-spectate-pool)
    new MutationObserver((list) => {
      const t = performance.now();
      for (const m of list) {
        const v = document.body.dataset[{ "data-cam": "cam", "data-spectate": "spectate", "data-spectate-pool": "spectatePool" }[m.attributeName]];
        if (m.attributeName === "data-cam" && v) tr.cam.push([t, ...v.split(":").map(Number)]);
        if (m.attributeName === "data-spectate" && v) tr.spec.push([t, ...v.split(":")]);
        if (m.attributeName === "data-spectate-pool") tr.pool.push([t, v ?? ""]);
      }
    }).observe(document.body, { attributes: true, attributeFilter: ["data-cam", "data-spectate", "data-spectate-pool"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-spectatelive-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const server = spawn(process.execPath, [...TEST_SEAT, join(SRC, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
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
const BASE = `http://127.0.0.1:${port}`;

const browser = await launchLive();
const errors = [];
async function open(url, tap) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(bombTrace);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  return page;
}
const join_ = async (page, name, how) => {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 60 });
  await page.click(how);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
};
async function screencast(page, dir) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(dir, String(shots.length + 1).padStart(5, "0") + ".jpg");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  return { shots, stop: () => cdp.send("Page.stopScreencast") };
}
const record = { gold: GOLD, label: LABEL, root: SRC, spot: SPOT };
// 가짜 플레이어 (Node 웹소켓): D 청랑, E 적호. 붙어서 서 있기만 한다
function fake(name, room, team, spawn) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onerror = () => {};
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name, room, team, spawn }));
  const me = { ws, welcome: null };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "welcome") me.welcome = m;
  };
  return me;
}
try {
  const [x, y] = SPOT;
  const A = await open(`${BASE}/?mode=bomb&spawn=${atSpawn(x, y, 0)}`, false);
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  const room = link.split("/r/")[1];
  const B = await open(`${link}?spawn=${atSpawn(x + 3, y, 0)}`, false);
  await join_(B, "벼리", "#join-room");
  await B.click("#team-wolf");
  await B.waitForFunction(() => document.body.dataset.team === "wolf", null, { timeout: 5000 });
  const C = await open(`${link}?spawn=${atSpawn(x + 3, y + 4, 180)}`, false);
  await join_(C, "새봄", "#join-room");
  const D = fake("다온", room, "wolf", "attack_1");
  const E = fake("라온", room, "tiger", "defend_1");
  record.teams = [await A.evaluate(() => document.body.dataset.team), await B.evaluate(() => document.body.dataset.team), await C.evaluate(() => document.body.dataset.team)];
  for (const pg of [B, C, A]) {
    await pg.bringToFront();
    await pg.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await pg.waitForFunction(() => !!document.pointerLockElement);
  }
  const dir = join(out, "장");
  registerFrames(join(dir, "A"), join(out, "A화면.webm"));
  registerFrames(join(dir, "B"), join(out, "B화면.webm"));
  const castA = await screencast(A, join(dir, "A"));
  const castB = await screencast(B, join(dir, "B"));
  const ids = { A: null, D: () => D.welcome?.id, E: () => E.welcome?.id };
  // 싸움 (준비가 B 의 팀 바꾸기와 다른 사람이 들어온 틱에 다시 열릴 수 있다)
  await A.waitForFunction(() => window.__bomb.rounds.at(-1)?.phase === "fight", null, { timeout: 30000 });
  // C 가 B 를 쏜다
  await C.bringToFront();
  for (let i = 0; i < 40; i++) {
    const dead = await B.evaluate(() => /쓰러졌다/.test(document.getElementById("down")?.hidden ? "" : document.getElementById("down")?.innerText ?? ""));
    if (dead) break;
    await C.mouse.down();
    await wait(40);
    await C.mouse.up();
    await wait(160);
  }
  await wait(800);
  // A 가 Shift 로 걸으며 오른쪽으로 천천히 돈다 (1초에 15도, 3초)
  await A.bringToFront();
  const walkAt = Date.now();
  await A.keyboard.down("ShiftLeft");
  await A.keyboard.down("KeyW");
  const turnPx = (15 * Math.PI) / 180 / SENS / 10;
  for (let k = 1; k <= 30; k++) {
    await A.mouse.move(VIEWPORT.width / 2 + turnPx * k, VIEWPORT.height / 2);
    await wait(100);
  }
  await A.keyboard.up("KeyW");
  await A.keyboard.up("ShiftLeft");
  const walkEnd = Date.now();
  await wait(500);
  // B 가 왼쪽, 오른쪽 버튼을 섞어 50번
  await B.bringToFront();
  const picks = [];
  let seed = 11;
  for (let i = 0; i < GOLD.presses; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    await B.mouse.down({ button: seed & 1 ? "left" : "right" });
    await wait(30);
    await B.mouse.up({ button: seed & 1 ? "left" : "right" });
    await wait(90);
    picks.push(await B.evaluate(() => document.body.dataset.spectate?.split(":")[0] ?? null));
  }
  const pressEnd = Date.now();
  // A 의 기록 (닫기 전에), B 의 벽시계 차이
  {
    const trA = await A.evaluate(() => window.__bomb);
    record.camA = trA.cam;
    record.snapsA = trA.snaps.filter((x) => x.t >= trA.snaps.at(-1).t - 20000);
    record.aId = trA.me;
    record.offB = await B.evaluate(() => Date.now() - performance.now());
  }
  // 같은 팀이 남지 않게: D 와 A 가 나간다 (B 만 남아 쓰러져 있다)
  D.ws.send(JSON.stringify({ t: "bye" }));
  await A.close({ runBeforeUnload: true });
  await wait(1500);
  const overheadAt = Date.now();
  const over = await B.evaluate(() => document.body.dataset.spectate ?? null);
  const overText = await B.evaluate(() => document.getElementById("spectate")?.innerText ?? null);
  await B.screenshot({ path: join(out, "B_내려다봄.png") });
  // 사람이 볼 장: 붉은 가장자리, 쓰러진 글자, 구경 글자를 잠깐 숨기고 장면만 (바닥이 보이는지)
  await B.evaluate(() => {
    for (const id of ["hurt", "down", "spectate", "hud"]) {
      const el = document.getElementById(id);
      if (el) el.style.visibility = "hidden";
    }
  });
  await wait(100);
  await B.screenshot({ path: join(out, "B_내려다봄_덮개없이.png") });
  await B.evaluate(() => {
    for (const id of ["hurt", "down", "spectate", "hud"]) {
      const el = document.getElementById(id);
      if (el) el.style.visibility = "";
    }
  });
  await castA.stop().catch(() => {});
  await castB.stop();
  await wait(300);
  const trB = await B.evaluate(() => window.__bomb);
  record.picks = picks;

  // 고를 수 있는 사람과 고른 사람
  const teamOf = new Map([[String(D.welcome?.id), "wolf"], [String(E.welcome?.id), "tiger"]]);
  const aId = String(trB.rounds.length ? null : null);
  void aId;
  // pool 의 시각은 B 페이지의 시계 (performance.now) 라 벽시계로 옮겨 견준다 (처음 판은 그대로 견주어 A 가 나간 뒤의 빈 목록을 읽었다)
  const poolLast = trB.pool.filter((p) => p[0] + record.offB < pressEnd).at(-1)?.[1] ?? "";
  record.pool = poolLast;
  record.ids = { D: D.welcome?.id, E: E.welcome?.id };
  // 상대 팀 id: C 와 E (C 는 roster 로 알 수 없어 '청랑 둘이 아닌 것' 으로 센다)
  const mates = new Set(poolLast.split(",").filter(Boolean));
  const wolves = new Set([String(D.welcome?.id), ...[...mates]]);
  const enemyPicks = picks.filter((p) => p === String(E.welcome?.id) || (p !== null && !wolves.has(p))).length;
  const visited = new Set(picks);
  row(`B 가 버튼 ${GOLD.presses}번: 고른 상대 팀`, `${enemyPicks}명 (고를 수 있는 사람 ${poolLast || "없음"}, 지나간 사람 ${[...visited].join(", ")}, D ${D.welcome?.id}, E ${E.welcome?.id})`, `${GOLD.enemyPicks}명, 같은 팀 둘을 모두 지나감`, picks.length === GOLD.presses && enemyPicks === GOLD.enemyPicks && mates.size === 2 && [...mates].every((m) => visited.has(m)) && !mates.has(String(E.welcome?.id)));
  void teamOf;

  // 같은 서버 틱의 두 화면
  const camA = record.camA ?? [];
  const snapsA = record.snapsA ?? [];
  const offs = snapsA.map((s) => s.tick - s.rt);
  const off = offs.length ? offs.sort((a, b) => a - b)[Math.floor(offs.length / 2)] : null;
  const aSpecId = record.aId;
  const spec = trB.spec.filter((r) => r[0] >= 0 && r[1] === String(aSpecId)).map((r) => ({ t: r[0], rt: Number(r[2]), p: r.slice(3, 8).map(Number) }));
  const walkSpec = spec.filter((r) => r.t + record.offB >= walkAt && r.t + record.offB <= walkEnd);
  const cams = camA.slice().sort((a, b) => a[1] - b[1]);
  const at = (T) => {
    let k = cams.findIndex((c) => c[1] >= T);
    if (k <= 0) return null;
    const [a, b] = [cams[k - 1], cams[k]];
    const f = (T - a[1]) / (b[1] - a[1] || 1);
    return a.slice(2).map((v, i) => v + (b[i + 2] - v) * f);
  };
  const angDiff = (u, v) => Math.abs(((((u - v) * 180) / Math.PI) % 360 + 540) % 360 - 180);
  let maxPos = 0;
  let maxDeg = 0;
  let n = 0;
  for (const r of walkSpec) {
    if (off == null) break;
    const c = at(r.rt + off);
    if (!c) continue;
    n += 1;
    maxPos = Math.max(maxPos, Math.hypot(c[0] - r.p[0], c[1] - r.p[1], c[2] - r.p[2]));
    maxDeg = Math.max(maxDeg, angDiff(c[3], r.p[3]), angDiff(c[4], r.p[4]));
  }
  record.compare = { off, n, maxPos, maxDeg, offSpread: offs.length ? offs.at(-1) - offs[0] : null };
  row("B 의 구경 시점 = 같은 서버 틱의 A 화면 (A 가 걸으며 돔)", n ? `장 ${n}개, 가장 큰 자리 차이 ${maxPos.toFixed(3)}m, 시선 ${maxDeg.toFixed(2)}도` : "못 잼 (구경 기록이 없다)", `${GOLD.posTol}m, ${GOLD.degTol}도 안, 장 ${GOLD.samplesMin}개 넘게`, n > GOLD.samplesMin && maxPos <= GOLD.posTol && maxDeg <= GOLD.degTol);
  const ov = over?.split(":");
  // 카메라에서 쓰러진 자리까지 막힌 것이 없어야 한다 (처음 판은 지붕 위에서 지붕을 내려다봤다, 그림을 열어 보고 더한 조건)
  const seeDown = ov && clearLine(BOXES, [Number(ov[2]), Number(ov[3]), Number(ov[4]) - 0.05], [x + 3, y, 0.3]);
  const ovOk = ov?.[0] === "overhead" && Number(ov[6]) <= -1.4 && Number(ov[4]) >= 2 && seeDown;
  row("같은 팀이 남지 않으면 쓰러진 자리 위에서 내려다봄", over ? `${ov[0]}, 높이 ${Number(ov[4]).toFixed(2)}m, 고개 ${Number(ov[6]).toFixed(2)}, 쓰러진 자리까지 ${seeDown ? "트임" : "막힘"} ('${overText}')` : "못 잼 (구경 기록이 없다)", "overhead, 고개 -1.4 아래, 높이 2m 넘게, 쓰러진 자리까지 트임", !!ovOk);

  // 사진: 같은 때의 A 와 B 셋, B 버튼 뒤, B 내려다봄
  makeVideo(join(dir, "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  makeVideo(join(dir, "B"), castB.shots.map((s) => s.t), join(out, "B화면.webm"));
  const frameAt = (shots, ms) => shots.find((s) => s.t * 1000 >= ms) ?? shots.at(-1);
  const pics = [];
  const labels = [];
  for (const f of [0.2, 0.5, 0.8]) {
    const ms = walkAt + (walkEnd - walkAt) * f;
    pics.push(frameAt(castA.shots, ms).file, frameAt(castB.shots, ms + 70).file);
    labels.push(`A 걷는 중 ${Math.round(f * 100)}%`, `B 구경 (같은 때 +70ms)`);
  }
  pics.push(frameAt(castB.shots, pressEnd - 100).file, frameAt(castB.shots, overheadAt).file);
  labels.push("B 버튼 50번 뒤", "B 같은 팀이 남지 않음");
  await sheet(browser, pics, labels, join(out, "구경장면.png"), 2, 560);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진과 영상: ${relative(ROOT, out)}/ (구경장면.png, B_내려다봄.png 를 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
