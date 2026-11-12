// 걷는 봇 (기획서 5-2 의 재는 봇, docs/봇.md 2-2). 싸우지 않는다: 지도에서 씨앗으로 고른 자리로 뛰어다니며 (발소리를 낸다)
// 길 쪽을 보고 좌우로 훑는다. 상대를 보면 그쪽을, 발소리를 들으면 들은 방향을 본다 (한 틱에 turnDeg 까지).
// 받는 것은 감각이 건넨 알아챈 것(percept)과 지도뿐이다. 방, 로비, 세상(senseWorld)을 부르지 않는다 (client/test/bot_senses.test.js).
// 돌려주는 것은 사람의 input 과 같은 칸 (키를 누르고 있나, 시선). 5-3 에서 판단과 몸으로 바뀐다.

import { findRoute, randomSpot } from "./map.js";
import * as dm from "../sim/dmath.js";

export const WALK = {
  turnDeg: 8, // 한 틱에 돌리는 시선 (도)
  scanDeg: 30, // 길을 가며 좌우로 훑는 너비
  scanTicks: 180, // 한 번 훑는 데 걸리는 틱
  arrive: 0.5, // 길의 점에 이만큼 다가가면 다음 점 (m)
  stuckTicks: 180, // 이 동안 다음 점까지 0.25m 넘게 줄지 않으면 다른 자리로
  heardTicks: 90, // 들은 발소리 쪽을 이 틱 동안 본다
};

const DEG = Math.PI / 180;
const wrap = (a) => dm.atan2(dm.sin(a), dm.cos(a));
const bearing = (a, b) => dm.atan2(-(b[0] - a[0]), b[1] - a[1]);

function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createWalker({ map, seed = 1, move = true }) {
  return { map, rng: mulberry32(seed), move, route: null, ri: 0, anchor: null, heard: null };
}

const NONE = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false };

// 한 틱: 알아챈 것 → 입력 { forward, back, left, right, walk, jump, crouch, yaw, pitch }
export function think(w, pc) {
  if (!pc?.me || pc.me.dead) return { ...NONE, yaw: pc?.me?.yaw ?? 0, pitch: 0 };
  const me = pc.me;
  const here = [me.x, me.y];
  const t = pc.tick;
  // 어디를 볼까: 본 상대 > 들은 발소리 > 길
  let want = null;
  const enemies = pc.seen.filter((x) => x.team !== me.team);
  if (enemies.length) {
    const e = enemies.reduce((a, b) => (b.dist < a.dist ? b : a));
    want = bearing(here, e.at);
  } else {
    const step = pc.heard.filter((h) => h.kind === "step").at(-1);
    if (step) w.heard = { dir: step.dir, tick: t };
    if (w.heard && t - w.heard.tick <= WALK.heardTicks) want = w.heard.dir;
  }
  const keys = { ...NONE };
  let moveYaw = null;
  if (w.move) {
    if (!w.route) {
      const to = randomSpot(w.map, w.rng);
      w.route = to ? findRoute(w.map, here, to) : null;
      w.ri = 1;
      w.anchor = null;
    }
    if (w.route) {
      while (w.ri < w.route.length && dm.hypot(w.route[w.ri][0] - here[0], w.route[w.ri][1] - here[1]) < WALK.arrive) w.ri++;
      if (w.ri >= w.route.length) w.route = null;
      else {
        const next = w.route[w.ri];
        const toNext = dm.hypot(next[0] - here[0], next[1] - here[1]);
        if (!w.anchor || w.anchor.ri !== w.ri || toNext < w.anchor.d - 0.25) w.anchor = { ri: w.ri, d: toNext, tick: t };
        else if (t - w.anchor.tick > WALK.stuckTicks) w.route = null;
        moveYaw = bearing(here, next);
      }
    }
    if (want === null && moveYaw !== null) want = moveYaw + WALK.scanDeg * DEG * dm.sin((t * 2 * Math.PI) / WALK.scanTicks);
  }
  if (want === null) want = me.yaw;
  const turn = Math.max(-WALK.turnDeg * DEG, Math.min(WALK.turnDeg * DEG, wrap(want - me.yaw)));
  const yaw = wrap(me.yaw + turn);
  if (moveYaw !== null) {
    const rel = wrap(moveYaw - yaw); // + 는 왼쪽
    const a = Math.abs(rel);
    keys.forward = a < 67.5 * DEG;
    keys.back = a > 112.5 * DEG;
    keys.left = rel > 22.5 * DEG && rel < 157.5 * DEG;
    keys.right = rel < -22.5 * DEG && rel > -157.5 * DEG;
  }
  return { ...keys, yaw, pitch: 0 };
}
