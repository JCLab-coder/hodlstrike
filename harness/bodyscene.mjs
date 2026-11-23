// 몸끼리 막기 장면 판 (2026-11-23 5-13, 기획서 3-7, docs/하네스.md 49.8). 편 마무리의 bodies (실제 서버, 실제 시계) 가 부하가 높던 판에서
// 서버의 두 몸 중심 사이를 0.59973m (0.27mm 겹침) 로 한 틱 적었다. 실제 시계 판은 되풀이할 수 없어, 가상 시계 로비 (bomblib.mjs 의 메모리 안
// 통로) 에 두 사람을 세우고 무작위 각도로 서로 밀게 한다. 입력은 지연과 흔들림을 거쳐 서버에 닿아, 몰려 온 입력을 한 틱에 둘 쓰는 때
// (쉬고 따라잡기, snap 의 extra) 가 생긴다 (부하로 입력이 몰린 판과 같은 꼴). 같은 씨앗이면 같은 판이다.
// 금 (bodies.mjs 와 같다): 서버의 두 몸 중심 사이가 두 반지름 합보다 1μm 넘게 가까워진 틱 0 (높이가 겹칠 때만), 몸이 닿은 틱이 있어야 잰 것으로 친다.
//
//   cd harness && node bodyscene.mjs [--trials 400] [--seed 1] [--root <작업 사본>]
import "./testseat.mjs";

import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { atSpawn, createBombSession, NEUTRAL } from "./bomblib.mjs";
import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SRC = resolve(opt("--root", ROOT));
const TRIALS = Number(opt("--trials", 400));
const SEED = Number(opt("--seed", 1));
const imp = (rel) => import(pathToFileURL(join(SRC, rel)).href);
const R = await imp("server/src/lobby.js");
const P = await imp("shared/net/protocol.js");
const { PLAYER } = await imp("shared/config.js");
const { bodyHeight } = await imp("shared/sim/player.js");
const plan = JSON.parse((await import("node:fs")).readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const SUM = 2 * PLAYER.radius;
// contactMin: 몸이 닿은 틱이 장면 수 넘게 (재는 법의 금. 처음에 1000 으로 적었으나 고치기 전 80번 판이 185틱, 한 번에 2.3틱이라 400번에서도
// 1000 에 못 미칠 수 있어, 고친 판을 재기 전에 '장면 수 넘게' 로 바꿈, 2026-11-23)
const GOLD = { overlapTicks: 0, eps: 1e-6, contactMin: TRIALS };

let rs = (SEED * 2654435761) >>> 0;
const rand = () => ((rs = (Math.imul(rs ^ (rs >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
const out = makeOutDir("bodyscene");

// 트인 자리 (가운데 마당 둘레와 bodies.mjs 의 수비 자리): 두 몸을 그 둘레 3m 안에 세운다
const SPOTS = [[36, 86], [48, 60], [60, 52], [30, 52]];
let overlap = 0;
let contact = 0;
let closest = Infinity;
let extraTicks = 0;
const worst = [];
for (let k = 0; k < TRIALS; k++) {
  const [cx, cy] = SPOTS[k % SPOTS.length];
  const ang = rand() * Math.PI * 2; // 두 몸을 잇는 선의 방향
  const gap = 2.2 + rand() * 1.2;
  const ax = cx + (Math.cos(ang) * gap) / 2, ay = cy + (Math.sin(ang) * gap) / 2;
  const bx = cx - (Math.cos(ang) * gap) / 2, by = cy - (Math.sin(ang) * gap) / 2;
  // yaw 0 은 북쪽 (+y), 위에서 보아 시계 반대: 앞 방향 (-sin, cos)
  const yawTo = (fx, fy, tx, ty) => Math.atan2(-(tx - fx), ty - fy);
  const off = () => (rand() * 2 - 1) * (Math.PI / 3); // 마주 보는 쪽에서 ±60도 비껴
  const yawA = yawTo(ax, ay, bx, by) + off();
  const yawB = yawTo(bx, by, ax, ay) + off();
  const deg = (r) => (r * 180) / Math.PI;
  const jitter = Math.round(rand() * 60);
  const s = createBombSession(R, P, plan, [
    { name: "가", team: "wolf", spawn: atSpawn(ax, ay, deg(yawA)) },
    { name: "나", team: "tiger", spawn: atSpawn(bx, by, deg(yawB)) },
  ], { mode: "free", seed: 5000 + k, delay: { ms: 40, jitter } });
  const [A, B] = s.bots;
  for (const [me, yaw] of [[A, yawA], [B, yawB]]) Object.assign(me.ctrl, { ...NEUTRAL, yaw, pitch: 0 });
  const run = rand() < 0.5;
  // 미는 동안 틱마다 조금씩 돌고 (비껴 밀기), 가끔 옆걸음
  const turnA = (rand() * 2 - 1) * 0.01, turnB = (rand() * 2 - 1) * 0.01;
  const side = rand() < 0.3;
  for (let t = 0; t < 360; t++) {
    for (const [me, tr] of [[A, turnA], [B, turnB]]) {
      me.ctrl.forward = t < 300;
      me.ctrl.walk = !run;
      me.ctrl.yaw += tr;
      me.ctrl.left = side && t % 90 < 30 && me === A;
      me.ctrl.right = side && t % 90 < 30 && me === B;
    }
    s.step();
    const sa = s.seat(A), sb = s.seat(B);
    if (!sa || !sb) continue;
    const a = sa.game.player, b = sb.game.player;
    const ha = bodyHeight(a), hb = bodyHeight(b);
    if (a.z >= b.z + hb || b.z >= a.z + ha) continue;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    closest = Math.min(closest, d);
    if (d < SUM + 0.02) contact++;
    if (d < SUM - GOLD.eps) {
      overlap++;
      if (worst.length < 30) worst.push({ trial: k, t, d: +d.toFixed(7), jitter, extraA: sa.extra?.length ?? 0, extraB: sb.extra?.length ?? 0 });
    }
  }
  extraTicks += (s.seat(A)?.extra?.length ?? 0) + (s.seat(B)?.extra?.length ?? 0);
}
const rows = [
  [overlap === 0 ? "○" : "×", `서버의 두 몸 중심 사이가 ${SUM}m 보다 1μm 넘게 가까워진 틱 (무작위 각도 장면 ${TRIALS}번)`, `${overlap}틱 (가장 가까운 ${closest.toFixed(7)}m)`, "0틱"],
  [contact > GOLD.contactMin ? "○" : "×", "몸이 닿은 틱 (재는 법의 금)", `${contact}`, `${GOLD.contactMin} 넘게`],
  ["참고", "한 틱에 입력 둘을 쓴 걸음 (snap 의 extra, 지연과 흔들림으로 몰린 입력)", `${extraTicks}`, "-"],
];
console.log(table(["", "줄", "잰 값", "금"], rows));
writeFileSync(join(out, "결과.json"), JSON.stringify({ trials: TRIALS, seed: SEED, root: SRC, overlap, contact, closest, extraTicks, worst, rows }, null, 1));
for (const w of worst.slice(0, 8)) console.log("겹침", JSON.stringify(w));
exitWith(overlap === 0 && contact > GOLD.contactMin ? 0 : 1, "겹친 틱이 있다");
