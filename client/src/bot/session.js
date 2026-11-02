// 플레이 프로그램의 한 판: 매 틱 sim 을 돌리기 바로 전에 보고(observe.js) 판단해(brain.js) 입력을 내고(driver.js),
// 틱이 끝나면 일어난 일을 적는다. 브라우저(autoplay.js)와 Node(headless.js)가 이것을 똑같이 부른다.

import { createBrain, think } from "./brain.js";
import { createDriver } from "./driver.js";
import { lineClear, observe } from "./observe.js";

const r4 = (v) => +v.toFixed(4);

export function createSession({ game, plan, goal, seed, sink }) {
  const brain = createBrain({ plan, goal, seed });
  const driver = createDriver(sink);
  const log = { goal, seed, startTick: null, ticks: [], events: [], shotChecks: [], visits: brain.visits, done: false, kills: [] };
  let last = null;
  return {
    brain,
    log,
    beforeTick(tick) {
      if (log.startTick === null) log.startTick = tick;
      const obs = observe(game);
      const intent = brain.done ? { keys: {}, dx: 0, dy: 0, fire: false } : think(brain, obs);
      driver.apply(intent);
      const p = game.player;
      const h = driver.held();
      const moving = !!(h.forward || h.back || h.left || h.right);
      log.ticks.push([tick, r4(p.x), r4(p.y), r4(p.z), r4(p.yaw), moving ? 1 : 0, h.fire ? 1 : 0, intent.aimAt ?? null]);
      last = { tick, intent, obs };
    },
    afterTick(events, tick) {
      for (const ev of events) {
        if (ev.type === "shot") {
          // 속임 없음: 쏜 순간 노린 적까지 가리는 것이 없었는지 (실제 상자로 따로 본다)
          const aimed = last?.intent.aimAt ? last.obs.enemies.find((e) => e.id === last.intent.aimAt) : null;
          log.shotChecks.push({ tick, aimed: aimed?.id ?? null, clear: aimed ? lineClear(game.boxes, ev.origin, aimed.point) : false });
          log.events.push({ tick, type: "shot", origin: ev.origin.map(r4), to: ev.hit?.point?.map(r4) ?? ev.origin.map((v, i) => r4(v + ev.dir[i] * 30)), hit: ev.hit?.kind ?? null });
        } else if (ev.type === "hit") {
          log.events.push({ tick, type: "hit", targetId: ev.targetId, part: ev.part, killed: !!ev.killed });
          if (ev.killed) {
            brain.kills.add(ev.targetId);
            log.kills = [...brain.kills];
            if (brain.goal.kind === "hunt" && brain.kills.size >= brain.total) brain.done = true;
          }
        } else if (ev.type === "swing" || ev.type === "stab") {
          log.events.push({ tick, type: ev.type, hit: ev.hit?.kind ?? null });
        } else if (["burst", "throw", "playerHit", "playerDown", "playerRespawn"].includes(ev.type)) {
          log.events.push({ tick, type: ev.type, at: ev.at?.map(r4) ?? null, weapon: ev.weapon ?? null });
        } else if (ev.type === "footstep") {
          // 발소리: 밟은 바닥 재질까지 적는다 (3장 소리 고치기. 하네스가 재질마다 몇 걸음인지 안다)
          log.events.push({ tick, type: ev.type, material: ev.material });
        } else if (ev.type === "enemyShot") {
          // 남이 쏜 총소리: 쏜 자리를 적어 두면 하네스가 얼마나 멀리서 났는지 안다 (3장 소리 고치기)
          log.events.push({ tick, type: ev.type, at: ev.origin?.map(r4) ?? null, weapon: ev.weapon ?? "rifle" });
        }
      }
      log.done = brain.done;
    },
  };
}

