// 쏠 때의 겉모습: 총구 불꽃, 탄흔, 총의 반동과 재장전 동작, 꺼내기와 칼 휘두르기. 판정에는 관여하지 않는다.
// 모두 게임 시계의 틱(소수점 포함)으로 움직인다.

import * as THREE from "three";
import { weaponDef } from "../weapons.js";

const FLASH_TICKS = 2; // 총구 불꽃이 보이는 틱 수
const KICK_TICKS = 5; // 반동으로 밀린 총이 돌아오는 틱 수
const MAX_DECALS = 120;
const SWING_TICKS = 15; // 칼을 휘두르는 동작 길이 (틱)
const THROW_TICKS = 30; // 수류탄을 던지는 동작 길이 (틱). 앞 40% 는 팔을 뻗고, 그 뒤는 새 수류탄을 꺼내 올린다.

// 캔버스에 그려 텍스처를 만든다 (그림 파일을 받지 않는다)
function canvasTexture(size, draw) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d"), size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const flashTexture = canvasTexture(128, (g, s) => {
  const r = s / 2;
  g.translate(r, r);
  // 네 갈래 불꽃 + 가운데 빛
  g.fillStyle = "rgba(255, 190, 90, 0.9)";
  for (let i = 0; i < 4; i++) {
    g.rotate(Math.PI / 2);
    g.beginPath();
    g.moveTo(0, -r * 0.12);
    g.lineTo(r * 0.95, 0);
    g.lineTo(0, r * 0.12);
    g.fill();
  }
  const glow = g.createRadialGradient(0, 0, 0, 0, 0, r * 0.6);
  glow.addColorStop(0, "rgba(255, 255, 230, 1)");
  glow.addColorStop(0.3, "rgba(255, 200, 100, 0.8)");
  glow.addColorStop(1, "rgba(255, 120, 30, 0)");
  g.fillStyle = glow;
  g.fillRect(-r, -r, s, s);
});

const decalTexture = canvasTexture(64, (g, s) => {
  const r = s / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, "rgba(10, 8, 6, 1)");
  grad.addColorStop(0.35, "rgba(25, 20, 15, 0.95)");
  grad.addColorStop(0.6, "rgba(60, 50, 40, 0.5)");
  grad.addColorStop(1, "rgba(60, 50, 40, 0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
});

// 이름이 prefix 로 시작하는 첫 노드 (총마다 "muzzle", "muzzle_pistol" 처럼 이름 뒤가 다르다)
function findByPrefix(root, prefix) {
  let found = null;
  root.traverse((o) => {
    if (!found && o.name.startsWith(prefix)) found = o;
  });
  return found;
}

// guns: { 무기 id: 1인칭 장면에 놓인 무기 묶음(무기와 쥔 손) }. 지금 든 무기 하나만 보인다.
export function createEffects(scene, guns) {
  const views = Object.fromEntries(
    Object.entries(guns).map(([id, root]) => {
      const muzzle = findByPrefix(root, "muzzle"); // 칼에는 없다
      const magazine = findByPrefix(root, "magazine"); // 칼에는 없다
      let flash = null;
      if (muzzle) {
        flash = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: flashTexture, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
        );
        flash.scale.setScalar(id === "pistol" ? 0.14 : 0.22);
        flash.visible = false;
        muzzle.add(flash);
      }
      const item = root.userData.item ?? root;
      return [id, { root, item, base: root.position.clone(), flash, magazine, magBase: magazine?.position.clone() }];
    }),
  );

  const decalGeo = new THREE.PlaneGeometry(0.07, 0.07);
  const decalMat = new THREE.MeshBasicMaterial({
    map: decalTexture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
  });
  const decals = [];

  // 벽이나 바닥에 맞은 탄 자국 (되쏘는 과녁의 탄도 쓴다). hit 의 point, normal 은 평면도 좌표.
  function addDecal(hit) {
    if (!hit || hit.kind !== "world") return;
    const [px, py, pz] = hit.point;
    const [nx, ny, nz] = hit.normal;
    const d = decals.length < MAX_DECALS ? new THREE.Mesh(decalGeo, decalMat) : decals.shift();
    d.position.set(px + nx * 0.002, pz + nz * 0.002, -(py + ny * 0.002));
    d.lookAt(d.position.x + nx, d.position.y + nz, d.position.z - ny);
    d.rotateZ(Math.random() * Math.PI * 2);
    scene.add(d);
    decals.push(d);
  }

  let lastShotTick = -Infinity;
  let lastSwingTick = -Infinity;
  let lastThrowTick = -Infinity;

  return {
    // sim 이 낸 'shot' 일. point, normal 은 평면도 좌표.
    onShot(ev, tick) {
      lastShotTick = tick;
      const flash = views[ev.weapon]?.flash;
      if (flash) flash.material.rotation = Math.random() * Math.PI;
      addDecal(ev.hit);
    },

    addDecal,

    // sim 이 낸 'swing' 일 (칼)
    onSwing(ev, tick) {
      lastSwingTick = tick;
    },

    // sim 이 낸 'throw' 일 (수류탄)
    onThrow(ev, tick) {
      lastThrowTick = tick;
    },

    // 매 화면마다. tick 은 소수점이 있는 게임 시계, weapon 은 sim 의 지금 무기 상태.
    // 조준경으로 확대하면 무기를 감춘다 (화면에는 조준경 그림이 덮인다).
    update(tick, weapon) {
      for (const [id, v] of Object.entries(views)) v.root.visible = id === weapon.id && !weapon.scoped;
      const v = views[weapon.id];
      if (!v) return;
      const def = weaponDef(weapon.id);

      const since = tick - lastShotTick;
      if (v.flash) v.flash.visible = since >= 0 && since < FLASH_TICKS;

      // 반동: 뒤로 밀리고 총구가 들린다
      const kick = Math.max(0, 1 - since / KICK_TICKS);
      // 꺼내기: 화면 아래에서 올라온다
      let raise = 0; // 1 이면 화면 아래로 내려가 있다 (꺼내기), 음수면 위로 뻗는다 (던지기)
      if (weapon.drawStartTick !== null && tick < weapon.drawEndTick) {
        raise = 1 - easeOut(Math.min(1, Math.max(0, (tick - weapon.drawStartTick) / def.drawTicks)));
      }
      // 칼 휘두르기: 앞으로 찌르며 비스듬히 벤다
      const swingP = (tick - lastSwingTick) / Math.min(def.fireIntervalTicks, SWING_TICKS);
      const swing = def.kind === "melee" && swingP >= 0 && swingP < 1 ? Math.sin(swingP * Math.PI) : 0;
      // 수류탄 던지기: 앞으로 뻗었다가(손을 떠나면 안 보임) 새 수류탄을 아래에서 꺼내 올린다
      const throwP = (tick - lastThrowTick) / THROW_TICKS;
      if (def.kind === "grenade" && throwP >= 0 && throwP < 1) {
        if (throwP < 0.4) {
          raise = -0.6 * Math.sin((throwP / 0.4) * Math.PI); // 위로 뻗는다 (아래 raise 식에서 위쪽)
        } else {
          raise = Math.max(raise, 1 - easeOut((throwP - 0.4) / 0.6));
        }
        v.item.visible = !(throwP > 0.3 && throwP < 0.5); // 손을 떠난 수류탄만 잠깐 숨긴다
      }
      // 재장전: 총을 내려 기울이고, 탄창을 뺐다 끼운다
      let dip = 0;
      let magDrop = 0;
      if (weapon.reloadStartTick !== null && def.reloadTicks) {
        const p = Math.min(1, (tick - weapon.reloadStartTick) / def.reloadTicks);
        dip = Math.sin(p * Math.PI);
        magDrop = p < 0.55 ? Math.min(1, p / 0.2) : Math.max(0, 1 - (p - 0.55) / 0.15);
      }
      const b = v.base;
      v.root.position.set(b.x - 0.03 * dip - 0.08 * swing, b.y - 0.08 * dip - 0.25 * raise + 0.03 * swing, b.z + 0.04 * kick - 0.12 * swing);
      v.root.rotation.set(0.05 * kick - 0.25 * dip - 0.6 * raise - 0.5 * swing, 0.6 * swing, 0.5 * dip);
      if (v.magazine) {
        v.magazine.position.set(v.magBase.x, v.magBase.y - 0.3 * magDrop, v.magBase.z);
        v.magazine.visible = magDrop < 0.95;
      }
    },
  };
}

function easeOut(x) {
  return 1 - (1 - x) * (1 - x);
}
