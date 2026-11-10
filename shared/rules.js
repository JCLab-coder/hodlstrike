// 폭탄전의 규칙 숫자 (기획서 4-1 의 규칙 표). 판정 코드(sim/round.js), 서버, 화면은 이 파일에서만 읽는다.
// 숫자를 바꾸려면 기획서 4-1 의 표와 이 파일을 함께 고친다 (harness/rounds.mjs 가 둘을 견준다). 까닭은 기획서의 표에 있다.
// 시간은 초로 적고 틱으로 바꿔 쓴다 (ruleTicks). 규칙 시간은 방의 게임 시계 틱으로만 잰다 (CLAUDE.md 3번).

import { ticks } from "./config.js";

export const BOMB = {
  plantSeconds: 3, // 설치 시간 (4-2)
  defuseSeconds: 7, // 해체 시간 (4-2)
  bombSeconds: 32, // 설치 뒤 폭발까지
  roundSeconds: 120, // 싸움 시간. 폭탄이 설치되면 멈추고 폭탄 시계만 간다
  prepSeconds: 8, // 준비 시간 (무기 고르기, 4-4 부터 움직일 수 없음)
  endSeconds: 5, // 라운드가 갈린 뒤 다음 라운드의 준비까지
  winRounds: 8, // 먼저 이만큼 이긴 팀이 판을 이긴다 (4-4)
  halfRounds: 7, // 이만큼 뒤 공격과 수비를 바꾼다 (4-4)
  overSeconds: 10, // 결과 화면: 판이 갈린 뒤 새 판까지 (4-4)
  bombDamage: 250, // 폭발 피해 (터진 자리, 방어구 전). 수류탄과 같은 셈 (sim/grenade.js 의 blastOn, 4-2)
  bombRadius: 12, // 폭발 반지름 (m). 이 거리에서 0
  defuseReach: 1.5, // 해체 거리: 몸 가운데에서 폭탄까지 수평 (m)
  defuseLookDegrees: 45, // 해체 시선: 보는 쪽과 폭탄 쪽 사이 수평 각 (도)
};

// 초로 적은 규칙을 틱으로
export const ruleTicks = (key) => ticks(BOMB[key]);
