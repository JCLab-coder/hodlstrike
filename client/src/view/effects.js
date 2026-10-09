// 쏠 때의 겉모습: 총구 불꽃, 탄흔, 총의 반동과 재장전 동작. 판정에는 관여하지 않는다.
// 모두 게임 시계의 틱(소수점 포함)으로 움직인다.

import * as THREE from "three";
import { weaponDef } from "../weapons.js";

const FLASH_TICKS = 2; // 총구 불꽃이 보이는 틱 수
const KICK_TICKS = 5; // 반동으로 밀린 총이 돌아오는 틱 수
const MAX_DECALS = 120;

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

export function createEffects(scene, gunRoot) {
  const muzzle = gunRoot.getObjectByName("muzzle");
  const magazine = gunRoot.getObjectByName("magazine");
  const magBase = magazine.position.clone();
  const gunBase = gunRoot.position.clone();

  const flash = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: flashTexture, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
  );
  flash.scale.setScalar(0.22);
  flash.visible = false;
  muzzle.add(flash);

  const decalGeo = new THREE.PlaneGeometry(0.07, 0.07);
  const decalMat = new THREE.MeshBasicMaterial({
    map: decalTexture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
  });
  const decals = [];

  let lastShotTick = -Infinity;

  return {
    // sim 이 낸 'shot' 일. point, normal 은 평면도 좌표.
    onShot(ev, tick) {
      lastShotTick = tick;
      flash.material.rotation = Math.random() * Math.PI;
      if (!ev.hit || ev.hit.kind !== "world") return;
      const [px, py, pz] = ev.hit.point;
      const [nx, ny, nz] = ev.hit.normal;
      const d = decals.length < MAX_DECALS ? new THREE.Mesh(decalGeo, decalMat) : decals.shift();
      d.position.set(px + nx * 0.002, pz + nz * 0.002, -(py + ny * 0.002));
      d.lookAt(d.position.x + nx, d.position.y + nz, d.position.z - ny);
      d.rotateZ(Math.random() * Math.PI * 2);
      scene.add(d);
      decals.push(d);
    },

    // 매 화면마다. tick 은 소수점이 있는 게임 시계, weapon 은 sim 의 총 상태.
    update(tick, weapon) {
      const since = tick - lastShotTick;
      flash.visible = since >= 0 && since < FLASH_TICKS;

      // 반동: 뒤로 밀리고 총구가 들린다
      const kick = Math.max(0, 1 - since / KICK_TICKS);
      // 재장전: 총을 내려 기울이고, 탄창을 뺐다 끼운다
      let dip = 0;
      let magDrop = 0;
      if (weapon.reloadStartTick !== null) {
        const p = Math.min(1, (tick - weapon.reloadStartTick) / weaponDef(weapon.id).reloadTicks);
        dip = Math.sin(p * Math.PI);
        magDrop = p < 0.55 ? Math.min(1, p / 0.2) : Math.max(0, 1 - (p - 0.55) / 0.15);
      }
      gunRoot.position.set(gunBase.x - 0.03 * dip, gunBase.y - 0.08 * dip, gunBase.z + 0.04 * kick);
      gunRoot.rotation.set(0.05 * kick - 0.25 * dip, 0, 0.5 * dip);
      magazine.position.set(magBase.x, magBase.y - 0.3 * magDrop, magBase.z);
      magazine.visible = magDrop < 0.95;
    },
  };
}
