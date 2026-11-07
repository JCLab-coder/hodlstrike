// Node 의 플레이 프로그램: shared/sim 만으로, 화면 없이 할 수 있는 만큼 빠르게 돈다. 브라우저와 같은 한 판(session.js)을
// 같은 차례로 부른다: 마우스가 잠기기 전 startTick 틱은 아무것도 누르지 않고, 그다음 틱마다 보고 판단해 입력을 넣고 sim 을 돌린다.
// extraBoxes: 플레이어가 모르는 상자 (시험용 끼임 자리, 평면도에 없다)

import { afterTickInput, createInputState, inputLock, takeTickInput } from "../input.js";
import { addCollider } from "../../../shared/sim/collision.js";
import { createGame, stepGame } from "../../../shared/sim/game.js";
import { stateSink } from "./driver.js";
import { createSession } from "./session.js";

export function runHeadless({ plan, goal, seed = 1, gameSeed = 1, spawnId = null, startTick = 0, maxTicks = 60 * 60, extraBoxes = [], until = (log) => log.done }) {
  const game = createGame(plan, gameSeed, spawnId);
  for (const b of extraBoxes) addCollider(game.boxes, b);
  const input = createInputState(game.player.yaw);
  while (game.tick < startTick) afterTickInput(input, stepGame(game, takeTickInput(input)), game.player);
  inputLock(input, true);
  const s = createSession({ game, plan, goal, seed, sink: stateSink(input) });
  const t0 = performance.now();
  while (game.tick < startTick + maxTicks) {
    const tick = game.tick;
    s.beforeTick(tick);
    const events = stepGame(game, takeTickInput(input));
    afterTickInput(input, events, game.player);
    s.afterTick(events, tick);
    if (until(s.log)) break;
  }
  return { log: s.log, game, wallMs: performance.now() - t0, ticks: game.tick - startTick };
}
