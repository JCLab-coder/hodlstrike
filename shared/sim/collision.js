// 평면도(maps/*.json)로 충돌 상자를 만든다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위, 단위 m.
// 상자는 { cx, cy, hx, hy, yaw, zMin, zMax, material, part } 로, 가운데와 반 크기, 위에서 본 회전, 겉 재질,
// 그리고 무엇을 대신하는 상자인지(part, 충돌 검사가 어긋난 것을 이름으로 말하는 데 쓴다)다.
// 재질(stone, wood, metal, dirt, tile)은 평면도의 materials 표를 따른다: 종류마다 기본값, 항목에 material 이 있으면 그것.
// 맞은 자리의 흔적과 소리, 발소리가 쓴다 (판정과 움직임에는 상관없다). 바닥은 구역마다 다르므로 floorMaterialAt 로 묻는다.
//
// 그림과 같은 것을 만든다 (기획서 2-2-6): 맵 그림(blender/build_byeotgol.py)이 평면도를 읽어 놓는 조각은
// 여기에서도 같은 규칙으로 놓는다. 담과 문, 상자뿐 아니라 모서리 기둥, 갓돌, 담 아래 띠, 층 사이 띠, 문 위 차양과 간판,
// 전깃줄, 평평한 지붕과 그 위 소품, 골목 지붕과 천막, 아치까지다. 그림에는 있는데 충돌에 없으면 '보이는데 지나가는 것'
// 이 되고, 거꾸로면 '안 보이는데 막히는 것' 이 된다. 두 쪽이 같은지는 harness/mapsolid.mjs 가 잰다 (docs/맵.md 3.12).
// 담 두께 안에 들어가거나 담 밖으로 봐 주는 틈(0.1m)보다 덜 내미는 것(창과 덧문, 담 아래 띠, 층 사이 띠, 창턱, 문 위 들보)은
// 담 상자가 대신한다. 갓돌도 담 두께보다 5cm 씩만 내밀어, 담 상자를 갓돌 꼭대기까지 늘려 하나로 둔다.
//
// 상자가 수천 개라 모두 훑으면 한 틱에도 몇 만 번을 재게 된다. 그래서 2m 칸마다 그 칸에 걸치는 상자를 모아 두고
// (boxes.grid), 몸이나 광선 가까이의 상자만 골라 쓴다 (nearBoxes, rayBoxList). 고르는 것은 '걸릴 수 있는 것' 보다
// 늘 넉넉하고 번호 차례도 그대로라, 모두 훑던 때와 결과가 똑같다.

import * as dm from "./dmath.js";

// 평면도의 재질 기본값 (materials 표가 없는 평면도는 모두 돌)
export function materialDefaults(plan) {
  return { wall: "stone", floor: "stone", crate: "wood", door: "metal", ...(plan.materials?.default ?? {}) };
}

// 조각의 충돌 치수. 평면도의 collision 에 있으면 그것을 쓴다 (없는 평면도는 첫 블록처럼 담과 문, 상자만 있다).
// Kenney 문틀 조각(wall-doorway-square)을 잰 값이 기본값이다.
const SHAPE = {
  wallThick: 0.1,
  doorThick: 0.2,
  doorHalfWidth: 0.45,
  doorHeight: 2.1,
  capThick: 0.2,
  capHeight: 0.0, // 평면도에 갓돌이 없으면 담만
  cornerSize: 0.0, // 모서리 기둥이 없으면 0
};

export function buildColliders(plan) {
  const boxes = [];
  const S = plan.module;
  const C = { ...SHAPE, ...(plan.collision ?? {}) };
  const rowH = plan.rowHeight ?? plan.wallHeight;
  const mat = materialDefaults(plan);
  const dec = plan.decor ?? {};
  const [W, H] = plan.size;

  const add = (part, cx, cy, hx, hy, zMin, zMax, material = mat.wall, yaw = 0) =>
    boxes.push({ cx, cy, hx, hy, yaw, zMin, zMax, material, part });

  // ---- 평면도 읽기 (blender/build_byeotgol.py 의 plan_helpers 와 같은 규칙)
  const inRect = (x, y, r) => x > r[0] && y > r[1] && x < r[2] && y < r[3];
  // 배치의 글자: '#' 덩어리, '.' 바깥 길, 'o' 1층 실내 (docs/맵.md 3.15). 맵 밖은 덩어리로 친다
  const charAt = (x, y) => {
    if (!plan.layout) return ".";
    if (x < 0 || y < 0 || x > W || y > H) return "#";
    return plan.layout[Math.floor((H - y) / S)]?.[Math.floor(x / S)] ?? "#";
  };
  const inBlock = (x, y) => charAt(x, y) !== "."; // 건물 쪽 (덩어리와 실내). 담 높이와 층 수, 지붕을 고르는 쪽
  const rowsAt = (x, y) => (plan.heights ?? []).find((h) => inRect(x, y, h.rect))?.rows ?? plan.wallRows ?? 1;
  // 담 한 칸의 꼭대기: 그 담이 둘러싼 덩어리의 층 수 x 층 높이 (층이 없는 평면도는 wallHeight 하나)
  const wallTop = (bx, by) => (plan.heights || plan.wallRows ? rowsAt(bx, by) * rowH : plan.wallHeight);

  const doors = new Map((plan.doors ?? []).map((d) => [key(d.at), d]));
  // 뚫린 창은 { at: [x, y] } 로 적은 것만이다 (docs/맵.md 3.15). 첫 블록(시험장)의 windows 는 좌표만 적은
  // 옛 형식이고 담 표면의 장식이라 담을 뚫지 않는다
  const windows = new Map((plan.windows ?? []).filter((w) => Array.isArray(w?.at)).map((w) => [key(w.at), w]));

  // ---- 담, 문틀과 문짝, 갓돌, 창과 띠 (담 두께 안이나 봐 주는 틈 안의 것은 담 상자가 대신한다)
  const corners = new Map(); // 담이 꺾이는 점마다 가장 높은 담의 층 수
  for (const wall of plan.walls) {
    const [ax, ay] = wall.from;
    const [bx, by] = wall.to;
    const length = dm.hypot(bx - ax, by - ay);
    const dx = (bx - ax) / length;
    const dy = (by - ay) / length;
    const alongX = Math.abs(dx) > 0.5;
    const count = Math.round(length / S);
    const wallMaterial = wall.material ?? mat.wall;
    let top = 0;

    for (let i = 0; i < count; i++) {
      const cx = ax + dx * (S * i + S / 2);
      const cy = ay + dy * (S * i + S / 2);
      // 담 양쪽 반 칸 안쪽 가운데에서 덩어리 쪽을 찾는다 (그 덩어리의 층 수가 이 담의 높이다)
      const sides = [[cx - dy * 0.5, cy + dx * 0.5], [cx + dy * 0.5, cy - dx * 0.5]];
      // 담 높이는 덩어리 쪽에서 읽고(덩어리가 없으면 실내 쪽), 장식은 열린 쪽을 향한다(바깥 길이 없으면 실내 쪽)
      const block = sides.find((p) => charAt(p[0], p[1]) === "#") ?? sides.find((p) => charAt(p[0], p[1]) === "o") ?? sides[0];
      const open = sides.find((p) => charAt(p[0], p[1]) === ".") ?? sides.find((p) => charAt(p[0], p[1]) === "o") ?? sides[0];
      const out = [(open[0] - cx) * 2, (open[1] - cy) * 2]; // 열린 쪽 단위 벡터
      const height = wallTop(block[0], block[1]);
      top = Math.max(top, height);
      const door = doors.get(key([cx, cy]));
      const win = windows.get(key([cx, cy]));
      // 담 방향으로 [from, to] 구간, 가로지르는 두께 thickness 인 상자 (across 는 길 쪽으로 옮기는 거리)
      const piece = (part, from, to, thickness, zMin, zMax, material = wallMaterial, across = 0) => {
        const mid = (from + to) / 2;
        const half = (to - from) / 2;
        add(part,
          cx + (alongX ? mid : 0) + out[0] * across,
          cy + (alongX ? 0 : mid) + out[1] * across,
          alongX ? half : thickness / 2,
          alongX ? thickness / 2 : half,
          zMin, zMax, material);
      };

      if (door) {
        // 문틀(담의 재질)과, 닫힌 문이면 구멍을 막는 문짝(문의 재질). 문짝은 문틀과 같은 두께로 둔다.
        // 'indoor' 는 실내 출입구라 구멍이 더 넓고 높고 문짝이 없다 (docs/맵.md 3.15).
        // 첫 블록(시험장)의 'open' 은 문짝만 없는 여느 폭의 문이라 그대로 둔다
        const half = door.kind === "indoor" ? C.openHalfWidth : C.doorHalfWidth;
        const tall = door.kind === "indoor" ? C.openHeight : C.doorHeight;
        piece("문틀", -S / 2, -half, C.doorThick, 0, height + C.capHeight);
        piece("문틀", half, S / 2, C.doorThick, 0, height + C.capHeight);
        piece("문틀", -half, half, C.doorThick, tall, height + C.capHeight);
        if (door.kind === "closed") piece("문짝", -half, half, C.doorThick, 0, tall, door.material ?? mat.door);
        // 문 위 차양과 간판 (담 밖으로 많이 내민다)
        if (dec.gate) {
          const g = dec.gate;
          piece("차양", -0.8, 0.8, g.awningOut, g.awningZ, g.awningZ + 0.08, wallMaterial, g.awningOut / 2);
        }
        if (dec.sign) {
          const sg = dec.sign;
          piece("간판", -sg.size[0] / 2, sg.size[0] / 2, 0.08, sg.z, sg.z + sg.size[1], wallMaterial, sg.out);
        }
      } else if (win && dec.window) {
        // 뚫린 창: 창턱 아래, 창 위, 창 좌우 네 토막. 시야와 총알은 구멍을 지나고 몸은 지나가지 못한다
        const wn = dec.window;
        const half = wn.width / 2;
        const top2 = wn.sill + wn.height;
        piece("창 아래", -S / 2, S / 2, C.windowThick, 0, wn.sill);
        piece("창 위", -S / 2, S / 2, C.windowThick, top2, height + C.capHeight);
        piece("창 옆", -S / 2, -half, C.windowThick, wn.sill, top2);
        piece("창 옆", half, S / 2, C.windowThick, wn.sill, top2);
      } else {
        piece("담", -S / 2, S / 2, C.wallThick, 0, height + C.capHeight);
      }
    }
    for (const p of [wall.from, wall.to]) {
      const k = key(p);
      corners.set(k, Math.max(corners.get(k) ?? 0, top));
    }
  }

  // ---- 모서리 기둥: 담이 꺾이는 점마다, 그 점에 모이는 담 가운데 가장 높은 것까지
  if (C.cornerSize > 0) {
    for (const [k, height] of corners) {
      const [cx, cy] = k.split(",").map((v) => Number(v) / 1000);
      add("모서리", cx, cy, C.cornerSize / 2, C.cornerSize / 2, 0, height);
    }
  }

  // ---- 평평한 지붕과 그 위 소품: 건물 덩어리 칸을 네모로 묶어 한 장씩 (build_byeotgol.py 와 같은 차례로 묶는다)
  if (dec.roof && plan.layout) {
    const rf = dec.roof;
    const rp = dec.roofProp;
    const rowsGrid = new Map();
    plan.layout.forEach((line, r) => {
      [...line].forEach((ch, c) => {
        if (ch !== ".") rowsGrid.set(c * 4096 + r, rowsAt(c * S + S / 2, H - r * S - S / 2));
      });
    });
    const done = new Set();
    let slabs = 0;
    for (let r = 0; r < plan.layout.length; r++) {
      for (let c = 0; c < plan.layout[r].length; c++) {
        const k0 = c * 4096 + r;
        if (done.has(k0) || !rowsGrid.has(k0)) continue;
        const k = rowsGrid.get(k0);
        const has = (i, j) => rowsGrid.has((c + i) * 4096 + (r + j)) && !done.has((c + i) * 4096 + (r + j)) && rowsGrid.get((c + i) * 4096 + (r + j)) === k;
        let w2 = 0;
        while (has(w2, 0)) w2++;
        let h2 = 0;
        while (Array.from({ length: w2 }, (_, i) => has(i, h2)).every(Boolean)) h2++;
        for (let i = 0; i < w2; i++) for (let j = 0; j < h2; j++) done.add((c + i) * 4096 + (r + j));
        const x0 = c * S;
        const x1 = (c + w2) * S;
        const y1 = H - r * S;
        const y0 = H - (r + h2) * S;
        const topZ = k * rowH - rf.drop;
        add("지붕", (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, topZ - rf.thick, topZ);
        slabs++;
        if (rp && slabs % rp.every === 0 && x1 - x0 >= 4 && y1 - y0 >= 4) {
          // 드럼통(열 모서리 기둥)은 가로세로로 놓은 상자 둘로 (docs/맵.md 3.12)
          const dr = C.drum ?? { radius: 0.3, height: 0.9, in: 1.2 };
          const inner = dr.radius / Math.SQRT2;
          add("지붕소품", x0 + dr.in, y0 + dr.in, dr.radius, inner, topZ, topZ + dr.height);
          add("지붕소품", x0 + dr.in, y0 + dr.in, inner, dr.radius, topZ, topZ + dr.height);
          const tk = C.tank ?? { size: [1.6, 1.0, 0.9], in: 1.4 };
          add("지붕소품", x1 - tk.in, y1 - tk.in, tk.size[0] / 2, tk.size[1] / 2, topZ, topZ + tk.size[2]);
        }
      }
    }
  }

  // ---- 실내 천장: 'o' 칸을 네모로 묶어 한 장씩 (지붕과 같은 차례로 묶는다, docs/맵.md 3.15).
  // 아랫면이 천장 높이이고 두께를 더하면 한 층이 된다. 그 위 층과 평평한 지붕은 따로 덮인다
  if (dec.ceiling && plan.layout) {
    const ce = dec.ceiling;
    const cells = new Set();
    plan.layout.forEach((line, r) => [...line].forEach((ch, c) => { if (ch === "o") cells.add(c * 4096 + r); }));
    const done = new Set();
    for (let r = 0; r < plan.layout.length; r++) {
      for (let c = 0; c < plan.layout[r].length; c++) {
        const k0 = c * 4096 + r;
        if (done.has(k0) || !cells.has(k0)) continue;
        const has = (i, j) => cells.has((c + i) * 4096 + (r + j)) && !done.has((c + i) * 4096 + (r + j));
        let w2 = 0;
        while (has(w2, 0)) w2++;
        let h2 = 0;
        while (Array.from({ length: w2 }, (_, i) => has(i, h2)).every(Boolean)) h2++;
        for (let i = 0; i < w2; i++) for (let j = 0; j < h2; j++) done.add((c + i) * 4096 + (r + j));
        const x0 = c * S;
        const x1 = (c + w2) * S;
        const y1 = H - r * S;
        const y0 = H - (r + h2) * S;
        add("천장", (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, ce.z, ce.z + ce.thick);
      }
    }
  }

  // ---- 전깃줄: 담 칸에서 길 건너 맞은쪽 담까지 (build_byeotgol.py 와 같은 규칙)
  if (dec.wire && plan.layout) {
    const wr = dec.wire;
    const seen = new Set();
    for (const wall of plan.walls) {
      const [ax, ay] = wall.from;
      const [bx, by] = wall.to;
      const length = dm.hypot(bx - ax, by - ay);
      const dx = (bx - ax) / length;
      const dy = (by - ay) / length;
      for (let i = 0; i < Math.round(length / S); i += wr.every) {
        const cx = ax + dx * (S * i + S / 2);
        const cy = ay + dy * (S * i + S / 2);
        const sides = [[cx - dy * 0.5, cy + dx * 0.5], [cx + dy * 0.5, cy - dx * 0.5]];
        const open = sides.find((p) => !inBlock(p[0], p[1]));
        if (!open) continue;
        const nx = (open[0] - cx) * 2;
        const ny = (open[1] - cy) * 2;
        let span = null;
        for (let d = 1; d <= Math.floor(wr.maxSpan / S); d++) {
          if (inBlock(cx + nx * S * d, cy + ny * S * d)) {
            span = S * d;
            break;
          }
        }
        if (span === null || span < wr.minSpan) continue;
        const ex = cx + nx * span;
        const ey = cy + ny * span;
        const k = [[round1(cx), round1(cy)], [round1(ex), round1(ey)]].sort().join("|");
        if (seen.has(k)) continue;
        seen.add(k);
        const z = Math.min(wallTop(cx - nx * 0.5, cy - ny * 0.5), wallTop(ex + nx * 0.5, ey + ny * 0.5)) - wr.drop;
        const len = Math.max(1.0, span - 0.7);
        const across = Math.abs(nx) > 0.5;
        add("전깃줄", (cx + ex) / 2, (cy + ey) / 2, across ? len / 2 : wr.thick / 2, across ? wr.thick / 2 : len / 2, z, z + wr.thick);
      }
    }
  }

  // ---- 골목 지붕과 천막: 지붕 구역의 칸마다 (평면도의 roofs)
  for (const rf of plan.roofs ?? []) {
    const [x0, y0, x1, y1] = rf.rect;
    for (let y = y0; y < y1; y += S) {
      for (let x = x0; x < x1; x += S) {
        const cx = x + S / 2;
        const cy = y + S / 2;
        if (rf.kind === "cloth") clothBoxes(add, C.roofCloth, cx, cy, S);
        else woodRoofBoxes(add, C.roofWood, cx, cy, S);
      }
    }
  }

  // ---- 아치: 폭이 두 칸 이하인 병목마다 (조각이 4m 를 가로지른다)
  if (C.arch) {
    for (const ch of plan.chokepoints ?? []) {
      const [ax, ay] = ch.from;
      const [bx, by] = ch.to;
      const width = dm.hypot(bx - ax, by - ay);
      if (width > 2 * S + 1e-6) continue;
      archBoxes(add, C.arch, (ax + bx) / 2, (ay + by) / 2, Math.abs(bx - ax) > Math.abs(by - ay));
    }
  }

  // ---- 상자
  for (const crate of plan.crates ?? []) {
    const half = crate.size / 2;
    const z = crate.z ?? 0;
    add("상자", crate.at[0], crate.at[1], half, half, z, z + crate.size, crate.material ?? mat.crate, ((crate.yaw ?? 0) * Math.PI) / 180);
  }

  // ---- 실내 소품: 기둥, 탁자, 자루 (평면도의 props, docs/맵.md 3.15)
  for (const pr of plan.props ?? []) {
    const spec = C.props?.[pr.kind];
    if (!spec?.boxes) continue;
    const yaw = ((pr.yaw ?? 0) * Math.PI) / 180;
    const cos = dm.cos(yaw);
    const sin = dm.sin(yaw);
    for (const [dx, dy, sx, sy, z0, z1] of spec.boxes) {
      add("소품", pr.at[0] + dx * cos - dy * sin, pr.at[1] + dx * sin + dy * cos, sx / 2, sy / 2, z0, z1, spec.material ?? mat.crate, yaw);
    }
  }

  // ---- 낮은 담 (평면도에 lowWalls 가 있으면)
  for (const lw of plan.lowWalls ?? []) {
    const [ax, ay] = lw.from;
    const [bx, by] = lw.to;
    const length = dm.hypot(bx - ax, by - ay);
    const dx = (bx - ax) / length;
    const dy = (by - ay) / length;
    const alongX = Math.abs(dx) > 0.5;
    add("낮은담", (ax + bx) / 2, (ay + by) / 2, alongX ? length / 2 : C.wallThick / 2, alongX ? C.wallThick / 2 : length / 2, 0, lw.height ?? 1.2, lw.material ?? mat.wall);
  }

  // ---- 차양: 담에 붙은 얇은 지붕 판 (첫 블록의 '지붕 아래' 자리, 2-17)
  for (const c of plan.canopies ?? []) {
    const [x0, y0, x1, y1] = c.rect;
    add("차양", (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, c.z, c.z + c.thickness, c.material ?? mat.wall);
  }

  boxes.floorMaterial = mat.floor;
  boxes.floors = plan.floors ?? [];
  indexBoxes(boxes);
  return boxes;
}

// ------------------------------------------------------------ 휜 조각을 네모 토막으로

/** (u, v) 에서 높이를 내는 휜 면을 네모 토막으로 바꾼다. 토막 안의 높이 너비가 tol 보다 크면 반으로 쪼갠다
 *  (docs/맵.md 3.12). emit(u0, u1, v0, v1, zLow, zHigh) */
function sheetBoxes(zAt, u0, u1, v0, v1, tol, minSize, emit) {
  let lo = Infinity;
  let hi = -Infinity;
  const N = 4;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const z = zAt(u0 + ((u1 - u0) * i) / N, v0 + ((v1 - v0) * j) / N);
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
  }
  const big = Math.max(u1 - u0, v1 - v0);
  if (hi - lo <= tol || big <= minSize) {
    emit(u0, u1, v0, v1, lo, hi);
    return;
  }
  if (u1 - u0 >= v1 - v0) {
    const m = (u0 + u1) / 2;
    sheetBoxes(zAt, u0, m, v0, v1, tol, minSize, emit);
    sheetBoxes(zAt, m, u1, v0, v1, tol, minSize, emit);
  } else {
    const m = (v0 + v1) / 2;
    sheetBoxes(zAt, u0, u1, v0, m, tol, minSize, emit);
    sheetBoxes(zAt, u0, u1, m, v1, tol, minSize, emit);
  }
}

/** 천막: 한쪽 담에서 맞은쪽 담으로 처지며 걸린 천 한 겹 (조각 awning 과 같은 꼴) */
function clothBoxes(add, P, cx, cy, S) {
  if (!P) return;
  const zAt = (lx, ly) => {
    const t = (lx + 1) / 2;
    const span = P.high - (P.high - P.low) * t - P.dip * dm.sin(Math.PI * t);
    const hang = lx <= -1 + 1e-9 || lx >= 1 - 1e-9 ? 0 : P.sag * Math.sqrt(dm.sin(Math.PI * t));
    return span - (hang * (1 - dm.cos(2 * Math.PI * P.scallops * (ly + 1) / 2))) / 2;
  };
  sheetBoxes(zAt, -1, 1, -1, 1, P.tol, P.minSize, (u0, u1, v0, v1, lo, hi) => {
    add("천막", cx + (u0 + u1) / 2, cy + (v0 + v1) / 2, (u1 - u0) / 2, (v1 - v0) / 2, lo - P.thick / 2, hi + P.thick / 2);
  });
}

/** 골목 나무 지붕: 담에서 담으로 건너지른 들보 둘과 그 위 살 지붕 (조각 arcade_roof 와 같은 꼴) */
function woodRoofBoxes(add, P, cx, cy, S) {
  if (!P) return;
  for (const y of P.beamAt) {
    add("골목지붕", cx, cy + y, S / 2, P.beamWidth / 2, P.beamZ, P.beamZ + P.beamHeight);
  }
  const pitch = S / P.slats;
  for (let i = 0; i < P.slats; i++) {
    const y = -S / 2 + pitch * (i + 0.5);
    add("골목지붕", cx, cy + y, S / 2, (pitch * (1 - P.open)) / 2, P.slatZ, P.slatZ + P.slatHeight);
  }
}

/** 아치: 병목을 가로지르는 돌 아치. 아래쪽이 휘어 있어 길이를 토막 내어 놓는다 (조각 arch 와 같은 꼴) */
function archBoxes(add, P, cx, cy, alongX) {
  const half = P.span / 2;
  // 조각은 n 토막의 꺾인 선이다. 그 선 위를 그대로 읽는다
  const prof = (u) => {
    const t = (u + half) / P.span;
    const i = Math.min(P.segments - 1, Math.max(0, Math.floor(t * P.segments)));
    const z0 = P.z + P.rise * dm.sin((Math.PI * i) / P.segments);
    const z1 = P.z + P.rise * dm.sin((Math.PI * (i + 1)) / P.segments);
    const f = t * P.segments - i;
    return z0 + (z1 - z0) * f;
  };
  sheetBoxes((u) => prof(u), -half, half, 0, 0, P.tol, P.minSize, (u0, u1, _v0, _v1, lo) => {
    const mid = (u0 + u1) / 2;
    const len = (u1 - u0) / 2;
    add("아치",
      cx + (alongX ? mid : 0), cy + (alongX ? 0 : mid),
      alongX ? len : P.thick / 2, alongX ? P.thick / 2 : len,
      lo, P.top);
  });
}

function key([x, y]) {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
}
const round1 = (v) => Math.round(v * 10) / 10;

// ------------------------------------------------------------ 바닥 재질

/** 발밑 재질: 상자 윗면(지붕, 상자)에 서 있으면 그 상자의 재질, 아니면 바닥 재질. 발소리가 쓴다 (기획서 2-2-6) */
export function groundMaterialAt(boxes, x, y, z, r) {
  if (z > 0.01) {
    for (const b of nearBoxes(boxes, x, y, r)) {
      if (Math.abs(b.zMax - z) < 0.05 && pushOutXY(x, y, r, b)) return b.material;
    }
  }
  return floorMaterialAt(boxes, x, y);
}

/** (x, y) 의 바닥 재질. 평면도의 floors 구역 안이면 그 재질, 밖이면 기본값 (기획서 2-2-6: 발소리와 맞은 흔적) */
export function floorMaterialAt(boxes, x, y) {
  let m = boxes.floorMaterial ?? "stone";
  for (const f of boxes.floors ?? []) {
    if (x > f.rect[0] && y > f.rect[1] && x < f.rect[2] && y < f.rect[3]) m = f.material;
  }
  return m;
}

// ------------------------------------------------------------ 상자 고르기 (2m 칸마다 모아 두기)

const GRID = 2; // 칸 (m)
const gkey = (i, j) => i * 8192 + j;
// 칸에 모아 둔 것은 상자 배열 밖에 둔다 (단위 시험이 sim 의 값인 상자 목록을 깊이 견준다)
const GRIDS = new WeakMap();

/** 상자를 2m 칸마다 모아 둔다. 상자를 더한 뒤에는 addCollider 를 쓴다 */
export function indexBoxes(boxes) {
  GRIDS.set(boxes, { cells: new Map(), mark: new Int32Array(boxes.length), gen: 0 });
  for (let n = 0; n < boxes.length; n++) putInGrid(boxes, n);
  return boxes;
}

function putInGrid(boxes, n) {
  const g = GRIDS.get(boxes);
  const b = boxes[n];
  const reach = dm.hypot(b.hx, b.hy);
  for (let i = Math.floor((b.cx - reach) / GRID); i <= Math.floor((b.cx + reach) / GRID); i++) {
    for (let j = Math.floor((b.cy - reach) / GRID); j <= Math.floor((b.cy + reach) / GRID); j++) {
      const k = gkey(i, j);
      let list = g.cells.get(k);
      if (!list) g.cells.set(k, (list = []));
      list.push(n);
    }
  }
}

/** 충돌 상자를 하나 더한다 (하네스의 시험 판, 시험용 끼임 자리) */
export function addCollider(boxes, box) {
  boxes.push(box);
  const g = GRIDS.get(boxes);
  if (g) {
    const mark = new Int32Array(boxes.length);
    mark.set(g.mark);
    g.mark = mark;
    putInGrid(boxes, boxes.length - 1);
  }
  return box;
}

// 고른 번호를 모은다. anyOrder 면 번호 차례로 늘어놓지 않는다 (가장 가까운 거리만 쓰는 곳, 차례가 결과를 바꾸지 않는다)
function collect(boxes, want, anyOrder = false) {
  const g = GRIDS.get(boxes);
  g.gen++;
  const out = [];
  for (const k of want) {
    const list = g.cells.get(k);
    if (!list) continue;
    for (const n of list) {
      if (g.mark[n] === g.gen) continue;
      g.mark[n] = g.gen;
      out.push(n);
    }
  }
  if (!anyOrder) out.sort((a, b) => a - b); // 번호 차례를 지킨다 (모두 훑던 때와 같은 결과를 내려고)
  return out.map((n) => boxes[n]);
}

/** (x, y) 에서 반지름 r 안에 걸릴 수 있는 상자들 (칸에 모아 두지 않았으면 모두) */
export function nearBoxes(boxes, x, y, r) {
  if (!GRIDS.has(boxes)) return boxes;
  const want = [];
  for (let i = Math.floor((x - r) / GRID); i <= Math.floor((x + r) / GRID); i++) {
    for (let j = Math.floor((y - r) / GRID); j <= Math.floor((y + r) / GRID); j++) want.push(gkey(i, j));
  }
  return collect(boxes, want);
}

/** origin 에서 dir 쪽 maxDist 안의 상자들. 지나는 칸(과 그 둘레 한 칸)만 고른다. anyOrder 는 collect 와 같다 */
export function rayBoxes(boxes, origin, dir, maxDist, anyOrder = false) {
  if (!GRIDS.has(boxes)) return boxes;
  const want = [];
  const seen = new Set();
  const steps = Math.max(1, Math.ceil(maxDist / (GRID / 2)));
  for (let s = 0; s <= steps; s++) {
    const t = (maxDist * s) / steps;
    const i0 = Math.floor((origin[0] + dir[0] * t) / GRID);
    const j0 = Math.floor((origin[1] + dir[1] * t) / GRID);
    for (let i = i0 - 1; i <= i0 + 1; i++) {
      for (let j = j0 - 1; j <= j0 + 1; j++) {
        const k = gkey(i, j);
        if (seen.has(k)) continue;
        seen.add(k);
        want.push(k);
      }
    }
  }
  return collect(boxes, want, anyOrder);
}

/** a 에서 b 까지 사이의 상자들 */
export function segmentBoxes(boxes, a, b) {
  if (!GRIDS.has(boxes)) return boxes;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = (b[2] ?? 0) - (a[2] ?? 0);
  const len = dm.hypot(dx, dy, dz);
  if (len < 1e-9) return nearBoxes(boxes, a[0], a[1], GRID);
  return rayBoxes(boxes, a, [dx / len, dy / len, dz / len], len);
}

// 원(가운데 px, py, 반지름 r)이 상자와 위에서 보아 겹치면, 원을 밀어낼 벡터를 돌려준다. 안 겹치면 null.
// box.round: 상자 둘레를 이만큼 둥글게 (다른 사람의 몸은 크기 0 인 상자에 round 를 둔 원기둥, 기획서 3-7)
export function pushOutXY(px, py, r, box) {
  if (box.round) r += box.round;
  const c = dm.cos(box.yaw);
  const s = dm.sin(box.yaw);
  // 상자 기준 좌표로 옮긴다
  const lx = c * (px - box.cx) + s * (py - box.cy);
  const ly = -s * (px - box.cx) + c * (py - box.cy);
  const qx = Math.max(-box.hx, Math.min(box.hx, lx));
  const qy = Math.max(-box.hy, Math.min(box.hy, ly));
  let nx = lx - qx;
  let ny = ly - qy;
  const dist = dm.hypot(nx, ny);
  if (dist >= r) return null;

  let ox;
  let oy;
  if (dist > 1e-9) {
    ox = (nx / dist) * (r - dist);
    oy = (ny / dist) * (r - dist);
  } else {
    // 원의 가운데가 상자 안에 있다. 가장 가까운 면 쪽으로 밀어낸다.
    const px1 = box.hx - lx + r;
    const px2 = box.hx + lx + r;
    const py1 = box.hy - ly + r;
    const py2 = box.hy + ly + r;
    const m = Math.min(px1, px2, py1, py2);
    ox = m === px1 ? px1 : m === px2 ? -px2 : 0;
    oy = m === py1 ? py1 : m === py2 ? -py2 : 0;
  }
  // 다시 평면도 좌표로
  return [c * ox - s * oy, s * ox + c * oy];
}
