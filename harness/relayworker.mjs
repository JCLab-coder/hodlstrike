// 중계(netbad.mjs 의 createRelay)를 저만의 워커 스레드에서 돌린다 (docs/하네스.md 49.7). 위치 동기화 검사(sync.mjs)의 본 스레드는
// 가짜 플레이어 열의 그린 장과 참값을 모으느라 바빠, 같은 스레드의 중계가 정한 때보다 많게는 117ms 늦게 넘겼다 (10ms 넘게 늦은 덩어리
// 151번, 2026-11-07). 그러면 금이 정한 망(왕복 100ms, 흔들림 30ms)보다 나쁜 망을 잰다.
//
//   const relay = await startRelayWorker({ host, port }); relay.set({ delay, jitter }); relay.stall(ms); relay.cut(); relay.refuse(ms);
//   await relay.stats(); await relay.close();

import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

import { createRelay } from "./netbad.mjs";

if (!isMainThread && workerData?.relayWorker) {
  const relay = await createRelay({ target: workerData.target });
  parentPort.postMessage({ t: "ready", port: relay.port });
  parentPort.on("message", async (m) => {
    if (m.t === "set") relay.set(m.cfg);
    else if (m.t === "stall") relay.stall(m.ms);
    else if (m.t === "cut") relay.cut();
    else if (m.t === "refuse") relay.refuse(m.ms);
    else if (m.t === "stats") parentPort.postMessage({ t: "stats", id: m.id, stats: relay.stats() });
    else if (m.t === "close") {
      await relay.close();
      parentPort.postMessage({ t: "closed", id: m.id });
    }
  });
}

export async function startRelayWorker(target) {
  const w = new Worker(new URL(import.meta.url), { workerData: { relayWorker: true, target } });
  const waiting = new Map();
  let nextId = 1;
  let ready;
  const port = new Promise((res) => (ready = res));
  w.on("message", (m) => {
    if (m.t === "ready") ready(m.port);
    else waiting.get(m.id)?.(m), waiting.delete(m.id);
  });
  const ask = (msg) =>
    new Promise((res) => {
      const id = nextId++;
      waiting.set(id, res);
      w.postMessage({ ...msg, id });
    });
  return {
    port: await port,
    set: (cfg) => w.postMessage({ t: "set", cfg }),
    stall: (ms) => w.postMessage({ t: "stall", ms }),
    cut: () => w.postMessage({ t: "cut" }),
    refuse: (ms) => w.postMessage({ t: "refuse", ms }),
    stats: async () => (await ask({ t: "stats" })).stats,
    close: async () => {
      await ask({ t: "close" });
      await w.terminate();
    },
  };
}
