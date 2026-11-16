// 검증이 쓰는 볕골의 자리 (기획서 2-2-7). 0, 1편과 2-1 의 검증은 첫 블록(20m 시험장)의 자리를 꼭 집어 썼다.
// 그 자리를 볕골의 **같은 조건** 자리로 옮긴 표가 여기 있다: 앞 담까지 거리, 재질, 지붕 여부, 트인 길이가 같아야 한다.
//
// 마당 자리는 하나씩 옮기지 않고 **통째로 옮겼다**. 첫 블록의 마당은 남북 담 사이가 8m 인 트인 네모였고
// (남쪽 담 y = 0, 북쪽 담 y = 8), 볕골 가운데 마당 남쪽에 같은 꼴이 있다 (남쪽 담 y = 36, 북쪽 담 y = 44).
// 그래서 마당 자리는 모두 (x + 47, y + 36) 이다. 남북 담까지 거리가 그대로라 '담 앞 2m', '6m' 같은 숫자가 그대로 간다.
// 바뀌는 것은 바닥 재질뿐이다 (돌 -> 닳은 타일). 바닥 재질을 보는 검사는 평면도에서 읽게 고쳤다.
//
// 자리마다 지켜야 할 조건은 verify.mjs 의 '검증 자리' 단계가 맵을 다시 재서 확인한다. 맵이 바뀌어 조건이 깨지면
// 그 단계가 먼저 떨어진다.

const ROOF_UNDER = 0.4; // 머리 위가 이만큼 넘게 덮이면 '지붕 아래' 다 (client/src/view/acoustics.js 의 SPACE.roofCover)

export const YARD = [47, 36]; // 마당 옮김 벡터 (첫 블록 -> 볕골 가운데 마당 남쪽)

/** 첫 블록 마당의 점 (x, y, z) 를 볕골 자리로 (조준하거나 터뜨리는 점) */
export const ypt = (x, y, z = 0) => [x + 47, y + 36, z];

/** 자리를 placePlayer 가 받는 꼴로 (pitch 나 yaw 를 바꾸려면 extra 로 준다) */
export const place = (s, extra = {}) => ({ x: s.at[0], y: s.at[1], yaw: s.yaw, pitch: 0, ...extra });

/** 첫 블록 마당의 (x, y) 를 볕골 자리로 */
export const yard = (x, y, rest = {}) => ({ x: +(x + YARD[0]).toFixed(4), y: +(y + YARD[1]).toFixed(4), ...rest });

// 마당 밖의 자리. was 는 첫 블록에서 쓰던 자리, keep 은 볕골에서도 지켜야 할 조건 (verify 가 잰다)
export const SPOTS = {
  run: {
    at: [74, 22], yaw: 0, was: [2, 1.5], where: "동쪽 큰길 가운데",
    keep: { clearAhead: 12, roof: false },
    // 앞 12m 에 과녁도 없어야 달리기를 잴 수 있다 (처음에 74, 10 으로 뒀다가 7m 앞 target_04 에 막혔다. 2026-11-01)
    why: "달리기, 발소리, 무기 무게 (2초 달려도 담이나 과녁에 닿지 않는 길)",
  },
  wall10: {
    at: [10, 54.05], yaw: 180, was: [6.5, 10.05], where: "장터 북쪽",
    keep: { wallAhead: 10, material: "stone", flat: 0.8, roof: false },
    why: "탄착군과 조준선 (담에서 정확히 10m, 좌우 0.8m 까지 같은 면)",
  },
  wallClose: {
    at: [52, 43.4], yaw: 180, was: [2, 1.5], where: "가운데 마당 북쪽 끝, 남쪽 담을 보고 7.35m",
    keep: { wallAhead: 7.35, material: "stone", flat: 1.5, roof: false },
    // 조준선 갈래는 가운데에서 165px(저격총 점프)까지 뻗는다. 앞이 담이라야 그 자리가 모두 같은 배경이라 갈래를
    // 견줄 수 있다 (트인 길에서는 갈래가 하늘에 묻혀 안 보였다. 2026-11-01). 앞으로 0.8초 달려도(3.4m) 담까지
    // 4m 가 남아 화면이 여전히 담이다. 첫 블록의 2, 1.5 도 6.5m 앞이 담이었다
    why: "조준선 틈과 갈래를 화면에서 재는 자리",
  },
  floorStone: {
    at: [74, 66], yaw: 0, was: [5, 3], where: "우물터 (우물 서쪽 4.5m)",
    // 처음에는 78, 66 이었다. 5-7 셋째 지시(2026-11-15)에 우물(78.5, 67)을 놓아 그 자리가 우물 돌 둘레 안이 되어 4m 서쪽으로 옮겼다 (2026-11-16)
    keep: { floor: "stone", roof: false },
    why: "돌 바닥에 맞은 자리 (첫 블록의 마당 바닥이 돌이었다)",
  },
  floorMetal: {
    at: [84, 54], yaw: 0, was: [4.4, 3.0], where: "우물터 남문 앞 철판",
    keep: { floor: "metal", roof: false },
    why: "쇠에 맞은 자리 (첫 블록에는 쇠 상자가 있었고 볕골에는 철판 바닥이 있다)",
  },
  door: {
    at: [57, 90.6], yaw: 0, was: [7.5, 13], where: "수비 광장 남쪽 담의 닫힌 문",
    keep: { doorAhead: 1.3, material: "metal" },
    why: "쇠 문에 맞은 자리",
  },
  thinWall: {
    at: [67.4, 46], yaw: 270, was: [13.4, 8.35], where: "가운데 길 동쪽의 두께 2m 담 덩어리 (x 68~70)",
    keep: { wallAhead: 0.55, material: "stone" },
    behind: [71.35, 46], // 담 건너편 1.3m (여기 세운 과녁은 담에 막혀 폭발 피해를 받지 않는다)
    base: [67.9, 46], //: 담 밑 바닥 (수류탄을 여기로 던진다). y = 49 에 문이 나 있어 문에서 3m 떨어진 칸을 골랐다
    why: "담 뒤 과녁은 멀쩡한가 (첫 블록의 샛골목 담 자리)",
  },
  headWall: {
    at: [67.45, 43], yaw: 90, was: [17.5, 9], where: "가운데 길 동쪽, 두께 2m 담 덩어리의 서쪽 면 (해를 받는 민 담)",
    keep: { wallBehind: 0.5, material: "stone", roof: false },
    // 첫 블록의 과녁(target_03 은 17.5, 9, target_01 은 1, 7)은 둘 다 담에서 0.5m 였고 담은 해를 받았다.
    // 볕골에서 같은 조건은 '담에서 0.5m, 돌, 지붕 없음, 해를 받는 면' 이다. 담 칸은 2m 이고 창은 세 칸마다
    // 한 칸 가운데에 난다 (blender/build_byeotgol.py 의 decorate_cell). 머리 옆 0.45m 까지 같은 칸의 민 담이라야
    // 뒤 벽 색을 잴 수 있어 창도 문도 없는 칸 가운데를 골랐다. 해를 받는 민 담 294 곳을 모두 찍어 머리와 뒤 벽의
    // ΔE 를 재 보고 가장 큰 자리를 골랐다 (2026-11-01, 표는 docs/하네스.md 41장)
    why: "머리가 담 앞에서 보이는가 (첫 블록의 과녁도 담에서 0.5m 였다)",
  },
  pair: {
    at: [74, 22], yaw: 0, was: [1, 16.65], where: "동쪽 큰길 가운데 (달리기 자리와 같다)",
    keep: { clearAhead: 16, roof: false },
    // 첫 블록에서는 북쪽 길에서 동쪽을 보았다 (트이고 해가 드는 길). 볕골에서 같은 조건은 동쪽 큰길이다.
    // 가운데 마당 북서쪽 골목에서도 15m 가 트이지만 그늘이라 군인이 어둡게 찍혔다 (2026-11-01 재 보고 옮겼다)
    why: "두 팀 군인을 나란히 세워 찍기 (15m 트인 자리)",
  },
};

// 과녁을 치워 두는 자리 (사진에 들어오지 않게). 첫 블록에서는 [[19, 19.5], [0.5, 0.5], [0.5, 1.5], [0.5, 2.5], [19, 1]] 이었다.
// 볕골에서는 가운데 마당 북쪽 구석과 동쪽 끝으로, 검증 자리(가운데 마당 남쪽)에서 12m 넘게 떨어져 있다
export const AWAY = [[38, 54], [40, 54], [38, 52], [40, 52], [48, 54]];

// 30m 크기에서 군인이 바탕에 묻히지 않는지 보는 자리 (docs/화풍.md 3.3). 볕골의 바탕은 자리마다 아주 다르다
// (해를 받는 담, 그늘 진 담, 돌, 흙바닥, 지붕 덮인 골목). 한 자리로 재면 '어디서나 보인다' 를 말할 수 없어
// 여섯 바탕에서 재고 가장 나쁜 값으로 판정한다. 카메라에서 15m 앞에 군인 둘을 나란히 세운다 (화면을 절반으로 줄여 30m).
// 자리마다: 카메라에서 군인까지 트여 있고, 군인 자리는 걸어 닿는 칸이다 (2026-11-01 에 다 재서 골랐다)
export const FAR_SPOTS = [
  { id: "bright", name: "해 받는 담", at: [20, 66], yaw: 0, note: "뒤 3m 에 해를 받는 담, 흙바닥" },
  { id: "shade", name: "그늘 진 담", at: [20, 72], yaw: 180, note: "뒤 3m 에 해를 등진 담, 타일 바닥" },
  { id: "stone", name: "돌 (우물터)", at: [74, 80], yaw: 180, note: "뒤 3m 에 담, 돌바닥" },
  { id: "open", name: "트인 길 바닥", at: [72, 20], yaw: 0, note: "뒤가 17m 트여 바탕이 흙바닥과 먼 담 (사이에 상자가 없는 자리)" },
  { id: "roof", name: "지붕 덮인 골목", at: [17, 33], yaw: 180, note: "지붕이 다 덮은 시장 골목 (덮인 몫 1), 돌바닥" },
  // 1층 실내가 들어온 뒤 더했다 (2026-11-02, docs/맵.md 3.15). 바탕이 어두운 실내인 자리다:
  // 15m 앞이 장터 가운데 가게의 열린 출입구라, 군인이 그 문 안에 서면 뒤가 집 안이다
  { id: "indoor", name: "실내 (가게 안)", at: [37, 51], yaw: 90, note: "15m 앞이 장터 가게의 열린 출입구, 바탕은 어두운 실내" },
];

// 두 팀을 15m 앞에 나란히 세워 찍을 때(pair) 치우는 자리. 카메라 뒤(북쪽)라 사진에 들어오지 않는다.
// 첫 블록에서는 [0.5, 0.5] 같은 구석이었다
export const AWAY_PAIR = [[72, 20], [74, 20], [76, 20], [74, 18], [76, 18]];

/** 자리의 조건을 맵에서 다시 재서 지키는지 본다 (verify.mjs 의 '검증 자리' 단계).
 *  boxes 는 buildColliders(plan), 재는 함수는 불러 주는 쪽에서 넘긴다 (하네스와 게임 코드를 섞지 않으려고) */
export function spotChecks({ boxes, targets, hit, floorAt, cover, free }) {
  const out = [];
  const dirOf = (yaw) => [-Math.sin((yaw * Math.PI) / 180), Math.cos((yaw * Math.PI) / 180), 0];
  for (const [id, s] of Object.entries(SPOTS)) {
    const [x, y] = s.at;
    const dir = dirOf(s.yaw);
    const add = (label, ok, got) => out.push({ label: `${id} (${s.where}): ${label}`, ok, got: String(got) });
    add("설 수 있다", free(x, y), `${x}, ${y}`);
    // '지붕 아래' 가 아니면 된다 (담 옆에 서면 처마와 간판이 머리 위를 조금 덮는다. 금은 게임과 같은 0.4)
    if (s.keep.roof === false) add("지붕 아래가 아니다", cover(x, y) < ROOF_UNDER, `덮인 몫 ${cover(x, y).toFixed(2)}`);
    if (s.keep.floor) add(`바닥이 ${s.keep.floor}`, floorAt(x, y) === s.keep.floor, floorAt(x, y));
    if (s.keep.clearAhead) {
      const h = hit(x, y, dir);
      add(`앞이 ${s.keep.clearAhead}m 넘게 트였다`, h.dist >= s.keep.clearAhead, `${h.dist.toFixed(2)}m`);
      // 평면도의 과녁도 길을 막는다 (달리기를 재는 자리라 앞에 서 있으면 안 된다)
      const near = targets.filter((t) => {
        const ahead = (t.at[0] - x) * dir[0] + (t.at[1] - y) * dir[1];
        const side = Math.abs((t.at[0] - x) * dir[1] - (t.at[1] - y) * dir[0]);
        return ahead > 0 && ahead < s.keep.clearAhead && side < 1.5;
      });
      add(`앞 ${s.keep.clearAhead}m 에 과녁이 없다`, near.length === 0, near.length ? near.map((t) => `${t.id} (${t.at})`).join(", ") : "없음");
    }
    if (s.keep.wallAhead) {
      const h = hit(x, y, dir);
      add(`앞 ${s.keep.wallAhead}m 에 ${s.keep.material} 담`, Math.abs(h.dist - s.keep.wallAhead) < 0.06 && h.part === "담" && h.material === s.keep.material,
        `${h.dist.toFixed(2)}m ${h.part} ${h.material}`);
      // 좌우로 flat m 까지 같은 면 (flat 을 적은 자리만 본다)
      if (s.keep.flat) {
        const side = [dir[1], -dir[0], 0];
        const ds = [-s.keep.flat, s.keep.flat].map((o) => hit(x + side[0] * o, y + side[1] * o, dir).dist);
        add(`좌우 ${s.keep.flat}m 까지 같은 면`, ds.every((d) => Math.abs(d - h.dist) < 0.1), ds.map((d) => d.toFixed(2)).join(", "));
      }
    }
    if (s.keep.wallBehind) {
      const back = [-dir[0], -dir[1], 0];
      const h = hit(x, y, back);
      add(`뒤 ${s.keep.wallBehind}m 에 ${s.keep.material} 담`, Math.abs(h.dist - s.keep.wallBehind) < 0.06 && h.part === "담" && h.material === s.keep.material,
        `${h.dist.toFixed(2)}m ${h.part} ${h.material}`);
      // 머리 옆 0.45m 도 같은 담이라야 머리 뒤 벽 색을 잴 수 있다
      const side = [dir[1], -dir[0], 0];
      const ds = [-0.45, 0.45].map((o) => hit(x + side[0] * o, y + side[1] * o, back));
      add("머리 옆 0.45m 도 같은 담", ds.every((d) => Math.abs(d.dist - h.dist) < 0.06 && d.part === "담"), ds.map((d) => `${d.dist.toFixed(2)}m ${d.part}`).join(", "));
    }
    if (s.behind) {
      add("담 건너편이 트였다", free(s.behind[0], s.behind[1]), s.behind.join(", "));
      const back = hit(s.behind[0], s.behind[1], [-dir[0], -dir[1], 0]);
      add("담 건너편에서 보면 1.3m 에 같은 담", Math.abs(back.dist - 1.3) < 0.2 && back.part === "담", `${back.dist.toFixed(2)}m ${back.part}`);
    }
    if (s.keep.doorAhead) {
      const h = hit(x, y, dir);
      add(`앞 ${s.keep.doorAhead}m 에 닫힌 ${s.keep.material} 문`, Math.abs(h.dist - s.keep.doorAhead) < 0.2 && h.part === "문짝" && h.material === s.keep.material,
        `${h.dist.toFixed(2)}m ${h.part} ${h.material}`);
    }
  }
  // 마당: 남쪽 2m, 북쪽 6m 담 (첫 블록 마당과 같은 꼴)
  const a = yard(5, 2);
  const south = hit(a.x, a.y, [0, -1, 0]);
  const north = hit(a.x, a.y, [0, 1, 0]);
  out.push({ label: "마당 (가운데 마당 남쪽): 남쪽 2m 에 담", ok: Math.abs(south.dist - 1.95) < 0.1 && south.part === "담", got: `${south.dist.toFixed(2)}m ${south.part}` });
  out.push({ label: "마당: 북쪽 6m 에 담", ok: Math.abs(north.dist - 5.95) < 0.1 && north.part === "담", got: `${north.dist.toFixed(2)}m ${north.part}` });
  out.push({ label: "마당: 지붕 아래가 아니다", ok: cover(a.x, a.y) < ROOF_UNDER, got: `덮인 몫 ${cover(a.x, a.y).toFixed(2)}` });
  for (const [i, p] of AWAY.entries()) {
    out.push({ label: `과녁 치우는 자리 ${i + 1}: 설 수 있고 마당에서 12m 넘게`, ok: free(p[0], p[1]) && Math.hypot(p[0] - a.x, p[1] - a.y) > 12, got: `${p.join(", ")} (${Math.hypot(p[0] - a.x, p[1] - a.y).toFixed(1)}m)` });
  }
  return out;
}
