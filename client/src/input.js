// 키보드와 마우스. 화면을 클릭하면 마우스를 잠그고, Esc 를 누르면 브라우저가 풀어 준다.
// 왼쪽 버튼으로 쏘고(수류탄이면 던지고) R 로 재장전한다. C 를 누르고 있는 동안 앉는다. 4 는 수류탄, G 는 다음 수류탄. 오른쪽 버튼은 조준경 확대, 숫자키 1, 2, 3 과 휠은 무기 바꾸기.
// 한 번 누르는 것(확대, 숫자키, 휠)은 ...Queued 에 남겨 두고, main.js 가 다음 틱에 넘긴 뒤 지운다.

import { VIEW } from "./config.js";

const KEYS = {
  KeyW: "forward",
  KeyS: "back",
  KeyA: "left",
  KeyD: "right",
  ShiftLeft: "walk",
  ShiftRight: "walk",
  Space: "jump",
  KeyC: "crouch",
  KeyR: "reload",
  KeyE: "use", // 폭탄 설치와 해체 (누르고 있기, 기획서 4-2)
};
const SLOT_KEYS = { Digit1: 1, Digit2: 2, Digit3: 3, Digit4: 4 };

// ------------------------------------------------------------ 입력 상태 (DOM 없이, 사람의 키보드와 마우스를 받는 셈)
// 브라우저의 처리기(아래 createInput)와 Node 에서 도는 플레이 프로그램(bot/, harness/autoplay.mjs)이 같은 함수를 부른다.

export function createInputState(startYaw) {
  return {
    forward: false,
    back: false,
    left: false,
    right: false,
    walk: false,
    jump: false,
    crouch: false,
    reload: false,
    use: false,
    fire: false,
    fireQueued: false,
    aimQueued: false, // 오른쪽 버튼을 눌렀다 (조준경 켜고 끄기)
    slotQueued: null, // 누른 숫자키 1, 2, 3, 4
    cycleGrenadeQueued: false, // G 를 눌렀다
    wheelQueued: 0, // 휠을 굴린 쪽 (+ 다음 무기, - 앞 무기)
    sensitivityScale: 1, // 조준경으로 확대하면 main.js 가 줄인다
    userSensitivity: 1, // 설정의 마우스 감도 (배, 기획서 4-8)
    yaw: startYaw,
    pitch: 0,
    locked: false,
    typing: false, // 채팅을 치는 중 (net/chat.js). 그동안 키, 단추, 휠은 게임으로 가지 않는다 (기획서 3-5)
  };
}

// 채팅 칸을 열고 닫는다. 열 때 누르고 있던 것을 모두 뗀다 (W 를 누른 채 채팅을 열면 계속 걸어가지 않게)
export function inputTyping(state, on) {
  state.typing = on;
  if (on) {
    for (const name of Object.values(KEYS)) state[name] = false;
    state.fire = false;
  }
}

// 키 하나를 누르거나 뗐다. 받은 키면 true (브라우저 기본 동작을 막는다)
export function inputKey(state, code, down) {
  if (state.typing) return false; // 채팅 칸이 받는다
  // G: 수류탄을 들고 있으면 다음 수류탄 (폭발, 섬광, 연막)
  if (down && state.locked && code === "KeyG") {
    state.cycleGrenadeQueued = true;
    return true;
  }
  if (down && state.locked && SLOT_KEYS[code]) {
    state.slotQueued = SLOT_KEYS[code];
    return true;
  }
  const name = KEYS[code];
  if (!name || !state.locked) return false;
  state[name] = down;
  return true;
}

// 마우스가 움직였다 (잠긴 동안의 movementX, movementY 픽셀)
export function inputMouseMove(state, dx, dy) {
  if (!state.locked) return;
  const k = VIEW.mouseSensitivity * state.userSensitivity * state.sensitivityScale;
  state.yaw -= dx * k;
  state.pitch -= dy * k;
  state.pitch = Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, state.pitch));
}

// 마우스 단추를 누르거나 뗐다 (0 왼쪽, 2 오른쪽). 왼쪽을 누르고 있는 동안 쏜다. 잠그는 클릭은 잠기기 전이라 쏘지 않는다.
export function inputButton(state, button, down) {
  if (down && state.typing) return;
  if (down) {
    if (state.locked && button === 0) {
      state.fire = true;
      state.fireQueued = true; // 한 틱보다 짧은 클릭도 놓치지 않게 다음 틱까지 남겨 둔다
      state.onFire?.(); // main.js: 첫 발 소리를 누른 순간에 (게임 판정은 그대로 다음 틱)
    }
    if (state.locked && button === 2) state.aimQueued = true;
  } else if (button === 0) state.fire = false;
}

// 휠: 아래로 굴리면 다음 무기, 위로 굴리면 앞 무기. 받았으면 true
export function inputWheel(state, deltaY) {
  if (!state.locked || state.typing || deltaY === 0) return false;
  state.wheelQueued += Math.sign(deltaY);
  return true;
}

// 마우스가 잠기거나 풀렸다. 풀리면 누르던 것을 모두 뗀다
export function inputLock(state, locked) {
  state.locked = locked;
  if (!locked) {
    for (const name of Object.values(KEYS)) state[name] = false;
    state.fire = false;
  }
}

// 이번 틱에 sim 에 넘길 입력 (sim/game.js 의 stepGame). 한 번 누른 것(...Queued)은 넘긴 뒤 지운다
export function takeTickInput(state) {
  const out = {
    ...state,
    fire: state.fire || state.fireQueued,
    aim: state.aimQueued,
    slot: state.slotQueued,
    wheel: Math.sign(state.wheelQueued),
    cycleGrenade: state.cycleGrenadeQueued,
  };
  state.fireQueued = false;
  state.aimQueued = false;
  state.slotQueued = null;
  state.wheelQueued = 0;
  state.cycleGrenadeQueued = false;
  return out;
}

// sim 이 낸 일에 따라 입력을 고친다: 다시 살아나면 마우스 시점도 시작 자리의 방향으로
export function afterTickInput(state, events, player) {
  for (const ev of events) {
    if (ev.type === "playerRespawn") {
      state.yaw = player.yaw;
      state.pitch = 0;
    }
  }
}

// ------------------------------------------------------------ 브라우저의 키보드와 마우스

export function createInput(canvas, startYaw, onLockChange) {
  const state = createInputState(startYaw);

  canvas.addEventListener("click", () => {
    // Esc 로 푼 직후 바로 누르면 브라우저가 잠금을 거절한다. 그때는 다시 누르면 된다.
    if (!state.locked) canvas.requestPointerLock()?.catch?.(() => {});
  });
  document.addEventListener("pointerlockchange", () => {
    inputLock(state, document.pointerLockElement === canvas);
    onLockChange(state.locked);
  });
  document.addEventListener("mousemove", (e) => inputMouseMove(state, e.movementX, e.movementY));
  const onKey = (down) => (e) => {
    if (inputKey(state, e.code, down)) e.preventDefault();
  };
  document.addEventListener("mousedown", (e) => inputButton(state, e.button, true));
  // 오른쪽 버튼의 브라우저 메뉴를 막는다
  document.addEventListener("contextmenu", (e) => {
    if (state.locked) e.preventDefault();
  });
  document.addEventListener(
    "wheel",
    (e) => {
      if (inputWheel(state, e.deltaY)) e.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener("mouseup", (e) => inputButton(state, e.button, false));
  document.addEventListener("keydown", onKey(true));
  document.addEventListener("keyup", onKey(false));

  return state;
}
