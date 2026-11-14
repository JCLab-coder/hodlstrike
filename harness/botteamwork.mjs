// 팀 작전 봇 대 봇 워커 (기획서 5-4, docs/하네스.md 52.5): 서버의 봇 자리(server/src/bots.js 의 addBot, stepBots)로 보통 열의 폭탄전 방
// 하나를 가상 시계로 돌린다. 하네스는 봇을 움직이지 않는다: 서버 로비가 틱마다 봇의 입력을 넣는다 (stepLobby). 라운드마다 팀 작전의 셋,
// 같은 팀 사격, 끼임과 제자리, 폭탄 일을 센다. botteam.mjs 가 워커 여럿으로 띄운다. lib.mjs 는 부르지 않는다.

import { parentPort, workerData } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { loadSrc } from "./botsenselib.mjs";

const { root, rounds, seed, level = "normal" } = workerData;
const mods = await loadSrc(root);
const at = (p) => pathToFileURL(join(root, p)).href;
const BOTS = existsSync(join(root, "server", "src", "bots.js")) ? await import(at("server/src/bots.js")) : null;
if (!BOTS) {
  parentPort.postMessage({ missing: "server/src/bots.js" });
} else {
  const { plan, R, ROOM } = mods;
  const RUN = mods.CONF.MOVE.runSpeed;
  const lobby = R.createLobby({ plan, map: "byeotgol", seed });
  const room = ROOM.createRoom({ name: `w${seed}`, plan, map: "byeotgol", seed, boxes: lobby.boxes, mode: "bomb" });
  lobby.rooms.set(room.name, room);
  for (let k = 0; k < 10; k++) BOTS.addBot(room, { id: lobby.nextId++, team: k % 2 ? "tiger" : "wolf", level });
  const botMap = BOTS.botMapOf(plan);
  const seats = () => [...room.seats.values()];
  // 같은 팀 사격: 봇 자리의 snap 에 실린 판정 (쏘기, 휘두르기, 찌르기 하나마다 한 줄. 맞힌 사람 번호)
  const shots = { all: 0, mate: 0, enemy: 0 };
  for (const s of seats()) {
    const team = s.team;
    s.conn.send = (m) => {
      if (m.t !== "snap" || !m.judged) return;
      for (const j of m.judged) {
        shots.all++;
        if (!j[1]) continue;
        const v = room.seats.get(j[1]);
        if (v && v.team === team) shots.mate++;
        else shots.enemy++;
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
  const center = (s) => [(s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2];
  const inRect = (r, x, y) => x > r[0] && y > r[1] && x < r[2] && y < r[3];
  const nearerSite = (p) => {
    const d = sites.map((s) => routeLen([p.x, p.y], center(s)));
    return d[0] <= d[1] ? sites[0].id : sites[1].id;
  };
  const R0 = [];
  let cur = null;
  let lastRound = 0;
  let matchNo = 0;
  let doneKey = null;
  const win = new Map();
  const idle = new Map();
  let stuck = 0;
  let stand = 0;
  const standAt = [];
  let ticks = 0;
  let botMsMax = 0;
  const botMs = [];
  while (R0.length < rounds) {
    const t0 = performance.now();
    R.stepLobby(lobby);
    botMs.push(performance.now() - t0);
    ticks++;
    const m = room.match;
    const rt = room.tick;
    if (m.round < lastRound) matchNo++;
    lastRound = m.round;
    const key = `${matchNo}:${m.round}`;
    if (!cur || cur.key !== key) cur = { key, attack: m.attack, fightAt: null, planted: false, plantSite: null, inSite: {}, split: null, rotate: null, defuseStarted: false, reason: null };
    const all = seats();
    if (m.phase === "fight" && !m.result) {
      if (cur.fightAt === null) cur.fightAt = rt;
      const b = m.bomb;
      // 공격 봇이 든 지점 네모 (지점마다 든 봇 번호)
      for (const s of all) {
        if (s.team !== m.attack || s.game.health.dead) continue;
        for (const site of sites) if (inRect(site.rect, s.game.player.x, s.game.player.y)) (cur.inSite[site.id] ??= new Set()).add(s.id);
      }
      // 싸움 시작 20초: 설치 전이면 산 수비를 길로 더 가까운 지점에 나눈다
      // 수비가 쓰러진 자리 (둘째 셈)
      for (const s of all) if (s.team !== m.attack && s.game.health.dead && !cur.downAt?.[s.id]) (cur.downAt ??= {})[s.id] = { x: s.game.player.x, y: s.game.player.y };
      if (rt - cur.fightAt === 1200 && m.plantTick === null) {
        const def = all.filter((s) => s.team !== m.attack && !s.game.health.dead);
        if (def.length >= 2) {
          const at = def.map((s) => nearerSite(s.game.player));
          cur.split = { n: def.length, sites: Object.fromEntries(sites.map((x) => [x.id, at.filter((y) => y === x.id).length])) };
        }
        // 둘째 셈 (2026-11-12 더함): 수비 모두, 20초 전에 쓰러졌으면 쓰러진 자리로
        const every = all.filter((s) => s.team !== m.attack).map((s) => nearerSite(s.game.health.dead ? cur.downAt?.[s.id] ?? s.game.player : s.game.player));
        cur.split2 = { n: every.length, sites: Object.fromEntries(sites.map((x) => [x.id, every.filter((y) => y === x.id).length])), clean: !cur.downAt || Object.keys(cur.downAt).length === 0 };
      }
      if (m.plantTick !== null && !cur.planted) {
        cur.planted = true;
        cur.plantSite = sites.find((x) => inRect(x.rect, b.at[0], b.at[1]))?.id ?? null;
        // 다른 지점 수비: 설치된 틱에 산 수비 가운데 길로 다른 지점이 더 가까운 사람
        cur.others = all
          .filter((s) => s.team !== m.attack && !s.game.health.dead && nearerSite(s.game.player) !== cur.plantSite)
          .map((s) => ({ id: s.id, d0: routeLen([s.game.player.x, s.game.player.y], b.at.slice(0, 2)), saw: false }));
        cur.plantRt = rt;
      }
      if (cur.planted && cur.others && rt - cur.plantRt <= 300) {
        for (const o of cur.others) {
          const s = room.seats.get(o.id);
          if (!s || s.game.health.dead) (o.dead = true);
          else if (s.bot?.pc?.seen.some((x) => x.team !== s.team)) o.saw = true;
          if (rt - cur.plantRt === 300 && !o.dead) o.d1 = routeLen([s.game.player.x, s.game.player.y], b.at.slice(0, 2));
        }
        if (rt - cur.plantRt === 300) {
          const judged = cur.others.filter((o) => !o.dead && !o.saw);
          if (judged.length) cur.rotate = { n: judged.length, moved: judged.filter((o) => o.d0 - o.d1 >= 5).length, list: judged.map((o) => [+o.d0.toFixed(1), +o.d1.toFixed(1)]) };
        }
      }
      if (b.defusing) cur.defuseStarted = true;
      // 끼임과 제자리 (botmindwork.mjs 와 같은 셈)
      for (const s of all) {
        if (!s.bot || s.game.health.dead) {
          win.delete(s.id);
          idle.delete(s.id);
          continue;
        }
        const p = s.game.player;
        const c = s.last ?? {};
        const moving = c.forward || c.back || c.left || c.right;
        const body = s.bot.brain.body;
        const going = !!body.route && !c.use && !s.bot.pc?.seen.some((x) => x.team !== s.team);
        let z = idle.get(s.id);
        if (!z) idle.set(s.id, (z = { pts: [], hold: 0 }));
        if (going) {
          z.pts.push([p.x, p.y]);
          if (z.pts.length > 120) z.pts.shift();
          if (z.hold > 0) z.hold--;
          else if (z.pts.length === 120 && z.pts.every(([x, y]) => Math.hypot(x - z.pts[0][0], y - z.pts[0][1]) < 0.3)) (stand++, (z.hold = 120), standAt.length < 300 && standAt.push({ at: [+p.x.toFixed(1), +p.y.toFixed(1)], task: s.bot.brain.task, near: all.filter((q) => q !== s && !q.game.health.dead && Math.hypot(q.game.player.x - p.x, q.game.player.y - p.y) < 1.2).length }));
        } else z.pts = [];
        let w = win.get(s.id);
        if (!w) win.set(s.id, (w = { pts: [], keys: [], hold: 0 }));
        w.pts.push([p.x, p.y]);
        w.keys.push(moving ? 1 : 0);
        if (w.pts.length > 120) w.pts.shift(), w.keys.shift();
        if (w.hold > 0) w.hold--;
        else if (w.pts.length === 120 && w.keys.reduce((a, v) => a + v, 0) >= 108 && w.pts.every(([x, y]) => Math.hypot(x - w.pts[0][0], y - w.pts[0][1]) < 0.3)) (stuck++, (w.hold = 120));
      }
    } else (win.clear(), idle.clear());
    if (m.result && doneKey !== key) {
      doneKey = key;
      cur.reason = m.result.reason;
      cur.winner = m.result.winner;
      cur.attackWon = m.result.winner === m.attack;
      cur.inSite = Object.fromEntries(Object.entries(cur.inSite).map(([k, v]) => [k, v.size]));
      R0.push(cur);
    }
  }
  botMs.sort((a, b) => a - b);
  botMsMax = botMs.at(-1);
  parentPort.postMessage({ seed, ticks, R: R0, shots, stuck, stand, standAt, tickP99: botMs[Math.floor(botMs.length * 0.99)], tickMax: botMsMax });
}
