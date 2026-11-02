// 굽기 정답 검사 (기획서 2-2-5): 구운 빛이 '제대로 된 빛' 과 같은지, 같은 자리를 견줘서 본다.
//  - 정답 그림: blender/build_byeotgol.py -- --truth 가 같은 자리, 같은 해로 Cycles 가 제대로 렌더한 것
//    (docs/맵/정답/<자리>.jpg). 라이트맵도 두 번째 UV 도 쓰지 않는다.
//  - 견줄 것: 같은 자리를 실제 크롬에서 라이트맵으로 그린 화면.
// 라이트맵이 담 면마다 따로 놀거나, 그늘이 엉뚱한 자리에 있거나, 무늬가 통째로 사라진 것을 여기서 잡는다.
// maplight.mjs 는 라이트맵 그림만 들여다보므로 화면에 무엇이 보이는지는 알지 못한다.
// 목표는 docs/맵.md 3.11 의 '굽기 정답 목표' 표에서 읽는다.
//
//   cd harness && npm run maptruth                 # 표 출력, 그림은 harness-output/maptruth-<시각>/
//   cd harness && npm run maptruth -- <다른.glb>   # 라이트맵 끈 판을 재 본다
//
// 정답 그림이 없으면 먼저 만든다:
//   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/build_byeotgol.py -- --truth

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { glbArg, openMap, readTargets, SHOTS } from "./mapview.mjs";

const GLB = glbArg(process.argv.slice(2));
const DOC = join(ROOT, "docs", "맵.md");
const TRUTH_DIR = join(ROOT, "docs", "맵", "정답");
const T = readTargets(readFileSync(DOC, "utf8"), "굽기 정답 목표");
const DARK_SHOT = "시장 골목";  // 지붕이 덮인 자리
const SUNNY_SHOT = "동쪽 큰길";  // 해가 드는 자리

const missing = SHOTS.filter(([name]) => !existsSync(join(TRUTH_DIR, `${name}.jpg`)));
if (missing.length) {
  console.error(`정답 그림이 없다 (${missing.map((s) => s[0]).join(", ")}). 먼저 만든다:`);
  console.error("  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/build_byeotgol.py -- --truth");
  process.exit(1);
}

const dataUrl = (path, mime) => `data:${mime};base64,${readFileSync(path).toString("base64")}`;

const out = makeOutDir("maptruth");
const { page, gpu, hasLight, shoot, close } = await openMap(GLB, 5185);

// 쪽 안에서 두 그림을 견주는 자 (캔버스로 픽셀을 읽는다)
await page.evaluate(() => {
  const load = async (url) => {
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext("2d");
    g.drawImage(bmp, 0, 0);
    return g.getImageData(0, 0, bmp.width, bmp.height);
  };
  // 밝기 (sRGB 로 적힌 값을 빛의 세기로 되돌린다)
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const lum = (d) => {
    const n = d.width * d.height;
    const L = new Float32Array(n);
    const sky = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = d.data[i * 4] / 255, g = d.data[i * 4 + 1] / 255, b = d.data[i * 4 + 2] / 255;
      L[i] = lin(r) * 0.2126 + lin(g) * 0.7152 + lin(b) * 0.0722;
      sky[i] = b > r + 0.04 ? 1 : 0;  // 하늘은 푸른 쪽이 붉은 쪽보다 밝다. 모래빛은 반대다
    }
    return { L, sky, w: d.width, h: d.height };
  };
  const boxBlur = (L, w, h, r) => {
    const o = new Float32Array(L.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0, n = 0;
        for (let dy = -r; dy <= r; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= h) continue;
          for (let dx = -r; dx <= r; dx++) {
            const xx = x + dx; if (xx < 0 || xx >= w) continue;
            s += L[yy * w + xx]; n++;
          }
        }
        o[y * w + x] = s / n;
      }
    }
    return o;
  };
  // 잔무늬: 흐린 것과의 차이. 무늬가 사라지면 0 에 가까워진다
  const detailOf = (a, x0, y0, tw, th) => {
    let s = 0, m = 0, n = 0;
    for (let y = y0; y < y0 + th; y++) {
      for (let x = x0; x < x0 + tw; x++) {
        const i = y * a.w + x;
        if (a.sky[i]) continue;
        s += Math.abs(a.L[i] - a.blur[i]); m += a.L[i]; n++;
      }
    }
    return { detail: n ? s / n / Math.max(1e-4, m / n) : null, mean: n ? m / n : null, pixels: n };
  };

  // 빛만 떼기: 그린 것 / 색. 텍스처와 색은 나누어 없애고 빛의 무늬만 남는다
  const shadeOf = (lit, col) => {
    const o = new Float32Array(lit.L.length);
    for (let i = 0; i < o.length; i++) o[i] = lit.L[i] / Math.max(col.L[i], 0.004);
    return o;
  };

  // 재질 덮개로 나눠, 재질마다 정답과 화면의 밝기를 모은다
  window.__byMaterial = async (truthURL, shotURL, maskURL, palette) => {
    const A = lum(await load(truthURL)), B = lum(await load(shotURL));
    const M = await load(maskURL);
    const out = palette.map((p) => ({ name: p.name, truth: 0, shot: 0, pixels: 0 }));
    for (let i = 0; i < A.L.length; i++) {
      const r = M.data[i * 4], g = M.data[i * 4 + 1], b = M.data[i * 4 + 2];
      for (let k = 0; k < palette.length; k++) {
        const q = palette[k].rgb;
        if (r === q[0] && g === q[1] && b === q[2]) {
          out[k].truth += A.L[i]; out[k].shot += B.L[i]; out[k].pixels++;
          break;
        }
      }
    }
    return out;
  };

  window.__compare = async (truthURL, truthColURL, shotURL, shotColURL, depthURL, opt) => {
    const A = lum(await load(truthURL)), B = lum(await load(shotURL));
    const Ac = lum(await load(truthColURL)), Bc = lum(await load(shotColURL));
    const raw = await load(shotURL), rawT = await load(truthURL);
    const shot8 = new Float32Array(B.L.length), truth8 = new Float32Array(B.L.length);
    for (let i = 0; i < shot8.length; i++) {
      shot8[i] = raw.data[i * 4] * 0.2126 + raw.data[i * 4 + 1] * 0.7152 + raw.data[i * 4 + 2] * 0.0722;
      truth8[i] = rawT.data[i * 4] * 0.2126 + rawT.data[i * 4 + 1] * 0.7152 + rawT.data[i * 4 + 2] * 0.0722;
    }
    const Dp = await load(depthURL);
    if (A.w !== B.w || A.h !== B.h) throw new Error(`그림 크기가 다르다 ${A.w}x${A.h} vs ${B.w}x${B.h}`);
    A.shade = shadeOf(A, Ac);
    B.shade = shadeOf(B, Bc);
    // 하늘과, 너무 어두워 견줄 수 없는 자리는 뺀다. 바탕색이 새카만 자리는 '빛 = 그린 것 / 색' 이 거칠어진다
    for (let i = 0; i < A.sky.length; i++) {
      if (Ac.sky[i] || Bc.sky[i] || Ac.L[i] < opt.darkFloor || Bc.L[i] < opt.darkFloor
          || A.L[i] < opt.litFloor) { A.sky[i] = 1; B.sky[i] = 1; }
    }
    A.blur = boxBlur(A.L, A.w, A.h, 3);
    B.blur = boxBlur(B.L, B.w, B.h, 3);
    Ac.blur = boxBlur(Ac.L, Ac.w, Ac.h, 3);  // '무늬가 사라졌나' 는 색만 담은 그림과 견준다
    // 1) 그늘 무늬: 잘게 줄여(텍스처 무늬를 지우고) 각자의 평균으로 나눈 뒤 견준다
    const k = opt.shrink, sw = Math.floor(A.w / k), sh = Math.floor(A.h / k);
    const small = (a) => {
      const o = new Float32Array(sw * sh), cnt = new Float32Array(sw * sh);
      for (let y = 0; y < sh * k; y++) {
        for (let x = 0; x < sw * k; x++) {
          const i = y * a.w + x; if (a.sky[i]) continue;
          const j = Math.floor(y / k) * sw + Math.floor(x / k);
          o[j] += a.shade[i]; cnt[j]++;
        }
      }
      for (let j = 0; j < o.length; j++) o[j] = cnt[j] > k * k * 0.5 ? o[j] / cnt[j] : NaN;
      return o;
    };
    const a = small(A), b = small(B);
    let sa = 0, sb = 0, n = 0;
    for (let j = 0; j < a.length; j++) if (!Number.isNaN(a[j]) && !Number.isNaN(b[j])) { sa += a[j]; sb += b[j]; n++; }
    const ma = sa / n, mb = sb / n;
    let off = 0;
    const diff = [];
    for (let j = 0; j < a.length; j++) {
      if (Number.isNaN(a[j]) || Number.isNaN(b[j])) { diff.push(0); continue; }
      const u = a[j] / ma, v = b[j] / mb;
      const d = Math.abs(u - v) / ((u + v) / 2);
      diff.push(d);
      if (d > opt.shadeTol) off++;
    }
    // 2) 무늬가 사라진 칸: 정답에는 무늬가 또렷한데 화면에는 절반도 없는 칸
    const tw = Math.floor(A.w / opt.cols), th = Math.floor(A.h / opt.rows);
    const lost = [];
    for (let r = 0; r < opt.rows; r++) {
      for (let c = 0; c < opt.cols; c++) {
        // 가까운 면만 본다. 멀면 밉맵이 무늬를 지우는 것이 정상이다
        const ds = [];
        for (let y = r * th; y < (r + 1) * th; y += 3) {
          for (let x = c * tw; x < (c + 1) * tw; x += 3) ds.push(Dp.data[(y * Dp.width + x) * 4]);
        }
        ds.sort((p, q) => p - q);
        if (ds[Math.floor(ds.length / 2)] / 255 * 40 > opt.nearMeters) continue;
        // 정답에서조차 새카만 자리는 뺀다. 화면에 적을 수 있는 단계가 없어 무늬를 담을 수 없는 자리다.
        // 그런 자리가 너무 많아지는 것은 '지붕 아래 무늬의 너울' 이 따로 잡는다
        const ts = [];
        for (let y = r * th; y < (r + 1) * th; y += 3) {
          for (let x = c * tw; x < (c + 1) * tw; x += 3) ts.push(truth8[y * B.w + x]);
        }
        ts.sort((p, q) => p - q);
        if (ts[Math.floor(ts.length / 2)] < opt.inkFloor) continue;
        const ta = detailOf(Ac, c * tw, r * th, tw, th), tb = detailOf(B, c * tw, r * th, tw, th);
        if (ta.pixels < tw * th * 0.5 || ta.detail === null || tb.detail === null) continue;
        if (ta.detail >= opt.detailMin && tb.detail < ta.detail * opt.detailKeep) lost.push({ c, r, truth: ta.detail, shot: tb.detail });
      }
    }
    // 3) 밝기: 하늘 뺀 평균과, 어두운 쪽 1/4 의 평균
    const vals = [];
    for (let i = 0; i < B.L.length; i++) if (!B.sky[i]) vals.push(B.L[i]);
    vals.sort((p, q) => p - q);
    const whole = detailOf(B, 0, 0, B.w, B.h);
    // 화면에 적힌 값(0~255 단계) 으로 무늬의 너울을 잰다. 사람이 알아보는 한 단계와 바로 견주려는 것이다
    let amp = 0, ampN = 0;
    for (let y = 2; y < B.h - 2; y++) {
      for (let x = 2; x < B.w - 2; x++) {
        const i = y * B.w + x;
        if (B.sky[i]) continue;
        let s8 = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) s8 += shot8[(i + dy * B.w + dx)];
        amp += Math.abs(shot8[i] - s8 / 25); ampN++;
      }
    }
    return {
      offPct: (off / n) * 100, cells: n,
      lost, lostCount: lost.length,
      shotMean: vals.reduce((s, v) => s + v, 0) / vals.length,
      truthMean: (() => { let s = 0, n = 0; for (let i = 0; i < A.L.length; i++) if (!A.sky[i]) { s += A.L[i]; n++; } return s / n; })(),
      shotMid: vals[Math.floor(vals.length / 2)],  // 가운뎃값. 들보 밑처럼 늘 까만 자리에 끌려가지 않는다
      showLevels: ampN ? amp / ampN : 0,
      validPct: (() => { let n = 0; for (let i = 0; i < A.sky.length; i++) if (!A.sky[i]) n++; return n / A.sky.length * 100; })(),
      shotDetail: whole.detail, truthDetail: detailOf(Ac, 0, 0, Ac.w, Ac.h).detail,
      diff, sw, sh,
    };
  };
});

const palette = await page.evaluate(() => window.__maskPalette);
const mats = new Map();
const OPT = { shrink: 6, shadeTol: 0.30, cols: 16, rows: 9, detailMin: 0.030, detailKeep: 0.5, nearMeters: 12, darkFloor: 0.012, litFloor: 0.004, inkFloor: 8, matPixels: 2000 };

// 눈금 맞추기: 실시간 해와 라이트맵 세기를 바꿔 가며 정답과 가장 가까운 짝을 찾는다
if (process.argv.includes("--tune")) {
  const tunes = [];
  for (const light of [5.2, 6.5, 8.0, 10.0]) {
    for (const sun of [0.0]) {
      await page.evaluate((a) => window.__setMix(a), { sun, sky: sun * 0.33, light });
      let sumOff = 0, sumLost = 0, n = 0;
      for (const [name, x, y, yaw] of SHOTS.slice(0, 5)) {
        const shotPath = join(out, `tune_${name}.png`);
        await shoot(x, y, yaw, shotPath);
        await page.evaluate(() => window.__albedo(true));
        const colPath = join(out, `tune_${name}_색.png`);
        await shoot(x, y, yaw, colPath);
        await page.evaluate(() => window.__albedo(false));
        const r = await page.evaluate(([t, tc, s, sc, d, o]) => window.__compare(t, tc, s, sc, d, o), [
          dataUrl(join(TRUTH_DIR, `${name}.jpg`), "image/jpeg"), dataUrl(join(TRUTH_DIR, `${name}_색.jpg`), "image/jpeg"),
          dataUrl(shotPath, "image/png"), dataUrl(colPath, "image/png"), dataUrl(colPath, "image/png"), OPT]);
        sumOff += r.offPct; sumLost += r.lostCount; n++;
      }
      tunes.push([`${light}`, `${sun}`, `${(sumOff / n).toFixed(1)}%`, `${sumLost}칸`]);
      console.log(tunes[tunes.length - 1].join("  "));
    }
  }
  await close();
  console.log(table(["라이트맵 세기", "실시간 해", "그늘 어긋남 (다섯 자리 평균)", "무늬 사라진 칸"], tunes));
  process.exit(0);
}
const per = [];
for (const [name, x, y, yaw] of SHOTS) {
  const shotPath = join(out, `크롬_${name}.png`);
  await shoot(x, y, yaw, shotPath);
  await page.evaluate(() => window.__albedo(true));
  const colPath = join(out, `크롬_${name}_색.png`);
  await shoot(x, y, yaw, colPath);
  await page.evaluate(() => window.__albedo(false));
  await page.evaluate(() => window.__depth(true));
  const depPath = join(out, `크롬_${name}_거리.png`);
  await shoot(x, y, yaw, depPath);
  await page.evaluate(() => window.__depth(false));
  await page.evaluate(() => window.__matmask(true));
  const maskPath = join(out, `크롬_${name}_재질.png`);
  await shoot(x, y, yaw, maskPath);
  await page.evaluate(() => window.__matmask(false));
  const byMat = await page.evaluate(([t, s, mk, pal]) => window.__byMaterial(t, s, mk, pal), [
    dataUrl(join(TRUTH_DIR, `${name}.jpg`), "image/jpeg"), dataUrl(shotPath, "image/png"),
    dataUrl(maskPath, "image/png"), palette]);
  byMat.forEach((b) => {
    const acc = mats.get(b.name) ?? mats.set(b.name, { truth: 0, shot: 0, pixels: 0 }).get(b.name);
    acc.truth += b.truth; acc.shot += b.shot; acc.pixels += b.pixels;
  });
  const r = await page.evaluate(([t, tc, s, sc, d, o]) => window.__compare(t, tc, s, sc, d, o), [
    dataUrl(join(TRUTH_DIR, `${name}.jpg`), "image/jpeg"), dataUrl(join(TRUTH_DIR, `${name}_색.jpg`), "image/jpeg"),
    dataUrl(shotPath, "image/png"), dataUrl(colPath, "image/png"), dataUrl(depPath, "image/png"), OPT]);
  per.push({ name, ...r });
}
await close();

const worst = per.reduce((a, b) => (b.offPct > a.offPct ? b : a));
const meanOff = per.reduce((s, p) => s + p.offPct, 0) / per.length;
const lostTotal = per.reduce((s, p) => s + p.lostCount, 0);
const dark = per.find((p) => p.name === DARK_SHOT);
const sunny = per.find((p) => p.name === SUNNY_SHOT);


const rows = [];
let failed = 0;
const check = (label, value, t, unit = "", digits = 2) => {
  const ok = Number.isFinite(value) && (t.min === null || value >= t.min - 1e-9) && (t.max === null || value <= t.max + 1e-9);
  if (!ok) failed++;
  const range = t.min !== null && t.max !== null ? `${t.min}~${t.max}${unit}` : t.max !== null ? `${t.max}${unit} 이하` : `${t.min}${unit} 이상`;
  rows.push([label, Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : "없음", range, ok ? "통과" : "넘음"]);
};

console.log(`굽기 정답 검사: ${relative(ROOT, GLB)} (${gpu}), 라이트맵 ${hasLight ? "있음" : "없음"}, 자리 ${per.length}곳`);
console.log(table(["자리", "그늘 어긋남", "무늬 사라진 칸", "밝기 (정답 → 화면)", "잔무늬 (색만 → 화면)"],
  per.map((p) => [p.name, `${p.offPct.toFixed(1)}%`, `${p.lostCount}칸`, `${p.truthMean.toFixed(3)} → ${p.shotMean.toFixed(3)}`,
    `${p.truthDetail.toFixed(3)} → ${p.shotDetail.toFixed(3)}`])));
check(`정답과 그늘 무늬가 어긋난 몫 (${SHOTS.length}자리 평균)`, meanOff, T.truth_shade, "%", 1);
check(`가장 나쁜 자리 (${worst.name})`, worst.offPct, T.truth_worst, "%", 1);
check(`무늬가 사라진 칸 (${SHOTS.length}자리 모두)`, lostTotal, T.truth_detail, "칸", 0);
const bright = per.reduce((s, p) => s + p.shotMean / p.truthMean, 0) / per.length;
check("화면 밝기 / 정답 밝기", bright, T.truth_bright, "배");
check(`지붕 아래(${DARK_SHOT}) 바닥과 담 무늬의 너울`, dark.showLevels, T.truth_show, "단계", 2);
// 재질마다 따로: 모든 자리를 합쳐 재질마다 정답과 화면의 평균 밝기를 견준다.
// 자리 평균만 보면 상자 하나가 새카매도 묻힌다 (2026-11-01 저자 판정)
const matRows = [...mats.entries()]
  .filter(([, v]) => v.pixels >= OPT.matPixels)
  .map(([name, v]) => ({ name, ratio: v.shot / v.truth, pixels: v.pixels, truth: v.truth / v.pixels, shot: v.shot / v.pixels }))
  .sort((a, b) => a.ratio - b.ratio);
console.log(table(["재질", "본 픽셀", "정답 밝기", "화면 밝기", "화면 / 정답"],
  matRows.map((r) => [r.name, r.pixels.toLocaleString(), r.truth.toFixed(3), r.shot.toFixed(3), `${r.ratio.toFixed(2)}배`])));
const offMat = matRows.filter((r) => r.ratio < T.truth_material.min - 1e-9 || r.ratio > T.truth_material.max + 1e-9);
check(`재질마다 화면 밝기 / 정답 밝기 (가장 벗어난 ${matRows.length ? (offMat[0] ?? matRows[0]).name : "없음"})`,
  matRows.length ? (offMat.length ? offMat[0].ratio : matRows.reduce((a, r) => (Math.abs(Math.log(r.ratio)) > Math.abs(Math.log(a.ratio)) ? r : a)).ratio) : NaN,
  T.truth_material, "배");
console.log(table(["잰 것", "값", "목표 (docs/맵.md 3.11)", "결과"], rows));
console.log(`\n그림: ${out} (크롬_*.png). 정답 그림은 ${relative(ROOT, TRUTH_DIR)}`);
writeFileSync(join(out, "결과.json"), JSON.stringify({
  gpu, hasLight, opt: OPT, rows,
  per: per.map(({ diff, ...p }) => p),
  materials: matRows,
}, null, 2));
exitWith(failed ? 1 : 0, "구운 빛이 정답과 다르다");
