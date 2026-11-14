// 렉 보정 (기획서 5-6): 쏜 사람 화면이 그린 방 시각(vt)으로 다른 사람의 판정 상자를 되돌린다.
// 서버의 방(server/src/room.js)은 snap 마다 보낸 다른 사람의 자리를 여기 쥐고, 공격을 판정할 때 vt 의 자리를 화면과 같은 셈
// (interp.js 의 blendAt, 같은 함수와 같은 mm 값)으로 다시 만든다. 화면, 소리와 상관없는 순수한 계산이다. 시각은 방 시각(틱)이다.

import { blendAt } from "./interp.js";

// 되돌림 한도 (기획서 6장, 5-6 의 '정한 것'): 21틱 = 350ms. 이보다 더 되돌려야 하는 발은 되돌리지 않고 지금 상자로 판정한다.
// 까닭: 왕복 150ms 흔들림 30ms 의 나쁜 날에 필요한 되돌림 어림 234 ~ 314ms 에 두 틱 남짓 여유, 숨은 사람이 맞을 수 있는 틈을
// 뛰는 빠르기로 1.75m 안 (3-2 의 잰 왕복은 집 A 95번째 9.0ms, 금 80ms)
export const REWIND_LIMIT_TICKS = 21;
// 쥐어 두는 snap 의 방 시각 길이: 한도에 두 snap 과 들고 간 틱 여유
const KEEP_TICKS = REWIND_LIMIT_TICKS + 8;

// 방 하나의 자리 기록. push(방 시각, Map(id → decodeOther 의 모양)) 는 snap 을 보낼 때마다 (보낸 것과 같은 값)
export function createHistory() {
  const buf = [];
  return {
    buf,
    push(rt, others) {
      if (buf.length && rt <= buf.at(-1).rt) return;
      buf.push({ rt, others });
      while (buf.length > 2 && buf[0].rt < rt - KEEP_TICKS) buf.shift();
    },
  };
}

// 공격 하나를 얼마나 되돌리나. rt: 판정 방 시각 (이 틱을 돈 뒤), vt: 쏜 사람이 알린 방 시각.
// 돌려주는 것: { kind: 'rewind' | 'now' (vt 가 지금이거나 앞날) | 'over' (한도를 넘음) | 'none' (vt 가 없거나 숫자가 아님), back: 되돌린 틱 수, vt }
export function rewindOf(rt, vt, limit = REWIND_LIMIT_TICKS) {
  if (typeof vt !== "number" || !Number.isFinite(vt)) return { kind: "none", back: 0, vt: rt };
  const at = Math.min(vt, rt);
  const back = rt - at;
  if (back <= 0) return { kind: "now", back: 0, vt: rt };
  if (back > limit) return { kind: "over", back, vt: at };
  return { kind: "rewind", back, vt: at };
}

// 기록에서 방 시각 vt 의 다른 사람들 (Map). 기록이 비었으면 null
export function othersAt(history, vt) {
  const s = blendAt(history.buf, vt);
  return s ? s.others : null;
}
