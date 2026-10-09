// 움직임과 화면의 숫자를 모아 둔 곳. 손맛을 바꾸려면 이 파일만 고친다.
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
};

export const MOVE = {
  runSpeed: 5.0, // 그냥 걸을 때 (m/s)
  walkSpeed: 2.2, // Shift 를 누르고 천천히 걸을 때 (m/s)
  groundAccel: 50, // 땅에서 원하는 속도로 붙는 빠르기 (m/s²)
  airAccel: 8, // 공중에서 방향을 바꾸는 빠르기 (m/s²)
  gravity: 20, // 아래로 당기는 힘 (m/s²)
  jumpHeight: 1.0, // 점프로 발이 올라가는 높이. 0.8m 상자에 올라서고 1.2m 상자는 못 넘는다.
};

// 초를 틱 수로 바꾼다. 규칙 시간은 모두 틱으로 잰다.
const ticks = (seconds) => Math.round(seconds * TICK_RATE);

export const WEAPON = {
  magSize: 30, // 탄창
  fireIntervalTicks: ticks(0.1), // 연사 간격 (1초에 10발)
  reloadTicks: ticks(2.0), // 재장전에 걸리는 시간
  damage: 34, // 몸통 한 발 피해
  range: 200, // 탄이 닿는 거리 (m)
  // 퍼짐: 조준 방향에서 벗어나는 최대 각도. 쏠수록 커지고 멈추면 줄어든다.
  baseSpread: 0.002, // 첫 발
  spreadPerShot: 0.004, // 한 발 쏠 때마다 더해지는 양
  maxSpread: 0.05, // 아무리 쏴도 이보다 커지지 않는다
  spreadRecoverPerTick: 0.003, // 쏘지 않는 틱마다 줄어드는 양
};

export const TARGET = {
  hp: 100,
  respawnTicks: ticks(3.0), // 쓰러진 뒤 다시 일어나기까지
  fallTicks: ticks(0.35), // 쓰러지거나 일어나는 동작 길이 (그림에만 쓴다)
  // 부위별 피해 배율
  multiplier: { head: 4, body: 1, legs: 0.75 },
  // 부위별 판정 상자. 과녁이 바라보는 방향 기준 폭(width), 앞뒤 두께(depth), 바닥에서 높이 [아래, 위]
  parts: {
    legs: { width: 0.4, depth: 0.22, z: [0, 0.85] },
    body: { width: 0.5, depth: 0.28, z: [0.85, 1.5] },
    head: { width: 0.22, depth: 0.24, z: [1.5, 1.78] },
  },
};

export const VIEW = {
  fov: 75, // 세로 시야각 (도)
  mouseSensitivity: 0.0022, // 마우스 1픽셀당 도는 각도
  pitchLimit: Math.PI / 2 - 0.01, // 위아래로 고개를 드는 한계
};
