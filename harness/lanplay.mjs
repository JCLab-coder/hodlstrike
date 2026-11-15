// 같은 와이파이 판을 기계로 먼저 (기획서 3-9, docs/하네스.md 49.13). lanserve.mjs 로 이 맥의 와이파이 주소에 게임 서버와 배포 빌드를
// 띄우고, 실제 크롬(화면 없는 크롬, 그래픽 카드로 그린다) 한 창이 그 주소로 들어가 가짜 플레이어 하나와 10분 동안 서로 쏘고 수류탄을
// 던진다. 둘은 적호로 defend_1, defend_2 (4m) 에 마주 선다 (같은 팀끼리도 맞는다). 크롬은 크롬 안으로 넣는 마우스와 키로, 가짜 플레이어는
// 클라이언트의 연결 모듈(shared/net/connection.js, ping 에 pong 으로 답한다)로 붙는다.
// 금은 재기 전에 정했다 (기획서 3-9 첫 줄):
//  - 판 길이 10분 이상 (크롬이 방에 들어간 때부터)
//  - 끊김 0번: 서버 기록의 lost 합(자리에 앉은 채 닫힌 연결과 서버가 모르는 사이 다시 붙은 것), 크롬이 웹소켓을 다시 연 수, 가짜
//    플레이어가 다시 붙은 수 모두 0
//  - 게임 안 왕복 평균 10ms 이하: 서버가 1초마다 보낸 ping 의 pong 까지 (서버 기록), 두 자리 모두. 자리마다 pong 500개 이상 (10분이면 600)
//  - 서로 쏨: 서버가 알린 맞힘에서 크롬이 가짜 플레이어를, 가짜 플레이어가 크롬을 총으로 10번 이상, 수류탄으로 1번 이상 (덮은 일)
// 못 재는 것: 크롬과 서버가 같은 맥이라 와이파이를 실제로 건너지 않는다 (집 안 주소로 붙어도 맥 안에서 돈다). 와이파이의 흔들림, 다른
// 노트북의 그리기, 맥의 방화벽이 바깥 연결을 받는지는 사람 줄(다른 노트북)에서 본다.
//
//   cd harness && npm run lanplay                       # 10분
//   cd harness && npm run lanplay -- --minutes 1 --root <작업 사본>   # 고치기 전 판을 짧게

import { writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { readStats, startLan, summarize } from "./lanserve.mjs";

const args = process.argv.slice(2);
const MINUTES = args.includes("--minutes") ? Number(args[args.indexOf("--minutes") + 1]) : 10;
const SRC = resolve(args.includes("--root") ? args[args.indexOf("--root") + 1] : ROOT);
const GOLD = { minutes: 10, lost: 0, rttMean: 10, pongs: 500, gunHits: 10, blastHits: 1 };
const out = makeOutDir("lanplay");
const rows = [];
let hide = (t) => String(t);
const row = (name, value, gold, ok) => rows.push({ name, value: hide(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const record = { minutes: MINUTES, root: SRC === resolve(ROOT) ? "지금" : "다른 작업 사본" };

const protocol = await import(pathToFileURL(join(SRC, "shared", "net", "protocol.js")).href);
const { createConnection } = await import(pathToFileURL(join(SRC, "shared", "net", "connection.js")).href);

const stats = join(out, "서버기록.jsonl");
const lan = await startLan({ port: 0, root: SRC, stats });
hide = (t) => String(t).split(lan.address).join("[집 안 주소]");
record.iface = lan.iface;
row("서버가 듣는 주소", `${lan.iface} 의 사설 IPv4 (${lan.address})`, "127.0.0.1 이 아닌 와이파이 주소", lan.address !== "127.0.0.1");

// 가짜 플레이어: 북쪽(크롬 쪽)을 보고 20초마다 쏘기 12초, 수류탄 하나, 장전
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, yaw: 0, pitch: -0.04 };
function bot(room) {
  const b = { id: null, retries: 0, welcomed: 0, hits: [], seq: 0, t: 0, conn: null };
  b.conn = createConnection({
    url: `ws://${lan.address}:${lan.port}/ws`,
    hello: () => ({ t: "hello", protocol: protocol.PROTOCOL, name: "봇", room }),
    onStatus: (s) => s === "retry" && (b.retries += 1),
    onMessage: (msg) => {
      if (msg.t === "welcome") {
        b.welcomed += 1;
        b.id = msg.id;
        if (msg.team !== "tiger") b.conn.send({ t: "team", team: "tiger" });
        b.spawn = msg.spawn;
      } else if (msg.t === "snap") for (const h of msg.hits ?? []) b.hits.push(h);
    },
  });
  b.tick = () => {
    if (!b.conn.open) return;
    const k = b.t++ % 1200; // 20초
    const input = { ...NEUTRAL };
    if (k < 720) input.fire = k % 60 < 18;
    if (k === 740) input.slot = 4;
    if (k === 790 && (b.t / 1200) % 3 >= 1) input.cycleGrenade = true;
    if (k >= 840 && k < 845) input.fire = true;
    if (k === 960) input.slot = 1;
    if (k === 1000) input.reload = true;
    b.conn.send({ t: "input", seq: b.seq++, input: protocol.wireInput(input) });
  };
  return b;
}

const browser = await launchLive();
const errors = [];
const sockets = { opened: 0, closed: 0 };
let B = null;
let pump = null;
try {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  // 게임 연결만 센다 (hello 를 보낸 연결). 첫 화면의 열린 방 목록 연결 (기획서 5-7 둘째 지시) 은 끊김이 아니다
  page.on("websocket", (ws) => {
    let game = false;
    ws.on("framesent", (f) => {
      if (!game && String(f.payload).includes('"t":"hello"')) (game = true), (sockets.opened += 1);
    });
    ws.on("close", () => game && (sockets.closed += 1));
  });
  await page.goto(lan.url, { timeout: 60_000 });
  record.gpu = await liveGpu(page);
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
  await page.click("#nick");
  await page.keyboard.type("가람", { delay: 40 });
  await page.click("#make-room");
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  await page.click("#team-tiger");
  await page.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
  const room = (await page.inputValue("#room-link")).match(/\/r\/([^/?#]+)/)[1];
  B = bot(room);
  let ticks = 0;
  const start = performance.now();
  pump = setInterval(() => {
    const due = Math.floor(((performance.now() - start) / 1000) * 60);
    while (ticks < due) (B.tick(), ticks++);
  }, 5);
  await page.waitForFunction(() => document.body.dataset.spawn === "defend_1", null, { timeout: 10_000 }).catch(() => {});
  const t0 = performance.now();
  record.spawn = await page.evaluate(() => document.body.dataset.spawn);
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await page.waitForFunction(() => !!document.pointerLockElement);
  record.botSpawn = B.spawn;
  log(`크롬이 방에 들어감 (${record.spawn}), 가짜 플레이어 ${B.spawn ?? "?"}, ${MINUTES}분`);
  // 크롬: 20초마다 끊어 쏘기 10초, 수류탄 하나 (셋 가운데 돌아가며), 장전
  let round = 0;
  while (performance.now() - t0 < MINUTES * 60_000) {
    for (let k = 0; k < 10; k++) {
      await page.mouse.down();
      await wait(250);
      await page.mouse.up();
      await wait(750);
    }
    await page.keyboard.press("4");
    await wait(700);
    for (let g = 0; g < round % 3; g++) await page.keyboard.press("g"), await wait(300);
    await page.mouse.down();
    await wait(80);
    await page.mouse.up();
    await wait(2500);
    await page.keyboard.press("1");
    await wait(600);
    // 장전: 눌렀다 바로 떼면 게임 틱이 못 볼 수 있어 120ms 누른다 (enginesync 와 같다. 처음 판은 press 로 해 탄이 0 에서 멈췄다)
    await page.keyboard.down("r");
    await wait(120);
    await page.keyboard.up("r");
    await wait(Math.max(0, 20_000 - 10_000 - 4180 - (round % 3) * 300));
    // 판마다 크롬 화면 한 장 (사람이 열어 서로 마주 보고 쏘는지 본다)
    await page.screenshot({ path: join(out, `크롬_${String(round).padStart(2, "0")}.jpg`), quality: 70, type: "jpeg" });
    round += 1;
    if (round % 3 === 0) log(`${((performance.now() - t0) / 60000).toFixed(1)}분`);
  }
  record.playedMin = (performance.now() - t0) / 60000;
  await wait(1500);
  // 사람이 탭을 닫듯 페이지를 닫는다 (pagehide 에서 나가기를 보낸다)
  await page.close({ runBeforeUnload: true });
  await wait(500);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  clearInterval(pump);
  B?.conn.close();
  await browser.close();
  await wait(1200);
  lan.stop();
}

const s = summarize(readStats(stats));
record.server = s;
// 방에는 둘뿐이다: 가짜 플레이어가 아닌 쪽이 크롬 (서버 기록에서 고르면 왕복을 재지 않는 판에서 비어 버린다)
const seatRows = Object.entries(s.seats).map(([id, x]) => `${Number(id) === B?.id ? "가짜 플레이어" : "크롬"} 평균 ${x.mean.toFixed(2)}ms 가장 큰 ${x.max.toFixed(1)}ms (pong ${x.pongs})`);
const hits = B?.hits ?? [];
const byBot = (h) => h[0] === B?.id && h[1] !== B?.id;
const onBot = (h) => h[1] === B?.id && h[0] !== B?.id;
const count = (f, isBlast) => hits.filter((h) => f(h) && (h[2] === "blast") === isBlast).length;
record.hits = { chromeOnBot: [count(onBot, false), count(onBot, true)], botOnChrome: [count(byBot, false), count(byBot, true)] };

row("판 길이 (크롬이 방에 들어간 때부터)", `${(record.playedMin ?? 0).toFixed(1)}분`, `${GOLD.minutes}분 이상`, (record.playedMin ?? 0) >= GOLD.minutes);
row("끊김: 서버 기록 (자리에 앉은 채 닫힘, 모르는 사이 다시 붙음)", Number.isFinite(s.lost) ? `${s.lost}번` : "못 잼 (서버 기록에 끊김 칸이 없다)", `${GOLD.lost}번`, s.lost === GOLD.lost);
row("끊김: 크롬이 웹소켓을 다시 연 수, 가짜 플레이어가 다시 붙은 수", `크롬 ${sockets.opened - 1}번 (연 것 ${sockets.opened}), 가짜 플레이어 ${B ? B.retries : "-"}번`, "0, 0", sockets.opened === 1 && B?.retries === 0);
const both = Object.keys(s.seats).length === 2 && Object.values(s.seats).every((x) => x.pongs >= GOLD.pongs);
row("게임 안 왕복 평균 (서버의 ping 에서 pong 까지, 두 자리 모두)", s.pongs ? `${s.mean.toFixed(2)}ms, 가장 큰 ${s.max.toFixed(1)}ms (${seatRows.join(", ")})` : "못 잼 (서버 기록에 왕복이 없다)", `${GOLD.rttMean}ms 이하, 자리마다 pong ${GOLD.pongs}개 이상`, both && s.mean <= GOLD.rttMean);
row("서로 쏨: 크롬 → 가짜 플레이어 (총, 수류탄)", `${record.hits.chromeOnBot[0]}번, ${record.hits.chromeOnBot[1]}번`, `${GOLD.gunHits}번 이상, ${GOLD.blastHits}번 이상`, record.hits.chromeOnBot[0] >= GOLD.gunHits && record.hits.chromeOnBot[1] >= GOLD.blastHits);
row("서로 쏨: 가짜 플레이어 → 크롬 (총, 수류탄)", `${record.hits.botOnChrome[0]}번, ${record.hits.botOnChrome[1]}번`, `${GOLD.gunHits}번 이상, ${GOLD.blastHits}번 이상`, record.hits.botOnChrome[0] >= GOLD.gunHits && record.hits.botOnChrome[1] >= GOLD.blastHits);
const ticksAll = readStats(stats).filter((l) => l.t === "tick" && l.n);
row("참고: 서버 틱 (이 맥, 판정은 3-11)", ticksAll.length ? `평균 ${(ticksAll.reduce((a, l) => a + l.sum, 0) / ticksAll.reduce((a, l) => a + l.n, 0)).toFixed(2)}ms, 가장 늦은 ${Math.max(...ticksAll.map((l) => l.max)).toFixed(1)}ms` : "없음", "참고", true);
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), hide(JSON.stringify({ ...record, rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/ (집 안 주소는 가렸다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
