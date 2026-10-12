// 공간의 소리: 귀 자리에서 여러 방향으로 충돌 상자까지 거리를 재서 공간(좁은 골목, 트임, 지붕 아래)을 고르고,
// 공간이 바뀌면 SPACE.mixSeconds 동안 섞는다. 맵 파일에 공간을 적지 않는다 (충돌 상자로 재니 3장 새 맵에서도 그대로 맞는다).
// 공간마다 붙이는 꼬리(코드로 만든 응답)는 audio.js. 목표와 까닭은 docs/기획서.md '2-1 더함. 폭발과 공간의 소리'.
// three.js 없이 시험할 수 있다 (client/test/acoustics.test.js).

import { rayBox } from "../sim/raycast.js";

export const SPACE = {
  rays: 12, // 옆으로 쏘는 방향 수 (30도마다)
  maxDist: 30, // 이보다 멀면 30m 로 본다
  roofMax: 8, // 위로 이 안에 막힌 것이 있으면 지붕 아래
  alleyWidth: 5.5, // 맞은편 두 방향 거리의 합(폭)이 가장 좁은 곳이 이 안이고
  alleyLong: 2, // 그 폭에 직각인 폭이 이 배 넘게 길면 좁은 골목 (마당 모퉁이는 대각선 폭이 좁아도 골목이 아니다)
  mixSeconds: 0.3, // 공간이 바뀌면 이 동안 섞는다
};
export const SPACES = ["alley", "open", "roof"];
export const SPACE_NAME = { alley: "골목", open: "트임", roof: "지붕 아래" };

// 귀 자리 eye [x, y, z] 에서 공간을 고른다. 돌려주는 것: { space, up, width, dists }
export function measureSpace(boxes, eye) {
  const hit = (dir, max) => {
    let best = max;
    for (const b of boxes) {
      if (b.zMax < eye[2] - 0.01 && dir[2] === 0) continue; // 귀보다 낮은 상자는 옆 광선에 걸리지 않는다
      const r = rayBox(eye, dir, b, best);
      if (r && r.dist < best) best = r.dist;
    }
    return best;
  };
  const up = hit([0, 0, 1], SPACE.roofMax + 1);
  const dists = [];
  for (let i = 0; i < SPACE.rays; i++) {
    const a = (i / SPACE.rays) * Math.PI * 2;
    dists.push(hit([Math.cos(a), Math.sin(a), 0], SPACE.maxDist));
  }
  const half = SPACE.rays / 2;
  const widths = Array.from({ length: half }, (_, i) => dists[i] + dists[i + half]);
  const narrow = widths.indexOf(Math.min(...widths));
  const width = widths[narrow];
  const across = widths[(narrow + half / 2) % half]; // 직각 방향의 폭
  const space = up <= SPACE.roofMax ? "roof" : width <= SPACE.alleyWidth && across >= SPACE.alleyLong * width ? "alley" : "open";
  return { space, up: +up.toFixed(2), width: +width.toFixed(2), across: +across.toFixed(2), dists: dists.map((d) => +d.toFixed(2)) };
}

// 섞기: 공간마다 몫(0~1, 합 1). 바뀐 때부터 mixSeconds 동안 앞 몫에서 새 공간 1 로 곧게 옮긴다
export function createMixer(start = "open") {
  return { space: start, from: { alley: 0, open: 0, roof: 0, [start]: 1 }, since: -Infinity, mix: { alley: 0, open: 0, roof: 0, [start]: 1 } };
}

// 초(now)에 공간 space 일 때의 몫. 공간이 바뀌면 지금 몫에서 다시 섞기 시작한다
export function stepMixer(mx, space, now) {
  if (space !== mx.space) {
    mx.from = { ...mx.mix };
    mx.space = space;
    mx.since = now;
  }
  const k = Math.min(1, Math.max(0, (now - mx.since) / SPACE.mixSeconds));
  for (const s of SPACES) mx.mix[s] = mx.from[s] * (1 - k) + (s === space ? 1 : 0) * k;
  return mx.mix;
}
