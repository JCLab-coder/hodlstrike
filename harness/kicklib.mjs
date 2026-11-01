// 쏠 때 손과 총이 화면 한 장 사이에 얼마나 움직이나 재는 도구: harness/kick.mjs(표, 그림, 사진)와
// harness/verify.mjs 의 '쏠 때 한 장 사이 움직임' 단계(상한 검사, 커밋마다)가 함께 쓴다.
//
// 게임을 멈춘 채 틱을 넘기며, 화면 한 장마다(그리지 않고 자리만 잡는 하네스 probe) 손잡이, 총구, 왼손 잡는 곳, 두 손목,
// 손가락 뿌리가 화면에 놓인 자리와 총의 방향, 카메라가 보는 각도를 읽는다. 화면 한 장은 60Hz(한 틱에 한 장)와
// 240Hz(한 틱에 네 장) 두 가지로 잰다. 240Hz 한 장 움직임이 60Hz 의 1/4 근처면 이어진 움직임이고, 1 에 가까우면
// 그 사이에서 끊겨 툭 튄 것이다. 화면 밖(가장자리에서 10% 넘게 나간 곳)의 점은 보이지 않으므로 뺀다.
//
// 한계 (2026-10-11, docs/하네스.md 11장): 이 검사는 하네스가 게임 시계를 한 틱씩 넘기고 k/sub 자리(sub = 1, 4)에서 잰다. 그래서 늘
// 정수 틱 경계에서도 한 장을 보는데, 실제 브라우저는 그 경계에 화면이 딱 오지 않는다. 연사에서 이 경계 장에 '손에 든 자세' 가 끼어
// 쏘기와 쏘기를 바로 섞는 버그를 못 봤고, 화면 밖으로 나간 점을 빼서 총이 카메라 앞으로 튀어나온 장을 움직임 0 으로 쟀다.
// 실제 시계로 그린 장은 livefire.mjs(게임 속 숫자)와 playlive.mjs(배포 빌드 화면과 영상)가 잰다.

import { VIEW } from "../client/src/config.js";
import { VIEWPORT } from "./lib.mjs";
import { yard } from "./spots.mjs";

// 쏘는 동안 화면 한 장(60Hz) 사이 움직임의 상한 (docs/화풍.md 3.1, docs/하네스.md '만들다 생긴 문제').
// 2026-10-10 '총을 쏠 때 갑자기 너무 튄다' 를 재서 정했다. 고치기 전 값은 이 상한을 넘었다 (괄호).
export const KICK_LIMITS = {
  framePx: 20, // 손과 총의 점이 한 장에 화면에서 움직이는 거리 (1280x720 픽셀) (전: 저격총 33.7)
  frameDeg: 1.8, // 총의 방향이 한 장에 바뀌는 각도 (전: 권총 4.07, 저격총 2.82)
  shotDeg: 4, // 한 발에 총 방향이 쉬는 자세에서 가장 멀리 가는 각도 (전: 권총 8.8, 저격총 6.9)
  autoShotDeg: 2, // 연사 무기는 한 발에 (1초에 10번 되풀이된다) (전: 소총 2.9)
  jumpRatio: 0.5, // 240Hz 한 장 ÷ 60Hz 한 장 (8px 넘게 움직인 장만 본다). 넘으면 끊겨 툭 튄 것
  // 시점(화면 전체). 2026-10-10 '화면 전체가 한 장에 확 들린다' 를 재서 정했다 (view/viewkick.js)
  camDeg: 1.0, // 시점이 한 장에 움직이는 각도 (전: 저격총 2.87)
  camShare: 0.5, // 한 발의 반동 가운데 한 장에 들어가는 몫 (전: 세 무기 모두 1)
  shotOffDeg: 0.001, // 쏜 탄의 방향과 쏘기 직전 장의 조준점 사이 (판정과 조준이 그대로인지)
  offAimTicks: VIEW.kickTicks, // 조준점이 탄 방향과 어긋난 채 이어지는 틱 (나눠 그리는 동안만)
};

const W = VIEWPORT.width, H = VIEWPORT.height;

// 장면: 무기 고르기, 쏘는 계획 (틱 i 에 누르는 것), 재는 틱 수
export const SCENES = [
  { id: "rifle", name: "소총 연사 10발", auto: true, ticks: 100, prepare: null, plan: (i) => (i < 60 ? "hold" : null) },
  { id: "pistol", name: "권총 4발 (0.25초마다)", ticks: 90, prepare: 2, plan: (i) => (i % 15 === 0 && i < 60 ? "click" : null) },
  { id: "sniper", name: "저격총 1발 (조준경 없이)", ticks: 110, prepare: 1, plan: (i) => (i === 0 ? "click" : null) },
];

// 견줄 장면: 쏘기가 아닌 동작에서 한 장 사이 움직임 (상한을 정할 때 본다)
export const REFERENCE = [
  { id: "rifle_draw", name: "(견줌) 소총 꺼내기", ticks: 50, prepare: null, redraw: true, plan: () => null },
  { id: "rifle_reload", name: "(견줌) 소총 장전", ticks: 130, prepare: null, ammo: 10, plan: (i) => (i === 0 ? "reload" : null) },
  { id: "sniper_reload", name: "(견줌) 저격총 빈 탄창 장전", ticks: 230, prepare: 1, ammo: 0, plan: (i) => (i === 0 ? "reload" : null) },
  { id: "run", name: "(견줌) 소총 들고 뛰기", ticks: 60, prepare: null, plan: () => "run" },
];

// 한 장면을 sub 장/틱으로 잰다. sway: 흔들림을 켜는지
export async function measure(page, scene, sub, sway, viewKick = true) {
  return page.evaluate(
    ({ scene, sub, sway, viewKick, planSrc, place }) => {
      const h = window.__harness;
      const plan = new Function("i", `return (${planSrc})(i)`);
      h.setShooting(false);
      h.resetWeapon();
      h.resetHealth();
      h.setSway(sway);
      h.setViewKick(viewKick);
      // 한 발마다 화면 튐(2026-10-11, 저자가 정한 0.4~1.8°)은 한 틱에 가장 크게 튀는 것이 목적이라 여기서 끈다. 여기는
      // 나눠 그린 시점 반동만 잰다. 화면 튐의 크기와 길이, 탄에 영향 없음은 harness/recoil.mjs 가 잰다
      h.setViewPunch?.(false);
      h.placePlayer(place); // 가운데 마당에서 북쪽을 본다 (첫 블록 마당의 5, 2)
      if (scene.prepare) {
        h.selectSlot(scene.prepare);
        h.step(1);
      }
      h.step(90); // 꺼내기가 끝나고 흔들림이 가라앉게
      if (scene.ammo !== undefined) h.setAmmo(scene.ammo);
      if (scene.redraw) {
        h.selectSlot(2); // 권총을 꺼냈다가
        h.step(40);
        h.selectSlot(1); // 다시 소총
        h.step(1); // 무기가 바뀐 장은 다른 무기와 견주게 되므로 그다음 장부터 잰다
      }
      const frames = [{ ...h.probe(1), t: 0 }]; // 쏘기 전 (쉬는 자세)
      const shots = [];
      for (let i = 0; i < scene.ticks; i++) {
        const p = plan(i);
        if (p === "hold") h.hold(["fire"], 1);
        if (p === "click") h.shoot();
        if (p === "reload") h.hold(["reload"], 1);
        if (p === "run") h.hold(["forward"], 1);
        const before = frames.at(-1); // 이 틱에 쏘는 탄 직전에 보인 화면
        const from = h.state().tick;
        h.step(1);
        // 이 틱에 쏜 탄: 탄이 나간 방향과 직전 화면의 조준점(카메라) 사이
        for (const e of h.events(from).filter((e) => e.type === "shot")) shots.push({ t: i, aim: e.aim, view: before.view });
        for (let k = 1; k <= sub; k++) frames.push({ ...h.probe(k / sub), t: i + k / sub }); // t: 장면 안에서 센 틱
      }
      return { frames, shots };
    },
    { scene: { ...scene, plan: null }, sub, sway, viewKick, planSrc: scene.plan.toString(), place: yard(5, 2, { yaw: 0, pitch: 0 }) },
  );
}

// 장면을 처음부터 다시 돌려 tick 틱째(0 이면 쏘기 전) 화면을 그려 찍는다
export async function photo(page, scene, tick, path) {
  await page.evaluate(
    async ({ scene, tick, planSrc, place }) => {
      const h = window.__harness;
      const plan = new Function("i", `return (${planSrc})(i)`);
      h.setShooting(false);
      h.resetWeapon();
      h.resetHealth();
      h.setSway(true);
      h.setViewKick(true);
      h.setViewPunch?.(true);
      h.placePlayer(place);
      if (scene.prepare) {
        h.selectSlot(scene.prepare);
        h.step(1);
      }
      h.step(90);
      for (let i = 0; i < tick; i++) {
        const p = plan(i);
        if (p === "hold") h.hold(["fire"], 1);
        if (p === "click") h.shoot();
        h.step(1);
      }
      await h.frame();
    },
    { scene: { ...scene, plan: null }, tick, planSrc: scene.plan.toString(), place: yard(5, 2, { yaw: 0, pitch: 0 }) },
  );
  await page.screenshot({ path });
}

const wrapDeg = (a) => ((a + 540) % 360) - 180;
const px = (a, b) => Math.hypot((a[0] - b[0]) * (W / 2), (a[1] - b[1]) * (H / 2));
const angleDiff = (a, b) => Math.hypot(...a.map((v, i) => ((v - b[i] + 540) % 360) - 180));
const POINTS = ["grip_r", "muzzle", "grip_l", "handR", "handL", "palm02R", "palm02L"]; // 손과 총 (상한을 건다)
const PARTS = ["bolt", "magazine"]; // 부품 (총 안에서 움직인다. 따로 적기만 한다)

// 앞 장과 이번 장 사이 움직임, 그리고 쏘기 전(첫 장)에서 벗어난 양
export function deltas({ frames }) {
  const rest = frames[0];
  return frames.slice(1).map((f, k) => {
    const p = frames[k];
    const d = { tick: f.t, action: f.vm?.action, progress: f.vm?.progress, weight: f.vm?.weight, prev: f.vm?.prev, prevAction: p.vm?.action };
    d.px = {};
    // 화면 밖(가장자리에서 10% 넘게 나간 곳)에 있는 점은 화면에서 움직임이 보이지 않으므로 뺀다
    const onScreen = (q) => q && Math.abs(q.ndc[0]) <= 1.1 && Math.abs(q.ndc[1]) <= 1.1;
    for (const n of POINTS) if (onScreen(f.vm?.points[n]) && onScreen(p.vm?.points[n])) d.px[n] = px(f.vm.points[n].ndc, p.vm.points[n].ndc);
    d.pxMax = Math.max(0, ...Object.values(d.px));
    d.partPx = Math.max(0, ...PARTS.filter((n) => f.vm?.points[n] && p.vm?.points[n]).map((n) => px(f.vm.points[n].ndc, p.vm.points[n].ndc)));
    d.gunDeg = f.vm && p.vm ? angleDiff(f.vm.gunRot, p.vm.gunRot) : 0;
    d.camDeg = Math.hypot(f.view.yaw - p.view.yaw, f.view.pitch - p.view.pitch);
    // 조준점(화면 가운데 = 카메라)과 지금 쏘면 탄이 나갈 방향의 어긋남 (도)
    d.offAim = Math.hypot(wrapDeg(f.view.yaw - f.aim.yaw), f.view.pitch - f.aim.pitch);
    // 탄이 나갈 방향이 이 장 사이에 바뀐 양 (쏜 틱이면 그 발의 반동)
    d.viewPitch = f.view.pitch;
    d.aimPitch = f.aim.pitch;
    d.aimJump = Math.hypot(wrapDeg(f.aim.yaw - p.aim.yaw), f.aim.pitch - p.aim.pitch);
    d.offPx = f.vm?.points.muzzle && rest.vm?.points.muzzle ? px(f.vm.points.muzzle.ndc, rest.vm.points.muzzle.ndc) : 0;
    d.offDeg = f.vm && rest.vm ? angleDiff(f.vm.gunRot, rest.vm.gunRot) : 0;
    d.muzzleY = f.vm?.points.muzzle ? (-f.vm.points.muzzle.ndc[1] * H) / 2 + H / 2 : null;
    return d;
  });
}

// 한 장면 결과 요약: 60Hz 한 장 사이 가장 큰 움직임과 그때의 동작, 240Hz 에서 같은 때의 움직임
export function summarize(d60, d240, shots = []) {
  const top = [...d60].sort((a, b) => b.pxMax - a.pxMax)[0];
  const topDeg = [...d60].sort((a, b) => b.gunDeg - a.gunDeg)[0];
  // 240Hz 에서 같은 틱 구간(top.tick-1 ~ top.tick) 안의 가장 큰 한 장
  const inside = d240.filter((d) => d.tick > top.tick - 1 - 1e-9 && d.tick <= top.tick + 1e-9);
  const top240 = Math.max(0, ...inside.map((d) => d.pxMax));
  const cam = Math.max(...d60.map((d) => d.camDeg));
  // 첫 발: 쉬는 자세에서 가장 멀리 간 양과 그때까지 걸린 틱 (첫 발 뒤 다음 발 전까지)
  const first = d60.filter((d) => d.tick <= 6);
  const peak = first.reduce((a, b) => (b.offPx > a.offPx ? b : a), first[0]);
  const peakDeg = Math.max(...first.map((d) => d.offDeg));
  const part = Math.max(...d60.map((d) => d.partPx));
  // 시점: 한 발 반동(탄이 나갈 방향이 한 장에 바뀐 가장 큰 양) 가운데 한 장에 화면이 따라 움직인 몫
  const kickMax = Math.max(...d60.map((d) => d.aimJump));
  const camShare = kickMax > 0 ? cam / kickMax : 0;
  // 조준점과 탄이 나갈 방향의 어긋남: 240Hz 장마다 가장 큰 것, 0.01도 넘게 어긋난 채 이어진 가장 긴 시간(틱)
  const offAimMax = Math.max(...d240.map((d) => d.offAim));
  let run = 0, longest = 0;
  for (const d of d240) {
    run = d.offAim > 0.01 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  // 쏜 탄마다: 탄이 나간 방향과 쏘기 직전 화면의 조준점 사이
  const shotOff = Math.max(0, ...shots.map((x) => Math.hypot(wrapDeg(x.view.yaw - x.aim.yaw), x.view.pitch - x.aim.pitch)));
  const aim = { kickMax, camShare, offAimMax, offAimTicks: longest / 4, shotOff, shots: shots.length };
  return { part, top, topDeg, top240, ratio: top.pxMax > 0 ? top240 / top.pxMax : 0, cam, aim, peak: { px: peak.offPx, deg: peakDeg, tick: peak.tick } };
}

export function svgChart(title, d60, d240, scale = null) {
  const w = 900, h = 260, pad = 40;
  const t0 = d60[0].tick, t1 = d60.at(-1).tick;
  const X = (t) => pad + ((t - t0) / (t1 - t0)) * (w - pad * 2);
  const maxPx = scale ?? Math.max(KICK_LIMITS.framePx * 1.2, ...d60.map((d) => d.pxMax), ...d240.map((d) => d.pxMax * 4));
  const Y = (v) => h - pad - (v / maxPx) * (h - pad * 2);
  const line = (ds, key, color, wdt) => `<polyline fill="none" stroke="${color}" stroke-width="${wdt}" points="${ds.map((d) => `${X(d.tick).toFixed(1)},${Y(key(d)).toFixed(1)}`).join(" ")}"/>`;
  const marks = d60.filter((d) => d.action !== d.prevAction || (d.prev && d.weight < 0.4)).map((d) => `<line x1="${X(d.tick)}" x2="${X(d.tick)}" y1="${pad}" y2="${h - pad}" stroke="#bbb" stroke-dasharray="3 3"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" style="background:#fff;font:12px sans-serif">
<text x="${pad}" y="18">${title}: 화면 한 장 사이 손과 총이 움직인 가장 큰 거리 (픽셀). 검정 60Hz 한 장, 빨강 240Hz 한 장 ×4 (이어지면 두 선이 겹친다)</text>
${marks}
<line x1="${pad}" x2="${w - pad}" y1="${Y(KICK_LIMITS.framePx)}" y2="${Y(KICK_LIMITS.framePx)}" stroke="#e90" stroke-dasharray="6 3"/><text x="${w - pad - 60}" y="${Y(KICK_LIMITS.framePx) - 4}" fill="#e90">상한 ${KICK_LIMITS.framePx}px</text>
${line(d240, (d) => d.pxMax * 4, "#d33", 1)}
${line(d60, (d) => d.pxMax, "#000", 1.5)}
<text x="4" y="${Y(maxPx) + 4}">${maxPx.toFixed(0)}</text><text x="4" y="${Y(0)}">0</text>
<text x="${pad}" y="${h - 10}">틱 ${t0.toFixed(0)}</text><text x="${w - pad - 40}" y="${h - 10}">틱 ${t1.toFixed(0)}</text>
</svg>`;
}


// 시점 그림: 쏜 뒤 ticks 틱 동안 화면 카메라 pitch(조준점이 가리키는 곳)와 탄이 나갈 pitch. 240Hz 장마다.
// 두 판(나눔 끔, 켬)을 같은 눈금에.
export function svgCamChart(title, runs, ticks = 14) {
  const w = 900, h = 300, pad = 46;
  const pick = (d240) => d240.filter((d) => d.tick <= ticks);
  const all = runs.flatMap((r) => pick(r.d240).flatMap((d) => [d.viewPitch, d.aimPitch]));
  const lo = Math.min(...all), hi = Math.max(...all) + 0.05;
  const X = (t) => pad + (t / ticks) * (w - pad * 2);
  const Y = (v) => h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2);
  const line = (ds, key, color, wdt, dash = "") => `<polyline fill="none" stroke="${color}" stroke-width="${wdt}" stroke-dasharray="${dash}" points="${ds.map((d) => `${X(d.tick).toFixed(1)},${Y(key(d)).toFixed(1)}`).join(" ")}"/>`;
  const ticksX = Array.from({ length: ticks + 1 }, (_, i) => `<line x1="${X(i)}" x2="${X(i)}" y1="${pad}" y2="${h - pad}" stroke="#eee"/><text x="${X(i) - 3}" y="${h - pad + 14}">${i}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" style="background:#fff;font:12px sans-serif">
<text x="${pad}" y="18">${title}: 쏜 뒤 시점 pitch (도, 240Hz 장마다). 회색 점선 = 탄이 나갈 곳, 빨강 = 화면(나눔 끔, 고치기 전), 파랑 = 화면(나눔 켬)</text>
${ticksX}
${line(pick(runs[0].d240), (d) => d.aimPitch, "#888", 2, "5 3")}
${runs.map((r, i) => line(pick(r.d240), (d) => d.viewPitch, ["#d33", "#26c"][i], 1.6)).join("")}
<text x="4" y="${Y(hi) + 4}">${hi.toFixed(2)}</text><text x="4" y="${Y(lo)}">${lo.toFixed(2)}</text><text x="${w / 2}" y="${h - 8}">틱</text>
</svg>`;
}

// 쏘는 장면 하나의 상한 검사: [{ label, ok, got }]
export function judge(scene, s) {
  const t = s.top;
  const shotMax = scene.auto ? KICK_LIMITS.autoShotDeg : KICK_LIMITS.shotDeg;
  return [
    { label: `${scene.name}: 손과 총이 한 장에 ${KICK_LIMITS.framePx}px 안`, ok: t.pxMax <= KICK_LIMITS.framePx, got: `${t.pxMax.toFixed(1)}px (${t.action} ${(t.progress * 100).toFixed(0)}%)` },
    { label: `${scene.name}: 총 방향이 한 장에 ${KICK_LIMITS.frameDeg}도 안`, ok: s.topDeg.gunDeg <= KICK_LIMITS.frameDeg, got: `${s.topDeg.gunDeg.toFixed(2)}도 (${s.topDeg.action} ${(s.topDeg.progress * 100).toFixed(0)}%)` },
    { label: `${scene.name}: 한 발에 총 방향 ${shotMax}도 안`, ok: s.peak.deg <= shotMax, got: `${s.peak.deg.toFixed(2)}도, 총구 ${s.peak.px.toFixed(0)}px` },
    { label: `${scene.name}: 끊겨 툭 튀지 않는다 (240Hz 한 장이 60Hz 의 ${KICK_LIMITS.jumpRatio} 배 안)`, ok: t.pxMax <= 8 || s.ratio <= KICK_LIMITS.jumpRatio, got: `${s.ratio.toFixed(2)}배` },
    { label: `${scene.name}: 시점이 한 장에 ${KICK_LIMITS.camDeg}도 안`, ok: s.cam <= KICK_LIMITS.camDeg, got: `${s.cam.toFixed(2)}도` },
    { label: `${scene.name}: 한 발의 시점 반동이 한 장에 ${KICK_LIMITS.camShare * 100}% 안`, ok: s.aim.camShare <= KICK_LIMITS.camShare, got: `${(s.aim.camShare * 100).toFixed(0)}% (반동 ${s.aim.kickMax.toFixed(2)}도)` },
    { label: `${scene.name}: 쏜 탄이 직전 조준점 그대로 나간다 (${KICK_LIMITS.shotOffDeg}도 안)`, ok: s.aim.shots > 0 && s.aim.shotOff <= KICK_LIMITS.shotOffDeg, got: `${s.aim.shotOff.toFixed(5)}도, ${s.aim.shots}발` },
    { label: `${scene.name}: 조준점이 어긋나는 것은 ${KICK_LIMITS.offAimTicks}틱 안`, ok: s.aim.offAimTicks <= KICK_LIMITS.offAimTicks, got: `${s.aim.offAimTicks.toFixed(2)}틱, 가장 크게 ${s.aim.offAimMax.toFixed(2)}도` },
  ];
}

// 장면 하나를 60Hz 와 240Hz 로 재서 요약까지
export async function measureScene(page, scene, sway = true, viewKick = true) {
  const m60 = await measure(page, scene, 1, sway, viewKick);
  const d60 = deltas(m60);
  const d240 = deltas(await measure(page, scene, 4, sway, viewKick));
  return { s: summarize(d60, d240, m60.shots), d60, d240, shots: m60.shots };
}
