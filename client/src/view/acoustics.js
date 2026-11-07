// 공간의 소리: 귀 자리에서 여러 방향으로 충돌 상자까지 거리를 재서 공간(좁은 골목, 트임, 지붕 아래)을 고르고,
// 공간이 바뀌면 SPACE.mixSeconds 동안 섞는다. 맵 파일에 공간을 적지 않는다 (충돌 상자로 재니 3장 새 맵에서도 그대로 맞는다).
// 공간마다 붙이는 꼬리(코드로 만든 응답)는 audio.js. 목표와 까닭은 docs/기획서.md '2-1 더함. 폭발과 공간의 소리'.
// three.js 없이 시험할 수 있다 (client/test/acoustics.test.js).

import { nearBoxes, pushOutXY, rayBoxes } from "../../../shared/sim/collision.js";
import { rayBox } from "../../../shared/sim/raycast.js";

export const SPACE = {
  rays: 12, // 옆으로 쏘는 방향 수 (30도마다)
  maxDist: 30, // 이보다 멀면 30m 로 본다
  chunk: 6, // 옆 광선을 이 길이(m) 토막으로 나눠 가까운 것부터 본다 (measureSpace)
  roofMax: 8, // 위로 이 안에 막힌 것이 있으면 덮인 것으로 친다
  // 지붕 아래: 머리 위를 roofSpread(m) 안에서 roofRays 자리에서 올려다보아, 덮인 몫이 roofCover 를 넘을 때.
  // 머리 바로 위 한 줄기만 보면 문 위 차양(1.6m x 0.8m)이나 간판 하나에도 '지붕 아래' 가 됐다 (2026-11-01 볕골에서).
  // 거꾸로 볕골의 시장 골목 지붕은 살을 띄엄띄엄 건 살 지붕이라 한 줄기는 틈으로 빠져나가기도 한다.
  // 자리는 황금각 나선으로 흩어 놓아 살 사이 간격(0.67m)과 맞물려 수가 들쭉날쭉하지 않게 한다.
  // 담 속에서 시작하는 줄기는 세지 않는다 (담 옆에 섰다고 지붕 아래가 되지 않게).
  roofRays: 12,
  roofSpread: 2.0,
  roofCover: 0.4, // 2026-11-01 볕골과 시험장에서 잰 값: 트인 길과 마당 0~0.08, 살 지붕 0.54~0.62, 천막 1.0, 시험장 차양 0.69
  // 실내: 머리 위를 덮은 것이 '천장' 인 곳 (1층 방, docs/맵.md 3.15). 골목 지붕이나 천막이 덮은 곳과 가른다.
  // 둘레까지 얼마나 트였는지로는 갈리지 않는다: 꺾인 골목은 광선이 8m 만에 막히고(시장 골목 7.97m),
  // 방은 열린 출입구로 광선이 빠져나가 26.9m 까지 간다 (장터 가게). 머리 위에 무엇이 있는지가 또렷한 금이다.
  ceilingPart: "천장", // shared/sim/collision.js 가 실내 천장 상자에 다는 이름
  alleyWidth: 5.5, // 맞은편 두 방향 거리의 합(폭)이 가장 좁은 곳이 이 안이고
  alleyLong: 2, // 그 폭에 직각인 폭이 이 배 넘게 길면 좁은 골목 (마당 모퉁이는 대각선 폭이 좁아도 골목이 아니다)
  mixSeconds: 0.3, // 공간이 바뀌면 이 동안 섞는다
};
export const SPACES = ["alley", "open", "roof", "indoor"];
export const SPACE_NAME = { alley: "골목", open: "트임", roof: "지붕 아래", indoor: "실내" };

// 머리 위를 올려다보는 자리 (황금각 나선, 가운데와 둘레 roofRays 개)
const UP_SPOTS = [[0, 0]];
for (let i = 0; i < SPACE.roofRays; i++) {
  const a = i * 2.39996; // 황금각 (라디안)
  const r = Math.sqrt((i + 0.5) / SPACE.roofRays);
  UP_SPOTS.push([Math.cos(a) * r, Math.sin(a) * r]);
}

/** 머리 위가 덮인 몫 (0~1), 그 가운데 천장이 덮은 몫, 바로 위가 막힌 거리 */
export function roofCover(boxes, eye) {
  let valid = 0;
  let covered = 0;
  let ceiled = 0;
  let up = SPACE.roofMax + 1;
  for (const [ox, oy] of UP_SPOTS) {
    const x = eye[0] + ox * SPACE.roofSpread;
    const y = eye[1] + oy * SPACE.roofSpread;
    // 담 속에서 시작하는 줄기는 세지 않는다
    let inside = false;
    for (const b of nearBoxes(boxes, x, y, 0.05)) {
      if (b.zMin <= eye[2] && b.zMax >= eye[2] && pushOutXY(x, y, 0.02, b)) {
        inside = true;
        break;
      }
    }
    if (inside) continue;
    valid++;
    let best = SPACE.roofMax + 1;
    let part = null;
    const from = [x, y, eye[2]];
    for (const b of rayBoxes(boxes, from, [0, 0, 1], best)) {
      const r = rayBox(from, [0, 0, 1], b, best);
      if (r && r.dist < best) {
        best = r.dist;
        part = b.part;
      }
    }
    if (best <= SPACE.roofMax) {
      covered++;
      if (part === SPACE.ceilingPart) ceiled++;
    }
    if (ox === 0 && oy === 0) up = best;
  }
  return { cover: valid ? covered / valid : 0, ceil: valid ? ceiled / valid : 0, up };
}

// 귀 자리 eye [x, y, z] 에서 공간을 고른다. 돌려주는 것: { space, cover, up, width, dists }
export function measureSpace(boxes, eye) {
  // 광선을 SPACE.chunk(m) 토막으로 나눠 가까운 토막부터 본다. 그 토막 안에서 막히면 더 먼 칸의 상자는 모으지 않는다
  // (30m 끝까지 한꺼번에 모으면 담 앞 2m 에서 막혀도 상자 수백 개를 견줘, 볕골에서 장마다 1ms 금을 넘었다. 2026-11-07).
  // 거리는 늘 귀에서 잰다. 토막의 칸도 처음처럼 1m 마다 둘레 한 칸까지 모으니 찾는 상자와 거리는 한꺼번에 볼 때와 같다.
  // 가장 가까운 거리만 쓰니 상자를 번호 차례로 늘어놓지 않는다 (rayBoxes 의 anyOrder)
  const hit = (dir, max) => {
    let best = max;
    for (let t0 = 0; t0 < max; t0 += SPACE.chunk) {
      const t1 = Math.min(max, t0 + SPACE.chunk);
      const from = [eye[0] + dir[0] * t0, eye[1] + dir[1] * t0, eye[2] + dir[2] * t0];
      for (const b of rayBoxes(boxes, from, dir, t1 - t0, true)) {
        if (b.zMax < eye[2] - 0.01 && dir[2] === 0) continue; // 귀보다 낮은 상자는 옆 광선에 걸리지 않는다
        const r = rayBox(eye, dir, b, best);
        if (r && r.dist < best) best = r.dist;
      }
      if (best <= t1) break;
    }
    return best;
  };
  const { cover, ceil, up } = roofCover(boxes, eye);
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
  const far = Math.max(...dists);
  const space = cover >= SPACE.roofCover
    ? (ceil >= SPACE.roofCover ? "indoor" : "roof")
    : width <= SPACE.alleyWidth && across >= SPACE.alleyLong * width ? "alley" : "open";
  return { space, cover: +cover.toFixed(2), ceil: +ceil.toFixed(2), up: +up.toFixed(2), width: +width.toFixed(2), across: +across.toFixed(2), far: +far.toFixed(2), dists: dists.map((d) => +d.toFixed(2)) };
}

// 섞기: 공간마다 몫(0~1, 합 1). 바뀐 때부터 mixSeconds 동안 앞 몫에서 새 공간 1 로 곧게 옮긴다
export function createMixer(start = "open") {
  const zero = () => Object.fromEntries(SPACES.map((s) => [s, 0]));
  return { space: start, from: { ...zero(), [start]: 1 }, since: -Infinity, mix: { ...zero(), [start]: 1 } };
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

// ------------------------------------------------------------ 소리에 쓰는 셈 (audio.js 가 쓴다, 순수 함수라 시험한다)

export const SLAP = {
  taps: 4, // 가까운 담 넷
  minM: 1.5, // 이보다 가까운 담은 세지 않는다 (제 몸에 붙은 벽)
  maxM: 24, // 이보다 먼 담의 되튐은 들리지 않는다
  gain: 3.6, // 되튐 크기 (아래 ref 와 거리로 나눈다). mapspace.mjs 로 재서 정했다: 되튐이 들리고 트인 곳의 울림 몫은 금 안
  ref: 6, // 크기 = gain × ref / (ref + 2d)
  lowpass: 3200, // 담에 먹히는 고음
  glide: 0.2, // 걸으며 거리가 바뀔 때 이 시간으로 옮긴다 (끊기지 않게)
};
// 담에서 되튀는 소리 넷: 둘레 담까지 거리(measureSpace 의 dists) 가운데 가까운 것부터. 늦음은 소리가 담까지 갔다 오는 2d/340 초,
// 크기는 1/(ref + 2d) 로 멀수록 작다. 거리가 금 밖이면 그 자리는 비운다
export const SOUND_SPEED = 340;
export function slapTaps(dists, opt = SLAP) {
  const near = dists.filter((d) => d >= opt.minM && d <= opt.maxM).sort((a, b) => a - b).slice(0, opt.taps);
  return near.map((d) => ({ meters: d, seconds: (2 * d) / SOUND_SPEED, gain: (opt.gain * opt.ref) / (opt.ref + 2 * d) / opt.taps }));
}

// 멀리서 들리는 남의 총소리와 폭발: 가까이 녹음한 소리와 멀리 녹음한 소리를 거리로 섞는 몫 (audio.js, docs/소리.md 2.3).
// nearM 안은 가까운 것만(0), farM 밖은 먼 것만(1), 사이는 곧게. 크기는 힘이 더해지도록 audio.js 에서 제곱근으로 쓴다.
// 거리를 흉내 내지 않고 같은 총을 멀리에서 녹음한 소리를 그대로 쓴다: 낮은 쪽이 사라지고 담에서 돌아오는 꼬리가 붙는 것이
// 진짜 녹음에 들어 있다 (2026-11-02)
export const FAR = { nearM: 8, farM: 25 };
export function farMix(dist) {
  return Math.min(1, Math.max(0, (dist - FAR.nearM) / (FAR.farM - FAR.nearM)));
}

