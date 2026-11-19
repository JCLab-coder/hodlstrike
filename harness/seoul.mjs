// 서울 게임 서버 (기획서 3-11, docs/하네스.md 49.10, docs/배포.md). 이 맥에서 서울 Lightsail 의 게임 서버에 실제로 붙어 잰다.
// 주소와 키는 server/deploy/remote.mjs 가 저장소 밖에서 읽고, 화면과 기록에 찍히는 것은 모두 가린다 (CLAUDE.md 9번).
//  --deploy: 배포 스크립트(server/deploy/deploy.mjs)를 한 번 돌려 걸린 시간 (5분 안), 스크립트가 끝에 welcome 을 받았는지, 하네스도 따로
//            붙어 welcome 을 받는지.
//  --restart: 서비스의 서버 프로세스를 SIGKILL 로 세 번 죽이고, 매번 다시 welcome 을 받기까지 (60초 안).
//  --soak N: 가짜 플레이어 8명이 N 분 (금은 30분) 붙어 논다. 그 사이 3-3 의 장난 셋(깨진 JSON, 16KB 넘는 메시지, 초당 1,000개)을 1분씩.
//            서버가 남긴 1초 기록(--stats)에서 틱 간격 (평균 16.4 ~ 17.0ms, 가장 늦은 33ms 이하, 장난 구간도), 서버 CPU (그 1초 동안
//            쓴 CPU 시간, 한 코어 기준 평균 50% 이하). 메모리는 1분마다 서버 프로세스의 RSS (가장 큰 것 300MB 이하). 서버가 멈추지 않음
//            (서비스가 한 번도 다시 켜지지 않았고 1초 기록이 빠짐없다). 금을 넘은 1초는 진단(늦게 깸, 계산 시간과 일 수, GC, CPU, 부하)을
//            함께 남긴다. 멈춘 시간을 빼지 않는다.
//  아무것도 주지 않으면 --deploy --restart --soak 30.
//
//   cd harness && npm run seoul -- --soak 30

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, launchLive, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { useUnlisted } from "./unlisted.mjs";

const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
await useUnlisted(remote); // 하네스가 연 방은 열린 방 목록에서 뺀다 (harness/unlisted.mjs)
const { PROTOCOL } = await import(pathToFileURL(join(ROOT, "shared", "net", "protocol.js")).href);
const args = process.argv.slice(2);
const has = (k) => args.includes(k);
const ALL = !has("--deploy") && !has("--restart") && !has("--soak");
const SOAK_MIN = has("--soak") ? Number(args[args.indexOf("--soak") + 1]) : ALL ? 30 : 0;
const GOLD = { deployS: 300, restartS: 60, restarts: 3, tickMean: [16.4, 17.0], tickMax: 33, cpuPct: 50, rssMB: 300, soakMin: 30, abuseS: 60 };
const STATS = "/var/lib/hodlstrike/stats.jsonl";
const SERVICE = "hodlstrike@$(cat /var/lib/hodlstrike/port)"; // 지금 판의 포트 (server/deploy/switch.sh, 2026-11-19)

const out = makeOutDir("seoul");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: remote.mask(String(value)), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a.map((x) => remote.mask(String(x))));

// 서버에 붙어 welcome 하나 (ms 안에). 돌려주는 것: 받았으면 걸린 ms, 아니면 null
function welcomeOnce(ms = 5000) {
  return new Promise((res) => {
    const t0 = performance.now();
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try {
        ws.close();
      } catch {}
      res(v);
    };
    let ws;
    try {
      ws = new WebSocket(remote.gameUrl());
    } catch {
      return res(null);
    }
    const t = setTimeout(() => finish(null), ms);
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: "확인", create: true }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "welcome") clearTimeout(t), finish(performance.now() - t0);
    };
    ws.onerror = () => {};
    ws.onclose = () => finish(null);
  });
}
const serverNow = async () => Number((await remote.ssh("date +%s%3N", { quiet: true })).out.trim());

const record = { gold: GOLD };
try {
  // ---------------------------------------------------- 배포
  if (ALL || has("--deploy")) {
    log("배포 스크립트");
    const t0 = performance.now();
    const code = await new Promise((res) => {
      const p = spawn(process.execPath, [join(ROOT, "server", "deploy", "deploy.mjs")], { stdio: ["ignore", "pipe", "pipe"] });
      p.stdout.on("data", (d) => process.stdout.write(remote.mask(d)));
      p.stderr.on("data", (d) => process.stderr.write(remote.mask(d)));
      p.on("close", res);
    });
    const s = (performance.now() - t0) / 1000;
    const w = await welcomeOnce();
    record.deploy = { code, seconds: s, welcomeMs: w };
    row("배포 스크립트 한 번 (빌드, 올리기, 다시 켜기, 확인)", `${s.toFixed(0)}초, 종료 코드 ${code}`, `${GOLD.deployS}초 안, 종료 코드 0 (스크립트가 끝에 welcome 을 받는다)`, code === 0 && s <= GOLD.deployS);
    row("배포 뒤 하네스가 따로 붙어 welcome", w == null ? "못 받음" : `${w.toFixed(0)}ms`, "받는다", w != null);
    // 실제 크롬으로 서울의 배포 빌드를 열어 재료를 다 받고 방에 들어간다 (첫 페이지와 welcome 만으로는 빌드 재료가 빠져도 모른다)
    const browser = await launchLive();
    let entered = "못 들어감";
    const bad = [];
    try {
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      await ctx.addInitScript(pointerLockStandIn);
      const page = await ctx.newPage();
      page.on("response", (r) => r.status() >= 400 && bad.push(`${r.status()} ${new URL(r.url()).pathname}`));
      page.on("pageerror", (e) => bad.push(e.message));
      await page.goto(remote.pageUrl(), { timeout: 60_000 });
      await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 60_000 });
      await page.click("#nick");
      await page.keyboard.type("배포", { delay: 30 });
      await page.click("#make-room");
      await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
      entered = "들어감";
    } catch (e) {
      bad.push(e.message.split("\n")[0]);
    } finally {
      await browser.close();
    }
    row("배포 뒤 실제 크롬으로 서울의 배포 빌드를 열어 방에 들어가기", `${entered}, 실패한 받기와 페이지 오류 ${bad.length}${bad.length ? ` (${bad.slice(0, 2).join(" | ")})` : ""}`, "들어감, 0", entered === "들어감" && bad.length === 0);
    const echo = (await remote.ssh("ss -ltn | grep -c ':8090 '", { quiet: true })).out.trim();
    const echoPage = await fetch(remote.pageUrl(8090)).then((x) => x.status).catch(() => 0);
    row("지연 시험 echo (8090) 가 돈다 (서버에서 듣기, 바깥에서 시험 페이지)", `${Number(echo) > 0 ? "듣는다" : "없다"}, 페이지 ${echoPage}`, "듣는다, 페이지 200", Number(echo) > 0 && echoPage === 200);
  }

  // ---------------------------------------------------- 되살아남
  if (ALL || has("--restart")) {
    log("서버 프로세스를 세 번 죽이기");
    const times = [];
    for (let k = 0; k < GOLD.restarts; k++) {
      if ((await welcomeOnce()) == null) {
        times.push({ k, ok: false, why: "죽이기 전에 붙지 못했다" });
        continue;
      }
      const pid0 = (await remote.ssh(`systemctl show -p MainPID --value ${SERVICE}`, { quiet: true })).out.trim();
      const t0 = performance.now();
      await remote.ssh(`sudo systemctl kill -s SIGKILL ${SERVICE}`, { quiet: true });
      let back = null;
      while (performance.now() - t0 < 90_000) {
        await wait(500);
        if ((await welcomeOnce(2000)) != null) {
          back = (performance.now() - t0) / 1000;
          break;
        }
      }
      const pid1 = (await remote.ssh(`systemctl show -p MainPID --value ${SERVICE}`, { quiet: true })).out.trim();
      times.push({ k, ok: back != null && back <= GOLD.restartS && pid1 !== pid0, seconds: back, newPid: pid1 !== pid0 });
      await wait(3000);
    }
    record.restarts = times;
    row(`서버 프로세스를 SIGKILL 로 ${GOLD.restarts}번 죽였을 때 다시 welcome 까지`, times.map((t) => (t.seconds == null ? `못 받음${t.why ? ` (${t.why})` : ""}` : `${t.seconds.toFixed(1)}초`)).join(", "), `${GOLD.restartS}초 안, 새 프로세스로 (세 번 모두)`, times.length === GOLD.restarts && times.every((t) => t.ok));
  }

  // ---------------------------------------------------- 30분 판
  if (SOAK_MIN) {
    log(`가짜 플레이어 8명 ${SOAK_MIN}분`);
    const restarts0 = (await remote.ssh(`systemctl show -p NRestarts --value ${SERVICE}`, { quiet: true })).out.trim();
    const pid0 = (await remote.ssh(`systemctl show -p MainPID --value ${SERVICE}`, { quiet: true })).out.trim();
    const from = await serverNow();
    // 가짜 플레이어: 한 방에 8명, 정한 시간마다 누르는 키를 바꾸고 시점을 돌린다 (netbots 와 같은 손)
    const bots = [];
    let room = null;
    let seed = 0x3b11;
    const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    const mkBot = (i) => {
      const b = { i, ws: null, seq: 0, snaps: 0, closed: false, held: {}, yaw: rand() * 6.28, change: 0, welcome: null };
      b.ws = new WebSocket(remote.gameUrl());
      b.ws.onopen = () => b.ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: `서울${i}`, ...(room ? { room } : { create: true }) }));
      b.ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === "welcome") (b.welcome = m), (room ??= m.room);
        if (m.t === "snap") b.snaps += 1;
      };
      b.ws.onerror = () => {};
      b.ws.onclose = () => (b.closed = true);
      return b;
    };
    bots.push(mkBot(0));
    for (let k = 0; k < 100 && !room; k++) await wait(50);
    for (let i = 1; i < 8; i++) bots.push(mkBot(i));
    let ticks = 0;
    const start = performance.now();
    const pump = setInterval(() => {
      const due = Math.floor(((performance.now() - start) / 1000) * 60);
      while (ticks < due) {
        ticks += 1;
        for (const b of bots) {
          if (!b.welcome || b.ws.readyState !== WebSocket.OPEN) continue;
          if (ticks >= b.change) {
            for (const k of ["forward", "back", "left", "right", "walk", "jump", "crouch"]) b.held[k] = rand() < (k === "forward" ? 0.6 : 0.15);
            b.held.fire = rand() < 0.3;
            b.change = ticks + 30 + Math.floor(rand() * 90);
          }
          b.yaw += (rand() - 0.5) * 0.06;
          b.ws.send(JSON.stringify({ t: "input", seq: b.seq++, input: { ...b.held, aim: false, reload: false, slot: null, wheel: 0, cycleGrenade: false, yaw: b.yaw, pitch: 0 } }));
        }
      }
    }, 4);
    // 장난 (1분씩, 3-3 과 같은 셋). 끊기면 바로 다시 붙어 계속 때린다
    const abuse = (kind, seconds) => {
      const a = { kind, opened: 0, closedByServer: 0 };
      const end = performance.now() + seconds * 1000;
      const big = "x".repeat(17 * 1024);
      const open = () => {
        if (performance.now() >= end) return;
        const ws = new WebSocket(remote.gameUrl());
        let timer = null;
        a.opened += 1;
        ws.onopen = () => {
          ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: `장난${kind}`, room }));
          let seq = 0;
          const send = (text) => ws.readyState === WebSocket.OPEN && ws.send(text);
          if (kind === "broken") timer = setInterval(() => send('{"t":"input","seq":' + seq++ + ',"input":{'), 50);
          if (kind === "big") timer = setInterval(() => send(JSON.stringify({ t: "input", seq: seq++, input: { yaw: 0, pitch: 0, pad: big } })), 200);
          if (kind === "fast") timer = setInterval(() => { for (let k = 0; k < 10; k++) send(JSON.stringify({ t: "input", seq: seq++, input: { forward: true, yaw: 0, pitch: 0 } })); }, 10);
        };
        ws.onerror = () => {};
        ws.onclose = () => {
          clearInterval(timer);
          a.closedByServer += 1;
          setTimeout(open, 100);
        };
        setTimeout(() => ws.readyState <= WebSocket.OPEN && ws.close(), Math.max(0, end - performance.now()) + 50);
      };
      open();
      return a;
    };
    // 장난을 넣는 때: 전체의 1/4, 2/4, 3/4 언저리
    const windows = [];
    const rss = [];
    const totalMs = SOAK_MIN * 60_000;
    const kinds = ["broken", "big", "fast"];
    let nextRss = 0;
    while (performance.now() - start < totalMs) {
      const el = performance.now() - start;
      const k = windows.length;
      if (k < 3 && el >= ((k + 1) / 4) * totalMs - (GOLD.abuseS * 1000) / 2) {
        const sAt = await serverNow();
        const a = abuse(kinds[k], Math.min(GOLD.abuseS, (totalMs / 1000) / 6));
        windows.push({ kind: kinds[k], from: sAt, a });
        log(`장난 ${kinds[k]} 시작`);
        await wait(Math.min(GOLD.abuseS, (totalMs / 1000) / 6) * 1000 + 500);
        windows.at(-1).to = await serverNow();
        continue;
      }
      if (el >= nextRss) {
        const v = (await remote.ssh(`p=$(systemctl show -p MainPID --value ${SERVICE}); grep VmRSS /proc/$p/status | tr -s ' ' | cut -d' ' -f2`, { quiet: true })).out.trim();
        rss.push({ at: el / 1000, kb: Number(v) });
        nextRss += 60_000;
      }
      await wait(1000);
    }
    clearInterval(pump);
    const to = await serverNow();
    const alive = bots.filter((b) => !b.closed && b.welcome).length;
    for (const b of bots) b.ws.close();
    await wait(2000);
    const restarts1 = (await remote.ssh(`systemctl show -p NRestarts --value ${SERVICE}`, { quiet: true })).out.trim();
    const pid1 = (await remote.ssh(`systemctl show -p MainPID --value ${SERVICE}`, { quiet: true })).out.trim();
    // 서버의 1초 기록 (주소가 들지 않는다. 그래도 가려서 쓴다)
    const raw = (await remote.ssh(`cat ${STATS}.1 ${STATS} 2>/dev/null`, { quiet: true })).out;
    const lines = raw.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.t === "tick" && l.at >= from && l.at <= to);
    const sumOf = (ls) => ({ mean: ls.reduce((s, l) => s + l.sum, 0) / Math.max(1, ls.reduce((s, l) => s + l.n, 0)), max: ls.reduce((m, l) => Math.max(m, l.max), 0), over: ls.filter((l) => l.max > GOLD.tickMax) });
    const all = sumOf(lines);
    const gaps = lines.slice(1).filter((l, i) => l.at - lines[i].at > 1500).length;
    const cpu = lines.reduce((s, l) => s + l.cpuMs, 0) / Math.max(1, lines.length) / 10; // 1초에 쓴 ms → 한 코어의 %
    const rssMax = Math.max(0, ...rss.map((r) => r.kb)) / 1024;
    const diag = (ls) => ls.over.slice(0, 5).map((l) => `${new Date(l.at).toISOString().slice(11, 19)} 가장 긴 ${l.max.toFixed(1)}ms (늦게 깸 ${l.late?.toFixed(1)}ms, 계산 ${l.work?.toFixed(1)}ms 일 ${l.workEvents}, GC ${l.gc?.max?.toFixed(1)}ms, CPU ${l.cpuMs?.toFixed(0)}ms, 부하 ${l.load1?.toFixed(2)})`).join("; ");
    record.soak = { minutes: SOAK_MIN, lines: lines.length, gaps, all: { mean: all.mean, max: all.max, over: all.over.length }, cpu, rss, restarts: [restarts0, restarts1], pid: pid0 === pid1, alive, diag: diag(all), windows: [] };
    row(`서울 ${SOAK_MIN}분: 서버가 멈추지 않는다 (가짜 플레이어 8명)`, `다시 켜짐 ${Number(restarts1) - Number(restarts0)}번, 같은 프로세스 ${pid0 === pid1 ? "예" : "아니오"}, 1초 기록 ${lines.length}줄 (빠진 곳 ${gaps}), 끝까지 붙어 있던 가짜 플레이어 ${alive}명`, "다시 켜짐 0, 빠진 곳 0, 8명", restarts0 === restarts1 && pid0 === pid1 && gaps === 0 && alive === 8 && lines.length >= SOAK_MIN * 60 - 5);
    row(`서울 ${SOAK_MIN}분: 서버 틱 간격`, `평균 ${all.mean.toFixed(2)}ms, 가장 늦은 ${all.max.toFixed(1)}ms, 금을 넘은 1초 ${all.over.length}번${all.over.length ? ` (${diag(all)})` : ""}`, `평균 ${GOLD.tickMean.join(" ~ ")}ms, 가장 늦은 ${GOLD.tickMax}ms 이하`, lines.length > 0 && all.mean >= GOLD.tickMean[0] && all.mean <= GOLD.tickMean[1] && all.max <= GOLD.tickMax);
    for (const w of windows) {
      const s = sumOf(lines.filter((l) => l.at >= w.from && l.at <= w.to));
      record.soak.windows.push({ kind: w.kind, mean: s.mean, max: s.max, over: s.over.length, opened: w.a.opened, closedByServer: w.a.closedByServer, diag: diag(s) });
      row(`서울: 장난 ${w.kind} 1분 동안 서버 틱`, `평균 ${s.mean.toFixed(2)}ms, 가장 늦은 ${s.max.toFixed(1)}ms (장난 연결 ${w.a.opened}번 열어 서버가 ${w.a.closedByServer}번 끊음)${s.over.length ? `, ${diag(s)}` : ""}`, `평균 ${GOLD.tickMean.join(" ~ ")}ms, 가장 늦은 ${GOLD.tickMax}ms 이하`, s.mean >= GOLD.tickMean[0] && s.mean <= GOLD.tickMean[1] && s.max <= GOLD.tickMax);
    }
    row(`서울 ${SOAK_MIN}분: 서버 CPU (한 코어 기준, 1초마다 쓴 CPU 시간의 평균)`, `${cpu.toFixed(1)}%`, `${GOLD.cpuPct}% 이하`, lines.length > 0 && cpu <= GOLD.cpuPct);
    row(`서울 ${SOAK_MIN}분: 서버 메모리 (1분마다 RSS, 가장 큰 것)`, `${rssMax.toFixed(0)}MB (${rss.length}번 잼)`, `${GOLD.rssMB}MB 이하`, rss.length > 0 && rss.every((r) => r.kb > 0) && rssMax <= GOLD.rssMB);
    row(`서울 판의 길이`, `${SOAK_MIN}분`, `${GOLD.soakMin}분`, SOAK_MIN >= GOLD.soakMin);
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
}
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify({ ...record, rows }, null, 1)));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
