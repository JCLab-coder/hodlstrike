// 세운 맵 그림(glb)의 면을 칸(voxel)으로 바꿔 두고 묻는 바탕. 충돌 검사(mapsolid.mjs)와
// 걸어 다니기 검사(mapwalk.mjs)가 함께 쓴다.
//
// 왜 '속이 찬 곳' 이 아니라 '면' 을 세는가: 세운 맵은 조각을 늘어놓고 겹쳐 놓은 것이라 닫힌 덩어리가 아니다
// (조각마다 보이지 않는 쪽 면이 없고, 천막은 두께 없는 한 겹이다). 아래위로 선을 그어 지나는 면의 수를 세는 방법은
// 닫힌 덩어리에서만 맞는다. 그래서 '그 칸에 눈에 보이는 면이 있는가' 를 센다. 몸과 탄을 막는 것은 면이고,
// 충돌 상자도 결국 그 면을 대신하는 것이라 이쪽이 묻고 싶은 것에 더 가깝다.

import { readFileSync } from "node:fs";

// ------------------------------------------------------------ glb 읽기

export function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("glb 가 아니다");
  let at = 12;
  let json = null;
  let bin = null;
  while (at < buf.length) {
    const len = buf.readUInt32LE(at);
    const type = buf.readUInt32LE(at + 4);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data));
    if (type === 0x004e4942) bin = data;
    at += 8 + len + ((4 - (len % 4)) % 4);
  }
  return { json, bin };
}

const TYPE_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };

export function readAccessor(g, bin, i) {
  const acc = g.accessors[i];
  const [Arr, size] = COMP[acc.componentType];
  const n = TYPE_SIZE[acc.type];
  const view = g.bufferViews[acc.bufferView];
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = view.byteStride ?? size * n;
  const out = new Float64Array(acc.count * n);
  for (let k = 0; k < acc.count; k++) {
    const a = new Arr(bin.buffer, bin.byteOffset + base + k * stride, n);
    for (let c = 0; c < n; c++) out[k * n + c] = a[c];
  }
  return out;
}

function mul(a, b) {
  const o = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
    let v = 0;
    for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = v;
  }
  return o;
}

function nodeMatrix(n) {
  if (n.matrix) return Float64Array.from(n.matrix);
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  const [qx, qy, qz, qw] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const r = [
    1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw),
    2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw),
    2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy),
  ];
  return Float64Array.from([
    r[0] * sx, r[1] * sx, r[2] * sx, 0, r[3] * sy, r[4] * sy, r[5] * sy, 0,
    r[6] * sz, r[7] * sz, r[8] * sz, 0, tx, ty, tz, 1,
  ]);
}

/** glb 의 삼각형을 모두 평면도 좌표(x 동, y 북, z 위, 미터)로 돌려준다. glTF 는 y 가 위라 되돌린다.
 *  withNames 를 주면 삼각형마다 재질 이름도 함께 돌려준다 (어긋난 곳이 무엇인지 말하려고. 맵은 구울 때
 *  메시 하나로 합치므로 메시 이름은 하나뿐이고, 재질 이름이 조각을 가리키는 가장 좁은 이름이다). */
export function trianglesOf(path, withNames = false) {
  const { json: g, bin } = readGlb(path);
  const tris = [];
  const owner = [];
  const walk = (idx, parent) => {
    const n = g.nodes[idx];
    const m = mul(parent, nodeMatrix(n));
    if (n.mesh !== undefined) {
      for (const prim of g.meshes[n.mesh].primitives) {
        const name = (prim.material !== undefined ? g.materials[prim.material].name : null) ?? g.meshes[n.mesh].name ?? "?";
        const pos = readAccessor(g, bin, prim.attributes.POSITION);
        const idxs = prim.indices !== undefined ? readAccessor(g, bin, prim.indices) : null;
        const count = idxs ? idxs.length : pos.length / 3;
        const at = (k) => {
          const v = (idxs ? idxs[k] : k) * 3;
          const x = pos[v], y = pos[v + 1], z = pos[v + 2];
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          return [wx, -wz, wy]; // glTF(y 위) -> 평면도(z 위)
        };
        for (let k = 0; k + 2 < count; k += 3) {
          tris.push([at(k), at(k + 1), at(k + 2)]);
          if (withNames) owner.push(name);
        }
      }
    }
    for (const c of n.children ?? []) walk(c, m);
  };
  const eye = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  for (const r of g.scenes[g.scene ?? 0].nodes) walk(r, eye);
  return withNames ? { tris, owner } : tris;
}

// ------------------------------------------------------------ 면을 칸으로

/** 삼각형을 칸(기본 0.1m)에 찍는다. 삼각형마다 칸 반쪽 간격으로 점을 흩어 그 점이 든 칸을 켠다.
 *  돌려주는 것: { cell, nx, ny, nz, grid(켜진 칸), kind(칸마다 재질 번호), kinds(재질 이름들), list(켜진 칸 번호) } */
export function voxelize(tris, { cell = 0.1, size, zMax = 12, owner = null } = {}) {
  const [W, H] = size;
  const nx = Math.ceil(W / cell);
  const ny = Math.ceil(H / cell);
  const nz = Math.ceil(zMax / cell);
  const grid = new Uint8Array(nx * ny * nz);
  const kind = owner ? new Uint8Array(nx * ny * nz) : null;
  const kinds = [];
  const kindId = new Map();
  const list = [];
  const step = cell / 2;
  const mark = (x, y, z, kid) => {
    const i = Math.floor(x / cell);
    const j = Math.floor(y / cell);
    const k = Math.floor(z / cell);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return;
    const n = (k * ny + j) * nx + i;
    if (grid[n]) return;
    grid[n] = 1;
    if (kind) kind[n] = kid;
    list.push(n);
  };
  for (let t = 0; t < tris.length; t++) {
    const [a, b, c] = tris[t];
    let kid = 0;
    if (owner) {
      const name = owner[t];
      if (!kindId.has(name)) {
        kindId.set(name, kinds.length + 1);
        kinds.push(name);
      }
      kid = kindId.get(name);
    }
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nu = Math.max(1, Math.ceil(Math.hypot(...u) / step));
    const nv = Math.max(1, Math.ceil(Math.hypot(...v) / step));
    for (let i = 0; i <= nu; i++) {
      const s = i / nu;
      const jm = Math.floor((1 - s) * nv);
      for (let j = 0; j <= jm; j++) {
        const r = j / nv;
        mark(a[0] + u[0] * s + v[0] * r, a[1] + u[1] * s + v[1] * r, a[2] + u[2] * s + v[2] * r, kid);
      }
    }
  }
  return { cell, nx, ny, nz, grid, kind, kinds, list };
}

export function voxOn(V, x, y, z) {
  const i = Math.floor(x / V.cell);
  const j = Math.floor(y / V.cell);
  const k = Math.floor(z / V.cell);
  if (i < 0 || j < 0 || k < 0 || i >= V.nx || j >= V.ny || k >= V.nz) return false;
  return V.grid[(k * V.ny + j) * V.nx + i] === 1;
}

/** (x, y, z) 에서 칸 r 개 안에 그림의 면이 있는지 */
export function voxNear(V, x, y, z, r = 1) {
  const i0 = Math.floor(x / V.cell);
  const j0 = Math.floor(y / V.cell);
  const k0 = Math.floor(z / V.cell);
  for (let k = k0 - r; k <= k0 + r; k++) {
    if (k < 0 || k >= V.nz) continue;
    for (let j = j0 - r; j <= j0 + r; j++) {
      if (j < 0 || j >= V.ny) continue;
      for (let i = i0 - r; i <= i0 + r; i++) {
        if (i < 0 || i >= V.nx) continue;
        if (V.grid[(k * V.ny + j) * V.nx + i] === 1) return true;
      }
    }
  }
  return false;
}

/** 칸 번호를 가운데 자리로 */
export function voxCenter(V, n) {
  const i = n % V.nx;
  const j = Math.floor(n / V.nx) % V.ny;
  const k = Math.floor(n / (V.nx * V.ny));
  return [(i + 0.5) * V.cell, (j + 0.5) * V.cell, (k + 0.5) * V.cell];
}

/** 기둥(가운데 x, y, 반지름 r, 높이 z0~z1) 안에 그림의 면이 있으면 그 자리 (없으면 null).
 *  걸어 다니기 검사에서 '몸이 보이는 담 안에 들어갔다' 를 잡는 데 쓴다 */
export function voxInBody(V, x, y, r, z0, z1) {
  const c = V.cell;
  for (let k = Math.floor(z0 / c); k <= Math.floor((z1 - 1e-6) / c); k++) {
    if (k < 0 || k >= V.nz) continue;
    for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) {
      if (j < 0 || j >= V.ny) continue;
      for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++) {
        if (i < 0 || i >= V.nx) continue;
        if (V.grid[(k * V.ny + j) * V.nx + i] !== 1) continue;
        const cx = (i + 0.5) * c;
        const cy = (j + 0.5) * c;
        if (Math.hypot(cx - x, cy - y) <= r) return [cx, cy, (k + 0.5) * c, V.kinds[(V.kind?.[(k * V.ny + j) * V.nx + i] ?? 0) - 1] ?? "?"];
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ 충돌 상자 쪽

const BUCKET = 2; // 상자를 모아 두는 칸 (m)

/** 충돌 상자를 칸마다 모아 둔다 */
export function makeBoxIndex(boxes, grow = 0) {
  const buckets = new Map();
  boxes.forEach((b, n) => {
    const reach = Math.hypot(b.hx, b.hy) + grow;
    for (let bi = Math.floor((b.cx - reach) / BUCKET); bi <= Math.floor((b.cx + reach) / BUCKET); bi++) {
      for (let bj = Math.floor((b.cy - reach) / BUCKET); bj <= Math.floor((b.cy + reach) / BUCKET); bj++) {
        const k = bi * 8192 + bj;
        let list = buckets.get(k);
        if (!list) buckets.set(k, (list = []));
        list.push(n);
      }
    }
  });
  return { boxes, buckets, grow };
}

/** (x, y, z) 가 충돌 상자 안인지 (grow 만큼 넉넉히 키워서). 든 상자를 돌려준다 (없으면 null) */
export function boxAt(index, x, y, z, grow = 0) {
  const list = index.buckets.get(Math.floor(x / BUCKET) * 8192 + Math.floor(y / BUCKET));
  if (!list) return null;
  for (const n of list) {
    const b = index.boxes[n];
    if (z < b.zMin - grow || z > b.zMax + grow) continue;
    const cos = Math.cos(-(b.yaw ?? 0));
    const sin = Math.sin(-(b.yaw ?? 0));
    const dx = x - b.cx;
    const dy = y - b.cy;
    if (Math.abs(dx * cos - dy * sin) <= b.hx + grow && Math.abs(dx * sin + dy * cos) <= b.hy + grow) return b;
  }
  return null;
}

/** 충돌 상자의 겉면에 칸 반쪽 간격으로 점을 흩어, 점마다 fn(x, y, z, 상자, 바깥쪽 자리) 를 부른다 */
export function boxSurface(boxes, cell, fn) {
  const step = cell / 2;
  for (const b of boxes) {
    const cos = Math.cos(b.yaw ?? 0);
    const sin = Math.sin(b.yaw ?? 0);
    const world = (lx, ly, z) => [b.cx + lx * cos - ly * sin, b.cy + lx * sin + ly * cos, z];
    const zs = [b.zMin, b.zMax];
    const nx = Math.max(1, Math.ceil((2 * b.hx) / step));
    const ny = Math.max(1, Math.ceil((2 * b.hy) / step));
    const nz = Math.max(1, Math.ceil((b.zMax - b.zMin) / step));
    // 아래위 면
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j <= ny; j++) {
        const lx = -b.hx + (2 * b.hx * i) / nx;
        const ly = -b.hy + (2 * b.hy * j) / ny;
        for (const [z, out] of [[zs[0], -1], [zs[1], 1]]) {
          const p = world(lx, ly, z);
          fn(p[0], p[1], z, b, [p[0], p[1], z + out * cell]);
        }
      }
    }
    // 옆 네 면
    for (let i = 0; i <= nx; i++) {
      const lx = -b.hx + (2 * b.hx * i) / nx;
      for (let k = 0; k <= nz; k++) {
        const z = b.zMin + ((b.zMax - b.zMin) * k) / nz;
        for (const s of [-1, 1]) {
          const p = world(lx, s * b.hy, z);
          const o = world(lx, s * (b.hy + cell), z);
          fn(p[0], p[1], z, b, o);
        }
      }
    }
    for (let j = 0; j <= ny; j++) {
      const ly = -b.hy + (2 * b.hy * j) / ny;
      for (let k = 0; k <= nz; k++) {
        const z = b.zMin + ((b.zMax - b.zMin) * k) / nz;
        for (const s of [-1, 1]) {
          const p = world(s * b.hx, ly, z);
          const o = world(s * (b.hx + cell), ly, z);
          fn(p[0], p[1], z, b, o);
        }
      }
    }
  }
}
