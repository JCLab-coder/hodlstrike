// 게임 시계. 흐른 실제 시간을 모아 두었다가 정해진 간격(틱)으로 나눠 게임을 진행시킨다.
// 게임 규칙은 tick 수로만 시간을 잰다. 실제 시간은 "이번 화면에 틱을 몇 번 돌릴지" 정하는 데만 쓴다.

import { MAX_TICKS_PER_FRAME, TICK_SECONDS } from "./config.js";

export function createClock() {
  return { tick: 0, carry: 0, last: null };
}

// 화면을 그릴 때마다 부른다. onTick 을 필요한 만큼 부르고, 두 틱 사이 어디쯤인지(0~1)를 돌려준다.
export function advanceClock(clock, nowMs, onTick) {
  if (clock.last === null) clock.last = nowMs;
  clock.carry += (nowMs - clock.last) / 1000;
  clock.last = nowMs;

  let ran = 0;
  while (clock.carry >= TICK_SECONDS && ran < MAX_TICKS_PER_FRAME) {
    onTick(clock.tick);
    clock.tick += 1;
    clock.carry -= TICK_SECONDS;
    ran += 1;
  }
  // 너무 밀렸으면 따라잡지 않고 버린다 (탭을 오래 떠났다 돌아온 경우)
  if (ran === MAX_TICKS_PER_FRAME) clock.carry = 0;
  return clock.carry / TICK_SECONDS;
}
