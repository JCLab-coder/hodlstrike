// 수류탄이 터질 때 화면에 보이는 것의 계산: 불덩이 조각, 터진 뒤 남는 연기와 흙먼지, 화면 흔들림, 둘레가 순간 밝아짐.
// three.js 없이 계산만 한다 (그리기는 view/grenades.js, 바닥과 담의 그을음과 튀는 파편은 view/impacts.js 와 view/effects.js).
//
// 화면에만 있다: 피해와 섬광과 연기 공은 sim/grenade.js 가 정하고 여기 값은 판정을 바꾸지 않는다. 흔들림도 화면에만 더하고
// 조준과 탄은 sim 의 값 그대로다 (view/viewkick.js 의 화면 튐과 같은 규칙).
// 시간은 모두 게임 시계의 틱이고, 흩어지는 방향은 터진 틱과 자리로 정해 늘 같다 (같은 폭발은 매번 같은 모양).
// 숫자는 config.js 의 BLAST, 목표와 까닭은 docs/화풍.md 2.5 (검사 harness/blast.mjs).

import { BLAST, TICK_SECONDS } from "../config.js";
import { hashAt } from "./impacts.js";
import { SPACE } from "./acoustics.js";
import { clearLine } from "../../../shared/sim/grenade.js";
import { rayBoxes } from "../../../shared/sim/collision.js";
import { rayBox } from "../../../shared/sim/raycast.js";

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
// site: 터진 자리에 대해 터질 때 한 번 센 것 { shade: 그 자리의 빛 (blastShade), room: 흙먼지 덩이마다 퍼질 수 있는 거리 (blastRoom) }
export function addBlast(st, at, tick, dist, seen, site = {}) {
  const fall = (reach) => (seen ? Math.max(0, 1 - dist / reach) : 0);
  st.blasts.push({
    tick,
    at,
    dist: +dist.toFixed(3),
    seen,
    amp: K.deg * fall(K.reach),
    light: L.strength * fall(L.reach),
    side: hashAt(tick, at, 97) < 0.5 ? -1 : 1,
    shade: site.shade ?? 1, // 연기 색에 곱하는 그 자리의 빛 (blastShade)
    room: site.room ?? null, // 흙먼지 덩이마다 담 앞에서 멈추는 거리 (blastRoom)
  });
  while (st.blasts.length > Math.max(F.max, S.max)) st.blasts.shift();
  return st.blasts[st.blasts.length - 1];
}

// 터진 자리의 빛 (연기 색에 곱한다, config.js 의 BLAST.smoke.shade): 바로 위가 천장이면 실내, 다른 것(차양)에 덮였거나
// 해 쪽이 막혔으면 그늘, 아니면 볕. sun: 해 쪽을 가리키는 평면도 방향 [x, y, z]. 터질 때 한 번만 센다.
// 공간 소리의 roofCover(머리 위 2m 둘레를 올려다본다)는 쓰지 않는다: 담 바로 옆에서는 둘레 몇 곳이 담 너머 건물 안에서
// 시작해 그 천장에 닿아, 바깥 길의 폭발이 실내로 나왔다 (2026-11-07)
export function blastShade(boxes, at, sun) {
  const up = [at[0], at[1], at[2] + 1.2];
  let best = 8;
  let part = null;
  for (const box of rayBoxes(boxes, up, [0, 0, 1], best)) {
    const r = rayBox(up, [0, 0, 1], box, best);
    if (r && r.dist < best) {
      best = r.dist;
      part = box.part;
    }
  }
  if (part === SPACE.ceilingPart) return { where: "indoor", shade: S.shade.indoor };
  if (best < 8) return { where: "shadow", shade: S.shade.shadow };
  const far = [up[0] + sun[0] * 40, up[1] + sun[1] * 40, up[2] + sun[2] * 40];
  return clearLine(boxes, up, far) ? { where: "sun", shade: 1 } : { where: "shadow", shade: S.shade.shadow };
}

// 흙먼지 덩이마다 퍼질 수 있는 거리: 덩이가 가는 쪽으로 담까지 재어, 다 자란 덩이의 가장자리(반지름의 0.6)가 담 앞에서 멈추게 한다.
// 담 속까지 퍼진 덩이는 담 면에 곧게 잘려 구름 끝이 세로로 반듯했다 (2026-11-07 가까이 장면). 터질 때 한 번, 덩이 수만큼 광선을 쏜다
export function blastRoom(boxes, at, tick) {
  const from = [at[0], at[1], at[2] + 0.6];
  const keep = S.dustSize[1] * 0.5 * 0.6;
  const reach = S.dustSpread + keep;
  return Array.from({ length: S.dust }, (_, i) => {
    const a = hashAt(tick, at, 400 + i) * Math.PI * 2;
    const dir = [Math.cos(a), Math.sin(a), 0];
    let best = reach;
    for (const box of rayBoxes(boxes, from, dir, best, true)) {
      const r = rayBox(from, dir, box, best);
      if (r && r.dist < best) best = r.dist;
    }
    return Math.max(0, best - keep);
  });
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
    const size = between(F.size, p);
    out.push({
      pos: [b.at[0] + d[0] * off, b.at[1] + d[1] * off, b.at[2] + Math.max(F.lift + d[2] * off * 0.6, F.floor * size) + F.rise * age * TICK_SECONDS],
      size,
      opacity: Math.max(0, 1 - p * p),
    });
  }
  return out;
}

// 폭발 하나의 연기와 흙먼지 덩이 (config.js 의 BLAST.smoke 머리말). kind: "dust" 바닥을 따라 퍼지는 밝은 흙먼지,
// "soot" 위로 올라가는 짙은 연기. S.hold 몫까지 짙기를 지키고 그 뒤 끝까지 옅어진다
export function smokeOf(b, tickNow) {
  const age = tickNow - b.tick;
  const p = age / S.ticks;
  if (age < 0 || p >= 1) return [];
  const k = Math.min(1, age / S.grow) * (p > S.hold ? (1 - p) / (1 - S.hold) : 1);
  const ease = 1 - (1 - Math.min(1, age / S.spreadTicks)) ** 2; // 처음 1초 동안 빨리 퍼지고 멈춘다
  const t = age * TICK_SECONDS;
  const out = [];
  for (let i = 0; i < S.dust + S.soot; i++) {
    const dust = i < S.dust;
    const h = hashAt(b.tick, b.at, 200 + i);
    const a = hashAt(b.tick, b.at, 400 + i) * Math.PI * 2;
    const rot = hashAt(b.tick, b.at, 300 + i) * Math.PI * 2;
    const tone = hashAt(b.tick, b.at, 500 + i); // 덩이마다 색을 섞는 몫 (view/grenades.js)
    if (dust) {
      // 바닥을 따라 바깥으로: 둘레에 고루 흩고, 덩이는 바닥에 얹힌다 (가운데가 지름의 0.47 높이. 0.42 로 두니 판 아래쪽이
      // 아직 짙은 곳에서 바닥에 묻혀 구름 아래 끝이 곧게 잘렸다, 2026-11-07)
      // 퍼지는 거리는 덩이마다 0 에서 끝까지 고르게 흩는다: 모두 바깥으로 밀면 가운데가 비어 멀리서 구름이 고리(∞)로 보였다 (2026-11-07)
      const off = Math.min(S.dustSpread * (0.15 + 0.85 * ease) * hashAt(b.tick, b.at, 600 + i), b.room?.[i] ?? Infinity);
      const size = between(S.dustSize, ease) * (0.85 + 0.3 * h);
      out.push({ kind: "dust", pos: [b.at[0] + Math.cos(a) * off, b.at[1] + Math.sin(a) * off, b.at[2] + size * 0.47 + 0.15 * t], size, opacity: S.dustOpacity * k, rot, tone, shade: b.shade ?? 1 });
    } else {
      // 가운데에서 위로: 조금씩 흩어지며 올라간다
      const off = S.sootSpread * (0.2 + 0.8 * ease) * (0.4 + 0.6 * h);
      const size = between(S.sootSize, ease) * (0.85 + 0.3 * h);
      const z = size * 0.45 + 0.3 + S.sootRise * t * (0.55 + 0.45 * h);
      out.push({ kind: "soot", pos: [b.at[0] + Math.cos(a) * off, b.at[1] + Math.sin(a) * off, b.at[2] + z], size, opacity: S.sootOpacity * k, rot, tone, shade: b.shade ?? 1 });
    }
  }
  return out;
}

// 눈앞에 붙은 조각은 옅게 그린다. depth: 보는 방향으로 잰 조각 가운데까지의 거리(m, 뒤면 음수).
// 반지름의 0.35배 안(뒤 포함)이면 0, 1.1배 밖이면 그대로 (그 사이는 매끈하게).
// 쓰러져 누운 눈 위로 연기 덩이가 지나갈 때 덩이가 화면을 다 덮다가, 가운데가 카메라 뒤로 넘어가는 순간 한꺼번에
// 사라져 한 장 걸러 깜빡였다 (2026-11-07, 배포 빌드 영상의 튐). 처음에는 눈에서 가운데까지의 직선거리로 옅게 했는데,
// 그러면 실내에서 눈 아래 바닥에 깔린 흙먼지까지 옅어져 실내 폭발이 얇은 막으로만 보였다 (docs/화풍.md 2.5 의 screen_* 줄).
// 깜빡임은 덩이가 보는 방향으로 카메라를 넘을 때만 생기므로 보는 방향의 깊이로 잰다
export function nearFade(depth, size) {
  const r = size / 2;
  const k = Math.min(1, Math.max(0, (depth - 0.35 * r) / (0.75 * r)));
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
