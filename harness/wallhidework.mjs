// 벽 너머 정보 막기 워커 (기획서 5-8, docs/하네스.md 56장): 서버의 봇 자리(server/src/bots.js 의 addBot) 열로 폭탄전 방 하나를 가상 시계로
// rounds 라운드까지 돌린다. 방에 sightAll 을 켜 봇 자리의 snap 도 사람처럼 거르게 하고, 자리마다 받은 소식을 읽는다 (하네스는 봇을 움직이지
// 않는다). snap 마다:
//  - 보낸 상대 자리를 그 틱 서버 판의 자리로 넓힌 눈(wallhidelib.mjs, 기획서 5-8 의 정의)에서 충돌 모듈로 다시 잰다 (sent_hidden)
//  - 받은 소식 칸을 방이 그 snap 을 만들 때 쥔 거르기 전 소식과 견준다 (news_diff), 막힌 상대의 20m 안 발소리 (step_same)
//  - 구경하는 자리(쓰러진 봇)가 받은 상대와 그 구경 대상이 받은 상대 (spec_diff)
// 틱마다 화면과 같은 셈으로 설치 해체 소리의 자리를 찾는다 (bomb_sound). 앞 bytesRounds 라운드는 자리마다 받은 양을 1초 창으로.
// perfOnly: 기록 없이 그 틱 수만큼 돌리며 서버가 적는 막기 셈 시간(room.sightTimes)만 (혼자 깨끗한 힙에서).

import { parentPort, workerData } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { loadSrc } from "./botsenselib.mjs";
import { bodyPoints, rayBlockedOf, seenFrom, wideEyes, windowOf } from "./wallhidelib.mjs";

const { root, rounds = 0, seed, P, bytesRounds = 10, perfOnly = 0, capHidden = 1000 } = workerData;
const mods = await loadSrc(root);
const at = (p) => pathToFileURL(join(root, p)).href;
const BOTS = await import(at("server/src/bots.js"));
const RULES = await import(at("shared/rules.js"));
// 내려다보는 눈은 하네스(이 작업 폴더)의 정의 (막기 코드가 아니라 4-5 의 화면 셈)
const OV = await import(new URL("../shared/net/overhead.js", import.meta.url).href);
const { plan, R, ROOM, COL, RAY, G, PL, HEAR } = mods;
const PROTO = mods.P;

const lobby = R.createLobby({ plan, map: "byeotgol", seed });
const room = ROOM.createRoom({ name: `w${seed}`, plan, map: "byeotgol", seed, boxes: lobby.boxes, mode: "bomb" });
lobby.rooms.set(room.name, room);
for (let k = 0; k < 10; k++) BOTS.addBot(room, { id: lobby.nextId++, team: k % 2 ? "tiger" : "wolf", level: "normal" });
room.sightAll = true; // 봇 자리의 snap 도 사람처럼 거른다 (서버가 이 칸을 모르면 거르지 않는다: 고치기 전 판)
const botMap = BOTS.botMapOf(plan);
const walk = (a, b) => mods.MAP.walkable(botMap, a, b);
const blocked = rayBlockedOf(COL, RAY, room.boxes);
const seats = () => [...room.seats.values()];
const q = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : null);

if (perfOnly) {
  const times = [];
  room.sightTimes = times;
  const tick = [];
  for (let t = 0; t < perfOnly; t++) {
    const t0 = performance.now();
    R.stepLobby(lobby);
    tick.push(performance.now() - t0);
  }
  parentPort.postMessage({ perf: { ticks: perfOnly, measured: times.length, p99: q(times, 0.99), p50: q(times, 0.5), max: times.reduce((a, v) => (v > a ? v : a), 0), tickP99: q(tick, 0.99), tickP50: q(tick, 0.5) } });
} else {
  const { R: RAD } = windowOf(P, null); // 가상 시계에는 ping 이 없다: 아래 끝 (봇 자리도 ping 이 없다)
  const latest = new Map(); // 받는 자리 → Map(id → 받은 가장 새 자리)
  const lastRound = new Map(); // 받는 자리 → 받은 가장 새 round 소식
  const oppNow = new Map(); // 이 틱 snap 의 받는 자리 → 받은 상대 id 집합
  const C = { capped: 0, snaps: 0, sent: 0, hiddenAny: 0, sentHidden: 0, newsDiff: 0, newsDiffKinds: {}, stepTotal: 0, stepSame: 0, bombTotal: 0, bombMiss: 0, specChecks: 0, specDiff: 0, culled: 0, opp: 0 };
  const bad = { sentHidden: [], news: [], bomb: [], spec: [] };
  const bytes = new Map(); // `${자리}:${초}` → 바이트
  let rtNow = 0;
  let roundsDone = 0;
  const cm = (v) => Math.round(v * 100) / 100;

  // 받는 자리의 눈 (기획서 5-8): 폭탄전에서 쓰러졌으면 구경 대상(같은 팀 쓰러지지 않은 가장 작은 번호, 봇은 watch 를 보내지 않는다),
  // 아무도 없으면 내려다보는 눈 하나. 그 밖은 제 눈
  const viewerOf = (seat) => {
    const g = seat.game;
    if (room.match && g.health.dead) {
      const pool = seats().filter((s) => s !== seat && s.team === seat.team && !s.game.health.dead).sort((a, b) => a.id - b.id);
      const t = pool[0];
      if (t) return { kind: t.id, eye: G.eyePosition(t.game.player), eyes: wideEyes(P, t.game.player, G.eyePosition(t.game.player), RAD, walk) };
      const o = OV.overheadPose(g.player, room.boxes);
      return { kind: "overhead", eye: [o.x, o.y, o.z], eyes: [[o.x, o.y, o.z]] };
    }
    const eye = G.eyePosition(g.player);
    return { kind: "self", eye, eyes: wideEyes(P, g.player, eye, RAD, walk) };
  };
  const loudOf = (m, id, eye) => {
    let best = 0;
    const d = (s) => Math.hypot(s[2] - eye[0], s[3] - eye[1], s[4] - eye[2]);
    for (const s of m.steps ?? []) if (s[0] === id) best = Math.max(best, HEAR.loudness("step", d(s), { material: s[1] }));
    for (const s of m.shots ?? []) if (s[0] === id) best = Math.max(best, HEAR.loudness("shot", d(s), { weapon: s[1] }));
    for (const s of m.bursts ?? []) if (s[0] === id) best = Math.max(best, HEAR.loudness("burst", d(s), { weapon: s[1] }));
    return best;
  };
  const same = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

  function onSnap(seat, m) {
    C.snaps++;
    const map = new Map();
    const opp = new Set();
    for (const raw of m.others ?? []) {
      const o = PROTO.decodeOther(raw);
      map.set(o.id, o);
      if (o.team !== seat.team) opp.add(o.id);
    }
    latest.set(seat.id, map);
    oppNow.set(seat.id, opp);
    const v = viewerOf(seat);
    // 보낸 상대 자리 (sent_hidden). 막힌 채 보낸 것이 capHidden 을 넘으면 이 워커는 더 재지 않는다 (금을 이미 넘었다. 고치기 전 판은
    // 모든 상대를 보내 막힌 자리마다 정답 셈을 다 해야 해 1,000라운드가 몇 시간 걸린다)
    if (C.sentHidden < capHidden) for (const id of opp) {
      const tgt = room.seats.get(id);
      if (!tgt) continue;
      C.sent++;
      const tp = tgt.game.player;
      if (seenFrom(v.eyes, bodyPoints(P, tp, PL.bodyHeight(tp)), blocked)) continue;
      C.hiddenAny++;
      if (loudOf(m, id, v.eye) > 0) continue;
      C.sentHidden++;
      if (bad.sentHidden.length < 30) bad.sentHidden.push({ rt: m.rt, to: seat.id, view: v.kind, opp: id, eye: v.eye.map(cm), at: [cm(tp.x), cm(tp.y), cm(tp.z)] });
    }
    for (const s of seats()) if (s.team !== seat.team && s !== seat) (C.opp++, opp.has(s.id) || C.culled++);
    // 소식 그대로 (news_diff): 방이 이 snap 을 만들 때 쥔 거르기 전 소식
    const nades = [];
    for (const s of seats()) for (const gr of s.game.grenades) nades.push([s.id, gr.id, gr.type, cm(gr.x), cm(gr.y), cm(gr.z), gr.resting ? 1 : 0]);
    const ref = {
      steps: room.steps.filter((s) => s[0] !== seat.id),
      shots: room.shots.filter((s) => s[0] !== seat.id),
      bursts: room.bursts.filter((s) => s[0] !== seat.id),
      nades: nades.filter((n) => n[0] !== seat.id),
      hits: room.hits,
      spawns: room.spawns,
    };
    const kinds = Object.keys(ref).filter((k) => !same(m[k], ref[k]));
    if (kinds.length) {
      C.newsDiff++;
      for (const k of kinds) C.newsDiffKinds[k] = (C.newsDiffKinds[k] ?? 0) + 1;
      if (bad.news.length < 20) bad.news.push({ rt: m.rt, to: seat.id, kinds });
    }
    // 막힌 상대가 20m 안에서 낸 발소리 (step_same)
    for (const s of ref.steps) {
      const by = room.seats.get(s[0]);
      if (!by || by.team === seat.team || opp.has(s[0])) continue;
      if (Math.hypot(s[2] - v.eye[0], s[3] - v.eye[1], s[4] - v.eye[2]) > 20) continue;
      C.stepTotal++;
      if ((m.steps ?? []).some((x) => same(x, s))) C.stepSame++;
    }
  }

  for (const s of seats())
    s.conn.send = (m) => {
      if (roundsDone < bytesRounds) {
        const k = `${s.id}:${Math.floor(rtNow / 60)}`;
        bytes.set(k, (bytes.get(k) ?? 0) + JSON.stringify(m).length);
      }
      if (m.t === "round") lastRound.set(s.id, m);
      else if (m.t === "snap") onSnap(s, m);
    };

  const records = [];
  let doneKey = null;
  let lastRoundNo = 0;
  let matchNo = 0;
  let ticks = 0;
  const explodeTicks = RULES.ruleTicks("bombSeconds");
  while (roundsDone < rounds) {
    rtNow = room.tick + 1;
    oppNow.clear();
    R.stepLobby(lobby);
    ticks++;
    const m = room.match;
    const rt = room.tick;
    // 구경 (spec_diff): 이 틱 snap 에서 쓰러진 자리가 받은 상대 = 그 구경 대상이 받은 상대
    if (oppNow.size && m)
      for (const s of seats()) {
        if (!s.game.health.dead || !oppNow.has(s.id)) continue;
        const pool = seats().filter((x) => x !== s && x.team === s.team && !x.game.health.dead).sort((a, b) => a.id - b.id);
        if (!pool.length || !oppNow.has(pool[0].id)) continue;
        C.specChecks++;
        const a = [...oppNow.get(s.id)].sort().join(",");
        const b = [...oppNow.get(pool[0].id)].sort().join(",");
        if (a !== b) {
          C.specDiff++;
          if (bad.spec.length < 20) bad.spec.push({ rt, spectator: s.id, target: pool[0].id, got: a, target_got: b });
        }
      }
    // 설치 해체 소리 (bomb_sound): 화면과 같은 셈 (받은 가장 새 자리, 없으면 round 의 at)
    if (m && (m.bomb.planting || m.bomb.defusing)) {
      const pos = (id) => {
        const p = room.seats.get(id)?.game.player;
        return p ? [p.x, p.y, p.z] : null;
      };
      for (const n of HEAR.bombNoises(m, rt, pos, explodeTicks)) {
        if ((n.kind !== "bombKey" && n.kind !== "bombDefuse") || n.by == null) continue;
        const field = n.kind === "bombKey" ? "planting" : "defusing";
        for (const s of seats()) {
          if (s.id === n.by) continue;
          C.bombTotal++;
          const o = latest.get(s.id)?.get(n.by);
          const w = lastRound.get(s.id)?.bomb?.[field];
          const got = o ? [o.x, o.y, o.z] : w && w.id === n.by && Array.isArray(w.at) ? w.at : null;
          if (!got || Math.hypot(got[0] - n.at[0], got[1] - n.at[1], got[2] - n.at[2]) > 0.15) {
            C.bombMiss++;
            if (bad.bomb.length < 20) bad.bomb.push({ rt, kind: n.kind, by: n.by, to: s.id, got, truth: n.at.map(cm) });
          }
        }
      }
    }
    if (m.round < lastRoundNo) matchNo++;
    lastRoundNo = m.round;
    const key = `${matchNo}:${m.round}`;
    if (m.result && doneKey !== key) {
      doneKey = key;
      roundsDone++;
      records.push([m.round, m.result.reason, m.result.winner]);
    }
  }
  // 받는 양: 자리마다 1초 창의 가장 많은 것
  if (C.sentHidden >= capHidden) C.capped = 1;
  let maxBytes = 0;
  let maxAt = null;
  for (const [k, v] of bytes) if (v > maxBytes) (maxBytes = v), (maxAt = k);
  parentPort.postMessage({ seed, ticks, rounds: roundsDone, C, bad, maxBytes, maxAt, records });
}
