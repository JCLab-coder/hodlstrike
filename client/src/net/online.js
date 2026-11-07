// 같이 하기 (기획서 3-4): 닉네임, 로비(방 만들기, 방 링크로 들어가기), 방 사람 목록과 팀 고르기. 브라우저가 서버에 붙는 곳.
// 혼자 하는 연습은 그대로다: 아무것도 누르지 않고 화면을 클릭하면 서버 없이 논다.
// 서버에 붙으면 서버가 정한 시드와 시작 자리로 내 sim 을 새로 시작하고(onWelcome), 틱마다 내 입력을 보낸다. 판정은 서버가 한다.
// 다른 사람은 서버가 틱마다 보내 주는 자리에 서 있는 군인으로 그린다 (onOthers). 이어 그리기와 걷는 동작은 3-6.
// 이름은 늘 글자로만 화면에 넣는다 (textContent). HTML 로 해석하지 않는다.

import { createConnection } from "../../../shared/net/connection.js";
import { PROTOCOL, ROOM_NAME, validName, wireInput } from "../../../shared/net/protocol.js";
import { createChat } from "./chat.js";

const TEAM_NAME = { wolf: "청랑", tiger: "적호" };
const CHAT_ERRORS = { chattext: "채팅은 1 ~ 120자로 보내 주세요", chatfast: "채팅을 너무 빨리 보냈습니다 (1초에 3줄까지)" };
const ERRORS = { badname: "닉네임은 1 ~ 12자로 적어 주세요", noroom: "그 방이 없습니다 (사람이 없으면 1분 뒤 사라집니다)", full: "방이 꽉 찼습니다 (10명)", teamfull: "그 팀이 꽉 찼습니다 (5명)", busy: "서버에 방이 너무 많습니다", protocol: "게임을 새로 고쳐 주세요 (판이 다릅니다)" };
const NICK_KEY = "hodlstrike.nick";

// onWelcome(msg): 서버가 자리를 주었다 (처음, 팀을 바꿈. 다시 붙어 돌아온 것은 resumed). onOthers(others, tick): 같은 방 다른 사람의 자리.
// input: 게임의 입력 상태 (채팅을 치는 동안 게임 키를 막는다, net/chat.js)
export function createOnline({ input, onWelcome, onOthers }) {
  const $ = (id) => document.getElementById(id);
  const el = { panel: $("net"), lobby: $("lobby"), nick: $("nick"), make: $("make-room"), join: $("join-room"), msg: $("net-msg"), room: $("room"), roomName: $("room-name"), link: $("room-link"), copy: $("copy-link"), roster: $("roster"), teams: [...document.querySelectorAll("#room [data-team]")] };
  const linkRoom = location.pathname.match(/^\/r\/([^/]+)\/?$/)?.[1] ?? null;
  const st = { conn: null, me: null, room: null, team: null, seq: 0, ready: false, welcomed: false };
  const chat = createChat({ input, active: () => st.welcomed, send: (text, team) => st.conn?.send({ t: "chat", text, team }) });

  try {
    el.nick.value = localStorage.getItem(NICK_KEY) ?? "";
  } catch {}
  // 방 링크로 들어온 사람은 '방에 들어가기', 아니면 '방 만들기'
  if (linkRoom) {
    el.make.hidden = true;
    el.join.hidden = false;
    if (!ROOM_NAME.test(linkRoom)) say("방 링크가 잘못되었습니다");
  }
  setNet(null);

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

  function start(where) {
    const name = validName(el.nick.value);
    if (!name) return say(ERRORS.badname);
    if (st.conn) return;
    try {
      localStorage.setItem(NICK_KEY, name);
    } catch {}
    say("서버에 붙는 중");
    setNet("connecting");
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    // 다시 붙을 때는 같은 방으로 (연결 코드가 token 을 더 실어 같은 자리로 돌아간다)
    st.conn = createConnection({
      url,
      hello: () => ({ t: "hello", protocol: PROTOCOL, name, ...(st.room ? { room: st.room } : where) }),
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
      // 입력 번호는 늘기만 한다 (팀을 바꿔 새로 시작해도. 서버는 받은 것보다 큰 번호만 받는다)
      onWelcome(msg);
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
      el.roster.replaceChildren(
        ...msg.players.map((p) => {
          const li = document.createElement("li");
          li.dataset.team = p.team;
          li.textContent = `${p.name}${p.id === st.me ? " (나)" : ""}, ${TEAM_NAME[p.team] ?? p.team}${p.connected ? "" : " (끊김)"}`;
          return li;
        }),
      );
    } else if (msg.t === "chat") {
      chat.line(msg);
    } else if (msg.t === "error" && CHAT_ERRORS[msg.code]) {
      chat.system(CHAT_ERRORS[msg.code]);
    } else if (msg.t === "tick") {
      onOthers(msg.others ?? [], msg.tick);
    } else if (msg.t === "error") {
      say(ERRORS[msg.code] ?? msg.reason ?? "서버가 거절했습니다");
      // 자리를 받기 전에 거절되면 연결을 닫고 로비로 돌아간다
      if (!st.welcomed) {
        st.conn?.close();
        st.conn = null;
        setNet("error");
      }
    }
  }

  el.make.addEventListener("click", () => start({ create: true }));
  el.join.addEventListener("click", () => linkRoom && ROOM_NAME.test(linkRoom) && start({ room: linkRoom }));
  el.nick.addEventListener("keydown", (e) => e.key === "Enter" && (linkRoom ? el.join : el.make).click());
  el.copy.addEventListener("click", () => {
    el.link.select();
    navigator.clipboard?.writeText(el.link.value).catch(() => {});
  });
  for (const b of el.teams) b.addEventListener("click", () => st.conn?.send({ t: "team", team: b.dataset.team }));

  return {
    get active() {
      return st.welcomed;
    },
    // 재료를 다 불러와 게임 화면을 그리기 시작했다
    ready() {
      st.ready = true;
      inRoomIfReady();
    },
    // 이번 틱에 sim 에 넣은 입력을 서버에도 보낸다 (판정은 서버가 한다)
    sendInput(input) {
      if (st.welcomed && st.conn?.send({ t: "input", seq: st.seq, input: wireInput(input) })) st.seq += 1;
    },
    show(visible) {
      el.panel.hidden = !visible;
    },
  };
}
