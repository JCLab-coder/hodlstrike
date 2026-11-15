// 군인 과녁이 지금 어떤 동작을 몇 초째로 얼마나 섞어 그릴지 정한다. three.js 없이 계산만 한다 (그리기는 view/targets.js).
// 모든 시간은 게임 시계(틱, 소수점은 두 틱 사이를 이어 그릴 때)로 잰다. 동작의 '몇 초째' 는 틱을 초로 바꾼 값이다.
//
// 동작 (군인 파일 안의 이름, blender/soldier_v1.py):
//   idle     팀 소총을 두 손으로 몸 앞에 낮춰 든 채 숨 쉬듯 조금 움직인다 (되풀이). 과녁마다 시작을 어긋나게 해 함께 숨 쉬지 않는다
//   aim      소총을 어깨에 대고 겨눈 채 숨 쉰다 (되쏘는 군인, 되풀이)
//   shoot    쏜다 (되쏘는 군인이 쏜 틱부터 한 번, 소총이 뒤로 튄다)
//   hit_head 머리를 맞아 고개가 젖혀진다, hit_chest 몸통이나 팔을 맞아 움찔한다. 겨눈 군인은 hit_head_aim, hit_chest_aim
//            (겨눈 채로 움찔해 두 손이 소총에 남는다)
//   death    뒤로 쓰러진다. 맞은 쪽 반대로 눕도록 몸 전체를 돌리고(turn), 일어날 때는 이것을 거꾸로 튼다
// 다리를 맞으면 동작 대신 휘청인다 (stagger: 0~1 세기와 맞은 다리 쪽).

import { SOLDIER, TARGET, TICK_SECONDS } from "../config.js";

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => x * x * (3 - 2 * x);

// 과녁마다 숨 쉬는 시작을 어긋나게 할 틱 (id 로 정해 늘 같다)
export function idlePhase(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 600;
}

// 각도를 -π ~ π 로
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// 쓰러질 때 몸을 돌릴 각도: 쓰러지는 동작이 머리를 눕히는 쪽(fall, 군인 기준 [x 오른쪽, y 앞])이 탄이 날아간 쪽과 같아지게.
// yaw 는 과녁이 보는 쪽(평면도, 0 이 북쪽, 왼쪽으로 돌면 +). 방향을 모르면 0 (돌리지 않고 뒤로 눕는다)
export function fallTurn(yaw, fall, dir) {
  if (!dir || Math.hypot(dir[0], dir[1]) < 1e-6) return 0;
  // 군인 기준 벡터 (x, y) 를 평면도로: 앞(0, 1) 이 (-sin yaw, cos yaw) 가 되는 회전 = 각도에 yaw 를 더한다
  const fallAngle = Math.atan2(fall[1], fall[0]) + yaw;
  return wrap(Math.atan2(dir[1], dir[0]) - fallAngle);
}

// 맞은 다리 쪽: 맞은 자리가 과녁 기준 오른쪽(+x)이면 "r"
export function hitSide(t, point) {
  if (!point) return "r";
  const c = Math.cos(t.yaw), s = Math.sin(t.yaw);
  return c * (point[0] - t.x) + s * (point[1] - t.y) >= 0 ? "r" : "l";
}

// t: 과녁 (sim/targets.js), tick: 게임 시계, len: { 동작 이름: 길이(초) }, fall: 쓰러지는 쪽 [x, y] (군인 파일의 death_fall)
// 돌려주는 것: { layers: [{ clip, time(초), weight }], stagger: { amount, side } | null, turn: 라디안, flash: 총구 불꽃이 보이는지 }
// layers 의 무게는 더해 1 이다.
export function soldierPose(t, tick, len, fall = [0, -1]) {
  const sec = (k) => k * TICK_SECONDS;
  const base = t.shoots ? "aim" : "idle";
  const baseTime = (sec(tick + idlePhase(t.id)) % len[base] + len[base]) % len[base];
  const out = { layers: [], stagger: null, turn: 0, flash: false };
  const turnTo = t.lastHit ? fallTurn(t.yaw, fall, t.lastHit.dir) : 0;
  const deathLen = len.death;
  const riseStart = TARGET.respawnTicks - SOLDIER.riseTicks;

  // 쓰러져 있다: 쓰러지고, 누워 있다가, 다시 서는 틱에 맞춰 거꾸로 일어난다.
  // stayDown (다른 사람의 군인, view/peers.js): 언제 다시 서는지는 서버가 정하므로 누운 채로 있는다. 다시 태어나면 up 이 된다.
  // (2026-11-15 5-7 둘째 지시: 과녁의 '3초에 다시 선다' 가 다른 사람에게도 따라와 폭탄전에서 쓰러진 몸이 2.3초 뒤 일어섰다)
  if (!t.up && t.downTick !== null) {
    const d = tick - t.downTick;
    let time, turn;
    if (d < riseStart || t.stayDown) {
      time = Math.min(deathLen, sec(d) * SOLDIER.deathSpeed);
      turn = turnTo * smooth(clamp01(d / SOLDIER.turnTicks));
    } else {
      const r = clamp01((d - riseStart) / SOLDIER.riseTicks);
      time = deathLen * (1 - smooth(r));
      turn = turnTo * (1 - smooth(r));
    }
    const w = clamp01(d / SOLDIER.fadeTicks);
    out.layers.push({ clip: "death", time: Math.max(0, time), weight: w });
    if (w < 1) out.layers.push({ clip: base, time: baseTime, weight: 1 - w });
    out.turn = turn;
    return out;
  }

  // 막 일어났다: 쓰러지는 동작의 첫 장(서 있는 자세)에서 늘 하던 동작으로 섞어 넘어간다
  if (t.upTick > 0 && tick - t.upTick < SOLDIER.fadeTicks && tick >= t.upTick) {
    const w = clamp01((tick - t.upTick) / SOLDIER.fadeTicks);
    out.layers.push({ clip: base, time: baseTime, weight: w }, { clip: "death", time: 0, weight: 1 - w });
    return out;
  }

  // 덧그릴 동작 하나: 맞은 동작이 쏘는 동작보다 먼저
  let over = null;
  if (t.lastHit && tick >= t.lastHit.tick) {
    const d = tick - t.lastHit.tick;
    let kind = SOLDIER.flinch[t.lastHit.part] ?? "hit_chest";
    const aimed = kind !== "stagger" && t.shoots && len[`${kind}_aim`] !== undefined; // 겨눈 군인은 겨눈 채로 움찔 (두 손이 소총에)
    if (kind === "stagger") {
      if (d < SOLDIER.stagger.ticks) {
        const u = d / SOLDIER.stagger.ticks;
        // 빠르게 꺾이고(앞 20%) 천천히 돌아온다
        out.stagger = { amount: u < 0.2 ? smooth(u / 0.2) : smooth(1 - (u - 0.2) / 0.8), side: hitSide(t, t.lastHit.point) };
      }
    } else if (sec(d) < len[kind]) {
      const w = SOLDIER.flinchWeight[kind] ?? 1;
      if (aimed) kind = `${kind}_aim`;
      over = { clip: kind, d, length: len[kind], fadeIn: SOLDIER.hitFadeInTicks, weight: w };
    }
  }
  if (!over && t.shoots && t.lastShotTick !== null && tick >= t.lastShotTick && sec(tick - t.lastShotTick) < len.shoot) {
    over = { clip: "shoot", d: tick - t.lastShotTick, length: len.shoot, fadeIn: 0, weight: 1 };
  }
  if (t.shoots && t.lastShotTick !== null && tick >= t.lastShotTick && tick - t.lastShotTick < SOLDIER.flashTicks) out.flash = true;

  if (over) {
    const endTicks = over.length / TICK_SECONDS;
    const fadeOut = SOLDIER.fadeTicks;
    const w = over.weight * Math.min(over.fadeIn > 0 ? clamp01(over.d / over.fadeIn) : 1, clamp01((endTicks - over.d) / fadeOut));
    out.layers.push({ clip: over.clip, time: sec(over.d), weight: w });
    if (w < 1) out.layers.push({ clip: base, time: baseTime, weight: 1 - w });
    return out;
  }
  out.layers.push({ clip: base, time: baseTime, weight: 1 });
  return out;
}
