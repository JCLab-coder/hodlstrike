// 팀 작전 봇 대 봇 워커 (기획서 5-4, docs/하네스.md 52.5): 서버의 봇 자리(server/src/bots.js 의 addBot, stepBots)로 보통 열의 폭탄전 방
// 하나를 가상 시계로 돌린다. 하네스는 봇을 움직이지 않는다: 서버 로비가 틱마다 봇의 입력을 넣는다 (stepLobby). 라운드마다 팀 작전의 셋,
// 같은 팀 사격, 끼임과 제자리, 폭탄 일을 센다. botteam.mjs 가 워커 여럿으로 띄운다. lib.mjs 는 부르지 않는다.

import { parentPort, workerData } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { loadSrc } from "./botsenselib.mjs";

// 제자리의 까닭 가르기 (2026-11-19 저자 지시, 기획서 5-9 더함): 그 틱의 몸 상태. 던지는 중 [단계, 쥔 틱, 굴린 후보 / 후보], 비켜 기다림, 간격 기다림, 싸움
// 선 틱의 몸 상태 (team_stand 갈래, 2026-11-20): 몸의 간격 기다림, 비키기 기다림, 모이는 자리에 닿아 기다림, 줄지어 걷지 않기
function standTags(brain, p) {
  const b = brain.body;
  const m = brain.mind;
  const t = [];
  if ((b.gapWait ?? 0) > 0) t.push("간격");
  if ((b.waited ?? 0) > 0 && (b.waited ?? 0) < 45) t.push("비키기");
  if (m?.stage && !m.staged && Math.hypot(p.x - m.stage[0], p.y - m.stage[1]) < 1.5) t.push("모임");
  if (brain.intent?.trail) t.push("줄");
  return t.length ? `|${t.join(",")}` : "";
}
function standWhy(brain, rt) {
  const b = brain.body;
  const n = b.nade;
  return { nade: n ? [n.stage, rt - (n.since ?? rt), n.sim ? `${n.sim.i}/${n.sim.cands.length}` : null, n.moveTo ? "옮김" : null] : null, yield: b.waited ?? 0, gap: b.gapWait ?? 0, eng: !!b.eng, stuckGoal: b.stuckOnGoal ?? 0, goal: brain.intent?.goal ? brain.intent.goal.slice(0, 2).map((v) => +v.toFixed(1)) : null, look: !!brain.intent?.look, flags: Object.keys(brain.intent ?? {}).filter((k) => brain.intent[k] === true), arrived: b.arrivedAt ?? null, routeLeft: b.route ? b.route.length - (b.ri ?? 0) : null };
}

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
  // 5-7 셋째 지시의 셈 (팀이 나뉘어 다님, 사람처럼 싸우기). 셈은 기획서 5-7 셋째 지시의 '정한 것'
  const chokes = plan.chokepoints.map((c) => ({ id: c.id, site: c.site, mid: [(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2] }));
  const covers = botMap.covers;
  const blockedLine = (a, b) => mods.MAP.lineBlocked(botMap, a, b);
  const eyeOf = (p) => [p.x, p.y, p.z + 1.7 + (1.05 - 1.7) * (p.crouch ?? 0)];
  const bodyPts = (p) => {
    const k = 1 + (0.6 - 1) * (p.crouch ?? 0); // 몸 높이 비 (앉으면 1.08 / 1.8)
    return [0.5, 1.1, 1.6].map((z) => [p.x, p.y, p.z + z * k]);
  };
  const brg = (a, b) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
  const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const DEG = Math.PI / 180;
  const landPend = new Map();
  // 같은 팀 섬광과 세열 (2026-11-17): 던진 모든 수류탄을 터질 때까지 따라가, 터진 틱에 던진 사람의 같은 팀마다 서버와 같은 셈 (flashStrength,
  // blastOn) 으로 눈먼 세기와 피해 거리를 잰다
  const G = await import(at("shared/sim/game.js"));
  const GR = await import(at("shared/sim/grenade.js"));
  const W = await import(at("shared/weapons.js"));
  const matePend = new Map();
  const T3 = { gaps: [], cover: { n: 0, hid: 0 }, prefire: { n: 0, ok: 0 }, flank: { n: 0, ok: 0 }, cross: { n: 0, ok: 0 }, frag: { n: 0, hidden: 0 }, land: { n: 0, ok: 0 }, mate: { flash: 0, frag: 0 }, over: 0, wipe: 0, diag: { wipe: [], cross: [], cover: {}, flank: {}, flankWhy: {} } };
  const tally = (o, k) => (o[k] = (o[k] ?? 0) + 1);
  const R0 = [];
  let cur = null;
  let lastRound = 0;
  let matchNo = 0;
  let doneKey = null;
  const win = new Map();
  const idle = new Map();
  let stuck = 0;
  let stand = 0;
  let standRaw = 0;
  let standOld = 0;
  let standGap = 0;
  let standV2 = 0;
  let standSpin = 0;
  const standAt = [];
  let spins = 0;
  const spinAt = [];
  const spinWin = new Map();
  let ticks = 0;
  let botMsMax = 0;
  const botMs = [];
  // 틱마다 (싸움 동안): 쓰러짐, 지점에 든 자리, 15초 무리, 걷는 간격, 엇갈려 쏘기, 엄폐, 미리 겨누기, 돌아 들어가기, 수류탄, 되찾기
  function third(all, m, rt, b) {
    const att = all.filter((s) => s.team === m.attack);
    const def = all.filter((s) => s.team !== m.attack);
    const since = rt - cur.fightAt;
    const planted = m.plantTick !== null;
    for (const s of all)
      if (s.game.health.dead && !cur.deadIds.has(s.id)) (cur.deadIds.add(s.id), cur.deaths.push({ rt, team: s.team, at: [s.game.player.x, s.game.player.y] }));
    // 지점에 처음 든 자리 (공격, 지점마다)
    for (const s of att) {
      if (s.game.health.dead) continue;
      const p = s.game.player;
      for (const site of sites) if (inRect(site.rect, p.x, p.y)) ((cur.entries[site.id] ??= {})[s.id] ??= [p.x, p.y]), (cur.firstSiteIn ??= rt);
    }
    if (att.some((s) => !s.game.health.dead && s.bot?.pc?.seen.some((x) => x.team !== s.team))) cur.contact = true;
    // 15초 무리
    if (since === 900 && !planted && cur.deaths.length === 0) {
      const pts = att.filter((s) => !s.game.health.dead).map((s) => [s.game.player.x, s.game.player.y]);
      const g = pts.map((_, i) => i);
      const find = (i) => (g[i] === i ? i : (g[i] = find(g[i])));
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) if (Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) <= 12) g[find(i)] = find(j);
      cur.roles = new Set(pts.map((_, i) => find(i))).size;
    }
    // 걷는 간격 (첫 맞닥뜨림 전, 0.5초마다)
    if (since % 30 === 0 && !cur.contact && !planted && cur.deaths.length === 0) {
      const live = att.filter((s) => !s.game.health.dead);
      for (const s of live) {
        const p = s.game.player;
        if (Math.hypot(p.vx, p.vy) <= 2) continue;
        const d = Math.min(...live.filter((q) => q !== s).map((q) => Math.hypot(q.game.player.x - p.x, q.game.player.y - p.y)));
        if (Number.isFinite(d)) T3.gaps.push(d);
      }
    }
    // 엇갈려 쏘기 (설치 전 수비, 0.5초마다): 0.5초 넘게 서 있고 목 가운데 25m 안을 20도 안으로 보는 수비의 짝
    if (!planted && since % 30 === 0) {
      const watch = new Map();
      for (const s of def) {
        if (s.game.health.dead) continue;
        const p = s.game.player;
        const st = cur.still.get(s.id);
        const here = [p.x, p.y];
        if (!st || Math.hypot(st.at[0] - p.x, st.at[1] - p.y) > 0.3) cur.still.set(s.id, { at: here, since: rt });
        else if (rt - st.since >= 30)
          for (const c of chokes) if (Math.hypot(c.mid[0] - p.x, c.mid[1] - p.y) < 25 && Math.abs(wrapA(p.yaw - brg(here, c.mid))) < 20 * DEG) (watch.get(c.id) ?? watch.set(c.id, []).get(c.id)).push([s.id, here]);
      }
      for (const [cid, list] of watch)
        for (let i = 0; i < list.length; i++)
          for (let j = i + 1; j < list.length; j++) {
            const key = `${cid}:${Math.min(list[i][0], list[j][0])}:${Math.max(list[i][0], list[j][0])}`;
            if (cur.pairs.has(key)) continue;
            cur.pairs.add(key);
            const mid = chokes.find((c) => c.id === cid).mid;
            const ang = Math.abs(wrapA(brg(mid, list[i][1]) - brg(mid, list[j][1])));
            T3.cross.n++;
            const okC = ang >= 30 * DEG && Math.hypot(list[i][1][0] - list[j][1][0], list[i][1][1] - list[j][1][1]) > 3;
            if (okC) T3.cross.ok++;
            if (T3.diag.cross.length < 200) {
              const a = room.seats.get(list[i][0]).bot?.brain?.mind;
              const b2 = room.seats.get(list[j][0]).bot?.brain?.mind;
              T3.diag.cross.push({ c: cid, ok: okC, ang: +(ang / DEG).toFixed(0), d: +Math.hypot(list[i][1][0] - list[j][1][0], list[i][1][1] - list[j][1][1]).toFixed(1), own: [a?.spot?.choke?.id ?? null, b2?.spot?.choke?.id ?? null], task: [a?.task, b2?.task] });
            }
          }
    }
    // 엄폐물 쓰기와 미리 겨누기 (6틱마다)
    if (since % 6 === 0) {
      if (!planted)
        for (const s of def) {
          if (s.game.health.dead || !s.bot?.pc) continue;
          const foes = s.bot.pc.seen.filter((x) => x.team !== s.team);
          if (!foes.length) continue;
          const e = room.seats.get(foes.reduce((a, c) => (c.dist < a.dist ? c : a)).id);
          if (!e || e.game.health.dead) continue;
          T3.cover.n++;
          const eye = eyeOf(e.game.player);
          const hidC = bodyPts(s.game.player).some((q) => blockedLine(eye, q));
          if (hidC) T3.cover.hid++;
          const mnd = s.bot.brain.mind;
          const atSpot = mnd.spot ? Math.hypot(mnd.spot.at[0] - s.game.player.x, mnd.spot.at[1] - s.game.player.y) < 1 : false;
          const bcs = s.bot.brain.body.cs;
          tally(T3.diag.cover, `${mnd.task}:${atSpot ? "자리" : "밖"}:${(s.game.player.crouch ?? 0) > 0.5 ? "앉음" : "섬"}:${hidC ? "가림" : "트임"}:${bcs ? (bcs.goal ? "옮김" : bcs.sit ? "앉기" : "없음") : "-"}:${Math.round(Math.hypot(e.game.player.x - s.game.player.x, e.game.player.y - s.game.player.y) / 10) * 10}m`);
        }
      if (!planted)
        for (const s of att) {
          if (s.game.health.dead || !s.bot?.pc) continue;
          const p = s.game.player;
          if (s.bot.pc.seen.some((x) => x.team !== s.team) || Math.hypot(p.vx, p.vy) < 1) continue;
          const eye = eyeOf(p);
          for (const c of covers) {
            if (Math.hypot(c.at[0] - p.x, c.at[1] - p.y) > 30) continue;
            const k = `${s.id}:${c.at[0]},${c.at[1]}`;
            const open = !blockedLine(eye, [c.at[0], c.at[1], 1.1]);
            const was = cur.opened.get(k);
            if (was === undefined) cur.opened.set(k, open ? "seen" : "hid");
            else if (was === "hid" && open) {
              cur.opened.set(k, "seen");
              T3.prefire.n++;
              if (Math.abs(wrapA(p.yaw - brg([p.x, p.y], c.at))) < 20 * DEG) T3.prefire.ok++;
            }
          }
        }
    }
    // 돌아 들어가기: 같은 팀 X 가 상대 E 를 보며 쏘는 동안 총소리를 듣고 E 를 보지 않던 Y 가 10초 안에 E 를 처음 본 때 방향 차
    for (const x of all) {
      if (x.game.health.dead || !x.bot?.pc || !x.last?.fire) continue;
      for (const f of x.bot.pc.seen.filter((q) => q.team !== x.team)) cur.engaged.set(`${x.team}:${f.id}`, { by: x.id, rt });
    }
    for (const y of all) {
      if (y.game.health.dead || !y.bot?.pc) continue;
      const heardShot = y.bot.pc.heard.some((h) => h.kind === "shot");
      for (const [k, v] of cur.engaged) {
        const [team, eid] = k.split(":");
        if (team !== y.team || v.by === y.id || rt - v.rt > 0) continue;
        const fk = `${y.id}:${eid}`;
        if (!cur.flank.has(fk) && heardShot && !y.bot.pc.seen.some((q) => q.id === Number(eid))) cur.flank.set(fk, { rt, by: v.by });
      }
    }
    for (const [fk, f] of cur.flank) {
      if (f.done) continue;
      const [yid, eid] = fk.split(":").map(Number);
      const y = room.seats.get(yid);
      const e = room.seats.get(eid);
      const x = room.seats.get(f.by);
      if (!y || !e || !x || y.game.health.dead || e.game.health.dead || rt - f.rt > 600) {
        f.done = true;
        continue;
      }
      if (!y.bot.pc.seen.some((q) => q.id === eid)) f.why = y.bot.brain.mind.flankWhy; // 처음 보기 전 틱의 판단 까닭 (기록용)
      if (y.bot.pc.seen.some((q) => q.id === eid)) {
        f.done = true;
        T3.flank.n++;
        const ep = [e.game.player.x, e.game.player.y];
        const okF = Math.abs(wrapA(brg(ep, [y.game.player.x, y.game.player.y]) - brg(ep, [x.game.player.x, x.game.player.y]))) >= 45 * DEG;
        if (okF) T3.flank.ok++;
        tally(T3.diag.flank, `${y.team === m.attack ? "공격" : "수비"}:${y.bot.brain.mind.task}:${y.bot.brain.mind.flankAt && y.bot.brain.mind.task === "chase" ? "돌기" : "-"}:${okF ? "ok" : "x"}`);
        tally(T3.diag.flankWhy, `${y.team === m.attack ? "공격" : "수비"}:${y.bot.brain.mind.task}:${f.why ?? "?"}:${okF ? "ok" : "x"}`);
      }
    }
    // 던진 수류탄이 겨눈 자리에 떨어진 몫 (2026-11-17): 새로 든 수류탄을 던진 봇 몸이 손을 떠날 때 적은 겨눈 자리와 짝짓고, 목록에서 사라진 틱
    // (터짐) 의 마지막 자리와의 수평 거리를 잰다
    for (const [k, l] of landPend) {
      const s = room.seats.get(l.seat);
      if (s?.game?.grenades?.includes(l.gr)) continue;
      landPend.delete(k);
      T3.land.n++;
      if (Math.hypot(l.gr.x - l.at[0], l.gr.y - l.at[1]) <= 3) T3.land.ok++;
    }
    for (const [k, l] of matePend) {
      if (l.s.game?.grenades?.includes(l.gr)) continue;
      matePend.delete(k);
      const def = W.weaponDef(l.gr.type);
      const pt = [l.gr.x, l.gr.y, l.gr.z];
      for (const v of all) {
        if (v === l.s || v.team !== l.s.team || v.game.health.dead) continue;
        if (def.flash) {
          const aim = G.aimAngles(v.game);
          if (GR.flashStrength(room.boxes, G.eyePosition(v.game.player), G.aimDirection(aim.yaw, aim.pitch), pt, def.flash) >= 0.5) {
            T3.mate.flash++;
            // 눈먼 같은 팀의 그때 (2026-11-20, 봇 헛돎과 섬광 기다리기를 가르려고): 할 일, 의도의 켠 칸, 가는 곳, 알림과 '등져라' 에서 지난 틱, 섬광 쪽과 시선 각, 거리
            if ((T3.diag.mateFlash ??= []).length < 300) {
              const bb = v.bot?.brain;
              const it = bb?.intent ?? {};
              const team = v.bot?.pc?.team ?? [];
              const ago = (k) => { const c = team.filter((x) => x.kind === k && x.from === l.s.id).at(-1); return c ? v.bot.pc.tick - c.tick : null; };
              const p = v.game.player;
              const toPop = Math.atan2(-(pt[0] - p.x), pt[1] - p.y);
              T3.diag.mateFlash.push({ task: bb?.task ?? null, flags: Object.keys(it).filter((k) => it[k] === true), goal: !!it.goal, call: ago("flashCall"), turn: ago("flashTurn"), thrown: ago("flashThrown"), face: +((Math.abs(Math.atan2(Math.sin(aim.yaw - toPop), Math.cos(aim.yaw - toPop))) * 180) / Math.PI).toFixed(0), d: +Math.hypot(pt[0] - p.x, pt[1] - p.y).toFixed(1), thrower: l.s.bot?.brain?.task ?? null });
            }
          }
        }
        if (def.blast && GR.blastOn(room.boxes, G.bodyPoints(v.game.player), pt, def.blast)) T3.mate.frag++;
      }
    }
    // 수류탄 (봇 몸의 수류탄 목록에 새로 든 것 = 던짐)
    for (const s of all) {
      for (const gr of s.game.grenades ?? []) {
        const k = `${s.id}:${gr.id}`;
        if (cur.nadeSeen.has(k)) continue;
        cur.nadeSeen.add(k);
        const p = s.game.player;
        cur.nades.push({ rt, id: s.id, team: s.team, type: gr.type });
        matePend.set(k, { s, gr });
        const lt = s.bot?.brain?.body?.lastThrow;
        if (lt && lt.type === gr.type && s.bot.pc && s.bot.pc.tick - lt.tick <= 10) landPend.set(k, { seat: s.id, gr, at: lt.at });
        if (gr.type === "frag" && s.bot?.pc) {
          T3.frag.n++;
          const pc = s.bot.pc;
          const sees = pc.seen.some((x) => x.team !== s.team);
          const toward = (a) => Math.abs(wrapA(p.yaw - a)) < 20 * DEG;
          const hidden = [...pc.memory.seen.filter((x) => x.team !== s.team).map((x) => brg([p.x, p.y], x.at)), ...[...pc.heard, ...pc.memory.heard].filter((h) => h.kind === "step" || h.kind === "shot").map((h) => h.dir)].some(toward);
          if (!sees && hidden) T3.frag.hidden++;
        }
      }
    }
    // 되찾기: 설치 뒤 폭탄 10m 안에 처음 든 때 (설치된 틱에 산 수비)
    if (planted && b.at) {
      cur.defAtPlant ??= def.filter((s) => !s.game.health.dead).length;
      for (const s of def) if (!s.game.health.dead && !cur.retakeIn.has(s.id) && Math.hypot(s.game.player.x - b.at[0], s.game.player.y - b.at[1]) < 10) cur.retakeIn.set(s.id, rt);
    }
  }
  function endThird(m) {
    // 두 목: 설치된 지점에 공격이 처음 든 자리마다 그 지점의 가장 가까운 목
    if (cur.planted && cur.plantSite) {
      const ent = Object.values(cur.entries[cur.plantSite] ?? {});
      const ids = new Set(ent.map((e) => chokes.filter((c) => c.site === cur.plantSite).reduce((a, c) => (!a || Math.hypot(c.mid[0] - e[0], c.mid[1] - e[1]) < Math.hypot(a.mid[0] - e[0], a.mid[1] - e[1]) ? c : a), null)?.id));
      cur.chokesIn = ids.size;
    }
    // 한꺼번에 쓰러짐: 같은 팀 셋 이상이 180틱 안, 모두 가운데에서 5m 안
    for (const team of ["wolf", "tiger"]) {
      const d = cur.deaths.filter((x) => x.team === team).sort((a, c) => a.rt - c.rt);
      for (let i = 0; i < d.length; ) {
        const win = d.filter((x) => x.rt >= d[i].rt && x.rt <= d[i].rt + 180);
        const cx = win.reduce((a, x) => a + x.at[0], 0) / win.length;
        const cy = win.reduce((a, x) => a + x.at[1], 0) / win.length;
        if (win.length >= 3 && win.every((x) => Math.hypot(x.at[0] - cx, x.at[1] - cy) <= 5)) {
          T3.wipe++;
          if (T3.diag.wipe.length < 300) T3.diag.wipe.push({ side: team === m.attack ? "공격" : "수비", planted: cur.planted && cur.plantRt <= win[0].rt, at: [+cx.toFixed(1), +cy.toFixed(1)], n: win.length, span: win.at(-1).rt - win[0].rt, site: sites.find((q) => inRect(q.rect, cx, cy))?.id ?? null });
          i += win.length;
        } else i++;
      }
    }
    // 목을 넘기 전 연막이나 섬광 (지점에 처음 든 틱 전 8초)
    if (cur.firstSiteIn !== null) cur.nadeCross = cur.nades.some((n) => n.team === m.attack && (n.type === "smoke" || n.type === "flash") && n.rt <= cur.firstSiteIn && n.rt >= cur.firstSiteIn - 480);
    // 한 봇이 한 라운드에 한 종류를 둘 넘게
    const per = {};
    for (const n of cur.nades) per[`${n.id}:${n.type}`] = (per[`${n.id}:${n.type}`] ?? 0) + 1;
    T3.over += Object.values(per).filter((v) => v > 2).length;
    for (const [k, v] of Object.entries(per)) if (v > 2 && (T3.diag.over ?? []).length < 100) T3.diag.over = [...(T3.diag.over ?? []), { k, v, side: cur.nades.find((n) => `${n.id}:${n.type}` === k)?.team === m.attack ? "공격" : "수비", rts: cur.nades.filter((n) => `${n.id}:${n.type}` === k).map((n) => n.rt) }];
    // 되찾기
    if (cur.planted && (cur.defAtPlant ?? 0) >= 2) {
      const t = [...cur.retakeIn.values()].sort((a, c) => a - c);
      if (t.length >= 2) cur.retake = t[1] - t[0] <= 180;
    }
    for (const k of ["deadIds", "entries", "nadeSeen", "pairs", "opened", "still", "flank", "engaged", "retakeIn", "nades", "deaths"]) delete cur[k];
  }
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
    if (!cur || cur.key !== key) cur = { key, attack: m.attack, fightAt: null, planted: false, plantSite: null, inSite: {}, split: null, rotate: null, defuseStarted: false, reason: null, deaths: [], deadIds: new Set(), entries: {}, contact: false, firstSiteIn: null, nades: [], nadeSeen: new Set(), pairs: new Set(), opened: new Map(), still: new Map(), flank: new Map(), engaged: new Map(), retakeIn: new Map(), roles: null };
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
      third(all, m, rt, b);
      // 걸으며 도는 것 (2026-11-20 저자 '움직일 때 막 헛돈다', harness/botfollow.mjs 와 같은 셈): 30틱 동안 1m 넘게 움직이며 시선이 모두 180도 넘게 돈 일
      for (const s of all) {
        if (!s.bot || s.game.health.dead) {
          spinWin.delete(s.id);
          continue;
        }
        let z = spinWin.get(s.id);
        if (!z) spinWin.set(s.id, (z = { pts: [], hold: 0 }));
        z.pts.push([s.game.player.x, s.game.player.y, s.game.player.yaw, s.bot.brain.body.eng ? "E" : s.bot.brain.body.wantSrc ?? "?"]);
        if (z.pts.length > 31) z.pts.shift();
        if (z.hold > 0) {
          z.hold--;
          continue;
        }
        if (z.pts.length === 31) {
          let turn = 0;
          for (let j = 1; j < 31; j++) turn += Math.abs(Math.atan2(Math.sin(z.pts[j][2] - z.pts[j - 1][2]), Math.cos(z.pts[j][2] - z.pts[j - 1][2])));
          if (turn > Math.PI && Math.hypot(z.pts[30][0] - z.pts[0][0], z.pts[30][1] - z.pts[0][1]) > 1) (spins++, (z.hold = 30), spinAt.length < 300 && spinAt.push({ task: s.bot.brain.task, flags: Object.keys(s.bot.brain.intent ?? {}).filter((k) => s.bot.brain.intent[k] === true), pre: !!s.bot.brain.intent?.preaim, src: z.pts.map((q) => q[3]).join(""), yaw: z.pts.filter((q, k) => k % 3 === 0).map((q) => Math.round((q[2] * 180) / Math.PI)) }));
        }
      }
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
          const iv = s.bot.brain.intent ?? {};
          // 목 겨눔이 아닌 틱의 의도 (team_stand 갈래, 2026-11-20): task 와 켜진 깃발, 가는 곳이 있는지
          // 할 일이 있는 기다림 (금 셈, 2026-11-20 둘째 꼴): 목 겨눔, 쏘는 중 (연기에 대고 쏘기 포함), 앞 사람과 간격 기다림, 제 수류탄 준비. 그리고 아직 미끄러지는 틱인지
          const prev = z.pts.at(-1);
          const purpose = iv.holdAim ? "aim" : body.eng ? "eng" : iv.throw ? "throw" : "";
          // 둘째 꼴 (참고로 남김): intent.gap (간격 기다림을 켜 둔 깃발) 도 뺐다
          const purpose2 = purpose || (iv.gap ? "gap" : "");
          const slide = prev ? Math.hypot(p.x - prev[0], p.y - prev[1]) > 0.01 : true;
          z.pts.push([p.x, p.y, p.yaw, iv.holdAim ? 1 : 0, body.eng ? 1 : 0, iv.holdAim ? "" : `${s.bot.brain.task}:${Object.keys(iv).filter((k) => iv[k] === true).join(",")}${iv.goal ? "+goal" : ""}${iv.lookAway ? "+lookAway" : ""}${iv.throw ? "+throw" : ""}${standTags(s.bot.brain, p)}`, purpose, slide, purpose2, (body.gapWait ?? 0) > 0 || (s.bot.brain.intent?.trail ? 1 : 0)]);
          if (z.pts.length > 120) z.pts.shift();
          if (z.hold > 0) z.hold--;
          else if (z.pts.length === 120 && z.pts.every(([x, y]) => Math.hypot(x - z.pts[0][0], y - z.pts[0][1]) < 0.3)) {
            // 처음 셈 (standRaw), 서서 크게 돈 것 (standSpin), 금 셈 (stand: 내내 목 겨눔이거나 내내 쏘는 중이면 뺀다, 2026-11-20)
            standRaw++;
            let turn = 0;
            for (let j = 1; j < 120; j++) turn += Math.abs(Math.atan2(Math.sin(z.pts[j][2] - z.pts[j - 1][2]), Math.cos(z.pts[j][2] - z.pts[j - 1][2])));
            if (turn > Math.PI / 2) standSpin++;
            z.hold = 120;
            // 첫 금 셈 (2026-11-20, 참고로 남김): 내내 목 겨눔이거나 내내 쏘는 중이면 뺀다
            if (!(z.pts.every((q) => q[3]) || z.pts.every((q) => q[4]))) standOld++;
            // 금 셈 (2026-11-20 둘째 꼴): 창 처음의 미끄러지며 멈추는 틱 (할 일이 정해지기 전) 을 지난 모든 틱이 할 일이 있는 기다림이면 뺀다.
            // 첫 꼴은 창이 멈추는 틱부터 시작해, 목 겨눔 때문에 멈춘 창도 그 첫 틱 하나로 남았다 (표본 300 가운데 목 겨눔 119틱에 1틱이 섞인 창 48)
            let k0 = 0;
            while (k0 < 120 && !z.pts[k0][6] && z.pts[k0][7]) k0++;
            const rest = z.pts.slice(k0);
            let k2 = 0;
            while (k2 < 120 && !z.pts[k2][8] && z.pts[k2][7]) k2++;
            const rest2 = z.pts.slice(k2);
            if (!(rest2.length && rest2.every((q) => q[8]))) standV2++;
            if (rest.length && rest.every((q) => q[6])) continue;
            // 남은 창 가운데 간격 때문에 선 틱 (몸의 간격 기다림, 또는 줄지어 걷지 않기로 가는 곳을 비운 틱) 이 있는 창
            if (z.pts.some((q) => q[9])) standGap++;
            (stand++, standAt.length < 300 && standAt.push({ at: [+p.x.toFixed(1), +p.y.toFixed(1)], task: s.bot.brain.task, why: standWhy(s.bot.brain, rt), hold: { share: +(z.pts.filter((q) => q[3]).length / 120).toFixed(2), first: z.pts.findIndex((q) => q[3]), last: 119 - [...z.pts].reverse().findIndex((q) => q[3]), eng: +(z.pts.filter((q) => q[4]).length / 120).toFixed(2), k0, purpose: Object.entries(z.pts.reduce((o, q) => ((o[q[6] || "-"] = (o[q[6] || "-"] ?? 0) + 1), o), {})), off: Object.entries(z.pts.reduce((o, q, k) => (q[3] ? o : ((o[`${k < z.pts.findIndex((u) => u[3]) || z.pts.findIndex((u) => u[3]) < 0 ? "앞" : k > 119 - [...z.pts].reverse().findIndex((u) => u[3]) ? "뒤" : "사이"} ${q[5]}`] = (o[`${k < z.pts.findIndex((u) => u[3]) || z.pts.findIndex((u) => u[3]) < 0 ? "앞" : k > 119 - [...z.pts].reverse().findIndex((u) => u[3]) ? "뒤" : "사이"} ${q[5]}`] ?? 0) + 1), o)), {})) }, keys: [c.forward, c.back, c.left, c.right].map((v) => (v ? 1 : 0)).join(""), near: all.filter((q) => q !== s && !q.game.health.dead && Math.hypot(q.game.player.x - p.x, q.game.player.y - p.y) < 1.2).length }));
          }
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
      endThird(m);
      R0.push(cur);
    }
  }
  botMs.sort((a, b) => a - b);
  botMsMax = botMs.at(-1);
  parentPort.postMessage({ seed, ticks, R: R0, T3, shots, stuck, stand, standOld, standGap, standV2, standRaw, standSpin, standAt, spins, spinAt, tickP99: botMs[Math.floor(botMs.length * 0.99)], tickMax: botMsMax });
}
