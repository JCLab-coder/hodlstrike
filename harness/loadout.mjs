// 무기 고르기와 기관단총 (기획서 4-6, docs/하네스.md 51.6). 가상 시계의 서버 로비(roundflow, spectate 와 같은 길)에서 가짜 플레이어가
//  - 수치표 (table): 기관단총이 있고 이름이 우리 말이고, 연사가 소총보다 빠르다 (수치표와 서버가 1초 동안 쏜 발)
//  - 피해 (damage): 자유 방에서 20m, 5m 앞 서 있는 사람의 몸통을 참매와 제비로 한 발씩 열 번. 서버가 돌려준 방어구 전 피해의 가운데 값
//  - 고르기 (pick): 폭탄전 방에서 준비에 고르기를 보내 싸움 첫 틱에 든 무기 (제비, 수리, 참매), 싸움 중 고르기 10번, 다음 라운드에 남음,
//    주무기 하나 (칸 1 을 눌러도 그대로)
// 금은 기획서 4-6 의 '됐다' 와 '정한 것'. 잴 수 없는 줄은 '못 잼'. 메뉴를 배포 빌드에서 실제로 누르는 것은 picklive.mjs.
//
//   cd harness && npm run loadout
//   cd harness && npm run loadout -- --root <다른 작업 사본> --label 고치기전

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
const GOLD = { shots: 10, fightPicks: 10, changed: 0 };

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
  grenade: await load("shared/sim/grenade.js"),
  weapons: await load("shared/weapons.js"),
};
const BOXES = L.collision.mod.buildColliders(PLAN);
const W = L.weapons.mod?.WEAPONS ?? {};
const session = (people, opts) => createBombSession(L.lobby.mod, L.protocol.mod, PLAN, people, opts);
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);

// 북쪽으로 d m 트인 길 위 자리 (쏘는 사람 (x, y), 맞는 사람 (x, y + d))
function lane(d) {
  for (let y = 6; y < 90 - d; y++)
    for (let x = 6; x < 92; x++)
      if (isOpen(PLAN, BOXES, x, y) && isOpen(PLAN, BOXES, x, y + d) && L.grenade.mod.clearLine(BOXES, [x, y, 1.7], [x, y + d, 1.1]) && L.grenade.mod.clearLine(BOXES, [x, y, 1.7], [x, y + d, 1.7])) return [x, y];
  return null;
}

// ------------------------------------------------------------ 수치표

function partTable() {
  const name = "기관단총이 수치표에 있고 이름이 우리 말, 연사가 소총보다 빠르고 거리 감소가 크다 (수치표)";
  const gold = "있음, 한글 이름, 연사 간격 < 참매, 거리 감소 < 참매";
  const smg = W.smg;
  if (!smg) return cantMeasure(name, gold, "shared/weapons.js 에 smg 가 없다");
  const ok = /^[가-힣]+$/.test(smg.name ?? "") && smg.kind === "gun" && smg.slot === 1 && smg.fireIntervalTicks < W.rifle.fireIntervalTicks && smg.falloff < W.rifle.falloff;
  row(name, `${smg.name} (${smg.role}), 연사 간격 ${smg.fireIntervalTicks}틱 (참매 ${W.rifle.fireIntervalTicks}), 거리 감소 ${smg.falloff} (참매 ${W.rifle.falloff})`, gold, ok);
}

// ------------------------------------------------------------ 피해와 연사 (자유 방, 서버 판정)

function shootCase(weapon, d) {
  const spot = lane(d);
  if (!spot) throw new Error(`${d}m 트인 길이 없다`);
  const [x, y] = spot;
  const s = session([{ name: "쏘", team: "wolf", spawn: atSpawn(x, y, 0), pitch: Math.atan2(1.1 - 1.7, d) }, { name: "맞", team: "tiger", spawn: atSpawn(x, y + d, 180) }], { mode: null, seed: 5200 });
  if (!s.room) throw new Error("방을 열지 못함");
  s.run(60);
  for (let k = 0; k < 4 && s.seat(s.쏘).game.weapon.id !== weapon; k++) {
    s.쏘.once = { slot: 1 };
    s.run(50);
  }
  if (s.seat(s.쏘).game.weapon.id !== weapon) throw new Error(`${weapon} 을 꺼내지 못함 (${s.seat(s.쏘).game.weapon.id})`);
  const raws = [];
  for (let i = 0; i < GOLD.shots; i++) {
    s.run(400, () => !s.seat(s.맞).game.health.dead);
    s.run(40); // 퍼짐과 반동이 가라앉게
    const n0 = s.쏘.hits.length;
    const q = s.쏘.seq;
    s.쏘.once = { fire: true };
    s.step();
    s.run(20);
    const h = s.쏘.hits.slice(n0).find((x) => x[9] === q && x[1] === s.맞.welcome.id);
    if (h && h[2] === "body") raws.push(h[3]);
  }
  // 연사: 1초 동안 누르고 있어 서버가 돌려준 판정의 수 (탄창을 채운 뒤)
  s.쏘.ctrl.reload = true;
  s.step();
  s.쏘.ctrl.reload = false;
  s.run(200);
  const j0 = s.쏘.judged.length;
  s.쏘.ctrl.fire = true;
  s.run(60);
  s.쏘.ctrl.fire = false;
  s.run(10);
  return { raws, rate: s.쏘.judged.length - j0 };
}

function partDamage() {
  const n20 = "20m 앞 몸통 한 발 (서버 판정, 방어구 전 피해의 가운데 값): 제비 < 참매";
  const n5 = "5m 앞 몸통 한 발 (재서 남김)";
  const nRate = "1초 누르고 있을 때 서버가 판정한 발: 제비 > 참매";
  if (!L.lobby.mod || !W.smg) return [n20, n5, nRate].forEach((n) => cantMeasure(n, n === n5 ? "잼" : n === nRate ? "제비 > 참매" : "제비 < 참매", L.lobby.why ?? "smg 가 없다"));
  try {
    const r20 = shootCase("rifle", 20);
    const s20 = shootCase("smg", 20);
    const r5 = shootCase("rifle", 5);
    const s5 = shootCase("smg", 5);
    const m = (x) => median(x.raws);
    row(n20, `제비 ${m(s20)?.toFixed(2)} (맞음 ${s20.raws.length}), 참매 ${m(r20)?.toFixed(2)} (맞음 ${r20.raws.length})`, `제비 < 참매, 몸통 맞음 각 ${GOLD.shots / 2} 넘게`, s20.raws.length > GOLD.shots / 2 && r20.raws.length > GOLD.shots / 2 && m(s20) < m(r20));
    row(n5, `제비 ${m(s5)?.toFixed(2)} (맞음 ${s5.raws.length}), 참매 ${m(r5)?.toFixed(2)} (맞음 ${r5.raws.length})`, "잼 (금 없음)", s5.raws.length > 0 && r5.raws.length > 0);
    row(nRate, `제비 ${s20.rate}발, 참매 ${r20.rate}발`, "제비 > 참매", s20.rate > r20.rate);
  } catch (e) {
    for (const n of [n20, n5, nRate]) if (!rows.some((r) => r.name === n)) cantMeasure(n, "", e.message);
  }
}

// ------------------------------------------------------------ 고르기 (폭탄전 방)

function partPick() {
  const names = {
    pick: "준비에 고른 주무기를 싸움 첫 틱에 든다 (서버, 제비, 수리, 참매)",
    fight: `싸움 중 고르기 ${GOLD.fightPicks}번에 바뀐 무기와 새 welcome`,
    keep: "고르지 않은 다음 라운드에도 그 주무기 (남음)",
    one: "폭탄전 판의 주무기는 하나 (칸 1 을 세 번 눌러도 그대로, 가진 주무기 하나)",
  };
  const golds = { pick: "3 / 3", fight: `${GOLD.changed}, 0`, keep: "남음", one: "그대로, 하나" };
  if (!L.lobby.mod || !W.smg) return Object.keys(names).forEach((k) => cantMeasure(names[k], golds[k], L.lobby.why ?? "smg 가 없다"));
  const spot = lane(4);
  const [x, y] = spot;
  const s = session([{ name: "가", team: "wolf", spawn: atSpawn(x, y, 0), pitch: Math.atan2(1.1 - 1.7, 4) }, { name: "나", team: "tiger", spawn: atSpawn(x, y + 4, 180) }], { seed: 5300 });
  if (!s.room) return Object.keys(names).forEach((k) => cantMeasure(names[k], golds[k], "방을 열지 못함"));
  const held = () => s.seat(s.가).game.weapon.id;
  const phase = () => s.가.last()?.phase;
  const waitPhase = (p) => s.run(2000, () => phase() === p);
  // 한 라운드: 준비에 고르기 (있으면) → 싸움 첫 틱의 무기 → (선택) 싸움 중 고르기 → 가 가 나 를 쏘아 끝
  const roundWith = (pick, extra = () => {}) => {
    if (phase() !== "prep") waitPhase("prep");
    s.run(30);
    if (pick) s.가.send({ t: "pick", weapon: pick });
    s.run(10);
    waitPhase("fight");
    const first = held();
    extra();
    let k = 0;
    s.run(1500, () => {
      s.가.once = k++ % 20 === 0 ? { fire: true } : {};
      return phase() === "end";
    });
    return first;
  };
  try {
    const got = [];
    let fightChanged = 0;
    let fightWelcomes = 0;
    let oneOk = true;
    let primaries = null;
    for (const w of ["smg", "sniper", "rifle"]) {
      got.push([w, roundWith(w, () => {
        if (w !== "smg") return;
        // 싸움 중 고르기 10번 (서버는 읽지 않는다)
        const before = held();
        const wn = s.가.welcomes.length;
        for (let i = 0; i < GOLD.fightPicks; i++) {
          s.가.send({ t: "pick", weapon: ["rifle", "sniper"][i % 2] });
          s.run(3);
        }
        if (held() !== before) fightChanged += 1;
        fightWelcomes = s.가.welcomes.length - wn;
        // 칸 1 을 세 번
        for (let i = 0; i < 3; i++) {
          s.가.once = { slot: 1 };
          s.run(40);
        }
        primaries = Object.keys(s.seat(s.가).game.inventory).filter((id) => W[id]?.slot === 1);
        if (held() !== "smg" || primaries.length !== 1) oneOk = false;
      })]);
    }
    // 다음 라운드: 고르지 않으면 앞 라운드의 참매가 남는다. 남는지를 보려고 한 번 더 수리를 고른 뒤 고르지 않은 라운드
    roundWith("sniper");
    const kept = roundWith(null);
    const okPick = got.every(([w, h]) => w === h);
    row(names.pick, `${got.filter(([w, h]) => w === h).length} / 3 (${got.map(([w, h]) => `${w}→${h}`).join(", ")})`, golds.pick, okPick);
    row(names.fight, `${fightChanged}, welcome ${fightWelcomes}`, golds.fight, fightChanged === 0 && fightWelcomes === 0);
    row(names.keep, `수리를 고른 다음 라운드에 ${kept}`, golds.keep, kept === "sniper");
    row(names.one, `${oneOk ? "그대로" : "바뀜"}, 가진 주무기 ${primaries?.join(", ")}`, golds.one, oneOk);
  } catch (e) {
    for (const k of Object.keys(names)) if (!rows.some((r) => r.name === names[k])) cantMeasure(names[k], golds[k], e.message);
  }
}

const OUT = makeOutDir("loadout");
console.log(`무기 고르기와 기관단총 (기획서 4-6, docs/하네스.md 51.6) — ${LABEL}${SRC === ROOT ? "" : ` (${SRC})`}`);
const t0 = performance.now();
partTable();
partDamage();
partPick();
const secs = ((performance.now() - t0) / 1000).toFixed(1);
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
const failed = rows.filter((r) => !r.ok).length;
console.log(`${rows.length}줄 가운데 ${failed}줄 떨어짐, ${secs}초. 기록: ${relative(ROOT, OUT)}/결과.json`);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ label: LABEL, seconds: Number(secs), rows }, null, 2));
exitWith(failed ? 1 : 0);
