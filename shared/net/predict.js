// 내 몸 먼저 움직이기와 서버 쪽으로 맞추기 (기획서 3-6). 브라우저와 가짜 플레이어(harness/sync.mjs)가 함께 쓴다.
// 내 입력은 서버의 답을 기다리지 않고 내 sim(predicted, 화면에 보이는 판)에 바로 넣는다. 서버는 두 틱마다 그 두 틱에 쓴 내 입력 번호
// (snap 의 applied, 늦어서 들고 간 틱은 null)와 상태 지문을 보낸다. 같은 shared/sim 이므로 그 차례대로 다시 돌리면 서버와 비트까지 같다
// (3-1 의 같은 입력 같은 상태): 그것이 '확인된 판'(confirmed)이다. 내가 먼저 돌린 판의 그 입력 뒤 지문이 확인된 판과 다르면(서버가
// 들고 간 틱이 끼었다) 확인된 판에 아직 확인되지 않은 입력을 다시 얹어 내 판을 바꾼다. 그때 내 몸이 1cm 넘게 옮겨지면 '맞춘 일' 로 센다.

import { blindByOther, createGame, hurtByOther, setRoundRules, stepGame } from "../sim/game.js";
import { tickDigest } from "../sim/digest.js";
import { foldDropped, heldInput, neutralInput, wireInput } from "./protocol.js";
import * as dm from "../sim/dmath.js";

const MOVED_M = 0.01;
// 맞춤을 몇 장에 나눠 보이기 (기획서 3-6 '시점 튐'): 맞춰 옮겨진 만큼을 '보이는 자리 덧값' 으로 거꾸로 더해 두고 틱마다 줄인다.
// 한 틱에 줄이는 양은 남은 것의 SMOOTH_RATE, 적어도 SMOOTH_MIN, 많아야 SMOOTH_MAX (한 틱에 0.05m 는 초속 3m, 금 0.1m 의 절반).
// 덧값이 SMOOTH_SNAP 을 넘으면(다시 태어나기 같은 큰 옮김) 나누지 않고 바로 옮긴다. 판정은 내 판(predicted) 그대로다 (보이기만)
const SMOOTH_RATE = 0.1;
const SMOOTH_MIN = 0.002;
const SMOOTH_MAX = 0.05;
const SMOOTH_SNAP = 2;

// 판 하나를 깊이 베낀다 (충돌 상자는 바뀌지 않으므로 나눠 쓴다. 든 무기는 inventory 안의 같은 것으로 남는다)
export function cloneGame(g) {
  const { boxes, ...rest } = g;
  const c = structuredClone(rest);
  c.boxes = boxes;
  return c;
}

// dst 를 src 의 상태로 (dst 의 player 와 targets 는 그 물체 그대로 두고 칸만 바꾼다. 화면이 그 물체를 들고 있다)
export function assignGame(dst, src) {
  for (const k of Object.keys(src)) {
    if (k === "player") Object.assign(dst.player, src.player);
    else if (k === "targets") src.targets.forEach((t, i) => Object.assign(dst.targets[i], t));
    else dst[k] = src[k];
  }
}

// game: 화면에 보이는 내 판 (welcome 의 시드, 시작 자리, 틱으로 이미 새로 시작한 것). 없으면 새로 만든다
// smooth: false 면 맞춤을 한 장에 다 옮긴다 (하네스의 일부러 틀린 판 sync.mjs --no-smooth)
export function createPredictor({ plan, welcome, game = null, smooth = true }) {
  const confirmed = createGame(plan, welcome.seed, welcome.spawn, game?.boxes);
  confirmed.tick = welcome.tick ?? 0;
  setRoundRules(confirmed, welcome); // 폭탄전의 준비 멈춤, 부활 없음, 구경 (기획서 4-4)
  const predicted = game ?? cloneGame(confirmed);
  let last = neutralInput(confirmed.player.yaw);
  const offset = [0, 0, 0]; // 보이는 자리 덧값 (화면의 내 몸 = 내 판의 몸 + 이것)
  const pending = []; // 보냈지만 아직 확인되지 않은 입력 { seq, input, wire, digest, bodies (그 틱에 내 판을 막은 다른 사람의 몸) }
  // corrections: 내 몸을 옮긴 일. 그 가운데 heldFixes 는 서버가 들고 간 틱이 낀 snap 의 것.
  // simDiverged: 서버가 실제로 받은 입력으로만 돈 snap 인데 내 판의 지문과 다른 일 (sim 어긋남, 옮긴 거리와 상관없이 센다)
  // contactFixes: 몸이 닿아(내 판이나 서버가 다른 사람의 몸에 막힌 틱이 낀) 어긋난 snap 의 맞춤 (기획서 3-7)
  // digestChecked: 서버의 상태 지문과 확인된 판을 견준 snap 수 (serverMismatch 는 그 가운데 다른 것. JS 엔진마다 다른 수학 함수를 sim 이
  // 쓰면 여기서 드러난다, 기획서 3-11)
  const stats = { corrections: 0, heldFixes: 0, contactFixes: 0, simDiverged: 0, rebuilds: 0, serverMismatch: 0, digestChecked: 0 };

  // 다시 세우고 내 몸이 옮겨진 양 [x, y, z] 를 돌려준다
  function rebuild() {
    const p = predicted.player;
    const before = [p.x, p.y, p.z];
    const c = cloneGame(confirmed);
    for (const q of pending) {
      c.bodies = q.bodies;
      q.digest = tickDigest(c, stepGame(c, q.input));
    }
    assignGame(predicted, c);
    stats.rebuilds += 1;
    return [p.x - before[0], p.y - before[1], p.z - before[2]];
  }

  return {
    game: predicted,
    confirmed,
    stats,
    // 보이는 자리 덧값 [x, y, z] (화면은 내 몸 자리에 이것을 더해 그린다)
    viewOffset: () => offset,
    // 이번 틱의 내 입력 (클라이언트 모양). 내 판에 바로 넣고 그 틱의 일을 돌려준다.
    // bodies: 내 몸을 막을 다른 사람의 몸 (versus.js 의 nearBodies, 그 입력의 vt 로 이어 그린 자리. 서버도 같은 자리로 막는다, 기획서 5-9)
    local(seq, input, bodies = []) {
      predicted.bodies = bodies;
      const events = stepGame(predicted, input);
      const len = dm.hypot(...offset);
      if (len > 0) {
        const k = (len - Math.min(len, Math.max(len * SMOOTH_RATE, SMOOTH_MIN), SMOOTH_MAX)) / len;
        for (let i = 0; i < 3; i++) offset[i] *= k;
      }
      pending.push({ seq, input, wire: wireInput(input), digest: tickDigest(predicted, events), bodies });
      return events;
    },
    // 서버의 snap: 확인된 판을 그 차례대로 돌리고, 어긋났으면 내 판을 다시 세운다.
    // 돌려주는 것: corrected (내 몸이 1cm 넘게 옮겨졌다), cause ('held' 들고 간 틱이 낀 snap, 'hurt' 다른 사람에게 맞은 snap,
    // 'contact' 몸이 닿은 틱이 낀 snap, 'sim' 받은 입력으로만 돌았는데 어긋남, 아니면 null), external (맞아서 일어난 일),
    // delta (옮겨진 양 [x, y, z]), truth (방 시각마다 서버가 가진 내 자리, [방 시각, { x, y, z, dead }])
    onSnap(snap) {
      const applied = snap.applied ?? [];
      const n = applied.length;
      const truth = [];
      let dirty = false;
      let held = false;
      let hurt = false;
      let contact = false;
      const near = new Map((snap.near ?? []).map(([at, list]) => [at, list]));
      const external = []; // 다른 사람에게 맞아 확인된 판에서 일어난 일 (playerHit, playerDown). 화면이 소리로 낸다
      const attacks = []; // 확인된 판(서버와 같은 차례)이 낸 공격 [입력 번호(들고 간 틱은 null), 일] (서버의 judged 와 같은 번호, 하네스가 판정을 견준다)
      let d = null;
      // 쉰 틱 (rest: 서버가 그 틱에 내 판을 돌리지 않았다) 과 두 번 쓴 틱 (extra: [그 틱, 둘째 입력 번호]), 기획서 5-9 (나) 둘째 판
      const rest = new Set(snap.rest ?? []);
      const extra = new Map(snap.extra ?? []);
      let stepped = false;
      // 입력 번호 하나를 확인된 판에 돌린다 (seq 가 null 이면 서버가 들고 간 틱)
      const stepOne = (seq) => {
        let input;
        let pend = null;
        if (seq == null) {
          input = heldInput(last);
          last = input;
          dirty = held = true;
        } else {
          const i = pending.findIndex((q) => q.seq === seq);
          if (i < 0) {
            input = heldInput(last); // 없는 번호 (생기지 않아야 한다)
            dirty = true;
          } else {
            pend = pending[i];
            if (pend.bodies.length) contact = true;
            // 앞의 번호를 건너뛰었다: 서버가 들고 간 틱 뒤 뒤늦게 닿은 입력을 버리고 그 누름을 이 입력에 접었다 (서버와 같은 셈)
            const skipped = pending.slice(0, i);
            pending.splice(0, i + 1);
            if (skipped.length) {
              input = skipped.reduceRight((acc, q) => foldDropped(q.wire, acc), pend.wire); // 서버처럼 새것이 먼저
              last = input;
              dirty = held = true;
            } else {
              input = pend.input;
              last = pend.wire;
            }
          }
        }
        const evs = stepGame(confirmed, input);
        for (const ev of evs) if (ev.type === "shot" || ev.type === "swing" || ev.type === "stab") attacks.push([seq ?? null, ev]);
        d = tickDigest(confirmed, evs);
        stepped = true;
        if (pend && pend.digest !== d) dirty = true;
      };
      applied.forEach((seq, k) => {
        if (!rest.has(k)) {
          // 서버가 이 틱에 내 몸을 막는 데 쓴 다른 사람의 몸 (없으면 빈 것. 두 번 쓴 틱은 둘 다 이 몸)
          confirmed.bodies = near.get(k) ?? [];
          if (confirmed.bodies.length) contact = true;
          stepOne(seq);
          if (extra.has(k)) stepOne(extra.get(k));
        }
        // 이 틱을 돈 뒤 다른 사람에게 맞은 것 (서버의 방과 같은 자리, 기획서 3-7). 내 판은 그것을 몰랐으니 다시 세운다
        // 다른 사람의 섬광에 눈이 먼 것 (기획서 4-3, hurts 와 같은 길)
        for (const [at, strength] of snap.blinds ?? []) {
          if (at !== k) continue;
          blindByOther(confirmed, strength);
          dirty = hurt = true; // 남이 준 것이라 '맞음' 으로 센다 (sim 어긋남이 아니다)
        }
        for (const [at, part, raw, pen, fx, fy, fz] of snap.hurts ?? []) {
          if (at !== k) continue;
          external.push(...hurtByOther(confirmed, part, raw, pen, [fx, fy, fz]));
          dirty = hurt = true;
        }
        const p = confirmed.player;
        truth.push([snap.rt - (n - 1 - k), { x: p.x, y: p.y, z: p.z, dead: confirmed.health.dead }]);
      });
      if (n && stepped && snap.digest) {
        stats.digestChecked += 1;
        if (d !== snap.digest) stats.serverMismatch += 1;
      }
      const cause = dirty ? (held ? "held" : hurt ? "hurt" : contact ? "contact" : "sim") : null;
      if (cause === "sim") stats.simDiverged += 1;
      const delta = dirty ? rebuild() : [0, 0, 0];
      for (let i = 0; i < 3; i++) offset[i] -= delta[i];
      if (!smooth || predicted.health.dead || dm.hypot(...offset) > SMOOTH_SNAP) offset.fill(0);
      const corrected = dm.hypot(...delta) > MOVED_M;
      if (corrected) (stats.corrections += 1), held && (stats.heldFixes += 1), cause === "contact" && (stats.contactFixes += 1);
      return { corrected, cause, delta, truth, external, attacks };
    },
  };
}
