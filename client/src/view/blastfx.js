// 수류탄이 터질 때 화면에 보이는 것의 계산: 불덩이 조각, 터진 뒤 남는 연기와 흙먼지, 화면 흔들림, 둘레가 순간 밝아짐.
// three.js 없이 계산만 한다 (그리기는 view/grenades.js, 바닥과 담의 그을음과 튀는 파편은 view/impacts.js 와 view/effects.js).
//
// 화면에만 있다: 피해와 섬광과 연기 공은 sim/grenade.js 가 정하고 여기 값은 판정을 바꾸지 않는다. 흔들림도 화면에만 더하고
// 조준과 탄은 sim 의 값 그대로다 (view/viewkick.js 의 화면 튐과 같은 규칙).
// 시간은 모두 게임 시계의 틱이고, 흩어지는 방향은 터진 틱과 자리로 정해 늘 같다 (같은 폭발은 매번 같은 모양).
// 숫자는 config.js 의 BLAST, 목표와 까닭은 docs/화풍.md 2.5 (검사 harness/blast.mjs).

import { BLAST, TICK_SECONDS } from "../config.js";
import { hashAt } from "./impacts.js";

const F = BLAST.fire;
const S = BLAST.smoke;
const K = BLAST.shake;
const L = BLAST.light;

const between = ([a, b], t) => a + (b - a) * t;
// 조각이 흩어지는 방향. flat 이 1 이면 공처럼 고르게, 작으면 위아래로 눌린 꼴로 퍼진다
function dirAt(b, i, flat) {
  const u = (hashAt(b.tick, b.at, 3 * i + 1) * 2 - 1) * flat;
  const a = hashAt(b.tick, b.at, 3 * i + 2) * Math.PI * 2;
  const r = Math.sqrt(Math.max(0, 1 - u * u));
  return [r * Math.cos(a), r * Math.sin(a), u];
}
// 터진 뒤 이 틱이 지나면 아무것도 남지 않는다 (연기가 가장 오래 남는다)
const LAST = Math.max(S.ticks, F.ticks + F.stagger * F.pieces, K.ticks, L.ticks);

export function createBlastFx() {
  return { blasts: [] }; // { tick, at, dist, seen, amp(도), light, side }
}

// 폭발이 터졌다 (sim 의 'burst' 일 가운데 frag). dist: 눈에서 터진 자리까지(m), seen: 터진 자리가 눈에서 보이는가.
// 흔들림과 밝아짐은 거리에 따라 고르게 줄고, 보이지 않으면(담 뒤) 0 이다 (피해와 섬광이 막히는 규칙과 같게).
export function addBlast(st, at, tick, dist, seen) {
  const fall = (reach) => (seen ? Math.max(0, 1 - dist / reach) : 0);
  st.blasts.push({
    tick,
    at,
    dist: +dist.toFixed(3),
    seen,
    amp: K.deg * fall(K.reach),
    light: L.strength * fall(L.reach),
    side: hashAt(tick, at, 97) < 0.5 ? -1 : 1,
  });
  while (st.blasts.length > Math.max(F.max, S.max)) st.blasts.shift();
  return st.blasts[st.blasts.length - 1];
}

// 다 지난 폭발을 치운다 (틱마다)
export function stepBlastFx(st, tick) {
  st.blasts = st.blasts.filter((b) => tick - b.tick < LAST);
}

// 폭발 하나의 불덩이 조각 (조각마다 stagger 틱씩 늦게 피어 부풀며 옅어진다)
export function fireOf(b, tickNow) {
  const out = [];
  for (let i = 0; i < F.pieces; i++) {
    const age = tickNow - b.tick - i * F.stagger;
    const p = age / F.ticks;
    if (age < 0 || p >= 1) continue;
    const d = dirAt(b, i, F.flat);
    const off = F.spread * p;
    out.push({
      pos: [b.at[0] + d[0] * off, b.at[1] + d[1] * off, b.at[2] + F.lift + d[2] * off * 0.6 + F.rise * age * TICK_SECONDS],
      size: between(F.size, p),
      opacity: Math.max(0, 1 - p * p),
    });
  }
  return out;
}

// 폭발 하나의 연기와 흙먼지 덩이 (부풀며 올라가고, 끝에서 옅어진다)
export function smokeOf(b, tickNow) {
  const age = tickNow - b.tick;
  const p = age / S.ticks;
  if (age < 0 || p >= 1) return [];
  const alpha = S.opacity * Math.min(1, age / S.grow) * (p > 1 - S.fade ? (1 - p) / S.fade : 1);
  const out = [];
  for (let i = 0; i < S.puffs; i++) {
    const d = dirAt(b, 40 + i, 0.7);
    const h = hashAt(b.tick, b.at, 200 + i);
    const off = S.spread * (0.3 + 0.7 * p) * (0.35 + 0.65 * h);
    const size = between(S.size, p) * (0.8 + 0.5 * h);
    // 덩이 가운데를 바닥에서 반지름 남짓 띄운다 (바닥에 묻혀 아래가 반듯하게 잘리지 않게)
    const z = Math.max(size * 0.45, 0.3 + Math.abs(d[2]) * off * 0.5 + S.rise * age * TICK_SECONDS * (0.6 + 0.8 * h));
    out.push({
      pos: [b.at[0] + d[0] * off, b.at[1] + d[1] * off, b.at[2] + z],
      size,
      opacity: alpha,
      rot: hashAt(b.tick, b.at, 300 + i) * Math.PI * 2,
    });
  }
  return out;
}

// 눈에 가까운 조각은 옅게 그린다: 눈이 조각 안에 들면 0, 반지름의 1.5배 밖이면 그대로 (그 사이는 매끈하게).
// 쓰러져 바닥에 누운 눈이 터진 자리 위에 있으면 연기 덩이 하나가 화면을 다 덮다가, 가운데가 카메라 뒤로 넘어가는
// 순간 한꺼번에 사라져 실제 시계에서 한 장 걸러 깜빡였다 (배포 빌드 영상의 튐, 2026-11-07). dist: 눈에서 조각 가운데까지(m)
export function nearFade(dist, size) {
  const r = size / 2;
  const k = Math.min(1, Math.max(0, (dist - 0.6 * r) / (0.9 * r)));
  return k * k * (3 - 2 * k);
}

// 지금 보이는 불덩이 조각 모두 (가장 최근 폭발 F.max 개까지)
export function firePieces(st, tickNow) {
  return st.blasts.slice(-F.max).flatMap((b) => fireOf(b, tickNow));
}

// 지금 보이는 연기 덩이 모두 (가장 최근 폭발 S.max 개까지)
export function smokePuffs(st, tickNow) {
  return st.blasts.slice(-S.max).flatMap((b) => smokeOf(b, tickNow));
}

// 화면이 밀린 각도 (도). K.rise 틱 만에 위로(와 옆으로) 세게 밀리고, K.ticks 틱에 걸쳐 한쪽으로만 천천히 돌아와 0 이 된다.
// 떨지 않는다 (config.js 의 BLAST.shake.rise 에 까닭)
export function blastShake(st, tickNow) {
  let yaw = 0;
  let pitch = 0;
  for (const b of st.blasts) {
    const t = tickNow - b.tick;
    if (t < 0 || t >= K.ticks || b.amp <= 0) continue;
    const env = t < K.rise ? Math.sin((Math.PI / 2) * (t / K.rise)) : (1 - (t - K.rise) / (K.ticks - K.rise)) ** 2;
    pitch += b.amp * env;
    yaw += b.amp * env * K.yawShare * b.side;
  }
  return { yaw, pitch };
}

// 둘레가 순간 밝아진 정도 0 ~ 1 (화면 전체를 덮는 한 겹의 짙기). L.hold 틱 머문 뒤 L.ticks 틱에 0 이 된다
export function blastLight(st, tickNow) {
  let v = 0;
  for (const b of st.blasts) {
    const t = tickNow - b.tick;
    if (t < 0 || t >= L.ticks || b.light <= 0) continue;
    v = Math.max(v, b.light * (t < L.hold ? 1 : (L.ticks - t) / (L.ticks - L.hold)));
  }
  return Math.min(1, v);
}

// 조각 덩어리의 지름: 조각들의 가운데에서 가장 먼 조각의 바깥 끝까지를 반지름으로 (docs/화풍.md 2.5)
function clusterSize(ps) {
  if (!ps.length) return 0;
  const c = [0, 1, 2].map((i) => ps.reduce((s, p) => s + p.pos[i], 0) / ps.length);
  return 2 * Math.max(...ps.map((p) => Math.hypot(...p.pos.map((v, i) => v - c[i])) + p.size / 2));
}

// 하네스가 읽는 숫자 (harness/blast.mjs 가 틱마다 잰다)
export function blastDebug(st, tick) {
  const fires = [];
  for (const b of st.blasts.slice(-F.max)) {
    const ps = fireOf(b, tick);
    if (ps.length) fires.push({ tick: b.tick, at: b.at, dist: b.dist, seen: b.seen, pieces: ps.length, size: +clusterSize(ps).toFixed(3) });
  }
  const smokes = [];
  for (const b of st.blasts.slice(-S.max)) {
    const ps = smokeOf(b, tick).filter((p) => p.opacity > 0.01);
    if (ps.length) {
      smokes.push({
        tick: b.tick,
        pieces: ps.length,
        size: +clusterSize(ps).toFixed(3),
        rise: +(Math.max(...ps.map((p) => p.pos[2])) - b.at[2]).toFixed(3),
        opacity: +Math.max(...ps.map((p) => p.opacity)).toFixed(3),
      });
    }
  }
  const sh = blastShake(st, tick);
  return {
    fires,
    smokes,
    shake: { yaw: +sh.yaw.toFixed(4), pitch: +sh.pitch.toFixed(4), deg: +Math.hypot(sh.yaw, sh.pitch).toFixed(4) },
    light: +blastLight(st, tick).toFixed(4),
    bursts: st.blasts.length,
  };
}
