// 던진 수류탄: 포물선으로 날아가 벽, 상자, 바닥에서 튕기고, 정해진 틱에 터진다. 그리고 세 가지 효과.
//   폭발: 터진 자리에서 멀수록 피해가 준다. 터진 자리에서 과녁이 안 보이면(벽 뒤) 피해가 없다.
//   섬광: 터질 때 그쪽을 보고 있을수록, 가까울수록 화면이 하얗다. 벽 뒤면 없다.
//   연막: 정해진 시간 동안 연기 공이 시야를 가린다. 판정(탄)은 그대로 지나간다.
// 화면과 상관없는 순수한 계산이다. 시간은 게임 시계의 틱으로만 잰다. 좌표는 평면도와 같다 (x 동쪽, y 북쪽, z 위).

import { GRENADE, TARGET, TICK_SECONDS } from "../config.js";
import { nearBoxes, segmentBoxes } from "./collision.js";
import { pointAt, rayBox } from "./raycast.js";
import * as dm from "./dmath.js";

// ------------------------------------------------------------ 날아가기

export function createGrenade(id, type, pos, vel, tick, fuseTicks) {
  return { id, type, x: pos[0], y: pos[1], z: pos[2], vx: vel[0], vy: vel[1], vz: vel[2], thrownTick: tick, burstTick: tick + fuseTicks, resting: false };
}

// 상자마다 한 번만 셈해 두는 것 (2026-11-19, 기획서 5-9 의 '느려진 느낌'): 돌린 각의 cos, sin (dm 의 같은 함수라 값이 같다) 과 평면의 둘레 원 반지름.
// 봇이 던지기 전에 수류탄을 미리 굴리는 셈(shared/bot/body.js 의 simLand)이 틱마다 상자마다 이것을 다시 셈해 싸움이 열리는 틱들이 무거웠다
const BOX_PRE = new WeakMap();
function boxPre(b) {
  let k = BOX_PRE.get(b);
  if (!k) BOX_PRE.set(b, (k = { c: dm.cos(b.yaw), s: dm.sin(b.yaw), rad: dm.hypot(b.hx, b.hy), zc: (b.zMin + b.zMax) / 2, hz: (b.zMax - b.zMin) / 2 }));
  return k;
}
const FAR_SLACK = 1e-6; // 건너뛰기는 확실히 안 겹칠 때만 (그때 아래 셈도 null 이다. 반올림을 덮는 여유)

// 공(가운데 p, 반지름 r)이 상자와 겹치면 밀어낼 바깥 방향(단위 벡터)과 깊이. 안 겹치면 null.
// 같은 셈을 자리 세 값과 미리 셈한 k 로 (2026-11-20, 기획서 5-9 서울 봇 방 틱: stepBall 이 조각 틱마다 상자마다 k 를 찾고 자리 배열을 만드는 몫이
// 미리 굴리기의 절반 가까이였다. 셈의 차례는 그대로라 결과가 비트까지 같다)
function sphereBoxAt(px, py, pz, r, b, k) {
  // 높이로 확실히 떨어졌거나, 평면에서 상자의 둘레 원 밖으로 확실히 떨어졌으면 셈하지 않는다
  if (Math.abs(pz - k.zc) - k.hz >= r + FAR_SLACK) return null;
  const fx = px - b.cx;
  const fy = py - b.cy;
  const reach = k.rad + r + FAR_SLACK;
  if (fx * fx + fy * fy > reach * reach) return null;
  const p = [px, py, pz];
  const c = k.c;
  const s = k.s;
  const lx = c * (p[0] - b.cx) + s * (p[1] - b.cy);
  const ly = -s * (p[0] - b.cx) + c * (p[1] - b.cy);
  const lz = p[2] - (b.zMin + b.zMax) / 2;
  const h = [b.hx, b.hy, (b.zMax - b.zMin) / 2];
  const l = [lx, ly, lz];
  const q = l.map((v, i) => Math.max(-h[i], Math.min(h[i], v)));
  const d = l.map((v, i) => v - q[i]);
  const dist = dm.hypot(...d);
  if (dist >= r) return null;
  let n;
  let depth;
  if (dist > 1e-9) {
    n = d.map((v) => v / dist);
    depth = r - dist;
  } else {
    // 가운데가 상자 안: 가장 얕은 면 쪽으로
    const pen = [0, 1, 2].map((i) => h[i] - Math.abs(l[i]));
    const axis = pen.indexOf(Math.min(...pen));
    n = [0, 0, 0];
    n[axis] = l[axis] >= 0 ? 1 : -1;
    depth = pen[axis] + r;
  }
  // 상자 기준 방향을 평면도로
  return { n: [c * n[0] - s * n[1], s * n[0] + c * n[1], n[2]], depth };
}

// 면에 부딪쳤다: 밀어내고, 면에 수직인 속도는 restitution 만큼 뒤집고, 면을 따라가는 속도는 friction 만큼 남긴다
function bounce(gr, n, depth, P) {
  gr.x += n[0] * depth;
  gr.y += n[1] * depth;
  gr.z += n[2] * depth;
  const vn = gr.vx * n[0] + gr.vy * n[1] + gr.vz * n[2];
  if (vn >= 0) return 0; // 이미 멀어지는 중
  const tx = gr.vx - vn * n[0];
  const ty = gr.vy - vn * n[1];
  const tz = gr.vz - vn * n[2];
  gr.vx = tx * P.friction - vn * P.restitution * n[0];
  gr.vy = ty * P.friction - vn * P.restitution * n[1];
  gr.vz = tz * P.friction - vn * P.restitution * n[2];
  return -vn;
}

// 한 틱 날아간다. 한 조각에 maxStep 이하로 움직이게 틱을 쪼개고, 조각마다 정확한 포물선으로 옮긴다.
// 튕긴 일 목록을 돌려준다: [{ speed: 부딪친 빠르기, floor: 바닥인지 }]
export function stepGrenade(gr, boxes, memo = null) {
  return stepBall(gr, boxes, GRENADE, memo);
}

// 공 하나를 한 틱 날린다 (수류탄과 화면의 탄피가 함께 쓴다). P: { radius, gravity, restitution, friction, restSpeed, maxStep }
// near: 봇의 미리 굴리기 (shared/bot/body.js 의 simLand) 만 넘기는 둘레 기억 {} (2026-11-22, 기획서 5-12 의 서울 33ms 줄). 틱마다 둘레 상자를
// 고르는 대신 NEAR_SLACK 만큼 넓게 한 번 골라 두고, 이번 틱에 갈 둘레가 그 안에 드는 동안 다시 쓴다. 칸으로 고른 상자는 번호 차례이고
// 넓게 고른 모음은 좁게 고른 모음을 번호 차례 그대로 품는다. 더 든 상자는 이번 틱에 닿을 수 없어 셈이 null 이라 (칸 고르기가 '모두 훑기' 와
// 같은 결과를 내는 것과 같은 까닭) 튕김의 차례와 값이 비트까지 같다
const NEAR_SLACK = 1.5;
export function stepBall(gr, boxes, P, memo = null) {
  if (gr.resting) return [];
  const bounces = [];
  const speed = dm.hypot(gr.vx, gr.vy, gr.vz) + P.gravity * TICK_SECONDS;
  const n = Math.max(1, Math.ceil((speed * TICK_SECONDS) / P.maxStep));
  const dt = TICK_SECONDS / n;
  const r = P.radius;
  // 이번 틱에 갈 만큼 둘레의 상자만 고른다
  const reach = speed * TICK_SECONDS + r + 0.5;
  let near;
  let pre;
  if (memo) {
    // 이번 틱의 둘레 (가운데 공, 반지름 reach) 가 기억한 둘레 안에 들면 (가운데 사이 + reach < 기억 반지름) 기억을 쓴다
    if (!memo.near || dm.hypot(gr.x - memo.x, gr.y - memo.y) + reach >= memo.r - 1e-9) {
      memo.x = gr.x;
      memo.y = gr.y;
      memo.r = reach + NEAR_SLACK;
      memo.near = nearBoxes(boxes, gr.x, gr.y, memo.r);
      memo.pre = memo.near.map(boxPre);
    }
    near = memo.near;
    pre = memo.pre;
  } else {
    near = nearBoxes(boxes, gr.x, gr.y, reach);
    pre = near.map(boxPre);
  }
  // 이번 틱에 닿을 수 없는 상자는 조각 틱 셈에서 뺀다: 칸 고르기와 같은 가정 (한 틱에 공은 처음 자리에서 reach - r 안) 으로, 평면에서 상자의 둘레
  // 원이 처음 자리에서 reach + 둘레 반지름 밖이거나 높이 띠가 reach 밖이면 조각 틱마다의 셈 (sphereBoxAt 의 건너뛰기) 이 늘 null 이다. 차례는 그대로
  // (2026-11-22, 기획서 5-12: 무작위 던지기 20,000 × 100틱의 자리, 빠르기, 멈춤, 튕김이 HEAD 와 다른 값 0)
  const nb = [];
  const np = [];
  for (let bi = 0; bi < near.length; bi++) {
    const b = near[bi];
    const k = pre[bi];
    const fx = gr.x - b.cx;
    const fy = gr.y - b.cy;
    const far = k.rad + reach + FAR_SLACK;
    if (fx * fx + fy * fy > far * far) continue;
    if (Math.abs(gr.z - k.zc) - k.hz > reach + FAR_SLACK) continue; // 높이도 같은 가정으로 (조각 틱의 높이 건너뛰기가 늘 null)
    nb.push(b);
    np.push(k);
  }
  for (let i = 0; i < n; i++) {
    gr.x += gr.vx * dt;
    gr.y += gr.vy * dt;
    gr.z += gr.vz * dt - 0.5 * P.gravity * dt * dt;
    gr.vz -= P.gravity * dt;
    for (let bi = 0; bi < nb.length; bi++) {
      const b = nb[bi];
      const hit = sphereBoxAt(gr.x, gr.y, gr.z, r, b, np[bi]);
      if (!hit) continue;
      const v = bounce(gr, hit.n, hit.depth, P);
      if (v > 0) bounces.push({ speed: v, floor: hit.n[2] > 0.7 });
    }
    if (gr.z < r) {
      const v = bounce(gr, [0, 0, 1], r - gr.z, P);
      if (v > 0) bounces.push({ speed: v, floor: true });
    }
  }
  // 바닥(또는 상자 윗면)에 붙어 느려지면 멈춘다
  const onGround = gr.z <= r + 1e-6 || nb.some((b, bi) => sphereBoxAt(gr.x, gr.y, gr.z - 2 * P.maxStep, r, b, np[bi]));
  if (onGround && dm.hypot(gr.vx, gr.vy, gr.vz) < P.restSpeed) {
    gr.vx = gr.vy = gr.vz = 0;
    gr.resting = true;
  }
  return bounces;
}

// ------------------------------------------------------------ 보이는지

// a 에서 b 까지 벽이나 상자에 막히지 않는지 (과녁은 막지 않는다)
export function clearLine(boxes, a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = dm.hypot(...d);
  if (len < 1e-9) return true;
  const dir = d.map((v) => v / len);
  return !segmentBoxes(boxes, a, b).some((box) => {
    const hit = rayBox(a, dir, box, len);
    return hit && hit.dist < len - 1e-6;
  });
}

// 터진 자리 바로 위에서 본다. 바닥에 붙어 터져도 바닥 높이의 낮은 턱에 다 가리지 않게.
function burstEye(at) {
  return [at[0], at[1], Math.max(at[2], GRENADE.radius) + 0.05];
}

// ------------------------------------------------------------ 폭발

// 터진 자리에서 거리 d 의 피해: damage × (1 - d / radius), radius 밖은 0
export function blastDamage(blast, d) {
  return d >= blast.radius ? 0 : blast.damage * (1 - d / blast.radius);
}

// 과녁의 다리, 몸통, 머리 가운데. 터진 자리에서 이 가운데 하나라도 막힘 없이 보이면 피해를 받고,
// 거리는 보이는 점 가운데 가장 가까운 점까지로 잰다.
function targetPoints(t) {
  return ["legs", "body", "head"].map((k) => {
    const z = TARGET.parts[k].z;
    return [t.x, t.y, (z[0] + z[1]) / 2];
  });
}

// 몸(다리, 몸통, 머리 가운데 points)이 받는 폭발 피해 (방어구 전). 하나도 안 보이거나 radius 밖이면 null.
export function blastOn(boxes, points, at, blast) {
  const eye = burstEye(at);
  const seen = points.filter((p) => clearLine(boxes, eye, p));
  if (seen.length === 0) return null;
  const dist = Math.min(...seen.map((p) => dm.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2])));
  const raw = blastDamage(blast, dist);
  return raw > 0 ? { dist, raw } : null;
}

// 폭발이 과녁마다 주는 피해 (방어구 전). 서 있는 과녁만. [{ target, dist, raw }]
export function blastHits(boxes, targets, at, blast) {
  const out = [];
  for (const t of targets) {
    if (!t.up) continue;
    const r = blastOn(boxes, targetPoints(t), at, blast);
    if (r) out.push({ target: t, ...r });
  }
  return out;
}

// ------------------------------------------------------------ 섬광

// 섬광 세기 0 ~ 1. eye: 눈 위치, view: 보는 방향(단위 벡터), at: 터진 자리.
// 보는 방향과 터진 쪽 사이 각도가 60도 안이면 1, 120도 밖(등짐)이면 0.2, 그사이는 고르게.
// 거리는 반지름의 반까지 1, 그 너머 반지름에서 0 이 되도록 고르게. 벽에 막히면 0.
export function flashStrength(boxes, eye, view, at, flash) {
  const d = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
  const dist = dm.hypot(...d);
  if (dist >= flash.radius) return 0;
  if (!clearLine(boxes, eye, burstEye(at))) return 0;
  const cos = dist < 1e-9 ? 1 : (d[0] * view[0] + d[1] * view[1] + d[2] * view[2]) / dist;
  const angle = (dm.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  const facing = angle <= 60 ? 1 : angle >= 120 ? 0.2 : 1 - ((angle - 60) / 60) * 0.8;
  const near = dist <= flash.radius / 2 ? 1 : 1 - (dist - flash.radius / 2) / (flash.radius / 2);
  return facing * near;
}

// 섬광을 맞은 지 tick 이 지난 뒤 화면의 하얀 정도 0 ~ 1.
// 세기만큼 하얗게 holdTicks × 세기 동안 머문 뒤, fadeTicks × 세기 동안 고르게 옅어진다.
export function flashWhite(blind, tick) {
  if (!blind) return 0;
  const age = tick - blind.tick;
  if (age < 0) return 0;
  if (age < blind.hold) return blind.strength;
  if (blind.fade <= 0) return 0;
  return Math.max(0, blind.strength * (1 - (age - blind.hold) / blind.fade));
}

// ------------------------------------------------------------ 연막

// 연기 공의 지금 반지름과 짙기(0 ~ 1). 터진 뒤 growTicks 동안 커지고, 끝나기 전 fadeTicks 동안 옅어진다.
export function smokeState(sm, tick) {
  const age = tick - sm.tick;
  const { radius, growTicks, durationTicks, fadeTicks } = sm.smoke;
  if (age < 0 || age >= durationTicks) return { radius: 0, density: 0 };
  const grow = Math.min(1, (age + 1) / growTicks);
  const fade = Math.min(1, (durationTicks - age) / fadeTicks);
  return { radius: radius * grow, density: fade };
}

// a 에서 b 까지의 시선이 짙은(0.5 넘게) 연기 공을 지나는지. 화면에서 가려 보이지 않는다는 뜻이다. 판정(탄)과는 상관없다.
export function smokeBlocks(smokes, tick, a, b) {
  for (const sm of smokes) {
    const { radius, density } = smokeState(sm, tick);
    if (radius <= 0 || density <= 0.5) continue;
    // 선분과 공 가운데의 가장 가까운 거리
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    const w = [sm.at[0] - a[0], sm.at[1] - a[1], sm.at[2] - a[2]];
    const t = len2 > 0 ? Math.max(0, Math.min(1, (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / len2)) : 0;
    const p = pointAt(a, d, t);
    if (dm.hypot(p[0] - sm.at[0], p[1] - sm.at[1], p[2] - sm.at[2]) < radius) return true;
  }
  return false;
}
