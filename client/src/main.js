// 첫 화면: 골목 블록을 1인칭으로 걷고 과녁 봇을 쏜다.
// 게임 규칙(움직임, 판정, 체력, 탄)은 sim/ 이 평면도 좌표(x 동쪽, y 북쪽, z 위)로 정하고,
// 여기서는 입력을 넘기고 결과를 three.js 좌표(x, z, -y)로 옮겨 그리고 소리를 낸다.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { Sky } from "three/addons/objects/Sky.js";

import plan from "../../maps/map_block.json";
import mapUrl from "../../assets/map_block.glb?url";
import rifleUrl from "../../assets/rifle_v1.glb?url";
import sniperUrl from "../../assets/sniper_v1.glb?url";
import pistolUrl from "../../assets/pistol_v1.glb?url";
import knifeUrl from "../../assets/knife_v1.glb?url";
import fragUrl from "../../assets/frag_v1.glb?url";
import flashUrl from "../../assets/flash_v1.glb?url";
import smokeUrl from "../../assets/smoke_v1.glb?url";
import armsUrl from "../../assets/arms_v1.glb?url";

import { HEALTH, TICK_SECONDS, VIEW, ticks } from "./config.js";
import { WEAPON_ORDER, weaponDef } from "./weapons.js";
import { createClock, advanceClock } from "./clock.js";
import { createInput } from "./input.js";
import { sounds, unlock as unlockAudio } from "./audio.js";
import { createGame, stepGame } from "./sim/game.js";
import { flashWhite } from "./sim/grenade.js";
import { hitDirection } from "./sim/health.js";
import { createGrenadeViews } from "./view/grenades.js";
import { eyeHeight } from "./sim/player.js";
import { createEffects } from "./view/effects.js";
import { createTargetViews } from "./view/targets.js";

// 해의 자리: 남서쪽 하늘, 높이 50도. 골목 바닥에 그림자가 지게 한다.
const SUN_ELEVATION = 50;
const SUN_AZIMUTH = 215; // 북쪽에서 시계 방향 (도)
// 머리를 맞힌 뒤 '헤드샷' 표시가 보이는 시간. 끝의 FADE 동안 옅어진다.
const HEADSHOT_SHOW_TICKS = ticks(0.8);
const HEADSHOT_FADE_TICKS = ticks(0.2);
// 맞았을 때: 화면 가장자리가 붉어지고 맞은 방향 화살표가 뜬다. 이 시간 동안 고르게 옅어진다.
const HURT_TICKS = ticks(1.2);
const DEAD_EYE_HEIGHT = 0.35; // 쓰러졌을 때 눈높이 (바닥에 누운 높이)
// 무기 id 마다 1인칭 모양 파일과 그 안의 맨 위 물체 이름 (blender/weapons_v1.py)
const WEAPON_MODELS = {
  rifle: { url: rifleUrl, root: "rifle_v1" },
  sniper: { url: sniperUrl, root: "sniper_v1" },
  pistol: { url: pistolUrl, root: "pistol_v1" },
  knife: { url: knifeUrl, root: "knife_v1" },
  frag: { url: fragUrl, root: "frag_v1" },
  flash: { url: flashUrl, root: "flash_v1" },
  smoke: { url: smokeUrl, root: "smoke_v1" },
};

const canvas = document.querySelector("#game");
const overlay = document.querySelector("#overlay");
const status = document.querySelector("#status");
const crosshair = document.querySelector("#crosshair");
const hud = {
  ammo: document.querySelector("#ammo"),
  mag: document.querySelector("#mag"),
  hits: document.querySelector("#hits"),
  reloading: document.querySelector("#reloading"),
  headshot: document.querySelector("#headshot"),
  weapon: document.querySelector("#weapon"),
  scope: document.querySelector("#scope"),
  blind: document.querySelector("#blind"),
  hp: document.querySelector("#hp"),
  armor: document.querySelector("#armor"),
  hurt: document.querySelector("#hurt"),
  hurtArrow: document.querySelector("#hurt-arrow"),
  down: document.querySelector("#down"),
  downTime: document.querySelector("#down-time"),
};
let lastHeadshotTick = null; // 마지막으로 머리를 맞힌 틱

// ------------------------------------------------------------ 그리기 준비

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.6;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.autoClear = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(VIEW.fov, 1, 0.05, 500);
camera.rotation.order = "YXZ";

// 총은 따로 된 장면에 두고 맵 위에 덧그린다. 벽에 붙어도 총이 벽을 파고들지 않는다.
const viewScene = new THREE.Scene();
// 손과 총은 세상과 다른 좁은 시야각으로 그린다 (조준경 확대는 세상 카메라에만 걸린다)
const viewCamera = new THREE.PerspectiveCamera(VIEW.viewmodelFov, 1, 0.01, 10);

// ------------------------------------------------------------ 하늘과 햇빛

const sunDir = new THREE.Vector3().setFromSphericalCoords(
  1,
  THREE.MathUtils.degToRad(90 - SUN_ELEVATION),
  THREE.MathUtils.degToRad(180 - SUN_AZIMUTH), // three.js 의 북쪽은 -z
);

const sky = new Sky();
sky.scale.setScalar(1000);
const skyU = sky.material.uniforms;
skyU.turbidity.value = 6;
skyU.rayleigh.value = 1.5;
skyU.mieCoefficient.value = 0.005;
skyU.mieDirectionalG.value = 0.8;
skyU.sunPosition.value.copy(sunDir);
scene.add(sky);

// 하늘로 주변광 지도를 만들어 금속과 거친 면이 하늘빛을 받게 한다
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
envScene.add(sky.clone());
const envMap = pmrem.fromScene(envScene).texture;
scene.environment = envMap;
scene.environmentIntensity = 0.35;
viewScene.environment = envMap;
viewScene.environmentIntensity = 0.3;

const MAP_CENTER = new THREE.Vector3(plan.size[0] / 2, 0, -plan.size[1] / 2);
const sun = new THREE.DirectionalLight(0xfff1dc, 4.0);
sun.position.copy(MAP_CENTER).addScaledVector(sunDir, 30);
sun.target.position.copy(MAP_CENTER);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const half = Math.max(...plan.size) * 0.8;
Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 70 });
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0xbfd6ff, 0x8a7356, 0.35));

const viewSun = new THREE.DirectionalLight(0xfff1dc, 2.0);
viewScene.add(viewSun, viewSun.target);
viewScene.add(new THREE.HemisphereLight(0xbfd6ff, 0x8a7356, 0.4));

// ------------------------------------------------------------ 게임 상태

const game = createGame(plan, 1);
const player = game.player;
const prev = { x: player.x, y: player.y, z: player.z, eye: eyeHeight(player), recoilYaw: 0, recoilPitch: 0 };
const clock = createClock();
// 게임 시계 손잡이. 하네스가 시계를 멈추고 틱을 직접 넘길 때 쓴다 (평소에는 그대로 둔다).
const control = { paused: false, beforeTick: null, afterTick: null };

const input = createInput(canvas, player.yaw, (locked) => {
  overlay.hidden = locked;
  if (locked) unlockAudio();
});

let effects = null;
let grenadeViews = null;
const updateTargets = createTargetViews(scene, game.targets);

// ------------------------------------------------------------ 재료 불러오기

const loader = new GLTFLoader();

async function loadAssets() {
  const [map, arms, ...guns] = await Promise.all(
    [mapUrl, armsUrl, ...WEAPON_ORDER.map((id) => WEAPON_MODELS[id].url)].map((u) => loader.loadAsync(u)),
  );

  map.scene.traverse((o) => {
    if (!o.isMesh) return;
    const glass = [o.material].flat().some((m) => m.transparent);
    o.castShadow = !glass;
    o.receiveShadow = true;
  });
  scene.add(map.scene);

  // 무기마다 1인칭 묶음: 카메라 기준 viewOffset 자리에 무기(viewRoll, viewTilt, viewYaw 만큼 돌림)와 그 무기를 쥔 손.
  // 손 파일(blender/arms_v1.py)은 원점이 눈이고, 무기마다 쥔 자세 hold_<id> 를 동작으로 가진다.
  // 손을 묶음 안에 눈 자리(-viewOffset)로 두어, 반동과 재장전으로 묶음이 움직이면 손도 같이 움직인다.
  const views = {};
  const thrown = {}; // 던진 수류탄 모양 (맵 장면에 복제해 쓴다)
  WEAPON_ORDER.forEach((id, i) => {
    const root = guns[i].scene.getObjectByName(WEAPON_MODELS[id].root);
    if (!root) throw new Error(`${id} 모양 파일에 ${WEAPON_MODELS[id].root} 가 없다`);
    const view = new THREE.Group();
    view.name = `view_${id}`;
    view.position.fromArray(root.userData.viewOffset);
    const pivot = new THREE.Group();
    // 앞뒤 축으로 viewRoll 만큼 비틀고(윗면이 오른쪽), 앞을 viewTilt 만큼 들고, 총구를 viewYaw 만큼 돌린다.
    // blender/arms_v1.py 가 손을 같은 순서(Blender Rz·Rx·Ry)로 맞춘다. three.js 의 z 축은 뒤를 보므로 roll 은 부호를 바꾼다.
    const deg = THREE.MathUtils.degToRad;
    pivot.rotation.set(deg(root.userData.viewTilt ?? 0), deg(root.userData.viewYaw ?? 0), -deg(root.userData.viewRoll ?? 0), "YXZ");
    pivot.add(guns[i].scene);
    view.add(pivot);
    const hands = cloneSkinned(arms.scene);
    hands.position.fromArray(root.userData.viewOffset).negate();
    const clip = arms.animations.find((a) => a.name === `hold_${id}`);
    if (!clip) throw new Error(`손 파일에 hold_${id} 자세가 없다`);
    const mixer = new THREE.AnimationMixer(hands);
    mixer.clipAction(clip).play();
    mixer.update(0);
    hands.traverse((o) => {
      if (o.isMesh) o.frustumCulled = false; // 뼈로 움직인 손은 처음 상자와 자리가 달라 잘못 잘릴 수 있다
    });
    view.add(hands);
    view.userData.item = guns[i].scene; // 손에 든 물건만 (던지는 동안 수류탄만 숨긴다)
    viewScene.add(view);
    views[id] = view;
    if (weaponDef(id).kind === "grenade") thrown[id] = root;
  });
  effects = createEffects(scene, views);
  grenadeViews = createGrenadeViews(scene, thrown);
}

// sim 이 낸 일을 그림과 소리로 바꾼다
function handleEvent(ev, tick) {
  switch (ev.type) {
    case "shot":
      effects.onShot(ev, tick);
      sounds.shot(ev.weapon);
      break;
    case "swing":
      effects.onSwing(ev, tick);
      sounds.swing(ev.hit?.kind ?? null);
      break;
    case "draw":
      sounds.draw();
      break;
    case "throw":
      effects.onThrow(ev, tick);
      sounds.throw();
      break;
    case "bounce":
      sounds.bounce(ev.speed);
      break;
    case "burst":
      grenadeViews.onBurst(ev, tick);
      sounds.burst(ev.weapon);
      break;
    case "enemyShot":
      effects.addDecal(ev.hit);
      sounds.enemyShot();
      break;
    case "playerHit":
      sounds.hurt(ev.part === "head");
      break;
    case "playerDown":
      sounds.down();
      break;
    case "playerRespawn":
      // 마우스 시점도 시작 자리의 방향으로
      input.yaw = player.yaw;
      input.pitch = 0;
      Object.assign(prev, { x: player.x, y: player.y, z: player.z });
      break;
    case "footstep":
      sounds.footstep();
      break;
    case "scope":
      sounds.scope(ev.scoped);
      break;
    case "dry":
      sounds.dry();
      break;
    case "reloadStart":
      sounds.reloadStart(weaponDef(game.weapon.id).reloadTicks * TICK_SECONDS);
      break;
    case "reloadEnd":
      sounds.reloadEnd();
      break;
    case "hit":
      if (ev.part === "head") {
        sounds.headshot(ev.killed);
        lastHeadshotTick = tick;
      } else {
        sounds.hit(ev.killed);
      }
      crosshair.classList.remove("hit");
      void crosshair.offsetWidth; // 애니메이션을 처음부터 다시
      crosshair.classList.add("hit");
      break;
  }
}

// tick 은 소수점이 있는 게임 시계
function updateHud(tick) {
  const w = game.weapon;
  const { magSize, name } = weaponDef(w.id);
  hud.weapon.textContent = name;
  // 칼은 탄이 없다
  hud.ammo.textContent = magSize === null ? "-" : w.ammo;
  hud.ammo.classList.toggle("low", magSize !== null && w.ammo <= magSize / 5);
  hud.mag.textContent = magSize === null ? "" : `/ ${magSize}`;
  hud.scope.hidden = !w.scoped;
  // 체력과 방탄복
  const h = game.health;
  hud.hp.textContent = Math.ceil(h.hp);
  hud.hp.classList.toggle("low", h.hp <= 25);
  hud.armor.textContent = Math.ceil(h.armor);
  // 맞음: 가장자리가 붉고, 화살표가 쏜 쪽을 가리킨다 (돌아서면 화살표도 돈다)
  const hurtAge = h.lastHit ? tick - h.lastHit.tick : Infinity;
  const hurt = hurtAge >= 0 && hurtAge < HURT_TICKS ? (1 - hurtAge / HURT_TICKS) * Math.min(1, 0.4 + h.lastHit.damage / 25) : 0;
  hud.hurt.style.opacity = h.dead ? 0.9 : hurt;
  hud.hurtArrow.hidden = hurt <= 0 || h.dead;
  if (hurt > 0) {
    hud.hurtArrow.style.opacity = hurt;
    // 화면이 보는 쪽(마우스 시점)으로 재야 돌아설 때 화살표가 부드럽게 돈다
    const dir = hitDirection({ x: player.x, y: player.y, yaw: input.yaw }, h.lastHit.from);
    hud.hurtArrow.style.transform = `translate(-50%, -50%) rotate(${dir}deg)`;
  }
  // 쓰러짐
  hud.down.hidden = !h.dead;
  if (h.dead) hud.downTime.textContent = Math.max(0, Math.ceil((h.downTick + HEALTH.respawnTicks - tick) * TICK_SECONDS));

  // 섬광: 게임 시계로 하얗게 머물다 옅어진다 (sim/grenade.js 의 flashWhite)
  const white = flashWhite(game.blind, tick);
  hud.blind.style.opacity = white;
  hud.blind.hidden = white <= 0;
  crosshair.hidden = w.scoped || game.health.dead;
  hud.hits.textContent = game.stats.hits;
  hud.reloading.hidden = w.reloadEndTick === null;
  const age = lastHeadshotTick === null ? Infinity : tick - lastHeadshotTick;
  hud.headshot.hidden = !(age >= 0 && age < HEADSHOT_SHOW_TICKS);
  hud.headshot.style.opacity = Math.min(1, (HEADSHOT_SHOW_TICKS - age) / HEADSHOT_FADE_TICKS);
}

// 조준경으로 확대하면 세로 시야각을 좁히고, 마우스 감도도 화면에서 같은 거리만큼 움직이게 줄인다
function updateZoom() {
  const w = game.weapon;
  const fov = w.scoped ? weaponDef(w.id).scope.fov : VIEW.fov;
  if (camera.fov !== fov) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  const half = (deg) => Math.tan(THREE.MathUtils.degToRad(deg) / 2);
  input.sensitivityScale = half(fov) / half(VIEW.fov);
}

// ------------------------------------------------------------ 화면 크기

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  for (const cam of [camera, viewCamera]) {
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
  }
}
window.addEventListener("resize", resize);
resize();

// ------------------------------------------------------------ 돌리기

// 게임을 한 틱 진행한다
function runTick() {
  prev.x = player.x;
  prev.y = player.y;
  prev.z = player.z;
  prev.eye = eyeHeight(player);
  prev.recoilYaw = game.recoil.yaw;
  prev.recoilPitch = game.recoil.pitch;
  const tick = game.tick;
  control.beforeTick?.(tick);
  const events = stepGame(game, {
    ...input,
    fire: input.fire || input.fireQueued,
    aim: input.aimQueued,
    slot: input.slotQueued,
    wheel: Math.sign(input.wheelQueued),
    cycleGrenade: input.cycleGrenadeQueued,
  });
  // 한 번 누른 것은 한 틱에만 넘긴다
  input.fireQueued = false;
  input.aimQueued = false;
  input.slotQueued = null;
  input.wheelQueued = 0;
  input.cycleGrenadeQueued = false;
  for (const ev of events) handleEvent(ev, tick);
  control.afterTick?.(events, tick);
}

function frame(nowMs) {
  let alpha = 1;
  if (control.paused) {
    // 멈춘 동안 흐른 실제 시간은 버린다. 다시 풀었을 때 밀린 틱을 몰아 돌리지 않는다.
    clock.last = nowMs;
    clock.carry = 0;
  } else {
    alpha = advanceClock(clock, nowMs, runTick);
  }
  const tickNow = game.tick - 1 + alpha;

  // 두 틱 사이를 이어 그려 부드럽게 보이게 한다
  const x = prev.x + (player.x - prev.x) * alpha;
  const y = prev.y + (player.y - prev.y) * alpha;
  const z = prev.z + (player.z - prev.z) * alpha;
  // 앉고 일어서는 것도 이어 그린다. 쓰러졌으면 바닥에 누운 높이.
  const eye = game.health.dead ? DEAD_EYE_HEIGHT : prev.eye + (eyeHeight(player) - prev.eye) * alpha;
  camera.position.set(x, z + eye, -y);
  // 보는 곳 = 마우스 시점 + 반동 어긋남 (sim/game.js 의 aimAngles 와 같다). 반동도 두 틱 사이를 이어 그린다.
  const ry = prev.recoilYaw + (game.recoil.yaw - prev.recoilYaw) * alpha;
  const rp = prev.recoilPitch + (game.recoil.pitch - prev.recoilPitch) * alpha;
  camera.rotation.set(Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, input.pitch + rp)), input.yaw + ry, 0);
  updateZoom();

  // 총 장면의 해는 카메라에서 본 방향으로 돌려 맵의 해와 같은 쪽에서 비추게 한다
  const inv = camera.quaternion.clone().invert();
  viewSun.position.copy(sunDir).applyQuaternion(inv).multiplyScalar(5);

  updateTargets(tickNow);
  grenadeViews.update(tickNow, game);
  effects.update(tickNow, game.weapon);
  updateHud(tickNow);

  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  // 쓰러져 있는 동안은 손에 든 무기를 그리지 않는다
  if (!game.health.dead) renderer.render(viewScene, viewCamera);
  requestAnimationFrame(frame);
}

loadAssets()
  .then(() => {
    status.textContent = "화면을 클릭하면 시작합니다";
    requestAnimationFrame(frame);
    // 하네스 통로: 개발 서버에서 ?harness=1 일 때만. 배포 빌드에서는 DEV 가 false 라 이 코드째 빠진다.
    if (import.meta.env.DEV && new URLSearchParams(location.search).get("harness") === "1") {
      return import("./harness.js").then(({ installHarness }) =>
        installHarness({ game, input, prev, control, runTick, overlay, camera, viewScene, viewCamera }),
      );
    }
  })
  .catch((err) => {
    status.textContent = "재료를 불러오지 못했습니다";
    console.error(err);
  });
