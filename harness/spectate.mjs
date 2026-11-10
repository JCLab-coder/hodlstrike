// 죽은 뒤 구경 (기획서 4-5, docs/하네스.md 51.5). 가상 시계의 서버 로비(roundflow 와 같은 길)에서 가짜 플레이어가
//  - 상대 자리 (snaps): 청랑 A, B, D 와 적호 C, E. C 가 B 를 쏘아 쓰러뜨린 뒤 그 라운드 내내, 같은 방 시각의 snap 마다 구경하는 B 가 받은
//    상대 팀 자리가 산 같은 팀 A 가 받은 것보다 많거나 A 에 없는 상대가 든 일을 센다 (대조: A 가 상대를 받고 있어야 잰 것으로 친다)
//  - 고를 수 있는 사람 (pool): B 가 받은 snap 의 다른 사람으로 클라이언트의 구경 코드(client/src/view/spectate.js)가 고를 수 있는 사람을 셈하고,
//    왼쪽, 오른쪽 버튼을 섞어 50번 눌러 고른 사람을 센다. 상대 팀 0명, 같은 팀 둘을 모두 지나감
// 금은 기획서 4-5 의 '됐다' 첫 줄. 잴 수 없는 줄은 '못 잼'. 배포 빌드 세 창의 시점 견주기는 spectatelive.mjs.
//
//   cd harness && npm run spectate
//   cd harness && npm run spectate -- --root <다른 작업 사본> --label 고치기전

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import "./testseat.mjs";
import { atSpawn, createBombSession, isOpen } from "./bomblib.mjs";

const ARGS = process.argv.slice(2);
const arg = (name, dflt) => (ARGS.includes(name) ? ARGS[ARGS.indexOf(name) + 1] : dflt);
const SRC = resolve(arg("--root", ROOT));
const LABEL = arg("--label", SRC === ROOT ? "지금" : relative(ROOT, SRC) || SRC);
const PLAN = JSON.parse(readFileSync(join(SRC, "maps", "byeotgol.json"), "utf8"));
const GOLD = { extra: 0, snapsMin: 300, presses: 50, enemyPicks: 0 };

const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const cantMeasure = (name, gold, why) => row(name, `못 잼 (${String(why).split("\n")[0]})`, gold, false);

async function load(rel) {
  const file = join(SRC, rel);
  if (!existsSync(file)) return { mod: null, why: `${rel} 이 없다` };
  try {
    return { mod: await import(pathToFileURL(file).href) };
  } catch (e) {
    return { mod: null, why: `${rel} 을 부르지 못함: ${e.message.split("\n")[0]}` };
  }
}
const L = {
  lobby: await load("server/src/lobby.js"),
  protocol: await load("shared/net/protocol.js"),
  collision: await load("shared/sim/collision.js"),
  spectate: await load("client/src/view/spectate.js"),
};
const BOXES = L.collision.mod.buildColliders(PLAN);

// 한 줄의 빈자리 셋: (x, y) A, (x + 3, y) B, (x + 3, y + 4) C 는 B 를 본다. D 와 E 는 멀리
let SPOT = null;
for (let y = 10; y < 90 && !SPOT; y++)
  for (let x = 6; x < 90 && !SPOT; x++) if ([[x, y], [x + 3, y], [x + 3, y + 4], [x + 3, y + 2]].every(([a, b]) => isOpen(PLAN, BOXES, a, b))) SPOT = [x, y];

function run() {
  const n1 = "구경하는 B 가 받은 상대 자리 ⊆ 같은 방 시각에 산 같은 팀 A 가 받은 것 (B 가 쓰러진 뒤 그 라운드)";
  const n2 = `구경 코드가 고를 수 있는 사람으로 버튼 ${GOLD.presses}번: 고른 상대 팀`;
  const g1 = `더 받은 일 ${GOLD.extra}, snap ${GOLD.snapsMin} 넘게, A 가 받은 상대 1명 넘게`;
  const g2 = `${GOLD.enemyPicks}명, 같은 팀 둘을 모두 지나감`;
  if (!L.lobby.mod || !SPOT) return cantMeasure(n1, g1, L.lobby.why ?? "자리가 없다"), cantMeasure(n2, g2, L.lobby.why ?? "자리가 없다");
  const P = L.protocol.mod;
  const [x, y] = SPOT;
  const s = createBombSession(L.lobby.mod, P, PLAN, [
    { name: "A", team: "wolf", spawn: atSpawn(x, y, 0) },
    { name: "B", team: "wolf", spawn: atSpawn(x + 3, y, 0) },
    { name: "C", team: "tiger", spawn: atSpawn(x + 3, y + 4, 180), pitch: -0.12 },
    { name: "D", team: "wolf", spawn: "attack_1" },
    { name: "E", team: "tiger", spawn: "defend_1" },
  ], { seed: 5100 });
  // 받은 snap 의 다른 사람을 방 시각마다 적는다 (bomblib 의 take 를 감싼다)
  const others = { A: new Map(), B: new Map() };
  for (const k of ["A", "B"]) {
    const me = s[k];
    const take = me.take;
    me.take = (m) => {
      if (m.t === "snap") others[k].set(m.rt, (m.others ?? []).map(P.decodeOther));
      take(m);
    };
  }
  if (!s.run(800, () => s.A.last()?.phase === "fight")) return cantMeasure(n1, g1, "싸움으로 넘어가지 않음"), cantMeasure(n2, g2, "싸움으로 넘어가지 않음");
  let k = 0;
  s.run(800, () => {
    s.C.once = k++ % 20 === 0 ? { fire: true } : {};
    return s.bots[0].hits.some((h) => h[1] === s.B.welcome.id && h[6] === 1);
  });
  const downAt = s.bots[0].hits.find((h) => h[1] === s.B.welcome.id && h[6] === 1)?.[7];
  if (downAt == null) return cantMeasure(n1, g1, "B 를 쓰러뜨리지 못함"), cantMeasure(n2, g2, "B 를 쓰러뜨리지 못함");
  // 그 라운드 내내 (A 는 산다. 1,200틱)
  s.run(1200);
  // (1) 같은 방 시각마다 견준다
  let compared = 0;
  let extra = 0;
  let minA = Infinity;
  for (const [rt, listB] of others.B) {
    if (rt <= downAt + 2) continue;
    const listA = others.A.get(rt);
    if (!listA) continue;
    const enemyA = new Set(listA.filter((o) => o.team === "tiger").map((o) => o.id));
    const enemyB = listB.filter((o) => o.team === "tiger").map((o) => o.id);
    compared += 1;
    minA = Math.min(minA, enemyA.size);
    if (enemyB.length > enemyA.size || enemyB.some((id) => !enemyA.has(id))) extra += 1;
  }
  row(n1, `더 받은 일 ${extra} (견준 snap ${compared}, A 가 받은 상대 가장 적은 때 ${minA === Infinity ? 0 : minA}명)`, g1, extra === GOLD.extra && compared > GOLD.snapsMin && minA >= 1);
  // (2) 구경 코드
  const S = L.spectate.mod;
  if (!S?.spectatePool || !S?.nextTarget) return cantMeasure(n2, g2, L.spectate.why ?? "spectatePool, nextTarget 이 없다");
  const last = [...others.B.values()].at(-1);
  const pool = S.spectatePool(last, "wolf");
  let cur = pool[0] ?? null;
  const picks = [];
  let seed = 7;
  for (let i = 0; i < GOLD.presses; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    cur = S.nextTarget(S.spectatePool(last, "wolf"), cur, seed & 1 ? 1 : -1);
    picks.push(cur);
  }
  const team = new Map(last.map((o) => [o.id, o.team]));
  const enemyPicks = picks.filter((id) => team.get(id) !== "wolf").length;
  const visited = new Set(picks);
  const mates = [s.A.welcome.id, s.D.welcome.id];
  row(n2, `${enemyPicks}명 (고를 수 있는 사람 ${pool.join(", ")}, 지나간 사람 ${[...visited].join(", ")}, 같은 팀 A ${mates[0]} D ${mates[1]})`, g2, enemyPicks === GOLD.enemyPicks && mates.every((id) => visited.has(id)) && !pool.includes(s.B.welcome.id));
}

const OUT = makeOutDir("spectate");
console.log(`죽은 뒤 구경 (기획서 4-5, docs/하네스.md 51.5) — ${LABEL}${SRC === ROOT ? "" : ` (${SRC})`}`);
const t0 = performance.now();
try {
  run();
} catch (e) {
  row("돌리기", `멈춤: ${e.message}`, "끝까지", false);
}
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
const failed = rows.filter((r) => !r.ok).length;
console.log(`${rows.length}줄 가운데 ${failed}줄 떨어짐, ${secs}초. 기록: ${relative(ROOT, OUT)}/결과.json`);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, seconds: Number(secs), rows }, null, 2));
exitWith(failed ? 1 : 0);
