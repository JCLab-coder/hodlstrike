// 봇 검증 워커 (기획서 5-5, docs/하네스.md 52.6): 서버의 봇 자리(server/src/bots.js 의 addBot)로 보통 열의 폭탄전 방 하나를 가상 시계로
// rounds 라운드까지 돌린다. 하네스는 봇을 움직이지 않는다 (서버 로비의 stepLobby 가 틱마다 봇의 입력을 넣는다). 라운드마다 기록 한 줄
// (해시를 셈하는 것은 판의 숫자뿐이고 걸린 시간은 따로 둔다), 앞 traceRounds 라운드의 봇 자리 (경로 그림), 틱 시간.
// perfOnly: 기록 없이 그 틱 수만큼 돌려 한 틱과 봇 한 명 한 틱의 시간만 잰다 (혼자 깨끗한 힙에서).
// botcheck.mjs 가 워커 여럿으로 띄운다. lib.mjs 는 부르지 않는다.

import { parentPort, workerData } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { loadSrc } from "./botsenselib.mjs";

const { root, rounds = 0, seed, level = "normal", traceRounds = 0, seeEvery = 4, perfOnly = 0 } = workerData;
const mods = await loadSrc(root);
const at = (p) => pathToFileURL(join(root, p)).href;
const BOTS = existsSync(join(root, "server", "src", "bots.js")) ? await import(at("server/src/bots.js")) : null;
if (!BOTS) {
  parentPort.postMessage({ missing: "server/src/bots.js" });
} else {
  const { plan, R, ROOM, COL, RAY, GR, G, PL } = mods;
  const RUN = mods.CONF.MOVE.runSpeed;
  const lobby = R.createLobby({ plan, map: "byeotgol", seed });
  const room = ROOM.createRoom({ name: `c${seed}`, plan, map: "byeotgol", seed, boxes: lobby.boxes, mode: "bomb" });
  lobby.rooms.set(room.name, room);
  for (let k = 0; k < 10; k++) BOTS.addBot(room, { id: lobby.nextId++, team: k % 2 ? "tiger" : "wolf", level });
  const botMap = BOTS.botMapOf(plan);
  const seats = () => [...room.seats.values()];
  const botTimes = [];
  room.botTimes = botTimes; // 봇 한 명 한 틱 (server/src/bots.js 가 하네스가 켤 때만 적는다)
  const tickMs = [];
  const perBot = [];
  if (perfOnly) {
    for (let t = 0; t < perfOnly; t++) {
      botTimes.length = 0;
      const t0 = performance.now();
      R.stepLobby(lobby);
      tickMs.push(performance.now() - t0);
      for (const v of botTimes) perBot.push(v);
    }
    const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
    parentPort.postMessage({ perf: { ticks: tickMs.length, tickP99: q(tickMs, 0.99), tickP50: q(tickMs, 0.5), tickMax: tickMs.reduce((a, v) => (v > a ? v : a), 0), bots: perBot.length, botP99: perBot.length ? q(perBot, 0.99) : null, botP50: perBot.length ? q(perBot, 0.5) : null, botMax: perBot.reduce((a, v) => (v > a ? v : a), 0) } });
  } else {
    // 같은 팀 사격: 봇 자리의 snap 에 실린 판정 (쏘기, 휘두르기, 찌르기 하나마다 한 줄. 맞힌 사람 번호) — 라운드마다 센다
    let shotsR = { all: 0, mate: 0 };
    for (const s of seats()) {
      const team = s.team;
      s.conn.send = (m) => {
        if (m.t !== "snap" || !m.judged) return;
        for (const j of m.judged) {
          shotsR.all++;
          if (!j[1]) continue;
          const v = room.seats.get(j[1]);
          if (v && v.team === team) shotsR.mate++;
        }
      };
    }
    const routeLen = (a, b) => {
      const r = mods.MAP.findRoute(botMap, a, b);
      if (!r) return Infinity;
      let len = 0;
      for (let i = 1; i < r.length; i++) len += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
      return len;
    };
    const sites = plan.sites;
    const inRect = (r, x, y) => x > r[0] && y > r[1] && x < r[2] && y < r[3];
    // 벽 너머 앎의 정답 (감각의 코드를 부르지 않는다, 5-2 의 정답 셈): 봇 눈에서 상대 몸 세 점이 모두 탄 판정 선에 막혔거나 짙은 연기 속
    const rayBlocked = (a, b) => {
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const len = Math.hypot(...d);
      const dir = d.map((v) => v / len);
      for (const box of COL.rayBoxes(room.boxes, a, dir, len)) {
        const r = RAY.rayBox(a, dir, box, len);
        if (r && r.dist < len - 1e-6) return true;
      }
      return false;
    };
    const smoked = (a, b) => seats().some((s) => s.game.smokes.length && GR.smokeBlocks(s.game.smokes, s.game.tick, a, b));
    const hidden = (obs, tgt) => {
      const eye = G.eyePosition(obs.game.player);
      const tp = tgt.game.player;
      const h = PL.bodyHeight(tp);
      for (const k of [0.5, 1.1, 1.6]) {
        const pt = [tp.x, tp.y, tp.z + (k * h) / 1.8];
        if (!rayBlocked(eye, pt) && !smoked(eye, pt)) return false;
      }
      return true;
    };
    const R0 = [];
    const trace = []; // [라운드 차례, 자리 번호, 팀 0|1, x, y, 끊김 0|1] (15틱마다)
    let cur = null;
    let lastRound = 0;
    let matchNo = 0;
    let doneKey = null;
    const win = new Map();
    let ticks = 0;
    let seeChecks = 0;
    const seeBad = [];
    while (R0.length < rounds) {
      botTimes.length = 0;
      const t0 = performance.now();
      R.stepLobby(lobby);
      tickMs.push(performance.now() - t0);
      for (const v of botTimes) perBot.push(v);
      ticks++;
      const m = room.match;
      const rt = room.tick;
      if (m.round < lastRound) matchNo++;
      lastRound = m.round;
      const key = `${matchNo}:${m.round}`;
      if (!cur || cur.key !== key) {
        cur = { key, match: matchNo, round: m.round, attack: m.attack, fightAt: null, site: null, reached: false, planted: false, plantAt: null, plantSite: null, walkOpp: false, defuseStarted: false, dropped: false, picked: false, stuck: 0, shots: 0, mate: 0, seen: 0, through: 0 };
        shotsR = { all: 0, mate: 0 };
      }
      const all = seats();
      if (m.phase === "fight" && !m.result) {
        if (cur.fightAt === null) cur.fightAt = rt;
        const b = m.bomb;
        // 공격이 고른 지점: 그 팀 알림판에 먼저 적힌 site
        if (cur.site === null) cur.site = room.boards?.teams?.[m.attack]?.find((c) => c.kind === "site")?.site ?? null;
        if (b.carrier !== null) {
          const c = room.seats.get(b.carrier);
          if (c && !c.game.health.dead && sites.some((x) => inRect(x.rect, c.game.player.x, c.game.player.y))) cur.reached = true;
          if (cur.dropped) cur.picked = true;
        }
        if (b.dropped) cur.dropped = true;
        if (m.plantTick !== null && !cur.planted) {
          cur.planted = true;
          cur.plantAt = rt - cur.fightAt;
          cur.plantSite = sites.find((x) => inRect(x.rect, b.at[0], b.at[1]))?.id ?? null;
          cur.walk = all.filter((q) => q.team !== m.attack && !q.game.health.dead).map((q) => ({ id: q.id, until: rt + Math.ceil((routeLen([q.game.player.x, q.game.player.y], b.at.slice(0, 2)) / RUN) * 60) }));
        }
        if (cur.walk && !cur.walkOpp) for (const w of cur.walk) if (rt >= w.until && !room.seats.get(w.id)?.game.health.dead) cur.walkOpp = true;
        if (b.defusing) cur.defuseStarted = true;
        // 끼임 (5-3 의 셈)
        for (const s of all) {
          if (!s.bot || s.game.health.dead) {
            win.delete(s.id);
            continue;
          }
          const p = s.game.player;
          const c = s.last ?? {};
          const moving = c.forward || c.back || c.left || c.right;
          let w = win.get(s.id);
          if (!w) win.set(s.id, (w = { pts: [], keys: [], hold: 0 }));
          w.pts.push([p.x, p.y]);
          w.keys.push(moving ? 1 : 0);
          if (w.pts.length > 120) w.pts.shift(), w.keys.shift();
          if (w.hold > 0) w.hold--;
          else if (w.pts.length === 120 && w.keys.reduce((a, v) => a + v, 0) >= 108 && w.pts.every(([x, y]) => Math.hypot(x - w.pts[0][0], y - w.pts[0][1]) < 0.3)) (cur.stuck++, (w.hold = 120));
        }
        // 벽 너머 앎 (seeEvery 틱마다)
        if (rt % seeEvery === 0)
          for (const s of all) {
            if (!s.bot?.pc || s.game.health.dead) continue;
            for (const x of s.bot.pc.seen) {
              const tgt = room.seats.get(x.id);
              if (!tgt || tgt.game.health.dead) continue;
              seeChecks++;
              cur.seen++;
              if (hidden(s, tgt)) {
                cur.through++;
                if (seeBad.length < 40) seeBad.push({ rt, bot: s.id, tgt: tgt.id, at: [+s.game.player.x.toFixed(2), +s.game.player.y.toFixed(2)], to: [+tgt.game.player.x.toFixed(2), +tgt.game.player.y.toFixed(2)] });
              }
            }
          }
      } else win.clear();
      // 경로 기록 (앞 traceRounds 라운드, 15틱마다, 싸움 동안 산 봇)
      if (R0.length < traceRounds && m.phase === "fight" && !m.result && rt % 15 === 0)
        for (const s of all) if (s.bot && !s.game.health.dead) trace.push(R0.length, s.id, s.team === "wolf" ? 0 : 1, Math.round(s.game.player.x * 100) / 100, Math.round(s.game.player.y * 100) / 100);
      if (m.result && doneKey !== key) {
        doneKey = key;
        cur.reason = m.result.reason;
        cur.winner = m.result.winner;
        cur.attackWon = m.result.winner === m.attack;
        cur.fightTicks = cur.fightAt === null ? 0 : rt - cur.fightAt;
        cur.shots = shotsR.all;
        cur.mate = shotsR.mate;
        delete cur.walk;
        delete cur.key;
        R0.push(cur);
      }
    }
    const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
    parentPort.postMessage({ seed, ticks, R: R0, trace, seeChecks, seeBad, perf: { tickP99: q(tickMs, 0.99), tickMax: tickMs.reduce((a, v) => (v > a ? v : a), 0), botP99: perBot.length ? q(perBot, 0.99) : null, bots: perBot.length } });
  }
}
