// 채팅을 배포 빌드와 실제 크롬 두 창으로 사람처럼 (기획서 3-5, docs/하네스.md 49.6). 게임 서버가 배포 빌드도 내준다 (`--static`).
// A(가람, 청랑)가 방을 열고 B(벼리, 적호)가 링크로 들어온다. 둘 다 화면을 클릭해 마우스를 잠그고 논다. 같은 방에 하네스의 가짜 관찰자
// 하나가 들어와, 서버가 틱마다 보내 주는 B 의 자리를 읽는다 (배포 빌드에는 하네스 통로가 없다. 판정하는 서버의 자리를 본다).
//  1) 화면에 뜨기까지: B 가 Enter 로 채팅 칸을 열고 줄을 쳐 Enter 로 보낸 때(그 키를 누른 순간)부터, A 창의 채팅 줄 목록에 그 줄이 붙고
//     다음 화면을 그린 때까지. 20줄의 95번째 백분위가 100ms 이하. 두 창의 때는 같은 맥의 벽시계(Date.now)로 잰다.
//  2) 팀 채팅: B 가 T 로 연 팀 채팅은 B 화면에는 뜨고 A(상대 팀) 화면에는 뜨지 않는다.
//  3) 채팅을 치는 동안 키가 게임으로 새지 않는다: 채팅 칸에서 W 를 1초 누르고 1 2 3 4 C R G 와 빈칸을 쳐도 B 의 자리(서버)가 0.05m
//     넘게 움직이지 않고, 들고 있는 무기와 탄(화면 글자)이 그대로다. 공짜가 아니도록 채팅을 닫은 뒤 W 를 0.7초 누르면 1m 넘게 움직인다.
//  4) 글자: '<img src=x onerror=alert(1)>' 는 A 화면에 글자 그대로(img 요소 없음), 125자를 치면 칸에 120자, 1초 안에 4줄을 보내면
//     A 에는 셋만 뜨고 B 에는 거절 안내가 뜬다.
//  5) 한글 입력기 (2026-11-07 더함): 크롬 개발자 도구의 Input.insertText 와 Input.imeSetComposition 으로 '안' 을 넣고 'ㄴ → 녀 → 녕' 을
//     조합하는 도중에 Enter 를 누른다. 그때는 아무것도 보내지 않고(조합만 끝난다) 칸이 열린 채 '안녕' 이 남아야 하고, 조합이 끝난 뒤
//     Enter 를 한 번 더 누르면 A 화면에 '안녕' 한 줄만 간다 (반쪽 글자 '안ㄴ', '안녀' 나 두 줄이 가지 않는다). 사람의 자판처럼
//     조합 중 Enter 는 isComposing 이 참인 keydown 으로 들어온다 (흉내 낸 판에서 확인했다). 사람의 입력기는 그 Enter 에 조합을 끝내는데
//     (compositionend), 개발자 도구의 흉내는 Enter 로 조합을 끝내지 않으므로 하네스가 그 자리에서 Input.insertText 로 입력기 몫을 한다.
//     조합이 정말 끝났는지(칸에 붙인 compositionend 를 셈)도 본다.
//  6) 겹침 (2026-11-07 더함): 화면 글자와 칸(같이 하기 칸, 채팅, 체력과 무기와 맞힘과 탄 칸, 제목, 안내, 조작 도움말)의 상자가 서로
//     겹치지 않는다. 첫 화면, 방에 선 화면, 노는 중 채팅 칸이 열린 때를 1280x720, 1366x768, 1920x1080 에서 상자 위치(getBoundingClientRect)로
//     잰다. 조준점은 글자나 칸이 아니라 뺀다.
//  사진: 로비 첫 화면, 방에 선 화면, 채팅을 치는 중, 받은 쪽 화면 (출력 폴더에 jpg. docs/실제화면 에 옮겨 사람이 직접 연다).
//
//   cd harness && npm run chatlive

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { CLIENT, exitWith, launchLive, makeOutDir, onShutdown, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build } from "./playlive.mjs";
import { PROTOCOL, decodeOther } from "../shared/net/protocol.js";

const GOLD = { lines: 20, p95Ms: 100, stillM: 0.05, moveM: 1, maxLen: 120, overlaps: 0 };
const SIZES = [[1280, 720], [1366, 768], [1920, 1080]];

// 보이는 화면 글자와 칸의 상자. 서로 겹치는 짝을 돌려준다 (1px 넘게 겹칠 때)
function overlapsNow() {
  const items = [];
  const add = (name, el) => {
    if (!el || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) items.push({ name, r });
  };
  add("같이 하기 칸", document.getElementById("net"));
  add("채팅", document.getElementById("chat"));
  for (const box of document.querySelectorAll("#hud .box")) add(`${box.querySelector(".label")?.textContent ?? "?"} 칸`, box);
  add("제목", document.querySelector("#overlay h1"));
  add("안내", document.getElementById("status"));
  add("조작 도움말", document.querySelector("#overlay ul"));
  const out = [];
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i].r;
      const b = items[j].r;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 1 && h > 1) out.push(`${items[i].name} × ${items[j].name}`);
    }
  return out;
}
const overlapLog = [];
async function measureOverlaps(page, scene) {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await wait(150);
    for (const pair of await page.evaluate(overlapsNow)) overlapLog.push(`${scene} ${width}x${height}: ${pair}`);
  }
  await page.setViewportSize(VIEWPORT);
  await wait(150);
}

const out = makeOutDir("chatlive");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 채팅 줄이 보낸 때와 화면에 뜬 때를 적는다 (하네스가 페이지 앞에 넣는다. 게임 코드에는 없다)
function chatClock() {
  window.__chat = { sent: [], shown: [], compEnd: 0 };
  document.addEventListener("compositionend", () => (window.__chat.compEnd += 1), true);
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" && e.target?.id === "chat-input" && e.target.value) window.__chat.sent.push({ text: e.target.value, at: Date.now() });
    },
    true,
  );
  const watch = () => {
    const log = document.getElementById("chat-log");
    if (!log) return;
    new MutationObserver((ms) => {
      for (const m of ms)
        for (const n of m.addedNodes) {
          const text = n.textContent;
          requestAnimationFrame(() => window.__chat.shown.push({ text, at: Date.now() }));
        }
    }).observe(log, { childList: true });
  };
  document.addEventListener("DOMContentLoaded", watch);
}

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-chat-"));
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
const wins = [];
async function openWindow(url) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(chatClock);
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(url, { timeout: 30_000 });
  wins.push({ ctx, page });
  return page;
}
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.jpg`), type: "jpeg", quality: 85 });
const logText = (page) => page.evaluate(() => [...(document.querySelectorAll("#chat-log > *") ?? [])].map((n) => n.textContent));

// 같은 방의 가짜 관찰자: 서버가 보내 주는 다른 사람의 자리와 방 사람 목록
function observer(room) {
  const o = { others: new Map(), roster: [] };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: "관찰", room }));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "roster") o.roster = msg.players;
    if (msg.t === "snap")
      for (const raw of msg.others ?? []) {
        const p = decodeOther(raw);
        o.others.set(p.id, p);
      }
  };
  o.close = () => ws.close();
  o.posOf = (name) => {
    const id = o.roster.find((p) => p.name === name)?.id;
    return o.others.get(id) ?? null;
  };
  return o;
}

// 채팅 한 줄: 여는 키(Enter 전체, t 팀), 사람처럼 치고 Enter
async function say(page, text, open = "Enter") {
  await page.keyboard.press(open === "t" ? "KeyT" : "Enter");
  // 채팅 칸이 열리지 않아도 이어서 친다 (옛 판에서 그 키가 게임으로 가는지 보이게)
  await page.waitForFunction(() => document.activeElement?.id === "chat-input", null, { timeout: 2000 }).catch(() => {});
  await page.keyboard.type(text, { delay: 20 });
  await page.keyboard.press("Enter");
}

const record = { gold: GOLD };
let obs = null;
try {
  // ---------------------------------------------------- 로비와 방 (사진)
  const A = await openWindow(`${BASE}/`);
  await A.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  await shot(A, "로비_첫화면");
  await measureOverlaps(A, "첫 화면");
  await A.click("#nick");
  await A.keyboard.type("가람", { delay: 80 });
  await A.click("#make-room");
  await A.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  const link = await A.inputValue("#room-link");
  const B = await openWindow(link);
  await B.click("#nick");
  await B.keyboard.type("벼리", { delay: 80 });
  await B.click("#join-room");
  await B.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  obs = observer(link.split("/r/")[1]);
  await A.waitForFunction(() => document.querySelectorAll("#roster li").length >= 3, null, { timeout: 5000 });
  await shot(A, "로비_방");
  await measureOverlaps(A, "방에 선 화면");
  for (const p of [A, B]) {
    await p.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 3);
    await p.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 });
  }

  // ---------------------------------------------------- 1) 화면에 뜨기까지 (B 가 보내고 A 화면에)
  for (let k = 0; k < GOLD.lines; k++) {
    await say(B, `줄${k} 안녕`);
    await wait(400); // 1초에 3줄 아래
  }
  await wait(800);
  const sentB = await B.evaluate(() => window.__chat.sent);
  const shownA = await A.evaluate(() => window.__chat.shown);
  const lat = [];
  for (let k = 0; k < GOLD.lines; k++) {
    const s = sentB.find((x) => x.text === `줄${k} 안녕`);
    const a = shownA.find((x) => x.text.includes(`줄${k} 안녕`));
    if (s && a) lat.push(a.at - s.at);
  }
  lat.sort((a, b) => a - b);
  const p95 = lat.length ? lat[Math.ceil(0.95 * lat.length) - 1] : NaN;
  record.latency = lat;
  row(`화면에 뜨기까지: B 가 보낸 ${GOLD.lines}줄이 A 화면에`, lat.length ? `95번째 ${p95}ms, 가운데 ${lat[Math.floor(lat.length / 2)]}ms, 가장 긴 ${lat.at(-1)}ms (${lat.length}줄)` : "못 잼 (A 화면에 뜬 줄이 없다)", `${GOLD.lines}줄 모두, 95번째 ${GOLD.p95Ms}ms 이하`, lat.length === GOLD.lines && p95 <= GOLD.p95Ms);

  // ---------------------------------------------------- 2) 팀 채팅
  await say(B, "팀에게만", "t");
  await wait(1000);
  const teamOnB = (await logText(B)).some((t) => t.includes("팀에게만"));
  const teamOnA = (await logText(A)).some((t) => t.includes("팀에게만"));
  row("팀 채팅: B(적호)의 팀 채팅", `B 화면 ${teamOnB ? "뜸" : "안 뜸"}, A(청랑) 화면 ${teamOnA ? "뜸" : "안 뜸"}`, "B 화면 뜸, A 화면 안 뜸", teamOnB && !teamOnA);

  // ---------------------------------------------------- 3) 채팅을 치는 동안 키가 새지 않는다
  await wait(1000);
  const p0 = obs.posOf("벼리");
  const hud0 = await B.evaluate(() => ({ weapon: document.querySelector("#weapon").textContent, ammo: document.querySelector("#ammo").textContent }));
  await B.keyboard.press("Enter");
  await B.waitForFunction(() => document.activeElement?.id === "chat-input", null, { timeout: 2000 }).catch(() => {});
  await B.keyboard.down("w");
  await wait(1000);
  await B.keyboard.up("w");
  await B.keyboard.type(" 1 2 3 4 c r g ", { delay: 60 });
  await shot(B, "채팅_치는중");
  await measureOverlaps(B, "노는 중 채팅 칸 열림");
  const typed = await B.inputValue("#chat-input").catch(() => "(채팅 칸 없음)");
  await B.keyboard.press("Enter");
  await wait(600);
  const p1 = obs.posOf("벼리");
  const hud1 = await B.evaluate(() => ({ weapon: document.querySelector("#weapon").textContent, ammo: document.querySelector("#ammo").textContent }));
  const moved = p0 && p1 ? Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z) : NaN;
  record.leak = { p0, p1, hud0, hud1, typed };
  row("채팅을 치는 동안: W 1초, 1 2 3 4 C R G 빈칸", p0 ? `움직임 ${moved.toFixed(2)}m, 무기 ${hud0.weapon} → ${hud1.weapon}, 탄 ${hud0.ammo} → ${hud1.ammo}, 칸에 ${JSON.stringify(typed)}` : "못 잼 (관찰자가 B 의 자리를 받지 못했다)", `${GOLD.stillM}m 이하, 무기와 탄 그대로, 칸에 친 글자`, p0 && moved <= GOLD.stillM && hud0.weapon === hud1.weapon && hud0.ammo === hud1.ammo && /w/.test(typed) && /1 2 3 4/.test(typed));
  // 공짜가 아니도록: 채팅을 닫은 뒤에는 W 로 걷는다
  await B.keyboard.down("w");
  await wait(700);
  await B.keyboard.up("w");
  await wait(400);
  const p2 = obs.posOf("벼리");
  const walked = p1 && p2 ? Math.hypot(p2.x - p1.x, p2.y - p1.y) : NaN;
  row("채팅을 닫은 뒤: W 0.7초", p2 ? `움직임 ${walked.toFixed(2)}m` : "못 잼", `${GOLD.moveM}m 넘게`, walked > GOLD.moveM);

  // ---------------------------------------------------- 4) 글자
  await wait(1100);
  const img = "<img src=x onerror=alert(1)>";
  await say(B, img);
  await wait(800);
  const imgOnA = await A.evaluate((img) => ({ text: [...document.querySelectorAll("#chat-log > *")].some((n) => n.textContent.includes(img)), el: !!document.querySelector("#chat-log img") }), img);
  row("글자: '<img src=x onerror=alert(1)>'", `A 화면에 ${imgOnA.text ? "글자 그대로 뜸" : "안 뜸"}${imgOnA.el ? ", img 요소가 생김" : ""}`, "글자 그대로, img 요소 없음", imgOnA.text && !imgOnA.el);

  await wait(1100);
  await B.keyboard.press("Enter");
  await B.waitForFunction(() => document.activeElement?.id === "chat-input", null, { timeout: 2000 }).catch(() => {});
  await B.keyboard.type("가".repeat(GOLD.maxLen + 5));
  const longLen = [...(await B.inputValue("#chat-input").catch(() => ""))].length;
  await B.keyboard.press("Enter");
  // 칸이 없어도 0자로 통과하지 않게 꼭 120자 (2026-11-07 옛 판에서 '칸에 0자' 가 공짜로 통과했다)
  row(`글자: ${GOLD.maxLen + 5}자를 침`, `칸에 ${longLen}자`, `${GOLD.maxLen}자 (넘는 것은 들어가지 않음)`, longLen === GOLD.maxLen);

  await wait(1100);
  for (let j = 0; j < 4; j++) await say(B, `빠른${j}`);
  await wait(1000);
  const fastOnA = (await logText(A)).filter((t) => /빠른\d/.test(t)).length;
  const refusedOnB = await B.evaluate(() => [...document.querySelectorAll("#chat-log > .system")].some((n) => /빨리/.test(n.textContent)));
  row("글자: 1초 안에 4줄", `A 화면에 ${fastOnA}줄, B 화면에 거절 안내 ${refusedOnB ? "뜸" : "안 뜸"}`, "A 화면에 3줄, B 화면에 거절 안내", fastOnA === 3 && refusedOnB);

  // ---------------------------------------------------- 5) 한글 입력기
  await wait(1100);
  const cdp = await B.context().newCDPSession(B);
  await B.keyboard.press("Enter");
  await B.waitForFunction(() => document.activeElement?.id === "chat-input", null, { timeout: 2000 }).catch(() => {});
  await cdp.send("Input.insertText", { text: "안" });
  for (const t of ["ㄴ", "녀", "녕"]) await cdp.send("Input.imeSetComposition", { text: t, selectionStart: 1, selectionEnd: 1 });
  const composing = await B.inputValue("#chat-input").catch(() => null);
  await B.keyboard.press("Enter"); // 조합 중 Enter (isComposing 참)
  await cdp.send("Input.insertText", { text: "녕" }); // 입력기가 그 Enter 에 조합을 끝낸다 ('녕' 으로)
  await wait(600);
  const mid = { value: await B.inputValue("#chat-input").catch(() => null), open: await B.evaluate(() => document.activeElement?.id === "chat-input"), compEnd: await B.evaluate(() => window.__chat.compEnd), onA: (await logText(A)).filter((t) => /: 안/.test(t)) };
  if (mid.open) await B.keyboard.press("Enter"); // 조합이 끝난 뒤 Enter
  await wait(800);
  const after = (await logText(A)).filter((t) => /: 안/.test(t));
  record.ime = { composing, mid, after };
  row("한글 입력기: '안녕' 조합 중 Enter", composing == null ? "못 잼 (채팅 칸 없음)" : `보낸 줄 ${mid.onA.length}${mid.onA.length ? ` (${mid.onA.join(", ")})` : ""}, 칸 ${mid.open ? `열림 ${JSON.stringify(mid.value)}` : "닫힘"}, 조합 끝남 ${mid.compEnd}번`, "보낸 줄 0, 칸 열림 \"안녕\", 조합 끝남 1번", composing === "안녕" && mid.onA.length === 0 && mid.open && mid.value === "안녕" && mid.compEnd === 1);
  row("한글 입력기: 조합이 끝난 뒤 Enter", `A 화면에 ${after.length}줄 (${after.join(", ") || "없음"})`, "1줄 \"벼리: 안녕\"", after.length === 1 && after[0] === "벼리: 안녕");

  row("겹침: 화면 글자와 칸 (세 장면 × 세 크기)", overlapLog.length ? `${overlapLog.length}곳: ${overlapLog.slice(0, 6).join("; ")}${overlapLog.length > 6 ? " …" : ""}` : "0곳", `${GOLD.overlaps}곳`, overlapLog.length === GOLD.overlaps);
  record.overlaps = overlapLog;

  await shot(A, "채팅_받은쪽");
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  obs?.close();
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
