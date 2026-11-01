// 한 판 플레이 (2편): 편을 마무리할 때 돌린다. 사람처럼 시작 위치에서 걸어가며 무기를 바꿔 써서(소총, 권총, 저격총, 칼,
// 폭발 수류탄) 두 팀 군인(청랑, 적호) 다섯을 모두 쓰러뜨리고, 되쏘는 군인에게 맞으면서도 살아남아 시작 위치로 돌아온다.
// 그동안 흔적이 실제로 남았는지 본다: 총을 쏠 때마다 탄피, 사람을 맞히면 피(튀는 것과 핏자국), 빗나간 탄(되쏘는 군인의
// 빗나간 탄도)이 벽과 바닥에 남긴 구멍. 이 판은 흔적을 일부러 만들지 않는다 (벽을 따로 쏘지 않는다).
// 실행: cd harness && npm run playthrough
//
// - 순간이동(placePlayer), aimAt, 과녁 되살리기, 무기 되돌리기, 체력 채우기, 과녁 옮기기, 터뜨리기, 방어구 바꾸기,
//   되쏘기 끄기는 쓰지 않는다. 처음에 페이지에서 그 손잡이를 떼어 버려 쓰면 바로 오류가 난다.
//   쓰는 것은 상태 읽기, 시점 각도(look), 키 누르기(hold), 쏘기(shoot), 숫자키(selectSlot), G(cycleGrenade),
//   오른쪽 버튼(aim), 틱 넘기기(step) 뿐이다. 모두 사람이 키보드와 마우스로 하는 것이다.
// - 길은 평면도(maps/map_block.json)를 게임과 같은 방식(buildColliders)으로 읽어 격자를 만들고 스스로 찾는다.
// - 과녁마다 쓸 무기를 정해 두고(PLAN), 그 무기에 맞는 거리에서 과녁 머리까지 가리는 것이 없는 칸 가운데
//   걸어서 가장 가까운 곳을 쏠 자리로 고른다. 되쏘는 과녁은 그 과녁이 나를 보는 자리여야 한다.
// - 조준은 지금 내 눈 위치와 과녁 위치로 각도를 계산한다. 수류탄은 던질 각도를 같은 게임 코드로 미리 돌려 본다.
// - 길에서 막히거나, 한 발이라도 노린 과녁에 안 맞거나, 쓰러지거나, 콘솔 오류가 나면 실패다.
// 걸은 길을 그린 지도(길.svg), 단계마다 화면 사진과 상태를 harness-output/playthrough-<시각>/ 에 남긴다.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { HEALTH, MOVE, PLAYER, TARGET, TICK_SECONDS } from "../client/src/config.js";
import { WEAPONS } from "../client/src/weapons.js";
import { buildColliders, pushOutXY } from "../client/src/sim/collision.js";
import { createGame, stepGame, traceShot } from "../client/src/sim/game.js";
import { canSee } from "../client/src/sim/shooter.js";
import { createTargets, targetColliders } from "../client/src/sim/targets.js";
import { exitWith, f2, launch, makeOutDir, openHarness, plan, startServer, table } from "./lib.mjs";

const PORT = 5198;
const OUT = makeOutDir("playthrough");

const CELL = 0.05; // 길 찾기 격자 한 칸 (m)
const CLEARANCE = PLAYER.radius + 0.05; // 벽에서 몸 가운데까지 띄울 거리
const HEAD_Z = (TARGET.parts.head.z[0] + TARGET.parts.head.z[1]) / 2;
const MAX_SHOTS = 4; // 과녁 하나에 이보다 많이 쏘거나 휘두르면 실패
const WAIT_HIT_TICKS = 60 * 20; // 되쏘는 과녁 앞에서 맞기를 기다리는 가장 긴 시간

// 과녁마다 쓸 무기와 쏠 자리 거리 (m). slack 은 멈춘 자리가 이만큼 어긋나도 머리가 보여야 하는 둘레.
// 폭발 수류탄은 내가 반지름(6m) 밖에 있도록 멀리서 던지고, 안 쓰러지면 finish 무기로 마무리한다.
// 되쏘는 과녁(takeHit)은 그 과녁이 나를 보는 자리에서 한 발 이상 맞을 때까지 기다렸다가 쏜다.
const PLAN = {
  target_01: { weapon: "frag", range: [6.5, 9], finish: "rifle" },
  target_02: { weapon: "sniper", range: [3, 16] }, // 방탄복과 헬멧. 저격총 머리면 헬멧을 써도 한 방
  target_03: { weapon: "knife", range: [0.95, 1.25], slack: 0.1 },
  target_04: { weapon: "rifle", range: [1.5, 12], takeHit: true },
  target_05: { weapon: "pistol", range: [1.5, 4.5] }, // 권총 머리 한 방 거리 (5.4m 안)
};
const STUCK_TICKS = 45; // 이만큼 지나도 다음 점에 가까워지지 않으면 막힌 것
const ARRIVE = 0.12; // 이만큼 가까워지면 그 점에 닿은 것
const SPOT_SLACK = 0.3; // 쏠 자리에서 이만큼 어긋나 멈춰도 머리가 보여야 한다

// ------------------------------------------------------------ 평면도로 격자 만들기

const [W, H] = plan.size;
const NX = Math.round(W / CELL);
const NY = Math.round(H / CELL);
const idx = (i, j) => j * NX + i;
const cellCenter = (i, j) => [(i + 0.5) * CELL, (j + 0.5) * CELL];
const toCell = (x, y) => [Math.min(NX - 1, Math.max(0, Math.floor(x / CELL))), Math.min(NY - 1, Math.max(0, Math.floor(y / CELL)))];

// 몸을 막는 것: 바닥부터 키 높이 안에 걸치는 벽과 상자(문틀 윗부분은 머리 위라 빠진다), 그리고 과녁.
// 과녁은 쓰러졌다가도 다시 일어나므로 늘 막는 것으로 친다.
const blockers = buildColliders(plan)
  .filter((b) => b.zMin < PLAYER.height)
  .concat(targetColliders(createTargets(plan)));

function isFreeXY(x, y) {
  if (x < CLEARANCE || y < CLEARANCE || x > W - CLEARANCE || y > H - CLEARANCE) return false;
  for (const b of blockers) {
    const reach = Math.hypot(b.hx, b.hy) + CLEARANCE;
    if (Math.abs(x - b.cx) > reach || Math.abs(y - b.cy) > reach) continue;
    if (pushOutXY(x, y, CLEARANCE, b)) return false;
  }
  return true;
}

const free = new Uint8Array(NX * NY);
for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) free[idx(i, j)] = isFreeXY(...cellCenter(i, j)) ? 1 : 0;

// 두 점 사이를 곧게 걸어도 되는지 (선 위를 반 칸 간격으로 본다)
function clearLine([ax, ay], [bx, by]) {
  const n = Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL / 2));
  for (let k = 0; k <= n; k++) {
    const [i, j] = toCell(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n);
    if (!free[idx(i, j)]) return false;
  }
  return true;
}

// 한 칸에서 모든 칸까지 걸어서 가는 거리(다익스트라, 8방향). 돌아가는 길을 따라가려고 이전 칸도 남긴다.
function distancesFrom([x, y]) {
  const dist = new Float64Array(NX * NY).fill(Infinity);
  const from = new Int32Array(NX * NY).fill(-1);
  const [si, sj] = toCell(x, y);
  const start = idx(si, sj);
  if (!free[start]) throw new Error(`출발 자리 (${f2(x)}, ${f2(y)}) 가 격자에서 막혀 있다`);
  dist[start] = 0;
  const heap = [[0, start]];
  const push = (item) => {
    heap.push(item);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heap[p][0] <= heap[c][0]) break;
      [heap[p], heap[c]] = [heap[c], heap[p]];
      c = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let c = 0;
      for (;;) {
        const l = 2 * c + 1;
        const r = l + 1;
        let m = c;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === c) break;
        [heap[m], heap[c]] = [heap[c], heap[m]];
        c = m;
      }
    }
    return top;
  };
  const steps = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  while (heap.length) {
    const [d, c] = pop();
    if (d > dist[c]) continue;
    const ci = c % NX;
    const cj = (c - ci) / NX;
    for (const [di, dj, w] of steps) {
      const ni = ci + di;
      const nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
      const n = idx(ni, nj);
      // 대각선은 양옆 칸도 비어 있어야 모서리를 깎지 않는다
      if (!free[n] || (di && dj && (!free[idx(ci + di, cj)] || !free[idx(ci, cj + dj)]))) continue;
      const nd = d + w * CELL;
      if (nd < dist[n]) {
        dist[n] = nd;
        from[n] = c;
        push([nd, n]);
      }
    }
  }
  return { dist, from, start };
}

// 다익스트라 결과로 출발점에서 목표까지 길을 만들고, 곧게 걸어도 되는 곳은 꺾는 점을 줄인다
function pathTo(field, [x, y]) {
  const [ti, tj] = toCell(x, y);
  let c = idx(ti, tj);
  if (!Number.isFinite(field.dist[c])) return null;
  const cells = [];
  for (; c !== -1; c = field.from[c]) cells.push(c);
  cells.reverse();
  const pts = cells.map((k) => cellCenter(k % NX, Math.floor(k / NX)));
  pts[pts.length - 1] = [x, y];
  const out = [pts[0]];
  let a = 0;
  while (a < pts.length - 1) {
    let b = pts.length - 1;
    while (b > a + 1 && !clearLine(pts[a], pts[b])) b--;
    out.push(pts[b]);
    a = b;
  }
  return { points: out.slice(1), length: field.dist[idx(ti, tj)] };
}

// ------------------------------------------------------------ 쏠 자리 고르기

const sightGame = createGame(plan, 1); // 가림 판정만 쓴다. 과녁은 모두 서 있다.

// 눈에서 과녁 머리의 가운데와 네 귀퉁이 가까이까지 모두 그 과녁 머리에 처음 닿으면 보인다고 친다
function seesHead([x, y], target) {
  const eye = [x, y, PLAYER.eyeHeight];
  const side = [Math.cos(target.yaw), Math.sin(target.yaw)];
  const hw = TARGET.parts.head.width * 0.3;
  const hh = (TARGET.parts.head.z[1] - TARGET.parts.head.z[0]) * 0.3;
  for (const [s, u] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const p = [target.x + side[0] * hw * s, target.y + side[1] * hw * s, HEAD_Z + hh * u];
    const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const len = Math.hypot(...d);
    const hit = traceShot(sightGame, eye, d.map((v) => v / len));
    if (!hit || hit.kind !== "target" || hit.targetId !== target.id || hit.part !== "head") return false;
  }
  return true;
}

// 멈춘 자리가 조금 어긋나도 보이도록, 둘레 SPOT_SLACK 안의 여덟 점에서도 보여야 한다
function seesHeadAround([x, y], target, slack = SPOT_SLACK) {
  if (!seesHead([x, y], target)) return false;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    if (!seesHead([x + slack * Math.cos(a), y + slack * Math.sin(a)], target)) return false;
  }
  return true;
}

// 그 자리와 둘레 slack 에서 모두 과녁이 나를 보는가 (되쏘는 과녁 앞에 설 자리)
function seenAround([x, y], target, slack = SPOT_SLACK) {
  const see = (px, py) => canSee(sightGame.boxes, target, { x: px, y: py, z: 0, crouch: 0 });
  if (!see(x, y)) return false;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    if (!see(x + slack * Math.cos(a), y + slack * Math.sin(a))) return false;
  }
  return true;
}

// 지금 자리에서 걸어서 가장 가까운, 과녁 머리가 보이는 칸 (무기마다 거리가 다르다)
function bestSpot(field, target, { range, slack = SPOT_SLACK, takeHit = false }) {
  let best = null;
  const step = Math.round(0.2 / CELL);
  for (let j = 0; j < NY; j += step) {
    for (let i = 0; i < NX; i += step) {
      const k = idx(i, j);
      if (!free[k] || !Number.isFinite(field.dist[k])) continue;
      if (best && field.dist[k] >= best.length) continue;
      const [x, y] = cellCenter(i, j);
      const r = Math.hypot(target.x - x, target.y - y);
      if (r < range[0] || r > range[1]) continue;
      if (!seesHeadAround([x, y], target, slack)) continue;
      // 되쏘는 과녁은 멈춘 자리가 slack 만큼 어긋나도 나를 봐야 한다 (과녁이 보는 각 140도의 가장자리에 서면
      // 조금만 비켜도 안 보여 한 발도 쏘지 않는다. 2026-11-01 볕골에서 그랬다)
      if (takeHit && !seenAround([x, y], target, slack)) continue;
      best = { at: [x, y], length: field.dist[k] };
    }
  }
  return best;
}

// 길의 점마다, 거기서 많이 꺾으면 미리 천천히 걷는다
function withSlowdown(points, from) {
  return points.map((p, k) => {
    const prev = k === 0 ? from : points[k - 1];
    const next = points[k + 1];
    let slow = !next; // 마지막 점에서는 멈춰야 하니 천천히
    if (next) {
      const a = Math.atan2(p[1] - prev[1], p[0] - prev[0]);
      const b = Math.atan2(next[1] - p[1], next[0] - p[0]);
      const turn = Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
      slow = turn > (25 * Math.PI) / 180;
    }
    return { x: p[0], y: p[1], slow };
  });
}

// ------------------------------------------------------------ 게임 안에서 걷기, 쏘기

let page;
const H_ = (fn, arg) => page.evaluate(fn, arg);
const state = () => H_(() => window.__harness.state());

// 길을 따라 걷는다. 페이지 안에서 한 틱씩 진행하며 다음 점을 향해 시점을 돌리고 W 를 누른다.
async function walk(points, maxTicks) {
  return H_(
    ({ points, maxTicks, stuckTicks, arrive, slowRadius }) => {
      const h = window.__harness;
      const start = h.state();
      let k = 0;
      let best = Infinity;
      let sinceBetter = 0;
      let ticks = 0;
      let maxStep = 0;
      let prev = start.player;
      const track = [[prev.x, prev.y]];
      let reason = null;
      while (k < points.length) {
        if (ticks >= maxTicks) {
          reason = `${maxTicks}틱 안에 닿지 못했다`;
          break;
        }
        const p = h.state().player;
        const wp = points[k];
        const d = Math.hypot(wp.x - p.x, wp.y - p.y);
        if (d < arrive) {
          k += 1;
          best = Infinity;
          sinceBetter = 0;
          continue;
        }
        if (d < best - 0.02) {
          best = d;
          sinceBetter = 0;
        } else if (++sinceBetter > stuckTicks) {
          reason = `(${wp.x.toFixed(2)}, ${wp.y.toFixed(2)}) 로 가다 (${p.x.toFixed(2)}, ${p.y.toFixed(2)}) 에서 막혔다`;
          break;
        }
        // 다음 점을 바라보고 앞으로. 꺾는 점이나 마지막 점에 가까우면 천천히 걷는다.
        const yaw = (Math.atan2(-(wp.x - p.x), wp.y - p.y) * 180) / Math.PI;
        h.look(yaw, 0);
        h.hold("forward", 1);
        if (wp.slow && d < slowRadius) h.hold("walk", 1);
        h.step(1);
        ticks += 1;
        const q = h.state().player;
        maxStep = Math.max(maxStep, Math.hypot(q.x - prev.x, q.y - prev.y));
        prev = q;
        if (ticks % 6 === 0) track.push([q.x, q.y]);
      }
      // 멈춰 선다
      h.releaseAll();
      h.step(30);
      const end = h.state().player;
      track.push([end.x, end.y]);
      return { ok: reason === null, reason, ticks: ticks + 30, track, maxStep, end };
    },
    { points, maxTicks, stuckTicks: STUCK_TICKS, arrive: ARRIVE, slowRadius: 0.8 },
  );
}

// 무기를 꺼낸다: 숫자키(같은 칸이면 다시 눌러 넘김), 수류탄은 4 와 G. 꺼내기가 끝날 때까지 기다린다.
async function equip(id) {
  return H_(
    ({ id, slot, grenade }) => {
      const h = window.__harness;
      for (let i = 0; i < 6 && h.state().weapon.id !== id; i++) {
        if (grenade && h.state().weapon.kind === "grenade") h.cycleGrenade();
        else h.selectSlot(slot);
        h.step(1);
      }
      h.step(Math.max(0, h.state().weapon.drawEndTick - h.state().tick));
      return h.state().weapon.id;
    },
    { id, slot: WEAPONS[id].slot, grenade: WEAPONS[id].kind === "grenade" },
  );
}

// 반동이 다 돌아올 때까지 서 있는다 (쏘는 곳 = 마우스 시점 + 반동이라, 돌아온 뒤에 조준한다)
async function settle() {
  return H_(() => {
    const h = window.__harness;
    for (let i = 0; i < 240; i++) {
      const r = h.state().recoil;
      if (r.yaw === 0 && r.pitch === 0) break;
      h.step(1);
    }
  });
}

// 지금 자리에서 과녁 머리를 향하는 각도
function aimAtHead(s, t) {
  const dx = t.x - s.player.x;
  const dy = t.y - s.player.y;
  const dz = HEAD_Z - s.player.eyeZ;
  return { yaw: (Math.atan2(-dx, dy) * 180) / Math.PI, pitch: (Math.atan2(dz, Math.hypot(dx, dy)) * 180) / Math.PI };
}

// 든 무기로 과녁 머리를 한 발씩 쏘거나 휘두른다 (저격총은 확대하고). 한 발이라도 그 과녁에 안 맞으면 실패.
async function attack(targetId, weaponId) {
  const def = WEAPONS[weaponId];
  const shots = [];
  if (def.scope) await H_(() => {
    window.__harness.aim();
    window.__harness.step(1);
  });
  for (let n = 0; n < MAX_SHOTS; n++) {
    await settle();
    const s = await state();
    const t = s.targets.find((t) => t.id === targetId);
    if (t.down) break;
    const { yaw, pitch } = aimAtHead(s, t);
    // 쏘고 2틱 뒤에 흔적을 읽는다 (피 튀는 것은 0.4초 안에 사라진다. 탄피는 화면 한 장을 잡을 때 나온다)
    const { evs, trace } = await H_(
      ({ yaw, pitch, wait }) => {
        const h = window.__harness;
        h.look(yaw, pitch);
        h.shoot();
        const evs = h.step(2);
        h.probe(1);
        const s = h.state();
        const trace = { shells: s.shotfx.live.length, holes: s.impacts.holes.length, stains: s.impacts.stains.length, blood: s.impacts.particles.filter((q) => q.material === "blood").length };
        // 탄피는 다음 발을 쏠 때까지 본 가장 많은 수 (저격총은 쏜 뒤 노리쇠를 열 때 나온다)
        for (let i = 2; i < wait; i++) {
          evs.push(...h.step(1));
          h.probe(1);
          trace.shells = Math.max(trace.shells, h.state().shotfx.live.length);
        }
        return { evs, trace };
      },
      { yaw, pitch, wait: Math.max(30, def.fireIntervalTicks + 1) },
    );
    const shot = evs.find((e) => e.type === "shot" || e.type === "swing");
    const hit = evs.find((e) => e.type === "hit" && e.targetId === targetId);
    traces.note(trace, shot?.type === "shot");
    shots.push({ weapon: weaponId, yaw, pitch, hit: shot?.hit ?? null, hitTarget: hit ? hit.part : null, damage: hit?.damage ?? 0, killed: hit?.killed ?? false });
  }
  if (def.scope) await H_(() => {
    // 확대를 끈다. 쏘느라 잠깐 풀려 있어도 다음 발 준비가 끝나면 다시 확대되므로, 오른쪽 버튼으로 맨눈이 될 때까지 돈다
    for (let i = 0; i < 3; i++) {
      const w = window.__harness.state().weapon;
      if (!w.scoped && !w.rezoom) break;
      window.__harness.aim();
      window.__harness.step(1);
    }
    window.__harness.step(1);
  });
  const s = await state();
  return { shots, down: s.targets.find((t) => t.id === targetId).down };
}

// 폭발 수류탄을 던질 각도를 고른다. 지금 내 자리와 같은 게임을 node 에서 만들어 각도마다 던져 보고,
// 내가 다치지 않으면서 과녁 발치에 가장 가깝게 터지는 각도를 쓴다. 게임 코드가 같으니 브라우저에서도 같게 난다.
function planThrow(s, target, weaponId) {
  let best = null;
  const yaw0 = Math.atan2(-(target.x - s.player.x), target.y - s.player.y);
  for (let dyaw = -6; dyaw <= 6; dyaw += 3) {
    for (let pitchDeg = -25; pitchDeg <= 40; pitchDeg += 1) {
      const g = createGame(plan);
      Object.assign(g.player, { x: s.player.x, y: s.player.y, z: s.player.z, vx: 0, vy: 0, vz: 0 });
      for (const t of g.targets) t.shoots = false;
      g.weapon = g.inventory[weaponId];
      const look = { yaw: yaw0 + (dyaw * Math.PI) / 180, pitch: (pitchDeg * Math.PI) / 180 };
      const evs = [];
      stepGame(g, look);
      evs.push(...stepGame(g, { ...look, fire: true }));
      for (let i = 0; i < 200 && !evs.some((e) => e.type === "burst"); i++) evs.push(...stepGame(g, look));
      const b = evs.find((e) => e.type === "burst");
      if (!b || evs.some((e) => e.type === "playerHit")) continue;
      const off = Math.hypot(b.at[0] - target.x, b.at[1] - target.y);
      const hit = evs.find((e) => e.type === "hit" && e.targetId === target.id);
      const score = (hit?.killed ? 0 : 10) + off;
      if (!best || score < best.score) best = { score, off, yaw: (look.yaw * 180) / Math.PI, pitch: pitchDeg, killed: !!hit?.killed };
    }
  }
  return best;
}

// 수류탄을 던지고 터질 때까지 기다린다
async function throwAt(targetId, weaponId) {
  await settle();
  const s = await state();
  const t = s.targets.find((t) => t.id === targetId);
  const p = planThrow(s, t, weaponId);
  if (!p) return { shots: [], down: false, note: "던질 각도를 못 찾았다" };
  const evs = await H_(
    ({ yaw, pitch, fuse }) => {
      const h = window.__harness;
      h.look(yaw, pitch);
      h.shoot();
      return h.step(fuse + 3);
    },
    { yaw: p.yaw, pitch: p.pitch, fuse: WEAPONS[weaponId].throw.fuseTicks },
  );
  const thrown = evs.find((e) => e.type === "throw");
  const burst = evs.find((e) => e.type === "burst");
  const hit = evs.find((e) => e.type === "hit" && e.targetId === targetId);
  const shot = { weapon: weaponId, yaw: p.yaw, pitch: p.pitch, hit: burst ? { kind: "burst", at: burst.at } : null, hitTarget: hit ? "blast" : null, damage: hit?.damage ?? 0, killed: hit?.killed ?? false };
  const after = await state();
  return { shots: thrown ? [shot] : [], down: after.targets.find((x) => x.id === targetId).down, plan: p, selfHit: evs.some((e) => e.type === "playerHit") };
}

// 되쏘는 과녁 앞에서 한 발 이상 맞을 때까지 서서 기다린다 (그 과녁 쪽을 본다)
async function waitForHit(targetId) {
  return H_(
    ({ targetId, max, headZ }) => {
      const h = window.__harness;
      const s0 = h.state();
      const t = s0.targets.find((t) => t.id === targetId);
      const dx = t.x - s0.player.x;
      const dy = t.y - s0.player.y;
      h.look((Math.atan2(-dx, dy) * 180) / Math.PI, (Math.atan2(headZ - s0.player.eyeZ, Math.hypot(dx, dy)) * 180) / Math.PI);
      const from = s0.tick;
      for (let i = 0; i < max; i++) {
        const evs = h.step(1);
        const hit = evs.find((e) => e.type === "playerHit");
        if (hit) return { hit, ticks: h.state().tick - from, shotsAtMe: h.events(from).filter((e) => e.type === "enemyShot").length };
        if (h.state().health.dead) break;
      }
      return { hit: null, ticks: h.state().tick - from, shotsAtMe: h.events(from).filter((e) => e.type === "enemyShot").length };
    },
    { targetId, max: WAIT_HIT_TICKS, headZ: HEAD_Z },
  );
}

async function snap(name) {
  await H_(() => window.__harness.frame());
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(await state(), null, 2));
  return `${name}.png`;
}

// ------------------------------------------------------------ 흔적 세기

// 쏘고 2틱 뒤마다 읽은 것을 모은다: 지금 살아 있는 탄피(갓 나온 것), 구멍, 핏자국, 피 튀는 것
const traces = {
  shots: 0, // 총(탄피가 나오는 무기)으로 쏜 발
  shellsSeen: 0, // 쏜 뒤 읽었을 때 탄피가 하나 이상 있던 발
  maxShells: 0,
  bloodSeen: 0, // 쏘고 2틱 뒤 피 튀는 것이 있던 발
  async read() {
    return H_(() => {
      const s = window.__harness.state();
      return { shells: s.shotfx.live.length, holes: s.impacts.holes.length, stains: s.impacts.stains.length, blood: s.impacts.particles.filter((q) => q.material === "blood").length };
    });
  },
  note(r, gun) {
    if (gun) {
      this.shots += 1;
      if (r.shells > 0) this.shellsSeen += 1;
    }
    this.maxShells = Math.max(this.maxShells, r.shells);
    if (r.blood > 0) this.bloodSeen += 1;
  },
};

// ------------------------------------------------------------ 걸은 길 지도

function drawMap(legs, spawn) {
  const S = 30; // 1m 당 픽셀
  const P = 10;
  const X = (x) => P + x * S;
  const Y = (y) => P + (H - y) * S;
  const box = (b, fill) => {
    const c = Math.cos(b.yaw);
    const s = Math.sin(b.yaw);
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
      const x = b.cx + c * u * b.hx - s * v * b.hy;
      const y = b.cy + s * u * b.hx + c * v * b.hy;
      return `${X(x).toFixed(1)},${Y(y).toFixed(1)}`;
    });
    return `<polygon points="${pts.join(" ")}" fill="${fill}"/>`;
  };
  const colors = ["#d1495b", "#edae49", "#00798c", "#30638e", "#6a4c93", "#3b8b5a"];
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W * S + 2 * P}" height="${H * S + 2 * P}" font-family="sans-serif" font-size="11">`,
    `<rect width="100%" height="100%" fill="#f4f1ea"/>`,
    ...buildColliders(plan).map((b) => box(b, b.zMin >= PLAYER.height ? "#c9c2b3" : "#7a6f5d")),
    ...createTargets(plan).flatMap((t) => [`<circle cx="${X(t.x)}" cy="${Y(t.y)}" r="6" fill="#c8582e"/>`, `<text x="${X(t.x) + 8}" y="${Y(t.y) - 6}">${t.id}</text>`]),
    `<circle cx="${X(spawn[0])}" cy="${Y(spawn[1])}" r="6" fill="none" stroke="#222" stroke-width="2"/>`,
    ...legs.flatMap((leg, k) => [
      `<polyline points="${leg.track.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(" ")}" fill="none" stroke="${colors[k % colors.length]}" stroke-width="2.5"/>`,
      ...(leg.spot ? [`<rect x="${X(leg.spot[0]) - 4}" y="${Y(leg.spot[1]) - 4}" width="8" height="8" fill="${colors[k % colors.length]}"/>`] : []),
      `<text x="${X(leg.track.at(-1)[0]) + 6}" y="${Y(leg.track.at(-1)[1]) + 14}" fill="${colors[k % colors.length]}">${k + 1}</text>`,
    ]),
    `</svg>`,
  ];
  writeFileSync(join(OUT, "길.svg"), svg.join("\n"));
}

// ------------------------------------------------------------ 한 판

async function play() {
  // 볕골 평면도는 다섯 과녁을 모두 수비 팀 하나(적호)로 둔다. 1, 2편처럼 두 팀 군인을 다 쓰러뜨려 보려고
  // 판이 시작하기 전에 둘의 겉모습만 청랑으로 갈아 세운다 (자리도 장비도 그대로다. 손잡이는 바로 뒤에 떼어 낸다)
  await H_(() => window.__harness.setTeam(["target_02", "target_04"], "wolf"));
  // 순간이동과 장면 준비 손잡이를 떼어 낸다. 이 스크립트가 실수로 써도 바로 오류가 난다.
  await H_(() => {
    const h = window.__harness;
    for (const name of ["placePlayer", "aimAt", "reviveTargets", "resetWeapon", "resetHealth", "resetTargets", "moveTarget", "detonate", "setGear", "setShooting", "setTeam"]) {
      h[name] = () => {
        throw new Error(`한 판 플레이에서는 ${name} 을 쓰지 않는다`);
      };
    }
  });

  const start = await state();
  const spawn = plan.spawns[0].at;
  const rows = [];
  const legs = [];
  const fail = (msg) => rows.push({ fail: msg });
  const startOk = Math.hypot(start.player.x - spawn[0], start.player.y - spawn[1]) < 1e-6;
  if (!startOk) fail(`시작 위치가 평면도와 다르다: (${f2(start.player.x)}, ${f2(start.player.y)})`);
  await snap("00-시작");

  const remaining = plan.targets.map((t) => t.id);
  const plans = createTargets(plan);
  let pos = [start.player.x, start.player.y];
  let order = 0;
  while (remaining.length) {
    order += 1;
    // 남은 과녁마다 쏠 자리를 찾고, 걸어서 가장 가까운 과녁부터 간다
    const field = distancesFrom(pos);
    const options = remaining
      .map((id) => ({ id, spot: bestSpot(field, plans.find((t) => t.id === id), PLAN[id]) }))
      .filter((o) => o.spot)
      .sort((a, b) => a.spot.length - b.spot.length);
    if (!options.length) {
      for (const id of remaining) rows.push({ order, id, result: "실패", note: "과녁 머리가 보이는 자리로 가는 길이 없다" });
      break;
    }
    const { id, spot } = options[0];
    const route = pathTo(field, spot.at);
    const leg = await walk(withSlowdown(route.points, pos), Math.ceil((route.length / MOVE.walkSpeed) * (1 / TICK_SECONDS)) + 240);
    legs.push({ ...leg, spot: spot.at });
    pos = [leg.end.x, leg.end.y];
    const row = { order, id, spot: spot.at, planned: route.length, ticks: leg.ticks, maxStep: leg.maxStep };
    rows.push(row);
    remaining.splice(remaining.indexOf(id), 1);
    if (!leg.ok) {
      Object.assign(row, { result: "실패", note: `막힘: ${leg.reason}` });
      row.photo = await snap(`${String(order).padStart(2, "0")}-${id}-막힘`);
      continue;
    }
    const t = plans.find((t) => t.id === id);
    if (!seesHead(pos, t)) {
      Object.assign(row, { result: "실패", note: `멈춘 자리 (${f2(pos[0])}, ${f2(pos[1])}) 에서 머리가 가린다` });
      continue;
    }
    const how = PLAN[id];
    const notes = [];
    // 되쏘는 과녁: 맞을 때까지 서서 기다린다
    if (how.takeHit) {
      const w = await waitForHit(id);
      row.takenHit = w.hit;
      notes.push(w.hit ? `${(w.ticks / 60).toFixed(1)}초에 ${w.shotsAtMe}발째로 맞음 (${w.hit.part} ${f2(w.hit.damage)}, 체력 ${f2(w.hit.hp)})` : `${w.shotsAtMe}발 쐈지만 안 맞음`);
    }
    // 무기를 꺼내 쓴다. 수류탄은 던지고, 안 쓰러지면 마무리 무기로.
    const used = [how.weapon];
    let shot;
    if ((await equip(how.weapon)) !== how.weapon) {
      Object.assign(row, { result: "실패", note: `${how.weapon} 를 꺼내지 못했다` });
      continue;
    }
    if (WEAPONS[how.weapon].kind === "grenade") {
      shot = await throwAt(id, how.weapon);
      if (shot.note) notes.push(shot.note);
      if (shot.plan) notes.push(`던짐 ${shot.plan.pitch}° → 과녁에서 ${f2(shot.plan.off)}m 에서 터짐${shot.selfHit ? ", 나도 다침" : ""}`);
      if (!shot.down && how.finish) {
        await equip(how.finish);
        used.push(how.finish);
        const more = await attack(id, how.finish);
        shot = { ...more, shots: [...shot.shots, ...more.shots] };
      }
    } else {
      shot = await attack(id, how.weapon);
    }
    const hits = shot.shots.filter((s) => s.hitTarget).length;
    const misses = shot.shots.filter((s) => !s.hitTarget);
    Object.assign(row, { weapons: used, shots: shot.shots.length, hits, aim: shot.shots[0], detail: shot.shots });
    row.photo = await snap(`${String(order).padStart(2, "0")}-${id}-${used.join("-")}`);
    if (misses.length) {
      const m = misses[0].hit;
      notes.push(`빗나감 ${misses.length}발 (처음 빗나간 것은 ${m ? (m.kind === "target" ? `${m.targetId} ${m.part}` : m.kind === "burst" ? "과녁에 안 닿은 폭발" : "벽이나 바닥") : "허공"})`);
      row.result = "실패";
    } else if (!shot.down) {
      notes.push(`${MAX_SHOTS}발 안에 쓰러지지 않았다`);
      row.result = "실패";
    } else {
      row.result = "통과";
    }
    if ((await state()).health.dead) {
      notes.push("내가 쓰러졌다");
      row.result = "실패";
    }
    row.note = notes.join(". ");
  }

  // 시작 위치로 돌아온다
  const field = distancesFrom(pos);
  const back = pathTo(field, spawn);
  const row = { order: order + 1, id: "시작 위치로", spot: spawn, planned: back?.length };
  rows.push(row);
  if (!back) {
    Object.assign(row, { result: "실패", note: "돌아갈 길이 없다" });
  } else {
    const leg = await walk(withSlowdown(back.points, pos), Math.ceil((back.length / MOVE.walkSpeed) * (1 / TICK_SECONDS)) + 240);
    legs.push(leg);
    const off = Math.hypot(leg.end.x - spawn[0], leg.end.y - spawn[1]);
    Object.assign(row, { ticks: leg.ticks, maxStep: leg.maxStep });
    if (!leg.ok) Object.assign(row, { result: "실패", note: `막힘: ${leg.reason}` });
    else if (off > 0.3) Object.assign(row, { result: "실패", note: `시작 위치에서 ${f2(off)}m 떨어져 멈췄다` });
    else Object.assign(row, { result: "통과", note: `시작 위치에서 ${f2(off)}m` });
    await H_(() => window.__harness.look(0, 0));
    row.photo = await snap(`${String(order + 1).padStart(2, "0")}-돌아옴`);
  }
  drawMap(legs, spawn);
  // 끝에 남은 흔적을 한 장 더: 마지막 과녁 자리 쪽은 이미 찍었으니 숫자만
  return { rows, end: await state(), traces: { ...traces, end: await traces.read() } };
}

// ------------------------------------------------------------ 시작

const server = await startServer(PORT);
let browser;
let consoleErrors = [];
let pass = false;
try {
  ({ browser, page, consoleErrors } = await launch());
  await openHarness(page, server.url);
  const { rows, end, traces: tr } = await play();

  const body = rows.filter((r) => r.id);
  const general = rows.filter((r) => r.fail).map((r) => r.fail);
  const totalTicks = body.reduce((n, r) => n + (r.ticks ?? 0), 0);
  // 한 틱에 달리기로 가는 거리의 두 배보다 멀리 움직인 적이 있으면 순간이동이다 (벽에 밀리는 몫은 넉넉히 봐준다)
  const maxStep = Math.max(...body.map((r) => r.maxStep ?? 0));
  const stepLimit = 2 * MOVE.runSpeed * TICK_SECONDS;
  const teleport = maxStep > stepLimit;

  console.log("\n" + table(
    ["순서", "과녁", "무기", "쏜 자리", "걸은 길(계획)", "틱", "쏜 발", "맞힘", "결과", "비고"],
    body.map((r) => [
      String(r.order),
      r.id,
      r.weapons ? r.weapons.map((w) => WEAPONS[w].name).join(" → ") : "-",
      r.spot ? `(${f2(r.spot[0])}, ${f2(r.spot[1])})` : "-",
      r.planned ? `${f2(r.planned)}m` : "-",
      String(r.ticks ?? "-"),
      String(r.shots ?? "-"),
      String(r.hits ?? "-"),
      r.result ?? "실패",
      r.note ?? "",
    ]),
  ));
  const stats = end.stats;
  const targetRows = body.filter((r) => r.id.startsWith("target"));
  const used = new Set(targetRows.flatMap((r) => r.weapons ?? []));
  const MUST = ["rifle", "pistol", "sniper", "knife", "frag"];
  const shotsAll = targetRows.reduce((n, r) => n + (r.shots ?? 0), 0);
  const hitsAll = targetRows.reduce((n, r) => n + (r.hits ?? 0), 0);
  const taken = targetRows.filter((r) => r.takenHit);
  const checks = [
    ["시작 위치에서 시작", general.length === 0, general.join(", ") || `(${plan.spawns[0].at.join(", ")})`],
    ["과녁 다섯을 모두 쓰러뜨림", targetRows.filter((r) => r.result === "통과").length === plan.targets.length, `${targetRows.filter((r) => r.result === "통과").length}/${plan.targets.length}`],
    (() => {
      const teams = new Set(targetRows.filter((r) => r.result === "통과").map((r) => end.targets.find((t) => t.id === r.id)?.team));
      return ["두 팀 군인(청랑, 적호)을 모두 쓰러뜨림", teams.has("wolf") && teams.has("tiger"), [...teams].map((t) => (t === "wolf" ? "청랑" : t === "tiger" ? "적호" : t)).join(", ")];
    })(),
    ["총을 쏠 때마다 탄피가 나왔다", tr.shots > 0 && tr.shellsSeen === tr.shots, `총 ${tr.shots}발 가운데 ${tr.shellsSeen}발 뒤 탄피, 한꺼번에 가장 많을 때 ${tr.maxShells}개`],
    ["사람을 맞혀 피가 튀고 핏자국이 남았다", tr.bloodSeen > 0 && tr.end.stains > 0, `피 튀는 것을 본 읽기 ${tr.bloodSeen}번, 끝에 남은 핏자국 ${tr.end.stains}장`],
    ["빗나간 탄의 구멍이 남았다", tr.end.holes > 0, `끝에 남은 구멍 ${tr.end.holes}개`],
    ["무기 다섯(소총, 권총, 저격총, 칼, 수류탄)을 모두 씀", MUST.every((w) => used.has(w)), [...used].map((w) => WEAPONS[w].name).join(", ")],
    ["쏘거나 휘두르거나 던진 것이 모두 노린 과녁에 맞음", shotsAll === hitsAll, `${shotsAll}번 ${hitsAll}맞힘`],
    ["되쏘는 과녁에게 한 발 이상 맞음", taken.length > 0, taken.map((r) => `${r.id} ${r.takenHit.part} ${f2(r.takenHit.damage)}`).join(", ") || "안 맞음"],
    ["쓰러지지 않고 살아남음", !end.health.dead && end.health.hp > 0 && targetRows.every((r) => !(r.note ?? "").includes("내가 쓰러졌다")), `끝 체력 ${f2(end.health.hp)}, 방탄 ${f2(end.health.armor)}`],
    ["시작 위치로 돌아옴", body.at(-1)?.id === "시작 위치로" && body.at(-1).result === "통과", body.at(-1)?.note ?? ""],
    ["순간이동 없음", !teleport, `한 틱에 가장 멀리 간 거리 ${maxStep.toFixed(3)}m (한도 ${stepLimit.toFixed(3)}m)`],
    ["콘솔 오류 없음", consoleErrors.length === 0, consoleErrors.length ? consoleErrors[0].slice(0, 100) : "0개"],
  ];
  console.log("\n" + table(["확인", "결과", "값"], checks.map(([a, ok, v]) => [a, ok ? "○" : "×", v])));
  pass = checks.every(([, ok]) => ok);
  console.log(`\n걸은 시간 ${(totalTicks * TICK_SECONDS).toFixed(1)}초 (${totalTicks}틱), 게임 시계 ${end.tick}틱, 쓰러뜨린 수 ${stats.kills}, 끝 체력 ${f2(end.health.hp)} (방탄 ${f2(end.health.armor)}), 남은 탄 ${JSON.stringify(end.inventory)}`);
  writeFileSync(join(OUT, "결과.json"), JSON.stringify({ pass, rows, checks, consoleErrors, end }, null, 2));
  console.log(`${pass ? "한 판 통과" : "한 판 실패"}. 사진, 상태, 길.svg: ${OUT}`);
} catch (e) {
  console.error("한 판을 끝까지 돌리지 못했다:", e.message);
  if (consoleErrors.length) console.error("콘솔 오류:", consoleErrors);
} finally {
  await browser?.close();
  server.stop();
}
exitWith(pass ? 0 : 1, "실패가 있다 (위 표의 × 줄)");
