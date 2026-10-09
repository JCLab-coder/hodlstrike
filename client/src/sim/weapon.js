// 총의 상태: 탄창, 연사 간격, 재장전, 퍼짐. 시간은 게임 시계의 틱으로만 잰다.
// 숫자는 무기 수치표(weapons.js)에서 상태의 id 로 찾아 읽는다. 상태에는 숫자를 베껴 두지 않는다.

import { DEFAULT_WEAPON, weaponDef } from "../weapons.js";

export function createWeapon(id = DEFAULT_WEAPON) {
  const def = weaponDef(id);
  return {
    id, // 무기 수치표의 무기 id
    ammo: def.magSize,
    nextFireTick: 0, // 이 틱부터 다음 발을 쏠 수 있다
    reloadEndTick: null, // 재장전 중이면 끝나는 틱
    reloadStartTick: null,
    spread: def.spread.base, // 다음 발의 퍼짐 (라디안)
    dryClicked: false, // 이번에 방아쇠를 당긴 동안 빈 탄창 소리를 냈는지 (한 번만 내려고)
  };
}

// 한 틱 진행. input: { fire, reload }. 이번 틱에 일어난 일 목록을 돌려준다.
// 일: { type: "shot", spread } | { type: "dry" } | { type: "reloadStart" } | { type: "reloadEnd" }
export function stepWeapon(w, input, tick) {
  const def = weaponDef(w.id);
  const events = [];

  if (w.reloadEndTick !== null && tick >= w.reloadEndTick) {
    w.ammo = def.magSize;
    w.reloadEndTick = null;
    w.reloadStartTick = null;
    events.push({ type: "reloadEnd" });
  }

  const reloading = w.reloadEndTick !== null;
  if (input.reload && !reloading && w.ammo < def.magSize) {
    w.reloadStartTick = tick;
    w.reloadEndTick = tick + def.reloadTicks;
    events.push({ type: "reloadStart" });
  }

  let fired = false;
  if (input.fire && w.reloadEndTick === null && tick >= w.nextFireTick) {
    if (w.ammo > 0) {
      events.push({ type: "shot", spread: w.spread });
      w.ammo -= 1;
      w.nextFireTick = tick + def.fireIntervalTicks;
      w.spread = Math.min(def.spread.max, w.spread + def.spread.perShot);
      fired = true;
    } else if (!w.dryClicked) {
      events.push({ type: "dry" });
      w.dryClicked = true;
    }
  }
  // 연사 중(다음 발을 기다리는 동안)에는 줄지 않고, 쏠 수 있는데 쏘지 않은 틱마다 준다
  if (!fired && tick >= w.nextFireTick) {
    w.spread = Math.max(def.spread.base, w.spread - def.spread.recoverPerTick);
  }
  if (!input.fire) w.dryClicked = false;
  return events;
}
