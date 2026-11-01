// 총알 구멍이 거리마다 화면에서 몇 픽셀로 보이는지 재는 도구: harness/holes.mjs(표, 사진, 앞 판과 나란히)와
// harness/verify.mjs 의 '맞은 자리' 단계(위아래 끝 검사, 커밋마다)가 함께 쓴다.
//
// 맵에는 쇠와 나무 면을 10m 떨어져 볼 곳이 없어서, 북쪽 길 동쪽 끝에 맵과 같은 재질의 시험 판(하네스 addTestPanel)을
// 세우고 서쪽에서 정면으로 본다. 같은 자리에서 구멍을 내기 전과 낸 뒤를 찍어 화면 가운데 둘레에서
//   보이는 넓이: 색이 ΔE 12 넘게 달라진 픽셀 수
//   어두운 가운데: 밝기가 바탕(구멍 전)보다 40% 넘게 떨어진 픽셀 수. 사람 눈은 어둡기를 바탕에 대한 비로 느끼므로 비로 잰다.
//     (처음에는 밝기 0~255 에서 40 넘게 떨어짐으로 쟀더니, 같은 모습이어도 밝은 모래벽(밝기 210 쯤)은 쉽고 어두운 쇠(100 쯤)는
//     어려웠다)
// 를 세고, 같은 넓이의 원 지름(px)으로 적는다. 조준점 그림, 손과 총은 숨기고, 튀는 것이 다 사라진 뒤 찍는다.
// 1280x720 화면, 세상 시야각 세로 75도.

import { VIEW } from "../client/src/config.js";
import { VIEWPORT } from "./lib.mjs";

export const DISTANCES = [3, 6, 10];
export const MATERIALS = ["stone", "wood", "metal"];
// 판 셋을 세우는 자리: 가운데 마당 동쪽 (앞면은 x = 53.8, 서쪽을 본다). 서쪽으로 10m 까지 트여 있어
// 3m, 6m, 10m 에서 설 수 있다 (첫 블록에서는 19.85, 16.8~19.2 였다. harness/spots.mjs 의 옮긴 표)
const PANEL_X = 53.85;
const PANEL_Y = { stone: 38.5, wood: 39.7, metal: 40.9 };
const PANEL_Z = 1.55;
const WINDOW = 160; // 화면 가운데에서 재는 네모 한 변 (px)

// 구멍이 보이는 크기의 위아래 끝. 세상 크기(m)로 정하고 거리마다 픽셀로 바꾼다 (docs/화풍.md 3.2 와 같다).
// 너무 작으면 몇 걸음만 떨어져도 안 보이고, 너무 크면 총알 구멍이 아니라 포탄 자국 같다.
// 2026-10-10 처음 판(한 변 5~7cm)은 10m 에서 1~2px 로 작고, 두 번째 판(18cm)은 3m 에서 21px 로 컸다.
export const HOLE_LIMITS = {
  visibleM: [0.06, 0.11], // 보이는 지름 (m)
  darkM: [0.015, 0.045], // 어두운 가운데 지름 (m)
};
// 1m 앞의 1m 가 화면에서 몇 px 인가 (세로 720px, 시야각 75도면 469)
export const PX_PER_M_AT_1M = VIEWPORT.height / 2 / Math.tan(((VIEW.fov / 2) * Math.PI) / 180);
// 거리 d 에서의 위아래 끝 (px)
export const limitsAt = (d) => ({
  visible: HOLE_LIMITS.visibleM.map((m) => (m * PX_PER_M_AT_1M) / d),
  dark: HOLE_LIMITS.darkM.map((m) => (m * PX_PER_M_AT_1M) / d),
});

const diameter = (n) => 2 * Math.sqrt(n / Math.PI);

// 판 셋을 세운다 (한 페이지에 한 번)
export async function setupPanels(page) {
  return page.evaluate(({ PANEL_X, PANEL_Y, PANEL_Z }) => {
    const h = window.__harness;
    h.setShooting(false);
    return Object.entries(PANEL_Y).map(([material, y]) => h.addTestPanel({ at: [PANEL_X, y, PANEL_Z], facing: "west", size: 0.8, material }));
  }, { PANEL_X, PANEL_Y, PANEL_Z });
}

// 재질 하나, 거리 하나: 구멍 전과 뒤 사진 두 장(png Buffer)과 구멍 자리
async function shoot(page, material, d) {
  const aim = [PANEL_X - 0.05, PANEL_Y[material], PANEL_Z];
  const prep = async () =>
    page.evaluate(async ({ aim, d }) => {
      const h = window.__harness;
      h.aimAt(aim);
      h.step(1);
      h.aimAt(aim);
      await h.frame();
    }, { aim, d });
  await page.evaluate(({ aim, d }) => {
    const h = window.__harness;
    h.resetWeapon();
    h.clearImpacts();
    h.selectSlot(2); // 권총 (첫 발이 가장 곧다)
    h.step(1);
    h.placePlayer({ x: aim[0] - d, y: aim[1], yaw: -90, pitch: 0 });
    h.step(40);
    h.showViewmodel(false);
    document.querySelector("#crosshair").style.visibility = "hidden";
  }, { aim, d });
  await prep();
  const before = await page.screenshot();
  const hole = await page.evaluate(({ aim }) => {
    const h = window.__harness;
    h.aimAt(aim);
    h.shoot();
    h.step(60); // 튀는 것이 사라지고 반동이 돌아오게
    return h.state().impacts.holes[0] ?? null;
  }, { aim });
  await prep();
  const after = await page.screenshot();
  await page.evaluate(() => {
    window.__harness.showViewmodel(true);
    document.querySelector("#crosshair").style.visibility = "";
  });
  return { before, after, hole };
}

// 두 사진의 차이를 센다. 돌려주는 것: 보이는 픽셀 수, 어두운 픽셀 수, 가운데 네모를 4배로 키운 사진(data URL)
async function diff(page, before, after) {
  return page.evaluate(
    async ({ a, b, W, H, WINDOW }) => {
      const load = async (src) => {
        const img = new Image();
        img.src = `data:image/png;base64,${src}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = W;
        c.height = H;
        c.getContext("2d").drawImage(img, 0, 0);
        return c.getContext("2d").getImageData(W / 2 - WINDOW / 2, H / 2 - WINDOW / 2, WINDOW, WINDOW);
      };
      const A = await load(a), B = await load(b);
      const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const lab = (r, g, bl) => {
        const [R, G, Bb] = [lin(r), lin(g), lin(bl)];
        const X = (0.4124 * R + 0.3576 * G + 0.1805 * Bb) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * Bb, Z = (0.0193 * R + 0.1192 * G + 0.9505 * Bb) / 1.08883;
        const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
        return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
      };
      let visible = 0, dark = 0;
      for (let i = 0; i < A.data.length; i += 4) {
        const la = lab(A.data[i], A.data[i + 1], A.data[i + 2]), lb = lab(B.data[i], B.data[i + 1], B.data[i + 2]);
        if (Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]) > 12) visible++;
        const ya = 0.2126 * A.data[i] + 0.7152 * A.data[i + 1] + 0.0722 * A.data[i + 2];
        const yb = 0.2126 * B.data[i] + 0.7152 * B.data[i + 1] + 0.0722 * B.data[i + 2];
        if (yb < ya * 0.6) dark++;
      }
      // 구멍이 보이는 모습: 가운데 64px 네모를 4배로 (픽셀이 그대로 보이게)
      const crop = document.createElement("canvas");
      crop.width = crop.height = 256;
      const ctx = crop.getContext("2d");
      ctx.imageSmoothingEnabled = false;
      const src = document.createElement("canvas");
      src.width = src.height = WINDOW;
      src.getContext("2d").putImageData(B, 0, 0);
      ctx.drawImage(src, WINDOW / 2 - 32, WINDOW / 2 - 32, 64, 64, 0, 0, 256, 256);
      return { visible, dark, crop: crop.toDataURL("image/png") };
    },
    { a: before.toString("base64"), b: after.toString("base64"), W: VIEWPORT.width, H: VIEWPORT.height, WINDOW },
  );
}

// 재질 셋, 거리 셋을 모두 잰다. 돌려주는 것: { [material]: { [d]: { visible, dark, visibleD, darkD, hole, crop } } }
export async function measureHoleSizes(page) {
  const out = {};
  for (const m of MATERIALS) {
    out[m] = {};
    for (const d of DISTANCES) {
      const { before, after, hole } = await shoot(page, m, d);
      const r = await diff(page, before, after);
      out[m][d] = { visible: r.visible, dark: r.dark, visibleD: diameter(r.visible), darkD: diameter(r.dark), hole: hole && { material: hole.material, size: hole.size }, crop: r.crop };
    }
  }
  return out;
}

// 위아래 끝 검사: [{ label, ok, got }]
export function judgeHoles(res) {
  const checks = [];
  const f = (x) => x.toFixed(1);
  for (const m of MATERIALS) {
    for (const d of DISTANCES) {
      const r = res[m][d];
      const L = limitsAt(d);
      const inside = (v, [lo, hi]) => v >= lo && v <= hi;
      checks.push({
        label: `구멍 크기 ${d}m (${m}): 보이는 지름 ${f(L.visible[0])}~${f(L.visible[1])}px, 어두운 가운데 ${f(L.dark[0])}~${f(L.dark[1])}px`,
        ok: r.hole?.material === m && inside(r.visibleD, L.visible) && inside(r.darkD, L.dark),
        got: `${r.hole?.material ?? "구멍 없음"}, 보이는 ${f(r.visibleD)}px, 어두운 ${f(r.darkD)}px`,
      });
    }
  }
  return checks;
}
