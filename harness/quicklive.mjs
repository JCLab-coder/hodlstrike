// '아무 방이나 들어가기' 를 배포 빌드와 실제 크롬, 실제 시계로 사람처럼 (기획서 5-11, docs/하네스.md 59장, 편 마무리).
// 게임 서버가 배포 빌드도 내준다 (--static --admit, 운영과 같은 문턱). 금은 기획서 5-11 의 '됐다' 줄, 재기 전에 정했다.
// 처음 보는 사람 = 새 브라우저 맥락 (저장소 빔, 닉네임 없음). 손짓은 사람처럼: 화면을 읽는 틈 0.5초, '아무 방이나 들어가기' 를 누르고,
// 방에 들어가면 0.5초 뒤 화면 가운데를 눌러 마우스를 잠그고 W 를 누르고 있는다.
// '움직일 수 있을 때' = 화면의 내 몸 (data-cam) 이 들어간 뒤 0.2초의 자리에서 0.3m 넘게 옮겨진 첫 장 (페이지 안의 rAF 로 잰다).
//  1) 빈 서버 (사람 방 없음) 셋: 새 폭탄전 방을 봇과 열고 준비 8초 뒤 싸움. 누른 때부터, 그리고 페이지를 연 때부터 30초 이하.
//  2) 사람 방 (가짜 사람 하나가 봇과 연 폭탄전 방) 이 준비 중 하나, 싸움 중 둘 (싸움 10초, 40초): 그 방으로 간 몫 100%, 30초 이하.
//     싸움 중이면 봇과 바로 바꿔 산 채로 시작한다.
//  3) busy: 혼자 연습 방 넷 (가짜 사람, 봇 아홉씩) 으로 문턱을 채운 뒤 누름. 알림과 '다시 해 보기' 가 1초 안에, 그동안 장 사이 가장 긴 것
//     250ms 이하. 혼자 연습 방 하나를 닫은 뒤 '다시 해 보기' 를 누른 때부터 30초 안에 움직임.
//  4) 첫 화면 (아무 방이나 줄과 방 목록) 과 busy 알림 화면의 겹침 두 크기 0곳, 조작 안내의 신고와 내보내기, 채팅, 던짐 알림 줄.
//  5) 휴대폰 흉내 (390x844, 터치, 마우스 없음): '키보드와 마우스' 안내가 보이고 메뉴 판이 창 밖으로 나간 곳 0. 사진.
//  6) 페이지 오류 0.
//  --seoul: 서울 배포본에서 하네스 열쇠를 실은 크롬 두 창이 차례로 누른다 (A 는 새 숨긴 방, B 는 A 의 방으로. 사람의 방에는 가지 않는다).
//  --before <작업 사본>: 고치기 전 판 (그 사본의 client 와 server) 을 같은 방법으로. 사진을 나란히 남긴다.
//
//   cd harness && node quicklive.mjs
//   cd harness && node quicklive.mjs --before /tmp/사본 --label 고치기전
//   cd harness && node quicklive.mjs --bad nosteal          # 일부러 틀린 판 (harness/quickbad.mjs)
//   cd harness && node quicklive.mjs --seoul

import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CLIENT, exitWith, launchLive, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { measureOverlaps, screencast } from "./hudlib.mjs";
import { newDevice, person, startOpsServer, until, wait } from "./opslib.mjs";
import { listRooms, useUnlisted } from "./unlisted.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SEOUL = args.includes("--seoul");
const BEFORE = opt("--before", null) ? resolve(opt("--before")) : null;
const BAD = opt("--bad", "").split(",").filter(Boolean);
const LABEL = opt("--label", BEFORE ? "고치기전" : SEOUL ? "서울" : "지금");
const RUNS = Number(opt("--runs", 3));
const GOLD = { sec: 30, toHumanPct: 100, busyShowMs: 1000, busyGapMs: 250, overlaps: 0, guide: 3, phoneOut: 0, errors: 0, moveM: 0.3 };
const SIZES = [[1920, 1080], [1280, 720]];

const out = makeOutDir(SEOUL ? "quicklive-seoul" : BAD.length ? `quicklive-bad-${BAD.join("-")}` : BEFORE ? "quicklive-before" : "quicklive");
mkdirSync(join(out, "장면"), { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok: !!ok });
const record = { label: LABEL, seoul: SEOUL, before: BEFORE ? "고치기 전 판" : null, bad: BAD, gold: GOLD, runs: {} };
const errors = [];
const photos = [];
const shot = async (page, name, label) => {
  const f = join(out, "장면", `${name}.jpg`);
  await page.screenshot({ path: f, type: "jpeg", quality: 85 });
  photos.push([f, label ?? name]);
  return f;
};

// 페이지 안의 시계 (하네스가 페이지 앞에 넣는다. 게임 코드에는 없다): 받은 welcome 과 오류, 누른 때, 장마다의 때와 내 몸
function quickClock() {
  const q = (window.__q = { welcomes: [], errs: [], clicks: [], frames: [], start: null, moveAt: null, busyAt: null, moved: 0 });
  document.addEventListener("click", (e) => q.clicks.push([performance.now(), e.target?.id ?? ""]), true);
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") q.welcomes.push({ t: performance.now(), room: m.room, team: m.team, spectate: !!m.spectate, frozenUntil: m.frozenUntil ?? 0, tick: m.tick, phase: m.round?.phase ?? null });
          if (m.t === "error") q.errs.push({ t: performance.now(), code: m.code });
        } catch {}
      });
    }
  };
  const loop = () => {
    const t = performance.now();
    q.frames.push(t);
    if (q.frames.length > 4000) q.frames.splice(0, 2000);
    const b = document.getElementById("busy");
    if (q.busyAt == null && b && !b.hidden && b.checkVisibility()) q.busyAt = t;
    const w = q.welcomes.at(-1);
    const c = document.body.dataset.cam?.split(":").map(Number);
    if (w && c && t - w.t >= 200) {
      if (!q.start || q.start.w !== w.t) q.start = { w: w.t, x: c[1], y: c[2] };
      else {
        const d = Math.hypot(c[1] - q.start.x, c[2] - q.start.y);
        q.moved = Math.max(q.moved, d);
        if (q.moveAt == null && d > 0.3) q.moveAt = t;
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

let BASE;
let srv = null;
let remote = null;
if (SEOUL) {
  remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
  record.harnessKey = await useUnlisted(remote); // 하네스 방은 사람의 목록과 '아무 방이나' 에서 빠진다 (열쇠는 찍지 않는다)
  BASE = remote.SITE.replace(/\/$/, "");
} else {
  const SRC = BEFORE ?? ROOT;
  const dist = join(out, "dist");
  await build(BEFORE ? join(BEFORE, "client") : CLIENT, dist, {}, { deploy: true });
  srv = await startOpsServer({ out, staticDir: dist, extraArgs: ["--admit"], root: SRC, imports: BAD.length ? ["quickbad.mjs"] : [], env: { HODL_QUICK_BAD: BAD.join(",") } });
  BASE = srv.base;
}
const browser = await launchLive();
const fakes = [];

async function openNewcomer(name, viewport = VIEWPORT, extra = {}) {
  const ctx = await browser.newContext({ viewport, ...extra });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(quickClock);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${String(e.message ?? e).slice(0, 160)}`));
  page.on("console", (m) => m.type() === "error" && !/WebSocket|ERR_CONNECTION|Failed to load resource/.test(m.text()) && errors.push(`${name} 콘솔: ${m.text().slice(0, 160)}`));
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 90_000 });
  return { ctx, page, name };
}
const hasQuick = (page) => page.evaluate(() => !!document.getElementById("quick") && document.getElementById("quick").checkVisibility());

// 한 사람: 누르고 들어가 움직이기까지. 돌려주는 것 { room, sinceClick, sincePage, spectate, ... }
// film: 그 이름으로 누르기 전부터 움직인 뒤 1초까지 녹화하고, 영상과 0.5초마다 뽑은 장면판을 남긴다 (CLAUDE.md 8번)
async function quickJoin(P, { button = "#quick", label, film = null }) {
  const { page } = P;
  await wait(500); // 화면을 읽는 틈
  if (!(await page.$(button)) || !(await page.isVisible(button))) return { label, missing: `${button} 없음` };
  const cast = film ? await screencast(page, join(out, "장", film), 2) : null;
  const clickWall = Date.now() / 1000;
  // 누르기 전에 받은 답은 세지 않는다 (2026-11-22 첫 판: busy 뒤 '다시 해 보기' 에서 옛 busy 오류를 새 답으로 읽어 '거절 busy' 로 적었다.
  // 서버의 문턱 기록에는 그 뒤 거절이 없었다)
  const n0 = await page.evaluate(() => ({ w: window.__q.welcomes.length, e: window.__q.errs.length }));
  await page.click(button);
  const got = await page
    .waitForFunction((n) => window.__q.welcomes.length > n.w || window.__q.errs.length > n.e, n0, { timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  const q0 = await page.evaluate((n) => ({ w: window.__q.welcomes[n.w] ?? null, e: window.__q.errs[n.e] ?? null }), n0);
  if (!got || !q0.w) return { label, refused: q0.e?.code ?? "답 없음" };
  await wait(500);
  await page.mouse.click(page.viewportSize().width / 2, page.viewportSize().height / 2); // 들어가기 (마우스 잠금)
  await page.keyboard.down("w");
  await page.waitForFunction(() => window.__q.moveAt != null, null, { timeout: 60_000 }).catch(() => {});
  if (cast) {
    await wait(1000);
    await cast.stop().catch(() => {});
    await wait(300);
    const times = cast.shots.map((x) => x.t);
    try {
      if (times.length > 2) makeVideo(join(out, "장", film), times, join(out, `${film}.webm`));
    } catch (e) {
      errors.push(`영상 ${film}: ${String(e.message).slice(0, 80)}`);
    }
    // 누른 때부터 0.5초마다 한 장 (많아야 24장)
    const picks = [];
    for (let k = 0; k < 24; k++) {
      const at = clickWall + k * 0.5;
      const f = cast.shots.find((x) => x.t >= at);
      if (!f) break;
      picks.push([f.file, `${film} 누르고 ${(k * 0.5).toFixed(1)}초`]);
    }
    if (picks.length) await sheet(browser, picks.map((x) => x[0]), picks.map((x) => x[1]), join(out, `영상장면_${film}.jpg`), 6, 300).catch(() => {});
  }
  const r = await page.evaluate((btn) => {
    const q = window.__q;
    const click = q.clicks.filter((c) => c[1] === btn.slice(1)).at(-1)?.[0] ?? null;
    const w = q.welcomes.at(-1);
    return { click, welcomeAt: w?.t ?? null, moveAt: q.moveAt, moved: q.moved, room: w?.room ?? null, team: w?.team ?? null, spectate: w?.spectate ?? null, phase: w?.phase ?? null };
  }, button);
  return { label, ...r, sinceClick: r.moveAt != null && r.click != null ? (r.moveAt - r.click) / 1000 : null, sincePage: r.moveAt != null ? r.moveAt / 1000 : null, toWelcome: r.welcomeAt != null && r.click != null ? (r.welcomeAt - r.click) / 1000 : null };
}
const fmt = (v) => (v == null ? "못 잼" : `${v.toFixed(1)}초`);
const closeP = async (P) => {
  await P.page.close({ runBeforeUnload: true }).catch(() => {});
  await P.ctx.close().catch(() => {});
};
// 가짜 사람이 봇과 연 폭탄전 방 (이 맥의 서버만)
async function fakeRoom(name, where = { create: true, mode: "bomb", bots: { fill: 5, level: "normal" } }) {
  const p = person(srv.ws, { name, device: newDevice(), where });
  fakes.push(p);
  await p.ready();
  return p;
}

try {
  if (SEOUL) {
    // ---------------------------------------------------- 서울: 하네스 열쇠를 실은 두 창
    const A = await openNewcomer("A");
    if (!(await hasQuick(A.page))) row("배포 빌드 첫 화면에 '아무 방이나 들어가기'", "없음", "있음", false);
    const a = await quickJoin(A, { label: "A" });
    const B = await openNewcomer("B");
    const b = await quickJoin(B, { label: "B" });
    record.runs.seoul = { a, b };
    const pub = await listRooms(`${BASE.replace(/^http/, "ws")}/ws`, (await import(pathToFileURL(join(ROOT, "shared", "net", "protocol.js")).href)).PROTOCOL);
    row("서울: A 가 누른 때부터 움직이기까지 (새 숨긴 방)", `${fmt(a.sinceClick)} (페이지 연 때부터 ${fmt(a.sincePage)}, welcome ${fmt(a.toWelcome)})`, `${GOLD.sec}초 이하`, a.sinceClick != null && a.sinceClick <= GOLD.sec && a.sincePage <= GOLD.sec);
    row("서울: B 가 A 의 방으로 감, 누른 때부터 움직이기까지", `${b.room && b.room === a.room ? "A 의 방" : "다른 방"}, ${fmt(b.sinceClick)} (페이지 연 때부터 ${fmt(b.sincePage)}, ${b.phase ?? "-"} 에 들어감${b.spectate ? ", 구경으로 시작" : ""})`, `A 의 방, ${GOLD.sec}초 이하`, b.room === a.room && b.sinceClick != null && b.sinceClick <= GOLD.sec && b.sincePage <= GOLD.sec);
    row("서울: 하네스 방이 사람의 열린 방 목록에 보인 번", pub ? pub.filter((n) => n === a.room).length : "못 물음", 0, pub && !pub.includes(a.room));
    await shot(B.page, "서울_B_들어감", "서울 B, A 의 방에 들어가 움직임");
    await closeP(A);
    await closeP(B);
  } else {
    // ---------------------------------------------------- 4) 첫 화면 (방 목록이 있는) 과 조작 안내, 사진
    const host0 = await fakeRoom("목록방");
    const F = await openNewcomer("첫화면");
    await F.page.waitForFunction(() => (document.body.dataset.roomList ?? "").length > 0, null, { timeout: 10_000 }).catch(() => {});
    const ov = await measureOverlaps(F.page, "첫화면", SIZES, VIEWPORT, (p, name) => shot(p, `겹침_${name}`, `첫 화면 ${name.split("_")[1]}`));
    record.firstOverlaps = ov;
    const guide = await F.page.evaluate(() => {
      const t = document.querySelector("#overlay ul")?.innerText ?? "";
      return { menu: /신고/.test(t) && /내보내기/.test(t), chat: /채팅/.test(t), call: /던지면/.test(t), text: t };
    });
    record.guide = guide;
    const quickShown = await hasQuick(F.page);
    row("배포 빌드 첫 화면에 '아무 방이나 들어가기' 가 보임", quickShown ? "보임" : "없음", "보임", quickShown);
    row("첫 화면 (아무 방이나 줄과 방 목록) 의 글자와 칸 겹침, 창 밖 (1920x1080, 1280x720)", `${ov.length}곳${ov.length ? ` (${ov.slice(0, 3).join("; ")})` : ""}`, `${GOLD.overlaps}곳`, ov.length === 0);
    const g = [guide.menu, guide.chat, guide.call].filter(Boolean).length;
    row("조작 안내에 방 메뉴의 신고와 내보내기, 채팅, 같은 팀 던짐 알림", `${g} / 3 (메뉴 ${guide.menu ? "있음" : "없음"}, 채팅 ${guide.chat ? "있음" : "없음"}, 던짐 알림 ${guide.call ? "있음" : "없음"})`, "3 / 3", g === GOLD.guide);
    await closeP(F);

    // ---------------------------------------------------- 5) 휴대폰 흉내
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(`휴대폰: ${String(e.message ?? e).slice(0, 160)}`));
      await page.goto(`${BASE}/`);
      await page.waitForFunction(() => /클릭|불러오지/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 90_000 }).catch(() => {});
      await wait(800);
      const ph = await page.evaluate(() => {
        const note = document.getElementById("touch-note");
        const r = document.getElementById("net").getBoundingClientRect();
        const out = r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
        return { note: !!note && note.checkVisibility() && /키보드와 마우스/.test(note.textContent), netOut: out ? 1 : 0, rect: [r.left, r.top, r.right, r.bottom].map(Math.round), guideShown: !!document.querySelector("#overlay ul")?.checkVisibility() };
      });
      record.phone = ph;
      const f = join(out, "장면", "휴대폰_첫화면.jpg");
      await page.screenshot({ path: f, type: "jpeg", quality: 85 });
      photos.push([f, "휴대폰 흉내 390x844"]);
      row("휴대폰 흉내 (390x844, 터치): '키보드와 마우스' 안내, 메뉴 판이 창 밖으로 나간 곳", `안내 ${ph.note ? "보임" : "없음"}, 창 밖 ${ph.netOut}곳 (메뉴 판 ${ph.rect.join(", ")}), 조작 판 ${ph.guideShown ? "보임" : "숨김"}`, `안내 보임, ${GOLD.phoneOut}곳`, ph.note && ph.netOut === GOLD.phoneOut);
      await ctx.close();
    }
    if (BEFORE && !quickShown) {
      // 고치기 전 판에는 줄이 없다: 사진만 남기고 시간 줄은 '못 잼'
      row("빈 서버에서 누른 때부터 움직이기까지", "못 잼 (줄 없음)", `${GOLD.sec}초 이하`, false);
      row("사람 방이 있을 때 그 방으로 간 몫", "못 잼 (줄 없음)", "100%", false);
      row("busy: 알림과 '다시 해 보기'", "못 잼 (줄 없음)", "1초 안", false);
    } else {
      host0.close();
      await wait(500);
      // ---------------------------------------------------- 1) 빈 서버
      const empties = [];
      for (let i = 0; i < RUNS; i++) {
        const P = await openNewcomer(`빈서버${i + 1}`);
        const r = await quickJoin(P, { label: `빈서버${i + 1}`, film: i === 0 ? "빈서버" : null });
        empties.push(r);
        if (i === 0) await shot(P.page, "빈서버_들어가움직임", "빈 서버: 새 방, 준비 뒤 싸움에서 움직임");
        await closeP(P);
        await wait(800);
      }
      record.runs.empty = empties;
      const worst = Math.max(...empties.map((r) => r.sinceClick ?? Infinity));
      const worstPage = Math.max(...empties.map((r) => r.sincePage ?? Infinity));
      row(`빈 서버 ${RUNS}번: 누른 때부터 움직이기까지 (가장 늦은)`, `${empties.map((r) => fmt(r.sinceClick)).join(", ")}${empties.some((r) => r.refused) ? ` (거절 ${empties.filter((r) => r.refused).map((r) => r.refused).join(", ")})` : ""}`, `${GOLD.sec}초 이하`, worst <= GOLD.sec);
      row(`빈 서버 ${RUNS}번: 페이지를 연 때부터 움직이기까지 (2.1 의 '링크 하나로 30초')`, empties.map((r) => fmt(r.sincePage)).join(", "), `${GOLD.sec}초 이하`, worstPage <= GOLD.sec);

      // ---------------------------------------------------- 2) 사람 방이 있을 때 (준비 중, 싸움 10초, 싸움 40초)
      const humanRuns = [];
      for (const [label, fightAfter] of [["준비중", null], ["싸움10초", 10], ["싸움40초", 40]]) {
        const host = await fakeRoom(`방주인${label}`);
        const roomName = host.welcome?.room;
        if (fightAfter != null) await wait((8 + fightAfter) * 1000); // 준비 8초 뒤 싸움, 그 뒤 몇 초 (실제 시계)
        const P = await openNewcomer(label);
        const r = await quickJoin(P, { label, film: label === "싸움10초" ? "싸움중바꿔들어감" : null });
        r.want = roomName;
        humanRuns.push(r);
        if (label === "싸움10초") await shot(P.page, "싸움중_바꿔들어가움직임", "싸움 중 사람 방: 봇과 바꿔 바로 움직임");
        await closeP(P);
        host.close();
        await wait(800);
      }
      record.runs.human = humanRuns;
      const went = humanRuns.filter((r) => r.room && r.room === r.want).length;
      row("사람 방이 있을 때 그 방으로 간 몫 (준비 중 1, 싸움 중 2)", `${went} / ${humanRuns.length} (${humanRuns.map((r) => `${r.label} ${r.room === r.want ? "그 방" : r.refused ?? "다른 방"}`).join(", ")})`, `${GOLD.toHumanPct}%`, went === humanRuns.length);
      row("사람 방에 들어간 사람: 누른 때부터 움직이기까지", humanRuns.map((r) => `${r.label} ${fmt(r.sinceClick)}${r.spectate ? " (구경으로 시작)" : ""}`).join(", "), `${GOLD.sec}초 이하`, humanRuns.every((r) => r.sinceClick != null && r.sinceClick <= GOLD.sec));
      row("싸움 중 사람 방에 들어간 사람이 산 채로 시작", humanRuns.filter((r) => r.label.startsWith("싸움")).map((r) => `${r.label} ${r.phase ?? "-"}, ${r.spectate ? "구경" : "삶"}`).join(", "), "둘 다 삶", humanRuns.filter((r) => r.label.startsWith("싸움")).every((r) => r.spectate === false && r.phase === "fight"));

      // ---------------------------------------------------- 3) busy
      const solos = [];
      for (let i = 0; i < 4; i++) solos.push(await fakeRoom(`혼자연습${i + 1}`, { create: true, mode: "free", bots: { fill: 5, level: "normal" }, solo: true }));
      record.solos = solos.map((p) => (p.welcome ? "열림" : p.refused?.code ?? "답 없음"));
      await wait(2000);
      const P = await openNewcomer("붐빔");
      await wait(500);
      await P.page.click("#quick").catch(() => {});
      const clickAt = await P.page.evaluate(() => window.__q.clicks.filter((c) => c[1] === "quick").at(-1)?.[0] ?? null);
      await P.page.waitForFunction(() => window.__q.busyAt != null || window.__q.welcomes.length, null, { timeout: 10_000 }).catch(() => {});
      await wait(5000); // 알림이 뜬 채 5초: 화면이 도는가
      const b = await P.page.evaluate(() => {
        const q = window.__q;
        const from = q.busyAt ?? q.clicks.at(-1)?.[0] ?? 0;
        const fr = q.frames.filter((t) => t >= from);
        let gap = 0;
        for (let i = 1; i < fr.length; i++) gap = Math.max(gap, fr[i] - fr[i - 1]);
        const retry = document.getElementById("retry");
        return { busyAt: q.busyAt, welcomed: q.welcomes.length, err: q.errs.at(-1)?.code ?? null, frames: fr.length, gap, retry: !!retry && retry.checkVisibility(), text: document.getElementById("busy")?.innerText ?? "" };
      });
      record.busy = { ...b, clickAt };
      await shot(P.page, "붐빔_알림", "busy: 알림과 다시 해 보기");
      const busyOv = await measureOverlaps(P.page, "붐빔알림", SIZES, VIEWPORT, (p, name) => shot(p, `겹침_${name}`, `busy 알림 ${name.split("_")[1]}`));
      row("busy: 누른 때부터 알림과 '다시 해 보기' 가 뜨기까지", b.busyAt != null && clickAt != null ? `${Math.round(b.busyAt - clickAt)}ms (다시 해 보기 ${b.retry ? "보임" : "없음"})` : `안 뜸 (${b.welcomed ? "방에 들어감" : b.err ?? "답 없음"})`, `${GOLD.busyShowMs}ms 이하, 보임`, b.busyAt != null && b.busyAt - clickAt <= GOLD.busyShowMs && b.retry);
      row("busy 알림이 뜬 5초 동안 장 사이 가장 긴 것 (멈춘 화면이 아님)", `${Math.round(b.gap)}ms (장 ${b.frames})`, `${GOLD.busyGapMs}ms 이하`, b.busyAt != null && b.frames > 100 && b.gap <= GOLD.busyGapMs);
      row("busy 알림 화면의 겹침, 창 밖 (두 크기)", `${busyOv.length}곳${busyOv.length ? ` (${busyOv.slice(0, 3).join("; ")})` : ""}`, `${GOLD.overlaps}곳`, b.busyAt != null && busyOv.length === 0);
      // 짐을 내린다: 혼자 연습 방 하나를 닫는다
      solos[0].close();
      await wait(3000);
      const r = await quickJoin(P, { button: "#retry", label: "다시해보기", film: "다시해보기" });
      record.runs.retry = r;
      row("짐이 내려간 뒤 '다시 해 보기' 를 누른 때부터 움직이기까지", `${fmt(r.sinceClick)}${r.refused ? ` (거절 ${r.refused})` : ""}${r.missing ? ` (${r.missing})` : ""}`, `${GOLD.sec}초 이하`, r.sinceClick != null && r.sinceClick <= GOLD.sec);
      await closeP(P);
      for (const s of solos) s.close();
    }
  }
} catch (e) {
  row("검사가 끝까지 돌았다", String(e.stack ?? e).split("\n").slice(0, 3).join(" / "), "끝까지", false);
} finally {
  for (const p of fakes) p.close();
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" / ")})` : ""}`, GOLD.errors, errors.length === GOLD.errors);
if (photos.length) {
  const f = join(out, `장면판_${LABEL}.jpg`);
  await sheet(browser, photos.map((p) => p[0]), photos.map((p) => p[1]), f, 3, 420).catch((e) => console.error(`장면판: ${e.message}`));
  record.sheet = relative(ROOT, f);
}
await browser.close();
srv?.stop();
record.rows = rows;
record.errors = errors.slice(0, 20);
const text = JSON.stringify(record, null, 1);
writeFileSync(join(out, "결과.json"), SEOUL ? remote.mask(text) : text);
console.log(table(["줄", "값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`결과: ${relative(ROOT, join(out, "결과.json"))}${record.sheet ? `\n장면판: ${record.sheet}` : ""}`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
