// 플레이 프로그램의 판단: 매 틱 본 것(observe.js)으로 무엇을 누를지 정한다 (키와 마우스, driver.js 가 이벤트로 낸다).
// 목표: goto(어디로 가라), tour(맵의 구역을 모두 돌아라), cover(맵의 닿는 곳을 빠짐없이 걸어 다녀라),
// wander(아무 데나 돌아다녀라), hunt(돌아다니며 보이는 적을 쏴라),
// hunt:head(머리를 겨눠 쏴라), knife(칼을 들고 보이는 적에게 다가가 베고 찌른다). 뒤의 둘은 소리 장면을 녹음하려고 더했다
// (harness/soundscene.mjs).
// 같은 시드, 같은 본 것이면 늘 같은 판단 (난수는 씨앗을 정한 mulberry32). 6장 봇은 보기와 하기 통로는 그대로 두고 이 판단만
// 바꿔 얹는다. 목표와 까닭은 docs/기획서.md '2-1 더함. 클로드 한 판'.

import { VIEW } from "../config.js";
import { NAV, createNav, findPath, isFree, markReach, nearestFree, centerOf, randomReachable, straight } from "./nav.js";

export const BRAIN = {
  arrive: 0.35, // 길의 점에 이만큼 다가가면 다음 점
  walkTurnDeg: 6, // 걸을 때 한 틱에 돌리는 시점 (도)
  aimTurnDeg: 10, // 겨눌 때 한 틱에 돌리는 시점
  aimShare: 0.5, // 겨눌 때 남은 각도의 이 몫을 한 틱에 돌린다
  fireWithinDeg: 1.2, // 조준점이 이 안이면 쏜다
  burstOn: 5, // 연사: 누르는 틱
  burstOff: 6, // 쉬는 틱
  stuckSeconds: 3, // 이 동안 다음 점까지 거리가 stuckMeters 넘게 줄지 않으면 비킨다 (끼임을 재는 창 2초보다 길다)
  stuckMeters: 0.25, // 나아간 것으로 치는 거리
  giveUp: 3, // 같은 목표에서 이만큼 막히면 다른 목표로
  throwFrom: 8, // hunt: 처음 본 적이 이보다 멀면 먼저 세열 수류탄을 한 번 던진다 (기록 그림에 수류탄 자리가 남는다)
  throwWithinDeg: 2, // 던질 때 시점이 이 안이면 던진다
  knifeFrom: 1.0, // knife: 적의 몸까지 수평 거리가 이보다 멀면 다가간다 (칼끝 1.6m, 찌르기 1.4m 는 눈에서)
  knifeTurnDeg: 20, // knife: 이보다 덜 돌았으면 다가가면서 돈다
  knifeEvery: 50, // knife: 이만큼의 틱마다 한 번, 베기와 찌르기를 번갈아 (찌르기 1.0초 간격보다 조금 덜)
  coverStep: 4, // cover: 이 간격(m)의 눈금으로 걸어 다닐 자리를 집는다 (닿는 칸은 모두 이 절반 남짓 안에 든다)
  // hunt, knife: 걸으면서 좌우를 이만큼 훑어본다 (사람이 길을 가며 둘러보듯). 눈은 앞 좌우 50도만 보므로(observe.js),
  // 훑어보지 않으면 길 옆에 선 군인을 2m 옆으로 지나가면서도 못 봤다 (2026-11-01 볕골). 몸은 길을 따라 그대로 간다
  // (보는 쪽과 가는 쪽이 어긋나면 옆걸음 키로 맞춘다)
  scanDeg: 35,
  scanTicks: 180, // 한 번 좌우로 훑는 데 걸리는 틱 (3초)
  huntStep: 8, // hunt, knife: 적을 찾아 훑는 눈금 (m). 눈이 앞 좌우 50도, 40m 라 이 간격이면 길과 마당을 다 본다
};

const TICKS = 60;
const deg = (d) => (d * Math.PI) / 180;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 목표 글: "goto:12,18", "tour", "wander", "hunt"
export function parseGoal(text) {
  const [kind, arg] = String(text).split(":");
  if (kind === "goto") return { kind, to: arg.split(",").map(Number) };
  if (kind === "hunt" && arg === "head") return { kind, head: true };
  if (["tour", "cover", "wander", "hunt", "knife"].includes(kind) && !arg) return { kind };
  throw new Error(`모르는 목표: ${text}`);
}

export function createBrain({ plan, goal, seed = 1 }) {
  const nav = markReach(createNav(plan), plan.spawns[0].at);
  const g = typeof goal === "string" ? parseGoal(goal) : goal;
  const rng = mulberry32(seed);
  const b = { nav, rng, goal: g, melee: 0, stabNext: false, thrown: false, throwing: false, queue: [], target: null, path: null, pi: 0, anchor: null, stuckCount: 0, unstick: 0, sidestep: 0, burst: 0, kills: new Set(), total: plan.targets.length, done: false, engaged: null, visits: [] };
  b.queue = goalQueue(b, plan);
  return b;
}

// 돌아볼 자리를 씨앗으로 섞은 차례: 평면도의 구역(areas), 지점(sites), 병목(chokepoints) 가운데에 가장 가까운 닿는 칸.
// 첫 블록(20m)은 구역 넷이 맵을 다 덮었지만, 볕골(96m)은 구역이 셋(두 시작 자리와 가운데 마당)뿐이라 그것만 돌면
// 세 갈래와 두 지점을 지나지 않아 군인을 만나지 못했다 (2026-11-01 hunt 180초에 0명). 지점과 병목을 더해 길을 덮는다
function areaQueue(b, plan) {
  const mid = ([x0, y0, x1, y1]) => [(x0 + x1) / 2, (y0 + y1) / 2];
  const spots = [
    ...plan.areas.map((a) => ({ name: a.id, at: mid(a.rect) })),
    ...(plan.sites ?? []).map((s) => ({ name: s.id, at: mid(s.rect) })),
    ...(plan.chokepoints ?? []).map((c) => ({ name: c.id, at: [(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2] })),
  ];
  // 닿을 수 있는 칸이라야 한다. 구역이나 지점 가운데가 건물 안이면(볕골의 가운데 마당은 물탱크 집, 장터는 가게가 가운데에
  // 있다) 설 수는 있어도 길이 없어, 그 자리는 길찾기가 바로 버리고 다음 자리로 넘어갔다 (2026-11-01)
  const pts = spots.map((s) => {
    const c = nearestFree(b.nav, s.at[0], s.at[1], 24, true);
    return c ? { name: s.name, at: centerOf(...c) } : null;
  }).filter(Boolean);
  for (let i = pts.length - 1; i > 0; i--) {
    const j = Math.floor(b.rng() * (i + 1));
    [pts[i], pts[j]] = [pts[j], pts[i]];
  }
  return pts;
}

// cover: 맵에서 닿을 수 있는 곳을 빠짐없이 걸어 다니는 차례. coverStep(m) 눈금으로 설 수 있는 칸을 하나씩 집어,
// 지금 자리에서 가장 가까운 것부터 이어 간다 (걸어 다니기 검사 harness/mapwalk.mjs 가 쓴다)
function coverQueue(b, plan, meters = BRAIN.coverStep) {
  const step = Math.max(1, Math.round(meters / NAV.cell));
  const pts = [];
  for (let j = 0; j < b.nav.ny; j += step) {
    for (let i = 0; i < b.nav.nx; i += step) {
      // 눈금 칸 안에서 설 수 있고 닿을 수 있는 칸 가운데 칸 한가운데에 가장 가까운 것 (귀퉁이를 집으면 사이가 빈다)
      let got = null;
      let best = Infinity;
      for (let dj = 0; dj < step; dj++) {
        for (let di = 0; di < step; di++) {
          const [ci, cj] = [i + di, j + dj];
          if (!isFree(b.nav, ci, cj) || !b.nav.reach?.[cj * b.nav.nx + ci]) continue;
          const d = Math.hypot(di - (step - 1) / 2, dj - (step - 1) / 2);
          if (d < best) (best = d), (got = [ci, cj]);
        }
      }
      if (got) pts.push({ name: `cover_${got[0]}_${got[1]}`, at: centerOf(...got) });
    }
  }
  // 가장 가까운 것부터 잇는다 (길이를 재지 않고 곧은 거리로. 길찾기는 driver 가 한다)
  const out = [];
  let at = plan.spawns[0].at;
  while (pts.length) {
    let k = 0;
    for (let i = 1; i < pts.length; i++) {
      if (Math.hypot(pts[i].at[0] - at[0], pts[i].at[1] - at[1]) < Math.hypot(pts[k].at[0] - at[0], pts[k].at[1] - at[1])) k = i;
    }
    at = pts[k].at;
    out.push(pts.splice(k, 1)[0]);
  }
  return out;
}

function goalQueue(b, plan) {
  if (b.goal.kind === "goto") return [{ name: "goto", at: b.goal.to }];
  if (b.goal.kind === "cover") return coverQueue(b, plan);
  // hunt 와 knife 는 적을 찾아 맵을 훑는다. 구역과 지점, 병목만 돌면 길 옆으로 비낀 군인(볕골 장터 북서쪽)을 한 번도
  // 보지 못했다 (2026-11-01). huntStep(m) 눈금으로 닿는 곳을 가까운 데부터 훑고, 다 쓰러뜨리면 그때 끝난다
  if (["hunt", "knife"].includes(b.goal.kind)) return coverQueue(b, plan, BRAIN.huntStep);
  if (b.goal.kind === "tour") return areaQueue(b, plan);
  return [];
}

function nextTarget(b) {
  if (!b.queue.length) {
    if (b.goal.kind === "wander") b.queue.push({ name: "wander", at: randomReachable(b.nav, b.rng) });
    else if ((b.goal.kind === "hunt" || b.goal.kind === "knife") && !b.done) b.queue = areaQueue(b, b.nav.plan); // 다 못 쓰러뜨렸으면 다시 돈다
    else {
      b.done = true;
      return null;
    }
  }
  return b.queue.shift();
}

// 마우스로 시점을 (yaw, pitch) 쪽으로: 남은 각도의 share 몫, 한 틱에 maxDeg 까지. 픽셀은 정수 (브라우저의 movementX 처럼)
function lookToward(cur, want, share, maxDeg) {
  const k = VIEW.mouseSensitivity;
  const dyaw = Math.max(-deg(maxDeg), Math.min(deg(maxDeg), wrap(want.yaw - cur.yaw) * share));
  const dpitch = Math.max(-deg(maxDeg), Math.min(deg(maxDeg), (want.pitch - cur.pitch) * share));
  return { dx: Math.round(-dyaw / k), dy: Math.round(-dpitch / k) };
}

const angleTo = (eye, p) => ({ yaw: Math.atan2(-(p[0] - eye[0]), p[1] - eye[1]), pitch: Math.atan2(p[2] - eye[2], Math.hypot(p[0] - eye[0], p[1] - eye[1])) });

// 한 틱의 판단. 돌려주는 것: { keys: { forward, back, left, right, walk, jump, crouch, reload }, dx, dy, fire, alt, slot, aimAt }
export function think(b, obs) {
  const keys = { forward: false, back: false, left: false, right: false, walk: false, jump: false, crouch: false, reload: false };
  const out = { keys, dx: 0, dy: 0, fire: false, alt: false, slot: null, aimAt: null };
  if (obs.self.dead) {
    b.path = null;
    b.anchor = null;
    return out;
  }
  const w = obs.weapon;
  const knife = b.goal.kind === "knife";
  if (knife ? w.id !== "knife" : w.kind !== "gun") out.slot = knife ? 3 : 1; // 총을 든다 (knife 는 칼)
  if (w.kind === "gun" && w.ammo === 0 && !w.reloading) keys.reload = true;

  // 1) 보이는 적: 가장 가까운 것을 겨눠 쏜다 (멈춰서). knife 는 다가가 베고 찌른다.
  // hunt 는 이미 쓰러뜨린 적은 거른다. 쓰러진 적은 잠시 뒤 다시 서므로, 거르지 않으면 한자리에서 같은 적만
  // 되풀이해 쏘고 다른 적을 찾아가지 않는다 (2026-11-01 볕골에서 다섯 가운데 둘만 만났다)
  const seen = b.goal.kind === "hunt" ? obs.enemies.filter((e) => !b.kills.has(e.id)) : obs.enemies;
  if ((b.goal.kind === "hunt" || b.goal.kind === "tour" || knife) && seen.length) {
    const e = seen.reduce((a, c) => (c.dist < a.dist ? c : a));
    b.engaged = e.id;
    const want = angleTo(obs.self.eye, b.goal.head && e.head ? e.head : e.point);
    const cur = { yaw: obs.self.aimYaw, pitch: obs.self.aimPitch };
    Object.assign(out, lookToward(cur, want, BRAIN.aimShare, BRAIN.aimTurnDeg));
    const err = Math.hypot(wrap(want.yaw - cur.yaw), want.pitch - cur.pitch);
    out.aimAt = e.id;
    if (knife) {
      const flat = Math.hypot(e.point[0] - obs.self.eye[0], e.point[1] - obs.self.eye[1]);
      const to = [e.point[0], e.point[1]];
      // 뚫린 창으로 보이는 적은 담 너머다 (2026-11-02 볕골에 실내가 생기고 나서). 보인다고 앞으로만 밀면
      // 담에 붙어 0.5m 를 되풀이해 오갔다. 곧게 갈 수 없으면 적의 자리를 목표로 길을 찾아 돌아간다 (아래 2).
      const detour = flat > BRAIN.knifeFrom && !straight(b.nav, [obs.self.x, obs.self.y], to);
      if (!detour) {
        if (flat > BRAIN.knifeFrom) keys.forward = Math.abs(wrap(want.yaw - cur.yaw)) < deg(BRAIN.knifeTurnDeg);
        else if (w.id === "knife" && w.ready && err < deg(BRAIN.knifeTurnDeg)) {
          b.melee = (b.melee + 1) % BRAIN.knifeEvery;
          if (b.melee === 1) {
            b.stabNext = !b.stabNext;
            out[b.stabNext ? "alt" : "fire"] = true;
          }
        }
        b.anchor = null;
        return out;
      }
      if (b.target?.name !== "칼" || Math.hypot(b.target.at[0] - to[0], b.target.at[1] - to[1]) > BRAIN.arrive) {
        b.target = { name: "칼", at: to };
        b.path = null;
        b.stuckCount = 0;
      }
      out.aimAt = null;
    } else {
      if (b.goal.kind === "hunt" && !b.thrown && e.dist >= BRAIN.throwFrom) b.throwing = true;
      if (b.throwing) {
        // 4번 칸(첫 것은 세열 수류탄)을 들고, 겨눈 쪽으로 한 번 던진다 (던지는 각은 sim 이 조준보다 위로 올린다)
        out.slot = w.kind === "grenade" ? null : 4;
        if (w.kind === "grenade" && w.ready && err < deg(BRAIN.throwWithinDeg)) {
          out.fire = true;
          b.thrown = true;
          b.throwing = false;
        }
        return out;
      }
      if (w.kind === "gun" && w.ammo > 0 && w.ready && !w.reloading && err < deg(BRAIN.fireWithinDeg)) {
        b.burst = (b.burst + 1) % (BRAIN.burstOn + BRAIN.burstOff);
        out.fire = b.burst < BRAIN.burstOn;
      } else b.burst = 0;
      b.anchor = null;
      return out;
    }
  }
  b.engaged = null;
  b.burst = 0;
  if (w.kind === "gun" && w.ammo < (w.mag ?? 0) / 2 && !w.reloading) keys.reload = true;

  // 2) 길 따라 걷기
  const here = [obs.self.x, obs.self.y];
  if (!b.target) {
    b.target = nextTarget(b);
    b.path = null;
    b.stuckCount = 0;
    if (!b.target) return out;
  }
  if (!b.path) {
    b.path = findPath(b.nav, here, b.target.at);
    b.pi = 1;
    if (!b.path) {
      b.target = null; // 닿지 못하는 목표
      return out;
    }
  }
  while (b.pi < b.path.length && Math.hypot(b.path[b.pi][0] - here[0], b.path[b.pi][1] - here[1]) < BRAIN.arrive) b.pi++;
  if (b.pi >= b.path.length) {
    b.visits.push({ name: b.target.name, tick: obs.tick });
    b.target = null;
    if (b.goal.kind === "goto") b.done = true;
    return out;
  }
  const next = b.path[b.pi];
  // 길에서 흘러 다음 점까지 곧게 갈 수 없게 되면 (담이 사이에 듦) 그 자리에서 길을 다시 찾는다 (15틱마다 본다). 2026-11-23 5-13 편 마무리:
  // 담 사이 골목을 곧게 북쪽으로 가는 길에서, 훑어보며 여덟 방향 키로 걷다 동쪽으로 흘러 (44, 47) 의 안쪽 문으로 물탱크 집에 들어가, 다음 점을
  // 향해 방 모서리를 2.4초 눌렀다 (아래 막힘 규칙은 3초라 끼임을 재는 창 2초에 먼저 잡혔다)
  if (obs.tick % 15 === 0 && !straight(b.nav, here, next)) {
    b.path = null;
    return out;
  }
  // 적을 찾는 목표는 길 쪽을 보되 좌우로 훑어본다
  const scan = b.goal.kind === "hunt" || knife ? deg(BRAIN.scanDeg) * Math.sin((obs.tick * 2 * Math.PI) / BRAIN.scanTicks) : 0;
  const want = { yaw: Math.atan2(-(next[0] - here[0]), next[1] - here[1]) + scan, pitch: 0 };
  Object.assign(out, lookToward({ yaw: obs.self.yaw, pitch: obs.self.pitch }, want, 1, BRAIN.walkTurnDeg));
  const rel = wrap(want.yaw - obs.self.yaw); // + 는 왼쪽
  const a = Math.abs(rel);
  keys.forward = a < deg(67.5);
  keys.back = a > deg(112.5);
  keys.left = rel > deg(22.5) && rel < deg(157.5);
  keys.right = rel < -deg(22.5) && rel > -deg(157.5);

  // 3) 막힘: 이동 키를 누르는데 stuckSeconds 동안 거의 못 나아가면 옆으로 비키고 뛰며 길을 다시 찾는다
  if (b.sidestep > 0) {
    b.sidestep--;
    keys.forward = false;
    keys.back = true;
    keys[b.unstick > 0 ? "left" : "right"] = true;
    keys.jump = b.sidestep % 12 === 0;
    return out;
  }
  // 나아간 것은 '움직인 거리' 가 아니라 '다음 점까지 줄어든 거리' 로 잰다. 움직인 거리로 재면 담에 붙어 같은 자리를
  // 0.7m 씩 오가는 되풀이를 막힘으로 보지 못한다 (2026-11-02 볕골 실내: 가게 문 안쪽 구석에서 20초를 오갔다)
  const toNext = Math.hypot(next[0] - here[0], next[1] - here[1]);
  if (!b.anchor || b.anchor.pi !== b.pi || toNext < b.anchor.d - BRAIN.stuckMeters) b.anchor = { pi: b.pi, d: toNext, tick: obs.tick };
  else if (obs.tick - b.anchor.tick > BRAIN.stuckSeconds * TICKS) {
    b.stuckCount++;
    b.anchor = null;
    b.unstick = b.rng() < 0.5 ? 1 : -1;
    b.sidestep = 24;
    b.path = null;
    if (b.stuckCount >= BRAIN.giveUp) b.target = null;
  }
  return out;
}
