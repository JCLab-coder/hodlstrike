// 봇의 판단 (기획서 5-3, docs/봇.md 2-3). 알아챈 것(percept, 그 팀의 사람 화면이 받는 round 소식 포함)과 지도로 할 일 일곱에 점수를
// 매겨 고르고, 몸(body.js)에 '어디로, 어디를 볼까, E 를 누를까' 를 건넨다. 바꿀 때는 지금 일보다 HOLD 만큼 높아야 바꾼다.
//   공격: 줍기, 설치, 지점으로, 지킴(설치 뒤)   수비: 해체, 지킴   둘 다: 쫓기, 물러남
// 같은 팀의 자리는 본 것만 안다 (팀 알리기는 5-4). 같은 씨앗, 같은 알아챈 것이면 같은 판단.

import { openAround, spotsNear } from "./map.js";
import * as dm from "../sim/dmath.js";

export const MIND = {
  hold: 10, // 할 일을 바꾸는 점수 차
  pickupMeters: 120, // 떨어진 폭탄이 이 안이면 주우러 간다 (맵 어디서나. 처음 40m 는 먼 폭탄을 두고 지점으로 갔다)
  retreatHp: 35, // 이 아래에서 상대가 보이면 물러난다
  plantArrive: 0.3, // 설치 자리에 이만큼 다가가면 선다 (설치하며 0.1m 넘게 움직이면 처음부터, 기획서 4-2)
  doorMeters: 1.6, // 지킬 자리에서 뺄 출입구 둘레 (m)
  openShare: 0.55, // 지킬 자리 둘레 1.2m 의 걷는 칸 몫이 이보다 작으면 좁은 길로 보고 뺀다
  defuseArrive: 1.3, // 폭탄에서 이 안에 서고, 1.4m 안이면 E (해체 거리 1.5m, 기획서 4-2)
};

const bearing = (a, b) => dm.atan2(-(b[0] - a[0]), b[1] - a[1]);
const dist = (a, b) => dm.hypot(a[0] - b[0], a[1] - b[1]);

function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// stay: { at, lookYaw } 이면 할 일 없이 그 자리에서 그쪽을 본다 (장면 판). 싸움은 몸이 그대로 한다
export function createMind({ map, seed = 1, stay = null }) {
  return { map, rng: mulberry32(seed), stay, task: null, score: -Infinity, roundKey: null, site: null, spot: null, look: null };
}

// 지킬 자리로 쓰지 않는 엄폐 자리: 평면도의 열린 출입구(닫힌 문짝 말고) doorMeters 안이거나, 둘레 1.2m 의 걷는 칸 몫이 openShare
// 아래인 좁은 길 (거기 앉으면 같은 팀이 지나가지 못한다. 2026-11-12 장터 가게 문, 우물터 남쪽 담 밑 길)
const byDoor = (map, at) => (map.plan.doors ?? []).some((d) => d.kind !== "closed" && dist(d.at, at) < MIND.doorMeters) || openAround(map, at, 1.2) < MIND.openShare;
const siteOf = (map, id) => map.plan.sites.find((s) => s.id === id);
const siteCenter = (s) => [(s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2];

// 라운드가 바뀌면: 공격은 갈 지점을 씨앗으로, 수비는 자리 번호로 지킬 지점과 그 지점의 엄폐 자리를 고른다
function newRound(m, pc, r) {
  const sites = m.map.plan.sites;
  const me = pc.me;
  const attack = me.team === r.attack;
  m.site = attack ? sites[Math.floor(m.rng() * sites.length)].id : sites[me.id % sites.length].id;
  // 지킬 자리는 열린 출입구 곁이 아닌 엄폐 자리만 (문간에 앉으면 같은 팀이 지나가지 못한다, 2026-11-12 장터 가게 문)
  const covers = m.map.covers.filter((c) => c.site === m.site && !byDoor(m.map, c.at));
  const plants = m.map.plants.filter((p) => p.site === m.site);
  const pickFrom = (arr) => (arr.length ? arr[Math.floor(m.rng() * arr.length)] : null);
  // 엄폐 자리는 자리 번호로 나눈다 (같은 팀이 한 자리로 몰려 서로 밀지 않게. 수비는 두 지점에 번갈아 서므로 번호의 반으로)
  const cover = covers.length ? covers[(attack ? me.id : Math.floor(me.id / sites.length)) % covers.length] : null;
  m.spot = cover ? { at: cover.at, choke: m.map.chokes.find((c) => c.id === cover.choke) } : { at: siteCenter(siteOf(m.map, m.site)), choke: null };
  m.plant = pickFrom(plants)?.at ?? siteCenter(siteOf(m.map, m.site));
  m.task = null;
  m.score = -Infinity;
}

// 할 일마다 { score, intent } (할 수 없으면 null)
function options(m, pc) {
  const me = pc.me;
  const here = [me.x, me.y];
  const r = pc.round;
  const b = r.bomb ?? {};
  const attack = me.team === r.attack;
  const planted = r.planted !== null && r.planted !== undefined;
  const enemies = pc.seen.filter((x) => x.team !== me.team);
  const recent = pc.memory.seen.filter((x) => x.team !== me.team);
  const o = {};
  if (attack) {
    if (!planted && b.dropped && dist(here, b.dropped.at) <= MIND.pickupMeters) {
      // 닿아야 하는 일: 폭탄 0.7m 안의 걷는 칸을 차례로 (줍기 거리 0.8m. 모퉁이에 떨어지면 한쪽에서는 그 거리까지 못 가 1.4 ~ 1.8m 에
      // 멈춰 섰다, 2026-11-12 우물터 쪽문)
      if (m.dropFor !== b.dropped.since) (m.dropFor = b.dropped.since), (m.dropRing = spotsNear(m.map, b.dropped.at, 0.7));
      o.pickup = { score: 85 - dist(here, b.dropped.at) / 10, intent: { goal: m.dropRing[0] ?? b.dropped.at.slice(0, 2), ring: m.dropRing.length ? m.dropRing : null, arrive: 0.25 } };
    }
    if (!planted && b.carrier === me.id) {
      // 지점 네모 안(가장자리에서 0.6m 안쪽)에 들어서면 그 자리에서 설치한다. 설치 자리는 들어가는 목표일 뿐 (그 자리에 같은 팀이
      // 서 있어 닿지 못하고 300번 끼였다, 2026-11-12)
      const sr = siteOf(m.map, m.site).rect;
      const inside = here[0] > sr[0] + 0.6 && here[1] > sr[1] + 0.6 && here[0] < sr[2] - 0.6 && here[1] < sr[3] - 0.6;
      const atSpot = inside || dist(here, m.plant) <= MIND.plantArrive + 0.05;
      o.plant = { score: 90, intent: { goal: m.plant, arrive: MIND.plantArrive, use: atSpot, keepUse: b.planting?.id === me.id } };
    }
    if (!planted) o.goSite = { score: 50, intent: { goal: m.spot.at, arrive: 0.6, look: m.spot.choke ? bearing(m.spot.at, m.spot.choke.mid) : null } };
    if (planted && b.at) {
      const list = m.map.covers.filter((c) => dist(c.at, b.at) < 14 && !byDoor(m.map, c.at)).sort((a, c) => dist(a.at, b.at) - dist(c.at, b.at));
      const near = list.length ? list[me.id % list.length] : { at: b.at.slice(0, 2), choke: null };
      const ch = m.map.chokes.find((c) => c.id === near.choke);
      o.hold = { score: 60, intent: { goal: near.at, arrive: 0.6, look: ch ? bearing(near.at, ch.mid) : null, crouch: dist(here, near.at) < 0.8 } };
    }
  } else {
    if (planted && b.at) {
      const close = dist(here, b.at) <= 1.4;
      // 설 자리: 폭탄 1.35m 안의 걷는 칸 (설치된 틱마다 한 번 뽑는다)
      if (m.ringFor !== r.planted) (m.ringFor = r.planted), (m.ring = spotsNear(m.map, b.at, 1.35));
      // 같은 팀이 이미 폭탄 곁(1.4m 안)에 나보다 가까이 있으면 해체는 그에게 두고 둘레를 지킨다 (여럿이 한 자리로 몰려 밀었다)
      const mateAtBomb = pc.seen.some((x) => x.team === me.team && dist(x.at, b.at) < 1.4 && dist(x.at, b.at) < dist(here, b.at));
      if (mateAtBomb && b.defusing?.id !== me.id) {
        // 그 자리에 서서 폭탄 반대쪽(바깥)을 본다. 엄폐 자리로 가게 했더니 공격의 설치 뒤 지킴과 같은 자리로 몰려 서로 밀었다
        o.guard = { score: 75, intent: { goal: null, look: bearing(b.at, here), crouch: true } };
      } else
      o.defuse = { score: enemies.length ? 70 : 95, intent: { goal: m.ring[0] ?? b.at.slice(0, 2), ring: m.ring, arrive: 0.35, use: close, keepUse: b.defusing?.id === me.id, look: close ? bearing(here, b.at) : null, lookPitch: close ? -0.6 : 0 } };
    }
    o.hold = { score: 50, intent: { goal: m.spot.at, arrive: 0.6, look: m.spot.choke ? bearing(m.spot.at, m.spot.choke.mid) : null, crouch: dist(here, m.spot.at) < 0.8 } };
  }
  // 쫓기: 기억한 상대나 들은 총소리, 발소리 (가장 새 것). 폭탄 주인은 쫓지 않는다
  const lastSeen = recent.reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  const heard = [...pc.heard, ...pc.memory.heard].filter((h) => h.kind === "shot" || h.kind === "step").reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  if (b.carrier !== me.id) {
    const base = attack && !planted ? 45 : 65;
    if (lastSeen) o.chase = { score: base + 5, intent: { goal: lastSeen.at.slice(0, 2), arrive: 1.0 } };
    else if (heard) {
      const d = heard.dist === "near" ? 5 : heard.dist === "mid" ? 14 : 26;
      o.chase = { score: base - 5, intent: { goal: [here[0] - dm.sin(heard.dir) * d, here[1] + dm.cos(heard.dir) * d], arrive: 2.0 } };
    }
  }
  // 물러남: 체력이 낮은데 상대가 보이거나 막 보였다. 가장 가까운 엄폐 자리 가운데 상대에게서 멀어지는 것
  const threat = enemies[0] ?? lastSeen;
  if (me.hp < MIND.retreatHp && threat) {
    const cands = m.map.covers.filter((c) => dist(c.at, here) < 15 && dist(c.at, threat.at) > dist(here, threat.at));
    const c = cands.sort((a, d) => dist(a.at, here) - dist(d.at, here))[0];
    if (c) o.retreat = { score: 85, intent: { goal: c.at, arrive: 0.5, crouch: true } };
  }
  return o;
}

// 한 틱: intent { task, goal, arrive, look, lookPitch, use, keepUse, crouch }
export function decide(m, pc) {
  if (m.stay) return { task: "stay", goal: null, look: m.stay.lookYaw };
  const r = pc.round;
  if (!pc.me || pc.me.dead || !r) return { task: "none", goal: null };
  const key = `${r.round}:${r.attack}:${r.since}`;
  if (r.phase === "prep" && m.roundKey !== key) (m.roundKey = key), newRound(m, pc, r);
  if (!m.site) newRound(m, pc, r);
  if (r.phase !== "fight" || r.result) return { task: "wait", goal: null };
  const o = options(m, pc);
  let best = null;
  for (const [name, v] of Object.entries(o)) if (!best || v.score > best[1].score) best = [name, v];
  if (!best) return { task: "none", goal: null };
  const cur = m.task && o[m.task];
  // 설치와 해체는 하던 중이면 그대로 (E 를 떼면 처음부터)
  const busy = cur && cur.intent.keepUse;
  if (!cur || (!busy && best[1].score > cur.score + MIND.hold)) m.task = best[0];
  return { task: m.task, ...o[m.task].intent };
}
