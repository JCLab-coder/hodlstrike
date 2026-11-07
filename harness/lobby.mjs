// 로비와 방을 배포 빌드와 실제 크롬으로 사람처럼 (기획서 3-4, docs/하네스.md 49.5). 브라우저가 처음 서버에 붙는다.
// 게임 서버가 배포 빌드도 함께 내준다 (`--static`, 방 링크 /r/<방 이름> 도 같은 페이지). 화면 없는 크롬(그래픽 카드로 그린다)의 창(문맥)
// 여럿을 열어 키보드와 마우스를 크롬 안으로 넣는다. 배포 빌드에는 하네스 통로가 없으므로 화면의 글자, DOM 의 상태, 화면 사진만 본다.
//  1) 방 링크로 들어오기: 방장(A)이 '방 만들기' 로 연 방의 링크를 새 창 다섯이 차례로 연다. 닉네임을 사람처럼 쳐 넣고 '들어가기'
//     를 누른 때부터 그 창이 방에 섰을 때(서버가 받아 준 자리와 방 사람 목록에 방장이 보이고 게임 화면이 그려짐, body 의
//     data-net="in-room")까지. 5번 모두 2초 이하.
//  2) 닉네임: '<b>굵게</b>' 로 들어온 사람이 방장 창의 방 사람 목록에 글자 그대로 보이고(<b> 요소가 생기지 않음), 13자는 칸에
//     12자까지만 들어간다.
//  3) 두 창이 서로 보인다: 새 방에서 A 가 열고 B 가 링크로 들어와, 차례로 적호로 바꿔 수비 시작 자리 defend_1, defend_2 (4m, 서로
//     보임)에 선다. 창이 받은 시작 자리(body 의 data-spawn)가 그 둘인지 먼저 본다. 둘 다 화면을 클릭해 마우스를 잠그고 서로를
//     향해 돌아서서 화면을 찍는다 (A가본B.png, B가본A.png, 사람이 직접 연다).
//  4) 창을 닫으면: B 가 창을 닫으면 그 자리는 30초 비워 두고(3-3) 멈춘 채 서 있다가, 32초 뒤에는 A 화면에서 사라진다 (기획서 3-13 의
//     '30초 안에 사라짐'). B 가 있던 화면 가운데 네모에서, B 가 있을 때와 32초 뒤의 바뀐 픽셀 몫이 1% 이상. 사라진 뒤 1초 사이 두
//     장의 바뀐 몫(그대로 있어도 바뀌는 잡음)은 0.2% 이하.
//     처음에는 (가) 청랑의 attack_1, attack_2 를 썼는데 그 사이는 담이라 서로 볼 수 없었고, (나) 손님 다섯이 나간 방에서 했는데
//     나간 자리를 30초 비워 두는 규칙 때문에 시작 자리가 뒤로 밀렸고, (다) 창을 닫자마자 사라지기를 바랐는데 그것은 그 규칙과
//     맞지 않았고(군인의 숨 쉬는 동작 0.91% 만 재었다), (라) 마우스를 한 번에 1,428 픽셀 밀어 180도 돌리려다 커서가 창 밖으로 나가
//     90도 남짓만 돌았다 (2026-11-07). 그래서 새 방에서 하고, 자리를 읽고, 사람이 마우스를 들었다 놓듯 잠금을 풀고 반대쪽 가장자리를
//     눌러 다시 잠근 뒤 쓸어 넘긴다.
//  5) 혼자 하는 연습은 그대로: 첫 화면에서 화면 가운데를 클릭하면 서버 없이 그 자리에서 놀기 시작한다 (data-net="practice").
//
//   cd harness && npm run lobby

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";

const GOLD = { joinMs: 2000, joins: 5, nameMax: 12, seenShare: 0.01, quietShare: 0.002 };
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const SENS = 0.0022; // shared/config.js 의 VIEW.mouseSensitivity (화면 없는 크롬의 마우스 1픽셀)

const out = makeOutDir("lobby");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);

// ------------------------------------------------------------ 배포 빌드와 서버 (서버가 빌드도 내준다)

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-lobby-"));
log("배포 빌드");
await build(CLIENT, dist);
const server = spawn(process.execPath, [join(ROOT, "server", "src", "main.js"), "--static", dist], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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
async function openWindow(url) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(url, { timeout: 30_000 });
  return { ctx, page };
}
const netState = (page) => page.evaluate(() => document.body.dataset.net ?? null);
const roster = (page) => page.evaluate(() => [...document.querySelectorAll("#roster li")].map((li) => ({ text: li.textContent, html: li.innerHTML, bold: !!li.querySelector("b") })));
// 사람처럼 친다 (글자마다 80ms)
const typeName = async (page, name) => {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 80 });
};
async function waitFor(page, fn, arg, ms) {
  await page.waitForFunction(fn, arg, { timeout: ms, polling: 16 });
}

// yaw 만큼 돌린다 (한 번에 40픽셀씩, 사람처럼). 화면 없는 크롬은 커서 자리의 차이로 움직임을 세므로 커서가 창 밖으로 나가면
// 움직임이 사라진다. 그래서 사람이 마우스를 들었다 놓듯: 잠금을 풀고(Esc) 가는 쪽 반대 가장자리를 눌러 다시 잠근 뒤 쓸어 넘긴다.
// 풀린 동안의 커서 움직임은 게임이 세지 않는다 (input.js 의 inputMouseMove). 끝나면 잠긴 채로 둔다
async function turn(page, dyaw) {
  let px = Math.round(-dyaw / SENS);
  const y = VIEWPORT.height - 120; // 같이 하기 칸(오른쪽 위)과 채팅(왼쪽 위), 체력 칸(왼쪽 아래 끝)을 피한다
  const margin = 20;
  while (px !== 0) {
    const dir = Math.sign(px);
    const start = dir > 0 ? margin : VIEWPORT.width - margin;
    if (await page.evaluate(() => !!document.pointerLockElement)) {
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.pointerLockElement);
    }
    await page.mouse.click(start, y);
    await page.waitForFunction(() => !!document.pointerLockElement);
    let x = start;
    const room = VIEWPORT.width - 2 * margin;
    let left = Math.min(Math.abs(px), room);
    px -= dir * left;
    while (left > 0) {
      const step = Math.min(40, left);
      x += dir * step;
      left -= step;
      await page.mouse.move(x, y);
      await wait(16);
    }
  }
}

// 두 사진의 가운데 네모에서 밝기가 30 넘게 바뀐 픽셀의 몫
async function changedShare(page, a, b, box) {
  return page.evaluate(
    async ({ a, b, box }) => {
      const load = (src) => new Promise((ok) => {
        const im = new Image();
        im.onload = () => ok(im);
        im.src = src;
      });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const c = document.createElement("canvas");
      c.width = box.w;
      c.height = box.h;
      const g = c.getContext("2d");
      const px = (im) => {
        g.drawImage(im, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
        return g.getImageData(0, 0, box.w, box.h).data;
      };
      const da = px(ia);
      const db = px(ib);
      let n = 0;
      for (let k = 0; k < da.length; k += 4) {
        const la = 0.299 * da[k] + 0.587 * da[k + 1] + 0.114 * da[k + 2];
        const lb = 0.299 * db[k] + 0.587 * db[k + 1] + 0.114 * db[k + 2];
        if (Math.abs(la - lb) > 30) n += 1;
      }
      return n / (box.w * box.h);
    },
    { a, b, box },
  );
}
const dataUrl = (buf) => `data:image/png;base64,${buf.toString("base64")}`;

const record = { gold: GOLD };
const wins = [];
try {
  // ---------------------------------------------------- 방장
  const A = await openWindow(`${BASE}/`);
  wins.push(A);
  record.gpu = await liveGpu(A.page);
  await typeName(A.page, "가람");
  await A.page.click("#make-room");
  await waitFor(A.page, () => document.body.dataset.net === "in-room", null, 20_000);
  const link = await A.page.inputValue("#room-link");
  log(`방장이 방을 열었다 (${link.replace(BASE, "")})`);

  // ---------------------------------------------------- 1) 방 링크로 들어오기 다섯 번
  const joins = [];
  for (let k = 0; k < GOLD.joins; k++) {
    const name = k === 0 ? "<b>굵게</b>" : `손님${k}`;
    const W = await openWindow(link);
    await typeName(W.page, name);
    const t0 = performance.now();
    await W.page.click("#join-room");
    let ms = null;
    try {
      await waitFor(W.page, () => document.body.dataset.net === "in-room" && [...document.querySelectorAll("#roster li")].some((li) => li.textContent.includes("가람")), null, 10_000);
      ms = performance.now() - t0;
    } catch {}
    joins.push({ name, ms, state: await netState(W.page) });
    if (k === 0) {
      // 2) 방장 창에 그 이름이 글자 그대로
      await waitFor(A.page, () => document.querySelectorAll("#roster li").length >= 2, null, 5000).catch(() => {});
      record.bold = (await roster(A.page)).find((r) => r.text.includes("굵게"));
    }
    await W.ctx.close();
  }
  const okJoins = joins.filter((j) => j.ms != null);
  const maxMs = okJoins.length ? Math.max(...okJoins.map((j) => j.ms)) : NaN;
  record.joins = joins;
  row(`방 링크로 들어와 방에 서기까지 (${GOLD.joins}번, 배포 빌드, 실제 크롬)`, okJoins.length ? `${joins.map((j) => (j.ms == null ? `못 섬(${j.state})` : `${j.ms.toFixed(0)}`)).join(", ")} ms, 가장 긴 ${maxMs.toFixed(0)}ms` : `못 잼 (방에 서지 못했다: ${joins[0]?.state})`, `${GOLD.joins}번 모두 ${GOLD.joinMs}ms 이하`, okJoins.length === GOLD.joins && maxMs <= GOLD.joinMs);

  const b = record.bold;
  row("닉네임 '<b>굵게</b>' 가 방장 창에 글자 그대로", b ? `${JSON.stringify(b.text)}${b.bold ? ", <b> 요소가 생김" : ""}` : "못 잼 (방장 창의 방 사람 목록에 없다)", "글자 그대로, <b> 요소 없음", !!b && b.text.includes("<b>굵게</b>") && !b.bold);

  const L = await openWindow(link);
  wins.push(L);
  await typeName(L.page, "가나다라마바사아자차카타파");
  const typed = await L.page.inputValue("#nick").catch(() => null);
  row("닉네임 13자", typed == null ? "못 잼 (닉네임 칸이 없다)" : `칸에 ${[...typed].length}자`, `${GOLD.nameMax}자 이하`, typed != null && [...typed].length <= GOLD.nameMax);
  await L.ctx.close();
  wins.pop();

  // ---------------------------------------------------- 3) 두 창이 서로 보인다
  // 새 방에서 한다. 앞의 손님 다섯은 창을 닫아 나갔고 그 자리는 30초 비워 두므로(3-3) 이 방의 시작 자리가 뒤로 밀린다.
  // C 가 방을 열고 먼저 적호로 바꾼다 (defend_1). 그 뒤 링크로 들어온 D 는 사람이 적은 청랑을 받고, 적호로 바꿔 defend_2 에 선다.
  // 처음에는 (가) 청랑의 attack_1, attack_2 를 썼는데 그 사이는 담이라 서로 볼 수 없었고, (나) 손님이 나간 방에서 해서 자리가
  // 밀렸다 (2026-11-07). 그래서 자리를 짐작하지 않고 창이 받은 시작 자리(body 의 data-spawn)를 읽어 먼저 확인한다.
  await A.ctx.close();
  wins.splice(wins.indexOf(A), 1);
  const C = await openWindow(`${BASE}/`);
  wins.push(C);
  await typeName(C.page, "가람");
  await C.page.click("#make-room");
  await waitFor(C.page, () => document.body.dataset.net === "in-room", null, 20_000);
  await C.page.click("#team-tiger");
  await waitFor(C.page, () => document.body.dataset.team === "tiger", null, 5000);
  const D = await openWindow(await C.page.inputValue("#room-link"));
  wins.push(D);
  await typeName(D.page, "벼리");
  await D.page.click("#join-room");
  await waitFor(D.page, () => document.body.dataset.net === "in-room", null, 10_000);
  await D.page.click("#team-tiger");
  await waitFor(D.page, () => document.body.dataset.team === "tiger", null, 5000);
  await waitFor(C.page, () => [...document.querySelectorAll("#roster li")].some((li) => li.textContent.includes("벼리") && li.dataset.team === "tiger"), null, 5000);
  await wait(300);
  const spawns = { C: await C.page.evaluate(() => document.body.dataset.spawn), D: await D.page.evaluate(() => document.body.dataset.spawn) };
  record.spawns = spawns;
  if (spawns.C !== "defend_1" || spawns.D !== "defend_2") throw new Error(`두 창의 시작 자리가 defend_1, defend_2 가 아니다 (${spawns.C}, ${spawns.D})`);
  const sp = Object.fromEntries(PLAN.spawns.map((s) => [s.id, s]));
  const a = sp[spawns.C];
  const bb = sp[spawns.D];
  const yawTo = (from, to) => Math.atan2(-(to.at[0] - from.at[0]), to.at[1] - from.at[1]);
  const wrap = (v) => Math.atan2(Math.sin(v), Math.cos(v));
  for (const [W, me, other] of [[C, a, bb], [D, bb, a]]) {
    await W.page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 3);
    await waitFor(W.page, () => !!document.pointerLockElement, null, 5000);
    await turn(W.page, wrap(yawTo(me, other) - ((me.yaw ?? 0) * Math.PI) / 180));
  }
  await wait(1500);
  const shotA1 = await C.page.screenshot({ path: join(out, "A가본B.png") });
  await D.page.screenshot({ path: join(out, "B가본A.png") });
  // 4) B 가 창을 닫는다. 30초는 멈춘 채 서 있고(자리를 비워 둠), 32초 뒤에는 사라져야 한다
  await D.ctx.close();
  wins.pop();
  const closedAt = performance.now();
  await wait(2000);
  await C.page.screenshot({ path: join(out, "A_B닫고2초.png") });
  await wait(Math.max(0, closedAt + 32_000 - performance.now()));
  const shotA3 = await C.page.screenshot({ path: join(out, "A_B닫고32초.png") });
  await wait(1000);
  const shotA4 = await C.page.screenshot();
  const box = { x: VIEWPORT.width / 2 - 150, y: VIEWPORT.height / 2 - 200, w: 300, h: 400 };
  const gone = await changedShare(C.page, dataUrl(shotA1), dataUrl(shotA3), box);
  const quiet = await changedShare(C.page, dataUrl(shotA3), dataUrl(shotA4), box);
  row("창을 닫으면: 32초 뒤 A 화면 가운데에서 B 가 사라진 몫", `${(gone * 100).toFixed(2)}% (사라진 뒤 1초 사이 잡음 ${(quiet * 100).toFixed(2)}%)`, `${GOLD.seenShare * 100}% 이상, 잡음 ${GOLD.quietShare * 100}% 이하`, gone >= GOLD.seenShare && quiet <= GOLD.quietShare);

  // ---------------------------------------------------- 4) 혼자 하는 연습은 그대로
  const P = await openWindow(`${BASE}/`);
  wins.push(P);
  const fetched = [];
  P.page.on("request", (r) => fetched.push(r.url()));
  await waitFor(P.page, () => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, 30_000);
  await P.page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await wait(500);
  const practice = await P.page.evaluate(() => ({ net: document.body.dataset.net ?? null, overlay: document.querySelector("#overlay").hidden, locked: !!document.pointerLockElement }));
  await wait(1500);
  const moves = fetched.filter((u) => /soldier_moves/.test(u)).length;
  row("혼자 하는 연습: 걸음 동작 파일(soldier_moves)을 받지 않음 (첫 로딩에 들지 않는다, 3-6)", `받은 번 ${moves}`, "0", moves === 0);
  row("혼자 하는 연습: 첫 화면 가운데 클릭", `잠김 ${practice.locked}, 시작 화면 숨음 ${practice.overlay}, 연결 ${practice.net ?? "없음"}`, "잠김, 숨음, 연결 없음 (practice 나 없음)", practice.locked && practice.overlay && (practice.net == null || practice.net === "practice"));
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  for (const w of wins) await w.ctx.close().catch(() => {});
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}

row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 3).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
record.errors = errors;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 2));
console.log(`사진과 기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
