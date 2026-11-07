// 과녁 봇의 겉모습: 두 팀 군인 (assets/soldier_wolf.glb 청랑, soldier_tiger.glb 적호. blender/soldier_v1.py).
// 상태(서 있는지, 쓰러진 틱, 맞은 일, 쏜 틱)는 sim/targets.js 가 정하고 여기서는 그리기만 한다.
// 군인은 판정 상자(config.js 의 TARGET.parts)에 맞게 만들어져 있다. 부위별 꼭짓점과 상자가 맞는지는 단위 시험이
// glb 를 읽어 대 보고(client/test/target_view.test.js), 동작하는 동안에도 너무 벌어지지 않는지는 measureFit 으로
// 하네스가 잰다 (harness/verify.mjs 의 '군인 동작' 단계).
// 방탄복과 헬멧은 군인 파일 안의 따로 켜고 끄는 메시(노드 extras 의 hodl_gear: vest, helmet)다. 판정 상자를 키우지 않고
// 과녁의 방어구(평면도 targets 의 vest, helmet)를 입었을 때만 보인다. 헬멧을 벗으면 팀의 모자(cap: 청랑 털모자, 적호 챙
// 넓은 천 모자)를 쓴다. 배낭(pack), 장비 묶음(kit: 군화, 무릎 보호대, 걷은 소매 단, 주머니), 두 손의 팀 소총(rifle)은 늘 보인다.
//
// 동작: 군인 파일 안의 동작(idle, aim, shoot, hit_head, hit_chest, death)을 view/soldierpose.js 가 게임 시계로 고른 시각과
// 무게로 섞는다. 믹서의 시계는 쓰지 않고 그림마다 동작의 시각을 직접 넣는다 (화면 빠르기와 상관없이 같은 틱이면 같은 자세).
// 다리를 맞으면 맞은 쪽 무릎을 꺾고 몸을 그쪽으로 기울인다. 쓰러질 때는 몸 전체(turn)를 돌려 맞은 쪽 반대로 눕는다.

import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";

import { SOLDIER, TARGET } from "../config.js";
import { localHitboxes, targetPosture } from "../../../shared/sim/targets.js";
import { soldierPose } from "./soldierpose.js";

// 몸 꼭짓점을 가장 무거운 뼈로 부위에 나눈다 (단위 시험의 partOf 와 같다). z 는 평면도 높이
export function partOfBone(bone, z) {
  if (bone === "Head") return "head";
  if (/^(upperarm|lowerarm|hand|index|middle|pinky|ring|thumb)/.test(bone)) return bone.endsWith("_l") ? "arm_l" : "arm_r";
  if (/^(thigh|calf|foot|ball)/.test(bone) || (bone === "pelvis" && z < TARGET.parts.legs.z[1])) return "legs";
  return "body";
}

// models: { wolf, tiger }: 군인 glTF ({ scene, animations }) 또는 장면 하나. 과녁마다 그 팀의 군인을 복제한다.
// fx: { muzzle: [총구 불꽃 텍스처 넷] } (없으면 노란 공으로 그린다)
// extraClips: 더 틀 동작 (다른 사람의 걸음 동작, assets/soldier_moves.glb. 같은 이름 뼈에 붙는다, 기획서 3-6)
// 과녁에 loco(동작 층 목록)가 있으면 서 있는 동안은 soldierPose 대신 그것을 튼다 (다른 사람이 걷고 뛸 때, view/peers.js)
export function createTargetViews(scene, targets, models, fx = {}, extraClips = []) {
  const views = targets.map((t) => {
    const model = models[t.team] ?? models.tiger;
    const src = model.scene ?? model;
    const clips = [...(model.animations ?? []), ...extraClips];
    const root = new THREE.Group();
    root.name = `target_${t.id}`;
    root.position.set(t.x, 0, -t.y);
    root.rotation.y = t.yaw;
    // 쓰러질 때 맞은 쪽 반대로 눕도록 돌리고, 다리를 맞으면 기울이는 묶음
    const turn = new THREE.Group();
    turn.rotation.order = "YXZ";
    root.add(turn);
    const body = cloneSkinned(src);
    turn.add(body);

    // 맞은 표시는 피가 맡는다 (2026-10-10 까지는 몸 전체가 붉게 번쩍였다. 피가 튀게 되어 뺐다)
    const gear = { vest: [], helmet: [], cap: [] };
    let skinned = null;
    let fall = [0, -1];
    body.traverse((o) => {
      const kind = o.userData?.hodl_gear;
      if (kind in gear) gear[kind].push(o);
      if (o.userData?.hodl_kind === "soldier" && o.userData.death_fall) fall = JSON.parse(o.userData.death_fall).slice(0, 2);
      if (!o.isMesh) return;
      // 재질이 여럿인 장비는 묶음(extras 가 있는 노드) 아래 메시 여럿으로 읽힌다. 장비가 아닌 것 가운데 가장 큰 것이 몸
      const inGear = kind || o.parent?.userData?.hodl_gear;
      if (o.isSkinnedMesh && !inGear && (!skinned || o.geometry.attributes.position.count > skinned.geometry.attributes.position.count)) skinned = o;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false; // 동작으로 몸이 처음 자리 밖으로 나가도 그린다
    });

    // 동작: 이름마다 하나씩 틀어 두고, 그림마다 시각과 무게만 바꾼다
    const mixer = clips.length ? new THREE.AnimationMixer(body) : null;
    const actions = {};
    const len = {};
    for (const clip of clips) {
      const a = mixer.clipAction(clip);
      a.play();
      a.paused = true;
      a.setEffectiveWeight(0);
      actions[clip.name] = a;
      len[clip.name] = clip.duration;
    }

    // 다리를 맞았을 때 꺾을 뼈
    const bones = {};
    body.traverse((o) => {
      if (o.isBone && /^(thigh|calf)_[lr]$|^muzzle$|^Head$/.test(o.name)) bones[o.name] = o;
    });

    // 총구 불꽃: 총구 뼈(소총 끝)에 붙인다. 되쏘는 군인이 쏠 때만 보인다
    let flash = null;
    if (t.shoots) {
      if (fx.muzzle && bones.muzzle) {
        const fmats = fx.muzzle.map((map) => new THREE.SpriteMaterial({ map, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
        flash = new THREE.Sprite(fmats[0]);
        flash.userData = { gear: "muzzleFlash", mats: fmats }; // 판정 상자가 아니다
        flash.scale.setScalar(0.4);
        flash.position.y = 0.07; // 총구 뼈는 총열 방향(+y)으로 뻗는다. 불꽃 가운데를 총구 앞으로
        bones.muzzle.add(flash);
      } else {
        flash = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffd27a }));
        flash.userData = { gear: "muzzleFlash" };
        (bones.muzzle ?? turn).add(flash);
        if (!bones.muzzle) flash.position.set(TARGET.parts.arms.side, 1.3, -0.5);
      }
      flash.visible = false;
    }

    scene.add(root);
    return { root, turn, body, gear, flash, mixer, actions, len, fall, bones, skinned, pose: null };
  });

  const q = new THREE.Quaternion();
  const qa = new THREE.Quaternion();
  const axis = new THREE.Vector3();

  // 맞은 쪽 다리를 꺾는다: 허벅지는 앞으로, 정강이는 뒤로 (몸의 오른쪽 축 둘레로)
  function bend(v, name, angle) {
    const b = v.bones[name];
    if (!b) return;
    v.turn.getWorldQuaternion(q);
    axis.set(1, 0, 0).applyQuaternion(q);
    b.getWorldQuaternion(q);
    axis.applyQuaternion(q.invert());
    b.quaternion.multiply(qa.setFromAxisAngle(axis.normalize(), angle));
    b.updateMatrixWorld(true);
  }

  // tick 은 소수점이 있는 게임 시계 (두 틱 사이를 이어 그린다)
  function update(tick) {
    targets.forEach((t, i) => {
      const v = views[i];
      // 과녁 자리와 방향은 sim 을 따른다 (하네스가 장면 검사에서 옮긴다)
      v.root.position.set(t.x, 0, -t.y);
      v.root.rotation.y = t.yaw;
      for (const o of v.gear.vest) o.visible = t.vest;
      for (const o of v.gear.helmet) o.visible = t.helmet;
      for (const o of v.gear.cap) o.visible = !t.helmet;

      const pose = v.mixer && t.loco && t.up ? { layers: t.loco, stagger: null, turn: 0, flash: false } : v.mixer ? soldierPose(t, tick, v.len, v.fall) : { layers: [], stagger: null, turn: 0, flash: !!(t.up && t.lastShotTick !== null && tick - t.lastShotTick >= 0 && tick - t.lastShotTick < SOLDIER.flashTicks) };
      v.pose = pose;
      if (v.mixer) {
        for (const a of Object.values(v.actions)) a.setEffectiveWeight(0);
        for (const l of pose.layers) {
          const a = v.actions[l.clip];
          if (!a) continue;
          a.time = Math.min(l.time, v.len[l.clip] - 1e-4);
          a.setEffectiveWeight(l.weight);
        }
        v.mixer.update(0);
      }
      const st = pose.stagger;
      const S = SOLDIER.stagger;
      v.turn.rotation.set(0, pose.turn, st ? (st.side === "r" ? -1 : 1) * S.roll * st.amount : 0);
      v.turn.position.y = st ? -S.drop * st.amount : 0;
      v.turn.updateMatrixWorld(true);
      if (st) {
        bend(v, `thigh_${st.side}`, S.thigh * st.amount);
        bend(v, `calf_${st.side}`, -S.calf * st.amount);
      }

      if (v.flash) {
        v.flash.visible = t.up && pose.flash;
        // 쏠 때마다 불꽃 그림과 각도가 다르다 (쏜 틱으로 정해 늘 같다)
        if (v.flash.visible && v.flash.userData.mats) {
          v.flash.material = v.flash.userData.mats[t.lastShotTick % v.flash.userData.mats.length];
          v.flash.material.rotation = (t.lastShotTick * 2.39996) % (Math.PI * 2);
        }
      }

    });
  }

  // 지금 그린 자세에서 몸 꼭짓점이 부위별 판정 상자 안(tol 넉넉히)에 드는 몫. 과녁 기준(발이 원점, 앞이 +y) 평면도 좌표로 잰다.
  // 돌려주는 것: { head, body, legs, arm_l, arm_r: 0~1 }. extent 를 주면 부위별 꼭짓점 범위 { 부위: [[x0,y0,z0],[x1,y1,z1]] } 도 채운다
  const partCache = new Map();
  function measureFit(i, tol = 0.05, extent = null) {
    const v = views[i];
    const m = v.skinned;
    if (!m) return null;
    v.root.updateMatrixWorld(true);
    const pos = m.geometry.attributes.position;
    if (!partCache.has(m.geometry)) {
      const js = m.geometry.attributes.skinIndex, ws = m.geometry.attributes.skinWeight;
      const parts = [];
      const segs = [];
      for (let k = 0; k < pos.count; k++) {
        let best = 0;
        for (let c = 1; c < 4; c++) if (ws.getComponent(k, c) > ws.getComponent(k, best)) best = c;
        const bone = m.skeleton.bones[js.getComponent(k, best)].name;
        parts.push(partOfBone(bone, pos.getY(k)));
        // 팔은 위팔과 아래팔(손 포함)로 나눠서도 범위를 잰다 (자세마다 팔 판정 상자를 정할 때)
        segs.push(/^upperarm/.test(bone) ? `upper_${bone.slice(-1)}` : /^(lowerarm|hand|index|middle|pinky|ring|thumb)/.test(bone) ? `fore_${bone.slice(-1)}` : null);
      }
      partCache.set(m.geometry, { parts, segs });
    }
    const { parts, segs } = partCache.get(m.geometry);
    const toRoot = new THREE.Matrix4().copy(v.root.matrixWorld).invert().multiply(m.matrixWorld);
    const p = new THREE.Vector3();
    // 이 과녁의 지금 자세의 판정 상자 (sim 과 같은 것). 팔은 그쪽 팔 상자들 가운데 하나에라도 들면 안
    const boxes = localHitboxes(targetPosture(targets[i]));
    const boxOf = { head: ["head", 0], body: ["body", 0], legs: ["legs", 0], arm_l: ["arms", -1], arm_r: ["arms", 1] };
    const inAny = (part, side, x, y, z) =>
      boxes.some((b) => {
        if (b.part !== part || b.side !== side) return false;
        const dx = x - b.x, dy = y - b.y, c = Math.cos(b.turn), s = Math.sin(b.turn);
        const lx = c * dx + s * dy, ly = -s * dx + c * dy;
        return Math.abs(lx) <= b.width / 2 + tol && Math.abs(ly) <= b.depth / 2 + tol && z >= b.z[0] - tol && z <= b.z[1] + tol;
      });
    const count = {}, inside = {};
    for (let k = 0; k < pos.count; k++) {
      m.getVertexPosition(k, p).applyMatrix4(toRoot);
      const [x, y, z] = [p.x, -p.z, p.y];
      const key = parts[k];
      const [part, side] = boxOf[key];
      count[key] = (count[key] ?? 0) + 1;
      if (extent) {
        for (const name of [key, segs[k]]) {
          if (!name) continue;
          const e = (extent[name] ??= [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]);
          [x, y, z].forEach((c, a) => ((e[0][a] = Math.min(e[0][a], c)), (e[1][a] = Math.max(e[1][a], c))));
        }
      }
      if (inAny(part, side, x, y, z)) inside[key] = (inside[key] ?? 0) + 1;
    }
    return Object.fromEntries(Object.keys(count).map((k) => [k, (inside[k] ?? 0) / count[k]]));
  }

  update.views = views;
  update.measureFit = measureFit;
  return update;
}
