// 실사용 검증: 개발 서버를 띄우고 화면 없는 크롬으로 게임을 열어, 하네스 통로(?harness=1)로 직접 해 본다.
// 단계마다 화면 사진과 상태를 harness-output/verify-<시각>/ 에 남기고, 끝에 결과를 표로 출력한다.
// 콘솔 오류가 하나라도 있으면 실패다. 실행: cd harness && npm install && npm run verify
//
// 게임 시계는 처음에 멈추고 틱을 직접 넘긴다. 그래서 컴퓨터 빠르기와 상관없이 매번 같은 결과가 나온다.
// 이미 떠 있는 개발 서버를 쓰려면 HARNESS_URL=http://localhost:5173/ 처럼 준다.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

import { PLAYER, TARGET, VIEW, WEAPON } from "../client/src/config.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLIENT = join(ROOT, "client");
const VITE = join(CLIENT, "node_modules", "vite", "bin", "vite.js");
const PORT = 5199;
const plan = JSON.parse(readFileSync(join(ROOT, "maps", "map_block.json"), "utf8"));

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const OUT = join(ROOT, "harness-output", `verify-${stamp}`);
mkdirSync(OUT, { recursive: true });

// 부위별 판정 상자의 가운데 높이
const PART_Z = Object.fromEntries(Object.entries(TARGET.parts).map(([k, p]) => [k, (p.z[0] + p.z[1]) / 2]));
// 머리와 바로 뒤 벽의 색 차이(CIELAB 의 ΔE, 1976 식)가 이보다 커야 머리가 벽 앞에서 보인다고 친다.
// 2 쯤이면 나란히 놓고 겨우 구별하고, 50 이 넘으면 다른 색으로 보인다.
const HEAD_MIN_DELTA_E = 40;
const VIEWPORT = { width: 1280, height: 720 };
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const f2 = (v) => (typeof v === "number" ? v.toFixed(2) : String(v));

// ------------------------------------------------------------ 개발 서버

async function startServer() {
  if (process.env.HARNESS_URL) return { url: process.env.HARNESS_URL, stop() {} };
  const proc = spawn(process.execPath, [VITE, "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"], {
    cwd: CLIENT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stdout.on("data", (d) => (output += d));
  proc.stderr.on("data", (d) => (output += d));
  const url = `http://127.0.0.1:${PORT}/`;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`개발 서버가 꺼졌다:\n${output}`);
    try {
      if ((await fetch(url)).ok) return { url, stop: () => proc.kill() };
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error(`개발 서버가 20초 안에 뜨지 않았다:\n${output}`);
}

// ------------------------------------------------------------ 단계 기록

const results = [];
let page;
let measurePage; // 화면 사진의 색을 재는 빈 페이지
const consoleErrors = [];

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
  }));
}

// 과녁 하나를 한 발씩 쏴서 쓰러질 때까지 몇 발이 들었는지 센다. 발마다 퍼짐이 가라앉도록 쉰다.
async function shootUntilDown(targetId, part, maxShots = 10) {
  return H(
    ({ targetId, z, maxShots }) => {
      const h = window.__harness;
      const t = h.state().targets.find((t) => t.id === targetId);
      h.aimAt([t.x, t.y, z]);
      const hits = [];
      let shots = 0;
      while (shots < maxShots && !h.state().targets.find((t) => t.id === targetId).down) {
        h.shoot();
        const evs = h.step(30);
        shots += evs.filter((e) => e.type === "shot").length;
        hits.push(...evs.filter((e) => e.type === "hit"));
      }
      return { shots, hits, down: h.state().targets.find((t) => t.id === targetId).down };
    },
    { targetId, z: PART_Z[part], maxShots },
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
  // 과녁 정면 2m 앞. 과녁 yaw 90 은 서쪽을 보므로 서쪽에 선다.
  const front = { x: target.at[0] - 2.0, y: target.at[1], yaw: 270 };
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
    const want = Math.ceil(TARGET.hp / (WEAPON.damage * TARGET.multiplier.body));
    check("쓰러졌다", r.down, r.down);
    check(`몸통 ${want}발에 쓰러졌다`, r.shots === want, `${r.shots}발`);
    check("모두 몸통에 맞았다", r.hits.length === r.shots && r.hits.every((e) => e.part === "body"), r.hits.map((e) => e.part).join(","));
    check("맞힘 수가 쏜 만큼 늘었다", after.stats.hits - before.stats.hits === r.shots, `${before.stats.hits} → ${after.stats.hits}`);
    const hud = await readHud();
    check("화면의 맞힘 숫자가 맞다", hud.hits === String(after.stats.hits), hud.hits);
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
    // 과녁은 서쪽을 보므로 두께가 x 방향이다
    const stopX = target.at[0] - Math.max(...Object.values(TARGET.parts).map((p) => p.depth)) / 2 - PLAYER.radius;
    check("과녁 앞에서 멈췄다", near(blocked.s.player.x, stopX, 0.01), `x=${f2(blocked.s.player.x)} (멈출 자리 ${f2(stopX)})`);
    check("과녁은 서 있고 다치지 않았다", !blocked.t.down && blocked.t.hp === TARGET.hp, `hp=${blocked.t.hp}`);
    await H(() => window.__harness.look(270, -30));
    await snap("과녁-앞에서-막힘");

    // 쓰러뜨리면 그 자리를 지나간다
    const passed = await H(
      ({ id, z }) => {
        const h = window.__harness;
        const t = h.state().targets.find((t) => t.id === id);
        h.aimAt([t.x, t.y, z]);
        h.shoot();
        h.step(30);
        const down = h.state().targets.find((t) => t.id === id).down;
        h.look(270, 0);
        h.hold("forward", 60);
        h.step(60);
        return { down, x: h.state().player.x };
      },
      { id: target.id, z: PART_Z.head },
    );
    check("쓰러뜨렸다", passed.down, passed.down);
    check("쓰러진 과녁 자리는 지나간다", passed.x > target.at[0] + PLAYER.radius, `x=${f2(passed.x)}`);
  });

  await stage("과녁 머리가 벽 앞에서 보인다", async (check, snap) => {
    // 과녁마다 정면 2m 앞에서 몸통을 조준하고 사진을 찍는다. 조준점은 몸통에 있어 머리를 가리지 않는다.
    for (const id of ["target_03", "target_01"]) {
      const t = plan.targets.find((t) => t.id === id);
      const yaw = ((t.yaw ?? 0) * Math.PI) / 180;
      const facing = [-Math.sin(yaw), Math.cos(yaw)]; // 과녁이 보는 쪽
      await H(
        ({ p, aim }) => {
          const h = window.__harness;
          h.reviveTargets();
          h.placePlayer(p);
          h.aimAt(aim);
        },
        { p: { x: t.at[0] + facing[0] * 2, y: t.at[1] + facing[1] * 2 }, aim: [t.at[0], t.at[1], PART_Z.body] },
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
      h.placePlayer({ x: 5, y: 4, yaw: 180, pitch: -5 });
    });
    const fireTicks = WEAPON.magSize * WEAPON.fireIntervalTicks + 30;
    const fired = await H((n) => {
      const h = window.__harness;
      h.hold("fire", n);
      return h.step(n);
    }, fireTicks);
    let s = await snap("빈-탄창");
    const shots = fired.filter((e) => e.type === "shot").length;
    check(`방아쇠를 ${fireTicks}틱 누르면 30발만 나간다`, shots === WEAPON.magSize, `${shots}발`);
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
    }, WEAPON.reloadTicks);
    const hudMid = await readHud();
    check("재장전이 시작됐다", mid.evs.some((e) => e.type === "reloadStart"), "reloadStart");
    check(`${WEAPON.reloadTicks}틱 동안은 아직 재장전 중이다`, mid.state.weapon.reloading && mid.state.weapon.ammo === 0, `ammo=${mid.state.weapon.ammo}`);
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
    check(`${WEAPON.reloadTicks + 1}번째 틱에 재장전이 끝난다`, end.evs.some((e) => e.type === "reloadEnd"), "reloadEnd");
    check("탄이 30 이다", s.weapon.ammo === WEAPON.magSize && !s.weapon.reloading, s.weapon.ammo);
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
        { x: 5, y: 2, yaw: 180, jump: false },
        { x: 1.5, y: 1.5, yaw: 135, jump: true },
      ],
    );
    const [south, corner] = runs;
    check("남쪽 담: 몸이 담 선(y=0)을 넘지 않는다", south.minY >= PLAYER.radius - 0.01, `가장 남쪽 y=${f2(south.minY)}`);
    check("남쪽 담: 담 앞에서 멈췄다", south.moved < 0.01, `마지막 20틱 ${f2(south.moved)}m`);
    check("남서쪽 구석: 몸이 담 선을 넘지 않는다", corner.minX >= PLAYER.radius - 0.01 && corner.minY >= PLAYER.radius - 0.01, `x=${f2(corner.minX)}, y=${f2(corner.minY)}`);
    check("남서쪽 구석: 점프해도 빠져나가지 못하고 멈췄다", corner.moved < 0.01, `마지막 20틱 ${f2(corner.moved)}m`);
    await H(() => window.__harness.look(180, 0));
  });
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

// 한글은 터미널에서 두 칸을 차지한다
const width = (s) => [...s].reduce((n, ch) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/.test(ch) ? 2 : 1), 0);
const pad = (s, n) => s + " ".repeat(Math.max(0, n - width(s)));

function table(header, rows) {
  const cols = header.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i]))));
  const line = (cells) => `| ${cells.map((c, i) => pad(c, cols[i])).join(" | ")} |`;
  return [line(header), `|${cols.map((n) => "-".repeat(n + 2)).join("|")}|`, ...rows.map(line)].join("\n");
}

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

const server = await startServer();
let browser;
let pass = false;
try {
  // 화면 없는 크롬. 그래픽 카드 없이 WebGL 을 그리도록 소프트웨어 렌더러(SwiftShader)를 켠다.
  browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ viewport: VIEWPORT });
  measurePage = await browser.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`${m.text()} ${m.location().url ?? ""}`.trim());
  });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));

  // ?harness=1 없이 열면 통로가 없어야 한다
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("클릭"), null, { timeout: 30_000 });
  const plain = await page.evaluate(() => typeof window.__harness);
  await page.goto(`${server.url}?harness=1`);
  await page.waitForFunction(() => window.__harness, null, { timeout: 30_000 });
  await H(() => window.__harness.pause());
  await run(plain);
  await browser.close();
  browser = null;
  await checkBuild();
  pass = report();
} catch (e) {
  console.error("검증을 끝까지 돌리지 못했다:", e.message);
  if (consoleErrors.length) console.error("콘솔 오류:", consoleErrors);
} finally {
  await browser?.close();
  server.stop();
}
process.exit(pass ? 0 : 1);
