// 폭탄전 검사가 함께 쓰는 자리 고르기 (기획서 4-2, docs/하네스.md 51). 평면도의 충돌 상자로 몸이 들어갈 빈자리를 찾는다.

// 몸(반지름 0.3m 에 여유, 발에서 1.8m)이 들어갈 빈자리인가: 바닥 높이 0 에서 몸과 겹치는 상자가 없다. boxes: buildColliders(평면도)
export function isFree(boxes, x, y, r = 0.45) {
  for (const b of boxes) {
    if (b.zMax <= 0.05 || b.zMin >= 1.8) continue;
    const c = Math.cos(-(b.yaw ?? 0));
    const s = Math.sin(-(b.yaw ?? 0));
    const dx = x - b.cx;
    const dy = y - b.cy;
    if (Math.abs(dx * c - dy * s) < b.hx + r && Math.abs(dx * s + dy * c) < b.hy + r) return false;
  }
  return true;
}

// 설치 시험 자리: 장터 가운데쯤의 빈자리 P. 그 북쪽 1.1m, 1.7m, 4m 도 비어 있다 (해체하는 사람, 쏘는 사람이 선다)
export function plantSpot(plan, boxes) {
  const [x0, y0, x1, y1] = plan.sites.find((s) => s.id === "market").rect;
  const free = (x, y) => isFree(boxes, x, y);
  for (let dx = 0; dx < 8; dx += 0.5)
    for (const sx of [1, -1]) {
      const x = (x0 + x1) / 2 + sx * dx;
      for (let y = y0 + 3; y < y1 - 6; y += 0.5) if (free(x, y) && free(x, y + 4) && free(x, y + 1.1) && free(x, y + 1.7)) return [x, y];
    }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

// 시험 자리 길(harness/testseat.mjs)이 받는 좌표 시작 자리
export const atSpawn = (x, y, yawDeg) => `at:${x.toFixed(2)},${y.toFixed(2)},${yawDeg}`;
