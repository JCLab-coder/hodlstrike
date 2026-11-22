// 군인 동작과 피를 게임 화면에서 찍고, 동작마다 겉모습과 판정 상자가 얼마나 벌어지는지 잰다.
// 사진: 서 있기(숨 쉬기), 겨누고 쏘기(총구 불꽃), 머리, 몸통, 다리를 맞아 움찔하기, 앞과 옆에서 쏘아 쓰러지고 다시 일어나기,
// 피(맞은 쪽에서 쏜 반대쪽으로 튀기, 뒤쪽 벽과 바닥의 핏자국, 머리는 더 크게). 모두 실제로 쏴서 찍는다.
// 맞춤: harness/soldierlib.mjs (상한 검사는 verify.mjs 의 '군인 동작' 단계).
//   cd harness && npm run motion          # harness-output/motion-<시각>/
//   cd harness && npm run motion -- --before ../harness-output/motion-<앞 판>   # 같은 장면을 앞 판과 위아래로 (비교.png)

import { existsSync, readdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { FIT_LIMITS, PARTS, PART_NAMES, SCENARIOS, judgeFits, measureFits } from "./soldierlib.mjs";
import { exitWith, launch, makeOutDir, openHarness, startServer, table } from "./lib.mjs";
import { AWAY, yard, ypt } from "./spots.mjs";

const server = await startServer(5194);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("motion");
const H = (fn, a) => page.evaluate(fn, a);
const rows = []; // 사진 줄: { title, frames: [{ file, label }] }
const notes = [];
// 자리는 모두 가운데 마당이다 (첫 블록 마당의 자리에 (47, 36) 을 더했다. harness/spots.mjs)
const NARROW = { x: 440, y: 40, width: 400, height: 560 };
const WIDE = { x: 240, y: 110, width: 800, height: 500 };

async function hud(hidden) {
  await H((hidden) => {
    window.__harness.showViewmodel(!hidden);
    document.querySelector("#crosshair").style.visibility = hidden ? "hidden" : "";
    for (const el of document.querySelectorAll("#hud, .hud")) el.style.visibility = hidden ? "hidden" : "";
  }, hidden);
}

// 다른 과녁은 치우고 id 하나만 자리에 세운다
async function setup(id, place, opts = {}) {
  await H(
    ({ id, place, opts }) => {
      const h = window.__harness;
      h.resetTargets();
      h.resetHealth();
      h.resetWeapon();
      h.clearImpacts();
      h.setShooting(false);
      const away = opts.away;
      ["target_01", "target_02", "target_03", "target_04", "target_05"].forEach((o, k) => o !== id && h.moveTarget(o, { x: away[k][0], y: away[k][1] }));
      h.moveTarget(id, place);
      h.setGear([id], { vest: opts.vest ?? false, helmet: opts.helmet ?? false });
      if (opts.hp) h.setTargetHp(id, opts.hp);
      h.placePlayer(opts.player);
      h.step(30);
      // aim 이 부위 이름이면 그 부위 가운데 보이는 점 (소총을 든 손이 배 앞에 있다)
      if (typeof opts.aim === "string") h.aimPart(id, opts.aim);
      else if (opts.aim) h.aimAt(opts.aim);
    },
    { id, place, opts: { ...opts, away: AWAY } },
  );
}

// 지금부터 frames 의 틱(쏜 틱 기준)마다 찍는다. shoot 이면 먼저 한 발 쏜다. after(d) 는 찍기 전에 부를 일
async function sequence(title, frames, { shoot = true, clip = NARROW, before = null } = {}) {
  const t0 = await H((shoot) => {
    const h = window.__harness;
    if (shoot) h.shoot();
    const t = h.state().tick;
    return t;
  }, shoot);
  const row = { title, frames: [] };
  let at = 0;
  for (const d of frames) {
    await H(async (n) => {
      const h = window.__harness;
      h.step(n);
      await h.frame();
    }, d + 1 - at);
    at = d + 1;
    if (before) await before(d);
    const file = `${rows.length + 1}-${title.replace(/[ ()]/g, "")}-${d}.png`;
    await page.screenshot({ path: join(out, file), clip });
    row.frames.push({ file, label: `${(d / 60).toFixed(2)}초` });
  }
  rows.push(row);
  return t0;
}

try {
  await openHarness(page, server.url);
  // 볕골 평면도는 다섯 과녁을 모두 수비 팀 하나(적호)로 둔다. 1, 2편의 사진과 같은 겉모습으로 찍으려고
  // 여기 쓰는 둘만 청랑으로 갈아 세운다 (겉모습만 바뀐다. 동작과 판정은 팀과 상관없다)
  await H(() => window.__harness.setTeam(["target_02", "target_04"], "wolf"));
  await hud(true);
  const P = yard(5, 2.2, { yaw: 0, pitch: -6 });

  // 1) 서 있기: 오른쪽 옆에서 (두 손의 소총), 숨 쉬는 동안
  await setup("target_02", yard(5, 5.2, { yaw: 270 }), { player: P });
  await sequence("서 있기 옆", [0, 30, 60, 90, 120], { shoot: false });
  await setup("target_02", yard(5, 5.2, { yaw: 180 }), { player: P });
  await sequence("서 있기 앞", [0, 60], { shoot: false });

  // 2) 맞아 움찔하기 (체력을 크게 둬 쓰러지지 않게). 앞에서 쏜다
  for (const [title, aim] of [["머리 맞음", "head"], ["몸통 맞음", "body"], ["다리 맞음", ypt(4.9, 5.2, 0.45)]]) {
    await setup("target_02", yard(5, 5.2, { yaw: 180 }), { player: P, hp: 100000, aim });
    await sequence(title, [0, 3, 6, 10, 16, 24]);
  }
  // 다리 맞음은 옆에서도 (무릎이 꺾이는 것). 쏘고 나서 옆으로 옮겨 찍는다
  await setup("target_02", yard(5, 5.2, { yaw: 180 }), { player: yard(5, 2.2, { yaw: 0, pitch: 0 }), hp: 100000, aim: ypt(4.9, 5.2, 0.45) });
  await sequence("다리 맞음 옆", [0, 4, 8, 14, 22], {
    before: async (d) => d === 0 && H((p) => (window.__harness.placePlayer(p), window.__harness.frame()), yard(8, 5.2, { yaw: 90, pitch: -8 })),
  });

  // 3) 쓰러지고 다시 일어나기: 앞에서 쏘면 뒤로, 동쪽에서 쏘면 서쪽으로 (쏘고 나서 남쪽으로 옮겨 찍는다)
  const fall = [2, 14, 30, 60, 110, 150, 168, 182];
  await setup("target_02", yard(5, 5.2, { yaw: 180 }), { player: yard(5, 1.4, { yaw: 0, pitch: -10 }), aim: ypt(5, 5.2, 1.64) });
  await sequence("앞에서 쏨 쓰러짐", fall, { clip: WIDE });
  await setup("target_02", yard(5, 5.2, { yaw: 180 }), { player: yard(8.2, 5.2, { yaw: 90, pitch: 0 }), aim: ypt(5, 5.2, 1.64) });
  await sequence("동쪽에서 쏨 쓰러짐", fall, {
    clip: WIDE,
    before: async (d) => d === fall[0] && H((p) => (window.__harness.placePlayer(p), window.__harness.frame()), yard(5, 1.4, { yaw: 0, pitch: -10 })),
  });
  notes.push(await H(() => window.__harness.soldierPoses().target_02));

  // 4) 되쏘는 군인: 겨누고, 쏘고, 총구 불꽃 (비스듬히 앞에서)
  await setup("target_04", yard(5, 5.2, { yaw: 144.5 }), { player: yard(3, 2.4, { yaw: 0, pitch: 0 }), vest: true, aim: ypt(5, 5.2, 1.3) });
  const shotAt = await H(() => {
    const h = window.__harness;
    h.setShooting(true);
    for (let i = 0; i < 200; i++) {
      h.resetHealth();
      const ev = h.step(1).find((e) => e.type === "enemyShot");
      if (ev) return ev.tick;
    }
    return null;
  });
  notes.push({ shooterFirstShot: shotAt });
  await sequence("되쏘기", [0, 1, 4, 10, 20, 34], { shoot: false, clip: WIDE });
  await H(() => window.__harness.setShooting(false));

  // 5) 피: 담 앞의 군인을 쏜다 (탄은 남쪽으로, 담은 0.6m 뒤). 몸통 한 발, 머리 한 발 (자리를 옮겨). 바닥: 가까이서 다리를 내려 쏜다
  const wall = yard(5, 0.65, { yaw: 0 });
  await setup("target_02", wall, { player: yard(5, 3.6, { yaw: 180, pitch: -8 }), hp: 100000, aim: "body" });
  // 마지막 장은 비스듬히 옮겨 군인 뒤의 핏자국을 본다
  const lookStain = (x) => async (d) => d === 60 && H(async (x) => {
    const h = window.__harness;
    const s = h.state().impacts.stains.at(-1);
    h.placePlayer({ x: x + 1.8, y: 38.4, yaw: 0, pitch: 0 });
    if (s) h.aimAt(s.pos);
    await h.frame();
  }, x);
  await sequence("피 몸통", [1, 4, 10, 60], { clip: WIDE, before: lookStain(52) });
  const bodyStain = await H(() => window.__harness.state().impacts.stains.at(-1) ?? null);
  await setup("target_02", { ...wall, x: 50 }, { player: yard(3, 3.6, { yaw: 180, pitch: -8 }), hp: 100000, aim: ypt(3, 0.65, 1.64) });
  await sequence("피 머리", [1, 4, 10, 60], { clip: WIDE, before: lookStain(50) });
  const headStain = await H(() => window.__harness.state().impacts.stains.at(-1) ?? null);
  await setup("target_02", yard(5, 5.2, { yaw: 180 }), { player: yard(5, 4.2, { yaw: 0, pitch: -30 }), hp: 100000, aim: ypt(5, 5.2, 0.4) });
  await sequence("피 바닥", [2, 30], { clip: WIDE, before: async (d) => d === 30 && H((p) => (window.__harness.placePlayer(p), window.__harness.frame()), yard(5, 3.4, { yaw: 0, pitch: -40 })) });
  const floorStain = await H(() => window.__harness.state().impacts.stains.at(-1) ?? null);
  notes.push({ bodyStain, headStain, floorStain });

  // 6) 맞춤 재기
  await H(() => window.__harness.resetTargets());
  const fits = await measureFits(page, "target_02");
  writeFileSync(join(out, "결과.json"), JSON.stringify({ fits, limits: FIT_LIMITS, notes, consoleErrors }, null, 2));
  const checks = judgeFits(fits);
  console.log("\n" + table(["동작", ...PARTS.map((p) => PART_NAMES[p]), "기준"], SCENARIOS.map((sc) => [sc.name, ...PARTS.map((p) => `${(fits[sc.key].min[p] ?? 0).toFixed(2)} (${fits[sc.key].worst[p]}틱)`), PARTS.map((p) => FIT_LIMITS[sc.key][p]).join(" / ")])));
  console.log(checks.map((c) => `${c.ok ? "통과" : "실패"} ${c.label}`).join("\n"));
  console.log("\n핏자국:", JSON.stringify({ 몸통: bodyStain && { size: bodyStain.size, dist: bodyStain.dist, normal: bodyStain.normal }, 머리: headStain && { size: headStain.size, dist: headStain.dist, normal: headStain.normal }, 바닥: floorStain && { size: floorStain.size, dist: floorStain.dist, normal: floorStain.normal } }));

  // 7) 사진 모음
  const img = (f) => `data:image/png;base64,${readFileSync(join(out, f)).toString("base64")}`;
  const html = rows.map((r) => `<div style="margin:4px 0"><div style="font:15px sans-serif;color:#eee">${r.title}</div><div style="display:flex;gap:4px">${r.frames.map((f) => `<div><img src="${img(f.file)}" height="220"><div style="font:12px sans-serif;color:#bbb">${f.label}</div></div>`).join("")}</div></div>`).join("");
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.setContent(`<body style="margin:6px;background:#222">${html}</body>`);
  await page.screenshot({ path: join(out, "동작 모음.png"), fullPage: true });

  // 앞 판과 견줌: 장면마다 대표 장 (같은 이름의 사진). 위가 앞 판, 아래가 이번 판
  const at = process.argv.indexOf("--before");
  if (at > 0) {
    const before = process.argv[at + 1];
    const pick = [["서있기옆", 0, "서 있기 (옆)"], ["서있기앞", 0, "서 있기 (앞)"], ["되쏘기", 0, "쏘는 틱 (총구 불꽃)"], ["되쏘기", 10, "쏜 뒤 (겨눔)"], ["몸통맞음", 0, "몸통 맞은 틱"], ["몸통맞음", 6, "몸통 맞음 0.1초"], ["피몸통", 1, "피 (몸통)"], ["앞에서쏨쓰러짐", 30, "쓰러짐 0.5초"]];
    const find = (dir, key, d) => readdirSync(dir).find((f) => f.endsWith(`-${key}-${d}.png`));
    const cell = (dir, key, d) => {
      const f = find(dir, key, d);
      return f && existsSync(join(dir, f)) ? `<img src="data:image/png;base64,${readFileSync(join(dir, f)).toString("base64")}" height="240">` : `<div style="height:240px;width:170px;color:#888">없음</div>`;
    };
    const row = (dir, label) => `<tr><td style="color:#eee;font:15px sans-serif;padding:4px">${label}</td>${pick.map(([k, d]) => `<td>${cell(dir, k, d)}</td>`).join("")}</tr>`;
    await page.setViewportSize({ width: 2400, height: 700 });
    await page.setContent(`<body style="margin:6px;background:#222"><table><tr><td></td>${pick.map(([, , t]) => `<td style="color:#ccc;font:13px sans-serif">${t}</td>`).join("")}</tr>${row(before, "고치기 전")}${row(out, "고친 뒤")}</table></body>`);
    await page.screenshot({ path: join(out, "비교.png"), fullPage: true });
  }
} finally {
  await browser.close();
  server.stop();
}
console.log(`콘솔 오류 ${consoleErrors.length}개`);
// 오류 글도 찍고 결과 파일에 다시 적는다 (2026-11-22 5-13: 결과 파일을 쓴 뒤 사진 모음 단계에서 생긴 오류 하나가 기록에 빠져 까닭을 볼 수 없었다)
for (const e of consoleErrors) console.log(`  ${e.slice(0, 300)}`);
try {
  const f = join(out, "결과.json");
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), consoleErrors }, null, 2));
} catch {}
console.log(`결과: ${out}`);
exitWith(consoleErrors.length ? 1 : 0, "콘솔 오류가 있다");
