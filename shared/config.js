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

// 확대한 채 움직일 때 조준경 흔들림 (sim/weapon.js 의 settlePosture). 흔들림 = 자세 퍼짐 × share 를 두 주기의 사인으로.
// 탄이 나가는 가운데 방향도 같이 흔들린다 (sim/game.js). 목표와 까닭은 docs/기획서.md '2-1 더함. 저격총 확대'
export const SCOPE_SWAY = { share: 0.7, periodX: 1.1, periodY: 0.7 };

// 플레이어의 체력과 방어구. 맞는 판정 상자는 과녁과 같은 부위(TARGET.parts)를 지금 몸 높이에 맞춰 늘이거나 줄인다.
// 맞았을 때 (sim/game.js 의 damagePlayer). 서버도 같은 sim 을 돌려 같은 값이 된다. 목표와 까닭은 docs/기획서.md '2-1 더함. 반동이 무겁다'.
export const HURT = {
  flinchPer10Deg: 0.6, // 피해 10마다 시점이 위로 튀는 각도 (도)
  flinchMaxDeg: 2.4, // 많아야
  flinchYawShare: 0.5, // 좌우로는 위로 튄 것의 이만큼 (왼쪽이나 오른쪽, hurtRng 로 고른다)
  slowSeconds: 0.4, // 맞은 뒤 이 동안
  slowScale: 0.65, // 걷는 빠르기 배율
  shownSeconds: 1.2, // 맞은 뒤 화면 가장자리가 붉고 쏜 쪽 화살표가 뜨는 시간 (client/src/main.js). 봇의 감각도 이 동안만 맞은 쪽을 안다 (5-5)
};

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

// 폭발의 겉모습 (계산 client/src/view/blastfx.js 와 view/impacts.js, 그리기 view/grenades.js 와 view/effects.js).
// 화면에만 있다: 피해와 섬광과 연기 공은 sim/grenade.js 가 정하고, 여기 숫자는 판정을 바꾸지 않는다.
// 목표와 까닭은 docs/화풍.md 2.5 이고, harness/blast.mjs 가 그 표를 읽어 잰다. 시간은 모두 틱, 길이는 m, 각도는 도.
// 그림은 파일로 받지 않고 캔버스에 그린다 (첫 로딩에 0바이트, 2.2 의 10MB 금).
export const BLAST = {
  // 불덩이: 크기와 자리가 다른 조각 여럿이 조금씩 늦게 피어 부풀며 옅어진다 (한 장이면 어디서 보아도 납작한 원판이다)
  fire: {
    pieces: 5,
    ticks: 14, // 조각 하나가 보이는 시간
    stagger: 2, // 조각마다 이만큼 늦게 핀다 (전체로는 ticks + stagger × (pieces - 1) 틱 보인다)
    size: [1.7, 3.1], // 조각 하나의 처음과 끝 지름 (2026-11-07 [1.4, 2.6] 에서 키움: 11.8m 에서 사람 키 72px 에 모자랐다)
    spread: 0.75, // 조각이 가운데에서 흩어지는 거리 (끝에서)
    flat: 0.6, // 흩어지는 방향이 위아래로 치우치는 정도 (1 이면 공처럼, 0 이면 납작하게)
    lift: 0.35, // 터진 자리에서 띄우는 높이 (조각 가운데는 지름의 floor 몫보다 낮지 않다)
    floor: 0.4, // 조각 가운데를 지름의 이만큼 위에 둔다. 처음 판은 땅에 반이 묻혀 11.8m 에서 사람 키보다 작게 보였다 (2026-11-07)
    rise: 1.1, // 올라가는 빠르기 (m/s)
    max: 4, // 동시에 보이는 폭발 불덩이 수 (넘으면 가장 오래된 것부터)
  },
  // 터진 뒤 남는 연기와 흙먼지: 두 겹이다. 연막탄과 달리 시야를 가리지 않는다 (판정에 없다).
  //  - 흙먼지(dust): 바닥을 따라 바깥으로 퍼지는 밝은 덩이. 어두운 실내 바닥과 그늘에서 보인다
  //  - 그을음 연기(soot): 가운데에서 위로 올라가는 짙은 덩이. 볕 받은 모래와 하늘 앞에서 보인다
  // 처음 판(덩이 16개, 짙기 0.42, 흙빛 0x8a7d6a 한 가지, 위로만 올라감)은 숫자로는 2.5초 남았지만 배포 빌드 화면에서는
  // 모래와 같은 빛이라 0.27초 뒤부터 거의 보이지 않았고, 실내에서는 천장 위로 나가 화면의 0.05% 만 덮었다
  // (2026-11-07, docs/화풍.md 2.5 의 screen_* 줄). 그보다 앞의 판은 2.9m 덩이 열둘을 0.72 로 겹쳐 좁은 골목에서
  // 덩이가 양쪽 담과 바닥에 잘린 반듯한 검은 네모로 보였다 (2026-11-06). 그래서 덩이는 1~2.4m 로 두고, 그릴 때 판을 카메라
  // 쪽으로 당겨 담에 잘리지 않게 한다 (view/grenades.js)
  smoke: {
    dust: 12, // 흙먼지 덩이 수
    soot: 8, // 그을음 연기 덩이 수 (모두 20개, docs/화풍.md 2.5 의 금 8~20)
    ticks: 170, // 보이는 시간 (2.83초. 3.5초 뒤에는 걷혀 있어야 한다)
    hold: 0.55, // 이만큼(몫) 지날 때까지 짙기를 지킨다 (1.5초까지 '여기서 터졌다' 가 남게)
    grow: 15, // 처음 이 틱 동안 짙어진다 (불덩이가 사는 동안은 연기가 불덩이를 덮지 않게 천천히)
    spreadTicks: 45, // 이 틱 동안 퍼지고 자란다 (0.75초. 0.5초에 이미 터진 자리를 덮게)
    dustSize: [1.3, 2.6], // 흙먼지 덩이의 처음과 끝 지름 (처음을 1.3m 로: 0.5초에 이미 터진 자리를 덮게)
    dustSpread: 1.7, // 흙먼지가 바깥으로 퍼지는 거리 (끝에서)
    dustOpacity: 0.9,
    dustColor: [0xe0d6c0, 0xbeb09a], // 밝은 흙먼지에서 중간 흙빛까지, 덩이마다 섞는다 (톤 매핑 없이 이 빛 그대로)
    sootSize: [0.8, 2.0],
    sootSpread: 0.7,
    sootRise: 0.7, // 올라가는 빠르기 (m/s). 끝에서 3.5m 남짓 (docs/화풍.md 2.5 의 금 4m 안)
    sootOpacity: 0.78,
    sootColor: [0x4a433b, 0x6e6457], // 그을음 섞인 짙은 연기, 덩이마다 섞는다
    toward: 0.35, // 그릴 때 판을 카메라 쪽으로 지름의 이만큼 당긴다 (덩이 바로 뒤 담에 반듯하게 잘리지 않게)
    // 그 자리의 빛: 연기 덩이는 빛을 받지 않고 정한 색 그대로 그려져, 어두운 실내에서 스스로 빛나는 하얀 덩이로 보였다
    // (2026-11-07 배포 빌드 장면). 터질 때 한 번 천장 아래인지, 해가 드는지 보고 색에 곱한다 (view/blastfx.js 의 blastShade).
    // 터지기 전 장면 밝기로 잡았다: 볕 받은 바깥 100~110, 그늘 70 남짓, 실내 복도 26. 실내는 연기가 묻히지 않게 조금 밝게 둔다
    shade: { indoor: 0.62, shadow: 0.7 },
    max: 3, // 동시에 보이는 폭발 연기 수
  },
  // 튀는 파편과 흙덩이: 바닥 재질의 부스러기 색으로 (IMPACT 의 chips). 총알 한 발보다 서너 배 많고 오래 간다
  debris: {
    count: 26,
    ticks: 36, // 보이는 시간 (0.6초)
    speed: [3, 7], // m/s
    up: [0.25, 1], // 날아가는 방향이 위로 치우치는 정도
    size: 1.6, // 그 재질 부스러기 크기의 이만큼
  },
  // 바닥과 담에 남는 그을음: 터진 자리에서 광선을 쏴 처음 닿는 면에 붙인다 (아래로 큰 것 하나, 둘레로 작은 것 spatter 장)
  scorch: {
    size: 1.8, // 가운데 자국의 지름
    spatterSize: [1, 1.4], // 둘레 자국의 지름
    spatter: 3,
    reach: 3, // 이만큼 안의 면에만 (m)
    from: 0.7, // 광선을 쏘는 높이 (터진 자리에서, m). 바닥에 붙어 터지므로 조금 띄워야 둘레로 퍼진다
    down: [0.35, 0.85], // 둘레 광선이 아래로 기운 정도
    lift: 0.002, // 면에서 띄운다 (총알 구멍과 같다. 더 띄우면 네 모서리가 면 위인지 보는 셈에 걸린다)
    max: 24, // 최근 것만 남긴다 (총알 구멍과 따로 센다)
  },
  // 가까이서 터지면 화면이 흔들린다 (화면에만, 조준과 탄은 sim 의 값 그대로다). 터진 자리가 안 보이면 0
  shake: {
    deg: 2.55, // 터진 자리에 선 것과 같을 때의 크기 (거리로 준다)
    reach: 14, // 이보다 멀면 0 (m)
    ticks: 24, // 0 으로 돌아오기까지 (0.4초)
    rise: 2, // 이 틱 만에 가장 크게 밀리고, 나머지 틱 동안 한쪽으로만 천천히 돌아온다.
    // 떨지 않는다: 처음 판은 8틱 주기로 떨었는데, 떨림의 꼭대기 장은 앞뒤 장이 서로 닮아 배포 빌드 영상의
    // 튐 지수가 12.94 로 '손이 튄다' 를 잡는 금 6 을 넘었다 (harness/playlive.mjs, 2026-11-07)
    yawShare: 0.45, // 좌우로는 아래위의 이만큼
  },
  // 둘레가 순간 밝아진다: 화면 전체를 따뜻한 한 겹으로 덮는다 (구운 빛 맵에는 실시간 광원이 들지 않는다, docs/맵.md 3.9)
  light: {
    strength: 0.42, // 터진 자리에 선 것과 같을 때의 짙기 (거리로 준다)
    reach: 16, // 이보다 멀면 0 (m)
    hold: 2, // 이 틱 동안 그대로
    ticks: 9, // 0 으로 돌아오기까지 (0.15초)
  },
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
  // 과녁의 겉모습(두 팀 군인, assets/soldier_*.glb, blender/soldier_v1.py)이 이 상자에 맞게 만들어져 있고, 단위 시험이
  // glb 의 부위별 꼭짓점과 이 상자를 대 본다 (client/test/target_view.test.js). 부위별 피해 배율은 무기 수치표(weapons.js)에 있다.
  parts: {
    legs: { width: 0.4, depth: 0.26, z: [0, 0.85] },
    // 몸통, 다리 두께와 팔은 2026-10-10 군인 겉모습(헐렁한 전투복)에 맞췄다 (처음 값 몸통 폭 0.5, 두께 0.28, 다리 두께
    // 0.22, 팔 폭 0.1, 두께 0.14, 높이 0.88~ 은 팔 꼭짓점의 46% 만 상자 안이었고, 옷을 부풀리자 몸통 앞뒤가 상자 밖으로
    // 나갔다). 팔 안쪽 끝은 몸통 바깥 끝과 붙는다 (겹치면 앞면이 가까운 몸통이 먼저 맞아 팔을 쏴도 몸통이 된다)
    body: { width: 0.4, depth: 0.34, z: [0.85, 1.5] },
    // 팔: 몸통 양옆에 내린 팔. side = 몸통 반폭 + 팔 반폭
    arms: { width: 0.18, depth: 0.18, z: [0.78, 1.47], side: 0.29 },
    head: { width: 0.22, depth: 0.24, z: [1.5, 1.78] },
  },
  // 자세마다 다른 판정 상자 (규칙 데이터). 여기 적은 부위만 parts 대신 쓴다. 과녁은 되쏘는 과녁이면 aim, 아니면 ready
  // (sim/targets.js 의 targetPosture). 플레이어의 몸은 parts 그대로다.
  // 팔은 군인이 팀 소총을 두 손으로 든 자세의 팔 마디(어깨, 팔꿈치, 손목, 손끝)를 따라 놓은 상자 셋씩: 위팔, 아래팔 앞쪽 반,
  // 아래팔 뒤쪽 반과 손. x 오른쪽, y 앞(과녁이 보는 쪽), 상자 가운데 기준 m. turn 은 상자를 위에서 보아 왼쪽으로 돌린 각도
  // (라디안, 상자의 depth 쪽이 팔 방향). 마디 자리는 2026-10-10 군인 동작에서 숨 쉬는 동안의 평균을 재서(harness/soldierlib.mjs)
  // 위팔 반지름 7cm, 아래팔 6cm, 손 5.5cm 로 감쌌다. 쉬는 자세(parts.arms)로 두면 겨눈 팔이 상자 밖으로 나가 보이는 팔을 쏴도
  // 맞지 않았다 (겨눈 자세에서 팔 꼭짓점이 상자 안에 든 몫 0.08, 0.15).
  postures: {
    ready: {
      arms: [
        { side: -1, x: -0.16, y: 0.05, turn: -0.69, width: 0.14, depth: 0.25, z: [1.15, 1.47] },
        { side: -1, x: -0.08, y: 0.15, turn: -0.71, width: 0.12, depth: 0.16, z: [1.08, 1.28] },
        { side: -1, x: -0.02, y: 0.3, turn: -0.21, width: 0.11, depth: 0.3, z: [0.96, 1.2] },
        { side: 1, x: 0.21, y: -0.12, turn: -1.02, width: 0.14, depth: 0.16, z: [1.1, 1.47] },
        { side: 1, x: 0.22, y: -0.04, turn: 0.41, width: 0.12, depth: 0.19, z: [1.09, 1.23] },
        { side: 1, x: 0.13, y: 0.09, turn: 0.72, width: 0.11, depth: 0.29, z: [1.06, 1.2] },
      ],
    },
    aim: {
      arms: [
        { side: -1, x: -0.13, y: 0.08, turn: -0.44, width: 0.14, depth: 0.33, z: [1.36, 1.5] },
        { side: -1, x: -0.05, y: 0.24, turn: -0.47, width: 0.12, depth: 0.19, z: [1.37, 1.49] },
        { side: -1, x: 0.04, y: 0.42, turn: -0.45, width: 0.11, depth: 0.34, z: [1.38, 1.55] },
        { side: 1, x: 0.24, y: -0.04, turn: -0.26, width: 0.14, depth: 0.32, z: [1.26, 1.47] },
        { side: 1, x: 0.22, y: 0.1, turn: 1.05, width: 0.12, depth: 0.18, z: [1.27, 1.43] },
        { side: 1, x: 0.1, y: 0.2, turn: 0.83, width: 0.11, depth: 0.28, z: [1.32, 1.52] },
      ],
    },
  },
};

// 군인 과녁의 동작 (그림에만 쓴다. 판정 상자는 동작과 상관없이 자세마다 정한 것 그대로, TARGET.postures). 동작은 군인 파일
// (assets/soldier_*.glb, 동작은 Quaternius Universal Animation Library 를 blender/soldier_v1.py 가 옮긴 것)에 들어 있고,
// 어느 동작을 몇 초째로 얼마나 섞을지는 view/soldierpose.js 가 게임 시계(틱)로 정한다. 숫자는 모두 틱.
export const SOLDIER = {
  fadeTicks: 4, // 동작을 바꿀 때 섞어 넘어가는 시간
  hitFadeInTicks: 1, // 맞은 동작은 거의 바로 (맞은 순간 움찔)
  // 맞은 동작은 이만큼만 섞는다 (나머지는 서 있던 동작). 동작 팩의 맞는 동작은 상체를 크게 젖혀 머리가 30cm 뒤로 가서
  // 판정 상자와 너무 벌어진다 (harness/soldierlib.mjs 로 잰다). 몸통 맞음을 0.7 로 섞으면 머리 상자 안 36%
  flinchWeight: { hit_head: 0.7, hit_chest: 0.45 },
  // 맞은 부위마다 움찔하는 동작. legs 는 동작 팩에 없어 무릎을 꺾고 골반을 기울여 휘청이게 만든다 (stagger)
  flinch: { head: "hit_head", body: "hit_chest", arms: "hit_chest", legs: "stagger" },
  // 각도는 라디안, drop 은 m. 처음 값(기울기 0.14, 허벅지 0.35, 정강이 0.75)은 머리가 옆으로 22cm 나가 머리 상자 안 0%
  stagger: { ticks: ticks(0.45), thigh: 0.22, calf: 0.5, roll: 0.045, drop: 0.03 },
  deathSpeed: 1.25, // 쓰러지는 동작(2.4초)을 이만큼 빠르게 (1.92초에 눕는다)
  turnTicks: ticks(0.2), // 쓰러지기 시작할 때 맞은 쪽 반대로 눕도록 몸을 돌리는 시간
  riseTicks: ticks(0.7), // 다시 일어나는 시간: 쓰러지는 동작을 거꾸로 튼다. 다시 서는 틱(respawnTicks)에 끝난다
  shootFadeTicks: 2,
  flashTicks: 3, // 되쏘는 군인의 총구 불꽃이 보이는 시간
};

// 조준선 (view/crosshair.js). 틈은 퍼짐에서 오고, 조준선만 쓰는 숫자는 이것뿐이다.
export const CROSSHAIR = {
  minGapPx: 3, // 퍼짐이 아주 작아도 갈래가 가운데에 붙지 않게 (서서 쏜 소총 첫 발 0.11° 는 화면에서 1px 이 안 된다)
  // 잘 보이게 (docs/기획서.md '조준선이 잘 보이는 기준'): 갈래 길이는 화면 높이에 비례, 가운데 선은 720px 마다 2px.
  // 빛깔과 1px 검은 테두리는 style.css 의 #crosshair
  armOfHeight: 0.017, // 720px 화면에서 12px
  thickPer720: 2,
};

export const VIEW = {
  fov: 75, // 세상을 보는 세로 시야각 (도). 조준과 판정은 이 카메라로 한다
  viewmodelFov: 40, // 1인칭 손과 총만 그리는 카메라의 세로 시야각 (도). 그 시절 게임처럼 좁게 해 총을 눈에서 떨어뜨려도 크고 덜 일그러진다. blender/arms_v1.py, harness/fit_view.py 와 같은 값
  mouseSensitivity: 0.0022, // 마우스 1픽셀당 도는 각도
  pitchLimit: Math.PI / 2 - 0.01, // 위아래로 고개를 드는 한계
  // 쏜 발의 시점 반동을 화면에만 이만큼의 틱에 나눠 그린다 (client/src/view/viewkick.js). 조준과 판정은 sim 의 반동 그대로.
  // 반동이 있는 무기의 가장 짧은 연사 간격(소총 6틱) 이하여야 다음 탄이 나갈 때 조준점이 탄 방향과 같다.
  kickTicks: 6,
  punchTicks: 3, // 한 발마다 화면 튐이 돌아오는 틱 (0.05초, view/viewkick.js)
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
    climbTicks: 3, // 들린 정도가 따라가는 시간 상수. 놓으면 화면 반동이 돌아오는 몫만큼 함께 내려온다
    jitterHoldTicks: 12, // 마지막 발 뒤 이 틱까지 좌우 흔들림을 붙잡고, 그 뒤로 가라앉는다
  },
};

// 쏘는 순간 꾸밈: 총구 불꽃, 탄피, 총구 연기 (계산은 client/src/view/shotfx.js, 그리기는 view/effects.js).
// 화면에만 있고 판정과 상관없다. 시간은 틱(게임 시계). 그림과 탄피 모델은 blender/effects_v1.py 가 만든다.
export const SHOTFX = {
  flash: {
    ticks: 2, // 총구 불꽃이 보이는 시간 (60Hz 두 장). 그동안 70% 크기로 줄고 옅어진다
    variants: 4, // assets/fx/muzzle_0~3.png 가운데 발마다 하나
    size: { rifle: 0.42, pistol: 0.28, sniper: 0.5, smg: 0.34 }, // 1인칭 장면에서 한 변 (m)
    ahead: 0.3, // 불꽃 가운데를 총구에서 한 변의 이만큼 앞에 둔다
    sizeJitter: 0.15, // 발마다 크기를 ±15%
  },
  shell: {
    max: 40, // 동시에 있는 탄피의 상한. 넘으면 가장 오래된 것부터 지운다 (오래 쏴도 그리는 양이 늘지 않게)
    restTicks: ticks(3), // 바닥에 멈춘 뒤 남는 시간
    sinkTicks: ticks(0.4), // 그 뒤 바닥으로 가라앉아 사라지는 시간
    // 튕김 (sim/grenade.js 의 stepBall 에 넘긴다). 중력은 게임(20)보다 약하게 해 화면 안에서 포물선이 보이게 한다
    radius: 0.006,
    gravity: 12,
    restitution: 0.45,
    friction: 0.6,
    restSpeed: 0.35,
    maxStep: 0.03,
    // 배출구: 총 좌표 (m, three.js: +x 오른쪽, +y 위, +z 뒤). 1인칭 묶음의 총 자리에서 세상으로 옮긴다
    port: { rifle: [0.026, 0.088, -0.11], pistol: [0.014, 0.092, -0.045], sniper: [0.022, 0.104, 0.02], smg: [0.026, 0.088, -0.08] },
    // 나가는 방향 (총 좌표, 위로 튀며 오른쪽으로)과 빠르기 (m/s, 발마다 ±jitter)
    dir: [0.4, 1, 0.1],
    speed: { rifle: 2.3, pistol: 1.9, sniper: 1.7, smg: 2.1 },
    scale: 1.6, // 그리는 크기 배율. 실제 크기(소총 45mm)로는 2m 앞 바닥에서 10px 남짓이라 그 시절 게임처럼 키워 그린다
    speedJitter: 0.2,
    spin: 25, // 날아가며 도는 빠르기 (rad/s, 발마다 ±40%)
    sound: { minSpeed: 0.6, bounces: 3 }, // 이 빠르기 넘게 부딪치면 소리, 탄피마다 처음 세 번까지
    // 저격총은 쏜 뒤 노리쇠를 열 때(손 동작 소리 boltOpen) 나온다. 나머지는 쏜 틱에
    ejectOnCue: { sniper: "boltOpen" },
  },
  smoke: {
    minShots: 3, // 이 발 넘게 이어 쏘고 멈추면 총구에서 연기
    puffs: 3,
    ticks: ticks(1.0), // 한 덩이가 보이는 시간
    max: 12, // 동시에 있는 덩이의 상한
    rise: 0.25, // 올라가는 빠르기 (m/s)
    size: [0.08, 0.3], // 처음과 끝 크기 (m)
    opacity: 0.5,
    color: 0x8a8a8a, // 그림(흰 회색)에 곱하는 색. 밝은 벽 앞에서도 보이게
  },
};

// 맞은 자리의 흔적: 총알 구멍과 재질마다 튀는 것 (계산은 client/src/view/impacts.js, 그리기는 view/effects.js).
// 화면에만 있고 판정과 상관없다. 재질은 맞은 상자의 material (평면도 maps/*.json 의 materials). 시간은 틱.
export const IMPACT = {
  holes: {
    max: 150, // 최근 구멍만 남긴다 (넘으면 가장 오래된 것부터 지운다). 재질이 달라도 합쳐서 센다
    // 한 변 (m). 보이는 지름 6~11cm, 어두운 가운데 1.5~4.5cm 안 (harness/holelib.mjs 가 3, 6, 10m 에서 잰다).
    // 2026-10-10 처음 값(돌 0.07, 나무 0.065, 쇠 0.05)은 멀리서 점이었고, 두 번째 값(0.18)은 3m 에서 21px 로 포탄 자국 같았다
    size: { stone: 0.11, wood: 0.11, metal: 0.11, dirt: 0.11, tile: 0.11 },
    lift: 0.002, // 면에서 이만큼 띄워 붙인다 (깜빡이지 않게. 깊이 정밀도는 20m 앞에서 0.5mm 쯤)
  },
  particles: {
    max: 240, // 동시에 있는 튀는 것의 상한
    dustMax: 16, // 그중 먼지 덩이의 상한
    gravity: 12,
  },
  // 재질마다 튀는 것. ticks 는 보이는 시간 (모두 18틱 = 0.3초 안), speed 는 m/s, size 는 m
  stone: {
    dust: { count: 3, ticks: 18, size: [0.08, 0.3], speed: 0.5, color: 0x7c766c },
    chips: { count: 6, ticks: 16, size: [0.01, 0.018], speed: [1.5, 3.2], color: [0.2, 0.19, 0.17] }, // 해 아래에서 회색으로 보이는 색 (선형)
  },
  wood: {
    dust: { count: 1, ticks: 14, size: [0.05, 0.18], speed: 0.4, color: 0x5e4026 },
    chips: { count: 6, ticks: 18, size: [0.007, 0.013], length: 3.5, speed: [1.2, 2.6], color: [0.22, 0.11, 0.04] },
  },
  metal: {
    sparks: { count: 9, ticks: [5, 12], length: 0.04, speed: [3, 6.5], color: [1.0, 0.5, 0.08] }, // 더하기 섞기라 밝은 면 위에서 희게 날아가지 않게 주황 쪽으로
  },
  // 볕골의 새 바닥 재질 (기획서 2-2-6). 다진 흙은 흙먼지가 크게 피고 흙덩이가 조금, 닳은 타일은 먼지가 적고
  // 깨진 흰 조각이 많이 튄다. 색은 그 재질의 텍스처에서 고른 것이다 (blender/kit_byeotgol.py 의 dirt, tile)
  dirt: {
    dust: { count: 4, ticks: 20, size: [0.1, 0.36], speed: 0.45, color: 0x8a7254 },
    chips: { count: 4, ticks: 14, size: [0.008, 0.016], speed: [1.0, 2.2], color: [0.16, 0.12, 0.07] },
  },
  tile: {
    dust: { count: 2, ticks: 16, size: [0.06, 0.22], speed: 0.55, color: 0x9a9284 },
    chips: { count: 7, ticks: 16, size: [0.01, 0.02], speed: [1.6, 3.4], color: [0.5, 0.46, 0.39] },
  },
  // 사람(군인 과녁)을 맞혔을 때의 피. 핏방울과 붉은 안개는 맞은 자리에서 탄이 날아간 쪽(쏜 반대쪽)으로 튄다.
  // 핏자국은 맞은 자리에서 탄이 날아간 쪽으로 조금 아래로 reach 안의 벽이나 바닥에 남는다. 머리는 더 크고 많다.
  // 다른 사람을 맞힌 들어간 자리의 피 안개 (기획서 3-7, docs/화풍.md 2.6): 맞은 점에서 쏜 쪽으로 당긴 자리에서 쏜 쪽으로 퍼진다.
  // 탄 방향으로 튀는 피(blood)만 있을 때는 몸 너머로 튀어, 쏜 사람에게 0.1초 안에 머리 넓이의 0.00 ~ 0.27 만 보였다 (금 0.5).
  // 처음부터 크게(0.3m) 밝은 빨강으로: 짙은 피(0x9a1812)는 적호 군복(짙은 자주) 위에서 멀리 ΔE 10 남짓이었다
  bloodMist: {
    // 넓이는 피 안개 판이 맡는다: 그림은 view/effects.js 가 그린 가장자리만 옅은 판 (연기 판은 가운데만 짙어 옅은 파랑 군복 위에서
    // 분홍으로 섞였다). alpha: 판의 짙기 (다른 재료는 0.85, 반투명하면 청랑 군복 위에서 보라로 섞였다)
    // minDeg: 화면에서 이 각도(도) 아래로 작아지지 않는다 (멀리서도 맞힘이 읽히게. 2.4도는 화면 높이 720px, 세로 시야각 75도에서 20px).
    // 물리 크기로만 두면 멀리 15m 에서 짙은 가운데가 몇 px 라, 옅은 파랑 군복 위에서는 분홍으로 섞여 0.1초 안 넓이가 머리의 0.1 이었다
    dust: { count: 6, ticks: 14, size: [0.4, 0.6], speed: 0.6, color: 0xd01a1a, alpha: 1, minDeg: 2.4 },
    // 잔 핏방울. drag: 틱마다 빠르기에 곱한다 (처음 0.1초에 퍼지고 그 뒤로는 거의 더 퍼지지 않는다). 한 변 9 ~ 14cm 로 키웠던 판은
    // 가까이에서 빨간 상자 무더기로 보였다 (화면 숫자는 하한에 닿았지만 피로 보이지 않았다, 2026-11-07)
    chips: { count: 16, ticks: 14, size: [0.025, 0.045], speed: [1.5, 3.0], drag: 0.9, color: [0.6, 0.01, 0.01], minDeg: 0.35 },
    pull: 0.3, // 맞은 점(판정 상자의 겉)에서 쏜 쪽으로 (m). 군인 그림의 배낭과 팔이 판정 상자보다 튀어나와 있다
    spread: 1.0,
    head: 1.3, // 머리를 맞히면 수를 이만큼
  },
  blood: {
    // 처음 값(안개 2덩이 0.1~0.32m 0x6a0c0a, 방울 10개 0.8~1.6cm)은 3m 에서 몸 위의 어두운 점 몇 개로만 보였다
    dust: { count: 3, ticks: 18, size: [0.16, 0.5], speed: 1.0, color: 0x9a1812 },
    chips: { count: 16, ticks: 24, size: [0.012, 0.024], speed: [1.8, 4.2], color: [0.32, 0.015, 0.01] },
    spread: 0.45, // 튀는 방향이 탄 방향에서 퍼지는 정도 (1 이면 45도 남짓)
    head: 1.6, // 머리를 맞히면 튀는 것의 수와 핏자국 크기를 이만큼
    stains: {
      max: 40, // 최근 핏자국만 남긴다 (총알 구멍과 따로 센다)
      reach: 2.5, // 맞은 자리에서 이만큼 안의 벽이나 바닥에만 (m)
      drop: 0.35, // 탄 방향에 아래로 이만큼 더해 (피는 떨어지며 묻는다)
      size: 0.34, // 한 변 (m). 머리는 head 배
      lift: 0.003,
    },
  },
};
