// 첫 화면: 골목 블록을 1인칭으로 걷고 과녁 봇을 쏜다.
// 게임 규칙(움직임, 판정, 체력, 탄)은 sim/ 이 평면도 좌표(x 동쪽, y 북쪽, z 위)로 정하고,
// 여기서는 입력을 넘기고 결과를 three.js 좌표(x, z, -y)로 옮겨 그리고 소리를 낸다.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Sky } from "three/addons/objects/Sky.js";

import byeotgolPlan from "../../maps/byeotgol.json";
import byeotgolMapUrl from "../../assets/map_byeotgol.glb?url";
import blockPlan from "../../maps/map_block.json";
import blockMapUrl from "../../assets/map_block.glb?url";
import rifleUrl from "../../assets/rifle_v1.glb?url";
import sniperUrl from "../../assets/sniper_v1.glb?url";
import smgUrl from "../../assets/smg_v1.glb?url";
import pistolUrl from "../../assets/pistol_v1.glb?url";
import knifeUrl from "../../assets/knife_v1.glb?url";
import fragUrl from "../../assets/frag_v1.glb?url";
import flashUrl from "../../assets/flash_v1.glb?url";
import smokeUrl from "../../assets/smoke_v1.glb?url";
import armsUrl from "../../assets/arms_v1.glb?url";
import bombUrl from "../../assets/bomb_v1.glb?url";
import soldierWolfUrl from "../../assets/soldier_wolf.glb?url";
import soldierTigerUrl from "../../assets/soldier_tiger.glb?url";
import shellRifleUrl from "../../assets/shell_rifle.glb?url";
import shellPistolUrl from "../../assets/shell_pistol.glb?url";
import shellSniperUrl from "../../assets/shell_sniper.glb?url";
import muzzle0Url from "../../assets/fx/muzzle_0.png?url";
import muzzle1Url from "../../assets/fx/muzzle_1.png?url";
import muzzle2Url from "../../assets/fx/muzzle_2.png?url";
import muzzle3Url from "../../assets/fx/muzzle_3.png?url";
import smokePuffUrl from "../../assets/fx/smoke_puff.png?url";
import holeStoneUrl from "../../assets/fx/hole_stone.png?url";
import holeWoodUrl from "../../assets/fx/hole_wood.png?url";
import holeMetalUrl from "../../assets/fx/hole_metal.png?url";
import holeDirtUrl from "../../assets/fx/hole_dirt.png?url";
import holeTileUrl from "../../assets/fx/hole_tile.png?url";
import bloodUrl from "../../assets/fx/blood_splat.png?url";

import { HEALTH, HURT, TICK_SECONDS, VIEW, ticks } from "./config.js";
import { WEAPON_ORDER, weaponDef } from "./weapons.js";
import { createClock, advanceClock } from "../../shared/clock.js";
import { afterTickInput, createInput, takeTickInput } from "./input.js";
import { loadSounds, setListener, setMuffle, setSpace, setVolume, sounds, unlock as unlockAudio } from "./audio.js";
import { createSettingsPanel } from "./settings.js";
import { createMixer, measureSpace, stepMixer } from "./view/acoustics.js";
import { aimAngles, createGame, eyePosition, setRoundRules, stepGame, wouldShootNow } from "../../shared/sim/game.js";
import { clearLine, flashWhite } from "../../shared/sim/grenade.js";
import { floorMaterialAt } from "../../shared/sim/collision.js";
import { hitDirection } from "../../shared/sim/health.js";
import { createGrenadeViews } from "./view/grenades.js";
import { createBombView } from "./view/bomb.js";
import { showResult } from "./view/result.js";
import { createSpectate } from "./view/spectate.js";
import { createPickMenu } from "./view/pickmenu.js";
import { createHud } from "./view/hud.js";
import { createGuide } from "./view/guide.js";
import { eyeHeight } from "../../shared/sim/player.js";
import { createEffects } from "./view/effects.js";
import { createViewmodelState, createViewmodels, noteViewmodelEvent, soundCues } from "./view/viewmodel.js";
import { createSway, stepSway, swayAt } from "./view/sway.js";
import { createViewKick, noteViewKick, viewKickOffset } from "./view/viewkick.js";
import { crosshairState, drawCrosshair } from "./view/crosshair.js";
import { slotHint } from "./view/slothint.js";
import { createTargetViews } from "./view/targets.js";
import { createOnline, HARNESS_BUILD } from "./net/online.js";
import { createPeers, footPoints } from "./view/peers.js";
import soldierMovesUrl from "../../assets/soldier_moves.glb?url";
import { addBlastMarks, addBlood, addBloodMist, addImpact, createImpacts, stepImpacts } from "./view/impacts.js";
import { addBlast, blastDebug, blastLight, blastRoom, blastShade, blastShake, createBlastFx, stepBlastFx } from "./view/blastfx.js";
import { burstEnded, createShotFx, ejectShell, noteShotFx, puffSmoke, shellVelocity, stepShotFx } from "./view/shotfx.js";

// 맵 고르기 (기획서 2-2-6): 기본은 폭탄전 맵 볕골. 주소에 ?map=block 이면 첫 블록(20m 시험장)으로 띄운다.
// 시험장은 1, 2편의 검증이 자리를 꼭 집어 쓰는 작은 맵이라 그대로 남겼다 (까닭은 기획서 2-2-6).
// 시험장 맵 그림은 주소에 ?map=block 을 줄 때만 받으므로 첫 로딩에는 들지 않는다 (harness/perf.mjs 가 확인한다).
const QUERY = new URLSearchParams(location.search);
const BLOCK_MAP = QUERY.get("map") === "block";
const plan = BLOCK_MAP ? blockPlan : byeotgolPlan;
const mapUrl = BLOCK_MAP ? blockMapUrl : byeotgolMapUrl;

// 해의 자리: 남서쪽 하늘, 높이 50도. 골목 바닥에 그림자가 지게 한다.
const SUN_ELEVATION = 50;
const SUN_AZIMUTH = 215; // 북쪽에서 시계 방향 (도)
// 라이트맵 세기: 정답 그림(Blender Cycles)과 밝기를 맞춘 값이다 (docs/맵.md 3.11, harness/mapview.mjs 와 같다)
const MAP_LIGHT = 3.0;
// 머리를 맞힌 뒤 '헤드샷' 표시가 보이는 시간. 끝의 FADE 동안 옅어진다.
const SLOT_HINT_SECONDS = 1.5; // 무기 칸 안내가 떠 있는 시간 (docs/기획서.md '2-1 더함. 저격총 확대')
const HEADSHOT_SHOW_TICKS = ticks(0.8);
const HEADSHOT_FADE_TICKS = ticks(0.2);
// 맞았을 때: 화면 가장자리가 붉어지고 맞은 방향 화살표가 뜬다. 이 시간 동안 고르게 옅어진다.
const HURT_TICKS = ticks(HURT.shownSeconds); // shared/config.js (봇의 감각도 같은 시간, 5-5)
const DEAD_EYE_HEIGHT = 0.35; // 쓰러졌을 때 눈높이 (바닥에 누운 높이)
// 무기 id 마다 1인칭 모양 파일과 그 안의 맨 위 물체 이름 (blender/weapons_v1.py)
const WEAPON_MODELS = {
  rifle: { url: rifleUrl, root: "rifle_v1" },
  sniper: { url: sniperUrl, root: "sniper_v1" },
  smg: { url: smgUrl, root: "smg_v1" },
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
  slotHint: document.querySelector("#slot-hint"),
  weapon: document.querySelector("#weapon"),
  scope: document.querySelector("#scope"),
  blind: document.querySelector("#blind"),
  blastLight: document.querySelector("#blast-light"),
  hp: document.querySelector("#hp"),
  armor: document.querySelector("#armor"),
  hurt: document.querySelector("#hurt"),
  hurtArrow: document.querySelector("#hurt-arrow"),
  down: document.querySelector("#down"),
  downTime: document.querySelector("#down-time"),
  downRespawn: document.querySelector("#down-respawn"),
  downRound: document.querySelector("#down-round"),
};
let lastHeadshotTick = null; // 마지막으로 머리를 맞힌 틱
let slotHintUntil = -Infinity; // 무기 칸 안내를 이 틱까지 보인다

// ------------------------------------------------------------ 그리기 준비

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.info.autoReset = false;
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
const SUN_MAP = [sunDir.x, -sunDir.z, sunDir.y]; // 해 쪽 방향을 평면도 좌표로 (폭발 연기의 빛, view/blastfx.js 의 blastShade)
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
const half = Math.min(Math.max(...plan.size) * 0.8, 40);
Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 70 });
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0xbfd6ff, 0x8a7356, 0.35));

const viewSun = new THREE.DirectionalLight(0xfff1dc, 2.0);
viewScene.add(viewSun, viewSun.target);
viewScene.add(new THREE.HemisphereLight(0xbfd6ff, 0x8a7356, 0.4));

// ------------------------------------------------------------ 게임 상태

const game = createGame(plan, 1, QUERY.get("spawn")); // ?spawn=defend_1 로 시작 자리를 고른다 (달린 시간 재기)
// 연습 과녁 (기획서 5-7): 하네스 빌드와 개발 서버(?harness=1 의 길)에서만. 배포 빌드의 혼자 하는 판에는 없다 (사람이 켤 길이 없다)
if (!HARNESS_BUILD) setRoundRules(game, { noTargets: true });
const player = game.player;
const prev = { x: player.x, y: player.y, z: player.z, eye: eyeHeight(player), recoilYaw: 0, recoilPitch: 0 };
const clock = createClock();
// 게임 시계 손잡이. 하네스가 시계를 멈추고 틱을 직접 넘길 때 쓴다 (평소에는 그대로 둔다).
const control = { paused: false, beforeTick: null, afterTick: null };

const netPanel = document.querySelector("#net");
// 시작 화면이 보이는 동안 body 에 menu 를 단다 (조준점을 숨긴다, style.css). 하네스가 시작 화면을 숨겨도 따라간다
new MutationObserver(() => document.body.classList.toggle("menu", !overlay.hidden)).observe(overlay, { attributes: true, attributeFilter: ["hidden"] });
document.body.classList.toggle("menu", !overlay.hidden);
const input = createInput(canvas, player.yaw, (locked) => {
  overlay.hidden = locked;
  netPanel.hidden = locked || BLOCK_MAP;
  if (locked) unlockAudio();
});

// ------------------------------------------------------------ 같이 하기 (기획서 3-4, net/online.js)
// 서버가 자리를 주면 서버가 정한 시드와 시작 자리로 내 sim 을 새로 시작하고, 틱마다 내 입력을 서버에도 보낸다 (판정은 서버).
// 다시 붙어 돌아온 것(resumed)은 서버가 판을 멈춰 두었으므로 그대로 잇는다. 화면의 틱은 되돌리지 않는다 (서버의 틱과 맞추는 것은 3-6).
// 시험장(?map=block)은 서버의 맵이 아니라 같이 하기를 숨긴다
netPanel.hidden = BLOCK_MAP;
const BLOOD_PULL = 0.15; // m (0.35 로 늘려도 눈에 띄는 때가 거의 같았고, 옆에서 보면 피가 몸에서 떠 보인다)
const online = createOnline({
  input,
  game,
  plan,
  // 서버의 시드, 시작 자리, 틱으로 내 판을 새로 시작한 뒤 (net/online.js): 마우스 시점과 이어 그리기의 앞 자리를 맞추고 걸음 동작을 받는다
  onWelcome(msg) {
    loadMoves();
    guide?.welcome(msg);
    if (msg.resumed) return;
    if (msg.primary) primaryNow = msg.primary;
    // 무기를 고른 welcome 은 시선을 그대로 둔다 (sim 의 시선은 다음 입력에서 따라온다, 기획서 4-6)
    if (!msg.keepView) {
      input.yaw = player.yaw;
      input.pitch = 0;
    }
    Object.assign(prev, { x: player.x, y: player.y, z: player.z, eye: eyeHeight(player), recoilYaw: 0, recoilPitch: 0 });
  },
  // 다른 사람의 발소리: 그 사람이 밟은 바닥 재질의 녹음을 그 자리에서 (방향과 거리, 공간 울림은 audio.js 의 play 가)
  onStep(material, at) {
    sounds.footstep(material, at);
  },
  // 다른 사람의 총소리와 수류탄 터짐 (기획서 5-3): 그 자리에서 (멀면 먼 녹음으로 건너간다, 내 총소리와 같은 셈). 가까운 세열이면 귀가 먹먹하다
  onShot(weapon, at) {
    sounds.enemyShot(at, weapon);
  },
  onBurst(weapon, at) {
    const eye = eyePosition(game.player);
    const near = weapon === "frag" && Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) <= DEAF.meters;
    if (near) deafTick = game.tick;
    sounds.burst(weapon, at, near);
  },
  // 서버가 정한 맞힘 (기획서 3-7): 이어 그리는 시각이 판정의 방 시각에 닿은 장에 맞은 사람 몸에 피와 움찔
  onHit(h) {
    const [, victim, part, , , , killed, , , , px, py, pz, dx, dy, dz] = h;
    const shown = part === "blast" ? "body" : part;
    // 들어간 자리에서 쏜 쪽으로 밝은 피 안개와 붉은 조각이 퍼지고 (view/impacts.js 의 addBloodMist, docs/화풍.md 2.6), 탄 방향
    // 뒤쪽 담과 바닥에 핏자국이 남는다 (과녁과 같은 셈, 맞은 점에서 쏜 쪽으로 BLOOD_PULL 당긴 자리에서). 과녁처럼 탄 방향으로만 튀게
    // 했을 때는 군인 그림(배낭, 팔)이 판정 상자보다 튀어나와 피가 몸 너머로 튀어, 쏜 사람에게 거의 보이지 않았다 (harness/bloodlive.mjs)
    const at = [px - dx * BLOOD_PULL, py - dy * BLOOD_PULL, pz - dz * BLOOD_PULL];
    addBlood(impacts, { kind: "target", part: shown, point: at }, [dx, dy, dz], game.tick, game.boxes, { spray: false });
    addBloodMist(impacts, [px, py, pz], [dx, dy, dz], shown, game.tick);
    peers?.hit(victim, { tick: game.tick, part: shown, point: [px, py, pz], dir: [dx, dy, dz], killed: !!killed });
  },
  // 내가 맞은 것 (서버의 판정을 받은 때): 맞은 소리와 쓰러지는 소리. 붉은 가장자리, 화살표, 체력은 내 판의 체력에서 (updateHud)
  onHurt(events) {
    for (const ev of events) handleEvent(ev, game.tick);
  },
  // 폭탄전 방의 판 (기획서 4-2, view/bomb.js): 폭탄을 그리고 소리를 낸다
  onRound(r) {
    bombView.onRound(r);
    showResult(r);
    roundNow = r;
    guide?.round(r);
    hudView?.round(r);
    pickMenu?.update();
  },
  // 화면 정보 (기획서 4-7, view/hud.js): 서버가 판정한 맞힘을 받은 그 snap 에서 킬 알림과 피해 표시, 그리고 점수판
  onHits: (hits) => (guide?.hits(hits), hudView?.hits(hits)),
  onBoard: (msg) => (guide?.board(msg), hudView?.board(msg)),
  onRoster: () => hudView?.roster(),
  // 같은 팀 던짐 알림 (기획서 5-9 더함): 글과 짧은 외침
  onCalls: (calls) => (hudView?.calls(calls), sounds.teamCall()),
});
// 라운드 줄, 폭탄 상태, 라운드 끝 글자, 킬 알림, 피해 표시, 점수판 (기획서 4-7)
const hudView = createHud(online);
// 처음 온 사람의 길잡이 (기획서 5-7 둘째 지시, view/guide.js): 지점 표시, 설치와 해체 안내와 진행, 준비의 할 일, 공수 바뀜, 내 쓰러뜨림
const guide = createGuide({ online, plan, camera, me: () => ({ x: player.x, y: player.y, z: player.z, dead: game.health.dead }) });
// 설정 (기획서 4-8, settings.js): 감도와 시야각은 화면에만, 소리 크기, 피해 표시. 바꾸는 즉시 쓴다
let baseFov = VIEW.fov;
createSettingsPanel((v) => {
  input.userSensitivity = v.sens;
  baseFov = v.fov;
  setVolume(v.volume / 100);
  hudView.setDamage(v.damage);
  // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/setlive.mjs): 화면이 쓰는 값
  document.body.dataset.settings = JSON.stringify(v);
});
// 혼자 연습 (첫 화면의 줄): 화면 가운데를 누른 것과 같다. 배포 빌드는 서버에 혼자만 들어가는 연습 방을 열어 상대 팀 봇 다섯과 싸운다
// (기획서 5-7). 하네스 빌드와 개발 서버는 처음처럼 이 페이지 안의 혼자 하는 판 (과녁, 하네스 검사들이 쓴다). 주소에 ?play= 가 있으면
// 플레이 프로그램의 혼자 하는 판 (배포 빌드에서도, harness/autoplay.mjs)
const soloOnline = () => !HARNESS_BUILD && !QUERY.get("play");
document.getElementById("solo").addEventListener("click", (e) => {
  e.stopPropagation();
  if (soloOnline() && !online.started) online.practice();
  canvas.requestPointerLock()?.catch?.(() => {});
});
canvas.addEventListener("click", () => {
  if (soloOnline() && !online.started) online.practice();
});
// 무기 고르기 (기획서 4-6, view/pickmenu.js): 폭탄전 방의 준비 동안 B
let roundNow = null;
let primaryNow = null;
const pickMenu = createPickMenu({
  canPick: () => online.active && roundNow?.phase === "prep",
  send: (w) => online.pick(w),
  lock: () => canvas.requestPointerLock()?.catch?.(() => {}),
  current: () => primaryNow,
});
// 폭탄 (기획서 4-2): 설치된 자리에 그리고, 설치 중, 똑딱임, 해체 중 소리. 터지면 천둥과 같은 폭발의 겉모습과 폭탄의 큰 소리 (handleEvent 의 burst, bomb)
const bombView = createBombView({
  scene,
  load: () => loader.loadAsync(bombUrl),
  sounds,
  positionOf: (id) => (id === online.me ? [player.x, player.y, player.z] : online.latestOf(id)),
  // 겉모습 (불덩이, 연기, 흔들림, 그을음) 과 가까운 먹먹함은 세열 폭발과 같고, 소리는 폭탄의 것 (bomb: true, 기획서 5-7 넷째 지시)
  onExplode: (at) => handleEvent({ type: "burst", weapon: "frag", bomb: true, at: [at[0], at[1], at[2] + 0.15] }, game.tick),
});
// 내 총소리 늦음: 왼쪽 버튼을 누른 순간 다음 틱에 총알이 나갈지를 sim 과 같은 조건으로 보고(wouldShootNow, 읽기만 한다)
// 나가면 첫 발 소리를 바로 낸다. 다음 화면과 다음 틱을 기다리면 누르고 30~45ms 뒤에야 들렸다 (harness/soundtap.mjs).
// 판정과 탄은 그대로 그 틱에 sim 이 정한다
// 플레이 프로그램: 주소에 ?play=목표(&seed=씨앗) 가 있을 때만 (배포 빌드에서도). bot/autoplay.js, harness/autoplay.mjs
{
  const q = new URLSearchParams(location.search);
  if (q.get("play")) import("./bot/autoplay.js").then(({ startAutoplay }) => (control.autoplay = startAutoplay({ game, input, plan, goal: q.get("play"), seed: Number(q.get("seed") ?? 1) })));
}
let predictedShot = null;
input.onFire = () => {
  if (control.paused || !game.weapon) return;
  if (wouldShootNow(game, input)) {
    sounds.shot(game.weapon.id);
    predictedShot = { tick: game.tick, weapon: game.weapon.id };
  }
};

let effects = null;
let viewmodels = null;
const vm = createViewmodelState(); // 1인칭 손 동작을 고르는 데 쓰는 마지막 일들
const sway = createSway(); // 몸을 따라 움직이는 손과 총의 흔들림 (화면에만)
const viewKick = createViewKick(); // 화면에만 나눠 그리는 시점 반동
control.viewKick = viewKick; // 하네스가 무기를 되돌릴 때 비운다
const shotFx = createShotFx(); // 쏘는 순간 꾸밈: 탄피, 총구 연기 (화면에만)
control.shotFx = shotFx;
const impacts = createImpacts(); // 맞은 자리: 총알 구멍과 재질마다 튀는 것, 폭발이 남긴 그을음 (화면에만)
control.impacts = impacts;
const blastFx = createBlastFx(); // 폭발의 겉모습: 불덩이, 남는 연기, 화면 흔들림, 둘레가 밝아짐 (화면에만, view/blastfx.js)
control.blastFx = blastFx;
let grenadeViews = null;
let updateTargets = () => {}; // 군인 파일을 불러온 뒤 과녁 그림으로 바꾼다
let rebuildTargets = () => {}; // 과녁의 팀 겉모습을 바꾼 뒤 그림을 다시 만든다 (하네스의 setTeam 만 쓴다)

// ------------------------------------------------------------ 재료 불러오기

const loader = new GLTFLoader();

async function loadAssets() {
  const [map, arms, ...guns] = await Promise.all(
    [mapUrl, armsUrl, ...WEAPON_ORDER.map((id) => WEAPON_MODELS[id].url)].map((u) => loader.loadAsync(u)),
  );
  // 쏘는 순간 꾸밈의 재료 (blender/effects_v1.py)
  const textures = new THREE.TextureLoader();
  const loadTex = async (u) => {
    const t = await textures.loadAsync(u);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const [shellRifle, shellPistol, shellSniper, ...fxTex] = await Promise.all([
    ...[shellRifleUrl, shellPistolUrl, shellSniperUrl].map((u) => loader.loadAsync(u)),
    ...[muzzle0Url, muzzle1Url, muzzle2Url, muzzle3Url, smokePuffUrl, holeStoneUrl, holeWoodUrl, holeMetalUrl, holeDirtUrl, holeTileUrl, bloodUrl].map(loadTex),
  ]);
  // 두 팀 군인 (blender/soldier_v1.py). 과녁마다 평면도의 팀으로 복제한다. 동작도 군인 파일 안에 있다
  const [soldierWolf, soldierTiger] = await Promise.all([soldierWolfUrl, soldierTigerUrl].map((u) => loader.loadAsync(u)));
  soldierModels = { wolf: soldierWolf, tiger: soldierTiger };
  muzzleTextures = fxTex.slice(0, 4);
  const makeTargetViews = () => createTargetViews(scene, game.targets, { wolf: soldierWolf, tiger: soldierTiger }, { muzzle: fxTex.slice(0, 4) });
  updateTargets = makeTargetViews();
  // 과녁의 팀 겉모습은 그림을 만들 때 정해진다. 바꾸려면 다시 만든다 (하네스의 두 팀 사진에만 쓴다)
  rebuildTargets = () => {
    for (const v of updateTargets.views) v.root.removeFromParent();
    updateTargets = makeTargetViews();
  };

  useBakedLight(map.scene);
  scene.add(map.scene);

  // 무기마다 1인칭 묶음: 그 무기를 쥔 손(원점이 눈)과 무기. 손 파일의 동작이 손과 무기, 부품을 함께 움직인다
  // (client/src/view/viewmodel.js, blender/arms_v1.py).
  const gunsById = {};
  const rootNames = {};
  const thrown = {}; // 던진 수류탄 모양 (맵 장면에 복제해 쓴다)
  WEAPON_ORDER.forEach((id, i) => {
    const root = guns[i].scene.getObjectByName(WEAPON_MODELS[id].root);
    if (!root) throw new Error(`${id} 모양 파일에 ${WEAPON_MODELS[id].root} 가 없다`);
    gunsById[id] = guns[i];
    rootNames[id] = WEAPON_MODELS[id].root;
    if (weaponDef(id).kind === "grenade") thrown[id] = root;
  });
  viewmodels = createViewmodels(viewScene, arms, gunsById, rootNames);
  effects = createEffects({
    scene,
    views: viewmodels.views,
    fx: { muzzle: fxTex.slice(0, 4), smoke: fxTex[4], holes: { stone: fxTex[5], wood: fxTex[6], metal: fxTex[7], dirt: fxTex[8], tile: fxTex[9] }, blood: fxTex[10] },
    shells: { rifle: shellRifle, pistol: shellPistol, sniper: shellSniper, smg: shellPistol }, // 기관단총은 권총 탄피 (기획서 4-6)
    worldCamera: camera,
    viewCamera,
    baseFov: () => baseFov,
  });
  grenadeViews = createGrenadeViews(scene, thrown);
  warmUpShaders([...fxTex, ...grenadeViews.textures], grenadeViews.warmModels());
  await warmUpHud();
}

// 맵 그림의 빛: glTF 의 '가림(occlusion)' 칸으로 들어온 라이트맵을 three.js 의 빛 지도로 옮기고, 맵 재료를
// '빛을 받지 않는 재료'(MeshBasicMaterial)로 바꾼다. 밝기도 그늘도 구운 빛만 낸다 (docs/맵.md 3.9).
//  - 왜 재료를 바꾸는가: three.js 의 층(layer)은 카메라가 무엇을 그릴지만 가르고, 빛이 어느 물체를 비출지는 가르지 않는다
//    (빛은 카메라의 층으로만 걸러진다). 군인과 총을 비추는 해를 그대로 두면 맵에도 그 해가 들어 구운 그늘이 씻긴다
//    (2026-11-01 처음에 층으로 갈라 보고 화면이 1.7배 밝아진 것을 보았다).
//  - 빛을 받지 않는 재료의 색은 '색 x 라이트맵 x 세기 / 파이' 로, 빛이 하나도 없는 PBR 재료와 식이 같다
//    (three.js 의 meshbasic 과 lights_fragment_maps). 그래서 2-2-5 에서 정답 그림과 맞춘 눈금이 그대로 간다.
//  - 라이트맵이 없는 맵(첫 블록 시험장)은 1, 2편처럼 실시간 해와 그림자로 그린다.
function useBakedLight(root) {
  const mats = new Set();
  root.traverse((o) => {
    if (o.isMesh) [o.material].flat().forEach((m) => mats.add(m));
  });
  const baked = [...mats].some((m) => m.aoMap);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const glass = [o.material].flat().some((m) => m.transparent);
    o.castShadow = !baked && !glass;
    o.receiveShadow = !baked;
  });
  if (!baked) return false;
  const swap = new Map();
  for (const m of mats) {
    const light = m.aoMap;
    if (light) {
      // 어느 UV 를 쓰는지는 glb 가 적어 둔다 (occlusionTexture.texCoord). 짐작하지 않는다
      light.channel = m.aoMap.channel ?? 0;
      // 라이트맵은 섬을 모아 담은 한 장이라 밉맵을 만들면 멀리서 이웃 섬이 섞여 한 면이 갈라 보인다
      light.generateMipmaps = false;
      light.minFilter = THREE.LinearFilter;
      light.magFilter = THREE.LinearFilter;
      // JPEG 에 sRGB 로 적혀 있다. 글TF 의 가림 칸은 선형으로 읽히므로 바로잡는다
      light.colorSpace = THREE.SRGBColorSpace;
      light.needsUpdate = true;
    }
    const b = new THREE.MeshBasicMaterial({
      name: m.name,
      color: m.color,
      map: m.map,
      lightMap: light,
      lightMapIntensity: MAP_LIGHT,
      side: m.side,
      transparent: m.transparent,
      opacity: m.opacity,
      alphaTest: m.alphaTest,
      alphaMap: m.alphaMap,
      toneMapped: false, // 구울 때 정답 그림과 맞춘 밝기를 화면 눈금(ACES)이 다시 누르지 않게
    });
    if (light) b.lightMap.channel = light.channel;
    swap.set(m, b);
  }
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.material = Array.isArray(o.material) ? o.material.map((m) => swap.get(m) ?? m) : (swap.get(o.material) ?? o.material);
  });
  sun.castShadow = false; // 구운 빛을 쓰는 맵은 실시간 그림자를 받지 못한다. 대신 군인 발밑에 그늘을 깐다
  addFootShadows();
  return true;
}

// 군인 발밑 그늘: 구운 빛을 쓰는 맵은 실시간 그림자 지도를 받지 못한다 (맵 재료가 빛을 받지 않는다).
// 그림자가 아예 없으면 군인이 바닥에 붙어 있지 않고 떠 보여, 과녁마다 바닥에 옅은 둥근 그늘 한 장을 깐다.
// 해가 비끼는 쪽으로 조금 밀어 놓는다. 그림에만 있고 판정에는 상관없다.
let footShadows = null;
function addFootShadows() {
  const n = 64;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  grad.addColorStop(0, "rgba(0,0,0,0.62)");
  grad.addColorStop(0.5, "rgba(0,0,0,0.42)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, n, n);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false });
  const geo = new THREE.PlaneGeometry(1.2, 1.2).rotateX(-Math.PI / 2);
  footShadows = game.targets.map(() => {
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = -1; // 바닥 바로 위에 먼저 깐다
    scene.add(m);
    return m;
  });
}
function updateFootShadows() {
  if (!footShadows) return;
  // 폭탄전 방은 판에 과녁이 없다 (기획서 4-5): 그늘도 숨긴다
  footShadows.forEach((m, i) => {
    const t = game.targets[i];
    m.visible = !!t?.up;
    // 해가 남서쪽에서 오므로 그늘은 북동쪽으로 조금 (sunDir 은 해 쪽을 가리킨다)
    if (t) m.position.set(t.x - sunDir.x * 0.35, 0.02, -t.y + sunDir.z * 0.35);
  });
}

// 숨겨 둔 화면 글자와 표시(헤드샷, 장전 중, 쓰러짐, 맞은 방향)를 시작 안내가 덮고 있는 동안 한 번 그려 둔다. 처음 머리를 맞혀
// '헤드샷' 이 처음 나타나는 장에서 그 굵기(800)의 한글 글꼴을 처음 읽고 그리느라 화면이 멈췄다 (2026-10-11, harness/firstuse.mjs:
// CPU 를 6배 느리게 하면 처음 연사 0.53초에 133ms, 그 장의 스크립트는 17ms 뿐이고 나머지는 배치와 그리기)
async function warmUpHud() {
  // 무기 칸 안내와 조준경 그림도 (2026-10-11 2-15 에서 생김). 안내는 모든 무기의 이름과 하는 일이 든 글로 그려 둔다
  hud.slotHint.textContent = [...new Set(WEAPON_ORDER.map((id) => slotHint(id)))].join(" ");
  const els = [hud.headshot, hud.reloading, hud.down, hud.hurtArrow, hud.slotHint, hud.scope, hud.blastLight].filter((e) => e?.hidden);
  for (const e of els) e.hidden = false;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  for (const e of els) e.hidden = true;
  hud.slotHint.textContent = "";
}

// 셰이더를 미리 만든다: 처음 쓰는 효과(핏자국, 불꽃 등)를 게임 중에 처음 그리면 그 장에서 셰이더를 만드느라 멈춘다
// (2026-10-10 이 맥의 실제 크롬에서 첫 연사에 한 장 176ms. harness/perf.mjs 가 연사하는 동안 셰이더 프로그램이 19 → 21 로
// 느는 것으로 찾았다). 숨겨 둔 것도 잠깐 보이게 하고 두 장면을 미리 만든 뒤 처음대로 둔다.
// 텍스처도 모두 올린다: renderer.compile 은 텍스처를 올리지 않아, 총구 불꽃 그림 넷(쏠 때마다 하나를 고른다), 연기, 연막,
// 들지 않은 무기의 텍스처가 처음 그려지는 장에서 올라갔다 (2026-10-11 harness/firstuse.mjs). fxTex 는 장면에 아직 붙지 않은
// 효과 그림까지 담은 목록이다. 그리고 시작 안내가 덮고 있는 동안 숨긴 것까지 모두 보이게 한 두 장면을 한 번 그려 둔다.
function warmUpShaders(fxTex = [], extra = []) {
  for (const o of extra) scene.add(o);
  const hidden = [];
  // 시야 밖이라 건너뛰는 물체(들지 않은 무기의 부품 등)도 그리게 한다. 건너뛰면 무기를 처음 꺼낼 때 모양 버퍼가 올라갔다
  const culled = [];
  for (const root of [scene, viewScene]) {
    root.traverse((o) => {
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
    });
  }
  // 아무것도 그리지 않은 인스턴스 메시(구멍, 핏자국, 탄피, 튀는 것)도 하나는 그릴 것이 있어야 셰이더가 정해진다
  const emptied = [];
  scene.traverse((o) => {
    if (o.isInstancedMesh && o.count === 0) {
      emptied.push(o);
      o.count = 1;
    }
  });
  renderer.compile(scene, camera);
  renderer.compile(viewScene, viewCamera);
  const seen = new Set();
  const upload = (t) => {
    if (!t?.isTexture || seen.has(t)) return;
    seen.add(t);
    renderer.initTexture(t);
  };
  for (const root of [scene, viewScene])
    root.traverse((o) => {
      for (const m of [o.material].flat().filter(Boolean)) {
        for (const v of Object.values(m)) upload(v);
        for (const u of Object.values(m.uniforms ?? {})) upload(u?.value);
      }
    });
  fxTex.forEach(upload);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  renderer.render(viewScene, viewCamera);
  renderer.clear();
  for (const o of emptied) o.count = 0;
  for (const o of hidden) o.visible = false;
  for (const o of culled) o.frustumCulled = true;
  for (const o of extra) scene.remove(o);
}

// 탄이 벽, 바닥, 상자, 문에 맞았다: 구멍과 튀는 것(view/impacts.js), 재질마다 맞은 소리 (멀수록 작게)
function hitWorld(hit, tick) {
  if (!hit || hit.kind !== "world") return;
  const r = addImpact(impacts, hit, tick, game.boxes);
  const eye = eyePosition(player);
  // 맞은 자리에서 난 소리 (거리만큼 늦고 작고 고음이 준다, 2-17)
  sounds.impact(r.material, Math.hypot(hit.point[0] - eye[0], hit.point[1] - eye[1], hit.point[2] - eye[2]), hit.point);
}

// ------------------------------------------------------------ 귀 (공간, 먹먹함, 2-17)

// 폭발이 이 거리 안에서 터지면 귀가 울리고 다른 소리가 먹먹하다: DEAF.hold 초 동안 다 먹먹하다가 DEAF.back 초에 걸쳐 돌아온다
const DEAF = { meters: 6, hold: 1.6, back: 0.4 };
let deafTick = null;
// 틱의 먹먹함 0 ~ 1: 가까운 폭발과 섬광의 하얀 정도 가운데 큰 쪽. 섬광은 하얀 정도 그대로라 하얀 화면과 같은 틱에 끝난다
function muffleAt(tick) {
  let a = 0;
  if (deafTick !== null) {
    const age = (tick - deafTick) * TICK_SECONDS;
    a = age < 0 ? 0 : age <= DEAF.hold ? 1 : Math.max(0, 1 - (age - DEAF.hold) / DEAF.back);
  }
  return Math.max(a, flashWhite(game.blind, tick));
}
const mixer = createMixer("open");
let spaceMs = 0;
control.audio = (tick) => ({ muffle: +muffleAt(tick).toFixed(4), space: mixer.space, mix: { ...mixer.mix }, spaceMs });
// 화면 한 장마다: 듣는 자리와 방향, 공간 재기와 섞기, 먹먹함
function updateEars(tickNow) {
  const eye = eyePosition(player);
  setListener(eye, player.yaw, player.pitch);
  const t0 = performance.now();
  const sp = measureSpace(game.boxes, eye);
  spaceMs = +(performance.now() - t0).toFixed(3);
  setSpace(stepMixer(mixer, sp.space, performance.now() / 1000), sp); // 꼬리 몫은 공간으로, 담에서 되튀는 소리는 sp.dists 로
  setMuffle(muffleAt(tickNow));
}

// 탄이나 칼이 사람(군인 과녁)에 맞았다: 피가 탄이 날아간 쪽으로 튀고 뒤쪽 벽이나 바닥에 핏자국 (view/impacts.js)
function hitPerson(hit, dir, tick) {
  if (hit?.kind === "target") addBlood(impacts, hit, dir, tick, game.boxes);
}

// 맞힘 표시: 조준점이 잠깐 바뀌고 맞힌 자리에서 맞힌 소리 (연습 과녁은 sim 의 hit, 사람은 화면이 먼저 정한 ev.person)
function markHit(part, killed, at, tick) {
  if (part === "head") {
    sounds.headshot(killed, at);
    lastHeadshotTick = tick;
  } else {
    sounds.hit(killed, at);
  }
  crosshair.classList.remove("hit");
  void crosshair.offsetWidth; // 애니메이션을 처음부터 다시
  crosshair.classList.add("hit");
}
// 다른 사람을 먼저 맞혔다 (기획서 3-7, 판정은 서버). 피는 서버의 판정이 이어 그리는 시각에 닿을 때 (onHit)
function markPerson(ev, tick) {
  if (ev.person) markHit(ev.person.part, false, ev.person.point, tick);
}

// sim 이 낸 일을 그림과 소리로 바꾼다
function handleEvent(ev, tick) {
  switch (ev.type) {
    case "shot":
      noteViewmodelEvent(vm, ev, tick, game.weapon.id);
      effects.onShot(ev, tick);
      // 누른 순간 이미 낸 첫 발이면 다시 내지 않는다
      if (!(predictedShot && predictedShot.tick === tick && predictedShot.weapon === ev.weapon)) sounds.shot(ev.weapon);
      hitWorld(ev.hit, tick);
      hitPerson(ev.hit, ev.dir, tick);
      markPerson(ev, tick);
      break;
    case "swing":
    case "stab":
      noteViewmodelEvent(vm, ev, tick, game.weapon.id);
      sounds[ev.type](ev.person ? "target" : ev.hit?.kind ?? null);
      hitPerson(ev.hit, ev.dir, tick);
      markPerson(ev, tick);
      break;
    case "draw":
      sounds.draw(ev.weapon);
      // 무기 칸 안내 (view/slothint.js)
      hud.slotHint.textContent = slotHint(ev.weapon);
      slotHintUntil = tick + ticks(SLOT_HINT_SECONDS);
      break;
    case "throw":
      noteViewmodelEvent(vm, ev, tick, game.weapon.id);
      sounds.throw();
      break;
    case "bounce":
      sounds.bounce(ev.speed, ev.at);
      break;
    case "burst": {
      grenadeViews.onBurst(ev, tick);
      // 가까운 폭발(DEAF.meters 안)이나 이번 틱에 하얘진 섬광이면 귀가 먹먹하다 (그 소리 자체는 먹먹하지 않고 귀가 운다)
      const eye = eyePosition(player);
      if (ev.weapon === "frag") {
        // 폭발의 겉모습 (화면에만, docs/화풍.md 2.5): 불덩이와 남는 연기, 화면 흔들림과 둘레가 밝아짐은
        // 눈에서 터진 자리까지의 거리와 '보이는가' 로 정한다 (담 뒤면 둘 다 0, 피해와 섬광이 막히는 규칙과 같다).
        // 바닥과 담의 그을음, 튀는 파편은 맞은 자리와 같은 곳에 쌓는다 (view/impacts.js)
        const dist = Math.hypot(ev.at[0] - eye[0], ev.at[1] - eye[1], ev.at[2] - eye[2]);
        const seen = clearLine(game.boxes, eye, [ev.at[0], ev.at[1], ev.at[2] + 0.1]);
        addBlast(blastFx, ev.at, tick, dist, seen, { shade: blastShade(game.boxes, ev.at, SUN_MAP).shade, room: blastRoom(game.boxes, ev.at, tick) });
        addBlastMarks(impacts, ev.at, tick, game.boxes, floorMaterialAt(game.boxes, ev.at[0], ev.at[1]));
      }
      const near = ev.weapon === "frag" && Math.hypot(ev.at[0] - eye[0], ev.at[1] - eye[1], ev.at[2] - eye[2]) <= DEAF.meters;
      if (near) deafTick = tick;
      const blinded = ev.weapon === "flash" && game.blind?.tick === tick && flashWhite(game.blind, tick) > 0;
      if (ev.bomb) sounds.bombExplode(ev.at, near);
      else sounds.burst(ev.weapon, ev.at, near || blinded);
      break;
    }
    case "enemyShot":
      hitWorld(ev.hit, tick);
      sounds.enemyShot(ev.origin, ev.weapon);
      break;
    case "playerHit":
      sounds.hurt(ev.part === "head");
      break;
    case "playerDown":
      sounds.down();
      break;
    case "playerRespawn":
      // 마우스 시점도 시작 자리의 방향으로 (input.js 의 afterTickInput, runTick 에서)
      Object.assign(prev, { x: player.x, y: player.y, z: player.z });
      break;
    case "footstep":
      sounds.footstep(ev.material);
      break;
    case "scope":
      sounds.scope(ev.scoped);
      break;
    case "dry":
      noteViewmodelEvent(vm, ev, tick, game.weapon.id);
      sounds.dry(game.weapon.id);
      break;
    case "hit": {
      // 맞은 소리는 맞은 군인의 자리에서 (머리는 1.65m, 몸은 1.1m 높이쯤)
      const t = game.targets.find((x) => x.id === ev.targetId);
      markHit(ev.part, ev.killed, t ? [t.x, t.y, ev.part === "head" ? 1.65 : 1.1] : null, tick);
      hudView.damage(ev.part, ev.damage); // 피해 표시 (연습 과녁, 기획서 4-7)
      break;
    }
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
  // 확대한 채 움직이면 조준경 그림이 다음 발의 흔들림(sim 의 swayX, swayY)만큼 옮겨진다. 탄의 가운데 방향도 같다.
  // 조준경 십자선 가운데 틈은 다음 발의 퍼짐 (조준선과 같은 셈, 조준경 시야각으로). 확대 중에는 초록 조준선을 숨겨 표시가 하나다
  if (w.scoped) {
    const k = (canvas.clientHeight / 2) / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    hud.scope.style.transform = `translate(${(Math.tan(w.swayX) * k).toFixed(1)}px, ${(-Math.tan(w.swayY) * k).toFixed(1)}px)`;
    hud.scope.style.setProperty("--gap", `${crosshairState(game, camera.fov, canvas.clientHeight).gap}px`);
  }
  hud.slotHint.hidden = tick >= slotHintUntil;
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
  // 폭탄전 방은 쓰러지면 다음 라운드에 다시 시작한다 (기획서 4-4, sim 의 noRespawn)
  hud.downRespawn.hidden = !!game.noRespawn;
  hud.downRound.hidden = !game.noRespawn;
  if (h.dead && !game.noRespawn) hud.downTime.textContent = Math.max(0, Math.ceil((h.downTick + HEALTH.respawnTicks - tick) * TICK_SECONDS));

  // 폭발로 둘레가 순간 밝아짐: 화면 전체를 따뜻한 한 겹으로 덮는다 (구운 빛 맵에는 실시간 광원이 들지 않는다,
  // docs/화풍.md 2.5). 섬광탄의 하얀 화면과 달리 짧고 옅다
  const lit = blastLight(blastFx, tick);
  hud.blastLight.style.opacity = lit;
  hud.blastLight.hidden = lit <= 0;
  // 섬광: 게임 시계로 하얗게 머물다 옅어진다 (sim/grenade.js 의 flashWhite)
  const white = flashWhite(game.blind, tick);
  hud.blind.style.opacity = white;
  hud.blind.hidden = white <= 0;
  // 조준선 틈 = 다음 발의 퍼짐 (view/crosshair.js). 조준경 안에서도 움직여 퍼지면 벌어진다
  drawCrosshair(crosshair, crosshairState(game, camera.fov, canvas.clientHeight), game.health.dead || w.scoped);
  hud.hits.textContent = game.stats.hits;
  hud.reloading.hidden = w.reloadEndTick === null;
  const age = lastHeadshotTick === null ? Infinity : tick - lastHeadshotTick;
  hud.headshot.hidden = !(age >= 0 && age < HEADSHOT_SHOW_TICKS);
  hud.headshot.style.opacity = Math.min(1, (HEADSHOT_SHOW_TICKS - age) / HEADSHOT_FADE_TICKS);
}

// 조준경으로 확대하면 세로 시야각을 좁히고, 마우스 감도도 화면에서 같은 거리만큼 움직이게 줄인다
function updateZoom() {
  const w = game.weapon;
  const half = (deg) => Math.tan(THREE.MathUtils.degToRad(deg) / 2);
  // 조준경의 확대 배율은 설정의 시야각에 대어 같은 비율로 좁힌다 (기획서 4-8. 표의 단계는 기본 시야각 VIEW.fov 에서의 값)
  const level = w.zoom > 0 ? weaponDef(w.id).scope.levels[w.zoom - 1] : null;
  const fov = level == null ? baseFov : THREE.MathUtils.radToDeg(2 * Math.atan((half(level) * half(baseFov)) / half(VIEW.fov)));
  if (camera.fov !== fov) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  input.sensitivityScale = half(fov) / half(baseFov);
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

const NO_OFFSET = [0, 0, 0];
const viewOffset = () => online.viewOffset() ?? NO_OFFSET;

// 게임을 한 틱 진행한다
function runTick() {
  // 화면의 내 몸 = 내 판의 몸 + 맞춤을 나누는 덧값 (방에 있을 때, shared/net/predict.js). 맞춤이 틱 사이에 와도 그 합은 그대로라 튀지 않는다
  const off = viewOffset();
  prev.x = player.x + off[0];
  prev.y = player.y + off[1];
  prev.z = player.z + off[2];
  prev.eye = eyeHeight(player);
  prev.recoilYaw = game.recoil.yaw;
  prev.recoilPitch = game.recoil.pitch;
  const tick = game.tick;
  const recoilBefore = { ...game.recoil };
  control.beforeTick?.(tick);
  // 플레이 프로그램(주소 ?play=, bot/autoplay.js)은 sim 을 돌리기 바로 전에 보고 키와 마우스 이벤트를 넣는다
  control.autoplay?.beforeTick(tick);
  // 한 번 누른 것은 한 틱에만 넘긴다 (input.js 의 takeTickInput)
  const tickInput = takeTickInput(input);
  // 방에 있으면 내 판에 먼저 넣고 서버에도 보낸다 (서버 쪽으로 맞추기는 net/online.js). 혼자 연습이면 그대로
  const events = online.step(tickInput) ?? stepGame(game, tickInput);
  afterTickInput(input, events, player);
  for (const ev of events) handleEvent(ev, tick);
  // 손 동작 소리 (탄창 빼기와 끼우기, 노리쇠, 안전핀): 동작이 그 진행도에 닿는 틱에
  const cues = soundCues(vm, game.weapon, tick, viewmodels.anim.sounds);
  for (const cue of cues) sounds[cue]?.(game.weapon.id);
  if (predictedShot && tick >= predictedShot.tick) predictedShot = null;
  // 쏘는 순간 꾸밈 (화면에만): 탄피를 내보내고, 연사가 끝났으면 총구 연기, 탄피를 한 틱 날리고 부딪친 소리
  const eye = eyePosition(player);
  const aim = aimAngles(game);
  for (const id of noteShotFx(shotFx, events, cues, game.weapon.id, tick)) {
    const e = effects.ejectFrom(id, eye, aim, [player.vx, player.vy, player.vz], shellVelocity, tick);
    if (e) ejectShell(shotFx, { kind: id, ...e, tick });
  }
  if (burstEnded(shotFx, tick)) {
    const at = effects.muzzleWorld(shotFx.burst.weapon, eye, aim);
    if (at) puffSmoke(shotFx, at, tick);
  }
  for (const hit of stepShotFx(shotFx, game.boxes, tick)) sounds.shell(hit.kind, hit.speed);
  stepImpacts(impacts, tick);
  stepBlastFx(blastFx, tick);
  // 시점 반동을 화면에만 나눠 그리려고 이 틱에 튄 양을 적어 둔다 (sim 을 읽기만 한다)
  noteViewKick(viewKick, recoilBefore, game.recoil, tick, weaponDef(game.weapon.id).viewPunch, weaponDef(game.weapon.id).fireIntervalTicks);
  // 흔들림은 sim 을 읽기만 한다 (화면에만 있다)
  stepSway(sway, player, game.recoil, tick);
  control.afterTick?.(events, tick);
  control.autoplay?.afterTick(events, tick);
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
  placeView(alpha);
  updateEars(game.tick - 1 + alpha);
  // 하네스가 실제 시계로 그린 화면 한 장마다 손과 총의 자리를 적는다 (harness/livefire.mjs). 배포 빌드에서는 걸리는 것이 없다.
  control.onFrame?.(nowMs, alpha);

  renderer.info.reset(); // 세상과 1인칭 두 번 그린 것을 합쳐 센다 (하네스가 그리는 양을 잰다)
  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  // 쓰러져 있는 동안은 손에 든 무기를 그리지 않는다
  if (!game.health.dead) renderer.render(viewScene, viewCamera);
  requestAnimationFrame(frame);
}

// 장면의 텍스처와 그래픽 카드에 올렸는지 (하네스가 처음 쓸 때 올라가는 텍스처를 찾는다, harness/firstuse.mjs)
function listTextures(r, scenes) {
  const out = new Map();
  const slots = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "lightMap", "alphaMap", "emissiveMap", "bumpMap"];
  for (const sc of scenes)
    sc.traverse((o) => {
      for (const m of [o.material].flat().filter(Boolean))
        for (const k of slots) {
          const t = m[k];
          if (!t || out.has(t.uuid)) continue;
          const src = t.image?.currentSrc || t.image?.src || "";
          out.set(t.uuid, { name: t.name || src.split("/").pop().split("?")[0] || t.image?.constructor?.name || "?", owner: o.name || o.type, material: m.name || m.type, slot: k, uploaded: !!r.properties.get(t).__webglTexture, visible: o.visible });
        }
    });
  return [...out.values()];
}

// 같은 방 다른 사람 (기획서 3-6, view/peers.js): 이어 그린 자리에 그 팀의 군인을 세우고 걸음으로 동작을 고른다. 판정에는 쓰지 않는다.
// 걸음 동작 파일(assets/soldier_moves.glb)은 방에 들어갈 때 받는다 (첫 로딩에 들지 않는다). 받기 전에는 서 있는 동작으로 세운다
let soldierModels = null;
let muzzleTextures = null;
let movesGltf = null;
let movesLoading = null;
let peers = null;
function loadMoves() {
  movesLoading ??= loader.loadAsync(soldierMovesUrl).then((g) => {
    movesGltf = g;
    // 걸음 동작 없이 만든 그림은 지우고 다시 만든다
    if (peers) for (const v of peers.views.values()) v.update.views[0].root.removeFromParent();
    peers = null;
    return g;
  });
  return movesLoading;
}
let lastOthers = [];
let targetsHidden = false;
function updateOthers(tickNow) {
  if (!soldierModels || !online.active) return;
  peers ??= createPeers(scene, soldierModels, { muzzle: muzzleTextures }, movesGltf);
  lastOthers = online.others(performance.now());
  peers.update(lastOthers, tickNow, { rt: online.sampleRt, downAt: online.downAt });
  // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/humanplay.mjs, newcomer.mjs): 쓰러진 사람의 군인 그림이 누워 있는가 (기획서 5-7)
  const d = peers.downs();
  if (document.body.dataset.downs !== d) document.body.dataset.downs = d;
  // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/wallhidelive.mjs): 이 장이 이어 그린 방 시각과 그린 다른 사람 id
  // (벽 너머 정보 막기, 기획서 5-8. 받은 snap 에 든 것만 그리므로 snap 보다 더 알려 주는 것이 없다)
  document.body.dataset.peers = `${(online.sampleRt ?? 0).toFixed(3)}:${lastOthers.map((o) => o.id).join(",")}`;
}

// 죽은 뒤 구경 (기획서 4-5, view/spectate.js): 폭탄전 방에서 내 판이 쓰러져 있고 다시 태어나지 않는 동안, 같은 팀 산 사람의 눈으로.
// 마우스 왼쪽 버튼 다음, 오른쪽 버튼 앞. 같은 팀이 모두 쓰러지면 쓰러진 자리 위에서 내려다본다. 보는 사람의 군인 그림은 숨긴다
const spectate = createSpectate();
let spectating = false;
let sentWatch; // 서버에 알린 구경 대상 (처음은 알리지 않은 상태)
const specEl = { box: document.querySelector("#spectate"), who: document.querySelector("#spectate-who"), hint: document.querySelector("#spectate-hint"), all: document.querySelector("#spectate-all") };
document.addEventListener("mousedown", (e) => {
  if (!spectating || !input.locked || input.typing) return;
  if (e.button === 0) spectate.press(1);
  if (e.button === 2) spectate.press(-1);
});
function showPeer(id, visible) {
  const root = peers?.views.get(id)?.update.views[0].root;
  if (root) root.visible = visible;
}
function updateSpectate() {
  const on = online.active && game.noRespawn && game.health.dead;
  // 구경하는 동안은 내 체력, 방탄, 탄 판을 숨긴다 (style.css 의 body.spectating, 기획서 4-7)
  document.body.classList.toggle("spectating", on);
  if (!on) {
    if (spectating) {
      if (spectate.target != null) showPeer(spectate.target, true);
      spectate.reset();
      sentWatch = undefined;
      specEl.box.hidden = true;
      delete document.body.dataset.spectate;
      delete document.body.dataset.spectatePool;
    }
    spectating = false;
    return;
  }
  spectating = true;
  const before = spectate.target;
  const v = spectate.frame(lastOthers, online.team, player, game.boxes);
  // 보는 사람이 바뀌면 서버에 알린다 (기획서 5-8: 서버가 snap 의 상대 자리를 그 사람의 눈으로 거른다)
  if (v.target !== sentWatch) online.watch((sentWatch = v.target));
  if (before != null && before !== v.target) showPeer(before, true);
  if (v.target != null) showPeer(v.target, false);
  const p = v.pose;
  camera.position.set(p.x, p.z, -p.y);
  camera.rotation.set(p.pitch, p.yaw, 0);
  specEl.box.hidden = false;
  specEl.who.textContent = v.overhead ? "" : `구경: ${online.nameOf(v.target) ?? v.target}`;
  specEl.who.hidden = v.overhead;
  specEl.hint.hidden = v.overhead;
  specEl.all.hidden = !v.overhead;
  // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/spectatelive.mjs): 보는 사람(또는 overhead), 이어 그린 방 시각, 카메라
  const f = (x) => x.toFixed(4);
  document.body.dataset.spectate = `${v.overhead ? "overhead" : v.target}:${(online.sampleRt ?? 0).toFixed(3)}:${f(p.x)}:${f(p.y)}:${f(p.z)}:${f(p.yaw)}:${f(p.pitch)}`;
  const pool = spectate.pool.join(",");
  if (document.body.dataset.spectatePool !== pool) document.body.dataset.spectatePool = pool;
}

// 화면 한 장의 자리를 잡는다 (그리기 전까지): 두 틱 사이 alpha(0~1) 의 카메라, 과녁, 손과 총, 화면 숫자.
// 하네스도 이것을 불러 그리지 않고 화면 한 장마다의 자리를 잰다 (harness/kick.mjs).
function placeView(alpha) {
  const tickNow = game.tick - 1 + alpha;

  // 두 틱 사이를 이어 그려 부드럽게 보이게 한다 (서버 쪽으로 맞춘 것은 덧값으로 몇 장에 나눠 보인다)
  const off = viewOffset();
  const x = prev.x + (player.x + off[0] - prev.x) * alpha;
  const y = prev.y + (player.y + off[1] - prev.y) * alpha;
  const z = prev.z + (player.z + off[2] - prev.z) * alpha;
  // 앉고 일어서는 것도 이어 그린다. 쓰러졌으면 바닥에 누운 높이.
  const eye = game.health.dead ? DEAD_EYE_HEIGHT : prev.eye + (eyeHeight(player) - prev.eye) * alpha;
  camera.position.set(x, z + eye, -y);
  // 보는 곳 = 마우스 시점 + 반동 어긋남 (sim/game.js 의 aimAngles 와 같다). 반동도 두 틱 사이를 이어 그린다.
  // 쏜 발의 반동은 화면에만 VIEW.kickTicks 에 나눠 그린다 (view/viewkick.js). 조준과 판정은 sim 의 반동 그대로다.
  const kickOff = control.viewKickOff ? { yaw: 0, pitch: 0 } : viewKickOffset(viewKick, tickNow, !control.viewPunchOff);
  // 가까운 폭발이 화면을 흔든다 (view/blastfx.js). 화면에만 더하고 조준과 탄은 sim 의 값 그대로다 (docs/화풍.md 2.5)
  const quake = control.blastShakeOff ? { yaw: 0, pitch: 0 } : blastShake(blastFx, tickNow);
  const toRad = Math.PI / 180;
  const ry = prev.recoilYaw + (game.recoil.yaw - prev.recoilYaw) * alpha + kickOff.yaw + quake.yaw * toRad;
  const rp = prev.recoilPitch + (game.recoil.pitch - prev.recoilPitch) * alpha + kickOff.pitch + quake.pitch * toRad;
  camera.rotation.set(Math.max(-VIEW.pitchLimit, Math.min(VIEW.pitchLimit, input.pitch + rp)), input.yaw + ry, 0);
  updateZoom();

  // 총 장면의 해는 카메라에서 본 방향으로 돌려 맵의 해와 같은 쪽에서 비추게 한다
  const inv = camera.quaternion.clone().invert();
  viewSun.position.copy(sunDir).applyQuaternion(inv).multiplyScalar(5);

  // 폭탄전 방의 판에는 연습 과녁이 없다 (기획서 4-5, welcome 의 noTargets): 과녁 그림을 숨긴다
  const noTargets = game.targets.length === 0;
  // 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/humanplay.mjs): 이 판의 연습 과녁 수 (기획서 5-7)
  if (document.body.dataset.targets !== String(game.targets.length)) document.body.dataset.targets = String(game.targets.length);
  if (noTargets !== targetsHidden && updateTargets.views) {
    for (const v of updateTargets.views) v.root.visible = !noTargets;
    targetsHidden = noTargets;
  }
  if (!noTargets) updateTargets(tickNow);
  updateOthers(tickNow);
  updateSpectate();
  // 배포 빌드의 하네스가 읽는 기록 (방에 있을 때만, 사람에게는 보이지 않는다): 이 장의 내 판 틱과 카메라 자리, 시선 (평면도 좌표)
  if (online.active) {
    const c = camera.position;
    document.body.dataset.cam = `${tickNow.toFixed(3)}:${c.x.toFixed(4)}:${(-c.z).toFixed(4)}:${c.y.toFixed(4)}:${camera.rotation.y.toFixed(4)}:${camera.rotation.x.toFixed(4)}`;
  }
  updateFootShadows();
  grenadeViews.update(tickNow, game, blastFx, camera, online.active ? online.nades(tickNow) : []);
  bombView.frame(online.roomNow(performance.now()), performance.now());
  hudView.frame(online.roomNow(performance.now()), performance.now());
  guide.frame(online.roomNow(performance.now()));
  viewmodels.update(vm, game.weapon, tickNow, control.swayOff ? null : swayAt(sway, alpha));
  effects.update(tickNow, game.weapon, alpha, shotFx, impacts);
  updateHud(tickNow);
}

Promise.all([loadAssets(), loadSounds()])
  .then(() => {
    status.textContent = "화면을 클릭하면 시작합니다";
    online.ready();
    requestAnimationFrame(frame);
    // 하네스 통로: 개발 서버에서 ?harness=1 일 때만. 배포 빌드에서는 DEV 가 false 라 이 코드째 빠진다.
    if (import.meta.env.DEV && new URLSearchParams(location.search).get("harness") === "1") {
      return import("./harness.js").then(({ installHarness }) =>
        installHarness({ game, input, prev, control, runTick, overlay, camera, scene, viewScene, viewCamera, viewmodel: () => viewmodels.debug(game.weapon), sway: () => swayAt(sway, 1), probeView: (alpha) => (placeView(alpha), viewmodels.probe(game.weapon, viewCamera)), probeShown: () => viewmodels.probe(game.weapon, viewCamera), shotfx: () => effects.debug(game.weapon), blast: () => ({ ...blastDebug(blastFx, game.tick), drawn: grenadeViews.debug() }), targetViews: () => updateTargets, rebuildTargets: () => rebuildTargets(), vmViews: () => viewmodels.views, textureList: () => listTextures(renderer, [scene, viewScene]), renderInfo: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length ?? null }), handleEvent, peerProbe: { createPeers, footPoints, loadMoves, models: () => soldierModels, fx: () => ({ muzzle: muzzleTextures }), scene, camera, renderer } }),
      );
    }
  })
  .catch((err) => {
    status.textContent = "재료를 불러오지 못했습니다";
    console.error(err);
  });
