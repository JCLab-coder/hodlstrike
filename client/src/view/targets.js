// 과녁 봇의 겉모습: 두 팀 군인 (assets/soldier_wolf.glb 청랑, soldier_tiger.glb 적호. blender/soldier_v1.py).
// 상태(서 있는지, 쓰러진 틱, 맞은 틱)는 sim/targets.js 가 정하고 여기서는 그리기만 한다.
// 군인은 판정 상자(config.js 의 TARGET.parts)에 맞게 만들어져 있다. 부위별 꼭짓점과 상자가 맞는지는 단위 시험이
// glb 를 읽어 대 본다 (client/test/target_view.test.js).
// 방탄복과 헬멧은 군인 파일 안의 따로 켜고 끄는 메시(노드 extras 의 hodl_gear: vest, helmet)다. 판정 상자를 키우지 않고
// 과녁의 방어구(평면도 targets 의 vest, helmet)를 입었을 때만 보인다. 헬멧을 벗으면 팀의 모자(cap: 청랑 털모자, 적호 챙
// 넓은 천 모자)를 쓴다. 배낭(pack)과 장비 묶음(kit: 군화, 무릎 보호대, 걷은 소매 단, 주머니)은 늘 보인다.
// 동작은 다음 수업 (Universal Animation Library). 지금은 팔을 내린 쉬는 자세로 서 있고, 쓰러질 때 통째로 넘어간다.

import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";

import { TARGET } from "../config.js";

const HIT_FLASH_TICKS = 6;

// models: { wolf: 군인 glTF 장면, tiger: 군인 glTF 장면 }. 과녁마다 그 팀의 군인을 복제한다.
export function createTargetViews(scene, targets, models) {
  const { legs, arms } = TARGET.parts;
  const views = targets.map((t) => {
    const root = new THREE.Group();
    root.name = `target_${t.id}`;
    root.position.set(t.x, 0, -t.y);
    root.rotation.y = t.yaw;

    // 쓰러질 때 발끝을 축으로 앞으로 넘어간다. 과녁 자리는 등이 담 쪽이라 뒤로 넘어가면 담에 묻힌다.
    // three.js 에서 과녁의 앞은 -z 쪽이다 (군인 파일도 앞이 -z).
    const pivot = new THREE.Group();
    pivot.position.z = -legs.depth / 2;
    root.add(pivot);
    const body = cloneSkinned(models[t.team] ?? models.tiger);
    body.position.z = legs.depth / 2;
    pivot.add(body);

    // 맞으면 붉게 번쩍인다: 복제한 군인은 재질을 함께 쓰므로 과녁마다 재질을 따로 둔다
    const mats = [];
    const gear = { vest: [], helmet: [], cap: [] };
    body.traverse((o) => {
      const kind = o.userData?.hodl_gear;
      if (kind in gear) gear[kind].push(o);
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      o.material = [o.material].flat().map((m) => {
        const c = m.clone();
        mats.push(c);
        return c;
      });
      if (o.material.length === 1) o.material = o.material[0];
    });

    // 되쏘는 과녁은 오른손 앞에 총을 든다 (판정 상자가 아니라 겉모습). 쏠 때 총구가 번쩍인다.
    let flash = null;
    if (t.shoots) {
      const gunMat = new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.5, metalness: 0.4 });
      const gunZ = arms.z[0] + 0.25;
      const gunLen = 0.6;
      const gun = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, gunLen), gunMat);
      gun.position.set(arms.side, gunZ, -gunLen / 2 + legs.depth / 2 - arms.depth / 2);
      gun.userData = { gear: "gun" };
      pivot.add(gun);
      flash = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffd27a }));
      flash.position.set(arms.side, gunZ, gun.position.z - gunLen / 2 - 0.05);
      flash.visible = false;
      flash.userData = { gear: "muzzleFlash" }; // 판정 상자가 아니다
      pivot.add(flash);
    }

    scene.add(root);
    return { root, pivot, body, gear, flash, mats };
  });

  // tick 은 소수점이 있는 게임 시계 (두 틱 사이를 이어 그린다)
  function update(tick) {
    targets.forEach((t, i) => {
      const v = views[i];
      let fallen; // 0 서 있음 ~ 1 누움
      if (!t.up) fallen = Math.min(1, (tick - t.downTick) / TARGET.fallTicks);
      else fallen = 1 - Math.min(1, (tick - t.upTick) / TARGET.fallTicks);
      if (t.upTick === 0 && t.up) fallen = 0;
      v.pivot.rotation.x = -(Math.PI / 2) * easeOut(fallen);
      // 과녁 자리와 방향은 sim 을 따른다 (하네스가 장면 검사에서 옮긴다)
      v.root.position.set(t.x, 0, -t.y);
      v.root.rotation.y = t.yaw;
      for (const o of v.gear.vest) o.visible = t.vest;
      for (const o of v.gear.helmet) o.visible = t.helmet;
      for (const o of v.gear.cap) o.visible = !t.helmet;
      if (v.flash) v.flash.visible = t.up && t.lastShotTick !== null && tick - t.lastShotTick >= 0 && tick - t.lastShotTick < 3;

      const flash = t.lastHitTick !== null && tick - t.lastHitTick < HIT_FLASH_TICKS ? 1 - (tick - t.lastHitTick) / HIT_FLASH_TICKS : 0;
      for (const m of v.mats) m.emissive?.setRGB(flash, flash * 0.2, flash * 0.1);
    });
  }
  update.views = views;
  return update;
}

function easeOut(x) {
  return 1 - (1 - x) * (1 - x);
}
