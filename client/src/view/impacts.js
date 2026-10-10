// 맞은 자리의 흔적 계산: 총알 구멍(맞은 면에 그 방향대로 붙는다)과 재질마다 튀는 것(돌과 회벽은 회색 먼지와 부스러기,
// 나무는 갈색 조각, 쇠는 노란 불꽃). three.js 없이 계산만 한다 (그리기는 view/effects.js). 숫자는 config.js 의 IMPACT.
//
// 재질: sim 의 맞은 일(hit.material)에 실려 온다. 충돌 상자가 평면도(maps/*.json 의 materials)에서 받은 값이다.
// 구멍은 네 모서리가 모두 면 위(어느 상자 안이나 바닥 아래)에 있을 때만 붙인다. 면 가장자리에 걸쳐 허공에 뜨지 않게.
// 화면에만 있다: 판정과 sim 의 값은 바꾸지 않는다. 게임 시계로 흐르고, 흩어지는 방향은 맞은 틱과 자리로 정해 늘 같다.
// 개수 상한: 구멍 IMPACT.holes.max, 튀는 것 IMPACT.particles.max (먼지는 dustMax). 넘으면 가장 오래된 것부터 지운다.
// 좌표: 평면도 (x 동쪽, y 북쪽, z 위, m).

import { IMPACT, TICK_SECONDS } from "../config.js";

const I = IMPACT;
const EPS = 0.003;

export function hashAt(tick, p, k) {
  const x = Math.sin(tick * 12.9898 + p[0] * 78.233 + p[1] * 37.719 + p[2] * 11.13 + k * 4.581) * 43758.5453;
  return x - Math.floor(x);
}

export function createImpacts() {
  return { holes: [], particles: [], version: 0 };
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
    if (!boxes.some((bx) => inBox(c, bx))) return false;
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

// 면에서 바깥쪽으로 퍼지는 방향 (spread 가 클수록 면을 따라 넓게)
function scatter(n, tick, p, k, spread) {
  const [u, v] = faceAxes(n);
  const a = hashAt(tick, p, k) * Math.PI * 2;
  const r = spread * Math.sqrt(hashAt(tick, p, k + 1));
  const d = [0, 1, 2].map((i) => n[i] + (u[i] * Math.cos(a) + v[i] * Math.sin(a)) * r);
  const l = Math.hypot(...d);
  return d.map((x) => x / l);
}

const between = ([a, b], t) => a + (b - a) * t;

function spawnParticles(st, material, p, n, tick) {
  const M = I[material];
  const push = (q) => st.particles.push({ material, born: tick, px: q.x, py: q.y, pz: q.z, ...q });
  let k = 10;
  if (M.dust) {
    for (let i = 0; i < M.dust.count; i++, k += 3) {
      const d = scatter(n, tick, p, k, 0.6);
      push({ type: "dust", x: p[0] + n[0] * 0.02, y: p[1] + n[1] * 0.02, z: p[2] + n[2] * 0.02, vx: d[0] * M.dust.speed, vy: d[1] * M.dust.speed, vz: d[2] * M.dust.speed, ticks: M.dust.ticks, size: M.dust.size, rot: hashAt(tick, p, k + 2) * Math.PI * 2 });
    }
  }
  if (M.chips) {
    for (let i = 0; i < M.chips.count; i++, k += 4) {
      const d = scatter(n, tick, p, k, 1.1);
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
