// 죽은 뒤 구경 (기획서 4-5). 폭탄전 방에서 내 판이 쓰러져 있고 다시 태어나지 않는 동안, 같은 팀 산 사람의 눈으로 본다.
// 판정과 상관없는 화면의 일이다. 다른 사람의 자리와 시선은 이어 그린 것(shared/net/interp.js)을 쓴다.
//  - 고를 수 있는 사람: 같은 팀, 붙어 있고(받은 snap 에 있고) 쓰러지지 않은 사람, 자리 번호 차례 (spectatePool)
//  - 마우스 왼쪽 버튼은 다음, 오른쪽 버튼은 앞 (nextTarget, 끝에서 처음으로 돈다). 보던 사람이 없어지면 다음 사람
//  - 시점: 그 사람의 자리, 눈높이 = 몸 높이 - EYE_BELOW_TOP (sim 과 같다: 서 있으면 1.7, 앉으면 1.05), 시선은 그 사람의 yaw 와 pitch
//  - 같은 팀이 모두 쓰러지면: 내가 쓰러진 자리의 OVERHEAD.up 위에서 바로 내려다본다

import { PLAYER } from "../config.js";
import { OVERHEAD, overheadPose } from "../../../shared/net/overhead.js";

export { OVERHEAD, overheadPose }; // 내려다보기 셈은 서버의 벽 너머 정보 막기(5-8)와 함께 쓰려고 shared 로 옮겼다

export const EYE_BELOW_TOP = PLAYER.height - PLAYER.eyeHeight; // 0.1m (앉아도 crouchHeight - crouchEyeHeight 가 같다)

// others: 이어 그린 다른 사람들 [{ id, team, dead, ... }], team: 내 팀
export function spectatePool(others, team) {
  return others
    .filter((o) => o.team === team && !o.dead)
    .map((o) => o.id)
    .sort((a, b) => a - b);
}

// 다음(dir 1) 이나 앞(dir -1) 사람. current 가 pool 에 없으면 첫 사람. pool 이 비면 null
export function nextTarget(pool, current, dir = 1) {
  if (!pool.length) return null;
  const k = pool.indexOf(current);
  if (k < 0) return pool[0];
  return pool[(k + dir + pool.length) % pool.length];
}

// 그 사람의 눈 [x, y, z] 과 시선
export function spectatePose(o) {
  return { x: o.x, y: o.y, z: o.z + o.h - EYE_BELOW_TOP, yaw: o.yaw, pitch: o.pitch };
}

// 구경하는 상태. 화면 한 장마다 frame(others, team, me) 로 지금 볼 시점을 돌려준다 ({ target, pose } 또는 overhead)
export function createSpectate() {
  const st = { target: null, pool: [], want: 0 };
  return {
    get target() {
      return st.target;
    },
    get pool() {
      return st.pool;
    },
    // 버튼: 1 다음, -1 앞
    press(dir) {
      st.want += dir;
    },
    reset() {
      st.target = null;
      st.want = 0;
    },
    // boxes: 충돌 상자 (내려다볼 때 지붕 아래로)
    frame(others, team, me, boxes = null) {
      st.pool = spectatePool(others, team);
      if (!st.pool.includes(st.target)) st.target = nextTarget(st.pool, st.target, 1);
      while (st.want !== 0 && st.pool.length) {
        const dir = Math.sign(st.want);
        st.target = nextTarget(st.pool, st.target, dir);
        st.want -= dir;
      }
      st.want = 0;
      if (st.target == null) return { target: null, overhead: true, pose: overheadPose(me, boxes) };
      const o = others.find((x) => x.id === st.target);
      return { target: st.target, overhead: false, pose: spectatePose(o) };
    },
  };
}
