// 두 팀 군인을 게임 화면에서 찍는다: 팀마다 앞, 옆, 뒤(3m), 방어구를 입은 모습과 벗은 모습, 그리고 30m 에서 보이는 크기.
// 15m 에서 찍은 화면을 가로세로 절반으로 줄여 30m 에서의 크기(키 29px 쯤)로 본다 (첫 블록은 20m 라 30m 를 뗄 수 없었다.
// 볕골은 뗄 수 있지만 1, 2편의 숫자와 견주려고 같은 방법을 쓴다).
// 그때 두 팀 군인 픽셀의 평균 색과 그 차이(ΔE)도 잰다. 판정 상자와 겉모습이 맞는지는 단위 시험(client/test/target_view.test.js),
// 머리가 벽 앞에서 보이는지는 verify 가 본다. 군인을 바꿨을 때 이것으로 눈으로 본다.
//   cd harness && npm run soldiers                                         # harness-output/soldiers-<시각>/
//   cd harness && npm run soldiers -- --before '분홍 판=../harness-output/soldiers-<앞 판>'   # 앞 판들과 위아래로 (비교.png)
//   (--before 는 여러 번 쓸 수 있다. 이름을 안 적으면 '고치기 전' 이다)

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, launch, makeOutDir, openHarness, ROOT, startServer, table } from "./lib.mjs";
import { AWAY, FAR_SPOTS } from "./spots.mjs";
import { chromaOf, readTeams, TEAM_NAMES } from "./teamcolors.mjs";

const server = await startServer(5189);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("soldiers");
const H = (fn, a) => page.evaluate(fn, a);
const rows = [];
const checks = [];
// 보는 쪽과 그 오른쪽 (평면도 yaw: 0 은 북쪽, 90 은 서쪽)
const dirOf = (yaw) => [-Math.sin((yaw * Math.PI) / 180), Math.cos((yaw * Math.PI) / 180)];
const sideOf = (yaw) => { const d = dirOf(yaw); return [d[1], -d[0]]; };

// 군인 목표 (docs/화풍.md 의 표를 읽는다)
function readTargets(title, keys) {
  const md = readFileSync(join(ROOT, "docs", "화풍.md"), "utf8");
  const m = md.match(new RegExp(`<!-- ${title} 시작 -->([\\s\\S]*?)<!-- ${title} 끝 -->`));
  if (!m) throw new Error(`docs/화풍.md 에 '${title}' 표가 없다`);
  const out = {};
  for (const line of m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2)) {
    const [label, key, min, max] = line.trim().replace(/^\||\|$/g, "").split("|").map((v) => v.trim());
    const num = (v) => (v === "-" ? null : Number(v));
    out[key.replace(/`/g, "")] = { name: label, min: num(min), max: num(max) };
  }
  for (const k of keys) if (!out[k]) throw new Error(`'${title}' 표에 '${k}' 줄이 없다`);
  return out;
}
const T = readTargets("30m 군인 목표", ["tiger_bg", "wolf_bg", "teams"]);
const CHROMA = readTargets("군복 맑기 금", ["part_c"]).part_c;

// 화풍을 지키는 금: 군복과 팀 색 부위가 1, 2 편의 옛 군복과 무기보다 맑으면(쨍하면) 안 된다 (docs/화풍.md 3.3).
// 바탕과의 차이만 금으로 두면 숫자는 맑을수록 좋아져서 분홍과 하늘빛 쪽으로 끌려간다. 그래서 위쪽 금을 따로 둔다
const chroma = chromaOf(readTeams());
for (const [team, top] of Object.entries(chroma)) {
  rows.push([`${TEAM_NAMES[team]} 가장 맑은 부위`, `${top.name} ${top.hex} (밝기 L ${top.L.toFixed(1)}, 맑기 C ${top.C.toFixed(1)}, 색상 h ${top.h.toFixed(0)}도)`]);
  checks.push({ label: `${TEAM_NAMES[team]} 군복과 팀 색 부위의 맑기 C 가 ${CHROMA.max} 아래`, ok: top.C <= CHROMA.max, got: `${top.C.toFixed(1)} (${top.name} ${top.hex})` });
}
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

  // 2) 30m 크기: 바탕 여섯 자리에서 두 팀을 15m 떨어뜨려 나란히 세우고, 화면을 절반으로 줄인다.
  // 한 자리로 재면 '어디서나 보인다' 를 말할 수 없다. 자리마다 재고 가장 나쁜 값으로 판정한다 (docs/화풍.md 3.3)
  const far = async (spot, present) =>
    H(async ({ present, spot, dir, side }) => {
      const h = window.__harness;
      h.resetTargets();
      const cam = spot.at;
      // 쓰지 않는 과녁은 카메라 뒤로 치운다 (보는 쪽의 반대라 사진에 들어올 수 없다)
      const back = (k, o) => ({ x: cam[0] - dir[0] * k + side[0] * o, y: cam[1] - dir[1] * k + side[1] * o });
      ["target_01", "target_04", "target_05"].forEach((o, k) => h.moveTarget(o, back(2 + k, k % 2 ? 1.5 : -1.5)));
      const at = (o) => ({ x: cam[0] + dir[0] * 15 + side[0] * o, y: cam[1] + dir[1] * 15 + side[1] * o, yaw: (spot.yaw + 180) % 360 });
      // 왼쪽이 적호, 오른쪽이 청랑 (보는 쪽에서 왼쪽은 side 의 반대)
      h.moveTarget("target_03", present ? at(-0.3) : back(5, -1.5));
      h.moveTarget("target_02", present ? at(0.3) : back(5, 1.5));
      h.setGear(["target_02", "target_03"], { vest: true, helmet: true });
      h.placePlayer({ x: cam[0], y: cam[1], yaw: spot.yaw, pitch: 0 });
      h.step(2);
      await h.frame();
    }, { present, spot, dir: dirOf(spot.yaw), side: sideOf(spot.yaw) });

  const measure = async (withS, without) =>
    H(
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
        // 군인 픽셀: 군인이 있을 때와 없을 때 색이 달라진 곳. 화면 가운데 왼쪽(적호)과 오른쪽(청랑).
        // 바탕은 군인이 선 자리 둘레(가운데 160px, 위아래 60px)에서 군인이 아닌 픽셀 (군인이 묻히는 것은 바로 그 둘레다)
        const sums = { wolf: [0, 0, 0, 0], tiger: [0, 0, 0, 0], bg: [0, 0, 0, 0] };
        let top = Hh, bottom = 0;
        for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
          const k = (y * W + x) * 4;
          const pa = [A.d.data[k], A.d.data[k + 1], A.d.data[k + 2]], pb = [B.d.data[k], B.d.data[k + 1], B.d.data[k + 2]];
          const la = lab(pa), lb = lab(pb);
          const diff = Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
          if (Math.abs(x - W / 2) > 80 || Math.abs(y - Hh / 2) > 60) continue;
          const key = diff > 15 ? (x < W / 2 ? "tiger" : "wolf") : "bg";
          if (key !== "bg") { top = Math.min(top, y); bottom = Math.max(bottom, y); }
          // 군인 픽셀은 군인이 있을 때 색, 바탕은 군인이 없을 때 색 (군인이 드리운 그늘이 섞이지 않게)
          const p = key === "bg" ? pb : pa;
          sums[key][0] += p[0]; sums[key][1] += p[1]; sums[key][2] += p[2]; sums[key][3]++;
        }
        const mean = (s2) => s2.slice(0, 3).map((v) => v / Math.max(1, s2[3]));
        const m = { wolf: mean(sums.wolf), tiger: mean(sums.tiger), bg: mean(sums.bg) };
        const dE = (p, q) => { const u = lab(p), v = lab(q); return Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]); };
        const crop = document.createElement("canvas");
        crop.width = 640;
        crop.height = 360;
        const cx = crop.getContext("2d");
        cx.imageSmoothingEnabled = false;
        cx.drawImage(A.c, W / 2 - 80, Hh / 2 - 45, 160, 90, 0, 0, 640, 360);
        return { m, px: { wolf: sums.wolf[3], tiger: sums.tiger[3] }, height: bottom - top + 1, teams: dE(m.wolf, m.tiger), wolfBg: dE(m.wolf, m.bg), tigerBg: dE(m.tiger, m.bg), crop: crop.toDataURL("image/png") };
      },
      { a: withS.toString("base64"), b: without.toString("base64") },
    );

  const hex = (c) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  const fars = [];
  for (const spot of FAR_SPOTS) {
    await far(spot, true);
    const withS = await page.screenshot();
    await far(spot, false);
    const without = await page.screenshot();
    const res = await measure(withS, without);
    writeFileSync(join(out, `30m-${spot.id}.png`), Buffer.from(res.crop.split(",")[1], "base64"));
    fars.push({ ...spot, ...res, crop: undefined });
    rows.push([`30m ${spot.name}`, `키 ${res.height}px, 청랑 ${hex(res.m.wolf)}, 적호 ${hex(res.m.tiger)}, 바탕 ${hex(res.m.bg)} | ΔE 두 팀 ${res.teams.toFixed(1)}, 청랑과 바탕 ${res.wolfBg.toFixed(1)}, 적호와 바탕 ${res.tigerBg.toFixed(1)}`]);
  }
  // 가장 나쁜 값으로 판정한다 (docs/화풍.md 의 '30m 군인 목표' 표)
  const worst = (key) => fars.reduce((a, f) => (f[key] < a[key] ? f : a));
  for (const [key, label, want] of [["tigerBg", "적호와 바탕", T.tiger_bg], ["wolfBg", "청랑과 바탕", T.wolf_bg], ["teams", "두 팀 사이", T.teams]]) {
    const w = worst(key);
    checks.push({ label: `30m ${label} 색 차이: 바탕 ${fars.length}자리 가운데 가장 나쁜 값이 ${want.min} 이상`, ok: w[key] >= want.min, got: `${w[key].toFixed(1)} (${w.name}), ${fars.map((f) => f[key].toFixed(1)).join(", ")}` });
  }
  // 바탕 여섯을 한 장으로
  {
    const pic = (f) => `data:image/png;base64,${readFileSync(join(out, f)).toString("base64")}`;
    await page.setViewportSize({ width: 5 * 324, height: 400 });
    await page.setContent(`<body style="margin:0;background:#222;color:#eee;font:13px sans-serif;display:flex">${fars.map((f) => `<div style="width:320px;margin:2px"><div>${f.name} (적호 ${f.tigerBg.toFixed(1)}, 청랑 ${f.wolfBg.toFixed(1)})</div><img src="${pic(`30m-${f.id}.png`)}" width="320" height="180"></div>`).join("")}</body>`);
    await page.screenshot({ path: join(out, "30m 크기 4배.png"), fullPage: true });
  }

  // 3) 사진 모음
  const img = (f) => `data:image/png;base64,${readFileSync(join(out, `${f}.png`)).toString("base64")}`;
  const names = Object.keys(TEAM).flatMap((team) => ["장비", "맨몸"].flatMap((g) => ["앞", "옆", "뒤"].map((l) => `${team}-${g}-${l}`)));
  await page.setViewportSize({ width: 6 * 200, height: 2 * 300 + 60 });
  await page.setContent(`<body style="margin:0;background:#222;color:#eee;font:13px sans-serif;display:flex;flex-wrap:wrap">${names.map((n) => `<div style="width:200px"><div>${TEAM[n.split("-")[0]].name} ${n.split("-").slice(1).join(" ")}</div><img src="${img(n)}" width="200" height="280"></div>`).join("")}</body>`);
  await page.screenshot({ path: join(out, "군인 모음.png"), fullPage: true });
  // 앞 판들과 위아래로: 군인 모음과 바탕 여섯의 30m 크기 (--before '이름=폴더' 를 여러 번)
  const befores = process.argv.flatMap((v, i) => (process.argv[i - 1] === "--before" ? [v] : []));
  if (befores.length) {
    const pic = (d, f) => `data:image/png;base64,${readFileSync(join(d, f)).toString("base64")}`;
    const row = (d, label) => `<div style="display:flex;gap:8px;align-items:flex-start;margin:6px"><div style="width:110px">${label}</div><img src="${pic(d, "군인 모음.png")}" width="760"><img src="${pic(d, "30m 크기 4배.png")}" width="700"></div>`;
    const rows2 = befores.map((v) => { const k = v.indexOf("="); return k < 0 ? row(v, "고치기 전") : row(v.slice(k + 1), v.slice(0, k)); });
    await page.setViewportSize({ width: 1560, height: 1000 });
    await page.setContent(`<body style="margin:0;background:#222;color:#eee;font:15px sans-serif">${rows2.join("")}${row(out, "고친 뒤")}</body>`);
    await page.screenshot({ path: join(out, "비교.png"), fullPage: true });
  }
  writeFileSync(join(out, "결과.json"), JSON.stringify({ fars, chroma, checks, targets: { ...T, part_c: CHROMA }, consoleErrors }, null, 2));
} finally {
  await browser.close();
  server.stop();
}
console.log("\n" + table(["본 것", "값"], rows));
console.log("\n" + table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
console.log(`콘솔 오류 ${consoleErrors.length}개`);
console.log(`결과: ${out}`);
const bad = checks.filter((c) => !c.ok).length;
exitWith(bad || consoleErrors.length ? 1 : 0, bad ? `${bad}개가 금을 못 넘는다 (위 표의 × 줄)` : "콘솔 오류가 있다");
