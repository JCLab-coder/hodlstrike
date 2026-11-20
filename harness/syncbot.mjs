// 위치 동기화 검사(sync.mjs)의 가짜 플레이어 하나. 워커 스레드 하나에서 돈다: 진짜 사람이 저마다 자기 브라우저(힙과 이벤트 루프)를 쓰듯
// 가짜 플레이어도 저마다 따로 돈다. 처음에는 열을 한 스레드에서 돌렸더니 쓰레기 치우기 한 번에 열의 입력이 함께 늦어(하네스 멈칫
// 54 ~ 86ms) 서버가 열 모두에게 같은 때 입력을 들고 갔다 (2026-11-07).
// 하는 일: 서버에 붙어 틱마다 입력을 내 sim 에 먼저 넣고(predict.js) 보내고, snap 으로 맞추고, 다른 사람을 이어 그린다(interp.js).
// 본 스레드로 보내는 것: 들어옴, 서버가 가진 내 자리(snap 마다), 그린 장의 다른 사람 자리(B 노릇일 때, 1초마다 묶어), 끝의 숫자.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { parentPort, workerData } from "node:worker_threads";

import { ROOT_DIR } from "./syncroot.mjs";
import { patchUnlisted } from "./unlisted.mjs";

const { url, where, seed, observer, name, skipMs, pauseMs = 0, pauseEvery = 5000, viewGold, smooth = true, oldBodies = false, badBodies = false } = workerData;
const PLAN = JSON.parse(readFileSync(join(ROOT_DIR, "maps", "byeotgol.json"), "utf8"));
const protocol = await import(join(ROOT_DIR, "shared", "net", "protocol.js"));
const { createInterp } = await import(join(ROOT_DIR, "shared", "net", "interp.js"));
const { createPredictor } = await import(join(ROOT_DIR, "shared", "net", "predict.js"));
const { nearBodies } = await import(join(ROOT_DIR, "shared", "sim", "versus.js"));

function mulberry(s0) {
  let s = s0 >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// 손: 정한 시간마다 누르는 키를 바꾸고 시점을 돌린다 (쏘지는 않는다. 3-6 은 움직임을 본다)
const rand = mulberry(seed);
const held = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false };
let yaw = rand() * 6.28;
let change = 0;
const hands = (tick) => {
  if (tick >= change) {
    for (const k of Object.keys(held)) held[k] = rand() < (k === "forward" ? 0.65 : 0.15);
    change = tick + 30 + Math.floor(rand() * 90);
  }
  yaw += (rand() - 0.5) * 0.06;
  return { ...held, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false, yaw, pitch: 0 };
};

// 내 시점이 튄 거리: 틱마다 보이는 자리(내 판의 몸 + 맞춤을 나누는 덧값 viewOffset)가 움직인 것에서, 입력으로 간 거리(내 판의 몸이
// 움직인 것에서 그 사이 맞춤으로 옮겨진 양을 뺀 것)를 뺀 크기. 맞춤을 한 장에 다 옮기면 옮겨진 양이 그대로 튄 거리다
const view = { prevPos: null, prevShown: null, delta: [0, 0, 0], frames: 0, over: 0, worst: 0, worstAt: null };
function viewStep() {
  const p = st.pred.game.player;
  const off = st.pred.viewOffset?.() ?? [0, 0, 0];
  const pos = [p.x, p.y, p.z];
  const shown = [p.x + off[0], p.y + off[1], p.z + off[2]];
  if (view.prevPos && st.counting && performance.now() - st.start >= skipMs && !st.pred.game.health.dead) {
    const j = Math.hypot(...[0, 1, 2].map((k) => shown[k] - view.prevShown[k] - (pos[k] - view.prevPos[k] - view.delta[k])));
    view.frames += 1;
    if (j > viewGold) view.over += 1;
    if (j > view.worst) (view.worst = j), (view.worstAt = +((performance.now() - st.start) / 1000).toFixed(2));
  }
  view.prevPos = pos;
  view.prevShown = shown;
  view.delta = [0, 0, 0];
}
// 일부러 멈추기 (--pause-client-ms): 이 스레드를 통째로 막는다 (탭 바꾸기나 GC 로 브라우저가 멈춘 것처럼. 그동안 입력도 받기도 없다)
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const pauses = [];
const depthAtPause = []; // 멈추기 바로 전 서버에 줄 선 내 입력 수 (보낸 번호 - 서버가 쓴 번호)

// 맞춤을 까닭으로 가른다 (기획서 3-6, 2026-11-07 왕복 100ms 줄을 가름): 멈춤 탓 (서버가 지난 입력으로 돈 snap 이고, 이 가짜 플레이어의
// 입력 펌프가 25ms 넘게 멈춘 것이 그 snap 을 받기 STALL_WINDOW_MS 안에 끝났다), 몸 닿음 탓 (맞춤의 까닭이 contact), 맞음 탓 (hurt),
// 그 밖. 400ms 는 왕복 100ms, 두 방향 흔들림 60ms, 입력 버퍼 두 틱, snap 간격 두 틱에 여유를 둔 것
const STALL_WINDOW_MS = 400;
const st = { pred: null, view: createInterp(), counting: false, fixes: 0, fixWithHold: 0, fixStall: 0, fixContact: 0, fixHurt: 0, fixOther: 0, lastStallEnd: -Infinity, held: 0, heldAt: [], fixAt: [], stalls: [], started: false, buckets: new Map(), start: 0, frames: [] };
// 서버 입력 늦춤 (기획서 5-9 (나) 둘째 판, 2026-11-20): 입력을 보낸 때부터 그 번호가 든 snap 을 받은 때까지 (ms). 버려진 번호는 건너뛴다
st.sentAt = new Map();
st.delays = [];
const lag = monitorEventLoopDelay({ resolution: 5 });
patchUnlisted(); // 서울 판이면 하네스 열쇠를 hello 에 (harness/unlisted.mjs, 열쇠는 환경으로 물려받는다)
const ws = new WebSocket(url);
ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name, ...where }));
ws.onerror = () => {};
ws.onmessage = (e) => {
  const now = performance.now();
  if (st.counting) {
    const k = Math.floor((now - st.start) / 1000);
    st.buckets.set(k, (st.buckets.get(k) ?? 0) + e.data.length);
  }
  const msg = JSON.parse(e.data);
  if (msg.t === "welcome" && !st.pred) {
    st.pred = createPredictor({ plan: PLAN, welcome: msg, smooth });
    parentPort.postMessage({ t: "welcome", id: msg.id, room: msg.room });
  } else if (msg.t === "error") parentPort.postMessage({ t: "error", code: msg.code });
  else if (msg.t === "snap" && st.pred) {
    // 쉰 틱 (snap 의 rest) 은 들고 간 틱이 아니다. 두 번 쓴 틱의 둘째 (extra) 도 쓴 입력 번호 (기획서 5-9 (나) 둘째 판)
    const restSet = new Set(msg.rest ?? []);
    const nulls = (msg.applied ?? []).filter((v, k) => v == null && !restSet.has(k)).length;
    if (st.counting) st.rested = (st.rested ?? 0) + restSet.size;
    const used = (msg.applied ?? []).flatMap((v, k) => [v, ...(msg.extra ?? []).filter(([at]) => at === k).map(([, q]) => q)]);
    for (const v of used) if (v != null) st.lastApplied = v;
    for (const v of used) {
      if (typeof v !== "number") continue;
      for (const [k, t] of st.sentAt) {
        if (k > v) break;
        if (k === v) st.delays.push(+(now - t).toFixed(1));
        st.sentAt.delete(k);
      }
    }
    if (st.started && nulls && st.counting) (st.held += nulls), st.heldAt.length < 50 && st.heldAt.push([+((now - st.start) / 1000).toFixed(2), msg.rt, nulls]);
    if (used.some((v) => v != null)) st.started = true;
    const r = st.pred.onSnap(msg);
    for (let k = 0; k < 3; k++) view.delta[k] += r.delta[k];
    if (r.corrected && st.counting) {
      st.fixes += 1;
      if (nulls) st.fixWithHold += 1;
      if (st.fixAt.length < 50) st.fixAt.push([Date.now(), msg.rt, nulls, r.cause ?? null]); // 맞춤의 벽시계 (서버 1초 기록의 느린 틱 사이와 맞춘다, 기획서 5-9)
      if (r.cause === "held" && now - st.lastStallEnd <= STALL_WINDOW_MS) st.fixStall += 1;
      else if (r.cause === "contact") st.fixContact += 1;
      else if (r.cause === "hurt") st.fixHurt += 1;
      else st.fixOther += 1;
    }
    parentPort.postMessage({ t: "truth", list: r.truth.map(([rt, p]) => [rt, p.x, p.y, p.z, p.dead ? 1 : 0]) });
    st.view.push(msg, now);
    st.latest = (msg.others ?? []).map(protocol.decodeOther);
  }
};

let seq = 0;
let ticks = 0;
let pump = null;
let frameTimer = null;
let pauseTimer = null;
let flushTimer = null;
parentPort.on("message", (m) => {
  if (m.t === "go") {
    st.start = performance.now();
    st.counting = true;
    lag.enable();
    let last = performance.now();
    pump = setInterval(() => {
      const t = performance.now();
      if (t - last > 25) {
        st.lastStallEnd = t;
        st.stallCount = (st.stallCount ?? 0) + 1;
        // 셋째 칸은 그 기계의 벽시계 (멈춤이 그 기계의 매 분 정각에 몰리는지 가른다, docs/하네스.md 49.10)
        if (st.stalls.length < 50) st.stalls.push([+((t - st.start) / 1000).toFixed(2), +(t - last).toFixed(1), Date.now()]);
      }
      last = t;
      const due = Math.floor(((performance.now() - st.start) / 1000) * 60);
      while (ticks < due) {
        ticks += 1;
        if (!st.pred || ws.readyState !== WebSocket.OPEN) continue;
        const input = hands(ticks);
        // 브라우저와 같이 (기획서 5-9 의 (나)): 지금 그릴 장을 이어 그려 그 방 시각을 vt 로 싣고, 내 몸을 막는 몸도 그 장의 자리로.
        // oldBodies: 옛 화면 (받은 가장 새 snap 의 자리로 막고 vt 없음, 고치기 전). badBodies: 일부러 틀린 판 (그린 장보다 두 틱 앞의 자리로 막는다)
        const now = performance.now();
        const s = oldBodies ? null : st.view.sample(now);
        const b = oldBodies ? st.latest ?? [] : badBodies ? [...(st.view.sample(now - 2000 / 60)?.others.values() ?? [])] : s ? [...s.others.values()] : [];
        st.pred.local(seq, input, nearBodies(st.pred.game.player, b));
        viewStep();
        ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input), ...(s ? { vt: s.at } : {}) }));
        if (st.counting) st.sentAt.set(seq, performance.now()); // 서버 입력 늦춤 (기획서 5-9 (나) 둘째 판)
        seq += 1;
      }
    }, 4);
    if (pauseMs > 0)
      pauseTimer = setInterval(() => {
        const t = performance.now();
        depthAtPause.push(seq - 1 - (st.lastApplied ?? -1));
        Atomics.wait(sleeper, 0, 0, pauseMs);
        pauses.push([+((t - st.start) / 1000).toFixed(2), +(performance.now() - t).toFixed(1)]);
      }, pauseEvery);
    // B 노릇: 1/60초마다 그리는 때의 다른 사람 자리 [방 시각, id, x, y, z, 쓰러짐, 다시 태어난 수]
    if (observer) {
      frameTimer = setInterval(() => {
        const now = performance.now();
        if (now - st.start < skipMs) return;
        const s = st.view.sample(now);
        if (!s) return;
        const f = [s.rt];
        for (const o of s.others.values()) f.push(o.id, o.x, o.y, o.z, o.dead ? 1 : 0, o.life);
        st.frames.push(f);
      }, 1000 / 60);
      flushTimer = setInterval(() => parentPort.postMessage({ t: "frames", list: st.frames.splice(0) }), 1000);
    }
  }
  if (m.t === "stop") {
    // 입력을 멈춘다. 이 뒤의 맞춤은 세지 않는다 (놀이가 끝나 입력이 끊긴 뒤 서버가 들고 간 틱)
    st.counting = false;
    lag.disable();
    clearInterval(pump);
    clearInterval(frameTimer);
    clearInterval(pauseTimer);
    clearInterval(flushTimer);
    parentPort.postMessage({ t: "frames", list: st.frames.splice(0) });
    const kb = [...st.buckets.entries()].filter(([k]) => k * 1000 >= skipMs).map(([, v]) => v / 1024);
    parentPort.postMessage({ t: "done", rested: st.rested ?? 0, delays: st.delays, fixes: st.fixes, fixWithHold: st.fixWithHold, fixStall: st.fixStall, fixContact: st.fixContact, fixHurt: st.fixHurt, fixOther: st.fixOther, stallCount: st.stallCount ?? 0, held: st.held, peakKB: Math.max(0, ...kb), serverMismatch: st.pred?.stats.serverMismatch ?? null, simDiverged: st.pred?.stats.simDiverged ?? null, heldFixes: st.pred?.stats.heldFixes ?? null, view: { frames: view.frames, over: view.over, worst: view.worst, worstAt: view.worstAt }, pauses: pauses.length, depthAtPause, pauseLongest: Math.max(0, ...pauses.map((q) => q[1])), rebuilds: st.pred?.stats.rebuilds ?? null, heldAt: st.heldAt, fixAt: st.fixAt, stalls: st.stalls, lagMaxMs: +(lag.max / 1e6).toFixed(1) });
    setTimeout(() => {
      ws.close();
      process.exit(0);
    }, 300);
  }
});
