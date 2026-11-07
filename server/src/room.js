// 방 하나: 들어온 사람마다 sim 한 판을 들고, 서버의 게임 시계가 틱을 넘길 때마다(stepRoom) 줄 선 입력을 하나씩 넣는다.
// 판정은 모두 여기 sim(shared/sim, 클라이언트와 같은 파일)이 정한다. 클라이언트는 입력만 보낸다 (기획서 3-1).
// 아직 한 판에 한 사람이다. 여럿이 한 판에 들어가는 것은 기획서 3-6.
// 시계와 소켓은 모른다: 실제 서버(main.js)는 실제 시계로, 하네스(harness/simsync.mjs)는 가상 시계로 stepRoom 을 부른다.

import { TICK_RATE } from "../../shared/config.js";
import { createGame, stepGame } from "../../shared/sim/game.js";
import { tickDigest } from "../../shared/sim/digest.js";
import { PROTOCOL, heldInput, neutralInput, readMessage, wireInput } from "../../shared/net/protocol.js";

const MAX_QUEUE = 120; // 줄 선 입력이 이보다 많으면(2초 치) 오래된 것부터 버린다

export function createRoom({ plan, map, seed = 1 }) {
  return { plan, map, seed, tick: 0, nextId: 1, players: new Map() };
}

// 새 연결. send(메시지 객체) 로 그 사람에게 보낸다. 돌려준 id 로 receive, leave 를 부른다
export function join(room, send) {
  const id = room.nextId++;
  room.players.set(id, { id, send, game: null, queue: [], last: null, lastSeq: -1 });
  return id;
}

export function leave(room, id) {
  room.players.delete(id);
}

// 받은 글자 하나. 읽지 못하거나 차례가 틀린 메시지는 버리고 false
export function receive(room, id, text) {
  const p = room.players.get(id);
  const msg = readMessage(text);
  if (!p || !msg) return false;
  if (msg.t === "hello") {
    if (p.game || msg.protocol !== PROTOCOL) {
      p.send({ t: "error", reason: p.game ? "이미 들어왔다" : `규약 판이 다르다 (서버 ${PROTOCOL})` });
      return false;
    }
    const spawn = room.plan.spawns.find((s) => s.id === msg.spawn)?.id ?? room.plan.spawns[0].id;
    // 시드는 서버가 정한다 (퍼짐, 되쏘는 과녁의 난수). 클라이언트도 같은 sim 을 돌릴 수 있게 알려 준다
    const seed = (room.seed + id - 1) >>> 0;
    p.game = createGame(room.plan, seed, spawn);
    p.last = neutralInput(p.game.player.yaw);
    p.send({ t: "welcome", protocol: PROTOCOL, id, map: room.map, seed, spawn, tickRate: TICK_RATE });
    return true;
  }
  if (msg.t === "input") {
    if (!p.game || !Number.isInteger(msg.seq) || msg.seq <= p.lastSeq || !msg.input || typeof msg.input !== "object") return false;
    p.lastSeq = msg.seq;
    p.queue.push({ seq: msg.seq, input: wireInput(msg.input) });
    if (p.queue.length > MAX_QUEUE) p.queue.shift();
    return true;
  }
  return false;
}

// 게임 시계 한 틱: 들어온 사람마다 줄 선 입력 하나(없으면 지난 입력을 들고 간다)로 sim 을 돌리고 결과를 알린다
export function stepRoom(room) {
  for (const p of room.players.values()) {
    if (!p.game) continue;
    const next = p.queue.shift();
    const input = next ? next.input : heldInput(p.last);
    p.last = input;
    const tick = p.game.tick;
    const events = stepGame(p.game, input);
    p.send({ t: "tick", tick, seq: next ? next.seq : null, digest: tickDigest(p.game, events) });
  }
  room.tick += 1;
}
