// 무기 하나의 상태: 탄창, 연사 간격, 재장전, 퍼짐, 꺼내기, 조준경. 시간은 게임 시계의 틱으로만 잰다.
// 숫자는 무기 수치표(weapons.js)에서 상태의 id 로 찾아 읽는다. 상태에는 숫자를 베껴 두지 않는다.

import { DEFAULT_WEAPON, weaponDef } from "../weapons.js";

export function createWeapon(id = DEFAULT_WEAPON) {
  const def = weaponDef(id);
  return {
    id, // 무기 수치표의 무기 id
    ammo: def.magSize, // 근접 무기는 null
    nextFireTick: 0, // 이 틱부터 다음 발을 쏠 수 있다
    reloadEndTick: null, // 재장전 중이면 끝나는 틱
    reloadStartTick: null,
    drawStartTick: null, // 꺼내기 시작한 틱
    drawEndTick: 0, // 이 틱부터 쏠 수 있다 (꺼내는 중이 아니면 지난 틱)
    scoped: false, // 조준경으로 확대했는지 (zoom > 0)
    zoom: 0, // 확대 단계: 0 맨눈, 1, 2 (무기 수치표의 scope.levels)
    rezoom: 0, // 쏘느라 풀린 확대 단계. 다음 발 준비가 끝나면 이 단계로 다시 확대한다 (0 이면 없음)
    spread: def.spread.base, // 쏠수록 쌓인 퍼짐 (라디안)
    postureAdd: 0, // 자세 퍼짐 (라디안). 자세의 add 로 틱마다 다가간다 (settlePosture)
    triggerHeld: false, // 지난 틱에 방아쇠를 당기고 있었는지 (반자동은 새로 당겨야 쏜다)
    dryClicked: false, // 이번에 방아쇠를 당긴 동안 빈 탄창 소리를 냈는지 (한 번만 내려고)
  };
}

// 무기를 내려놓는다. 하던 재장전과 확대는 풀린다 (탄은 채워지지 않는다).
export function holsterWeapon(w) {
  w.reloadEndTick = null;
  w.reloadStartTick = null;
  setZoom(w, 0);
  w.rezoom = 0;
}

function setZoom(w, zoom) {
  w.zoom = zoom;
  w.scoped = zoom > 0;
}

// 무기를 꺼낸다. drawTicks 동안은 쏘지 못한다.
// 누르고 있던 방아쇠는 새로 당겨야 한다 (바꾸자마자 반자동이 저절로 쏘지 않게).
export function drawWeapon(w, tick) {
  w.drawStartTick = tick;
  w.drawEndTick = tick + weaponDef(w.id).drawTicks;
  w.triggerHeld = true;
}

// 쏠 때 퍼짐: 쏠수록 쌓인 퍼짐(w.spread)에 자세의 배율을 곱하고 자세 퍼짐(postureAdd)을 더한다. 조준경이 있는 총을
// 확대하지 않았으면 적어도 unscopedSpread 만큼 퍼진다. 화면의 조준선 틈도 이 함수로 그린다 (view/crosshair.js).
// postureAdd 를 주지 않으면 그 자세의 add 를 바로 쓴다 (자세가 오래 이어진 때).
export function shotSpread(def, spread, stance, scoped, postureAdd = def.spread.posture[stance].add) {
  const s = spread * def.spread.posture[stance].scale + postureAdd;
  return def.scope && !scoped ? Math.max(s, def.scope.unscopedSpread) : s;
}

// 다음 발의 퍼짐 (조준선이 보여 주는 값)
export function nextShotSpread(w, stance) {
  return shotSpread(weaponDef(w.id), w.spread, stance, w.scoped, w.postureAdd);
}

// 자세 퍼짐을 그 자세의 add 로 한 틱만큼 다가가게 한다 (커질 때 moveGrowPerTick, 작아질 때 moveRecoverPerTick).
// 틱 끝에 부르므로, 틱 사이에 그린 조준선과 다음 틱에 나가는 발이 같은 값을 쓴다.
export function settlePosture(w, stance) {
  const s = weaponDef(w.id).spread;
  const goal = s.posture[stance].add;
  w.postureAdd = w.postureAdd < goal ? Math.min(goal, w.postureAdd + s.moveGrowPerTick) : Math.max(goal, w.postureAdd - s.moveRecoverPerTick);
}

// 한 틱 진행. input: { fire, reload, aim }. aim 은 이번 틱에 오른쪽 버튼을 눌렀는지 (확대 켜고 끄기).
// stance 는 쏘는 사람의 자세 (sim/player.js 의 posture).
// 이번 틱에 일어난 일 목록을 돌려준다.
// 일: { type: "shot", spread } | { type: "swing" } | { type: "dry" } | { type: "reloadStart" } | { type: "reloadEnd" }
//     | { type: "scope", scoped, zoom, bolt?, back? } | { type: "throw" }
export function stepWeapon(w, input, tick, stance = "stand") {
  const def = weaponDef(w.id);
  const gun = def.kind === "gun";
  const grenade = def.kind === "grenade";
  const events = [];
  const drawing = tick < w.drawEndTick;

  if (w.reloadEndTick !== null && tick >= w.reloadEndTick) {
    w.ammo = def.magSize;
    w.reloadEndTick = null;
    w.reloadStartTick = null;
    events.push({ type: "reloadEnd" });
  }

  const reloading = w.reloadEndTick !== null;
  if (gun && input.reload && !reloading && !drawing && w.ammo < def.magSize) {
    w.reloadStartTick = tick;
    w.reloadEndTick = tick + def.reloadTicks;
    w.rezoom = 0;
    if (w.scoped) {
      setZoom(w, 0);
      events.push({ type: "scope", scoped: false, zoom: 0 });
    }
    events.push({ type: "reloadStart" });
  }

  // 오른쪽 버튼: 맨눈 → 1단계 → 2단계 → 맨눈. 쏘느라 풀려 있던 동안 누르면 다시 확대를 그만두고 맨눈에서 한 단계 올린다
  if (def.scope && input.aim && !drawing && w.reloadEndTick === null) {
    w.rezoom = 0;
    setZoom(w, (w.zoom + 1) % (def.scope.levels.length + 1));
    events.push({ type: "scope", scoped: w.scoped, zoom: w.zoom });
  }
  // 쏘느라 풀린 확대: 다음 발 준비가 끝나면 같은 단계로 (이 틱에 쏘는 발도 확대한 퍼짐을 쓰게 쏘기 전에)
  if (w.rezoom && tick >= w.nextFireTick && w.reloadEndTick === null && w.ammo > 0) {
    setZoom(w, w.rezoom);
    w.rezoom = 0;
    events.push({ type: "scope", scoped: true, zoom: w.zoom, back: true });
  }

  // 반자동은 방아쇠를 새로 당긴 틱에만 쏜다
  const pulled = input.fire && !(def.semiAuto && w.triggerHeld);
  let fired = false;
  if (pulled && !drawing && w.reloadEndTick === null && tick >= w.nextFireTick) {
    if (grenade) {
      events.push({ type: "throw" });
      w.nextFireTick = tick + def.fireIntervalTicks;
      fired = true;
    } else if (!gun) {
      events.push({ type: "swing" });
      w.nextFireTick = tick + def.fireIntervalTicks;
      fired = true;
    } else if (w.ammo > 0) {
      events.push({ type: "shot", spread: shotSpread(def, w.spread, stance, w.scoped, w.postureAdd) });
      // 확대한 채 쏘면 노리쇠를 당기는 동안 확대가 풀린다
      if (def.scope && w.zoom > 0) {
        w.rezoom = w.zoom;
        setZoom(w, 0);
        events.push({ type: "scope", scoped: false, zoom: 0, bolt: true });
      }
      w.ammo -= 1;
      w.nextFireTick = tick + def.fireIntervalTicks;
      w.spread = Math.min(def.spread.max, w.spread + def.spread.perShot);
      fired = true;
    } else if (!w.dryClicked) {
      events.push({ type: "dry" });
      w.dryClicked = true;
    }
  }
  // 연사 중(다음 발을 기다리는 동안)에는 줄지 않고, 쏠 수 있는데 쏘지 않은 틱마다 준다
  if (!fired && tick >= w.nextFireTick) {
    w.spread = Math.max(def.spread.base, w.spread - def.spread.recoverPerTick);
  }
  if (!input.fire) w.dryClicked = false;
  w.triggerHeld = !!input.fire;
  settlePosture(w, stance);
  return events;
}
