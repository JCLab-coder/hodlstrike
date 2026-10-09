// 키보드와 마우스. 화면을 클릭하면 마우스를 잠그고, Esc 를 누르면 브라우저가 풀어 준다.
// 왼쪽 버튼으로 쏘고 R 로 재장전한다.

import { VIEW } from "./config.js";

const KEYS = {
  KeyW: "forward",
  KeyS: "back",
  KeyA: "left",
  KeyD: "right",
  ShiftLeft: "walk",
  ShiftRight: "walk",
  Space: "jump",
  KeyR: "reload",
};

export function createInput(canvas, startYaw, onLockChange) {
  const state = {
    forward: false,
    back: false,
    left: false,
    right: false,
    walk: false,
    jump: false,
    reload: false,
    fire: false,
    fireQueued: false,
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
    state.yaw -= e.movementX * VIEW.mouseSensitivity;
    state.pitch -= e.movementY * VIEW.mouseSensitivity;
    state.pitch = Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, state.pitch));
  });
  const onKey = (down) => (e) => {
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
    }
  });
  document.addEventListener("mouseup", (e) => {
    if (e.button === 0) state.fire = false;
  });
  document.addEventListener("keydown", onKey(true));
  document.addEventListener("keyup", onKey(false));

  return state;
}
