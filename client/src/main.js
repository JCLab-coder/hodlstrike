// 첫 화면: 골목 블록을 1인칭으로 걷고 과녁 봇을 쏜다.
// 게임 규칙(움직임, 판정, 체력, 탄)은 sim/ 이 평면도 좌표(x 동쪽, y 북쪽, z 위)로 정하고,
// 여기서는 입력을 넘기고 결과를 three.js 좌표(x, z, -y)로 옮겨 그리고 소리를 낸다.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Sky } from "three/addons/objects/Sky.js";

import plan from "../../maps/map_block.json";
import mapUrl from "../../assets/map_block.glb?url";
import gunUrl from "../../assets/gun_v0.glb?url";

import { PLAYER, TICK_SECONDS, VIEW, ticks } from "./config.js";
import { weaponDef } from "./weapons.js";
import { createClock, advanceClock } from "./clock.js";
import { createInput } from "./input.js";
import { sounds, unlock as unlockAudio } from "./audio.js";
import { createGame, stepGame } from "./sim/game.js";
import { createEffects } from "./view/effects.js";
import { createTargetViews } from "./view/targets.js";

// 해의 자리: 남서쪽 하늘, 높이 50도. 골목 바닥에 그림자가 지게 한다.
const SUN_ELEVATION = 50;
const SUN_AZIMUTH = 215; // 북쪽에서 시계 방향 (도)
// 머리를 맞힌 뒤 '헤드샷' 표시가 보이는 시간. 끝의 FADE 동안 옅어진다.
const HEADSHOT_SHOW_TICKS = ticks(0.8);
const HEADSHOT_FADE_TICKS = ticks(0.2);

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
const viewCamera = new THREE.PerspectiveCamera(VIEW.fov, 1, 0.01, 10);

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
const prev = { x: player.x, y: player.y, z: player.z };
const clock = createClock();
// 게임 시계 손잡이. 하네스가 시계를 멈추고 틱을 직접 넘길 때 쓴다 (평소에는 그대로 둔다).
const control = { paused: false, beforeTick: null, afterTick: null };

const input = createInput(canvas, player.yaw, (locked) => {
  overlay.hidden = locked;
  if (locked) unlockAudio();
});

let effects = null;
const updateTargets = createTargetViews(scene, game.targets);

// ------------------------------------------------------------ 재료 불러오기

const loader = new GLTFLoader();

async function loadAssets() {
  const [map, gun] = await Promise.all([loader.loadAsync(mapUrl), loader.loadAsync(gunUrl)]);

  map.scene.traverse((o) => {
    if (!o.isMesh) return;
    const glass = [o.material].flat().some((m) => m.transparent);
    o.castShadow = !glass;
    o.receiveShadow = true;
  });
  scene.add(map.scene);

  // 총 원점은 쥔 손의 가운데. 카메라 기준 자리는 총 파일에 적힌 viewOffset 을 쓴다.
  const rifle = gun.scene.getObjectByName("rifle_v0");
  const offset = rifle?.userData.viewOffset ?? [0.22, -0.27, -0.5];
  gun.scene.position.fromArray(offset);
  viewScene.add(gun.scene);
  effects = createEffects(scene, gun.scene);
}

// sim 이 낸 일을 그림과 소리로 바꾼다
function handleEvent(ev, tick) {
  switch (ev.type) {
    case "shot":
      effects.onShot(ev, tick);
      sounds.shot();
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
  const { magSize } = weaponDef(w.id);
  hud.ammo.textContent = w.ammo;
  hud.ammo.classList.toggle("low", w.ammo <= magSize / 5);
  hud.mag.textContent = `/ ${magSize}`;
  hud.hits.textContent = game.stats.hits;
  hud.reloading.hidden = w.reloadEndTick === null;
  const age = lastHeadshotTick === null ? Infinity : tick - lastHeadshotTick;
  hud.headshot.hidden = !(age >= 0 && age < HEADSHOT_SHOW_TICKS);
  hud.headshot.style.opacity = Math.min(1, (HEADSHOT_SHOW_TICKS - age) / HEADSHOT_FADE_TICKS);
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
  const tick = game.tick;
  control.beforeTick?.(tick);
  const events = stepGame(game, { ...input, fire: input.fire || input.fireQueued });
  input.fireQueued = false;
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
  camera.position.set(x, z + PLAYER.eyeHeight, -y);
  camera.rotation.set(input.pitch, input.yaw, 0);

  // 총 장면의 해는 카메라에서 본 방향으로 돌려 맵의 해와 같은 쪽에서 비추게 한다
  const inv = camera.quaternion.clone().invert();
  viewSun.position.copy(sunDir).applyQuaternion(inv).multiplyScalar(5);

  updateTargets(tickNow);
  effects.update(tickNow, game.weapon);
  updateHud(tickNow);

  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  renderer.render(viewScene, viewCamera);
  requestAnimationFrame(frame);
}

loadAssets()
  .then(() => {
    status.textContent = "화면을 클릭하면 시작합니다";
    requestAnimationFrame(frame);
    // 하네스 통로: 개발 서버에서 ?harness=1 일 때만. 배포 빌드에서는 DEV 가 false 라 이 코드째 빠진다.
    if (import.meta.env.DEV && new URLSearchParams(location.search).get("harness") === "1") {
      return import("./harness.js").then(({ installHarness }) =>
        installHarness({ game, input, prev, control, runTick, overlay }),
      );
    }
  })
  .catch((err) => {
    status.textContent = "재료를 불러오지 못했습니다";
    console.error(err);
  });
