// 처음 온 사람의 길잡이 (기획서 5-7 둘째 지시의 (라) ~ (바), 꾸밈 기준은 docs/화풍.md 2.7):
//  - 지점 표시: 폭탄전의 준비와 싸움 동안 (설치 전) 두 지점(장터, 우물터)의 이름과 거리를 그 자리 위에. 화면 밖이면 화면 끝에 그쪽으로.
//    설치되면 폭탄 표시 하나, 공격팀에게는 떨어진 폭탄도
//  - 설치와 해체 안내: 폭탄 주인이 지점 안에 서 있으면 'E 를 누르고 있으면 설치', 설치된 폭탄 가까이(해체 거리) 수비에게 'E 를 누르고 있으면 해체'
//  - 진행 막대: 내가 설치하거나 해체하는 동안 (받은 round 소식의 시작 틱과 방 시각으로 셈한다)
//  - 준비의 할 일: 내 팀의 할 일 한 줄과 판의 규칙 (먼저 winRounds 라운드, halfRounds 뒤 공수 바뀜), 지난 라운드 결과 한 줄
//  - 공수 바뀜 알림: halfRounds + 1 라운드의 준비 동안 화면 가운데에
//  - 지점 이름 (5-7 셋째 지시): 산 몸으로 지점 네모 안에 서 있으면 화면 위쪽에 '지금 자리: 우물터'
//  - 내 쓰러뜨림 칸: 킬 알림(서버가 정한 맞힘)으로 바로 올리고, 폭탄전의 점수판(board, 1초마다)이 오면 그 값으로 맞춘다
// 판정과 규칙은 서버와 shared 가 한다. 여기는 받은 소식을 그리기만 한다. 글자는 textContent 로만.

import * as THREE from "three";

import { BOMB, ruleTicks } from "../../../shared/rules.js";
import { siteAt } from "../../../shared/sim/bomb.js";
import { reasonText } from "./hud.js";

const TEAM_NAME = { wolf: "청랑", tiger: "적호" };
const MARK_Z = 1.2; // 지점 표시를 띄울 높이 (m, 바닥에서)
const EDGE = 0.06; // 화면 밖 표시를 둘 자리: 화면 끝에서 이만큼 (너비, 높이의 몫)

export function taskText(side) {
  return side === "attack" ? "공격: 폭탄을 장터나 우물터에 가져가 E 를 누르고 있어 설치" : "수비: 장터와 우물터를 지키고, 설치되면 폭탄 앞에서 E 를 누르고 있어 해체";
}
export const RULE_TEXT = `먼저 ${BOMB.winRounds}라운드를 이기는 팀이 판을 이긴다. ${BOMB.halfRounds}라운드 뒤 공격과 수비가 바뀐다`;

// online: net/online.js, plan: 평면도, camera: 세상 카메라, me(): { x, y, z, dead } 내 판의 몸
export function createGuide({ online, plan, camera, me }) {
  const $ = (id) => document.getElementById(id);
  const el = {
    marks: $("marks"),
    hint: $("use-hint"),
    prog: $("use-progress"),
    progLabel: $("use-progress-label"),
    progBar: $("use-progress-bar"),
    task: $("task"),
    taskLast: $("task-last"),
    taskLine: $("task-line"),
    taskRule: $("task-rule"),
    swap: $("swap"),
    swapSide: $("swap-side"),
    kills: $("kills"),
    waiting: $("waiting"),
    siteHere: $("site-here"),
  };
  const sites = plan.sites ?? [];
  // 지점 표시가 비켜 갈 화면 정보 칸
  const avoid = ["mystat", "roundbar", "bomb-status", "site-here", "task", "hud", "killfeed", "use-hint", "use-progress", "chat", "round-end", "swap", "dmg", "spectate", "down"];
  const mark = new Map(); // 표시 id → 요소
  const v = new THREE.Vector3();
  let round = null;
  let last = null; // 지난 라운드의 결과 { round, winner, reason, attack }
  let kills = 0;
  let roomName = null;
  const set = (e, text) => {
    if (e && e.textContent !== text) e.textContent = text;
  };
  const markEl = (id, name, kind) => {
    let e = mark.get(id);
    if (!e) {
      e = document.createElement("div");
      e.className = `mark ${kind}`;
      e.dataset.id = id;
      const b = document.createElement("b");
      b.textContent = name;
      const s = document.createElement("span");
      s.className = "dist";
      e.append(b, " ", s);
      el.marks.appendChild(e);
      mark.set(id, e);
    }
    return e;
  };

  // 표시 하나를 세상 자리 [x, y, z] 에 둔다. 화면 밖(뒤 포함)이면 화면 끝에 그쪽으로
  const place = (e, at, distM) => {
    const W = innerWidth;
    const H = innerHeight;
    v.set(at[0], at[2], -at[1]).project(camera);
    // 카메라 뒤면 project 가 뒤집혀 나온다: 카메라가 보는 쪽과의 사이각으로 가른다
    const dir = new THREE.Vector3(at[0], at[2], -at[1]).sub(camera.position);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const behind = dir.dot(fwd) <= 0;
    let x = (v.x * 0.5 + 0.5) * W;
    let y = (-v.y * 0.5 + 0.5) * H;
    let edge = behind || v.x < -1 || v.x > 1 || v.y < -1 || v.y > 1;
    if (edge) {
      // 화면 가운데에서 그쪽으로 (뒤면 반대로 뒤집어) 화면 끝 네모에 붙인다
      let dx = v.x;
      let dy = -v.y;
      if (behind) (dx = -dx), (dy = -dy);
      if (behind && Math.abs(dx) < 1e-3) dx = 1e-3;
      const m = Math.max(Math.abs(dx) / (0.5 - EDGE), Math.abs(dy) / (0.5 - EDGE)) * 2;
      x = (dx / m + 0.5) * W;
      y = (dy / m + 0.5) * H;
    }
    set(e.querySelector(".dist"), `${Math.round(distM)}m`);
    e.hidden = false;
    // 화면 정보 칸과 겹치면 위아래로 비킨다 (표시가 가리키는 자리는 data-screen 에 그대로 둔다. 하네스는 비키지 않은 장만 견준다)
    const w = e.offsetWidth;
    const h = e.offsetHeight;
    let top = y - h / 2;
    let moved = false;
    for (let pass = 0; pass < 3; pass++) {
      const hit = avoid.map((id) => document.getElementById(id)).find((o) => {
        // (fixed 요소는 offsetParent 가 늘 비어 있어 보이는지는 checkVisibility 로 가른다)
        if (!o || o.hidden || !(o.checkVisibility ? o.checkVisibility() : o.getClientRects().length)) return false;
        const r = o.getBoundingClientRect();
        return r.width > 0 && x + w / 2 > r.left - 4 && x - w / 2 < r.right + 4 && top + h > r.top - 4 && top < r.bottom + 4;
      });
      if (!hit) break;
      const r = hit.getBoundingClientRect();
      top = top + h / 2 < (r.top + r.bottom) / 2 ? r.top - h - 6 : r.bottom + 6;
      moved = true;
    }
    e.style.transform = `translate(${(x - w / 2).toFixed(1)}px, ${top.toFixed(1)}px)`;
    e.classList.toggle("edge", edge);
    e.dataset.screen = `${x.toFixed(1)}:${y.toFixed(1)}:${edge ? 1 : 0}:${moved ? 1 : 0}`;
  };

  return {
    round(r) {
      if (r.phase === "end" && r.result) last = { round: r.round, since: r.since, ...r.result, attack: r.attack };
      // 새 판 (1라운드 준비): 지난 라운드와 쓰러뜨림을 새로
      if (r.round === 1 && r.phase === "prep") (last = null), (kills = 0);
      round = r;
    },
    // 서버가 정한 맞힘 (snap 의 hits): 내가 상대를 쓰러뜨렸으면 바로 하나 올린다 (폭탄전은 1초마다 오는 점수판이 바로잡는다)
    hits(hits) {
      for (const h of hits) {
        const [shooter, victim, , , , , killed] = h;
        if (!killed || shooter !== online.me || victim === online.me) continue;
        const vt = online.players?.find((p) => p.id === victim)?.team;
        if (vt && vt === online.team) continue;
        kills += 1;
      }
    },
    board(msg) {
      const mine = (msg.players ?? []).find((p) => p[0] === online.me);
      if (mine) kills = mine[1];
    },
    welcome(msg) {
      // 방을 바꾸었거나 새로 들어왔다 (폭탄전은 라운드의 준비마다 새 welcome 이 오므로 방 이름으로 가른다)
      if (msg.room !== roomName) (kills = 0), (last = null), (round = msg.round ?? null), (roomName = msg.room);
    },
    frame(roomNow) {
      const active = online.active;
      set(el.kills, String(kills));
      const r = active ? round : null;
      const bombRoom = !!r;
      const live = bombRoom && (r.phase === "prep" || r.phase === "fight");
      const side = r ? (online.team === r.attack ? "attack" : "defend") : null;
      const p = me();
      // 설치와 해체 안내, 진행 막대
      let hint = "";
      let prog = null;
      if (live && r.phase === "fight" && !p.dead && !r.result) {
        const b = r.bomb ?? {};
        if (r.planted == null && side === "attack" && b.carrier === online.me && siteAt(sites, p.x, p.y) !== null) hint = "E 를 누르고 있으면 설치";
        if (r.planted == null && b.planting?.id === online.me) prog = ["설치 중", (roomNow - b.planting.since) / ruleTicks("plantSeconds")];
        if (r.planted != null && side === "defend" && b.at && Math.hypot(b.at[0] - p.x, b.at[1] - p.y) <= BOMB.defuseReach) hint = "E 를 누르고 있으면 해체";
        if (r.planted != null && b.defusing?.id === online.me) prog = ["해체 중", (roomNow - b.defusing.since) / ruleTicks("defuseSeconds")];
      }
      if (prog) hint = "";
      // 지점 이름: 라운드가 있는 방에서 산 몸이 지점 네모 안에 서 있으면
      const here = bombRoom && !p.dead ? siteAt(sites, p.x, p.y) : null;
      const hereName = here ? sites.find((s) => s.id === here)?.name ?? "" : "";
      set(el.siteHere, hereName ? `지금 자리: ${hereName}` : "");
      if (el.siteHere) el.siteHere.hidden = !hereName;
      set(el.hint, hint);
      el.hint.hidden = !hint;
      el.prog.hidden = !prog;
      if (prog) {
        const f = Math.max(0, Math.min(1, roomNow == null ? 0 : prog[1]));
        set(el.progLabel, `${prog[0]} ${Math.floor(f * 100)}%`);
        el.progBar.style.width = `${(f * 100).toFixed(1)}%`;
        el.prog.dataset.value = (f * 100).toFixed(1);
      }

      // 준비의 할 일과 규칙, 지난 라운드
      // 기다림 판(상대가 없는 준비, 4-8)이 떠 있으면 그것만
      const prep = bombRoom && r.phase === "prep" && !!el.waiting?.hidden;
      el.task.hidden = !prep;
      if (prep) {
        set(el.taskLine, taskText(side));
        set(el.taskRule, RULE_TEXT);
        const lastLine = last && last.round === r.round - 1 ? `지난 라운드: ${TEAM_NAME[last.winner] ?? last.winner} 이김, ${reasonText(last.reason, last.attack)}` : "";
        set(el.taskLast, lastLine);
        el.taskLast.hidden = !lastLine;
      }
      // 공수 바뀜 알림 (halfRounds 뒤 첫 준비)
      const swap = bombRoom && r.phase === "prep" && r.round === BOMB.halfRounds + 1;
      el.swap.hidden = !swap;
      if (swap) set(el.swapSide, `이제 ${TEAM_NAME[online.team] ?? ""} ${side === "attack" ? "공격" : "수비"}: ${taskText(side).replace(/^[^:]+: /, "")}`);
      document.body.classList.toggle("swapping", swap);
      // 지점 표시 (다른 칸을 모두 그린 뒤에 비킨다)
      const shown = new Set();
      // 쓰러져 구경하는 동안은 숨긴다 (카메라가 다른 사람의 눈이라 거리가 내 몸과 맞지 않는다)
      if (live && !p.dead && r.planted == null) {
        for (const s of sites) {
          const c = [(s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2];
          const e = markEl(`site-${s.id}`, s.name, "site");
          place(e, [c[0], c[1], MARK_Z], Math.hypot(c[0] - p.x, c[1] - p.y));
          shown.add(e);
        }
        const dropped = r.bomb?.dropped?.at;
        if (side === "attack" && dropped) {
          const e = markEl("dropped", "폭탄", "bomb");
          place(e, [dropped[0], dropped[1], (dropped[2] ?? 0) + 0.6], Math.hypot(dropped[0] - p.x, dropped[1] - p.y));
          shown.add(e);
        }
      }
      if (live && !p.dead && r.planted != null && r.bomb?.at) {
        const a = r.bomb.at;
        const e = markEl("planted", "폭탄", "bomb");
        place(e, [a[0], a[1], (a[2] ?? 0) + 0.6], Math.hypot(a[0] - p.x, a[1] - p.y));
        shown.add(e);
      }
      for (const e of mark.values()) if (!shown.has(e)) e.hidden = true;

    },
    get kills() {
      return kills;
    },
  };
}
