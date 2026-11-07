// 일부러 나쁜 망 (docs/하네스.md 49.3, 50장): 클라이언트와 서버 사이에 서는 TCP 중계. 오가는 바이트 덩어리를 방향마다 정한 만큼
// 붙잡았다가 차례대로 넘긴다. 바이트 단위라 페이지 받기(HTTP)와 웹소켓에 똑같이 걸린다.
//  - delay: 한 방향 지연 (ms). 왕복에는 두 배가 더해진다.
//  - stall(ms): 지금부터 ms 동안 두 방향 모두 아무것도 넘기지 않다가 몰아서 넘긴다 (TCP 위의 끊김은 이렇게 보인다: 잃은 패킷을
//    다시 보내느라 늦게, 몰려서 온다).
// 넘긴 덩어리마다 실제로 붙잡은 시간을 재어 둔다 (Node 타이머는 정한 것보다 조금 늦게 깬다. 페이지가 읽어야 하는 것은 실제로 넣은 값이다).
//
//   const relay = await createRelay({ target: { host: "127.0.0.1", port } });
//   relay.set({ delay: 20 }); relay.stall(1500); relay.resetStats(); relay.stats(); await relay.close();

import { connect, createServer } from "node:net";

export async function createRelay({ target, host = "127.0.0.1" }) {
  const cfg = { delay: 0 };
  let stalledUntil = 0;
  const lanes = new Set();
  const sockets = new Set();
  const held = { up: [], down: [] }; // 실제로 붙잡은 시간 (ms)
  const stallLog = [];

  // 한 방향 길: 들어온 덩어리를 줄 세웠다가 때가 되면 내보낸다
  function lane(dir, out) {
    const queue = [];
    let timer = null;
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
        out.write(chunk);
      }
    };
    const l = {
      push(chunk) {
        const at = performance.now();
        queue.push({ chunk, at, due: at + cfg.delay });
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
    const upstream = connect(target);
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    sockets.add(client).add(upstream);
    const up = lane("up", upstream);
    const down = lane("down", client);
    client.on("data", (c) => up.push(c));
    upstream.on("data", (c) => down.push(c));
    const end = () => {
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
      stallLog.length = 0;
    },
    // 방향마다 넘긴 덩어리 수와 실제로 붙잡은 시간의 평균
    stats() {
      const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
      const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0); // 끊김이 든 판에서도 흔들리지 않는 값
      const lane = (a) => ({ n: a.length, meanMs: avg(a), medianMs: median(a) });
      return { up: lane(held.up), down: lane(held.down), stalls: [...stallLog] };
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((res) => server.close(res));
    },
  };
}
