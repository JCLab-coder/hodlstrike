// 맞은 자리의 흔적 계산: 총알 구멍(맞은 면에 그 방향대로 붙는다)과 재질마다 튀는 것(돌과 회벽은 회색 먼지와 부스러기,
// 나무는 갈색 조각, 쇠는 노란 불꽃). three.js 없이 계산만 한다 (그리기는 view/effects.js). 숫자는 config.js 의 IMPACT.
//
// 재질: sim 의 맞은 일(hit.material)에 실려 온다. 충돌 상자가 평면도(maps/*.json 의 materials)에서 받은 값이다.
// 구멍은 네 모서리가 모두 면 위(어느 상자 안이나 바닥 아래)에 있을 때만 붙인다. 면 가장자리에 걸쳐 허공에 뜨지 않게.
// 화면에만 있다: 판정과 sim 의 값은 바꾸지 않는다. 게임 시계로 흐르고, 흩어지는 방향은 맞은 틱과 자리로 정해 늘 같다.
// 개수 상한: 구멍 IMPACT.holes.max, 튀는 것 IMPACT.particles.max (먼지는 dustMax). 넘으면 가장 오래된 것부터 지운다.
// 수류탄이 터지면 그을음과 파편 (addBlastMarks): 터진 자리에서 광선을 쏴 처음 닿는 바닥이나 담에 그을음(scorches,
// 상한 BLAST.scorch.max)을 남기고, 바닥 재질의 부스러기 색으로 파편과 흙덩이를 튀긴다 (docs/화풍.md 2.5).
// 사람(군인 과녁)을 맞히면 피 (addBlood): 핏방울과 붉은 안개가 탄이 날아간 쪽으로 튀고, 그 뒤쪽 가까운 벽이나 바닥에
// 핏자국(stains, 상한 IMPACT.blood.stains.max)이 남는다.
// 좌표: 평면도 (x 동쪽, y 북쪽, z 위, m).

import { BLAST, IMPACT, TICK_SECONDS } from "../config.js";
import { nearBoxes, segmentBoxes } from "../../../shared/sim/collision.js";
import { pointAt, rayBox, rayFloor } from "../../../shared/sim/raycast.js";

const I = IMPACT;
const EPS = 0.003;
const between = ([a, b], t) => a + (b - a) * t;

export function hashAt(tick, p, k) {
  const x = Math.sin(tick * 12.9898 + p[0] * 78.233 + p[1] * 37.719 + p[2] * 11.13 + k * 4.581) * 43758.5453;
  return x - Math.floor(x);
}

export function createImpacts() {
  return { holes: [], stains: [], scorches: [], particles: [], version: 0 };
}

// 면 위의 두 방향 (구멍을 펼 방향). 면이 위나 아래를 보면 동서, 남북
export function faceAxes(n) {
  if (Math.abs(n[2]) > 0.9) return [[1, 0, 0], [0, 1, 0]];
  const u = [-n[1], n[0], 0];
  const l = Math.hypot(u[0], u[1]);
  const uu = [u[0] / l, u[1] / l, 0];
  return [uu, [n[1] * uu[2] - n[2] * uu[1], n[2] * uu[0] - n[0] * uu[2], n[0] * uu[1] - n[1] * uu[0]]];
}

// 점이 상자 안(EPS 만큼 넓혀)인지
function inBox(p, b) {
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  const lx = c * (p[0] - b.cx) + s * (p[1] - b.cy);
  const ly = -s * (p[0] - b.cx) + c * (p[1] - b.cy);
  return Math.abs(lx) <= b.hx + EPS && Math.abs(ly) <= b.hy + EPS && p[2] >= b.zMin - EPS && p[2] <= b.zMax + EPS;
}

// 한 변 size 인 구멍을 point 에 면 방향 normal 로 붙이면 네 모서리가 모두 면 위인지
export function holeFits(boxes, point, normal, size) {
  const [u, v] = faceAxes(normal);
  const h = size / 2;
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const c = [0, 1, 2].map((i) => point[i] + (u[i] * a + v[i] * b) * h);
    if (c[2] <= EPS) continue; // 바닥(과 바닥 아래)
    if (!nearBoxes(boxes, c[0], c[1], 0.1).some((bx) => inBox(c, bx))) return false;
  }
  return true;
}

// 맞은 일 하나 (hit: sim 의 맞은 곳 { kind, point, normal, material }). 돌려주는 것: { hole: 붙였는지, material }
export function addImpact(st, hit, tick, boxes) {
  if (!hit || hit.kind !== "world") return null;
  const material = I[hit.material] ? hit.material : "stone";
  const p = hit.point, n = hit.normal;
  const size = I.holes.size[material];
  const fits = holeFits(boxes, p, n, size);
  if (fits) {
    st.holes.push({ material, pos: p.map((v, i) => v + n[i] * I.holes.lift), normal: n, rot: hashAt(tick, p, 1) * Math.PI * 2, size, tick });
    while (st.holes.length > I.holes.max) st.holes.shift();
    st.version++;
  }
  spawnParticles(st, material, p, n, tick);
  return { hole: fits, material };
}

// 사람을 맞혔다 (hit: sim 의 맞은 곳 { kind: "target", part, point }, dir: 탄이 날아간 방향, boxes: 세상 충돌 상자).
// 핏방울과 붉은 안개를 탄이 날아간 쪽으로 튀기고, 맞은 자리에서 탄 방향으로 조금 아래로 reach 안에 닿는 벽이나 바닥에
// 핏자국을 남긴다 (면 가장자리에 걸치면 절반 크기로 한 번 더 해 보고, 그래도 걸치면 남기지 않는다). 머리는 더 크고 많다.
// 돌려주는 것: { stain: 남긴 핏자국 또는 null }
// 다른 사람을 맞힌 들어간 자리의 피 안개 (기획서 3-7, docs/화풍.md 2.6). point: 맞은 점, dir: 탄이 날아간 방향.
// 맞은 점에서 쏜 쪽으로 IMPACT.bloodMist.pull 당긴 자리에서 쏜 쪽으로 퍼진다 (쏜 사람 쪽에서 몸에 가리지 않게)
export function addBloodMist(st, point, dir, part, tick) {
  const M = I.bloodMist;
  const l = Math.hypot(...dir) || 1;
  const back = dir.map((x) => -x / l);
  const p = point.map((v, i) => v + back[i] * M.pull);
  spawnParticles(st, "bloodMist", p, back, tick, { many: part === "head" ? M.head : 1, spread: M.spread });
}

// spray: false 면 튀는 것 없이 핏자국만 (다른 사람을 맞혔을 때: 튀는 것은 들어간 자리의 피 안개 addBloodMist 가 맡는다.
// 몸 너머로 튀는 피는 쏜 사람에게 몸에 가려 보이지 않고, 가까이에서 0.5초 안에 덮는 넓이만 늘렸다, docs/화풍.md 2.6)
export function addBlood(st, hit, dir, tick, boxes, { spray = true } = {}) {
  if (!hit || hit.kind !== "target" || !dir) return null;
  const B = I.blood;
  const head = hit.part === "head";
  const p = hit.point;
  const l = Math.hypot(...dir) || 1;
  const d = dir.map((x) => x / l);
  if (spray) spawnParticles(st, "blood", p, d, tick, { many: head ? B.head : 1, spread: B.spread });
  // 핏자국: 탄 방향에 아래를 더한 반직선이 처음 닿는 곳
  const S = B.stains;
  const r = [d[0], d[1], d[2] - S.drop];
  const rl = Math.hypot(...r);
  const ray = r.map((x) => x / rl);
  let best = null;
  for (const box of segmentBoxes(boxes, p, [p[0] + ray[0] * S.reach, p[1] + ray[1] * S.reach, p[2] + ray[2] * S.reach])) {
    const h = rayBox(p, ray, box, S.reach);
    if (h && (!best || h.dist < best.dist)) best = h;
  }
  const f = rayFloor(p, ray, S.reach);
  if (f && (!best || f.dist < best.dist)) best = f;
  let stain = null;
  if (best) {
    const at = pointAt(p, ray, best.dist);
    const n = best.normal;
    for (const size of [S.size * (head ? B.head : 1), (S.size * (head ? B.head : 1)) / 2]) {
      if (!holeFits(boxes, at, n, size)) continue;
      stain = { pos: at.map((v, i) => v + n[i] * S.lift), normal: n, rot: hashAt(tick, p, 7) * Math.PI * 2, size, tick, dist: best.dist, head };
      st.stains.push(stain);
      while (st.stains.length > S.max) st.stains.shift();
      st.version++;
      break;
    }
  }
  return { stain };
}

// 수류탄이 터졌다 (at: 터진 자리, floor: 그 자리 바닥의 재질). 바닥과 담에 그을음을 남기고 파편과 흙덩이를 튀긴다.
// 그을음: 터진 자리 위 BLAST.scorch.from 에서 아래로 큰 것 하나, 둘레로 비스듬히 아래로 spatter 장을 쏴, 처음 닿는 면에
// 붙인다 (바닥이든 담이든. 네 모서리가 면 위가 아니면 붙이지 않는다, holeFits). 총알 구멍과 따로 세고 상한을 넘으면
// 오래된 것부터 지운다. 파편: 바닥 재질의 부스러기(IMPACT 의 chips) 색과 크기로, 총알 한 발보다 많고 오래 날아간다.
// 화면에만 있다: 판정과 sim 의 값은 바꾸지 않는다. 숫자와 까닭은 docs/화풍.md 2.5.
export function addBlastMarks(st, at, tick, boxes, floor = "dirt") {
  const B = BLAST.scorch;
  const D = BLAST.debris;
  const material = I[floor]?.chips ? floor : "dirt"; // 쇠 바닥에는 부스러기가 없다 (불꽃만 있다)
  const from = [at[0], at[1], at[2] + B.from];
  const rays = [{ dir: [0, 0, -1], size: B.size, k: 0 }];
  for (let i = 0; i < B.spatter; i++) {
    const a = hashAt(tick, at, 400 + i * 2) * Math.PI * 2;
    const down = -between(B.down, hashAt(tick, at, 401 + i * 2));
    rays.push({ dir: [Math.cos(a), Math.sin(a), down], size: between(B.spatterSize, hashAt(tick, at, 420 + i)), k: 1 + i });
  }
  for (const r of rays) {
    const l = Math.hypot(...r.dir);
    const dir = r.dir.map((v) => v / l);
    const to = [0, 1, 2].map((i) => from[i] + dir[i] * B.reach);
    let best = null;
    for (const box of segmentBoxes(boxes, from, to)) {
      const h = rayBox(from, dir, box, B.reach);
      if (h && (!best || h.dist < best.dist)) best = h;
    }
    const f = rayFloor(from, dir, B.reach);
    if (f && (!best || f.dist < best.dist)) best = f;
    if (!best) continue;
    const p = pointAt(from, dir, best.dist);
    const n = best.normal;
    if (!holeFits(boxes, p, n, r.size)) continue;
    st.scorches.push({ pos: p.map((v, i) => v + n[i] * B.lift), normal: n, rot: hashAt(tick, at, 440 + r.k) * Math.PI * 2, size: r.size, tick });
    while (st.scorches.length > B.max) st.scorches.shift();
    st.version++;
  }
  const C = I[material].chips;
  for (let i = 0; i < D.count; i++) {
    const k = 500 + i * 4;
    const up = between(D.up, hashAt(tick, at, k));
    const a = hashAt(tick, at, k + 1) * Math.PI * 2;
    const side = Math.sqrt(Math.max(0, 1 - up * up));
    const sp = between(D.speed, hashAt(tick, at, k + 2));
    const z = at[2] + 0.05;
    st.particles.push({
      type: "chip", material, born: tick,
      x: at[0], y: at[1], z, px: at[0], py: at[1], pz: z,
      vx: side * Math.cos(a) * sp, vy: side * Math.sin(a) * sp, vz: up * sp,
      ticks: D.ticks,
      size: between(C.size, hashAt(tick, at, k + 3)) * D.size,
      length: C.length ?? 1,
      rot: hashAt(tick, at, k + 2) * Math.PI * 2,
      spin: (hashAt(tick, at, k + 3) - 0.5) * 40,
    });
  }
  while (st.particles.length > I.particles.max) st.particles.shift();
  return { scorches: st.scorches.length, debris: D.count, material };
}

// 면에서 바깥쪽으로 퍼지는 방향 (spread 가 클수록 면을 따라 넓게)
function scatter(n, tick, p, k, spread) {
  const [u, v] = faceAxes(n);
  const a = hashAt(tick, p, k) * Math.PI * 2;
  const r = spread * Math.sqrt(hashAt(tick, p, k + 1));
  const d = [0, 1, 2].map((i) => n[i] + (u[i] * Math.cos(a) + v[i] * Math.sin(a)) * r);
  const l = Math.hypot(...d);
  return d.map((x) => x / l);
}

function spawnParticles(st, material, p, n, tick, opts = {}) {
  const M = I[material];
  const many = opts.many ?? 1;
  const spreadOf = (s) => opts.spread ?? s;
  const push = (q) => st.particles.push({ material, born: tick, px: q.x, py: q.y, pz: q.z, ...q });
  let k = 10;
  if (M.dust) {
    for (let i = 0; i < Math.round(M.dust.count * many); i++, k += 3) {
      const d = scatter(n, tick, p, k, spreadOf(0.6));
      push({ type: "dust", x: p[0] + n[0] * 0.02, y: p[1] + n[1] * 0.02, z: p[2] + n[2] * 0.02, vx: d[0] * M.dust.speed, vy: d[1] * M.dust.speed, vz: d[2] * M.dust.speed, ticks: M.dust.ticks, size: M.dust.size, rot: hashAt(tick, p, k + 2) * Math.PI * 2 });
    }
  }
  if (M.chips) {
    for (let i = 0; i < Math.round(M.chips.count * many); i++, k += 4) {
      const d = scatter(n, tick, p, k, spreadOf(1.1));
      const sp = between(M.chips.speed, hashAt(tick, p, k + 2));
      push({ type: "chip", x: p[0], y: p[1], z: p[2], vx: d[0] * sp, vy: d[1] * sp, vz: d[2] * sp + 0.6, ticks: M.chips.ticks, size: between(M.chips.size, hashAt(tick, p, k + 3)), length: M.chips.length ?? 1, rot: hashAt(tick, p, k + 1) * Math.PI * 2, spin: (hashAt(tick, p, k + 2) - 0.5) * 40 });
    }
  }
  if (M.sparks) {
    for (let i = 0; i < M.sparks.count; i++, k += 4) {
      const d = scatter(n, tick, p, k, 1.4);
      const sp = between(M.sparks.speed, hashAt(tick, p, k + 2));
      push({ type: "spark", x: p[0], y: p[1], z: p[2], vx: d[0] * sp, vy: d[1] * sp, vz: d[2] * sp, ticks: Math.round(between(M.sparks.ticks, hashAt(tick, p, k + 3))), length: M.sparks.length });
    }
  }
  // 먼지 상한, 전체 상한 (오래된 것부터)
  let dust = st.particles.filter((q) => q.type === "dust").length;
  while (dust > I.particles.dustMax) {
    st.particles.splice(st.particles.findIndex((q) => q.type === "dust"), 1);
    dust--;
  }
  while (st.particles.length > I.particles.max) st.particles.shift();
}

// 한 틱 넘긴다: 튀는 것을 날리고(부스러기와 불꽃은 떨어지고, 먼지는 느려진다) 시간이 다 된 것을 지운다
export function stepImpacts(st, tick) {
  const dt = TICK_SECONDS;
  for (const q of st.particles) {
    q.px = q.x;
    q.py = q.y;
    q.pz = q.z;
    if (q.type === "dust") {
      q.vx *= 0.9;
      q.vy *= 0.9;
      q.vz = q.vz * 0.9 + 0.01;
    } else {
      q.vz -= I.particles.gravity * dt * (q.type === "spark" ? 0.5 : 1);
      // 재료마다 공기 저항 (피 안개의 조각, config.js 의 chips.drag)
      const drag = q.type === "chip" ? I[q.material].chips?.drag : null;
      if (drag) {
        q.vx *= drag;
        q.vy *= drag;
        q.vz *= drag;
      }
    }
    q.x += q.vx * dt;
    q.y += q.vy * dt;
    q.z = Math.max(0.002, q.z + q.vz * dt);
  }
  st.particles = st.particles.filter((q) => tick - q.born < q.ticks);
}

// 그릴 때: 튀는 것 하나의 자리, 나이(0~1), 크기
export function particleAt(q, alpha, tickNow) {
  const age = (tickNow - q.born) / q.ticks;
  if (age < 0 || age >= 1) return null;
  const lerp = (a, b) => a + (b - a) * alpha;
  const pos = [lerp(q.px, q.x), lerp(q.py, q.y), lerp(q.pz, q.z)];
  const size = q.type === "dust" ? q.size[0] + (q.size[1] - q.size[0]) * Math.sqrt(age) : q.size ?? 0;
  return { pos, age, size, vel: [q.vx, q.vy, q.vz] };
}
