// 화면 정보 (기획서 4-7, 기준은 docs/화풍.md 2.7): 라운드 줄, 폭탄 상태, 라운드 끝 글자, 킬 알림, 피해 표시, 점수판(Tab).
// 서버의 소식(round, snap 의 hits, board, roster)을 그리기만 한다. 판정은 서버. 이름은 글자로만 넣는다 (textContent).
//  - 라운드 줄의 남은 시간은 받은 round 소식의 since 와 규칙 표(shared/rules.js), 방 시각(online.roomNow)으로 셈한다
//  - 킬 알림과 피해 표시는 그 snap 을 받은 때 바로 붙인다 (이어 그리는 늦춤을 기다리지 않는다)
//  - 줄이 떠 있는 시간은 화면 꾸밈이라 실제 시계로 잰다 (규칙 시간이 아니다)

import { BOMB, ruleTicks } from "../../../shared/rules.js";
import { weaponDef } from "../../../shared/weapons.js";

const TEAM_NAME = { wolf: "청랑", tiger: "적호" };
const OTHER = { wolf: "tiger", tiger: "wolf" };
const PART_NAME = { head: "머리", body: "몸통", arms: "팔", legs: "다리", blast: "폭발" };
const PHASE_WORD = { prep: "준비", fight: "", end: "끝", over: "판 끝" };
const FEED_MS = 6000; // 킬 알림 한 줄이 떠 있는 시간
const FEED_MAX = 5;
const CALL_MS = 2500; // 같은 팀 던짐 알림 한 줄이 떠 있는 시간
const CALL_MAX = 3;
export const CALL_TEXT = { frag: "세열 던짐!", flash: "섬광 던짐!", smoke: "연막 던짐!" };
const DMG_MS = 1200; // 피해 표시 한 줄
const DMG_MAX = 2;

export const reasonText = (reason, attack) =>
  ({ exploded: "폭탄이 터졌다", defendersDown: `${TEAM_NAME[OTHER[attack]]} 모두 쓰러짐`, defused: "폭탄을 풀었다", timeUp: "시간이 다 됐다", attackersDown: `${TEAM_NAME[attack]} 모두 쓰러짐` })[reason] ?? "";
export const clockText = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
const weaponName = (id) => (id === "bomb" ? "폭탄" : (weaponDef(id)?.name ?? "?"));

// 라운드 줄의 남은 시간 글자: 준비와 싸움은 그 상태의 남은 초(올림), 설치되면 "폭탄", 끝과 판 끝은 비운다
export function roundClock(r, roomNow) {
  if (!r || roomNow == null) return "";
  if (r.phase === "fight" && r.planted != null) return "폭탄";
  const len = r.phase === "prep" ? ruleTicks("prepSeconds") : r.phase === "fight" ? ruleTicks("roundSeconds") : null;
  if (len == null) return "";
  return clockText(Math.max(0, Math.ceil((r.since + len - roomNow) / 60)));
}

// 폭탄 상태 글자 (공격팀에게만, 준비와 싸움 동안): [글자, 떨어짐인가]
export function bombText(r, me, team, nameOf) {
  if (!r || team !== r.attack || !(r.phase === "prep" || r.phase === "fight")) return null;
  const b = r.bomb ?? {};
  if (r.planted != null) return ["폭탄 설치됨", false];
  if (b.dropped) return ["폭탄 떨어짐", true];
  if (b.carrier === me) return ["폭탄: 내가 들고 있음", false];
  if (b.carrier) return [`폭탄: ${nameOf(b.carrier) ?? b.carrier} 들고 있음`, false];
  return null;
}

// 기다림인가: 폭탄전 방의 준비이고 상대 팀에 붙어 있는 사람이 없다 (기획서 4-8). players: roster 의 [{ team, connected }]
export function isWaiting(r, team, players) {
  if (!r || r.phase !== "prep" || !team) return false;
  return !(players ?? []).some((p) => p.team !== team && p.connected);
}

// online: net/online.js (me, team, nameOf, players, active, roomNow)
export function createHud(online) {
  const $ = (id) => document.getElementById(id);
  const el = {
    bar: $("roundbar"),
    wolf: $("rb-wolf"),
    tiger: $("rb-tiger"),
    wolfSide: $("rb-wolf-side"),
    tigerSide: $("rb-tiger-side"),
    round: $("rb-round"),
    phase: $("rb-phase"),
    time: $("rb-time"),
    bomb: $("bomb-status"),
    bombState: $("bomb-state"),
    bombNote: $("bomb-note"),
    end: $("round-end"),
    endWinner: $("round-end-winner"),
    endReason: $("round-end-reason"),
    endScore: $("round-end-score"),
    endRule: $("round-end-rule"),
    feed: $("killfeed"),
    call: $("teamcall"),
    dmg: $("dmg"),
    board: $("board"),
    waiting: $("waiting"),
    waitingLink: $("waiting-link"),
  };
  let round = null;
  let lastBoard = null;
  let dmgOn = true; // 피해 표시 (설정, 기획서 4-8 의 settings.js)
  let waiting = false;
  const set = (e, text) => {
    if (e && e.textContent !== text) e.textContent = text;
  };
  const span = (text, cls) => {
    const s = document.createElement("span");
    s.textContent = text;
    if (cls) s.className = cls;
    return s;
  };
  // 오래된 줄을 지운다 (화면 한 장마다)
  const expire = (box, now) => {
    for (const c of [...box.children]) if (now >= Number(c.dataset.until)) c.remove();
  };
  const push = (box, line, ms, max, now) => {
    line.dataset.until = String(now + ms);
    box.appendChild(line);
    while (box.children.length > max) box.firstElementChild.remove();
  };

  // 기다림 (기획서 4-8): 폭탄전 방의 준비인데 상대 팀에 붙어 있는 사람이 없다. 준비를 다시 셀 때마다 8초를 되풀이하지 않고 '기다림'
  const drawWaiting = () => {
    waiting = isWaiting(round, online.team, online.players);
    el.waiting.hidden = !waiting;
    if (waiting) set(el.waitingLink, document.getElementById("room-link")?.value ?? "");
  };
  const drawClock = (roomNow) => {
    if (!round) return;
    const t = waiting ? "기다림" : roundClock(round, roomNow);
    set(el.time, t);
    el.time.classList.toggle("bomb", t === "폭탄");
  };

  // 점수판 (Tab 을 누르고 있는 동안)
  const drawBoard = () => {
    const stats = new Map((lastBoard?.players ?? []).map(([id, k, d, ping]) => [id, { k, d, ping }]));
    for (const team of ["wolf", "tiger"]) {
      const box = el.board.querySelector(`[data-team="${team}"]`);
      box.querySelector(".score").textContent = round ? String(round.score?.[team] ?? 0) : "";
      const people = (online.players ?? []).filter((p) => p.team === team);
      // 쓰러뜨린 수가 많은 차례
      people.sort((a, b) => (stats.get(b.id)?.k ?? 0) - (stats.get(a.id)?.k ?? 0) || a.id - b.id);
      box.querySelector("tbody").replaceChildren(
        ...people.map((p) => {
          const tr = document.createElement("tr");
          const s = stats.get(p.id);
          if (p.id === online.me) tr.className = "me";
          for (const v of [p.name, s ? s.k : "-", s ? s.d : "-", s?.ping != null ? s.ping : "-"]) {
            const td = document.createElement("td");
            td.textContent = String(v);
            tr.appendChild(td);
          }
          return tr;
        }),
      );
    }
  };
  const showBoard = (on) => {
    if (!el.board) return;
    if (on) drawBoard();
    el.board.hidden = !on;
    // 점수판이 떠 있는 동안 그 뒤의 라운드 끝 글자를 숨긴다 (style.css 의 body.board-open. 2026-11-10 그림에서 비쳐 겹쳐 읽혔다)
    document.body.classList.toggle("board-open", on);
  };
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Tab") return;
    e.preventDefault(); // 브라우저의 칸 옮기기
    if (e.target?.tagName === "INPUT") return;
    if (online.active) showBoard(true);
  });
  document.addEventListener("keyup", (e) => e.code === "Tab" && showBoard(false));
  addEventListener("blur", () => showBoard(false));

  return {
    // round 소식 (welcome 에 실린 것도)
    round(r) {
      round = r;
      el.bar.hidden = false;
      set(el.wolf, String(r.score?.wolf ?? 0));
      set(el.tiger, String(r.score?.tiger ?? 0));
      set(el.wolfSide, r.attack === "wolf" ? "공격" : "수비");
      set(el.tigerSide, r.attack === "tiger" ? "공격" : "수비");
      set(el.round, `${r.round}라운드`);
      set(el.phase, PHASE_WORD[r.phase] ?? "");
      el.phase.hidden = !PHASE_WORD[r.phase];
      // 폭탄 상태
      const b = bombText(r, online.me, online.team, online.nameOf);
      el.bomb.hidden = !b;
      el.bombNote.hidden = !(b && b[1]);
      el.bombState.hidden = !(b && !b[1]);
      if (b && !b[1]) set(el.bombState, b[0]);
      el.bombState.classList.toggle("planted", r.planted != null);
      // 라운드 끝 글자
      // 라운드 끝 판 (2026-11-15 5-7 둘째 지시: 위쪽에 작게 5초 떴다가 쓰러짐 글자와 폭발 빛에 가려 누가 이겼는지 몰랐다): 화면 가운데에 크게,
      // 이긴 팀과 까닭, 점수, 판의 규칙. 떠 있는 동안 쓰러짐 글자는 숨긴다 (style.css 의 body.round-ended)
      const ended = r.phase === "end" && r.result;
      el.end.hidden = !ended;
      document.body.classList.toggle("round-ended", !!ended);
      if (ended) {
        set(el.endWinner, `${TEAM_NAME[r.result.winner] ?? r.result.winner} 이김`);
        el.endWinner.dataset.team = r.result.winner;
        set(el.endReason, reasonText(r.result.reason, r.attack));
        set(el.endScore, `${r.round}라운드 끝, 이긴 라운드 ${TEAM_NAME.wolf} ${r.score?.wolf ?? 0} : ${r.score?.tiger ?? 0} ${TEAM_NAME.tiger}`);
        const swapNext = r.round === BOMB.halfRounds;
        set(el.endRule, `먼저 ${BOMB.winRounds}라운드를 이기는 팀이 판을 이긴다${swapNext ? ". 다음 라운드부터 공격과 수비가 바뀐다" : ""}`);
      }
      if (!el.board.hidden) drawBoard();
      drawWaiting();
      // 남은 시간도 소식을 받은 그 자리에서 (화면 한 장을 기다리지 않는다. 2026-11-10: 창이 뒤에 있어 장이 늦게 돌 때 상태는 '끝' 인데
      // 시간이 남아 보인 장이 있었다, harness/roundlive.mjs)
      drawClock(online.roomNow(performance.now()));
    },
    // snap 의 hits (방의 맞힘 모두): 쓰러짐은 킬 알림, 내가 맞힌 것은 피해 표시
    hits(hits, now = performance.now()) {
      for (const h of hits) {
        const [shooter, victim, part, , damage, , killed] = h;
        const weapon = h[16];
        if (killed) {
          const line = document.createElement("div");
          const team = (id) => online.players?.find((p) => p.id === id)?.team ?? "";
          if (shooter && shooter !== victim) line.append(span(online.nameOf(shooter) ?? String(shooter), `who ${team(shooter)}`), " ");
          line.append(span(weaponName(weapon), "with"), " ", span(online.nameOf(victim) ?? String(victim), `who ${team(victim)}`));
          if (part === "head") line.append(" ", span("머리", "head"));
          push(el.feed, line, FEED_MS, FEED_MAX, now);
        }
        if (shooter === online.me && weapon !== "bomb") this.damage(part, damage, now);
      }
    },
    // 같은 팀 던짐 알림 (기획서 5-9 더함): 'OO 던짐!' 과 던진 사람 이름. 같은 팀에게만 온다 (서버가 거른다)
    calls(calls, now = performance.now()) {
      for (const [by, weapon] of calls) {
        const line = document.createElement("div");
        const team = online.players?.find((p) => p.id === by)?.team ?? "";
        line.dataset.by = String(by);
        line.dataset.weapon = weapon;
        line.append(span(CALL_TEXT[weapon] ?? `${weaponName(weapon)} 던짐!`, "what"), " ", span(online.nameOf(by) ?? String(by), `who ${team}`));
        push(el.call, line, CALL_MS, CALL_MAX, now);
      }
    },
    // 피해 표시 한 줄 (사람은 서버 판정, 연습 과녁은 sim 의 hit)
    damage(part, damage, now = performance.now()) {
      if (!dmgOn) return;
      const line = document.createElement("div");
      line.append(span(PART_NAME[part] ?? part, "part"), " ", span(String(Math.round(damage)), "num"));
      push(el.dmg, line, DMG_MS, DMG_MAX, now);
    },
    // 방 사람 목록이 바뀌었다 (상대가 들어오거나 나감)
    roster() {
      drawWaiting();
      drawClock(online.roomNow(performance.now()));
    },
    setDamage(on) {
      dmgOn = on;
      if (!on) el.dmg.replaceChildren();
    },
    board(msg) {
      lastBoard = msg;
      if (!el.board.hidden) drawBoard();
    },
    // 화면 한 장마다: 남은 시간, 오래된 줄 지우기
    frame(roomNow, now) {
      drawClock(roomNow);
      expire(el.feed, now);
      expire(el.call, now);
      expire(el.dmg, now);
    },
    get damageOn() {
      return dmgOn;
    },
  };
}
