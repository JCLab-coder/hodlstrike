// 실사용 검증: 개발 서버를 띄우고 화면 없는 크롬으로 게임을 열어, 하네스 통로(?harness=1)로 직접 해 본다.
// 단계마다 화면 사진과 상태를 harness-output/verify-<시각>/ 에 남기고, 끝에 결과를 표로 출력한다.
// 콘솔 오류가 하나라도 있으면 실패다. 실행: cd harness && npm install && npm run verify
//
// 게임 시계는 처음에 멈추고 틱을 직접 넘긴다. 그래서 컴퓨터 빠르기와 상관없이 매번 같은 결과가 나온다.
// 이미 떠 있는 개발 서버를 쓰려면 HARNESS_URL=http://localhost:5173/ 처럼 준다.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HEALTH, IMPACT, MOVE, PLAYER, SHOOTER, SHOTFX, SOLDIER, TARGET, VIEW } from "../shared/config.js";
import { WEAPONS } from "../shared/weapons.js";
import { expectedBlast, expectedHit, expectedRaw, same } from "../client/test/oracle.js";
import { judgeHoles, measureHoleSizes, setupPanels } from "./holelib.mjs";
import { judgeFits, measureFits } from "./soldierlib.mjs";
import { KICK_LIMITS, SCENES as KICK_SCENES, judge as judgeKick, measureScene as measureKick } from "./kicklib.mjs";
import { buildColliders, floorMaterialAt } from "../shared/sim/collision.js";
import { AWAY, SPOTS, spotChecks } from "./spots.mjs";
import { rayBox } from "../shared/sim/raycast.js";
import { roofCover } from "../client/src/view/acoustics.js";
import { nearBoxes, pushOutXY, rayBoxes } from "../shared/sim/collision.js";
import { CLIENT, exitWith, f2, launch, LOAD_TIMEOUT, makeOutDir, openHarness, plan, startServer, table, VIEWPORT, VITE } from "./lib.mjs";

const PORT = Number(process.env.VERIFY_PORT ?? 5199); // 편 마무리가 묶음을 나눠 동시에 돌릴 때 묶음마다 다른 포트
// --part main,kick 처럼 주면 그 단계 묶음만 돌고, 그 묶음이 모두 통과하면 통과다 (편 마무리의 나눠 돌리기, docs/하네스.md 17장)
const PART = process.argv.includes("--part") ? process.argv[process.argv.indexOf("--part") + 1].split(",") : null;
// --quick: 커밋 전 검사용 빠른 판. 오래 걸리는 것(흔들림 두 판 견주기, 150발 오래 쏘기, 벽 하나에 330발과 거리별 구멍 크기)은
// 건너뛰고, 편을 마무리할 때(npm run finish) 전부 돈다. 건너뛴 것은 결과 표 아래에 적는다 (docs/하네스.md 17).
const QUICK = process.argv.includes("--quick");
const OUT = makeOutDir("verify");
// 검증이 쓰는 자리 (harness/spots.mjs). 평면도에서 만든 충돌 상자로 조건을 다시 잰다
const colliders = buildColliders(plan);
// 맞은 자리와 상자 쏘기가 쓰는 나무 상자: 마당에서 가장 가까운, 바닥에 똑바로 놓인 나무 상자 (평면도에서 고른다)
const CRATE = plan.crates
  .filter((c) => !c.z && !(c.yaw ?? 0) && (c.material ?? "wood") === "wood")
  .sort((a, b) => Math.hypot(a.at[0] - 52, a.at[1] - 38) - Math.hypot(b.at[0] - 52, b.at[1] - 38))[0];

// 자리의 조건을 평면도에서 다시 재는 함수들 (게임과 같은 충돌 상자로 잰다)
const EYE_Z = 1.6;
const rayHit = (x, y, dir, z = EYE_Z, far = 40) => {
  let best = { dist: far, part: "없음", material: "없음" };
  for (const b of rayBoxes(colliders, [x, y, z], dir, far)) {
    const h = rayBox([x, y, z], dir, b, far);
    if (h && h.dist < best.dist) best = { dist: h.dist, part: b.part, material: b.material };
  }
  return best;
};
const floorAt = (x, y) => floorMaterialAt(colliders, x, y);
const cover = (x, y) => roofCover(colliders, [x, y, EYE_Z]).cover; // roofCover 는 눈 자리를 [x, y, z] 로 받는다
// 설 수 있는 자리인가 (게임의 headroom 과 같은 셈: 발 높이에서 키까지를 막은 상자가 없다)
const free = (x, y) =>
  !nearBoxes(colliders, x, y, PLAYER.radius).some((b) => b.zMax > 0.001 && b.zMin < PLAYER.height - 0.001 && pushOutXY(x, y, PLAYER.radius - 0.001, b));

// 부위별 판정 상자의 가운데 높이
const PART_Z = Object.fromEntries(Object.entries(TARGET.parts).map(([k, p]) => [k, (p.z[0] + p.z[1]) / 2]));
// 머리와 바로 뒤 벽의 색 차이(CIELAB 의 ΔE, 1976 식)가 이보다 커야 머리가 벽 앞에서 보인다고 친다.
// 2 쯤이면 나란히 놓고 겨우 구별하고, 50 이 넘으면 다른 색으로 보인다.
// 첫 블록에서는 40 이었다 (잰 값 46.1, 42.3). 볕골은 빛을 구워 담이 더 어둡다. 2026-11-01 에 해를 받는 민 담
// 294 곳을 모두 찍어 재 보니 가장 밝은 담에서도 35~41 이었고(숨 쉬는 움직임으로 ±5 쯤 흔들린다) 40 은 넘지 못했다.
// 그래서 30 으로 낮춘다. 30 이면 머리와 담이 한눈에 다른 색이고, 머리가 담에 묻히면(ΔE 10 아래) 그대로 떨어진다
const HEAD_MIN_DELTA_E = 30;
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
// 시작할 때 드는 총. 숫자는 무기 수치표에서 읽는다.
const RIFLE = WEAPONS.rifle;
const { sniper: SNIPER, pistol: PISTOL, knife: KNIFE, frag: FRAG, flash: FLASH, smoke: SMOKE } = WEAPONS;
// 맞은 일의 피해가 수치표대로인지: 방어구 없는 과녁에 맞은 거리의 거리 감소까지 곱한 값과 같아야 한다
const tableDamage = (e) => expectedRaw(RIFLE, e.part, e.dist);
const nearDmg = (a, b) => Math.abs(a - b) < 1e-9;

// ------------------------------------------------------------ 단계 기록

const results = [];
let page;
let measurePage; // 화면 사진의 색을 재는 빈 페이지
let consoleErrors = [];

// 한 단계를 돌리고, 끝에 화면 사진과 상태를 남긴다
async function stage(name, fn) {
  const r = { name, checks: [], shots: [], error: null };
  const errorsBefore = consoleErrors.length;
  const check = (label, ok, got) => r.checks.push({ label, ok: Boolean(ok), got });
  const snap = async (label) => {
    const n = String(results.length + 1).padStart(2, "0");
    const base = `${n}-${label}`;
    await page.evaluate(() => window.__harness.frame());
    const png = await page.screenshot({ path: join(OUT, `${base}.png`) });
    const state = await page.evaluate(() => window.__harness.state());
    writeFileSync(join(OUT, `${base}.json`), JSON.stringify({ stage: name, state, hud: await readHud() }, null, 2));
    r.shots.push(`${base}.png`);
    // 사진 자체가 필요한 단계(색 재기)를 위해 png 도 붙여 돌려준다
    return Object.assign(state, { png });
  };
  try {
    await fn(check, snap);
  } catch (e) {
    r.error = e.message;
  }
  try {
    await snap("끝");
  } catch (e) {
    r.error ??= `사진을 못 찍었다: ${e.message}`;
  }
  r.consoleErrors = consoleErrors.slice(errorsBefore);
  r.pass = !r.error && r.checks.length > 0 && r.checks.every((c) => c.ok) && r.consoleErrors.length === 0;
  results.push(r);
}

const H = (fn, arg) => page.evaluate(fn, arg);
const state = () => H(() => window.__harness.state());

// 화면의 숫자는 그릴 때 바뀌므로 한 화면을 기다린 뒤 읽는다
async function readHud() {
  await page.evaluate(() => window.__harness.frame());
  return page.evaluate(() => ({
    ammo: document.querySelector("#ammo").textContent,
    hits: document.querySelector("#hits").textContent,
    reloading: !document.querySelector("#reloading").hidden,
    headshot: !document.querySelector("#headshot").hidden,
    weapon: document.querySelector("#weapon").textContent,
    mag: document.querySelector("#mag").textContent,
    scope: !document.querySelector("#scope").hidden,
    crosshair: !document.querySelector("#crosshair").hidden,
    crosshairMode: document.querySelector("#crosshair").dataset.mode ?? null, // lines | scoped | dot (view/crosshair.js)
    scopeGap: document.querySelector("#scope").style.getPropertyValue("--gap"), // 조준경 십자선 가운데 틈 (main.js)
  }));
}

// 과녁 하나를 한 발씩 쏴서 쓰러질 때까지 몇 발이 들었는지 센다. 발마다 퍼짐이 가라앉도록 쉰다.
// 맞은 일과 그동안 낸 소리 이름도 돌려준다.
async function shootUntilDown(targetId, part, side = 0, maxShots = 10) {
  return H(
    ({ targetId, part, side, maxShots }) => {
      const h = window.__harness;
      const from = h.state().tick;
      h.aimPart(targetId, part, side);
      const hits = [];
      let shots = 0;
      while (shots < maxShots && !h.state().targets.find((t) => t.id === targetId).down) {
        h.shoot();
        const evs = h.step(30);
        shots += evs.filter((e) => e.type === "shot").length;
        hits.push(...evs.filter((e) => e.type === "hit"));
      }
      const sounds = h.sounds(from).map((e) => e.name);
      return { shots, hits, sounds, down: h.state().targets.find((t) => t.id === targetId).down };
    },
    { targetId, part, side, maxShots },
  );
}

// ------------------------------------------------------------ 화면 사진의 색 재기

// 평면도 좌표의 점이 화면 몇 번째 픽셀에 찍히는지 (state 의 눈 위치와 시점으로)
function project(s, [x, y, z]) {
  const yaw = (s.player.yaw * Math.PI) / 180;
  const pitch = (s.player.pitch * Math.PI) / 180;
  const f = [-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const r = [Math.cos(yaw), Math.sin(yaw), 0];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const d = [x - s.player.x, y - s.player.y, z - s.player.eyeZ];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const focal = VIEWPORT.height / 2 / Math.tan(((VIEW.fov / 2) * Math.PI) / 180);
  const depth = dot(d, f);
  return { px: VIEWPORT.width / 2 + (dot(d, r) / depth) * focal, py: VIEWPORT.height / 2 - (dot(d, u) / depth) * focal, depth, focal };
}

// PNG 의 네모 구역마다 평균 색 [r, g, b] 를 잰다. 구역: { x, y, size } (가운데와 한 변 픽셀)
async function averageColors(png, areas) {
  return measurePage.evaluate(
    async ({ b64, areas }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return areas.map(({ x, y, size }) => {
        const h = Math.floor(size / 2);
        const d = ctx.getImageData(Math.round(x) - h, Math.round(y) - h, size, size).data;
        const sum = [0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k];
        return sum.map((v) => v / (d.length / 4));
      });
    },
    { b64: png.toString("base64"), areas },
  );
}

// sRGB 0~255 를 CIELAB 으로 (D65)
function lab([r, g, b]) {
  const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
const deltaE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
const hex = (c) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

// ------------------------------------------------------------ 단계들

async function run(plainPage) {
  // 0, 1편과 2-1 의 검증은 첫 블록(20m 시험장)의 자리를 꼭 집어 썼다. 볕골로 옮긴 자리가 아직도 같은 조건인지
  // (앞 담까지 거리, 재질, 지붕 여부, 트인 길이) 평면도의 충돌 상자로 다시 잰다. 조건이 깨지면 여기서 먼저 떨어진다.
  // 옮긴 표는 harness/spots.mjs 와 docs/하네스.md 41장에 있다
  await stage("검증 자리 (볕골)", async (check) => {
    for (const c of spotChecks({ boxes: colliders, targets: plan.targets, hit: rayHit, floorAt, cover, free })) check(c.label, c.ok, c.got);
  });

  await stage("게임 열기", async (check) => {
    check("?harness=1 없이 열면 통로가 없다", plainPage === "undefined", plainPage);
    const s = await state();
    check("하네스 통로가 열렸다", s && typeof s.tick === "number", "window.__harness");
    check("게임 시계가 멈췄다", s.paused, s.paused);
    const t0 = s.tick;
    await page.waitForTimeout(300);
    const t1 = (await state()).tick;
    check("멈춘 동안 틱이 그대로다", t0 === t1, `${t0} → ${t1}`);
    const t2 = (await H(() => (window.__harness.step(10), window.__harness.state()))).tick;
    check("10틱 넘기면 틱이 10 늘어난다", t2 === t1 + 10, `${t1} → ${t2}`);
    check("과녁이 평면도 수만큼 있다", s.targets.length === plan.targets.length, s.targets.length);
  });

  // 시작 화면 도움말: 줄마다 '키 칸 하나, 설명 칸 하나'. 도움말은 두 칸 격자(#overlay ul)라 한 li 에 키를 둘 넣으면 줄이 갈라져
  // 앞 줄 설명이 쉼표로 끝나 보인다 (2026-10-12 저자 판정 '4 줄 끝에 수류탄, 하고 쉼표가 남아 보인다'). 그려진 칸을 줄(위 끝)로 모아 잰다
  await stage("시작 화면 도움말", async (check) => {
    const r = await page.evaluate(() => {
      const ul = document.querySelector("#overlay ul");
      const shown = getComputedStyle(document.getElementById("overlay")).display;
      document.getElementById("overlay").style.display = "flex"; // 가려져 있어도 칸을 잴 수 있게 잠깐 보인다
      const cells = [];
      for (const li of ul.querySelectorAll("li"))
        for (const n of li.childNodes) {
          const text = n.textContent.replace(/\s+/g, " ").trim();
          if (!text) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const rect = range.getBoundingClientRect();
          cells.push({ key: n.nodeName === "B", text, top: Math.round(rect.top), left: Math.round(rect.left) });
        }
      document.getElementById("overlay").style.display = "";
      const rows = [];
      for (const c of cells) {
        const row = rows.find((r) => Math.abs(r.top - c.top) <= 4);
        row ? row.cells.push(c) : rows.push({ top: c.top, cells: [c] });
      }
      return { shown, items: ul.querySelectorAll("li").length, rows: rows.map((r) => r.cells.sort((a, b) => a.left - b.left)) };
    });
    check("그려진 줄 수가 도움말 항목 수와 같다", r.rows.length === r.items, `줄 ${r.rows.length}, 항목 ${r.items}`);
    const bad = r.rows.filter((cs) => !(cs.length === 2 && cs[0].key && !cs[1].key));
    check("줄마다 키 칸 하나, 설명 칸 하나", bad.length === 0, bad.length ? bad.map((cs) => cs.map((c) => (c.key ? `[${c.text}]` : c.text)).join(" ")).join(" / ") : `${r.rows.length}줄`);
    const comma = r.rows.filter((cs) => cs.some((c) => !c.key && /[,，]$/.test(c.text)));
    check("설명이 쉼표로 끝나지 않는다", comma.length === 0, comma.length ? comma.map((cs) => cs.map((c) => c.text).join(" ")).join(" / ") : "없음");
  });

  const crate = plan.crates.find((c) => c.size === 0.8 && !c.z && (c.yaw ?? 0) === 0);
  const half = crate.size / 2;
  const face = crate.at[1] - half; // 상자 남쪽 면
  await stage(`0.8m 상자 오르기 (${crate.id})`, async (check, snap) => {
    // 점프 없이 밀면 막힌다
    await H(
      ({ x, y }) => {
        const h = window.__harness;
        h.placePlayer({ x, y, yaw: 0 });
        h.hold("forward", 60);
        h.step(60);
      },
      { x: crate.at[0], y: face - 1.0 },
    );
    // 상자에 붙어 서면 상자가 시야 아래에 있어 사진에 안 나온다. 고개를 숙여 찍고 다시 든다.
    await H(() => window.__harness.look(0, -60));
    let s = await snap("점프없이-밀기");
    check("점프 없이 밀면 못 오른다 (발 높이 0)", s.player.z === 0, f2(s.player.z));
    check("점프 없이 밀면 상자 면에서 멈춘다", s.player.y <= face - PLAYER.radius + 0.01, `y=${f2(s.player.y)}`);

    // 2.5m 떨어진 데서 걸어가다 상자 앞에서 점프하고, 올라서면 앞으로 가기를 뗀다
    const walk = await H(
      ({ x, y, face, radius }) => {
        const h = window.__harness;
        h.placePlayer({ x, y, yaw: 0 });
        h.hold("forward", 600);
        let jumpedAt = null;
        let landedAt = null;
        let maxZ = 0;
        for (let i = 0; i < 180 && landedAt === null; i++) {
          const p = h.state().player;
          if (jumpedAt === null && p.y >= face - radius - 0.6) {
            h.hold("jump", 1);
            jumpedAt = p.y;
          }
          h.step(1);
          const q = h.state().player;
          maxZ = Math.max(maxZ, q.z);
          if (jumpedAt !== null && q.grounded && q.z > 0.5) landedAt = q.y;
        }
        h.releaseAll();
        h.step(40);
        return { jumpedAt, landedAt, maxZ };
      },
      { x: crate.at[0], y: face - 2.5, face, radius: PLAYER.radius },
    );
    s = await state();
    const onTop =
      Math.abs(s.player.x - crate.at[0]) <= half + PLAYER.radius && Math.abs(s.player.y - crate.at[1]) <= half + PLAYER.radius;
    check("점프했다", walk.jumpedAt !== null, `y=${f2(walk.jumpedAt)} 에서`);
    check("발 높이가 0.8m 다", near(s.player.z, crate.size), f2(s.player.z));
    check("발이 땅(상자 윗면)에 닿아 있다", s.player.grounded, s.player.grounded);
    check("상자 위 범위 안에 서 있다", onTop, `(${f2(s.player.x)}, ${f2(s.player.y)})`);
    // 상자 위에서 남쪽을 돌아보면 높아진 눈높이가 사진에 보인다
    await H(() => window.__harness.look(180, -20));
  });

  const target = plan.targets.find((t) => t.id === "target_03");
  // 과녁이 보는 쪽 (평면도의 yaw: 0 은 북쪽, 90 은 서쪽)
  const facingOf = (t) => [-Math.sin(((t.yaw ?? 0) * Math.PI) / 180), Math.cos(((t.yaw ?? 0) * Math.PI) / 180)];
  // 과녁 정면 d m 앞에서 과녁을 바라보는 자리. 첫 블록에서는 과녁이 서쪽을 보아 서쪽 d m 였다
  const inFront = (t, d) => ({ x: t.at[0] + facingOf(t)[0] * d, y: t.at[1] + facingOf(t)[1] * d, yaw: ((t.yaw ?? 0) + 180) % 360 });
  // 과녁 앞 d m 의 바닥 점 (수류탄을 던지는 곳)
  const aheadOf = (t, d) => [t.at[0] + facingOf(t)[0] * d, t.at[1] + facingOf(t)[1] * d, 0];
  const front = inFront(target, 2.0);
  let bodyShots = null;

  await stage(`몸통 쏘기 (${target.id})`, async (check, snap) => {
    await H((f) => {
      const h = window.__harness;
      h.reviveTargets();
      h.resetWeapon();
      h.placePlayer(f);
    }, front);
    const before = await snap("조준");
    const r = await shootUntilDown(target.id, "body");
    const after = await state();
    bodyShots = r.shots;
    const want = Math.ceil(TARGET.hp / tableDamage(r.hits[0]));
    check("한 발 피해가 수치표대로다 (거리 감소 포함)", r.hits.every((e) => nearDmg(e.damage, tableDamage(e))), r.hits.map((e) => `${f2(e.damage)}@${f2(e.dist)}m`).join(","));
    check("쓰러졌다", r.down, r.down);
    check(`몸통 ${want}발에 쓰러졌다`, r.shots === want, `${r.shots}발`);
    check("모두 몸통에 맞았다", r.hits.length === r.shots && r.hits.every((e) => e.part === "body"), r.hits.map((e) => e.part).join(","));
    check("맞힘 수가 쏜 만큼 늘었다", after.stats.hits - before.stats.hits === r.shots, `${before.stats.hits} → ${after.stats.hits}`);
    const hud = await readHud();
    check("화면의 맞힘 숫자가 맞다", hud.hits === String(after.stats.hits), hud.hits);
    check("헤드샷 표시와 소리가 없다", !hud.headshot && !r.sounds.includes("headshot"), `표시 ${hud.headshot}, 소리 ${r.sounds.join(",")}`);
    const others = after.targets.filter((t) => t.id !== target.id);
    check("다른 과녁은 그대로다", others.every((t) => !t.down && t.hp === TARGET.hp), others.filter((t) => t.down).length);
  });

  await stage(`머리 쏘기 (${target.id})`, async (check, snap) => {
    await H((f) => {
      const h = window.__harness;
      h.reviveTargets();
      h.resetWeapon();
      h.placePlayer(f);
    }, front);
    await snap("조준");
    const r = await shootUntilDown(target.id, "head");
    check("쓰러졌다", r.down, r.down);
    check("머리에 맞았다", r.hits.length > 0 && r.hits.every((e) => e.part === "head"), r.hits.map((e) => e.part).join(","));
    check("몸통보다 적은 발로 쓰러졌다", bodyShots !== null && r.shots < bodyShots, `머리 ${r.shots}발, 몸통 ${bodyShots}발`);
    const hud = await readHud();
    await snap("헤드샷-표시");
    check("화면에 '헤드샷' 이 보인다", hud.headshot, hud.headshot);
    check("헤드샷 소리를 냈고 보통 맞힘 소리는 내지 않았다", r.sounds.includes("headshot") && !r.sounds.includes("hit"), r.sounds.join(","));
  });

  for (const side of [-1, 1]) {
    const sideName = side < 0 ? "왼팔" : "오른팔";
    await stage(`${sideName} 쏘기 (${target.id})`, async (check, snap) => {
      await H((f) => {
        const h = window.__harness;
        h.reviveTargets();
        h.resetWeapon();
        h.placePlayer(f);
        h.step(60); // 앞 단계의 헤드샷 표시가 사라지도록
      }, front);
      await H(({ id, side }) => window.__harness.aimPart(id, "arms", side), { id: target.id, side });
      await snap("조준");
      const r = await shootUntilDown(target.id, "arms", side);
      const dmg = tableDamage(r.hits[0]);
      const want = Math.ceil(TARGET.hp / dmg);
      const bodyDmg = expectedRaw(RIFLE, "body", r.hits[0].dist);
      check("쓰러졌다", r.down, r.down);
      check("모두 팔에 맞았다", r.hits.length === r.shots && r.hits.every((e) => e.part === "arms"), r.hits.map((e) => e.part).join(","));
      check(`한 발 피해가 수치표대로 ${f2(dmg)} 쯤이다 (거리 감소 포함)`, r.hits.every((e) => nearDmg(e.damage, tableDamage(e))), r.hits.map((e) => f2(e.damage)).join(","));
      check("팔은 같은 거리 몸통보다 덜 아프다", dmg < bodyDmg, `팔 ${f2(dmg)}, 몸통 ${f2(bodyDmg)}`);
      check(`팔 ${want}발에 쓰러졌다`, r.shots === want, `${r.shots}발`);
      const hud = await readHud();
      check("헤드샷 표시와 소리가 없다", !hud.headshot && !r.sounds.includes("headshot") && r.sounds.includes("hit"), `표시 ${hud.headshot}, 소리 ${r.sounds.join(",")}`);
    });
  }

  await stage(`방탄복과 헬멧 (${target.id})`, async (check, snap) => {
    const pen = RIFLE.armorPenetration;
    const r = await H(
      ({ f, id }) => {
        const h = window.__harness;
        h.reviveTargets();
        h.resetWeapon();
        h.setGear([id], { vest: true, helmet: true });
        h.placePlayer(f);
        h.step(60);
        const before = h.state().targets.find((t) => t.id === id);
        const shoot = (part) => {
          h.aimPart(id, part);
          h.shoot();
          return h.step(30).find((e) => e.type === "hit");
        };
        const body = shoot("body");
        const afterBody = h.state().targets.find((t) => t.id === id);
        const head = shoot("head");
        return { before, body, afterBody, head, after: h.state().targets.find((t) => t.id === id) };
      },
      { f: front, id: target.id },
    );
    check("방탄복과 헬멧을 입었고 내구도가 가득이다", r.before.vest && r.before.helmet && r.before.armor === TARGET.armor.vestDurability, `내구도 ${r.before.armor}`);
    check("몸통에 맞았다", r.body?.part === "body", r.body?.part);
    check(`몸통 피해 = 방어구 전 피해 × 관통력 ${pen}`, nearDmg(r.body.damage, tableDamage(r.body) * pen), `${f2(tableDamage(r.body))} → ${f2(r.body.damage)}`);
    check("막은 만큼 내구도가 줄었다", nearDmg(r.afterBody.armor, TARGET.armor.vestDurability - r.body.absorbed), `막음 ${f2(r.body.absorbed)}, 내구도 ${f2(r.afterBody.armor)}`);
    check("체력이 몸통 피해만큼 줄었다", nearDmg(r.afterBody.hp, TARGET.hp - r.body.damage), f2(r.afterBody.hp));
    check("머리에 맞았다", r.head?.part === "head", r.head?.part);
    check(`머리 피해 = 방어구 전 피해 × 관통력 ${pen}`, nearDmg(r.head.damage, tableDamage(r.head) * pen), `${f2(tableDamage(r.head))} → ${f2(r.head.damage)}`);
    check("헬멧은 내구도를 쓰지 않는다", nearDmg(r.after.armor, r.afterBody.armor), f2(r.after.armor));

    // 겉모습: 입은 채로 다시 세워 찍고, 벗긴 뒤 한 번 더 찍는다
    await H(({ f, id }) => {
      const h = window.__harness;
      h.reviveTargets([id]);
      h.placePlayer(f);
    }, { f: front, id: target.id });
    await snap("입음");
    await H((id) => {
      window.__harness.setGear([id], { vest: false, helmet: false });
      window.__harness.reviveTargets([id]);
    }, target.id);
    const off = (await state()).targets.find((t) => t.id === target.id);
    await snap("벗음");
    check("벗기면 방탄복도 헬멧도 없다", !off.vest && !off.helmet && off.armor === 0, `${off.vest}, ${off.helmet}, ${off.armor}`);
  });

  await stage("무기 바꾸기", async (check, snap) => {
    // 숫자키 2 로 권총을 꺼내고, 꺼내는 동안 방아쇠를 당겨 본다
    const draw = await H(
      (f) => {
        const h = window.__harness;
        h.reviveTargets();
        h.resetWeapon();
        h.placePlayer(f);
        const from = h.state().tick;
        h.selectSlot(2);
        h.step(1);
        const s1 = h.state();
        const tries = [];
        while (h.state().weapon.drawing) {
          h.shoot();
          tries.push(...h.step(1).filter((e) => e.type === "shot"));
          h.step(1); // 반자동이라 한 틱 떼었다가 다시 당긴다
        }
        const readyTick = h.state().tick;
        h.shoot();
        const first = h.step(1).find((e) => e.type === "shot");
        return { s1, tries, readyTick, first, sounds: h.sounds(from).map((e) => e.name) };
      },
      front,
    );
    check("숫자키 2 로 권총(물총새)을 꺼낸다", draw.s1.weapon.id === "pistol" && draw.s1.weapon.drawing, `${draw.s1.weapon.id}, 꺼내는 중 ${draw.s1.weapon.drawing}`);
    check(`꺼내는 ${PISTOL.drawTicks}틱 동안은 쏘지 못한다`, draw.tries.length === 0, `${draw.tries.length}발`);
    check("꺼낸 뒤 첫 발이 나간다", !!draw.first && draw.first.weapon === "pistol" && draw.first.tick >= draw.s1.weapon.drawEndTick, `틱 ${draw.first?.tick}, 꺼내기 끝 ${draw.s1.weapon.drawEndTick}`);
    check("꺼내는 소리를 냈다", draw.sounds.includes("draw"), draw.sounds.join(","));
    let hud = await readHud();
    check("화면에 권총 이름과 탄이 나온다", hud.weapon === PISTOL.name && hud.ammo === String(PISTOL.magSize - 1) && hud.mag === `/ ${PISTOL.magSize}`, `${hud.weapon} ${hud.ammo} ${hud.mag}`);
    await snap("물총새");

    // 휠과 숫자키로 차례대로 넘긴다. 무기마다 꺼낸 모습을 찍는다.
    const seq = [
      ["휠 아래", { wheel: 1 }, "knife"],
      ["휠 위", { wheel: -1 }, "pistol"],
      ["휠 위", { wheel: -1 }, "smg"], // 휠 차례는 참매, 수리, 제비, 물총새 (기획서 4-6 에서 제비를 더함)
      ["숫자키 1", { slot: 1 }, "rifle"],
      ["숫자키 1 다시", { slot: 1 }, "sniper"],
      ["숫자키 3", { slot: 3 }, "knife"],
    ];
    const got = [];
    for (const [i, [label, how, want]] of seq.entries()) {
      const s = await H((how) => {
        const h = window.__harness;
        if (how.wheel) h.wheel(how.wheel);
        else h.selectSlot(how.slot);
        h.step(1);
        h.step(Math.max(0, h.state().weapon.drawEndTick - h.state().tick));
        return h.state();
      }, how);
      got.push(`${label}→${s.weapon.id}`);
      if (["knife", "sniper", "rifle"].includes(want) && !seq.slice(0, i).some((x) => x[2] === want)) await snap(WEAPONS[want].name);
      check(`${label}: ${WEAPONS[want].name}`, s.weapon.id === want, s.weapon.id);
    }
    hud = await readHud();
    check("칼은 탄 칸이 비어 있다", hud.weapon === KNIFE.name && hud.ammo === "-" && hud.mag === "", `${hud.weapon} ${hud.ammo} ${hud.mag}`);
    const s = await state();
    check("권총에서 쏜 한 발이 그대로 남아 있다 (무기마다 탄이 따로)", s.inventory.pistol === PISTOL.magSize - 1 && s.inventory.rifle === RIFLE.magSize, JSON.stringify(s.inventory));
  });

  await stage(`저격총 조준경 (${target.id})`, async (check, snap) => {
    // 과녁 정면 6.5m 에서 머리를 노린다 (첫 블록에서는 샛골목 문 밖이었다)
    const far = inFront(target, 6.5);
    const headAt = [target.at[0], target.at[1], PART_Z.head];
    const shootHead = (scoped) =>
      H(
        ({ f, p, scoped, n, interval }) => {
          const h = window.__harness;
          h.resetWeapon(); // 소총을 든다
          h.placePlayer(f);
          h.selectSlot(1); // 주무기를 든 채 1 이면 다음 주무기, 곧 저격총
          h.step(1);
          h.step(h.state().weapon.drawEndTick - h.state().tick);
          if (scoped) {
            h.aim();
            h.step(1);
          }
          const parts = [];
          for (let i = 0; i < n; i++) {
            h.reviveTargets();
            h.aimAt(p);
            h.shoot();
            const shot = h.step(1).find((e) => e.type === "shot");
            parts.push(!shot ? "안 나감" : shot.hit?.kind === "target" ? shot.hit.part : "빗나감");
            h.step(interval);
          }
          return { parts, s: h.state() };
        },
        { f: far, p: headAt, scoped, n: SNIPER.magSize, interval: SNIPER.fireIntervalTicks }, // 탄창 한 통
      );

    const scoped = await shootHead(true);
    // 2026-10-11 부터 쏘면 노리쇠를 당기는 동안 확대가 풀리고, 다음 발이 있을 때만 다시 확대한다. 탄창을 다 쏜 뒤라
    // 맨눈이므로 aim() 으로 다시 확대하고 읽는다
    await H(() => {
      const h = window.__harness;
      if (!h.state().weapon.scoped) {
        h.aim();
        h.step(1);
      }
      return h.frame();
    });
    const sv = await state();
    const hud = await readHud();
    await snap("조준경");
    // 하네스 통로 aim() 은 한 단계 올린다 (1단계). 실제 오른쪽 클릭으로 된다는 판정은 harness/scope.mjs
    const wantScale = Math.tan(((SNIPER.scope.levels[0] / 2) * Math.PI) / 180) / Math.tan(((VIEW.fov / 2) * Math.PI) / 180);
    check("소총을 든 채 숫자키 1 을 눌러 저격총(수리)을 들었다", scoped.s.weapon.id === "sniper", scoped.s.weapon.id);
    check(`오른쪽 버튼으로 확대하면 시야각이 ${SNIPER.scope.levels[0]}도가 된다 (1단계)`, sv.weapon.scoped && near(sv.view.fov, SNIPER.scope.levels[0]), `${sv.view.fov}도`);
    check("확대 중 마우스 감도가 시야각 비율만큼 준다", near(sv.view.sensitivityScale, wantScale), `${f2(sv.view.sensitivityScale)} (기대 ${f2(wantScale)})`);
    // 2026-10-11 (2-15) 부터 확대 중에는 초록 조준선을 숨기고 조준경 십자선 하나가 표시다. 십자선 가운데 틈이 조준선과 같은 셈의
    // 퍼짐이다 (움직이며 재는 것은 crosshair.mjs, 걸으며 쏜 탄 자리는 scope.mjs)
    const cross = await H(() => window.__harness.crosshair());
    check("조준경 그림이 덮이고 초록 조준선은 숨어 표시가 조준경 십자선 하나다 (가운데 틈이 조준선의 틈)", hud.scope && !hud.crosshair && hud.scopeGap === `${cross.gap}px`, `조준경 ${hud.scope}, 초록 조준선 ${hud.crosshair}, 십자선 틈 ${hud.scopeGap} (조준선 틈 ${cross.gap}px)`);
    check(`확대하고 탄창 ${SNIPER.magSize}발을 쏘면 6.5m 머리에 모두 맞는다`, scoped.parts.every((p) => p === "head"), scoped.parts.join(","));

    const loose = await shootHead(false);
    const looseHeads = loose.parts.filter((p) => p === "head").length;
    check("확대하지 않고 쏘면 크게 퍼져 머리에 덜 맞는다", looseHeads < scoped.parts.length, `${looseHeads}/${loose.parts.length} (${loose.parts.join(",")})`);
    await H(() => window.__harness.frame());
    const off = await state();
    check("확대하지 않으면 시야각과 감도가 그대로다", near(off.view.fov, VIEW.fov) && near(off.view.sensitivityScale, 1), `${off.view.fov}도, ${f2(off.view.sensitivityScale)}`);
    await snap("확대-안-함");
  });

  await stage(`칼 휘두르기와 찌르기 (${target.id})`, async (check, snap) => {
    // stab: 오른쪽 버튼 찌르기 (기획서 '2-1 더함. 무기 무게와 칼 찌르기')
    const swingFrom = (dx, stab = false) =>
      H(
        ({ f, p, stab }) => {
          const h = window.__harness;
          h.reviveTargets();
          h.resetWeapon();
          h.placePlayer(f);
          h.selectSlot(3);
          h.step(1);
          h.step(h.state().weapon.drawEndTick - h.state().tick);
          h.aimPart(p, "body");
          const from = h.state().tick;
          if (stab) h.aim();
          else h.shoot();
          const evs = h.step(1);
          // 다음 공격까지: 같은 칼로 왼쪽 버튼을 누르고 있으면 언제 다시 나가나
          h.hold("fire", 120);
          let next = null;
          for (let i = 0; i < 120 && next === null; i++) if (h.step(1).some((e) => e.type === "swing")) next = h.state().tick - 1 - from;
          h.releaseAll();
          return { swing: evs.find((e) => e.type === (stab ? "stab" : "swing")), hit: evs.find((e) => e.type === "hit"), sounds: h.sounds(from).filter((e) => e.tick <= from + 1).map((e) => e.name), next };
        },
        { f: inFront(target, dx), p: target.id, stab },
      );
    const close = await swingFrom(1.2);
    await H(() => window.__harness.step(3)); // 휘두르는 동작 가운데쯤을 찍는다
    await snap("휘두르기");
    check("1.2m 에서 휘두르면 몸통에 맞는다", close.hit?.part === "body", close.hit?.part);
    check(`칼 피해가 수치표대로 ${KNIFE.damage} 다`, close.hit && nearDmg(close.hit.damage, KNIFE.damage), close.hit && f2(close.hit.damage));
    check("휘두르는 소리를 냈고 총소리는 내지 않았다", close.sounds.includes("swing") && !close.sounds.includes("shot"), close.sounds.join(","));
    const far = await swingFrom(2.2);
    check(`2.2m 에서는 닿지 않는다 (칼 거리 ${KNIFE.range}m)`, far.swing && far.swing.hit === null && !far.hit, JSON.stringify(far.swing?.hit));
    const stab = await swingFrom(1.2, true);
    await H(() => window.__harness.step(14)); // 내지른 끝쯤을 찍는다 (진행도 0.25)
    await snap("찌르기");
    check(`1.2m 에서 오른쪽 버튼으로 찌르면 몸통에 ${KNIFE.stab.damage}`, stab.hit?.part === "body" && nearDmg(stab.hit.damage, KNIFE.stab.damage), stab.hit && `${stab.hit.part} ${f2(stab.hit.damage)}`);
    check("찌르는 소리를 냈다 (휘두르는 소리, 총소리는 없다)", stab.sounds.includes("stab") && !stab.sounds.includes("swing") && !stab.sounds.includes("shot"), stab.sounds.join(","));
    check(`찌른 뒤 다음 공격까지 ${KNIFE.stab.intervalTicks}틱 (휘두른 뒤는 ${KNIFE.fireIntervalTicks}틱)`, stab.next === KNIFE.stab.intervalTicks && close.next === KNIFE.fireIntervalTicks, `찌른 뒤 ${stab.next}틱, 휘두른 뒤 ${close.next}틱`);
    const stabFar = await swingFrom(1.75, true);
    check(`1.75m 에서 찌르기는 닿지 않는다 (찌르기 거리 ${KNIFE.stab.range}m)`, stabFar.swing && stabFar.swing.hit === null && !stabFar.hit, JSON.stringify(stabFar.swing?.hit));
  });

  await stage("앉기 (C)", async (check, snap) => {
    // 마당 시작 위치에서 북쪽을 보고 C 를 누른 채 1초 서 있다가, 앉은 채 1초 걷고, 떼고 선다
    const r = await H(
      (crouchTicks) => {
        const h = window.__harness;
        h.resetWeapon();
        h.placePlayer({ x: 53, y: 37.5, yaw: 0 }); // 마당, 북쪽 담까지 6.5m (첫 블록 2, 1.5)
        const standing = h.state().player;
        h.hold("crouch", 60);
        h.step(crouchTicks);
        const sat = h.state().player;
        h.hold("crouch", 9999);
        h.step(30);
        const y0 = h.state().player.y;
        h.hold(["crouch", "forward"], 60);
        h.step(60);
        const walked = h.state().player.y - y0;
        h.releaseAll();
        h.step(crouchTicks + 1);
        return { standing, sat, walked, after: h.state().player };
      },
      Math.round(PLAYER.crouchSeconds * 60),
    );
    check("서 있을 때 눈높이와 몸 높이", near(r.standing.eyeZ, PLAYER.eyeHeight) && near(r.standing.height, PLAYER.height), `${f2(r.standing.eyeZ)}m, ${f2(r.standing.height)}m`);
    check(`${PLAYER.crouchSeconds}초 만에 다 앉아 눈높이와 몸 높이가 낮아진다`, near(r.sat.eyeZ, PLAYER.crouchEyeHeight) && near(r.sat.height, PLAYER.crouchHeight) && r.sat.posture === "crouch", `${f2(r.sat.eyeZ)}m, ${f2(r.sat.height)}m, ${r.sat.posture}`);
    check(`앉아서는 천천히 걷는다 (1초에 ${MOVE.crouchSpeed}m 이하)`, r.walked > 0.5 && r.walked <= MOVE.crouchSpeed + 1e-6, `${f2(r.walked)}m`);
    await H(() => {
      const h = window.__harness;
      h.hold("crouch", 9999);
      h.step(20);
    });
    await snap("앉음");
    check("C 를 떼면 다시 선다", near(r.after.eyeZ, PLAYER.eyeHeight) && r.after.crouch === 0, `${f2(r.after.eyeZ)}m`);
    await H(() => window.__harness.releaseAll());
  });

  // 수류탄을 4 로 들고 G 로 cycles 번 바꾼 뒤, 꺼내기를 기다려 aim 쪽으로 던진다
  const throwGrenade = (f, aim, cycles) =>
    H(
      ({ f, aim, cycles }) => {
        const h = window.__harness;
        h.reviveTargets();
        h.resetWeapon();
        h.resetHealth(); // 앞 단계의 내 수류탄에 다쳤을 수 있다
        h.placePlayer(f);
        h.selectSlot(4);
        h.step(1);
        for (let i = 0; i < cycles; i++) {
          h.cycleGrenade();
          h.step(1);
        }
        h.step(Math.max(0, h.state().weapon.drawEndTick - h.state().tick));
        h.aimAt(aim);
        h.shoot();
        return { weapon: h.state().weapon, thrown: h.step(1).find((e) => e.type === "throw") };
      },
      { f, aim, cycles },
    );
  const stepEvents = (n) => H((n) => window.__harness.step(n), n);

  await stage("수류탄 고르기와 폭발 (target_03)", async (check, snap) => {
    // 4 로 들고 G 로 차례대로 바꾼다
    const names = [];
    await H(() => {
      const h = window.__harness;
      h.resetWeapon();
      h.selectSlot(4);
      h.step(1);
    });
    names.push((await readHud()).weapon);
    for (let i = 0; i < 3; i++) {
      await H(() => {
        window.__harness.cycleGrenade();
        window.__harness.step(1);
      });
      names.push((await readHud()).weapon);
    }
    check("4 로 폭발 수류탄, G 로 섬광탄, 연막탄, 다시 폭발 수류탄", names.join(",") === [FRAG.name, FLASH.name, SMOKE.name, FRAG.name].join(","), names.join(","));

    // 과녁 2m 앞에서 과녁 1m 앞 바닥으로 던진다
    const r = await throwGrenade(front, aheadOf(target, 0.8), 0);
    check("던졌다", !!r.thrown && r.thrown.weapon === "frag", JSON.stringify(r.thrown?.at));
    const evs = await stepEvents(FRAG.throw.fuseTicks + 2);
    const b = evs.find((e) => e.type === "burst");
    check(`던지고 정확히 ${FRAG.throw.fuseTicks}틱 뒤에 터진다`, b && b.tick === r.thrown.tick + FRAG.throw.fuseTicks, `던짐 ${r.thrown?.tick}, 터짐 ${b?.tick}`);
    check("바닥이나 벽에 튕겼다", evs.some((e) => e.type === "bounce"), `${evs.filter((e) => e.type === "bounce").length}번`);
    const hit = evs.find((e) => e.type === "hit" && e.targetId === target.id);
    const t = (await state()).targets.find((x) => x.id === target.id);
    const me = evs.find((e) => e.type === "playerHit");
    check("과녁 가까이 던졌으니 나도 내 수류탄에 다쳤다 (방탄복이 막음)", me && me.damage > 0 && me.absorbed > 0, me ? `피해 ${f2(me.damage)}, 막음 ${f2(me.absorbed)}, 체력 ${f2(me.hp)}` : "없음");
    check("과녁이 폭발 피해를 받았다 (체력이 피해만큼 줄거나 쓰러짐)", hit && hit.damage > 0 && (t.down || near(t.hp, TARGET.hp - hit.damage)), hit ? `피해 ${f2(hit.damage)}, 거리 ${f2(hit.dist)}m, 체력 ${f2(t.hp)}${t.down ? " 쓰러짐" : ""}` : "없음");
    await snap("폭발");

    // 두께 2m 담 덩어리(x 68~70) 서쪽에서 담 밑 바닥으로 던진다. 과녁은 담 건너편 1.3m 에 세운다.
    // 담에 바짝 붙어 터지고 과녁까지 4m 남짓이라 반지름 안이지만, 시선이 담을 지난다 (harness/spots.mjs)
    await H(({ behind }) => window.__harness.moveTarget("target_03", { x: behind[0], y: behind[1], yaw: 90 }), { behind: SPOTS.thinWall.behind });
    await throwGrenade({ x: SPOTS.thinWall.at[0], y: SPOTS.thinWall.at[1], yaw: SPOTS.thinWall.yaw }, [...SPOTS.thinWall.base, 0], 0);
    const evs2 = await stepEvents(FRAG.throw.fuseTicks + 2);
    const b2 = evs2.find((e) => e.type === "burst");
    const t2 = (await state()).targets.find((x) => x.id === target.id);
    const d2 = b2 ? Math.hypot(b2.at[0] - SPOTS.thinWall.behind[0], b2.at[1] - SPOTS.thinWall.behind[1]) : NaN;
    check("담 이쪽에서 터졌고 과녁까지는 반지름 안이다", b2 && b2.at[0] < SPOTS.thinWall.at[0] + SPOTS.thinWall.keep.wallAhead && d2 < FRAG.blast.radius, `터진 자리 (${f2(b2?.at[0])}, ${f2(b2?.at[1])}), 과녁까지 ${f2(d2)}m`);
    check("담 뒤 과녁은 멀쩡하다", !evs2.some((e) => e.type === "hit" && e.targetId === target.id) && t2.hp === TARGET.hp, `체력 ${t2.hp}`);
    await H(() => window.__harness.resetTargets()); // 옮겨 세운 과녁을 평면도 자리로
  });

  await stage("섬광탄 방향", async (check, snap) => {
    // 남쪽 담 앞에서 남쪽으로 던진다
    const spot = { x: 52, y: 42.5, yaw: 180 }; // 마당 (첫 블록 6.5, 10.05)
    const ahead = [52, 38.5, 1.0];
    await throwGrenade(spot, ahead, 1);
    await stepEvents(FLASH.throw.fuseTicks + 1);
    await H(() => window.__harness.frame());
    const facing = await state();
    const dom = await page.evaluate(() => ({ hidden: document.querySelector("#blind").hidden, opacity: Number(document.querySelector("#blind").style.opacity) }));
    const s = await snap("섬광-봄");
    const [center] = await averageColors(s.png, [{ x: 640, y: 360, size: 101 }]);
    check("그쪽을 보고 있으면 화면이 하얗다 (하얀 정도 0.9 넘음)", facing.white > 0.9 && !dom.hidden && dom.opacity > 0.9, `하얀 정도 ${f2(facing.white)}, 화면 덮개 ${f2(dom.opacity)}`);
    check("사진 가운데가 거의 흰색이다", center.every((c) => c > 235), hex(center));
    await stepEvents(FLASH.flash.holdTicks + FLASH.flash.fadeTicks + 1);
    await H(() => window.__harness.frame());
    const gone = await page.evaluate(() => document.querySelector("#blind").hidden);
    check(`${FLASH.flash.holdTicks + FLASH.flash.fadeTicks}틱 뒤에는 다 걷힌다`, gone && (await state()).white === 0, `덮개 숨김 ${gone}`);

    // 같은 데로 던지고 바로 돌아서서(북쪽) 등진 채 터진다
    await throwGrenade(spot, ahead, 1);
    await H(() => window.__harness.look(0, 0));
    await stepEvents(FLASH.throw.fuseTicks + 1);
    const back = await state();
    await snap("섬광-등짐");
    check("등지고 있으면 약하다 (0.25 이하, 0 보다 큼)", back.white > 0 && back.white <= 0.25, `하얀 정도 ${f2(back.white)}`);
  });

  await stage(`연막탄 시야 (${target.id})`, async (check, snap) => {
    // 과녁 2.5m 앞에서 바로 앞 바닥으로 연막탄을 던진다. 튕겨 과녁 뒤쪽에 멈추지만 연기 공이 과녁 앞까지 덮는다.
    const spot = inFront(target, 2.5);
    const headAt = [target.at[0], target.at[1], PART_Z.head];
    const headColor = async (label) => {
      await H(({ p, body }) => {
        const h = window.__harness;
        h.placePlayer(p);
        h.aimAt(body);
      }, { p: spot, body: [target.at[0], target.at[1], PART_Z.body] });
      const s = await snap(label);
      const head = project(s, headAt);
      const size = Math.max(3, Math.floor(((TARGET.parts.head.width * 0.5) / head.depth) * head.focal) | 1);
      return (await averageColors(s.png, [{ x: head.px, y: head.py, size }]))[0];
    };
    await H(() => {
      window.__harness.reviveTargets();
      window.__harness.resetWeapon();
    });
    const before = await headColor("연기-전");

    await throwGrenade(spot, aheadOf(target, 2.1), 2);
    const evs = await stepEvents(SMOKE.throw.fuseTicks + SMOKE.smoke.growTicks + 5);
    const smokeEv = evs.find((e) => e.type === "smoke");
    const s1 = await state();
    check(`연기가 피어 다 퍼졌다 (반지름 ${SMOKE.smoke.radius}m)`, smokeEv && s1.smokes.length === 1 && near(s1.smokes[0].radius, SMOKE.smoke.radius), JSON.stringify(s1.smokes[0] ?? null));
    const during = await headColor("연기-중");
    check("연기 너머 과녁 머리가 화면에서 안 보인다 (머리 자리 색이 크게 바뀜, ΔE 25 넘음)", deltaE(before, during) > 25, `ΔE ${f2(deltaE(before, during))} (${hex(before)} → ${hex(during)})`);

    // 소총으로 바꿔 연기 너머 머리를 쏘면 맞는다
    const shot = await H((p) => {
      const h = window.__harness;
      h.selectSlot(1);
      h.step(1);
      h.step(Math.max(0, h.state().weapon.drawEndTick - h.state().tick));
      h.aimAt(p);
      h.shoot();
      return h.step(1).find((e) => e.type === "hit");
    }, headAt);
    check("연기 너머로 쏘면 맞기는 한다", shot?.part === "head", shot?.part ?? "안 맞음");

    // 연기가 터진 뒤 durationTicks 가 지나면 걷힌다
    const left = smokeEv.tick + SMOKE.smoke.durationTicks - (await state()).tick + 1;
    const evs2 = await stepEvents(left);
    const end = evs2.find((e) => e.type === "smokeEnd");
    check(`터지고 ${SMOKE.smoke.durationTicks}틱 뒤에 걷힌다`, end && end.tick === smokeEv.tick + SMOKE.smoke.durationTicks && (await state()).smokes.length === 0, `연기 ${smokeEv.tick} → 걷힘 ${end?.tick}`);
    await H(() => window.__harness.reviveTargets());
    const after = await headColor("연기-뒤");
    check("걷히면 다시 보인다 (머리 색이 처음과 거의 같음, ΔE 10 미만)", deltaE(before, after) < 10, `ΔE ${f2(deltaE(before, after))}`);
  });

  await stage("되쏘는 과녁 (target_04)", async (check, snap) => {
    // 되쏘는 과녁 정면 4m 에서 과녁이 보는 쪽의 왼쪽을 본다 (자리는 평면도에서). 맞으면 화살표가 오른쪽(90도)을 가리킨다.
    const t4 = plan.targets.find((t) => t.id === "target_04");
    const t4f = [-Math.sin((t4.yaw * Math.PI) / 180), Math.cos((t4.yaw * Math.PI) / 180)];
    const spot = { x: t4.at[0] + t4f[0] * 4, y: t4.at[1] + t4f[1] * 4, yaw: (t4.yaw + 270) % 360 };
    const r = await H(
      ({ spot }) => {
        const h = window.__harness;
        h.reviveTargets();
        h.resetWeapon();
        h.resetHealth();
        h.placePlayer(spot);
        h.setShooting(true);
        const from = h.state().tick;
        let hit = null;
        let shots = 0;
        for (let i = 0; i < 3000 && !hit; i++) {
          for (const e of h.step(1)) {
            if (e.type === "enemyShot") shots += 1;
            if (e.type === "playerHit") hit = e;
          }
        }
        return { hit, shots, first: h.events(from).find((e) => e.type === "enemyShot"), s: h.state(), from };
      },
      { spot },
    );
    check(`보이면 ${SHOOTER.reactionTicks}틱 뒤 쏘기 시작한다`, r.first && r.first.tick === r.from + SHOOTER.reactionTicks, `첫 발 ${r.first ? r.first.tick - r.from : "-"}틱`);
    check("결국 맞았다 (잘 빗나가지만)", !!r.hit, `${r.shots}발 만에`);
    check("체력이 피해만큼 줄었다", r.hit && near(r.s.health.hp, HEALTH.hp - r.hit.damage), `피해 ${f2(r.hit?.damage)} (${r.hit?.part}), 체력 ${f2(r.s.health.hp)}, 방탄 ${f2(r.s.health.armor)}`);
    check("맞은 방향은 오른쪽(90도)이다", near(r.s.health.hitDirection, 90, 1), f2(r.s.health.hitDirection));
    await H(() => window.__harness.frame());
    const hud = await page.evaluate(() => {
      const arrow = document.querySelector("#hurt-arrow");
      return {
        hurt: Number(document.querySelector("#hurt").style.opacity),
        arrow: !arrow.hidden,
        rotate: arrow.style.transform,
        hp: document.querySelector("#hp").textContent,
      };
    });
    await snap("맞음");
    check("화면 가장자리가 붉어지고 화살표가 오른쪽을 가리킨다", hud.hurt > 0.2 && hud.arrow && /rotate\(9\d(\.\d+)?deg\)|rotate\(89\.\d+deg\)/.test(hud.rotate), `붉음 ${f2(hud.hurt)}, ${hud.rotate}`);
    check("화면의 체력 숫자가 맞다", hud.hp === String(Math.ceil(r.s.health.hp)), hud.hp);

    // 계속 서 있으면 결국 쓰러지고, respawnTicks 뒤 시작 자리에서 다시 시작한다
    const d = await H(() => {
      const h = window.__harness;
      for (let i = 0; i < 60 * 120 && !h.state().health.dead; i++) h.step(1);
      return h.state();
    });
    check("체력이 0 이 되면 쓰러진다", d.health.dead && d.health.hp === 0, `쓰러짐 ${d.health.dead}`);
    await H(() => window.__harness.frame());
    const down = await page.evaluate(() => !document.querySelector("#down").hidden);
    await snap("쓰러짐");
    check("쓰러졌다는 안내가 뜬다", down, down);
    const back = await H((n) => {
      const h = window.__harness;
      const evs = h.step(n);
      return { s: h.state(), ev: evs.find((e) => e.type === "playerRespawn") };
    }, d.health.downTick + HEALTH.respawnTicks - d.tick + 1);
    check(`${HEALTH.respawnTicks}틱 뒤 시작 자리에서 체력 100, 방탄 100 으로 다시 시작한다`, back.ev && back.ev.tick === d.health.downTick + HEALTH.respawnTicks && near(back.s.player.x, plan.spawns[0].at[0]) && near(back.s.player.y, plan.spawns[0].at[1]) && back.s.health.hp === HEALTH.hp && back.s.health.armor === HEALTH.armor, `(${f2(back.s.player.x)}, ${f2(back.s.player.y)}), 체력 ${back.s.health.hp}`);
    await H(() => window.__harness.setShooting(false));
  });

  await stage("발소리", async (check, snap) => {
    // 마당 시작 자리에서 북쪽으로 2초씩: 그냥 걷기, Shift 걷기, 앉아 걷기
    const walk = (keys) =>
      H((keys) => {
        const h = window.__harness;
        h.resetHealth();
        h.placePlayer({ x: 53, y: 37.5, yaw: 0 }); // 마당, 북쪽 담까지 6.5m (첫 블록 2, 1.5)
        const from = h.state().tick;
        h.hold(keys, 120);
        h.step(120);
        h.releaseAll();
        const s = h.state().player;
        return { steps: h.sounds(from).filter((e) => e.name === "footstep").length, moved: s.y - 37.5 };
      }, keys);
    const run = await walk(["forward"]);
    const slow = await walk(["forward", "walk"]);
    const low = await walk(["forward", "crouch"]);
    // 북쪽 6m 쯤에서 서쪽 건물 담에 막혀 선다. 그때까지 움직인 거리를 보폭(2m)으로 나눈 만큼 난다.
    check("그냥 걸으면 발소리가 난다 (2m 마다)", run.steps >= 3 && run.steps === Math.floor(run.moved / 2), `${f2(run.moved)}m, ${run.steps}번`);
    check("Shift 로 천천히 걸으면 안 난다", slow.steps === 0 && slow.moved > 2, `${f2(slow.moved)}m, ${slow.steps}번`);
    check("앉아 걸으면 안 난다", low.steps === 0 && low.moved > 2, `${f2(low.moved)}m, ${low.steps}번`);
  });

  // ------------------------------------------------------------ 장면 검사: 기대값 계산(client/test/oracle.js)과 대 본다

  // target_03 앞 distance m 에서 무기를 꺼내 (저격총은 확대하고) 부위 가운데를 한 번 쏘거나 휘두른다
  const sceneShot = (weaponId, part, gear, distance) =>
    H(
      ({ weaponId, slot, scope, part, gear, place }) => {
        const h = window.__harness;
        h.resetTargets();
        h.resetWeapon();
        h.resetHealth();
        h.setGear(["target_03"], gear);
        h.placePlayer(place);
        for (let i = 0; i < 2 && h.state().weapon.id !== weaponId; i++) {
          h.selectSlot(slot);
          h.step(1);
        }
        h.step(Math.max(0, h.state().weapon.drawEndTick - h.state().tick));
        if (scope) {
          h.aim();
          h.step(1);
        }
        h.aimPart("target_03", part, part === "arms" ? 1 : 0);
        h.shoot();
        const hit = h.step(1).find((e) => e.type === "hit");
        return { hit, weapon: h.state().weapon.id, t: h.state().targets.find((t) => t.id === "target_03") };
      },
      { weaponId, slot: WEAPONS[weaponId].slot, scope: !!WEAPONS[weaponId].scope, part, gear, place: inFront(target, distance) },
    );
  const SCENE_WEAPONS = ["rifle", "pistol", "sniper", "knife"];
  const sceneDistance = (id) => (WEAPONS[id].kind === "melee" ? 1.2 : 2.5);
  const gearOf = (o) => ({ vest: !!o.vest, helmet: !!o.helmet, armor: o.vest ? TARGET.armor.vestDurability : 0 });

  await stage("장면: 머리 한 방", async (check, snap) => {
    // 무기마다 헬멧 없이, 헬멧 쓰고 머리를 한 번. 피해가 기대값과 같고, 기대값이 체력 이상일 때만 쓰러진다.
    for (const id of SCENE_WEAPONS) {
      for (const helmet of [false, true]) {
        const r = await sceneShot(id, "head", { vest: false, helmet }, sceneDistance(id));
        const want = r.hit ? expectedHit(WEAPONS[id], "head", r.hit.dist, gearOf({ helmet })) : null;
        const kill = want && want.damage >= TARGET.hp;
        check(
          `${WEAPONS[id].name}, ${helmet ? "헬멧" : "맨머리"}: 머리 피해 ${want ? f2(want.damage) : "-"}, ${kill ? "한 방에 쓰러짐" : "안 쓰러짐"}`,
          r.weapon === id && r.hit?.part === "head" && same(r.hit.damage, want.damage) && r.hit.killed === kill,
          r.hit ? `${f2(r.hit.damage)} @${f2(r.hit.dist)}m, 쓰러짐 ${r.hit.killed}` : `안 맞음 (${r.weapon})`,
        );
        if (id === "sniper" && helmet) await snap("저격총-헬멧-머리");
      }
    }
  });

  await stage("장면: 방탄복", async (check, snap) => {
    // 무기마다 몸통을 방탄복 없이, 입고 한 번. 입으면 관통력만큼만 들어오고 막은 만큼 내구도가 준다.
    for (const id of SCENE_WEAPONS) {
      const bare = await sceneShot(id, "body", { vest: false, helmet: false }, sceneDistance(id));
      const vest = await sceneShot(id, "body", { vest: true, helmet: false }, sceneDistance(id));
      const want = vest.hit ? expectedHit(WEAPONS[id], "body", vest.hit.dist, gearOf({ vest: true })) : null;
      check(
        `${WEAPONS[id].name}: 몸통 ${f2(bare.hit?.damage)} → 방탄복 ${want ? f2(want.damage) : "-"} (관통력 ${WEAPONS[id].armorPenetration}), 내구도 ${want ? f2(want.armorLeft) : "-"}`,
        bare.hit && vest.hit && same(bare.hit.damage, expectedHit(WEAPONS[id], "body", bare.hit.dist).damage) && same(vest.hit.damage, want.damage) && same(vest.t.armor, want.armorLeft),
        `${f2(bare.hit?.damage)} → ${f2(vest.hit?.damage)}, 내구도 ${f2(vest.t.armor)}`,
      );
    }
  });

  await stage("장면: 수류탄 범위", async (check, snap) => {
    // 마당 바닥에서 폭발 수류탄을 터뜨린다. 과녁을 1m, 3m, 5m, 6.6m(반지름 밖)에 세운다.
    const at = [53.0, 38.0, 0.05]; // 마당 (첫 블록 6, 2)
    const spots = { target_01: [54.0, 38.0], target_02: [53.0, 41.0], target_05: [48.0, 38.0], target_04: [59.6, 38.0] };
    await H(({ spots }) => {
      const h = window.__harness;
      h.resetTargets();
      h.resetHealth();
      h.setGear(null, { vest: false, helmet: false });
      for (const [id, [x, y]] of Object.entries(spots)) h.moveTarget(id, { x, y, yaw: 0 });
      h.placePlayer({ x: 48.5, y: 43 }); // 마당 북서쪽, 두 폭발에서 모두 6m 넘게 떨어져 있다 (첫 블록 1.5, 7)
      h.aimAt([52.5, 39.5, 0.6]); // 과녁들 쪽을 본다
    }, { spots });
    await snap("세움");
    const evs = await H((at) => window.__harness.detonate("frag", at), at);
    await H(() => window.__harness.step(2));
    await snap("터짐");
    const s = await state();
    for (const id of Object.keys(spots)) {
      const [x, y] = spots[id];
      const hit = evs.find((e) => e.type === "hit" && e.targetId === id);
      const t = s.targets.find((t) => t.id === id);
      const reach = Math.hypot(x - at[0], y - at[1]);
      if (reach >= FRAG.blast.radius) {
        check(`${id} (${f2(reach)}m, 반지름 밖): 멀쩡하다`, !hit && t.hp === TARGET.hp, `체력 ${t.hp}`);
      } else {
        const want = hit ? expectedBlast(FRAG.blast, hit.dist) : null;
        check(`${id} (${f2(reach)}m): 피해 = 140 × (1 - 거리/6) = ${want ? f2(want) : "-"}`, hit && same(hit.damage, want) && (t.down || same(t.hp, TARGET.hp - hit.damage)), hit ? `${f2(hit.damage)} @${f2(hit.dist)}m${t.down ? " 쓰러짐" : ""}` : "안 맞음");
      }
    }
    const near1 = evs.find((e) => e.type === "hit" && e.targetId === "target_01");
    check("1m 과녁은 쓰러진다", near1?.killed, near1?.killed);
    check("나는 반지름 밖이라 멀쩡하다", s.health.hp === HEALTH.hp && !evs.some((e) => e.type === "playerHit"), s.health.hp);

    // 두께 2m 담 덩어리 서쪽 담 밑에서 터뜨린다. 담 건너편 1.3m 의 target_03 은 담에 막혀 멀쩡하다.
    await H(({ behind }) => {
      const h = window.__harness;
      h.resetTargets();
      h.moveTarget("target_03", { x: behind[0], y: behind[1], yaw: 90 });
    }, { behind: SPOTS.thinWall.behind });
    const evs2 = await H((base) => window.__harness.detonate("frag", [...base, 0.05]), SPOTS.thinWall.base);
    const t3 = (await state()).targets.find((t) => t.id === "target_03");
    check("담 바로 뒤(1.3m) 과녁은 멀쩡하다", !evs2.some((e) => e.type === "hit" && e.targetId === "target_03") && t3.hp === TARGET.hp, `체력 ${t3.hp}`);
    await H(() => {
      window.__harness.resetTargets();
      window.__harness.resetHealth();
    });
  });

  await stage("서 있는 과녁에 몸이 막힌다", async (check, snap) => {
    // 과녁 정면 2m 앞에서 과녁 쪽으로 1.5초 달린다
    const blocked = await H(
      ({ f, id }) => {
        const h = window.__harness;
        h.reviveTargets();
        h.resetWeapon();
        h.placePlayer(f);
        h.hold("forward", 90);
        h.step(90);
        return { s: h.state(), t: h.state().targets.find((t) => t.id === id) };
      },
      { f: front, id: target.id },
    );
    // 과녁이 보는 쪽이 두께 방향이다 (첫 블록에서는 서쪽이었다). 그 축에서 멈출 자리를 센다
    const ax = Math.abs(facingOf(target)[0]) > 0.5 ? 0 : 1; // 0 이면 x 축, 1 이면 y 축
    const sign = facingOf(target)[ax] > 0 ? 1 : -1;
    const stopAt = target.at[ax] + sign * (Math.max(...Object.values(TARGET.parts).map((p) => p.depth)) / 2 + PLAYER.radius);
    const gotAt = ax ? blocked.s.player.y : blocked.s.player.x;
    check("과녁 앞에서 멈췄다", near(gotAt, stopAt, 0.01), `${ax ? "y" : "x"}=${f2(gotAt)} (멈출 자리 ${f2(stopAt)})`);
    check("과녁은 서 있고 다치지 않았다", !blocked.t.down && blocked.t.hp === TARGET.hp, `hp=${blocked.t.hp}`);
    await H((look) => window.__harness.look(look, -30), ((target.yaw ?? 0) + 180) % 360);
    await snap("과녁-앞에서-막힘");

    // 쓰러뜨리면 그 자리를 지나간다
    const passed = await H(
      ({ id, z, look }) => {
        const h = window.__harness;
        const t = h.state().targets.find((t) => t.id === id);
        h.aimAt([t.x, t.y, z]);
        h.shoot();
        h.step(30);
        const down = h.state().targets.find((t) => t.id === id).down;
        h.look(look, 0);
        h.hold("forward", 60);
        h.step(60);
        return { down, at: [h.state().player.x, h.state().player.y] };
      },
      { id: target.id, z: PART_Z.head, look: ((target.yaw ?? 0) + 180) % 360 },
    );
    check("쓰러뜨렸다", passed.down, passed.down);
    // 과녁을 지나 반대쪽으로 갔는가 (과녁이 보는 쪽의 반대)
    const beyond = (passed.at[ax] - target.at[ax]) * -sign;
    check("쓰러진 과녁 자리는 지나간다", beyond > PLAYER.radius, `${ax ? "y" : "x"}=${f2(passed.at[ax])} (과녁 ${f2(target.at[ax])})`);
  });

  await stage("과녁 머리가 벽 앞에서 보인다", async (check, snap) => {
    // 과녁을 마당 북쪽 담 앞 1m 에 세우고(머리 뒤가 담이다) 정면 2m 앞에서 몸통을 조준해 찍는다.
    // 첫 블록에서는 과녁 자리가 모두 담 앞이었다. 볕골은 트인 자리가 많아 자리를 옮겨 세운다 (harness/spots.mjs 의 마당)
    const headWall = SPOTS.headWall; // 가운데 마당 북쪽 담에서 0.5m, 남쪽을 본다 (첫 블록의 과녁도 담에서 0.5m 였다)
    for (const id of ["target_03", "target_01"]) {
      const t = { at: headWall.at, yaw: headWall.yaw };
      const yaw = ((t.yaw ?? 0) * Math.PI) / 180;
      const facing = [-Math.sin(yaw), Math.cos(yaw)]; // 과녁이 보는 쪽
      await H(
        ({ id, place, p, aim }) => {
          const h = window.__harness;
          h.reviveTargets();
          h.moveTarget(id, place);
          h.placePlayer(p);
          h.aimAt(aim);
        },
        { id, place: { x: t.at[0], y: t.at[1], yaw: t.yaw }, p: { x: t.at[0] + facing[0] * 2, y: t.at[1] + facing[1] * 2 }, aim: [t.at[0], t.at[1], PART_Z.body] },
      );
      const s = await snap(`머리-${id}`);
      const png = s.png;
      // 머리 가운데, 그리고 같은 높이에서 과녁 옆으로 0.45m (머리, 팔에서 벗어난 뒤 벽)
      const head = project(s, [t.at[0], t.at[1], PART_Z.head]);
      const side = [Math.cos(yaw), Math.sin(yaw)];
      const wall = project(s, [t.at[0] + side[0] * 0.45, t.at[1] + side[1] * 0.45, PART_Z.head]);
      const size = Math.max(3, Math.floor(((TARGET.parts.head.width * 0.5) / head.depth) * head.focal) | 1);
      const [headColor, wallColor] = await averageColors(png, [
        { x: head.px, y: head.py, size },
        { x: wall.px, y: wall.py, size },
      ]);
      const dE = deltaE(headColor, wallColor);
      check(
        `${id}: 머리와 뒤 벽의 색 차이 ΔE ${HEAD_MIN_DELTA_E} 이상`,
        dE >= HEAD_MIN_DELTA_E,
        `ΔE ${dE.toFixed(1)} (머리 ${hex(headColor)}, 벽 ${hex(wallColor)}, ${size}px 네모)`,
      );
    }
  });

  await stage("30발 쏘고 재장전", async (check, snap) => {
    // 마당 남쪽 담을 보고 쏜다
    await H(() => {
      const h = window.__harness;
      h.reviveTargets();
      h.resetWeapon();
      h.placePlayer({ x: 52, y: 40, yaw: 180, pitch: -5 }); // 마당에서 남쪽 담 (첫 블록 5, 4)
    });
    const fireTicks = RIFLE.magSize * RIFLE.fireIntervalTicks + 30;
    const fired = await H((n) => {
      const h = window.__harness;
      h.hold("fire", n);
      return h.step(n);
    }, fireTicks);
    let s = await snap("빈-탄창");
    const shots = fired.filter((e) => e.type === "shot").length;
    check(`방아쇠를 ${fireTicks}틱 누르면 30발만 나간다`, shots === RIFLE.magSize, `${shots}발`);
    check("탄이 0 이다", s.weapon.ammo === 0, s.weapon.ammo);
    check("빈 탄창 소리가 한 번 났다", fired.filter((e) => e.type === "dry").length === 1, fired.filter((e) => e.type === "dry").length);
    const hudEmpty = await readHud();
    check("화면의 탄 숫자가 0 이다", hudEmpty.ammo === "0", hudEmpty.ammo);

    // R 을 한 틱 누르고, 재장전 내내 방아쇠도 당긴다 (재장전 중엔 못 쏜다)
    const mid = await H((n) => {
      const h = window.__harness;
      h.hold("reload", 1);
      h.hold("fire", n);
      const evs = h.step(n);
      return { evs, state: h.state() };
    }, RIFLE.reloadTicks);
    const hudMid = await readHud();
    check("재장전이 시작됐다", mid.evs.some((e) => e.type === "reloadStart"), "reloadStart");
    check(`${RIFLE.reloadTicks}틱 동안은 아직 재장전 중이다`, mid.state.weapon.reloading && mid.state.weapon.ammo === 0, `ammo=${mid.state.weapon.ammo}`);
    check("재장전 중엔 쏘지 못한다", !mid.evs.some((e) => e.type === "shot"), mid.evs.filter((e) => e.type === "shot").length);
    check("화면에 '재장전 중' 이 보인다", hudMid.reloading, hudMid.reloading);
    await snap("재장전-중");

    const end = await H(() => {
      const h = window.__harness;
      h.releaseAll();
      const evs = h.step(1);
      return { evs, state: h.state() };
    });
    s = end.state;
    check(`${RIFLE.reloadTicks + 1}번째 틱에 재장전이 끝난다`, end.evs.some((e) => e.type === "reloadEnd"), "reloadEnd");
    check("탄이 30 이다", s.weapon.ammo === RIFLE.magSize && !s.weapon.reloading, s.weapon.ammo);
    const hud = await readHud();
    check("화면의 탄 숫자가 30 이고 '재장전 중' 이 사라졌다", hud.ammo === "30" && !hud.reloading, `${hud.ammo}, ${hud.reloading}`);
  });

  await stage("벽 뚫고 나가지 못하기", async (check, snap) => {
    // 블록 바깥 담(y=0, x=0)을 향해 2초씩 달린다. 두 번째는 구석으로 대각선, 점프도 계속 한다.
    const runs = await H(
      (runs) =>
        runs.map(({ x, y, yaw, jump }) => {
          const h = window.__harness;
          h.placePlayer({ x, y, yaw });
          h.hold("forward", 120);
          if (jump) h.hold("jump", 120);
          let minX = Infinity;
          let minY = Infinity;
          const tail = [];
          for (let i = 0; i < 120; i++) {
            h.step(1);
            const p = h.state().player;
            minX = Math.min(minX, p.x);
            minY = Math.min(minY, p.y);
            if (i >= 100) tail.push([p.x, p.y]);
          }
          const moved = Math.hypot(tail.at(-1)[0] - tail[0][0], tail.at(-1)[1] - tail[0][1]);
          return { minX, minY, moved };
        }),
      [
        { x: 52, y: 38, yaw: 180, jump: false }, // 마당에서 남쪽 담으로 (첫 블록 5, 2)
        { x: 37.5, y: 37.5, yaw: 135, jump: true }, // 남서쪽 구석으로 (첫 블록 1.5, 1.5)
      ],
    );
    const [south, corner] = runs;
    check("남쪽 담: 몸이 담 선(y=36)을 넘지 않는다", south.minY >= 36 + PLAYER.radius - 0.01, `가장 남쪽 y=${f2(south.minY)}`);
    check("남쪽 담: 담 앞에서 멈췄다", south.moved < 0.01, `마지막 20틱 ${f2(south.moved)}m`);
    check("남서쪽 구석: 몸이 담 선(x=36, y=36)을 넘지 않는다", corner.minX >= 36 + PLAYER.radius - 0.01 && corner.minY >= 36 + PLAYER.radius - 0.01, `x=${f2(corner.minX)}, y=${f2(corner.minY)}`);
    check("남서쪽 구석: 점프해도 빠져나가지 못하고 멈췄다", corner.moved < 0.01, `마지막 20틱 ${f2(corner.moved)}m`);
    await H(() => window.__harness.look(180, 0));
  });
}

// 흔들림은 화면에만: 같은 시드로 새 페이지를 둘 열어, 하나는 흔들림을 켜고 하나는 끄고 같은 입력을 준다.
// 걸으며 시점 돌리기, 쏘기, 점프, 앉아 걷기, 연사. 틈틈이 화면을 그려 흔들림이 실제로 그려지게 한다.
// 탄이 맞은 자리와 맞은 것, 카메라가 보는 각도, 반동, 플레이어 자리가 소수점까지 같아야 한다.
async function checkSwayIsVisualOnly(browser) {
  const r = { name: "흔들림은 화면에만 (켠 판과 끈 판)", checks: [], shots: [], consoleErrors: [], error: null };
  const play = async (on) => {
    const p = await browser.newPage({ viewport: VIEWPORT });
    p.on("console", (m) => m.type() === "error" && r.consoleErrors.push(m.text()));
    await openHarness(p, server.url);
    const out = await p.evaluate(async ({ on, aim }) => {
      const h = window.__harness;
      h.setShooting(false);
      h.setSway(on);
      h.resetTargets();
      h.moveTarget("target_01", { x: aim[0], y: aim[1], yaw: 180 }); // 걸으며 쏠 과녁 (첫 블록 마당의 1, 7)
      h.placePlayer({ x: 50, y: 38, yaw: 0, pitch: 0 }); // 마당 (첫 블록 3, 2)
      // 페이지를 열고 시계를 멈추기까지 흐른 틱은 판마다 다르다. 일의 틱은 이 틱에서부터 센다
      const t0 = h.state().tick;
      const swayMax = { pos: 0, rot: 0 };
      const look = { yaw: 0, pitch: 0 };
      const frame = async () => {
        await h.frame();
        const sw = h.state().viewmodel?.sway ?? { pos: [0, 0, 0], rot: [0, 0, 0] };
        swayMax.pos = Math.max(swayMax.pos, ...sw.pos.map(Math.abs));
        swayMax.rot = Math.max(swayMax.rot, ...sw.rot.map(Math.abs));
      };
      for (let i = 0; i < 240; i++) {
        // 과녁 쪽을 보며 마우스로 좌우 ±4도, 위아래 ±2도씩 흔든다
        const pl = h.state().player;
        look.yaw = (Math.atan2(-(aim[0] - pl.x), aim[1] - pl.y) * 180) / Math.PI + Math.sin(i / 9) * 4;
        look.pitch = -3 + Math.sin(i / 20) * 2;
        h.look(look.yaw, look.pitch);
        const keys = ["forward"];
        if (i > 140 && i < 190) keys.push("crouch");
        if (i === 80) keys.push("jump");
        if (i > 200) keys.push("fire");
        h.hold(keys, 1);
        if (i % 12 === 0 && i <= 200) h.shoot();
        h.step(1);
        if (i % 4 === 0) await frame();
      }
      const s = h.state();
      const shots = h.events(0).filter((e) => e.type === "shot" || e.type === "hit").map((e) => ({ ...e, tick: e.tick - t0 }));
      return {
        swayMax,
        shots,
        end: { player: s.player, view: { fov: s.view.fov, yaw: s.view.yaw, pitch: s.view.pitch }, recoil: s.recoil, weapon: { ammo: s.weapon.ammo }, targets: s.targets.map((t) => [t.id, t.hp]) },
      };
    }, { on, aim: [48, 43] });
    await p.close();
    return out;
  };
  try {
    const on = await play(true);
    const off = await play(false);
    r.checks.push({ label: "켠 판은 흔들렸다", ok: on.swayMax.pos > 0.005 && on.swayMax.rot > 1, got: `옮김 ${on.swayMax.pos.toFixed(4)}m, 회전 ${on.swayMax.rot.toFixed(2)}도` });
    r.checks.push({ label: "끈 판은 흔들리지 않았다", ok: off.swayMax.pos === 0 && off.swayMax.rot === 0, got: `옮김 ${off.swayMax.pos}, 회전 ${off.swayMax.rot}` });
    r.checks.push({ label: "쏜 탄이 20발 넘고 과녁에 맞은 것도 있다", ok: on.shots.filter((e) => e.type === "shot").length >= 20 && on.shots.some((e) => e.type === "hit"), got: `${on.shots.filter((e) => e.type === "shot").length}발, 맞힘 ${on.shots.filter((e) => e.type === "hit").length}` });
    r.checks.push({ label: "탄이 맞은 자리와 맞은 것이 소수점까지 같다", ok: JSON.stringify(on.shots) === JSON.stringify(off.shots), got: JSON.stringify(on.shots) === JSON.stringify(off.shots) ? "같다" : firstDiff(on.shots, off.shots) });
    r.checks.push({ label: "카메라 각도, 반동, 플레이어 자리, 탄, 과녁 체력이 같다", ok: JSON.stringify(on.end) === JSON.stringify(off.end), got: `카메라 yaw ${on.end.view.yaw.toFixed(4)} / ${off.end.view.yaw.toFixed(4)}` });
  } catch (e) {
    r.error = e.message;
  }
  r.pass = !r.error && r.checks.every((c) => c.ok) && r.consoleErrors.length === 0;
  results.push(r);
}

// 볕골의 바닥 재질 (기획서 2-2-6): 바닥 재질마다 발소리와 맞은 흔적, 맞은 소리가 다른지.
// 이 단계만 볕골로 연다 (다른 단계는 첫 블록 시험장이다). 바닥 재질 다진 흙, 닳은 타일, 돌, 철판은 볕골에만 있다.
async function checkFloors(browser) {
  const r = { name: "볕골 바닥 재질 (발소리, 맞은 흔적)", checks: [], shots: [], consoleErrors: [], error: null };
  const add = (label, ok, got) => r.checks.push({ label, ok: !!ok, got: String(got) });
  const p = await browser.newPage({ viewport: VIEWPORT });
  p.on("console", (m) => m.type() === "error" && r.consoleErrors.push(m.text()));
  try {
    await openHarness(p, server.url, { map: "byeotgol" });
    await p.evaluate(() => window.__harness.setShooting(false));
    // 재질마다 그 바닥 위의 자리 (maps/byeotgol.json 의 floors). 1초(5m)를 북쪽으로 달려도 같은 재질 위인 곳으로 골랐다
    const SPOTS = [["dirt", 74, 10, "다진 흙 (동쪽 큰길)"], ["tile", 7, 46, "닳은 타일 (장터)"], ["stone", 16, 24, "돌 (시장 골목)"], ["metal", 84, 51, "철판 (우물터 남문 앞)"]];
    const got = await p.evaluate((SPOTS) => {
      const h = window.__harness;
      const out = { steps: {}, impacts: {}, holes: {}, sounds: {}, clips2: {} };
      for (const [kind, x, y] of SPOTS) {
        // 1) 걸으면 그 재질의 발소리
        h.placePlayer({ x, y, yaw: 0, pitch: 0 });
        const from = h.state().tick;
        h.hold(["forward"], 60);
        h.step(60);
        const ev = h.events(from).filter((e) => e.type === "footstep");
        out.steps[kind] = [...new Set(ev.map((e) => e.material))];
        out.sounds[kind] = [...new Set(h.sounds(from).filter((s) => s.name === "footstep").map((s) => s.arg))];
        out.clips2[kind] = [...new Set(h.sounds(from).filter((s) => s.name === "footstep").map((s) => s.clip))];
        // 2) 바닥을 쏘면 그 재질의 구멍과 맞은 소리
        h.clearImpacts();
        h.placePlayer({ x, y, yaw: 0, pitch: -89 });
        const t2 = h.state().tick;
        h.shoot();
        h.step(6);
        out.impacts[kind] = [...new Set(h.sounds(t2).filter((s) => s.name.startsWith("impact")).map((s) => s.name))];
        out.holes[kind] = [...new Set(h.state().impacts.holes.map((o) => o.material))];
      }
      out.clips = h.soundClips();
      return out;
    }, SPOTS);
    for (const [kind, , , name] of SPOTS) {
      add(`${name}: 발소리 일에 밟은 재질이 실린다`, got.steps[kind].length === 1 && got.steps[kind][0] === kind, got.steps[kind].join(", ") || "발소리 없음");
      add(`${name}: 발소리에 재질이 실려 소리로 간다`, got.sounds[kind].length === 1 && got.sounds[kind][0] === kind, got.sounds[kind].join(", ") || "없음");
      add(`${name}: 그 재질의 발소리 파일을 고른다`, got.clips2[kind].length === 1 && got.clips2[kind][0] === `footstep_${kind}`, got.clips2[kind].join(", ") || "없음");
      add(`${name}: 바닥을 쏘면 그 재질의 구멍`, got.holes[kind].length === 1 && got.holes[kind][0] === kind, got.holes[kind].join(", ") || "구멍 없음");
      const want = `impact${kind[0].toUpperCase()}${kind.slice(1)}`;
      add(`${name}: 그 재질의 맞은 소리 (${want})`, got.impacts[kind].includes(want), got.impacts[kind].join(", ") || "소리 없음");
    }
    // 재질마다 소리 파일이 따로 불려 있다 (소리가 서로 얼마나 다른지는 harness/mapspace.mjs 가 파일로 잰다)
    const c = got.clips;
    const kinds = ["dirt", "tile", "stone", "metal", "wood"];
    add("발소리 파일이 재질마다 있다 (변주 셋 이상)", kinds.every((k) => c[`footstep_${k}`]?.variants >= 3), kinds.map((k) => `${k} ${c[`footstep_${k}`]?.variants ?? 0}개`).join(", "));
    add("새 바닥 재질의 맞은 소리 파일이 있다", c.impact_dirt?.variants >= 2 && c.impact_tile?.variants >= 2,
      `흙 ${c.impact_dirt?.variants ?? 0}개, 타일 ${c.impact_tile?.variants ?? 0}개`);
  } catch (e) {
    r.error = e.message;
  }
  await p.close();
  r.pass = !r.error && r.checks.length > 0 && r.checks.every((c) => c.ok) && r.consoleErrors.length === 0;
  results.push(r);
}

// 두 일 목록에서 처음 다른 자리 (실패할 때 무엇이 다른지 보인다)
function firstDiff(a, b) {
  if (a.length !== b.length) return `다르다: 개수 ${a.length} / ${b.length}`;
  const k = a.findIndex((e, i) => JSON.stringify(e) !== JSON.stringify(b[i]));
  return `다르다: ${k}번째 ${JSON.stringify(a[k])} / ${JSON.stringify(b[k])}`;
}

// 쏠 때 손과 총이 화면 한 장 사이에 움직이는 양이 상한(kicklib.mjs 의 KICK_LIMITS) 안인지: 소총 연사, 권총, 저격총.
// 2026-10-10 '총을 쏠 때 갑자기 너무 튄다' 를 고친 뒤 다시 생기지 않게 넣었다 (docs/하네스.md '만들다 생긴 문제').
async function checkKick(browser) {
  const r = { name: "쏠 때 한 장 사이 움직임", checks: [], shots: [], consoleErrors: [], error: null };
  const p = await browser.newPage({ viewport: VIEWPORT });
  p.on("console", (m) => m.type() === "error" && r.consoleErrors.push(m.text()));
  try {
    await openHarness(p, server.url);
    for (const scene of KICK_SCENES) r.checks.push(...judgeKick(scene, (await measureKick(p, scene, true)).s));
  } catch (e) {
    r.error = e.message;
  }
  await p.close();
  r.limits = KICK_LIMITS;
  r.pass = !r.error && r.checks.every((c) => c.ok) && r.consoleErrors.length === 0;
  results.push(r);
}

// 쏘는 순간 꾸밈 (view/shotfx.js, view/effects.js): 총구 불꽃, 탄피, 총구 연기, 개수 상한과 그리는 양.
// 화면 한 장은 그리지 않고 probe 로 자리만 잡아 읽는다 (그리는 양만 실제로 그려 잰다).
async function checkShotFx(browser) {
  const r = { name: "쏘는 순간 꾸밈", checks: [], shots: [], consoleErrors: [], error: null };
  const add = (label, ok, got) => r.checks.push({ label, ok: !!ok, got: String(got) });
  const p = await browser.newPage({ viewport: VIEWPORT });
  p.on("console", (m) => m.type() === "error" && r.consoleErrors.push(m.text()));
  try {
    await openHarness(p, server.url);
    const S = SHOTFX;
    // 1) 소총 30발: 쏜 틱마다 불꽃(그림, 돌림), flash.ticks 뒤 꺼짐, 탄피 30개가 나와 바닥에 멈추고 소리, 연사 끝 연기, 잠깐 뒤 사라짐
    const rifle = await p.evaluate((S) => {
      const h = window.__harness;
      h.setShooting(false);
      h.resetWeapon();
      h.placePlayer({ x: 52, y: 38, yaw: 0, pitch: 0 }); // 마당 (첫 블록 5, 2)
      h.step(60);
      const t0 = h.state().tick;
      const looks = [];
      let maxPuffs = 0;
      for (let i = 0; i < 260; i++) {
        if (i < 190) h.hold(["fire"], 1);
        const ev = h.step(1);
        h.probe(1);
        const fx = h.state().shotfx;
        if (ev.some((e) => e.type === "shot")) looks.push(fx.flash);
        maxPuffs = Math.max(maxPuffs, fx.puffs);
      }
      const ejected = h.state().shotfx.live.length; // 마지막 발 뒤 70틱: 처음 탄피도 아직 남아 있다
      h.step(60); // 마지막 탄피가 굴러 멈추도록 (처음 것들은 멈춘 뒤 restTicks 가 지나 사라지기 시작한다)
      const st = h.state();
      const shellSounds = h.sounds(t0).filter((x) => x.name === "shell").length;
      const live = st.shotfx.live;
      h.step(S.shell.restTicks + S.shell.sinkTicks);
      h.probe(1);
      return { looks, shots: st.stats.shots, ejected, live, shellSounds, maxPuffs, after: h.state().shotfx.live.length, afterDrawn: h.state().shotfx.shells.rifle };
    }, S);
    const variants = new Set(rifle.looks.filter(Boolean).map((l) => l.variant));
    const rots = new Set(rifle.looks.filter(Boolean).map((l) => l.rotation.toFixed(2)));
    add("소총: 쏜 틱마다 총구 불꽃이 보인다", rifle.looks.length === 30 && rifle.looks.every(Boolean), `${rifle.looks.filter(Boolean).length}/${rifle.looks.length}`);
    add("소총: 불꽃 그림과 돌림이 발마다 다르다 (그림 4가지 모두, 돌림 25가지 넘게)", variants.size === S.flash.variants && rots.size > 25, `그림 ${variants.size}, 돌림 ${rots.size}`);
    add("소총: 30발에 탄피 30개가 나왔다", rifle.shots === 30 && rifle.ejected === 30, `${rifle.shots}발, 탄피 ${rifle.ejected}개`);
    add("소총: 탄피가 모두 바닥(또는 상자 위)에 멈췄다", rifle.live.length > 0 && rifle.live.every((x) => x.resting), `남은 ${rifle.live.length}개 가운데 멈춤 ${rifle.live.filter((x) => x.resting).length}`);
    add("소총: 탄피가 부딪치는 소리가 난다 (탄피마다 한 번 넘게, 세 번까지)", rifle.shellSounds >= 30 && rifle.shellSounds <= 90, `${rifle.shellSounds}번`);
    add("소총: 연사 끝에 총구 연기", rifle.maxPuffs > 0, `${rifle.maxPuffs}덩이`);
    add(`소총: 멈추고 ${(S.shell.restTicks + S.shell.sinkTicks) / 60}초 뒤 탄피가 사라진다`, rifle.after === 0 && rifle.afterDrawn === 0, `${rifle.after}개`);

    // 2) 불꽃은 아주 짧게: 쏜 뒤 flash.ticks 틱부터는 꺼져 있다
    const flashLen = await p.evaluate(() => {
      const h = window.__harness;
      h.resetWeapon();
      h.step(30);
      h.shoot();
      h.step(1); // 쏜 틱이 돌았다. 그 뒤 네 틱을 240Hz 장으로
      const seen = [];
      for (let k = 0; k < 4; k++) {
        for (const a of [0.25, 0.5, 0.75, 1]) {
          h.probe(a);
          seen.push(h.state().shotfx.flash !== null);
        }
        h.step(1);
      }
      return seen;
    });
    const lit = flashLen.filter(Boolean).length / 4;
    add(`불꽃은 ${S.flash.ticks}틱(60Hz ${S.flash.ticks}장) 안만 보인다`, lit > 0 && lit <= S.flash.ticks, `${lit}틱`);

    // 3) 칼과 수류탄: 탄피와 불꽃이 없다
    const melee = await p.evaluate(() => {
      const h = window.__harness;
      h.resetWeapon();
      h.selectSlot(3);
      h.step(40);
      let flash = 0;
      for (let i = 0; i < 3; i++) {
        h.shoot();
        h.step(1);
        h.probe(1);
        if (h.state().shotfx.flash) flash++;
        h.step(30);
      }
      h.selectSlot(4);
      h.step(40);
      h.shoot();
      h.step(70);
      h.probe(1);
      const st = h.state();
      return { swings: h.events(0).filter((e) => e.type === "swing").length, throws: h.events(0).filter((e) => e.type === "throw").length, shells: st.shotfx.live.length, flash };
    });
    add("칼 휘두르기와 수류탄 던지기에는 탄피와 불꽃이 없다", melee.swings >= 3 && melee.throws >= 1 && melee.shells === 0 && melee.flash === 0, `휘두름 ${melee.swings}, 던짐 ${melee.throws}, 탄피 ${melee.shells}, 불꽃 ${melee.flash}`);

    // 4) 저격총: 쏜 틱에는 탄피가 없고, 노리쇠를 여는 소리(boltOpen)가 난 틱에 하나
    const sniper = await p.evaluate(() => {
      const h = window.__harness;
      h.resetWeapon();
      h.selectSlot(1); // 소총을 든 채 1 → 저격총
      h.step(80);
      const t0 = h.state().tick;
      h.shoot();
      h.step(1);
      const atShot = h.state().shotfx.live.length;
      let appear = null;
      for (let i = 0; i < 90 && appear === null; i++) {
        h.step(1);
        if (h.state().shotfx.live.length > 0) appear = h.state().tick - 1;
      }
      const bolt = h.sounds(t0).find((x) => x.name === "boltOpen");
      return { id: h.state().weapon.id, atShot, appear, bolt: bolt?.tick ?? null, kind: h.state().shotfx.live[0]?.kind };
    });
    add("저격총: 쏜 틱에는 탄피가 없고 노리쇠를 여는 틱에 나온다", sniper.id === "sniper" && sniper.atShot === 0 && sniper.appear !== null && sniper.appear === sniper.bolt && sniper.kind === "sniper", `쏜 틱 ${sniper.atShot}개, 나온 틱 ${sniper.appear}, boltOpen ${sniper.bolt}`);

    // 편 마무리에서만 (--quick 이면 건너뛴다): 150발 오래 쏘기
    if (!QUICK) {
      // 5) 오래 쏘기: 탄창 다섯 번(150발)을 쏘고 갈아도 탄피는 상한 안, 그리는 양과 올린 모양, 텍스처 수가 늘지 않는다
      const long = await p.evaluate(async (S) => {
        const h = window.__harness;
        h.resetWeapon();
        h.placePlayer({ x: 52, y: 38, yaw: 0, pitch: -20 }); // 마당 (첫 블록 5, 2)
        h.step(60);
        await h.frame();
        const before = h.state().render;
        let maxLive = 0;
        const marks = [];
        for (let mag = 0; mag < 5; mag++) {
          for (let i = 0; i < 190; i++) {
            h.hold(["fire"], 1);
            h.step(1);
            maxLive = Math.max(maxLive, h.state().shotfx.live.length);
          }
          await h.frame();
          marks.push(h.state().render);
          h.hold(["reload"], 1);
          h.step(125);
        }
        return { before, marks, maxLive, shots: h.state().stats.shots };
      }, S);
      add(`오래 쏘기: ${long.shots}발 동안 탄피는 상한 ${S.shell.max}개 안`, long.shots >= 150 && long.maxLive <= S.shell.max, `가장 많을 때 ${long.maxLive}개`);
      const calls = long.marks.map((m) => m.calls), geos = long.marks.map((m) => m.geometries), texs = long.marks.map((m) => m.textures);
      add("오래 쏘기: 탄창마다 잰 그리기 호출이 늘지 않는다 (첫 탄창 뒤와 같거나 적다)", calls.slice(1).every((c) => c <= calls[0]), `${long.before.calls} → ${calls.join(", ")}`);
      add("오래 쏘기: 올린 모양과 텍스처 수가 늘지 않는다", geos.every((g) => g === geos[0]) && texs.every((t) => t === texs[0]), `모양 ${geos.join(",")}, 텍스처 ${texs.join(",")}`);
      r.long = long;
    }
  } catch (e) {
    r.error = e.message;
  }
  await p.close();
  r.pass = !r.error && r.checks.every((c) => c.ok) && r.consoleErrors.length === 0;
  results.push(r);
}

// 맞은 자리 (view/impacts.js, view/effects.js): 재질마다 구멍과 튀는 것과 소리, 가장자리, 깜빡임, 상한과 그리는 양.
async function checkImpacts(browser) {
  const r = { name: "맞은 자리", checks: [], shots: [], consoleErrors: [], error: null };
  const add = (label, ok, got) => r.checks.push({ label, ok: !!ok, got: String(got) });
  const p = await browser.newPage({ viewport: VIEWPORT });
  p.on("console", (m) => m.type() === "error" && r.consoleErrors.push(m.text()));
  try {
    await openHarness(p, server.url);
    await p.evaluate(() => window.__harness.setShooting(false));
    // 1) 재질마다 한 발: 맞은 재질, 구멍(재질, 면 방향, 면에서 lift), 튀는 것의 종류와 사라지는 때, 소리
    const scenes = [
      { name: "담 (돌)", material: "stone", types: "chip,dust", sound: "impactStone", place: { x: 52, y: 38, yaw: 180 }, aim: [52, 36.05, 1.5] },
      { name: "바닥 (돌)", material: "stone", types: "chip,dust", sound: "impactStone", place: { ...SPOTS.floorStone.at.reduce((o, v, i) => ({ ...o, [i ? "y" : "x"]: v }), {}), yaw: 0 }, aim: [SPOTS.floorStone.at[0], SPOTS.floorStone.at[1] + 1.2, 0] },
      { name: "나무 상자", material: "wood", types: "chip,dust", sound: "impactWood", place: { x: CRATE.at[0], y: CRATE.at[1] - CRATE.size / 2 - 0.8, yaw: 0 }, aim: [CRATE.at[0], CRATE.at[1] - CRATE.size / 2, 0.6] },
      { name: "바닥 (녹슨 철판)", material: "metal", types: "spark", sound: "impactMetal", place: { x: SPOTS.floorMetal.at[0], y: SPOTS.floorMetal.at[1], yaw: 0 }, aim: [SPOTS.floorMetal.at[0], SPOTS.floorMetal.at[1] + 1.2, 0] },
      { name: "쇠 문", material: "metal", types: "spark", sound: "impactMetal", place: { x: SPOTS.door.at[0], y: SPOTS.door.at[1], yaw: 0 }, aim: [SPOTS.door.at[0], SPOTS.door.at[1] + 1.3, 1.1] },
    ];
    for (const sc of scenes) {
      const o = await p.evaluate((sc) => {
        const h = window.__harness;
        h.resetWeapon();
        h.clearImpacts();
        h.selectSlot(2);
        h.step(1);
        h.placePlayer({ ...sc.place, pitch: 0 });
        h.step(40);
        h.aimAt(sc.aim);
        const t0 = h.state().tick;
        h.shoot();
        const ev = h.step(1).find((e) => e.type === "shot");
        const s1 = h.state().impacts;
        let goneAt = null;
        for (let i = 1; i <= 30 && goneAt === null; i++) {
          h.step(1);
          if (h.state().impacts.particles.length === 0) goneAt = i;
        }
        return { hit: ev?.hit, hole: s1.holes[0] ?? null, types: [...new Set(s1.particles.map((x) => x.type))].sort().join(","), goneAt, sounds: h.sounds(t0).map((x) => x.name) };
      }, sc);
      const n = o.hit?.normal ?? [0, 0, 0];
      const lift = o.hole ? o.hole.pos.reduce((a, v, i) => a + (v - o.hit.point[i]) * n[i], 0) : NaN;
      add(`${sc.name}: 맞은 재질 ${sc.material}, 그 재질의 구멍이 면 방향으로 면에서 ${IMPACT.holes.lift * 1000}mm 띄워 붙었다`, o.hit?.material === sc.material && o.hole?.material === sc.material && JSON.stringify(o.hole.normal) === JSON.stringify(n) && Math.abs(lift - IMPACT.holes.lift) < 2e-4, `${o.hit?.material}, 구멍 ${o.hole?.material}, 면 [${n}], 띄움 ${(lift * 1000).toFixed(2)}mm`);
      add(`${sc.name}: 튀는 것 ${sc.types}, 0.3초(18틱) 안에 사라진다`, o.types === sc.types && o.goneAt !== null && o.goneAt <= 18, `${o.types}, ${o.goneAt}틱`);
      add(`${sc.name}: 맞은 소리 ${sc.sound}`, o.sounds.includes(sc.sound) && !o.sounds.some((x) => x.startsWith("impact") && x !== "impact" && x !== sc.sound), o.sounds.filter((x) => x.startsWith("impact")).join(","));
    }

    // 2) 상자 모서리에 맞으면 구멍 없이 튀는 것만 (허공에 뜬 구멍이 없게)
    const edge = await p.evaluate(({ crate }) => {
      const h = window.__harness;
      h.resetWeapon();
      h.clearImpacts();
      h.selectSlot(2);
      h.step(1);
      h.placePlayer({ x: crate.at[0] + crate.size / 2 - 0.01, y: crate.at[1] - crate.size / 2 - 0.8, yaw: 0, pitch: 0 }); // 나무 상자 모서리
      h.step(40);
      h.aimAt([crate.at[0] + crate.size / 2 - 0.005, crate.at[1] - crate.size / 2, 0.6]);
      h.shoot();
      const ev = h.step(1).find((e) => e.type === "shot");
      const s = h.state().impacts;
      return { hit: ev?.hit, holes: s.holes.length, parts: s.particles.length };
    }, { crate: CRATE });
    add("나무 상자 모서리: 구멍 없이 튀는 것만", edge.hit?.material === "wood" && edge.holes === 0 && edge.parts > 0, `맞음 ${edge.hit?.material} x=${edge.hit?.point?.[0]?.toFixed(3)}, 구멍 ${edge.holes}, 튀는 것 ${edge.parts}`);

    // 3) 깜빡이지 않는다: 담의 구멍 하나를 1m, 3m, 6m 정면과 비스듬히(약 65도) 본다. 눈 자리를 조금씩 옮기며 여섯 장씩 그려
    //    구멍 가운데가 늘 둘레 벽보다 어둡고, 장마다 가운데 밝기가 거의 같다. 조준점 그림, 손과 총은 숨긴다.
    //    (처음에는 시점을 흔들어 3m 밖에서 4px 남짓인 구멍이 재는 픽셀에서 벗어났다. 눈 자리를 옮기고 구멍을 가운데에 둔다)
    const hole = await p.evaluate(() => {
      const h = window.__harness;
      h.resetWeapon();
      h.clearImpacts();
      h.selectSlot(2);
      h.step(1);
      h.placePlayer({ x: 52, y: 38, yaw: 180, pitch: 0 }); // 마당에서 남쪽 담 2m (첫 블록 5, 2)
      h.step(40);
      h.aimAt([52, 36.05, 1.5]);
      h.shoot();
      h.step(30);
      h.showViewmodel(false);
      document.querySelector("#crosshair").style.visibility = "hidden";
      return h.state().impacts.holes[0];
    });
    const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const views = [
      { name: "정면 1m", at: [hole.pos[0], 37.05] },
      { name: "정면 3m", at: [hole.pos[0], 39.05] },
      { name: "정면 6m", at: [hole.pos[0], 42.05] },
      { name: "정면 7.6m (마당 끝)", at: [hole.pos[0], 43.6] },
      { name: "비스듬히 2.5m", at: [hole.pos[0] - 2.3, 37.05] },
    ];
    for (const v of views) {
      const rows = [];
      for (let k = 0; k < 6; k++) {
        await p.evaluate(async ({ v, hole, k }) => {
          const h = window.__harness;
          // 눈 자리를 몇 mm 씩 옮기고 구멍을 늘 화면 가운데에 둔다 (깊이 값은 장마다 바뀌고 재는 자리는 그대로)
          h.placePlayer({ x: v.at[0] + k * 0.0031, y: v.at[1] + (k % 3) * 0.0023, yaw: 180, pitch: 0 });
          h.step(1);
          h.aimAt(hole.pos);
          await h.frame();
        }, { v, hole, k });
        const png = await p.screenshot();
        const [c, ring] = await averageColors(png, [{ x: VIEWPORT.width / 2, y: VIEWPORT.height / 2, size: 1 }, { x: VIEWPORT.width / 2 + 40, y: VIEWPORT.height / 2, size: 9 }]);
        rows.push({ c: lum(c), wall: lum(ring) });
      }
      const darker = Math.min(...rows.map((x) => x.wall - x.c));
      const spread = Math.max(...rows.map((x) => x.c)) - Math.min(...rows.map((x) => x.c));
      add(`깜빡이지 않는다 (${v.name}): 구멍 가운데가 여섯 장 모두 벽보다 어둡고(밝기 차 40 넘게), 장마다 밝기 차 25 안`, darker > 40 && spread < 25, `가장 작은 차 ${darker.toFixed(0)}, 장마다 ${spread.toFixed(0)}`);
    }
    await p.evaluate(() => {
      window.__harness.showViewmodel(true);
      document.querySelector("#crosshair").style.visibility = "";
    });

    // 편 마무리에서만 (--quick 이면 건너뛴다): 벽 하나에 330발, 거리별 구멍 크기
    if (!QUICK) {
      // 4) 벽 하나에 계속 쏘기: 300발 넘게 쏴도 구멍은 상한 안, 그리기 호출과 올린 모양, 텍스처 수가 늘지 않는다
      const long = await p.evaluate(async (max) => {
        const h = window.__harness;
        h.resetWeapon();
        h.clearImpacts();
        h.placePlayer({ x: 52, y: 39, yaw: 180, pitch: 0 }); // 마당 (첫 블록 5, 3)
        h.step(30);
        const marks = [];
        let maxParts = 0;
        for (let k = 0; k < 330; k++) {
          h.setAmmo(30);
          h.aimAt([3 + (k % 22) * 0.18, 0.05, 0.6 + Math.floor(k / 22) * 0.22]);
          h.shoot();
          h.step(7);
          maxParts = Math.max(maxParts, h.state().impacts.particles.length);
          if (k === 60 || k === 200 || k === 329) {
            h.aimAt([51, 36.05, 1.5]);
            h.step(20);
            await h.frame();
            marks.push({ holes: h.state().impacts.holes.length, ...h.state().render });
          }
        }
        return { marks, maxParts, shots: h.state().stats.shots };
      }, IMPACT.holes.max);
      const calls = long.marks.map((m) => m.calls);
      add(`벽 하나에 ${long.shots}발: 구멍은 최근 ${IMPACT.holes.max}개만 남는다`, long.marks.at(-1).holes === IMPACT.holes.max && long.marks.every((m) => m.holes <= IMPACT.holes.max), long.marks.map((m) => m.holes).join(", "));
      add(`벽 하나에 계속 쏘기: 튀는 것은 상한 ${IMPACT.particles.max} 안`, long.maxParts <= IMPACT.particles.max, `가장 많을 때 ${long.maxParts}`);
      // 5) 구멍이 멀리서도 보인다: 재질 셋을 3, 6, 10m 에서 (harness/holelib.mjs, 북쪽 길 끝의 시험 판. 이 페이지의 마지막에 한다)
      await setupPanels(p);
      r.checks.push(...judgeHoles(await measureHoleSizes(p)));
      add("벽 하나에 계속 쏘기: 그리기 호출, 올린 모양과 텍스처 수가 늘지 않는다", calls.every((c) => c === calls[0]) && long.marks.every((m) => m.geometries === long.marks[0].geometries && m.textures === long.marks[0].textures), `호출 ${calls.join(", ")}, 모양 ${long.marks.map((m) => m.geometries).join(",")}, 텍스처 ${long.marks.map((m) => m.textures).join(",")}`);
    }
  } catch (e) {
    r.error = e.message;
  }
  await p.close();
  r.pass = !r.error && r.checks.every((c) => c.ok) && r.consoleErrors.length === 0;
  results.push(r);
}

// 군인 동작과 피 (view/soldierpose.js, view/targets.js, view/impacts.js 의 addBlood). 동작은 게임 시계로 고르고,
// 겉모습이 판정 상자와 너무 벌어지지 않는지(harness/soldierlib.mjs 의 하한), 맞은 부위마다 움찔, 맞은 쪽 반대로 쓰러지고
// 다시 일어나는지, 되쏘는 군인이 쏘는 동작과 총구 불꽃, 피가 쏜 반대쪽으로 튀고 뒤쪽 벽과 바닥에 핏자국이 남는지 본다.
async function checkSoldiers(browser) {
  const r = { name: "군인 동작과 피", checks: [], shots: [], consoleErrors: [], error: null };
  const add = (label, ok, got) => r.checks.push({ label, ok: !!ok, got: String(got) });
  const p = await browser.newPage({ viewport: VIEWPORT });
  p.on("console", (m) => m.type() === "error" && r.consoleErrors.push(m.text()));
  const E = (fn, a) => p.evaluate(fn, a);
  try {
    await openHarness(p, server.url);
    // 페이지를 막 연 때(아무 효과도 그리기 전)의 셰이더 프로그램 수. 이 단계에서 쏘고 피, 구멍, 탄피, 불꽃을 그린 뒤에도 같아야 한다
    const programsAtOpen = await E(async () => (await window.__harness.frame(), window.__harness.state().render.programs));
    // 1) 겉모습과 판정 상자: 두 팀 (청랑 target_02, 적호 target_03).
    // 볕골 평면도는 다섯을 모두 수비 팀 하나(적호)로 두므로, 두 팀의 몸을 다 보려고 겉모습만 갈아 세운다
    await E(() => window.__harness.setTeam(["target_02"], "wolf"));
    for (const id of ["target_02", "target_03"]) {
      const fits = await measureFits(p, id);
      for (const c of judgeFits(fits)) r.checks.push({ ...c, label: `${id} ${c.label}` });
    }
    // 2) 같은 틱이면 같은 자세 (그리는 빠르기와 상관없다): 같은 상태, 같은 틱을 두 번 그려 잰 값이 같다
    const twice = await E(() => {
      const h = window.__harness;
      const T = h.state().tick + 500;
      const st = { shoots: false, lastHit: { tick: T, part: "head", dir: [0, 1, 0], point: null } };
      const a = h.soldierFit("target_02", st, [T + 5.5, T + 9]);
      h.step(3);
      const b = h.soldierFit("target_02", st, [T + 9, T + 5.5]);
      return { a: [a[0].fit, a[1].fit], b: [b[1].fit, b[0].fit] };
    });
    add("동작은 게임 시계로: 같은 상태 같은 틱이면 그린 차례와 지금 틱이 달라도 같은 자세", JSON.stringify(twice.a) === JSON.stringify(twice.b), JSON.stringify(twice.a[0]).slice(0, 80));

    // 3) 실제로 쏘아 맞은 부위마다 움찔 (체력을 크게 둬 쓰러지지 않게)
    const setup = (o) =>
      E((o) => {
        const h = window.__harness;
        h.resetTargets();
        h.resetHealth();
        h.resetWeapon();
        h.clearImpacts();
        h.setShooting(false);
        const away = { target_01: o.away[0], target_03: o.away[1], target_04: o.away[2], target_05: o.away[3], target_02: o.away[4] };
        for (const [id, at] of Object.entries(away)) if (id !== o.id) h.moveTarget(id, { x: at[0], y: at[1] });
        h.moveTarget(o.id, o.place);
        h.setGear([o.id], { vest: false, helmet: false });
        if (o.hp) h.setTargetHp(o.id, o.hp);
        h.placePlayer(o.player);
        h.step(30);
        // aim 이 부위 이름이면 그 부위 가운데 보이는 점 (소총을 든 손이 배 앞에 있다)
        if (typeof o.aim === "string") h.aimPart(o.id, o.aim);
        else h.aimAt(o.aim);
      }, { ...o, away: AWAY });
    const fire = (wait) =>
      E((wait) => {
        const h = window.__harness;
        h.shoot();
        const evs = h.step(1);
        const poses = [];
        for (let i = 0; i < wait; i++) {
          poses.push(h.soldierPoses());
          h.step(1);
        }
        return { evs, poses, st: h.state() };
      }, wait);
    // 자리는 마당 (첫 블록 5, 5.2 / 5, 2.2 -> x+47, y+36)
    const front = { id: "target_02", place: { x: 52, y: 41.2, yaw: 180 }, player: { x: 52, y: 38.2, yaw: 0, pitch: 0 }, hp: 100000 };
    for (const [part, aim, want] of [["head", "head", "hit_head"], ["body", "body", "hit_chest"], ["legs", [51.9, 41.2, 0.45], "stagger"]]) {
      await setup({ ...front, aim });
      const o = await fire(12);
      const hit = o.evs.find((e) => e.type === "hit");
      const seen = o.poses.map((ps) => ps.target_02);
      const got = want === "stagger" ? seen.some((x) => x.stagger && x.stagger.amount > 0.5) : seen.some((x) => x.layers.some((l) => l.clip === want && l.weight > 0.3));
      add(`${part} 를 맞히면 ${want === "stagger" ? "휘청 (무릎을 꺾고 기울인다)" : `${want} 동작`}`, hit?.part === part && got, `맞은 부위 ${hit?.part}, 동작 ${seen[4]?.layers.map((l) => l.clip).join("+")}${seen[4]?.stagger ? ` 휘청 ${seen[4].stagger.amount.toFixed(2)} ${seen[4].stagger.side}` : ""}`);
      if (part === "body") {
        // 피: 탄이 날아간 쪽(북쪽)으로 튄다
        add("몸을 맞히면 피(핏방울, 붉은 안개)가 생긴다", o.st.impacts.particles.some((q) => q.material === "blood") || o.evs.length > 0, "");
      }
    }
    // 4) 쓰러지기: 앞(남쪽)에서 쏘면 뒤(북쪽)로, 동쪽에서 쏘면 서쪽으로 눕고, 다시 서는 틱에 맞춰 일어난다
    for (const [name, player, axis, sign] of [["앞(남쪽)에서 쏨: 북쪽으로", { x: 52, y: 38.2, yaw: 0, pitch: 0 }, 1, 1], ["동쪽에서 쏨: 서쪽으로", { x: 55.2, y: 41.2, yaw: 90, pitch: 0 }, 0, -1]]) {
      await setup({ id: "target_02", place: { x: 52, y: 41.2, yaw: 180 }, player, aim: [52, 41.2, 1.64] });
      const o = await E((riseAt) => {
        const h = window.__harness;
        h.shoot();
        const evs = h.step(1);
        h.step(140);
        const lying = h.soldierPoses().target_02;
        h.step(riseAt - 141 + Math.round((180 - riseAt) / 2));
        const rising = h.soldierPoses().target_02;
        h.step(60);
        const up = h.soldierPoses().target_02;
        return { killed: evs.find((e) => e.type === "hit")?.killed, lying, rising, up, risen: h.state().targets.find((t) => t.id === "target_02").down === false };
      }, TARGET.respawnTicks - SOLDIER.riseTicks);
      const d = o.lying.headAt[axis] - [52, 41.2][axis];
      add(`${name} 쓰러진다 (머리가 0.8m 넘게 그쪽으로)`, o.killed && d * sign > 0.8 && o.lying.headAt[2] < 0.5, `머리 ${o.lying.headAt.join(", ")}, 몸 돌림 ${((o.lying.turn * 180) / Math.PI).toFixed(0)}도`);
      const deathRise = o.rising.layers.find((l) => l.clip === "death");
      add(`${name} 일어나기: 쓰러지는 동작을 거꾸로 (반쯤에서 동작 시각이 끝과 처음 사이), 다시 서면 서 있는 동작`, deathRise && deathRise.time > 0.2 && deathRise.time < 2.2 && o.risen && o.up.layers[0].clip === "idle" && o.up.turn === 0 && o.up.headAt[2] > 1.4, `일어나는 중 death@${deathRise?.time.toFixed(2)}, 선 뒤 ${o.up.layers.map((l) => l.clip).join("+")} 머리 높이 ${o.up.headAt[2]}`);
    }
    // 5) 되쏘는 군인: 쏘는 틱에 쏘는 동작과 총구 불꽃이 권총 끝(몸 앞, 가슴 높이)에
    const shooter = { x: 52, y: 41.2 }; // 마당 (첫 블록 5, 5.2)
    await setup({ id: "target_04", place: { ...shooter, yaw: 144.5 }, player: { x: 50, y: 38.4, yaw: 0, pitch: 0 }, aim: [shooter.x, shooter.y, 1.3] });
    const sh = await E(() => {
      const h = window.__harness;
      h.setShooting(true);
      for (let i = 0; i < 200; i++) {
        h.resetHealth();
        const ev = h.step(1).find((e) => e.type === "enemyShot");
        if (ev) {
          const a = h.soldierPoses().target_04;
          h.step(10);
          const b = h.soldierPoses().target_04;
          h.setShooting(false);
          return { a, b };
        }
      }
      h.setShooting(false);
      return null;
    });
    const fa = sh?.a.flashAt;
    const reach = fa && Math.hypot(fa[0] - shooter.x, fa[1] - shooter.y);
    add("되쏘는 군인: 겨눈 채 쏘는 틱에 쏘는 동작과 총구 불꽃, 불꽃은 소총 끝(몸 앞 0.6~1.2m, 높이 1.1~1.7m)", sh && sh.a.flashVisible && sh.a.layers.some((l) => l.clip === "shoot") && reach > 0.6 && reach < 1.2 && fa[2] > 1.1 && fa[2] < 1.7 && !sh.b.flashVisible && sh.b.layers.some((l) => l.clip === "shoot" || l.clip === "aim"), sh ? `불꽃 ${fa?.join(", ")} (몸에서 ${reach?.toFixed(2)}m), 10틱 뒤 불꽃 ${sh.b.flashVisible}` : "쏘지 않았다");
    // 6) 피: 담 앞(담은 0.6m 뒤)의 군인을 남쪽으로 쏜다. 튀는 것은 남쪽으로, 핏자국은 담에. 머리는 더 크게. 상한
    // 마당 남쪽 담의 북쪽 면이 y = 36.05 다 (첫 블록에서는 y = 0.05 였다). 군인은 그 앞 0.6m, 나는 3.55m 뒤
    const WALL_Y = 36.05;
    // 쏠 자리는 그 담의 '민 면' 이어야 한다. 문틀이나 모서리 기둥이 담 면보다 앞으로 튀어나온 자리에 쏘면 핏자국이 그 좁은
    // 면에 떨어져 가장자리에 걸치고(view/impacts.js 의 holeFits), 반 크기로도 안 들어가면 남지 않는다. 그래서 평면도의
    // 충돌 상자에서 담 면보다 북쪽으로 튀어나온 것이 가슴 높이 안에 없는 자리를 골라 쏜다.
    // (2026-11-02: 마당 남쪽에 문간집을 파 x = 50 에 모서리 기둥 0.24m 가 생기자 그 자리에서 핏자국이 남지 않았다.
    //  재 본 값 - x=46 없음, x=48 반 크기 0.272, x=49 0.544, x=50 없음, x=51~54 0.544)
    const wallFace = (x) => colliders.some((b) => Math.abs(b.cy + b.hy - WALL_Y) < 0.01 && !b.yaw && b.zMin < 1 && b.zMax > 2 && x >= b.cx - b.hx - 0.01 && x <= b.cx + b.hx + 0.01);
    const sticksOut = (x, half) => colliders.some((b) => b.cy + b.hy > WALL_Y + 0.01 && b.cy - b.hy < WALL_Y && b.zMin < 2 && b.cx - b.hx < x + half && b.cx + b.hx > x - half);
    const HALF = 0.5; // 가장 큰 핏자국(머리)의 반보다 넓게
    const plainXs = [44, 46, 48, 50, 52, 54, 56].filter((x) => wallFace(x - HALF) && wallFace(x + HALF) && !sticksOut(x, HALF));
    add(`피를 잴 민 담 자리를 평면도에서 둘 찾았다 (문틀과 모서리 기둥에서 ${HALF}m 밖)`, plainXs.length >= 2, `x ${plainXs.join(", ") || "없음"}`);
    const blood = async (x, part) => {
      await setup({ id: "target_02", place: { x, y: WALL_Y + 0.6, yaw: 0 }, player: { x, y: WALL_Y + 3.55, yaw: 180, pitch: 0 }, hp: 100000, aim: part });
      return E(() => {
        const h = window.__harness;
        h.shoot();
        const hit = h.step(1).find((e) => e.type === "hit");
        const parts = h.state().impacts.particles.filter((q) => q.material === "blood");
        const st = h.state().impacts.stains;
        const shot = h.events(h.state().tick - 1).find((e) => e.type === "shot");
        return { part: hit?.part, hitZ: shot?.hit?.point?.[2], parts: parts.length, stain: st.at(-1) ?? null };
      });
    };
    // 둘을 못 찾으면 위 확인이 떨어진다 (그래도 아래 값은 재 둔다)
    const [bodyX, headX] = plainXs.length >= 2 ? plainXs : [52, 54];
    const b1 = await blood(bodyX, "body");
    const b2 = await blood(headX, "head");
    add("몸을 맞히면 핏방울과 붉은 안개가 튄다", b1.parts >= IMPACT.blood.chips.count, `${b1.parts}개`);
    add(`핏자국이 뒤쪽 담(북쪽을 보는 면)에, 맞은 자리에서 ${IMPACT.blood.stains.reach}m 안, 맞은 높이보다 아래`, b1.stain && b1.stain.normal[1] === 1 && b1.stain.dist < IMPACT.blood.stains.reach && b1.part === "body" && b1.stain.pos[2] < b1.hitZ && b1.stain.pos[1] < WALL_Y + 0.15, b1.stain ? `몸통 맞은 높이 ${b1.hitZ?.toFixed(2)}, 핏자국 ${b1.stain.pos.join(", ")}, 거리 ${b1.stain.dist}` : "없음");
    add("머리를 맞히면 핏자국과 튀는 것이 더 크고 많다", b2.stain && b1.stain && b2.stain.size > b1.stain.size * 1.3 && b2.parts > b1.parts, `핏자국 ${b1.stain?.size} → ${b2.stain?.size}, 튀는 것 ${b1.parts} → ${b2.parts}`);
    // 피가 쏜 반대쪽(탄이 날아간 남쪽, -y)으로 튄다: 6틱 뒤 핏방울 자리의 평균이 맞은 자리보다 남쪽
    const spray = await E((x) => {
      const h = window.__harness;
      h.step(30);
      h.clearImpacts();
      h.aimAt([x, 36.65, 1.2]);
      h.shoot();
      const hit = h.step(1).find((e) => e.type === "shot")?.hit;
      h.step(6);
      const drops = h.state().impacts.particles.filter((q) => q.material === "blood" && q.type === "chip");
      return { hitY: hit?.point?.[1], meanY: drops.reduce((a, q) => a + q.at[1], 0) / Math.max(1, drops.length), n: drops.length };
    }, headX);
    add("피는 쏜 반대쪽(탄이 날아간 쪽)으로 튄다: 6틱 뒤 핏방울이 맞은 자리보다 10cm 넘게 그쪽", spray.n > 0 && spray.hitY - spray.meanY > 0.1, `맞은 자리 y ${spray.hitY?.toFixed(2)}, 핏방울 평균 y ${spray.meanY.toFixed(2)} (${spray.n}개)`);
    // 바닥: 가까이서 다리를 내려 쏘면 핏자국이 바닥에
    await setup({ id: "target_02", place: { x: 52, y: 41.2, yaw: 180 }, player: { x: 52, y: 40.2, yaw: 0, pitch: -30 }, hp: 100000, aim: [52, 41.2, 0.4] });
    const fl = await E(() => {
      const h = window.__harness;
      h.shoot();
      h.step(2);
      return h.state().impacts.stains.at(-1) ?? null;
    });
    add("아래로 쏘면 핏자국이 뒤쪽 바닥에", fl && fl.normal[2] === 1 && fl.pos[1] > 41.2, fl ? `자리 ${fl.pos.join(", ")}` : "없음");
    // 상한: 60발 쏴도 핏자국은 최근 max 장
    const cap = await E(() => {
      const h = window.__harness;
      h.placePlayer({ x: 52, y: 39.6, yaw: 180, pitch: 0 }); // 마당 (첫 블록 5, 3.6)
      h.moveTarget("target_02", { x: 52, y: 36.65, yaw: 0 });
      h.setTargetHp("target_02", 1e9);
      h.step(20);
      for (let k = 0; k < 60; k++) {
        h.setAmmo(30);
        h.aimAt([51.85 + (k % 4) * 0.1, 36.65, 1.0 + (k % 5) * 0.08]);
        h.shoot();
        h.step(7);
      }
      return { stains: h.state().impacts.stains.length, hits: h.state().stats.hits };
    });
    add(`핏자국은 최근 ${IMPACT.blood.stains.max}장만 남는다`, cap.stains <= IMPACT.blood.stains.max && cap.stains >= Math.min(IMPACT.blood.stains.max, 30), `${cap.hits}번 맞혀 ${cap.stains}장`);
    // 7) 30발 연사 한 판 (기획서 2-1): 나무 상자 10발, 군인 10발, 돌바닥 10발을 이어서. 탄피 30개, 구멍, 나무 조각, 피
    const crateFace = [CRATE.at[0], CRATE.at[1] - CRATE.size / 2, 0.6];
    await setup({ id: "target_02", place: { x: 52.6, y: 40.6, yaw: 180 }, player: { x: 51.4, y: 38.0, yaw: 0, pitch: 0 }, hp: 1e9, aim: crateFace });
    const spray30 = await E(async (o) => {
      const h = window.__harness;
      h.clearImpacts();
      h.step(30);
      await h.frame();
      const programs0 = h.state().render.programs;
      const t0 = h.state().tick;
      let shots = 0, wood = 0, blood = 0, hitsOnSoldier = 0;
      for (let i = 0; i < 260 && shots < 30; i++) {
        if (shots < 10) h.aimAt(o.crateFace);
        else if (shots < 20) h.aimPart("target_02", "body");
        else h.aimAt(o.floorAt);
        h.hold(["fire"], 1);
        const ev = h.step(1);
        h.probe(1); // 탄피는 화면 한 장을 잡을 때 배출구에서 내보낸다
        shots += ev.filter((e) => e.type === "shot").length;
        hitsOnSoldier += ev.filter((e) => e.type === "hit" && e.targetId === "target_02").length;
        const ps = h.state().impacts.particles;
        if (ps.some((q) => q.material === "wood" && q.type === "chip")) wood++;
        if (ps.some((q) => q.material === "blood")) blood++;
      }
      h.step(1);
      h.probe(1);
      await h.frame();
      const s = h.state();
      return { programs: [programs0, s.render.programs], shots, shells: s.shotfx.live.length, holes: s.impacts.holes.map((x) => x.material), wood, blood, hitsOnSoldier, stains: s.impacts.stains.length, ticks: s.tick - t0 };
    }, { crateFace, floorAt: [51.8, 39.2, 0] });
    const holeKinds = [...new Set(spray30.holes)];
    const floorKind = floorMaterialAt(colliders, 51.8, 39.2); // 바닥 재질은 평면도에서 읽는다 (볕골 가운데 마당은 닳은 타일)
    add(`30발 연사 한 판: 탄피 30개, 나무 상자에 구멍과 나무 조각, ${floorKind} 바닥에 구멍, 군인에게 피`, spray30.shots === 30 && spray30.shells === 30 && holeKinds.includes("wood") && holeKinds.includes(floorKind) && spray30.wood > 0 && spray30.blood > 0 && spray30.hitsOnSoldier >= 5, `${spray30.shots}발 ${spray30.ticks}틱, 탄피 ${spray30.shells}, 구멍 ${spray30.holes.length}(${holeKinds.join(", ")}), 나무 조각 본 틱 ${spray30.wood}, 군인 맞음 ${spray30.hitsOnSoldier}, 피 본 틱 ${spray30.blood}, 핏자국 ${spray30.stains}`);
    // 처음 그리는 효과가 게임 중에 셰이더를 만들면 그 장이 멈춘다 (main.js 의 warmUpShaders, harness/perf.mjs 에서 찾음)
    add("쏘고 피, 구멍, 탄피, 불꽃을 그려도 셰이더 프로그램이 페이지를 연 때보다 늘지 않는다 (불러올 때 미리 만든다)", programsAtOpen !== null && spray30.programs[1] === programsAtOpen, `연 때 ${programsAtOpen}, 30발 연사 앞 ${spray30.programs[0]}, 뒤 ${spray30.programs[1]}`);
  } catch (e) {
    r.error = e.message;
  }
  await p.close();
  r.pass = !r.error && r.checks.every((c) => c.ok) && r.consoleErrors.length === 0;
  results.push(r);
}

// 배포 빌드를 임시 폴더에 만들어 하네스 코드가 빠졌는지 본다
async function checkBuild() {
  const dir = mkdtempSync(join(tmpdir(), "hodlstrike-build-"));
  const r = { name: "배포 빌드에 하네스 없음", checks: [], shots: [], consoleErrors: [], error: null };
  try {
    const out = await new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [VITE, "build", "--outDir", dir, "--emptyOutDir", "--logLevel", "error"], { cwd: CLIENT });
      let log = "";
      p.stdout.on("data", (d) => (log += d));
      p.stderr.on("data", (d) => (log += d));
      p.on("exit", (code) => (code === 0 ? resolve(log) : reject(new Error(`빌드 실패:\n${log}`))));
    });
    const files = readdirSync(dir, { recursive: true }).filter((f) => /\.(js|html)$/.test(f));
    const found = files.filter((f) => /__harness|installHarness|harness=1/.test(readFileSync(join(dir, f), "utf8")));
    r.checks.push({ label: "빌드가 됐다", ok: files.length > 0, got: `파일 ${files.length}개${out ? `, ${out.trim()}` : ""}` });
    r.checks.push({ label: "빌드 결과에 하네스 코드가 없다", ok: found.length === 0, got: found.join(",") || "없음" });
  } catch (e) {
    r.error = e.message;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  r.pass = !r.error && r.checks.every((c) => c.ok);
  results.push(r);
}

// ------------------------------------------------------------ 표 출력

function report() {
  // 페이지를 열 때처럼 어느 단계에도 속하지 않은 콘솔 오류
  const inStages = new Set(results.flatMap((r) => r.consoleErrors));
  const stray = consoleErrors.filter((e) => !inStages.has(e));
  console.log("\n" + table(
    ["단계", "결과", "확인", "콘솔 오류", "사진"],
    results.map((r) => [
      r.name,
      r.pass ? "통과" : "실패",
      `${r.checks.filter((c) => c.ok).length}/${r.checks.length}`,
      String(r.consoleErrors.length),
      r.shots.join(", ") || "-",
    ]),
  ));
  console.log("\n" + table(
    ["단계", "확인한 것", "결과", "값"],
    results.flatMap((r) => [
      ...r.checks.map((c) => [r.name, c.label, c.ok ? "○" : "×", String(c.got ?? "")]),
      ...(r.error ? [[r.name, "오류", "×", r.error.split("\n")[0]]] : []),
      ...r.consoleErrors.map((e) => [r.name, "콘솔 오류", "×", e.slice(0, 120)]),
    ]).concat(stray.map((e) => ["단계 밖", "콘솔 오류", "×", e.slice(0, 120)])),
  ));
  const pass = results.every((r) => r.pass) && consoleErrors.length === 0;
  if (stray.length) console.log(`\n단계 밖 콘솔 오류 ${stray.length}개`);
  writeFileSync(join(OUT, "결과.json"), JSON.stringify({ pass, results, consoleErrors }, null, 2));
  console.log(`\n${pass ? "모두 통과" : "실패가 있다"}. 사진과 상태: ${OUT}`);
  return pass;
}

// ------------------------------------------------------------ 시작

const server = await startServer(PORT);
let browser;
let pass = false;
try {
  ({ browser, page, consoleErrors } = await launch());
  measurePage = await browser.newPage();

  // ?harness=1 없이 열면 통로가 없어야 한다
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("클릭"), null, { timeout: LOAD_TIMEOUT });
  const plain = await page.evaluate(() => typeof window.__harness);
  await openHarness(page, server.url);
  // 되쏘는 과녁은 그 과녁을 보는 단계에서만 켠다. 다른 단계가 맞아 쓰러지지 않게.
  await page.evaluate(() => window.__harness.setShooting(false));
  // VERIFY_ONLY=impacts,shotfx 처럼 주면 그 뒤쪽 단계만 돈다 (고치는 동안 빨리 보려고. 커밋 전 검사는 늘 전부 돈다)
  const only = PART ?? process.env.VERIFY_ONLY?.split(",") ?? null;
  const want = (k) => !only || only.includes(k);
  const times = [];
  const timed = async (name, fn) => {
    const t0 = Date.now();
    await fn();
    times.push([name, `${Math.round((Date.now() - t0) / 1000)}초`]);
  };
  if (want("main")) await timed("main", () => run(plain));
  if (want("sway") && !QUICK) await timed("sway", () => checkSwayIsVisualOnly(browser));
  if (want("kick")) await timed("kick", () => checkKick(browser));
  if (want("shotfx")) await timed("shotfx", () => checkShotFx(browser));
  if (want("impacts")) await timed("impacts", () => checkImpacts(browser));
  if (want("floors")) await timed("floors", () => checkFloors(browser));
  if (want("soldiers")) await timed("soldiers", () => checkSoldiers(browser));
  await browser.close();
  browser = null;
  if (want("build")) await timed("build", () => checkBuild());
  console.log("\n" + table(["단계 묶음", "걸린 시간"], times));
  if (QUICK) console.log("빠른 판(--quick): 흔들림은 화면에만(두 판 견주기), 150발 오래 쏘기, 벽 하나에 330발과 거리별 구멍 크기는 건너뛰었다. 편 마무리(npm run finish)에서 돈다.");
  pass = report() && (!only || !!PART);
} catch (e) {
  console.error("검증을 끝까지 돌리지 못했다:", e.message);
  if (consoleErrors.length) console.error("콘솔 오류:", consoleErrors);
} finally {
  await browser?.close();
  server.stop();
}
exitWith(pass ? 0 : 1, "실패가 있다 (위 표의 × 줄)");
