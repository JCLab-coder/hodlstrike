// 평면도 하나의 봇 지도 (기획서 5-1). 봇(bots.js)과 벽 너머 정보 막기(room.js 의 snap, 기획서 5-8)가 함께 쓴다.
// 서버가 켜진 뒤 처음 쓸 때 한 번 만든다 (0.7 ~ 1.7초. 배포 서버는 켤 때 warmBots 가 만든다). room.js 와 bots.js 가 서로 부르므로 따로 둔다.

import { buildBotMap } from "../../shared/bot/map.js";
import { warmStages } from "../../shared/bot/mind.js";

const maps = new WeakMap(); // 평면도 → 봇의 지도
export function botMapOf(plan) {
  let m = maps.get(plan);
  if (!m) maps.set(plan, (m = buildBotMap(plan))), warmStages(m);
  return m;
}
