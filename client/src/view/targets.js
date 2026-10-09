// 과녁 봇의 겉모습. 상태(서 있는지, 쓰러진 틱, 맞은 틱)는 sim/targets.js 가 정하고 여기서는 그리기만 한다.
// 몸 치수는 판정 상자(config.js 의 TARGET.parts)와 같게 맞춘다.

import * as THREE from "three";
import { TARGET } from "../config.js";

const HIT_FLASH_TICKS = 6;

export function createTargetViews(scene, targets) {
  const { legs, body, head } = TARGET.parts;
  // 머리는 모래색 벽 앞에서도 바로 보이게 어둡고 차가운 남색으로 칠한다 (살구색은 벽과 섞였다)
  const headMat = new THREE.MeshStandardMaterial({ color: 0x1f3c78, roughness: 0.7 });
  const views = targets.map((t) => {
    const cloth = new THREE.MeshStandardMaterial({ color: 0xc8582e, roughness: 0.85 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x3d4a3a, roughness: 0.9 });
    const root = new THREE.Group();
    root.position.set(t.x, 0, -t.y);
    root.rotation.y = t.yaw;

    // 쓰러질 때 발끝을 축으로 앞으로 넘어간다. 과녁 자리는 등이 담 쪽이라 뒤로 넘어가면 담에 묻힌다.
    // three.js 에서 과녁의 앞은 -z 쪽이다.
    const pivot = new THREE.Group();
    pivot.position.z = -legs.depth / 2;
    root.add(pivot);
    const add = (w, h, d, y, mat, x = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, legs.depth / 2);
      m.castShadow = true;
      m.receiveShadow = true;
      pivot.add(m);
      return m;
    };
    const legH = legs.z[1] - legs.z[0];
    const legW = legs.width * 0.42;
    add(legW, legH, legs.depth, legH / 2, pants, -legs.width / 2 + legW / 2);
    add(legW, legH, legs.depth, legH / 2, pants, legs.width / 2 - legW / 2);
    const bodyH = body.z[1] - body.z[0];
    add(body.width, bodyH, body.depth, body.z[0] + bodyH / 2, cloth);
    // 팔은 판정에 들어가지 않는 장식이라 몸통 옆에 얇게 붙인다
    add(0.09, bodyH * 0.9, 0.12, body.z[0] + bodyH * 0.5, cloth, -(body.width / 2 + 0.05));
    add(0.09, bodyH * 0.9, 0.12, body.z[0] + bodyH * 0.5, cloth, body.width / 2 + 0.05);
    const headH = head.z[1] - head.z[0];
    add(head.width, headH, head.depth, head.z[0] + headH / 2, headMat);

    scene.add(root);
    return { pivot, cloth, pants };
  });

  // tick 은 소수점이 있는 게임 시계 (두 틱 사이를 이어 그린다)
  return function update(tick) {
    targets.forEach((t, i) => {
      const v = views[i];
      let fallen; // 0 서 있음 ~ 1 누움
      if (!t.up) fallen = Math.min(1, (tick - t.downTick) / TARGET.fallTicks);
      else fallen = 1 - Math.min(1, (tick - t.upTick) / TARGET.fallTicks);
      if (t.upTick === 0 && t.up) fallen = 0;
      v.pivot.rotation.x = -(Math.PI / 2) * easeOut(fallen);

      const flash = t.lastHitTick !== null && tick - t.lastHitTick < HIT_FLASH_TICKS ? 1 - (tick - t.lastHitTick) / HIT_FLASH_TICKS : 0;
      v.cloth.emissive.setRGB(flash, flash * 0.2, flash * 0.1);
      v.pants.emissive.setRGB(flash, flash * 0.2, flash * 0.1);
    });
  };
}

function easeOut(x) {
  return 1 - (1 - x) * (1 - x);
}
