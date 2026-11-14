// 다른 사람 이어 그리기 (기획서 3-6): 서버가 두 틱마다 보내는 다른 사람의 자리(snap 의 others)를 받은 차례대로 모아 두고, 그리는 때마다
// '지금 서버의 방 시각 - 늦춤(INTERP_DELAY_TICKS)' 의 자리를 앞뒤 두 받은 것 사이에서 곧게 잇는다. 브라우저와 가짜 플레이어(harness/sync.mjs)가
// 함께 쓴다. 시각은 화면을 그리는 실제 시간이다 (규칙 시간이 아니다).
// 지금 서버의 방 시각: 받은 때(ms) - 방 시각 × 틱 길이 의 가장 작은 값(가장 빨리 닿은 것)을 기준으로 한다. 늦게 닿은 것은 늦춤이 덮는다.
// 늦춤을 다 써도 다음 것이 안 왔으면 마지막 자리에 세워 둔다 (앞으로 내다 그리지 않는다).

import { TICK_SECONDS } from "../config.js";
import { INTERP_DELAY_TICKS, decodeOther } from "./protocol.js";
import * as dm from "../sim/dmath.js";

const TICK_MS = TICK_SECONDS * 1000;
const KEEP_TICKS = 120; // 2초 치만 남긴다
const DRIFT_MS = 0.02; // 받을 때마다 기준을 이만큼 늦춰, 시계가 조금씩 어긋나도 따라간다

const lerp = (a, b, w) => a + (b - a) * w;
const lerpAngle = (a, b, w) => a + dm.atan2(dm.sin(b - a), dm.cos(b - a)) * w;

export function createInterp({ delayTicks = INTERP_DELAY_TICKS } = {}) {
  const buf = []; // { rt, others: Map }
  let base = null; // 받은 때 - 방 시각 × 틱 길이 (ms)

  return {
    // 받은 snap 하나 (now: 받은 때, ms)
    push(snap, now) {
      const est = now - snap.rt * TICK_MS;
      base = base === null ? est : Math.min(base + DRIFT_MS, est);
      const others = new Map();
      for (const raw of snap.others ?? []) {
        const o = decodeOther(raw);
        others.set(o.id, o);
      }
      if (buf.length && snap.rt <= buf.at(-1).rt) return;
      buf.push({ rt: snap.rt, others });
      while (buf.length > 2 && buf[0].rt < snap.rt - KEEP_TICKS) buf.shift();
    },
    // 지금(now, ms) 그릴 방 시각과 다른 사람들. 받은 것이 없으면 null.
    // at: 그린 자리가 실제로 어느 방 시각의 것인가 (늦춤을 다 써 마지막 snap 에 세워 두었으면 그 snap 의 방 시각). 렉 보정(기획서 5-6)에서
    // 화면이 서버에 '이 시각의 자리를 보고 쏘았다' 고 알리는 값(vt)이다. 서버는 같은 snap 들에 같은 함수(blendAt)로 그 자리를 다시 만든다
    sample(now) {
      if (!buf.length) return null;
      return blendAt(buf, (now - base) / TICK_MS - delayTicks);
    },
  };
}

// snap 들(방 시각 차례, [{ rt, others: Map(id → decodeOther 의 모양) }]) 에서 방 시각 rt 의 다른 사람들 (화면과 서버의 렉 보정이 함께 쓴다).
// 늦춤을 다 썼으면 마지막 것에, 처음 것보다 앞이면 처음 것에 세워 둔다 (held). at 은 그린 자리의 방 시각
export function blendAt(buf, rt) {
  if (!buf.length) return null;
  let i = buf.findIndex((s) => s.rt > rt);
  if (i === -1) return { rt, at: buf.at(-1).rt, others: buf.at(-1).others, held: true }; // 늦춤을 다 썼다: 마지막 자리
  if (i === 0) return { rt, at: buf[0].rt, others: buf[0].others, held: true };
  const a = buf[i - 1];
  const b = buf[i];
  return { rt, at: rt, others: blendOthers(a, b, (rt - a.rt) / (b.rt - a.rt)), held: false };
}

// 두 snap 의 다른 사람들을 w (0 ~ 1) 로 곧게 잇는다
export function blendOthers(a, b, w) {
  const others = new Map();
  for (const [id, ob] of b.others) {
    const oa = a.others.get(id);
    // 한쪽에만 있거나 그 사이에 다시 태어났으면 잇지 않는다 (다시 태어난 자리로 미끄러지지 않게)
    if (!oa || oa.life !== ob.life || oa.dead !== ob.dead) {
      others.set(id, w < 0.5 && oa ? oa : ob);
      continue;
    }
    others.set(id, { ...ob, x: lerp(oa.x, ob.x, w), y: lerp(oa.y, ob.y, w), z: lerp(oa.z, ob.z, w), yaw: lerpAngle(oa.yaw, ob.yaw, w), pitch: lerp(oa.pitch, ob.pitch, w), h: lerp(oa.h, ob.h, w) });
  }
  return others;
}
