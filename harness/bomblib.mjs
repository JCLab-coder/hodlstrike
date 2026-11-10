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

// 평면도의 칸이 길('.')이나 1층 실내('o')인가. 덩어리('#') 안은 충돌 상자가 없어 서 있을 수는 있어도 바닥 그림이 없고 사람이 올 수 없다
// (2026-11-10 4-5: 구경 검사의 자리가 덩어리 안이라 내려다본 화면에 바닥 대신 하늘빛이 보였다)
export function onPath(plan, x, y) {
  const S = plan.module;
  const H = plan.size[1];
  const ch = plan.layout?.[Math.floor((H - y) / S)]?.[Math.floor(x / S)];
  return ch === "." || ch === "o";
}
// 빈자리이고 길이나 실내인가 (폭탄전 하네스가 자리를 고를 때)
export const isOpen = (plan, boxes, x, y, r) => onPath(plan, x, y) && isFree(boxes, x, y, r);

// 설치 시험 자리: 장터 가운데쯤의 빈자리 P. 그 북쪽 1.1m, 1.7m, 4m 도 비어 있다 (해체하는 사람, 쏘는 사람이 선다)
export function plantSpot(plan, boxes) {
  const [x0, y0, x1, y1] = plan.sites.find((s) => s.id === "market").rect;
  const free = (x, y) => isOpen(plan, boxes, x, y);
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
// delay: { ms, jitter } 이면 들어간 뒤의 메시지를 두 방향 모두 한 방향 ms ± jitter 밀리초 늦게 넘긴다 (가상 시계의 메모리 안 통로,
// 차례는 지킨다. 기획서 4-4 의 지연 아래 대본). 늦음은 틱으로 올림한다
export function createBombSession(R, P, plan, people, { mode = "bomb", seed = 4300, delay = null } = {}) {
  const lobby = R.createLobby({ plan, map: "byeotgol", seed });
  const s = { lobby, t: 0, bots: [], log: [] };
  let rnd = (seed * 2654435761) >>> 0;
  const rand = () => ((rnd = (Math.imul(rnd ^ (rnd >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
  const lag = () => (delay ? Math.ceil(((delay.ms + (rand() * 2 - 1) * delay.jitter) / 1000) * 60) : 0);
  const toServer = []; // { at, me, text }
  const toClient = []; // { at, me, msg }
  const rad = (d) => (d * Math.PI) / 180;
  for (const [k, spec] of people.entries()) {
    const yawDeg = spec.yawDeg ?? Number(spec.spawn?.match(/^at:[^,]+,[^,]+,(.+)$/)?.[1] ?? 0);
    const me = { ...spec, welcome: null, welcomes: [], rounds: [], hits: [], judged: [], blinds: [], spawns: [], snapRts: [], errors: [], seq: 0, seqRt: new Map(), ctrl: { ...NEUTRAL, yaw: rad(yawDeg), pitch: spec.pitch ?? 0 }, once: {}, conn: null, gone: false };
    me.take = (m) => {
      if (m.t === "welcome") (me.welcome = m), me.welcomes.push({ t: s.t, m }), m.round && me.rounds.push(m.round);
      else if (m.t === "round") me.rounds.push(m);
      else if (m.t === "snap") {
        const n = m.applied.length;
        m.applied.forEach((seq, i) => seq != null && me.seqRt.set(seq, m.rt - (n - 1) + i));
        for (const h of m.hits ?? []) me.hits.push(h);
        for (const j of m.judged ?? []) me.judged.push(j);
        for (const b of m.blinds ?? []) me.blinds.push({ rt: m.rt - (n - 1) + b[0], b });
        for (const x of m.spawns ?? []) me.spawns.push(x);
        me.snapRts.push(m.rt);
      } else if (m.t === "error") me.errors.push(m);
    };
    me.joined = false;
    me.connect = () => {
      me.conn = R.connect(lobby, (msg) => {
        const m = JSON.parse(JSON.stringify(msg));
        if (delay && me.joined) toClient.push({ at: Math.max(s.t + lag(), toClient.filter((x) => x.me === me).at(-1)?.at ?? 0), me, m });
        else me.take(m);
      });
    };
    me.connect();
    me.send = (o) => {
      const text = JSON.stringify(o);
      if (delay && me.joined) toServer.push({ at: Math.max(s.t + lag(), toServer.filter((x) => x.me === me).at(-1)?.at ?? 0), me, text });
      else R.receive(lobby, me.conn, text);
    };
    const where = k === 0 ? { create: true, ...(mode ? { mode } : {}) } : { room: s.bots[0].welcome?.room };
    me.send({ t: "hello", protocol: P.PROTOCOL, name: spec.name, team: spec.team, spawn: spec.spawn, ...where });
    me.last = () => me.rounds.at(-1) ?? null;
    me.id = me.welcome?.id;
    me.joined = true;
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
    // 통로: 때가 된 것만 넘긴다
    for (let i = 0; i < toServer.length; ) if (toServer[i].at <= s.t) {
      const x = toServer.splice(i, 1)[0];
      if (!x.me.gone) R.receive(lobby, x.me.conn, x.text);
    } else i++;
    R.stepLobby(lobby);
    s.t += 1;
    for (let i = 0; i < toClient.length; ) if (toClient[i].at <= s.t) {
      const x = toClient.splice(i, 1)[0];
      x.me.take(x.m);
    } else i++;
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
