// 사람 화면이 소리를 내는 크기의 셈. 화면(client/src/audio.js, view/bomb.js)과 봇의 귀(shared/bot/senses.js)가 함께 쓴다 (기획서 5-2).
// 크기 = 소리마다의 세기 × 거리 감쇠. 거리 감쇠는 화면의 PannerNode 'inverse' 셈 그대로다 (3m 에서 1, rolloff 1.2: 5m 0.56, 15m 0.17, 25m 0.10).
// 변주마다 흔드는 세기(발소리 ±25%, 총 ±6%), 먼 녹음 섞기(같은 크기를 나눈다), 고음 줄임, 머리 그늘, 울림은 크기의 가운데를 바꾸지 않아 뺀다.

import * as dm from "./sim/dmath.js";

// 거리에 따른 고음 줄임과 크기 (화면의 entry: 3m 넘는 거리마다 16kHz × e^(-(거리-3)/5m), 1kHz 아래로는 거르지 않는다)
export const AIR = { top: 16000, meters: 5, ref: 3, rolloff: 1.2, floor: 1000 };
export const HAND_GAIN = 0.09; // 손 소리는 총소리보다 12dB 쯤 작게
export const STEP_GAIN = { metal: 0.11, other: 0.14 }; // 발소리 (쇠바닥은 조금 작게)
export const SHOT_GAIN = { rifle: 0.42, pistol: 0.7, sniper: 0.85 };
export const BURST_GAIN = { frag: 0.95, flash: 0.75, smoke: 1.1 };
export const BOMB_GAIN = { beep: 0.32, key: 0.16, defuse: HAND_GAIN * 1.6, explode: 1.0 };
// 폭탄 폭발이 거리에 따라 줄어드는 셈 (2026-11-17, 기획서 5-7 넷째 지시, docs/소리.md 3.5): 다른 소리의 rolloff 1.2 (AIR) 대신 이 값으로
// 천천히 준다 (3m 1, 10m 0.63, 30m 0.31, 68m 0.16). 라운드를 가르는 소리라 맵 어디서나 가까운 총소리보다 크게 들린다. 고음은 다른 소리와
// 같은 셈으로 거리만큼 걸러 먼 느낌은 남는다
export const BOMB_HEAR = { rolloff: 0.25 };

// 폭탄 소리의 박자 (기획서 4-2): 똑딱임은 1초마다, 터지기 fastFrom 초 전부터 간격이 fastStart 에서 fastEnd 로 고르게 준다.
// 설치 중의 숫자판 버튼은 keyEvery 초, 해체 중의 딸깍은 defuseEvery 초마다. 불빛은 ledSeconds
export const BOMB_SOUND = { slow: 1.0, fastFrom: 10, fastStart: 0.3, fastEnd: 0.15, keyEvery: 0.4, defuseEvery: 0.25, ledSeconds: 0.12 };

// 다음 똑딱임까지 간격 (초). left: 터지기까지 남은 초
export function beepInterval(left) {
  const S = BOMB_SOUND;
  if (left > S.fastFrom) return S.slow;
  return S.fastEnd + (S.fastStart - S.fastEnd) * (Math.max(0, left) / S.fastFrom);
}

// 다른 사람에게서 난 소리를 멀티의 화면이 내는가. 서버는 다른 사람의 발소리(snap 의 steps), 총소리(shots), 수류탄 터짐(bursts),
// 폭탄 판(round)을 보낸다. 2026-11-12 5-2 까지는 총소리와 수류탄을 보내지 않아 false 였다 (5-3 에서 규약 판 13 으로 보냈다)
export const ON_SCREEN = { step: true, shot: true, burst: true, bombBeep: true, bombKey: true, bombDefuse: true, bombExplode: true };

// 거리 d (m) 의 감쇠 (Web Audio 의 inverse: ref / (ref + rolloff × (max(d, ref) - ref)))
export function airGain(d) {
  const dd = Math.max(d, AIR.ref);
  return AIR.ref / (AIR.ref + AIR.rolloff * (dd - AIR.ref));
}

// 소리 종류의 세기. info: { material } (발소리), { weapon } (총, 수류탄)
export function baseGain(kind, info = {}) {
  if (kind === "step") return info.material === "metal" ? STEP_GAIN.metal : STEP_GAIN.other;
  if (kind === "shot") return SHOT_GAIN[info.weapon] ?? 0.42;
  if (kind === "burst") return BURST_GAIN[info.weapon] ?? 0.5;
  if (kind === "bombBeep") return BOMB_GAIN.beep;
  if (kind === "bombKey") return BOMB_GAIN.key;
  if (kind === "bombDefuse") return BOMB_GAIN.defuse;
  if (kind === "bombExplode") return BURST_GAIN.frag; // 화면은 폭탄 자리의 세열 폭발로 낸다
  return 0;
}

// 다른 사람에게서 난 소리가 거리 d 에서 화면에 나는 크기 (내지 않는 소리는 0)
export function loudness(kind, d, info = {}) {
  if (!ON_SCREEN[kind]) return 0;
  return baseGain(kind, info) * airGain(d);
}

// 폭탄 판(m, shared/sim/round.js)에서 방 시각 (rt - 1, rt] 에 화면이 내는 폭탄 소리: [{ kind, at, by }].
// 화면(view/bomb.js)과 같은 박자: 똑딱임은 설치된 틱부터, 키와 딸깍은 그 일을 시작한 틱부터. 싸움이고 갈리지 않았을 때만.
// positionOf(id): 그 사람의 [x, y, z]
export function bombNoises(m, rt, positionOf, explodeTicks) {
  const out = [];
  if (m.phase !== "fight" || m.result) return out;
  const b = m.bomb;
  const inTick = (t) => t > rt - 1 && t <= rt;
  if (m.plantTick !== null && m.plantTick !== undefined && b.at) {
    const end = m.plantTick + explodeTicks;
    for (let t = m.plantTick; t < end && t <= rt; t += beepInterval((end - t) / 60) * 60) if (inTick(t)) out.push({ kind: "bombBeep", at: b.at.slice(), by: null });
  }
  const every = (who, sec, kind) => {
    if (!who) return;
    const step = sec * 60;
    const k = Math.floor((rt - who.since) / step);
    const t = who.since + k * step;
    if (k >= 0 && inTick(t)) {
      const at = positionOf(who.id);
      if (at) out.push({ kind, at, by: who.id });
    }
  };
  every(b.planting, BOMB_SOUND.keyEvery, "bombKey");
  every(b.defusing, BOMB_SOUND.defuseEvery, "bombDefuse");
  return out;
}

// (x, y) 에서 소리 난 자리 쪽 (yaw 꼴: 0 북쪽, 왼쪽 +)
export const bearingTo = (from, to) => dm.atan2(-(to[0] - from[0]), to[1] - from[1]);
