// 봇의 판단 (기획서 5-3, docs/봇.md 2-3). 알아챈 것(percept, 그 팀의 사람 화면이 받는 round 소식 포함)과 지도로 할 일 일곱에 점수를
// 매겨 고르고, 몸(body.js)에 '어디로, 어디를 볼까, E 를 누를까' 를 건넨다. 바꿀 때는 지금 일보다 HOLD 만큼 높아야 바꾼다.
//   공격: 줍기, 설치, 지점으로, 지킴(설치 뒤)   수비: 해체, 지킴   둘 다: 쫓기, 물러남
// 같은 팀의 자리는 본 것만 안다. 팀 작전 (5-4): 같은 팀 봇끼리는 팀 알림판(알아챈 것의 team, shared/bot/team.js)으로 사람이 팀 채팅으로
// 알릴 만큼만 나눈다: 공격은 처음 말한 봇이 고른 지점으로 함께 가고, 수비는 말한 차례로 두 지점에 나뉜다.
// 알림판이 없으면 (5-3 의 하네스 판) 저마다 고른다. 같은 씨앗, 같은 알아챈 것이면 같은 판단.
// 자유 방 (라운드가 없다, 5-7): 찾아다니기 (hunt).

import { findRoute, lineBlocked, openAround, randomSpot, spotsNear } from "./map.js";
import { BOMB } from "../rules.js";
import * as dm from "../sim/dmath.js";

export const MIND = {
  hold: 10, // 할 일을 바꾸는 점수 차
  pickupMeters: 120, // 떨어진 폭탄이 이 안이면 주우러 간다 (맵 어디서나. 처음 40m 는 먼 폭탄을 두고 지점으로 갔다)
  retreatHp: 35, // 이 아래에서 상대가 보이면 물러난다
  plantArrive: 0.3, // 설치 자리에 이만큼 다가가면 선다 (설치하며 0.1m 넘게 움직이면 처음부터, 기획서 4-2)
  doorMeters: 1.6, // 지킬 자리에서 뺄 출입구 둘레 (m)
  openShare: 0.55, // 지킬 자리 둘레 1.2m 의 걷는 칸 몫이 이보다 작으면 좁은 길로 보고 뺀다
  defuseArrive: 1.3, // 폭탄에서 이 안에 서고, 1.4m 안이면 E (해체 거리 1.5m, 기획서 4-2)
  bombTicks: BOMB.bombSeconds * 60,
  rifleSpeed: 4.6, // 소총을 든 뛰는 빠르기 (5 m/s × 0.92, shared/weapons.js)
  routeStretch: 1.3, // 곧은 거리 → 길 길이 어림
  pushSlack: 4, // 걸으며 쏘기 시작의 여유 (초)
  pushNear: 40, // 폭탄 이 안에서는 늘 걸으며 쏜다 (m). 15m 로 넓혀 보니 끼임이 라운드마다 0.10 으로 늘고 셋째 셈은 87% (2026-11-12). (5-5 에서 6 → 40: 설치 뒤 공격이 폭탄을 보며 지키게 되자 멀리서 서서 싸우다 쓰러져 셋째 셈 78%. 싸우며 걸을 때는 Shift 로 걷고 폭탄 5m 안은 뛴다. 800라운드 판에서 6m 86.9%, 12m 87.2%, 40m 90.3%, 100m 85.2%)
  holdChase: 18, // 설치 전 수비가 쫓는 상대: 지킬 자리에서 이 안 (m)
  stageOut: 5, // 공격이 모이는 자리: 목 바깥으로 이만큼 (m)
  stageNear: 6, // 모이는 자리 이 안에 같은 팀이 둘 보이면 (셋이 모이면) 넘는다 (m)
  stageWait: 300, // 모이는 자리에 닿은 뒤 이 틱이 지나면 넘는다 (5초)
  stageMax: 1500, // 싸움이 열린 뒤 이 틱이 지나면 모이지 않고 넘는다 (25초)
  nadeRadius: 6.5, // 보인 세열이 이 안이면 피한다 (터지는 반지름 6m, shared/weapons.js 에 여유 0.5m)
  nadeForget: 100, // 보인 세열을 이 틱 동안 쥔다 (손을 떠나 1.6초에 터진다. 돌아서 안 보여도 피하던 것을 잇는다)
  nadeLook: 9, // 피할 자리를 이 안에서 찾는다 (m)
  nadeAhead: 0.7, // 날아오는 수류탄의 이만큼 뒤 자리를 어림한다 (초)
  nadeSafe: 8, // 피할 자리: 수류탄에서 이만큼 밖이거나 담에 가린 곳 (반지름 6m 바로 밖으로 가면 어림이 어긋날 때 맞았다)
  crouchEye: 1.05, // 앉은 눈 (PLAYER.crouchEyeHeight)
  standEye: 1.7, // 선 눈 (PLAYER.eyeHeight)
  stopLook: 10, // 해체를 막으러 갈 자리를 폭탄 이 안에서 찾는다 (m)
  stopNear: 8, // 폭탄 이 안의 공격만 해체를 막으러 간다 (m. 12m 이면 800라운드 판의 공격 승 60.75%, 8m 는 49.6%)
  // 자유 방의 찾아다니기 (5-7): 본 자리, 들은 자리가 없으면 맵의 걷는 칸 가운데 roamMin ~ roamMax 길 안의 곳으로 걸어간다. 다 오거나 roamTicks 가
  // 지나면 다른 곳 (서 있기만 하지 않는다. 저자가 본 '아무것도 안 하고 서 있는 더미', 기획서 5-7)
  roamMin: 15,
  roamMax: 60,
  roamTicks: 1800,
  mateDeg: 25, // 보이는 같은 팀 쪽 이 안의 발소리는 그 사람 것으로 본다 (body.js 의 ALERT.mateDeg 와 같다)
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

// stay: { at, lookYaw, crouch } 이면 할 일 없이 그 자리에서 그쪽을 본다 (장면 판. crouch 면 앉아서, 5-7). 싸움은 몸이 그대로 한다
// site: 그 지점으로 정한다 (장면 판, 5-5 의 '다른 지점으로 돌기'. 없으면 알림판과 씨앗으로 고른다)
export function createMind({ map, seed = 1, stay = null, site = null }) {
  return { map, rng: mulberry32(seed), stay, forceSite: site, task: null, score: -Infinity, roundKey: null, site: null, spot: null, look: null, say: [], order: 0, nadeMem: new Map(), dodge: null };
}

// 지킬 자리로 쓰지 않는 엄폐 자리: 평면도의 열린 출입구(닫힌 문짝 말고) doorMeters 안이거나, 둘레 1.2m 의 걷는 칸 몫이 openShare
// 아래인 좁은 길 (거기 앉으면 같은 팀이 지나가지 못한다. 2026-11-12 장터 가게 문, 우물터 남쪽 담 밑 길)
// 자리마다 한 번만 셈해 지도에 쥔다 (openAround 가 둘레 칸 수백을 본다. 설치 뒤 지킴이 틱마다 엄폐 자리 스물넷을 다시 셈해 봇 열 방의
// 한 틱이 40ms 넘게 튀었다, 2026-11-12 5-4)
const doorMemo = new WeakMap();
function byDoor(map, at) {
  let memo = doorMemo.get(map);
  if (!memo) doorMemo.set(map, (memo = new Map()));
  const key = `${at[0]},${at[1]}`;
  let v = memo.get(key);
  if (v === undefined) memo.set(key, (v = (map.plan.doors ?? []).some((d) => d.kind !== "closed" && dist(d.at, at) < MIND.doorMeters) || openAround(map, at, 1.2) < MIND.openShare));
  return v;
}
const siteOf = (map, id) => map.plan.sites.find((s) => s.id === id);
const siteAt = (map, at) => map.plan.sites.find(({ rect: q }) => at[0] >= q[0] && at[1] >= q[1] && at[0] <= q[2] && at[1] <= q[3])?.id ?? null;
const siteCenter = (s) => [(s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2];

// 라운드가 바뀌면: 공격은 갈 지점을 씨앗으로, 수비는 자리 번호로 지킬 지점과 그 지점의 엄폐 자리를 고른다
function newRound(m, pc, r) {
  const sites = m.map.plan.sites;
  const me = pc.me;
  const attack = me.team === r.attack;
  const calls = pc.team ?? null;
  if (calls) {
    // 팀 작전 (5-4): 공격은 알림판에 먼저 적힌 지점으로 (없으면 내가 고르고 알린다), 차례는 '간다' 를 말한 차례.
    // 수비는 지키겠다고 말한 사람이 적은 지점 (같으면 자리 번호로), 차례는 그 지점에서 말한 차례
    if (attack) {
      // 지점과 넘을 목: 먼저 말한 봇이 고른다 (목은 그 지점의 목 가운데 내 자리에서 가까운 둘 가운데 하나)
      const plan = calls.find((c) => c.kind === "site");
      m.site = m.forceSite ?? (plan ? plan.site : sites[Math.floor(m.rng() * sites.length)].id);
      let choke = plan?.choke ?? null;
      if (!plan) {
        const near = m.map.chokes.filter((c) => c.site === m.site).sort((a, c) => dist(a.mid, [me.x, me.y]) - dist(c.mid, [me.x, me.y]));
        choke = near.length ? near[Math.floor(m.rng() * Math.min(2, near.length))].id : null;
        m.say.push({ kind: "site", site: m.site, choke });
      }
      m.order = calls.filter((c) => c.kind === "go").length;
      m.say.push({ kind: "go", site: m.site });
      // 모이는 자리: 그 목의 바깥 (지점 가운데에서 목 가운데로 MIND.stageOut 만큼 더 나간 곳) 둘레의 걷는 칸을 차례로
      const ch = m.map.chokes.find((c) => c.id === choke);
      if (ch) {
        const sc = siteCenter(siteOf(m.map, m.site));
        const d = dist(ch.mid, sc) || 1;
        const pt = [ch.mid[0] + ((ch.mid[0] - sc[0]) / d) * MIND.stageOut, ch.mid[1] + ((ch.mid[1] - sc[1]) / d) * MIND.stageOut];
        const spots = spotsNear(m.map, pt, 3);
        m.stage = spots.length ? spots[(m.order * 5) % spots.length] : null;
      } else m.stage = null;
      m.staged = !m.stage;
      m.stageAt = null;
    } else {
      const n = (id) => calls.filter((c) => c.kind === "hold" && c.site === id).length;
      const fewest = Math.min(...sites.map((x) => n(x.id)));
      const pick = sites.filter((x) => n(x.id) === fewest);
      m.site = m.forceSite ?? pick[me.id % pick.length].id;
      m.order = n(m.site);
      m.say.push({ kind: "hold", site: m.site });
    }
  } else {
    m.stage = null;
    m.staged = true;
    m.site = m.forceSite ?? (attack ? sites[Math.floor(m.rng() * sites.length)].id : sites[me.id % sites.length].id);
    m.order = attack ? me.id : Math.floor(me.id / sites.length);
  }
  // 지킬 자리는 열린 출입구 곁이 아닌 엄폐 자리만 (문간에 앉으면 같은 팀이 지나가지 못한다, 2026-11-12 장터 가게 문)
  const covers = m.map.covers.filter((c) => c.site === m.site && !byDoor(m.map, c.at));
  const plants = m.map.plants.filter((p) => p.site === m.site);
  const pickFrom = (arr) => (arr.length ? arr[Math.floor(m.rng() * arr.length)] : null);
  // 엄폐 자리는 차례로 나눈다 (같은 팀이 한 자리로 몰려 서로 밀지 않게). 알림판이 있으면 목마다 돌려 가며 (같은 길로 몰리지 않게)
  const cover = covers.length ? (calls ? byChoke(covers, m.order) : covers[m.order % covers.length]) : null;
  m.spot = cover ? { at: cover.at, choke: m.map.chokes.find((c) => c.id === cover.choke) } : { at: siteCenter(siteOf(m.map, m.site)), choke: null };
  m.plant = pickFrom(plants)?.at ?? siteCenter(siteOf(m.map, m.site));
  m.task = null;
  m.score = -Infinity;
}

// at 둘레 1.5m 안의 가장 가까운 걷는 칸 (0.5m 칸으로 어림해 잠깐 쥔다)
function walkSpot(m, at) {
  const key = `${Math.round(at[0] * 2)},${Math.round(at[1] * 2)}`;
  if (m.spotKey !== key) (m.spotKey = key), (m.spotAt = spotsNear(m.map, at, 1.5)[0] ?? null);
  return m.spotAt;
}

// 차례 k 의 엄폐 자리: 목마다 돌려 가며 (목 차례는 평면도의 차례), 같은 목 안에서는 그다음
function byChoke(covers, k) {
  const ids = [...new Set(covers.map((c) => c.choke))];
  const of = (id) => covers.filter((c) => c.choke === id);
  const g = of(ids[k % ids.length]);
  return g[Math.floor(k / ids.length) % g.length];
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
  // 목을 넘기 전 (5-4): 모이는 자리로. 셋이 모였거나, 닿은 지 stageWait, 싸움 stageMax, 같은 팀이 '넘는다' 를 알렸으면 넘는다
  if (attack && !planted && !m.staged) {
    if (m.stageAt === null && dist(here, m.stage) < 1.5) m.stageAt = pc.tick;
    const mates = pc.seen.filter((x) => x.team === me.team && dist(x.at, m.stage) < MIND.stageNear).length;
    const called = (pc.team ?? []).some((c) => c.kind === "cross");
    if (called || pc.tick - r.since > MIND.stageMax || (m.stageAt !== null && (mates >= 2 || pc.tick - m.stageAt > MIND.stageWait)) || enemies.length) {
      m.staged = true;
      if (!called) m.say.push({ kind: "cross" });
    }
  }
  const staging = attack && !planted && !m.staged;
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
      o.plant = { score: 90, intent: staging ? { goal: m.stage, arrive: 0.6 } : { goal: m.plant, arrive: MIND.plantArrive, use: atSpot, keepUse: b.planting?.id === me.id } };
    }
    if (!planted) o.goSite = { score: 50, intent: staging ? { goal: m.stage, arrive: 0.6, look: bearing(m.stage, siteCenter(siteOf(m.map, m.site))) } : { goal: m.spot.at, arrive: 0.6, look: m.spot.choke ? bearing(m.spot.at, m.spot.choke.mid) : null } };
    if (planted && b.at) {
      // 알림판이 있으면 (5-4) 설치한 지점 안의 엄폐 자리를 차례로 (지점 안에서 지킨다), 없으면 폭탄 14m 안의 엄폐 자리를 자리 번호로
      // 설치마다 한 번 고른다
      if (m.holdFor !== r.planted) {
        m.holdFor = r.planted;
        // 폭탄이 보이는 엄폐 자리부터 (앉은 눈에서 폭탄까지 탄 판정 선이 트였다, 5-5). 목에서만 숨고 폭탄을 못 보는 자리에 앉으면
        // 해체하는 수비를 아무도 보지 못했다 (2026-11-12 진단: 설치된 틱에 공격 4.2명 대 수비 3.1명인데 수비가 해체로 63%)
        const seesBomb = (c) => !lineBlocked(m.map, [c.at[0], c.at[1], MIND.crouchEye], [b.at[0], b.at[1], 0.4]);
        const order = (arr) => arr.map((c) => [seesBomb(c) ? 0 : 1, dist(c.at, b.at), c]).sort((a, c) => a[0] - c[0] || a[1] - c[1]).map((x) => x[2]);
        const inSite = pc.team ? order(m.map.covers.filter((c) => c.site === siteAt(m.map, b.at) && !byDoor(m.map, c.at))) : [];
        const list = inSite.length ? inSite : order(m.map.covers.filter((c) => dist(c.at, b.at) < 14 && !byDoor(m.map, c.at)));
        m.holdSpot = list.length ? list[(inSite.length ? m.order : me.id) % list.length] : { at: b.at.slice(0, 2), choke: null };
      }
      const near = m.holdSpot;
      const ch = m.map.chokes.find((c) => c.id === near.choke);
      o.hold = { score: 60, intent: { goal: near.at, arrive: 0.6, look: ch ? bearing(near.at, ch.mid) : null, crouch: dist(here, near.at) < 0.8 } };
      // 해체가 시작되면 (화면의 해체 진행 줄, round 소식의 defusing) 폭탄이 보이는 가까운 자리로 가서 폭탄을 본다 (5-5. 사람은 해체 소리와
      // 진행 줄을 듣고 보면 폭탄을 들여다본다)
      if (b.defusing && dist(here, b.at) <= MIND.stopNear) {
        if (m.stopFor !== b.defusing.since) {
          m.stopFor = b.defusing.since;
          const ok = (c) => dist(c, b.at) >= 2.5 && !lineBlocked(m.map, [c[0], c[1], MIND.standEye], [b.at[0], b.at[1], 0.6]);
          m.stopAt = ok(here) ? here.slice() : (spotsNear(m.map, b.at, MIND.stopLook).filter(ok).sort((a, c) => dist(a, here) - dist(c, here))[0] ?? null);
        }
        if (m.stopAt) o.stop = { score: 88, intent: { goal: m.stopAt, arrive: 0.5, look: bearing(m.stopAt, b.at), lookPitch: -0.15 } };
      }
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
      } else {
      // 폭탄 시계가 모자라면 (남은 시간 < 폭탄까지 어림 + 해체 + 여유) 또는 폭탄 6m 안이면 상대가 보여도 폭탄 쪽으로 걸으며 쏜다 (push).
      // 서서 싸우면 지키는 공격과 맞서다 시계가 가고 쓰러진다 (2026-11-12, 셋째 셈 82.7%). 늘 걸으며 쏘게 하면 보통 수비가 쉬운 지킴을
      // 거의 다 이겨 (수비 98%) 난이도 갈림이 89% 로 금 밖이었다
      const left = r.planted + MIND.bombTicks - pc.tick;
      const need = ((dist(here, b.at) * MIND.routeStretch) / MIND.rifleSpeed + BOMB.defuseSeconds + MIND.pushSlack) * 60;
      const push = left < need || dist(here, b.at) < MIND.pushNear;
      o.defuse = { score: enemies.length ? 80 : 95, intent: { goal: m.ring[0] ?? b.at.slice(0, 2), ring: m.ring, arrive: 0.35, use: close, keepUse: b.defusing?.id === me.id, look: close ? bearing(here, b.at) : null, lookPitch: close ? -0.6 : 0, push, dashTo: b.at } };
      }
    }
    o.hold = { score: 50, intent: { goal: m.spot.at, arrive: 0.6, look: m.spot.choke ? bearing(m.spot.at, m.spot.choke.mid) : null, crouch: dist(here, m.spot.at) < 0.8 } };
  }
  // 쫓기: 기억한 상대나 들은 총소리, 발소리 (가장 새 것). 폭탄 주인은 쫓지 않는다
  const lastSeen = recent.reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  const heard = [...pc.heard, ...pc.memory.heard].filter((h) => h.kind === "shot" || h.kind === "step").reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  if (b.carrier !== me.id) {
    const base = attack && !planted ? 45 : 65;
    // 설치 전 수비는 (알림판이 있으면, 5-4) 지킬 자리 MIND.holdChase 안의 상대만 쫓는다. 다른 지점의 총소리를 쫓아 자리를 비우면
    // 두 지점에 나뉜 수비가 한쪽으로 몰린다
    const keep = pc.team && !attack && !planted ? (at) => dist(at, m.spot.at) < MIND.holdChase : () => true;
    // 쫓을 자리는 그 둘레 1.5m 안의 걷는 칸으로 (상자 위나 담 너머의 어림으로 가면 닿지 못하고 부딪치기를 되풀이한다,
    // 2026-11-12 5-4: 지점 안 두 자리에서 2초 제자리의 대부분). 걷는 칸이 없으면 쫓지 않는다
    const seenAt = lastSeen && keep(lastSeen.at) ? walkSpot(m, lastSeen.at) : null;
    if (seenAt) o.chase = { score: base + 5, intent: { goal: seenAt, arrive: 1.0 } };
    else if (heard) {
      const d = heard.dist === "near" ? 5 : heard.dist === "mid" ? 14 : 26;
      const at = [here[0] - dm.sin(heard.dir) * d, here[1] + dm.cos(heard.dir) * d];
      const g = keep(at) ? walkSpot(m, at) : null;
      if (g) o.chase = { score: base - 5, intent: { goal: g, arrive: 2.0 } };
    }
  }
  // 물러남: 체력이 낮은데 상대가 보이거나 막 보였다. 가장 가까운 엄폐 자리 가운데 상대에게서 멀어지는 것
  const threat = enemies[0] ?? lastSeen;
  // 설치 뒤에는 물러나지 않는다: 수비는 폭탄 시계가 가고, 공격은 등을 보이며 엄폐 자리로 가다 쓰러졌다 (2026-11-12 5-5 진단: 설치 뒤
  // 쓰러진 공격의 할 일 가운데 물러남이 123 / 234)
  if (me.hp < MIND.retreatHp && threat && !(planted && !attack)) {
    const cands = m.map.covers.filter((c) => dist(c.at, here) < 15 && dist(c.at, threat.at) > dist(here, threat.at));
    const c = cands.sort((a, d) => dist(a.at, here) - dist(d.at, here))[0];
    if (c) o.retreat = { score: 85, intent: { goal: c.at, arrive: 0.5, crouch: true } };
  }
  return o;
}

// 수류탄 피하기 (5-5): 보인 세열(감각의 nades, 사람 화면이 그리는 것)이 터지면 닿을 거리면, 그 자리에서 반지름 밖이거나 담에 가린
// 가까운 걷는 칸으로 뛴다 (싸우던 중이면 겨누고 쏘며 걷는다). 설치와 해체를 하던 중이면 잇는다
function dodgeOf(m, pc) {
  const me = pc.me;
  const here = [me.x, me.y];
  // 날아오는 수류탄은 본 두 자리로 빠르기를 어림해 nadeAhead 초 뒤 자리까지 본다 (사람은 궤적을 보고 떨어질 곳을 어림한다)
  for (const n of pc.nades ?? []) {
    if (n.type !== "frag") continue;
    const old = m.nadeMem.get(n.key);
    const dt = old ? pc.tick - old.tick : 0;
    const v = old && dt > 0 && !n.resting ? [((n.at[0] - old.at[0]) / dt) * 60, ((n.at[1] - old.at[1]) / dt) * 60] : old?.v ?? [0, 0];
    m.nadeMem.set(n.key, { at: n.at, tick: pc.tick, v: n.resting ? [0, 0] : v });
  }
  let threat = null;
  for (const [k, v] of m.nadeMem) {
    if (pc.tick - v.tick > MIND.nadeForget) {
      m.nadeMem.delete(k);
      continue;
    }
    // 바닥 가까이(0.5m 아래) 내려왔으면 그 자리, 아직 높이 날면 어림한 자리
    const ahead = v.at[2] < 0.5 ? v.at : [v.at[0] + v.v[0] * MIND.nadeAhead, v.at[1] + v.v[1] * MIND.nadeAhead, v.at[2]];
    const d = Math.min(dist(here, v.at), dist(here, ahead));
    if (d < MIND.nadeRadius && (!threat || d < threat.d)) threat = { key: k, at: ahead, d };
  }
  const b = pc.round?.bomb;
  if (!threat || b?.planting?.id === me.id || b?.defusing?.id === me.id) return (m.dodge = null);
  // 피할 자리: 수류탄이 1.5m 넘게 움직였거나 (아직 날아간다) 처음이면 다시 고른다
  if (!m.dodge || m.dodge.key !== threat.key || dist(m.dodge.at, threat.at) > 2.5) {
    const from = [threat.at[0], threat.at[1], Math.max(threat.at[2], 0.3)];
    // 수류탄에서 멀어지는 쪽 자리만 (수류탄 쪽으로 지나가지 않게)
    const away = [here[0] - threat.at[0], here[1] - threat.at[1]];
    const cands = spotsNear(m.map, here, MIND.nadeLook).filter((c) => (c[0] - here[0]) * away[0] + (c[1] - here[1]) * away[1] >= 0);
    const safe = cands.find((c) => dist(c, threat.at) >= MIND.nadeSafe || lineBlocked(m.map, from, [c[0], c[1], 1.0]));
    const goal = safe ?? cands.reduce((a, c) => (!a || dist(c, threat.at) > dist(a, threat.at) ? c : a), null);
    m.dodge = goal ? { key: threat.key, at: threat.at.slice(), goal } : null;
  }
  return m.dodge ? { task: "dodge", goal: m.dodge.goal, arrive: 0.3, push: true } : null;
}

// 자유 방 (라운드 없음, 5-7): 피하기, 물러남 (체력이 낮은데 상대가 보이거나 막 보였다), 쫓기 (본 자리, 들은 총소리와 발소리), 없으면 찾아다니기.
// 쓰러지면 3초 뒤 다시 태어난다 (3단계 그대로). 같은 씨앗, 같은 알아챈 것이면 같은 판단
function hunt(m, pc) {
  const me = pc.me;
  const here = [me.x, me.y];
  const d = dodgeOf(m, pc);
  if (d) return (m.task = "dodge"), d;
  const enemies = pc.seen.filter((x) => x.team !== me.team);
  const lastSeen = pc.memory.seen.filter((x) => x.team !== me.team).reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  const threat = enemies[0] ?? lastSeen;
  if (me.hp < MIND.retreatHp && threat) {
    const c = m.map.covers.filter((x) => dist(x.at, here) < 15 && dist(x.at, threat.at) > dist(here, threat.at)).sort((a, b) => dist(a.at, here) - dist(b.at, here))[0];
    if (c) return (m.task = "retreat"), { task: "retreat", goal: c.at, arrive: 0.5, crouch: true };
  }
  const seenAt = lastSeen ? walkSpot(m, lastSeen.at) : null;
  if (seenAt) return (m.task = "chase"), (m.roam = null), { task: "chase", goal: seenAt, arrive: 1.0 };
  // 들은 것: 총소리, 그리고 보이는 (또는 기억하는) 같은 팀 쪽 25도 밖의 발소리 (같은 팀의 발소리를 쫓아 한데 몰리지 않게. 몸의 돌아보기와 같은 셈)
  const mates = [...pc.seen, ...pc.memory.seen].filter((x) => x.team === me.team).map((x) => bearing(here, x.at));
  const heard = [...pc.heard, ...pc.memory.heard]
    .filter((h) => h.kind === "shot" || (h.kind === "step" && !mates.some((a) => Math.abs(dm.atan2(dm.sin(a - h.dir), dm.cos(a - h.dir))) < MIND.mateDeg * (Math.PI / 180))))
    .reduce((a, c) => (!a || c.tick > a.tick ? c : a), null);
  if (heard) {
    const dd = heard.dist === "near" ? 5 : heard.dist === "mid" ? 14 : 26;
    const g = walkSpot(m, [here[0] - dm.sin(heard.dir) * dd, here[1] + dm.cos(heard.dir) * dd]);
    if (g) return (m.task = "chase"), (m.roam = null), { task: "chase", goal: g, arrive: 2.0 };
  }
  if (!m.roam || dist(here, m.roam.at) < 2 || pc.tick - m.roam.since > MIND.roamTicks) {
    let at = null;
    for (let k = 0; k < 12 && !at; k++) {
      const p = randomSpot(m.map, m.rng);
      if (!p) continue;
      const far = dist(p, here);
      if (far >= MIND.roamMin && far <= MIND.roamMax && findRoute(m.map, here, p)) at = p;
    }
    m.roam = { at: at ?? randomSpot(m.map, m.rng) ?? here, since: pc.tick };
  }
  return (m.task = "roam"), { task: "roam", goal: m.roam.at, arrive: 1.5 };
}

// 한 틱: intent { task, goal, arrive, look, lookPitch, use, keepUse, crouch }
export function decide(m, pc) {
  if (pc.me && !pc.me.dead && pc.round?.phase === "fight") {
    const d = dodgeOf(m, pc);
    if (d) return (m.task = "dodge"), d;
    if (m.task === "dodge") m.task = null;
  }
  if (m.stay) return { task: "stay", goal: null, look: m.stay.lookYaw, crouch: !!m.stay.crouch };
  const r = pc.round;
  if (pc.me && pc.me.dead) m.roam = null;
  // 자유 방 (라운드 없음): 찾아다니며 싸운다 (5-7. 처음에는 'none' 이라 보이는 상대만 쏘고 서 있었다)
  if (pc.me && !pc.me.dead && !r) return hunt(m, pc);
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
