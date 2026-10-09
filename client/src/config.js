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

export const VIEW = {
  fov: 75, // 세로 시야각 (도)
  mouseSensitivity: 0.0022, // 마우스 1픽셀당 도는 각도
  pitchLimit: Math.PI / 2 - 0.01, // 위아래로 고개를 드는 한계
};
