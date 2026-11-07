// 채팅 칸 (기획서 3-5): 방에 들어간 뒤 Enter 는 전체 채팅, T 는 팀 채팅을 연다. 치는 동안은 키, 단추, 휠이 게임으로 가지 않는다
// (input.js 의 inputTyping). Enter 로 보내고 Esc 로 닫는다. 받은 줄은 늘 글자로만 넣는다 (textContent, HTML 로 해석하지 않는다).
// 줄 수와 빠르기 상한은 서버가 지킨다 (shared/net/protocol.js 의 CHAT_MAX, CHAT_PER_SECOND). 화면의 시간(옅어지기)은 규칙이 아니라 꾸밈이다.

import { inputTyping } from "../input.js";

const KEEP = 8; // 보이는 줄 수
const FADE_MS = 10_000; // 이만큼 지난 줄은 옅게

// send(text, team): 서버로 보낸다. active(): 방에 들어가 있는지
export function createChat({ input, send, active }) {
  const box = document.getElementById("chat");
  const log = document.getElementById("chat-log");
  const entry = document.getElementById("chat-entry");
  const field = document.getElementById("chat-input");
  const scopeEl = document.getElementById("chat-scope");
  let open = null; // "all" | "team" | null

  function openChat(scope) {
    open = scope;
    inputTyping(input, true);
    scopeEl.textContent = scope === "team" ? "팀" : "전체";
    entry.hidden = false;
    box.classList.add("open");
    field.value = "";
    field.focus();
  }
  function closeChat() {
    if (!open) return;
    open = null;
    entry.hidden = true;
    box.classList.remove("open");
    inputTyping(input, false);
    field.blur();
  }
  // 화면을 클릭해 칸 밖으로 나가면 닫는다 (치던 글자가 갈 곳 없이 게임 키만 막히지 않게)
  field.addEventListener("blur", closeChat);

  // 게임의 키 처리(input.js, 문서의 거품 단계)보다 먼저 받는다
  document.addEventListener(
    "keydown",
    (e) => {
      if (!active()) return;
      if (open) {
        if (e.key === "Enter") {
          e.preventDefault();
          const text = field.value;
          const team = open === "team";
          closeChat();
          if (text.trim()) send(text, team);
        } else if (e.key === "Escape") closeChat();
        return;
      }
      // 다른 글자 칸(닉네임)에 치는 중이면 건드리지 않는다
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Enter" || e.code === "KeyT") {
        e.preventDefault(); // T 가 칸에 글자로 들어가지 않게
        openChat(e.key === "Enter" ? "all" : "team");
      }
    },
    true,
  );

  function add(node) {
    log.append(node);
    while (log.children.length > KEEP) log.firstElementChild.remove();
    setTimeout(() => node.classList.add("old"), FADE_MS);
  }

  return {
    show(visible) {
      box.hidden = !visible;
      if (!visible) closeChat();
    },
    // 받은 줄 { name, team, scope, text }
    line(msg) {
      const div = document.createElement("div");
      if (msg.scope === "team") {
        const s = document.createElement("span");
        s.className = "scope";
        s.textContent = "[팀] ";
        div.append(s);
      }
      const name = document.createElement("span");
      name.className = `name ${msg.team}`;
      name.textContent = msg.name;
      div.append(name, `: ${msg.text}`);
      add(div);
    },
    // 서버의 거절 같은 안내
    system(text) {
      const div = document.createElement("div");
      div.className = "system";
      div.textContent = text;
      add(div);
    },
  };
}
