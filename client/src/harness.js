// 하네스용 확인 통로. AI 가 실제 브라우저에서 게임을 돌려 보고 확인할 때 쓴다 (docs/하네스.md).
// 개발 서버에서 주소에 ?harness=1 을 붙였을 때만 main.js 가 불러온다. 배포 빌드에는 들어가지 않는다.
// window.__harness 로 연다. 각도는 도 단위이고, 평면도와 같이 yaw 0 은 북쪽, 위에서 보아 시계 반대 방향이다.

import * as THREE from "three";

import { MOVE, TARGET } from "./config.js";
import { DEFAULT_WEAPON, weaponDef } from "./weapons.js";
import { clipInfo, sounds } from "./audio.js";
import { addCollider } from "../../shared/sim/collision.js";
import { bodyHeight, eyeHeight, posture } from "../../shared/sim/player.js";
import { flashWhite, smokeState } from "../../shared/sim/grenade.js";
import { hitDirection, restoreHealth } from "../../shared/sim/health.js";
import { createWeapon } from "../../shared/sim/weapon.js";
import { aimAngles, burst, eyePosition } from "../../shared/sim/game.js";
import { aimPoint } from "../../shared/sim/targets.js";
import { viewKickOffset } from "./view/viewkick.js";

const deg = (rad) => (rad * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;

// 하네스가 누를 수 있는 입력 이름. input.js 의 상태 이름과 같다.
const BUTTONS = ["forward", "back", "left", "right", "walk", "jump", "crouch", "reload", "fire"];
const LOG_SIZE = 500;

// game: sim 의 게임 상태, input: input.js 의 입력 상태, prev: 그리기용 직전 위치,
// control: main.js 의 시계 손잡이 { paused, beforeTick, afterTick }, runTick: 한 틱 진행, camera: 맵을 보는 카메라
export function installHarness({ game, input, prev, control, runTick, overlay, camera, scene, viewScene, viewCamera, viewmodel, sway, probeView, probeShown, shotfx, blast, targetViews, rebuildTargets, vmViews, renderInfo, textureList, handleEvent, peerProbe }) {
  // 과녁의 처음 자리와 방어구 (resetTargets 로 되돌린다)
  const targetsAtStart = game.targets.map((t) => ({ id: t.id, x: t.x, y: t.y, yaw: t.yaw, vest: t.vest, helmet: t.helmet, shoots: t.shoots }));
  // 이름마다 이 틱 전까지 누르고 있는다
  const holds = new Map();
  const log = [];
  const frameLog = []; // recordFrames 가 적는 화면 한 장마다의 손과 총
  const firstLog = []; // watchFirsts 가 적는 화면 한 장마다 처음 생기는 것
  let maskSaved = null; // maskWorld 가 숨기기 전의 것

  control.beforeTick = (tick) => {
    for (const [name, until] of holds) {
      input[name] = tick < until;
      if (tick >= until) holds.delete(name);
    }
  };
  // 틱마다 섬광의 하얀 정도와 소리의 먹먹함, 공간 (harness/soundworld.mjs 가 둘이 같이 끝나는지 본다)
  const audioTrace = [];
  let tracing = false;
  control.afterTick = (events, tick) => {
    for (const ev of events) {
      log.push(compact(ev, tick));
      if (log.length > LOG_SIZE) log.shift();
    }
    if (tracing) {
      const a = control.audio?.(tick) ?? {};
      audioTrace.push({ tick, now: performance.now(), white: +flashWhite(game.blind, tick).toFixed(4), muffle: a.muffle ?? 0, space: a.space ?? null, mix: a.mix ?? null, spaceMs: a.spaceMs ?? null });
    }
  };

  // 어떤 소리를 냈는지 이름으로 남긴다. 화면 없는 크롬에서는 소리가 나지 않으니(클릭 전이라 막혀 있다) 부른 것만 센다.
  const soundLog = [];
  for (const [name, play] of Object.entries(sounds)) {
    sounds[name] = (...args) => {
      // 첫 인자가 글이면 함께 적는다 (발소리와 맞은 소리의 재질, 무기 id. 기획서 2-2-6)
      const e = { tick: game.tick - 1, name, ...(typeof args[0] === "string" ? { arg: args[0] } : {}) };
      soundLog.push(e);
      if (soundLog.length > LOG_SIZE) soundLog.shift();
      const r = play(...args);
      if (typeof r === "string") e.clip = r; // 고른 소리 파일 이름 (소리가 막혀 있어도 적는다)
      return r;
    };
  }

  // 마우스 잠금을 걸지 않으니 안내 화면은 처음부터 치운다
  overlay.hidden = true;

  const api = {
    version: 1,

    // ---------------------------------------------------- 1) 상태 읽기

    // 발 미끄러짐 (기획서 3-6, harness/stride.mjs): 다른 사람 그림과 같은 길(view/peers.js 의 createPeers)로 군인 하나를 그 걸음의 빠르기
    // (수치표의 MOVE, 소총 무게)로 북쪽으로 1/60초씩 seconds 동안 옮기며 발마다 발목과 발가락 가운데 낮은 점(그 발이 땅에 닿은 점)의
    // 월드 자리를 읽는다. 두 발 가운데 낮은 발이 그 판의 가장 낮은 높이에서 3cm 안이면 닿은 것으로 보고, 닿은 채 이어지는 장 사이 그
    // 점의 수평 이동을 더한다. 처음에는 발목만 보아, 발가락으로 땅을 차는 동안 발목이 들리는 것을 미끄러짐으로 셌다 (2026-11-07)
    async strideProbe(gait, { seconds = 4, trace = false } = {}) {
      const P = peerProbe;
      const models = P?.models();
      if (!models) return { error: "군인 그림을 아직 불러오지 않았다" };
      const moves = await P.loadMoves();
      const peers = P.createPeers(P.scene, models, P.fx(), moves);
      const clip = { walk: "walk", run: "run", crouch_walk: "crouch_walk" }[gait];
      if (!peers.strides[clip]) return { error: `${clip} 동작의 보폭을 잴 수 없다 (걸음 동작 파일에 없다)` };
      const speed = { walk: MOVE.walkSpeed, run: MOVE.runSpeed, crouch_walk: MOVE.crouchSpeed }[gait] * weaponDef("rifle").moveSpeedMultiplier;
      const frames = Math.round(seconds * 60);
      const at = { x: 40, y: 60 };
      const feet = [];
      for (let k = 0; k < frames; k++) {
        at.y += speed / 60;
        peers.update([{ id: 999, team: "wolf", x: at.x, y: at.y, z: 0, yaw: 0, pitch: 0, h: 1.8, dead: false, grounded: true, gait, life: 0 }], k);
        const body = peers.views.get(999).update.views[0].body;
        feet.push(P.footPoints(body).map((p) => ({ x: p.x, y: -p.z, h: p.y })));
      }
      peers.update([], frames);
      const floor = Math.min(...feet.flat().map((f) => f.h));
      let slid = 0;
      let contact = 0;
      const low = (k) => (feet[k][0].h <= feet[k][1].h ? 0 : 1);
      for (let k = 1; k < feet.length; k++) {
        const f = low(k);
        if (low(k - 1) !== f) continue;
        const a = feet[k - 1][f];
        const b = feet[k][f];
        if (a.h > floor + 0.03 || b.h > floor + 0.03) continue;
        contact += 1;
        slid += Math.hypot(b.x - a.x, b.y - a.y);
      }
      const walked = speed * seconds;
      return { gait, speed, seconds, walked, slid, slide: slid / walked, contact, stride: peers.strides[clip], ...(trace ? { feet } : {}) };
    },
    state() {
      const p = game.player;
      const w = game.weapon;
      return {
        tick: game.tick,
        paused: control.paused,
        player: {
          x: p.x,
          y: p.y,
          z: p.z,
          vx: p.vx,
          vy: p.vy,
          vz: p.vz,
          grounded: p.grounded,
          yaw: deg(p.yaw),
          pitch: deg(p.pitch),
          eyeZ: p.z + eyeHeight(p),
          height: bodyHeight(p), // 몸 높이 (앉으면 준다)
          crouch: p.crouch, // 앉은 정도 0 ~ 1
          posture: posture(p), // 쏠 때 퍼짐을 정하는 자세
        },
        weapon: {
          id: w.id,
          name: weaponDef(w.id).name,
          kind: weaponDef(w.id).kind,
          ammo: w.ammo,
          magSize: weaponDef(w.id).magSize,
          reloading: w.reloadEndTick !== null,
          reloadEndTick: w.reloadEndTick,
          nextFireTick: w.nextFireTick,
          drawing: game.tick < w.drawEndTick,
          drawEndTick: w.drawEndTick,
          scoped: w.scoped,
          zoom: w.zoom, // 확대 단계 0, 1, 2
          rezoom: w.rezoom, // 쏘느라 풀린 단계 (다음 발 준비가 끝나면 돌아간다)
          spread: w.spread, // 쏠수록 쌓인 퍼짐 (라디안)
          postureAdd: w.postureAdd, // 자세 퍼짐 (라디안, 자세의 add 로 다가가는 중)
        },
        // 무기마다 남은 탄
        inventory: Object.fromEntries(Object.entries(game.inventory).map(([id, x]) => [id, x.ammo])),
        // 그려진 화면: 세로 시야각(도), 마우스 감도 배율(조준경으로 확대하면 준다),
        // 카메라가 실제로 보는 yaw, pitch(도, 마우스 시점 + 반동). 화면을 그린 뒤(frame) 읽는다.
        // 쏘는 순간 꾸밈: 보이는 불꽃(그림, 돌림, 크기), 종류마다 탄피 수, 연기 수, 꾸밈 물체 수 (그린 뒤 읽는다),
        // 그리고 계산 쪽 탄피(자리, 멈췄는지)와 연사 (view/shotfx.js, view/effects.js)
        shotfx: { ...shotfx(), live: control.shotFx.shells.map((x) => ({ kind: x.kind, at: [x.x, x.y, x.z].map((v) => +v.toFixed(4)), resting: x.resting, bounces: x.bounces })), burst: { ...control.shotFx.burst } },
        // 폭발의 겉모습 (view/blastfx.js): 지금 보이는 불덩이와 남는 연기(조각 수, 지름, 올라간 높이),
        // 화면 흔들림(도), 둘레가 밝아진 정도, 그리고 실제로 그린 스프라이트 수 (docs/화풍.md 2.5)
        blast: blast(),
        // 맞은 자리: 재질마다 구멍 수와 그 자리(평면도, 면 방향), 지금 튀는 것 (view/impacts.js)
        impacts: { holes: control.impacts.holes.map((h) => ({ material: h.material, pos: h.pos.map((v) => +v.toFixed(4)), normal: h.normal, size: h.size, tick: h.tick })), stains: control.impacts.stains.map((h) => ({ pos: h.pos.map((v) => +v.toFixed(4)), normal: h.normal, size: h.size, tick: h.tick, dist: +h.dist.toFixed(3), head: h.head })), scorches: control.impacts.scorches.map((h) => ({ pos: h.pos.map((v) => +v.toFixed(4)), normal: h.normal, size: h.size, tick: h.tick })), particles: control.impacts.particles.map((q) => ({ type: q.type, material: q.material, born: q.born, ticks: q.ticks, at: [q.x, q.y, q.z].map((v) => +v.toFixed(3)) })) },
        render: renderInfo(), // 지난 화면 한 장을 그린 양 (그리기 호출, 삼각형, 올린 모양과 텍스처 수)
        sway: sway(), // 지금 틱의 손과 총 흔들림 { pos(m), rot(도), amp } (그리지 않아도 읽힌다. 켜고 끄기와 상관없이 계산값)
        viewmodel: viewmodel(), // 1인칭 손 동작: 동작, 진행도, 섞는 몫, 물건이 보이는지, 부품이 옮겨 간 거리
        // kick: 시점 반동 가운데 화면에 아직 덜 그린 양(도, 0 이하). 멈춘 채 그린 화면(지금 틱) 기준 (view/viewkick.js)
        view: { fov: camera.fov, viewmodelFov: viewCamera.fov, sensitivityScale: input.sensitivityScale, yaw: deg(camera.rotation.y), pitch: deg(camera.rotation.x), kick: kickNow() },
        stats: { ...game.stats },
        // 반동으로 시점이 어긋난 각도(도, yaw 는 왼쪽이 +)와 이번 연사에서 튄 발 수
        recoil: { yaw: deg(game.recoil.yaw), pitch: deg(game.recoil.pitch), shots: game.recoil.shots },
        // 날아가거나 놓인 수류탄, 피어오른 연기(지금 반지름과 짙기), 섬광으로 하얀 정도(0 ~ 1)
        grenades: game.grenades.map((g) => ({ id: g.id, type: g.type, x: g.x, y: g.y, z: g.z, resting: g.resting, burstTick: g.burstTick })),
        smokes: game.smokes.map((sm) => ({ id: sm.id, at: sm.at, ...smokeState(sm, game.tick) })),
        white: flashWhite(game.blind, game.tick),
        // 플레이어 체력. hitDirection 은 마지막으로 맞은 쪽 (0 앞, 90 오른쪽, -90 왼쪽, 180 뒤)
        health: {
          hp: game.health.hp,
          armor: game.health.armor,
          dead: game.health.dead,
          downTick: game.health.downTick,
          lastHit: game.health.lastHit,
          hitDirection: game.health.lastHit ? hitDirection(game.player, game.health.lastHit.from) : null,
        },
        targets: game.targets.map((t) => ({
          id: t.id,
          team: t.team, // wolf 청랑, tiger 적호 (겉모습)
          x: t.x,
          y: t.y,
          yaw: deg(t.yaw),
          hp: t.hp,
          down: !t.up,
          vest: t.vest,
          helmet: t.helmet,
          armor: t.armor,
          lastHit: t.lastHit, // 마지막으로 맞은 일 { tick, part, dir, point } (그림의 움찔, 넘어지는 쪽)
        })),
      };
    },

    // 불러 둔 소리 파일: 이름마다 변주 수, 길이, 높은 쪽 몫 (바닥 재질마다 발소리가 다른지 재는 데 쓴다)
    soundClips() {
      return clipInfo();
    },

    // 최근에 일어난 일 (쏨, 맞힘, 재장전 등). since 를 주면 그 틱부터.
    events(since = 0) {
      return log.filter((e) => e.tick >= since);
    },

    // 최근에 낸 소리 이름 (shot, dry, reloadStart, reloadEnd, hit, headshot). since 를 주면 그 틱부터.
    sounds(since = 0) {
      return soundLog.filter((e) => e.tick >= since);
    },

    // ---------------------------------------------------- 2) 입력 넣기 (마우스 잠금 없이)

    // 시점을 각도로 정한다. 다음 틱을 기다리지 않고 state() 와 화면에 바로 나온다.
    look(yaw, pitch = 0) {
      input.yaw = rad(yaw);
      input.pitch = Math.max(-rad(89), Math.min(rad(89), rad(pitch)));
      game.player.yaw = input.yaw;
      game.player.pitch = input.pitch;
      return { yaw, pitch };
    },

    // 눈에서 평면도 좌표의 한 점 [x, y, z] 를 보도록 시점을 정한다
    aimAt([x, y, z]) {
      const p = game.player;
      const dx = x - p.x;
      const dy = y - p.y;
      const dz = z - (p.z + eyeHeight(p));
      return api.look(deg(Math.atan2(-dx, dy)), deg(Math.atan2(dz, Math.hypot(dx, dy))));
    },

    // 과녁의 그 부위 가운데 지금 자리에서 보이는 점을 조준한다 (sim/targets.js 의 aimPoint. 자세마다 팔이 몸 앞에 와
    // 상자 가운데가 가려질 수 있다). 겨눈 점(평면도)을 돌려준다. 보이는 점이 없으면 null 이고 조준을 바꾸지 않는다.
    aimPart(id, part, side = 0) {
      const t = game.targets.find((t) => t.id === id);
      const p = aimPoint(t, part, side, eyePosition(game.player));
      if (p) api.aimAt(p);
      return p;
    },

    // 이름들을 지금부터 ticks 틱 동안 누르고 있는다. ticks 가 0 이면 바로 뗀다.
    hold(names, ticks) {
      for (const name of [names].flat()) {
        if (!BUTTONS.includes(name)) throw new Error(`모르는 입력: ${name}`);
        holds.set(name, game.tick + ticks);
        input[name] = ticks > 0;
      }
    },

    // 누르고 있는 것을 모두 뗀다
    releaseAll() {
      holds.clear();
      for (const name of BUTTONS) input[name] = false;
      input.fireQueued = false;
      input.aimQueued = false;
      input.slotQueued = null;
      input.wheelQueued = 0;
      input.cycleGrenadeQueued = false;
    },

    // 방아쇠를 한 번 당긴다. 다음 틱에 쏠 수 있으면 한 발 나간다.
    shoot() {
      input.fireQueued = true;
    },

    // 숫자키 1, 2, 3 을 한 번 누른다. 다음 틱에 무기를 바꾼다.
    selectSlot(n) {
      if (![1, 2, 3, 4].includes(n)) throw new Error(`없는 숫자키: ${n}`);
      input.slotQueued = n;
    },

    // G 를 한 번 누른다. 수류탄을 들고 있으면 다음 틱에 다음 수류탄으로 바꾼다.
    cycleGrenade() {
      input.cycleGrenadeQueued = true;
    },

    // 휠을 한 칸 굴린다. 1 이면 다음 무기(아래로), -1 이면 앞 무기(위로).
    wheel(dir) {
      input.wheelQueued += Math.sign(dir);
    },

    // 오른쪽 버튼을 한 번 누른다 (조준경 켜고 끄기, 칼이면 찌르기)
    aim() {
      input.aimQueued = true;
    },

    // ---------------------------------------------------- 3) 게임 시계

    pause() {
      control.paused = true;
    },

    resume() {
      control.paused = false;
    },

    // n 틱을 바로 진행하고, 그동안 일어난 일을 돌려준다. 멈춘 채로 쓴다.
    step(n = 1) {
      const from = game.tick;
      for (let i = 0; i < n; i++) runTick();
      return api.events(from);
    },

    // 그리지 않고 화면 한 장의 자리만 잡아 잰다: 지난 틱과 지금 틱 사이 alpha(0~1)에서 카메라가 보는 각도(도, 조준점이 가리키는 곳),
    // 지금 쏘면 탄이 나갈 방향(도)과
    // 손과 총이 화면에 놓인 자리 (view/viewmodel.js 의 probeViewmodel). 멈춘 채 한 evaluate 안에서 차례로 부른다.
    probe(alpha = 1) {
      const vm = probeView(alpha);
      const deg = (r) => (r * 180) / Math.PI;
      // aim: 지금 쏘면 탄이 나갈 방향 (sim/game.js 의 aimAngles, 다음 틱에 쏘는 탄이 쓴다)
      const aim = aimAngles(game);
      return { tick: game.tick - 1 + alpha, view: { yaw: deg(camera.rotation.y), pitch: deg(camera.rotation.x), fov: camera.fov }, aim: { yaw: deg(aim.yaw), pitch: deg(aim.pitch) }, vm };
    },

    // 실제 시계로 그리는 화면 한 장마다 그린 손과 총의 자리를 적는다 (harness/livefire.mjs). on 이 거짓이면 끄고 적은 것을 돌려준다.
    // 장마다: 실제 시각(ms), 틱, 두 틱 사이 alpha, 무기, 탄, 동작 이름과 진행도, 섞는 몫, 앞 동작, 손 파일 동작들의 무게 합,
    // 손과 총의 점(1인칭 카메라 좌표와 화면 자리), 총의 방향. 무게 합이 1 보다 작으면 모자란 몫을 뼈대의 쉬는 자세가 채운다.
    // 장마다 처음 생기는 것을 가볍게 적는다 (harness/firstuse.mjs): 쓴 셰이더 프로그램, 텍스처, 모양 버퍼, 그리기 호출, 총구 불꽃,
    // 탄피, 연기, 구멍, 핏자국, 튀는 것의 수, 소리와 일의 수. 그리기 직전에 적으므로 한 장의 값은 그 앞 장까지 그린 결과다
    // 장면의 텍스처마다 이름, 쓰는 물체와 재질, 그래픽 카드에 올렸는지 (main.js 의 listTextures)
    textures() {
      return textureList();
    },

    watchFirsts(on = true) {
      if (!on) {
        control.onFrame = null;
        return { frames: firstLog.splice(0), sounds: soundLog.slice(), events: log.map((e) => ({ tick: e.tick, type: e.type, weapon: e.weapon })) };
      }
      firstLog.length = 0;
      control.onFrame = (now) => {
        const r = renderInfo();
        const fx = shotfx();
        firstLog.push({ now: +now.toFixed(2), tick: game.tick, programs: r.programs, textures: r.textures, geometries: r.geometries, calls: r.calls, flash: !!fx.flash, shells: fx.shells, puffs: fx.puffs, holes: fx.holes, stains: fx.stains, particles: fx.particles, sounds: soundLog.length, events: log.length });
      };
      return true;
    },

    // 지난 화면 한 장을 그린 양만 (state() 보다 가벼워 실제 시계로 재는 도중에 읽는다, harness/blast.mjs 의 프레임)
    renderNow() {
      return renderInfo();
    },

    recordFrames(on = true) {
      if (!on) {
        control.onFrame = null;
        const out = frameLog.splice(0);
        return out;
      }
      frameLog.length = 0;
      control.onFrame = (now, alpha) => {
        const w = game.weapon;
        const v = vmViews()[w.id];
        const all = v ? [...Object.entries(v.actions), ...Object.entries(v.prevActions ?? {}).map(([n, a]) => [`앞 ${n}`, a])] : [];
        const weights = Object.fromEntries(all.map(([n, a]) => [n, +a.getEffectiveWeight().toFixed(4)]).filter(([, x]) => x > 0));
        const p = probeShown();
        frameLog.push({ now: +now.toFixed(2), alpha: +alpha.toFixed(4), tick: game.tick, weapon: w.id, ammo: w.ammo, scoped: w.scoped, dead: game.health.dead, weights, weightSum: +Object.values(weights).reduce((s, x) => s + x, 0).toFixed(4), vm: p });
      };
      return true;
    },

    // 다음 화면이 그려질 때까지 기다린다. 화면 사진을 찍기 전에 부른다.
    // 그려진 조준선 (view/crosshair.js 가 DOM 에 적은 것): 모양, 틈(px), 숨김, 그때 카메라의 세로 시야각과 화면 높이
    crosshair() {
      const el = document.querySelector("#crosshair");
      return { mode: el.dataset.mode ?? null, gap: parseFloat(el.style.getPropertyValue("--gap")), hidden: el.hidden, fov: camera.fov, height: document.querySelector("#game").clientHeight };
    },

    frame() {
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    },

    // ---------------------------------------------------- 4) 장면 준비

    // 시점 반동을 화면에 나눠 그릴지 (view/viewkick.js). 끄면 예전처럼 한 틱 사이에 다 그린다. 견줘 재려고 둔다
    // 한 발마다 화면 튐을 켜고 끈다 (켜고 끈 두 판의 카메라 각도 차이로 튐을 잰다, harness/recoil.mjs)
    setViewPunch(on) {
      control.viewPunchOff = !on;
    },

    setViewKick(on) {
      control.viewKickOff = !on;
    },

    // 시험 판: 맵과 같은 재질의 얇은 판을 세우고 충돌 상자에도 같은 재질로 넣는다 (쏘면 맞고 구멍이 난다).
    // 맵에 그 재질의 면이 멀리서 보이는 곳에 없을 때 거리마다 재려고 둔다 (harness/holes.mjs). 다시 열면 없어진다.
    // at: 판 가운데 [x, y, z] (평면도), facing: 판이 보는 쪽 "west" | "east" | "south" | "north", size: 한 변 (m)
    addTestPanel({ at, facing = "west", size = 0.8, material = "stone" }) {
      // 맵마다 재질 이름이 다르다 (볕골은 kb_*, 첫 블록은 mb_*). 뒤의 수는 텍스처 한 장이 덮는 길이 (m)
      const LOOK = {
        stone: [["kb_stone", 2.0], ["mb_sand_wall", 2.0]],
        wood: [["kb_wood", 2.0], ["mb_wood", 1.5]],
        metal: [["kb_rust", 1.0], ["mb_metal", 1.0]],
      }[material];
      let mat = null;
      let tile = LOOK[0][1];
      scene.traverse((o) => {
        if (mat || !o.isMesh) return;
        for (const [name, t] of LOOK) {
          const found = [o.material].flat().find((m) => m && m.name === name);
          if (found) {
            mat = found;
            tile = t;
            return;
          }
        }
      });
      // 볕골의 맵 재질은 구운 빛(라이트맵)을 쓴다. 시험 판에는 라이트맵 UV 가 없어 그대로 쓰면 새까맣게 나온다.
      // 그래서 무늬와 색만 가져와 해가 비추는 재질로 바꾼다. 시험 판은 군인처럼 맵에 없는 물체라 실시간 빛을 받는다
      // (첫 블록의 시험 판도 해가 비추는 재질이었다. harness/holelib.mjs 의 구멍 크기를 두 맵에서 같게 재려고)
      if (mat && mat.lightMap) {
        mat = new THREE.MeshStandardMaterial({ map: mat.map, color: mat.color.clone(), roughness: 1, metalness: 0 });
      }
      const ew = facing === "west" || facing === "east";
      const t = 0.1;
      const geo = new THREE.BoxGeometry(ew ? t : size, size, ew ? size : t);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * size) / tile, (uv.getY(i) * size) / tile);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(at[0], at[2], -at[1]);
      mesh.receiveShadow = true;
      mesh.name = "test_panel";
      scene.add(mesh);
      addCollider(game.boxes, { cx: at[0], cy: at[1], hx: ew ? t / 2 : size / 2, hy: ew ? size / 2 : t / 2, yaw: 0, zMin: at[2] - size / 2, zMax: at[2] + size / 2, material, part: "시험판", testPanel: true });
      return { found: !!mat };
    },

    // 군인 과녁 하나를 정한 상태(state: lastHit, lastShotTick, shoots, up, downTick, upTick 가운데 준 것)로 두고 ticks 의
    // 틱마다 그려, 몸 꼭짓점이 부위별 판정 상자 안(tol 넉넉히)에 드는 몫과 그린 동작을 잰다 (view/targets.js 의 measureFit).
    // 그림만 바꾼다: sim 의 과녁 상태는 끝나면 되돌리고, 지금 틱의 모습으로 다시 그린다.
    soldierFit(id, state, ticks, tol = 0.05) {
      const update = targetViews();
      const i = game.targets.findIndex((t) => t.id === id);
      const t = game.targets[i];
      const keys = ["lastHit", "lastShotTick", "shoots", "up", "downTick", "upTick", "lastHitTick"];
      const saved = Object.fromEntries(keys.map((k) => [k, t[k]]));
      Object.assign(t, state);
      const out = ticks.map((tick) => {
        update(tick);
        const v = update.views[i];
        const extent = {};
        // 팔 마디 자리 (과녁 기준 평면도 좌표: 오른쪽 +x, 앞 +y, 위 +z). 자세마다 팔 판정 상자를 정할 때 쓴다
        const joints = {};
        for (const n of ["upperarm_l", "lowerarm_l", "hand_l", "middle_03_l", "upperarm_r", "lowerarm_r", "hand_r", "middle_03_r"]) {
          const b = v.body.getObjectByName(n);
          if (!b) continue;
          const p = v.root.worldToLocal(b.getWorldPosition(new b.position.constructor()));
          joints[n] = [p.x, -p.z, p.y].map((c) => +c.toFixed(3));
        }
        return { tick, fit: update.measureFit(i, tol, extent), extent, joints, pose: { layers: v.pose.layers.map((l) => ({ ...l })), stagger: v.pose.stagger, turn: v.pose.turn, flash: v.pose.flash } };
      });
      Object.assign(t, saved);
      update(game.tick);
      return out;
    },

    // 과녁의 체력을 정한다 (움찔하는 모습을 쓰러지지 않고 보려고 크게 둔다). 다시 일어나면 TARGET.hp 로 찬다
    setTargetHp(id, hp) {
      game.targets.find((t) => t.id === id).hp = hp;
    },

    // 군인 과녁들의 지금 틱 동작 (view/soldierpose.js 가 고른 것). 틱만 넘기고 그리지 않았어도 지금 틱으로 그려 읽는다
    soldierPoses() {
      targetViews()(game.tick);
      return Object.fromEntries(
        targetViews().views.map((v, i) => {
          const f = v.flash;
          const plan = (o) => {
            if (!o) return null;
            const p = o.getWorldPosition(new o.position.constructor());
            return [p.x, -p.z, p.y].map((c) => +c.toFixed(3));
          };
          // flashAt: 총구 불꽃 자리, headAt: 머리 뼈 자리 (평면도 좌표)
          return [game.targets[i].id, { ...v.pose, flashVisible: !!f?.visible, flashAt: plan(f), headAt: plan(v.bones.Head), lastShotTick: game.targets[i].lastShotTick }];
        }),
      );
    },

    // 총알 구멍, 핏자국, 그을음, 튀는 것, 그리고 보이던 폭발(불덩이와 연기, 흔들림, 밝아짐)을 모두 지운다
    clearImpacts() {
      Object.assign(control.impacts, { holes: [], stains: [], scorches: [], particles: [], version: control.impacts.version + 1 });
      if (control.blastFx) control.blastFx.blasts.length = 0;
    },

    // 지금 든 무기의 탄창에 든 탄 수를 바꾼다 (빈 탄창 장전을 바로 재 보려고)
    setAmmo(n) {
      game.weapon.ammo = n;
    },

    // 플레이어를 자리와 방향에 둔다. 속도는 0 이 되고 누르던 것은 모두 뗀다.
    placePlayer({ x, y, z = 0, yaw = 0, pitch = 0 }) {
      const p = game.player;
      Object.assign(p, { x, y, z, vx: 0, vy: 0, vz: 0, crouch: 0 });
      p.grounded = z === 0;
      api.releaseAll();
      api.look(yaw, pitch);
      Object.assign(prev, { x, y, z, eye: eyeHeight(p) });
    },

    // 과녁을 되살린다. ids 가 없으면 모두. 일어나는 동작 없이 바로 서 있는 모습이 된다.
    reviveTargets(ids) {
      for (const t of game.targets) {
        if (ids && !ids.includes(t.id)) continue;
        // 그림은 upTick 부터 fallTicks 동안 일어나는 동작을 그린다. 쓰러졌던 과녁은 그 동작이 이미 끝난 것으로 둔다.
        if (!t.up) t.upTick = game.tick - TARGET.fallTicks;
        Object.assign(t, { up: true, hp: TARGET.hp, downTick: null, lastHitTick: null, lastHit: null, lastShotTick: null });
        if (t.vest) t.armor = TARGET.armor.vestDurability;
      }
    },

    // 플레이어의 체력과 방탄복을 채우고 쓰러졌으면 일으킨다 (자리는 그대로)
    resetHealth() {
      restoreHealth(game.health);
    },

    // 되쏘는 과녁이 쏘는지 켜고 끈다. 다른 것을 확인할 때 방해받지 않게 끈다. 끄면 보기 시작한 것도 잊는다.
    setShooting(on) {
      for (const t of game.targets) {
        if (t.shootsInPlan === undefined) t.shootsInPlan = t.shoots;
        t.shoots = on && t.shootsInPlan;
        t.seenTick = null;
      }
    },

    // 과녁을 옮긴다 (장면 검사용). yaw 는 도. 일으켜 세우고 체력을 채운다.
    moveTarget(id, { x, y, yaw }) {
      const t = game.targets.find((t) => t.id === id);
      Object.assign(t, { x, y });
      if (yaw !== undefined) t.yaw = rad(yaw);
      api.reviveTargets([id]);
    },

    // 과녁을 모두 처음 자리와 방어구로 되돌리고 되살린다 (되쏘기 켬 끔은 그대로)
    resetTargets() {
      for (const t0 of targetsAtStart) {
        const t = game.targets.find((t) => t.id === t0.id);
        Object.assign(t, { x: t0.x, y: t0.y, yaw: t0.yaw, vest: t0.vest, helmet: t0.helmet });
      }
      api.reviveTargets();
    },

    // 정한 자리에서 수류탄을 바로 터뜨린다 (장면 검사용, 던지지 않고). 일어난 일을 돌려준다.
    // live 면 일어난 일을 게임의 그림과 소리(main.js 의 handleEvent)까지 보낸다 (소리 검사, harness/soundworld.mjs).
    // 그때 플레이어가 맞은 일(playerHit, playerDown)과 과녁을 맞힌 표시(hit)는 소리로 보내지 않고 체력을 되돌린다 (터지는 소리만 재려고.
    // 과녁 맞힘 표시 소리는 자리 없이 바로 나서 먼 폭발의 늦음과 무게중심을 흐렸다, 2026-10-12)
    detonate(type, [x, y, z], { live = false } = {}) {
      const events = [];
      burst(game, { id: game.nextGrenadeId++, type, x, y, z }, game.tick, events);
      for (const ev of events) log.push(compact(ev, game.tick));
      if (live) {
        for (const ev of events) if (!["playerHit", "playerDown", "hit"].includes(ev.type)) handleEvent(ev, game.tick);
        api.resetHealth();
      }
      return events.map((ev) => compact(ev, game.tick));
    },

    // 일 하나를 게임의 그림과 소리(main.js 의 handleEvent)로 보낸다. 예: 군인 총소리 { type: "enemyShot", origin, dir, hit }.
    // 보낸 때의 실제 시계(performance.now)를 돌려준다
    live(ev) {
      const t = performance.now();
      handleEvent(ev, game.tick);
      return t;
    },

    // 틱마다 하얀 정도, 먹먹함, 공간을 적기 시작하거나 멈추고 적은 것을 돌려준다
    audioTrace(on = true) {
      tracing = on;
      if (on) audioTrace.length = 0;
      return audioTrace.slice();
    },

    // 과녁에 방어구를 입히거나 벗긴다. ids 가 없으면 모두. vest, helmet 가운데 준 것만 바꾼다.
    // 방탄복을 입히면 내구도가 가득 찬다.
    setGear(ids, { vest, helmet } = {}) {
      for (const t of game.targets) {
        if (ids && !ids.includes(t.id)) continue;
        if (vest !== undefined) {
          t.vest = vest;
          t.armor = vest ? TARGET.armor.vestDurability : 0;
        }
        if (helmet !== undefined) t.helmet = helmet;
      }
    },

    // 과녁의 팀 겉모습을 바꾼다 (wolf 청랑, tiger 적호). 평면도는 다섯을 모두 수비 팀 하나로 두므로,
    // 두 팀을 나란히 찍는 그림 검사(harness/soldiers.mjs, docs/화풍.md 3.3)가 이것으로 겉모습을 갈아 세운다.
    // 판정 상자와 규칙은 팀과 상관없다. 과녁 그림을 다시 만들므로 자세와 쓰러짐은 처음으로 돌아간다
    setTeam(ids, team) {
      for (const t of game.targets) if (!ids || ids.includes(t.id)) t.team = team;
      rebuildTargets();
    },

    // 손과 총의 흔들림을 켜고 끈다 (화면에만 있는 것을 증명하려고 켠 판과 끈 판을 대 본다)
    setSway(on) {
      control.swayOff = !on;
    },

    // 1인칭 손과 총을 그릴지. 사진 검사에서 손과 총이 화면 어디를 덮는지 재려고 끄고 켠다 (판정과는 상관없다)
    showViewmodel(on) {
      viewScene.visible = on;
    },

    // 지금 든 무기의 1인칭 묶음에서 손(손과 팔)과 무기를 따로 켜고 끈다. 손과 총이 덮은 넓이를 따로 재려고 둔다
    // (harness/viewmodels.mjs). 무기는 그림마다 보이기가 다시 정해지므로 재질을 감춘다. 둘 다 주지 않으면 처음대로.
    viewmodelParts({ hands = true, item = true } = {}) {
      const v = vmViews()[game.weapon.id];
      if (!v) return;
      v.hands.visible = hands;
      v.item.traverse((o) => {
        if (o.isMesh) for (const m of [o.material].flat()) m.visible = item;
      });
    },

    // 세상을 숨기고 바탕을 한 가지 색(자홍)으로 칠한다. 손과 총이 화면을 덮은 넓이를 뒤 배경과 상관없이 재려고 둔다
    // (harness/viewmodels.mjs). 끄면 처음대로.
    maskWorld(on) {
      if (on && !maskSaved) {
        maskSaved = { background: scene.background, visible: scene.children.map((o) => o.visible) };
        scene.children.forEach((o) => (o.visible = false));
        scene.background = new THREE.Color(1, 0, 1);
      } else if (!on && maskSaved) {
        scene.children.forEach((o, i) => (o.visible = maskSaved.visible[i] ?? true));
        scene.background = maskSaved.background;
        maskSaved = null;
      }
    },

    // 무기를 모두 처음 상태(탄창 가득, 퍼짐 최소, 확대 안 함)로 되돌리고, 시작 무기를 꺼낸 채로 든다
    resetWeapon() {
      for (const [id, w] of Object.entries(game.inventory)) Object.assign(w, createWeapon(id));
      game.weapon = game.inventory[DEFAULT_WEAPON];
      Object.assign(game.recoil, { yaw: 0, pitch: 0, shots: 0 });
      // 던진 수류탄, 연기, 섬광도 걷는다
      game.grenades.length = 0;
      game.smokes.length = 0;
      game.blind = null;
      Object.assign(prev, { recoilYaw: 0, recoilPitch: 0 });
      if (control.viewKick) control.viewKick.kicks.length = 0; // 화면에 나눠 그리던 반동도
      if (control.shotFx) Object.assign(control.shotFx, { shells: [], puffs: [], burst: { weapon: null, shots: 0, lastTick: -Infinity } }); // 탄피와 연기도
    },
  };

  function kickNow() {
    if (control.viewKickOff || !control.viewKick) return { yaw: 0, pitch: 0 };
    const k = viewKickOffset(control.viewKick, game.tick, !control.viewPunchOff);
    return { yaw: deg(k.yaw), pitch: deg(k.pitch) };
  }

  window.__harness = api;
  return api;
}

// 일을 기록하기 좋게 줄인다. 반직선 방향 같은 큰 값은 뺀다.
function compact(ev, tick) {
  const out = { tick, type: ev.type };
  if (ev.type === "shot" || ev.type === "swing" || ev.type === "stab") {
    out.weapon = ev.weapon;
    out.aim = { yaw: deg(ev.aim.yaw), pitch: deg(ev.aim.pitch) };
    out.dir = ev.dir; // 퍼짐까지 들어간 실제 탄 방향 (평면도 좌표 단위 벡터)
    out.posture = ev.posture;
    out.spread = ev.spread;
    out.hit = ev.hit ? { kind: ev.hit.kind, targetId: ev.hit.targetId, part: ev.hit.part, dist: ev.hit.dist, point: ev.hit.point, normal: ev.hit.normal, material: ev.hit.material } : null;
  }
  if (ev.type === "draw") out.weapon = ev.weapon;
  if (["throw", "bounce", "burst"].includes(ev.type)) Object.assign(out, { weapon: ev.weapon, grenadeId: ev.grenadeId, at: ev.at });
  if (ev.type === "bounce") Object.assign(out, { speed: ev.speed, floor: ev.floor });
  if (ev.type === "flash") Object.assign(out, { grenadeId: ev.grenadeId, strength: ev.strength });
  if (ev.type === "smoke" || ev.type === "smokeEnd") out.smokeId = ev.smokeId;
  if (ev.type === "enemyShot") Object.assign(out, { targetId: ev.targetId, hit: ev.hit ? { kind: ev.hit.kind, part: ev.hit.part, material: ev.hit.material } : null });
  if (ev.type === "playerHit") Object.assign(out, { part: ev.part, raw: ev.raw, damage: ev.damage, absorbed: ev.absorbed, armor: ev.armor, hp: ev.hp, from: ev.from, killed: ev.killed, dist: ev.dist });
  if (ev.type === "footstep") Object.assign(out, { at: ev.at, material: ev.material }); // 밟은 바닥 재질 (기획서 2-2-6)
  if (ev.type === "scope") Object.assign(out, { scoped: ev.scoped, zoom: ev.zoom, bolt: !!ev.bolt, back: !!ev.back });
  if (ev.type === "hit") {
    const { targetId, part, dist, raw, damage, absorbed, armor, killed, hp } = ev;
    Object.assign(out, { targetId, part, dist, raw, damage, absorbed, armor, killed, hp });
  }
  if (ev.type === "targetUp") out.targetId = ev.targetId;
  return out;
}
