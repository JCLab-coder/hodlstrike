// 쏠 때의 겉모습: 총구 불꽃과 탄흔. 판정에는 관여하지 않는다. 게임 시계의 틱(소수점 포함)으로 움직인다.
// 손과 총의 움직임(꺼내기, 장전, 쏠 때 튐, 휘두르기, 던지기)은 view/viewmodel.js 가 손 파일의 동작으로 한다.

import * as THREE from "three";

const FLASH_TICKS = 2; // 총구 불꽃이 보이는 틱 수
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
  // guns: { 무기 id: 1인칭 묶음 }. 총구 노드에 불꽃을 붙인다 (칼과 수류탄에는 총구가 없다).
  const flashes = {};
  for (const [id, root] of Object.entries(guns)) {
    const muzzle = findByPrefix(root, "muzzle");
    if (!muzzle) continue;
    const flash = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: flashTexture, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    flash.scale.setScalar(id === "pistol" ? 0.14 : 0.22);
    flash.visible = false;
    muzzle.add(flash);
    flashes[id] = flash;
  }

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
  let lastShotWeapon = null;

  return {
    // sim 이 낸 'shot' 일. point, normal 은 평면도 좌표.
    onShot(ev, tick) {
      lastShotTick = tick;
      lastShotWeapon = ev.weapon;
      const flash = flashes[ev.weapon];
      if (flash) flash.material.rotation = Math.random() * Math.PI;
      addDecal(ev.hit);
    },

    addDecal,

    // 매 화면마다. tick 은 소수점이 있는 게임 시계, weapon 은 sim 의 지금 무기 상태.
    update(tick, weapon) {
      const since = tick - lastShotTick;
      for (const [id, flash] of Object.entries(flashes)) {
        flash.visible = id === weapon.id && id === lastShotWeapon && since >= 0 && since < FLASH_TICKS;
      }
    },
  };
}
