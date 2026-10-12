// 브라우저의 플레이 프로그램 (주소 ?play=목표&seed=씨앗, 배포 빌드에서도). 마우스가 잠긴 틱부터 매 틱 sim 을 돌리기 바로 전에
// 보고 판단해 문서에 키보드와 마우스 이벤트를 보낸다. 적은 것은 window.__autoplay (harness/autoplay.mjs 가 읽는다).

import { domSink } from "./driver.js";
import { createSession } from "./session.js";

export function startAutoplay({ game, input, plan, goal, seed }) {
  const s = createSession({ game, plan, goal, seed, sink: domSink() });
  window.__autoplay = s.log;
  return {
    beforeTick(tick) {
      if (input.locked) s.beforeTick(tick);
    },
    afterTick(events, tick) {
      if (s.log.startTick !== null) s.afterTick(events, tick);
    },
  };
}
