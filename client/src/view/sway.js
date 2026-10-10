// 몸을 따라 움직이는 1인칭 손과 총의 흔들림: 걸음, 숨 쉬기, 시점을 돌릴 때 늦게 따라오기, 점프와 착지, 앉은 자세,
// 연사할 때 흔들리며 올라가기. 숫자는 config.js 의 VIEWMODEL.sway.
//
// 화면에만 있다: sim 의 값(player, recoil)을 읽기만 하고 바꾸지 않는다. sim 은 이 파일을 모른다
// (client/test/sim_isolation.test.js). 결과는 1인칭 묶음(손과 총)의 자리와 회전에만 쓰여, 세상 카메라와 조준, 탄이
// 맞는 자리는 그대로다 (harness/verify.mjs 의 "흔들림은 화면에만" 단계가 켜고 끈 두 판을 대 본다).
//
// 게임 시계로 흐른다: 틱마다 stepSway 로 상태를 한 칸 넘기고, 그릴 때는 두 틱 사이를 swayAt(alpha) 로 잇는다.
// 컴퓨터 빠르기와 화면 갱신 빈도에 상관없이 같은 틱이면 같은 값이다.

import { TICK_SECONDS, VIEWMODEL } from "../config.js";

const S = VIEWMODEL.sway;
const DEG = Math.PI / 180;
const follow = (ticks) => 1 - Math.exp(-1 / ticks); // 한 틱에 목표 쪽으로 가는 몫 (시간 상수 ticks)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ZERO = () => ({ pos: [0, 0, 0], rot: [0, 0, 0] });

export function createSway() {
  return {
    tick: 0,
    phase: 0, // 걸음 박자 (라디안, 한 걸음에 2π)
    amp: 0, // 걸음 흔들림의 크기 (1 이면 runSpeed 로 땅 위를 움직일 때)
    lagYaw: 0,
    lagPitch: 0, // 늦게 따라오는 각도 (라디안)
    air: 0, // 공중에 뜬 정도 (0~1)
    landTick: null,
    landStrength: 0,
    climb: 0, // 연사로 들린 정도 (발 수, 이어서 바뀐다)
    shots: 0, // 지난 틱의 반동 발 수
    peakShots: 0,
    peakMag: 0, // 마지막 발 때의 발 수와 반동 크기 (놓으면 이것에 대한 몫만큼 내려온다)
    lastShotTick: -Infinity,
    jitter: 0, // 연사로 좌우로 흔들린 각도 (도)
    prev: null, // 지난 틱에 읽은 값
    out: ZERO(),
    outPrev: ZERO(),
  };
}

// 발 수 n 으로 정해지는 -1 ~ 1 값 (연사 흔들림. 같은 발이면 늘 같다)
function shotNoise(n) {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

// 한 틱 넘긴다. player, recoil 은 sim 의 상태 (읽기만 한다). tick 은 방금 돈 틱.
export function stepSway(s, player, recoil, tick) {
  const speed = player.grounded ? Math.hypot(player.vx, player.vy) : 0;
  const prev = s.prev ?? { yaw: player.yaw, pitch: player.pitch, grounded: player.grounded, vz: player.vz };

  // 걸음: 땅 위를 움직인 거리만큼 박자가 간다. 크기는 빠르기에 비례하고 앉으면 더 작다.
  s.phase += ((speed * TICK_SECONDS) / S.stride) * 2 * Math.PI;
  const target = Math.min(1.2, speed / S.runSpeed) * (player.crouch >= 0.5 ? S.crouchScale : 1);
  s.amp += (target - s.amp) * follow(S.settleTicks);

  // 시점을 돌린 만큼 총이 반대로 늦고, 따라온다
  const dYaw = wrap(player.yaw - prev.yaw);
  const dPitch = player.pitch - prev.pitch;
  const max = S.lagMax * DEG;
  s.lagYaw += (clamp(-dYaw * S.lagGain, -max, max) - s.lagYaw) * follow(S.lagTicks);
  s.lagPitch += (clamp(-dPitch * S.lagGain, -max, max) - s.lagPitch) * follow(S.lagTicks);

  // 공중이면 내려가고, 땅에 닿는 틱에 떨어진 빠르기만큼 한 번 눌린다
  s.air += ((player.grounded ? 0 : 1) - s.air) * follow(S.airTicks);
  if (player.grounded && !prev.grounded) {
    s.landTick = tick;
    s.landStrength = clamp(-prev.vz / 6, 0.3, 1);
  }

  // 연사: 쏘는 동안은 반동의 발 수만큼 들리고, 발마다 좌우로 흔들린다. 놓으면 화면 반동(sim 의 recoil 어긋남)이
  // 돌아오는 만큼 함께 내려온다 (마지막 발 때 반동 크기에 대한 지금 크기의 몫). 화면 반동이 다 돌아오면 총도 제자리다.
  const shots = recoil.shots;
  const mag = Math.hypot(recoil.yaw, recoil.pitch);
  if (shots > s.shots) {
    s.peakShots = shots;
    s.peakMag = mag;
    s.lastShotTick = tick;
  }
  s.shots = shots;
  // 들림의 끝(climbMax)에 닿았으면 끝을 기준으로 몫을 매긴다 (끝에 붙어 있다 늦게 내려오지 않게)
  const peak = Math.min(s.peakShots, S.climbMax / S.climbPerShot);
  const climbTarget = shots === 0 ? 0 : s.peakMag > 0 ? peak * Math.min(1, mag / s.peakMag) : shots;
  s.climb += (climbTarget - s.climb) * follow(S.climbTicks);
  const firing = shots > 0 && tick - s.lastShotTick < S.jitterHoldTicks;
  const j = firing ? shotNoise(shots) * S.jitter : 0;
  s.jitter += (j - s.jitter) * follow(S.climbTicks);

  s.prev = { yaw: player.yaw, pitch: player.pitch, grounded: player.grounded, vz: player.vz };
  s.tick = tick;
  s.outPrev = s.out;
  s.out = compose(s, player.crouch, tick);
  return s.out;
}

// 상태에서 1인칭 묶음의 옮김(m)과 회전(도: 앞 들기, 총구 왼쪽, 왼쪽으로 기울기)
function compose(s, crouch, tick) {
  const a = s.amp;
  const up = -Math.abs(Math.sin(s.phase / 2)) * 2 + 1; // 한 걸음에 아래위 한 번 (발 디딜 때 아래)
  const side = Math.sin(s.phase / 2); // 두 걸음에 좌우 한 번
  const breath = Math.sin((tick / S.breathTicks) * 2 * Math.PI) * Math.max(0, 1 - a);
  const landT = s.landTick === null ? 1 : (tick - s.landTick) / S.landTicks;
  const land = landT >= 0 && landT < 1 ? Math.sin(landT * Math.PI) * s.landStrength : 0;
  const climb = Math.min(S.climbMax, s.climb * S.climbPerShot);
  const back = Math.min(S.climbBackMax, s.climb * S.climbBack);
  const pos = [
    side * S.bobSide * a + crouch * S.crouchPos[0],
    up * S.bobUp * a + breath * S.breathUp - s.air * S.airDrop - land * S.landDip + crouch * S.crouchPos[1],
    crouch * S.crouchPos[2] + back,
  ];
  const rot = [
    up * 0.5 * S.bobRoll * a + breath * S.breathPitch + s.air * S.airPitch + s.lagPitch / DEG + climb,
    s.lagYaw / DEG + s.jitter,
    -side * S.bobRoll * a + crouch * S.crouchRoll,
  ];
  return { pos, rot, amp: s.amp, lagYaw: s.lagYaw / DEG };
}

// 그릴 때: 지난 틱과 이번 틱 사이를 alpha(0~1)로 잇는다
export function swayAt(s, alpha) {
  const mix = (p, q) => p.map((v, i) => v + (q[i] - v) * alpha);
  return { pos: mix(s.outPrev.pos, s.out.pos), rot: mix(s.outPrev.rot, s.out.rot), amp: s.out.amp ?? 0 };
}
