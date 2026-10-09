// 과녁 봇의 겉모습. 상태(서 있는지, 쓰러진 틱, 맞은 틱)는 sim/targets.js 가 정하고 여기서는 그리기만 한다.
// 몸 치수는 판정 상자(config.js 의 TARGET.parts)에서 읽는다. 부위마다 그린 덩어리를 합친 크기가 판정 상자와 같다.
// 덩어리마다 userData 에 부위(part)와 좌우(side)를 적어 둔다. 시험이 이것으로 그림과 판정 상자를 대 본다.
// 방탄복과 헬멧은 몸 위에 덧입힌 덩어리(userData.gear)다. 판정 상자를 키우지 않고, 입었을 때만 보인다.

import * as THREE from "three";
import { TARGET } from "../config.js";

const HIT_FLASH_TICKS = 6;

export function createTargetViews(scene, targets) {
  const { legs, body, arms, head } = TARGET.parts;
  // 머리는 모래색 벽 앞에서도 바로 보이게 어둡고 차가운 남색으로 칠한다 (살구색은 벽과 섞였다)
  const headMat = new THREE.MeshStandardMaterial({ color: 0x1f3c78, roughness: 0.7 });
  // 방어구: 옷과 확 다른 국방색. 방탄복은 앞뒤로 두툼하게 튀어나오고, 헬멧은 머리 윗부분을 덮는다.
  const GEAR_PAD = 0.03; // 방어구가 몸보다 튀어나온 두께
  const views = targets.map((t) => {
    const cloth = new THREE.MeshStandardMaterial({ color: 0xc8582e, roughness: 0.85 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x3d4a3a, roughness: 0.9 });
    // 소매는 몸통보다 어둡게 칠해, 붙어 있어도 팔과 몸통의 경계가 보이게 한다
    const sleeve = new THREE.MeshStandardMaterial({ color: 0x8e3a1c, roughness: 0.85 });
    const vestMat = new THREE.MeshStandardMaterial({ color: 0x55603a, roughness: 0.8 });
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0x3e4a2c, roughness: 0.6 });
    const gunMat = new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.5, metalness: 0.4 });
    const root = new THREE.Group();
    root.position.set(t.x, 0, -t.y);
    root.rotation.y = t.yaw;

    // 쓰러질 때 발끝을 축으로 앞으로 넘어간다. 과녁 자리는 등이 담 쪽이라 뒤로 넘어가면 담에 묻힌다.
    // three.js 에서 과녁의 앞은 -z 쪽이다.
    const pivot = new THREE.Group();
    pivot.position.z = -legs.depth / 2;
    root.add(pivot);
    const add = (part, side, w, h, d, y, mat, x = 0, gear) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.userData = gear ? { gear } : { part, side };
      m.position.set(x, y, legs.depth / 2);
      m.castShadow = true;
      m.receiveShadow = true;
      pivot.add(m);
      return m;
    };
    const legH = legs.z[1] - legs.z[0];
    const legW = legs.width * 0.42;
    // 다리 둘은 판정 상자 하나(legs)의 양 끝에 붙여, 둘을 합친 크기가 판정 상자와 같다
    add("legs", 0, legW, legH, legs.depth, legH / 2, pants, -legs.width / 2 + legW / 2);
    add("legs", 0, legW, legH, legs.depth, legH / 2, pants, legs.width / 2 - legW / 2);
    const bodyH = body.z[1] - body.z[0];
    add("body", 0, body.width, bodyH, body.depth, body.z[0] + bodyH / 2, cloth);
    // 팔은 몸통 양옆에 붙는다. three.js 의 x 는 평면도에서 과녁의 좌우 축과 같은 쪽이다.
    const armH = arms.z[1] - arms.z[0];
    for (const side of [-1, 1]) {
      add("arms", side, arms.width, armH, arms.depth, arms.z[0] + armH / 2, sleeve, side * arms.side);
    }
    const headH = head.z[1] - head.z[0];
    add("head", 0, head.width, headH, head.depth, head.z[0] + headH / 2, headMat);

    // 방탄복: 몸통 앞뒤 판(옆은 몸통 안쪽에 숨긴다)과 팔 윗부분의 어깨 덮개
    const vest = new THREE.Group();
    const vestH = bodyH - 0.08;
    vest.add(add(null, 0, body.width - 0.01, vestH, body.depth + 2 * GEAR_PAD, body.z[0] + 0.06 + vestH / 2, vestMat, 0, "vest"));
    const padH = 0.2;
    for (const side of [-1, 1]) {
      vest.add(add(null, 0, arms.width + 2 * GEAR_PAD, padH, arms.depth + 2 * GEAR_PAD, arms.z[1] - padH / 2 + GEAR_PAD, vestMat, side * arms.side, "vest"));
    }
    pivot.add(vest);
    vest.visible = t.vest;
    // 헬멧: 머리 위쪽 1/3 쯤. 머리 가운데 높이는 덮지 않아 남색 머리가 그대로 보인다.
    const helmetH = 0.12;
    const helmet = add(null, 0, head.width + 2 * GEAR_PAD, helmetH, head.depth + 2 * GEAR_PAD, head.z[1] + GEAR_PAD - helmetH / 2, helmetMat, 0, "helmet");
    helmet.visible = t.helmet;

    // 되쏘는 과녁은 오른팔 앞에 총을 든다 (판정 상자가 아니라 겉모습). 쏠 때 총구가 번쩍인다.
    let flash = null;
    if (t.shoots) {
      const gunZ = arms.z[1] - 0.12;
      const gunLen = 0.6;
      const gun = add(null, 0, 0.06, 0.08, gunLen, gunZ, gunMat, arms.side, "gun");
      gun.position.z = -gunLen / 2 + legs.depth / 2 - arms.depth / 2; // 과녁 앞(-z)으로 내민다
      flash = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffd27a }));
      flash.position.set(arms.side, gunZ, gun.position.z - gunLen / 2 - 0.05);
      flash.visible = false;
      flash.userData = { gear: "muzzleFlash" }; // 판정 상자가 아니다
      pivot.add(flash);
    }

    scene.add(root);
    return { root, pivot, vest, helmet, flash, mats: [cloth, sleeve, pants, vestMat] };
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
      // 과녁 자리와 방향은 sim 을 따른다 (하네스가 장면 검사에서 옮긴다)
      v.root.position.set(t.x, 0, -t.y);
      v.root.rotation.y = t.yaw;
      v.vest.visible = t.vest;
      v.helmet.visible = t.helmet;
      if (v.flash) v.flash.visible = t.up && t.lastShotTick !== null && tick - t.lastShotTick >= 0 && tick - t.lastShotTick < 3;

      const flash = t.lastHitTick !== null && tick - t.lastHitTick < HIT_FLASH_TICKS ? 1 - (tick - t.lastHitTick) / HIT_FLASH_TICKS : 0;
      for (const m of v.mats) m.emissive.setRGB(flash, flash * 0.2, flash * 0.1);
    });
  };
}

function easeOut(x) {
  return 1 - (1 - x) * (1 - x);
}
