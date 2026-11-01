// 탄착군 검사: 소총으로 10m 앞 벽에 30발을 연사해 탄 자국을 그린다. 반동을 끌어내리지 않은 판과 끌어내린 판 둘.
// 그리고 자세(서기, 걷기, 달리기, 점프, 앉기)마다 10발씩 쏴 퍼짐만 그린다 (반동은 빼고, 그 발의 조준에서 벗어난 만큼).
// 끌어내리기는 사람이 패턴을 익혔다고 치고, 쏜 발 수만큼 무기 수치표의 반동 패턴을 거꾸로 더해 시점을 내린다.
// 게임 시계를 멈추고 틱을 넘기므로 컴퓨터 빠르기와 상관없이 같은 결과가 나온다. (docs/하네스.md 5장)
//
//   cd harness && npm run spray            # harness-output/spray-<시각>/ 에 그림과 결과
//   cd harness && npm run spray -- --docs  # 같은 그림을 docs/탄착군/ 에도 남긴다

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { WEAPONS } from "../client/src/weapons.js";
import { place, SPOTS } from "./spots.mjs";
import { exitWith, f2, launch, makeOutDir, openHarness, ROOT, startServer, table } from "./lib.mjs";

const PORT = 5186;
const OUT = makeOutDir("spray");
const DOCS = join(ROOT, "docs", "탄착군");
const RIFLE = WEAPONS.rifle;
const SHOTS = RIFLE.magSize;

// 쏘는 자리: 담에서 정확히 10m. 위로 1.5m, 좌우로 0.8m 까지 같은 벽 면이다 (harness/spots.mjs 의 wall10).
// 첫 블록에서는 마당 6.5, 10.05 에서 남쪽 담(면 y = 0.05)을 보았다. 볕골은 장터 북쪽이다
const SPOT = place(SPOTS.wall10);
const WALL_Y = SPOT.y - SPOTS.wall10.keep.wallAhead; // 탄이 맞는 담 면 (첫 블록에서는 y = 0.05)
const EYE_Z = 1.7;

const deg = (r) => (r * 180) / Math.PI;

// 쏜 발 수만큼 패턴을 더한 어긋남 (도). yaw 는 왼쪽이 + 라 오른쪽 칸을 뺀다.
function patternSumDeg(n) {
  let yaw = 0;
  let pitch = 0;
  for (let i = 0; i < n; i++) {
    const [right, up] = RIFLE.recoil.pattern[Math.min(i, RIFLE.recoil.pattern.length - 1)];
    yaw -= right;
    pitch += up;
  }
  return { yaw: deg(yaw), pitch: deg(pitch) };
}

// 새 페이지에서 한 판: 30발을 누른 채 쏘고, 탄이 벽에 맞은 자리를 모은다.
// 15발째에 화면을 찍고 카메라 각도를 읽고, 끝나면 반동이 돌아온 뒤 벽을 찍는다.
const MID = 15;
async function run(browser, url, compensate, name) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await openHarness(page, url);
  // 반동을 끌어내리는지 보는 판이라 한 발마다 화면 튐(보이기만, harness/recoil.mjs 가 잰다)은 끈다
  await page.evaluate(() => window.__harness.setViewPunch?.(false));
  const offsets = Array.from({ length: SHOTS + 1 }, (_, n) => (compensate ? patternSumDeg(n) : { yaw: 0, pitch: 0 }));
  // from 발에서 to 발까지 누른 채 쏜다
  const fire = (from, to) =>
    page.evaluate(
      ({ spot, offsets, from, to }) => {
        const h = window.__harness;
        if (from === 0) {
          h.resetWeapon();
          h.placePlayer(spot);
        }
        const hits = [];
        let fired = from;
        let guard = 0;
        while (fired < to && guard++ < 2000) {
        // 마우스로 시점을 정한다: 끌어내리면 지금까지 쏜 발 수만큼의 패턴을 거꾸로
          h.look(spot.yaw - offsets[fired].yaw, spot.pitch - offsets[fired].pitch);
          h.hold("fire", 1);
          for (const e of h.step(1)) {
            if (e.type !== "shot") continue;
            fired += 1;
            hits.push({ n: fired, aim: e.aim, hit: e.hit });
          }
        }
        return hits;
      },
      { spot: SPOT, offsets, from, to },
    );
  const H = (fn) => page.evaluate(fn);

  const hits = await fire(0, MID);
  // 쏘는 도중의 화면: 카메라가 실제로 보는 각도와 마우스 시점, 반동
  await H(() => window.__harness.frame());
  const mid = await H(() => {
    const s = window.__harness.state();
    return { view: s.view, mouse: { yaw: s.player.yaw, pitch: s.player.pitch }, recoil: s.recoil };
  });
  const midPng = join(OUT, `${name}-${MID}발째.png`);
  await page.screenshot({ path: midPng });
  hits.push(...(await fire(MID, SHOTS)));
  const peak = await H(() => window.__harness.state().recoil);
  // 반동이 다 돌아온 뒤 처음 시점으로 벽을 본다
  await page.evaluate((spot) => {
    const h = window.__harness;
    h.releaseAll();
    h.look(spot.yaw, spot.pitch);
    h.step(150);
  }, SPOT);
  const after = await H(() => window.__harness.state().recoil);
  await H(() => window.__harness.frame());
  const png = join(OUT, `${name}.png`);
  await page.screenshot({ path: png });
  await page.close();
  return { hits, mid, peak, after, png, midPng, errors };
}

// 벽 위 자리 (cm). 쏘는 사람이 남쪽을 보므로 오른쪽은 서쪽(-x), 위는 z.
function wallPoint(p) {
  return { u: -(p[0] - SPOT.x) * 100, v: (p[2] - EYE_Z) * 100 };
}

function stats(points) {
  const n = points.length;
  const cu = points.reduce((s, p) => s + p.u, 0) / n;
  const cv = points.reduce((s, p) => s + p.v, 0) / n;
  return {
    center: { u: cu, v: cv },
    radius: Math.max(...points.map((p) => Math.hypot(p.u - cu, p.v - cv))),
    fromAim: Math.max(...points.map((p) => Math.hypot(p.u, p.v))),
    top: Math.max(...points.map((p) => p.v)),
    left: Math.min(...points.map((p) => p.u)),
    right: Math.max(...points.map((p) => p.u)),
  };
}

// 탄착군 그림 (SVG). 가운데 십자가 처음 조준점, 점은 쏜 차례대로 밝은색에서 어두운색, 5발마다 번호.
function svg(points, title, notes) {
  const S = 2; // 1cm 에 2px
  const U0 = -100, U1 = 100, V0 = -40, V1 = 180;
  const W = (U1 - U0) * S, H = (V1 - V0) * S;
  const x = (u) => (u - U0) * S;
  const y = (v) => (V1 - v) * S;
  const out = [];
  const foot = 34 + 18 * notes.length;
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H + foot}" viewBox="0 0 ${W} ${H + foot}" font-family="sans-serif">`);
  out.push(`<rect width="${W}" height="${H + foot}" fill="#f4ecdc"/>`);
  for (let u = U0; u <= U1; u += 20) out.push(`<line x1="${x(u)}" y1="0" x2="${x(u)}" y2="${H}" stroke="#d8ccb4" stroke-width="${u === 0 ? 1.5 : 0.7}"/>`);
  for (let v = V0; v <= V1; v += 20) out.push(`<line x1="0" y1="${y(v)}" x2="${W}" y2="${y(v)}" stroke="#d8ccb4" stroke-width="${v === 0 ? 1.5 : 0.7}"/>`);
  for (let v = 0; v <= V1; v += 40) if (v) out.push(`<text x="4" y="${y(v) - 3}" font-size="10" fill="#9a8a6a">${v}cm</text>`);
  out.push(`<path d="M${x(-8)} ${y(0)}H${x(8)}M${x(0)} ${y(-8)}V${y(8)}" stroke="#2a7d2a" stroke-width="2"/>`);
  out.push(`<polyline fill="none" stroke="#b05a3c" stroke-opacity="0.35" stroke-width="1" points="${points.map((p) => `${x(p.u).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")}"/>`);
  points.forEach((p, i) => {
    const t = i / (points.length - 1);
    const c = `rgb(${Math.round(240 - 170 * t)},${Math.round(150 - 120 * t)},${Math.round(90 - 60 * t)})`;
    out.push(`<circle cx="${x(p.u).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="4" fill="${c}" stroke="#2b1d12" stroke-width="0.8"/>`);
    if ((i + 1) % 5 === 0 || i === 0) out.push(`<text x="${(x(p.u) + 6).toFixed(1)}" y="${(y(p.v) + 4).toFixed(1)}" font-size="11" fill="#2b1d12">${i + 1}</text>`);
  });
  out.push(`<text x="8" y="${H + 24}" font-size="15" font-weight="bold" fill="#2b1d12">${title}</text>`);
  notes.forEach((t, i) => out.push(`<text x="8" y="${H + 44 + 18 * i}" font-size="12" fill="#4a3c2a">${t}</text>`));
  out.push(`</svg>`);
  return out.join("\n");
}

// ------------------------------------------------------------ 자세별 퍼짐

const POSTURES = [
  ["stand", "서기", []],
  ["walk", "걷기 (Shift)", ["walk"]],
  ["run", "달리기", []],
  ["jump", "점프", []],
  ["crouch", "앉기 (C)", ["crouch"]],
];
const POSTURE_SHOTS = 10;

// 자세 하나로 10발. 걷기와 달리기는 담 앞에서 좌우로 오가고, 점프는 땅에 닿을 때마다 뛴다.
// 바라는 자세일 때만 방아쇠를 당기고, 그 자세로 나간 발만 센다.
async function runPosture(page, stance, keys) {
  return page.evaluate(
    ({ spot, stance, keys, n }) => {
      const h = window.__harness;
      h.resetWeapon();
      h.placePlayer(spot);
      const shots = [];
      let guard = 0;
      while (shots.length < n && guard++ < 4000) {
        const s = h.state().player;
        const names = [...keys];
        if (stance === "walk" || stance === "run") names.push(Math.floor(guard / 40) % 2 ? "right" : "left");
        if (stance === "jump" && s.grounded) names.push("jump");
        if (s.posture === stance && guard > 30) names.push("fire");
        h.releaseAll();
        if (names.length) h.hold(names, 1);
        for (const e of h.step(1)) if (e.type === "shot" && e.posture === stance) shots.push(e);
      }
      h.releaseAll();
      return shots;
    },
    { spot: SPOT, stance, keys, n: POSTURE_SHOTS },
  );
}

// 탄 방향이 그 발의 조준에서 벗어난 만큼을 10m 앞 면 위의 거리(cm)로: 오른쪽 u, 위 v
function deviation(e) {
  const rad = (d) => (d * Math.PI) / 180;
  const yaw = rad(e.aim.yaw);
  const pitch = rad(e.aim.pitch);
  const a = [-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const right = [Math.cos(yaw), Math.sin(yaw), 0];
  const up = [right[1] * a[2] - right[2] * a[1], right[2] * a[0] - right[0] * a[2], right[0] * a[1] - right[1] * a[0]];
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const f = dot(e.dir, a);
  return { u: (dot(e.dir, right) / f) * 1000, v: (dot(e.dir, up) / f) * 1000 };
}

// 자세별 그림 다섯 칸. 같은 크기(±100cm, 1px = 1cm), 칸마다 평균 거리 원.
function postureSvg(rows) {
  const R = 100;
  const P = 2 * R + 20;
  const W = P * rows.length;
  const H = P + 70;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif">`];
  out.push(`<rect width="${W}" height="${H}" fill="#f4ecdc"/>`);
  rows.forEach((r, i) => {
    const ox = i * P + 10 + R;
    const oy = 10 + R;
    out.push(`<rect x="${ox - R}" y="${oy - R}" width="${2 * R}" height="${2 * R}" fill="none" stroke="#c9bb9f"/>`);
    for (let g = -80; g <= 80; g += 20) {
      out.push(`<line x1="${ox + g}" y1="${oy - R}" x2="${ox + g}" y2="${oy + R}" stroke="#ddd2bd" stroke-width="${g ? 0.6 : 1.2}"/>`);
      out.push(`<line x1="${ox - R}" y1="${oy + g}" x2="${ox + R}" y2="${oy + g}" stroke="#ddd2bd" stroke-width="${g ? 0.6 : 1.2}"/>`);
    }
    out.push(`<circle cx="${ox}" cy="${oy}" r="${r.mean.toFixed(1)}" fill="none" stroke="#b05a3c" stroke-dasharray="3 2"/>`);
    for (const p of r.points) out.push(`<circle cx="${(ox + p.u).toFixed(1)}" cy="${(oy - p.v).toFixed(1)}" r="3.5" fill="#7a3a1c" stroke="#2b1d12" stroke-width="0.6"/>`);
    out.push(`<path d="M${ox - 6} ${oy}H${ox + 6}M${ox} ${oy - 6}V${oy + 6}" stroke="#2a7d2a" stroke-width="1.5"/>`);
    out.push(`<text x="${ox - R}" y="${oy + R + 22}" font-size="14" font-weight="bold" fill="#2b1d12">${r.label}</text>`);
    out.push(`<text x="${ox - R}" y="${oy + R + 40}" font-size="11" fill="#4a3c2a">평균 ${f2(r.mean)}cm, 가장 먼 ${f2(r.max)}cm</text>`);
  });
  out.push(`<text x="10" y="${H - 8}" font-size="11" fill="#4a3c2a">소총 ${RIFLE.name}, 자세마다 ${POSTURE_SHOTS}발 연사. 10m 앞에서 그 발의 조준(반동 포함)에서 벗어난 거리. 격자 20cm, 점선 원은 평균 거리</text>`);
  out.push(`</svg>`);
  return out.join("\n");
}

// ------------------------------------------------------------ 돌리기

const server = await startServer(PORT);
const { browser } = await launch();
const runs = {};
try {
  runs.loose = await run(browser, server.url, false, "끌어내리지-않음");
  runs.pulled = await run(browser, server.url, true, "끌어내림");

  // 자세별: 한 페이지에서 차례로. 서기와 앉기는 같은 자리에서 화면도 찍어 눈높이를 비교한다.
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await openHarness(page, server.url);
  runs.postures = [];
  for (const [stance, label, keys] of POSTURES) {
    const shots = await runPosture(page, stance, keys);
    let png = null;
    if (stance === "stand" || stance === "crouch") {
      await page.evaluate(({ spot, crouch }) => {
        const h = window.__harness;
        h.placePlayer(spot);
        if (crouch) h.hold("crouch", 9999);
        h.step(60);
      }, { spot: SPOT, crouch: stance === "crouch" });
      await page.evaluate(() => window.__harness.frame());
      png = join(OUT, `자세-${stance === "stand" ? "서기" : "앉기"}.png`);
      await page.screenshot({ path: png });
    }
    const eye = await page.evaluate(() => window.__harness.state().player.eyeZ);
    runs.postures.push({ stance, label, shots, png, eye });
    await page.evaluate(() => window.__harness.releaseAll());
  }
  runs.postureErrors = errors;
  await page.close();
} finally {
  await browser.close();
  server.stop();
}

const checks = [];
const check = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
const result = {};
for (const [key, title] of [["loose", "끌어내리지 않음"], ["pulled", "반동을 끌어내림"]]) {
  const r = runs[key];
  const onWall = r.hits.filter((s) => s.hit?.kind === "world" && Math.abs(s.hit.point[1] - WALL_Y) < 1e-6);
  const points = onWall.map((s) => wallPoint(s.hit.point));
  const st = stats(points);
  const file = key === "loose" ? "끌어내리지-않음.svg" : "끌어내림.svg";
  const notes = [
    `소총 ${RIFLE.name}, 10m 앞 벽, ${SHOTS}발을 누른 채 연사`,
    `묶음 지름 ${f2((st.radius * 2) / 100)}m, 가장 높은 탄 ${f2(st.top / 100)}m`,
    `좌우 ${f2(st.left / 100)}m ~ ${f2(st.right / 100)}m, 격자 20cm`,
  ];
  writeFileSync(join(OUT, file), svg(points, `탄착군: ${title}`, notes));
  result[key] = { shots: r.hits.length, onWall: points.length, stats: st, mid: r.mid, peakRecoil: r.peak, afterRecoil: r.after, points, svg: file, png: r.png, midPng: r.midPng, consoleErrors: r.errors };
  check(`${title}: ${SHOTS}발이 모두 벽에 맞았다`, points.length === SHOTS, `${points.length}/${r.hits.length}`);
  check(`${title}: 쏘고 나서 반동이 다 돌아왔다`, r.after.yaw === 0 && r.after.pitch === 0, `${f2(r.after.yaw)}°, ${f2(r.after.pitch)}°`);
  check(`${title}: 콘솔 오류 없음`, r.errors.length === 0, r.errors.length);
}
// 화면의 시점이 실제로 튀었는지: 15발째 카메라 pitch = 마우스 pitch + 반동 pitch
for (const [key, title] of [["loose", "끌어내리지 않음"], ["pulled", "반동을 끌어내림"]]) {
  const m = result[key].mid;
  // 방금 쏜 발의 반동은 화면에만 몇 장에 나눠 그리므로(view/viewkick.js) 아직 덜 그린 양(view.kick)을 더한다
  const ky = m.view.kick.yaw, kp = m.view.kick.pitch;
  check(`${title}: ${MID}발째 화면 카메라 = 마우스 시점 + 반동 + 아직 덜 그린 반동`, Math.abs(m.view.pitch - (m.mouse.pitch + m.recoil.pitch + kp)) < 1e-6 && Math.abs(m.view.yaw - (m.mouse.yaw + m.recoil.yaw + ky) + (Math.round((m.view.yaw - m.mouse.yaw - m.recoil.yaw - ky) / 360) * 360)) < 1e-6, `카메라 ${f2(m.view.pitch)}°, 마우스 ${f2(m.mouse.pitch)}° + 반동 ${f2(m.recoil.pitch)}° + 덜 그린 ${f2(kp)}°`);
}
check(`끌어내리지 않으면 ${MID}발째 화면이 위로 올라가 있다`, result.loose.mid.view.pitch > 5, `${f2(result.loose.mid.view.pitch)}°`);
// 15발째를 막 쏜 틱이라 그 발의 반동(패턴 15번째 칸)만큼은 아직 끌어내리지 않았다
const lastUp = deg(RIFLE.recoil.pattern[MID - 1][1]);
check(`끌어내리면 ${MID}발째에도 화면이 제자리다 (방금 튄 한 칸 ${f2(lastUp)}° 안)`, Math.abs(result.pulled.mid.view.pitch - (lastUp + result.pulled.mid.view.kick.pitch)) < 1e-6 && result.pulled.mid.view.pitch <= lastUp + 1e-6 && result.pulled.mid.mouse.pitch < -5, `카메라 ${f2(result.pulled.mid.view.pitch)}°, 마우스 ${f2(result.pulled.mid.mouse.pitch)}°`);

const L = result.loose.stats;
const P = result.pulled.stats;
check("끌어내리지 않으면 탄이 1m 넘게 위로 오른다", L.top > 100, `가장 높은 탄 ${f2(L.top)}cm`);
check("끌어내리지 않으면 처음 8발은 위로 오르고 좌우로는 거의 그대로다", (() => {
  const p = result.loose.points.slice(0, 8);
  return p[7].v - p[0].v > 60 && p.every((q) => Math.abs(q.u) < 20);
})(), result.loose.points.slice(0, 8).map((q) => `${f2(q.u)},${f2(q.v)}`).join(" "));
check("끌어내리지 않으면 9발째부터 좌우로 흔들린다", L.right - L.left > 40, `좌우 폭 ${f2(L.right - L.left)}cm`);
check("끌어내리면 30발 모두 조준점에서 25cm 안에 묶인다", P.fromAim <= 25, `가장 먼 탄 ${f2(P.fromAim)}cm`);
check("끌어내리면 묶음 가운데가 조준점에서 5cm 안이다", Math.hypot(P.center.u, P.center.v) <= 5, `(${f2(P.center.u)}, ${f2(P.center.v)})cm`);

// 자세별 퍼짐
const postureRows = runs.postures.map((r) => {
  const points = r.shots.map(deviation);
  const dist = points.map((p) => Math.hypot(p.u, p.v));
  return { ...r, points, mean: dist.reduce((a, b) => a + b, 0) / (dist.length || 1), max: Math.max(...dist) };
});
writeFileSync(join(OUT, "자세별.svg"), postureSvg(postureRows));
result.postures = postureRows.map(({ stance, label, mean, max, points, eye, png }) => ({ stance, label, mean, max, points, eye, png }));
const M = Object.fromEntries(postureRows.map((r) => [r.stance, r.mean]));
check(`자세마다 ${POSTURE_SHOTS}발이 모두 그 자세로 나갔다`, postureRows.every((r) => r.shots.length === POSTURE_SHOTS), postureRows.map((r) => `${r.stance} ${r.shots.length}`).join(", "));
check("평균 퍼짐이 앉기 < 서기 < 걷기 < 달리기 < 점프 순이다", M.crouch < M.stand && M.stand < M.walk && M.walk < M.run && M.run < M.jump, ["crouch", "stand", "walk", "run", "jump"].map((k) => f2(M[k])).join(" < "));
check("뛰며 쏘면 서서 쏜 것보다 2배 넘게 퍼진다", M.run > 2 * M.stand, `${f2(M.run)}cm, ${f2(M.stand)}cm`);
const eyes = Object.fromEntries(postureRows.map((r) => [r.stance, r.eye]));
check("앉으면 화면 눈높이가 낮아진다", eyes.crouch < eyes.stand - 0.5, `서기 ${f2(eyes.stand)}m, 앉기 ${f2(eyes.crouch)}m`);
check("자세별: 콘솔 오류 없음", runs.postureErrors.length === 0, runs.postureErrors.length);

console.log(
  "\n" +
    table(
      ["자세", "발", "평균 거리(cm)", "가장 먼(cm)"],
      postureRows.map((r) => [r.label, String(r.shots.length), f2(r.mean), f2(r.max)]),
    ),
);
console.log(
  "\n" +
    table(
      ["판", "벽에 맞음", "묶음 가운데(cm)", "묶음 반지름(cm)", "가장 높은 탄(cm)", "좌우(cm)", "반동 가장 클 때(도)"],
      [["끌어내리지 않음", result.loose], ["반동을 끌어내림", result.pulled]].map(([t, r]) => [
        t,
        `${r.onWall}/${r.shots}`,
        `${f2(r.stats.center.u)}, ${f2(r.stats.center.v)}`,
        f2(r.stats.radius),
        f2(r.stats.top),
        `${f2(r.stats.left)} ~ ${f2(r.stats.right)}`,
        `${f2(r.peakRecoil.yaw)}, ${f2(r.peakRecoil.pitch)}`,
      ]),
    ),
);
console.log("\n" + table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));

const pass = checks.every((c) => c.ok);
writeFileSync(join(OUT, "결과.json"), JSON.stringify({ pass, checks, result }, null, 2));

if (process.argv.includes("--docs")) {
  mkdirSync(DOCS, { recursive: true });
  for (const r of [result.loose, result.pulled]) {
    copyFileSync(join(OUT, r.svg), join(DOCS, r.svg));
    for (const p of [r.png, r.midPng]) copyFileSync(p, join(DOCS, p.split("/").pop()));
  }
  copyFileSync(join(OUT, "자세별.svg"), join(DOCS, "자세별.svg"));
  for (const r of result.postures) if (r.png) copyFileSync(r.png, join(DOCS, r.png.split("/").pop()));
  console.log(`\ndocs/탄착군/ 에 그림 아홉을 남겼다.`);
}
console.log(`\n${pass ? "모두 통과" : "실패가 있다"}. 그림과 결과: ${OUT}`);
exitWith(pass ? 0 : 1, "실패가 있다 (위 표의 × 줄)");
