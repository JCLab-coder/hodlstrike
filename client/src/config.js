// 움직임과 화면의 숫자를 모아 둔 곳. 손맛을 바꾸려면 이 파일만 고친다. 총의 숫자는 무기 수치표(weapons.js)에 있다.
// 길이는 m, 시간은 초, 각도는 라디안이다.

// 게임 시계: 1초에 몇 번 움직임을 계산하는지. 모든 움직임은 이 간격으로만 진행한다.
export const TICK_RATE = 60;
export const TICK_SECONDS = 1 / TICK_RATE;
// 화면이 오래 멈췄다 돌아왔을 때 한 번에 따라잡을 최대 틱 수
export const MAX_TICKS_PER_FRAME = 10;

export const PLAYER = {
  radius: 0.3, // 몸통 원기둥 반지름
  height: 1.8, // 발에서 머리 꼭대기까지
  eyeHeight: 1.7, // 발에서 눈까지
  crouchHeight: 1.15, // 다 앉았을 때 발에서 머리 꼭대기까지
  crouchEyeHeight: 1.05, // 다 앉았을 때 발에서 눈까지
  crouchSeconds: 0.15, // 앉거나 일어서는 데 걸리는 시간. 그사이 높이는 고르게 바뀐다.
};

export const MOVE = {
  runSpeed: 5.0, // 그냥 걸을 때 (m/s)
  walkSpeed: 2.2, // Shift 를 누르고 천천히 걸을 때 (m/s)
  groundAccel: 50, // 땅에서 원하는 속도로 붙는 빠르기 (m/s²)
  airAccel: 8, // 공중에서 방향을 바꾸는 빠르기 (m/s²)
  gravity: 20, // 아래로 당기는 힘 (m/s²)
  jumpHeight: 1.0, // 점프로 발이 올라가는 높이. 0.8m 상자에 올라서고 1.2m 상자는 못 넘는다.
  crouchSpeed: 1.6, // 앉아서 움직일 때 (m/s)
};

// 던진 수류탄의 움직임 (sim/grenade.js). 종류마다 다른 숫자(던지는 빠르기, 터지는 시간, 효과)는 무기 수치표에 있다.
export const GRENADE = {
  radius: 0.05, // 수류탄 공 반지름 (벽, 바닥과 부딪칠 때)
  gravity: 20, // 플레이어와 같은 중력 (m/s²)
  restitution: 0.4, // 튕길 때 면에 수직인 속도가 남는 비율
  friction: 0.75, // 튕길 때 면을 따라가는 속도가 남는 비율
  restSpeed: 0.3, // 바닥에서 이보다 느려지면 멈춘다 (m/s)
  maxStep: 0.04, // 한 조각에 움직이는 최대 거리 (m). 얇은 벽(0.1m)을 뚫고 지나가지 않게 틱을 쪼갠다.
  throwUp: 0.12, // 조준보다 이만큼(rad) 위로 던진다
  handOffset: 0.3, // 눈에서 이만큼 앞에서 손을 떠난다 (m)
};

// 자세: 쏠 때 퍼짐을 정한다 (무기 수치표의 spread.posture). sim/player.js 의 posture() 가 몸의 상태로 고른다.
//   jump: 발이 땅에 닿아 있지 않음, crouch: 반 넘게 앉음, 그 밖에는 땅 위 속도로 stand, walk, run
export const POSTURE = {
  standMaxSpeed: 0.3, // 이보다 느리면 서 있다 (m/s)
  walkMaxSpeed: 2.6, // 이보다 느리면 걷는다. Shift 걷기(2.2)는 걷기, 그냥 움직이기(5.0)는 달리기다.
};

// 초를 틱 수로 바꾼다. 규칙 시간은 모두 틱으로 잰다.
export const ticks = (seconds) => Math.round(seconds * TICK_RATE);

export const TARGET = {
  hp: 100,
  // 방어구. 과녁마다 평면도(targets 의 vest, helmet)에서 켜고 끈다. 막는 비율은 무기의 관통력(weapons.js)이 정한다.
  armor: {
    vestDurability: 100, // 방탄복 내구도. 막은 피해만큼 닳고, 과녁이 다시 일어나면 다시 찬다.
    vestParts: ["body", "arms"], // 방탄복이 막는 부위
    helmetParts: ["head"], // 헬멧이 막는 부위 (헬멧은 닳지 않는다)
  },
  respawnTicks: ticks(3.0), // 쓰러진 뒤 다시 일어나기까지
  fallTicks: ticks(0.35), // 쓰러지거나 일어나는 동작 길이 (그림에만 쓴다)
  // 부위별 판정 상자. 과녁이 바라보는 방향 기준 폭(width), 앞뒤 두께(depth), 바닥에서 높이 [아래, 위].
  // side 가 있으면 가운데에서 좌우로 side 만큼 떨어진 자리에 하나씩, 두 개를 둔다.
  // 과녁 그림(view/targets.js)도 이 치수로 그린다. 부위별 피해 배율은 무기 수치표(weapons.js)에 있다.
  parts: {
    legs: { width: 0.4, depth: 0.22, z: [0, 0.85] },
    body: { width: 0.5, depth: 0.28, z: [0.85, 1.5] },
    // 팔: 몸통 양옆에 붙는다. side = 몸통 반폭 + 팔 반폭
    arms: { width: 0.1, depth: 0.14, z: [0.88, 1.47], side: 0.3 },
    head: { width: 0.22, depth: 0.24, z: [1.5, 1.78] },
  },
};

export const VIEW = {
  fov: 75, // 세로 시야각 (도)
  mouseSensitivity: 0.0022, // 마우스 1픽셀당 도는 각도
  pitchLimit: Math.PI / 2 - 0.01, // 위아래로 고개를 드는 한계
};
