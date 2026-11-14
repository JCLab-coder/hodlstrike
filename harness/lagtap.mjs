// 렉 보정 기록 길 (기획서 5-6, docs/하네스.md 53장): 서버가 공격 하나를 판정할 때마다 되돌린 것을 파일에 한 줄씩 적는다.
// 하네스가 서버를 띄울 때만 끼워 넣는다 (testseat.mjs, slowtick.mjs 와 같은 길):
//   HODL_LAGTAP=<파일> node --import ./harness/lagtap.mjs server/src/main.js
// 이 파일은 harness/ 에만 있고 배포에는 server/ 와 shared/ 만 올라가므로 배포 서버에서는 켤 수 없다.
// 이 Node 안에서 방을 돌리는 하네스는 room.js 를 부르기 전에 installLagTap(쓰기 함수) 를 부른다.
//
// 한 줄: { rt, id (쏜 자리), seq, vt, kind ('rewind' | 'now' | 'over' | 'none'), back (틱), type, origin, dir, dist (쏜 사람 판이 정한
// 벽까지), hit: [맞은 id, 부위] | null, then: { id: [x, y, z, yaw, 몸 높이] } (되돌린 자리, rewind 일 때만),
// now: { id: [x, y, z, yaw, 몸 높이] } (지금 판정 틱의 자리), hidden: { id: 숨은 틱 수 } }.
// 숨은 틱 수: 서버의 지금 판에서 쏜 사람 눈부터 그 사람 몸 세 점까지 탄 판정 선(rayBoxes, rayBox)이 모두 막힌 채 이어진 틱 수
// (이번 틱 포함, 보이면 0). 셈은 5-5 의 벽 너머 앎(harness/botcheckwork.mjs)과 같다. room.js 의 되돌림 코드를 부르지 않는다.

import { openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export async function installLagTap(write, { root = ROOT } = {}) {
  const from = (rel) => import(pathToFileURL(join(root, rel)).href);
  const COL = await from("shared/sim/collision.js");
  const RAY = await from("shared/sim/raycast.js");
  const G = await from("shared/sim/game.js");
  const PL = await from("shared/sim/player.js");
  const blockedRay = (boxes, a, b) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    const dir = d.map((v) => v / len);
    for (const box of COL.rayBoxes(boxes, a, dir, len)) {
      const r = RAY.rayBox(a, dir, box, len);
      if (r && r.dist < len - 1e-6) return true;
    }
    return false;
  };
  const hiddenFrom = (boxes, obs, tgt) => {
    const eye = G.eyePosition(obs.game.player);
    const tp = tgt.game.player;
    const h = PL.bodyHeight(tp);
    for (const k of [0.5, 1.1, 1.6]) if (!blockedRay(boxes, eye, [tp.x, tp.y, tp.z + (k * h) / 1.8])) return false;
    return true;
  };
  const since = new WeakMap(); // room → Map('a>b' → 숨기 시작한 방 시각)
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  const posOf = (p) => [r4(p.x), r4(p.y), r4(p.z), r4(p.yaw), r4(PL.bodyHeight(p))];
  globalThis[Symbol.for("hodlstrike.harness.lagTap")] = {
    beforeJudge(room, rt) {
      if (room.noTap) return; // 성능을 재는 방 (lagcomp.mjs) 은 적지 않는다
      let m = since.get(room);
      if (!m) since.set(room, (m = new Map()));
      const live = [...room.seats.values()].filter((s) => s.conn && !s.game.health.dead);
      const seen = new Set();
      for (const a of live)
        for (const b of live) {
          if (a === b) continue;
          const key = `${a.id}>${b.id}`;
          seen.add(key);
          if (hiddenFrom(room.boxes, a, b)) {
            if (!m.has(key)) m.set(key, rt);
          } else m.delete(key);
        }
      for (const k of [...m.keys()]) if (!seen.has(k)) m.delete(k);
      room.lagTapRt = rt;
    },
    attack(room, seat, { ev, seq, rt, vt, lag, who, now, hit }) {
      if (room.noTap) return;
      const m = since.get(room) ?? new Map();
      const hidden = {};
      const nowPos = {};
      for (const p of now) {
        const s0 = m.get(`${seat.id}>${p.id}`);
        hidden[p.id] = s0 == null ? 0 : rt - s0 + 1;
        nowPos[p.id] = posOf(p.seat.game.player);
      }
      const rec = { rt, id: seat.id, seq, vt, kind: lag.kind, back: lag.back, type: ev.type, weapon: ev.weapon ?? null, origin: ev.origin, dir: ev.dir ?? null, dist: ev.hit?.dist ?? null, hit: hit ? [hit.id, hit.part] : null, now: nowPos, hidden };
      if (lag.kind === "rewind") rec.then = Object.fromEntries(who.map((p) => [p.id, [p.then.x, p.then.y, p.then.z, p.then.yaw, p.then.h]]));
      if (ev.type !== "shot") rec.aim = ev.aim ?? null;
      write(rec);
    },
  };
}

// node --import 로 끼워 넣을 때: HODL_LAGTAP 파일에 JSON 한 줄씩
if (process.env.HODL_LAGTAP) {
  const fd = openSync(process.env.HODL_LAGTAP, "a");
  await installLagTap((rec) => writeSync(fd, `${JSON.stringify(rec)}\n`));
  console.error("경고: 하네스의 렉 보정 기록 길이 켜져 있다 (harness/lagtap.mjs). 시험에서만 쓴다");
}
