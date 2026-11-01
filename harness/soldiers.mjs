// 두 팀 군인을 게임 화면에서 찍는다: 팀마다 앞, 옆, 뒤(3m), 방어구를 입은 모습과 벗은 모습, 그리고 30m 에서 보이는 크기.
// 15m 에서 찍은 화면을 가로세로 절반으로 줄여 30m 에서의 크기(키 29px 쯤)로 본다 (첫 블록은 20m 라 30m 를 뗄 수 없었다.
// 볕골은 뗄 수 있지만 1, 2편의 숫자와 견주려고 같은 방법을 쓴다).
// 그때 두 팀 군인 픽셀의 평균 색과 그 차이(ΔE)도 잰다. 판정 상자와 겉모습이 맞는지는 단위 시험(client/test/target_view.test.js),
// 머리가 벽 앞에서 보이는지는 verify 가 본다. 군인을 바꿨을 때 이것으로 눈으로 본다.
//   cd harness && npm run soldiers                                         # harness-output/soldiers-<시각>/
//   cd harness && npm run soldiers -- --before ../harness-output/soldiers-<앞 판>   # 앞 판과 위아래로 (비교.png)

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, launch, makeOutDir, openHarness, startServer, table } from "./lib.mjs";
import { AWAY, AWAY_PAIR, SPOTS } from "./spots.mjs";

const server = await startServer(5189);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("soldiers");
const H = (fn, a) => page.evaluate(fn, a);
const rows = [];
// 볕골 평면도는 다섯 과녁을 모두 수비 팀 하나(적호)로 둔다. 두 팀을 찍으려고 겉모습만 하네스로 갈아 세운다
// (window.__harness.setTeam, 판정과 규칙은 팀과 상관없다)
const TEAM = { wolf: { id: "target_02", name: "청랑" }, tiger: { id: "target_03", name: "적호" } };

async function hud(hidden) {
  await H((hidden) => {
    window.__harness.showViewmodel(!hidden);
    document.querySelector("#crosshair").style.visibility = hidden ? "hidden" : "";
    for (const el of document.querySelectorAll("#hud, .hud")) el.style.visibility = hidden ? "hidden" : "";
  }, hidden);
}

try {
  await openHarness(page, server.url);
  await H(() => {
    const h = window.__harness;
    h.setShooting(false);
    h.setTeam(["target_02"], "wolf");
    h.setTeam(["target_03"], "tiger");
  });
  await hud(true);
  // 1) 팀마다 앞, 옆, 뒤와 방어구 입음, 벗음 (마당, 3m)
  for (const [team, t] of Object.entries(TEAM)) {
    for (const [gearName, gear] of [["장비", { vest: true, helmet: true }], ["맨몸", { vest: false, helmet: false }]]) {
      for (const [label, yaw] of [["앞", 180], ["옆", 90], ["뒤", 0]]) {
        await H(async ({ id, gear, yaw, away, place, player }) => {
          const h = window.__harness;
          h.resetTargets();
          ["target_01", "target_02", "target_03", "target_04", "target_05"].forEach((o, k) => o !== id && h.moveTarget(o, { x: away[k][0], y: away[k][1] }));
          h.moveTarget(id, { x: place[0], y: place[1], yaw });
          h.setGear([id], gear);
          h.placePlayer({ x: player[0], y: player[1], yaw: 0, pitch: -6 });
          h.step(2);
          await h.frame();
        }, { id: t.id, gear, yaw, away: AWAY, place: [52, 41.2], player: [52, 38.2] }); // 가운데 마당 (첫 블록 5, 5.2 와 5, 2.2)
        await page.screenshot({ path: join(out, `${team}-${gearName}-${label}.png`), clip: { x: 440, y: 40, width: 400, height: 560 } });
      }
    }
  }

  // 2) 30m 크기: 동쪽 큰길에서 두 팀을 15m 떨어뜨려 나란히 세우고, 화면을 절반으로 줄인다
  // (첫 블록에서는 북쪽 길 1, 16.65 에서 동쪽을 보았다. harness/spots.mjs 의 pair)
  const far = async (present) =>
    H(async ({ present, spot, away }) => {
      const h = window.__harness;
      h.resetTargets();
      ["target_01", "target_04", "target_05"].forEach((o, k) => h.moveTarget(o, { x: away[k][0], y: away[k][1] }));
      // 북쪽을 보면 왼쪽이 서쪽이라 적호(서)가 왼쪽, 청랑(동)이 오른쪽
      const y = spot.at[1] + 15;
      h.moveTarget("target_03", present ? { x: spot.at[0] - 0.3, y, yaw: 180 } : { x: away[3][0], y: away[3][1] });
      h.moveTarget("target_02", present ? { x: spot.at[0] + 0.3, y, yaw: 180 } : { x: away[4][0], y: away[4][1] });
      h.setGear(["target_02", "target_03"], { vest: true, helmet: true });
      h.placePlayer({ x: spot.at[0], y: spot.at[1], yaw: spot.yaw, pitch: 0 });
      h.step(2);
      await h.frame();
    }, { present, spot: SPOTS.pair, away: AWAY_PAIR });
  await far(true);
  const withS = await page.screenshot();
  await far(false);
  const without = await page.screenshot();
  const res = await H(
    async ({ a, b }) => {
      const load = async (src) => {
        const img = new Image();
        img.src = `data:image/png;base64,${src}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width / 2;
        c.height = img.height / 2;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0, c.width, c.height); // 절반으로 줄여 30m 크기로
        return { c, d: ctx.getImageData(0, 0, c.width, c.height) };
      };
      const A = await load(a), B = await load(b);
      const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const lab = ([r, g, bl]) => {
        const [R, G, Bb] = [lin(r), lin(g), lin(bl)];
        const X = (0.4124 * R + 0.3576 * G + 0.1805 * Bb) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * Bb, Z = (0.0193 * R + 0.1192 * G + 0.9505 * Bb) / 1.08883;
        const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
        return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
      };
      const W = A.c.width, Hh = A.c.height;
      // 군인 픽셀: 군인이 있을 때와 없을 때 색이 달라진 곳. 화면 가운데 왼쪽(적호, 북쪽)과 오른쪽(청랑)
      const sums = { wolf: [0, 0, 0, 0], tiger: [0, 0, 0, 0], bg: [0, 0, 0, 0] };
      let top = Hh, bottom = 0;
      for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
        const k = (y * W + x) * 4;
        const pa = [A.d.data[k], A.d.data[k + 1], A.d.data[k + 2]], pb = [B.d.data[k], B.d.data[k + 1], B.d.data[k + 2]];
        const la = lab(pa), lb = lab(pb);
        const diff = Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
        if (Math.abs(x - W / 2) > 40) continue;
        const key = diff > 15 ? (x < W / 2 ? "tiger" : "wolf") : "bg";
        if (key !== "bg") { top = Math.min(top, y); bottom = Math.max(bottom, y); }
        sums[key][0] += pa[0]; sums[key][1] += pa[1]; sums[key][2] += pa[2]; sums[key][3]++;
      }
      const mean = (s) => s.slice(0, 3).map((v) => v / Math.max(1, s[3]));
      const m = { wolf: mean(sums.wolf), tiger: mean(sums.tiger), bg: mean(sums.bg) };
      const dE = (p, q) => { const a = lab(p), b = lab(q); return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); };
      // 30m 크기 사진: 가운데 160x90 을 4배로
      const crop = document.createElement("canvas");
      crop.width = 640;
      crop.height = 360;
      const cx = crop.getContext("2d");
      cx.imageSmoothingEnabled = false;
      cx.drawImage(A.c, W / 2 - 80, Hh / 2 - 45, 160, 90, 0, 0, 640, 360);
      return { m, px: { wolf: sums.wolf[3], tiger: sums.tiger[3] }, height: bottom - top + 1, teams: dE(m.wolf, m.tiger), wolfBg: dE(m.wolf, m.bg), tigerBg: dE(m.tiger, m.bg), half: A.c.toDataURL("image/png"), crop: crop.toDataURL("image/png") };
    },
    { a: withS.toString("base64"), b: without.toString("base64") },
  );
  writeFileSync(join(out, "30m 크기.png"), Buffer.from(res.half.split(",")[1], "base64"));
  writeFileSync(join(out, "30m 크기 4배.png"), Buffer.from(res.crop.split(",")[1], "base64"));
  const hex = (c) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  rows.push(["30m 크기에서 키", `${res.height}px`]);
  rows.push(["30m 크기 평균 색", `청랑 ${hex(res.m.wolf)} (${res.px.wolf}px), 적호 ${hex(res.m.tiger)} (${res.px.tiger}px), 바탕 ${hex(res.m.bg)}`]);
  rows.push(["30m 크기 색 차이 ΔE", `두 팀 ${res.teams.toFixed(1)}, 청랑과 바탕 ${res.wolfBg.toFixed(1)}, 적호와 바탕 ${res.tigerBg.toFixed(1)}`]);

  // 3) 사진 모음
  const img = (f) => `data:image/png;base64,${readFileSync(join(out, `${f}.png`)).toString("base64")}`;
  const names = Object.keys(TEAM).flatMap((team) => ["장비", "맨몸"].flatMap((g) => ["앞", "옆", "뒤"].map((l) => `${team}-${g}-${l}`)));
  await page.setViewportSize({ width: 6 * 200, height: 2 * 300 + 60 });
  await page.setContent(`<body style="margin:0;background:#222;color:#eee;font:13px sans-serif;display:flex;flex-wrap:wrap">${names.map((n) => `<div style="width:200px"><div>${TEAM[n.split("-")[0]].name} ${n.split("-").slice(1).join(" ")}</div><img src="${img(n)}" width="200" height="280"></div>`).join("")}</body>`);
  await page.screenshot({ path: join(out, "군인 모음.png"), fullPage: true });
  // 앞 판과 위아래로: 군인 모음과 30m 크기
  const beforeAt = process.argv.indexOf("--before");
  if (beforeAt > 0) {
    const dir = process.argv[beforeAt + 1];
    const pic = (d, f) => `data:image/png;base64,${readFileSync(join(d, f)).toString("base64")}`;
    const row = (d, label) => `<div style="display:flex;gap:8px;align-items:flex-start;margin:6px"><div style="width:90px">${label}</div><img src="${pic(d, "군인 모음.png")}" width="900"><img src="${pic(d, "30m 크기 4배.png")}" width="480"></div>`;
    await page.setViewportSize({ width: 1500, height: 1000 });
    await page.setContent(`<body style="margin:0;background:#222;color:#eee;font:15px sans-serif">${row(dir, "고치기 전")}${row(out, "고친 뒤")}</body>`);
    await page.screenshot({ path: join(out, "비교.png"), fullPage: true });
  }
  writeFileSync(join(out, "결과.json"), JSON.stringify({ far: { ...res, half: undefined, crop: undefined }, consoleErrors }, null, 2));
} finally {
  await browser.close();
  server.stop();
}
console.log("\n" + table(["본 것", "값"], rows));
console.log(`콘솔 오류 ${consoleErrors.length}개`);
console.log(`결과: ${out}`);
exitWith(consoleErrors.length ? 1 : 0, "콘솔 오류가 있다");
