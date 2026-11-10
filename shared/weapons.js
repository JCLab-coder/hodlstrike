// 무기 수치표. 무기의 숫자는 모두 여기 한 곳에만 둔다. 손맛을 바꾸려면 이 표만 고친다.
// 길이는 m, 시간은 틱(ticks(초) 로 적는다), 각도는 라디안이다.
// 무기마다 같은 칸을 가진다. "아직 안 씀" 이라고 적힌 칸은 자리만 만들어 둔 것이고, 게임이 읽기 시작하면 그 표시를 지운다.
// 이름은 우리가 지은 것이다(우리 땅의 새 이름). 원작 총 이름은 쓰지 않는다.
// 표에 적은 차례가 마우스 휠로 넘기는 차례다.
//
// 칸:
//   kind        "gun" 총 | "melee" 근접 (탄창, 재장전, 퍼짐이 없고 range 안에서만 맞는다)
//   slot        숫자키 칸. 1 주무기, 2 권총, 3 칼. 같은 칸에 둘 이상이면 그 키를 다시 눌러 넘긴다.
//   drawTicks   꺼내는 시간. 그동안은 쏘거나 휘두르지 못한다.
//   semiAuto    true 면 방아쇠를 한 번 당길 때 한 발 (누르고 있어도 더 나가지 않는다)
//   scope       조준경 { levels: 확대 단계마다 세로 시야각(도, 오른쪽 클릭 한 번, 두 번), unscopedSpread: 확대하지 않고 쏠 때
//               가장 작은 퍼짐 } 또는 null. 목표와 까닭은 docs/기획서.md '2-1 더함. 저격총 확대'
//   role        무기 칸 안내에 보이는 하는 일 (소총, 저격총 등)
//   cone        근접 무기의 판정 너비: 가운데 줄이 빗나가면 위아래 좌우로 이 각도만큼 벌린 줄도 본다
//   spread      퍼짐 { base, perShot, max, recoverPerTick: 쏠수록 쌓이는 퍼짐,
//                     posture: 자세마다 { scale, add }. 쏠 때 퍼짐 = 쌓인 퍼짐 × scale + 자세 퍼짐,
//                     moveGrowPerTick, moveRecoverPerTick: 자세 퍼짐은 한 틱에 뛰지 않고 그 자세의 add 로 틱마다 이만큼씩
//                     다가간다 (커질 때와 작아질 때) }
//               자세는 stand 서기, walk 걷기(Shift), run 달리기, jump 공중, crouch 앉기 (config.js 의 POSTURE)
//               목표와 까닭은 docs/기획서.md '2-1 더함. 조준선이 벌어지고 모인다' 의 표. 조준선 틈이 이 퍼짐이다.
//   throw       수류탄 { speed: 던지는 빠르기(m/s), fuseTicks: 손을 떠나 터지기까지 } (kind "grenade")
//   blast       폭발 { damage: 터진 자리 피해, radius: 이 거리에서 0 이 된다 (그사이는 거리에 비례해 준다) }
//   flash       섬광 { radius, holdTicks: 정면으로 보면 하얗게 머무는 시간, fadeTicks: 옅어지는 시간 }
//   smoke       연막 { radius: 연기 공 반지름, growTicks: 다 퍼지기까지, durationTicks: 터진 뒤 남는 시간, fadeTicks: 끝에 옅어지는 시간 }
//   recoil      반동 { pattern: 연사 n 번째 발 뒤에 시점이 튀는 [오른쪽, 위] 각도 목록 (다 쓰면 마지막 칸을 되풀이),
//                     recoverPerTick: 쏘지 않는 틱마다 원래 자리로 돌아오는 각도 }. sim/recoil.js 가 쓴다.
//               목표와 까닭은 docs/기획서.md '2-1 더함. 반동이 무겁다' 의 표.
//   moveSpeedMultiplier  들고 있을 때 달리는(걷는) 빠르기 배율. scopedMoveSpeedMultiplier 는 확대한 채 (저격총).
//               목표와 까닭은 docs/기획서.md '2-1 더함. 무기 무게와 칼 찌르기'
//   viewPunch   한 발마다 화면이 짧게 위로 튀는 각도. 보이기만 하고 조준과 탄에는 영향이 없다 (view/viewkick.js)

import { ticks } from "./config.js";

// 튀지 않는 무기(칼). 다른 무기로 쏘다 바꿔 들어도 시점은 돌아와야 하니 돌아오는 양은 둔다.
const NO_RECOIL = { pattern: [], recoverPerTick: 0.0015 };

// 자세와 상관없는 퍼짐 (칼)
const NO_POSTURE = { stand: { scale: 1, add: 0 }, walk: { scale: 1, add: 0 }, run: { scale: 1, add: 0 }, jump: { scale: 1, add: 0 }, crouch: { scale: 1, add: 0 } };
const NO_SPREAD = { base: 0, perShot: 0, max: 0, recoverPerTick: 0, posture: NO_POSTURE, moveGrowPerTick: 0, moveRecoverPerTick: 0 };

// 도를 라디안으로 (퍼짐은 기획서 표와 대 보기 쉽게 도로 적는다)
const deg = (d) => (d * Math.PI) / 180;

// 칸을 n 번 되풀이한다 (패턴을 읽기 쉽게 적으려고)
const times = (n, step) => Array.from({ length: n }, () => step);

export const WEAPONS = {
  // 소총: 기본 주무기, 중간 거리
  rifle: {
    name: "참매",
    role: "소총",
    kind: "gun",
    slot: 1,
    damage: 34, // 몸통 한 발 피해
    // 부위별 피해 배율. 한 발 피해 = damage × 배율. 과녁의 부위(config.js 의 TARGET.parts)마다 하나씩 둔다.
    partMultiplier: { head: 4, body: 1, arms: 0.8, legs: 0.75 },
    fireIntervalTicks: ticks(0.1), // 연사 간격 (1초에 10발)
    magSize: 30, // 탄창
    reloadTicks: ticks(2.0), // 재장전에 걸리는 시간
    drawTicks: ticks(0.6),
    semiAuto: false,
    scope: null,
    range: 200, // 탄이 닿는 거리
    armorPenetration: 0.8, // 관통력: 방탄복이나 헬멧을 맞았을 때 뚫고 들어가는 피해 비율. 나머지(1 - 이 값)를 막는다.
    // 퍼짐: 조준 방향에서 벗어나는 최대 각도. 쏠수록 커지고 멈추면 줄어든다.
    // 처음 세 발은 10m 머리 안, 10발이 넘으면 10m 몸통쯤. 상한은 반동을 끌어내린 30발이 10m 에서 25cm 안에 묶이게.
    spread: {
      base: deg(0.11), // 첫 발: 30m 머리(0.21°)도 맞는다
      perShot: deg(0.1), // 한 발 쏠 때마다 더해지는 양 (3발째 0.31°, 10발 뒤 1.11°)
      max: deg(1.2), // 아무리 쏴도 이보다 커지지 않는다
      recoverPerTick: deg(0.052), // 쏘지 않는 틱마다 줄어드는 양 (상한에서 첫 발까지 0.35초)
      // 서서 쏘는 것이 기준. 걸으면 10m 머리는 맞고, 뛰면 10m 몸통 반폭의 두 배, 공중에서는 거의 못 맞힌다. 앉으면 더 모인다.
      posture: {
        stand: { scale: 1, add: 0 }, // 0.11°
        walk: { scale: 1, add: deg(0.5) }, // 0.6°
        run: { scale: 1, add: deg(2.4) }, // 2.5°
        jump: { scale: 1.5, add: deg(4.8) }, // 5°
        crouch: { scale: 0.6, add: 0 }, // 0.07°
      },
      moveGrowPerTick: deg(0.35), // 뛰기까지 0.12초, 공중 퍼짐까지 0.23초
      moveRecoverPerTick: deg(0.135), // 뛰다 멈추면 0.3초에 모인다
    },
    // 첫 발은 0.9° 들리고, 둘째와 셋째 발은 조금만(10m 몸통 안), 넷째 발부터 한 발에 1° 안팎으로 크게 올라 10발이면 9.4°
    // (10m 에서 1.6m 위). 11발째부터는 오른쪽, 왼쪽, 오른쪽, 왼쪽으로 흔들리며 조금씩 오른다
    recoil: {
      pattern: [
        [0, deg(0.9)], [0, deg(0.5)], [0, deg(0.6)], [0, deg(0.8)], [0, deg(1.0)],
        [0, deg(1.1)], [0, deg(1.2)], [0, deg(1.2)], [0, deg(1.1)], [0, deg(1.0)],
        ...times(4, [deg(0.4), deg(0.25)]),
        ...times(7, [deg(-0.45), deg(0.15)]),
        ...times(7, [deg(0.45), deg(0.1)]),
        ...times(2, [deg(-0.4), deg(0.05)]),
      ],
      recoverPerTick: 0.0015, // 1초에 5.2°. 10발 오름(9.4°)이 1.8초에 돌아온다
    },
    viewPunch: deg(0.4),
    // 거리 감소율: 10m 갈 때마다 피해가 이 비율만큼 남는다. 피해 × falloff^(거리 / 10). 1 이면 줄지 않는다.
    falloff: 0.98,
    moveSpeedMultiplier: 0.92, // 들고 있을 때 달리는 빠르기 배율 (주무기의 기본, 10m 를 0.17초 늦게)
  },

  // 저격총: 조준경, 한 발이 강함(몸통 한 발), 느린 연사. 확대하지 않고 쏘면 크게 퍼진다.
  sniper: {
    name: "수리",
    role: "저격총",
    kind: "gun",
    slot: 1,
    damage: 115,
    partMultiplier: { head: 4, body: 1, arms: 0.8, legs: 0.75 },
    fireIntervalTicks: ticks(1.5),
    magSize: 5,
    reloadTicks: ticks(3.0),
    drawTicks: ticks(1.0),
    semiAuto: true,
    // 1단계 30°: 40m 머리 14px, 2단계 12°: 36px. 확대하지 않으면 10m 사람도 운에 맡긴다
    scope: { levels: [30, 12], unscopedSpread: deg(5) },
    range: 200,
    armorPenetration: 0.95,
    // 확대하지 않으면 scope.unscopedSpread 보다 작아지지 않는다. 확대해 서면 50m 머리도, 확대해도 걸으면 30m 몸통 밖.
    spread: {
      base: deg(0.03),
      perShot: 0,
      max: deg(0.03),
      recoverPerTick: deg(0.03),
      posture: {
        stand: { scale: 1, add: 0 }, // 0.03°
        walk: { scale: 1, add: deg(0.97) }, // 1°
        run: { scale: 1, add: deg(3.47) }, // 3.5°
        jump: { scale: 1, add: deg(6.97) }, // 7°
        crouch: { scale: 0.5, add: 0 }, // 0.015°
      },
      moveGrowPerTick: deg(0.4), // 뛰기까지 0.15초
      moveRecoverPerTick: deg(0.145), // 뛰다 멈추면 0.4초에 모인다
    },
    // 한 발에 크게 튀고, 다음 발(1.5초)까지는 돌아온다
    recoil: { pattern: [[0.004, 0.05]], recoverPerTick: 0.0012 },
    viewPunch: deg(1.8), // 한 발이 무거워 화면 튐도 가장 크다
    falloff: 0.99,
    moveSpeedMultiplier: 0.84, // 무거워 자리 잡기까지 느리다
    scopedMoveSpeedMultiplier: 0.6, // 확대한 채로는 (확대하고 뛰어다니며 쏘기를 막는다)
  },

  // 권총: 반자동, 보조 무기. 빨리 꺼내고 가까이서 쓸 만하다.
  // 기관단총: 빠른 연사, 짧은 거리 (거리 감소가 크다). 가까이 몰려 들어갈 때의 주무기. 이름은 빠르게 나는 새 (기획서 4-6)
  smg: {
    name: "제비",
    role: "기관단총",
    kind: "gun",
    slot: 1,
    damage: 26, // 몸통 한 발 (참매 34)
    partMultiplier: { head: 4, body: 1, arms: 0.8, legs: 0.75 },
    fireIntervalTicks: ticks(0.07), // 4틱, 1초에 15발 (참매 10발). 화면 반동은 이 4틱에 나눠 그린다 (view/viewkick.js, 기획서 4-6)
    magSize: 25,
    reloadTicks: ticks(1.8),
    drawTicks: ticks(0.5),
    semiAuto: false,
    scope: null,
    range: 120,
    armorPenetration: 0.6, // 참매 0.8
    // 첫 발은 참매보다 넓지만, 걷고 뛸 때는 덜 벌어진다 (몰려 들어가며 쏘는 무기)
    spread: {
      base: deg(0.25),
      perShot: deg(0.12),
      max: deg(1.8),
      recoverPerTick: deg(0.06),
      posture: {
        stand: { scale: 1, add: 0 },
        walk: { scale: 1, add: deg(0.35) },
        run: { scale: 1, add: deg(1.6) },
        jump: { scale: 1.4, add: deg(3.6) },
        crouch: { scale: 0.6, add: 0 },
      },
      moveGrowPerTick: deg(0.35),
      moveRecoverPerTick: deg(0.15),
    },
    // 한 발은 참매보다 작게 들리지만 빨리 쌓인다. 10발이면 6.5° 남짓, 그 뒤 좌우로 흔들린다
    recoil: {
      pattern: [
        [0, deg(0.6)], [0, deg(0.4)], [0, deg(0.5)], [0, deg(0.6)], [0, deg(0.7)],
        [0, deg(0.7)], [0, deg(0.8)], [0, deg(0.8)], [0, deg(0.7)], [0, deg(0.6)],
        ...times(5, [deg(0.35), deg(0.15)]),
        ...times(6, [deg(-0.4), deg(0.1)]),
        ...times(6, [deg(0.4), deg(0.05)]),
      ],
      recoverPerTick: 0.0018,
    },
    viewPunch: deg(0.3),
    // 거리 감소: 10m 마다 0.85 (참매 0.98). 5m 24.0, 20m 18.8 (참매 33.7, 32.7)
    falloff: 0.85,
    moveSpeedMultiplier: 0.97, // 참매보다 가볍다
  },

  pistol: {
    name: "물총새",
    role: "권총",
    kind: "gun",
    slot: 2,
    damage: 26,
    partMultiplier: { head: 4, body: 1, arms: 0.8, legs: 0.75 },
    fireIntervalTicks: ticks(0.15),
    magSize: 12,
    reloadTicks: ticks(1.5),
    drawTicks: ticks(0.35),
    semiAuto: true,
    scope: null,
    range: 200,
    armorPenetration: 0.5,
    // 첫 발이 가장 정확하고 누를 때마다 조금씩 벌어진다. 걷기, 달리기에서 소총보다 덜 퍼진다.
    spread: {
      base: deg(0.06), // 멈춰 쏜 첫 발은 50m 머리(0.13°)도
      perShot: deg(0.3), // 누를 때마다 (2발째 0.36°, 4발째 0.96°)
      max: deg(1.8),
      recoverPerTick: deg(0.097), // 상한에서 첫 발까지 0.3초
      posture: {
        stand: { scale: 1, add: 0 }, // 0.06°
        walk: { scale: 1, add: deg(0.24) }, // 0.3°
        run: { scale: 1, add: deg(1.14) }, // 1.2°
        jump: { scale: 1.2, add: deg(2.93) }, // 3°
        crouch: { scale: 0.7, add: 0 }, // 0.04°
      },
      moveGrowPerTick: deg(0.3), // 뛰기까지 0.07초
      moveRecoverPerTick: deg(0.076), // 뛰다 멈추면 0.25초에 모인다
    },
    // 발마다 위로 튀며 좌우로 조금씩 엇갈린다
    recoil: { pattern: [[0.003, 0.018], [-0.004, 0.02], [0.005, 0.02], [-0.005, 0.022], [0.006, 0.022], [-0.006, 0.024]], recoverPerTick: 0.002 },
    viewPunch: deg(0.5),
    falloff: 0.93,
    moveSpeedMultiplier: 1, // 가벼워 몸이 빠르다
  },

  // 칼: 가까이서 휘두른다. 탄이 없다.
  knife: {
    name: "부리",
    role: "칼",
    kind: "melee",
    slot: 3,
    damage: 45,
    partMultiplier: { head: 2, body: 1, arms: 0.8, legs: 0.75 },
    fireIntervalTicks: ticks(0.5), // 휘두르는 간격
    magSize: null,
    reloadTicks: null,
    drawTicks: ticks(0.4),
    semiAuto: false,
    scope: null,
    range: 1.6, // 칼끝이 닿는 거리 (눈에서)
    cone: 0.12,
    // 오른쪽 버튼 찌르기: 느리고 세다 (기획서 '2-1 더함. 무기 무게와 칼 찌르기'). 찌른 뒤 intervalTicks 동안은 휘두르기도 못 한다
    stab: { damage: 65, intervalTicks: ticks(1.0), range: 1.4 },
    armorPenetration: 0.85,
    spread: NO_SPREAD,
    recoil: NO_RECOIL,
    viewPunch: 0,
    falloff: 1,
    moveSpeedMultiplier: 1, // 가벼워 몸이 빠르다
  },
};

// 수류탄은 탄창, 재장전, 퍼짐, 반동이 없다. 라운드가 생기기(4단계) 전까지는 개수 제한 없이 던진다.
const GRENADE_COMMON = {
  kind: "grenade",
  slot: 4,
  partMultiplier: { head: 1, body: 1, arms: 1, legs: 1 }, // 폭발은 부위를 가리지 않는다 (방탄복은 몸통으로 친다)
  fireIntervalTicks: ticks(1.0), // 던지고 다음에 던지기까지
  magSize: null,
  reloadTicks: null,
  drawTicks: ticks(0.5),
  semiAuto: true,
  scope: null,
  range: 0,
  falloff: 1,
  spread: NO_SPREAD,
  recoil: NO_RECOIL,
  viewPunch: 0,
  moveSpeedMultiplier: 1, // 가벼워 몸이 빠르다
};

// 수류탄 셋 (4 로 고르고 G 로 바꾼다). 이름은 날씨에서 지었다.
Object.assign(WEAPONS, {
  // 폭발 수류탄: 거리에 따라 줄어드는 범위 피해, 벽 뒤는 막힌다
  frag: {
    ...GRENADE_COMMON,
    name: "천둥",
    role: "폭발 수류탄",
    damage: 0,
    armorPenetration: 0.6,
    throw: { speed: 14, fuseTicks: ticks(1.6) },
    blast: { damage: 140, radius: 6 }, // 1m 옆 115(쓰러짐), 3m 70, 6m 0
  },
  // 섬광탄: 보고 있으면 화면이 하얗게, 등지면 약하게
  flash: {
    ...GRENADE_COMMON,
    name: "번개",
    role: "섬광탄",
    damage: 0,
    armorPenetration: 0,
    throw: { speed: 14, fuseTicks: ticks(1.4) },
    flash: { radius: 25, holdTicks: ticks(1.6), fadeTicks: ticks(2.0) },
  },
  // 연막탄: 몇 초 동안 연기로 시야를 가린다. 탄은 그대로 지나간다.
  smoke: {
    ...GRENADE_COMMON,
    name: "안개",
    role: "연막탄",
    damage: 0,
    armorPenetration: 0,
    throw: { speed: 12, fuseTicks: ticks(1.6) },
    smoke: { radius: 3, growTicks: ticks(1.0), durationTicks: ticks(12), fadeTicks: ticks(2.0) },
  },
});

// 시작할 때 드는 무기
export const DEFAULT_WEAPON = "rifle";

// 휠로 넘기는 차례
export const WEAPON_ORDER = Object.keys(WEAPONS);
// 주무기 (칸 1 의 총): 폭탄전 방은 이 가운데 하나만 든다 (기획서 4-6)
export const PRIMARY_WEAPONS = WEAPON_ORDER.filter((id) => WEAPONS[id].slot === 1 && WEAPONS[id].kind === "gun");

// 무기 id 로 표의 한 줄을 찾는다. 없는 id 면 바로 알 수 있게 오류를 낸다.
export function weaponDef(id) {
  const def = WEAPONS[id];
  if (!def) throw new Error(`무기 수치표에 없는 무기: ${id}`);
  return def;
}
