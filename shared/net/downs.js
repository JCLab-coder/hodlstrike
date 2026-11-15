// 화면이 아는 쓰러짐 (기획서 5-7, docs/하네스.md 53장). 화면은 다른 사람을 이어 그리기 늦춤(4틱)만큼 옛 자리로 그려, 방의 맞힘으로 쓰러짐을
// 이미 받은 뒤에도 그린 장에서는 그 사람이 아직 서 있다. 그때 쏜 발을 그린 장에 대면 화면이 맞힘을 먼저 그리는데, 서버는 이미 쓰러진 사람을
// 맞히지 않는다 (5-6 의 렉 보정에서 결과를 본 뒤 뺀 발, 5-7 의 엄한 셈으로 4 / 4 가 그랬다). 받은 쓰러짐은 먼저 맞힐 사람에서 뺀다.
// 클라이언트(client/src/net/online.js)와 하네스의 가짜 플레이어(harness/lagcomp.mjs)가 같은 함수를 부른다.

import { shownHitboxes } from "../sim/versus.js";

// down: Map(사람 번호 → 쓰러진 방 시각). snap 하나를 받을 때마다: 쓰러짐이 실린 방의 맞힘(hits 의 7번째 칸)은 넣고, 그 뒤의 다시 태어남
// (spawns) 이나 그 뒤 방 시각의 snap 에서 쓰러지지 않은 그 사람 (새 라운드는 다시 태어남 없이 새 판으로 연다) 은 뺀다
export function noteDowns(down, msg) {
  for (const h of msg.hits ?? []) if (h[6] && !(down.get(h[1]) >= h[7])) down.set(h[1], h[7]);
  for (const x of msg.spawns ?? []) if (down.has(x[0]) && x[2] > down.get(x[0])) down.delete(x[0]);
  for (const a of msg.others ?? []) if (down.has(a[0]) && !(a[8] & 1) && msg.rt > down.get(a[0])) down.delete(a[0]);
}

// 그린 장(이어 그린 sample)의 다른 사람 가운데 먼저 맞힐 수 있는 사람의 판정 상자 (그린 장에서 쓰러진 사람과 받은 쓰러짐은 뺀다)
export function shownPeople(sample, down) {
  if (!sample) return [];
  const out = [];
  for (const o of sample.others.values()) if (!down?.has(o.id)) out.push({ id: o.id, boxes: shownHitboxes(o) });
  return out;
}
