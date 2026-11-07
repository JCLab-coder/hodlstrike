// 일부러 나쁜 망 (docs/하네스.md 49.3, 50장): 클라이언트와 서버 사이에 서는 TCP 중계. 오가는 바이트 덩어리를 방향마다 정한 만큼
// 붙잡았다가 차례대로 넘긴다. 바이트 단위라 페이지 받기(HTTP)와 웹소켓에 똑같이 걸린다.
//  - delay: 한 방향 지연 (ms). 왕복에는 두 배가 더해진다.
//  - jitter: 덩어리마다 0 ~ jitter ms 를 더한다 (방향마다 따로). 앞 덩어리보다 먼저 나가지 않는다 (TCP 의 차례). 2026-11-07 더함:
//    그 전에는 set({ jitter }) 를 받기만 하고 쓰지 않아, sync.mjs 의 '흔들림 30ms' 판이 처음에 흔들림 없이 돌았다.
//  - cut(): 지금 오가는 연결을 모두 실제로 끊는다 (두 쪽 소켓을 닫는다. 클라이언트와 서버 모두 연결이 닫힌 것을 본다).
//  - refuse(ms): 지금부터 ms 동안 새 연결을 받자마자 닫는다 (끊긴 뒤 망이 바로 돌아오지 않는 때. 다시 붙기가 한 번에 안 된다).
//  - stall(ms): 지금부터 ms 동안 두 방향 모두 아무것도 넘기지 않다가 몰아서 넘긴다 (TCP 위의 끊김은 이렇게 보인다: 잃은 패킷을
//    다시 보내느라 늦게, 몰려서 온다).
// 넘긴 덩어리마다 실제로 붙잡은 시간을 재어 둔다 (Node 타이머는 정한 것보다 조금 늦게 깬다. 페이지가 읽어야 하는 것은 실제로 넣은 값이다).
//
//   const relay = await createRelay({ target: { host: "127.0.0.1", port } });
//   target.tls 에 이름을 주면 서버 쪽은 TLS 로 잇는다 (클라이언트 쪽은 그대로 평문). https 뒤의 서울 게임 서버를 잴 때 (기획서 3-12)
//   relay.set({ delay: 20 }); relay.stall(1500); relay.resetStats(); relay.stats(); await relay.close();

import { connect, createServer } from "node:net";
import { connect as tlsConnect } from "node:tls";

export async function createRelay({ target, host = "127.0.0.1" }) {
  const cfg = { delay: 0, jitter: 0 };
  let stalledUntil = 0;
  let refuseUntil = 0;
  let accepted = 0;
  let refused = 0;
  const pairs = new Set(); // 지금 이어진 [클라이언트, 서버] 소켓
  const lanes = new Set();
  const sockets = new Set();
  const held = { up: [], down: [] }; // 실제로 붙잡은 시간 (ms)
  const late = { up: [], down: [] }; // 넘기기로 한 때보다 늦게 넘긴 시간 (ms). 중계가 도는 스레드가 바빠 정한 흔들림보다 더 흔들린 몫
  const stallLog = [];

  // 한 방향 길: 들어온 덩어리를 줄 세웠다가 때가 되면 내보낸다
  function lane(dir, out) {
    const queue = [];
    let timer = null;
    let lastDue = 0;
    const pump = () => {
      timer = null;
      const now = performance.now();
      while (queue.length) {
        const due = Math.max(queue[0].due, stalledUntil);
        if (due > now) {
          timer = setTimeout(pump, Math.max(0, due - now));
          return;
        }
        const { chunk, at } = queue.shift();
        held[dir].push(now - at);
        late[dir].push(now - due);
        out.write(chunk);
      }
    };
    const l = {
      push(chunk) {
        const at = performance.now();
        lastDue = Math.max(lastDue, at + cfg.delay + Math.random() * cfg.jitter);
        queue.push({ chunk, at, due: lastDue });
        if (!timer) pump();
      },
      kick() {
        if (timer) clearTimeout(timer);
        pump();
      },
    };
    lanes.add(l);
    return l;
  }

  const server = createServer((client) => {
    if (performance.now() < refuseUntil) {
      refused += 1;
      client.destroy();
      return;
    }
    accepted += 1;
    const upstream = target.tls ? tlsConnect({ host: target.host, port: target.port, servername: target.tls }) : connect(target);
    const pair = [client, upstream];
    pairs.add(pair);
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    sockets.add(client).add(upstream);
    const up = lane("up", upstream);
    const down = lane("down", client);
    client.on("data", (c) => up.push(c));
    upstream.on("data", (c) => down.push(c));
    const end = () => {
      pairs.delete(pair);
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
      lanes.delete(up);
      lanes.delete(down);
    };
    client.on("close", end).on("error", end);
    upstream.on("close", end).on("error", end);
  });
  await new Promise((res) => server.listen(0, host, res));

  return {
    port: server.address().port,
    set(next) {
      Object.assign(cfg, next);
    },
    cut() {
      const n = pairs.size;
      for (const [c, u] of [...pairs]) {
        c.destroy();
        u.destroy();
      }
      return n;
    },
    refuse(ms) {
      refuseUntil = Math.max(refuseUntil, performance.now() + ms);
    },
    counts() {
      return { open: pairs.size, accepted, refused };
    },
    stall(ms) {
      const now = performance.now();
      stalledUntil = Math.max(stalledUntil, now + ms);
      stallLog.push({ at: now, ms });
      // 멈춤이 끝나면 밀린 것을 몰아서 넘긴다
      setTimeout(() => lanes.forEach((l) => l.kick()), ms);
    },
    resetStats() {
      held.up.length = 0;
      held.down.length = 0;
      late.up.length = 0;
      late.down.length = 0;
      stallLog.length = 0;
    },
    // 방향마다 넘긴 덩어리 수와 실제로 붙잡은 시간의 평균
    stats() {
      const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
      const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0); // 끊김이 든 판에서도 흔들리지 않는 값
      const lane = (a, l) => ({ n: a.length, meanMs: avg(a), medianMs: median(a), lateMaxMs: l.reduce((m, v) => Math.max(m, v), 0), lateOver10: l.filter((v) => v > 10).length });
      return { up: lane(held.up, late.up), down: lane(held.down, late.down), stalls: [...stallLog] };
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((res) => server.close(res));
    },
  };
}
