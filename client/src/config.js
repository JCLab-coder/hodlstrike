// 움직임과 화면의 숫자를 모아 둔 곳. 손맛을 바꾸려면 이 파일만 고친다. 총의 숫자는 무기 수치표(weapons.js)에 있다.
// 길이는 m, 시간은 초, 각도는 라디안이다.

// 게임 시계: 1초에 몇 번 움직임을 계산하는지. 모든 움직임은 이 간격으로만 진행한다.
export const TICK_RATE = 60;
export const TICK_SECONDS = 1 / TICK_RATE;
// 초를 틱 수로 바꾼다. 규칙 시간은 모두 틱으로 잰다.
export const ticks = (seconds) => Math.round(seconds * TICK_RATE);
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

// 플레이어의 체력과 방어구. 맞는 판정 상자는 과녁과 같은 부위(TARGET.parts)를 지금 몸 높이에 맞춰 늘이거나 줄인다.
export const HEALTH = {
  hp: 100,
  vest: true, // 방탄복을 입고 시작한다 (몸통, 팔. 막는 비율은 쏜 무기의 관통력)
  armor: 100, // 방탄복 내구도
  respawnTicks: ticks(3.0), // 쓰러진 뒤 시작 자리에서 다시 시작하기까지
};

// 되쏘는 과녁 (평면도의 targets 에서 shoots: true). 봇 AI 는 5단계라 아주 단순하게: 보이면 정해진 간격으로 쏜다.
export const SHOOTER = {
  fovDeg: 140, // 과녁이 보는 쪽 좌우 70도 안만 본다
  range: 30, // 이보다 멀면 안 쏜다 (m)
  reactionTicks: ticks(0.6), // 처음 보고 첫 발까지
  intervalTicks: ticks(1.2), // 쏘는 간격
  spread: 0.15, // 퍼짐 (rad). 잘 빗나가게: 4m 에서 33%, 6m 에서 23% 맞힌다 (2026-10-10 sim 으로 잼).
  damage: 20, // 몸통 한 발 (부위 배율은 소총과 같다)
  armorPenetration: 0.6,
  seed: 4242, // 과녁이 쓰는 난수의 씨앗. 플레이어 퍼짐의 난수와 따로 둔다.
};

// 발소리: 땅을 딛고 '달리기' 자세(Shift 없이 걷기, config 의 POSTURE)로 움직일 때만 보폭마다 낸다.
// Shift 로 천천히 걷기, 앉아 걷기, 공중에서는 나지 않는다.
export const FOOTSTEP = {
  stride: 2.0, // 한 발소리마다 움직인 거리 (m)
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
  fov: 75, // 세상을 보는 세로 시야각 (도). 조준과 판정은 이 카메라로 한다
  viewmodelFov: 40, // 1인칭 손과 총만 그리는 카메라의 세로 시야각 (도). 그 시절 게임처럼 좁게 해 총을 눈에서 떨어뜨려도 크고 덜 일그러진다. blender/arms_v1.py, harness/fit_view.py 와 같은 값
  mouseSensitivity: 0.0022, // 마우스 1픽셀당 도는 각도
  pitchLimit: Math.PI / 2 - 0.01, // 위아래로 고개를 드는 한계
  // 쏜 발의 시점 반동을 화면에만 이만큼의 틱에 나눠 그린다 (client/src/view/viewkick.js). 조준과 판정은 sim 의 반동 그대로.
  // 반동이 있는 무기의 가장 짧은 연사 간격(소총 6틱) 이하여야 다음 탄이 나갈 때 조준점이 탄 방향과 같다.
  kickTicks: 6,
};

// 1인칭 손 동작 (client/src/view/viewmodel.js, 동작 모양은 blender/arms_actions.py). 시간은 틱.
// 꺼내기, 장전, 쏘기, 휘두르기, 던지기의 길이는 무기 수치표의 drawTicks, reloadTicks, fireIntervalTicks 를 쓴다.
export const VIEWMODEL = {
  dryTicks: ticks(0.25), // 빈 탄창으로 방아쇠를 당기는 동작 (수치표에 시간이 없다)
  fadeTicks: 3, // 같은 무기에서 동작이 바뀔 때 앞 자세에서 섞어 넘어가는 틱 수
  // 몸을 따라 움직이는 손과 총의 흔들림 (client/src/view/sway.js). 화면에만 있고 조준과 탄에는 상관없다.
  // 길이는 m(눈 좌표: x 오른쪽, y 위, z 뒤), 각도는 도. 시간은 틱. 크기를 잰 값은 docs/화풍.md 3.1.
  sway: {
    runSpeed: 5.0, // 이 빠르기(m/s, 그냥 움직이기)에서 걸음 흔들림이 아래 크기다. 느리면 빠르기에 비례해 작다
    stride: 2.0, // 한 걸음 (m). 걸음마다 아래위 한 번, 두 걸음마다 좌우 한 번 (8자)
    bobUp: 0.012, // 걸음 흔들림 아래위
    bobSide: 0.014, // 좌우
    bobRoll: 1.6, // 기울기 (도)
    crouchScale: 0.6, // 앉아 걸을 때는 이만큼 더 작게
    settleTicks: 6, // 걸음 흔들림 크기가 따라가는 시간 상수. 키를 놓으면 몸이 서는 6틱까지 더해 17틱(0.28초)에 10% 아래로 가라앉는다
    breathUp: 0.0012, // 숨 쉬기 아래위 (서 있을 때, 걸으면 그만큼 줄어든다)
    breathPitch: 0.25, // 숨 쉬기 앞 들기 (도)
    breathTicks: 240, // 숨 한 번 (4초)
    lagGain: 0.6, // 시점이 한 틱에 돈 각도의 이만큼 총이 반대로 늦는다
    lagMax: 4.0, // 늦는 각도의 끝 (도)
    lagTicks: 4, // 늦은 총이 따라오는 시간 상수
    airDrop: 0.015, // 공중에 뜨면 총이 이만큼 내려간다
    airPitch: -1.5, // 그때 총구가 숙는 각도 (도)
    airTicks: 5,
    landDip: 0.025, // 땅에 닿을 때 한 번 눌리는 깊이 (떨어진 빠르기 6m/s 에서. 느리면 작게, 30% 아래로는 안 줄인다)
    landTicks: 15, // 눌렸다 돌아오는 시간
    crouchPos: [-0.012, -0.01, 0.008], // 앉으면 총이 이만큼 옮겨 가고
    crouchRoll: 5.0, // 왼쪽으로 이만큼 기운다 (도)
    climbPerShot: 0.35, // 연사 한 발마다 총구가 들리는 각도 (도)
    climbMax: 3.0,
    climbBack: 0.003, // 한 발마다 뒤로 밀리는 거리
    climbBackMax: 0.015,
    jitter: 0.35, // 연사할 때 발마다 좌우로 흔들리는 각도의 끝 (도, 발 수로 정해지는 값)
    climbTicks: 3, // 올라가는 쪽 시간 상수 (돌아오는 쪽은 4배)
  },
};
