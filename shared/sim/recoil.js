// 반동: 쏠 때마다 시점이 무기 수치표의 패턴대로 튀고, 쏘다 멈추면 천천히 돌아온다.
// 반동은 마우스로 정한 시점(player.yaw, pitch)에 더해지는 어긋남이다. 실제로 보는 곳과 쏘는 곳은 둘을 더한 것이다.
// 그래서 마우스를 패턴만큼 반대로 끌면 어긋남이 상쇄되어 시점과 탄이 제자리에 머문다.
// 각도는 라디안. yaw 는 위에서 보아 시계 반대 방향(왼쪽)이 +, pitch 는 위가 +.

import * as dm from "./dmath.js";

export function createRecoil() {
  return {
    yaw: 0,
    pitch: 0,
    shots: 0, // 이번 연사에서 튄 발 수. 패턴의 몇 번째 칸을 쓸지 정한다. 다 돌아오면 0 이 된다.
  };
}

// 한 발 쏜 뒤 튄다. pattern 은 발마다 [오른쪽, 위] 각도 목록이고, 다 쓰면 마지막 칸을 되풀이한다.
export function kick(r, pattern) {
  if (pattern.length === 0) return;
  const [right, up] = pattern[Math.min(r.shots, pattern.length - 1)];
  r.yaw -= right;
  r.pitch += up;
  r.shots += 1;
}

// 쏘지 않는 틱마다 원래 자리 쪽으로 perTick 만큼 (어긋남의 크기를 줄여) 돌아온다. 다 돌아오면 패턴을 처음부터.
export function recover(r, perTick) {
  const len = dm.hypot(r.yaw, r.pitch);
  if (len <= perTick) {
    r.yaw = 0;
    r.pitch = 0;
    r.shots = 0;
    return;
  }
  const k = (len - perTick) / len;
  r.yaw *= k;
  r.pitch *= k;
}
