// HTTPS 와 도메인 (기획서 3-12, docs/하네스.md 49.12). hodlstrike.com 이 서울 게임 서버를 https 로 내주는가.
// 금은 재기 전에 정했다:
//  1) 실제 크롬(화면 없는 크롬, 그래픽 카드로 그린다)으로 https://hodlstrike.com 을 연다. 주소창의 자물쇠는 크롬이 그 쪽의 보안 상태로
//     그린다. 화면 없는 크롬에는 주소창이 없으므로 개발자 도구 통로(CDP)의 Security 상태를 읽는다: 'secure' 여야 한다. 개발자 도구의
//     섞인 내용(mixed content) 문제와 보안 경고(Mixed Content, insecure, certificate, SSL 이 든 콘솔 줄) 0줄. 웹소켓 주소가 모두
//     wss://hodlstrike.com/ws.
//  2) 두 창이 https://hodlstrike.com 에서 같은 방(적호)에 들어가 서로 보인다. 둘은 defend_1 (36, 88) 과 defend_2 (36, 84) 에 4m 떨어져
//     선다 (A 는 처음부터 B 쪽(남쪽)을 보고, B 는 반 바퀴 돈다). 상대가 옆으로 비켜나기 전과 뒤의 내 화면을 화면 가운데 상자(가로 ±100px,
//     세로 -60 ~ +240px) 안에서 견주어, 바뀐 픽셀(세 색 가운데 가장 큰 차이가 48 넘게)이 몸 넓이의 1/4 이상이어야 보인 것으로 친다.
//     셈: 세로 시야각 75도, 화면 높이 720 이면 4m 앞 1m 는 360 / tan(37.5°) / 4 = 117px. 몸은 0.4m × 1.8m 남짓이라 47 × 211 = 9,900px,
//     그 1/4 은 2,500px (팔다리 사이와 비슷한 색은 바뀌지 않은 것으로 나올 수 있어 넉넉히 뺐다). 대조: 아무도 움직이지 않은 1초 사이의
//     같은 상자의 바뀐 픽셀은 그 금의 1/4(625px) 아래여야 한다 (셈이 흔들림을 사람으로 잘못 세지 않는지). 사진은 사람(Claude)이 연다.
//  3) http://hodlstrike.com, http://www.hodlstrike.com, https://www.hodlstrike.com 이 모두 301 로 https://hodlstrike.com 의 같은 길로
//     (길과 물음표 뒤도 그대로), 따라간 끝은 200.
//  4) 인증서: hodlstrike.com 과 www 가 함께 든 인증서가 지금 유효하고 남은 날이 30일 넘게. 서버에서 certbot renew --dry-run 성공,
//     갱신 타이머(certbot.timer)가 켜져 하루 두 번 돌고, 갱신을 시작하는 남은 날(renew_before_expiry)이 30일보다 커서 30일 아래로
//     내려가기 전에 스스로 갱신한다.
// 서버에 닿는 일은 server/deploy/remote.mjs 를 거친다 (주소는 찍지 않는다).
//
//   cd harness && npm run https

import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { pathToFileURL } from "node:url";

import { exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { sheet } from "./playlive.mjs";

const DOMAIN = "hodlstrike.com";
const SITE = `https://${DOMAIN}`;
// --site: 크롬 두 창만 다른 주소로 (서로 보임을 재는 셈이 맞는지 https 전의 판에서 보려고). 그 판의 보안 줄은 떨어진다
const OPEN = process.argv.includes("--site") ? process.argv[process.argv.indexOf("--site") + 1].replace(/\/$/, "") : SITE;
const GOLD = { seen: 2500, noise: 625, daysLeft: 30, renewBefore: 30 };
const BOX = { dx: 100, top: -60, bottom: 240, diff: 48 };
const SENS = 0.0022;
const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
const mask = (t) => remote.mask(String(t));
const out = makeOutDir("https");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: mask(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const record = {};

// ------------------------------------------------------------ 3) 넘기기
for (const [from, path] of [[`http://${DOMAIN}`, "/"], [`http://www.${DOMAIN}`, "/"], [`https://www.${DOMAIN}`, "/"], [`http://${DOMAIN}`, "/?room=abc"]]) {
  let value;
  let ok = false;
  try {
    const r = await fetch(from + path, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    const loc = r.headers.get("location");
    const end = loc ? await fetch(loc, { signal: AbortSignal.timeout(10_000) }).then((x) => x.status).catch(() => 0) : 0;
    value = `${r.status} → ${loc ?? "없음"} (끝 ${end})`;
    ok = r.status === 301 && loc === SITE + path && end === 200;
  } catch (e) {
    value = `붙지 못함 (${e.cause?.code ?? e.name})`;
  }
  row(`넘기기: ${from}${path}`, value, `301 → ${SITE}${path} (끝 200)`, ok);
}

// ------------------------------------------------------------ 4) 인증서 (바깥에서)
{
  const cert = await new Promise((res) => {
    const so = tlsConnect({ host: DOMAIN, port: 443, servername: DOMAIN, timeout: 10_000 }, () => {
      const c = so.getPeerCertificate();
      res({ authorized: so.authorized, error: so.authorizationError, validTo: c.valid_to, san: c.subjectaltname, issuer: c.issuer?.O });
      so.end();
    });
    so.on("error", (e) => res({ error: e.code ?? e.message }));
    so.on("timeout", () => (so.destroy(), res({ error: "시간 넘김" })));
  });
  const days = cert.validTo ? (Date.parse(cert.validTo) - Date.now()) / 86_400_000 : NaN;
  const names = (cert.san ?? "").split(", ").map((s) => s.replace("DNS:", ""));
  record.cert = { ...cert, days };
  row("인증서: 믿을 수 있고 hodlstrike.com 과 www 가 함께 든다", cert.authorized ? `믿음 (${cert.issuer}), 이름 ${names.join(", ")}` : `못 믿음 (${cert.error})`, "믿음, 둘 다", cert.authorized && names.includes(DOMAIN) && names.includes(`www.${DOMAIN}`));
  row("인증서: 남은 날", Number.isFinite(days) ? `${days.toFixed(1)}일` : "못 잼", `${GOLD.daysLeft}일 넘게`, days > GOLD.daysLeft);
}

// ------------------------------------------------------------ 4) 갱신 (서버)
{
  const r = await remote.ssh(`command -v certbot >/dev/null || { echo "certbot 없음"; exit 0; }
sudo certbot renew --dry-run >/tmp/hs-dryrun.txt 2>&1; echo "dry $?"
grep -c "Congratulations, all simulated renewals succeeded" /tmp/hs-dryrun.txt; rm -f /tmp/hs-dryrun.txt
echo "타이머 $(systemctl is-enabled certbot.timer 2>/dev/null) $(systemctl is-active certbot.timer 2>/dev/null)"
echo "때 $(systemctl show -p TimersCalendar --value certbot.timer 2>/dev/null)"
f=/etc/letsencrypt/renewal/${DOMAIN}.conf; sudo test -f $f && echo "앞당김 $(sudo grep -E '^renew_before_expiry' $f | cut -d= -f2 | tr -d ' ')"`, { quiet: true });
  const o = r.out;
  record.renew = o;
  const dry = /dry 0\n1/.test(o);
  row("갱신 미리 해 보기 (certbot renew --dry-run)", /certbot 없음/.test(o) ? "certbot 없음" : dry ? "성공" : "실패", "성공", dry);
  const timer = /타이머 enabled active/.test(o);
  const twice = (o.match(/때 (.*)/)?.[1] ?? "").includes("00,12");
  row("갱신 타이머 (certbot.timer)", `${o.match(/타이머 (.*)/)?.[1]?.trim() || "없음"}, ${twice ? "하루 두 번" : `때 ${o.match(/때 (.*)/)?.[1]?.trim() || "없음"}`}`, "enabled active, 하루 두 번", timer && twice);
  const before = o.match(/앞당김 (\d+)\s*days?/)?.[1];
  row("갱신을 시작하는 남은 날 (renew_before_expiry)", before ? `${before}일` : "적혀 있지 않음 (certbot 기본 30일: 30일 아래로 내려가는 때에 갱신)", `${GOLD.renewBefore}일보다 크게`, Number(before) > GOLD.renewBefore);
}

// ------------------------------------------------------------ 1), 2) 실제 크롬 두 창
const browser = await launchLive();
const errors = [];
const warnings = [];
const mixed = [];
const sockets = [];
const security = [];
async function open(url, name) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(pointerLockStandIn);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  cdp.on("Security.visibleSecurityStateChanged", (e) => security.push({ name, state: e.visibleSecurityState.securityState }));
  cdp.on("Audits.issueAdded", (e) => /MixedContent/.test(e.issue.code) && mixed.push(e.issue.code));
  await cdp.send("Security.enable");
  await cdp.send("Audits.enable");
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => /Mixed Content|insecure|certificate|SSL/i.test(m.text()) && warnings.push(m.text()));
  page.on("websocket", (ws) => sockets.push(ws.url()));
  await page.goto(url, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  return page;
}
const join_ = async (page, nick, how) => {
  await page.click("#nick");
  await page.keyboard.type(nick, { delay: 60 });
  await page.click(how);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
  await page.click("#team-tiger");
  await page.waitForFunction(() => document.body.dataset.team === "tiger", null, { timeout: 5000 });
};
// 반 바퀴: 잠금을 풀고 반대쪽 가장자리를 눌러 다시 잠근 뒤 쓸어 넘긴다 (synclive 와 같은 길)
async function turn(page, dyaw) {
  let px = Math.round(-dyaw / SENS);
  const y = VIEWPORT.height - 120;
  while (px !== 0) {
    const dir = Math.sign(px);
    const start = dir > 0 ? 20 : VIEWPORT.width - 20;
    if (await page.evaluate(() => !!document.pointerLockElement)) {
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.pointerLockElement);
    }
    await page.mouse.click(start, y);
    await page.waitForFunction(() => !!document.pointerLockElement);
    let x = start;
    let left = Math.min(Math.abs(px), VIEWPORT.width - 40);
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
const hold = async (page, key, ms) => {
  await page.keyboard.down(key);
  await wait(ms);
  await page.keyboard.up(key);
};
// 가운데 상자 안에서 두 사진의 바뀐 픽셀 (브라우저 캔버스로 셈한다)
async function changed(page, a, b, diffPath) {
  return page.evaluate(
    async ([a, b, box]) => {
      const load = (s) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = "data:image/png;base64," + s; });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const w = ia.width, h = ia.height;
      const px = (img) => { const c = new OffscreenCanvas(w, h); const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, w, h).data; };
      const da = px(ia), db = px(ib);
      const c = new OffscreenCanvas(w, h); const g = c.getContext("2d"); g.drawImage(ib, 0, 0); g.fillStyle = "rgba(0,0,0,0.55)"; g.fillRect(0, 0, w, h);
      const mark = g.getImageData(0, 0, w, h);
      let n = 0;
      const cx = w / 2, cy = h / 2;
      for (let y = Math.max(0, cy + box.top); y < Math.min(h, cy + box.bottom); y++)
        for (let x = cx - box.dx; x < cx + box.dx; x++) {
          const k = (y * w + x) * 4;
          const d = Math.max(Math.abs(da[k] - db[k]), Math.abs(da[k + 1] - db[k + 1]), Math.abs(da[k + 2] - db[k + 2]));
          if (d > box.diff) { n++; mark.data[k] = 255; mark.data[k + 1] = 40; mark.data[k + 2] = 40; }
        }
      g.putImageData(mark, 0, 0);
      g.strokeStyle = "#ffd400"; g.lineWidth = 2; g.strokeRect(cx - box.dx, cy + box.top, box.dx * 2, box.bottom - box.top);
      const blob = await c.convertToBlob({ type: "image/png" });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return { n, png: btoa(bin) };
    },
    [a.toString("base64"), b.toString("base64"), BOX],
  ).then((r) => (writeFileSync(diffPath, Buffer.from(r.png, "base64")), r.n));
}

const dir = join(out, "사진");
mkdirSync(dir, { recursive: true });
try {
  // 봇 없는 방에서 (2026-11-15 5-7 둘째 지시에서 고침, 금은 그대로): 5-7 첫 커밋부터 배포 빌드의 '자유 방 만들기' 는 봇과 함께라
  // 봇이 적호 시작 자리 앞쪽을 먼저 차지해 둘이 defend_4, defend_5 에 섰다 (편 마무리 `https-2026-11-15T06-43-34`). 하네스의 옛 길
  // (`?mode=bomb` 의 #make-room) 은 봇 없는 폭탄전 방이고, 첫 라운드의 수비(적호)는 같은 defend_1, defend_2 에 선다. 준비 동안은
  // 움직일 수 없으므로 싸움이 열린 뒤 비켜난다
  const A = await open(`${OPEN}/?mode=bomb`, "A");
  record.gpu = await liveGpu(A);
  await join_(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  record.linkIsSite = link.startsWith(`${SITE}/`);
  record.open = OPEN;
  const B = await open(link, "B");
  await join_(B, "벼리", "#join-room");
  const spawns = [await A.evaluate(() => document.body.dataset.spawn), await B.evaluate(() => document.body.dataset.spawn)];
  if (spawns[0] !== "defend_1" || spawns[1] !== "defend_2") throw new Error(`시작 자리가 defend_1, defend_2 가 아니다 (${spawns})`);
  for (const p of [A, B]) await p.waitForFunction(() => !document.querySelector("#roundbar")?.hidden && !/준비/.test(document.querySelector("#rb-phase")?.textContent ?? ""), null, { timeout: 30_000 });
  await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await B.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 120);
  await turn(B, Math.PI);
  await wait(1500);
  const shot = async (page, name) => {
    const b = await page.screenshot({ type: "png" });
    writeFileSync(join(dir, `${name}.png`), b);
    return b;
  };
  // 둘이 마주 본다
  const a1 = await shot(A, "A_B가보임");
  const b1 = await shot(B, "B_A가보임");
  await wait(1000);
  const a1b = await shot(A, "A_1초뒤");
  const b1b = await shot(B, "B_1초뒤");
  const noiseA = await changed(A, a1, a1b, join(dir, "대조_A.png"));
  const noiseB = await changed(B, b1, b1b, join(dir, "대조_B.png"));
  // B 가 옆으로 비켜난다 → A 의 화면에서 B 가 사라진다
  await hold(B, "d", 1500);
  await wait(800);
  const a2 = await shot(A, "A_B가비킴");
  const seenByA = await changed(A, a1, a2, join(dir, "차이_A.png"));
  // B 가 돌아오고, A 가 비켜난다 → B 의 화면에서 A 가 사라진다
  await hold(B, "a", 1500);
  await wait(800);
  const b2 = await shot(B, "B_돌아옴");
  await hold(A, "d", 1500);
  await wait(800);
  const b3 = await shot(B, "B_A가비킴");
  const seenByB = await changed(B, b2, b3, join(dir, "차이_B.png"));
  record.seen = { seenByA, seenByB, noiseA, noiseB };
  await sheet(browser, [join(dir, "A_B가보임.png"), join(dir, "B_A가보임.png"), join(dir, "차이_A.png"), join(dir, "차이_B.png")], ["A 화면: 4m 앞의 B", "B 화면: 4m 앞의 A", `A: B 가 비킨 뒤 바뀐 곳 ${seenByA}px`, `B: A 가 비킨 뒤 바뀐 곳 ${seenByB}px`], join(out, "두창_서로보임.png"), 2, 640);
  const secureA = security.filter((s) => s.name === "A").at(-1)?.state;
  const secureB = security.filter((s) => s.name === "B").at(-1)?.state;
  row("크롬의 보안 상태 (주소창 자물쇠가 따르는 것)", `A ${secureA ?? "없음"}, B ${secureB ?? "없음"}`, "둘 다 secure", secureA === "secure" && secureB === "secure");
  row("섞인 내용 문제와 보안 경고", `문제 ${mixed.length}, 경고 ${warnings.length}${warnings.length ? ` (${warnings[0].slice(0, 80)})` : ""}`, "0, 0", mixed.length === 0 && warnings.length === 0);
  const ws = [...new Set(sockets)];
  row("웹소켓 주소", ws.join(", ") || "없음", `모두 wss://${DOMAIN}/ws`, ws.length > 0 && ws.every((u) => u === `wss://${DOMAIN}/ws`));
  row("방 주소 칸이 https://hodlstrike.com 으로", record.linkIsSite ? "예" : "아니오", "예", record.linkIsSite);
  row("대조: 아무도 움직이지 않은 1초 사이 가운데 상자의 바뀐 픽셀", `A ${noiseA}px, B ${noiseB}px`, `${GOLD.noise}px 아래`, noiseA < GOLD.noise && noiseB < GOLD.noise);
  row("두 창이 서로 보인다: 상대가 비킨 뒤 가운데 상자의 바뀐 픽셀", `A 화면 ${seenByA}px, B 화면 ${seenByB}px`, `둘 다 ${GOLD.seen}px 이상`, seenByA >= GOLD.seen && seenByB >= GOLD.seen);
} catch (e) {
  row("실제 크롬으로 https://hodlstrike.com 두 창", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), mask(JSON.stringify({ ...record, rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
