// 폭발의 겉모습 검사 (docs/하네스.md 47장). 금은 docs/화풍.md 2.5 의 '폭발 기준표' 에서 읽는다.
// 세 부분이다.
//   dev    개발 빌드에서 게임 시계를 한 틱씩 넘기며 표의 스물두 줄을 잰다 (불덩이, 연기, 파편, 그을음,
//          화면 흔들림과 순간 밝아짐, 거리에 따라 줄어듦, 담 뒤, 소리와 같은 틱). 자리마다 사진도 찍는다.
//   frames 폭발 넷을 한꺼번에 터뜨리고 연막 안에서도 터뜨려, 볕골 여섯 자리에서 프레임을 잰다 (같은 자리의 터뜨리지 않은 판과 나란히)
//          (금은 docs/화풍.md 3.2 의 50 이상. 실제 크롬 + 그래픽 카드, 개발 빌드를 하네스로 터뜨린다).
//   live   배포 빌드를 실제 크롬과 그래픽 카드로 띄워 사람처럼 수류탄을 던지고, 그린 장을 모두 받아
//          영상과 '시간 순서로 늘어놓은 장면 그림' 을 만든다 (가까이, 중간, 멀리, 실내). 사람이 눈으로 본다.
//
//   cd harness && npm run blast                         # 셋 다
//   cd harness && npm run blast -- --part dev
//   cd harness && npm run blast -- --part frames
//   cd harness && npm run blast -- --part live
//   cd harness && npm run blast -- --part live --client ../../before/client --label 고치기전
// 결과: harness-output/blast-<시각>/

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import * as CONFIG from "../client/src/config.js";
import { build, makeVideo, serveStatic, sheet } from "./playlive.mjs";
import { CLIENT, exitWith, launch, launchLive, liveGpu, makeOutDir, pointerLockStandIn, registerFrames, ROOT, startServer, table, VIEWPORT } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const PART = opt("--part", "all");
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const EYE = CONFIG.PLAYER.eyeHeight;
const TICK = CONFIG.TICK_RATE;

// ------------------------------------------------------------ 금 (docs/화풍.md 2.5)

const DOC = join(ROOT, "docs", "화풍.md");
const md = readFileSync(DOC, "utf8");
function readTable(name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/화풍.md 에 '${name}' 표 표시가 없다`);
  return m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
}
const num = (s) => (s === "-" ? null : Number(s.replace(/[^0-9.]/g, "")));
const T = {};
for (const [label, key, min, max] of readTable("폭발 기준표")) T[key.replace(/`/g, "")] = { label, min: num(min), max: num(max) };
const NEED = ["fire_ticks", "fire_pieces", "fire_size", "fire_grow", "smoke_seconds", "smoke_size", "smoke_pieces", "smoke_rise",
  "debris", "debris_seconds", "debris_reach", "scorch", "scorch_size", "scorch_keep", "shake_deg", "shake_seconds",
  "light_near", "light_seconds", "far_shake", "far_light", "hidden", "sound_tick"];
for (const k of NEED) if (!T[k]) throw new Error(`docs/화풍.md 2.5 의 폭발 기준표에 '${k}' 줄이 없다`);

const out = makeOutDir("blast");
const checks = [];
// 금과 견준다. got 이 null 이면 '못 잼' 으로 떨어진다 (고치기 전 판에는 재는 값 자체가 없다)
function check(key, got, text = null) {
  const t = T[key];
  const ok = got !== null && got !== undefined && Number.isFinite(got) && (t.min === null || got >= t.min - 1e-9) && (t.max === null || got <= t.max + 1e-9);
  const band = t.min !== null && t.max !== null ? (t.min === t.max ? `${t.min}` : `${t.min} ~ ${t.max}`) : t.min !== null ? `${t.min} 이상` : `${t.max} 이하`;
  checks.push({ key, label: t.label, got: text ?? (got === null || got === undefined || !Number.isFinite(got) ? "못 잼" : String(+Number(got).toFixed(3))), band, ok });
  return ok;
}

// ------------------------------------------------------------ 재는 자리 (docs/화풍.md 2.5)

// 눈에서 터진 자리까지가 꼭 3m, 12m 이 되게 수평 거리를 잡는다 (눈 1.7m, 터진 자리 0.05m)
const BZ = 0.05;
const flat = (d) => +Math.sqrt(d * d - (EYE - BZ) ** 2).toFixed(3);
const SCENES = {
  look3: { label: "바라보고 3m (동쪽 큰길)", place: { x: 74, y: 22, yaw: 0, pitch: -24 }, at: [74, 22 + flat(3), BZ] },
  away3: { label: "등지고 3m (동쪽 큰길)", place: { x: 74, y: 22, yaw: 180, pitch: 0 }, at: [74, 22 + flat(3), BZ] },
  away12: { label: "등지고 12m (동쪽 큰길)", place: { x: 74, y: 22, yaw: 180, pitch: 0 }, at: [74, 22 + flat(12), BZ] },
  hidden: { label: "담 뒤 (가운데 길 동쪽 두께 2m 담)", place: { x: 67.4, y: 46, yaw: 270, pitch: 0 }, at: [71.35, 46, BZ] },
  indoor: { label: "실내 (시장 골목 가게 안)", place: { x: 33, y: 13, yaw: 270, pitch: -24 }, at: [33 + flat(3), 13, BZ] },
};

// ------------------------------------------------------------ 픽셀 밝기 (docs/화풍.md 2.5: 0.2126R + 0.7152G + 0.0722B)

function meanLuma(png) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  const b = r.stdout;
  let s = 0;
  for (let i = 0; i < b.length; i += 3) s += 0.2126 * b[i] + 0.7152 * b[i + 1] + 0.0722 * b[i + 2];
  return (s / (b.length / 3)) || 0;
}

// ------------------------------------------------------------ 개발 빌드: 틱마다 재기

// 한 자리에서 터뜨리고 틱마다 상태를 적는다. shotTicks 에 든 틱은 사진도 찍는다 (평균 밝기를 함께 잰다)
// 한 번 묻는 데 30초를 넘기면 멈춘 것으로 보고 던진다 (2026-11-06 한 판이 장면 사이에서 CPU 0 으로 10분 넘게 멈췄다.
// 끝나지 않는 기다림은 결과를 내지 않고 편 마무리를 붙잡는다)
const ASK_MS = 30_000;
// 브라우저를 닫는다. 멈춘 페이지가 있으면 close() 가 끝나지 않아 검사째 붙잡힌다 (2026-11-07 30초 제한이 터진 뒤
// CPU 0 으로 30분 넘게 멈췄다). 10초 안에 닫히지 않으면 기다리지 않고 넘어간다 (남은 크롬은 lib.mjs 의 뒷정리가 끈다)
async function closeBrowser(browser) {
  let timer;
  await Promise.race([browser.close().catch(() => {}), new Promise((r) => (timer = setTimeout(r, 10_000)))]);
  clearTimeout(timer);
}

// 어디까지 왔는지 바로 적는다 (멈추면 마지막 줄이 멈춘 자리다. 표는 끝에 한꺼번에 찍는다)
const note = (text) => process.stderr.write(`  [${new Date().toTimeString().slice(0, 8)}] ${text}\n`);

function ask(page, fn, a) {
  let timer;
  return Promise.race([
    page.evaluate(fn, a).finally(() => clearTimeout(timer)),
    new Promise((_, no) => (timer = setTimeout(() => no(new Error(`하네스가 ${ASK_MS / 1000}초 안에 답하지 않았다 (페이지가 멈췄거나 다시 불렸다)`)), ASK_MS))),
  ]);
}

async function run(page, scene, { ticks = 300, shotTicks = [], name = "" } = {}) {
  const H = (fn, a) => ask(page, fn, a);
  note(`재기 시작: ${name || scene.label}`);
  await H(({ place }) => {
    const h = window.__harness;
    h.setShooting(false);
    h.resetWeapon();
    h.clearImpacts();
    h.placePlayer(place);
    h.resetHealth();
    h.step(20);
  }, { place: scene.place });
  await H(() => window.__harness.frame());
  const before = await page.screenshot({ type: "png" });
  const base = meanLuma(before);
  if (name) writeFileSync(join(out, `${name}-터지기전.png`), before);
  const trace = [];
  const shots = [];
  const first = await H(({ at }) => {
    const h = window.__harness;
    const t = h.state().tick;
    h.detonate("frag", at, { live: true });
    // 폭발 피해로 생긴 움찔(sim 의 반동)을 0 으로 되돌린다. 그것은 맞아서 흔들린 것이고, 여기서 재는 것은
    // 폭발이 화면에만 더한 흔들림이다. 움찔을 두면 시점이 위로 돌아 화면 밝기까지 달라진다 (하늘이 더 들어온다)
    h.resetWeapon();
    h.resetHealth();
    return t;
  }, { at: scene.at });
  for (let i = 0; i <= ticks; i++) {
    const st = await H(async (n) => {
      const h = window.__harness;
      if (n > 0) h.step(n);
      await h.frame();
      const s = h.state();
      return {
        tick: s.tick,
        blast: s.blast ?? null,
        particles: s.impacts.particles.map((q) => ({ type: q.type, material: q.material, born: q.born, ticks: q.ticks, at: q.at })),
        scorches: s.impacts.scorches ?? null,
        view: { yaw: s.view.yaw, pitch: s.view.pitch },
        recoil: { yaw: s.recoil.yaw, pitch: s.recoil.pitch },
      };
    }, i === 0 ? 0 : 1);
    trace.push(st);
    if (shotTicks.includes(i)) {
      const png = await page.screenshot({ type: "png" });
      if (name) writeFileSync(join(out, `${name}-${String(i).padStart(3, "0")}틱.png`), png);
      shots.push({ i, luma: meanLuma(png) });
    }
  }
  const sounds = await H((t) => window.__harness.sounds(t).filter((s) => s.name === "burst"), first);
  return { scene, base, trace, shots, sounds, first };
}

// 자리를 등지고 선 판에서: 흔들린 각도(도)와 화면이 밝아진 배율
function shakeAndLight(r) {
  const yaw0 = r.scene.place.yaw;
  const pitch0 = r.scene.place.pitch;
  // 흔들림: state().blast.shake 가 있으면 그것, 없으면 카메라 각도가 선 자리에서 벗어난 양으로 잰다
  // (고치기 전 판에는 blast 가 없다. 카메라로 재면 어느 판에서든 같은 것을 본다)
  // 카메라가 선 자리에서 벗어난 각도에서 sim 의 반동을 뺀다 (반동은 0 으로 되돌려 두었지만, 남아 있으면 빼고 본다)
  const degOf = (st) => {
    const dy = ((st.view.yaw - yaw0 - st.recoil.yaw + 540) % 360) - 180;
    const dp = st.view.pitch - pitch0 - st.recoil.pitch;
    return Math.hypot(dy, dp);
  };
  const shake = r.trace.map(degOf);
  const maxShake = Math.max(...shake);
  // 0 으로 돌아오기까지: 마지막으로 0.02도 넘던 틱 + 1
  let last = -1;
  shake.forEach((v, i) => {
    if (v > 0.02) last = i;
  });
  const lightMax = Math.max(...r.shots.map((s) => s.luma / r.base));
  // 1.02배 아래로 돌아오기까지: 마지막으로 1.02배를 넘던 사진의 틱 + 1
  let lastLight = -1;
  for (const s of r.shots) if (s.luma / r.base > 1.02) lastLight = s.i;
  return { maxShake, shakeTicks: last + 1, lightMax, lightTicks: lastLight + 1 };
}

async function devPart() {
  const server = await startServer(5197, CLIENT_DIR);
  const { browser, page, consoleErrors } = await launch();
  const rows = [];
  try {
    await page.goto(`${server.url}?harness=1`);
    await page.waitForFunction(() => window.__harness, null, { timeout: 120_000 });
    await page.evaluate(() => window.__harness.pause());

    // 1) 바라보고 3m: 불덩이, 연기, 파편, 그을음, 소리와 같은 틱
    const look = await run(page, SCENES.look3, { ticks: 300, shotTicks: [0, 1, 2, 4, 8, 16, 30, 60, 120, 240, 300], name: "바라보고3m" });
    const fires = look.trace.map((st) => st.blast?.fires?.[0] ?? null);
    const fireTicks = fires.filter(Boolean).length;
    const firePieces = Math.max(0, ...fires.filter(Boolean).map((f) => f.pieces));
    const fireSizes = fires.filter(Boolean).map((f) => f.size);
    const fireSize = fireSizes.length ? Math.max(...fireSizes) : null;
    const fireGrow = fireSizes.length ? fireSize / fireSizes[0] : null;
    const smokes = look.trace.map((st) => st.blast?.smokes?.[0] ?? null);
    const smokeTicks = smokes.filter(Boolean).length;
    const smokePieces = Math.max(0, ...smokes.filter(Boolean).map((s) => s.pieces));
    const smokeSize = smokes.filter(Boolean).length ? Math.max(...smokes.filter(Boolean).map((s) => s.size)) : null;
    const smokeRise = smokes.filter(Boolean).length ? Math.max(...smokes.filter(Boolean).map((s) => s.rise)) : null;
    // 파편: 터진 틱에 생긴 입자 (총알 부스러기와 가르려고 터진 틱으로 고른다)
    const bornAt = (st) => st.particles.filter((q) => q.born === look.first);
    const debris = Math.max(...look.trace.map((st) => bornAt(st).length));
    const debrisLast = look.trace.map((st, i) => (bornAt(st).length ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    const reach = Math.max(0, ...look.trace.flatMap((st) => bornAt(st).map((q) => Math.hypot(q.at[0] - look.scene.at[0], q.at[1] - look.scene.at[1]))));
    const scorchTrace = look.trace.map((st) => st.scorches);
    const hasScorch = scorchTrace.some((s) => s !== null);
    const scorch = hasScorch ? Math.max(...scorchTrace.map((s) => (s ?? []).length)) : null;
    const scorchSize = hasScorch ? Math.max(0, ...scorchTrace.flatMap((s) => (s ?? []).map((q) => q.size))) : null;
    // 10초 뒤에도 남아 있는지 (틱만 넘기고 그리지 않는다)
    const keep = await page.evaluate((n) => {
      const h = window.__harness;
      h.step(n);
      const s = h.state();
      return s.impacts.scorches ? s.impacts.scorches.length : null;
    }, 10 * TICK);
    check("fire_ticks", fireTicks || null);
    check("fire_pieces", firePieces || null);
    check("fire_size", fireSize);
    check("fire_grow", fireGrow);
    check("smoke_seconds", smokeTicks ? smokeTicks / TICK : null);
    check("smoke_size", smokeSize);
    check("smoke_pieces", smokePieces || null);
    check("smoke_rise", smokeRise);
    check("debris", debris || null);
    check("debris_seconds", debris ? (debrisLast + 1) / TICK : null);
    check("debris_reach", debris ? reach : null);
    check("scorch", scorch);
    check("scorch_size", scorchSize);
    check("scorch_keep", keep ? 10 : null, keep ? `10초 뒤 ${keep}개` : "못 잼");
    // 소리와 같은 틱: 하네스로 바로 터뜨리지 않고 **사람처럼 던져** sim 이 터뜨리게 하고 잰다.
    // 멈춘 시계에서 바로 터뜨리는 길(detonate)은 소리 기록의 틱이 한 틱 앞선다 (소리 기록은 틱을 넘긴 뒤에 적는 것을
    // 셈해 game.tick - 1 로 적는다). 게임이 도는 길에서 재야 화면과 소리가 같은 틱인지 알 수 있다
    const sound = await page.evaluate(({ place, aim }) => {
      const h = window.__harness;
      h.resetWeapon();
      h.resetHealth();
      h.clearImpacts();
      h.placePlayer(place);
      h.selectSlot(4);
      h.step(1);
      h.step(Math.max(0, h.state().weapon.drawEndTick - h.state().tick));
      h.aimAt(aim);
      const t0 = h.state().tick;
      h.shoot();
      const thrown = h.step(1).find((e) => e.type === "throw");
      let burst = null;
      let fireTick = null;
      for (let i = 0; i < 180 && fireTick === null; i++) {
        const b = h.step(1).find((e) => e.type === "burst");
        if (b) burst = b;
        fireTick = h.state().blast?.fires?.[0]?.tick ?? null;
      }
      const s = h.sounds(t0).find((x) => x.name === "burst");
      return { thrown: thrown?.tick ?? null, burst: burst?.tick ?? null, soundTick: s?.tick ?? null, fireTick };
    }, { place: SCENES.look3.place, aim: [SCENES.look3.at[0], SCENES.look3.at[1], 0.1] });
    const soundTick = sound.soundTick;
    const fireTick = sound.fireTick;
    check("sound_tick", soundTick !== null && fireTick !== null ? Math.abs(soundTick - fireTick) : null,
      soundTick === null || fireTick === null ? `소리 ${soundTick ?? "없음"}, 그림 ${fireTick ?? "없음"}` : `${Math.abs(soundTick - fireTick)} (던짐 ${sound.thrown}틱, 터짐 ${sound.burst}틱, 소리 ${soundTick}틱, 그림 ${fireTick}틱)`);
    rows.push(["바라보고 3m", `불덩이 ${fireTicks}틱 조각 ${firePieces}개 지름 ${(fireSize ?? 0).toFixed(2)}m, 연기 ${smokeTicks}틱 ${smokePieces}조각, 파편 ${debris}개, 그을음 ${scorch ?? 0}개`]);

    // 2) 등지고 3m: 흔들림과 밝아짐
    const away = await run(page, SCENES.away3, { ticks: 90, shotTicks: [0, 1, 2, 3, 4, 6, 8, 12, 20, 30, 60], name: "등지고3m" });
    const a3 = shakeAndLight(away);
    check("shake_deg", a3.maxShake || null);
    check("shake_seconds", a3.maxShake > 0.02 ? a3.shakeTicks / TICK : null);
    check("light_near", a3.lightMax);
    check("light_seconds", a3.lightMax > 1.02 ? a3.lightTicks / TICK : null);
    rows.push(["등지고 3m", `흔들림 ${a3.maxShake.toFixed(2)}도 ${(a3.shakeTicks / TICK).toFixed(2)}초, 밝아짐 ${a3.lightMax.toFixed(3)}배 ${(a3.lightTicks / TICK).toFixed(2)}초 (터지기 전 밝기 ${away.base.toFixed(1)})`]);

    // 3) 등지고 12m: 거리에 따라 줄어듦
    const far = await run(page, SCENES.away12, { ticks: 60, shotTicks: [0, 1, 2, 3, 4, 6, 8, 12, 20], name: "등지고12m" });
    const f12 = shakeAndLight(far);
    check("far_shake", a3.maxShake > 0 ? f12.maxShake / a3.maxShake : null,
      a3.maxShake > 0 ? `${(f12.maxShake / a3.maxShake).toFixed(3)} (12m ${f12.maxShake.toFixed(2)}도 / 3m ${a3.maxShake.toFixed(2)}도)` : "못 잼");
    check("far_light", a3.lightMax > 1.001 ? (f12.lightMax - 1) / (a3.lightMax - 1) : null,
      a3.lightMax > 1.001 ? `${((f12.lightMax - 1) / (a3.lightMax - 1)).toFixed(3)} (12m ${f12.lightMax.toFixed(3)}배 / 3m ${a3.lightMax.toFixed(3)}배)` : "못 잼");
    rows.push(["등지고 12m", `흔들림 ${f12.maxShake.toFixed(2)}도, 밝아짐 ${f12.lightMax.toFixed(3)}배`]);

    // 4) 담 뒤: 흔들림도 밝아짐도 없다
    const hid = await run(page, SCENES.hidden, { ticks: 60, shotTicks: [0, 1, 2, 3, 4, 6, 8, 12, 20], name: "담뒤" });
    const h0 = shakeAndLight(hid);
    // 담 뒤는 '게임이 더한 것' 으로 잰다: 카메라를 흔든 각도와 화면을 덮은 짙기. 화면 평균 밝기로 재면 담을 넘어온
    // 파편 한 조각 같은 **제대로 보이는 것**까지 세어 0 이 될 수 없다 (2026-11-06 에 0.0004 가 나왔다).
    // 고치기 전 판처럼 그 값이 아예 없으면 '못 잼' 으로 떨어진다
    const hasBlast = hid.trace.some((st) => st.blast);
    const hidShake = hasBlast ? Math.max(0, ...hid.trace.map((st) => st.blast?.shake?.deg ?? 0)) : null;
    const hidLight = hasBlast ? Math.max(0, ...hid.trace.map((st) => st.blast?.light ?? 0)) : null;
    const hidden = hasBlast ? Math.max(hidShake, hidLight) : null;
    check("hidden", hidden, hasBlast
      ? `${hidden.toFixed(3)} (흔들림 ${hidShake.toFixed(2)}도, 덮개 ${hidLight.toFixed(3)}, 화면 밝기 ${h0.lightMax.toFixed(3)}배)`
      : "못 잼");
    rows.push(["담 뒤 3.95m", `게임이 더한 흔들림 ${hidShake === null ? "못 잼" : hidShake.toFixed(2) + "도"}, 덮개 ${hidLight === null ? "못 잼" : hidLight.toFixed(3)}, 카메라 ${h0.maxShake.toFixed(2)}도, 화면 밝기 ${h0.lightMax.toFixed(3)}배`]);

    // 5) 실내: 사진과 참고 (천장 아래에서도 불덩이와 연기가 생긴다)
    const ind = await run(page, SCENES.indoor, { ticks: 180, shotTicks: [0, 2, 4, 8, 16, 30, 60, 120, 180], name: "실내3m" });
    const indFire = ind.trace.filter((st) => st.blast?.fires?.length).length;
    const indSmoke = ind.trace.filter((st) => st.blast?.smokes?.length).length;
    rows.push(["실내 3m", `불덩이 ${indFire}틱, 연기 ${indSmoke}틱, 파편 ${Math.max(0, ...ind.trace.map((st) => st.particles.filter((q) => q.born === ind.first).length))}개`]);

    writeFileSync(join(out, "개발빌드.json"), JSON.stringify({ scenes: Object.fromEntries(Object.entries({ look3: look, away3: away, away12: far, hidden: hid, indoor: ind }).map(([k, r]) => [k, { label: r.scene.label, place: r.scene.place, at: r.scene.at, base: r.base, shots: r.shots, sounds: r.sounds, trace: r.trace }])) }, null, 1));
    return { rows, consoleErrors: consoleErrors.slice() };
  } finally {
    await closeBrowser(browser);
    server.stop();
  }
}

// ------------------------------------------------------------ 프레임: 한꺼번에 터뜨리기와 연막 안 (실제 크롬 + 그래픽 카드)

// 눈높이 그림과 같은 여섯 자리 (harness/mapperf.mjs 의 SHOTS 와 같다). 게임 안에서 재므로 평면도 좌표에 선다
const SPOTS6 = [["시장 골목", 26, 12, 0], ["장터 안", 9, 47, 25], ["가운데 마당", 38, 38, 50],
  ["동쪽 큰길", 74, 16, 0], ["우물터 남문에서", 84, 57, 0], ["수비 광장", 40, 88, 95]];
const FPS_MIN = 50; // docs/화풍.md 3.2
// 한 번 재는 장 수와 되풀이 수. 처음에는 한 번 120장(2초)이었다: 느린 1% 가 120장 가운데 두 번째로 느린 장 하나라
// 운영체제가 끼어든 장 둘에 초당 47~48장으로 떨어졌고, 남는 연기(2.5초)보다 창이 짧았다. 같은 자리에서 아무것도 터뜨리지
// 않은 판과 5,400장씩 견주면 느린 1% 가 18.50ms 와 18.60ms 로 같았다 (2026-11-07, docs/하네스.md 47장). 금은 그대로 50 이다
const FRAME_WINDOW = 300; // 5초: 불덩이, 파편, 연기가 다 지나간다
const FRAME_REPS = 3; // 자리와 종류마다 900장을 모아 느린 1% (아홉 번째로 느린 장)
const FRAME_KINDS = ["터뜨리지 않음", "폭발 넷", "연막 안 폭발"];

async function framesPart() {
  const server = await startServer(5198, CLIENT_DIR);
  const browser = await launchLive();
  const page = await browser.newPage({ viewport: VIEWPORT });
  const rows = [];
  let worst = { fps: Infinity };
  try {
    await page.goto(`${server.url}?harness=1`);
    await page.waitForFunction(() => window.__harness, null, { timeout: 120_000 });
    const gpu = await liveGpu(page);
    await page.evaluate(() => window.__harness.pause());
    // 자리와 종류마다 FRAME_REPS 번 재어 모은 장으로 느린 1% 를 낸다 (한 번은 FRAME_WINDOW 장, 폭발의 한살이를 다 덮는다).
    // 같은 자리에서 아무것도 터뜨리지 않은 판도 같은 셈으로 재어 나란히 적는다 (폭발이 더한 몫이 보이게, 그 판은 금으로 가르지 않는다)
    const got = new Map(); // `${name}|${kind}` -> { ms: [], calls, tris }
    for (let rep = 0; rep < FRAME_REPS; rep++) {
      note(`프레임 ${rep + 1}/${FRAME_REPS} 번째`);
      for (const [name, x, y, yaw] of SPOTS6) {
        for (const kind of FRAME_KINDS) {
          // 선 자리에서 2~3.8m 앞 바닥에 넷을 한꺼번에 (연막 안은 연막을 먼저 터뜨려 연기 안에서)
          const r = await page.evaluate(async ({ x, y, yaw, kind, frames }) => {
            const h = window.__harness;
            const rad = (yaw * Math.PI) / 180;
            const ahead = (d) => [x - Math.sin(rad) * d, y + Math.cos(rad) * d, 0.05];
            h.resetWeapon(); // 앞 자리에서 터뜨린 연막 구름도 걷는다 (남으면 '터뜨리지 않음' 판에 연막이 그려진다)
            h.clearImpacts();
            h.placePlayer({ x, y, yaw, pitch: -10 });
            h.step(20);
            if (kind === "연막 안 폭발") {
              h.detonate("smoke", ahead(1.2), { live: true });
              h.step(70); // 연기가 다 퍼지기까지 (growTicks 60)
            }
            // 실제 시계로 그리는 동안 터뜨린다: 시계를 풀고 한 장마다 걸린 시간을 적는다
            const ms = [];
            let peak = null; // 터뜨린 뒤 40장째(0.67초, 불덩이와 연기가 한창일 때) 그린 양
            h.resume();
            await new Promise((done) => {
              let last = performance.now();
              let fired = false;
              const step = () => {
                const now = performance.now();
                ms.push(now - last);
                last = now;
                if (!fired && ms.length === 10) {
                  fired = true;
                  if (kind !== "터뜨리지 않음") for (const d of [2.0, 2.6, 3.2, 3.8]) h.detonate("frag", ahead(d), { live: true });
                }
                if (ms.length === 50) peak = h.renderNow();
                if (ms.length < frames) requestAnimationFrame(step);
                else done();
              };
              requestAnimationFrame(step);
            });
            h.pause();
            return { ms: ms.slice(10), calls: peak.calls, tris: peak.triangles };
          }, { x, y, yaw, kind, frames: 10 + FRAME_WINDOW });
          const key = `${name}|${kind}`;
          const g = got.get(key) ?? { ms: [], calls: 0, tris: 0 };
          g.ms.push(...r.ms);
          g.calls = Math.max(g.calls, r.calls);
          g.tris = Math.max(g.tris, r.tris);
          got.set(key, g);
        }
      }
    }
    for (const [name] of SPOTS6) {
      for (const kind of FRAME_KINDS) {
        const g = got.get(`${name}|${kind}`);
        const ms = [...g.ms].sort((a, b) => a - b);
        const mid = ms[Math.floor(ms.length / 2)];
        const p99 = ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.99))];
        const fps = 1000 / p99;
        const judged = kind !== "터뜨리지 않음";
        rows.push([name, kind, `${ms.length}장`, `${mid.toFixed(1)}ms`, `${p99.toFixed(1)}ms`, fps.toFixed(0), `${ms.filter((v) => v > 20).length}장`, `${g.calls}번`, g.tris.toLocaleString(), judged ? (fps >= FPS_MIN ? "통과" : "넘음") : "견줌"]);
        if (judged && fps < worst.fps) worst = { fps, name, kind, p99 };
      }
    }
    writeFileSync(join(out, "프레임.json"), JSON.stringify({ gpu, rows, worst, fpsMin: FPS_MIN }, null, 1));
    return { rows, worst, gpu };
  } finally {
    await closeBrowser(browser);
    server.stop();
  }
}

// ------------------------------------------------------------ 배포 빌드를 사람처럼 (영상과 장면 그림)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 도는 각(도)을 마우스 픽셀로 (crosshair.mjs 와 같은 셈)
const degPx = (deg) => Math.round(((deg * Math.PI) / 180) / CONFIG.VIEW.mouseSensitivity);
// 마우스를 잠글 때 누르는 자리. 화면 안에서만 움직일 수 있으므로(가운데에서 누르면 아래로 46도, 옆으로 80도까지다),
// 오른쪽 위에서 눌러 아래로 65도, 왼쪽으로 115도까지 돌 수 있게 한다 (가까이 던지려면 아래로, 실내로 들어가 방 안을 보려면 왼쪽으로)
const BASE = { x: 1180, y: 200 };

// 사람처럼 수류탄을 던진다: 네 장면 (가까이, 중간, 멀리, 실내)
async function throwScenes(page, mark) {
  const m = page.mouse;
  const k = { press: (code) => page.keyboard.press(code, { delay: 90 }) };
  const hud = () => page.evaluate(() => ({ weapon: document.querySelector("#weapon").textContent, ammo: document.querySelector("#ammo").textContent }));
  // yaw: 선 자리에서 왼쪽으로 돈 각(도), pitch: 올려다본 각(도, - 는 아래)
  const look = async (pitch, yaw = 0) => {
    await m.move(BASE.x - degPx(yaw), BASE.y + degPx(-pitch), { steps: 8 });
    await sleep(250);
  };
  const toss = async () => {
    await m.down();
    await sleep(70);
    await m.up();
  };
  // 수류탄을 꺼낸다 (4). 처음 꺼내기는 마우스를 잠그는 동안 끝나지 않게 소총을 거쳐 꺼낸다
  await k.press("Digit1");
  await sleep(600);
  await k.press("Digit4");
  await sleep(900);
  const held = await hud();

  mark("가까이: 내려다보고 던짐");
  await look(-64);
  await toss();
  await sleep(300);
  await look(-30); // 던지고 나서 굴러간 쪽을 본다 (발밑만 보면 터지는 자리가 화면 밖이다)
  await sleep(4450);

  mark("중간: 똑바로 보고 던짐");
  await look(0);
  await toss();
  await sleep(5000);

  mark("멀리: 올려다보고 던짐");
  await look(14);
  await toss();
  await sleep(5200);

  mark("실내로 들어가기");
  await look(0);
  // 공격 시작 자리(attack_3, 50, 10)에서 남서쪽으로 걸어 가게(공격 시작 서쪽 광) 안으로
  await page.keyboard.down("KeyS");
  await page.keyboard.down("KeyA");
  await sleep(1150);
  await page.keyboard.up("KeyS");
  await sleep(500);
  await page.keyboard.up("KeyA");
  await sleep(700);

  // 가게 안에서 북쪽을 보면 열린 출입구 너머 길로 던지게 된다 (2026-11-06 첫 판). 왼쪽으로 돌아 방 안의 서쪽 담을 본다
  // 안쪽 담(3m 앞)에 맞혀 떨어뜨린다. 내려다보고 던지면 바닥에서 튀어 발밑이나 등 뒤에서 터져 화면에 들지 않았다
  mark("실내: 내려다보고 던짐");
  await look(-5, 90);
  await toss();
  await sleep(300);
  await look(-64, 90); // 방이 좁아 담에 맞은 수류탄이 발 앞 1m 남짓에 떨어진다. 그 자리를 내려다본다
  await sleep(4650);
  mark("끝");
  return { held };
}

// 장마다 평균 밝기 (영상에서 폭발한 장을 찾는 데 쓴다)
function frameLuma(frameDir, count) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", join(frameDir, "%05d.jpg"), "-vf", "scale=160:90,format=gray", "-f", "rawvideo", "-"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  const n = 160 * 90;
  return Array.from({ length: Math.min(count, r.stdout.length / n) }, (_, i) => {
    const b = r.stdout.subarray(i * n, (i + 1) * n);
    let s = 0;
    for (let j = 0; j < b.length; j++) s += b[j];
    return s / b.length;
  });
}

async function livePart() {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-blast-"));
  await build(CLIENT_DIR, dist);
  const stat = await serveStatic(dist, 5199);
  const browser = await launchLive();
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.addInitScript({ content: `(${pointerLockStandIn})()` });
  const dir = join(out, `${LABEL}-배포빌드`);
  mkdirSync(join(dir, "장"), { recursive: true });
  registerFrames(join(dir, "장"), join(dir, "화면.webm"));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (mm) => mm.type() === "error" && errors.push(mm.text()));
  try {
    // 공격 시작 가운데 자리에서 (남쪽 장마당. 북쪽으로 길이 트여 있고 서쪽에 가게가 있다)
    await page.goto(`${stat.url}?spawn=attack_3`);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
    const gpu = await liveGpu(page);
    const cdp = await page.context().newCDPSession(page);
    const times = [];
    cdp.on("Page.screencastFrame", async (f) => {
      times.push(f.metadata.timestamp);
      writeFileSync(join(dir, "장", String(times.length).padStart(5, "0") + ".jpg"), Buffer.from(f.data, "base64"));
      await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    });
    let locked = false;
    for (let i = 0; i < 5 && !locked; i++) {
      await page.mouse.click(BASE.x, BASE.y);
      await sleep(500);
      locked = await page.evaluate(() => !!document.pointerLockElement && document.querySelector("#overlay")?.hidden === true);
    }
    const marks = [];
    const mark = (name) => (note(`장면: ${name}`), marks.push({ name, t: Date.now() / 1000 }));
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
    const { held } = await throwScenes(page, mark);
    await cdp.send("Page.stopScreencast");
    await sleep(200);
    await cdp.detach();
    await page.keyboard.press("Escape");

    const luma = frameLuma(join(dir, "장"), times.length);
    // 받은 장을 실제 시각 간격 그대로 영상으로 묶는다 (사람이 돌려 본다. 낱장은 끝날 때 지운다)
    makeVideo(join(dir, "장"), times.slice(0, luma.length), join(dir, "화면.webm"));
    const segOf = (t) => [...marks].reverse().find((mk) => mk.t <= t)?.name ?? "(시작 전)";
    const frames = times.slice(0, luma.length).map((t, i) => ({ i: i + 1, t: +(t - times[0]).toFixed(3), seg: segOf(t), luma: +luma[i].toFixed(2) }));
    const dts = times.slice(1).map((t, i) => (t - times[i]) * 1000);
    const sorted = [...dts].sort((a, b) => a - b);
    const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
    // 장면마다 '터진 장' 을 찾는다: 그 구간에서 앞 장보다 밝기가 가장 많이 뛴 장
    const scenes = ["가까이: 내려다보고 던짐", "중간: 똑바로 보고 던짐", "멀리: 올려다보고 던짐", "실내: 내려다보고 던짐"];
    const sheets = [];
    for (const [si, s] of scenes.entries()) {
      const fs = frames.filter((f) => f.seg === s);
      if (fs.length < 3) continue;
      // 터진 장: 장면이 시작하고 1.93 ~ 2.10초 사이에서 가장 밝은 장. 던지는 손 동작 0.4초 남짓 뒤에 손을 떠나고
      // 1.6초 뒤에 터지므로, 고친 판에서 터진 장은 네 장면 모두 2.016 ~ 2.034초였다 (게임 시계가 실제 시계와 같이 간다).
      // 넓은 구간(1.2 ~ 3.4초)에서 가장 밝은 장을 고르면, 터져도 화면이 거의 그대로인 고치기 전 판에서는 아무 장이나 집었다
      // (2026-11-06 가까이 장면에서 1.27초). 두 판을 같은 때로 맞추려고 좁은 구간을 쓴다
      const t0 = fs[0].t;
      const win = fs.filter((f) => f.t - t0 >= 1.93 && f.t - t0 <= 2.1);
      const pool = win.length ? win : fs;
      let burst = pool[0];
      let best = -Infinity;
      for (const f of pool) {
        if (f.luma > best) {
          best = f.luma;
          burst = f;
        }
      }
      // 터진 장 앞뒤를 시간 순서로 (장은 60Hz 라 장 수가 곧 틱이다)
      const want = [-30, -6, 0, 2, 4, 8, 16, 30, 60, 90, 120, 180, 240];
      const pick = want.map((d) => fs.find((f) => f.i >= burst.i + d) ?? null).filter(Boolean).filter((f, i, a) => a.findIndex((g) => g.i === f.i) === i);
      const file = (i) => join(dir, "장", String(i).padStart(5, "0") + ".jpg");
      const name = `장면_${si + 1}_${s.split(":")[0]}.png`;
      await sheet(browser, pick.map((f) => file(f.i)), pick.map((f) => `${((f.i - burst.i) / 60).toFixed(2)}초 (${f.i - burst.i}장) 밝기 ${f.luma}`), join(dir, name), 7, 300);
      sheets.push({ scene: s, burst: burst.i, luma: +best.toFixed(2), file: name, frames: pick.map((f) => f.i - burst.i) });
    }
    writeFileSync(join(dir, "기록.json"), JSON.stringify({ label: LABEL, client: CLIENT_DIR, gpu, locked, held, marks, frames, errors, sheets, p99 }, null, 1));
    return { gpu, locked, errors, count: frames.length, meanDt: dts.reduce((s, v) => s + v, 0) / dts.length, p99, sheets, dir };
  } finally {
    await closeBrowser(browser);
    stat.stop();
  }
}

// ------------------------------------------------------------ 돌리기

let failed = 0;
if (PART === "all" || PART === "dev") {
  const r = await devPart();
  console.log(`\n폭발의 겉모습 (금은 docs/화풍.md 2.5, 개발 빌드, 게임 시계)\n`);
  console.log(table(["잰 것", "열쇠", "값", "금", "결과"], checks.map((c) => [c.label, c.key, c.got, c.band, c.ok ? "통과" : "넘음"])));
  console.log(`\n${table(["자리", "잰 것"], r.rows)}`);
  if (r.consoleErrors.length) {
    console.log(`\n콘솔 오류 ${r.consoleErrors.length}개: ${r.consoleErrors.slice(0, 3).join(" / ")}`);
    failed++;
  }
  const bad = checks.filter((c) => !c.ok);
  if (bad.length) console.log(`\n금을 넘은 줄 ${bad.length}개: ${bad.map((c) => c.key).join(", ")}`);
  failed += bad.length;
}
if (PART === "all" || PART === "frames") {
  const r = await framesPart();
  console.log(`\n한꺼번에 터뜨리기와 연막 안 폭발 (${r.gpu}, 금은 docs/화풍.md 3.2 의 초당 ${FPS_MIN}장)\n`);
  console.log(table(["선 자리", "터뜨린 것", "모은 장", "한 장 (가운데)", "한 장 (느린 1%)", "초당 장", "20ms 넘은 장", "그리기 호출", "그린 삼각형", "결과"], r.rows));
  console.log(`\n가장 느린 자리 ${r.worst.name} (${r.worst.kind}): 초당 ${r.worst.fps.toFixed(0)}장 ${r.worst.fps >= FPS_MIN ? "통과" : "넘음"}`);
  if (r.worst.fps < FPS_MIN) failed++;
}
if (PART === "all" || PART === "live") {
  const r = await livePart();
  console.log(`\n배포 빌드를 사람처럼 (${LABEL}, ${CLIENT_DIR}, ${r.gpu})\n`);
  console.log(table(["판", "마우스", "받은 장", "한 장 평균", "한 장 (느린 1%)", "장면 그림", "콘솔 오류"],
    [[LABEL, r.locked ? "잠김" : "안 잠김", `${r.count}장`, `${r.meanDt.toFixed(1)}ms`, `${r.p99.toFixed(1)}ms`, `${r.sheets.length}장`, String(r.errors.length)]]));
  for (const s of r.sheets) console.log(`  ${s.scene}: 터진 장 ${s.burst} (밝기 ${s.luma}), ${s.file}`);
  console.log(`영상과 장면 그림: ${r.dir}`);
  if (!r.locked || r.errors.length || r.sheets.length < 4) failed++;
}
console.log(`\n출력: ${out}`);
exitWith(failed ? 1 : 0, "금을 넘은 줄이 있다 (위 표)");
