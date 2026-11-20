// 봇의 판단 (기획서 5-3, docs/봇.md 2-3). 알아챈 것(percept, 그 팀의 사람 화면이 받는 round 소식 포함)과 지도로 할 일 일곱에 점수를
// 매겨 고르고, 몸(body.js)에 '어디로, 어디를 볼까, E 를 누를까' 를 건넨다. 바꿀 때는 지금 일보다 HOLD 만큼 높아야 바꾼다.
//   공격: 줍기, 설치, 지점으로, 지킴(설치 뒤)   수비: 해체, 지킴   둘 다: 쫓기, 물러남
// 같은 팀의 자리는 본 것만 안다. 팀 작전 (5-4): 같은 팀 봇끼리는 팀 알림판(알아챈 것의 team, shared/bot/team.js)으로 사람이 팀 채팅으로
// 알릴 만큼만 나눈다: 공격은 처음 말한 봇이 고른 지점으로 함께 가고, 수비는 말한 차례로 두 지점에 나뉜다.
// 알림판이 없으면 (5-3 의 하네스 판) 저마다 고른다. 같은 씨앗, 같은 알아챈 것이면 같은 판단.
// 자유 방 (라운드가 없다, 5-7): 찾아다니기 (hunt).

import { findRoute, lineBlocked, routeAllowed, openAround, randomSpot, spotsNear } from "./map.js";
import { BOMB } from "../rules.js";
import * as dm from "../sim/dmath.js";

export const MIND = {
  hold: 10, // 할 일을 바꾸는 점수 차
  pickupMeters: 120, // 떨어진 폭탄이 이 안이면 주우러 간다 (맵 어디서나. 처음 40m 는 먼 폭탄을 두고 지점으로 갔다)
  retreatHp: 35, // 이 아래에서 상대가 보이면 물러난다
  plantArrive: 0.3, // 설치 자리에 이만큼 다가가면 선다 (설치하며 0.1m 넘게 움직이면 처음부터, 기획서 4-2)
  doorMeters: 1.6, // 지킬 자리에서 뺄 출입구 둘레 (m)
  openShare: 0.55, // 지킬 자리 둘레 1.2m 의 걷는 칸 몫이 이보다 작으면 좁은 길로 보고 뺀다
  defuseArrive: 1.3, // 폭탄에서 이 안에 서고, 1.4m 안이면 E (해체 거리 1.5m, 기획서 4-2)
  bombTicks: BOMB.bombSeconds * 60,
  rifleSpeed: 4.6, // 소총을 든 뛰는 빠르기 (5 m/s × 0.92, shared/weapons.js)
  routeStretch: 1.3, // 곧은 거리 → 길 길이 어림
  pushSlack: 4, // 걸으며 쏘기 시작의 여유 (초)
  pushNear: 40, // 폭탄 이 안에서는 늘 걸으며 쏜다 (m). 15m 로 넓혀 보니 끼임이 라운드마다 0.10 으로 늘고 셋째 셈은 87% (2026-11-12). (5-5 에서 6 → 40: 설치 뒤 공격이 폭탄을 보며 지키게 되자 멀리서 서서 싸우다 쓰러져 셋째 셈 78%. 싸우며 걸을 때는 Shift 로 걷고 폭탄 5m 안은 뛴다. 800라운드 판에서 6m 86.9%, 12m 87.2%, 40m 90.3%, 100m 85.2%)
  holdChase: 18, // 설치 전 수비가 쫓는 상대: 지킬 자리에서 이 안 (m)
  stageOut: 5, // 공격이 모이는 자리: 목 바깥으로 이만큼 (m)
  stageNear: 6, // 모이는 자리 이 안에 같은 팀이 둘 보이면 (셋이 모이면) 넘는다 (m)
  stageWait: 300, // 모이는 자리에 닿은 뒤 이 틱이 지나면 넘는다 (5초)
  stageMax: 1500, // 싸움이 열린 뒤 이 틱이 지나면 모이지 않고 넘는다 (25초)
  nadeRadius: 6.5, // 보인 세열이 이 안이면 피한다 (터지는 반지름 6m, shared/weapons.js 에 여유 0.5m)
  nadeForget: 100, // 보인 세열을 이 틱 동안 쥔다 (손을 떠나 1.6초에 터진다. 돌아서 안 보여도 피하던 것을 잇는다)
  nadeLook: 9, // 피할 자리를 이 안에서 찾는다 (m)
  nadeAhead: 0.7, // 날아오는 수류탄의 이만큼 뒤 자리를 어림한다 (초)
  nadeSafe: 8, // 피할 자리: 수류탄에서 이만큼 밖이거나 담에 가린 곳 (반지름 6m 바로 밖으로 가면 어림이 어긋날 때 맞았다)
  crouchEye: 1.05, // 앉은 눈 (PLAYER.crouchEyeHeight)
  standEye: 1.7, // 선 눈 (PLAYER.eyeHeight)
  stopLook: 10, // 해체를 막으러 갈 자리를 폭탄 이 안에서 찾는다 (m)
  stopNear: 8, // 폭탄 이 안의 공격만 해체를 막으러 간다 (m. 12m 이면 800라운드 판의 공격 승 60.75%, 8m 는 49.6%)
  // 자유 방의 찾아다니기 (5-7): 본 자리, 들은 자리가 없으면 맵의 걷는 칸 가운데 roamMin ~ roamMax 길 안의 곳으로 걸어간다. 다 오거나 roamTicks 가
  // 지나면 다른 곳 (서 있기만 하지 않는다. 저자가 본 '아무것도 안 하고 서 있는 더미', 기획서 5-7)
  roamMin: 15,
  roamMax: 60,
  roamTicks: 1800,
  mateDeg: 25, // 보이는 같은 팀 쪽 이 안의 발소리는 그 사람 것으로 본다 (body.js 의 ALERT.mateDeg 와 같다)
  // 5-7 셋째 지시 (팀이 나뉘어 다님, 사람처럼 싸우기)
  roles: ["main", "other", "main", "other", "other"], // 공격의 역할: 말한 차례대로 (폭탄 주인은 늘 주력). back 은 받침이나 흔들기 (씨앗으로)
  stageSpread: 6, // 모이는 자리를 이 반지름 안에서 고루 (한 덩어리로 서지 않게)
  otherDelay: 120, // 다른 목은 '넘는다' 뒤 이 틱 (2초) 늦게
  backDelay: 180, // 받침은 '넘는다' 뒤 이 틱 늦게 넘는다 (3초)
  shakeTicks: 1800, // 흔들기는 싸움 30초까지 다른 지점 목에서 소리를 내고 그 뒤 고른 지점으로
  holdChaseSeen: 10, // 설치 전 수비가 쫓는 본 상대: 지킬 자리에서 이 안, 그리고 숨은 지 holdHideTicks 넘게 (엄폐에서 지킨다)
  holdHideTicks: 60,
  contactEvery: 60, // 상대를 보면 알림판에 '맞닥뜨림' 을 이 틱마다 (사람이 팀 채팅으로 '적 봤다' 하는 만큼)
  contactFresh: 150, // 이 틱 안의 맞닥뜨림만 돌아 들어간다
  flankMin: 6, // 돌아 들어갈 자리: 상대 자리에서 이만큼 ~ flankMax, 알린 같은 팀 쪽과 flankDeg 넘게 다른 쪽
  flankMax: 11,
  flankDeg: 60,
  crossDeg: 50, // 같은 목을 지키는 둘째 수비: 첫째와 (그 지점의 목마다) 목 가운데에서 본 각이 이만큼, 거리 crossGap 넘게 떨어진 자리부터
  crossGap: 4,
  crossOut: 6, // 엇갈림 각을 재는 곳: 목 가운데에서 바깥으로 이만큼 (사격 자리의 다가오는 눈과 같은 거리)
  retreatMate: 12, // 빠져서 같이 되찾기: 이 안에 보이는 같은 팀이 없으면
  stackNear: 10, // 같은 각을 겹쳐 보지 않기: 곁 이 안의 같은 팀이
  stackFresh: 60, // 이 틱 안에 상대를 알렸으면
  stackHold: 240, // 이 틱까지 멈춰 뒤를 본다
  pickupCover: 15, // 떨어진 폭탄 이 안에서 그 상대 자리가 보이는 같은 팀이 있으면 엄호로 본다
  pickupStep: 2.5, // 이 안이면 상대에게 보이는 자리여도 줍는다
  pickupGiveUp: 300, // 떨어진 지 이 틱이 지나면 연막도 엄호도 없이 줍는다
  pickupBloom: 90, // 연막을 던진 뒤 이 틱 기다렸다 줍는다
  pickupSmokeLife: 900, // 연막이 이 틱 안이면 가린 것으로 본다
  entryStagger: 25, // 섬광이 터진 뒤 모이는 자리에서 차례마다 이 틱 늦게 넘는다 (2026-11-20)
  flashWait: true, // 모이는 자리에서 섬광이 터질 때까지 넘지 않는다. 2026-11-20: 등지지 않고 목을 본 채 (한때 false 로 꺼 미리 겨누기 44%, 엇갈려 보기 42%)
  fragDropNear: 7, // 떨어진 폭탄 이 안으로는 세열을 던지지 않는다 (0 이면 끔)
  flashOne: true, // 섬광은 목마다 하나
  flashOneFresh: 600, // 같은 팀이 이 틱 안에 그 목으로 알렸으면
  flashOneNear: 6, // 알린 자리가 내 섬광 자리에서 이 안이면 같은 목으로 본다
  flashCall: true, // 섬광 알리기
  flashTurnFresh: 300, // 이 틱 안의 '섬광' 알림에 (꺼내 바꾸고 겨누어 던지기까지 4초까지 걸리고 터지기까지 1.4초)
  flashPop: 90, // '섬광 던짐' 뒤 이 틱이면 터진 것으로 본다 (터지는 데 1.4초)
  flashHoldAim: true, // 등지지 않고 목을 겨누고 기다림 (2026-11-20)
  flashTeamStand: true, // 같은 팀 섬광 알림에 서서 등지기 (2026-11-20 저자 지시로 끔, 처음 켬)
  flashGlance: 20, // 같은 팀 섬광이 터지기 이 틱 전부터 고개만 돌린다 (2026-11-20)
  flashFuse: 84, // 섬광이 손을 떠나 터지기까지 (shared/weapons.js, 1.4초)
  flashReface: 30, // 터진 뒤 이 틱 동안 서서 들어갈 쪽으로 돌아선다
  flashTurnNear: 25, // 이 안이면 고개를 돌린다 (섬광이 닿는 거리)
  pickupPush: 6, // 떨어진 폭탄 이 안이면 싸우면서도 걸음을 멈추지 않고 다가간다 (2026-11-18: 사람은 곁의 폭탄을 쏘면서 줍으러 간다)
  pickupMateNear: 5, // 나보다 가까운 같은 팀이 폭탄 이 안이면 그 사람이 줍는다
  pickupWaitNear: 8, // 줍기를 기다리는 가린 칸은 폭탄 이 안에서 (연막을 던질 거리 안)
  pickupSmokeFar: 12, // 줍기 연막은 그 자리가 이 안일 때만 던진다 (Infinity 면 기준과 같다)
  pickupSmokeOut: 4, // 연막은 폭탄에서 상대 쪽으로 이만큼
  sprayMateNear: 5, // 같은 팀이 폭탄 이 안이면 뿌리지 않는다
  sprayFar: 25, // 연기 속 해체에 대고 쏘기: 폭탄이 이 안이면
  sprayZ: 0.8, // 폭탄 위 이 높이 (앉아 해체하는 몸통)
  stackLookAway: true, // 멈춘 동안 그 상대 쪽을 들여다보지 않는다
  otherStack: true, // 다른 목을 맡은 공격도 곁의 같은 팀이 싸우면 멈춘다
  stackCross: 8, // 엇갈려 보기: 이 안에서 칸을 찾는다
  crossAngle: 50, // 그 상대 자리에서 본 각이 알린 같은 팀과 이만큼 넘게
  downReroute: true, // 곁의 같은 팀이 쓰러지면 다른 목으로 돈다 (설치 전 공격)
  trailGap: 6, // 줄지어 걷지 않기: 앞선 같은 팀과 이만큼
  trailMax: 90, // 한 번에 이 틱까지만 선다
  holdAimCorner: 60, // 목을 겨누고 기다릴 때 터질 자리까지 선이 막혔으면 그리로 가는 길의 마지막 보이는 점 (상대가 나올 열린 모퉁이) 을 겨눈다 (터질 자리 쪽에서 이 도 안일 때만) (2026-11-20 감독 지시: 실제 크롬 따라가기에서 터질 자리 쪽 벽에 붙어 벽면을 5초 가까이 보았다)
  trailSlow: true, // 서지 않고 Shift 로 늦춰 걷는다 (2026-11-20 감독 지시: 간격 때문에 2초 서는 것이 저자가 본 멈칫거림. 서던 판의 team_stand 셋째 꼴 1.159)
  otherClear: 8, // 다른 목을 맡은 공격의 길이 주력 목 가운데에서 이만큼 넘게 떨어져야 그 목으로 간다
  flankHoldFresh: 300, // 같은 팀의 '쓰러짐' 을 기억하는 틱
  stackGap: 3, // 멈출 때 같은 팀과 이만큼 떨어진다
  stackMax: 480, // 싸움이 이어져도 처음 멈춘 때부터 이 틱까지만
  stackRetake: 120, // 되찾는 수비는 이 틱까지만 멈춘다 (8초까지 멈추니 쉬움 수비가 설치 뒤 12 ~ 20초를 폭탄 6 ~ 20m 에서 머물다 쓰러졌다)
  stackCarry: 480, // 폭탄 주인은 이 틱까지 (11초: 그 상대가 살아 있는 동안 같은 길로 들어가지 않는다)
  guardLookBomb: true, // 설치 뒤 지킨 공격은 폭탄이 보이면 폭탄을 본다
  guardPool: true, // 지킬 자리 후보에 사격, 내다보기, 낮은 엄폐, 사격 칸을 더한다 (더하면 지킨 공격이 멀리 트인 줄에서 되찾는 수비를 같은 쪽에서 보았다)
  retakeSmoke: true, // 되찾는 첫 수비가 폭탄 위에 연막
  plantGrid: true, // 사격 칸까지 넣으면 (아무 칸이나 폭탄이 보이면) 공격 승이 65% 로 금 40 ~ 60% 밖이었다
  plantGuard: [8, 14], // 설치 뒤 공격의 지킬 자리: 폭탄에서 이 사이
  guardFar: [12, 20], // 폭탄 보기 자리가 보지 않을 목 바깥 거리 (m)
  plantAngle: 60, // 설치 뒤 공격의 지킬 자리끼리 폭탄에서 본 각 (이만큼 넘게 벌어진 자리부터)
  tightHold: 2, // 좁은 지점을 지키는 수비는 이만큼까지 (넷째부터 넓은 지점으로)
  crossLoose: [32, 3.2], // 그 각과 거리로 엇갈릴 자리가 없을 때 (좁은 지점의 셋째 수비, 2026-11-17)
  fragMin: 8, // 세열: 숨은 상대 자리가 나에게서 이만큼 ~ fragMax, 같은 팀이 fragMate 안에 없을 때
  fragMax: 25,
  fragMate: 6,
  fragMemory: 180, // 본 지 이 틱 안의 숨은 상대
  fragStep: false, // 발소리만으로도 세열 (2026-11-20 끔: 발소리는 들린 틱에만 있어 그 틱에만 세열을 꺼냈다가 2 ~ 3틱 뒤 총으로 되돌리기를 되풀이했다. 끝까지 던지게 하면 벽 뒤 같은 팀의 발소리에 던져 같은 팀 세열이 라운드마다 0.022 에서 0.595 로)
  nadeIn: { flash: 4, smoke: 6 }, // 목을 넘기 전: 섬광은 목 가운데에서 지점 쪽 4m, 연막은 6m 에
  plantSpread: 8, // 설치 뒤 공격의 지킬 자리끼리 이만큼 넘게 (셋이 5m 안에서 한꺼번에 쓰러지지 않게. 5m 는 서로 받쳐 주지 못해 공격 승이 31% 로 떨어졌다)
  flankHide: 4, // 돌아 들어가는 길: 끝 이만큼 전까지는 상대 자리가 보이지 않는 길
  regroupFar: 12, // 모이는 자리는 폭탄에서 이만큼 넘게
  smokeBomb: [5, 14], // 연막 속에서 해체: 폭탄에서 이 사이에 들면
  togetherNear: 12, // 같이 들어가기: 뒤에서 오는 같은 팀이 이 안에 보이면
  togetherWait: 120, // 이 틱 (2초) 까지 기다린다
  retakeHold: 14, // 같이 되찾기: 가장 먼저 닿을 수비가 둘째를 기다리는 곳 (폭탄에서 이 거리, m)
  retakeDownNear: 12, // 다른 길로 되찾기: 곁 이 안의 같은 팀이 쓰러지면
  retakeApart: 6, // 다른 목으로 되찾기: 곁 이 안에 되찾는 같은 팀이 보이면
  // 되찾기 섬광: 폭탄에서 이 사이에 들면 (난이도마다). 보통과 어려움은 던지지 않는다 (2026-11-17 설치 뒤 장면: 폭탄 위 섬광이 함께 드는 같은 팀을
  // 가려 같은 팀 섬광이 라운드마다 0.8 남짓. 같은 팀을 세워 등지게 하니 같이 되찾기가 기준 밑으로 떨어졌다. 반응이 느린 쉬움만 상대 눈을 먼저 가린다)
  retakeFlash: { easy: [8, 14], normal: null, hard: null },
  flashTurn: 90, // 섬광을 던진 뒤 이 틱 등진다 (터지는 데 1.4초)
  retakeSplit: true, // 갈라져 되찾기
  retakeSplitAfter: 10, // 설치 뒤 이 틱에 'eta' 가 다 모인 것으로 보고 목을 고른다
  retakeApartChoke: 10, // 갈라져 되찾기의 둘째 목은 첫 목에서 이만큼 넘게
  retakeDetour: 1.5, // 다른 목으로 되찾기: 그 목을 거친 길이 곧은 길의 이 배 안일 때만
  retakeSync: 1, // 둘째가 폭탄에 닿을 때가 내가 들 때와 이 초 안이면 함께 든 것으로 본다
  retakeBeside: 5, // 둘째가 내 곁 이 안에 보이면 함께 들어간다
  retakeIn: 10.5, // 이 안으로는 기다리며 들어가지 않는다 (금의 '폭탄 10m 안에 든 때')
  retakeLate: 3, // 둘째가 알린 때를 이 초 넘게 지나도 오지 않으면 간다
  retakeSlack: 4, // 폭탄 시계가 (길 어림 + 해체 + 여유) 보다 이 초 넘게 남을 때만 기다린다
  coverRing: [2, 4], // 엄호: 해체하는 같은 팀 둘레 이 사이의 걷는 칸
};

const bearing = (a, b) => dm.atan2(-(b[0] - a[0]), b[1] - a[1]);
const dist = (a, b) => dm.hypot(a[0] - b[0], a[1] - b[1]);

function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// stay: { at, lookYaw, crouch } 이면 할 일 없이 그 자리에서 그쪽을 본다 (장면 판. crouch 면 앉아서, 5-7). 싸움은 몸이 그대로 한다
// site: 그 지점으로 정한다 (장면 판, 5-5 의 '다른 지점으로 돌기'. 없으면 알림판과 씨앗으로 고른다)
export function createMind({ map, seed = 1, stay = null, site = null, level = "normal" }) {
  return { map, rng: mulberry32(seed), stay, forceSite: site, task: null, score: -Infinity, roundKey: null, site: null, spot: null, look: null, say: [], order: 0, nadeMem: new Map(), dodge: null, nadeDone: new Set(), role: "main", level };
}

// 모이는 자리: pt 둘레 MIND.stageSpread 안의 걷는 칸을 방위로 늘어놓고 차례 k 에 고루 (차례 k 는 0 ~ 4). hideFrom (지점 id) 이 있으면
// 그 지점의 지킬 자리 (내다보기, 낮은 엄폐, 엄폐) 의 선 눈에서 가슴이 보이지 않는 칸만 (사람은 상대 눈에 띄지 않는 데에 모인다. 5-7 셋째 지시:
// 목 바깥 5m 에 모이니 내다보는 수비가 목 너머로 보고 15초 안에 싸움이 났다). 그런 칸이 없으면 가리지 않는다
const hiddenMemo = new WeakMap();
function stageSpot(m, pt, k, hideFrom = null) {
  let spots = spotsNear(m.map, pt, MIND.stageSpread).filter((q) => dist(q, pt) >= 1.2);
  if (hideFrom) {
    const eyes = [...(m.map.shoots ?? []), ...(m.map.peeks ?? []), ...(m.map.lows ?? []), ...m.map.covers].filter((c) => c.site === hideFrom).map((c) => [c.at[0], c.at[1], MIND.standEye]);
    const key = `${hideFrom}:${pt[0].toFixed(1)},${pt[1].toFixed(1)}`;
    // 지도와 지점과 자리로만 정해지므로 지도에 쥔다 (봇마다 쥐니 준비 한 틱에 공격 다섯이 같은 셈을 해, 시선 검사 4만 ~ 5만 번으로 봇 열 방의
    // 한 틱이 20 ~ 33ms 로 튀었다, 2026-11-16 5-7 셋째 지시 botsolo. 서버가 켜질 때의 봇 데우기가 미리 채운다)
    let memo = hiddenMemo.get(m.map);
    if (!memo) hiddenMemo.set(m.map, (memo = new Map()));
    let hid = memo.get(key);
    if (!hid) {
      hid = spots.filter((q) => eyes.every((e) => dist(e, q) > 30 || lineBlocked(m.map, e, [q[0], q[1], 1.1])));
      memo.set(key, hid);
    }
    if (hid.length) spots = hid;
  }
  if (!spots.length) return spotsNear(m.map, pt, 3)[0] ?? null;
  spots.sort((a, b) => bearing(pt, a) - bearing(pt, b));
  return spots[Math.floor((k * spots.length) / 5) % spots.length];
}
// 모이는 자리의 숨은 칸을 지도에 미리 셈한다 (서버가 지도를 만들 때 한 번. 목마다 모이는 자리 셋: 주력, 흔들기 +2m, 받침 +4m)
export function warmStages(map) {
  const m = { map };
  for (const ch of map.chokes) for (const out of [0, 2, 4]) stageSpot(m, outside(m, ch, MIND.stageOut + out), 0, ch.site);
}
// 목 바깥 (지점 가운데에서 목 가운데로 out 만큼 더)
function outside(m, ch, out) {
  const sc = siteCenter(siteOf(m.map, ch.site));
  const d = dist(ch.mid, sc) || 1;
  return [ch.mid[0] + ((ch.mid[0] - sc[0]) / d) * out, ch.mid[1] + ((ch.mid[1] - sc[1]) / d) * out];
}
// 목 안쪽 (지점 쪽으로 inn 만큼)
function inside(m, ch, inn) {
  const sc = siteCenter(siteOf(m.map, ch.site));
  const d = dist(ch.mid, sc) || 1;
  return [ch.mid[0] + ((sc[0] - ch.mid[0]) / d) * inn, ch.mid[1] + ((sc[1] - ch.mid[1]) / d) * inn];
}

// 지킬 자리로 쓰지 않는 엄폐 자리: 평면도의 열린 출입구(닫힌 문짝 말고) doorMeters 안이거나, 둘레 1.2m 의 걷는 칸 몫이 openShare
// 아래인 좁은 길 (거기 앉으면 같은 팀이 지나가지 못한다. 2026-11-12 장터 가게 문, 우물터 남쪽 담 밑 길)
// 자리마다 한 번만 셈해 지도에 쥔다 (openAround 가 둘레 칸 수백을 본다. 설치 뒤 지킴이 틱마다 엄폐 자리 스물넷을 다시 셈해 봇 열 방의
// 한 틱이 40ms 넘게 튀었다, 2026-11-12 5-4)
const doorMemo = new WeakMap();
function byDoor(map, at) {
  let memo = doorMemo.get(map);
  if (!memo) doorMemo.set(map, (memo = new Map()));
  const key = `${at[0]},${at[1]}`;
  let v = memo.get(key);
  if (v === undefined) memo.set(key, (v = (map.plan.doors ?? []).some((d) => d.kind !== "closed" && dist(d.at, at) < MIND.doorMeters) || openAround(map, at, 1.2) < MIND.openShare));
  return v;
}
const siteOf = (map, id) => map.plan.sites.find((s) => s.id === id);
const siteAt = (map, at) => map.plan.sites.find(({ rect: q }) => at[0] >= q[0] && at[1] >= q[1] && at[0] <= q[2] && at[1] <= q[3])?.id ?? null;
const siteCenter = (s) => [(s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2];

// 라운드가 바뀌면: 공격은 갈 지점을 씨앗으로, 수비는 자리 번호로 지킬 지점과 그 지점의 엄폐 자리를 고른다
function newRound(m, pc, r) {
  const sites = m.map.plan.sites;
  const me = pc.me;
  const attack = me.team === r.attack;
  const calls = pc.team ?? null;
  if (calls) {
    // 팀 작전 (5-4): 공격은 알림판에 먼저 적힌 지점으로 (없으면 내가 고르고 알린다), 차례는 '간다' 를 말한 차례.
    // 수비는 지키겠다고 말한 사람이 적은 지점 (같으면 자리 번호로), 차례는 그 지점에서 말한 차례
    if (attack) {
      // 지점과 넘을 목: 먼저 말한 봇이 고른다 (목은 그 지점의 목 가운데 내 자리에서 가까운 둘 가운데 하나)
      const plan = calls.find((c) => c.kind === "site");
      m.site = m.forceSite ?? (plan ? plan.site : sites[Math.floor(m.rng() * sites.length)].id);
      let choke = plan?.choke ?? null;
      if (!plan) {
        const near = m.map.chokes.filter((c) => c.site === m.site).sort((a, c) => dist(a.mid, [me.x, me.y]) - dist(c.mid, [me.x, me.y]));
        choke = near.length ? near[Math.floor(m.rng() * Math.min(2, near.length))].id : null;
        m.say.push({ kind: "site", site: m.site, choke });
      }
      m.order = calls.filter((c) => c.kind === "go").length;
      // 역할 (5-7 셋째 지시): 주력 셋은 고른 목, 다른 목 하나는 같은 지점의 다른 목, 받침이나 흔들기 하나 (사람 팀이 '셋은 큰길, 하나는 골목,
      // 하나는 B 흔들어' 라고 말하는 만큼). 폭탄 주인은 늘 주력
      const carrier = r.bomb?.carrier === me.id;
      m.role = carrier || m.forceSite ? "main" : MIND.roles[m.order % MIND.roles.length];
      // 받침 (흔들기는 뺐다: 다른 지점 목에 머물다 설치 뒤 돌아오는 수비의 길에서 마주쳐 해체 셈을 깎았다. 800라운드 판에서 흔들기를 되살리면 85.2%)
      if (m.role === "back") m.role = "support";
      m.say.push({ kind: "go", site: m.site, role: m.role });
      let ch = m.map.chokes.find((c) => c.id === choke);
      if (ch && m.role === "other") {
        // 같은 지점의 다른 목 가운데, 내 자리에서 그 목 바깥까지 길이 주력의 목 가운데에서 otherClear 넘게 떨어진 것 (가까운 것부터). 없으면 주력과
        // 같은 목 (2026-11-17 돌아 들어가기 장면: 다른 목으로 가는 가장 짧은 길이 주력이 싸우는 목 앞을 지나, 다른 목을 맡은 공격이 그 싸움 곁에서
        // 같은 쪽으로 그 상대를 보았다)
        const mainCh = ch;
        const away = (r, k) => {
          if (!r) return false;
          for (let i = 1; i < r.length; i++) {
            const n = Math.max(1, Math.ceil(dist(r[i - 1], r[i])));
            for (let j = 0; j <= n; j++) if (dist([r[i - 1][0] + ((r[i][0] - r[i - 1][0]) * j) / n, r[i - 1][1] + ((r[i][1] - r[i - 1][1]) * j) / n], k.mid) < MIND.otherClear) return false;
          }
          return true;
        };
        // 내 길이 주력 목 앞을 지나지 않고, 주력이 가는 길 (내 자리에서 어림) 도 내 목 앞을 지나지 않는 목 (주력 폭탄 주인이 제 목으로 가는 길에 다른
        // 목 앞을 지나다 그 자리에서 싸웠고, 그 자리가 다른 목을 맡은 공격의 모이는 자리였다)
        const mainRoute = findRoute(m.map, [me.x, me.y], outside(m, mainCh, MIND.stageOut));
        const clear = (k) => away(findRoute(m.map, [me.x, me.y], outside(m, k, MIND.stageOut)), mainCh) && away(mainRoute, k);
        const others = m.map.chokes.filter((c) => c.site === m.site && c.id !== choke).sort((a, c) => dist(a.mid, [me.x, me.y]) - dist(c.mid, [me.x, me.y]));
        const ok = others.find(clear);
        if (ok) ch = ok;
        else m.role = "main";
      }
      m.shake = null;
      if (m.role === "shake") {
        // 다른 지점의 목 가운데 내 자리에서 가까운 것 바깥에서 지킨다
        const other = m.map.chokes.filter((c) => c.site !== m.site).sort((a, c) => dist(a.mid, [me.x, me.y]) - dist(c.mid, [me.x, me.y]))[0];
        if (other) m.shake = { at: stageSpot(m, outside(m, other, MIND.stageOut + 2), m.order, other.site) ?? outside(m, other, MIND.stageOut), look: bearing(outside(m, other, MIND.stageOut), other.mid) };
      }
      m.choke = ch ?? null;
      m.reroute = false;
      m.trailFor = null;
      // 모이는 자리: 그 목의 바깥 (지점 가운데에서 목 가운데로 MIND.stageOut 만큼, 받침은 4m 더) 둘레를 고루 나눠 (한 덩어리로 서지 않게)
      m.stage = ch ? stageSpot(m, outside(m, ch, MIND.stageOut + (m.role === "support" ? 4 : 0)), m.order, m.site) : null;
      m.staged = !m.stage;
      m.stageAt = null;
      m.crossAt = null;
    } else {
      const n = (id) => calls.filter((c) => c.kind === "hold" && c.site === id).length;
      // 좁은 지점 (character 'tight', 우물터) 은 둘까지 (2026-11-17: 셋이 서면 셋째가 엇갈리면서 몸 아래가 가리는 칸이 없어 엇갈려 쏘기와
      // 엄폐가 함께 금 밖이었다. 사람 팀도 넓은 지점에 하나 더 둔다)
      const full = (x) => x.character === "tight" && n(x.id) >= MIND.tightHold;
      const open = sites.filter((x) => !full(x));
      const fewest = Math.min(...open.map((x) => n(x.id)));
      const pick = open.filter((x) => n(x.id) === fewest);
      m.site = m.forceSite ?? pick[me.id % pick.length].id;
      m.order = n(m.site);
      m.holds = calls.filter((c) => c.kind === "hold" && c.site === m.site && c.at);
    }
  } else {
    m.stage = null;
    m.staged = true;
    m.site = m.forceSite ?? (attack ? sites[Math.floor(m.rng() * sites.length)].id : sites[me.id % sites.length].id);
    m.order = attack ? me.id : Math.floor(me.id / sites.length);
  }
  // 지킬 자리는 열린 출입구 곁이 아닌 엄폐 자리만 (문간에 앉으면 같은 팀이 지나가지 못한다, 2026-11-12 장터 가게 문)
  const covers = m.map.covers.filter((c) => c.site === m.site && !byDoor(m.map, c.at));
  const plants = m.map.plants.filter((p) => p.site === m.site);
  const pickFrom = (arr) => (arr.length ? arr[Math.floor(m.rng() * arr.length)] : null);
  // 엄폐 자리는 차례로 나눈다 (같은 팀이 한 자리로 몰려 서로 밀지 않게). 알림판이 있으면 목마다 돌려 가며 (같은 길로 몰리지 않게)
  let cover = covers.length ? (calls ? byChoke(covers, m.order) : covers[m.order % covers.length]) : null;
  // 수비의 자리 (5-7 셋째 지시, 알림판이 있을 때): 둘씩 같은 목을 맡는다 (차례 0, 1 은 그 지점의 첫 목, 2, 3 은 다음 목, 사람 팀의 '둘이 큰길을
  // 엇갈려 본다'). 그 목의 자리는 내다보는 자리 (다리가 가리고 몸 위로 목을 본다), 낮은 엄폐 자리, 엄폐 자리 차례로. 같은 목을 먼저 맡은 사람이
  // 있으면 그 목 가운데에서 본 각이 MIND.crossDeg 넘고 MIND.crossGap 넘게 떨어진 자리부터 (엇갈려 쏘기)
  if (calls && !attack && covers.length) {
    const sChokes = [...new Set(covers.map((c) => c.choke))];
    const chId = sChokes[Math.floor(m.order / 2) % sChokes.length];
    const ch = m.map.chokes.find((c) => c.id === chId);
    // 사격 자리 (다가오는 길에서 몸 아래가 가리는 자리, 2026-11-17) 가 먼저
    const kind = (c) => (c.shoot ? 0 : c.peek ? 1 : c.low ? 2 : 3);
    const cands = [...(m.map.shoots ?? []).filter((p) => p.choke === chId), ...(m.map.peeks ?? []).filter((p) => p.choke === chId), ...(m.map.lows ?? []).filter((p) => p.choke === chId), ...covers.filter((c) => c.choke === chId)].filter((c) => (m.holds ?? []).every((h) => dist(h.at, c.at) > 1.5));
    const first = (m.holds ?? []).find((h) => h.choke === chId);
    // 각: 그 지점의 목 가운데 둘 다 25m 안인 목마다 목 가운데에서 본 두 자리 사이 각의 가장 작은 것 (맡은 목 하나만 보면 곁의 다른 목에서는
    // 둘이 같은 쪽에 섰다)
    const siteCh = m.map.chokes.filter((c) => c.site === m.site);
    const angleTo = (c, f) => {
      if (!f || !ch) return Math.PI;
      let worst = Math.PI;
      for (const k of siteCh) {
        if (k.id !== chId && (dist(k.mid, c.at) > 25 || dist(k.mid, f.at) > 25)) continue;
        // 각은 목 바깥 crossOut 에서 (상대가 다가와 싸움을 거는 곳. 목 가운데에서 재니 60도로 엇갈린 둘이 목 바깥 상대에게는 같은 서쪽이라
        // 10 ~ 26도였다, 2026-11-17 돌아 들어가기 진단)
        const v = outside(m, k, MIND.crossOut);
        const d = bearing(v, c.at) - bearing(v, f.at);
        worst = Math.min(worst, Math.abs(dm.atan2(dm.sin(d), dm.cos(d))));
      }
      return worst;
    };
    const pairOk = (c, f, deg = MIND.crossDeg, gap = MIND.crossGap) => angleTo(c, f) >= deg * (Math.PI / 180) && dist(c.at, f.at) > gap;
    // 그 지점을 먼저 맡은 사람 모두와 엇갈린다 (2026-11-17: 같은 목을 먼저 맡은 사람과만 견주니, 목 셋이 가까운 우물터에서 다른 목을 맡은
    // 둘이 한 목을 같은 쪽에서 보아 엇갈려 쏘기가 58% 였다)
    const others = (m.holds ?? []).filter((h) => h.at);
    const angle = (c) => (others.length ? Math.min(...others.map((f) => angleTo(c, f))) : Math.PI);
    const good = (c) => others.every((f) => pairOk(c, f));
    // 먼저 맡는 사람은 엇갈려 설 짝 자리가 남는 자리부터 (사격 자리를 먼저 고르게 하자 첫째가 지점 가운데의 사격 자리에 서서 둘째에게 맞는
    // 각이 남지 않았다)
    const partner = (c) => (others.length ? 1 : cands.some((o) => o !== c && pairOk(o, c)) ? 1 : 0);
    cands.sort((x, y) => (good(y) ? 1 : 0) - (good(x) ? 1 : 0) || partner(y) - partner(x) || kind(x) - kind(y) || angle(y) - angle(x));
    if (cands.length) cover = cands[0];
    // 맡은 목의 자리 가운데 엇갈리는 것이 없으면 그 지점의 다른 목 자리 가운데 엇갈리는 것 (같은 차례: 사격, 내다보기, 낮은 엄폐, 엄폐.
    // 그 가운데 맡은 목 가운데에 가까운 것). 2026-11-17: 목 셋이 가까운 우물터에서 맡은 목의 자리만으로는 둘째가 엇갈려 설 곳이 없어,
    // 두 수비가 소리 쪽 목을 21도 차로 함께 보았다
    let gridPicked = false;
    if (others.length && !(cover && good(cover))) {
      const pool = [...(m.map.shoots ?? []), ...(m.map.peeks ?? []), ...(m.map.lows ?? []), ...covers].filter((c) => c.site === m.site && good(c));
      pool.sort((x, y) => kind(x) - kind(y) || (ch ? dist(x.at, ch.mid) - dist(y.at, ch.mid) : 0));
      if (pool.length) cover = { ...pool[0], choke: chId };
      else {
        // 그래도 없으면 맡은 목의 사격 칸 (지도가 1m 칸마다 셈해 둔 것) 에서. 몸 아래가 가리는 몫 (share) 이 큰 칸부터 (각만 보고 고르니
        // 트인 칸에 서서 엄폐가 30% 로 떨어졌다): share 0.6 위, 0.45 위 차례로, 그 안에서 엇갈림 (crossDeg, crossLoose, 그다음 가장 작은
        // 각이 가장 큰 칸, 다른 수비와 crossLoose 거리 넘게)
        // 그 지점의 모든 목의 칸 (맡은 목의 칸이 몇 없는 좁은 지점: 우물터 북쪽 목은 몫 0.45 넘는 칸이 한 자리 둘레 셋뿐이라 둘째가 설 곳이
        // 없었다). 고른 칸의 목을 맡는다 (그 칸의 몫은 그 목으로 다가오는 길에서 셈했다)
        const grid = siteCh.flatMap((k) => (m.map.shootGrid?.[k.id] ?? []).map((c) => ({ ...c, choke: k.id })));
        const loose = (c) => others.every((f) => pairOk(c, f, MIND.crossLoose[0], MIND.crossLoose[1]));
        const far = (c) => others.every((f) => dist(c.at, f.at) > MIND.crossLoose[1]);
        let pick = null;
        for (const min of [0.6, 0.45]) {
          const tier = grid.filter((c) => c.share >= min);
          const by = (arr) => arr.sort((x, y) => y.share - x.share || y.seen - x.seen)[0] ?? null;
          pick = by(tier.filter(good)) ?? by(tier.filter(loose)) ?? tier.filter(far).sort((x, y) => angle(y) - angle(x) || y.share - x.share)[0] ?? null;
          if (pick) break;
        }
        if (pick) (cover = { at: pick.at, choke: pick.choke, peek: true }), (gridPicked = true);
      }
    }
    // 목 둘레 훑기는 사격 칸에서도 고르지 못했을 때만 (훑기는 목 가운데에서 본 다리만 보아 다가오는 길에서는 트인 칸을 골랐다)
    if (others.length && ch && !gridPicked && !(cover && good(cover))) {
      const sr = siteOf(m.map, m.site).rect;
      let best = null;
      for (let a = 0; a < 360; a += 5)
        for (let r = 5; r <= 13; r += 2) {
          const q = spotsNear(m.map, [ch.mid[0] - dm.sin((a * Math.PI) / 180) * r, ch.mid[1] + dm.cos((a * Math.PI) / 180) * r], 0.4)[0];
          if (!q || q[0] <= sr[0] + 0.5 || q[1] <= sr[1] + 0.5 || q[0] >= sr[2] - 0.5 || q[1] >= sr[3] - 0.5) continue;
          const c = { at: q, choke: chId };
          if (!good(c) || lineBlocked(m.map, [q[0], q[1], MIND.standEye], [ch.mid[0], ch.mid[1], 1.1])) continue;
          const legs = lineBlocked(m.map, [ch.mid[0], ch.mid[1], MIND.standEye], [q[0], q[1], 0.5]) ? 0 : 1;
          const sc = legs * 100 + Math.abs(dist(q, ch.mid) - 10);
          if (!best || sc < best.sc) best = { sc, c: { ...c, peek: legs === 0 } };
        }
      if (best) cover = best.c;
    }
  }
  m.spot = cover ? { at: cover.at, choke: m.map.chokes.find((c) => c.id === cover.choke), peek: !!cover.peek } : { at: siteCenter(siteOf(m.map, m.site)), choke: null };
  if (calls && !attack) m.say.push({ kind: "hold", site: m.site, at: m.spot.at, choke: m.spot.choke?.id ?? null });
  m.plant = pickFrom(plants)?.at ?? siteCenter(siteOf(m.map, m.site));
  m.task = null;
  m.score = -Infinity;
}

// 돌아 들어갈 자리 (맞닥뜨림마다 한 번 고른다): 상대 자리 e 에서 flankMin ~ flankMax 의 걷는 칸 가운데, e 에서 본 알린 사람 쪽과 flankDeg 넘게
// 다르고, 지금 상대 쪽 길이 트인 (e 가 그 칸에서 보일 수 있는, 눈 높이 탄 판정 선) 칸 가운데 나에게서 가까운 것
function flankSpot(m, here, c) {
  const key = `${c.from}:${c.tick}`;
  if (m.flankFor === key) return m.flankScan ? flankStep(m) : m.flankAt;
  m.flankFor = key;
  const e = c.at;
  const ref = bearing(e, c.by ?? here);
  // 상대 자리 둘레 열여섯 쪽에서 flankMin ~ flankMax 의 걷는 칸 하나씩 (알린 사람 쪽과 flankDeg 넘게 다른 쪽, 상대가 보이는 칸)
  const cands = [];
  for (let k = 0; k < 16; k++) {
    const a = ref + Math.PI + ((k - 7.5) / 16) * 2 * Math.PI;
    const off = Math.abs(dm.atan2(dm.sin(a - ref), dm.cos(a - ref)));
    if (off < MIND.flankDeg * (Math.PI / 180)) continue;
    for (const r of [MIND.flankMin + 2, MIND.flankMax - 1]) {
      const q = spotsNear(m.map, [e[0] - dm.sin(a) * r, e[1] + dm.cos(a) * r], 1.0)[0];
      if (!q || lineBlocked(m.map, [q[0], q[1], MIND.standEye], [e[0], e[1], 1.1])) continue;
      cands.push(q);
      break;
    }
  }
  cands.sort((a, b) => dist(a, here) - dist(b, here));
  // 가는 길에서 끝 flankHide 전까지 상대 자리가 보이지 않는 칸 (가까운 넷만 길을 찾아 본다). 없으면 돌지 않는다.
  // 길 찾기는 틱마다 하나씩 (2026-11-16: 한 틱에 넷을 찾아 서울 서버에서 봇 판단이 한 틱 23.7ms, 33ms 넘은 1초 7 / 595)
  m.flankAt = null;
  m.flankScan = { from: here.slice(0, 2), e, cands: cands.slice(0, 4), i: 0 };
  return flankStep(m);
}

// 돌아 들어갈 칸의 후보 하나의 길을 본다 (flankSpot). 다 보았거나 찾으면 flankScan 을 지운다
function flankStep(m) {
  const sc = m.flankScan;
  const q = sc.cands[sc.i];
  if (!q) return (m.flankScan = null);
  if (!routeAllowed(m.map, sc.from, q)) return null;
  sc.i += 1;
  const route = findRoute(m.map, sc.from, q);
  if (route) {
    let left = 0;
    let seen = false;
    for (let i = route.length - 1; i > 0 && !seen; i--) {
      left += dist(route[i], route[i - 1]);
      if (left < MIND.flankHide) continue;
      const p = route[i - 1];
      seen = !lineBlocked(m.map, [p[0], p[1], MIND.standEye], [sc.e[0], sc.e[1], 1.1]);
    }
    if (!seen) {
      m.flankAt = q;
      m.flankScan = null;
      return q;
    }
  }
  if (sc.i >= sc.cands.length) m.flankScan = null;
  return null;
}

// 열린 모퉁이 (MIND.holdAimCorner): here 의 선 눈에서 at 까지 선이 트였으면 at, 막혔으면 at 으로 가는 길을 0.5m 마다 따라가며 처음 막히기 직전의
// 마지막 보이는 점. 길이 없으면 at
function openCorner(m, here, at) {
  const eye = [here[0], here[1], MIND.standEye];
  const seen = (p) => !lineBlocked(m.map, eye, [p[0], p[1], MIND.standEye]);
  if (seen(at)) return at;
  const route = findRoute(m.map, here, at);
  if (!route) return at;
  let last = null;
  for (let i = 1; i < route.length; i++) {
    const [a, b] = [route[i - 1], route[i]];
    const n = Math.max(1, Math.ceil(dist(a, b) / 0.5));
    for (let k = 1; k <= n; k++) {
      const p = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      if (!seen(p)) return last ?? at;
      last = p;
    }
  }
  return last ?? at;
}

// at 둘레 1.5m 안의 가장 가까운 걷는 칸 (0.5m 칸으로 어림해 잠깐 쥔다)
function walkSpot(m, at) {
  const key = `${Math.round(at[0] * 2)},${Math.round(at[1] * 2)}`;
  if (m.spotKey !== key) (m.spotKey = key), (m.spotAt = spotsNear(m.map, at, 1.5)[0] ?? null);
  return m.spotAt;
}

// 차례 k 의 엄폐 자리: 목마다 돌려 가며 (목 차례는 평면도의 차례), 같은 목 안에서는 그다음
function byChoke(covers, k) {
  const ids = [...new Set(covers.map((c) => c.choke))];
  const of = (id) => covers.filter((c) => c.choke === id);
  const g = of(ids[k % ids.length]);
  return g[Math.floor(k / ids.length) % g.length];
}

// 할 일마다 { score, intent } (할 수 없으면 null)
function options(m, pc) {
  const me = pc.me;
  const here = [me.x, me.y];
  const r = pc.round;
  const b = r.bomb ?? {};
  const attack = me.team === r.attack;
  const planted = r.planted !== null && r.planted !== undefined;
  const enemies = pc.seen.filter((x) => x.team !== me.team);
  const recent = pc.memory.seen.filter((x) => x.team !== me.team);
  const o = {};
  // 목을 넘기 전 (5-4): 모이는 자리로. 셋이 모였거나, 닿은 지 stageWait, 싸움 stageMax, 같은 팀이 '넘는다' 를 알렸으면 넘는다
  // 역할마다 (5-7 셋째 지시): 주력은 둘이 곁에 보이면 (셋이 모임), 다른 목은 '넘는다' 를 들으면 함께, 받침은 '넘는다' 뒤 MIND.backDelay 늦게
  const crossCall = (pc.team ?? []).find((c) => c.kind === "cross");
  if (attack && !planted && !m.staged && m.role !== "shake") {
    if (m.stageAt === null && dist(here, m.stage) < 1.5) m.stageAt = pc.tick;
    const mates = pc.seen.filter((x) => x.team === me.team && dist(x.at, here) < MIND.stageSpread + 2).length;
    const waited = m.stageAt !== null && pc.tick - m.stageAt > MIND.stageWait;
    const late = pc.tick - r.since > MIND.stageMax;
    let go = false;
    if (m.role === "support") go = (crossCall && pc.tick - crossCall.tick > MIND.backDelay) || late || enemies.length > 0;
    // 다른 목은 '넘는다' 를 듣고 otherDelay 늦게 (사람 팀은 두 목의 때를 딱 맞추지 못한다. 같은 때에 넘으니 공격 승이 61 ~ 63% 로 금 밖이었다)
    else if (m.role === "other") go = (crossCall && pc.tick - crossCall.tick > MIND.otherDelay) || late || enemies.length > 0 || (waited && pc.tick - m.stageAt > MIND.stageWait * 2);
    else go = !!crossCall || late || enemies.length > 0 || (m.stageAt !== null && (mates >= 2 || waited));
    // 섬광이 터질 때까지 넘지 않는다 (2026-11-17 설치 전 섬광 장면: '넘는다' 와 함께 던진 섬광에 넘어가던 같은 팀이 마주 보았다. 사람은 섬광을 던지고
    // 터지는 것을 기다렸다가 넘는다. 모이는 자리는 지점에서 보이지 않는 칸이라 거기서 기다리면 섬광을 보지 않는다)
    if (go && MIND.flashWait && !enemies.length) {
      const fcw = (pc.team ?? []).filter((c) => c.kind === "flashCall" && c.from !== me.id && pc.tick - c.tick <= MIND.flashTurnFresh).at(-1);
      const thw = fcw && (pc.team ?? []).filter((c) => c.kind === "flashThrown" && c.from === fcw.from && c.tick >= fcw.tick).at(-1);
      if (fcw && (!thw || pc.tick - thw.tick < MIND.flashPop)) go = false;
      // 터진 뒤 하나씩 (2026-11-20: 같은 팀 섬광에 서서 등지기를 없애자 모두 터지는 때에 함께 넘어 한데 몰려, 엇갈려 보기가 52% 에서 43% 로. 사람은 목을
      // 겨눈 채 붙어 섰다가 하나씩 들어간다): 모이는 자리 곁의 같은 팀 가운데 내 자리 번호의 차례마다 entryStagger 틱 늦게
      else if (fcw && thw && MIND.entryStagger) {
        const rank = pc.seen.filter((x) => x.team === me.team && x.id < me.id && dist(x.at, m.stage) < MIND.stageSpread + 2).length;
        if (pc.tick - thw.tick - MIND.flashPop < rank * MIND.entryStagger) go = false;
      }
    }
    if (go) {
      m.staged = true;
      m.crossAt = pc.tick;
      if (!crossCall && m.role === "main") m.say.push({ kind: "cross" });
    }
  }
  const staging = attack && !planted && !m.staged;
  if (attack) {
    if (!planted && b.dropped && dist(here, b.dropped.at) <= MIND.pickupMeters) {
      // 닿아야 하는 일: 폭탄 0.7m 안의 걷는 칸을 차례로 (줍기 거리 0.8m. 모퉁이에 떨어지면 한쪽에서는 그 거리까지 못 가 1.4 ~ 1.8m 에
      // 멈춰 섰다, 2026-11-12 우물터 쪽문)
      if (m.dropFor !== b.dropped.since) (m.dropFor = b.dropped.since), (m.dropRing = spotsNear(m.map, b.dropped.at, 0.7));
      // 줍으러 가는 길에도 미리 겨눈다 (2026-11-17: 줍는 공격이 길의 엄폐 자리가 트일 때 겨눈 몫이 1 ~ 2% 라, 폭탄 주인이 더 자주 쓰러진 판에서
      // 미리 겨누기가 45% 로 떨어졌다)
      // 줍는 사람은 하나 (보이는 같은 팀 가운데 나보다 1m 넘게 가까운 사람이 있으면 줍지 않는다. 다 같이 떨어진 폭탄으로 뛰어가 셋이 3초 안에
      // 5m 안에서 쓰러진 일이 그 셈의 절반이었다, 2026-11-17)
      // 그 같은 팀이 폭탄 pickupMateNear 안일 때만 (2026-11-18: 멀리 있는 같은 팀이 조금 가까우면 모두 줍지 않고 지점으로 가, 봇 판단의 주운 몫이 금 밖이었다)
      const closer = pc.seen.some((x) => x.team === me.team && dist(x.at, b.dropped.at) + 1 < dist(here, b.dropped.at) && dist(x.at, b.dropped.at) < MIND.pickupMateNear);
      // 줍는 자리가 상대에게 보이는가 (2026-11-17 감독: '보이는 상대가 없고 떨어진 지 2초 뒤에만' 줍게 하니 같은 팀이 폭탄 1.3 ~ 1.9m 곁에 서서
      // 줍지 않은 채 쓰러져 봇 판단의 주운 몫이 64 ~ 68% 로 금 80% 밖이었다). 상대 자리는 보이는 상대, 기억하는 상대, 같은 팀이 flankHoldFresh 틱
      // 안에 알린 자리. 보이지 않는 자리면 상대가 있어도 줍는다. 보이는 자리면 연막을 그 사이에 던지고 pickupBloom 틱 기다리거나 (연막이 없으면
      // 던지기가 4초 뒤 그만둔다), 그 상대 자리가 보이는 같은 팀이 곁에 있으면 (엄호) 줍는다. 그때까지는 그 상대에게 보이지 않는 자리에서 기다린다
      // 상대 자리는 지금 보이는 상대만 (2026-11-18 감독: 기억하는 상대와 같은 팀이 알린 자리까지 넣으니 지나간 상대 자리를 두고 기다리다, 산 채 줍지 않은
      // 라운드가 늘어 봇 판단의 주운 몫이 금 80% 밖이었다. 같은 팀 셋이 5m 안에서 3초 안에 쓰러진 줄은 0.017 로 금 0.1 안에 넉넉했다)
      const threats = pc.seen.filter((x) => x.team !== me.team).map((x) => x.at);
      const bombPt = [b.dropped.at[0], b.dropped.at[1], (b.dropped.at[2] ?? 0) + 1.1];
      const sees = (t, pt) => !lineBlocked(m.map, [t[0], t[1], (t[2] ?? 0) + MIND.standEye], pt);
      const watchers = threats.filter((t) => sees(t, bombPt));
      // 연막은 라운드에 한 번 (떨어질 때마다 던지니 한 라운드에 두 번 던진 봇이 생겼다. 한 종류는 라운드에 하나)
      const smokeKey = `${m.roundKey}:smoke`;
      if (m.dropSmokeFor !== b.dropped.since) (m.dropSmokeFor = b.dropped.since), (m.dropSmokeAt = null);
      const covered = watchers.length > 0 && pc.seen.some((x) => x.team === me.team && dist(x.at, b.dropped.at) < MIND.pickupCover && watchers.every((t) => sees(t, [x.at[0], x.at[1], (x.at[2] ?? 0) + MIND.standEye])));
      const smoked = m.dropSmokeAt !== null && pc.tick - m.dropSmokeAt >= MIND.pickupBloom && pc.tick - m.dropSmokeAt < MIND.pickupSmokeLife;
      // 떨어진 지 pickupGiveUp 틱이 지나도 연막도 엄호도 없으면 그냥 줍는다 (사람도 끝없이 기다리지 않는다. 기다리기만 하니 공격 넷이 산 채 10 ~
      // 20초 지나 모두 쓰러졌다, 줍지 않은 44판 가운데 32)
      const late = pc.tick - (b.dropped.since ?? pc.tick) >= MIND.pickupGiveUp;
      // 이미 폭탄 pickupStep 안이면 (그 자리에 서서 싸우고 있다) 한 걸음 디뎌 줍는다 (상대가 보여 줍는 일을 아예 두지 않아 1.3m 곁에 서서 싸우다
      // 쓰러졌다)
      const step = dist(here, b.dropped.at) < MIND.pickupStep;
      // 폭탄 pickupPush 안이면 보이는 자리여도 싸우며 다가가 줍는다 (2026-11-18: 상대가 보이면 줍기를 두지 않아, 곁에 선 공격이 지점으로 가기를 하며 서서
      // 싸웠다. 떨어진 동안 산 공격 틱의 11%)
      const close = dist(here, b.dropped.at) < MIND.pickupPush;
      const safe = !watchers.length || covered || smoked || late || step || close;
      // 싸우는 중에도 다가간다 (push, 마지막은 뛰어서 dashTo. 몸은 싸울 때 push 가 없으면 서서 쏘아, 폭탄 1.3m 곁에 선 채 줍지 못했다)
      if (!closer && safe) o.pickup = { score: 85 - dist(here, b.dropped.at) / 10, intent: { goal: m.dropRing[0] ?? b.dropped.at.slice(0, 2), ring: m.dropRing.length ? m.dropRing : null, arrive: 0.25, push: step || dist(here, b.dropped.at) < MIND.pickupPush, dashTo: step ? b.dropped.at : null, walkSettle: true } };
      else if (!closer && !enemies.length) {
        // 연막: 떨어진 폭탄마다 한 번, 상대 자리와 폭탄 사이 (폭탄에서 상대 쪽으로 pickupSmokeOut m)
        const t0 = watchers[0];
        const dd0 = dist(t0, b.dropped.at) || 1;
        const smokeAt = [b.dropped.at[0] + ((t0[0] - b.dropped.at[0]) / dd0) * Math.min(MIND.pickupSmokeOut, dd0 / 2), b.dropped.at[1] + ((t0[1] - b.dropped.at[1]) / dd0) * Math.min(MIND.pickupSmokeOut, dd0 / 2)];
        // 연막은 그 자리가 pickupSmokeFar 안일 때만 (2026-11-17 던지기 셈: 14 ~ 20m 넘게 멀리 던진 줍기 연막이 겨눈 자리 3m 밖에 피었다)
        if (!m.nadeDone.has(smokeKey) && m.dropSmokeAt === null && dist(here, smokeAt) <= MIND.pickupSmokeFar) {
          const at = smokeAt;
          o.pickup = { score: 86, intent: { goal: null, throw: { type: "smoke", at: [at[0], at[1], 0.2], key: smokeKey }, noPreaim: true } };
        } else {
          if (m.nadeDone.has(smokeKey) && m.dropSmokeAt === null) m.dropSmokeAt = pc.tick;
          // 기다리는 자리: 폭탄 pickupWaitNear 안에서 그 상대들에게 보이지 않는 칸 가운데 폭탄에 가까운 것 (2026-11-18: 지금 자리 둘레 8m 에서 고르니
          // 폭탄에서 10 ~ 30m 에서 기다리다 연막을 던질 거리 (pickupSmokeFar) 에 들지 못하고, 5초 뒤 트인 길을 건너다 쓰러졌다. 사람은 가린 길로
          // 폭탄 곁까지 가서 연막을 던지고 줍는다). 그런 칸이 없으면 옛 꼴 (지금 자리 둘레)
          const hidden = (q) => watchers.every((t) => !sees(t, [q[0], q[1], 1.6]));
          if (m.dropWaitFor !== b.dropped.since) {
            m.dropWaitFor = b.dropped.since;
            const nearBomb = spotsNear(m.map, b.dropped.at, MIND.pickupWaitNear).filter((q) => dist(q, b.dropped.at) > 2 && hidden(q)).sort((x, y) => dist(x, b.dropped.at) - dist(y, b.dropped.at))[0];
            m.dropWait = nearBomb ?? (hidden(here) ? null : (spotsNear(m.map, here, 8).filter(hidden).sort((x, y) => dist(x, here) - dist(y, here))[0] ?? null));
          }
          // 점수는 지점으로 가기 (50) 에서 할 일을 바꾸는 점수 차 (hold 10) 를 넘게 (2026-11-18: 60 이라 지점으로 가던 공격은 바꾸지 못해, 기다리지도 줍지도
          // 않고 폭탄을 두고 지점으로 갔다. 떨어진 동안 산 공격 틱의 10.7%)
          o.pickup = { score: 50 + MIND.hold + 5, intent: { goal: m.dropWait, arrive: 0.6, look: bearing(here, watchers[0]) } };
        }
      }
    }
    if (!planted && b.carrier === me.id) {
      // 지점 네모 안(가장자리에서 0.6m 안쪽)에 들어서면 그 자리에서 설치한다. 설치 자리는 들어가는 목표일 뿐 (그 자리에 같은 팀이
      // 서 있어 닿지 못하고 300번 끼였다, 2026-11-12)
      const sr = siteOf(m.map, m.site).rect;
      const inside = here[0] > sr[0] + 0.6 && here[1] > sr[1] + 0.6 && here[0] < sr[2] - 0.6 && here[1] < sr[3] - 0.6;
      const atSpot = inside || dist(here, m.plant) <= MIND.plantArrive + 0.05;
      o.plant = { score: 90, intent: staging ? { goal: m.stage, arrive: 0.6, gap: true, preaim: m.site } : { goal: m.plant, arrive: MIND.plantArrive, use: atSpot, keepUse: b.planting?.id === me.id, preaim: m.site } };
    }
    const shaking = m.role === "shake" && m.shake && pc.tick - r.since < MIND.shakeTicks;
    if (!planted) o.goSite = { score: 50, intent: shaking ? { goal: m.shake.at, arrive: 0.6, look: m.shake.look, crouch: dist(here, m.shake.at) < 0.8 } : staging ? { goal: m.stage, arrive: 0.6, look: bearing(m.stage, siteCenter(siteOf(m.map, m.site))), gap: true, preaim: m.site } : { goal: m.spot.at, arrive: 0.6, look: m.spot.choke ? bearing(m.spot.at, m.spot.choke.mid) : null, gap: true, preaim: m.site } };
    // 목을 넘기 전 (5-7 셋째 지시): 넘는 때에 주력 첫째는 섬광, 둘째는 연막, 다른 목은 섬광을 목 너머 지점 쪽으로 (사람처럼 넘기 직전에)
    // 주력에서는 알림판의 '간다' 차례로 폭탄 주인이 아닌 첫 주력 한 사람이 섬광 (2026-11-17: 역할을 '주력, 다른 목, 주력, 다른 목, 주력' 으로
    // 바꾼 뒤 알림판 차례 0 이 폭탄 주인이면 주력에서 아무도 던지지 않아, 지점에 처음 든 라운드 가운데 그 전 8초 안에 연막이나 섬광이 있던 몫이
    // 99.9% 에서 51% 로 떨어졌다. 주력 둘째에게도 던지게 하니 던지는 동안 멈춰 미리 겨누기가 52% 에서 45 ~ 46% 로 떨어졌다)
    const firstMain = (pc.team ?? []).filter((c) => c.kind === "go" && c.role === "main" && c.from !== b.carrier).map((c) => c.from)[0];
    const nadeType = !planted && m.crossAt !== null && pc.tick - m.crossAt < 180 && m.choke ? (m.role === "main" ? (me.id === firstMain ? "flash" : null) : m.role === "other" ? "flash" : null) : null;
    const nadeKey = nadeType ? `${m.roundKey}:${nadeType}` : null;
    // 섬광은 목마다 하나 (2026-11-17 설치 전 섬광 장면 120라운드: 섬광 480 가운데 208 이 같은 팀을 가렸고 상대를 가린 것은 23. 역할 다섯 가운데 '다른
    // 목' 셋이 같은 목으로 섬광을 던져 뒤따르는 같은 팀이 그 섬광을 마주 보았다): 같은 팀이 flashOneFresh 틱 안에 그 목 둘레 (flashOneNear) 로
    // '섬광' 을 알렸으면 이 라운드에는 던지지 않는다
    if (MIND.flashOne && nadeType === "flash" && !m.nadeDone.has(nadeKey) && (pc.team ?? []).some((c) => c.kind === "flashCall" && c.from !== me.id && pc.tick - c.tick <= MIND.flashOneFresh && dist(c.at, inside(m, m.choke, MIND.nadeIn.flash)) < MIND.flashOneNear)) m.nadeDone.add(nadeKey);
    if (nadeType && !m.nadeDone.has(nadeKey) && !enemies.length && b.carrier !== me.id) {
      let at = inside(m, m.choke, MIND.nadeIn[nadeType]);
    }
    if (nadeType && !m.nadeDone.has(nadeKey) && !enemies.length && b.carrier !== me.id) {
      const at = inside(m, m.choke, MIND.nadeIn[nadeType]);
      o.nade = { score: 93, intent: { goal: null, throw: { type: nadeType, at: [at[0], at[1], 0.2], key: nadeKey }, noPreaim: true } };
    }
    // 섬광이 같은 팀에게 위험해 그만둔 목에는 연막을 (2026-11-20 저자 지시. 몸이 내다보고 바꾼다, body.js 의 MATE_SAFE.see)
    const smokeKey2 = nadeKey && m.smokeInstead === nadeKey ? `${nadeKey}>smoke` : null;
    if (smokeKey2 && !m.nadeDone.has(smokeKey2) && !enemies.length && b.carrier !== me.id) {
      const at = inside(m, m.choke, MIND.nadeIn.smoke);
      o.nade = { score: 93, intent: { goal: null, throw: { type: "smoke", at: [at[0], at[1], 0.2], key: smokeKey2, smokeOf: nadeKey }, noPreaim: true } };
    }
    if (planted && b.at) {
      // 알림판이 있으면 (5-4) 설치한 지점 안의 엄폐 자리를 차례로 (지점 안에서 지킨다), 없으면 폭탄 14m 안의 엄폐 자리를 자리 번호로
      // 설치마다 한 번 고른다
      if (m.holdFor !== r.planted) {
        m.holdFor = r.planted;
        // 폭탄이 보이는 엄폐 자리부터 (앉은 눈에서 폭탄까지 탄 판정 선이 트였다, 5-5). 목에서만 숨고 폭탄을 못 보는 자리에 앉으면
        // 해체하는 수비를 아무도 보지 못했다 (2026-11-12 진단: 설치된 틱에 공격 4.2명 대 수비 3.1명인데 수비가 해체로 63%)
        const seesBomb = (c) => !lineBlocked(m.map, [c.at[0], c.at[1], MIND.crouchEye], [b.at[0], b.at[1], 0.4]);
        const order = (arr) => arr.map((c) => [seesBomb(c) ? 0 : 1, dist(c.at, b.at), c]).sort((a, c) => a[0] - c[0] || a[1] - c[1]).map((x) => x[2]);
        // 지킬 자리 후보는 그 지점의 엄폐 자리에 사격 자리, 내다보는 자리, 낮은 엄폐 자리, 사격 칸 (폭탄 plantGuard 안) 을 더한다 (2026-11-17:
        // 엄폐 자리만은 목에서 몸이 다 가리는 자리라 폭탄이 보이는 곳이 드물어, 해체가 시작된 때 지킬 자리에 앉은 공격 310 가운데 폭탄까지 선이
        // 트인 사람이 없었다)
        const bs = siteAt(m.map, b.at);
        const grid = Object.entries(m.map.shootGrid ?? {}).flatMap(([id, cells]) => (m.map.chokes.find((k) => k.id === id)?.site === bs ? cells.map((c) => ({ at: c.at, choke: id })) : []));
        const pool = [...m.map.covers, ...(m.map.shoots ?? []), ...(m.map.peeks ?? []), ...(m.map.lows ?? [])].filter((c) => c.site === bs && (MIND.guardPool || !c.choke || m.map.covers.includes(c))).concat(MIND.plantGrid && MIND.guardPool ? grid : []).filter((c) => !byDoor(m.map, c.at) && dist(c.at, b.at) >= MIND.plantGuard[0] && dist(c.at, b.at) <= MIND.plantGuard[1]);
        const inSite = pc.team ? order(pool) : [];
        const list = inSite.length ? inSite : order(m.map.covers.filter((c) => dist(c.at, b.at) < 14 && !byDoor(m.map, c.at)));
        // 서로 MIND.plantSpread 넘게 떨어진 자리부터 (5-7 셋째 지시: 폭탄 둘레에 몰려 한 번에 셋이 쓰러졌다)
        const spreadL = [];
        // 폭탄에서 본 각도 서로 plantAngle 넘게 (2026-11-17, 감독: 돌아 들어가기 40.6%): 되찾는 수비는 폭탄으로 오므로 폭탄에서 본 각이 그 수비에서
        // 본 두 공격 사이의 각과 비슷하다. 3.5m 만 떨어뜨리니 둘이 같은 쪽에서 들어오는 수비를 보았다
        const angAt = (c, q) => Math.abs(dm.atan2(dm.sin(bearing(b.at, c.at) - bearing(b.at, q.at)), dm.cos(bearing(b.at, c.at) - bearing(b.at, q.at))));
        // 폭탄이 보이는 자리 안에서만 벌린다 (각으로 벌린 둘째부터 폭탄이 보이지 않는 자리에 앉아, 해체가 시작된 때 산 공격 2 ~ 3 가운데 폭탄까지
        // 선이 트인 사람이 0 ~ 1 이었고 보통 대 보통 공격 승이 30% 였다): 폭탄이 보이고 각이 벌어진 자리, 폭탄이 보이는 자리, 그 밖 차례로
        const sees = list.filter(seesBomb);
        for (const c of sees) if (spreadL.every((q) => dist(q.at, c.at) > MIND.plantSpread && angAt(c, q) >= MIND.plantAngle * (Math.PI / 180))) spreadL.push(c);
        for (const c of sees) if (!spreadL.includes(c) && spreadL.every((q) => dist(q.at, c.at) > MIND.plantSpread)) spreadL.push(c);
        for (const c of list) if (!spreadL.includes(c) && spreadL.every((q) => dist(q.at, c.at) > MIND.plantSpread)) spreadL.push(c);
        for (const c of list) if (!spreadL.includes(c)) spreadL.push(c);
        m.holdSpot = spreadL.length ? spreadL[(inSite.length ? m.order : me.id) % spreadL.length] : { at: b.at.slice(0, 2), choke: null };
      }
      const near = m.holdSpot;
      const ch = m.map.chokes.find((c) => c.id === near.choke);
      // 연기 속 해체에 대고 쏘기 (2026-11-17, 감독의 셋째 지시 뒤 공수 균형: 보통 대 보통 공격 승 29.5%, 해체로 갈린 몫 64%): 해체가 시작됐는데
      // (사람 화면의 해체 진행 줄과 해체 소리) 보이는 상대가 없고 폭탄까지 탄 판정 선이 트였으면 (연기에 가렸다) 폭탄 자리를 겨눠 쏜다. 연기는
      // 눈을 가리지만 탄은 지나간다. 되찾는 수비가 폭탄 위에 연막을 던지고 함께 들어오게 하니 지키는 공격이 손을 놓고 있었다
      // 보이거나 기억하는 같은 팀이 폭탄 sprayMateNear 안이면 뿌리지 않는다 (2026-11-18 같은 팀 맞힘 장면 300라운드: 같은 팀을 맞힌 36 가운데 28 이 뿌리기,
      // 맞은 같은 팀은 모두 폭탄 1m 안의 조준선 위였다. 해체를 막으러 연기 속 폭탄으로 든 같은 팀이다. 사람은 같은 팀이 든 연기에 대고 쏘지 않는다)
      // 보이지 않던 같은 팀은 알림판의 '폭탄 곁' 으로 안다 (그다음 장면: 맞은 39 모두 쏜 봇이 본 적 없는 같은 팀이었다. 사람은 '나 폭탄 옆' 을 듣는다)
      const mateAtBomb = [...pc.seen, ...pc.memory.seen].some((x) => x.team === me.team && x.id !== me.id && dist(x.at, b.at) < MIND.sprayMateNear) || (pc.team ?? []).some((c) => c.kind === "atBomb" && c.from !== me.id && pc.tick - c.tick <= 90);
      if (b.defusing && !enemies.length && !mateAtBomb && dist(here, b.at) < MIND.sprayFar && !lineBlocked(m.map, [here[0], here[1], MIND.crouchEye], [b.at[0], b.at[1], (b.at[2] ?? 0) + MIND.sprayZ]))
        o.spray = { score: 97, intent: { goal: null, spray: [b.at[0], b.at[1], (b.at[2] ?? 0) + MIND.sprayZ], crouch: true, noPreaim: true } };
      // 설치 뒤 지키는 공격은 싸울 때도 자리를 지킨다 (엄폐로 옮기지 않는다, 5-7 셋째 지시: 옮기며 맞쏘니 되찾기 해체 셈이 87% 로)
      // 지킬 자리에서는 폭탄을 본다 (2026-11-17: 목을 보니 지점을 가로질러 멀리 오는 되찾는 수비를 지킨 공격 둘이 같은 쪽에서 보았다. 폭탄을
      // 보면 폭탄 가까이 온 수비를 서로 다른 쪽에서 본다). 폭탄이 보이지 않는 자리는 목을 본다
      const lookBomb = MIND.guardLookBomb && !lineBlocked(m.map, [near.at[0], near.at[1], MIND.crouchEye], [b.at[0], b.at[1], 0.4]);
      o.hold = { score: 60, intent: { goal: near.at, arrive: 0.6, look: lookBomb ? bearing(near.at, b.at) : ch ? bearing(near.at, ch.mid) : null, crouch: dist(here, near.at) < 0.8, stayPut: true } };
      // 해체가 시작되면 (화면의 해체 진행 줄, round 소식의 defusing) 폭탄이 보이는 가까운 자리로 가서 폭탄을 본다 (5-5. 사람은 해체 소리와
      // 진행 줄을 듣고 보면 폭탄을 들여다본다)
      if (b.defusing && dist(here, b.at) <= MIND.stopNear) {
        if (m.stopFor !== b.defusing.since) {
          m.stopFor = b.defusing.since;
          const ok = (c) => dist(c, b.at) >= 2.5 && !lineBlocked(m.map, [c[0], c[1], MIND.standEye], [b.at[0], b.at[1], 0.6]);
          m.stopAt = ok(here) ? here.slice() : (spotsNear(m.map, b.at, MIND.stopLook).filter(ok).sort((a, c) => dist(a, here) - dist(c, here))[0] ?? null);
        }
        if (m.stopAt) o.stop = { score: 88, intent: { goal: m.stopAt, arrive: 0.5, look: bearing(m.stopAt, b.at), lookPitch: -0.15, stayPut: true } };
      }
    }
  } else {
    if (planted && b.at) {
      const close = dist(here, b.at) <= 1.4;
      // 설 자리: 폭탄 1.35m 안의 걷는 칸 (설치된 틱마다 한 번 뽑는다)
      if (m.ringFor !== r.planted) (m.ringFor = r.planted), (m.ring = spotsNear(m.map, b.at, 1.35));
      // 같은 팀이 이미 폭탄 곁(1.4m 안)에 나보다 가까이 있으면 해체는 그에게 두고 둘레를 지킨다 (여럿이 한 자리로 몰려 밀었다)
      const mateAtBomb = pc.seen.some((x) => x.team === me.team && dist(x.at, b.at) < 1.4 && dist(x.at, b.at) < dist(here, b.at));
      const mateDefusing = b.defusing && b.defusing.id !== me.id;
      if ((mateAtBomb || mateDefusing) && b.defusing?.id !== me.id) {
        // 엄호 (5-7 셋째 지시, 감독): 같은 팀이 해체하면 폭탄 둘레 coverRing 의 걷는 칸에 앉아, 공격이 지키는 각 (본 상대, 없으면 그 지점의
        // 엄폐 자리 가운데 폭탄이 보이는 곳) 을 겨눈다. 해체하는 사람이 맞지 않게 사람이 하는 것
        if (m.escortFor !== `${r.planted}:${b.defusing?.since ?? "m"}`) {
          m.escortFor = `${r.planted}:${b.defusing?.since ?? "m"}`;
          const foes = [...enemies, ...recent].map((x) => x.at.slice(0, 2));
          const sid = siteAt(m.map, b.at);
          const angles = foes.length ? foes : m.map.covers.filter((c) => c.site === sid && !lineBlocked(m.map, [c.at[0], c.at[1], MIND.crouchEye], [b.at[0], b.at[1], 0.4])).map((c) => c.at);
          const aim = angles.length ? angles[me.id % angles.length] : null;
          const ring = spotsNear(m.map, b.at, MIND.coverRing[1]).filter((q) => dist(q, b.at) >= MIND.coverRing[0]);
          // 그 각이 보이는 칸 가운데 나에게서 가까운 것
          const ok = aim ? ring.filter((q) => !lineBlocked(m.map, [q[0], q[1], MIND.crouchEye], [aim[0], aim[1], 1.1])) : ring;
          m.escort = { at: (ok.length ? ok : ring).sort((x, y) => dist(x, here) - dist(y, here))[0] ?? null, aim };
        }
        const e = m.escort;
        o.guard = { score: 96, intent: { goal: e?.at ?? null, arrive: 0.4, look: e?.aim ? bearing(e.at ?? here, e.aim) : bearing(b.at, here), crouch: !!e?.at && dist(here, e.at) < 0.6, noPreaim: true } };
      } else {
      // 폭탄 시계가 모자라면 (남은 시간 < 폭탄까지 어림 + 해체 + 여유) 또는 폭탄 pushNear 안이면 상대가 보여도 폭탄 쪽으로 걸으며 쏜다 (push).
      // (5-7 셋째 지시: 40m 에서 6m 로. 들어가는 길에 상대가 보이면 서서 맞춘다. 걸으며 쏘다 앉아 지키는 공격에게 먼저 보고도 졌다)
      const left = r.planted + MIND.bombTicks - pc.tick;
      const need = ((dist(here, b.at) * MIND.routeStretch) / MIND.rifleSpeed + BOMB.defuseSeconds + MIND.pushSlack) * 60;
      const push = left < need || dist(here, b.at) < MIND.pushNear;
      // 같이 들어가기 (5-7 셋째 지시, 감독): 폭탄 regroupFar 밖에서 폭탄 쪽으로 가다가, 뒤에서 오는 같은 팀이 togetherNear 안에 보이면
      // (보이는 같은 팀 가운데 폭탄에서 나보다 먼 사람) 폭탄 쪽 목 바깥에서 그를 togetherWait 틱까지 기다려 함께 들어간다. 오래 모여 기다리면
      // 지키는 공격에게 시간을 주어 해체 셈이 83% 로 떨어졌다 (모이는 자리에서 '모인다' 를 적은 사람이 다 올 때까지 기다린 판)
      // 들어가는 때에 앞선 사람이 공격이 지키는 목 너머로 섬광 (라운드마다 하나, 시계가 넉넉할 때)
      const db = dist(here, b.at);
      const behind = pc.seen.filter((x) => x.team === me.team && dist(x.at, b.at) > db && dist(x.at, here) < MIND.togetherNear);
      m.wait ??= {};
      if (m.wait.for !== r.planted) m.wait = { for: r.planted, since: null };
      let g = null;
      if (db > MIND.regroupFar && db < MIND.regroupFar + 8 && behind.length && left > need + 2 * 60 && !enemies.length) {
        m.wait.since ??= pc.tick;
        if (pc.tick - m.wait.since < MIND.togetherWait) g = { go: false, at: here, look: bearing(here, b.at) };
      }
      if (m.etaFor !== r.planted && routeAllowed(m.map, here, b.at)) {
        const route = findRoute(m.map, here, b.at);
        let len = 0;
        if (route) for (let i = 1; i < route.length; i++) len += dist(route[i], route[i - 1]);
        else len = db * MIND.routeStretch;
        m.etaFor = r.planted;
        m.eta = pc.tick + Math.round((len / MIND.rifleSpeed) * 60);
        m.say.push({ kind: "eta", planted: r.planted, eta: m.eta });
      }
      if (m.etasFor !== r.planted) (m.etasFor = r.planted), (m.etas = new Map());
      for (const c of pc.team ?? []) {
        if (c.kind === "eta" && c.planted === r.planted) m.etas.set(c.from, c.eta);
        if (c.kind === "down") (m.downs ??= new Set()).add(c.from);
      }
      // 같이 되찾기 (2026-11-17, 감독: 같이 되찾기 50%): 설치되면 산 수비마다 폭탄까지 길로 걸릴 틱을 알림판에 한 번 ('eta', 사람 팀의 '나 5초').
      // 가장 먼저 닿을 사람은 폭탄 retakeIn 밖 retakeHold + 10 안에서, 둘째가 내 곁 retakeBeside 안에 보이거나 둘째가 알린 때를 retakeLate 지날
      // 때까지 기다렸다가 함께 든다 ('쓰러짐' 을 알린 사람은 빼고. 보이는 상대가 없고 폭탄 시계가 넉넉할 때만). 처음에는 뒤에서 오는 같은 팀이
      // 12m 안에 보일 때만 2초 기다려, 다른 지점에서 돌아오는 수비와 드는 때가 벌어졌다 (같이 되찾기 50%). 폭탄 18m 안에 보일 때 들어가니
      // 3 ~ 6초 벌어졌고, 쓰러진 사람의 알린 때까지 기다리다 혼자 들어갔다. 둘이 다른 목으로 나뉘어 들게 하니 한 사람이 기다리는 자리까지
      // 늦어 같이 되찾기가 86.6% 에서 55.9% 로 떨어져 되돌렸다
      // 다른 길로 되찾기 (2026-11-17 설치 뒤 장면): 되찾으러 가는 길에 곁 retakeDownNear 안의 같은 팀이 '쓰러짐' 을 알리면, 폭탄 지점의 목 가운데
      // 내 자리에서 그 목 바깥까지 길이 쓰러진 자리에서 otherClear 넘게 떨어진 목으로 돌아 들어간다 (그 목 바깥에 닿을 때까지). 앞선 같은 팀이 길
      // 목에서 쓰러진 자리로 따라 들어가 같은 지키는 공격을 같은 쪽에서 보았다
      if (!g && db > MIND.retakeIn) {
        const down = (pc.team ?? []).filter((c) => c.kind === "down" && c.from !== me.id && c.at && pc.tick - c.tick <= MIND.flankHoldFresh && dist(c.at, here) < MIND.retakeDownNear).at(-1);
        if (down && m.detourFor !== `${r.planted}:${down.from}`) {
          m.detourFor = `${r.planted}:${down.from}`;
          const bs0 = siteAt(m.map, b.at);
          const away = (rt) => {
            if (!rt) return false;
            for (let i = 1; i < rt.length; i++) {
              const n = Math.max(1, Math.ceil(dist(rt[i - 1], rt[i])));
              // 내 자리 둘레 (쓰러진 자리까지 거리 + 2m) 는 빼고 잰다 (곁에서 쓰러지면 어느 길이든 첫걸음이 그 둘레라 한 번도 돌지 않았다)
              for (let j = 0; j <= n; j++) {
                const p = [rt[i - 1][0] + ((rt[i][0] - rt[i - 1][0]) * j) / n, rt[i - 1][1] + ((rt[i][1] - rt[i - 1][1]) * j) / n];
                if (dist(p, here) > dist(here, down.at) + 2 && dist(p, down.at) < MIND.otherClear) return false;
              }
            }
            return true;
          };
          const k = m.map.chokes.filter((q) => q.site === bs0).map((q) => ({ q, at: walkSpot(m, outside(m, q, 3)) })).filter((x) => x.at && routeAllowed(m.map, here, x.at) && away(findRoute(m.map, here, x.at)))[0];
          m.detourAt = k ? k.at : null;
        }
        if (m.detourAt && m.detourFor?.startsWith(`${r.planted}:`)) {
          if (dist(here, m.detourAt) > 1.5) g = { go: false, at: m.detourAt, look: bearing(here, b.at) };
          else m.detourAt = null;
        }
      }
      // 갈라져 되찾기 (2026-11-17 감독: 되찾는 수비가 처음부터 서로 다른 길로. 둘이면 두 목, 셋이면 둘과 하나): 설치된 뒤 알림판의 'eta' 가 다
      // 모이면 (retakeSplitAfter 틱) 'eta' 차례로 짝수 번째 (첫째, 셋째) 는 내 가장 짧은 목, 홀수 번째 (둘째, 넷째) 는 둘째로 짧은 목 (그 목을 거친
      // 길이 가장 짧은 길의 retakeDetour 배 안일 때만) 을 거쳐 든다. 고른 목을 거친 길로 'eta' 를 다시 알려, 위의 기다림이 드는 때를 맞춘다.
      // (처음에는 둘째만, 곁에 같은 팀이 보일 때 다른 목으로 돌게 했으나 이미 같은 길에 붙어 걸은 뒤라 첫째 목 앞을 지나 같은 쪽에서 보았다)
      if (MIND.retakeSplit && m.viaFor !== r.planted && m.etaFor === r.planted && pc.tick - r.planted >= MIND.retakeSplitAfter) {
        m.viaFor = r.planted;
        m.viaAt = null;
        const etas = [...m.etas.entries()].filter(([id]) => !m.downs?.has(id)).sort((x, y) => x[1] - y[1] || x[0] - y[0]);
        const rank = etas.findIndex(([id]) => id === me.id);
        const len = (rt) => (rt ? rt.reduce((a, q, k) => a + (k ? dist(rt[k - 1], q) : 0), 0) : Infinity);
        const bs0 = siteAt(m.map, b.at);
        const via = m.map.chokes
          .filter((q) => q.site === bs0)
          .map((q) => { const at = walkSpot(m, outside(m, q, 3)); return { q, at, l: at ? len(findRoute(m.map, here, at)) + len(findRoute(m.map, at, b.at)) : Infinity }; })
          .filter((x) => Number.isFinite(x.l))
          .sort((x, y) => x.l - y.l);
        // 둘째 목은 첫 목 가운데에서 retakeApartChoke 넘게 떨어진 것만 (붙은 두 목은 길도 붙어 1 ~ 4m 곁에서 같은 쪽으로 보았다)
        const second = via.slice(1).find((x) => dist(x.q.mid, via[0].q.mid) >= MIND.retakeApartChoke && x.l <= via[0].l * MIND.retakeDetour);
        const pick = rank % 2 === 1 && second ? second : via[0];
        m.viaKind = `r${rank}:${pick !== via[0] ? "둘째목" : "첫목"}`;
        if (rank >= 0 && pick && db > MIND.retakeIn) {
          m.viaAt = pick.at;
          m.eta = pc.tick + Math.round((pick.l / MIND.rifleSpeed) * 60);
          m.say.push({ kind: "eta", planted: r.planted, eta: m.eta });
        }
      }
      if (!g && m.viaFor === r.planted && m.viaAt) {
        if (dist(here, m.viaAt) > 1.5 && db > MIND.retakeIn && !enemies.length) g = { go: false, at: m.viaAt, look: bearing(here, b.at) };
        else if (dist(here, m.viaAt) <= 1.5) m.viaAt = null;
      }
      // 연막 속에서 해체 (5-7 셋째 지시, 감독): 폭탄 smokeBomb 사이에 든 첫 사람 (알림판에 먼저 말한 사람) 이, 상대가 보이지 않고 시계가 넉넉하면
      // 폭탄 위에 연막을 던지고 바로 들어간다. 지키는 공격은 연막 너머를 보지 못한다 (사람이 되찾을 때 가장 크게 쓰는 수류탄)
      const smokeKey = `${m.roundKey}:retake:smoke`;
      const smoker = (pc.team ?? []).find((c) => c.kind === "smokeBomb" && c.planted === r.planted);
      if (MIND.retakeSmoke && !g && (!smoker || smoker.from === me.id) && db >= MIND.smokeBomb[0] && db <= MIND.smokeBomb[1] && left > need + 60 && !enemies.length && !b.defusing && !m.nadeDone.has(smokeKey)) {
        if (!smoker) m.say.push({ kind: "smokeBomb", planted: r.planted });
        // 점수는 해체 (95) 에서 할 일을 바꾸는 점수 차를 넘게 (2026-11-17: 97 이라 해체하러 가던 사람은 바꾸지 못해 연막을 거의 던지지 않았다)
        o.nade = { score: 95 + MIND.hold + 1, intent: { goal: null, throw: { type: "smoke", at: [b.at[0], b.at[1], (b.at[2] ?? 0) + 0.2], key: smokeKey }, noPreaim: true } };
      }
      // 섬광 먼저 (2026-11-17 감독: 쉬움 수비가 폭탄 12 ~ 14m 에서 지키는 보통 공격과 맞쏘다 져 해체를 시작하지 못했다. 반응이 느린 쪽은 상대 눈을
      // 먼저 가린다): 되찾는 수비는 폭탄에서 retakeFlash[난이도] 사이에 들면, 보이는 상대가 없을 때 폭탄 위로 섬광을 하나 (지키는 공격은 폭탄을
      // 본다). 라운드에 한 번 (섬광은 라운드에 한 종류 하나). 쉬움은 더 멀리서 (먼저) 던진다
      const fr = MIND.retakeFlash[m.level] ?? MIND.retakeFlash.normal;
      const flashKey = `${m.roundKey}:flash`;
      // 되찾기 섬광도 팀에 하나 (2026-11-17 설치 뒤 장면: 되찾는 수비마다 폭탄 위로 섬광을 던져 함께 드는 같은 팀이 마주 보았다)
      if (MIND.flashOne && !m.nadeDone.has(flashKey) && (pc.team ?? []).some((c) => c.kind === "flashCall" && c.from !== me.id && pc.tick - c.tick <= MIND.flashOneFresh && dist(c.at, b.at) < MIND.flashOneNear + 4)) m.nadeDone.add(flashKey);
      // 기다리는 중 (같이 되찾기, 갈라져 되찾기의 목 바깥까지) 에는 던지지 않는다 (던지고 기다려 지키는 공격의 눈먼 때를 놓쳤다)
      if (!o.nade && !g && fr && db >= fr[0] && db <= fr[1] && !enemies.length && !b.defusing && !m.nadeDone.has(flashKey) && left > need + 60)
        // 점수는 해체 (95) 에서 할 일을 바꾸는 점수 차 (hold 10) 를 넘게 (97 로 두니 되찾는 쉬움 수비 162 가운데 7 만 던졌다)
        o.nade = { score: 95 + MIND.hold + 1, intent: { goal: null, throw: { type: "flash", at: [b.at[0], b.at[1], (b.at[2] ?? 0) + 1.5], key: flashKey }, noPreaim: true } };
      // 던진 뒤 터질 때까지 (flashTurn 틱) 폭탄을 등지고 선다 (섬광은 25m 까지, 12.5m 안이면 마주 볼 때 다 하얗다. 폭탄 8 ~ 14m 에서 던지고 폭탄
      // 쪽으로 걸어 제 섬광에 눈이 멀었다)
      if (m.nadeDone.has(flashKey) && pc.tick - (m.thrownAt ?? -1e9) < MIND.flashTurn && db < fr?.[1] + 4)
        o.nade = { score: 95 + MIND.hold + 1, intent: { goal: null, look: bearing(b.at, here), noAlert: true, noPreaim: true } };
      o.defuse =
        g && !g.go
          ? { score: enemies.length ? 80 : 95, intent: { goal: g.at && dist(here, g.at) > 1 ? g.at : null, arrive: 0.8, look: dist(here, g.at ?? here) > 1 ? null : g.look, noPreaim: true } }
          : { score: enemies.length ? 80 : 95, intent: { goal: m.ring[0] ?? b.at.slice(0, 2), ring: m.ring, arrive: 0.35, use: close, keepUse: b.defusing?.id === me.id, look: close ? bearing(here, b.at) : null, lookPitch: close ? -0.6 : 0, push, dashTo: b.at, noPreaim: true } };
      }
    }
    // 미리 돕기 (5-7 셋째 지시): 설치 전, 다른 지점에서 3초 안의 맞닥뜨림 알림이 오면 (상대가 그쪽으로 왔다), 내 지점을 둘째 이후로
    // 지키는 수비 (차례 1 이상) 는 그 지점의 엄폐 자리 가운데 내 쪽에서 가까운 곳으로 옮긴다 (사람이 '적 봤다' 를 듣고 돕는 것. 설치된 뒤에야
    // 먼 길을 돌아 되찾기가 늦었다)
    if (!planted && pc.team && m.order >= 1) {
      const other = m.map.plan.sites.find((x) => x.id !== m.site);
      const calls = pc.team.filter((c) => c.kind === "contact" && pc.tick - c.tick <= 180 && siteAt(m.map, c.at) === other.id);
      if (calls.length >= 1 && m.rotFor !== m.roundKey) {
        m.rotFor = m.roundKey;
        const cands = m.map.covers.filter((c) => c.site === other.id).sort((a, c) => dist(a.at, here) - dist(c.at, here));
        m.rotAt = cands[0]?.at ?? null;
      }
      // 한 번 돕기로 하면 그 라운드 내내 (2026-11-17: 알림이 3초 지나면 돕기를 그만두고 제 자리로 돌아가, 설치된 때 그 지점 10m 안에 수비가
      // 하나뿐이라 같이 되찾기가 떨어졌다. 사람은 '적 B' 를 듣고 가다가 멈추지 않는다)
      if (m.rotFor === m.roundKey && m.rotAt) o.rotate = { score: 55, intent: { goal: m.rotAt, arrive: 0.6, crouch: dist(here, m.rotAt) < 0.8 } };
    }
    // 빠져서 같이 되찾기 (2026-11-17, 감독: 같이 되찾기 50%): 설치 전, 내 지점을 지키겠다고 한 같은 팀이 모두 '쓰러짐' 을 알렸고 (혼자 남음)
    // 둘레 retreatMate 안에 보이는 같은 팀도 상대도 없을 때, 설치가 내 둘레에서 시작되면 물러난다 (아래). 설치되면 'eta' 로 둘째를 기다려
    // 함께 든다. 처음에는 혼자 남은 수비가 숨은 채 설치를 지켜보다 설치된 틱에 폭탄 10m 안에 있어, 다른 지점에서 오는 수비가 3초 안에 들 수
    // 없었다 (놓친 판 58 가운데 56. 그 수비는 상대를 보지 못한 채였다)
    if (!planted && pc.team && !enemies.length) {
      const mySite = siteOf(m.map, m.site);
      const mates = pc.seen.filter((x) => x.team === me.team && dist(x.at, here) < MIND.retreatMate);
      // 내 지점을 지키겠다고 한 같은 팀이 모두 '쓰러짐' 을 알렸다 (상대를 보지 못한 채 숨어 있다가 혼자 남은 수비도 안다)
      // 알림판은 마지막 64줄만 남아 싸움 중 '맞닥뜨림' 에 밀려나므로, 이 라운드에 읽은 '지킨다' 와 '쓰러짐' 을 따로 쥔다
      if (m.heardFor !== m.roundKey) (m.heardFor = m.roundKey), (m.siteMates = new Set()), (m.downs = new Set());
      for (const c of pc.team) {
        if (c.kind === "hold" && c.site === m.site && c.from !== me.id) m.siteMates.add(c.from);
        if (c.kind === "down") m.downs.add(c.from);
      }
    }
    // 내다보는 자리에서는 서서 (머리만 내놓고) 지킨다
    o.hold = { score: 50, intent: { goal: m.spot.at, arrive: 0.6, look: m.spot.choke ? bearing(m.spot.at, m.spot.choke.mid) : null, crouch: dist(here, m.spot.at) < 0.8 && !m.spot.peek } };
  }
  // 쫓기: 기억한 상대나 들은 총소리, 발소리 (가장 새 것). 폭탄 주인은 쫓지 않는다
  const lastSeen = recent.reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  const heard = [...pc.heard, ...pc.memory.heard].filter((h) => h.kind === "shot" || h.kind === "step").reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  if (b.carrier !== me.id) {
    const base = attack && !planted ? 45 : 65;
    // 설치 전 수비는 (알림판이 있으면, 5-4) 지킬 자리 MIND.holdChase 안의 상대만 쫓는다. 다른 지점의 총소리를 쫓아 자리를 비우면
    // 두 지점에 나뉜 수비가 한쪽으로 몰린다
    const keep = pc.team && !attack && !planted ? (at) => dist(at, m.spot.at) < MIND.holdChase : () => true;
    // 본 상대: 설치 전 수비는 (5-7 셋째 지시) 지킬 자리 MIND.holdChaseSeen 안이고 숨은 지 MIND.holdHideTicks 넘은 상대만 (엄폐에서 지킨다.
    // 처음에는 본 상대를 바로 쫓아 엄폐를 떠나 싸우는 틱의 6% 만 몸이 가렸다)
    const holdKeep = pc.team && !attack && !planted ? (x) => dist(x.at, m.spot.at) < MIND.holdChaseSeen && pc.tick - x.tick > MIND.holdHideTicks : () => true;
    // 쫓을 자리는 그 둘레 1.5m 안의 걷는 칸으로 (상자 위나 담 너머의 어림으로 가면 닿지 못하고 부딪치기를 되풀이한다,
    // 2026-11-12 5-4: 지점 안 두 자리에서 2초 제자리의 대부분). 걷는 칸이 없으면 쫓지 않는다
    const seenAt = lastSeen && keep(lastSeen.at) && holdKeep(lastSeen) ? walkSpot(m, lastSeen.at) : null;
    // 돌아 들어가기 (5-7 셋째 지시): 같은 팀이 알린 맞닥뜨림 (MIND.contactFresh 안) 이 있고 그 총소리를 들었으면, 그 상대 자리에서
    // flankMin ~ flankMax, 알린 사람 쪽과 flankDeg 넘게 다른 쪽의 걷는 칸으로 (같은 길로 줄지어 들어가지 않는다)
    const contact = (pc.team ?? []).filter((c) => c.kind === "contact" && c.from !== me.id && pc.tick - c.tick <= MIND.contactFresh).at(-1);
    const heardShot = [...pc.heard, ...pc.memory.heard].some((h) => h.kind === "shot");
    // 설치 뒤 공격은 돌아 들어가지 않고 자리를 지킨다 (5-7 셋째 지시, 해체 셈)
    const flank = !(attack && planted) && !enemies.length && contact && heardShot && keep(contact.at) ? flankSpot(m, here, contact) : null;
    m.flankWhy = attack && planted ? "설치뒤" : enemies.length ? "보임" : !contact ? "알림없음" : !heardShot ? "소리없음" : !keep(contact.at) ? "자리밖" : !flank ? "칸없음" : seenAt ? "쫓기" : "돌기"; // 기록용 (하네스의 돌아 들어가기 갈래)
    if (seenAt) o.chase = { score: base + 5, intent: { goal: seenAt, arrive: 1.0 } };
    else if (flank) o.chase = { score: base + 3, intent: { goal: flank, arrive: 1.0 } };
    else if (heard && !(pc.team && !attack && !planted)) {
      // 설치 전 수비는 들은 소리를 쫓아 자리를 비우지 않는다 (5-7 셋째 지시: 엄폐에서 지키고, 숨은 상대에게는 세열)
      const d = heard.dist === "near" ? 5 : heard.dist === "mid" ? 14 : 26;
      const at = [here[0] - dm.sin(heard.dir) * d, here[1] + dm.cos(heard.dir) * d];
      const g = keep(at) ? walkSpot(m, at) : null;
      if (g) o.chase = { score: base - 5, intent: { goal: g, arrive: 2.0 } };
    }
  }
  // 숨은 자리에 세열 (5-7 셋째 지시): 보이는 상대가 없고, 본 지 fragMemory 안의 숨은 상대 (기억) 나 가까이에서 들은 상대의 발소리가 fragMin ~
  // fragMax 에 있고 그 둘레 fragMate 안에 보이는 같은 팀이 없으면 그 자리로 한 번 (라운드마다 하나). 폭탄 주인과 설치, 해체 중은 던지지 않는다
  // 수비는 설치 전에만 (목을 넘어오는 상대를 막는 쓰임. 설치 뒤에도 던지니 지키는 공격이 자리에서 밀려 공격 승이 35% 로 떨어졌다)
  if (!enemies.length && b.carrier !== me.id && !b.planting && !b.defusing && !planted) {
    const fragKey = `${m.roundKey}:frag`;
    if (!m.nadeDone.has(fragKey)) {
      let at = null;
      if (lastSeen && pc.tick - lastSeen.tick <= MIND.fragMemory) at = lastSeen.at;
      else if (MIND.fragStep) {
        const mates = [...pc.seen, ...pc.memory.seen].filter((x) => x.team === me.team).map((x) => bearing(here, x.at));
        const step = pc.heard.find((h) => h.kind === "step" && h.dist !== "far" && !mates.some((a) => Math.abs(dm.atan2(dm.sin(a - h.dir), dm.cos(a - h.dir))) < MIND.mateDeg * (Math.PI / 180)));
        if (step) {
          const d = step.dist === "near" ? 8 : 14;
          at = [here[0] - dm.sin(step.dir) * d, here[1] + dm.cos(step.dir) * d, me.z];
        }
      }
      const d = at ? dist(here, at) : 0;
      const keepFrag = !attack && !planted && pc.team ? dist(at ?? here, m.spot.at) < MIND.holdChase : true;
      // 떨어진 폭탄 둘레 fragDropNear 안으로는 던지지 않는다 (2026-11-17 세열 장면 300라운드: 같은 팀이 휘말린 15 가운데 8 이 떨어진 폭탄을 주우러 가던
      // 같은 팀. 사람은 같은 팀이 줍으러 들 자리에 세열을 던지지 않는다)
      const nearDrop = MIND.fragDropNear && b.dropped && dist(at ?? here, b.dropped.at) < MIND.fragDropNear;
      if (at && d >= MIND.fragMin && d <= MIND.fragMax && keepFrag && !nearDrop && !pc.seen.some((x) => x.team === me.team && dist(x.at, at) < MIND.fragMate))
        o.frag = { score: 83, intent: { goal: null, throw: { type: "frag", at: [at[0], at[1], (at[2] ?? 0) + 0.3], key: fragKey }, noPreaim: true } };
    }
  }
  // 물러남: 체력이 낮은데 상대가 보이거나 막 보였다. 가장 가까운 엄폐 자리 가운데 상대에게서 멀어지는 것
  const threat = enemies[0] ?? lastSeen;
  // 설치 뒤에는 물러나지 않는다: 수비는 폭탄 시계가 가고, 공격은 등을 보이며 엄폐 자리로 가다 쓰러졌다 (2026-11-12 5-5 진단: 설치 뒤
  // 쓰러진 공격의 할 일 가운데 물러남이 123 / 234)
  if (me.hp < MIND.retreatHp && threat && !planted) {
    const cands = m.map.covers.filter((c) => dist(c.at, here) < 15 && dist(c.at, threat.at) > dist(here, threat.at));
    const c = cands.sort((a, d) => dist(a.at, here) - dist(d.at, here))[0];
    if (c) o.retreat = { score: 85, intent: { goal: c.at, arrive: 0.5, crouch: true } };
  }
  // 같은 각을 겹쳐 보지 않기 (2026-11-17, 감독: 돌아 들어가기 40.6%): 설치 전 공격 (폭탄 주인 말고) 이 곁 stackNear 안의 같은 팀이 막
  // 상대를 알렸는데 (stackFresh 틱 안의 '맞닥뜨림') 나는 상대가 보이지 않으면, 그 길로 따라 들어가 같은 쪽에서 그 상대를 들여다보지 않고
  // stackHold 틱까지 멈춘다 (사람 팀의 '같은 각 겹치지 마'). 놓친 표본은 대부분 들은 때 쏘는 같은 팀과 5m 안에 붙어 있다가
  // 1초 안에 같은 쪽에서 상대를 본 것이었다
  // 설치 뒤 되찾는 수비도 폭탄 retakeIn 밖이고 폭탄 시계가 넉넉하면 (같이 되찾기의 기다리는 곳과 같다)
  const roomy = planted && !attack && b.at && dist(here, b.at) > MIND.retakeIn && r.planted + MIND.bombTicks - pc.tick > ((dist(here, b.at) * MIND.routeStretch) / MIND.rifleSpeed + BOMB.defuseSeconds + MIND.pushSlack) * 60;
  // 폭탄 주인도 (설치하러 가다 앞선 같은 팀이 싸우면 뒤에서 기다린다. 처음에는 빼서 설치하러 가는 길에 같은 쪽에서 상대를 본 표본이 가장 많았다)
  const carrying = attack && !planted && b.carrier === me.id && !b.planting;
  // 다른 목으로 가는 공격 (역할 other) 은 멈추지 않고 제 목으로 간다 (2026-11-17 돌아 들어가기 장면: 곁의 주력이 싸우자 다른 목을 맡은 공격이
  // 멈춰 그 상대를 함께 겨눠 1초 안에 같은 쪽에서 보았다, 38번 가운데 36번. 돌아 들어가야 할 사람이 멈춘 것이다)
  if (((attack && !planted && (MIND.otherStack || m.role !== "other" || b.carrier === me.id)) || roomy) && pc.team && !enemies.length) {
    const near = pc.team.filter((c) => c.kind === "contact" && c.from !== me.id && pc.tick - c.tick <= MIND.stackFresh && c.by && dist(c.by, here) < MIND.stackNear).at(-1);
    if (near) {
      // 그 같은 팀의 싸움이 이어지는 동안 (새 '맞닥뜨림' 이 오는 동안) 멈춤을 잇는다, 처음 멈춘 때부터 stackMax 틱까지 (정한 2초 뒤 같은
      // 각으로 다시 들여다보아 같은 쪽에서 그 상대를 보았다)
      if (!m.stackFrom || pc.tick - (m.stackLast ?? -1e9) > MIND.stackHold) m.stackFrom = pc.tick;
      m.stackLast = pc.tick;
      // 폭탄 주인은 stackCarry 틱까지 (길이 열릴 때까지 뒤에 둔다: 4초 뒤 같은 길로 들어가 설치하러 가는 길의 표본 213 가운데 204 가 같은 쪽이었다)
      if (`${near.from}:${near.tick}` !== m.stackFor) (m.stackFor = `${near.from}:${near.tick}`), (m.stackUntil = Math.min(m.stackFrom + (carrying ? MIND.stackCarry : planted ? MIND.stackRetake : MIND.stackMax), pc.tick + (planted ? MIND.stackRetake : MIND.stackHold)));
      // (돌아 들어갈 칸으로 가게 하니 그 길에서 같은 쪽으로 상대를 보아 36% 가 28% 로 떨어져 멈추기만 한다)
      // 멈춘 동안은 알린 상대 자리를 겨눈다 (사람 팀의 '적 봤다' 에 함께 겨누기: 같은 팀이 쏘기 전에 함께 보면 따라 들어가 같은 쪽에서 늦게 보는
      // 일이 없다). 뒤를 보게 하니 같은 팀이 쏘는 때에 그 상대를 보지 못하다가 돌아서서 같은 쪽에서 보았고 (폭탄 주인의 표본 199 가운데 193),
      // 지점 가운데를 보게 하니 다시 걸을 때 미리 겨누기가 떨어졌다
      // 멈출 때 곁 stackGap 안에 같은 팀이 보이면 그 사람에게서 stackGap 벗어난 칸으로 (한데 붙어 멈추니 셋이 3초 안에 5m 안에서 쓰러진 일이
      // 라운드마다 0.05 에서 0.11 ~ 0.125 로 늘었다)
      const mate = pc.seen.filter((x) => x.team === me.team && dist(x.at, here) < MIND.stackGap).sort((x, y) => dist(x.at, here) - dist(y.at, here))[0];
      if (mate && m.stackSpotFor !== m.stackFor) {
        m.stackSpotFor = m.stackFor;
        const d0 = dist(mate.at, here) || 0.1;
        m.stackSpot = walkSpot(m, [here[0] + ((here[0] - mate.at[0]) / d0) * MIND.stackGap, here[1] + ((here[1] - mate.at[1]) / d0) * MIND.stackGap]);
      }
      let spot = mate && m.stackSpotFor === m.stackFor ? m.stackSpot : null;
      // 엇갈려 보기 (2026-11-17 큰 판 진단: 멈추기만 하면 멈춤이 풀리거나 상대가 밀고 올 때 같은 자리에서 같은 쪽으로 그 상대를 보았다. 쏜 같은 팀과
      // 15m 넘게 떨어진 표본은 다 맞고 4m 안은 다 놓쳤다): 내 둘레 stackCross 안에서, 알린 상대 자리에서 본 각이 알린 같은 팀과 crossAngle 넘게
      // 벌어지고, 그 칸까지 가는 길 (끝 1m 빼고) 이 그 상대 자리에서 보이지 않는 칸으로 가서 그 상대 자리를 겨눈다. 없으면 그대로 멈춘다
      let crossLook = null;
      if (MIND.stackCross && near.by) {
        if (m.crossFor !== m.stackFor) {
          m.crossFor = m.stackFor;
          m.crossSpot = null;
          const eye = [near.at[0], near.at[1], MIND.standEye];
          const ang = (q) => { const d = bearing(near.at, q) - bearing(near.at, near.by); return Math.abs(dm.atan2(dm.sin(d), dm.cos(d))); };
          const hidden = (rt, q) => {
            if (!rt) return false;
            for (let i = 1; i < rt.length; i++) {
              const n = Math.max(1, Math.ceil(dist(rt[i - 1], rt[i])));
              for (let j = 0; j <= n; j++) {
                const p = [rt[i - 1][0] + ((rt[i][0] - rt[i - 1][0]) * j) / n, rt[i - 1][1] + ((rt[i][1] - rt[i - 1][1]) * j) / n];
                if (dist(p, q) > 1 && !lineBlocked(m.map, eye, [p[0], p[1], 1.6])) return false;
              }
            }
            return true;
          };
          const cands = spotsNear(m.map, here, MIND.stackCross)
            .filter((q) => ang(q) >= MIND.crossAngle * (Math.PI / 180) && !lineBlocked(m.map, [q[0], q[1], MIND.standEye], [near.at[0], near.at[1], 1.1]))
            .sort((x, y) => dist(x, here) - dist(y, here))
            .slice(0, 6);
          m.crossSpot = cands.find((q) => hidden(findRoute(m.map, here, q), q)) ?? null;
        }
        if (m.crossSpot) (spot = m.crossSpot), (crossLook = bearing(m.crossSpot, near.at));
      }
      // 되찾는 수비는 멈춘 동안 그 상대 쪽을 들여다보지 않는다 (설치 뒤 장면: 함께 되찾는 곁의 같은 팀이 싸우자 그 각을 들여다보아 1 ~ 4m 곁에서 같은
      // 쪽으로 그 지키는 공격을 보았다, 43번 모두. 같은 팀이 쓰러지면 '다른 길로 되찾기' 로 돈다)
      if (pc.tick < m.stackUntil) o.stack = { score: planted ? 96 : carrying ? 92 : 58, intent: crossLook !== null ? { goal: spot, arrive: 0.6, look: crossLook, noAlert: true } : { goal: spot, arrive: 0.6, look: planted || MIND.stackLookAway ? bearing(near.at, here) : bearing(here, near.at), noAlert: MIND.stackLookAway } };
    }
  }
  return o;
}

// 수류탄 피하기 (5-5): 보인 세열(감각의 nades, 사람 화면이 그리는 것)이 터지면 닿을 거리면, 그 자리에서 반지름 밖이거나 담에 가린
// 가까운 걷는 칸으로 뛴다 (싸우던 중이면 겨누고 쏘며 걷는다). 설치와 해체를 하던 중이면 잇는다
function dodgeOf(m, pc) {
  const me = pc.me;
  const here = [me.x, me.y];
  // 날아오는 수류탄은 본 두 자리로 빠르기를 어림해 nadeAhead 초 뒤 자리까지 본다 (사람은 궤적을 보고 떨어질 곳을 어림한다)
  for (const n of pc.nades ?? []) {
    if (n.type !== "frag") continue;
    // 방금 제가 던진 세열 (던진 지 30틱 안에 처음 본 것이 2m 안) 은 피하지 않는다 (사람은 제 수류탄에서 도망치지 않는다)
    m.ownNades ??= new Set();
    if (!m.nadeMem.has(n.key) && pc.tick - (m.thrownAt ?? -1e9) < 30 && dist(here, n.at) < 2) m.ownNades.add(n.key);
    if (m.ownNades.has(n.key)) continue;
    const old = m.nadeMem.get(n.key);
    const dt = old ? pc.tick - old.tick : 0;
    const v = old && dt > 0 && !n.resting ? [((n.at[0] - old.at[0]) / dt) * 60, ((n.at[1] - old.at[1]) / dt) * 60] : old?.v ?? [0, 0];
    m.nadeMem.set(n.key, { at: n.at, tick: pc.tick, v: n.resting ? [0, 0] : v });
  }
  let threat = null;
  for (const [k, v] of m.nadeMem) {
    if (pc.tick - v.tick > MIND.nadeForget) {
      m.nadeMem.delete(k);
      continue;
    }
    // 바닥 가까이(0.5m 아래) 내려왔으면 그 자리, 아직 높이 날면 어림한 자리
    const ahead = v.at[2] < 0.5 ? v.at : [v.at[0] + v.v[0] * MIND.nadeAhead, v.at[1] + v.v[1] * MIND.nadeAhead, v.at[2]];
    const d = Math.min(dist(here, v.at), dist(here, ahead));
    if (d < MIND.nadeRadius && (!threat || d < threat.d)) threat = { key: k, at: ahead, d };
  }
  const b = pc.round?.bomb;
  if (!threat || b?.planting?.id === me.id || b?.defusing?.id === me.id) return (m.dodge = null);
  // 피할 자리: 수류탄이 1.5m 넘게 움직였거나 (아직 날아간다) 처음이면 다시 고른다
  if (!m.dodge || m.dodge.key !== threat.key || dist(m.dodge.at, threat.at) > 2.5) {
    const from = [threat.at[0], threat.at[1], Math.max(threat.at[2], 0.3)];
    // 수류탄에서 멀어지는 쪽 자리만 (수류탄 쪽으로 지나가지 않게)
    const away = [here[0] - threat.at[0], here[1] - threat.at[1]];
    const cands = spotsNear(m.map, here, MIND.nadeLook).filter((c) => (c[0] - here[0]) * away[0] + (c[1] - here[1]) * away[1] >= 0);
    const safe = cands.find((c) => dist(c, threat.at) >= MIND.nadeSafe || lineBlocked(m.map, from, [c[0], c[1], 1.0]));
    const goal = safe ?? cands.reduce((a, c) => (!a || dist(c, threat.at) > dist(a, threat.at) ? c : a), null);
    m.dodge = goal ? { key: threat.key, at: threat.at.slice(), goal } : null;
  }
  return m.dodge ? { task: "dodge", goal: m.dodge.goal, arrive: 0.3, push: true } : null;
}

// 자유 방 (라운드 없음, 5-7): 피하기, 물러남 (체력이 낮은데 상대가 보이거나 막 보였다), 쫓기 (본 자리, 들은 총소리와 발소리), 없으면 찾아다니기.
// 쓰러지면 3초 뒤 다시 태어난다 (3단계 그대로). 같은 씨앗, 같은 알아챈 것이면 같은 판단
function hunt(m, pc) {
  const me = pc.me;
  const here = [me.x, me.y];
  const d = dodgeOf(m, pc);
  if (d) return (m.task = "dodge"), d;
  const enemies = pc.seen.filter((x) => x.team !== me.team);
  const lastSeen = pc.memory.seen.filter((x) => x.team !== me.team).reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  const threat = enemies[0] ?? lastSeen;
  if (me.hp < MIND.retreatHp && threat) {
    const c = m.map.covers.filter((x) => dist(x.at, here) < 15 && dist(x.at, threat.at) > dist(here, threat.at)).sort((a, b) => dist(a.at, here) - dist(b.at, here))[0];
    if (c) return (m.task = "retreat"), { task: "retreat", goal: c.at, arrive: 0.5, crouch: true };
  }
  const seenAt = lastSeen ? walkSpot(m, lastSeen.at) : null;
  if (seenAt) return (m.task = "chase"), (m.roam = null), { task: "chase", goal: seenAt, arrive: 1.0 };
  // 들은 것: 총소리, 그리고 보이는 (또는 기억하는) 같은 팀 쪽 25도 밖의 발소리 (같은 팀의 발소리를 쫓아 한데 몰리지 않게. 몸의 돌아보기와 같은 셈)
  const mates = [...pc.seen, ...pc.memory.seen].filter((x) => x.team === me.team).map((x) => bearing(here, x.at));
  const heard = [...pc.heard, ...pc.memory.heard]
    .filter((h) => h.kind === "shot" || (h.kind === "step" && !mates.some((a) => Math.abs(dm.atan2(dm.sin(a - h.dir), dm.cos(a - h.dir))) < MIND.mateDeg * (Math.PI / 180))))
    .reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  if (heard) {
    const dd = heard.dist === "near" ? 5 : heard.dist === "mid" ? 14 : 26;
    const g = walkSpot(m, [here[0] - dm.sin(heard.dir) * dd, here[1] + dm.cos(heard.dir) * dd]);
    if (g) return (m.task = "chase"), (m.roam = null), { task: "chase", goal: g, arrive: 2.0 };
  }
  if (!m.roam || dist(here, m.roam.at) < 2 || pc.tick - m.roam.since > MIND.roamTicks) {
    let at = null;
    for (let k = 0; k < 12 && !at; k++) {
      const p = randomSpot(m.map, m.rng);
      if (!p) continue;
      const far = dist(p, here);
      if (far >= MIND.roamMin && far <= MIND.roamMax && findRoute(m.map, here, p)) at = p;
    }
    m.roam = { at: at ?? randomSpot(m.map, m.rng) ?? here, since: pc.tick };
  }
  return (m.task = "roam"), { task: "roam", goal: m.roam.at, arrive: 1.5 };
}

// 한 틱: intent { task, goal, arrive, look, lookPitch, use, keepUse, crouch }
export function decide(m, pc) {
  if (pc.me && !pc.me.dead && pc.round?.phase === "fight") {
    const d = dodgeOf(m, pc);
    if (d) return (m.task = "dodge"), d;
    if (m.task === "dodge") m.task = null;
  }
  if (m.stay) return { task: "stay", goal: null, look: m.stay.lookYaw, crouch: !!m.stay.crouch };
  const r = pc.round;
  if (pc.me && pc.me.dead) m.roam = null;
  // 자유 방 (라운드 없음): 찾아다니며 싸운다 (5-7. 처음에는 'none' 이라 보이는 상대만 쏘고 서 있었다)
  if (pc.me && !pc.me.dead && !r) return hunt(m, pc);
  // 쓰러지면 알림판에 한 번 '쓰러짐' (사람 화면의 쓰러짐 알림과 같은 팀의 '나 B 에서 죽었어', 2026-11-17)
  if (pc.me?.dead && r && pc.team && m.downFor !== `${r.round}:${r.attack}`) (m.downFor = `${r.round}:${r.attack}`), m.say.push({ kind: "down", at: [pc.me.x, pc.me.y] });
  if (!pc.me || pc.me.dead || !r) return { task: "none", goal: null };
  const key = `${r.round}:${r.attack}:${r.since}`;
  // 라운드 채비는 준비가 열린 뒤 m.roundSlot 틱에 (2026-11-16, 서울: 준비 첫 틱에 봇 열이 한꺼번에 채비해 방마다 봇 판단 9ms, 두 방이
  // 같은 틱이라 서버 틱 33ms 를 넘었다). 서버의 봇 틱이 자리 차례로 둘씩 나눠 준다 (server/src/bots.js). 차례를 바꾸면 알림판에 말하는
  // 차례가 바뀌어 역할과 자리가 다른 봇에게 가고, 그것만으로 보통 대 보통 공격 승이 61.5% 에서 35.8% 로 옮았다 (400라운드). 준비 동안은 몸이 묶여 있다
  if (r.phase === "prep" && m.roundKey !== key && pc.tick - r.since >= (m.roundSlot ?? 0)) (m.roundKey = key), newRound(m, pc, r);
  if (!m.site && r.phase !== "prep") newRound(m, pc, r);
  if (r.phase !== "fight" || r.result) return { task: "wait", goal: null };
  // 폭탄 곁 알림 (2026-11-18): 설치 뒤 공격이 폭탄 sprayMateNear 안이면 1초마다 '폭탄 곁' (연기 속 폭탄에 대고 뿌리는 같은 팀이 쏘지 않게)
  if (r.planted != null && r.attack === pc.me.team && r.bomb?.at && pc.team && dist([pc.me.x, pc.me.y], r.bomb.at) < MIND.sprayMateNear && (m.atBombAt ?? -1e9) + 60 <= pc.tick) (m.atBombAt = pc.tick), m.say.push({ kind: "atBomb" });
  // 맞닥뜨림 알림 (5-7 셋째 지시): 상대가 보이면 MIND.contactEvery 틱마다 알림판에 그 자리와 내 자리 (사람이 '적 봤다, 큰길' 하는 만큼)
  const foe = pc.seen.find((x) => x.team !== pc.me.team);
  if (foe && pc.team && (m.contactAt ?? -1e9) + MIND.contactEvery <= pc.tick) (m.contactAt = pc.tick), m.say.push({ kind: "contact", at: foe.at.slice(0, 2), by: [pc.me.x, pc.me.y] });
  const o = options(m, pc);
  let best = null;
  for (const [name, v] of Object.entries(o)) if (!best || v.score > best[1].score) best = [name, v];
  if (!best) return { task: "none", goal: null };
  const cur = m.task && o[m.task];
  // 설치와 해체는 하던 중이면 그대로 (E 를 떼면 처음부터)
  const busy = cur && cur.intent.keepUse;
  if (!cur || (!busy && best[1].score > cur.score + MIND.hold)) m.task = best[0];
  // 다른 목으로 돌기 (2026-11-17 돌아 들어가기 장면): 다른 목을 맡은 공격 (역할 other) 은 제 모이는 자리 stackNear 안에서 같은 팀이 막 상대를 알렸으면
  // 그 라운드에 한 번 그 지점의 남은 목 가운데 알린 자리에서 가장 먼 목으로 바꾼다. 폭탄 주인이 다른 목으로 가는 길에 다른 목을 맡은 공격의 목
  // 앞을 지나다 싸웠고, 다른 목을 맡은 공격이 제 모이는 자리 (그 싸움 자리) 로 걸어 들어가 1m 곁에서 같은 쪽으로 그 상대를 보았다
  if (m.role === "other" && !m.reroute && m.stage && !m.staged && pc.round?.attack === pc.me.team && pc.round?.planted == null && pc.team) {
    const c = pc.team.filter((q) => q.kind === "contact" && q.from !== pc.me.id && pc.tick - q.tick <= MIND.stackFresh && q.by && dist(q.by, m.stage) < MIND.stackNear).at(-1);
    if (c) {
      m.reroute = true;
      const alt = m.map.chokes.filter((k) => k.site === m.site && k.id !== m.choke?.id).sort((x, y) => dist(y.mid, c.by) - dist(x.mid, c.by))[0];
      if (alt) {
        m.choke = alt;
        m.stage = stageSpot(m, outside(m, alt, MIND.stageOut), m.order, m.site) ?? outside(m, alt, MIND.stageOut);
        m.stageAt = null;
      }
    }
  }
  // 쓰러진 목으로 다시 들지 않기 (2026-11-17 큰 판 진단: 멈춘 공격이 멈춤이 끝난 뒤 같은 길로 다시 걸어, 쓰러진 같은 팀 곁 4m 에서 3초 넘게 지나
  // 같은 쪽으로 그 상대를 보았다, 설치 전 공격 놓침 812 가운데 263 + 158): 설치 전 공격 (폭탄 주인이 아닌) 은 곁 stackNear 안의 같은 팀이
  // flankHoldFresh 틱 안에 '쓰러짐' 을 알리면, 내 지점의 다른 목 가운데 내 자리에서 그 목 바깥까지 길이 쓰러진 자리에서 otherClear 넘게 떨어진
  // 것으로 (라운드에 한 번) 모이는 자리를 옮긴다
  if (MIND.downReroute && m.choke && m.downRerouteFor !== m.roundKey && pc.round?.attack === pc.me.team && pc.round?.planted == null && pc.round?.bomb?.carrier !== pc.me.id && pc.team) {
    const here2 = [pc.me.x, pc.me.y];
    const down = pc.team.filter((c) => c.kind === "down" && c.from !== pc.me.id && c.at && pc.tick - c.tick <= MIND.flankHoldFresh && dist(c.at, here2) < MIND.stackNear).at(-1);
    if (down) {
      m.downRerouteFor = m.roundKey;
      const far = dist(here2, down.at) + 2;
      const away = (rt) => {
        if (!rt) return false;
        for (let i = 1; i < rt.length; i++) {
          const n = Math.max(1, Math.ceil(dist(rt[i - 1], rt[i])));
          for (let j = 0; j <= n; j++) {
            const q = [rt[i - 1][0] + ((rt[i][0] - rt[i - 1][0]) * j) / n, rt[i - 1][1] + ((rt[i][1] - rt[i - 1][1]) * j) / n];
            if (dist(q, here2) > far && dist(q, down.at) < MIND.otherClear) return false;
          }
        }
        return true;
      };
      const alt = m.map.chokes
        .filter((k) => k.site === m.site && k.id !== m.choke.id)
        .map((k) => ({ k, at: outside(m, k, MIND.stageOut) }))
        .filter((x) => away(findRoute(m.map, here2, x.at)))
        .sort((x, y) => dist(x.at, here2) - dist(y.at, here2))[0];
      if (alt) {
        m.choke = alt.k;
        m.stage = stageSpot(m, alt.at, m.order, m.site) ?? alt.at;
        m.stageAt = null;
        m.staged = false;
      }
    }
  }
  // 줄지어 걷지 않기 (2026-11-17, 감독의 돌아 들어가기 장면 다음 큰 판 진단): 설치 전 지점으로 가는 공격 (폭탄 주인이 아닌) 은 같은 쪽으로 앞선
  // 같은 팀 (내 목표에 나보다 가까운) 이 trailGap 안에 보이면 그만큼 벌어질 때까지 선다 (한 번에 trailMax 틱까지, 상대가 보이지 않을 때).
  // 역할 다섯 가운데 '다른 목' 셋이 같은 목으로 1 ~ 3m 로 줄지어 걸어, 앞선 사람이 쏜 틱에 곁 4m 안에 있다가 1초 안에 같은 쪽에서 그 상대를
  // 보았다 (설치 전 공격의 놓친 표본 471 가운데 468)
  const goal0 = o[m.task]?.intent?.goal;
  if (((m.task === "goSite" && pc.round?.attack === pc.me.team && pc.round?.planted == null && pc.round?.bomb?.carrier !== pc.me.id)) && goal0 && !pc.seen.some((x) => x.team !== pc.me.team)) {
    const here1 = [pc.me.x, pc.me.y];
    const dg = dist(here1, goal0);
    const lead = pc.seen.find((x) => x.team === pc.me.team && dist(x.at, here1) < MIND.trailGap && dist(x.at, goal0) < dg - 1);
    if (lead && m.trailFor !== lead.id) (m.trailFor = lead.id), (m.trailUntil = pc.tick + MIND.trailMax);
    if (lead && pc.tick < (m.trailUntil ?? -1)) o[m.task].intent = MIND.trailSlow ? { ...o[m.task].intent, slow: true, trail: true } : { ...o[m.task].intent, goal: null, trail: true }; // trail: 기록용 (하네스의 간격 셈)
  }
  // 섬광 알리기 (2026-11-17 감독: 사람은 같은 팀이 그쪽을 보고 있으면 섬광을 터뜨리지 않고, '섬광' 을 외쳐 고개를 돌리게 한다): 섬광을 던지기로 한
  // 틱에 알림판에 'flashCall' (터질 자리). 같은 팀은 flashTurnFresh 틱 안의 알림이 flashTurnNear 안이고 그 자리가 눈에서 트여 보이면, 보이는 상대가
  // 없을 때 그 자리를 등지고 돌아보지 않는다
  const th = o[m.task]?.intent?.throw;
  if (MIND.flashCall && th && th.type === "flash" && m.flashCallFor !== th.key) (m.flashCallFor = th.key), (m.flashCallAt = th.at), m.say.push({ kind: "flashCall", at: [th.at[0], th.at[1], th.at[2] ?? 0] });
  // 손을 떠나면 '섬광 던짐' (같은 팀은 그 뒤 flashPop 틱에 돌아선다. 늘 5초를 등지니 다시 걸을 때 등진 채라 미리 겨누기가 57% 에서 50% 로 떨어졌다)
  if (MIND.flashCall && m.flashCallFor && m.nadeDone.has(m.flashCallFor) && m.flashThrownFor !== m.flashCallFor) (m.flashThrownFor = m.flashCallFor), m.say.push({ kind: "flashThrown", at: m.flashCallAt });
  // 설치 전만 (되찾는 수비가 같은 팀 섬광 알림에 서서 등지니 드는 때가 어긋나 같이 되찾기가 60.9% 에서 19.2% 로 떨어졌다)
  if (MIND.flashCall && pc.team && pc.round?.planted == null && !pc.seen.some((x) => x.team !== pc.me.team)) {
    const here3 = [pc.me.x, pc.me.y];
    // (그 자리가 지금 보이지 않아도: 알림 뒤 모퉁이를 돌아 터지는 때에 마주 보았다)
    const fc = pc.team.filter((c) => c.kind === "flashCall" && c.from !== pc.me.id && pc.tick - c.tick <= MIND.flashTurnFresh + MIND.flashReface && dist(c.at, here3) < MIND.flashTurnNear).at(-1);
    const thrown = fc && pc.team.filter((c) => c.kind === "flashThrown" && c.from === fc.from && c.tick >= fc.tick).at(-1);
    // 던지지 못한 알림 (던진 사람이 쓰러지거나 그만두었다) 은 flashTurnFresh 가 지나면 터진 것과 같이 돌아선다 (등진 채 다시 걸어 미리 겨누기를 놓쳤다)
    const popAge = thrown ? pc.tick - thrown.tick - MIND.flashPop : pc.tick - fc?.tick - MIND.flashTurnFresh;
    // 걷는 동안 몸은 가는 쪽을 보므로 (body.js 의 시선) 서서 등진다 (걸으며 등지게 하니 눈먼 같은 팀이 라운드마다 1.35 에서 1.68 로 늘었다).
    // 터진 뒤 flashReface 틱은 서서 터진 자리 (들어갈 지점) 쪽으로 돌아서고 미리 겨눈다
    if (fc && !o[m.task]?.intent?.throw && MIND.flashTeamStand) {
      // 목을 겨누고 기다림 (2026-11-20 저자 지시: 등지지 않는다. 사람은 들어가기 전에 목을 겨누고 붙어 선다. 터질 자리가 보이면 터지기 바로 전에만 고개를
      // 돌린다, 아래 flashGlance): 서는 것은 같은 팀을 앞뒤로 벌려 엇갈려 보기 (50.9%, 서지 않으면 43%) 와 섬광 피하기 (눈먼 일 0.003) 를 만든다
      // 겨눌 곳: 터질 자리, 막혔으면 열린 모퉁이 (알림마다 한 번 센다. 기다리는 동안 몸은 서 있다)
      const aimKey = `${fc.from}:${fc.tick}`;
      if (m.holdAimKey !== aimKey) (m.holdAimKey = aimKey), (m.holdAimAt = MIND.holdAimCorner ? openCorner(m, here3, fc.at) : fc.at);
      // 열린 모퉁이가 터질 자리 쪽에서 holdAimCorner 도 넘게 벗어나면 쓰지 않는다 (크게 돌아서지 않게. 이 제한을 따로 재지는 않았다). 봇 대 봇 씨앗 셋에서
      // 서서 크게 도는 일 0.10 ~ 0.13 → 0.30 (금 0.76): 모퉁이가 트여 날아오는 섬광이 보이니 '고개만 돌리기' (MIND.flashGlance) 가 켜진다
      if (MIND.holdAimCorner && Math.abs(dm.atan2(dm.sin(bearing(here3, m.holdAimAt) - bearing(here3, fc.at)), dm.cos(bearing(here3, m.holdAimAt) - bearing(here3, fc.at)))) > MIND.holdAimCorner * (Math.PI / 180)) m.holdAimAt = fc.at;
      const aimAt = dist(m.holdAimAt, here3) > 0.5 ? m.holdAimAt : fc.at;
      if (popAge < 0 && MIND.flashHoldAim) o[m.task].intent = { ...o[m.task].intent, goal: null, look: bearing(here3, aimAt), noAlert: true, holdAim: true };
      else if (popAge < 0) o[m.task].intent = { ...o[m.task].intent, goal: null, look: bearing(fc.at, here3), noAlert: true, noPreaim: true };
      else if (popAge < MIND.flashReface) o[m.task].intent = { ...o[m.task].intent, goal: null, look: bearing(here3, MIND.flashHoldAim ? aimAt : fc.at), noAlert: true, holdAim: MIND.flashHoldAim };
    }
  }
  // 고개만 돌리기 (2026-11-20 저자 지시): 같은 팀이 던진 섬광 ('섬광 던짐') 이 터지기 flashGlance 틱 전부터 터진 뒤 3틱까지, 터질 자리가 눈에서 트여
  // 보이면 걸음은 그대로 두고 고개만 반대쪽으로 (서서 등지기 대신)
  if (MIND.flashGlance && pc.team && !pc.seen.some((x) => x.team !== pc.me.team)) {
    const here4 = [pc.me.x, pc.me.y];
    const tw = pc.team.filter((c) => c.kind === "flashThrown" && c.from !== pc.me.id && pc.tick - c.tick <= MIND.flashFuse + 3 && dist(c.at, here4) < MIND.flashTurnNear).at(-1);
    // 날아가는 섬광이 보이면 그 실제 자리를 (겨눈 자리에서 튀어 다른 데서 터지는 것이 있다), 아니면 겨눈 자리를
    const seenFlash = tw && (pc.nades ?? []).filter((q) => q.type === "flash").sort((p, q) => dist(p.at, tw.at) - dist(q.at, tw.at))[0];
    const popAt = seenFlash ? seenFlash.at : tw?.at;
    if (tw && pc.tick - tw.tick >= MIND.flashFuse - MIND.flashGlance && (seenFlash || !lineBlocked(m.map, [pc.me.x, pc.me.y, (pc.me.z ?? 0) + 1.7], [popAt[0], popAt[1], (popAt[2] ?? 0) + 0.5])))
      return { task: m.task, ...o[m.task].intent, lookAway: bearing(popAt, here4), noAlert: true };
  }
  return { task: m.task, ...o[m.task].intent };
}
