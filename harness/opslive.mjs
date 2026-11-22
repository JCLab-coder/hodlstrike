// 운영을 배포 빌드와 실제 크롬으로 사람처럼 (기획서 5-10, docs/하네스.md 58장, 편 마무리). 게임 서버가 배포 빌드도 내준다 (--static, --admit).
// 창은 셋: A(가람, 방장), B(벼리), O(운영자의 상태 화면). A 와 B 는 따로인 브라우저 맥락이라 기기 표가 다르다. 모두 화면을 녹화한다.
//  1) 메뉴: A 가 자유 방을 열고 B 가 링크로 들어온다. 둘 다 화면을 클릭해 마우스를 잠갔다가 Esc 로 메뉴를 연다. A 화면의 B 줄에 '내보내기' 와
//     '신고', B 화면의 A 줄에 '신고' 만 (방장이 아니다), 봇 줄에는 '신고' 만.
//  2) 신고: B 가 A 줄의 '신고' 를 누르고 까닭을 쳐 '신고 보내기' 를 누른 때부터 B 화면에 '신고를 받았습니다' 가 뜬 때까지 1초 이하.
//     O 의 상태 화면에 그 까닭이 10초 안에 뜬다.
//  3) 강퇴: A 가 B 줄의 '내보내기' 를 두 번 누른다. B 화면이 첫 화면으로 돌아가 '방장이 이 방에서 내보냈습니다'. B 가 그 방 링크로 다시
//     들어가려 하면 못 들어가고 (거절 글), 새 방은 연다.
//  4) 상태 화면 10분: 운영자가 O 에서 /ops 를 열어 비밀을 친다. 하네스의 가짜 사람이 1.5초마다 들어오거나 나가고, 봇 방을 열거나 닫는다.
//     O 화면이 그린 기록 시각과 접속자 수, 방 수, 봇 수를 1초마다 읽어 서버의 1초 기록 파일의 같은 시각 줄과 견준다. 다른 초 0 (읽은 초가
//     판의 90% 이상이어야 잰 판).
//  5) 오류 열 가지 (opsscene.mjs 와 같은 열 가지) 를 판 1분에 일부러 내고, O 화면의 오류 기록에 종류마다 줄이 붙기까지 (페이지 안에서 잰다)
//     빠짐 0, 10초 이하.
//  6) 비밀 없이 연 상태 화면 (새 맥락에서 /ops) 에 보인 상태 값 0, O 화면과 서버 기록의 IP 꼴, 이 판의 token, 기기 표, 운영자 비밀 0.
//  사진: 메뉴 (A, B), 신고 칸, 신고 받음, 내보내진 B, 다시 들어가려다 거절된 B, 상태 화면. 영상 A화면.webm, B화면.webm, 상태화면.webm.
//
//   cd harness && node opslive.mjs                       # 10분 (편 마무리)
//   cd harness && node opslive.mjs --minutes 2 --bad live   # 일부러 틀린 판
//   cd harness && node opslive.mjs --before <판 폴더>     # 고치기 전 판의 메뉴 사진만 (그 폴더의 client 와 server 로)

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { findSecrets, newDevice, opsGet, person, startOpsServer, until, wait } from "./opslib.mjs";
import { MAX_MESSAGE } from "../shared/net/protocol.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const MINUTES = Number(opt("--minutes", 10));
const BAD = opt("--bad", "").split(",").filter(Boolean);
const BEFORE = opt("--before", null) ? resolve(opt("--before")) : null;
const GOLD = { minutes: 10, diffSeconds: 0, readShare: 0.9, errorMs: 10_000, ackMs: 1000, reportShowMs: 10_000, leak: 0, secrets: 0 };

const out = makeOutDir(BEFORE ? "opslive-before" : BAD.length ? `opslive-bad-${BAD.join("-")}` : "opslive");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok: !!ok });
const record = { gold: GOLD, minutes: MINUTES, bad: BAD, before: BEFORE ? "고치기 전 판" : null };
const shot = async (page, name) => {
  const f = join(out, `${name}.jpg`);
  await page.screenshot({ path: f, type: "jpeg", quality: 85 });
  return f;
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
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  return { shots, stop: () => cdp.send("Page.stopScreencast").catch(() => {}) };
}

// 신고 단추를 누른 때와 받았다는 글이 뜬 때 (하네스가 페이지 앞에 넣는다. 게임 코드에는 없다)
// 페이지보다 먼저 도는 스크립트라 document.documentElement 가 아직 없다. 처음에는 거기에 observe 를 걸어 (예외로 멈춤) 두 시계가 아무것도 적지
// 않았다 (2026-11-21 opslive-2026-11-21T15-11-37: 사진에는 뜬 신고 글과 오류 줄이 '안 뜸'). 늘 있는 document 에 건다 (금 그대로)
function reportClock() {
  window.__ops = { sent: null, shown: null };
  document.addEventListener("click", (e) => e.target?.id === "report-send" && (window.__ops.sent = Date.now()), true);
  new MutationObserver(() => {
    const m = document.getElementById("net-msg");
    if (m && m.textContent.includes("신고를 받았습니다") && window.__ops.shown == null) window.__ops.shown = Date.now();
  }).observe(document, { subtree: true, childList: true, characterData: true });
}
// 상태 화면의 오류 줄이 처음 붙은 때 (종류마다, 그 줄의 서버 시각과 함께)
function errorClock() {
  window.__err = [];
  new MutationObserver(() => {
    for (const tr of document.querySelectorAll("#error-rows tr")) {
      if (tr.__seen) continue;
      tr.__seen = true;
      window.__err.push({ kind: tr.dataset.kind, at: Number(tr.dataset.at), seen: Date.now() });
    }
  }).observe(document, { subtree: true, childList: true });
}

const ROOT_DIR = BEFORE ?? ROOT;
const dist = join(out, "dist");
await build(BEFORE ? join(BEFORE, "client") : CLIENT, dist, {}, { deploy: true });
const srv = await startOpsServer({ out, bad: BAD, staticDir: dist, extraArgs: ["--admit"], root: ROOT_DIR });
const browser = await launchLive();
const secrets = new Set([srv.key]);
const people = [];
let casts = [];
try {
  const ctxA = await browser.newContext({ viewport: VIEWPORT });
  const ctxB = await browser.newContext({ viewport: VIEWPORT });
  for (const c of [ctxA, ctxB]) (await c.addInitScript(pointerLockStandIn), await c.addInitScript(reportClock));
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  const castA = await screencast(A, join(out, "장", "A"));
  const castB = await screencast(B, join(out, "장", "B"));
  casts = [["A화면", castA], ["B화면", castB]];
  const enter = async (page, name, button) => {
    await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 90_000 });
    await page.click("#nick");
    await page.keyboard.type(name, { delay: 60 });
    await page.click(button);
    await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 30_000 });
  };
  // ---------------------------------------------------- 1) 메뉴
  await A.goto(`${srv.base}/`);
  await enter(A, "가람", "#make-room");
  const room = await A.evaluate(() => document.getElementById("room-name").textContent);
  await B.goto(`${srv.base}/r/${room}`);
  await enter(B, "벼리", "#join-room");
  for (const p of [A, B]) {
    await p.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2); // 마우스 잠그기 (놀기 시작)
    await wait(1500);
    await p.keyboard.press("Escape"); // 메뉴
    await wait(800);
  }
  const menu = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll("#roster li")].map((li) => ({ who: li.querySelector(".who")?.textContent ?? li.textContent, kick: !!li.querySelector(".roster-kick"), report: !!li.querySelector(".roster-report"), bot: li.dataset.bot === "1", visible: li.checkVisibility() })),
    );
  const menuA = await menu(A);
  const menuB = await menu(B);
  record.menu = { A: menuA, B: menuB };
  const photos = [await shot(A, "메뉴_방장_가람"), await shot(B, "메뉴_벼리")];
  const labels = ["A 가람 (방장) 메뉴", "B 벼리 메뉴"];
  const rowOf = (m, name) => m.find((r) => r.who.startsWith(name));
  const bInA = rowOf(menuA, "벼리");
  const aInB = rowOf(menuB, "가람");
  // 봇 줄은 줄의 표시 (data-bot) 로 가른다 (2026-11-22 5-13: 이름 뒤 ' (봇)' 을 뺐다). 고치기 전 판 (--before) 은 표시가 없어 옛 글자로
  const botsA = menuA.filter((r) => r.bot || r.who.includes("(봇)"));
  // 봇 이름에 '봇' 이 두 번 붙은 줄 (서버의 '봇 ' 머리 + 화면의 ' (봇)' 꼬리)
  const twiceA = botsA.filter((r) => /^봇 .*\(봇\)/.test(r.who));
  row("A(방장) 메뉴의 벼리 줄에 '내보내기' 와 '신고' 가 보임", bInA ? `내보내기 ${bInA.kick ? "있음" : "없음"}, 신고 ${bInA.report ? "있음" : "없음"}` : "줄 없음", "둘 다 있음", bInA?.kick && bInA?.report && bInA.visible);
  row("B 메뉴의 가람 줄에 '신고' 만 (방장이 아니라 '내보내기' 없음)", aInB ? `내보내기 ${aInB.kick ? "있음" : "없음"}, 신고 ${aInB.report ? "있음" : "없음"}` : "줄 없음", "신고만", aInB && !aInB.kick && aInB.report);
  // 봇은 신고할 수 없다 (2026-11-22 5-13 감독 지시: 봇 줄의 '신고' 를 없앰. 그 전 금은 '내보내기 0, 신고 = 봇 수')
  row("봇 이름에 '봇' 이 한 번만 (봇 줄 이름이 '봇 ' 으로 시작하고 ' (봇)' 꼬리 없음)", `봇 ${botsA.length}줄, 두 번 붙은 줄 ${twiceA.length}${botsA[0] ? ` (예: ${botsA[0].who.split(",")[0]})` : ""}`, "두 번 붙은 줄 0", botsA.length > 0 && twiceA.length === 0 && botsA.every((r) => r.who.startsWith("봇 ")));
  row("봇 줄에는 '내보내기' 도 '신고' 도 없음", `봇 ${botsA.length}줄, 내보내기 ${botsA.filter((r) => r.kick).length}, 신고 ${botsA.filter((r) => r.report).length}`, "내보내기 0, 신고 0", botsA.length > 0 && botsA.every((r) => !r.kick && !r.report));

  if (!BEFORE) {
    // ---------------------------------------------------- 2) 신고
    const O = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    await O.addInitScript(errorClock);
    const castO = await screencast(O, join(out, "장", "O"));
    casts.push(["상태화면", castO]);
    await O.goto(`${srv.base}/ops`);
    await O.click("#key");
    await O.keyboard.type(srv.key, { delay: 5 }); // 운영자가 붙여 넣는 것과 같다 (찍지 않는다)
    await O.keyboard.press("Enter");
    await O.waitForFunction(() => !document.getElementById("view").hidden, null, { timeout: 10_000 });

    const aId = await A.evaluate(() => [...document.querySelectorAll("#roster li")].find((li) => li.textContent.includes("(나)"))?.dataset.id);
    await B.click(`#roster li[data-id="${aId}"] .roster-report`);
    await B.waitForSelector("#report-box:not([hidden])");
    await B.keyboard.type("욕을 계속 해요", { delay: 70 });
    photos.push(await shot(B, "신고칸_벼리"));
    labels.push("B 신고 칸");
    await B.click("#report-send");
    await B.waitForFunction(() => window.__ops.shown != null, null, { timeout: 5000 }).catch(() => {});
    const ack = await B.evaluate(() => window.__ops);
    photos.push(await shot(B, "신고받음_벼리"));
    labels.push("B 신고를 받았습니다");
    const ackMs = ack.sent && ack.shown ? ack.shown - ack.sent : null;
    row("B 가 '신고 보내기' 를 누른 때부터 B 화면에 '신고를 받았습니다' 가 뜨기까지", ackMs == null ? "안 뜸" : `${ackMs}ms`, `${GOLD.ackMs}ms 이하`, ackMs != null && ackMs <= GOLD.ackMs);
    const t0 = Date.now();
    const onO = await O.waitForFunction(() => document.getElementById("report-rows")?.textContent.includes("욕을 계속 해요"), null, { timeout: GOLD.reportShowMs }).then(() => Date.now() - t0).catch(() => null);
    row("그 신고가 상태 화면에 뜨기까지", onO == null ? "안 뜸" : `${onO}ms`, `${GOLD.reportShowMs}ms 이하`, onO != null);

    // ---------------------------------------------------- 3) 강퇴
    const bId = await B.evaluate(() => [...document.querySelectorAll("#roster li")].find((li) => li.textContent.includes("(나)"))?.dataset.id);
    secrets.add(await B.evaluate(() => localStorage.getItem("hodlstrike.device")));
    secrets.add(await A.evaluate(() => localStorage.getItem("hodlstrike.device")));
    await A.click(`#roster li[data-id="${bId}"] .roster-kick`);
    await wait(700);
    photos.push(await shot(A, "내보내기_묻기_가람"));
    labels.push("A 내보내기 한 번 (묻기)");
    await A.click(`#roster li[data-id="${bId}"] .roster-kick`);
    const kickedShown = await B.waitForFunction(() => location.pathname === "/" && document.getElementById("net-msg")?.textContent.includes("내보냈습니다"), null, { timeout: 15_000 }).then(() => true).catch(() => false);
    await wait(800);
    photos.push(await shot(B, "내보내짐_벼리"));
    labels.push("B 내보내짐 (첫 화면)");
    row("내보내진 B 화면이 첫 화면으로 돌아가 '방장이 이 방에서 내보냈습니다'", kickedShown ? "뜸" : "안 뜸", "뜸", kickedShown);
    // 링크로 다시 (새로고침과 같다: 페이지를 새로 연다)
    await B.goto(`${srv.base}/r/${room}`);
    await B.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 90_000 });
    await B.click("#join-room");
    await wait(4000);
    const again = await B.evaluate(() => ({ net: document.body.dataset.net ?? null, msg: document.getElementById("net-msg")?.textContent ?? "" }));
    photos.push(await shot(B, "다시들어가기_거절_벼리"));
    labels.push("B 그 방 링크로 다시 (거절)");
    record.rejoin = again;
    row("B 가 그 방 링크로 다시 들어가려 하면 못 들어감", again.net === "in-room" ? "들어감" : `못 들어감 (${again.msg})`, "못 들어감", again.net !== "in-room" && again.msg.includes("내보냈습니다"));
    await B.goto(`${srv.base}/`);
    await B.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 90_000 });
    await B.click("#make-room");
    const other = await B.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 }).then(() => true).catch(() => false);
    row("B 는 새 방은 연다", other ? "들어감" : "못 들어감", "들어감", other);

    // ---------------------------------------------------- 4), 5) 상태 화면 10분과 오류 열 가지
    const reads = [];
    const churn = { joins: 0, leaves: 0, botRooms: 0 };
    const roomsOpen = () => [...new Set(people.filter((p) => p.welcome && !p.closed).map((p) => p.welcome.room))];
    let errorsFired = null;
    const fired = {};
    const fireErrors = async () => {
      const host = person(srv.ws, { name: "오류방장", device: newDevice(), where: { create: true } });
      people.push(host);
      await host.ready();
      const vic = person(srv.ws, { name: "오류사람", device: newDevice(), where: { room: host.welcome?.room } });
      people.push(vic);
      await vic.ready();
      host.send({ t: "kick", id: vic.welcome?.id });
      await wait(500);
      const R = host.welcome.room;
      const f = (k, fn) => ((fired[k] = Date.now()), fn());
      f("bad", () => {
        const p = person(srv.ws, { name: "깨진글" });
        p.ws.onopen = () => p.ws.send("이건 JSON 이 아니다{");
      });
      f("big", () => {
        const p = person(srv.ws, { name: "큰글" });
        p.ws.onopen = () => p.ws.send("x".repeat(MAX_MESSAGE + 1024));
      });
      f("fast", () => {
        const p = person(srv.ws, { name: "빠른글" });
        p.ws.onopen = () => {
          for (let i = 0; i < 200; i++) p.ws.send('{"t":"rooms"}');
        };
      });
      f("protocol", () => person(srv.ws, { name: "옛판", protocol: 1, where: { create: true } }));
      f("badname", () => person(srv.ws, { name: "", where: { create: true } }));
      f("noroom", () => person(srv.ws, { name: "없는방", where: { room: "zzzzzz" } }));
      f("kicked", () => person(srv.ws, { name: "또옴", device: vic.device, where: { room: R } }));
      const member = person(srv.ws, { name: "오류다른", device: newDevice(), where: { room: R } });
      people.push(member);
      await member.ready();
      f("nothost", () => member.send({ t: "kick", id: host.welcome?.id }));
      f("chattext", () => member.say(""));
      f("chatfast", () => {
        for (let i = 0; i < 5; i++) member.say(`빠른줄${i}`);
      });
      errorsFired = Date.now();
    };
    const end = performance.now() + MINUTES * 60_000;
    let nextChurn = performance.now();
    let nextRead = performance.now();
    // 오류 열 가지는 들고 나기가 시작하기 전에 낸다 (2026-11-22 5-13: 처음에는 1분 뒤에 냈는데, 무작위 들고 나기가 그 1분에 봇 방을
    // 넷 열어 셈한 짐이 0.439 에 닿자 문턱 (5-9, 상한 0.45) 이 오류 판의 방장이 여는 방을 busy 로 돌려보내 검사가 멈췄다. 문턱은 5-10 의
    // 이 검사를 만든 뒤에도 그대로였고, 들고 나기의 봇 방 수가 판마다 달라 그 판에만 닿았다)
    await fireErrors();
    while (performance.now() < end) {
      const now = performance.now();
      if (now >= nextChurn) {
        nextChurn = now + 1500;
        const live = people.filter((p) => p.welcome && !p.closed);
        const r = Math.random();
        if (live.length < 4 || (r < 0.55 && live.length < 30)) {
          const rooms = roomsOpen();
          const create = !rooms.length || Math.random() < 0.3;
          const bots = create && Math.random() < 0.5 ? { bots: { fill: 2 + Math.floor(Math.random() * 3), level: "easy" } } : {};
          if (bots.bots) churn.botRooms += 1;
          const p = person(srv.ws, { name: `들고남${churn.joins}`, device: newDevice(), where: create ? { create: true, ...bots } : { room: rooms[Math.floor(Math.random() * rooms.length)] } });
          people.push(p);
          churn.joins += 1;
        } else if (live.length) {
          live[Math.floor(Math.random() * live.length)].close();
          churn.leaves += 1;
        }
      }
      if (now >= nextRead) {
        nextRead = now + 1000;
        const r = await O.evaluate(() => ({ at: Number(document.getElementById("at").dataset.at), people: document.getElementById("people").textContent, rooms: document.getElementById("rooms").textContent, bots: document.getElementById("bots").textContent }));
        reads.push(r);
      }
      await wait(50);
    }
    await wait(2500);
    // 오류 열 가지
    const seen = await O.evaluate(() => window.__err);
    const shownMs = {};
    for (const k of Object.keys(fired)) {
      const e = seen.find((x) => x.kind === k && x.at >= fired[k] - 50);
      shownMs[k] = e ? e.seen - fired[k] : null;
    }
    const missing = Object.keys(fired).filter((k) => shownMs[k] == null || shownMs[k] > GOLD.errorMs);
    record.errors = { fired: Object.keys(fired), shownMs };
    row(`일부러 낸 오류 ${Object.keys(fired).length}가지 가운데 10초 안에 상태 화면에 뜨지 않은 것`, Object.keys(fired).length ? (missing.length ? `${missing.length} (${missing.join(", ")})` : `0 (가장 늦은 ${Math.max(...Object.values(shownMs))}ms)`) : "못 냄", 0, Object.keys(fired).length === 10 && missing.length === 0);
    photos.push(await shot(O, "상태화면"));
    labels.push("O 상태 화면 (판 끝)");
    await O.evaluate(() => document.querySelector("#error-rows")?.closest("section")?.scrollIntoView());
    photos.push(await shot(O, "상태화면_오류와신고"));
    labels.push("O 상태 화면 오류와 신고");

    // 1초 기록과 견주기
    const stats = new Map();
    for (const l of readFileSync(srv.statsFile, "utf8").split("\n")) {
      if (!l) continue;
      try {
        const j = JSON.parse(l);
        if (j.t === "tick") stats.set(j.at, j);
      } catch {}
    }
    const bySec = new Map();
    for (const r of reads) if (r.at) bySec.set(r.at, r);
    let diff = 0;
    let compared = 0;
    let notInLog = 0;
    const diffs = [];
    const varied = { people: new Set(), rooms: new Set(), bots: new Set() };
    for (const r of bySec.values()) {
      const s = stats.get(r.at);
      if (!s) {
        notInLog += 1;
        continue;
      }
      compared += 1;
      const want = { people: s.people, rooms: Object.keys(s.rooms).length, bots: s.bots };
      for (const k of Object.keys(varied)) varied[k].add(want[k]);
      if (String(want.people) !== r.people || String(want.rooms) !== r.rooms || String(want.bots) !== r.bots) (diff += 1), diffs.length < 20 && diffs.push({ at: r.at, screen: r, log: want });
    }
    const secondsInRun = MINUTES * 60;
    record.compare = { reads: reads.length, seconds: bySec.size, compared, notInLog, diff, diffs, churn, distinct: Object.fromEntries(Object.entries(varied).map(([k, v]) => [k, v.size])) };
    row(`상태 화면의 접속자 수, 방 수, 봇 수가 서버 1초 기록과 다른 초 (${MINUTES}분)`, `${diff} / ${compared}초 (들어옴 ${churn.joins}, 나감 ${churn.leaves}, 봇 방 ${churn.botRooms}. 화면에 보인 값 가짓수 사람 ${varied.people.size}, 방 ${varied.rooms.size}, 봇 ${varied.bots.size})`, GOLD.diffSeconds, diff === GOLD.diffSeconds && compared >= secondsInRun * GOLD.readShare && varied.people.size > 3 && varied.bots.size > 1);
    if (MINUTES < GOLD.minutes) row("판 길이", `${MINUTES}분`, `${GOLD.minutes}분`, false);

    // ---------------------------------------------------- 6) 비밀 없이 연 상태 화면, IP 와 token
    const N = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    await N.goto(`${srv.base}/ops`);
    await wait(2500);
    const naked = await N.evaluate(() => ({ view: !document.getElementById("view").hidden, text: document.body.innerText, html: document.documentElement.outerHTML }));
    photos.push(await shot(N, "상태화면_비밀없이"));
    labels.push("비밀 없이 연 상태 화면");
    const st = (await opsGet(srv.base, "/ops/status", { "x-ops-key": srv.key })).json ?? {};
    const marks = [...(st.roomList ?? []).map((r) => r.name), st.release, "욕을 계속 해요", String(st.tick?.seconds ?? "zz")].filter((x) => x && x.length >= 4);
    const shown = marks.filter((m) => naked.text.includes(m) || naked.html.includes(m)).length + (naked.view ? 1 : 0);
    row("비밀 없이 연 상태 화면에 보인 상태 값", shown, GOLD.leak, shown === GOLD.leak && marks.length >= 3);
    for (const p of people) if (p.welcome?.token) secrets.add(p.welcome.token), p.device && secrets.add(p.device);
    const oText = await O.evaluate(() => document.documentElement.outerHTML + document.body.innerText);
    const sources = { "상태 화면": oText, "서버 1초 기록": readFileSync(srv.statsFile, "utf8"), "신고 기록": existsSync(srv.reportsFile) ? readFileSync(srv.reportsFile, "utf8") : "", "서버 출력": srv.output() };
    let total = 0;
    const found = {};
    for (const [k, v] of Object.entries(sources)) {
      const f = findSecrets(v, [...secrets].filter(Boolean));
      found[k] = f;
      total += f.v4 + f.v6 + f.given;
    }
    record.secretScan = { secrets: secrets.size, found };
    row(`상태 화면과 기록의 IP 꼴과 이 판의 token, 기기 표, 운영자 비밀 (${secrets.size}개 견줌)`, total, GOLD.secrets, total === GOLD.secrets);
  }
  for (const [, c] of casts) await c.stop();
  await wait(500);
  for (const [name, c] of casts) {
    const dir = join(out, "장", { A화면: "A", B화면: "B", 상태화면: "O" }[name]);
    if (c.shots.length > 1) makeVideo(dir, c.shots.map((s) => s.t), join(out, `${name}.webm`));
    // 영상을 만든 낱장은 지운다 (docs/하네스.md 30장 '판마다 쓰지 않는 영상과 사진은 바로 지운다'. 2026-11-22 5-13: 10분 판의 낱장이 7.7GB 라
    // 디스크 하한 10GB 아래로 내려 커밋 전 검사가 시작하지 못했다). 이 판의 출력 폴더 안만
    if (existsSync(join(out, `${name}.webm`)) && dir.startsWith(out)) rmSync(dir, { recursive: true, force: true });
  }
  await sheet(browser, photos, labels, join(out, "운영장면.png"), 3, 420);
  record.photos = photos.map((f) => relative(out, f));
} catch (e) {
  row("검사가 끝까지 돌았다", String(e.stack ?? e).split("\n").slice(0, 3).join(" / "), "끝까지", false);
} finally {
  for (const p of people) p.close();
  srv.stop();
}

record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 1));
console.log(table(["줄", "값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`결과: ${relative(ROOT, join(out, "결과.json"))}`);
exitWith(BEFORE ? 0 : rows.every((r) => r.ok) ? 0 : 1);
