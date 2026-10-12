// 1인칭 손 동작 검사: 게임 안에서 무기마다 동작을 틀어 진행도 0, 0.2, ... 1 에서 사진을 찍어 이어 붙이고,
// 동작 이름과 진행도, 부품(탄창, 노리쇠, 안전핀)의 움직임, 손에 든 물건이 보이는지, 소리 틱을 확인한다.
//   cd harness && npm run actions   # harness-output/actions-<시각>/<무기>_<동작>.png, 결과.json
// 시간은 게임 시계로만 넘긴다 (멈추고 틱을 넘긴다). 하나라도 어긋나거나 콘솔 오류가 있으면 실패한다.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { VIEWMODEL } from "../client/src/config.js";
import { WEAPONS } from "../client/src/weapons.js";
import { exitWith, launch, makeOutDir, openHarness, plan, ROOT, startServer, table } from "./lib.mjs";

const glb = readFileSync(join(ROOT, "assets", "arms_v1.glb"));
const SOUNDS = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12))).nodes.find((n) => n.extras?.hodl_kind === "arms").extras.anim_sounds;
const STOPS = [0, 0.2, 0.4, 0.6, 0.8, 1];

const server = await startServer(5195);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("actions");
const rows = [];
const results = [];
const H = (fn, arg) => page.evaluate(fn, arg);
const state = () => H(() => window.__harness.state());
const stepTo = (t) => H((t) => { const h = window.__harness; const n = t - h.state().tick; if (n > 0) h.step(n); }, t);
const check = (label, ok, got) => rows.push([label, ok ? "통과" : "실패", String(got)]);

// 무기 id 를 든다 (꺼내기가 끝날 때까지)
async function hold(id) {
  for (let k = 0; k < 3 && (await state()).weapon.id !== id; k++) {
    const slot = { rifle: 1, sniper: 1, pistol: 2, knife: 3, frag: 4 }[id];
    await H((n) => { window.__harness.selectSlot(n); window.__harness.step(1); }, slot);
  }
  await H((t) => window.__harness.step(t), WEAPONS[id].drawTicks + 2);
}

// 동작을 시작한 틱 start 부터 진행도마다 찍는다. 돌려주는 것: 진행도마다 손 동작 상태
async function film(id, action, start, dur) {
  const frames = [];
  for (const p of STOPS) {
    await stepTo(start + Math.round(p * dur) + (p === 1 ? 0 : 0));
    await H(() => window.__harness.frame());
    const vm = (await state()).viewmodel;
    const file = `${id}_${action}_${String(Math.round(p * 100)).padStart(3, "0")}.png`;
    await page.screenshot({ path: join(out, file), clip: { x: 360, y: 160, width: 920, height: 560 } });
    frames.push({ p, vm, file });
  }
  return frames;
}

// 동작 하나: begin() 으로 시작시키고(시작 틱을 돌려준다), 찍고, 이름과 소리를 확인한다
async function run(id, action, begin, extra) {
  const def = WEAPONS[id];
  const dur = { draw: def.drawTicks, reload: def.reloadTicks, reloadEmpty: def.reloadTicks, dry: VIEWMODEL.dryTicks, stab: def.stab?.intervalTicks }[action] ?? def.fireIntervalTicks;
  const start = await begin();
  const frames = await film(id, action, start, dur);
  const names = frames.slice(0, -1).map((f) => f.vm.cur.name);
  check(`${id} ${action}: 진행도 0~0.8 에 그 동작`, names.every((n) => n === action), names.join(","));
  const prog = frames.slice(0, -1).map((f) => +f.vm.cur.progress.toFixed(2));
  // 찍는 틱은 시작 틱 + round(진행도 × 길이) 이고, 그린 화면은 그 틱을 다 돈 뒤라 한 틱까지 앞선다
  check(`${id} ${action}: 진행도가 게임 시계로 흐른다`, prog.every((v, i) => Math.abs(v - STOPS[i]) <= 1.5 / dur + 0.005), prog.join(","));
  const end = frames.at(-1).vm.cur;
  check(`${id} ${action}: ${dur}틱 뒤 손에 든 자세`, end.name === "hold" || (end.name === action && end.progress === 1), `${end.name} ${end.progress}`);
  const cues = SOUNDS[`${action}_${id}`] ?? {};
  const heard = (await H((t) => window.__harness.sounds(t), start)).filter((e) => Object.keys(cues).includes(e.name));
  const want = Object.entries(cues).map(([n, t]) => `${n}@${Math.round(t * dur)}`).sort().join(",");
  const got = heard.filter((e) => e.tick < start + dur).map((e) => `${e.name}@${e.tick - start}`).sort().join(",");
  check(`${id} ${action}: 동작 소리가 정한 틱에`, want === got, got || "없음");
  if (extra) await extra(frames);
  results.push({ id, action, start, dur, frames: frames.map((f) => ({ p: f.p, file: f.file, ...f.vm, points: undefined, expected: undefined })) });
}

const shoot = () => H(() => { const h = window.__harness; h.shoot(); h.step(1); return h.state().tick - 1; });
const moved = (frames, part) => frames.map((f) => f.vm.moved[part] ?? 0);

try {
  await openHarness(page, server.url);
  await H(([x, y]) => window.__harness.placePlayer({ x, y, yaw: 0, pitch: -4 }), plan.spawns[0].at);
  await H(() => window.__harness.step(5));

  // 손에 든 자세에서 무기가 손 파일의 손잡이 자리에 놓이는지 (무기마다)
  for (const id of ["rifle", "sniper", "pistol", "knife", "frag"]) {
    await hold(id);
    await H(() => window.__harness.frame());
    const vm = (await state()).viewmodel;
    const worst = Math.max(...Object.entries(vm.expected).map(([n, e]) => Math.hypot(...e.map((v, i) => v - vm.points[n][i]))));
    check(`${id}: 손에 든 자세의 손잡이와 총구가 손 파일 자리와 같다`, worst < 0.001, `${(worst * 1000).toFixed(2)}mm`);
  }

  // 소총: 꺼내기, 쏘기, 빈 탄창 당김, 장전, 빈 탄창 장전
  await hold("pistol");
  await run("rifle", "draw", () => H(() => { const h = window.__harness; h.selectSlot(1); h.step(1); return h.state().tick - 1; }));
  await H(() => window.__harness.step(5));
  await run("rifle", "fire", shoot, async (fr) => {
    const t = fr.map((f) => f.vm.turned.trigger);
    check("rifle fire: 방아쇠가 당겨졌다 돌아온다", Math.max(...t) > 5 && t.at(-1) === 0, t.join(","));
  });
  await H(() => { const h = window.__harness; h.hold("fire", 200); h.step(200); h.releaseAll(); h.step(10); });
  await run("rifle", "dry", shoot, async (fr) => {
    const t = fr.map((f) => f.vm.turned.trigger);
    check("rifle dry: 방아쇠만 당겨진다 (총은 튀지 않는다)", Math.max(...t) > 5 && moved(fr, "bolt").every((v) => v === 0), t.join(","));
  });
  await run("rifle", "reloadEmpty", () => H(() => { const h = window.__harness; h.hold("reload", 1); h.step(1); return h.state().tick - 1; }), async (fr) => {
    const m = moved(fr, "magazine"), b = moved(fr, "bolt");
    check("rifle reloadEmpty: 탄창이 빠졌다(10cm 넘게) 제자리로", Math.max(...m) > 0.1 && m.at(-1) === 0, m.join(","));
    check("rifle reloadEmpty: 끼운 뒤 노리쇠를 당긴다", b[4] > 0.01 && b.at(-1) === 0, b.join(","));
  });
  await H(() => { const h = window.__harness; h.hold("fire", 30); h.step(30); h.releaseAll(); h.step(5); });
  await run("rifle", "reload", () => H(() => { const h = window.__harness; h.hold("reload", 1); h.step(1); return h.state().tick - 1; }), async (fr) => {
    const m = moved(fr, "magazine"), b = moved(fr, "bolt");
    check("rifle reload: 탄창이 빠졌다 제자리로", Math.max(...m) > 0.1 && m.at(-1) === 0, m.join(","));
    check("rifle reload: 탄이 남았으면 노리쇠를 당기지 않는다", b.every((v) => v === 0), b.join(","));
  });

  // 장전 중 무기 바꾸기: 새 무기 꺼내기가 처음부터, 돌아오면 탄창 제자리
  await H(() => { const h = window.__harness; h.hold("fire", 30); h.step(30); h.releaseAll(); h.step(5); h.hold("reload", 1); h.step(50); });
  await H(() => window.__harness.frame());
  const midMag = (await state()).viewmodel.moved.magazine;
  await H(() => { const h = window.__harness; h.selectSlot(2); h.step(1); });
  await H(() => window.__harness.frame());
  const sw = (await state()).viewmodel;
  check("장전 중 권총으로 바꾸면 권총 꺼내기가 처음부터, 섞지 않는다", sw.weapon === "pistol" && sw.cur.name === "draw" && sw.prev === null, `${sw.weapon} ${sw.cur.name} ${sw.cur.progress.toFixed(2)} 섞기 ${sw.prev ? "있음" : "없음"}`);
  await hold("rifle");
  await H(() => window.__harness.frame());
  const back = (await state()).viewmodel;
  check("다시 소총을 꺼내면 탄창이 제자리", back.cur.name === "hold" && back.moved.magazine === 0, `장전 중 ${midMag}m → ${back.moved.magazine}m`);

  // 저격총: 쏘기(노리쇠를 손으로), 빈 탄창 장전
  await hold("sniper");
  await run("sniper", "fire", shoot, async (fr) => check("sniper fire: 쏜 뒤 노리쇠를 들어 당긴다", moved(fr, "bolt")[3] > 0.01, moved(fr, "bolt").join(",")));
  for (let k = 0; k < 4; k++) await H((t) => { const h = window.__harness; h.shoot(); h.step(t); }, WEAPONS.sniper.fireIntervalTicks + 1);
  await run("sniper", "reloadEmpty", () => H(() => { const h = window.__harness; h.hold("reload", 1); h.step(1); return h.state().tick - 1; }), async (fr) => {
    check("sniper reloadEmpty: 탄창이 빠졌다 제자리로", Math.max(...moved(fr, "magazine")) > 0.1 && moved(fr, "magazine").at(-1) === 0, moved(fr, "magazine").join(","));
  });

  // 권총: 꺼내기, 쏘기(슬라이드), 빈 탄창 장전
  await hold("rifle");
  await run("pistol", "draw", () => H(() => { const h = window.__harness; h.selectSlot(2); h.step(1); return h.state().tick - 1; }));
  await H(() => window.__harness.step(3));
  await run("pistol", "fire", shoot, async (fr) => check("pistol fire: 슬라이드가 뒤로 밀린다", moved(fr, "bolt")[1] > 0.01, moved(fr, "bolt").join(",")));
  for (let k = 0; k < 11; k++) await H((t) => { const h = window.__harness; h.shoot(); h.step(t); }, WEAPONS.pistol.fireIntervalTicks + 1);
  await run("pistol", "reloadEmpty", () => H(() => { const h = window.__harness; h.hold("reload", 1); h.step(1); return h.state().tick - 1; }));

  // 칼, 수류탄
  await hold("knife");
  await run("knife", "swing", shoot);
  await H((t) => window.__harness.step(t), WEAPONS.knife.fireIntervalTicks);
  // 찌르기 (오른쪽 버튼): 칼이 화면 가운데 쪽 앞으로 곧게 나갔다가 돌아온다. 휘두르기처럼 옆으로 쓸지 않는다
  await run("knife", "stab", () => H(() => { const h = window.__harness; h.aim(); h.step(1); return h.state().tick - 1; }), async (fr) => {
    const tip = fr.map((f) => f.vm.points?.tip_knife ?? null);
    const fwd = tip.map((p) => (p ? +(-p[2]).toFixed(3) : NaN)); // 눈 좌표 three.js: 앞은 -z
    check("knife stab: 칼끝이 앞으로 10cm 넘게 나갔다 제자리로", Math.max(...fwd) - fwd[0] > 0.1 && Math.abs(fwd.at(-1) - fwd[0]) < 0.005, fwd.join(","));
  });
  await hold("frag");
  await run("frag", "throw", shoot, async (fr) => {
    const vis = fr.map((f) => (f.vm.itemVisible ? 1 : 0));
    check("frag throw: 던진 수류탄은 손에서 사라졌다가 새 수류탄이 올라온다", vis[1] === 0 && vis.at(-1) === 1, vis.join(","));
    check("frag throw: 새 수류탄의 안전핀을 뽑는다", moved(fr, "pin")[4] > 0.01, moved(fr, "pin").join(","));
  });
  await hold("rifle");
  await run("frag", "draw", () => H(() => { const h = window.__harness; h.selectSlot(4); h.step(1); return h.state().tick - 1; }));
} finally {
  await browser.close();
  server.stop();
}
check("콘솔 오류가 없다", consoleErrors.length === 0, consoleErrors.join(" / ") || "없음");
writeFileSync(join(out, "결과.json"), JSON.stringify({ rows, results, consoleErrors }, null, 2));
console.log("\n" + table(["확인", "결과", "값"], rows));
console.log(`사진: ${out}`);
exitWith(rows.some((r) => r[1] !== "통과") ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
