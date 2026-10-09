// 무기 수치표. 총의 숫자는 모두 여기 한 곳에만 둔다. 손맛을 바꾸려면 이 표만 고친다.
// 길이는 m, 시간은 틱(ticks(초) 로 적는다), 각도는 라디안이다.
// 무기마다 같은 칸을 가진다. "아직 안 씀" 이라고 적힌 칸은 자리만 만들어 둔 것이고, 게임이 읽기 시작하면 그 표시를 지운다.
// 이름은 우리가 지은 것이다. 원작 총 이름은 쓰지 않는다.

import { ticks } from "./config.js";

export const WEAPONS = {
  // 소총: 기본 주무기, 중간 거리
  rifle: {
    name: "참매",
    damage: 34, // 몸통 한 발 피해
    // 부위별 피해 배율. 한 발 피해 = damage × 배율. 과녁의 부위(config.js 의 TARGET.parts)마다 하나씩 둔다.
    partMultiplier: { head: 4, body: 1, arms: 0.8, legs: 0.75 },
    fireIntervalTicks: ticks(0.1), // 연사 간격 (1초에 10발)
    magSize: 30, // 탄창
    reloadTicks: ticks(2.0), // 재장전에 걸리는 시간
    range: 200, // 탄이 닿는 거리
    // 퍼짐: 조준 방향에서 벗어나는 최대 각도. 쏠수록 커지고 멈추면 줄어든다.
    spread: {
      base: 0.002, // 첫 발
      perShot: 0.004, // 한 발 쏠 때마다 더해지는 양
      max: 0.05, // 아무리 쏴도 이보다 커지지 않는다
      recoverPerTick: 0.003, // 쏘지 않는 틱마다 줄어드는 양
    },
    // 반동 (아직 안 씀): 연사 n 번째 발마다 조준이 튀는 [좌우, 위] 각도, 쏘지 않는 틱마다 돌아오는 양. 빈 목록이면 튀지 않는다.
    recoil: { pattern: [], recoverPerTick: 0 },
    // 거리 감소 (아직 안 씀): start 부터 end 까지 피해 배율이 1 에서 minMultiplier 로 줄어든다. 1 이면 줄지 않는다.
    falloff: { start: 200, end: 200, minMultiplier: 1 },
    moveSpeedMultiplier: 1, // 들고 있을 때 이동 속도 배율 (아직 안 씀)
  },
};

// 시작할 때 드는 무기
export const DEFAULT_WEAPON = "rifle";

// 무기 id 로 표의 한 줄을 찾는다. 없는 id 면 바로 알 수 있게 오류를 낸다.
export function weaponDef(id) {
  const def = WEAPONS[id];
  if (!def) throw new Error(`무기 수치표에 없는 무기: ${id}`);
  return def;
}
