// 폭탄 주인, 설치, 해체 (기획서 4-2). 서버의 폭탄전 방이 틱마다 부른다. 화면과 소켓을 모르는 순수한 셈이고, 시간은 방의 게임 시계 틱으로만 잰다.
// 규칙과 까닭은 기획서 4-2 의 '정한 것':
//  - 주인: 붙어 있는 공격 가운데 자리 번호가 가장 작은 사람 (라운드마다 새로. 떨어뜨리고 줍기는 4-3)
//  - 설치: 싸움, 설치 전, 주인, 살아 있음, 땅을 딛음, E, 지점 네모 안. 처음 맞은 틱 S 에서 S + plantSeconds 에 그 발 자리에.
//    E 를 떼거나, 쓰러지거나, 지점 밖, 공중, 처음 자리에서 수평 0.1m 넘게 움직이면 그 틱에 진행 0
//  - 해체: 싸움, 설치됨, 수비, 살아 있음, E, 폭탄까지 수평 defuseReach 안, 폭탄 쪽에서 defuseLookDegrees 안. S + defuseSeconds 에 해체.
//    E 를 떼거나, 맞거나, 쓰러지거나, 멀어지거나, 돌아서면 그 틱에 진행 0. 한 번에 한 사람
//  - 끊긴 뒤에는 E 를 떼었다 다시 눌러야 처음부터 센다

import { BOMB, ruleTicks } from "../rules.js";
import { defuseBomb, plantBomb } from "./round.js";
import * as dm from "./dmath.js";

export const PLANT_MOVE_LIMIT = 0.1; // m (기획서 4-2)

// 몸 가운데 (x, y) 가 든 지점의 id (평면도 sites 의 rect [x0, y0, x1, y1]). 없으면 null
export function siteAt(sites, x, y) {
  return sites.find(({ rect: r }) => x > r[0] && y > r[1] && x < r[2] && y < r[3])?.id ?? null;
}

// 보는 쪽(yaw, 0 북쪽 왼쪽 +)과 (x, y) 에서 (bx, by) 쪽 사이 수평 각 (도, 0 ~ 180)
export function lookOff(yaw, x, y, bx, by) {
  const toward = dm.atan2(-(bx - x), by - y);
  const d = ((((toward - yaw) * 180) / Math.PI) % 360 + 540) % 360 - 180;
  return Math.abs(d);
}

// 해체할 수 있는 자리와 시선인가 (거리와 각만)
export function canReach(p, at) {
  return dm.hypot(p.x - at[0], p.y - at[1]) <= BOMB.defuseReach && lookOff(p.yaw, p.x, p.y, at[0], at[1]) <= BOMB.defuseLookDegrees;
}

// 한 틱. tick 은 이 틱을 돈 방 시각. people: 자리 번호 차례로
//   [{ id, team, connected, live (붙어 있고 쓰러지지 않음), use (이 틱의 입력에서 E), grounded, x, y, z, yaw, hurt (이 틱에 다른 사람에게 맞음) }]
// sites: 평면도의 sites. 판(m)의 폭탄 상태(m.bomb)를 바꾸고, 바뀌었으면 m.changed 를 세운다
export function stepBomb(m, tick, people, sites) {
  const b = m.bomb;
  // E 를 뗀 사람은 다시 누르면 센다
  for (const id of Object.keys(b.blocked)) if (!people.find((p) => p.id === Number(id))?.use) delete b.blocked[id];
  if (m.phase === "end") return;
  // 주인: 설치 전에 주인이 없거나 방에 없거나 공격이 아니면, 붙어 있는 공격 가운데 자리 번호가 가장 작은 사람
  if (m.plantTick === null && !people.some((p) => p.id === b.carrier && p.team === m.attack)) {
    const next = people.find((p) => p.team === m.attack && p.connected)?.id ?? null;
    if (next !== b.carrier) (b.carrier = next), (m.changed = true);
  }
  if (m.phase !== "fight" || m.result) return;
  const cut = (kind, p) => {
    b[kind] = null;
    m.changed = true;
    if (p?.use) b.blocked[p.id] = true;
  };
  if (m.plantTick === null) {
    const c = people.find((p) => p.id === b.carrier);
    const ok = !!c && c.live && c.grounded && c.use && !b.blocked[c.id] && siteAt(sites, c.x, c.y) !== null;
    if (b.planting) {
      const pl = b.planting;
      if (!ok || pl.id !== c.id || dm.hypot(c.x - pl.x, c.y - pl.y) > PLANT_MOVE_LIMIT) return cut("planting", people.find((p) => p.id === pl.id));
      if (tick - pl.since >= ruleTicks("plantSeconds")) {
        b.planting = null;
        b.planter = c.id;
        b.carrier = null;
        plantBomb(m, tick, [c.x, c.y, c.z]);
      }
    } else if (ok) {
      b.planting = { id: c.id, since: tick, x: c.x, y: c.y };
      m.changed = true;
    }
    return;
  }
  const okFor = (p) => !!p && p.live && p.team === m.defend && p.use && !b.blocked[p.id] && !p.hurt && canReach(p, b.at);
  if (b.defusing) {
    const p = people.find((q) => q.id === b.defusing.id);
    if (!okFor(p)) cut("defusing", p);
    else if (tick - b.defusing.since >= ruleTicks("defuseSeconds")) {
      b.defusing = null;
      defuseBomb(m, tick);
      return;
    }
  }
  if (!b.defusing) {
    const p = people.find(okFor);
    if (p) (b.defusing = { id: p.id, since: tick }), (m.changed = true);
  }
}
