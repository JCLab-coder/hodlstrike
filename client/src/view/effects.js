// 쏠 때의 겉모습 그리기: 총구 불꽃, 탄 자국, 탄피, 총구 연기. 판정에는 관여하지 않는다.
// 무엇을 언제 어디에 둘지는 view/shotfx.js 가 게임 시계로 계산하고, 여기서는 그것을 three.js 로 그린다.
// 손과 총의 움직임(꺼내기, 장전, 쏠 때 튐, 휘두르기, 던지기)은 view/viewmodel.js 가 손 파일의 동작으로 한다.
//
// 그리는 양이 늘지 않게: 탄 자국은 인스턴스 메시 하나(최대 MAX_DECALS 장), 탄피는 종류마다 인스턴스 메시 하나(최대 SHOTFX.shell.max 개),
// 연기는 SHOTFX.smoke.max 장의 스프라이트를 미리 만들어 돌려 쓴다. 오래 쏴도 그리는 물체 수가 그대로다.
// 좌표: sim 은 평면도(x 동쪽, y 북쪽, z 위), three.js 는 (x, z, -y).

import * as THREE from "three";

import { SHOTFX, VIEW } from "../config.js";
import { flashAt, flashLook, puffAt, shellAt } from "./shotfx.js";

const MAX_DECALS = 120;
const REST_TURN_TICKS = 4; // 탄피가 멈추면 이만큼 동안 옆으로 누운 자세로 돌아눕는다

// 캔버스에 그려 텍스처를 만든다 (그림 파일을 받지 않는다)
function canvasTexture(size, draw) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d"), size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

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

const toThree = (p) => new THREE.Vector3(p[0], p[2], -p[1]);
const toPlan = (v) => [v.x, -v.z, v.y];

// scene: 세상 장면, views: viewmodels.views (무기마다 1인칭 묶음 view 와 그 안의 무기 item),
// fx: { muzzle: [텍스처 4장], smoke: 텍스처 }, shells: { rifle|pistol|sniper: 탄피 glb 장면 }, worldCamera, viewCamera
export function createEffects({ scene, views, fx, shells, worldCamera, viewCamera }) {
  // ---------------------------------------------------- 총구 불꽃: 1인칭 장면의 총구 노드에 붙인다
  // 무기마다 그림 넷의 재질 (불꽃 하나는 쏠 때마다 넷 가운데 하나로 갈아 끼운다)
  const flashes = {};
  for (const [id, v] of Object.entries(views)) {
    const muzzle = findByPrefix(v.view, "muzzle");
    if (!muzzle || !(id in SHOTFX.flash.size)) continue;
    const mats = fx.muzzle.map((map) => new THREE.SpriteMaterial({ map, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    const sprite = new THREE.Sprite(mats[0]);
    sprite.visible = false;
    muzzle.add(sprite);
    // 총구 노드 좌표에서 총의 앞(-z, 무기 파일의 앞) 방향. 노드가 돌아가 있으면 그만큼 돌려 둔다
    const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(muzzle.quaternion.clone().invert());
    flashes[id] = { sprite, mats, ahead, look: null, tick: -Infinity };
  }

  // ---------------------------------------------------- 탄 자국: 인스턴스 메시 하나에 최근 MAX_DECALS 장 (넘으면 가장 오래된 자리에 덮어 쓴다)
  const decalGeo = new THREE.PlaneGeometry(0.07, 0.07);
  const decalMat = new THREE.MeshBasicMaterial({ map: decalTexture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  const decalMesh = new THREE.InstancedMesh(decalGeo, decalMat, MAX_DECALS);
  decalMesh.count = 0;
  decalMesh.frustumCulled = false;
  decalMesh.name = "decals";
  scene.add(decalMesh);
  let decalNext = 0;
  const dummy = new THREE.Object3D();

  // 벽이나 바닥에 맞은 탄 자국 (되쏘는 과녁의 탄도 쓴다). hit 의 point, normal 은 평면도 좌표.
  function addDecal(hit) {
    if (!hit || hit.kind !== "world") return;
    const [px, py, pz] = hit.point;
    const [nx, ny, nz] = hit.normal;
    dummy.position.set(px + nx * 0.002, pz + nz * 0.002, -(py + ny * 0.002));
    dummy.lookAt(dummy.position.x + nx, dummy.position.y + nz, dummy.position.z - ny);
    dummy.rotateZ(Math.random() * Math.PI * 2);
    dummy.updateMatrix();
    decalMesh.setMatrixAt(decalNext, dummy.matrix);
    decalMesh.instanceMatrix.needsUpdate = true;
    decalNext = (decalNext + 1) % MAX_DECALS;
    decalMesh.count = Math.min(MAX_DECALS, decalMesh.count + 1);
  }

  // ---------------------------------------------------- 탄피: 종류마다 인스턴스 메시 하나
  const shellMeshes = {};
  for (const [kind, gltf] of Object.entries(shells)) {
    let src = null;
    gltf.scene.traverse((o) => {
      if (!src && o.isMesh) src = o;
    });
    const mat = src.material.clone();
    // 둘레를 비출 환경 그림이 없어 금속 1 이면 검게 보인다. 해 아래에서 황동으로 보이게 금속을 낮춘다
    mat.color.setRGB(0.5, 0.3, 0.07); // 진한 황동 (밝은 해 아래에서 희게 날아가지 않게)
    mat.metalness = 0.35;
    mat.roughness = 0.45;
    const mesh = new THREE.InstancedMesh(src.geometry, mat, SHOTFX.shell.max);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.name = `shells_${kind}`;
    scene.add(mesh);
    shellMeshes[kind] = mesh;
  }

  // ---------------------------------------------------- 총구 연기: 스프라이트를 미리 만들어 돌려 쓴다
  const puffSprites = Array.from({ length: SHOTFX.smoke.max }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: fx.smoke, color: SHOTFX.smoke.color, transparent: true, depthWrite: false, opacity: 0 }));
    s.visible = false;
    scene.add(s);
    return s;
  });

  // ---------------------------------------------------- 1인칭 총의 한 점을 세상으로
  // 1인칭 장면은 눈이 원점인 좁은 시야각 카메라로 그린다. 그 점이 화면에 보이는 자리(같은 화면 자리)와 눈에서의 거리를
  // 그대로 두고, 세상 카메라(넓은 시야각 VIEW.fov, 확대 안 함)의 그 방향으로 옮긴다. 방향은 눈 기준을 세상 기준으로 돌린다.
  const camS = new THREE.PerspectiveCamera(VIEW.fov, 1, 0.05, 10);
  camS.rotation.order = "YXZ";
  function placeCam(eye, aim) {
    camS.aspect = worldCamera.aspect;
    camS.updateProjectionMatrix();
    camS.position.copy(toThree(eye));
    camS.rotation.set(aim.pitch, aim.yaw, 0);
    camS.updateMatrixWorld(true);
    viewCamera.updateMatrixWorld(true);
  }
  function viewPointToWorld(pView) {
    const ndc = pView.clone().project(viewCamera);
    const dir = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(camS).sub(camS.position).normalize();
    return camS.position.clone().addScaledVector(dir, pView.length());
  }

  // 무기 id 의 배출구에서 탄피가 나갈 자리, 속도, 방향 (eye: 평면도의 눈, aim: 보는 yaw, pitch 라디안, vel: 몸의 속도)
  function ejectFrom(id, eye, aim, vel, shellVelocity, tick) {
    const v = views[id];
    if (!v || !(id in SHOTFX.shell.port)) return null;
    v.view.updateMatrixWorld(true);
    placeCam(eye, aim);
    const port = new THREE.Vector3(...SHOTFX.shell.port[id]).applyMatrix4(v.item.matrixWorld);
    const pos = viewPointToWorld(port);
    const toWorld = new THREE.Quaternion().setFromRotationMatrix(v.item.matrixWorld).premultiply(camS.quaternion);
    const dir = new THREE.Vector3(...SHOTFX.shell.dir).applyQuaternion(toWorld);
    const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(toWorld);
    return { pos: toPlan(pos), vel: shellVelocity(id, toPlan(dir), vel, tick), q0: toWorld.toArray(), axis: axis.toArray() };
  }

  // 무기 id 의 총구가 세상에서 있는 자리 (평면도)
  function muzzleWorld(id, eye, aim) {
    const f = flashes[id];
    if (!f) return null;
    views[id].view.updateMatrixWorld(true);
    placeCam(eye, aim);
    return toPlan(viewPointToWorld(f.sprite.parent.getWorldPosition(new THREE.Vector3())));
  }

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const qFly = new THREE.Quaternion();
  const qRest = new THREE.Quaternion();
  const shellScale = new THREE.Vector3().setScalar(SHOTFX.shell.scale);
  const up = new THREE.Vector3(0, 1, 0);
  const tmpAxis = new THREE.Vector3();

  return {
    // sim 이 낸 'shot' 일. 불꽃의 모양은 쏜 틱으로 정한다.
    onShot(ev, tick) {
      const f = flashes[ev.weapon];
      if (f) {
        f.tick = tick;
        f.look = flashLook(tick);
      }
      addDecal(ev.hit);
    },

    addDecal,
    ejectFrom,
    muzzleWorld,

    // 매 화면마다. tickNow 는 소수점이 있는 게임 시계, alpha 는 두 틱 사이, weapon 은 sim 의 지금 무기, st 는 shotfx 상태.
    update(tickNow, weapon, alpha, st) {
      for (const [id, f] of Object.entries(flashes)) {
        const a = id === weapon.id && f.look ? flashAt(tickNow - f.tick) : null;
        f.sprite.visible = !!a;
        if (!a) continue;
        f.sprite.material = f.mats[f.look.variant];
        f.sprite.material.rotation = f.look.rotation;
        f.sprite.material.opacity = a.opacity;
        const size = SHOTFX.flash.size[id] * f.look.scale * a.size;
        f.sprite.scale.setScalar(size);
        f.sprite.position.copy(f.ahead).multiplyScalar(size * SHOTFX.flash.ahead);
      }

      const counts = Object.fromEntries(Object.keys(shellMeshes).map((k) => [k, 0]));
      for (const sh of st.shells) {
        const mesh = shellMeshes[sh.kind];
        if (!mesh) continue;
        const s = shellAt(sh, alpha, tickNow);
        tmpAxis.fromArray(sh.axis);
        qFly.setFromAxisAngle(tmpAxis, s.angle).multiply(q.fromArray(sh.q0));
        if (s.resting) {
          // 멈추면 길이 방향을 눕혀 바닥에 옆으로 누운 자세로 (정해 둔 방향으로), 몇 틱 동안 돌아눕는다
          qRest.setFromAxisAngle(up, sh.restYaw);
          const k = Math.min(1, Math.max(0, (tickNow - sh.restTick) / REST_TURN_TICKS));
          qFly.slerp(qRest, k);
        }
        m4.compose(toThree(s.pos), qFly, shellScale);
        mesh.setMatrixAt(counts[sh.kind]++, m4);
      }
      for (const [kind, mesh] of Object.entries(shellMeshes)) {
        mesh.count = counts[kind];
        mesh.instanceMatrix.needsUpdate = true;
      }

      let i = 0;
      for (const p of st.puffs) {
        const a = puffAt(p, tickNow);
        if (!a || i >= puffSprites.length) continue;
        const sp = puffSprites[i++];
        sp.visible = true;
        sp.position.copy(toThree(a.pos));
        sp.scale.setScalar(a.size);
        sp.material.opacity = a.opacity;
        sp.material.rotation = p.rot;
      }
      for (; i < puffSprites.length; i++) puffSprites[i].visible = false;
    },

    // 하네스가 읽는 것: 보이는 불꽃, 탄피 수, 연기 수
    debug(weapon) {
      const f = flashes[weapon.id];
      return {
        flash: f?.sprite.visible ? { variant: f.look.variant, rotation: +f.look.rotation.toFixed(4), scale: +f.sprite.scale.x.toFixed(4), opacity: +f.sprite.material.opacity.toFixed(3) } : null,
        shells: Object.fromEntries(Object.entries(shellMeshes).map(([k, m]) => [k, m.count])),
        puffs: puffSprites.filter((s) => s.visible).length,
        objects: { decals: decalMesh.count, shellMeshes: Object.keys(shellMeshes).length, puffSprites: puffSprites.length },
      };
    },
  };
}
