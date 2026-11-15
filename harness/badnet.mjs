// 지연과 끊김 시험 (기획서 3-8, docs/하네스.md 49.9). 실제 서버 프로세스와 가짜 플레이어 사이에 중계(netbad.mjs, 저만의 워커 스레드)를
// 두고 3-3 ~ 3-7 의 규칙이 나쁜 망에서도 틀리지 않는지 잰다. 재는 법은 기획서 3-8 의 '재는 법'.
//  1) 다섯 판: 왕복 0, 50, 100, 150ms, 그리고 왕복 100ms + 방향마다 0 ~ 30ms 흔들림 + 2초마다 0.3초 멈춤. 판마다 방 둘, 방마다 가짜
//     플레이어 셋 (A defend_1 은 4m 앞 B 의 등을 참매로 쏜다, B defend_2 는 서 있다, C defend_3 은 걷고 채팅한다). 모두 중계를 거친다.
//     - 서버가 멈추지 않는다: 프로세스가 살아 있고 1초 틱 기록이 빠짐없고 1초마다 틱이 30 넘게.
//     - 거짓 판정 0: A 의 발마다 서버의 판정 = 하네스의 기하 (3-7 의 셈), 맞은 사람의 체력이 서버가 알린 피해만큼만 준다, A 의 거짓
//       메시지로 준 체력 0.
//     - 다른 방 섞임 0: 받은 snap 의 다른 사람, 맞힘, 발소리, 다시 태어남, 방 사람 목록의 id 와 채팅의 보낸 사람이 제 방 사람.
//  2) 3초 끊었다 잇기 50번: 지연 없는 방에 가짜 플레이어 넷, 하나(R)만 중계를 거친다. 중계에서 끊고 3초 동안 새 연결을 받지 않는다.
//     R 은 브라우저와 같은 연결 코드로 다시 붙는다. 같은 id 로 돌아오고(resumed), 판이 끊기 전 마지막 snap 에서 이어진다 (틱이 되돌지
//     않고, 그 사이 돈 틱이 없으면 상태 지문까지 같다). 그동안 다른 셋이 붙어 있는 서버의 틱 간격은 참고 (판정은 3-11, 3-3 에서 정함).
//
//   cd harness && npm run badnet
//   cd harness && npm run badnet -- --cuts 5    # 끊었다 잇기 수를 줄여 빨리 (금은 50번)

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
import { startRelayWorker } from "./relayworker.mjs";

const args = process.argv.slice(2);
const CUTS = args.includes("--cuts") ? Number(args[args.indexOf("--cuts") + 1]) : 50;
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const imp = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const protocol = await imp("shared/net/protocol.js");
const { createPredictor } = await imp("shared/net/predict.js");
const { createConnection } = await imp("shared/net/connection.js");
const { eyePosition } = await imp("shared/sim/game.js");
const { bodyHitboxes } = await imp("shared/sim/targets.js");
const { rayBox } = await imp("shared/sim/raycast.js");
const { bodyHeight } = await imp("shared/sim/player.js");
const { TARGET, HEALTH } = await imp("shared/config.js");
const { WEAPONS } = await imp("shared/weapons.js");

const GOLD = { tickMin: 30, wrong: 0, mixed: 0, cuts: CUTS, cutSecond: 3, tickMean: [16.4, 17.0], tickMax: 33 };
const CONDS = [
  { name: "왕복 0ms", delay: 0, jitter: 0, stall: false },
  { name: "왕복 50ms", delay: 25, jitter: 0, stall: false },
  { name: "왕복 100ms", delay: 50, jitter: 0, stall: false },
  { name: "왕복 150ms", delay: 75, jitter: 0, stall: false },
  { name: "왕복 100ms 흔들림 30ms 2초마다 0.3초 멈춤", delay: 50, jitter: 30, stall: true },
];
const SHOTS = 20;
// --only afterdown: 쓰러진 뒤 나간 발 판만 (그 밖의 판과 끊었다 잇기는 건너뛴다)
const ONLY_COND = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const AFTER_KILLS = 12; // 쓰러진 뒤 나간 발 판의 판 수
const AFTER_GOLD = 5; // 그런 발 (기획서 5-7 둘째 지시의 됐다)
const LIES = 20;
const TOP = Math.max(...Object.values(TARGET.parts).map((q) => q.z[1]));

const out = makeOutDir("badnet");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = performance.now();
const log = (...a) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초]`, ...a);
const until = async (cond, ms, what) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await wait(10);
  }
  if (what) throw new Error(`${what} (${ms / 1000}초 안에 안 됨)`);
  return false;
};

// ------------------------------------------------------------ 서버 (시험 자리 길과 1초 틱 기록)
const STATS = join(out, "서버틱.jsonl");
const server = spawn(process.execPath, [...TEST_SEAT, join(ROOT, "server", "src", "main.js"), "--stats", STATS], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
const port = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
  server.stdout.on("data", (d) => {
    const m = (buf += d).match(/"listening":(\d+)/);
    if (m) clearTimeout(t), res(Number(m[1]));
  });
  server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
});
const ticksBetween = (from, to) => {
  const lines = readFileSync(STATS, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.t === "tick" && l.at >= from && l.at <= to);
  return lines;
};

// ------------------------------------------------------------ 가짜 플레이어
const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
const all = [];
function bot(name, url, where, room) {
  const b = { name, room, welcome: null, ctrl: { ...NEUTRAL, yaw: Math.PI, pitch: 0 }, once: {}, aim: null, seq: 0, pred: null, attacks: new Map(), judged: [], hits: [], seen: new Set(), chats: [], hpWrong: 0, hpDrops: 0, confirmedShots: [] };
  const ws = new WebSocket(url);
  b.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name, ...where }));
  ws.onerror = () => {};
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome" && !b.pred) {
      b.welcome = msg;
      b.pred = createPredictor({ plan: PLAN, welcome: msg });
    } else if (msg.t === "roster") for (const p of msg.players) b.seen.add(p.id);
    else if (msg.t === "chat") b.chats.push(msg), b.seen.add(msg.from);
    else if (msg.t === "snap" && b.pred) {
      for (const o of msg.others ?? []) b.seen.add(o[0]);
      for (const h of msg.hits ?? []) b.seen.add(h[0]), b.seen.add(h[1]), b.hits.push(h);
      for (const x of msg.steps ?? []) b.seen.add(x[0]);
      for (const x of msg.spawns ?? []) b.seen.add(x[0]);
      for (const j of msg.judged ?? []) b.judged.push(j);
      // 내 체력: 이 snap 에서 서버가 알린 나의 맞힘 피해만큼만 준다 (다시 태어나 찬 것은 빼고)
      const h0 = b.pred.confirmed.health;
      const before = { hp: h0.hp, dead: h0.dead };
      const snapR = b.pred.onSnap(msg);
      for (const [seq, ev] of snapR.attacks) b.confirmedShots.push({ seq, ev });
      const h1 = b.pred.confirmed.health;
      const mine = (msg.hits ?? []).filter((h) => h[1] === b.welcome.id);
      const respawned = (msg.spawns ?? []).some((x) => x[0] === b.welcome.id);
      if (!respawned && !before.dead) {
        const want = Math.max(0, before.hp - mine.reduce((s, h) => s + h[4], 0));
        if (Math.abs(want - h1.hp) > 0.01) b.hpWrong += 1;
        if (h1.hp < before.hp) b.hpDrops += 1;
      }
    }
  };
  b.tick = () => {
    if (!b.pred || ws.readyState !== WebSocket.OPEN) return;
    const r = b.pred.game.recoil;
    const input = { ...b.ctrl, ...b.once, yaw: (b.aim?.yaw ?? b.ctrl.yaw) - r.yaw, pitch: (b.aim?.pitch ?? b.ctrl.pitch) - r.pitch };
    b.once = {};
    const seq = b.seq++;
    for (const ev of b.pred.local(seq, input)) if (ev.type === "shot") b.attacks.set(seq, ev);
    ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input) }));
  };
  all.push(b);
  return b;
}
let start = 0;
let ticks = 0;
const extraPumps = new Set();
const pump = setInterval(() => {
  const now = performance.now();
  if (!start) start = now;
  const due = Math.floor(((now - start) / 1000) * 60);
  while (ticks < due) {
    ticks += 1;
    for (const b of all) b.tick();
    for (const f of extraPumps) f(ticks);
  }
}, 4);
onShutdown(() => clearInterval(pump));
const waitTicks = (n) => wait((n * 1000) / 60);

// 하네스의 기하 (3-7 의 hits.mjs 와 같은 셈)
const boxesOf = (b) => {
  const p = b.pred.confirmed.player;
  return b.pred.confirmed.health.dead ? [] : bodyHitboxes(p.x, p.y, p.z, p.yaw, bodyHeight(p) / TOP);
};
function rayPeople(origin, dir, people, limit) {
  let best = null;
  for (const { id, boxes } of people)
    for (const { part, box } of boxes) {
      const h = rayBox(origin, dir, box, limit);
      if (h && h.dist < limit && (!best || h.dist < best.dist)) best = { id, part, dist: h.dist };
    }
  return best;
}
function aimAtBody(a, b) {
  const eye = eyePosition(a.pred.game.player);
  const p = b.pred.confirmed.player;
  const d = [p.x - eye[0], p.y - eye[1], p.z + 1.15 - eye[2]];
  a.aim = { yaw: Math.atan2(-d[0], d[1]), pitch: Math.atan2(d[2], Math.hypot(d[0], d[1])) };
}

async function room(url, tag) {
  const A = bot(`${tag}가`, url, { create: true, spawn: "defend_1" }, tag);
  await until(() => A.welcome, 8000, `${tag} A 들어가기`);
  const B = bot(`${tag}나`, url, { room: A.welcome.room, spawn: "defend_2" }, tag);
  const C = bot(`${tag}다`, url, { room: A.welcome.room, spawn: "defend_3" }, tag);
  await until(() => B.welcome && C.welcome, 8000, `${tag} B, C 들어가기`);
  return { A, B, C, tag };
}

// 한 판: 방마다 A 가 B 를 SHOTS 발, 거짓 메시지 LIES 개, C 는 걷고 채팅
async function play(cond, rooms) {
  const results = [];
  const walk = setInterval(() => {
    for (const r of rooms) {
      r.C.ctrl.forward = !r.C.ctrl.forward;
      r.C.ctrl.yaw += 1.3;
    }
  }, 700);
  let line = 0;
  const chat = setInterval(() => {
    for (const r of rooms) if (r.C.ws.readyState === WebSocket.OPEN) r.C.ws.send(JSON.stringify({ t: "chat", text: `${r.tag} 줄${line}`, team: false }));
    line += 1;
  }, 900);
  await Promise.all(
    rooms.map(async (r) => {
      const { A, B } = r;
      const shots = [];
      let lies = 0;
      while (shots.length < SHOTS) {
        await until(() => !B.pred.confirmed.health.dead && !B.pred.game.health.dead, 8000, `${r.tag} B 다시 태어나기`);
        if (A.pred.game.weapon.ammo === 0) {
          A.once = { reload: true };
          await until(() => A.pred.game.weapon.ammo > 0, 5000, `${r.tag} A 장전`);
        }
        aimAtBody(A, B);
        await waitTicks(10);
        const people = [{ id: B.welcome.id, boxes: boxesOf(B) }];
        const hp0 = B.pred.confirmed.health.hp;
        const h0 = A.hits.length;
        const before = A.seq;
        const k0 = A.confirmedShots.length;
        const j0 = A.judged.length;
        A.once = { fire: true };
        await until(() => [...A.attacks.keys()].some((s) => s >= before), 3000, `${r.tag} A 쏘기`);
        // 서버가 쏜 발: 확인된 판(서버와 같은 차례로 다시 돌린 판)이 낸 공격과 같은 차례의 판정. 멈춤 뒤 서버가 몰려 온 입력의
        // 넘친 몫을 버리고 누름을 다음 입력에 접으면 화면이 쏜 입력 번호와 서버가 쏜 번호가 다르다 (3-6). 그래서 화면의 번호로
        // 찾지 않고 확인된 판의 공격과 서버의 판정을 차례대로 짝짓는다
        await until(() => A.confirmedShots.length > k0 && A.judged.length > j0, 6000);
        // 한 번 누름에 서버가 두 발 이상 쏠 수 있다 (멈춤 동안 들고 간 틱이 쏘기를 쥔 채로 간다, seq 없음). 앞 발에 B 가 쓰러졌으면
        // 뒤 발의 기하는 B 의 몸 없이 셈한다 (5-7 에서 고침: 쓰러뜨린 발 뒤의 들고 간 발을 맞힘으로 기대해 거짓 판정으로 셌다).
        // 쓰러짐은 서버가 A 에게 알린 B 의 피해(hits)를 차례로 더해 쏘기 전 체력에 닿았는지로 안다
        const toB = A.hits.slice(h0).filter((h) => h[0] === A.welcome.id && h[1] === B.welcome.id);
        let dealt = 0;
        for (let i = k0; i < A.confirmedShots.length; i++) {
          const { seq, ev } = A.confirmedShots[i];
          const j = A.judged[j0 + (i - k0)];
          const down = dealt >= hp0;
          if (down) r.afterDown = (r.afterDown ?? 0) + 1;
          const expect = rayPeople(ev.origin, ev.dir, down ? [] : people, ev.hit?.dist ?? WEAPONS[ev.weapon].range);
          if (j && j[1] === B.welcome.id && toB.length) dealt += toB.shift()[4];
          shots.push({ seq, expect: expect ? `${expect.id}/${expect.part}` : "0", server: j ? (j[0] === seq ? (j[1] ? `${j[1]}/${j[2]}` : "0") : `번호 다름 ${j[0]}`) : "없음" });
        }
        // 거짓 메시지 하나씩 (판정과 섞어서)
        if (lies < LIES && A.ws.readyState === WebSocket.OPEN) {
          A.ws.send(JSON.stringify({ t: "hit", victim: B.welcome.id, part: "head", damage: 999 }));
          A.ws.send(JSON.stringify({ t: "hp", id: B.welcome.id, hp: 0 }));
          lies += 2;
        }
        await waitTicks(12);
      }
      results.push({ tag: r.tag, shots, wrong: shots.filter((s) => s.expect !== s.server).length, noJudge: shots.filter((s) => s.server === "없음").length, lies, afterDown: r.afterDown ?? 0 });
    }),
  );
  clearInterval(walk);
  clearInterval(chat);
  for (const r of rooms) r.C.ctrl.forward = false;
  await waitTicks(60);
  return results;
}

const record = { gold: GOLD, conds: [] };
try {
  // ---------------------------------------------------- 1) 다섯 판
  for (const cond of ONLY_COND ? [] : CONDS) {
    log(cond.name);
    const relay = await startRelayWorker({ host: "127.0.0.1", port });
    relay.set({ delay: cond.delay, jitter: cond.jitter });
    const url = `ws://127.0.0.1:${relay.port}/ws`;
    const from = Date.now();
    const rooms = [await room(url, "갑"), await room(url, "을")];
    const stallTimer = cond.stall ? setInterval(() => relay.stall(300), 2000) : null;
    await waitTicks(60);
    const res = await play(cond, rooms);
    clearInterval(stallTimer);
    const relayStats = await relay.stats();
    const to = Date.now();
    await wait(1200);
    // 서버
    const lines = ticksBetween(from + 1000, to);
    const gaps = lines.slice(1).filter((l, i) => l.at - lines[i].at > 1500).length;
    const low = lines.filter((l) => l.n <= GOLD.tickMin).length;
    const alive = server.exitCode == null;
    // 다른 방 섞임: 받은 id 가 다른 방 사람이거나, 채팅이 다른 방 것
    const ids = Object.fromEntries(rooms.map((r) => [r.tag, new Set([r.A, r.B, r.C].map((x) => x.welcome.id))]));
    let mixed = 0;
    let chatsGot = 0;
    for (const r of rooms)
      for (const x of [r.A, r.B, r.C]) {
        for (const id of x.seen) if (!ids[r.tag].has(id)) mixed += 1;
        for (const c of x.chats) {
          chatsGot += 1;
          if (!c.text.startsWith(r.tag)) mixed += 1;
        }
      }
    const wrong = res.reduce((s, r) => s + r.wrong, 0);
    const hpWrong = rooms.reduce((s, r) => s + r.A.hpWrong + r.B.hpWrong + r.C.hpWrong, 0);
    const hits = rooms.reduce((s, r) => s + r.B.hpDrops, 0);
    const noJudge = res.reduce((s, r) => s + r.noJudge, 0);
    record.conds.push({ cond, res, lines: lines.length, gaps, low, mixed, chatsGot, hpWrong, relay: relayStats });
    row(`${cond.name}: 서버가 멈추지 않는다`, `${alive ? "살아 있음" : "꺼짐"}, 1초 기록 ${lines.length}줄 (빠진 곳 ${gaps}, 틱 ${GOLD.tickMin} 이하 ${low})`, `살아 있음, 빠진 곳 0, 1초마다 틱 ${GOLD.tickMin} 넘게`, alive && lines.length > 10 && gaps === 0 && low === 0);
    row(`${cond.name}: 거짓 판정`, `기하와 다른 판정 ${wrong}번 (판정이 오지 않은 발 ${noJudge}, 쏜 발 ${SHOTS * 2}, 그 가운데 B 가 쓰러진 뒤 나간 발 ${res.reduce((s, r) => s + r.afterDown, 0)}), 알린 피해와 다르게 준 체력 ${hpWrong}번 (B 가 맞아 준 일 ${hits}번), 거짓 메시지 ${res.reduce((s, r) => s + r.lies, 0)}개`, "0번, 0번 (맞아 준 일이 있어야)", wrong === 0 && noJudge === 0 && hpWrong === 0 && hits > 0);
    row(`${cond.name}: 다른 방 섞임 (방 둘)`, `${mixed}번 (받은 채팅 ${chatsGot}줄)`, "0번 (채팅을 받아야)", mixed === 0 && chatsGot > 0);
    for (const r of rooms) for (const x of [r.A, r.B, r.C]) x.ws.close();
    all.length = 0;
    await relay.close();
  }

  // ---------------------------------------------------- 1b) 쓰러진 뒤 나간 발 판 (기획서 5-7 둘째 지시)
  // 다섯 판의 멈춤 판에서 '쏘기를 쥔 지난 입력을 서버가 들고 간 틱의 발' 이 B 를 쓰러뜨린 발 뒤에 나가 하네스의 처음 셈이 거짓 판정으로
  // 셌다. 셈을 고친 뒤 두 판 모두 그런 발이 0 이라, 그런 발이 일부러 나오게 맞춘다: B 의 체력이 한 발로 쓰러질 만큼 남으면 (서버가 알린
  // 앞 발의 피해 이상) A 가 쏘기를 쥐고, 그 발이 서버에 닿을 만큼 (편도 25ms 에 틱 둘) 기다린 뒤 중계를 0.3초 멈춘다. 서버는 그동안
  // 쏘기를 쥔 입력을 들고 가 B 가 쓰러진 뒤에도 쏜다. 발마다 고친 셈(쓰러진 뒤면 B 몸 없이)과 처음 셈(늘 쏘기 전 B 몸)을 함께 적는다
  if (!ONLY_COND || ONLY_COND === "afterdown") {
    log("쓰러진 뒤 나간 발 판");
    const relay = await startRelayWorker({ host: "127.0.0.1", port });
    relay.set({ delay: 25, jitter: 0 });
    const url = `ws://127.0.0.1:${relay.port}/ws`;
    const r = await room(url, "병");
    const { A, B } = r;
    await waitTicks(60);
    const shots = [];
    let rounds = 0;
    for (let k = 0; k < AFTER_KILLS; k++) {
      await until(() => !B.pred.confirmed.health.dead && !B.pred.game.health.dead && B.pred.confirmed.health.hp >= 100, 10_000, "병 B 다시 태어나기");
      let last = 0; // 서버가 알린 A → B 의 앞 발 피해
      // 한 발로 쓰러질 만큼 남을 때까지 한 발씩
      while (!B.pred.confirmed.health.dead && (last === 0 || B.pred.confirmed.health.hp > last)) {
        if (A.pred.game.weapon.ammo < 5) {
          A.once = { reload: true };
          await until(() => A.pred.game.weapon.ammo > 20, 5000, "병 A 장전");
        }
        aimAtBody(A, B);
        await waitTicks(8);
        const h0 = A.hits.length;
        A.once = { fire: true };
        await until(() => A.hits.slice(h0).some((h) => h[0] === A.welcome.id && h[1] === B.welcome.id), 2000);
        const h = A.hits.slice(h0).find((x) => x[0] === A.welcome.id && x[1] === B.welcome.id);
        if (h) last = h[4];
        await waitTicks(20);
      }
      if (B.pred.confirmed.health.dead) continue;
      aimAtBody(A, B);
      await waitTicks(8);
      const people = [{ id: B.welcome.id, boxes: boxesOf(B) }];
      const hp0 = B.pred.confirmed.health.hp;
      const h0 = A.hits.length;
      const k0 = A.confirmedShots.length;
      const j0 = A.judged.length;
      A.ctrl.fire = true;
      await wait(25 + 40);
      relay.stall(300);
      await wait(300);
      A.ctrl.fire = false;
      await wait(600);
      rounds += 1;
      const toB = A.hits.slice(h0).filter((h) => h[0] === A.welcome.id && h[1] === B.welcome.id);
      let dealt = 0;
      for (let i = k0; i < A.confirmedShots.length; i++) {
        const { seq, ev } = A.confirmedShots[i];
        const j = A.judged[j0 + (i - k0)];
        const down = dealt >= hp0;
        const limit = ev.hit?.dist ?? WEAPONS[ev.weapon].range;
        const fixed = rayPeople(ev.origin, ev.dir, down ? [] : people, limit);
        const first = rayPeople(ev.origin, ev.dir, people, limit);
        const server = j ? (j[0] === seq ? (j[1] ? `${j[1]}/${j[2]}` : "0") : `번호 다름 ${j[0]}`) : "없음";
        shots.push({ seq, down, server, fixed: fixed ? `${fixed.id}/${fixed.part}` : "0", first: first ? `${first.id}/${first.part}` : "0" });
        if (j && j[1] === B.welcome.id && toB.length) dealt += toB.shift()[4];
      }
    }
    const after = shots.filter((s) => s.down);
    const held = after.filter((s) => s.seq === null).length;
    const fixedWrong = shots.filter((s) => s.fixed !== s.server).length;
    const firstWrong = shots.filter((s) => s.first !== s.server).length;
    const noJudge = shots.filter((s) => s.server === "없음").length;
    record.afterDown = { rounds, shots, held, fixedWrong, firstWrong, noJudge };
    row("쓰러진 뒤 나간 발 판: 그런 발 (B 의 체력이 한 발로 쓰러질 만큼일 때 쏘기를 쥐고 0.3초 멈춤)", `${after.length}발 (입력 번호 없는 발 ${held}, 판 ${rounds}, 쏜 발 ${shots.length})`, `${AFTER_GOLD} 이상`, after.length >= AFTER_GOLD);
    row("쓰러진 뒤 나간 발 판: 고친 셈의 기하와 다른 판정", `${fixedWrong}번 (판정이 오지 않은 발 ${noJudge}). 처음 셈 (늘 쏘기 전 B 몸) 이었다면 ${firstWrong}번`, "0번 (처음 셈은 참고)", fixedWrong === 0 && noJudge === 0 && after.length > 0);
    for (const x of [r.A, r.B, r.C]) x.ws.close();
    all.length = 0;
    await relay.close();
  }

  // ---------------------------------------------------- 2) 3초 끊었다 잇기
  if (!ONLY_COND) {
  log(`3초 끊었다 잇기 ${CUTS}번`);
  const relay = await startRelayWorker({ host: "127.0.0.1", port });
  const direct = `ws://127.0.0.1:${port}/ws`;
  const others = [bot("곁가", direct, { create: true, spawn: "attack_1" }, "끊")];
  await until(() => others[0].welcome, 8000, "곁가 들어가기");
  const ROOM = others[0].welcome.room;
  others.push(bot("곁나", direct, { room: ROOM, spawn: "attack_4" }, "끊"), bot("곁다", direct, { room: ROOM, spawn: "attack_5" }, "끊"));
  await until(() => others.every((x) => x.welcome), 8000, "곁 셋 들어가기");
  const r = { welcomes: [], last: null, seq: 0, sinceWelcome: 0, appliedAfter: false, firstSeqAfter: 0 };
  r.conn = createConnection({
    url: `ws://127.0.0.1:${relay.port}/ws`,
    hello: () => ({ t: "hello", protocol: protocol.PROTOCOL, name: "끊는이", room: ROOM, spawn: "attack_2" }),
    onMessage(msg) {
      if (msg.t === "welcome") (r.welcomes.push({ msg, last: r.last }), (r.sinceWelcome = 0), (r.firstSeqAfter = r.seq), (r.appliedAfter = false));
      if (msg.t === "snap") {
        r.last = msg;
        r.sinceWelcome += (msg.applied ?? []).length;
        if ((msg.applied ?? []).some((s) => s != null && s >= r.firstSeqAfter)) r.appliedAfter = true;
      }
    },
  });
  // 끊기는 때에도 걷는다 (원을 그리며)
  extraPumps.add((t) => {
    if (r.welcomes.length && r.conn.send({ t: "input", seq: r.seq, input: protocol.wireInput({ ...NEUTRAL, forward: true, walk: true, yaw: t * 0.02, pitch: 0 }) })) r.seq += 1;
  });
  const from = Date.now();
  const cuts = [];
  for (let k = 0; k < CUTS; k++) {
    await until(() => r.welcomes.length > 0 && r.sinceWelcome >= 30 && r.appliedAfter, 15_000, `끊기 ${k + 1} 전 붙어 놀기`);
    const before = { id: r.welcomes.at(-1).msg.id, tick: r.last?.tick, digest: r.last?.digest };
    const n = r.welcomes.length;
    relay.cut();
    relay.refuse(GOLD.cutSecond * 1000);
    const back = await until(() => r.welcomes.length > n && r.appliedAfter, 20_000);
    if (!back) {
      cuts.push({ k, ok: false, why: "20초 안에 다시 붙지 않았다" });
      continue;
    }
    const w = r.welcomes.at(-1).msg;
    const sameId = w.id === before.id && w.resumed === true;
    const tickOk = typeof w.tick === "number" && w.tick >= before.tick;
    const checked = w.tick === before.tick;
    const digestOk = !checked || w.digest === before.digest;
    cuts.push({ k, ok: sameId && tickOk && digestOk, sameId, tickOk, checked, digestOk });
  }
  const to = Date.now();
  const lines = ticksBetween(from, to);
  const mean = lines.reduce((s, l) => s + l.sum, 0) / Math.max(1, lines.reduce((s, l) => s + l.n, 0));
  const max = lines.reduce((m, l) => Math.max(m, l.max), 0);
  record.cuts = cuts;
  const okCuts = cuts.filter((c) => c.ok).length;
  row(`3초 끊었다 잇기 ${CUTS}번: 같은 자리로 돌아옴`, `${okCuts}번 (지문까지 견준 것 ${cuts.filter((c) => c.checked).length}번)`, `${GOLD.cuts}번 모두`, CUTS >= 50 && okCuts === CUTS);
  const tickOk = mean >= GOLD.tickMean[0] && mean <= GOLD.tickMean[1] && max <= GOLD.tickMax;
  row(`그동안 다른 사람의 서버 틱 간격 (참고, 판정은 3-11)`, `평균 ${mean.toFixed(2)}ms, 가장 긴 ${max.toFixed(1)}ms`, `평균 ${GOLD.tickMean.join(" ~ ")}ms, 가장 긴 ${GOLD.tickMax}ms 이하`, true);
  record.cutTicks = { mean, max, ok: tickOk };
  r.conn.close?.();
  await relay.close();
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
  console.error(e);
} finally {
  clearInterval(pump);
  for (const b of all) b.ws.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, rows }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
