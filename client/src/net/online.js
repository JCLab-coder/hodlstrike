// 같이 하기 (기획서 3-4): 닉네임, 로비(방 만들기, 방 링크로 들어가기), 방 사람 목록과 팀 고르기. 브라우저가 서버에 붙는 곳.
// 혼자 하는 연습은 그대로다: 아무것도 누르지 않고 화면을 클릭하면 서버 없이 논다.
// 서버에 붙으면 서버가 정한 시드와 시작 자리와 틱으로 내 sim 을 새로 시작하고, 틱마다 내 입력을 내 sim 에 먼저 넣고 서버에도 보낸다.
// 서버의 snap 으로 내 몸을 서버 쪽으로 맞춘다 (shared/net/predict.js, 기획서 3-6). 판정은 서버가 한다.
// 다른 사람은 snap 을 모아 두고 그리는 때마다 이어 그린다 (shared/net/interp.js). 다른 사람의 발소리는 이어 그리는 시각에 맞춰 낸다 (onStep).
// 명중 판정 (기획서 3-7): 내 공격은 이어 그린 다른 사람에 대어 맞힘을 먼저 정한다 (ev.person, shared/sim/versus.js, 판정은 서버).
// 서버가 정한 맞힘은 이어 그리는 시각이 그 방 시각에 닿을 때 내보내고(onHit, 맞은 사람 몸의 피), 내가 맞은 것은 snap 을 받은 때
// 내보낸다 (onHurt, 맞은 소리. 붉은 가장자리와 화살표, 체력은 내 판의 체력에서 화면이 그린다)
// 이름은 늘 글자로만 화면에 넣는다 (textContent). HTML 로 해석하지 않는다.

import { createConnection } from "../../../shared/net/connection.js";
import { PROTOCOL, ROOM_LIST_MS, ROOM_NAME, decodeOther, validName, wireInput } from "../../../shared/net/protocol.js";
import { createInterp } from "../../../shared/net/interp.js";
import { assignGame, createPredictor } from "../../../shared/net/predict.js";
import { createGame, setRoundRules } from "../../../shared/sim/game.js";
import { eyeHeight } from "../../../shared/sim/player.js";
import { judgeAttack, nearBodies } from "../../../shared/sim/versus.js";
import { noteDowns, shownPeople } from "../../../shared/net/downs.js";
import { createChat } from "./chat.js";

const TEAM_NAME = { wolf: "청랑", tiger: "적호" };
const CHAT_ERRORS = { chattext: "채팅은 1 ~ 120자로 보내 주세요", chatfast: "채팅을 너무 빨리 보냈습니다 (1초에 3줄까지)" };
const LEVEL_NAME = { easy: "쉬움", normal: "보통", hard: "어려움" };
const ERRORS = { nobots: "사람끼리만 고른 방입니다", nothost: "방장만 봇을 바꿀 수 있습니다", badname: "닉네임은 1 ~ 12자로 적어 주세요", noroom: "그 방이 없습니다 (사람이 없으면 1분 뒤 사라집니다)", full: "방이 꽉 찼습니다 (10명)", teamfull: "그 팀이 꽉 찼습니다 (5명)", busy: "서버에 방이 너무 많습니다", protocol: "게임을 새로 고쳐 주세요 (판이 다릅니다)", kicked: "방장이 이 방에서 내보냈습니다", nokick: "내보낼 수 없는 사람입니다", reportfast: "신고는 1분에 3건까지입니다", reportbad: "신고할 사람을 고르고 까닭을 1 ~ 80자로 적어 주세요" };
const ROOM_ERRORS = { nothost: "방장만 내보낼 수 있습니다", nokick: ERRORS.nokick, reportfast: ERRORS.reportfast, reportbad: ERRORS.reportbad };
const NICK_KEY = "hodlstrike.nick";
// 기기 표 (기획서 5-10): 처음 한 번 만든 무작위 값. 방장이 내보낸 사람을 그 방에서 막는 데만 서버가 쓴다 (찍지도, 남기지도 않는다)
const DEVICE_KEY = "hodlstrike.device";
const NOTICE_KEY = "hodlstrike.notice"; // 내보내져 첫 화면으로 돌아갈 때 보일 글
function deviceId() {
  try {
    let d = localStorage.getItem(DEVICE_KEY);
    if (!d || !/^[0-9a-f]{32}$/.test(d)) {
      d = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(DEVICE_KEY, d);
    }
    return { device: d };
  } catch {
    return {};
  }
}
// 하네스가 연 방을 열린 방 목록에서 빼는 열쇠 (서버 lobby.js 의 harnessKey). 하네스의 크롬만 sessionStorage 에 넣는다 (harness/lib.mjs).
// 사람의 브라우저에는 없으므로 아무것도 싣지 않는다
const unlisted = () => {
  try {
    const k = sessionStorage.getItem("hodlstrike.unlisted");
    return k ? { unlisted: k } : {};
  } catch {
    return {};
  }
};

// game, plan: 화면의 내 판과 평면도 (서버에 붙으면 그 판을 서버의 시드와 시작 자리로 새로 시작한다).
// onWelcome(msg): 서버가 자리를 주었다 (처음, 팀을 바꿈. 다시 붙어 돌아온 것은 resumed). onStep(재질, 자리): 다른 사람의 발소리. onShot(무기, 자리), onBurst(무기, 자리): 다른 사람의 총소리와 수류탄 터짐 (5-3).
// input: 게임의 입력 상태 (채팅을 치는 동안 게임 키를 막는다, net/chat.js)
// onHit(맞힘, 그리는 방 시각): 서버가 정한 맞힘 (protocol.js 의 hits 한 줄), onHurt(일 목록): 내가 맞아 일어난 일 (playerHit, playerDown)
// onRound(소식): 폭탄전 방의 판이 바뀌었다 (기획서 4-1, 4-2. welcome 에 실린 것도)
// onHits(맞힘 목록): snap 을 받은 때 방의 맞힘 모두 (화면 정보의 킬 알림과 피해 표시, 4-7), onBoard(소식): 점수판 (4-7)
// onRoster(사람 목록): 방 사람 목록이 바뀌었다 (기다림 판, 4-8)
// onCalls(알림 목록): 같은 팀이 수류탄을 던졌다 [[던진 사람, 종류, 방 시각]] (서버가 같은 팀에게만 보낸다, 기획서 5-9 더함). snap 을 받은 때
// 하네스 빌드: 개발 서버(?harness=1 의 길) 이거나 빌드할 때만 VITE_HARNESS=1 (harness/playlive.mjs 의 build). 배포 빌드(server/deploy/deploy.mjs)는
// 둘 다 아니어서 연습 과녁과 혼자 하는 판, 봇 없는 자유 방의 코드가 들지 않는다 (기획서 5-7)
export const HARNESS_BUILD = import.meta.env.DEV || import.meta.env.VITE_HARNESS === "1";

export function createOnline({ input, game, plan, onWelcome, onStep, onShot, onBurst, onHit, onHurt, onRound, onHits, onBoard, onRoster, onCalls }) {
  const $ = (id) => document.getElementById(id);
  const el = { panel: $("net"), lobby: $("lobby"), nick: $("nick"), make: $("make-room"), makeBomb: $("make-bomb"), quick: $("quick"), quickHint: $("quick-hint"), busy: $("busy"), retry: $("retry"), solo: $("solo"), join: $("join-room"), msg: $("net-msg"), room: $("room"), roomName: $("room-name"), link: $("room-link"), copy: $("copy-link"), roster: $("roster"), teams: [...document.querySelectorAll("#room [data-team]")] };
  const linkRoom = location.pathname.match(/^\/r\/([^/]+)\/?$/)?.[1] ?? null;
  const st = { conn: null, me: null, room: null, team: null, seq: 0, ready: false, welcomed: false, pred: null, view: createInterp(), steps: [], shots: [], bursts: [], hits: [], latest: [], nadeSnaps: [], down: new Map() };
  // 남의 수류탄 (5-5): 처음 본 내 판 틱 (구르는 모양), 그린 장 수 (하네스 기록)
  const nadeSeen = new Map();
  const q = new URLSearchParams(location.search);
  // 주소의 ?spawn= 은 그대로 싣지만 서버는 하네스가 띄울 때만 받는다 (harness/testseat.mjs, 시작 자리는 서버가 정한다).
  // 팀은 주소로 고르지 않는다 (방 안의 팀 버튼으로, 서버가 인원으로 정한다)
  const testSeat = q.get("spawn") ? { spawn: q.get("spawn") } : {};
  // 방의 판 (기획서 4-8): 첫 화면의 '폭탄전 방 만들기'(#make-bomb, 기본)와 '자유 방 만들기'(#make-room).
  // 하네스의 옛 길: 주소에 ?mode=bomb 이면 #make-room 이 폭탄전 방을 만들고 그 줄 글자도 바뀐다 (4-1 부터 하네스가 쓰는 길)
  const mode = q.get("mode") === "bomb" ? { mode: "bomb" } : {};
  if (mode.mode) {
    el.make.textContent = "폭탄전 방 만들기";
    el.makeBomb.hidden = true;
  }
  let hurtCount = 0;
  let simShown = 0;
  let judgedCount = 0;
let hitCount = 0;
  const chat = createChat({ input, active: () => st.welcomed, send: (text, team) => st.conn?.send({ t: "chat", text, team }) });

  try {
    el.nick.value = localStorage.getItem(NICK_KEY) ?? "";
  } catch {}
  // 방 링크로 들어온 사람은 '방에 들어가기', 아니면 '방 만들기'
  if (linkRoom) {
    el.make.hidden = true;
    el.makeBomb.hidden = true;
    // 친구의 방에 들어가러 온 사람에게 '아무 방이나' 는 없다 (기획서 5-11)
    if (el.quick) el.quick.hidden = true;
    if (el.quickHint) el.quickHint.hidden = true;
    el.join.hidden = false;
    if (!ROOM_NAME.test(linkRoom)) say("방 링크가 잘못되었습니다");
  }
  setNet(null);
  // 터치만 있는 기기 (기획서 5-11): 이 게임은 키보드와 마우스로 한다. 안내를 보이고 조작 판은 숨긴다 (style.css 의 body.touch)
  try {
    if (matchMedia("(hover: none) and (pointer: coarse)").matches) {
      document.body.classList.add("touch");
      $("touch-note").hidden = false;
    }
  } catch {}
  // 방장이 내보내 첫 화면으로 돌아왔다 (기획서 5-10)
  try {
    const n = sessionStorage.getItem(NOTICE_KEY);
    if (n) sessionStorage.removeItem(NOTICE_KEY), say(n);
  } catch {}

  function setNet(state) {
    if (state) document.body.dataset.net = state;
    else delete document.body.dataset.net;
  }
  function say(text) {
    el.msg.textContent = text;
  }
  function inRoomIfReady() {
    if (st.welcomed && st.ready) setNet("in-room");
  }

  // 열린 방 목록 (기획서 5-7 둘째 지시, 5-11 에서 앞당김, 규약 판 17): 첫 화면이 떠 있는 동안 ROOM_LIST_MS 마다 서버에 묻는다
  // (들어가기 전의 따로 붙은 연결, hello 없이). 줄을 누르면 그 방에 들어간다. 방에 들어가면 닫는다
  const list = { ws: null, timer: null, rooms: [] };
  const MODE_NAME = { bomb: "폭탄전", free: "자유" };
  function drawRooms(rooms) {
    list.rooms = rooms;
    const box = document.getElementById("room-list");
    const ul = document.getElementById("room-list-rows");
    box.hidden = false;
    document.getElementById("room-list-empty").hidden = rooms.length > 0;
    ul.replaceChildren(
      ...rooms.map((r) => {
        const li = document.createElement("li");
        const b = document.createElement("button");
        b.className = "item room-row";
        b.dataset.room = r.name;
        b.disabled = !r.open;
        const name = document.createElement("b");
        name.textContent = r.name;
        const round = r.mode === "bomb" && r.round ? ` ${r.round}라운드` : "";
        // 봇 칸 (5-7 셋째 지시): 봇과 함께인 방은 난이도, 사람끼리만 고른 방은 '봇 없음'
        const bots = r.botsOn ? `봇 ${LEVEL_NAME[r.level] ?? ""} ${r.bots}` : "봇 없음";
        b.append(name, ` ${MODE_NAME[r.mode] ?? r.mode}${round}, 사람 ${r.people}, ${bots}${r.open ? "" : ", 꽉 참"}`);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          if (r.open) start({ room: r.name });
        });
        li.appendChild(b);
        return li;
      }),
    );
    // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/newcomer.mjs): 받은 목록의 방 이름
    document.body.dataset.roomList = rooms.map((r) => `${r.name}:${r.mode}:${r.people}:${r.bots}:${r.botsOn ? r.level : "-"}`).join(",");
  }
  // 열린 방 목록은 배포 빌드의 첫 화면에서만 (기획서 5-7 둘째 지시). 하네스 빌드와 개발 서버, 플레이 프로그램(?play)의 페이지는
  // 서버 없이 혼자 도는 일이 많아 열지 않는다 (사람이 쓰는 배포 빌드에는 늘 서버가 있다)
  // 방장의 봇 칸: 봇과 함께인 방의 방장에게만
  // 방 사람 목록 (Esc 로 마우스를 풀면 뜨는 방 칸, 기획서 3-4, 5-10): 사람 줄마다 '신고', 방장에게는 사람 줄에 '내보내기'.
  // 봇 줄에는 어느 단추도 없다 (봇은 신고할 수 없다, 2026-11-22 5-13). 봇 이름은 서버가 이미 '봇 ' 을 앞에 붙이므로 (shared/bot/names.js 의
  // BOT_PREFIX) 뒤에 ' (봇)' 을 또 붙이지 않는다 (2026-11-22 5-13: '봇 골목대장 (봇)' 처럼 두 번 보였다)
  function drawRoster() {
    const players = st.players ?? [];
    const amHost = st.host != null && st.host === st.me;
    el.roster.replaceChildren(
      ...players.map((p) => {
        const li = document.createElement("li");
        li.dataset.team = p.team;
        li.dataset.id = p.id;
        if (p.bot) li.dataset.bot = "1";
        const label = document.createElement("span");
        label.className = "who";
        label.textContent = `${p.name}${p.id === st.me ? " (나)" : ""}, ${TEAM_NAME[p.team] ?? p.team}${p.connected || p.bot ? "" : " (끊김)"}`;
        li.append(label);
        if (p.id !== st.me) {
          if (amHost && !p.bot) li.append(rosterButton("내보내기", "kick", () => kickPlayer(p)));
          if (!p.bot) li.append(rosterButton("신고", "report", () => openReport(p)));
        }
        return li;
      }),
    );
  }
  function rosterButton(text, kind, fn) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `roster-${kind}`;
    b.textContent = text;
    b.addEventListener("click", (e) => (e.stopPropagation(), fn()));
    return b;
  }
  const kickConfirm = { id: null, at: 0 };
  function kickPlayer(p) {
    // 두 번 눌러야 내보낸다 (잘못 누르지 않게): 첫 번째는 묻기만 (3초 안에 다시 누르면 내보낸다. 화면의 실제 시간이지 규칙 시간이 아니다)
    if (kickConfirm.id !== p.id || performance.now() - kickConfirm.at > 3000) {
      Object.assign(kickConfirm, { id: p.id, at: performance.now() });
      say(`${p.name} 님을 이 방에서 내보낼까요? '내보내기' 를 한 번 더 누르면 내보냅니다`);
      return;
    }
    kickConfirm.id = null;
    st.conn?.send({ t: "kick", id: p.id });
    say(`${p.name} 님을 내보냈습니다`);
  }
  // 신고 칸 (기획서 5-10): 사람 (봇도) 이나 게임 문제, 까닭 1 ~ 80자
  const report = { box: $("report-box"), who: $("report-who"), reason: $("report-reason"), send: $("report-send"), cancel: $("report-cancel"), game: $("report-game"), to: 0 };
  function openReport(p) {
    report.to = p ? p.id : 0;
    report.who.textContent = p ? p.name : "게임 문제";
    report.box.hidden = false;
    report.reason.value = "";
    report.reason.focus();
  }
  function closeReport() {
    report.box.hidden = true;
  }
  function sendReport() {
    const reason = report.reason.value.trim();
    if (!reason) return say(ERRORS.reportbad);
    if (!st.conn?.send({ t: "report", id: report.to, reason })) say("서버에 붙어 있지 않습니다");
  }
  report.send?.addEventListener("click", (e) => (e.stopPropagation(), sendReport()));
  report.cancel?.addEventListener("click", (e) => (e.stopPropagation(), closeReport()));
  report.game?.addEventListener("click", (e) => (e.stopPropagation(), openReport(null)));
  report.reason?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) e.preventDefault(), sendReport();
    if (e.key === "Escape") closeReport();
  });

  function drawBotPanel() {
    const box = document.getElementById("bot-panel");
    if (!box) return;
    const show = !!st.bots && st.host === st.me;
    box.hidden = !show;
    if (!show) return;
    document.getElementById("bot-level-now").textContent = LEVEL_NAME[st.bots.level] ?? "";
    for (const team of ["wolf", "tiger"]) document.getElementById(`bot-${team}-n`).textContent = String(st.botFill?.[team] ?? "");
  }
  function listRooms(on) {
    if (on && (HARNESS_BUILD || new URLSearchParams(location.search).get("play"))) return;
    if (!on) {
      clearInterval(list.timer);
      list.timer = null;
      list.ws?.close();
      list.ws = null;
      document.getElementById("room-list").hidden = true;
      return;
    }
    if (list.ws) return;
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    list.ws = ws;
    const ask = () => ws.readyState === 1 && ws.send('{"t":"rooms"}');
    ws.onopen = () => {
      ask();
      list.timer = setInterval(ask, ROOM_LIST_MS);
    };
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m.t === "rooms" && Array.isArray(m.rooms)) drawRooms(m.rooms);
      } catch {}
    };
    ws.onclose = () => {
      clearInterval(list.timer);
      list.timer = null;
      if (list.ws === ws) list.ws = null;
    };
    ws.onerror = () => {};
  }

  // 다시 해 보기 (busy, 기획서 5-11): 마지막으로 보낸 곳
  let lastWhere = null;
  function start(where) {
    // 혼자 연습은 닉네임 없이도 (처음부터 그랬다). 아무 방이나 (5-11) 는 닉네임이 비었으면 '손님' 과 숫자 넷을 칸에 넣는다 (버튼 하나로)
    if (where.quick && !el.nick.value.trim()) el.nick.value = `손님${1000 + Math.floor(Math.random() * 9000)}`;
    const name = validName(el.nick.value) ?? (where.solo ? "연습" : null);
    if (!name) return say(ERRORS.badname);
    if (st.conn) return;
    lastWhere = where;
    if (el.busy) el.busy.hidden = true;
    listRooms(false);
    try {
      localStorage.setItem(NICK_KEY, name);
    } catch {}
    say("서버에 붙는 중");
    setNet("connecting");
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    // 다시 붙을 때는 같은 방으로 (연결 코드가 token 을 더 실어 같은 자리로 돌아간다)
    st.conn = createConnection({
      url,
      // tick: 화면의 지금 게임 틱 (서버가 내 판을 그 틱에서 시작해 화면의 틱을 되돌리지 않는다)
      hello: () => ({ t: "hello", protocol: PROTOCOL, name, tick: game.tick, ...deviceId(), ...testSeat, ...unlisted(), ...(st.room ? { room: st.room } : where) }),
      onMessage: (msg) => handle(msg),
      onStatus: (s, ms) => {
        if (s === "retry" && st.welcomed) say(`연결이 끊겼습니다. ${(ms / 1000).toFixed(1)}초 뒤 다시 붙습니다`);
        if (s === "open") say("");
      },
    });
  }

  function handle(msg) {
    if (msg.t === "welcome") {
      st.me = msg.id;
      st.room = msg.room;
      st.team = msg.team;
      st.welcomed = true;
      // 입력 번호는 늘기만 한다 (팀을 바꿔 새로 시작해도. 서버는 받은 것보다 큰 번호만 받는다).
      // 다시 붙어 돌아온 것은 서버가 판을 멈춰 두었으므로 그대로 잇는다 (확인되지 않은 입력은 다음 snap 에서 맞춘다)
      if (!msg.resumed || !st.pred) {
        const fresh = createGame(plan, msg.seed, msg.spawn, game.boxes);
        fresh.tick = msg.tick;
        setRoundRules(fresh, msg); // 폭탄전의 준비 멈춤, 부활 없음, 구경 (기획서 4-4. 서버의 판과 같은 값)
        assignGame(game, fresh);
        // 맞춤을 몇 장에 나눠 보인다. VITE_HARNESS_NO_SMOOTH 는 하네스가 '고치기 전' 빌드를 만들 때만 넣는다 (harness/pauselive.mjs)
        st.pred = createPredictor({ plan, welcome: msg, game, smooth: import.meta.env.VITE_HARNESS_NO_SMOOTH !== "1" });
      }
      onWelcome(msg);
      if (msg.round) onRound?.(msg.round);
      // 서버가 정한 시작 자리와 팀 (사람에게는 보이지 않는다. 배포 빌드를 쓰는 하네스가 화면만으로 자리를 알 수 있게, harness/lobby.mjs)
      document.body.dataset.spawn = msg.spawn;
      document.body.dataset.team = msg.team;
      el.lobby.hidden = true;
      el.room.hidden = false;
      el.roomName.textContent = msg.room;
      el.link.value = `${location.origin}/r/${msg.room}`;
      if (location.pathname !== `/r/${msg.room}`) history.replaceState(null, "", `/r/${msg.room}${location.search}`);
      for (const b of el.teams) b.classList.toggle("on", b.dataset.team === msg.team);
      chat.show(true);
      inRoomIfReady();
    } else if (msg.t === "roster") {
      st.players = msg.players;
      st.host = msg.host ?? null;
      st.bots = msg.bots ?? null;
      st.botFill = msg.bots ? { ...msg.bots.fill } : null;
      drawBotPanel();
      drawRoster();
      onRoster?.(msg.players);
    } else if (msg.t === "round") {
      onRound?.(msg);
    } else if (msg.t === "board") {
      onBoard?.(msg);
    } else if (msg.t === "chat") {
      chat.line(msg);
    } else if (msg.t === "wait") {
      // 봇과 함께인 방이 꽉 찼고 싸움 중이다 (기획서 5-4): 이 라운드가 끝나면 그 팀 봇과 바꿔 들어간다
      say("방이 꽉 찼습니다. 이 라운드가 끝나면 봇과 바꿔 들어갑니다");
    } else if (msg.t === "error" && CHAT_ERRORS[msg.code]) {
      chat.system(CHAT_ERRORS[msg.code]);
    } else if (msg.t === "reported") {
      // 신고를 받았다 (기획서 5-10): 칸을 닫고 받았다는 글
      closeReport();
      say("신고를 받았습니다. 운영자가 읽습니다");
      chat.system("신고를 받았습니다");
    } else if (msg.t === "kicked") {
      // 방장이 내보냈다 (기획서 5-10): 다시 붙지 않고 첫 화면으로 (그 방에는 다시 못 들어간다)
      try {
        sessionStorage.setItem(NOTICE_KEY, ERRORS.kicked);
      } catch {}
      st.conn?.close();
      st.conn = null;
      location.replace("/");
    } else if (msg.t === "error" && st.welcomed && ROOM_ERRORS[msg.code]) {
      say(ROOM_ERRORS[msg.code]);
    } else if (msg.t === "snap") {
      const r = st.pred?.onSnap(msg);
      st.view.push(msg, performance.now());
      // 받은 쓰러짐 (기획서 5-7, shared/net/downs.js): 이어 그린 장에서 아직 서 있어도 먼저 맞히지 않는다
      noteDowns(st.down, msg);
      st.snapRt = msg.rt;
      st.snapAt = performance.now();
      // 배포 빌드의 하네스가 읽는 기록: 서버의 상태 지문과 내 확인된 판을 견준 수와 다른 수 (harness/enginesync.mjs, 사람에게는 보이지 않는다)
      if (st.pred && (st.pred.stats.digestChecked % 30 === 0 || st.pred.stats.serverMismatch !== simShown)) {
        simShown = st.pred.stats.serverMismatch;
        document.body.dataset.simCheck = `${st.pred.stats.digestChecked}:${simShown}`;
      }
      // 내 판을 막을 다른 사람의 몸은 받은 가장 새 자리로 (이어 그린 자리는 늦춤만큼 옛 자리다, 기획서 3-7)
      st.latest = (msg.others ?? []).map(decodeOther);
      // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/netshots.mjs): 내 공격마다 서버가 돌려준 판정의 수
      if (msg.judged?.length) document.body.dataset.judged = String((judgedCount += msg.judged.length));
      st.steps.push(...(msg.steps ?? []));
      // 남의 총소리와 수류탄 터짐 (기획서 5-3): 발소리처럼 이어 그리는 시각에 낸다
      st.shots.push(...(msg.shots ?? []));
      st.bursts.push(...(msg.bursts ?? []));
      // 남의 수류탄 (5-5, 규약 판 15): 받은 snap 마다 자리를 쥐고 이어 그리는 시각에 맞춰 그린다 (없는 snap 도 '없음' 으로 쥔다)
      st.nadeSnaps.push({ rt: msg.rt, list: msg.nades ?? [] });
      if (st.nadeSnaps.length > 40) st.nadeSnaps.shift();
      // 다른 사람이 맞은 것은 이어 그리는 시각에 (내가 맞은 것은 내 화면이 맞은 사람이다)
      st.hits.push(...(msg.hits ?? []).filter((h) => h[1] !== st.me));
      if (msg.hits?.length) onHits?.(msg.hits);
      if (msg.calls?.length) onCalls?.(msg.calls);
      if (r?.external.length) {
        onHurt?.(r.external);
        // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/hitlive.mjs): 맞은 일을 받은 수와 그 snap 의 방 시각
        hurtCount += 1;
        document.body.dataset.hurtGot = `${hurtCount}:${msg.rt}`;
      }
    } else if (msg.t === "error") {
      // 붐빔 (5-9 의 문턱, 기획서 5-11): 멈춘 화면이 아니라 메뉴 판의 알림과 '다시 해 보기' (열린 방 목록은 그대로 돈다)
      const busy = msg.code === "busy" && !st.welcomed && el.busy;
      if (busy) (el.busy.hidden = false), say("");
      else say(ERRORS[msg.code] ?? msg.reason ?? "서버가 거절했습니다");
      // 자리를 받기 전에 거절되면 연결을 닫고 로비로 돌아간다
      if (!st.welcomed) {
        st.conn?.close();
        st.conn = null;
        setNet("error");
        listRooms(true);
      }
    }
  }

  // 페이지를 닫거나 떠나면 나가기다 (기획서 3-9): bye 를 보내 서버가 끊김으로 세지 않고 자리를 바로 비우게 한다. 다시 붙기용 token 은
  // 메모리에만 있어 페이지를 닫은 뒤에는 어차피 같은 자리로 돌아올 수 없다 (자리를 30초 비워 두는 것은 망이 끊겼을 때를 위한 것)
  addEventListener("pagehide", () => st.conn?.close());
  // 배포 빌드의 자유 방은 봇과 함께 (기획서 5-7, 사람이 모자란 팀을 서버가 봇으로 채운다). 하네스 빌드(빌드할 때만 VITE_HARNESS=1)와 개발
  // 서버는 봇 없이 (3단계의 자유 방 검사들이 두 창 사이만 잰다). 하네스의 옛 길: 주소에 ?bots=0 이면 배포 빌드의 자유 방도 봇 없이
  // (harness/https.mjs 가 서울 배포본의 두 창을 봇 없는 자유 방의 같은 시작 자리에 세운다. 사람이 누르는 길은 그대로)
  const noBots = q.get("bots") === "0";
  // 봇 고르기 (5-7 셋째 지시): 첫 화면의 칸 (넣음, 팀마다 몇 명까지, 난이도). 넣지 않으면 사람끼리만
  const botPick = () => (document.getElementById("bot-on")?.checked === false ? null : { fill: Number(document.getElementById("bot-fill")?.value ?? 5), level: document.getElementById("bot-level")?.value ?? "normal" });
  el.make.addEventListener("click", () => {
    const b = mode.mode || HARNESS_BUILD || noBots ? null : botPick();
    start({ create: true, ...mode, ...(b ? { bots: b } : {}) });
  });
  // 첫 화면의 폭탄전 방은 봇과 함께 (기획서 5-4): 사람이 모자란 팀을 서버가 봇으로 채운다. 하네스의 옛 길(#make-room 과 ?mode=bomb)은 봇이 없다
  el.makeBomb.addEventListener("click", () => {
    const b = botPick();
    start({ create: true, mode: "bomb", ...(b ? { bots: b } : {}) });
  });
  // 방장의 봇 칸: 누르면 팀마다 채울 수를 하나 더하거나 뺀다 (서버가 준비 동안 바로, 싸움 중이면 다음 준비에)
  for (const team of ["wolf", "tiger"])
    for (const [dir, d] of [["minus", -1], ["plus", 1]])
      document.getElementById(`bot-${team}-${dir}`)?.addEventListener("click", (e) => {
        e.stopPropagation();
        const now = st.botFill?.[team] ?? 5;
        const fill = Math.max(1, Math.min(5, now + d));
        st.botFill = { ...st.botFill, [team]: fill };
        st.conn?.send({ t: "bots", team, fill });
        drawBotPanel();
      });
  el.join.addEventListener("click", () => linkRoom && ROOM_NAME.test(linkRoom) && start({ room: linkRoom }));
  // 아무 방이나 들어가기 (기획서 5-11): 서버가 빈자리 있는 사람 방을 고르고, 없으면 봇과 새 폭탄전 방을 연다
  el.quick?.addEventListener("click", (e) => (e.stopPropagation(), start({ quick: true })));
  el.retry?.addEventListener("click", (e) => (e.stopPropagation(), start(lastWhere ?? { quick: true })));
  // 닉네임 칸의 Enter: 링크로 왔으면 들어가기, 아니면 아무 방이나 (2026-11-22 5-11: 4-8 에서는 폭탄전 방 만들기였다. 처음 온 사람이 할 일은
  // 방을 만드는 것이 아니라 싸움에 들어가는 것). 하네스의 옛 길(?mode=bomb)은 그대로 #make-room
  el.nick.addEventListener("keydown", (e) => e.key === "Enter" && (linkRoom ? el.join : mode.mode ? el.make : el.quick ?? el.makeBomb).click());
  el.copy.addEventListener("click", () => {
    el.link.select();
    navigator.clipboard?.writeText(el.link.value).catch(() => {});
  });
  for (const b of el.teams) b.addEventListener("click", () => st.conn?.send({ t: "team", team: b.dataset.team }));

  return {
    get active() {
      return st.welcomed;
    },
    // 서버에 붙는 중이거나 방에 있다
    get started() {
      return !!st.conn;
    },
    // 혼자 연습 (기획서 5-7, 배포 빌드): 서버에 혼자만 들어가는 연습 방을 열고 상대 팀은 봇 다섯
    practice() {
      // 첫 화면에서 고른 난이도로 (5-7 셋째 지시). 혼자 연습은 상대가 있어야 하므로 '봇 넣기' 를 꺼도 봇은 들어온다
      start({ create: true, mode: "free", bots: { fill: 5, level: document.getElementById("bot-level")?.value ?? "normal" }, solo: true });
    },
    // 재료를 다 불러와 게임 화면을 그리기 시작했다
    ready() {
      st.ready = true;
      inRoomIfReady();
      if (!st.conn) listRooms(true);
    },
    // 이번 틱의 입력: 방에 있으면 내 sim 에 먼저 넣고(그 틱의 일을 돌려준다) 서버에도 보낸다. 방에 없으면 null
    step(tickInput) {
      if (!st.welcomed || !st.pred) return null;
      // 이 입력을 만들 때 보고 있던 장: 마지막으로 그린 장의 이어 그린 다른 사람 (렉 보정, 기획서 5-6). 아직 그린 장이 없으면 지금 이어 그린 것
      const s = st.drawn ?? st.view.sample(performance.now());
      // 내 몸을 막는 다른 사람의 몸도 그 장의 자리로 (기획서 5-9 의 (나)): 서버가 이 입력의 vt 로 같은 자리를 만들어 막는다
      const events = st.pred.local(st.seq, tickInput, nearBodies(game.player, s ? [...s.others.values()] : []));
      // 내 공격: 그 장의 다른 사람에 대어 맞힘을 먼저 정한다 (화면의 맞힘 표시. 판정은 서버가 같은 장의 자리로 되돌려 해서 돌려준다)
      for (const ev of events) {
        if (ev.type !== "shot" && ev.type !== "swing" && ev.type !== "stab") continue;
        ev.person = judgeAttack(ev, shownPeople(s, st.down), game.boxes);
      }
      // vt: 그 장이 그린 자리의 방 시각 (늦춤을 다 써 마지막 snap 에 세워 두었으면 그 snap 의 방 시각)
      st.conn?.send({ t: "input", seq: st.seq, input: wireInput(tickInput), ...(s ? { vt: s.at } : {}) });
      st.seq += 1;
      return events;
    },
    // 그리는 때(now, ms)의 다른 사람들 (이어 그린 자리). 그 시각까지 난 다른 사람의 발소리를 낸다
    others(now) {
      const s = st.view.sample(now);
      if (!s) return [];
      st.sampleRt = s.rt;
      st.drawn = s; // 이 장에 그린 다른 사람 (다음 틱의 입력이 '보고 쏜 장' 으로 서버에 알린다, 렉 보정)
      while (st.steps.length && st.steps[0][5] <= s.rt) {
        const [, material, x, y, z] = st.steps.shift();
        onStep?.(material, [x, y, z]);
      }
      while (st.shots.length && st.shots[0][5] <= s.rt) {
        const [, weapon, x, y, z] = st.shots.shift();
        onShot?.(weapon, [x, y, z]);
      }
      while (st.bursts.length && st.bursts[0][5] <= s.rt) {
        const [, weapon, x, y, z] = st.bursts.shift();
        onBurst?.(weapon, [x, y, z]);
      }
      while (st.hits.length && st.hits[0][7] <= s.rt) {
        const h = st.hits.shift();
        onHit?.(h, s.rt);
        // 배포 빌드의 하네스가 읽는 기록: 그린 맞힘의 수, 맞은 사람, 판정의 방 시각, 그린 장의 이어 그리는 방 시각, 내 눈에서 맞은 점까지 (m)
        hitCount += 1;
        const p = game.player;
        const dist = Math.hypot(h[10] - p.x, h[11] - p.y, h[12] - (p.z + eyeHeight(p)));
        document.body.dataset.hitShown = `${hitCount}:${h[1]}:${h[7]}:${s.rt.toFixed(3)}:${dist.toFixed(2)}`;
      }
      return [...s.others.values()];
    },
    // 남이 던진 수류탄을 마지막으로 이어 그린 방 시각(others 를 부른 장)에 맞춰 (5-5). tick: 내 판 틱 (구르는 모양)
    nades(tick) {
      const rt = st.sampleRt;
      const snaps = st.nadeSnaps;
      if (rt == null || !snaps.length) return [];
      let i = snaps.length - 1;
      while (i > 0 && snaps[i].rt > rt) i--;
      const a = snaps[i];
      if (a.rt > rt) return [];
      const b = snaps[i + 1] ?? null;
      const u = b ? Math.min(1, Math.max(0, (rt - a.rt) / (b.rt - a.rt || 1))) : 0;
      const out = [];
      for (const n of a.list) {
        const id = `o${n[0]}:${n[1]}`;
        const m = b?.list.find((x) => x[0] === n[0] && x[1] === n[1]);
        const at = m ? [0, 1, 2].map((k) => n[3 + k] + (m[3 + k] - n[3 + k]) * u) : [n[3], n[4], n[5]];
        let seen = nadeSeen.get(id);
        if (!seen) nadeSeen.set(id, (seen = { tick, type: n[2], frames: 0, first: rt, last: rt }));
        seen.frames += 1;
        seen.last = rt;
        out.push({ id, type: n[2], x: at[0], y: at[1], z: at[2], resting: !!n[6], thrownTick: seen.tick });
      }
      // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/netnades.mjs): 그린 남의 수류탄마다 '번호:종류:장 수:처음 방 시각:마지막 방 시각'
      if (out.length) {
        if (nadeSeen.size > 30) nadeSeen.delete(nadeSeen.keys().next().value);
        document.body.dataset.nades = [...nadeSeen].map(([k, v]) => `${k}:${v.type}:${v.frames}:${v.first.toFixed(1)}:${v.last.toFixed(1)}`).join(",");
      }
      return out;
    },
    stats: () => st.pred?.stats ?? null,
    // 무기 고르기 (기획서 4-6): 서버가 준비일 때만 받는다
    pick: (weapon) => st.conn?.send({ t: "pick", weapon }),
    // 구경하는 사람 (기획서 5-8): 서버가 snap 의 상대 자리를 그 사람의 눈으로 거른다. 내려다보면 null
    watch: (id) => st.conn?.send({ t: "watch", id }),
    get me() {
      return st.me;
    },
    get team() {
      return st.team;
    },
    // 방 사람 목록 [{ id, name, team, connected }] (점수판, 킬 알림의 팀 색)
    get players() {
      return st.players ?? [];
    },
    // 받은 쓰러짐의 방 시각 (방의 맞힘, shared/net/downs.js). 다시 태어났거나 모르면 null. 다른 사람의 쓰러진 몸 그림이 쓴다 (view/peers.js)
    downAt: (id) => st.down.get(id) ?? null,
    // 마지막으로 이어 그린 방 시각 (others 를 부른 장의, 구경 시점 기록용)
    get sampleRt() {
      return st.sampleRt ?? null;
    },
    // 방 사람 목록의 닉네임 (구경 화면 글자, 글자로만 넣는다)
    nameOf: (id) => st.players?.find((p) => p.id === id)?.name ?? null,
    // 지금 방 시각 (틱, 소수): 받은 가장 새 snap 의 방 시각에서 실제 시간만큼 나아간 값. 소리의 때를 맞추는 데만 쓴다 (규칙은 서버의 틱)
    roomNow: (now) => (st.snapRt == null ? null : st.snapRt + ((now - st.snapAt) / 1000) * 60),
    // 다른 사람의 받은 가장 새 자리 [x, y, z] (없으면 null)
    latestOf: (id) => {
      const o = st.latest.find((p) => p.id === id);
      return o ? [o.x, o.y, o.z] : null;
    },
    // 내 몸을 서버 쪽으로 맞춘 것을 몇 장에 나눠 보이는 덧값 [x, y, z] (방에 없으면 null)
    viewOffset: () => (st.welcomed && st.pred ? st.pred.viewOffset() : null),
    show(visible) {
      el.panel.hidden = !visible;
    },
  };
}
