// 쏘는 순간 꾸밈의 계산: 총구 불꽃의 모양 고르기, 탄피가 튀어 나가 튕기고 바닥에 잠깐 남기, 연사 끝의 총구 연기.
// three.js 없이 계산만 한다 (그리기는 view/effects.js). 숫자는 config.js 의 SHOTFX.
//
// 화면에만 있다: 판정과 sim 의 값은 바꾸지 않는다. 탄피의 튕김은 수류탄과 같은 계산(sim/grenade.js 의 stepBall)을
// 탄피 값으로 쓴다. 벽과 상자에서 튕기고 바닥(또는 상자 윗면)에 멈춘다.
// 게임 시계로 흐른다: 틱마다 stepShotFx 로 한 칸 넘기고, 그릴 때는 지난 틱과 이번 틱 사이를 alpha 로 잇는다.
// 무작위가 필요한 곳(불꽃 모양, 탄피가 나가는 빠르기)은 쏜 틱으로 정해지는 값이라 같은 입력이면 늘 같다.
// 개수 상한: 탄피 SHOTFX.shell.max, 연기 SHOTFX.smoke.max. 넘으면 가장 오래된 것부터 지워 오래 쏴도 그리는 양이 늘지 않는다.
// 좌표: 탄피와 연기의 자리와 속도는 평면도(x 동쪽, y 북쪽, z 위, m), 탄피의 방향(q0, axis)은 three.js 좌표.

import { SHOTFX, TICK_SECONDS } from "../config.js";
import { weaponDef } from "../weapons.js";
import { stepBall } from "../../../shared/sim/grenade.js";

const F = SHOTFX;

// 틱(과 몇째 값인지)으로 정해지는 0~1
export function hash01(n, k = 0) {
  const x = Math.sin(n * 12.9898 + k * 78.233 + 0.5) * 43758.5453;
  return x - Math.floor(x);
}

// 탄피가 있는 무기 (총). 칼과 수류탄은 없다
export const hasShell = (weaponId) => weaponId in F.shell.port;

// 총구 불꽃: 쏜 틱으로 정한 그림, 돌림(라디안), 크기 배율
export function flashLook(tick) {
  return {
    variant: Math.floor(hash01(tick, 1) * F.flash.variants) % F.flash.variants,
    rotation: hash01(tick, 2) * Math.PI * 2,
    scale: 1 + (hash01(tick, 3) * 2 - 1) * F.flash.sizeJitter,
  };
}

// 총구 불꽃이 보이는 정도 (0 이면 안 보임): 쏜 뒤 since 틱. 보이는 동안 크기 1 -> 0.7, 밝기 1 -> 0.5
export function flashAt(since) {
  if (!(since >= 0 && since < F.flash.ticks)) return null;
  const u = since / F.flash.ticks;
  return { size: 1 - 0.3 * u, opacity: 1 - 0.5 * u };
}

export function createShotFx() {
  return { shells: [], puffs: [], burst: { weapon: null, shots: 0, lastTick: -Infinity } };
}

// 탄피 하나를 내보낸다. pos, vel: 평면도 (m, m/s). q0: 나올 때 방향(three.js 사원수 [x,y,z,w]), axis: 도는 축(three.js)
export function ejectShell(st, { kind, pos, vel, q0, axis, tick }) {
  const spin = F.shell.spin * (1 + (hash01(tick, 7) * 2 - 1) * 0.4);
  st.shells.push({ kind, x: pos[0], y: pos[1], z: pos[2], vx: vel[0], vy: vel[1], vz: vel[2], px: pos[0], py: pos[1], pz: pos[2], resting: false, q0, axis, spin, angle: 0, prevAngle: 0, bounces: 0, bornTick: tick, restTick: null, restYaw: hash01(tick, 8) * Math.PI * 2 });
  while (st.shells.length > F.shell.max) st.shells.shift();
}

// 탄피가 나갈 속도 (평면도): 총 좌표의 나가는 방향을 dirWorld 로 받아 빠르기를 곱하고 몸의 속도를 더한다
export function shellVelocity(weaponId, dirWorld, playerVel, tick) {
  const speed = F.shell.speed[weaponId] * (1 + (hash01(tick, 5) * 2 - 1) * F.shell.speedJitter);
  const len = Math.hypot(...dirWorld);
  return dirWorld.map((v, i) => (v / len) * speed + (playerVel[i] ?? 0));
}

// 이번 틱에 sim 이 낸 일을 보고 꾸밈을 정한다. 돌려주는 것: 이번 틱에 탄피를 내보낼 무기 id 목록
// (자리와 방향은 화면의 총 자리를 아는 쪽이 채워 ejectShell 을 부른다). cues: 이번 틱에 난 손 동작 소리 이름들.
export function noteShotFx(st, events, cues, weaponId, tick) {
  const eject = [];
  for (const ev of events) {
    if (ev.type !== "shot") continue;
    const w = ev.weapon ?? weaponId;
    const b = st.burst;
    if (b.weapon === w && tick - b.lastTick <= weaponDef(w).fireIntervalTicks + 1) b.shots += 1;
    else Object.assign(b, { weapon: w, shots: 1 });
    b.lastTick = tick;
    if (hasShell(w) && !F.shell.ejectOnCue[w]) eject.push(w);
  }
  for (const cue of cues) if (F.shell.ejectOnCue[weaponId] === cue) eject.push(weaponId);
  return eject;
}

// 연사가 끝났는지: 마지막 발 뒤 연사 간격 + 1 틱이 지난 바로 그 틱이고, minShots 넘게 이어 쐈다
export function burstEnded(st, tick) {
  const b = st.burst;
  if (!b.weapon || b.shots < F.smoke.minShots) return false;
  return tick === b.lastTick + weaponDef(b.weapon).fireIntervalTicks + 1;
}

// 총구 연기 몇 덩이 (pos: 평면도의 총구 자리)
export function puffSmoke(st, pos, tick) {
  for (let i = 0; i < F.smoke.puffs; i++) {
    const a = hash01(tick, 20 + i) * Math.PI * 2;
    st.puffs.push({ x: pos[0], y: pos[1], z: pos[2], dx: Math.cos(a) * 0.04, dy: Math.sin(a) * 0.04, bornTick: tick + i * 4, rot: hash01(tick, 30 + i) * Math.PI * 2 });
  }
  while (st.puffs.length > F.smoke.max) st.puffs.shift();
}

// 한 틱 넘긴다. boxes: 벽과 상자 (sim 의 colliders). 돌려주는 것: 탄피가 부딪쳐 낼 소리 [{ kind, speed }]
export function stepShotFx(st, boxes, tick) {
  const sounds = [];
  for (const sh of st.shells) {
    sh.px = sh.x;
    sh.py = sh.y;
    sh.pz = sh.z;
    sh.prevAngle = sh.angle;
    if (!sh.resting) {
      for (const b of stepBall(sh, boxes, F.shell)) {
        sh.bounces += 1;
        sh.spin *= 0.6;
        if (b.speed > F.shell.sound.minSpeed && sh.bounces <= F.shell.sound.bounces) sounds.push({ kind: sh.kind, speed: b.speed });
      }
      sh.angle += sh.spin * TICK_SECONDS;
      if (sh.resting) sh.restTick = tick;
    }
  }
  st.shells = st.shells.filter((sh) => sh.restTick === null || tick - sh.restTick < F.shell.restTicks + F.shell.sinkTicks);
  st.puffs = st.puffs.filter((p) => tick - p.bornTick < F.smoke.ticks);
  return sounds;
}

// 그릴 때: 탄피 하나의 자리(평면도), 돈 각도, 멈췄는지, 가라앉은 정도(0~1)
export function shellAt(sh, alpha, tickNow) {
  const lerp = (a, b) => a + (b - a) * alpha;
  const sink = sh.restTick === null ? 0 : Math.min(1, Math.max(0, (tickNow - sh.restTick - F.shell.restTicks) / F.shell.sinkTicks));
  return { pos: [lerp(sh.px, sh.x), lerp(sh.py, sh.y), lerp(sh.pz, sh.z) - sink * 0.015], angle: lerp(sh.prevAngle, sh.angle), resting: sh.resting, sink };
}

// 그릴 때: 연기 한 덩이의 자리(평면도), 크기(m), 짙기 (아직이면 null)
export function puffAt(p, tickNow) {
  const age = tickNow - p.bornTick;
  if (age < 0 || age >= F.smoke.ticks) return null;
  const u = age / F.smoke.ticks;
  const t = age * TICK_SECONDS;
  const [s0, s1] = F.smoke.size;
  return { pos: [p.x + p.dx * t, p.y + p.dy * t, p.z + F.smoke.rise * t], size: s0 + (s1 - s0) * Math.sqrt(u), opacity: F.smoke.opacity * Math.min(1, u * 6) * (1 - u) ** 1.5 }; // 빨리 짙어졌다 천천히 옅어진다
}
