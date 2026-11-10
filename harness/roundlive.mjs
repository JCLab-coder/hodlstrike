// 화면 정보가 서버 판과 같은가 (기획서 4-7, docs/하네스.md 51.7). 배포 빌드 두 창, 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계로
// 승리 조건 다섯을 사람처럼 돈다 (4-2 에서 4-7 로 미룬 '대본 다섯을 실제 크롬으로 도는 판').
// 게임 서버가 배포 빌드를 --static 으로 내주고 시험 자리 길(testseat.mjs)을 켠다. A(청랑, 공격, 폭탄 주인)는 장터의 설치 자리 P 에서
// 북쪽을, B(적호)는 P 의 북쪽 4m 에서 남쪽을 보고 선다. 라운드 여섯 (재는 법은 기획서 4-7 의 '정한 것'):
//   1 수비 전멸 (A 가 권총으로 B 의 다리를), 2 설치 전 공격 전멸 (B 가 A 를), 3 해체 (A 설치, B 가 걸어와 해체), 4 폭발 (A 설치),
//   5 시간 종료 (아무도), 6 피해 표시를 끄고 수비 전멸.
// 금은 기획서 4-7 의 '됐다' 앞 세 줄: 화면 글자(라운드 줄, 폭탄 상태, 라운드 끝 글자) = 그때 받은 round 소식 (다른 초 0, 시간 ± 1초,
// 받은 지 100ms 안), 킬 알림 = 서버가 판정한 쓰러짐 (100ms 안, 빠진 것 0, 없는 것 0), 피해 표시 = 서버 판정의 부위와 피해 (10번 가운데 10번, 끈 뒤 0).
//
//   cd harness && npm run roundlive -- --label 고친뒤
//   cd harness && npm run roundlive -- --root <다른 작업 사본> --label 고치기전

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, registerFrames, ROOT, table, VIEWPORT } from "./lib.mjs";
import { atSpawn, plantSpot } from "./bomblib.mjs";
import { build, makeVideo, sheet } from "./playlive.mjs";
import { clock, joinRoom, openPage, PART_NAME, PHASE_WORD, REASON_TEXT, ruleTable, screencast, startServer, TEAM_NAME } from "./hudlib.mjs";
import { buildColliders } from "../shared/sim/collision.js";
import { clearLine } from "../shared/sim/grenade.js";
import { weaponDef } from "../shared/weapons.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const GOLD = { diffSamples: 0, timeTol: 1, graceMs: 100, feedMs: 100, feedMissing: 0, feedExtra: 0, dmgMin: 10, dmgOff: 0 };
const SENS = 0.0022; // 마우스 1px 에 도는 각 (라디안, 기본 감도)
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const BOXES = buildColliders(PLAN);
const DOC = ruleTable();
const LEG_PX = Math.round(Math.atan(1.2 / 4) / SENS); // 4m 앞 다리(0.5m)를 눈(1.7m)에서 겨누는 만큼 마우스를 내린다

const out = join(makeOutDir("roundlive"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const P = plantSpot(PLAN, BOXES);
const BS = [P[0], P[1] + 4];
if (!clearLine(BOXES, [P[0], P[1], 1.7], [BS[0], BS[1], 1.5])) throw new Error("설치 자리와 B 자리 사이가 막혔다");
// 대본: 라운드마다 이겨야 할 팀과 까닭
const SCRIPT = [
  { name: "수비 전멸", winner: "wolf", reason: "defendersDown" },
  { name: "설치 전 공격 전멸", winner: "tiger", reason: "attackersDown" },
  { name: "해체", winner: "tiger", reason: "defused" },
  { name: "폭발", winner: "wolf", reason: "exploded" },
  { name: "시간 종료", winner: "tiger", reason: "timeUp" },
  { name: "피해 표시 끔, 수비 전멸", winner: "wolf", reason: "defendersDown" },
];

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-roundlive-"));
const statsFile = join(out, "서버기록.jsonl");
writeFileSync(statsFile, "");
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const { server, base: BASE } = await startServer(SRC, dist, statsFile);

const browser = await launchLive();
const errors = [];
const record = { gold: GOLD, label: LABEL, root: SRC, spot: P, B: BS, rounds: [] };
const shotsDir = join(out, "그림");
mkdirSync(shotsDir, { recursive: true });
const pics = [];
const snapPic = async (pg, name, label) => {
  const file = join(shotsDir, `${name}.png`);
  await pg.screenshot({ path: file });
  pics.push({ file, label });
};
try {
  const A = await open(`${BASE}/?mode=bomb&spawn=${atSpawn(P[0], P[1], 0)}`);
  record.gpu = await liveGpu(A);
  await joinRoom(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  const B = await open(`${link}?spawn=${atSpawn(BS[0], BS[1], 180)}`);
  await joinRoom(B, "벼리", "#join-room");
  record.teams = [await A.evaluate(() => document.body.dataset.team), await B.evaluate(() => document.body.dataset.team)];
  const mouse = new Map();
  for (const pg of [B, A]) {
    await pg.bringToFront();
    await pg.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await pg.waitForFunction(() => !!document.pointerLockElement);
    mouse.set(pg, { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 });
  }
  const dir = join(out, "장");
  registerFrames(join(dir, "A"), join(out, "A화면.webm"));
  registerFrames(join(dir, "B"), join(out, "B화면.webm"));
  const castA = await screencast(A, join(dir, "A"), 2);
  const castB = await screencast(B, join(dir, "B"), 2);
  for (const pg of [A, B]) await pg.evaluate(() => window.__hudSample(true));

  const lastRound = (pg) => pg.evaluate(() => window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m ?? null);
  const waitPhase = (pg, k, phase, sec) =>
    pg.waitForFunction(([k, phase]) => { const r = window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m; return r?.round === k && r.phase === phase; }, [k, phase], { timeout: sec * 1000 }).then(() => true, () => false);
  const waitResult = (pg, k, sec) =>
    pg.waitForFunction((k) => { const r = window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m; return r?.round === k && !!r.result; }, k, { timeout: sec * 1000 }).then(() => true, () => false);
  const moveMouse = async (pg, dy) => {
    const m = mouse.get(pg);
    for (let i = 1; i <= 8; i++) {
      await pg.mouse.move(m.x, m.y + (dy * i) / 8);
      await wait(16);
    }
    m.y += dy;
  };
  // 권총을 꺼내 다리를 겨누고 한 발씩 (라운드가 갈릴 때까지)
  const shootLegs = async (pg, k) => {
    await pg.bringToFront();
    await pg.keyboard.press("Digit2");
    await wait(700);
    await moveMouse(pg, LEG_PX);
    for (let i = 0; i < 40; i++) {
      const r = await lastRound(pg);
      if (r?.round !== k || r.result) break;
      await pg.mouse.down();
      await wait(40);
      await pg.mouse.up();
      await wait(320);
    }
  };
  // 설치: E 를 누르고 있다가 설치되면 떼고 뒤로 걸어 비켜선다
  const plant = async () => {
    await A.bringToFront();
    await A.keyboard.down("KeyE");
    const ok = await A.waitForFunction(() => window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m?.planted != null, null, { timeout: (DOC.plantSeconds + 3) * 1000 }).then(() => true, () => false);
    await A.keyboard.up("KeyE");
    await A.keyboard.down("ShiftLeft");
    await A.keyboard.down("KeyS");
    await wait(1500);
    await A.keyboard.up("KeyS");
    await A.keyboard.up("ShiftLeft");
    return ok;
  };
  const marks = {};
  for (let k = 1; k <= SCRIPT.length; k++) {
    const sc = SCRIPT[k - 1];
    const rec = { k, name: sc.name };
    record.rounds.push(rec);
    if (!(await waitPhase(A, k, "prep", 30))) {
      rec.stuck = "준비가 오지 않음";
      break;
    }
    if (k === 6) {
      // 피해 표시 끄기: 마우스를 풀고 방 패널의 칸을 누르고 다시 들어온다
      await A.bringToFront();
      await A.keyboard.press("Escape");
      await wait(400);
      // 4-8 부터 피해 표시 칸은 설정 판에 있다 (방 판의 '설정' 을 눌러 연다). 4-7 판은 방 판에 칸이 바로 있다
      const opener = await A.$("#room .open-settings");
      if (opener) {
        await opener.click();
        await wait(300);
      }
      rec.toggle = await A.$("#opt-dmg").then(async (el) => {
        if (!el) return "칸 없음";
        await el.click();
        return (await el.isChecked()) ? "켜짐" : "꺼짐";
      });
      if (opener) await A.click("#opt-close");
      marks.offT = await A.evaluate(() => performance.now());
      await A.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
      mouse.get(A).y = VIEWPORT.height / 2;
      await A.waitForFunction(() => !!document.pointerLockElement);
    }
    if (!(await waitPhase(A, k, "fight", DOC.prepSeconds + 10))) {
      rec.stuck = "싸움이 오지 않음";
      break;
    }
    await wait(300);
    if (k === 1) await Promise.all([snapPic(A, "1_A_싸움", "1라운드 싸움 A (라운드 줄, 폭탄 들기)"), snapPic(B, "1_B_싸움", "1라운드 싸움 B")]);
    if (k === 1 || k === 6) await shootLegs(A, k);
    if (k === 2) await shootLegs(B, k);
    if (k === 3) {
      rec.planted = await plant();
      if (rec.planted) await snapPic(B, "3_B_설치됨", "3라운드 설치 뒤 B (시간 자리 폭탄)");
      // B 가 걸어와 폭탄 1.2m 안에서 해체
      await B.bringToFront();
      await B.keyboard.down("KeyW");
      await B.waitForFunction(([px, py]) => { const c = (document.body.dataset.cam ?? "").split(":").map(Number); return c.length > 3 && Math.hypot(c[1] - px, c[2] - py) <= 1.2; }, P, { timeout: 6000 }).catch(() => {});
      await B.keyboard.up("KeyW");
      await wait(200);
      await B.keyboard.down("KeyE");
      await waitResult(B, k, DOC.defuseSeconds + 4);
      await B.keyboard.up("KeyE");
    }
    if (k === 4) {
      rec.planted = await plant();
      // B 는 폭탄 곁(1.2m 안)으로 걸어가 서 있는다: 폭탄 폭발의 킬 알림까지 잰다 (2026-11-10 고침: 4m 에 서 있던 B 는 방탄복으로 살아남아
      // 판의 쓰러짐이 셋뿐이라 재는 법의 '쓰러짐 4 넘게' 에 모자랐다. 금은 그대로)
      await B.bringToFront();
      await B.keyboard.down("KeyW");
      await B.waitForFunction(([px, py]) => { const c = (document.body.dataset.cam ?? "").split(":").map(Number); return c.length > 3 && Math.hypot(c[1] - px, c[2] - py) <= 1.2; }, P, { timeout: 6000 }).catch(() => {});
      await B.keyboard.up("KeyW");
    }
    rec.ended = await waitResult(A, k, k === 5 ? DOC.roundSeconds + 10 : k === 4 ? DOC.bombSeconds + 10 : 20);
    await wait(700);
    if (k === 1) await Promise.all([snapPic(A, "1_A_끝", "1라운드 끝 A (킬 알림, 피해 표시)"), snapPic(B, "1_B_끝", "1라운드 끝 B (구경)")]);
    if (k === 2) {
      await A.bringToFront();
      await A.keyboard.down("Tab");
      await wait(400);
      await snapPic(A, "2_A_점수판", "2라운드 끝 A 의 Tab 점수판");
      marks.board = await A.evaluate(() => ({ t: performance.now(), shown: !!document.getElementById("board") && !document.getElementById("board").hidden, rows: [...document.querySelectorAll("#board tbody tr")].map((tr) => [...tr.children].map((td) => td.textContent.trim())) }));
      await A.keyboard.up("Tab");
    }
    if (k >= 3) await Promise.all([snapPic(A, `${k}_A_끝`, `${k}라운드 끝 A (${sc.name})`), snapPic(B, `${k}_B_끝`, `${k}라운드 끝 B`)]);
    rec.result = (await lastRound(A))?.result ?? null;
  }
  await wait(1500);
  for (const pg of [A, B]) await pg.evaluate(() => window.__hudSample(false));
  await castA.stop();
  await castB.stop();
  await wait(300);
  const trA = await A.evaluate(() => window.__hud);
  const trB = await B.evaluate(() => window.__hud);
  record.samples = { A: trA.samples.length, B: trB.samples.length };

  // 서버 기록의 라운드 줄
  const serverRounds = readFileSync(statsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.t === "round");
  record.serverRounds = serverRounds;
  const okScript = SCRIPT.every((s, i) => serverRounds[i]?.winner === s.winner && serverRounds[i]?.reason === s.reason);
  row("재는 법: 서버 기록의 라운드 여섯이 대본(이긴 팀, 까닭)과 같다", serverRounds.map((r) => `${r.round} ${r.winner} ${r.reason}`).join(", ") || "없음", SCRIPT.map((s, i) => `${i + 1} ${s.winner} ${s.reason}`).join(", "), okScript && serverRounds.length >= SCRIPT.length);

  // 1) 화면 글자 = 그때 받은 round 소식
  const names = (tr) => Object.fromEntries((tr.msgs.filter((m) => m.k === "roster").at(-1)?.m.players ?? []).map((p) => [p.id, p.name]));
  const expect = (tr, r, roomNow) => {
    const nm = names(tr);
    const e = { round: `${r.round}라운드`, phase: PHASE_WORD[r.phase] ?? "", wolf: String(r.score?.wolf ?? 0), tiger: String(r.score?.tiger ?? 0), wolfSide: r.attack === "wolf" ? "공격" : "수비", tigerSide: r.attack === "tiger" ? "공격" : "수비" };
    if (r.phase === "prep") e.time = Math.max(0, Math.ceil((r.since + DOC.prepSeconds * 60 - roomNow) / 60));
    else if (r.phase === "fight") e.time = r.planted != null ? "폭탄" : Math.max(0, Math.ceil((r.since + DOC.roundSeconds * 60 - roomNow) / 60));
    else e.time = "";
    let bomb = "";
    if (tr.team === r.attack && (r.phase === "prep" || r.phase === "fight")) {
      const b = r.bomb ?? {};
      if (r.planted != null) bomb = "폭탄 설치됨";
      else if (b.dropped) bomb = "폭탄 떨어짐";
      else if (b.carrier === tr.me) bomb = "폭탄: 내가 들고 있음";
      else if (b.carrier) bomb = `폭탄: ${nm[b.carrier] ?? b.carrier} 들고 있음`;
    }
    e.bomb = bomb;
    e.banner = r.phase === "end" && r.result ? `${TEAM_NAME[r.result.winner]} 이김` : "";
    e.reason = r.phase === "end" && r.result ? REASON_TEXT(r.result.reason, r.attack) : "";
    return e;
  };
  const sec = (s) => (/^\d+:\d\d$/.test(s) ? Number(s.split(":")[0]) * 60 + Number(s.split(":")[1]) : null);
  const diffOf = (e, s) => {
    const bad = [];
    // 점수판(Tab)이 떠 있는 동안은 라운드 끝 글자를 일부러 숨긴다 (기획서 4-7): 그 두 칸은 견주지 않는다
    for (const k of ["round", "phase", "wolf", "tiger", "wolfSide", "tigerSide", "bomb", "banner", "reason"]) if (!(s.boardOpen && (k === "banner" || k === "reason")) && (s[k] ?? null) !== e[k]) bad.push(`${k} '${s[k]}'≠'${e[k]}'`);
    if (typeof e.time === "number") {
      const v = sec(s.time ?? "");
      if (v == null || Math.abs(v - e.time) > GOLD.timeTol) bad.push(`time '${s.time}'≠${clock(e.time)}`);
    } else if ((s.time ?? null) !== e.time) bad.push(`time '${s.time}'≠'${e.time}'`);
    return bad;
  };
  const compare = (tr) => {
    const rounds = tr.msgs.filter((m) => m.k === "round");
    const bad = [];
    let n = 0;
    for (const s of tr.samples) {
      const before = rounds.filter((m) => m.t <= s.t - GOLD.graceMs).at(-1);
      const fresh = rounds.filter((m) => m.t > s.t - GOLD.graceMs && m.t <= s.t);
      const cands = [before, ...fresh].filter(Boolean);
      if (!cands.length || s.roomNow == null) continue;
      n += 1;
      const diffs = cands.map((c) => diffOf(expect(tr, c.m, s.roomNow), s));
      if (!diffs.some((d) => d.length === 0)) bad.push({ t: s.t, diff: diffs.at(-1) });
    }
    return { n, bad };
  };
  const cA = compare(trA);
  const cB = compare(trB);
  record.screenDiff = { A: cA.bad.slice(0, 20), B: cB.bad.slice(0, 20) };
  const showBad = (c) => (c.bad.length ? ` (처음: ${c.bad[0].diff.slice(0, 3).join(", ")})` : "");
  row("A 화면 글자 (라운드 줄, 폭탄 상태, 라운드 끝) = 그때 받은 round 소식, 1초마다", `다른 초 ${cA.bad.length} / ${cA.n}${showBad(cA)}`, `다른 초 ${GOLD.diffSamples} (시간 ± ${GOLD.timeTol}초, 받은 지 ${GOLD.graceMs}ms 안)`, cA.n >= 60 && cA.bad.length === GOLD.diffSamples);
  row("B 화면 글자 = 그때 받은 round 소식, 1초마다", `다른 초 ${cB.bad.length} / ${cB.n}${showBad(cB)}`, `다른 초 ${GOLD.diffSamples}`, cB.n >= 60 && cB.bad.length === GOLD.diffSamples);
  // 라운드 끝 글자 = 서버 기록
  const endText = (tr) => SCRIPT.map((s, i) => {
    const sv = serverRounds[i];
    const hit = sv && tr.samples.some((x) => x.banner === `${TEAM_NAME[sv.winner]} 이김` && x.round === `${sv.round}라운드` && x.reason !== "");
    return hit;
  });
  const eA = endText(trA);
  const eB = endText(trB);
  row("라운드 끝 글자가 서버 기록의 이긴 팀으로 뜬 라운드 (A, B)", `A ${eA.filter(Boolean).length} / ${SCRIPT.length}, B ${eB.filter(Boolean).length} / ${SCRIPT.length}`, `${SCRIPT.length} / ${SCRIPT.length}`, eA.every(Boolean) && eB.every(Boolean));

  // 2) 킬 알림 = 서버가 판정한 쓰러짐
  const weaponName = (id) => (id === "bomb" ? "폭탄" : id ? weaponDef(id)?.name ?? id : "?");
  const feedCheck = (tr) => {
    const nm = names(tr);
    const want = [];
    for (const m of tr.msgs.filter((x) => x.k === "hits")) for (const h of m.hits) if (h[6] === 1) {
      const who = h[0] && h[0] !== h[1] ? `${nm[h[0]] ?? h[0]} ` : "";
      want.push({ t: m.t, text: `${who}${weaponName(h[16])} ${nm[h[1]] ?? h[1]}${h[2] === "head" ? " 머리" : ""}` });
    }
    const got = tr.feed;
    const bad = [];
    want.forEach((w, i) => {
      const g = got[i];
      if (!g) return bad.push(`빠짐: ${w.text}`);
      const lag = g.t - w.t;
      if (g.text !== w.text) bad.push(`글자 '${g.text}'≠'${w.text}'`);
      if (lag < 0 || lag > GOLD.feedMs) bad.push(`늦음 ${lag.toFixed(0)}ms`);
    });
    const lags = want.map((w, i) => (got[i] ? got[i].t - w.t : null)).filter((x) => x != null);
    return { want, got, bad, missing: Math.max(0, want.length - got.length), extra: Math.max(0, got.length - want.length), maxLag: lags.length ? Math.max(...lags) : null };
  };
  const fA = feedCheck(trA);
  const fB = feedCheck(trB);
  record.feed = { A: fA, B: fB };
  for (const [nm, f] of [["A", fA], ["B", fB]])
    row(`${nm} 킬 알림 = 서버가 판정한 쓰러짐 (snap 을 받고 ${GOLD.feedMs}ms 안)`, `판정 ${f.want.length}, 뜬 줄 ${f.got.length}, 빠짐 ${f.missing}, 없는 것 ${f.extra}, 가장 늦게 ${f.maxLag == null ? "-" : f.maxLag.toFixed(0) + "ms"}${f.bad.length ? ` (${f.bad.slice(0, 2).join(", ")})` : ""}${f.got[0] ? `, 첫 줄 '${f.got[0].text}'` : ""}`, `빠짐 ${GOLD.feedMissing}, 없는 것 ${GOLD.feedExtra}, 쓰러짐 4 넘게`, f.want.length >= 4 && f.bad.length === 0 && f.extra === 0);

  // 3) 피해 표시 = 서버 판정의 내 맞힘 (끈 뒤 0)
  const dmgCheck = (tr, offT = Infinity) => {
    const on = [];
    let offHits = 0;
    for (const m of tr.msgs.filter((x) => x.k === "hits")) for (const h of m.hits) if (h[0] === tr.me && h[16] !== "bomb") {
      if (m.t < offT) on.push({ t: m.t, text: `${PART_NAME[h[2]] ?? h[2]} ${Math.round(h[4])}` });
      else offHits += 1;
    }
    const gotOn = tr.dmg.filter((d) => d.t < offT);
    const gotOff = tr.dmg.filter((d) => d.t >= offT);
    let same = 0;
    const bad = [];
    on.forEach((w, i) => {
      const g = gotOn[i];
      if (g && g.text === w.text && g.t - w.t >= 0 && g.t - w.t <= GOLD.feedMs) same += 1;
      else bad.push(g ? `'${g.text}'≠'${w.text}' ${(g.t - w.t).toFixed(0)}ms` : `빠짐 ${w.text}`);
    });
    return { on: on.length, same, bad, extra: Math.max(0, gotOn.length - on.length), offHits, offShown: gotOff.length, first: gotOn.slice(0, 3).map((g) => g.text) };
  };
  const dA = dmgCheck(trA, marks.offT ?? Infinity);
  const dB = dmgCheck(trB);
  record.dmg = { A: dA, B: dB };
  const onTotal = dA.on + dB.on;
  const sameTotal = dA.same + dB.same;
  row("피해 표시 = 서버 판정의 부위와 피해 (켬, A 와 B 가 쏜 것, snap 을 받고 100ms 안)", `${sameTotal} / ${onTotal}${dA.bad.length + dB.bad.length ? ` (${[...dA.bad, ...dB.bad].slice(0, 2).join(", ")})` : ""}, 없는 것 ${dA.extra + dB.extra}${dA.first.length ? `, 처음 '${dA.first.join("', '")}'` : ""}`, `${GOLD.dmgMin}번 넘게 모두 같음`, onTotal >= GOLD.dmgMin && sameTotal === onTotal && dA.extra + dB.extra === 0);
  const toggle = record.rounds[5]?.toggle ?? "못 함";
  row("피해 표시를 끈 뒤 (6라운드, A 가 방 패널의 칸으로 끔)", `칸 ${toggle}, 서버 판정의 맞힘 ${dA.offHits}, 뜬 줄 ${dA.offShown}`, `맞힘 1 넘게, 뜬 줄 ${GOLD.dmgOff}`, toggle === "꺼짐" && dA.offHits > 0 && dA.offShown === GOLD.dmgOff);

  // 점수판 = 서버의 board 소식 (참고 줄: 만들 것의 Tab)
  const board = trA.msgs.filter((m) => m.k === "board" && m.t <= (marks.board?.t ?? 0)).at(-1)?.m;
  const nmA = names(trA);
  let boardBad = [];
  if (!board) boardBad = ["board 소식 없음"];
  else if (!marks.board?.shown) boardBad = ["점수판이 안 뜸"];
  else
    for (const [id, k, d] of board.players) {
      const r = marks.board.rows.find((x) => x[0] === nmA[id]);
      if (!r) boardBad.push(`${nmA[id]} 줄 없음`);
      else if (r[1] !== String(k) || r[2] !== String(d)) boardBad.push(`${nmA[id]} ${r[1]}/${r[2]}≠${k}/${d}`);
      else if (!/^\d+$/.test(r[3] ?? "")) boardBad.push(`${nmA[id]} 핑 '${r[3]}'`);
    }
  row("Tab 점수판 글자 = 서버의 board 소식 (이름, 쓰러뜨림, 쓰러짐, 핑 숫자)", boardBad.length ? boardBad.join(", ") : marks.board.rows.map((r) => r.join(" ")).join(" / "), "다른 칸 0", boardBad.length === 0);

  // 영상과 그림
  makeVideo(join(dir, "A"), castA.shots.map((s) => s.t), join(out, "A화면.webm"));
  makeVideo(join(dir, "B"), castB.shots.map((s) => s.t), join(out, "B화면.webm"));
  if (pics.length) await sheet(browser, pics.map((p) => p.file), pics.map((p) => p.label), join(out, "라운드장면.png"), 4, 480);
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`사진과 영상: ${relative(ROOT, out)}/ (라운드장면.png 와 그림/ 을 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);

async function open(url) {
  return openPage(browser, url, errors);
}
