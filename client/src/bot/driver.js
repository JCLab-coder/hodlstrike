// 플레이 프로그램의 손: 판단(brain.js)을 사람과 같은 입력으로 낸다. 키는 누름과 뗌, 마우스는 움직인 픽셀과 단추.
// 받는 곳(sink)만 다르다: 브라우저는 문서에 키보드와 마우스 이벤트를 보내고(사람 입력과 같은 처리기 input.js 가 받는다),
// Node 는 그 처리기의 같은 함수(inputKey, inputMouseMove, inputButton)를 부른다.

import { inputButton, inputKey, inputMouseMove } from "../input.js";

const CODES = { forward: "KeyW", back: "KeyS", left: "KeyA", right: "KeyD", walk: "ShiftLeft", jump: "Space", crouch: "KeyC", reload: "KeyR" };
const SLOTS = { 1: "Digit1", 2: "Digit2", 3: "Digit3", 4: "Digit4" };

export function createDriver(sink) {
  const held = {};
  let firing = false;
  let alting = false;
  return {
    apply(intent) {
      for (const [name, code] of Object.entries(CODES)) {
        const down = !!intent.keys[name];
        if (down !== !!held[name]) {
          sink.key(code, down);
          held[name] = down;
        }
      }
      if (intent.slot) {
        sink.key(SLOTS[intent.slot], true);
        sink.key(SLOTS[intent.slot], false);
      }
      if (intent.dx || intent.dy) sink.move(intent.dx, intent.dy);
      if (intent.fire !== firing) {
        sink.button(0, intent.fire);
        firing = intent.fire;
      }
      // 오른쪽 단추 (칼 찌르기, 조준경)
      if (!!intent.alt !== alting) {
        sink.button(2, !!intent.alt);
        alting = !!intent.alt;
      }
    },
    held: () => ({ ...held, fire: firing }),
  };
}

// 브라우저: 문서에 이벤트를 보낸다 (dispatchEvent 는 바로 처리기를 부른다)
export function domSink(doc = document) {
  return {
    key: (code, down) => doc.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code, bubbles: true, cancelable: true })),
    move: (dx, dy) => doc.dispatchEvent(new MouseEvent("mousemove", { movementX: dx, movementY: dy, bubbles: true })),
    button: (button, down) => doc.dispatchEvent(new MouseEvent(down ? "mousedown" : "mouseup", { button, bubbles: true })),
  };
}

// Node: 처리기의 같은 함수
export function stateSink(state) {
  return {
    key: (code, down) => inputKey(state, code, down),
    move: (dx, dy) => inputMouseMove(state, dx, dy),
    button: (button, down) => inputButton(state, button, down),
  };
}
