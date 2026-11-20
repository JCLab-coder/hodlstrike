// 팀 작전과 빈자리 채우기 검사 (기획서 5-4, docs/하네스.md 52.5). 금은 docs/봇.md 3.5 의 '봇 팀 목표' 표 (solo_ 줄은 botsolo.mjs).
//  - 봇 대 봇 (워커 여럿, botteamwork.mjs): 서버의 봇 자리로 보통 다섯 대 보통 다섯 rounds 라운드. 같은 지점, 나뉨, 돌기, 같은 팀 사격
//  - 빈자리 들고 나기 100번 (가상 시계 서버 로비, 봇과 함께인 방): 사람 + 봇 10 넘음, 싸움 중 봇 들고 남, 사람이 들어온 뒤 그 팀 봇이 하나 줆
//  - 봇 이름: shared/bot/names.js 의 수와 docs/원작점검.md 4-2 표
// 셈은 기획서 5-4 의 '정한 것'.
//
//   cd harness && npm run botteam
//   cd harness && npm run botteam -- --quick                   # 커밋 전: 봇 대 봇 40라운드 (팀 작전 넷은 값만), 들고 나기 100번
//   cd harness && npm run botteam -- --root <작업 사본> --label 고치기전

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { loadSrc } from "./botsenselib.mjs";
import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const arg = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const QUICK = flag("--quick");
const ROUNDS = Number(arg("--rounds", QUICK ? 40 : 1000));
const EVENTS = Number(arg("--events", 100));
const THIRD = ["team_site3", "team_roles", "team_two_chokes", "team_gap_med", "team_gap_close", "team_wipe", "team_cross", "team_cover", "team_prefire", "team_flank", "team_nade_cross", "team_nade_hidden", "team_nade_over", "team_nade_land", "team_flash_mate", "team_frag_mate", "team_retake"];
const LATE = new Set(QUICK ? ["team_site", "team_split", "team_split_clean", "team_rotate", "team_ff", "team_stand", "team_stand_spin", "team_walk_spin", ...THIRD] : []);
const WORKERS = Math.max(1, Math.min(ROUNDS, Number(arg("--workers", Math.max(2, Math.min(8, cpus().length - 2))))));

const md = readFileSync(join(ROOT, "docs", "봇.md"), "utf8");
const tm = md.match(/<!-- 봇 팀 목표 시작 -->([\s\S]*?)<!-- 봇 팀 목표 끝 -->/);
if (!tm) throw new Error("docs/봇.md 에 '봇 팀 목표' 표가 없다");
const GOLD = {};
for (const [name, key, min, max] of tm[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))) {
  const num = (s) => (s === "-" ? null : Number(s.replace(/[>, ]/g, "")));
  GOLD[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
}
const KEYS = ["fill_over", "fill_fight", "fill_swap", "team_site", ...THIRD, "team_split", "team_split_clean", "team_rotate", "team_ff", "team_stand", "team_stand_spin", "team_walk_spin", "names", "names_unlisted"];
for (const k of KEYS) if (!GOLD[k]) throw new Error(`봇 팀 목표 표에 '${k}' 줄이 없다`);
const rows = [];
let failed = 0;
function check(key, value, unit = "", note = "") {
  const g = GOLD[key];
  const bad = value === null || value === undefined || Number.isNaN(value);
  let ok = !bad && (g.min === null || value >= g.min) && (g.max === null || value <= g.max);
  if (LATE.has(key)) (note = `${note}${note ? ". " : ""}판정은 편 마무리 1,000라운드`), (ok = true);
  if (!ok) failed++;
  const gt = g.min !== null && g.max !== null ? `${g.min} ~ ${g.max}${unit}` : g.min !== null ? `${g.min}${unit} 이상` : g.max !== null ? `${g.max}${unit} 이하` : "참고";
  rows.push([ok ? "○" : "×", g.name, bad ? `못 잼${note ? ` (${note})` : ""}` : `${+value.toFixed(3)}${unit}${note ? ` (${note})` : ""}`, gt]);
}
const OUT = makeOutDir("botteam");
const record = { label: LABEL, root: SRC, rounds: ROUNDS, events: EVENTS };

console.log(`팀 작전과 빈자리 검사 (${LABEL}), 봇 대 봇 ${ROUNDS}라운드 (워커 ${WORKERS}), 들고 나기 ${EVENTS}번`);
const mods = await loadSrc(SRC);
const BOTS = existsSync(join(SRC, "server", "src", "bots.js")) ? await import(pathToFileURL(join(SRC, "server", "src", "bots.js")).href) : null;

// ------------------------------------------------------------ 빈자리 들고 나기
const fill = { over: 0, fight: 0, joins: 0, swapped: 0, leaves: 0, refilled: 0, waited: 0, refused: 0, list: [] };
if (BOTS) {
  const { R, P, plan } = mods;
  const lobby = R.createLobby({ plan, map: "byeotgol", seed: 7700 });
  let rnd = 12345;
  const rand = () => ((rnd = (Math.imul(rnd ^ (rnd >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
  const people = [];
  const person = (name) => {
    const p = { name, got: [], seq: 0, gone: false };
    p.conn = R.connect(lobby, (m) => p.got.push(m));
    return p;
  };
  const hello = (p, extra) => R.receive(lobby, p.conn, JSON.stringify({ t: "hello", protocol: P.PROTOCOL, name: p.name, ...extra }));
  const A = person("가람");
  hello(A, { create: true, mode: "bomb", bots: true });
  people.push(A);
  const room = lobby.rooms.get(A.got.find((m) => m.t === "welcome")?.room);
  room.botLog = [];
  const botsOf = (team) => [...room.seats.values()].filter((s) => s.bot && s.team === team).length;
  let lastPrep = null;
  let prepNow = false;
  const step = () => {
    for (const p of people) if (!p.gone && p.conn.seat) R.receive(lobby, p.conn, JSON.stringify({ t: "input", seq: p.seq++, input: {} }));
    R.stepLobby(lobby);
    if (room.seats.size > 10) fill.over++;
    const m = room.match;
    const key = m.phase === "prep" ? `${m.round}:${m.since}` : null;
    prepNow = key !== null && key !== lastPrep;
    if (key) lastPrep = key;
  };
  const untilPrep = () => {
    for (let i = 0; i < 60 * 300; i++) {
      step();
      if (prepNow) return true;
    }
    return false;
  };
  for (let k = 0; k < EVENTS; k++) {
    const gap = 60 + Math.floor(rand() * 2340);
    for (let i = 0; i < gap; i++) step();
    const here = people.filter((p) => !p.gone);
    const join = here.length <= 1 || (here.length < 6 && rand() < 0.5);
    if (join) {
      const p = person(`손${k}`);
      const want = rand() < 0.5 ? "wolf" : "tiger";
      const phase = room.match.phase;
      const before = { wolf: botsOf("wolf"), tiger: botsOf("tiger") };
      hello(p, { room: room.name, team: want });
      people.push(p);
      const w = p.got.find((m) => m.t === "welcome" || m.t === "wait" || m.t === "error");
      const ev = { k, kind: "들어옴", phase, want, how: w?.t ?? "없음" };
      if (w?.t === "error") (fill.refused++, (ev.err = w.code), (p.gone = true));
      else {
        fill.joins++;
        const team = w.team;
        ev.team = team;
        if (w.t === "wait") (fill.waited++, untilPrep());
        ev.bots = [before[team], botsOf(team)];
        ev.seated = !!p.conn.seat;
        if (ev.seated && botsOf(team) === before[team] - 1) fill.swapped++;
        else if (before[team] === 0) (fill.joins--, (ev.noBot = true)); // 그 팀이 이미 사람으로 찼다 (봇이 없다)
      }
      fill.list.push(ev);
    } else {
      const cand = here.filter((p) => p !== A && p.conn.seat);
      if (!cand.length) continue;
      const p = cand[Math.floor(rand() * cand.length)];
      const team = p.conn.seat.team;
      const before = botsOf(team);
      const bye = k % 2 === 0;
      if (bye) R.receive(lobby, p.conn, JSON.stringify({ t: "bye" }));
      else R.disconnect(lobby, p.conn);
      p.gone = true;
      // 끊김은 자리를 30초 비워 둔다: 지워질 때까지, 그다음 준비까지
      if (!bye) for (let i = 0; i < 60 * 31; i++) step();
      untilPrep();
      fill.leaves++;
      if (botsOf(team) === before + 1) fill.refilled++;
      fill.list.push({ k, kind: bye ? "나감 (bye)" : "나감 (끊김)", team, bots: [before, botsOf(team)] });
    }
  }
  fill.fight = room.botLog.filter((x) => x.phase === "fight").length;
  fill.botLog = room.botLog.length;
  console.log(`빈자리: 들어옴 ${fill.joins} (바로 ${fill.joins - fill.waited}, 기다림 ${fill.waited}, 거절 ${fill.refused}) 가운데 봇이 하나 준 ${fill.swapped}, 나감 ${fill.leaves} 가운데 봇이 들어온 ${fill.refilled}, 10 넘은 틱 ${fill.over}, 봇 들고 남 ${fill.botLog} 가운데 싸움 중 ${fill.fight}`);
} else console.log("빈자리: server/src/bots.js 가 없다 (봇 자리가 없다)");

// ------------------------------------------------------------ 봇 대 봇 (워커)
const t0 = performance.now();
const per = Math.ceil(ROUNDS / WORKERS);
const results = BOTS
  ? (
      await Promise.all(
        Array.from({ length: WORKERS }, (_, w) => {
          const rounds = Math.min(per, ROUNDS - per * w);
          if (rounds <= 0) return null;
          return new Promise((res, rej) => {
            const wk = new Worker(new URL("./botteamwork.mjs", import.meta.url), { workerData: { root: SRC, rounds, seed: Number(arg("--seed", 9500)) + w } });
            wk.on("message", res);
            wk.on("error", rej);
            wk.on("exit", (c) => c && rej(new Error(`워커 ${w} 종료 코드 ${c}`)));
          });
        }),
      )
    ).filter(Boolean)
  : [];
const Rall = results.flatMap((r) => r.R ?? []);
const wall = (performance.now() - t0) / 1000;
const planted = Rall.filter((r) => r.planted);
const four = planted.filter((r) => (r.inSite[r.plantSite] ?? 0) >= 4).length;
// 20초 나뉨 (2026-11-12 재는 법 고침, 금 90% 는 그대로): 처음 셈은 20초에 산 수비만 넣어, 공격이 든 지점의 수비 둘셋이 20초 전에
// 쓰러진 라운드를 '나뉘지 않음' 으로 셌다 (나뉘어 섰는가가 아니라 싸움의 셈, 240라운드 판 78 / 137 = 57%, 떨어진 59 가운데 58 이 그 꼴).
// 둘째 셈은 수비 모두를 넣고 20초 전에 쓰러진 사람은 쓰러진 자리로 넣는다 (설치 전, 갈리기 전 라운드). 처음 셈도 함께 적는다
const split1 = Rall.filter((r) => r.split);
const split1Ok = split1.filter((r) => Object.values(r.split.sites).every((n) => n >= 1)).length;
const splitR = Rall.filter((r) => r.split2);
const splitOk = splitR.filter((r) => Object.values(r.split2.sites).every((n) => n >= 1)).length;
// 20초 전에 수비가 아무도 쓰러지지 않은 라운드만 (2026-11-12 5-5 에서 저자가 더함, 금 90%): 쓰러진 자리를 넣는 둘째 셈이 너그러운지 본다
const splitClean = splitR.filter((r) => r.split2.clean);
const splitCleanOk = splitClean.filter((r) => Object.values(r.split2.sites).every((n) => n >= 1)).length;
const rotR = Rall.filter((r) => r.rotate);
const rotOk = rotR.filter((r) => r.rotate.moved === r.rotate.n).length;
const shots = results.reduce((a, r) => ({ all: a.all + r.shots.all, mate: a.mate + r.shots.mate, enemy: a.enemy + r.shots.enemy }), { all: 0, mate: 0, enemy: 0 });
const stuck = results.reduce((a, r) => a + r.stuck, 0);
const stand = results.reduce((a, r) => a + r.stand, 0);
const reasons = {};
for (const r of Rall) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
const attackWins = Rall.filter((r) => r.attackWon).length;
if (Rall.length) console.log(`봇 대 봇: ${Rall.length}라운드 (워커 ${results.length}, ${wall.toFixed(0)}초, 부하 평균 ${loadavg()[0].toFixed(1)}), 공격 이김 ${attackWins}, 까닭 ${JSON.stringify(reasons)}. 설치 ${planted.length} 가운데 넷 이상 ${four}, 20초 나뉨 ${splitOk} / ${splitR.length} (처음 셈 ${split1Ok} / ${split1.length}), 돌기 ${rotOk} / ${rotR.length}, 쏜 발 ${shots.all} 가운데 같은 팀 ${shots.mate}, 끼임 ${stuck}, 제자리 ${stand} (라운드마다 ${(stand / Rall.length).toFixed(3)}), 틱 99번째 ${Math.max(...results.map((r) => r.tickP99)).toFixed(2)}ms`);

// ------------------------------------------------------------ 봇 이름
let names = null;
let unlisted = null;
const namesFile = join(SRC, "shared", "bot", "names.js");
if (existsSync(namesFile)) {
  const N = await import(pathToFileURL(namesFile).href);
  names = N.BOT_NAMES;
  const doc = readFileSync(join(ROOT, "docs", "원작점검.md"), "utf8");
  const sec = doc.match(/## 4-2\. 3단계 화면 글자[\s\S]*?(?=\n## )/)?.[0] ?? "";
  const listed = new Set();
  for (const line of sec.split("\n").filter((l) => /^\| /.test(l))) {
    const cells = line.split("|").map((c) => c.trim());
    if (!/^[○△]/.test(cells[3] ?? "")) continue;
    for (const m of (cells[2] ?? "").matchAll(/`([^`]+)`/g)) listed.add(m[1]);
  }
  unlisted = names.filter((n) => !listed.has(n));
  if (!listed.has(N.BOT_PREFIX.trim())) unlisted.push(N.BOT_PREFIX.trim());
}

// ------------------------------------------------------------ 판정
check("fill_over", BOTS ? fill.over : NaN, "", `들고 나기 ${fill.list.length}번`);
check("fill_fight", BOTS ? fill.fight : NaN, "", `봇이 들고 난 ${fill.botLog ?? 0}번`);
check("fill_swap", fill.joins ? (fill.swapped / fill.joins) * 100 : NaN, "%", `${fill.swapped} / ${fill.joins} (기다린 ${fill.waited}). 참고: 나간 뒤 봇이 들어옴 ${fill.refilled} / ${fill.leaves}`);
check("team_site", planted.length ? (four / planted.length) * 100 : NaN, "%", `${four} / ${planted.length}`);
// 5-7 셋째 지시: 팀이 나뉘어 다님, 사람처럼 싸우기
const T3 = results.reduce(
  (a, r) => {
    const t = r.T3 ?? { gaps: [], cover: { n: 0, hid: 0 }, prefire: { n: 0, ok: 0 }, flank: { n: 0, ok: 0 }, cross: { n: 0, ok: 0 }, frag: { n: 0, hidden: 0 }, land: { n: 0, ok: 0 }, mate: { flash: 0, frag: 0 }, over: 0, wipe: 0 };
    a.gaps.push(...t.gaps);
    for (const k of ["cover", "prefire", "flank", "cross", "frag", "land", "mate"]) for (const [kk, v] of Object.entries(t[k])) a[k][kk] = (a[k][kk] ?? 0) + v;
    a.over += t.over;
    a.wipe += t.wipe;
    return a;
  },
  { gaps: [], cover: {}, prefire: {}, flank: {}, cross: {}, frag: {}, land: {}, mate: {}, over: 0, wipe: 0 },
);
const pc = (a, b) => (b ? (a / b) * 100 : NaN);
const three = planted.filter((r) => (r.inSite[r.plantSite] ?? 0) >= 3).length;
const rolesR = Rall.filter((r) => r.roles !== null && r.roles !== undefined);
const twoR = planted.filter((r) => r.chokesIn !== undefined);
const gapSorted = [...T3.gaps].sort((a, b) => a - b);
const gapMed = gapSorted.length ? gapSorted[Math.floor(gapSorted.length / 2)] : NaN;
const crossR = Rall.filter((r) => r.nadeCross !== undefined);
const retakeR = Rall.filter((r) => r.retake !== undefined);
const has3 = results.some((r) => r.T3);
check("team_site3", planted.length ? pc(three, planted.length) : NaN, "%", `${three} / ${planted.length}`);
check("team_roles", has3 && rolesR.length ? pc(rolesR.filter((r) => r.roles >= 2).length, rolesR.length) : NaN, "%", `${rolesR.filter((r) => r.roles >= 2).length} / ${rolesR.length}`);
check("team_two_chokes", has3 && twoR.length ? pc(twoR.filter((r) => r.chokesIn >= 2).length, twoR.length) : NaN, "%", `${twoR.filter((r) => r.chokesIn >= 2).length} / ${twoR.length}`);
check("team_gap_med", has3 && gapSorted.length ? gapMed : NaN, "m", `표본 ${gapSorted.length}`);
check("team_gap_close", has3 && gapSorted.length ? pc(gapSorted.filter((v) => v < 1.5).length, gapSorted.length) : NaN, "%", `${gapSorted.filter((v) => v < 1.5).length} / ${gapSorted.length}`);
check("team_wipe", has3 && Rall.length ? T3.wipe / Rall.length : NaN, "", `${T3.wipe} / ${Rall.length}라운드`);
check("team_cross", has3 && T3.cross.n ? pc(T3.cross.ok, T3.cross.n) : NaN, "%", `${T3.cross.ok ?? 0} / ${T3.cross.n ?? 0} 짝`);
check("team_cover", has3 && T3.cover.n ? pc(T3.cover.hid, T3.cover.n) : NaN, "%", `${T3.cover.hid ?? 0} / ${T3.cover.n ?? 0} 표본`);
check("team_prefire", has3 && T3.prefire.n ? pc(T3.prefire.ok, T3.prefire.n) : NaN, "%", `${T3.prefire.ok ?? 0} / ${T3.prefire.n ?? 0}`);
check("team_flank", has3 && T3.flank.n ? pc(T3.flank.ok, T3.flank.n) : NaN, "%", `${T3.flank.ok ?? 0} / ${T3.flank.n ?? 0}`);
check("team_nade_cross", has3 && crossR.length ? pc(crossR.filter((r) => r.nadeCross).length, crossR.length) : NaN, "%", `${crossR.filter((r) => r.nadeCross).length} / ${crossR.length}`);
check("team_nade_hidden", has3 && T3.frag.n ? pc(T3.frag.hidden, T3.frag.n) : NaN, "%", `${T3.frag.hidden ?? 0} / ${T3.frag.n ?? 0} (세열을 던진 수)`);
check("team_nade_over", has3 ? T3.over : NaN, "", "");
check("team_flash_mate", has3 && Rall.length ? (T3.mate.flash ?? 0) / Rall.length : NaN, "", `${T3.mate.flash ?? 0} / ${Rall.length}라운드`);
check("team_frag_mate", has3 && Rall.length ? (T3.mate.frag ?? 0) / Rall.length : NaN, "", `${T3.mate.frag ?? 0} / ${Rall.length}라운드`);
check("team_nade_land", has3 && T3.land.n ? pc(T3.land.ok, T3.land.n) : NaN, "%", `${T3.land.ok ?? 0} / ${T3.land.n ?? 0} (던진 수류탄)`);
check("team_retake", has3 && retakeR.length ? pc(retakeR.filter((r) => r.retake).length, retakeR.length) : NaN, "%", `${retakeR.filter((r) => r.retake).length} / ${retakeR.length}`);
check("team_split", splitR.length ? (splitOk / splitR.length) * 100 : NaN, "%", `${splitOk} / ${splitR.length}, 처음 셈 (산 수비만) ${split1Ok} / ${split1.length}`);
check("team_split_clean", splitClean.length ? (splitCleanOk / splitClean.length) * 100 : NaN, "%", `${splitCleanOk} / ${splitClean.length}`);
check("team_rotate", rotR.length ? (rotOk / rotR.length) * 100 : NaN, "%", `${rotOk} / ${rotR.length}`);
check("team_ff", shots.all ? (shots.mate / shots.all) * 100 : NaN, "%", `${shots.mate} / ${shots.all}`);
check("names", names ? names.length : NaN, "", names ? names.join(", ") : "shared/bot/names.js 없음");
check("names_unlisted", unlisted ? unlisted.length : NaN, "", unlisted?.length ? unlisted.join(", ") : "");
// 제자리 (2026-11-20 저자 지시로 참고 줄에서 금 줄로, docs/봇.md 의 team_stand. 처음 값: 참고 줄, 커밋된 판 5.484)
check("team_stand", Rall.length ? stand / Rall.length : NaN, "", `${stand} / ${Rall.length}라운드`);
const spins = results.reduce((a, r) => a + (r.spins ?? 0), 0);
const standRaw = results.reduce((a, r) => a + (r.standRaw ?? 0), 0);
const standSpin = results.reduce((a, r) => a + (r.standSpin ?? 0), 0);
check("team_stand_spin", Rall.length ? standSpin / Rall.length : NaN, "", `${standSpin} / ${Rall.length}라운드`);
check("team_walk_spin", Rall.length ? spins / Rall.length : NaN, "", `${spins} / ${Rall.length}라운드`);
const standOld = results.reduce((a, r) => a + (r.standOld ?? 0), 0);
const standGap = results.reduce((a, r) => a + (r.standGap ?? 0), 0);
rows.push(["-", "(참고) 금 셈의 첫 꼴 (2026-11-20: 2초 내내 목 겨눔이거나 내내 쏘는 중인 창만 뺌. 창이 멈추는 틱부터 시작해 목 겨눔으로 멈춘 창도 첫 틱 하나로 남았다)", Rall.length ? `${(standOld / Rall.length).toFixed(3)} (${standOld} / ${Rall.length}라운드)` : "못 잼", "참고 (처음 값: 커밋된 판 4.154, 올린 판 2adf136 3.21)"]);
const standV2 = results.reduce((a, r) => a + (r.standV2 ?? 0), 0);
rows.push(["-", "(참고) 금 셈의 둘째 꼴 (2026-11-20: 간격 기다림을 켜 둔 깃발 intent.gap 의 틱도 뺌. 감독 지시로 셋째 꼴로)", Rall.length ? `${(standV2 / Rall.length).toFixed(3)} (${standV2} / ${Rall.length}라운드)` : "못 잼", "참고 (처음 값: 발소리 세열을 끈 판 0.179)"]);
rows.push(["-", "(참고) 금 셈 가운데 앞 사람과 간격 때문에 선 틱 (몸의 간격 기다림, 줄지어 걷지 않기) 이 있는 2초", Rall.length ? `${(standGap / Rall.length).toFixed(3)} (${standGap} / ${Rall.length}라운드)` : "못 잼", "참고"]);
rows.push(["-", "(참고) 처음 셈의 2초 제자리 (목 겨눔과 쏘는 중도 셈, 2026-11-20 금 셈을 가르기 전)", Rall.length ? `${(standRaw / Rall.length).toFixed(3)} (${standRaw} / ${Rall.length}라운드)` : "못 잼", "참고 (처음 값: 커밋된 판 5.484)"]);
rows.push(["-", "(참고) 끼임 (라운드마다)", Rall.length ? `${(stuck / Rall.length).toFixed(3)} (${stuck} / ${Rall.length}라운드)` : "못 잼", "참고"]);
console.log("\n" + table(["", "잰 것", "잰 값", "금"], rows));
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ ...record, diag3: results.map((r) => r.T3?.diag ?? null), rows, failed, fill, wallSeconds: wall, reasons, attackWins, shots, stuck, stand, spinAt: results.flatMap((r) => r.spinAt ?? []).slice(0, 300), standAt: results.flatMap((r) => r.standAt ?? []).slice(0, 300), splitBad: splitR.filter((r) => !Object.values(r.split2.sites).every((n) => n >= 1)).slice(0, 40).map((r) => r.split2), split1Bad: split1.filter((r) => !Object.values(r.split.sites).every((n) => n >= 1)).slice(0, 40).map((r) => r.split), rotBad: rotR.filter((r) => r.rotate.moved !== r.rotate.n).slice(0, 40).map((r) => ({ reason: r.reason, ...r.rotate })), siteBad: planted.filter((r) => (r.inSite[r.plantSite] ?? 0) < 4).slice(0, 60).map((r) => ({ reason: r.reason, site: r.plantSite, inSite: r.inSite })), perf: results.map((r) => ({ p99: r.tickP99, max: r.tickMax })) }, null, 1));
console.log(`\n기록: ${OUT}`);
exitWith(failed ? 1 : 0, `금 밖 ${failed}줄 (위 표의 × 줄, docs/봇.md 3.5)`);
