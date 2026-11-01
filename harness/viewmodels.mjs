// 1인칭 무기 사진: 게임 안에서 무기 일곱을 차례로 꺼내 1인칭 화면을 찍는다. 무기 모양이나 viewOffset 을 바꿨을 때 돌린다.
//   cd harness && npm run viewmodels   # harness-output/viewmodels-<시각>/<무기 id>.png
// 시작 자리에서 북쪽 골목을 보고 서서, 숫자키와 G 로 무기를 바꾸고 꺼내는 틱이 다 지난 뒤 찍는다.
// 그다음 남쪽 담에 몸을 붙이고(눈에서 담까지 0.32m) 소총, 권총, 칼을 다시 찍는다. 손과 총이 담에 파묻히지 않고
// 그대로 보여야 한다(1인칭 장면은 깊이를 지우고 따로 그린다). 사진 <무기 id>_wall.png
// 무기마다 손과 총을 끈 화면도 찍어 두 화면이 다른 곳을 손과 총이 덮은 곳으로 보고, 덮은 넓이, 오른쪽 절반과
// 아래 절반에 든 몫, 덮은 곳의 상자를 잰다. 기준은 docs/화풍.md 3.1 의 VIEWMODEL_RULES 와 같게 이 파일에 둔다.
// 든 무기가 바라던 것이 아니거나, 덮은 곳이 기준 밖이거나, 콘솔 오류가 있으면 실패한다.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { VIEW } from "../client/src/config.js";
import { WEAPONS } from "../client/src/weapons.js";
import { exitWith, launch, makeOutDir, openHarness, plan, startServer, table } from "./lib.mjs";
import { yard } from "./spots.mjs";

// 무기 id 와 그 무기를 드는 누름 (소총을 든 채 시작한다)
const STEPS = [
  ["rifle", []],
  ["sniper", [["slot", 1]]],
  ["pistol", [["slot", 2]]],
  ["knife", [["slot", 3]]],
  ["frag", [["slot", 4]]],
  ["flash", [["grenade"]]],
  ["smoke", [["grenade"]]],
];

// docs/화풍.md 3.1 과 같은 숫자
const VIEWMODEL_RULES = { coverMin: 0.04, coverMax: 0.25, rightMin: 0.7, lowerMin: 0.85, topMin: 0.45 };
// 소총과 저격총은 화면 오른쪽 아래 4분의 1 쯤을 크게 차지한다 (2026-10-10 두 번째 판이 작다는 판정)
const COVER_MIN = { rifle: 0.12, sniper: 0.12 };

// 손과 총을 켠 사진과 끈 사진의 차이로 덮은 곳을 잰다 (브라우저 안에서 그림을 읽는다)
async function coverage(page, withPng, withoutPng) {
  return page.evaluate(async ([a, b]) => {
    const read = async (b64) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      return g.getImageData(0, 0, bmp.width, bmp.height);
    };
    const [A, B] = await Promise.all([read(a), read(b)]);
    const { width: w, height: h } = A;
    let n = 0, right = 0, lower = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
        if (d <= 24) continue;
        n++;
        if (x >= w / 2) right++;
        if (y >= h / 2) lower++;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    return { cover: n / (w * h), right: n ? right / n : 0, lower: n ? lower / n : 0, box: [x0 / w, y0 / h, x1 / w, y1 / h].map((v) => +v.toFixed(3)) };
  }, [withPng.toString("base64"), withoutPng.toString("base64")]);
}

// 화면 자리 (2026-10-10 권총 판정 뒤 더함): 세상을 숨긴 바탕에서 손과 총(all), 아무것도 없음(none), 손과 팔만(arms) 세 장으로
// 조준점 둘레(가운데 원, 반지름 화면 높이의 RING)와 그 아래 가운데(가로 BELOW_X, 세로 0.5~1)를 덮은 몫, 팔(손 묶음)이 덮은
// 넓이와 그 가운데 녹색 소매의 넓이를 잰다
const RING = 0.1;
// docs/화풍.md 3.1 의 화면 자리 기준. 2026-10-10 저자가 '권총이 화면 한가운데 아래에서 위로 서 있고, 두 팔이 굵은 관처럼 화면
// 아래 절반을 덮어 앞의 군인이 가려진다' 고 판정했을 때, 덮은 넓이(10.4%)와 오른쪽 몫(84%)은 통과했다. 넓이와 몫은 어디를
// 덮는지를 모르고, 총 방향 규칙(arms_v1.py, 좌우 0도)은 총이 조준점을 겨누면 화면에서 세로로 선다는 것을 몰랐다.
// 숫자는 '좋다' 고 한 소총, 저격총, 칼, 수류탄이 잰 값(가운데 아래 0~6.5%, 팔 3.6~7.1%, 소매 1.4~3.1%, 기운 각도 64~70도)에
// 여유를 두고 정했다. 그때 권총은 가운데 아래 51.2%, 팔 10.2%, 소매 6.5%, 기운 각도 23.4도.
// 총이 기운 각도는 소총과 저격총에만 건다: 권총은 손잡이가 슬라이드와 거의 직각이라 손잡이에서 총구로 가는 선이 총열 방향보다
// 손잡이가 기운 정도를 잰다. 권총은 조준점 둘레와 그 아래 가운데, 팔과 소매로 가리고, 기운 각도는 표에만 적는다
const LAYOUT_RULES = { ringMax: 0.01, belowMax: 0.12, armsMax: 0.08, sleeveMax: 0.04, tiltMin: 40, tiltFor: ["rifle", "sniper"] };
const BELOW_X = [0.42, 0.58];
async function layout(page, allPng, nonePng, armsPng) {
  return page.evaluate(async ([a, b, c, ring, bx]) => {
    const read = async (b64) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const cv = new OffscreenCanvas(bmp.width, bmp.height);
      const g = cv.getContext("2d");
      g.drawImage(bmp, 0, 0);
      return g.getImageData(0, 0, bmp.width, bmp.height);
    };
    const [A, B, C] = await Promise.all([read(a), read(b), read(c)]);
    const { width: w, height: h } = A;
    const diff = (P, i) => Math.max(Math.abs(P.data[i] - B.data[i]), Math.abs(P.data[i + 1] - B.data[i + 1]), Math.abs(P.data[i + 2] - B.data[i + 2])) > 24;
    let ringN = 0, ringC = 0, belowN = 0, belowC = 0, arms = 0, sleeve = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const cov = diff(A, i);
        const inRing = Math.hypot(x - w / 2, y - h / 2) <= ring * h;
        const inBelow = x >= bx[0] * w && x <= bx[1] * w && y >= h / 2;
        if (inRing) { ringN++; if (cov) ringC++; }
        if (inBelow) { belowN++; if (cov) belowC++; }
        if (diff(C, i)) {
          arms++;
          const r = C.data[i], g = C.data[i + 1], bl = C.data[i + 2];
          if (g > r + 12 && g > bl + 12) sleeve++;
        }
      }
    }
    return { ring: ringC / ringN, below: belowC / belowN, arms: arms / (w * h), sleeve: sleeve / (w * h) };
  }, [allPng.toString("base64"), nonePng.toString("base64"), armsPng.toString("base64"), RING, BELOW_X]);
}

// 총이 화면에서 기운 각도: 손잡이에서 총구로 가는 선이 화면 세로에서 왼쪽으로 기운 도 (총구가 손잡이보다 왼쪽 위면 +).
// 그 시절 화면의 총은 오른쪽 아래에서 조준점 아래 오른쪽으로 비스듬히 뻗는다. 총구가 없는 칼과 수류탄은 null
function screenTilt(points, aspect) {
  const g = points.grip_r?.ndc, m = points.muzzle?.ndc;
  if (!g || !m) return null;
  const dx = (m[0] - g[0]) * aspect, dy = m[1] - g[1];
  return (Math.atan2(-dx, dy) * 180) / Math.PI;
}

function judgeLayout(c, id) {
  const L = LAYOUT_RULES;
  const bad = [];
  if (c.ring > L.ringMax) bad.push(`조준점 둘레 ${(c.ring * 100).toFixed(1)}%`);
  if (c.below > L.belowMax) bad.push(`그 아래 가운데 ${(c.below * 100).toFixed(1)}%`);
  if (c.arms > L.armsMax) bad.push(`팔 ${(c.arms * 100).toFixed(1)}%`);
  if (c.sleeve > L.sleeveMax) bad.push(`소매 ${(c.sleeve * 100).toFixed(1)}%`);
  if (c.tilt !== null && L.tiltFor.includes(id) && c.tilt < L.tiltMin) bad.push(`기운 각도 ${c.tilt.toFixed(1)}도`);
  return bad;
}

function judge(c, id) {
  if (judgeLayout(c, id).length) return false;
  const r = VIEWMODEL_RULES;
  return c.cover >= (COVER_MIN[id] ?? r.coverMin) && c.cover <= r.coverMax && c.right >= r.rightMin && c.lower >= r.lowerMin && c.box[1] >= r.topMin;
}

const server = await startServer(5197);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("viewmodels");
const rows = [];
const covers = {};
let failed = 0;
try {
  await openHarness(page, server.url);
  // 세상 카메라와 손과 총 카메라의 시야각: 세상(조준, 판정)은 그대로, 손과 총만 좁다
  const view = await page.evaluate(() => window.__harness.state().view);
  const fovOk = view.fov === VIEW.fov && view.viewmodelFov === VIEW.viewmodelFov && VIEW.viewmodelFov < VIEW.fov;
  if (!fovOk) failed++;
  rows.push(["시야각", `세상 ${view.fov}도`, `손과 총 ${view.viewmodelFov}도`, "", "", "", "", fovOk ? "통과" : "실패", ""]);
  const spawn = plan.spawns[0];
  await page.evaluate(([x, y]) => window.__harness.placePlayer({ x, y, yaw: 0, pitch: -4 }), spawn.at);
  for (const [id, presses] of STEPS) {
    for (const [kind, n] of presses) {
      await page.evaluate(([kind, n]) => (kind === "slot" ? window.__harness.selectSlot(n) : window.__harness.cycleGrenade()), [kind, n]);
      await page.evaluate(() => window.__harness.step(1));
    }
    await page.evaluate((t) => window.__harness.step(t), (WEAPONS[id].drawTicks ?? 30) + 2);
    await page.evaluate(() => window.__harness.frame());
    const held = await page.evaluate(() => window.__harness.state().weapon.id);
    const file = `${id}.png`;
    const withShot = await page.screenshot({ path: join(out, file) });
    await page.evaluate(() => window.__harness.showViewmodel(false));
    await page.evaluate(() => window.__harness.frame());
    const withoutShot = await page.screenshot();
    await page.evaluate(() => window.__harness.showViewmodel(true));
    // 덮은 넓이는 세상을 숨긴 한 가지 색 바탕에서 잰다 (2026-10-10 바꿈). 처음에는 세상 앞에서 켠 화면과 끈 화면의 색
    // 차이로 쟀는데, 맵을 재질표로 다시 칠해 바닥 색이 바뀌자 어두운 수류탄 뒤의 비슷한 색 바닥은 세지 않아, 손과 쥔 자세는
    // 그대로인데 천둥이 4.11% → 3.97% 로 하한에 걸렸다 (커밋마다 다시 재서 찾음: 82c00df 와 aa932f3 사이). 예전 잣대 값도 적는다.
    const old = await coverage(page, withShot, withoutShot);
    await page.evaluate(() => (window.__harness.maskWorld(true), window.__harness.frame()));
    const maskWith = await page.screenshot();
    await page.evaluate(() => (window.__harness.showViewmodel(false), window.__harness.frame()));
    const maskWithout = await page.screenshot();
    await page.evaluate(() => (window.__harness.showViewmodel(true), window.__harness.maskWorld(false), window.__harness.frame()));
    await page.evaluate(() => (window.__harness.maskWorld(true), window.__harness.viewmodelParts({ hands: true, item: false }), window.__harness.frame()));
    const maskArms = await page.screenshot();
    await page.evaluate(() => (window.__harness.viewmodelParts({}), window.__harness.maskWorld(false), window.__harness.frame()));
    const probe = await page.evaluate(() => window.__harness.probe(1));
    const c = { ...(await coverage(page, maskWith, maskWithout)), oldCover: old.cover, ...(await layout(page, maskWith, maskWithout, maskArms)), tilt: screenTilt(probe.vm?.points ?? {}, 1280 / 720) };
    covers[id] = c;
    const ok = held === id && judge(c, id);
    if (!ok) failed++;
    rows.push([id, WEAPONS[id].name, held, `${(c.cover * 100).toFixed(1)}% (세상 앞 ${(c.oldCover * 100).toFixed(1)}%)`, `${(c.right * 100).toFixed(0)}%`, `${(c.lower * 100).toFixed(0)}%`, `${(c.box[1] * 100).toFixed(0)}%`, ok ? "통과" : "실패", file]);
  }
  // 담에 붙어 서기: 가운데 마당 남쪽 담(면 y = 36.05)을 보고, 몸 반지름(0.3m)보다 조금 떨어져
  // (첫 블록에서는 시작 자리 x 에 y = 0.32 였다. harness/spots.mjs 의 마당 옮김)
  await page.evaluate((p) => window.__harness.placePlayer(p), yard(5, 0.32, { yaw: 180, pitch: -4 }));
  for (const [id, slot] of [["pistol", 2], ["knife", 3], ["rifle", 1]]) {
    for (let k = 0; k < 2; k++) {
      await page.evaluate((n) => window.__harness.selectSlot(n), slot);
      await page.evaluate(() => window.__harness.step(1));
      if ((await page.evaluate(() => window.__harness.state().weapon.id)) === id) break;
    }
    await page.evaluate((t) => window.__harness.step(t), (WEAPONS[id].drawTicks ?? 30) + 2);
    await page.evaluate(() => window.__harness.frame());
    const st = await page.evaluate(() => window.__harness.state());
    const file = `${id}_wall.png`;
    await page.screenshot({ path: join(out, file) });
    const ok = st.weapon.id === id;
    if (!ok) failed++;
    rows.push([`${id} (담 앞)`, WEAPONS[id].name, st.weapon.id, "", "", "", "", ok ? "통과" : "실패", file]);
  }
} finally {
  await browser.close();
  server.stop();
}
if (consoleErrors.length) failed++;
writeFileSync(join(out, "결과.json"), JSON.stringify({ rules: VIEWMODEL_RULES, layoutRules: LAYOUT_RULES, coverMin: COVER_MIN, covers, rows, consoleErrors }, null, 2));
console.log("\n" + table(["무기", "이름", "든 무기", "덮은 넓이", "오른쪽 몫", "아래 몫", "위 끝", "결과", "사진"], rows));
console.log("\n화면 자리\n" + table(["무기", "조준점 둘레", "그 아래 가운데", "팔(손 묶음)", "소매", "총이 기운 각도", "결과"], Object.entries(covers).map(([id, c]) => [id, `${(c.ring * 100).toFixed(1)}%`, `${(c.below * 100).toFixed(1)}%`, `${(c.arms * 100).toFixed(1)}%`, `${(c.sleeve * 100).toFixed(1)}%`, c.tilt === null ? "-" : `${c.tilt.toFixed(1)}도`, judgeLayout(c, id).join(", ") || "통과"])));
const L = LAYOUT_RULES;
console.log(`화면 자리 기준: 조준점 둘레(반지름 화면 높이의 ${RING * 100}%) ${L.ringMax * 100}% 이하, 그 아래 가운데(가로 ${Math.round(BELOW_X[0] * 100)}~${Math.round(BELOW_X[1] * 100)}%, 세로 50~100%) ${L.belowMax * 100}% 이하, 팔 ${L.armsMax * 100}% 이하, 소매 ${L.sleeveMax * 100}% 이하, 총이 기운 각도 ${L.tiltMin}도 이상(${L.tiltFor.join(", ")})`);
const r = VIEWMODEL_RULES;
console.log(`기준: 덮은 넓이 ${r.coverMin * 100}~${r.coverMax * 100}% (소총과 저격총은 ${COVER_MIN.rifle * 100}% 이상), 오른쪽 절반 ${r.rightMin * 100}% 이상, 아래 절반 ${r.lowerMin * 100}% 이상, 덮은 곳 위 끝이 화면 위에서 ${r.topMin * 100}% 아래`);
console.log(`콘솔 오류 ${consoleErrors.length}개${consoleErrors.length ? ": " + consoleErrors.join(" / ") : ""}`);
console.log(`사진: ${out}`);
exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
