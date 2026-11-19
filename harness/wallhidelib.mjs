// 벽 너머 정보 막기 검사의 정답 셈 (기획서 5-8, docs/하네스.md 56장). wallhide.mjs, wallhidework.mjs, wallhidelive.mjs 가 함께 쓴다.
// 막기(shared/net/sight.js)의 코드를 부르지 않는다: 넓힌 눈은 기획서 5-8 의 정의대로 여기서 따로 만들고 (수치는 docs/봇.md 3.12 의 표),
// 가림은 서버가 탄을 판정하는 길(충돌 모듈의 rayBoxes 와 rayBox)로 잰다. 막기는 봇의 지도(lineBlocked)로 잰다 (5-2 의 정답과 같은 꼴).
// lib.mjs 는 부르지 않는다 (워커에서도 쓴다).

import { readFileSync } from "node:fs";
import { join } from "node:path";

function readTable(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/봇.md 에 '${name}' 표가 없다`);
  return m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
}

// 막기 수치 표와 목표 표 (docs/봇.md 3.12)
export function readSightTables(rootDocs) {
  const md = readFileSync(join(rootDocs, "docs", "봇.md"), "utf8");
  const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]/g, "")));
  const params = {};
  for (const [, key, value] of readTable(md, "막기 수치")) {
    const k = key.replace(/`/g, "");
    const vs = value.split(",").map((v) => Number(v.trim()));
    params[k] = vs.length > 1 ? vs : vs[0];
  }
  const gold = {};
  for (const [name, key, min, max] of readTable(md, "막기 목표")) gold[key.replace(/`/g, "")] = { name, min: num(min), max: num(max) };
  return { params, gold };
}

const TICK_MS = 1000 / 60;
// 창 W 틱과 반지름 R (기획서 5-8): 올림((왕복 + 흔들림 몫) ÷ 틱) + 더하는 틱, R = 빠르기 × W 틱
export function windowOf(P, pingMs = null) {
  const rtt = Math.min(P.rttCapMs, Math.max(P.rttFloorMs, pingMs ?? P.rttFloorMs));
  const W = Math.ceil((rtt + P.jitterMs) / TICK_MS - 1e-9) + P.extraTicks;
  return { W, R: (P.speed * W) / 60 };
}

// 넓힌 눈 (기획서 5-8): 지금 눈, 그리고 발 자리와 8 방향마다 R × radii (몸이 발 자리에서 곧게 지나가는 것 모두) 마다 두 높이.
// walkable(a, b): 몸이 곧게 지나가는가 (봇의 지도, 서버와 같은 정의). eye: 지금 눈 [x, y, z], p: 발 { x, y, z }
export function wideEyes(P, p, eye, R, walkable) {
  const out = [eye.slice()];
  const spots = [[p.x, p.y]];
  if (R > 0)
    for (let k = 0; k < P.dirs; k++) {
      const a = (k * 2 * Math.PI) / P.dirs;
      for (const f of P.radii) {
        const q = [p.x + Math.cos(a) * R * f, p.y + Math.sin(a) * R * f];
        if (walkable([p.x, p.y], q)) spots.push(q);
      }
    }
  for (const [x, y] of spots) for (const h of P.heights) out.push([x, y, p.z + h]);
  return out;
}

// 몸 세 점 (선 몸 1.8m 의 발 위 높이에 몸 높이 ÷ 1.8)
export const bodyPoints = (P, q, h) => P.points.map((k) => [q.x, q.y, q.z + (k * h) / 1.8]);

// 서버가 탄을 판정하는 길로 a 에서 b 까지 막혔는가 (COL: shared/sim/collision.js, RAY: shared/sim/raycast.js)
export function rayBlockedOf(COL, RAY, boxes) {
  return (a, b) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    if (len < 1e-6) return false;
    const dir = d.map((v) => v / len);
    for (const box of COL.rayBoxes(boxes, a, dir, len)) {
      const r = RAY.rayBox(a, dir, box, len);
      if (r && r.dist < len - 1e-6) return true;
    }
    return false;
  };
}

// 눈들 가운데 하나에서 점들 가운데 하나라도 막히지 않았는가
export function seenFrom(eyes, pts, blocked) {
  for (const e of eyes) for (const t of pts) if (!blocked(e, t)) return true;
  return false;
}

export function mulberry(s0) {
  let s = s0 >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
