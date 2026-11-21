// 다른 사람의 군인 (기획서 3-6): 이어 그린 자리(shared/net/interp.js)에 그 팀 군인을 세우고, 서버가 보낸 걸음(GAITS)으로 동작을 고른다.
// 걸음 동작(걷기, 뛰기, 앉아 걷기, assets/soldier_moves.glb)의 진행은 시간이 아니라 '걸은 거리' 로 정한다 (measureStrides 의 거리 표).
// 그래서 빠르기가 바뀌어도 땅에 닿은 발이 미끄러지지 않는다.
// 앉아 서기는 앉아 걷기의 첫 장, 공중은 뛰기의 한 장. 뒤로 걸으면 몸은 보는 쪽을 둔 채 동작을 거꾸로 튼다. 옆이나 비스듬히 걸으면
// 몸을 걷는 쪽으로 돌린다 (다리가 앞으로 걷는 동작이라). 판정에는 쓰지 않는다 (그리기만).

import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";

import { createTargetViews } from "./targets.js";

const CLIP_OF = { walk: "walk", run: "run", crouch_walk: "crouch_walk", crouch_idle: "crouch_walk", air: "run" };
const BACK = (135 * Math.PI) / 180; // 걷는 쪽이 보는 쪽에서 이보다 벌어지면 뒤로 걷기
const TURN_RATE = 0.25; // 한 장에 몸 방향을 걷는 쪽으로 이만큼 돌린다 (0~1)
const AIR_PHASE = 0.3; // 공중: 뛰기 동작의 이 진행
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// 걸음 동작마다 '거리 표': 동작 시각마다 디딘 발이 몸에 대해 뒤로 간 거리를 쌓은 것 (D(t), 한 바퀴 끝이 보폭). 게임은 걸은 거리로
// 이 표를 거꾸로 찾아 동작 시각을 정한다 (거리 맞춤). 동작 안에서 디딘 발이 고르지 않게 움직여도 땅에 붙어 있다.
// 발마다 발목과 발가락 가운데 낮은 점이 그 발이 땅에 닿은 점이다 (발가락으로 차는 동안은 발목이 들려도 발가락이 박혀 있다).
// 두 발 가운데 낮은 발이 그 동작의 가장 낮은 높이에서 3cm 안이면 디딘 것. 두 발이 다 떴거나 디딘 발이 바뀌는 사이는 디딘 동안의
// 평균 빠르기로 지나간다 (뛰기의 공중). 처음에는 평균 보폭 하나로 고르게 돌려 걷기 21.8%, 앉아 걷기 59.4% 미끄러졌다 (2026-11-07)
const CONTACT = 0.03;
export function footPoints(body, names = ["l", "r"]) {
  const p = new THREE.Vector3();
  return names.map((s) => {
    const a = body.getObjectByName(`foot_${s}`).getWorldPosition(p).clone();
    const b = body.getObjectByName(`ball_${s}`)?.getWorldPosition(p).clone();
    return b && b.y < a.y ? b : a;
  });
}
export function measureStrides(model, clips, samples = 120) {
  const body = cloneSkinned(model.scene ?? model);
  const mixer = new THREE.AnimationMixer(body);
  if (!body.getObjectByName("foot_l") || !body.getObjectByName("foot_r")) return {};
  const out = {};
  for (const clip of clips) {
    const a = mixer.clipAction(clip);
    a.play();
    const pts = [];
    for (let k = 0; k <= samples; k++) {
      a.time = (k / samples) * clip.duration;
      mixer.update(0);
      body.updateMatrixWorld(true);
      pts.push(footPoints(body));
    }
    a.stop();
    const floor = Math.min(...pts.flat().map((v) => v.y));
    const dt = clip.duration / samples;
    // 디딘 발 (낮은 발이 바닥 가까이면 그 발, 아니면 없음). 몸 앞은 -z 라 디딘 발이 뒤로 가면 z 가 는다
    const stance = pts.map(([l, r]) => {
      const f = l.y <= r.y ? 0 : 1;
      return pts && [l, r][f].y <= floor + CONTACT ? f : -1;
    });
    let back = 0;
    let time = 0;
    for (let k = 1; k <= samples; k++) {
      const f = stance[k];
      if (f < 0 || stance[k - 1] !== f) continue;
      back += Math.max(0, pts[k][f].z - pts[k - 1][f].z);
      time += dt;
    }
    if (!time) continue;
    const speed = back / time; // 디딘 동안 몸이 앞으로 가는 평균 빠르기
    const dist = [0];
    for (let k = 1; k <= samples; k++) {
      const f = stance[k];
      const d = f >= 0 && stance[k - 1] === f ? Math.max(0, pts[k][f].z - pts[k - 1][f].z) : speed * dt;
      dist.push(dist[k - 1] + d);
    }
    out[clip.name] = { stride: dist[samples], speed, duration: clip.duration, dist, samples };
  }
  return out;
}

// 거리 표에서 걸은 거리 d (한 바퀴 안) 의 동작 시각
function timeAt(s, d) {
  const { dist, samples, duration } = s;
  let lo = 0;
  let hi = samples;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (dist[mid] <= d) lo = mid;
    else hi = mid;
  }
  const span = dist[hi] - dist[lo];
  const w = span > 0 ? (d - dist[lo]) / span : 0;
  return ((lo + w) / samples) * duration;
}

// 한 사람의 걸음 상태를 한 장 나아가게 한다. o: 이어 그린 자리와 걸음 (decodeOther). 돌려주는 것: { layers 또는 null, yaw }
export function peerLoco(st, o, strides) {
  const dx = st.x == null ? 0 : o.x - st.x;
  const dy = st.y == null ? 0 : o.y - st.y;
  st.x = o.x;
  st.y = o.y;
  st.yaw ??= o.yaw;
  st.phase ??= 0;
  const clip = CLIP_OF[o.gait];
  const s = clip && strides[clip];
  if (o.dead || !s) {
    st.yaw = o.yaw;
    return { layers: null, yaw: o.yaw };
  }
  const dist = Math.hypot(dx, dy);
  let sign = 1;
  let want = o.yaw;
  if (dist > 1e-4) {
    const move = Math.atan2(-dx, dy);
    if (Math.abs(wrap(move - o.yaw)) > BACK) sign = -1;
    else want = move;
  }
  st.yaw += wrap(want - st.yaw) * TURN_RATE;
  let time;
  if (o.gait === "crouch_idle") time = 0;
  else if (o.gait === "air") time = AIR_PHASE * s.duration;
  else {
    st.phase += sign * dist; // 걸은 거리 (m). 거리 표로 동작 시각을 찾는다
    time = timeAt(s, ((st.phase % s.stride) + s.stride) % s.stride);
  }
  return { layers: [{ clip, time, weight: 1 }], yaw: st.yaw };
}

// 이미 쓰러져 있던 사람을 처음 그릴 때, 언제 쓰러졌는지 모르면 이만큼 전에 쓰러진 것으로 (누운 채로 그린다)
const DOWN_LONG = 600;
// 쓰러진 뒤 지난 틱 (o: 이어 그린 사람, at: { rt: 그린 방 시각, downAt(id): 방의 맞힘으로 받은 쓰러진 방 시각 }).
// 모르면 DOWN_LONG (2026-11-21 저자가 서울에서 본 '죽은 적이 깨어난 것처럼 섰다가 또 쓰러진다', 기획서 5-9: 벽 너머 막기로 snap 에서
// 빠졌던 쓰러진 사람이 다시 들어올 때 그 장에 쓰러진 것으로 그려, 선 자세에서 쓰러짐을 처음부터 다시 그렸다)
export function downSince(o, at) {
  const t = at?.downAt?.(o.id);
  return t == null || at.rt == null ? DOWN_LONG : Math.max(0, at.rt - t);
}

// 다른 사람들의 군인 그림. update(others 배열, 그리는 틱, at) 을 장마다 부른다.
// snap 에서 빠진 사람 (벽 너머 막기, 기획서 5-8) 의 그림은 지우지 않고 장면에서 떼어 둔다: 다시 들어오면 쓰러진 틱과 맞은 쪽을 그대로 잇는다
export function createPeers(scene, models, fx, moves) {
  const clips = moves?.animations ?? [];
  const strides = clips.length ? measureStrides(models.wolf, clips) : {};
  const views = new Map(); // id → { obj, update, st }
  const headAt = new THREE.Vector3();
  let downs = [];
  function update(list, tickNow, at = {}) {
    const seen = new Set();
    downs = [];
    for (const o of list) {
      seen.add(o.id);
      let v = views.get(o.id);
      if (v && v.obj.team !== o.team) {
        v.update.views[0].root.removeFromParent();
        v = null;
      }
      const downRt = o.dead ? (at.downAt?.(o.id) ?? null) : null;
      if (!v) {
        const since = downSince(o, at);
        const obj = { stayDown: true, id: `p${o.id}`, team: o.team, x: o.x, y: o.y, yaw: o.yaw, vest: false, helmet: false, armor: 0, hp: 100, up: !o.dead, shoots: false, seenTick: null, nextShotTick: 0, lastShotTick: null, downTick: o.dead ? Math.floor(tickNow - since) : null, upTick: 0, lastHitTick: null, lastHit: null, loco: null };
        v = { obj, update: createTargetViews(scene, [obj], models, fx, clips), st: {}, downRt, parent: null };
        views.set(o.id, v);
      }
      // 떼어 두었던 그림을 다시 붙인다
      if (v.parent) v.parent.add(v.update.views[0].root), (v.parent = null);
      const wasUp = v.obj.up;
      const loco = peerLoco(v.st, o, strides);
      Object.assign(v.obj, { x: o.x, y: o.y, yaw: loco.yaw, up: !o.dead, loco: loco.layers });
      if (wasUp && o.dead) v.obj.downTick = Math.floor(tickNow);
      // 떼어 둔 동안 다시 쓰러졌다 (새 라운드에 다시 서서 다시 쓰러짐): 받은 쓰러진 방 시각으로
      else if (o.dead && downRt != null && v.downRt != null && downRt > v.downRt) v.obj.downTick = Math.floor(tickNow - downSince(o, at));
      if (o.dead && downRt != null) v.downRt = downRt;
      if (!wasUp && !o.dead) v.obj.upTick = Math.floor(tickNow);
      v.update(tickNow);
      v.update.views[0].root.position.y = o.z;
      if (o.dead && v.obj.downTick !== null) {
        const view = v.update.views[0];
        const head = view.bones?.Head?.getWorldPosition(headAt).y;
        downs.push(`${o.id}:${Math.round(tickNow - v.obj.downTick)}:${head == null ? "-" : (head - o.z).toFixed(2)}`);
      }
    }
    for (const [id, v] of views) {
      if (seen.has(id) || v.parent) continue;
      const root = v.update.views[0].root;
      v.parent = root.parent;
      root.removeFromParent();
    }
  }
  // 서버가 정한 맞힘을 그리는 장 (기획서 3-7): 맞은 사람의 군인이 맞은 부위로 움찔한다 (과녁 그림과 같은 lastHit)
  function hit(id, { tick, part, point, dir }) {
    const v = views.get(id);
    if (!v) return;
    v.obj.lastHitTick = tick;
    v.obj.lastHit = { tick, part, point, dir };
  }
  // 쓰러진 사람마다 '번호:쓰러진 뒤 틱:머리 뼈 높이(발 밑에서 m)' (배포 빌드의 하네스가 읽는 기록, main.js 의 data-downs. 기획서 5-7)
  return { update, views, strides, hit, downs: () => downs.join(";") };
}
