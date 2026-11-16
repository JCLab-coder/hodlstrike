// 봇 감각 검사가 함께 쓰는 것 (기획서 5-2, docs/하네스.md 52.2). 장면 판(botsense.mjs)과 봇 대 봇 워커(botsensework.mjs)가 부른다.
// 워커가 부르므로 lib.mjs 를 부르지 않는다 (4-9: 워커가 lib.mjs 의 뒷정리로 크롬을 껐다).
//  - loadSrc: 잴 작업 사본의 모듈 (없는 것은 null)
//  - readTables: docs/봇.md 의 감각 목표 표와 감각 수치 표
//  - createJudge: 감각과 따로, 서버 판을 직접 읽어 정답을 셈하고 알아챈 것과 견준다
//  - attachBot, botsTick: 봇 자리마다 세상 → 감각 → 알아챈 것 → 걷는 봇 → 다음 틱의 input

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { NEUTRAL } from "./bomblib.mjs";

export async function loadSrc(root) {
  const at = (p) => pathToFileURL(join(root, p)).href;
  const opt = async (p) => (existsSync(join(root, p)) ? import(at(p)) : null);
  const m = {
    plan: JSON.parse(readFileSync(join(root, "maps", "byeotgol.json"), "utf8")),
    R: await import(at("server/src/lobby.js")),
    P: await import(at("shared/net/protocol.js")),
    ROOM: await import(at("server/src/room.js")),
    G: await import(at("shared/sim/game.js")),
    COL: await import(at("shared/sim/collision.js")),
    RAY: await import(at("shared/sim/raycast.js")),
    GR: await import(at("shared/sim/grenade.js")),
    PL: await import(at("shared/sim/player.js")),
    CONF: await import(at("shared/config.js")),
    MAP: await opt("shared/bot/map.js"),
    HEAR: await opt("shared/hearing.js"),
    SENSES: await opt("shared/bot/senses.js"),
    WALKER: await opt("shared/bot/walker.js"),
    BOT: await opt("shared/bot/bot.js"),
    TEAM: await opt("shared/bot/team.js"),
  };
  m.ready = !!(m.MAP && m.HEAR && m.SENSES && m.WALKER && m.ROOM.senseWorld);
  m.missing = [["shared/hearing.js", m.HEAR], ["shared/bot/senses.js", m.SENSES], ["shared/bot/walker.js", m.WALKER], ["server/src/room.js 의 senseWorld", m.ROOM.senseWorld]].filter(([, v]) => !v).map(([k]) => k);
  return m;
}

function readTable(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/봇.md 에 '${name}' 표가 없다`);
  return m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
}
export function readTables(rootDocs) {
  const md = readFileSync(join(rootDocs, "docs", "봇.md"), "utf8");
  const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]/g, "")));
  const gold = {};
  for (const [name, key, min, max] of readTable(md, "봇 감각 목표")) gold[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
  // 감각 수치: 열쇠가 둘인 줄('nearMeters', 'midMeters')은 값도 '8, 20' 처럼 둘
  // 어려움 칸은 5-7 셋째 지시에서 더함 (까닭 칸 앞, 숫자 칸이면)
  const params = { easy: {}, normal: {}, hard: {} };
  for (const [, keys, easy, normal, hard] of readTable(md, "봇 감각 수치")) {
    const ks = keys.split(",").map((k) => k.trim().replace(/`/g, ""));
    const es = easy.split(",").map(Number);
    const ns = normal.split(",").map(Number);
    const hs = /^[\d., ]+$/.test(hard ?? "") ? hard.split(",").map(Number) : null;
    ks.forEach((k, i) => ((params.easy[k] = es[i]), (params.normal[k] = ns[i]), hs && (params.hard[k] = hs[i])));
  }
  if (!Object.keys(params.hard).length) delete params.hard;
  return { gold, params };
}

const deg = (d) => (d * Math.PI) / 180;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// ------------------------------------------------------------ 정답 (감각의 코드를 부르지 않는다)

export function createJudge(mods, params, { bodyKs = [0.5, 1.1, 1.6], streakTicks = 30, keepTrace = false } = {}) {
  const { COL, RAY, GR, PL, G, HEAR } = mods;
  const P = params.normal;
  const tanH = Math.tan(deg(P.hfovDeg) / 2);
  const tanV = Math.tan(deg(P.vfovDeg) / 2);
  const M = Math.round(P.seenMemory * 60);
  const J = {
    seen: 0, through: 0, outside: 0, flash: 0, flashTicks: 0, streaks: 0, missed: 0,
    heard: 0, silent: 0, dirOff: 0, memOff: 0, memEvents: 0, memAfter: 0,
    pending: [], // 소리 견주기를 미룬다 (snap 의 발소리가 한두 틱 뒤에 온다)
    bad: [], // 걸린 일 (그림과 기록)
    trace: [],
    keepTrace,
    heardKinds: {},
    silentKinds: {},
  };
  const streak = new Map(); // "봇:상대" → { len, seen }
  const mem = new Map(); // "봇:상대" → { last, held }
  const rayBlocked = (boxes, a, b) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    const dir = d.map((v) => v / len);
    for (const box of COL.rayBoxes(boxes, a, dir, len)) {
      const r = RAY.rayBox(a, dir, box, len);
      if (r && r.dist < len - 1e-6) return true;
    }
    return false;
  };
  const smoked = (room, a, b) => [...room.seats.values()].some((s) => s.game.smokes.length && GR.smokeBlocks(s.game.smokes, s.game.tick, a, b));
  // 몸 세 점마다 { view: 시야와 거리 안, clear: 그리고 막힘과 연기 없음 }
  function truth(room, obs, tgt) {
    const g = obs.game;
    const eye = G.eyePosition(g.player);
    const aim = G.aimAngles(g);
    const [sy, cy, sp, cp] = [Math.sin(aim.yaw), Math.cos(aim.yaw), Math.sin(aim.pitch), Math.cos(aim.pitch)];
    const f = [-sy * cp, cy * cp, sp];
    const r = [cy, sy, 0];
    const u = [sy * sp, -cy * sp, cp];
    const tp = tgt.game.player;
    const h = PL.bodyHeight(tp);
    let view = false;
    let clear = false;
    for (const k of bodyKs) {
      const pt = [tp.x, tp.y, tp.z + (k * h) / 1.8];
      const v = [pt[0] - eye[0], pt[1] - eye[1], pt[2] - eye[2]];
      const dist = Math.hypot(...v);
      const z = v[0] * f[0] + v[1] * f[1] + v[2] * f[2];
      const inView = dist <= P.seeMeters && z > 0 && Math.abs(v[0] * r[0] + v[1] * r[1]) <= z * tanH && Math.abs(v[0] * u[0] + v[1] * u[1] + v[2] * u[2]) <= z * tanV;
      if (!inView) continue;
      view = true;
      if (!rayBlocked(room.boxes, eye, pt) && !smoked(room, eye, pt)) {
        clear = true;
        break;
      }
    }
    const white = GR.flashWhite(g.blind, g.tick);
    return { view, clear, white, eye, aim };
  }
  J.truth = truth;
  // 새 방 (장면마다): 자리 번호가 다시 1 부터라 짝의 토막과 기억을 비운다
  J.reset = () => (streak.clear(), mem.clear());
  // 한 틱: bots = [{ id, seat, pc }] (pc: 그 틱의 알아챈 것), 사람 자리 모두와 견준다. t: 방 시각
  J.tick = (room, bots, t) => {
    for (const b of bots) {
      if (!b.pc || b.seat.game.health.dead) continue;
      const seenIds = new Set(b.pc.seen.map((x) => x.id));
      const memIds = new Set((b.pc.memory?.seen ?? []).map((x) => x.id));
      const myWhite = GR.flashWhite(b.seat.game.blind, b.seat.game.tick);
      if (myWhite >= P.blindWhite) J.flashTicks++;
      for (const tgt of room.seats.values()) {
        if (tgt === b.seat || !tgt.conn || tgt.game.health.dead) continue;
        const key = `${b.id}:${tgt.id}`;
        const enemy = tgt.team !== b.seat.team;
        const saw = seenIds.has(tgt.id);
        // 거리로 먼저 거른다 (40m 넘으면 시야 셈을 하지 않아도 보이지 않는다)
        const tp = tgt.game.player;
        const op = b.seat.game.player;
        const far = Math.hypot(tp.x - op.x, tp.y - op.y) > P.seeMeters + 2;
        const T = far ? { view: false, clear: false, white: myWhite } : truth(room, b.seat, tgt);
        if (saw) {
          J.seen++;
          if (!T.view) (J.outside++, J.bad.push({ t, kind: "시야 밖", bot: b.id, tgt: tgt.id, at: [op.x, op.y], to: [tp.x, tp.y] }));
          else if (!T.clear) (J.through++, J.bad.push({ t, kind: "벽 너머", bot: b.id, tgt: tgt.id, at: [op.x, op.y], to: [tp.x, tp.y] }));
          if (myWhite >= P.blindWhite) (J.flash++, J.bad.push({ t, kind: "섬광", bot: b.id, tgt: tgt.id, at: [op.x, op.y], to: [tp.x, tp.y] }));
        }
        // 놓침: 정답이 '보인다' (시야, 거리, 막힘 없음, 하얗지 않음) 가 이어진 토막
        const vis = T.clear && myWhite < P.blindWhite;
        if (enemy) {
          const st = streak.get(key);
          if (vis) {
            if (st) (st.len++, (st.seen ||= saw));
            else streak.set(key, { len: 1, seen: saw });
          } else if (st) {
            if (st.len > streakTicks) (J.streaks++, st.seen || (J.missed++, J.bad.push({ t, kind: "놓침", bot: b.id, tgt: tgt.id, at: [op.x, op.y], to: [tp.x, tp.y] })));
            streak.delete(key);
          }
        }
        // 기억: 마지막 본 틱 뒤 M 틱 동안만, 그다음 잊는다
        let mm = mem.get(key);
        if (saw) mem.set(key, (mm = { last: t, held: 0, live: true }));
        else if (mm?.live) {
          if (memIds.has(tgt.id)) {
            mm.held++;
            if (t - mm.last > M) (J.memAfter++, J.bad.push({ t, kind: "잊은 뒤 앎", bot: b.id, tgt: tgt.id, at: [op.x, op.y], to: [tp.x, tp.y] }));
          } else {
            J.memEvents++;
            J.memOff = Math.max(J.memOff, Math.abs(mm.held - M));
            mm.live = false;
          }
        } else if (memIds.has(tgt.id)) J.memAfter++;
      }
      // 소리: 들은 것은 나중에 snap 의 발소리와 견준다
      for (const h of b.pc.heard) {
        J.heard++;
        J.pending.push({ t: h.tick, bot: b, h, ear: G.eyePosition(b.seat.game.player) }); // 소리의 방 시각 (snap 의 발소리와 같은 시계)
      }
      if (J.keepTrace) {
        const op = b.seat.game.player;
        J.trace.push({ t, id: b.id, team: b.seat.team, x: op.x, y: op.y, yaw: op.yaw, seen: b.pc.seen.map((x) => [x.at[0], x.at[1]]), heard: b.pc.heard.map((x) => [x.dir, x.dist]) });
      }
    }
  };
  // 들은 소리를 사람 화면의 셈으로: 그 틱에 그 봇의 snap 으로 온 발소리 (같은 방 시각) 가운데 방향이 맞는 것의 크기
  J.settle = (stepsOf, upTo = Infinity) => {
    const keep = [];
    for (const x of J.pending) {
      if (x.t > upTo - 6) {
        keep.push(x);
        continue;
      }
      // 그 틱에 그 봇의 snap 으로 온 같은 종류의 소리 (발소리 steps, 총소리 shots, 수류탄 bursts. 폭탄 소리는 이 셈에 넣지 않는다)
      const me = x.bot.me;
      const src = x.h.kind === "step" ? stepsOf(me) ?? [] : x.h.kind === "shot" ? me.shots ?? [] : x.h.kind === "burst" ? me.bursts ?? [] : null;
      if (src === null) continue;
      const want = src.filter((s) => s[5] === x.t);
      let best = 0;
      let bestOff = Infinity;
      for (const s of want) {
        const at = [s[2], s[3], s[4]];
        const d = Math.hypot(at[0] - x.ear[0], at[1] - x.ear[1], at[2] - x.ear[2]);
        const L = HEAR ? HEAR.loudness(x.h.kind, d, x.h.kind === "step" ? { material: s[1] } : { weapon: s[1] }) : 0;
        const off = Math.abs(wrap(Math.atan2(-(at[0] - x.ear[0]), at[1] - x.ear[1]) - x.h.dir));
        if (off < bestOff) (bestOff = off), (best = L);
      }
      J.heardKinds[x.h.kind] = (J.heardKinds[x.h.kind] ?? 0) + 1;
      if (!(best > 0)) (J.silent++, (J.silentKinds[x.h.kind] = (J.silentKinds[x.h.kind] ?? 0) + 1), J.bad.push({ t: x.t, kind: `소리 0 (${x.h.kind})`, bot: x.bot.id, at: x.ear.slice(0, 2) }));
      else J.dirOff = Math.max(J.dirOff, bestOff);
    }
    J.pending = keep;
  };
  // 소리만 견줄 때 (봇 판단 검사): 들은 것을 미뤄 둔다
  J.hear = (b) => {
    for (const h of b.pc.heard) {
      J.heard++;
      J.pending.push({ t: h.tick, bot: b, h, ear: G.eyePosition(b.seat.game.player) });
    }
  };
  return J;
}

// ------------------------------------------------------------ 봇 붙이기

// me: createBombSession 의 사람. move: 걷는가 (false 면 서서 돌아보기만), fixed: 하네스가 시선을 정한다 (감각만 잰다)
export function attachBot(mods, botMap, me, { move = true, fixed = false, seed = 1, level = "normal" } = {}) {
  me.bot = { senses: mods.SENSES.createSenses({ map: botMap, level }), mind: fixed ? null : mods.WALKER.createWalker({ map: botMap, seed, move }), pc: null, fixed };
  collectSounds(me);
}

// snap 으로 온 남의 소리 (발소리, 총소리, 수류탄)를 사람 쪽에 모은다 (정답 견주기)
export function collectSounds(me) {
  me.steps = [];
  me.shots = [];
  me.bursts = [];
  const take = me.take;
  me.take = (m) => {
    if (m.t === "snap") {
      if (m.steps?.length) for (const s of m.steps) me.steps.push(s);
      if (m.shots?.length) for (const s of m.shots) me.shots.push(s);
      if (m.bursts?.length) for (const s of m.bursts) me.bursts.push(s);
    }
    take(m);
  };
}

// 틱마다 (s.step 바로 뒤): 세상을 한 번 만들고, 봇마다 감각과 판단. 돌려주는 것: 봇 감각 셈에 쓴 ms, 세상 만들기 ms
export function botsTick(mods, s, bots) {
  const t0 = performance.now();
  const world = mods.ROOM.senseWorld(s.room);
  const t1 = performance.now();
  let senseMs = 0;
  for (const me of bots) {
    const seat = s.seat(me);
    if (!seat) continue;
    const a = performance.now();
    me.bot.pc = mods.SENSES.perceive(me.bot.senses, world, seat.id);
    senseMs += performance.now() - a;
    if (me.bot.fixed) continue;
    const it = mods.WALKER.think(me.bot.mind, me.bot.pc);
    me.ctrl = { ...NEUTRAL, ...it };
  }
  return { senseMs, worldMs: t1 - t0 };
}

// 걷는 봇 열 사람의 발소리 기록을 줄인다 (긴 판)
export function trimSteps(bots, t) {
  for (const me of bots)
    for (const k of ["steps", "shots", "bursts"]) if (me[k]?.length > 400) me[k] = me[k].filter((s) => s[5] > t - 30);
}

// ------------------------------------------------------------ 판단과 몸이 있는 봇 (5-3)

// stay: { at, lookYaw } 이면 그 자리에 서서 할 일 없이 (장면 판), 싸움은 그대로. level: 'easy' | 'normal'
export function attachMind(mods, botMap, me, { level = "normal", seed = 1, stay = null, site = null } = {}) {
  me.bot = { senses: mods.SENSES.createSenses({ map: botMap, level }), mind: mods.BOT.createBot({ map: botMap, level, seed, stay, ...(site ? { site } : {}) }), pc: null, level };
  collectSounds(me);
}

// 틱마다 (s.step 바로 뒤): 세상 → 감각 → 봇 → 다음 틱의 input 과 무기 고르기 소식. rec 이면 봇마다 보낸 것을 적는다 (같은 입력 다시 돌리기)
// 팀 알림판 (5-4, shared/bot/team.js): 서버의 봇 자리(server/src/bots.js)와 같은 셈. 그 작업 사본에 없으면 (5-3 까지) 알림판 없이
export function mindsTick(mods, s, bots, rec = null) {
  const world = mods.ROOM.senseWorld(s.room);
  if (mods.TEAM) s.boards ??= mods.TEAM.createBoards();
  for (const me of bots) {
    const seat = s.seat(me);
    if (!seat || !me.bot) continue;
    const base = mods.SENSES.perceive(me.bot.senses, world, seat.id);
    const board = mods.TEAM ? mods.TEAM.boardOf(s.boards, base.round, seat.team) : null;
    me.bot.pc = board ? Object.freeze({ ...base, team: board }) : base;
    const out = mods.BOT.think(me.bot.mind, me.bot.pc);
    if (board) mods.TEAM.post(board, out.say, seat.id, world.tick);
    me.ctrl = { ...NEUTRAL, ...out.input };
    if (out.pick) me.send({ t: "pick", weapon: out.pick });
    if (rec) rec.push({ t: s.t, name: me.name, input: { ...me.ctrl }, pick: out.pick ?? null });
  }
}
