// 키보드와 마우스. 화면을 클릭하면 마우스를 잠그고, Esc 를 누르면 브라우저가 풀어 준다.

import { VIEW } from "./config.js";

const KEYS = {
  KeyW: "forward",
  KeyS: "back",
  KeyA: "left",
  KeyD: "right",
  ShiftLeft: "walk",
  ShiftRight: "walk",
  Space: "jump",
};

export function createInput(canvas, startYaw, onLockChange) {
  const state = {
    forward: false,
    back: false,
    left: false,
    right: false,
    walk: false,
    jump: false,
    yaw: startYaw,
    pitch: 0,
    locked: false,
  };

  canvas.addEventListener("click", () => {
    if (!state.locked) canvas.requestPointerLock();
  });
  document.addEventListener("pointerlockchange", () => {
    state.locked = document.pointerLockElement === canvas;
    if (!state.locked) {
      for (const name of Object.values(KEYS)) state[name] = false;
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
  document.addEventListener("keydown", onKey(true));
  document.addEventListener("keyup", onKey(false));

  return state;
}
