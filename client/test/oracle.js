// 피해 기대값: 시험과 검증이 "맞는 값"으로 쓰는 계산. 게임 코드(sim/damage.js, sim/grenade.js)를 부르지 않고
// 기획서 1단계에 적은 규칙을 그대로 따로 옮겨 적었다. 그래서 게임 코드가 틀리면 둘이 어긋나 시험이 잡는다.
// 숫자는 무기 수치표(def)와 설정에서 받는다. 규칙이 바뀌면 기획서, 게임 코드, 여기를 함께 고친다.
//
//   한 발: 몸통 피해 × 부위 배율 × 감소율^(거리 / 10)
//   방어구: 방탄복은 몸통과 팔, 헬멧은 머리. 막는 몫 = 피해 × (1 - 관통력).
//           방탄복은 막은 만큼 내구도가 닳고, 모자라면 남은 만큼만 막는다. 헬멧은 닳지 않는다.
//   폭발: 140 × (1 - 거리 / 반지름), 반지름 밖은 0. 방탄복은 폭발을 몸통으로 막는다.

const VEST_PARTS = ["body", "arms"];
const HELMET_PARTS = ["head"];

// 방어구 전 한 발 피해
export function expectedRaw(def, part, dist) {
  return def.damage * def.partMultiplier[part] * Math.pow(def.falloff, dist / 10);
}

// 방어구를 거친 피해. gear: { vest, helmet, armor }. { damage, absorbed, armorLeft }
export function expectedThroughArmor(raw, part, gear, penetration) {
  let absorbed = 0;
  if (gear.vest && VEST_PARTS.includes(part)) absorbed = Math.min(raw * (1 - penetration), gear.armor);
  else if (gear.helmet && HELMET_PARTS.includes(part)) absorbed = raw * (1 - penetration);
  const armorLeft = gear.vest && VEST_PARTS.includes(part) ? gear.armor - absorbed : gear.armor;
  return { damage: raw - absorbed, absorbed, armorLeft };
}

// 한 발이 과녁에 주는 피해 (방어구까지)
export function expectedHit(def, part, dist, gear = { vest: false, helmet: false, armor: 0 }) {
  return expectedThroughArmor(expectedRaw(def, part, dist), part, gear, def.armorPenetration);
}

// 폭발 피해 (방어구 전)
export function expectedBlast(blast, dist) {
  return dist >= blast.radius ? 0 : blast.damage * (1 - dist / blast.radius);
}

// 소수점 차이까지 같은지 (곱하는 차례가 달라 생기는 1e-12 쯤의 차이는 같다고 본다)
export const same = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
