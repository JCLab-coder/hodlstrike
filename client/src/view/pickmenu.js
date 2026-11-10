// 무기 고르기 메뉴 (기획서 4-6). 폭탄전 방의 준비 동안 B 로 열고, 주무기 하나를 마우스로 누르거나 숫자키 1, 2, 3 으로 고른다.
// 열면 마우스 잠금을 풀어 가리킬 수 있게 하고, 고르면 닫고 다시 잠근다. 고르기는 서버가 준비일 때만 받는다 (판정은 서버).
// 이름과 역할은 무기 수치표(shared/weapons.js)에서. 글자로만 넣는다.

import { PRIMARY_WEAPONS, weaponDef } from "../../../shared/weapons.js";

// canPick(): 지금 고를 수 있는가 (폭탄전 방의 준비), send(weapon): 서버에 보낸다, lock(): 마우스를 다시 잠근다, current(): 지금 주무기
export function createPickMenu({ canPick, send, lock, current }) {
  const box = document.getElementById("pick");
  const list = document.getElementById("pick-list");
  const buttons = PRIMARY_WEAPONS.map((id, i) => {
    const def = weaponDef(id);
    const b = document.createElement("button");
    b.dataset.weapon = id;
    const key = document.createElement("i");
    key.textContent = String(i + 1);
    const name = document.createElement("b");
    name.textContent = def.name;
    const role = document.createElement("span");
    role.textContent = def.role;
    b.append(key, name, role);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      choose(id);
    });
    list.appendChild(b);
    return b;
  });
  const open = () => {
    for (const b of buttons) b.classList.toggle("on", b.dataset.weapon === current());
    box.hidden = false;
    // 잠금을 풀면 뜨는 시작 덮개와 방 패널을 메뉴가 열린 동안 숨긴다 (style.css 의 body.picking)
    document.body.classList.add("picking");
    document.exitPointerLock?.();
  };
  const close = (relock = false) => {
    if (box.hidden) return;
    box.hidden = true;
    document.body.classList.remove("picking");
    if (relock) lock();
  };
  function choose(id) {
    if (!canPick()) return close();
    send(id);
    close(true);
  }
  document.addEventListener("keydown", (e) => {
    if (e.target?.tagName === "INPUT") return; // 채팅 칸
    if (e.code === "KeyB") {
      if (!box.hidden) close(true);
      else if (canPick()) open();
      return;
    }
    if (box.hidden) return;
    const k = { Digit1: 0, Digit2: 1, Digit3: 2 }[e.code];
    if (k !== undefined && PRIMARY_WEAPONS[k]) choose(PRIMARY_WEAPONS[k]);
    if (e.code === "Escape") close();
  });
  return {
    get open() {
      return !box.hidden;
    },
    // 준비가 끝나면 닫는다
    update() {
      if (!box.hidden && !canPick()) close();
    },
  };
}
