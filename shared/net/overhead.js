// 같은 팀이 모두 쓰러진 뒤 구경하는 시점 (기획서 4-5): 쓰러진 자리 위에서 바로 내려다본다. 화면(client/src/view/spectate.js)과
// 서버의 벽 너머 정보 막기(기획서 5-8, shared/net/sight.js)가 같은 눈을 쓰도록 여기 둔다 (2026-11-19 화면에서 옮김. shared 라 cos, sin 은 dmath).

import { VIEW } from "../config.js";
import { nearBoxes } from "../sim/collision.js";
import * as dm from "../sim/dmath.js";

// 지붕이나 천장이 7m 보다 낮으면 그 0.3m 아래 (몸보다 1m 넘게 위의 것만, 그 자리 둘레 margin 안의 것까지: 살 지붕의 틈으로 보지 않게)
export const OVERHEAD = { up: 7, belowRoof: 0.3, above: 1.0, margin: 0.6 };

// 쓰러진 자리 위에서 내려다보는 시점. boxes 가 있으면 그 자리 위의 가장 낮은 지붕이나 천장 아래로
export function overheadPose(p, boxes = null) {
  let top = p.z + OVERHEAD.up;
  const r = OVERHEAD.margin;
  for (const b of boxes ? nearBoxes(boxes, p.x, p.y, r + 0.5) : []) {
    if (b.zMin < p.z + OVERHEAD.above || b.zMin - OVERHEAD.belowRoof >= top) continue;
    const c = dm.cos(-(b.yaw ?? 0));
    const s = dm.sin(-(b.yaw ?? 0));
    const dx = p.x - b.cx;
    const dy = p.y - b.cy;
    if (Math.abs(dx * c - dy * s) <= b.hx + r && Math.abs(dx * s + dy * c) <= b.hy + r) top = b.zMin - OVERHEAD.belowRoof;
  }
  return { x: p.x, y: p.y, z: top, yaw: p.yaw, pitch: -VIEW.pitchLimit };
}
