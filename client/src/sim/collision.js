// 평면도(maps/*.json)로 충돌 상자를 만든다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위, 단위 m.
// 상자는 { cx, cy, hx, hy, yaw, zMin, zMax, material } 로, 가운데와 반 크기, 위에서 본 회전, 겉 재질이다.
// 재질(stone, wood, metal)은 평면도의 materials 표를 따른다: 종류마다 기본값, 항목에 material 이 있으면 그것.
// 맞은 자리의 흔적과 소리가 쓴다 (판정과 움직임에는 상관없다). 바닥의 재질은 상자 목록의 floorMaterial 에 둔다.

// 평면도의 재질 기본값 (materials 표가 없는 평면도는 모두 돌)
export function materialDefaults(plan) {
  return { wall: "stone", floor: "stone", crate: "wood", door: "metal", ...(plan.materials?.default ?? {}) };
}

// Kenney 문틀 조각의 치수 (blender/build_map_block.py 가 쓰는 wall-doorway-square 를 잰 값)
const DOOR_HALF_WIDTH = 0.45;
const DOOR_HEIGHT = 2.1;
const DOORWAY_THICKNESS = 0.2;
const WALL_THICKNESS = 0.1;

export function buildColliders(plan) {
  const boxes = [];
  const step = plan.module;
  const height = plan.wallHeight;
  const doors = new Map(plan.doors.map((d) => [key(d.at), d]));
  const mat = materialDefaults(plan);

  for (const wall of plan.walls) {
    const [ax, ay] = wall.from;
    const [bx, by] = wall.to;
    const length = Math.hypot(bx - ax, by - ay);
    const dx = (bx - ax) / length;
    const dy = (by - ay) / length;
    const alongX = Math.abs(dx) > 0.5;
    const count = Math.round(length / step);
    const wallMaterial = wall.material ?? mat.wall;

    for (let i = 0; i < count; i++) {
      const cx = ax + dx * (step * i + step / 2);
      const cy = ay + dy * (step * i + step / 2);
      const door = doors.get(key([cx, cy]));
      // 벽 방향으로 [from, to] 구간, 두께 thickness 인 상자
      const piece = (from, to, thickness, zMin, zMax, material = wallMaterial) => {
        const mid = (from + to) / 2;
        const half = (to - from) / 2;
        boxes.push({
          cx: cx + (alongX ? mid : 0),
          cy: cy + (alongX ? 0 : mid),
          hx: alongX ? half : thickness / 2,
          hy: alongX ? thickness / 2 : half,
          yaw: 0,
          zMin,
          zMax,
          material,
        });
      };

      if (door) {
        // 문틀(담의 재질)과, 닫힌 문이면 구멍을 막는 문짝(문의 재질). 문짝은 문틀과 같은 두께로 둔다.
        piece(-step / 2, -DOOR_HALF_WIDTH, DOORWAY_THICKNESS, 0, height);
        piece(DOOR_HALF_WIDTH, step / 2, DOORWAY_THICKNESS, 0, height);
        piece(-DOOR_HALF_WIDTH, DOOR_HALF_WIDTH, DOORWAY_THICKNESS, DOOR_HEIGHT, height);
        if (door.kind === "closed") piece(-DOOR_HALF_WIDTH, DOOR_HALF_WIDTH, DOORWAY_THICKNESS, 0, DOOR_HEIGHT, door.material ?? mat.door);
      } else {
        piece(-step / 2, step / 2, WALL_THICKNESS, 0, height);
      }
    }
  }

  for (const crate of plan.crates) {
    const half = crate.size / 2;
    const z = crate.z ?? 0;
    boxes.push({
      cx: crate.at[0],
      cy: crate.at[1],
      hx: half,
      hy: half,
      yaw: ((crate.yaw ?? 0) * Math.PI) / 180,
      zMin: z,
      zMax: z + crate.size,
      material: crate.material ?? mat.crate,
    });
  }
  // 차양: 담에 붙은 얇은 지붕 판 (시험 맵의 '지붕 아래' 자리, 2-17)
  for (const c of plan.canopies ?? []) {
    const [x0, y0, x1, y1] = c.rect;
    boxes.push({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: (x1 - x0) / 2, hy: (y1 - y0) / 2, yaw: 0, zMin: c.z, zMax: c.z + c.thickness, material: c.material ?? mat.wall });
  }
  boxes.floorMaterial = mat.floor;
  return boxes;
}

function key([x, y]) {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
}

// 원(가운데 px, py, 반지름 r)이 상자와 위에서 보아 겹치면, 원을 밀어낼 벡터를 돌려준다. 안 겹치면 null.
export function pushOutXY(px, py, r, box) {
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  // 상자 기준 좌표로 옮긴다
  const lx = c * (px - box.cx) + s * (py - box.cy);
  const ly = -s * (px - box.cx) + c * (py - box.cy);
  const qx = Math.max(-box.hx, Math.min(box.hx, lx));
  const qy = Math.max(-box.hy, Math.min(box.hy, ly));
  let nx = lx - qx;
  let ny = ly - qy;
  const dist = Math.hypot(nx, ny);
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
