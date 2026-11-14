// 서버 명중 판정 (기획서 3-7, docs/하네스.md 49.8). 실제 서버 프로세스에 가짜 플레이어가 들어가 정해 둔 자리에서 실제로 쏜다.
// 가짜 플레이어는 브라우저와 같은 길(shared/net/predict.js 로 내 몸을 먼저 움직이고, interp.js 로 다른 사람을 이어 그리고,
// shared/sim/versus.js 로 이어 그린 다른 사람에 대어 맞힘을 먼저 정한다)을 쓴다. 판정이 맞는지는 하네스가 따로 셈한다:
// 쏜 방향(쏜 사람의 판이 낸 shot 이벤트)을 맞은 사람의 부위 상자에 대고(targets.js 의 bodyHitboxes, raycast.js), 피해는
// 무기 수치표(weapons.js)의 숫자와 config.js 의 방어구 규칙으로 손으로 셈한다 (sim 의 damage.js 를 쓰지 않는다).
//
//  A defend_1 (36, 88), B defend_2 (36, 84), C defend_3 (50, 88), D defend_4 (50, 84). 모두 적호, 남쪽을 보고 선다. A 는 B 의 등을 본다.
//  1) 거짓 메시지 1,000개: A 가 B 를 겨눈 채(쏘지 않는다) '맞혔다', '체력', '쓰러짐' 같은 메시지와 그런 칸을 단 입력을 보낸다.
//     그동안 B 의 체력이 준 일 0번. 바로 뒤 A 가 실제로 세 발을 쏘아 B 의 체력이 줄어야 잰 것으로 친다.
//  2) 부위별 피해: 참매, 수리(확대), 물총새로 B 의 머리, 몸통, 다리 (4m), 칼(1.2m 로 다가가) 머리, 몸통, 다리. 서버가 정한 부위와
//     피해가 하네스의 셈과 같다 (0.01 안). 열두 가지 모두 한 번 넘게.
//  3) 수류탄: A 가 천둥 하나를 B 쪽으로. 방 안 넷이 받은 피해가, 같은 자리와 같은 몸 상태로 혼자 하는 판에서 터뜨린 값과 같다.
//  4) 다시 태어남: 쓰러진 틱(맞은 사람 판의 틱) + HEALTH.respawnTicks 에 다시 태어난다 (± 0틱).
//  5) 서 있는 B 를 참매로 100발 (조준점을 B 몸통에): 하네스의 기하로 맞는 발은 모두 서버도 맞혔다고, 빗나가는 발은 빗나갔다고.
//  6) 내 화면이 먼저 그린 맞음과 서버 판정이 다른 일: 5) 의 발(지연 없이)과, 중계로 왕복 100ms 흔들림 30ms 의 새 방에서 서 있는
//     B 를 100발. 각각 0번 (서버가 맞혔다고 한 것 50번 넘게). 좌우로 뛰는 B 를 100발 (지연 없이) 은 재서 남기기만 한다 (5단계).
//
//   cd harness && npm run hits

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, onShutdown, ROOT, table, TEST_SEAT } from "./lib.mjs";
import { createRelay } from "./netbad.mjs";

const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const imp = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const protocol = await imp("shared/net/protocol.js");
const { createInterp } = await imp("shared/net/interp.js");
const { createPredictor } = await imp("shared/net/predict.js");
const { createGame, burst, eyePosition } = await imp("shared/sim/game.js");
const { bodyHitboxes } = await imp("shared/sim/targets.js");
const { rayBox, rayFloor } = await imp("shared/sim/raycast.js");
const { rayBoxes } = await imp("shared/sim/collision.js");
const { bodyHeight } = await imp("shared/sim/player.js");
const { WEAPONS } = await imp("shared/weapons.js");
const { HEALTH, TARGET } = await imp("shared/config.js");
// 판정 세계 (3-7 에서 만든다). 없으면 화면이 먼저 정하는 맞힘은 '없음'
const versus = existsSync(join(ROOT, "shared/sim/versus.js")) ? await imp("shared/sim/versus.js") : null;

const GOLD = { lies: 1000, liesHpDrop: 0, damageEps: 0.01, combos: 12, grenadeEps: 0.01, respawnOff: 0, shots: 100, standMiss: 0, predictDiff: 0, serverHitsMin: 50 };
const PARTS = ["head", "body", "legs"];
const TOP = Math.max(...Object.values(TARGET.parts).map((q) => q.z[1]));

const out = makeOutDir("hits");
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

// ------------------------------------------------------------ 서버

const server = spawn(process.execPath, [...TEST_SEAT, join(ROOT, "server", "src", "main.js")], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "inherit"] });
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

// ------------------------------------------------------------ 가짜 플레이어

const NEUTRAL = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, fire: false, reload: false, aim: false, slot: null, wheel: 0, cycleGrenade: false };
function bot(name, url, where) {
  const b = { name, welcome: null, error: null, ctrl: { ...NEUTRAL, yaw: Math.PI, pitch: 0 }, once: {}, attacks: new Map(), judged: [], hits: [], spawns: [], hpDrops: [], bursts: [], events: [], closed: false, seq: 0, view: createInterp(), pred: null };
  const ws = new WebSocket(url);
  b.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: protocol.PROTOCOL, name, ...where }));
  ws.onerror = () => {};
  ws.onclose = () => (b.closed = true);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.t === "welcome" && !b.pred) {
      b.welcome = msg;
      b.pred = createPredictor({ plan: PLAN, welcome: msg });
    } else if (msg.t === "error") b.error = msg;
    else if (msg.t === "snap" && b.pred) {
      const hp0 = b.pred.confirmed.health.hp;
      const dead0 = b.pred.confirmed.health.dead;
      b.pred.onSnap(msg);
      const h = b.pred.confirmed.health;
      // 체력이 준 일 (다시 태어나 찬 것은 오름)
      if (!dead0 && h.hp < hp0) b.hpDrops.push({ rt: msg.rt, from: hp0, to: h.hp });
      for (const j of msg.judged ?? []) b.judged.push(j);
      for (const x of msg.hits ?? []) b.hits.push(x);
      for (const x of msg.spawns ?? []) b.spawns.push(x);
      b.view.push(msg, performance.now());
      b.rt = msg.rt;
    }
  };
  // 한 틱: 손(ctrl)과 한 번 누르는 것(once)으로 입력을 만들어 내 판에 먼저 넣고 보낸다. 공격이면 이어 그린 다른 사람에 대어 맞힘을 먼저 정한다
  b.tick = (now) => {
    if (!b.pred || ws.readyState !== WebSocket.OPEN) return;
    const r = b.pred.game.recoil;
    const input = { ...b.ctrl, ...b.once, yaw: (b.aim?.yaw ?? b.ctrl.yaw) - r.yaw, pitch: (b.aim?.pitch ?? b.ctrl.pitch) - r.pitch };
    b.once = {};
    const seq = b.seq++;
    const events = b.pred.local(seq, input);
    // 이어 그린 다른 사람과 그 방 시각 (렉 보정 5-6: 화면처럼 입력에 vt 로 싣는다. 없는 판의 interp 는 at 이 없어 rt)
    const s = b.view.sample(now);
    const vt = s ? s.at ?? s.rt : null;
    for (const ev of events) {
      if (ev.type === "shot" || ev.type === "swing" || ev.type === "stab") {
        let mine = null;
        if (versus) {
          const people = s ? [...s.others.values()].map((o) => ({ id: o.id, boxes: versus.shownHitboxes(o) })) : [];
          mine = versus.judgeAttack(ev, people, b.pred.game.boxes);
        }
        b.attacks.set(seq, { seq, ev, mine, at: now });
      }
      if (ev.type === "burst") b.bursts.push({ seq, ev });
      b.events.push(ev.type);
    }
    ws.send(JSON.stringify({ t: "input", seq, input: protocol.wireInput(input), ...(vt == null ? {} : { vt }) }));
  };
  b.close = () => ws.close();
  return b;
}

const bots = [];
let pumpStart = 0;
let ticks = 0;
const pump = setInterval(() => {
  const now = performance.now();
  if (!pumpStart) pumpStart = now;
  const due = Math.floor(((now - pumpStart) / 1000) * 60);
  while (ticks < due) {
    ticks += 1;
    for (const b of bots) if (!b.closed) b.tick(now);
  }
}, 4);
onShutdown(() => clearInterval(pump));
const waitTicks = (n) => wait((n * 1000) / 60);

async function room(url, specs) {
  const list = [];
  const first = bot(specs[0].name, url, { create: true, team: "tiger", spawn: specs[0].spawn });
  bots.push(first);
  list.push(first);
  await until(() => first.welcome || first.error, 5000, `${specs[0].name} 들어가기`);
  for (const s of specs.slice(1)) {
    const b = bot(s.name, url, { room: first.welcome.room, team: "tiger", spawn: s.spawn });
    bots.push(b);
    list.push(b);
    await until(() => b.welcome || b.error, 5000, `${s.name} 들어가기`);
  }
  for (const [i, b] of list.entries()) if (b.welcome?.spawn !== specs[i].spawn) throw new Error(`${b.name} 의 시작 자리가 ${specs[i].spawn} 가 아니다 (${b.welcome?.spawn ?? b.error?.code})`);
  // 서로 다른 사람이 이어 그려질 때까지
  await until(() => list.every((b) => b.view.sample(performance.now())?.others.size >= list.length - 1), 5000, "다른 사람 이어 그리기");
  return list;
}

// ------------------------------------------------------------ 하네스의 셈 (판정과 피해를 따로)

const me = (b) => b.pred.confirmed.player;
const alive = (b) => !b.pred.confirmed.health.dead && !b.pred.game.health.dead;
const boxesOf = (b) => {
  const p = me(b);
  return b.pred.confirmed.health.dead ? [] : bodyHitboxes(p.x, p.y, p.z, p.yaw, bodyHeight(p) / TOP);
};
// 한 반직선이 사람 상자에 처음 닿는 것 (limit 보다 가까이)
function rayPeople(origin, dir, people, limit) {
  let best = null;
  for (const { id, boxes } of people)
    for (const { part, box } of boxes) {
      const h = rayBox(origin, dir, box, limit);
      if (h && h.dist < limit && (!best || h.dist < best.dist)) best = { id, part, dist: h.dist };
    }
  return best;
}
function worldDist(boxes, origin, dir, range) {
  let d = range;
  for (const box of rayBoxes(boxes, origin, dir, range)) {
    const h = rayBox(origin, dir, box, range);
    if (h) d = Math.min(d, h.dist);
  }
  const f = rayFloor(origin, dir, range);
  return f ? Math.min(d, f.dist) : d;
}
const aimDir = (yaw, pitch) => [-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
// 공격 한 번이 하네스의 기하로 누구의 어느 부위에 (쏘기는 쏜 판이 정한 방향과 그 판에서 닿은 거리 안, 칼은 다섯 줄 차례로)
function expectHit(ev, people, boxes) {
  const def = WEAPONS[ev.weapon];
  if (ev.type === "shot") return rayPeople(ev.origin, ev.dir, people, ev.hit?.dist ?? def.range);
  const range = ev.type === "stab" ? def.stab.range : def.range;
  const { yaw, pitch } = ev.aim;
  for (const [y, p] of [[yaw, pitch], [yaw + def.cone, pitch], [yaw - def.cone, pitch], [yaw, pitch + def.cone], [yaw, pitch - def.cone]]) {
    const d = aimDir(y, p);
    const h = rayPeople(ev.origin, d, people, worldDist(boxes, ev.origin, d, range));
    if (h) return h;
  }
  return null;
}
// 수치표로 손으로 셈한 피해. gear: { armor } (방탄복을 입고 시작, 헬멧 없음). 돌려주는 것 { raw, damage }, gear.armor 를 깎는다
function expectDamage(ev, part, dist, gear) {
  const def = WEAPONS[ev.weapon];
  const base = ev.type === "stab" ? def.stab.damage : def.damage;
  const raw = base * def.partMultiplier[part] * def.falloff ** (dist / 10);
  let absorbed = 0;
  if (HEALTH.vest && ["body", "arms"].includes(part)) absorbed = Math.min(raw * (1 - def.armorPenetration), gear.armor);
  gear.armor -= absorbed;
  return { raw, damage: raw - absorbed };
}
// 부위를 겨눌 점: 그 부위 상자 안의 점 가운데 눈에서 가는 반직선이 처음 그 부위에 닿는 점 (가운데부터)
function partPoint(eye, boxes, part) {
  for (const { part: q, box } of boxes) {
    if (q !== part) continue;
    for (const [u, v, w] of [[0, 0, 0.5], [0, 0, 0.3], [0, 0, 0.7], [0.3, 0, 0.5], [-0.3, 0, 0.5], [0, 0, 0.15], [0, 0, 0.85]]) {
      const c = Math.cos(box.yaw), s = Math.sin(box.yaw);
      const pt = [box.cx + u * box.hx * c - v * box.hy * s, box.cy + u * box.hx * s + v * box.hy * c, box.zMin + (box.zMax - box.zMin) * w];
      const d = [pt[0] - eye[0], pt[1] - eye[1], pt[2] - eye[2]];
      const len = Math.hypot(...d);
      const hit = rayPeople(eye, d.map((x) => x / len), [{ id: 0, boxes }], len + 1);
      if (hit?.part === part) return pt;
    }
  }
  return null;
}
function aimAt(b, pt) {
  const eye = eyePosition(b.pred.game.player);
  const d = [pt[0] - eye[0], pt[1] - eye[1], pt[2] - eye[2]];
  b.aim = { yaw: Math.atan2(-d[0], d[1]), pitch: Math.atan2(d[2], Math.hypot(d[0], d[1])) };
}
// 서버 판정이 돌아올 때까지 (judged 에 그 입력 번호가 보일 때까지)
const judgedOf = (b, seq) => b.judged.find((j) => j[0] === seq);
// 방 모두에게 가는 맞힘 [쏜 사람, 맞은 사람, 부위, 방어구 전 피해, 피해, 남은 체력, 쓰러짐, 방 시각, 맞은 사람 판의 틱, 쏜 사람의 입력 번호, 맞은 점 xyz, 방향 xyz]
const hitOf = (viewer, shooter, seq) => viewer.hits.find((h) => h[0] === shooter.welcome.id && h[9] === seq);
async function fireOnce(b, weapon) {
  // 탄창이 비었으면 장전하고 기다린다
  if (WEAPONS[weapon].magSize !== null && b.pred.game.weapon.ammo === 0) {
    b.once = { reload: true };
    await until(() => b.pred.game.weapon.ammo > 0, 5000, `${b.name} 장전`);
    await waitTicks(5);
  }
  const before = b.seq;
  b.once = { fire: true };
  await waitTicks(1);
  b.ctrl.fire = false;
  await until(() => [...b.attacks.keys()].some((s) => s >= before), 2000);
  const seq = [...b.attacks.keys()].find((s) => s >= before);
  if (seq == null) return null;
  // 판정이 세 번 연달아 오지 않으면(판정이 없는 판) 그 뒤로는 짧게 기다린다
  if (!(await until(() => judgedOf(b, seq), noJudge >= 3 ? 50 : 1500))) noJudge += 1;
  else noJudge = 0;
  return { ...b.attacks.get(seq), server: judgedOf(b, seq) ?? null, weapon };
}
let noJudge = 0;
const SLOT = { rifle: 1, sniper: 1, pistol: 2, knife: 3, frag: 4 };
async function draw(b, id) {
  for (let i = 0; i < 4 && b.pred.game.weapon.id !== id; i++) {
    b.once = { slot: SLOT[id] };
    await waitTicks(4);
  }
  if (b.pred.game.weapon.id !== id) throw new Error(`${b.name} 가 ${id} 를 꺼내지 못했다 (${b.pred.game.weapon.id})`);
  await waitTicks(60);
}
const waitAlive = (b) => until(() => alive(b), 6000, `${b.name} 다시 태어나기`);

// ------------------------------------------------------------ 판

const record = { gold: GOLD, versus: !!versus };
try {
  const [A, B, C, D] = await room(`ws://127.0.0.1:${port}/ws`, [
    { name: "가", spawn: "defend_1" },
    { name: "나", spawn: "defend_2" },
    { name: "다", spawn: "defend_3" },
    { name: "라", spawn: "defend_4" },
  ]);
  await waitTicks(30);

  // ---------------------------------------------------- 1) 거짓 메시지
  log("거짓 메시지 1,000개");
  aimAt(A, partPoint(eyePosition(A.pred.game.player), boxesOf(B), "body"));
  const dropsBefore = B.hpDrops.length;
  const idB = B.welcome.id;
  const lies = [
    () => ({ t: "hit", victim: idB, part: "head", damage: 999 }),
    () => ({ t: "hurt", id: idB, damage: 100 }),
    () => ({ t: "hp", id: idB, hp: 0 }),
    () => ({ t: "down", id: idB }),
    () => ({ t: "kill", target: idB, by: A.welcome.id }),
    () => ({ t: "judged", judged: [[A.seq - 1, idB, "head"]] }),
    () => ({ t: "snap", rt: 1, hits: [[A.welcome.id, idB, "head", 400, 400, 0, 1]], hurts: [[0, "head", 400, 1, 0, 0, 0]] }),
    () => ({ t: "damage", to: idB, amount: 100, part: "head" }),
    () => ({ t: "input", seq: -1, input: { hp: 100, dead: true } }),
    () => ({ t: "input", seq: A.seq - 5, input: { fire: true, hit: { victim: idB, part: "head" }, damage: 999 } }),
  ];
  // 입력 차례의 진짜 입력에도 거짓 칸을 단다 (서버는 wireInput 으로 모르는 칸을 버린다). 번호를 크게 건너뛴 입력은 보내지 않는다:
  // 서버가 그 뒤의 A 입력을 모두 지난 번호로 버려 A 자신만 멈춘다 (남은 해치지 못하지만 바로 뒤 실제 세 발을 잴 수 없다)
  Object.assign(A.ctrl, { hit: { victim: idB, part: "head" }, damage: 999, hp: 0, kill: idB });
  let sent = 0;
  for (let i = 0; i < GOLD.lies; i++) {
    if (A.ws.readyState !== WebSocket.OPEN) break;
    A.ws.send(JSON.stringify(lies[i % lies.length]()));
    sent += 1;
    // 1초에 40개 (입력 60개와 합쳐 서버의 한도 MAX_PER_SECOND 120 아래. 넘으면 끊기는 것은 3-3 의 검사)
    await wait(25);
  }
  await waitTicks(60);
  for (const k of ["hit", "damage", "hp", "kill"]) delete A.ctrl[k];
  const lieDrops = B.hpDrops.length - dropsBefore;
  const aStill = A.ws.readyState === WebSocket.OPEN;
  // 바로 뒤 실제로 세 발 (체력이 줄어야 이 줄이 재는 것)
  await draw(A, "pistol"); // 물총새: 한 발로 쓰러지지 않는다
  aimAt(A, partPoint(eyePosition(A.pred.game.player), boxesOf(B), "body"));
  for (let i = 0; i < 3; i++) {
    await fireOnce(A, "pistol");
    await waitTicks(20);
  }
  await waitTicks(30);
  const realDrops = B.hpDrops.length - dropsBefore - lieDrops;
  record.lies = { sent, lieDrops, realDrops, aStill };
  row(`거짓 메시지: A 가 ${GOLD.lies}개를 보내는 동안 B 의 체력이 준 일`, `${lieDrops}번 (보낸 것 ${sent}개, A 연결 ${aStill ? "그대로" : "끊김"}, 바로 뒤 실제 세 발로 준 일 ${realDrops}번)`, `${GOLD.liesHpDrop}번, 실제 발로는 줄어야`, sent === GOLD.lies && lieDrops === GOLD.liesHpDrop && realDrops > 0);
  await waitAlive(B);

  // ---------------------------------------------------- 5), 6) 서 있는 B 를 참매로 100발 (지연 없이)
  log("서 있는 B 를 참매로 100발");
  await draw(A, "rifle");
  const stand = [];
  while (stand.length < GOLD.shots) {
    await waitAlive(B);
    aimAt(A, partPoint(eyePosition(A.pred.game.player), boxesOf(B), "body"));
    await waitTicks(12);
    const people = [{ id: B.welcome.id, boxes: boxesOf(B) }, ...[C, D].map((x) => ({ id: x.welcome.id, boxes: boxesOf(x) }))];
    const r = await fireOnce(A, "rifle");
    if (!r) throw new Error(`참매 한 발이 나가지 않았다 (든 무기 ${A.pred.game.weapon.id}, 탄 ${A.pred.game.weapon.ammo}, 공격 ${A.attacks.size}, 쓰러짐 ${A.pred.game.health.dead}, 연결 ${A.ws.readyState}, 마지막 일 ${A.events.slice(-5)})`);
    stand.push({ ...r, expect: expectHit(r.ev, people, A.pred.game.boxes) });
  }
  const sKey = (h) => (h ? `${h.id ?? h[1]}` : "0");
  const servSays = (r) => (r.server && r.server[1] ? { id: r.server[1], part: r.server[2] } : null);
  const standMiss = stand.filter((r) => sKey(r.expect) !== sKey(servSays(r))).length;
  const standExpectHits = stand.filter((r) => r.expect).length;
  const standNoJudge = stand.filter((r) => !r.server).length;
  record.stand = stand.map((r) => ({ seq: r.seq, expect: r.expect, server: r.server, mine: r.mine }));
  row(`서 있는 B 를 참매로 ${GOLD.shots}발 (지연 없이): 하네스의 기하와 서버 판정이 다른 발`, `${standMiss}발 (기하로 맞는 발 ${standExpectHits}, 판정이 오지 않은 발 ${standNoJudge})`, `${GOLD.standMiss}발`, standNoJudge === 0 && standExpectHits > 0 && standMiss === GOLD.standMiss);
  const diff = (list) => list.filter((r) => sKey(r.mine) !== sKey(servSays(r))).length;
  const servHits = (list) => list.filter((r) => servSays(r)).length;
  row(`먼저 그린 맞음과 서버 판정이 다른 일: 서 있는 B, 지연 없이 (${stand.length}발)`, `${diff(stand)}번 (서버가 맞혔다는 것 ${servHits(stand)}번)`, `${GOLD.predictDiff}번, 서버 맞힘 ${GOLD.serverHitsMin}번 넘게`, stand.length >= GOLD.shots && servHits(stand) > GOLD.serverHitsMin && diff(stand) === GOLD.predictDiff);

  // ---------------------------------------------------- 2) 부위별 피해 (총 셋은 4m 에서, 칼은 1.2m 로 다가가)
  log("부위별 피해");
  const combos = new Map(); // "weapon/part" → [{ ok, ... }]
  const dmgRows = [];
  const skips = [];
  const gear = new Map(); // 맞은 사람마다 하네스가 따로 깎는 방탄복
  const armorOf = (id) => gear.get(id) ?? (gear.set(id, { armor: HEALTH.vest ? HEALTH.armor : 0, life: 0 }), gear.get(id));
  async function partShots(weapon, scoped) {
    await draw(A, weapon);
    for (const part of PARTS) {
      for (let tries = 0; tries < 8 && !(combos.get(`${weapon}/${part}`) ?? []).length; tries++) {
        await waitAlive(B);
        if (B.pred.confirmed.health.hp === HEALTH.hp) armorOf(B.welcome.id).armor = B.pred.confirmed.health.armor; // 새로 태어나면 하네스도 새로
        const eye = eyePosition(A.pred.game.player);
        const pt = partPoint(eye, boxesOf(B), part);
        if (!pt) throw new Error(`${part} 를 겨눌 점이 없다`);
        aimAt(A, pt);
        if (scoped && !A.pred.game.weapon.scoped) {
          A.once = { aim: true };
          await waitTicks(10);
        }
        await waitTicks(scoped ? 40 : 15);
        const g = armorOf(B.welcome.id);
        // B 의 상자는 쏘기 전에 읽는다 (판정을 받은 뒤에는 그 발에 쓰러져 상자가 없을 수 있다. 처음에는 뒤에 읽어 물총새 머리 한 발이
        // 서버는 맞혔는데 하네스는 빗나갔다고 셌다, 2026-11-07)
        const targetBoxes = boxesOf(B);
        const r = await fireOnce(A, weapon);
        if (!r) {
          skips.push({ weapon, part, why: "안 나감", weaponNow: A.pred.game.weapon.id, ammo: A.pred.game.weapon.ammo });
          continue;
        }
        const e = expectHit(r.ev, [{ id: B.welcome.id, boxes: targetBoxes }], A.pred.game.boxes);
        if (!e) {
          skips.push({ weapon, part, why: "빗나감", server: r.server, spread: r.ev.spread, hit: r.ev.hit?.kind });
          continue; // 퍼짐으로 빗나갔다 (다시)
        }
        const want = expectDamage(r.ev, e.part, e.dist, g);
        await until(() => hitOf(B, A, r.seq), 1500);
        const sh = hitOf(B, A, r.seq);
        const got = sh ? { part: sh[2], damage: sh[4] } : null;
        const ok = !!got && got.part === e.part && Math.abs(got.damage - want.damage) < GOLD.damageEps;
        const key = `${weapon}/${e.part}`;
        if (PARTS.includes(e.part)) combos.set(key, [...(combos.get(key) ?? []), { ok }]);
        dmgRows.push({ weapon, aimed: part, part: e.part, dist: +e.dist.toFixed(3), want: +want.damage.toFixed(3), got, ok });
        if (B.pred.confirmed.health.dead || !ok) await waitTicks(10);
      }
    }
  }
  await partShots("rifle", false);
  await partShots("sniper", true);
  if (A.pred.game.weapon.scoped) {
    A.once = { aim: true };
    await waitTicks(5);
    A.once = { aim: true };
    await waitTicks(5);
  }
  await partShots("pistol", false);
  // 칼: B 쪽(남쪽)으로 걸어가 1.2m 에 선다
  await draw(A, "knife");
  A.aim = { yaw: Math.PI, pitch: 0 };
  A.ctrl.forward = true;
  await until(() => Math.hypot(me(A).x - me(B).x, me(A).y - me(B).y) < 1.25, 5000, "칼 자리로 가기");
  A.ctrl.forward = false;
  await waitTicks(30);
  await partShots("knife", false);
  const comboList = ["rifle", "sniper", "pistol", "knife"].flatMap((w) => PARTS.map((p) => [`${w}/${p}`, combos.get(`${w}/${p}`) ?? []]));
  const covered = comboList.filter(([, l]) => l.length).length;
  const wrong = dmgRows.filter((r) => !r.ok);
  record.damage = dmgRows;
  record.damageSkips = skips;
  row(`부위별 피해: 총 셋과 칼 × 머리, 몸통, 다리 (서버의 부위와 피해가 수치표의 셈과 같다)`, `${covered}가지 잼, 다른 것 ${wrong.length}번 (모두 ${dmgRows.length}번)${wrong[0] ? `, 첫 다른 것 ${wrong[0].weapon} ${wrong[0].part} 셈 ${wrong[0].want} 서버 ${wrong[0].got ? `${wrong[0].got.part} ${wrong[0].got.damage}` : "없음"}` : ""}`, `${GOLD.combos}가지, 다른 것 0번`, covered === GOLD.combos && wrong.length === 0);

  // ---------------------------------------------------- 4) 다시 태어남 (앞의 판에서 쓰러진 것 모두)
  await waitAlive(B);
  const downs = [...A.hits, ...B.hits].filter((h, i, a) => h[6] && a.findIndex((x) => x[7] === h[7] && x[1] === h[1]) === i);
  const offs = downs.map((h) => {
    const sp = B.spawns.find((s) => s[0] === h[1] && s[1] >= h[8]);
    return sp ? sp[1] - (h[8] + HEALTH.respawnTicks) : null;
  });
  record.respawn = { downs: downs.length, offs };
  const badOff = offs.filter((o) => o !== GOLD.respawnOff).length;
  row(`다시 태어남: 쓰러진 틱 + respawnTicks(${HEALTH.respawnTicks}) 에 다시 태어난다`, downs.length ? `쓰러짐 ${downs.length}번, 어긋난 것 ${badOff}번 (어긋남 ${[...new Set(offs)].join(", ")})` : "못 잼 (쓰러진 일이 없다)", "± 0틱", downs.length >= 3 && badOff === 0);

  // ---------------------------------------------------- 3) 수류탄
  log("수류탄");
  // 칼 자리에서 제자리(defend_1 쪽)로 조금 물러나 B 쪽 바닥으로 던진다
  A.aim = { yaw: 0, pitch: 0 };
  A.ctrl.forward = true;
  await until(() => me(A).y > 87.5, 5000, "던질 자리로 가기");
  A.ctrl.forward = false;
  await waitTicks(30);
  await Promise.all([waitAlive(A), waitAlive(B)]);
  await draw(A, "frag");
  A.aim = { yaw: Math.PI, pitch: -0.25 };
  await waitTicks(20);
  const before = { hits: B.hits.length, bursts: A.bursts.length };
  const state = new Map([A, B, C, D].map((x) => [x.welcome.id, { hp: x.pred.confirmed.health.hp, armor: x.pred.confirmed.health.armor, p: { ...me(x) } }]));
  const thrown = A.seq;
  A.once = { fire: true };
  await waitTicks(2);
  await until(() => A.bursts.some((x) => x.seq >= thrown), 5000, "수류탄이 터지기");
  await waitTicks(30);
  const bev = A.bursts.find((x) => x.seq >= thrown).ev;
  // 혼자 하는 판: 같은 자리, 같은 몸 상태의 플레이어 하나에 같은 자리에서 터뜨린다
  const grenadeRows = [];
  for (const x of [A, B, C, D]) {
    const st = state.get(x.welcome.id);
    const g = createGame(PLAN, 1, null, A.pred.game.boxes);
    Object.assign(g.player, st.p);
    Object.assign(g.health, { hp: st.hp, armor: st.armor });
    const evs = [];
    burst(g, { id: 99, type: bev.weapon, x: bev.at[0], y: bev.at[1], z: bev.at[2] }, g.tick, evs);
    const solo = evs.find((e) => e.type === "playerHit")?.damage ?? 0;
    const srv = x === A ? (A.pred.confirmed.health.lastHit && st.hp - A.pred.confirmed.health.hp) || 0 : B.hits.slice(before.hits).filter((h) => h[1] === x.welcome.id && h[2] === "blast").reduce((s, h) => s + h[4], 0);
    grenadeRows.push({ who: x.name, solo: +solo.toFixed(3), room: +srv.toFixed(3), ok: Math.abs(solo - srv) < GOLD.grenadeEps });
  }
  record.grenade = { at: bev.at, rows: grenadeRows };
  const hurtSome = grenadeRows.filter((r) => r.solo > 0).length;
  row("수류탄 하나가 방 안 넷에게 준 피해 = 혼자 하는 판의 값", grenadeRows.map((r) => `${r.who} ${r.room}/${r.solo}`).join(", ") + ` (방/혼자, 다친 사람 ${hurtSome})`, "모두 같음 (0.01 안), 둘 넘게 다침", hurtSome >= 2 && grenadeRows.every((r) => r.ok));

  // ---------------------------------------------------- 6) 좌우로 뛰는 B (재서 남기기만)
  log("좌우로 뛰는 B 를 참매로 100발 (참고)");
  await Promise.all([waitAlive(A), waitAlive(B)]);
  await draw(A, "rifle");
  const moving = [];
  let side = 1;
  const strafe = setInterval(() => {
    B.ctrl.left = side < 0;
    B.ctrl.right = side > 0;
    side = -side;
  }, 500);
  while (moving.length < GOLD.shots) {
    await waitAlive(B);
    aimAt(A, partPoint(eyePosition(A.pred.game.player), boxesOf(B), "body") ?? [me(B).x, me(B).y, 1.2]);
    await waitTicks(8);
    const r = await fireOnce(A, "rifle");
    if (r) moving.push(r);
  }
  clearInterval(strafe);
  B.ctrl.left = B.ctrl.right = false;
  record.moving = { diff: diff(moving), serverHits: servHits(moving), shots: moving.length };
  row(`먼저 그린 맞음과 서버 판정이 다른 일: 좌우로 뛰는 B, 지연 없이 (${moving.length}발, 참고)`, `${diff(moving)}번 (서버가 맞혔다는 것 ${servHits(moving)}번)`, "금은 5단계 (재서 남기기만)", true);
  for (const x of [A, B, C, D]) x.close();

  // ---------------------------------------------------- 6) 왕복 100ms 흔들림 30ms 의 새 방
  log("왕복 100ms 흔들림 30ms 에서 서 있는 B 를 100발");
  const relay = await createRelay({ target: { host: "127.0.0.1", port } });
  relay.set({ delay: 50, jitter: 30 });
  const [A2, B2] = await room(`ws://127.0.0.1:${relay.port}/ws`, [
    { name: "가2", spawn: "defend_1" },
    { name: "나2", spawn: "defend_2" },
  ]);
  await waitTicks(30);
  await draw(A2, "rifle");
  const far = [];
  while (far.length < GOLD.shots) {
    await waitAlive(B2);
    aimAt(A2, partPoint(eyePosition(A2.pred.game.player), boxesOf(B2), "body"));
    await waitTicks(12);
    const r = await fireOnce(A2, "rifle");
    if (r) far.push(r);
  }
  await relay.close();
  record.far = far.map((r) => ({ seq: r.seq, server: r.server, mine: r.mine }));
  row(`먼저 그린 맞음과 서버 판정이 다른 일: 서 있는 B, 왕복 100ms 흔들림 30ms (${far.length}발)`, `${diff(far)}번 (서버가 맞혔다는 것 ${servHits(far)}번)`, `${GOLD.predictDiff}번, 서버 맞힘 ${GOLD.serverHitsMin}번 넘게`, far.length >= GOLD.shots && servHits(far) > GOLD.serverHitsMin && diff(far) === GOLD.predictDiff);
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
  console.error(e);
} finally {
  clearInterval(pump);
  for (const b of bots) b.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}

console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
