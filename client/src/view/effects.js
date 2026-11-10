// 쏠 때의 겉모습 그리기: 총구 불꽃, 탄피, 총구 연기, 맞은 자리(총알 구멍, 먼지, 부스러기, 불꽃), 폭발이 남긴 그을음.
// 판정에는 관여하지 않는다.
// 무엇을 언제 어디에 둘지는 view/shotfx.js 와 view/impacts.js 가 게임 시계로 계산하고, 여기서는 그것을 three.js 로 그린다.
// 손과 총의 움직임(꺼내기, 장전, 쏠 때 튐, 휘두르기, 던지기)은 view/viewmodel.js 가 손 파일의 동작으로 한다.
//
// 그리는 양이 늘지 않게: 총알 구멍은 재질마다 인스턴스 메시 하나(합쳐 최대 IMPACT.holes.max 장), 부스러기와 맞은 불꽃은
// 인스턴스 메시 하나씩, 탄피는 종류마다 인스턴스 메시 하나(최대 SHOTFX.shell.max 개), 연기와 먼지는 정한 수의 스프라이트를
// 미리 만들어 돌려 쓴다. 오래 쏴도 그리는 물체 수가 그대로다.
// 좌표: sim 은 평면도(x 동쪽, y 북쪽, z 위), three.js 는 (x, z, -y).

import * as THREE from "three";

import { BLAST, IMPACT, SHOTFX, VIEW } from "../config.js";
import { flashAt, flashLook, puffAt, shellAt } from "./shotfx.js";
import { faceAxes, particleAt } from "./impacts.js";

const REST_TURN_TICKS = 4; // 탄피가 멈추면 이만큼 동안 옆으로 누운 자세로 돌아눕는다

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
// fx: { muzzle: [텍스처 4장], smoke: 텍스처, holes: { stone, wood, metal: 텍스처 }, blood: 핏자국 텍스처 }, shells: { rifle|pistol|sniper: 탄피 glb 장면 }, worldCamera, viewCamera
export function createEffects({ scene, views, fx, shells, worldCamera, viewCamera, baseFov }) {
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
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

  // ---------------------------------------------------- 총알 구멍: 재질마다 인스턴스 메시 하나
  // 면에서 IMPACT.holes.lift 만큼 띄우고, 깊이를 쓰지 않으며 다각형 깊이 밀기로 면 앞에 그려 깜빡이지 않게 한다
  const holeGeo = new THREE.PlaneGeometry(1, 1);
  const holeMeshes = {};
  for (const [material, map] of Object.entries(fx.holes)) {
    // 밉맵을 쓰지 않는다: 멀리서 구멍이 몇 픽셀로 줄 때 밉맵은 밝은 테와 어두운 가운데를 섞어 회색으로 만든다
    // (쇠 구멍이 10m 에서 어두운 가운데 1.6px). 원래 그림에서 바로 골라 가운데가 또렷하게 남는다 (harness/holes.mjs).
    // 2026-10-11 그림을 512px 로 키우며 밉맵을 켜 보니 6m, 10m 에서 나무와 쇠 구멍의 어두운 가운데가 0px 이 되어 다시 껐다
    map.generateMipmaps = false;
    map.minFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, roughness: 0.9, metalness: 0 });
    const mesh = new THREE.InstancedMesh(holeGeo, mat, IMPACT.holes.max);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.name = `holes_${material}`;
    mesh.receiveShadow = true;
    scene.add(mesh);
    holeMeshes[material] = mesh;
  }
  // 핏자국: 인스턴스 메시 하나 (최대 IMPACT.blood.stains.max 장). 구멍과 같이 면에 붙인다
  let stainMesh = null;
  if (fx.blood) {
    const mat = new THREE.MeshStandardMaterial({ map: fx.blood, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, roughness: 0.6, metalness: 0 });
    stainMesh = new THREE.InstancedMesh(holeGeo, mat, IMPACT.blood.stains.max);
    stainMesh.count = 0;
    stainMesh.frustumCulled = false;
    stainMesh.name = "blood_stains";
    stainMesh.receiveShadow = true;
    scene.add(stainMesh);
  }
  // 폭발이 남긴 그을음: 인스턴스 메시 하나 (최대 BLAST.scorch.max 장). 그림은 파일로 받지 않고 캔버스에 그린다
  // (첫 로딩에 0바이트, docs/화풍.md 2.5). 곱하기로 섞어 흰 곳은 그대로 두고 짙은 곳만 면을 그을린다.
  // 색 눈금을 건드리지 않게 톤 매핑을 끈다 (곱할 값이 1 보다 작아지면 그을음 없는 자리까지 어두워진다)
  const scorchMesh = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 128, 128);
    const blot = (x, y, r, dark) => {
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `rgb(${dark},${dark},${dark})`);
      grad.addColorStop(0.55, `rgba(${dark + 45},${dark + 42},${dark + 38},0.6)`);
      grad.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grad;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    };
    blot(64, 64, 50, 26); // 가운데 짙은 자국
    for (let i = 0; i < 7; i++) {
      // 둘레로 뻗은 얼룩 (한 가지 색 원판으로 보이지 않게)
      const a = (i / 7) * Math.PI * 2 + 0.4;
      blot(64 + Math.cos(a) * 33, 64 + Math.sin(a) * 33, 14 + (i % 3) * 7, 64);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, blending: THREE.MultiplyBlending, premultipliedAlpha: true, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const mesh = new THREE.InstancedMesh(holeGeo, mat, BLAST.scorch.max);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.name = "blast_scorch";
    scene.add(mesh);
    return mesh;
  })();
  let holeVersion = -1;
  const holeBasis = new THREE.Matrix4();
  function drawHoles(st) {
    if (st.version === holeVersion) return;
    holeVersion = st.version;
    const counts = Object.fromEntries(Object.keys(holeMeshes).map((k) => [k, 0]));
    for (const h of st.holes) {
      const mesh = holeMeshes[h.material];
      if (!mesh) continue;
      // 면 위 두 방향과 면 방향으로 놓고(평면 그림의 +z 가 면 바깥), 면 둘레로 정해 둔 만큼 돌린다
      const [u, v] = faceAxes(h.normal).map(toThree);
      const n = toThree(h.normal);
      holeBasis.makeBasis(u, v, n);
      q.setFromRotationMatrix(holeBasis).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), h.rot));
      m4.compose(toThree(h.pos), q, new THREE.Vector3(h.size, h.size, 1));
      mesh.setMatrixAt(counts[h.material]++, m4);
    }
    for (const [k, mesh] of Object.entries(holeMeshes)) {
      mesh.count = counts[k];
      mesh.instanceMatrix.needsUpdate = true;
    }
    {
      // 그을음 (폭발, view/impacts.js 의 addBlastMarks)
      let n = 0;
      for (const h of st.scorches ?? []) {
        holeBasis.makeBasis(...faceAxes(h.normal).map(toThree), toThree(h.normal));
        q.setFromRotationMatrix(holeBasis).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), h.rot));
        m4.compose(toThree(h.pos), q, new THREE.Vector3(h.size, h.size, 1));
        scorchMesh.setMatrixAt(n++, m4);
      }
      scorchMesh.count = n;
      scorchMesh.instanceMatrix.needsUpdate = true;
    }
    if (stainMesh) {
      let n = 0;
      for (const h of st.stains ?? []) {
        holeBasis.makeBasis(...faceAxes(h.normal).map(toThree), toThree(h.normal));
        q.setFromRotationMatrix(holeBasis).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), h.rot));
        m4.compose(toThree(h.pos), q, new THREE.Vector3(h.size, h.size, 1));
        stainMesh.setMatrixAt(n++, m4);
      }
      stainMesh.count = n;
      stainMesh.instanceMatrix.needsUpdate = true;
    }
  }

  // ---------------------------------------------------- 맞은 자리에서 튀는 것
  // 돌 부스러기와 나무 조각: 작은 상자 (인스턴스마다 색). 쇠의 불꽃: 날아가는 방향으로 늘인 밝은 막대 (더하기 섞기)
  const chipMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), IMPACT.particles.max);
  chipMesh.count = 0;
  chipMesh.frustumCulled = false;
  chipMesh.name = "impact_chips";
  chipMesh.setColorAt(0, new THREE.Color(1, 1, 1));
  scene.add(chipMesh);
  const sparkMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(...IMPACT.metal.sparks.color), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false }), IMPACT.particles.max);
  sparkMesh.count = 0;
  sparkMesh.frustumCulled = false;
  sparkMesh.name = "impact_sparks";
  scene.add(sparkMesh);
  // 피 안개 판 그림 (기획서 3-7, docs/화풍.md 2.6): 그림 파일 없이 여기서 그린다. 지름의 60% 까지 짙고 바깥 40% 에서 옅어지며 가장자리에
  // 얼룩이 진다. 연기 판(fx.smoke)은 가장자리로 갈수록 천천히 옅어져, 옅은 파랑 군복 위에서는 판의 작은 가운데만 피 색으로 남고
  // 나머지는 분홍으로 섞였다
  const mistMap = (() => {
    const N = 64;
    const c = document.createElement("canvas");
    c.width = c.height = N;
    const g = c.getContext("2d");
    const img = g.createImageData(N, N);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const dx = (x + 0.5) / N - 0.5;
        const dy = (y + 0.5) / N - 0.5;
        const r = Math.hypot(dx, dy) * 2;
        const ang = Math.atan2(dy, dx);
        const edge = 0.78 + 0.12 * Math.sin(ang * 5 + 1.3) + 0.06 * Math.sin(ang * 11);
        const a = r < 0.6 * edge ? 1 : Math.max(0, 1 - (r - 0.6 * edge) / (edge - 0.6 * edge));
        const i = (y * N + x) * 4;
        img.data.set([255, 255, 255, Math.round(255 * a)], i);
      }
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const dustSprites = Array.from({ length: IMPACT.particles.dustMax }, () => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: fx.smoke, transparent: true, depthWrite: false, opacity: 0 }));
    sp.visible = false;
    scene.add(sp);
    return sp;
  });
  const chipColor = new THREE.Color();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const velDir = new THREE.Vector3();
  // 재료에 minDeg 가 있으면 화면에서 그 각도 아래로 작아지지 않는다 (피 안개, config.js 의 IMPACT.bloodMist)
  const atLeast = (size, minDeg, pos) => (minDeg ? Math.max(size, worldCamera.position.distanceTo(pos) * Math.tan((minDeg * Math.PI) / 180)) : size);
  function drawParticles(st, alpha, tickNow) {
    let chips = 0, sparks = 0, dust = 0;
    for (const p of st.particles) {
      const a = particleAt(p, alpha, tickNow);
      if (!a) continue;
      const pos = toThree(a.pos);
      const M = IMPACT[p.material];
      if (p.type === "chip" && M.chips?.minDeg) a.size = atLeast(a.size, M.chips.minDeg, pos);
      if (p.type === "dust" && M.dust?.minDeg) a.size = atLeast(a.size, M.dust.minDeg, pos);
      if (p.type === "chip") {
        q.setFromAxisAngle(up, p.rot + p.spin * (tickNow - p.born) * (1 / 60));
        m4.compose(pos, q, new THREE.Vector3(a.size, a.size, a.size * p.length));
        chipMesh.setMatrixAt(chips, m4);
        const c = IMPACT[p.material].chips.color;
        chipMesh.setColorAt(chips++, chipColor.setRGB(c[0], c[1], c[2]));
      } else if (p.type === "spark") {
        velDir.copy(toThree(a.vel)).normalize();
        q.setFromUnitVectors(zAxis, velDir);
        const fade = 1 - a.age;
        m4.compose(pos, q, new THREE.Vector3(0.006 * fade + 0.0015, 0.006 * fade + 0.0015, p.length * fade));
        sparkMesh.setMatrixAt(sparks++, m4);
      } else if (dust < dustSprites.length) {
        const sp = dustSprites[dust++];
        sp.visible = true;
        sp.position.copy(pos);
        sp.scale.setScalar(a.size);
        sp.material.color.setHex(IMPACT[p.material].dust.color);
        sp.material.map = p.material === "bloodMist" ? mistMap : fx.smoke;
        sp.material.opacity = (IMPACT[p.material].dust.alpha ?? 0.85) * (1 - a.age) * Math.min(1, a.age * 8);
        sp.material.rotation = p.rot;
      }
    }
    chipMesh.count = chips;
    chipMesh.instanceMatrix.needsUpdate = true;
    if (chipMesh.instanceColor) chipMesh.instanceColor.needsUpdate = true;
    sparkMesh.count = sparks;
    sparkMesh.instanceMatrix.needsUpdate = true;
    for (let i = dust; i < dustSprites.length; i++) dustSprites[i].visible = false;
    return { chips, sparks, dust };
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
    camS.fov = baseFov?.() ?? VIEW.fov; // 설정의 시야각 (기획서 4-8)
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

  let lastParticles = { chips: 0, sparks: 0, dust: 0 };
  const qFly = new THREE.Quaternion();
  const qRest = new THREE.Quaternion();
  const shellScale = new THREE.Vector3().setScalar(SHOTFX.shell.scale);
  const tmpAxis = new THREE.Vector3();

  return {
    // sim 이 낸 'shot' 일. 불꽃의 모양은 쏜 틱으로 정한다. (맞은 자리는 impacts 상태를 update 에서 그린다)
    onShot(ev, tick) {
      const f = flashes[ev.weapon];
      if (f) {
        f.tick = tick;
        f.look = flashLook(tick);
      }
    },

    ejectFrom,
    muzzleWorld,

    // 매 화면마다. tickNow 는 소수점이 있는 게임 시계, alpha 는 두 틱 사이, weapon 은 sim 의 지금 무기,
    // st 는 shotfx 상태, hits 는 impacts 상태.
    update(tickNow, weapon, alpha, st, hits) {
      drawHoles(hits);
      lastParticles = drawParticles(hits, alpha, tickNow);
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
        holes: Object.fromEntries(Object.entries(holeMeshes).map(([k, m]) => [k, m.count])),
        stains: stainMesh?.count ?? 0,
        scorches: scorchMesh.count,
        particles: lastParticles,
        objects: { holeMeshes: Object.keys(holeMeshes).length, shellMeshes: Object.keys(shellMeshes).length, puffSprites: puffSprites.length, dustSprites: dustSprites.length },
      };
    },
  };
}
