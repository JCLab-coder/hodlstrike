// 봇 하나 (기획서 5-3, docs/봇.md 2-3): 알아챈 것(percept, shared/bot/senses.js) → 판단(mind.js) → 몸(body.js) → 사람과 같은 input.
// 준비 동안 라운드마다 한 번 무기 고르기 소식(참매)을 낸다 (사람이 B 메뉴에서 한 줄을 누른 것과 같은 소식). 서버, 방, 판을 부르지 않는다.

import { BODY, act, createBody } from "./body.js";
import { createMind, decide } from "./mind.js";

export { BODY };

export function createBot({ map, level = "normal", seed = 1, stay = null, site = null }) {
  return { level, mind: createMind({ map, seed, stay, site, level }), body: createBody({ map, level, seed: seed * 31 + 7 }), pickedRound: null, task: null };
}

// 한 틱: { input, pick, task, say }
export function think(bot, pc) {
  if (!pc?.me) return { input: {}, pick: null, task: null };
  const intent = decide(bot.mind, pc);
  const input = act(bot.body, pc, intent);
  // 섬광 대신 연막 (body.js 의 MATE_SAFE.smokeInstead, 2026-11-20): 그 섬광은 끝난 것으로 치고 판단이 같은 목에 연막을 바란다
  if (bot.body.swapSmoke) (bot.mind.nadeDone.add(bot.body.swapSmoke), (bot.mind.smokeInstead = bot.body.swapSmoke), (bot.body.swapSmoke = null));
  // 던진 수류탄 (5-7 셋째 지시): 몸이 다 던졌으면 판단이 같은 것을 다시 바라지 않게
  if (bot.body.thrown) bot.mind.nadeDone.add(bot.body.thrown), (bot.body.thrown = null), (bot.mind.thrownAt = pc.tick);
  let pick = null;
  const r = pc.round;
  if (r && r.phase === "prep" && bot.pickedRound !== `${r.round}:${r.since}`) (pick = "rifle"), (bot.pickedRound = `${r.round}:${r.since}`);
  bot.task = intent.task;
  bot.intent = intent; // 하네스가 읽는 기록 (제자리 까닭 가르기, 2026-11-19). 하는 일에는 쓰지 않는다
  // 팀 알림판에 할 말 (5-4, shared/bot/team.js)
  const say = bot.mind.say.length ? bot.mind.say.splice(0) : null;
  return { input, pick, task: intent.task, say };
}
