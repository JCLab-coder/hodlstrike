// 한 발의 피해 계산: 거리 감소, 부위 배율, 방탄복과 헬멧. 숫자는 무기 수치표와 config.js 의 TARGET.armor 에서 받는다.
// 화면과 상관없는 순수한 계산이다.

import { TARGET } from "../config.js";
import * as dm from "./dmath.js";

// 거리 감소 배율. falloff 는 10m 갈 때마다 피해가 남는 비율이다 (1 이면 줄지 않는다).
export function falloffMultiplier(falloff, dist) {
  return dm.pow(falloff, dist / 10);
}

// 방어구를 맞기 전의 피해: 몸통 한 발 피해 × 부위 배율 × 거리 감소
export function rawDamage(def, part, dist) {
  return def.damage * def.partMultiplier[part] * falloffMultiplier(def.falloff, dist);
}

// 방어구가 막는 몫. gear: { vest, helmet, armor } (armor 는 방탄복 내구도), penetration: 무기의 관통력 (뚫고 들어가는 비율).
// 방탄복은 막은 만큼 내구도가 닳고, 내구도가 모자라면 남은 만큼만 막는다. 헬멧은 닳지 않는다.
// 돌려주는 것: { health: 체력에서 빠질 피해, absorbed: 막은 피해, armorCost: 닳은 내구도 }
export function armorBlock(raw, part, gear, penetration) {
  const blockable = raw * (1 - penetration);
  if (gear.vest && TARGET.armor.vestParts.includes(part)) {
    const absorbed = Math.min(blockable, gear.armor);
    return { health: raw - absorbed, absorbed, armorCost: absorbed };
  }
  if (gear.helmet && TARGET.armor.helmetParts.includes(part)) {
    return { health: raw - blockable, absorbed: blockable, armorCost: 0 };
  }
  return { health: raw, absorbed: 0, armorCost: 0 };
}
