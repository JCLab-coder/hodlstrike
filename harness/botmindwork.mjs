// 봇 대 봇 워커 (기획서 5-3, docs/하네스.md 52.3): 보통 다섯(청랑)과 쉬움 다섯(적호)의 폭탄전 방 하나를 가상 시계로 돌려 rounds 라운드를
// 끝낼 때까지 라운드마다 이긴 팀, 폭탄 일, 끼임, 들은 총소리의 정답 견주기를 센다. botmind.mjs 가 워커 여럿으로 띄운다. lib.mjs 는 부르지 않는다.

import { parentPort, workerData } from "node:worker_threads";

import { createBombSession } from "./bomblib.mjs";
import { attachMind, createJudge, loadSrc, mindsTick, readTables, trimSteps } from "./botsenselib.mjs";

const { root, docsRoot, rounds, seed, trace, normalTeam = "wolf", hi = "normal", lo = "easy" } = workerData; // hi, lo: 두 팀의 난이도 (normalTeam 이 hi, 5-7 셋째 지시에서 어려움 대 보통을 더함)
const mods = await loadSrc(root);
const { params } = readTables(docsRoot);
const botMap = mods.MAP.buildBotMap(mods.plan);
const { plan } = mods;
// 들어오는 차례를 섞어 두 팀이 번갈아 (첫 사람이 방을 연다)
const people = [];
// 보통 팀: 워커 절반은 청랑(공격으로 시작), 절반은 적호(수비로 시작). 한쪽이 일찍 이겨 판이 전반에 끝나도 공수가 반씩 섞인다
const easyTeam = normalTeam === "wolf" ? "tiger" : "wolf";
for (let k = 0; k < 5; k++) people.push({ name: `n${k}`, team: normalTeam, level: hi }, { name: `e${k}`, team: easyTeam, level: lo });
const s = createBombSession(mods.R, mods.P, plan, people, { mode: "bomb", seed });
s.bots.forEach((me, k) => attachMind(mods, botMap, me, { level: people[k].level, seed: seed * 100 + k }));
const J = createJudge(mods, params);
const RUN = mods.CONF.MOVE.runSpeed;
const inSite = (x, y) => plan.sites.some(({ rect: r }) => x > r[0] && y > r[1] && x < r[2] && y < r[3]);
const R = []; // 라운드마다
let cur = null;
let lastRound = 0;
let matchNo = 0;
let doneKey = null;
// 끼임: 봇마다 120틱 창
const win = new Map();
let stuck = 0;
let stand = 0;
const idle = new Map();
const standAt = [];
const stuckAt = [];
const tr = { pos: [], shots: [], hits: [], marks: [] };
let tracing = !!trace;
const collect = () => {
  for (const me of s.bots) for (const h of me.hits) if (!tr.hits.some((x) => x[7] === h[7] && x[0] === h[0] && x[1] === h[1])) tr.hits.push(h);
  for (const x of s.bots.flatMap((me) => me.shots)) if (!tr.shots.some((y) => y[0] === x[0] && y[5] === x[5])) tr.shots.push(x);
};
let ticks = 0;
while (R.length < rounds) {
  s.step();
  mindsTick(mods, s, s.bots);
  ticks++;
  const m = s.room.match;
  const rt = s.room.tick;
  if (m.round < lastRound) matchNo++;
  lastRound = m.round;
  const key = `${matchNo}:${m.round}`;
  if (!cur || cur.key !== key) cur = { key, attack: m.attack, reached: false, planted: false, defAliveAtPlant: 0, defuseStarted: false, dropped: false, dropAlive: false, picked: false, winner: null, reason: null };
  const seats = [...s.room.seats.values()];
  if (m.phase === "fight" && !m.result) {
    const b = m.bomb;
    if (b.carrier !== null) {
      const c = s.room.seats.get(b.carrier);
      if (c && !c.game.health.dead && inSite(c.game.player.x, c.game.player.y)) cur.reached = true;
      if (cur.dropped && !cur.picked) (cur.picked = true), (cur.dropOppWalk = true);
    }
    if (b.dropped) {
      if (!cur.dropped) {
        (cur.dropped = true), (cur.drop = { at: b.dropped.at.map((v) => +v.toFixed(2)), rt, aliveAtDrop: seats.filter((q) => q.team === m.attack && !q.game.health.dead).length, aliveTicks: 0, minDist: Infinity });
        // 둘째 셈 (2026-11-12 더함): 떨어진 틱에 산 공격마다 폭탄까지 지도의 길 길이 ÷ 뛰는 빠르기의 틱 (해체 셋째 셈과 같은 원리)
        cur.dropWalk = seats
          .filter((q) => q.team === m.attack && !q.game.health.dead)
          .map((q) => {
            const route = mods.MAP.findRoute(botMap, [q.game.player.x, q.game.player.y], b.dropped.at.slice(0, 2));
            let len = 0;
            for (let i = 1; i < (route?.length ?? 0); i++) len += Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]);
            return { id: q.id, until: rt + Math.ceil((len / RUN) * 60) };
          });
      }
      if (cur.dropWalk && !cur.dropOppWalk) for (const w of cur.dropWalk) if (rt >= w.until && !s.room.seats.get(w.id)?.game.health.dead) cur.dropOppWalk = true;
      const alive = seats.filter((q) => q.team === m.attack && !q.game.health.dead);
      if (alive.length) cur.dropAlive = true;
      if (!cur.picked && alive.length) {
        cur.drop.aliveTicks++;
        for (const q of alive) cur.drop.minDist = Math.min(cur.drop.minDist, +Math.hypot(q.game.player.x - b.dropped.at[0], q.game.player.y - b.dropped.at[1]).toFixed(2));
      }
    }
    if (m.plantTick !== null && !cur.planted) {
      cur.planted = true;
      cur.defAliveAtPlant = seats.filter((q) => q.team !== m.attack && !q.game.health.dead).length;
      // 셋째 셈 (2026-11-12 더함): 설치된 틱에 산 수비마다 지금 자리에서 폭탄까지 지도의 길 길이 ÷ 뛰는 빠르기(MOVE.runSpeed) 의 틱.
      // 그 틱이 지나도록 (라운드가 갈리기 전에) 살아 있었던 수비가 하나라도 있으면 '해체하러 갈 수 있었던 라운드'
      cur.walk = seats
        .filter((q) => q.team !== m.attack && !q.game.health.dead)
        .map((q) => {
          const p = q.game.player;
          const route = mods.MAP.findRoute(botMap, [p.x, p.y], b.at.slice(0, 2));
          let len = 0;
          for (let i = 1; i < (route?.length ?? 0); i++) len += Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]);
          return { id: q.id, until: rt + Math.ceil((len / RUN) * 60), len: +len.toFixed(1) };
        });
      cur.walkOpp = false;
      if (tracing) tr.marks.push({ kind: "설치", at: b.at.slice(0, 2) });
    }
    if (cur.walk && !cur.walkOpp) for (const w of cur.walk) if (rt >= w.until && !s.room.seats.get(w.id)?.game.health.dead) cur.walkOpp = true;
    // 놓친 라운드를 들여다보려고: 수비마다 폭탄까지 가장 가까이 간 거리, 쓰러진 때 (설치 뒤 초), 그때 할 일
    if (cur.walk)
      for (const w of cur.walk) {
        const q = s.room.seats.get(w.id);
        if (!q || w.deadAt != null) continue;
        const p = q.game.player;
        w.min = Math.min(w.min ?? Infinity, +Math.hypot(p.x - b.at[0], p.y - b.at[1]).toFixed(1));
        const me = s.bots.find((x) => s.seat(x) === q);
        if (q.game.health.dead) (w.deadAt = +((rt - m.plantTick) / 60).toFixed(1)), (w.task = me?.bot.mind.task ?? null);
      }
    if (b.defusing && !cur.defuseStarted) {
      cur.defuseStarted = true;
      if (tracing) tr.marks.push({ kind: "해체", at: b.at.slice(0, 2) });
    }
    // 끼임 (싸움 동안 살아 있을 때)
    for (const me of s.bots) {
      const seat = s.seat(me);
      if (!seat || seat.game.health.dead) {
        win.delete(me.name);
        continue;
      }
      const p = seat.game.player;
      const moving = me.ctrl.forward || me.ctrl.back || me.ctrl.left || me.ctrl.right;
      // 참고 (제자리): 갈 곳이 있고(길이 있고 아직 닿지 않음) 상대가 보이지 않고 E 를 누르지 않는데 2초 동안 0.3m 도 못 간 일 (키와 상관없이)
      const body = me.bot.mind.body;
      const going = !!body.route && !me.ctrl.use && !me.bot.pc.seen.some((x) => x.team !== seat.team);
      let z = idle.get(me.name);
      if (!z) idle.set(me.name, (z = { pts: [], hold: 0 }));
      if (going) {
        z.pts.push([p.x, p.y]);
        if (z.pts.length > 120) z.pts.shift();
        if (z.hold > 0) z.hold--;
        else if (z.pts.length === 120 && z.pts.every(([x, y]) => Math.hypot(x - z.pts[0][0], y - z.pts[0][1]) < 0.3)) (stand++, (z.hold = 120), standAt.length < 400 && standAt.push({ at: [+p.x.toFixed(1), +p.y.toFixed(1)], task: me.bot.mind.task, waited: body.waited ?? 0, pause: body.pause ?? 0, sidestep: body.sidestep, near: seats.filter((q) => q !== seat && !q.game.health.dead && Math.hypot(q.game.player.x - p.x, q.game.player.y - p.y) < 1.2).length, goalD: +Math.hypot(body.goal[0] - p.x, body.goal[1] - p.y).toFixed(1) }));
      } else z.pts = [];
      let w = win.get(me.name);
      if (!w) win.set(me.name, (w = { pts: [], keys: [], hold: 0 }));
      w.pts.push([p.x, p.y]);
      w.keys.push(moving ? 1 : 0);
      if (w.pts.length > 120) w.pts.shift(), w.keys.shift();
      if (w.hold > 0) w.hold--;
      else if (w.pts.length === 120 && w.keys.reduce((a, c) => a + c, 0) >= 108) {
        const [x0, y0] = w.pts[0];
        if (w.pts.every(([x, y]) => Math.hypot(x - x0, y - y0) < 0.3)) {
          stuck++;
          w.hold = 120; // 이어진 창은 하나로
          if (stuckAt.length < 400) stuckAt.push({ at: [+p.x.toFixed(2), +p.y.toFixed(2)], name: me.name, task: me.bot.mind.task, goal: me.bot.mind.body.goal, route: me.bot.mind.body.route?.length ?? null, ri: me.bot.mind.body.ri, keys: [me.ctrl.forward, me.ctrl.back, me.ctrl.left, me.ctrl.right].map(Number).join(""), near: seats.filter((q) => q !== seat && Math.hypot(q.game.player.x - p.x, q.game.player.y - p.y) < 1.2).map((q) => `${q.team === seat.team ? "같은" : "상대"}${q.game.health.dead ? "쓰러짐" : ""}`), seenMate: me.bot.pc.seen.filter((x) => x.team === seat.team && x.dist < 1.5).length, yaw: +me.ctrl.yaw.toFixed(2), next: me.bot.mind.body.route?.[me.bot.mind.body.ri] });
          if (tracing) tr.marks.push({ kind: "끼임", at: [p.x, p.y] });
        }
      }
    }
  } else win.clear();
  if (m.result && doneKey !== key) {
    doneKey = key;
    cur.defAliveAtEnd = seats.filter((q) => q.team !== m.attack && !q.game.health.dead).length;
    cur.winner = m.result.winner;
    cur.normalWon = m.result.winner === normalTeam;
    cur.normalAttack = m.attack === normalTeam;
    cur.reason = m.result.reason;
    R.push(cur);
    if (tracing) collect();
    tracing = false;
  }
  // 소리 견주기와 그림
  for (const me of s.bots) {
    const seat = s.seat(me);
    if (seat && me.bot.pc) J.hear({ id: seat.id, seat, pc: me.bot.pc, me });
  }
  if (tracing && ticks % 6 === 0)
    for (const me of s.bots) {
      const seat = s.seat(me);
      if (seat) tr.pos.push([me.name, seat.team, me.bot.level, +seat.game.player.x.toFixed(2), +seat.game.player.y.toFixed(2), seat.game.health.dead ? 1 : 0]);
    }
  if (ticks % 300 === 0) {
    if (tracing) collect();
    J.settle((me) => me.steps, rt);
    trimSteps(s.bots, rt);
    for (const me of s.bots) {
      me.hits.length = 0;
      me.judged.length = 0;
      me.rounds.length = 0;
      // 이 판이 읽지 않는 받은 소식 칸 (2026-11-22 5-13, botsensework.mjs 와 같은 까닭, docs/하네스.md 52.2 '메모리')
      for (const k of ["snapRts", "welcomes", "blinds", "spawns"]) if (me[k]) me[k].length = 0;
      me.seqRt?.clear();
    }
  }
}
// 판을 멈춘 틱 둘레(마지막 6틱)의 소리는 snap 이 아직 나가기 전이라 견주지 않는다 (2026-11-12 5-3: Infinity 로 견줘 14개를 '크기 0' 으로 셌다)
J.settle((me) => me.steps, s.room.tick);
const unsettled = J.pending.length;
parentPort.postMessage({ unsettled, seed, ticks, R, stuck, stand, standAt, stuckAt, heard: J.heardKinds, silent: J.silentKinds, silentAll: J.silent, bad: J.bad.slice(0, 100), trace: trace ? tr : null });
