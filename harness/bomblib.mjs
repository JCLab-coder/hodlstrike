// 폭탄전 검사가 함께 쓰는 자리 고르기 (기획서 4-2, docs/하네스.md 51). 평면도의 충돌 상자로 몸이 들어갈 빈자리를 찾는다.

// 몸(반지름 0.3m 에 여유, 발에서 1.8m)이 들어갈 빈자리인가: 바닥 높이 0 에서 몸과 겹치는 상자가 없다. boxes: buildColliders(평면도)
export function isFree(boxes, x, y, r = 0.45) {
  for (const b of boxes) {
    if (b.zMax <= 0.05 || b.zMin >= 1.8) continue;
    const c = Math.cos(-(b.yaw ?? 0));
    const s = Math.sin(-(b.yaw ?? 0));
    const dx = x - b.cx;
    const dy = y - b.cy;
    if (Math.abs(dx * c - dy * s) < b.hx + r && Math.abs(dx * s + dy * c) < b.hy + r) return false;
  }
  return true;
}

// 설치 시험 자리: 장터 가운데쯤의 빈자리 P. 그 북쪽 1.1m, 1.7m, 4m 도 비어 있다 (해체하는 사람, 쏘는 사람이 선다)
export function plantSpot(plan, boxes) {
  const [x0, y0, x1, y1] = plan.sites.find((s) => s.id === "market").rect;
  const free = (x, y) => isFree(boxes, x, y);
  for (let dx = 0; dx < 8; dx += 0.5)
    for (const sx of [1, -1]) {
      const x = (x0 + x1) / 2 + sx * dx;
      for (let y = y0 + 3; y < y1 - 6; y += 0.5) if (free(x, y) && free(x, y + 4) && free(x, y + 1.1) && free(x, y + 1.7)) return [x, y];
    }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

// 시험 자리 길(harness/testseat.mjs)이 받는 좌표 시작 자리
export const atSpawn = (x, y, yawDeg) => `at:${x.toFixed(2)},${y.toFixed(2)},${yawDeg}`;

// ------------------------------------------------------------ 가상 시계의 폭탄전 방 (기획서 4-3 부터 함께 쓴다)
// R: server/src/lobby.js, P: shared/net/protocol.js. people: [{ name, team, spawn, yawDeg?, pitch? }]. 첫 사람이 방을 연다 (mode bomb, 그 사람이 공격이면 폭탄 주인).
// 사람마다 ctrl(누르고 있는 키와 시점)과 once(한 틱만)를 두고 틱마다 입력 하나를 전선 모양으로 넣는다. 받은 것: rounds, hits, judged,
// blinds, seqRt (입력 번호 → 그 입력을 쓴 방 시각, snap 의 applied 로 셈한다). s.log 는 틱마다 서버 판의 자리 (그 틱을 돈 방 시각 t)
export const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, use: false };
export function createBombSession(R, P, plan, people, { mode = "bomb", seed = 4300 } = {}) {
  const lobby = R.createLobby({ plan, map: "byeotgol", seed });
  const s = { lobby, t: 0, bots: [], log: [] };
  const rad = (d) => (d * Math.PI) / 180;
  for (const [k, spec] of people.entries()) {
    const yawDeg = spec.yawDeg ?? Number(spec.spawn?.match(/^at:[^,]+,[^,]+,(.+)$/)?.[1] ?? 0);
    const me = { ...spec, welcome: null, rounds: [], hits: [], judged: [], blinds: [], errors: [], seq: 0, seqRt: new Map(), ctrl: { ...NEUTRAL, yaw: rad(yawDeg), pitch: spec.pitch ?? 0 }, once: {}, conn: null, gone: false };
    me.conn = R.connect(lobby, (msg) => {
      const m = JSON.parse(JSON.stringify(msg));
      if (m.t === "welcome") (me.welcome = m), m.round && me.rounds.push(m.round);
      else if (m.t === "round") me.rounds.push(m);
      else if (m.t === "snap") {
        const n = m.applied.length;
        m.applied.forEach((seq, i) => seq != null && me.seqRt.set(seq, m.rt - (n - 1) + i));
        for (const h of m.hits ?? []) me.hits.push(h);
        for (const j of m.judged ?? []) me.judged.push(j);
        for (const b of m.blinds ?? []) me.blinds.push({ rt: m.rt - (n - 1) + b[0], b });
      } else if (m.t === "error") me.errors.push(m);
    });
    me.send = (o) => R.receive(lobby, me.conn, JSON.stringify(o));
    const where = k === 0 ? { create: true, ...(mode ? { mode } : {}) } : { room: s.bots[0].welcome?.room };
    me.send({ t: "hello", protocol: P.PROTOCOL, name: spec.name, team: spec.team, spawn: spec.spawn, ...where });
    me.last = () => me.rounds.at(-1) ?? null;
    me.id = me.welcome?.id;
    s.bots.push(me);
    s[spec.name] = me;
  }
  s.room = s.bots[0].welcome ? lobby.rooms.get(s.bots[0].welcome.room) : null;
  s.seat = (me) => s.room?.seats.get(me.welcome?.id);
  s.pos = (me) => {
    const p = s.seat(me)?.game.player;
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  };
  s.hp = (me) => s.seat(me)?.game.health.hp ?? null;
  s.step = () => {
    const sent = {};
    for (const me of s.bots) {
      if (me.gone) continue;
      sent[me.name] = me.seq;
      me.send({ t: "input", seq: me.seq++, input: { ...me.ctrl, ...me.once } });
      me.once = {};
    }
    R.stepLobby(lobby);
    s.t += 1;
    s.log.push({ t: s.t, pos: Object.fromEntries(s.bots.map((b) => [b.name, s.pos(b)])) });
    if (s.log.length > 6000) s.log.shift();
    return sent;
  };
  s.run = (n, stop = () => false) => {
    for (let i = 0; i < n; i++) {
      s.step();
      if (stop()) return true;
    }
    return false;
  };
  s.rtOf = (me, seq) => {
    s.run(6, () => me.seqRt.has(seq));
    return me.seqRt.get(seq) ?? null;
  };
  s.leave = (me) => {
    me.send({ t: "bye" });
    me.gone = true;
  };
  return s;
}
