// 평면도(maps/*.json)로 충돌 상자를 만든다.
// 좌표는 평면도와 같다: x 동쪽, y 북쪽, z 위, 단위 m.
// 상자는 { cx, cy, hx, hy, yaw, zMin, zMax } 로, 가운데와 반 크기, 위에서 본 회전이다.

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

  for (const wall of plan.walls) {
    const [ax, ay] = wall.from;
    const [bx, by] = wall.to;
    const length = Math.hypot(bx - ax, by - ay);
    const dx = (bx - ax) / length;
    const dy = (by - ay) / length;
    const alongX = Math.abs(dx) > 0.5;
    const count = Math.round(length / step);

    for (let i = 0; i < count; i++) {
      const cx = ax + dx * (step * i + step / 2);
      const cy = ay + dy * (step * i + step / 2);
      const door = doors.get(key([cx, cy]));
      // 벽 방향으로 [from, to] 구간, 두께 thickness 인 상자
      const piece = (from, to, thickness, zMin, zMax) => {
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
        });
      };

      if (door && door.kind === "open") {
        piece(-step / 2, -DOOR_HALF_WIDTH, DOORWAY_THICKNESS, 0, height);
        piece(DOOR_HALF_WIDTH, step / 2, DOORWAY_THICKNESS, 0, height);
        piece(-DOOR_HALF_WIDTH, DOOR_HALF_WIDTH, DOORWAY_THICKNESS, DOOR_HEIGHT, height);
      } else {
        piece(-step / 2, step / 2, door ? DOORWAY_THICKNESS : WALL_THICKNESS, 0, height);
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
    });
  }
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
