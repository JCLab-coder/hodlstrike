// 1인칭 손 동작: 지금 틀 동작과 진행도를 무기 상태와 게임 시계로 고르고, 손 파일(assets/arms_v1.glb)의 동작을 튼다.
// 동작 모양은 blender/arms_actions.py 에서 손, 무기, 부품(탄창, 노리쇠, 방아쇠, 손잡이 쇠, 안전핀)이 함께 구워져 있다.
// 무기는 손 파일의 보조 뼈 w_root 를 따라 놓고, 부품은 w_mag, w_bolt, w_trigger, w_lever, w_pin 을 따른다.
//
// 동작 길이 (모두 틱, 게임 시계):
//   draw 꺼내기 = drawTicks, reload/reloadEmpty 장전 = reloadTicks, fire 쏘기 = fireIntervalTicks,
//   swing 칼 = fireIntervalTicks, stab 칼 찌르기 = stab.intervalTicks, throw 던지기 = fireIntervalTicks, dry 빈 탄창 당김 = VIEWMODEL.dryTicks
// 겹칠 때 (규칙):
//   - 꺼내기와 장전 중에는 쏘지 못한다(sim/weapon.js). 그래서 그 동작이 끝까지 이어진다.
//   - 무기를 바꾸면 하던 동작을 끊고 새 무기의 꺼내기를 처음부터 튼다 (앞 무기는 내려놓아 보이지 않는다).
//     다시 꺼낸 무기는 탄창이 제자리다 (장전이 풀리고 탄은 그대로).
//   - 같은 무기에서 동작이 바뀌면 (쏘다가 장전, 동작이 끝나 손에 든 자세로, 연사로 쏘기를 처음부터) 바뀐 틱의
//     앞 자세에서 VIEWMODEL.fadeTicks 동안 섞어 넘어간다. 툭 끊기지 않는다.
//   - 빈 탄창이면 장전에 노리쇠 당기기가 들어간다 (reloadEmpty). 장전이 끝날 때까지 탄이 0 이라 장전 중 탄으로 가린다.
// 소리: 손 파일의 anim_sounds 에 적힌 진행도에 닿는 틱(시작 틱 + round(진행도 × 길이))에 낸다.

import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";

import { VIEWMODEL } from "../config.js";
import { weaponDef } from "../weapons.js";

// ------------------------------------------------------------ 동작 고르기 (three.js 없이, 시험할 수 있게)

export function createViewmodelState() {
  return { last: {}, cur: null, prev: null };
}

// sim 이 낸 일 가운데 손 동작을 시작하는 것을 적어 둔다 (무기마다 마지막 하나)
const ACTION_OF_EVENT = { shot: "fire", dry: "dry", swing: "swing", stab: "stab", throw: "throw" };
export function noteViewmodelEvent(vm, ev, tick, weaponId) {
  const name = ACTION_OF_EVENT[ev.type];
  if (name) vm.last[ev.weapon ?? weaponId] = { name, tick };
}

export function actionTicks(def, name) {
  switch (name) {
    case "draw":
      return def.drawTicks;
    case "reload":
    case "reloadEmpty":
      return def.reloadTicks;
    case "dry":
      return VIEWMODEL.dryTicks;
    case "stab":
      return def.stab.intervalTicks;
    case "fire":
    case "swing":
    case "throw":
      return def.fireIntervalTicks;
    default:
      return 1;
  }
}

// tick 에 틀 동작 { name, start, dur } (손에 든 자세는 name "hold")
export function chooseAction(vm, w, tick) {
  const def = weaponDef(w.id);
  if (w.drawStartTick !== null && tick < w.drawEndTick) return { name: "draw", start: w.drawStartTick, dur: def.drawTicks };
  if (w.reloadStartTick !== null) {
    const name = w.ammo === 0 ? "reloadEmpty" : "reload";
    return { name, start: w.reloadStartTick, dur: def.reloadTicks };
  }
  const last = vm.last[w.id];
  if (last && (w.drawStartTick === null || last.tick >= w.drawStartTick)) {
    const dur = actionTicks(def, last.name);
    if (tick < last.tick + dur) return { name: last.name, start: last.tick, dur };
  }
  return { name: "hold", start: null, dur: 1 };
}

export const progressOf = (a, tick) => (a.name === "hold" ? 0 : Math.min(1, Math.max(0, (tick - a.start) / a.dur)));

// tick 에 그릴 것: { weapon, cur: { name, progress }, prev: { name, progress } | null, weight (cur 의 몫) }
// 바뀐 순간의 앞 동작 진행도를 붙잡아 두고, 바뀐 틱부터 fadeTicks 동안 섞는다.
export function animationAt(vm, w, tick) {
  const a = chooseAction(vm, w, tick);
  const cur = vm.cur;
  const same = cur && cur.weapon === w.id && cur.name === a.name && cur.start === a.start;
  if (!same) {
    // 손에 든 자세로 돌아갈 때는 앞 동작이 끝난 틱부터, 나머지는 그 동작의 시작 틱부터 섞는다
    const from = a.name === "hold" ? (cur && cur.start !== null ? Math.min(tick, cur.start + cur.dur) : tick) : a.start;
    vm.prev = cur && cur.weapon === w.id && a.name !== "draw" ? { name: cur.name, progress: progressOf(cur, from), from } : null;
    vm.cur = { ...a, weapon: w.id, from };
  }
  const prev = vm.prev;
  const weight = prev ? Math.min(1, Math.max(0, (tick - prev.from) / VIEWMODEL.fadeTicks)) : 1;
  if (prev && weight >= 1) vm.prev = null;
  return { weapon: w.id, cur: { name: a.name, progress: progressOf(a, tick) }, prev: weight < 1 ? prev : null, weight };
}

// 이번 틱(tick)에 낼 손 동작 소리 이름들. sounds 는 손 파일의 anim_sounds.
export function soundCues(vm, w, tick, sounds) {
  const a = chooseAction(vm, w, tick);
  if (a.name === "hold") return [];
  const cues = sounds[`${a.name}_${w.id}`] ?? {};
  return Object.entries(cues)
    .filter(([, t]) => a.start + Math.round(t * a.dur) === tick)
    .map(([name]) => name);
}

// ------------------------------------------------------------ 손과 무기 그리기

const PARTS = { magazine: "w_mag", bolt: "w_bolt", trigger: "w_trigger", lever: "w_lever", pin: "w_pin" };

// arms: 손 파일 glb, guns: { 무기 id: 무기 glb }. 무기마다 손을 복제해 viewScene 에 둔다 (원점이 눈).
export function createViewmodels(viewScene, arms, guns, rootNames) {
  const rig = findRig(arms.scene);
  const anim = { sounds: rig?.userData.anim_sounds ?? {}, holdPoints: rig?.userData.hold_points ?? {} };
  const views = {};
  for (const [id, gltf] of Object.entries(guns)) {
    const view = new THREE.Group();
    view.name = `view_${id}`;
    const hands = cloneSkinned(arms.scene);
    hands.traverse((o) => {
      if (o.isMesh) o.frustumCulled = false; // 뼈로 움직인 손은 처음 상자와 자리가 달라 잘못 잘릴 수 있다
    });
    view.add(hands);
    const item = gltf.scene;
    item.matrixAutoUpdate = false;
    view.add(item);
    const bones = {};
    hands.traverse((o) => {
      if (o.name === "w_root" || Object.values(PARTS).includes(o.name)) bones[o.name] = o;
    });
    // 내보낼 때 뼈에 붙은 축 맞춤 회전 (glTF 의 뼈 쉬는 자세). 뼈 행렬에서 이것을 빼야 물체 행렬이다.
    const fix = bones.w_root.quaternion.clone();
    const fixM = new THREE.Matrix4().makeRotationFromQuaternion(fix);
    const fixInv = fixM.clone().invert();
    const parts = {};
    item.traverse((o) => {
      for (const key of Object.keys(PARTS)) {
        if (o.name.startsWith(`${key}_`)) parts[key] = { node: o, rest: o.position.clone(), restQ: o.quaternion.clone() };
      }
    });
    const mixer = new THREE.AnimationMixer(hands);
    // 동작마다 틀(AnimationAction)을 둘씩 둔다: actions 는 지금 동작, prevActions 는 섞어 넘어가는 앞 동작.
    // 연사로 쏘기를 처음부터 다시 틀 때처럼 앞 동작과 지금 동작이 같은 이름이면, 틀 하나에 무게를 두 번 쓰게 되어 뒤의 것만 남고
    // 무게 합이 1 보다 작아진다. 모자란 몫은 three.js 가 뼈대의 쉬는 자세로 채워 총이 카메라 앞으로 튀어나오고 왼손이 들렸다
    // (2026-10-11, harness/livefire.mjs). 같은 클립을 복제해 따로 튼다.
    const actions = {};
    const prevActions = {};
    const prepare = (action) => {
      action.play();
      action.timeScale = 0;
      action.setEffectiveWeight(0);
      return action;
    };
    for (const clip of arms.animations) {
      const [name, wid] = clip.name.split("_");
      if (wid !== id) continue;
      actions[name] = prepare(mixer.clipAction(clip));
      prevActions[name] = prepare(mixer.clipAction(clip.clone()));
    }
    if (!actions.hold) throw new Error(`손 파일에 hold_${id} 자세가 없다`);
    views[id] = { view, hands, item, bones, fixM, fixInv, parts, mixer, actions, prevActions, root: item.getObjectByName(rootNames[id]), shown: null };
    viewScene.add(view);
  }

  const tmp = new THREE.Matrix4();
  const local = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();

  function pose(v, a) {
    for (const act of [...Object.values(v.actions), ...Object.values(v.prevActions)]) act.setEffectiveWeight(0);
    const put = (set, name, progress, weight) => {
      const act = set[name] ?? set.hold;
      act.setEffectiveWeight(weight);
      act.time = progress * act.getClip().duration;
    };
    put(v.actions, a.cur.name, a.cur.progress, a.weight);
    if (a.prev) put(v.prevActions, a.prev.name, a.prev.progress, 1 - a.weight);
    v.mixer.update(0);
    v.view.updateMatrixWorld(true);
    // 무기: w_root 의 (view 기준) 행렬에서 축 맞춤을 빼고, 크기는 숨김 표시로만 쓴다
    const wr = v.bones.w_root;
    tmp.copy(v.view.matrixWorld).invert().multiply(wr.matrixWorld).multiply(v.fixInv);
    tmp.decompose(pos, quat, scl);
    const hidden = scl.x < 0.5;
    v.item.matrix.compose(pos, quat, new THREE.Vector3(1, 1, 1));
    v.item.matrixWorldNeedsUpdate = true;
    v.item.visible = !hidden;
    // 부품: 뼈의 (w_root 기준) 옮김과 돌림을 무기 좌표로 바꿔 쉬는 자리에 더한다
    for (const [key, p] of Object.entries(v.parts)) {
      const b = v.bones[PARTS[key]];
      local.compose(b.position, b.quaternion, new THREE.Vector3(1, 1, 1));
      tmp.copy(v.fixM).multiply(local).multiply(v.fixInv);
      tmp.decompose(pos, quat, scl);
      p.node.position.copy(p.rest).add(pos);
      p.node.quaternion.copy(p.restQ).multiply(quat);
      p.node.visible = b.scale.x >= 0.5;
    }
  }

  const pivot = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, "YXZ");
  const deg = THREE.MathUtils.degToRad;
  function applySway(v, id, sway) {
    const grip = anim.holdPoints[id]?.[`grip_r_${id}`] ?? [0, 0, 0];
    pivot.fromArray(grip);
    const s = sway ?? { pos: [0, 0, 0], rot: [0, 0, 0] };
    euler.set(deg(s.rot[0]), deg(s.rot[1]), deg(s.rot[2]), "YXZ");
    v.view.quaternion.setFromEuler(euler);
    // 손잡이 둘레로 돌린다: 자리 = 옮김 + 손잡이 - 회전(손잡이)
    v.view.position.copy(pivot).applyQuaternion(v.view.quaternion).negate().add(pivot).add(new THREE.Vector3().fromArray(s.pos));
    v.sway = s;
  }

  return {
    views,
    anim,
    // 매 화면마다: tick 은 소수점이 있는 게임 시계. 지금 든 무기만 보이고, 조준경으로 확대하면 숨긴다.
    // sway 는 몸을 따라 움직이는 흔들림 { pos(m), rot(도) } (view/sway.js). 손이 쥔 손잡이를 축으로 묶음 전체를 옮기고 돌린다.
    update(vm, w, tick, sway = null) {
      for (const [id, v] of Object.entries(views)) v.view.visible = id === w.id && !w.scoped;
      const v = views[w.id];
      if (!v) return null;
      applySway(v, w.id, sway);
      const a = animationAt(vm, w, tick);
      pose(v, a);
      v.shown = a;
      return a;
    },
    probe: (w, camera) => probeViewmodel(views, anim, w, camera),
    // 하네스가 읽는 지금 모습: 동작, 진행도, 섞는 몫, 물건이 보이는지, 부품이 쉬는 자리에서 옮겨 간 거리 (m)와 돌아간 각도 (도)
    debug(w) {
      const v = views[w.id];
      if (!v?.shown) return null;
      const moved = Object.fromEntries(Object.entries(v.parts).map(([k, p]) => [k, +p.node.position.distanceTo(p.rest).toFixed(4)]));
      const turned = Object.fromEntries(Object.entries(v.parts).map(([k, p]) => [k, +THREE.MathUtils.radToDeg(p.node.quaternion.angleTo(p.restQ)).toFixed(1)]));
      // 손잡이와 총구 자리는 흔들림을 뺀 묶음 좌표로 (손 파일 자리와 대 본다)
      const world = (name) => {
        const o = v.item.getObjectByName(name);
        if (!o) return null;
        v.view.updateMatrixWorld(true);
        const q = o.getWorldPosition(new THREE.Vector3());
        v.view.worldToLocal(q);
        return [+q.x.toFixed(4), +q.y.toFixed(4), +q.z.toFixed(4)];
      };
      const points = Object.fromEntries(Object.keys(anim.holdPoints[w.id] ?? {}).map((n) => [n, world(n)]));
      return { ...v.shown, visible: v.view.visible, itemVisible: v.item.visible, moved, turned, points, expected: anim.holdPoints[w.id] ?? {}, sway: v.sway };
    },
  };
}

// 하네스가 화면 한 장마다 재는 것: 손과 총이 화면에 그려진 자리. 손잡이, 총구, 왼손 잡는 곳, 노리쇠, 탄창, 두 손목과 손가락 뿌리는
// 1인칭 카메라 좌표(m)와 화면 자리(가로 세로 -1~1), 총은 1인칭 카메라에서 본 방향(도: 앞 들기, 왼쪽 돌기, 기울기).
export function probeViewmodel(views, anim, w, camera) {
  const v = views[w.id];
  if (!v?.shown) return null;
  v.view.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(camera.matrixWorld).invert();
  const at = (o) => {
    const q = o.getWorldPosition(new THREE.Vector3());
    const cam = q.clone().applyMatrix4(inv);
    const ndc = q.clone().project(camera);
    return { cam: cam.toArray().map((x) => +x.toFixed(5)), ndc: [+ndc.x.toFixed(5), +ndc.y.toFixed(5)] };
  };
  const points = {};
  for (const n of Object.keys(anim.holdPoints[w.id] ?? {})) {
    const o = v.item.getObjectByName(n);
    if (o) points[n.replace(`_${w.id}`, "")] = at(o);
  }
  for (const [k, part] of Object.entries(v.parts)) if (k === "bolt" || k === "magazine") points[k] = at(part.node);
  v.hands.traverse((o) => {
    // 손 파일의 손목 hand.R, hand.L 과 가운뎃손가락 뿌리 palm.02.R, palm.02.L (불러올 때 이름의 점이 빠진다)
    if (["handR", "handL", "palm02R", "palm02L"].includes(o.name)) points[o.name] = at(o);
  });
  const q = v.item.getWorldQuaternion(new THREE.Quaternion()).premultiply(new THREE.Quaternion().setFromRotationMatrix(inv));
  const e = new THREE.Euler().setFromQuaternion(q, "YXZ");
  const r = THREE.MathUtils.radToDeg;
  return { action: v.shown.cur.name, progress: v.shown.cur.progress, weight: v.shown.weight, prev: v.shown.prev?.name ?? null, points, gunRot: [r(e.x), r(e.y), r(e.z)].map((x) => +x.toFixed(4)), visible: v.view.visible && v.item.visible };
}

function findRig(scene) {
  let rig = null;
  scene.traverse((o) => {
    if (!rig && o.userData?.hodl_kind === "arms") rig = o;
  });
  return rig;
}
