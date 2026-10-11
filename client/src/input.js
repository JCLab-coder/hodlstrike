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
};
const SLOT_KEYS = { Digit1: 1, Digit2: 2, Digit3: 3, Digit4: 4 };

export function createInput(canvas, startYaw, onLockChange) {
  const state = {
    forward: false,
    back: false,
    left: false,
    right: false,
    walk: false,
    jump: false,
    crouch: false,
    reload: false,
    fire: false,
    fireQueued: false,
    aimQueued: false, // 오른쪽 버튼을 눌렀다 (조준경 켜고 끄기)
    slotQueued: null, // 누른 숫자키 1, 2, 3, 4
    cycleGrenadeQueued: false, // G 를 눌렀다
    wheelQueued: 0, // 휠을 굴린 쪽 (+ 다음 무기, - 앞 무기)
    sensitivityScale: 1, // 조준경으로 확대하면 main.js 가 줄인다
    yaw: startYaw,
    pitch: 0,
    locked: false,
  };

  canvas.addEventListener("click", () => {
    // Esc 로 푼 직후 바로 누르면 브라우저가 잠금을 거절한다. 그때는 다시 누르면 된다.
    if (!state.locked) canvas.requestPointerLock()?.catch?.(() => {});
  });
  document.addEventListener("pointerlockchange", () => {
    state.locked = document.pointerLockElement === canvas;
    if (!state.locked) {
      for (const name of Object.values(KEYS)) state[name] = false;
      state.fire = false;
    }
    onLockChange(state.locked);
  });
  document.addEventListener("mousemove", (e) => {
    if (!state.locked) return;
    const k = VIEW.mouseSensitivity * state.sensitivityScale;
    state.yaw -= e.movementX * k;
    state.pitch -= e.movementY * k;
    state.pitch = Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, state.pitch));
  });
  const onKey = (down) => (e) => {
    // G: 수류탄을 들고 있으면 다음 수류탄 (폭발, 섬광, 연막)
    if (down && state.locked && e.code === "KeyG") {
      state.cycleGrenadeQueued = true;
      e.preventDefault();
      return;
    }
    if (down && state.locked && SLOT_KEYS[e.code]) {
      state.slotQueued = SLOT_KEYS[e.code];
      e.preventDefault();
      return;
    }
    const name = KEYS[e.code];
    if (!name || !state.locked) return;
    state[name] = down;
    e.preventDefault();
  };
  // 왼쪽 버튼을 누르고 있는 동안 쏜다. 잠그는 클릭은 잠기기 전이라 쏘지 않는다.
  document.addEventListener("mousedown", (e) => {
    if (state.locked && e.button === 0) {
      state.fire = true;
      state.fireQueued = true; // 한 틱보다 짧은 클릭도 놓치지 않게 다음 틱까지 남겨 둔다
      state.onFire?.(); // main.js: 첫 발 소리를 누른 순간에 (게임 판정은 그대로 다음 틱)
    }
    if (state.locked && e.button === 2) state.aimQueued = true;
  });
  // 오른쪽 버튼의 브라우저 메뉴를 막는다
  document.addEventListener("contextmenu", (e) => {
    if (state.locked) e.preventDefault();
  });
  // 휠: 아래로 굴리면 다음 무기, 위로 굴리면 앞 무기
  document.addEventListener(
    "wheel",
    (e) => {
      if (!state.locked || e.deltaY === 0) return;
      state.wheelQueued += Math.sign(e.deltaY);
      e.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener("mouseup", (e) => {
    if (e.button === 0) state.fire = false;
  });
  document.addEventListener("keydown", onKey(true));
  document.addEventListener("keyup", onKey(false));

  return state;
}
