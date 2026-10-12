// 쏠 때 손과 총이 화면 한 장 사이에 얼마나 움직이나 재기: 소총 연사, 권총, 저격총, 그리고 견줄 동작(꺼내기, 장전, 뛰기).
// 재는 방법과 상한은 harness/kicklib.mjs. 상한 검사는 verify.mjs 가 커밋마다 한다. 쏘기 동작을 바꿨을 때 이것을 돌려 본다.
//   cd harness && npm run kick                                   # 표, harness-output/kick-<시각>/ 에 결과.json, 그림, 사진
//   cd harness && npm run kick -- --before ../harness-output/kick-<전>   # 앞 판과 나란히 (비교.png, 비교 표)

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { KICK_LIMITS, REFERENCE, SCENES, judge, measureScene, photo, svgCamChart, svgChart } from "./kicklib.mjs";
import { exitWith, launch, makeOutDir, openHarness, startServer, table } from "./lib.mjs";

const beforeAt = process.argv.indexOf("--before");
const beforeDir = beforeAt > 0 ? process.argv[beforeAt + 1] : null;
const server = await startServer(5196);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("kick");
const results = {};
const rows = [];
const failures = [];
const aimRows = [];
try {
  await openHarness(page, server.url);
  for (const scene of [...SCENES, ...REFERENCE]) {
    const r = {};
    const ref = REFERENCE.includes(scene);
    // 판: 흔들림 켬 (지금 게임), 흔들림 끔, 시점 나눔 끔 (시점 반동을 한 틱에 다 그리던 예전)
    for (const [key, sway, kick] of ref ? [["sway", true, true]] : [["sway", true, true], ["noSway", false, true], ["noViewKick", true, false]]) {
      const m = await measureScene(page, scene, sway, kick);
      r[key] = m;
      const label = { sway: "흔들림 켬", noSway: "흔들림 끔", noViewKick: "시점 나눔 끔" }[key];
      const { s } = m;
      const t = s.top;
      rows.push([
        scene.name,
        label,
        `${t.pxMax.toFixed(1)}px (${Object.entries(t.px).sort((a, b) => b[1] - a[1])[0]?.[0]})`,
        `${t.action} ${(t.progress * 100).toFixed(0)}%${t.prev ? ` (${t.prev} 와 섞는 몫 ${t.weight.toFixed(2)})` : ""}, 앞 장 ${t.prevAction}`,
        `${s.top240.toFixed(1)}px (${s.ratio.toFixed(2)})`,
        `${s.topDeg.gunDeg.toFixed(2)}도 (${s.topDeg.action} ${(s.topDeg.progress * 100).toFixed(0)}%)`,
        `${s.cam.toFixed(2)}도`,
        `${s.part.toFixed(0)}px`,
        ref ? "-" : `${s.peak.px.toFixed(0)}px, ${s.peak.deg.toFixed(1)}도, ${s.peak.tick.toFixed(0)}틱`,
      ]);
      if (!ref) aimRows.push([scene.name, label, `${s.aim.kickMax.toFixed(2)}도`, `${s.cam.toFixed(2)}도 (${(s.aim.camShare * 100).toFixed(0)}%)`, `${s.aim.offAimMax.toFixed(2)}도`, `${s.aim.offAimTicks.toFixed(2)}틱 (${((s.aim.offAimTicks / 60) * 1000).toFixed(0)}ms)`, `${s.aim.shotOff.toFixed(4)}도 (${s.aim.shots}발)`]);
      if (key === "sway" && !ref) for (const c of judge(scene, s)) if (!c.ok) failures.push(`${c.label}: ${c.got}`);
    }
    results[scene.id] = r;
  }
  for (const scene of SCENES) {
    writeFileSync(join(out, `${scene.id}.svg`), svgChart(scene.name, results[scene.id].sway.d60, results[scene.id].sway.d240));
    writeFileSync(join(out, `시점-${scene.id}.svg`), svgCamChart(scene.name, [results[scene.id].noViewKick, results[scene.id].sway]));
    // 쏘기 전과 첫 발이 가장 멀리 튄 장
    await photo(page, scene, 0, join(out, `${scene.id}-0-쏘기전.png`));
    await photo(page, scene, Math.round(results[scene.id].sway.s.peak.tick), join(out, `${scene.id}-1-가장튐.png`));
  }
  for (const scene of SCENES) {
    await page.setContent(`<body style="margin:0;background:#fff">${svgChart(scene.name, results[scene.id].sway.d60, results[scene.id].sway.d240)}</body>`);
    await page.screenshot({ path: join(out, `${scene.id}.png`), clip: { x: 0, y: 0, width: 900, height: 260 } });
    await page.setContent(`<body style="margin:0;background:#fff">${svgCamChart(scene.name, [results[scene.id].noViewKick, results[scene.id].sway])}</body>`);
    await page.screenshot({ path: join(out, `시점-${scene.id}.png`), clip: { x: 0, y: 0, width: 900, height: 300 } });
  }
  if (beforeDir) {
    // 앞 판과 나란히: 위는 앞 판, 아래는 이번 판. 가장 튄 장 사진과 그림
    const img = (p) => `data:image/png;base64,${readFileSync(p).toString("base64")}`;
    const before = JSON.parse(readFileSync(join(beforeDir, "결과.json"), "utf8")).results;
    const cell = (dir, chart, label) => `<div style="display:flex;gap:6px;align-items:flex-start"><div style="width:120px;font:16px sans-serif">${label}</div><img src="${img(dir)}" width="640"><div style="width:630px;zoom:0.7">${chart}</div></div>`;
    for (const scene of SCENES) {
      const a = before[scene.id].sway, b = results[scene.id].sway;
      // 두 판을 같은 세로 눈금으로 그린다
      const scale = Math.max(KICK_LIMITS.framePx * 1.2, ...[a, b].flatMap((m) => [...m.d60.map((d) => d.pxMax), ...m.d240.map((d) => d.pxMax * 4)]));
      await page.setViewportSize({ width: 1420, height: 760 });
      await page.setContent(`<body style="margin:6px;background:#fff">${cell(join(beforeDir, `${scene.id}-1-가장튐.png`), svgChart(scene.name, a.d60, a.d240, scale), `${scene.name}<br>고치기 전`)}${cell(join(out, `${scene.id}-1-가장튐.png`), svgChart(scene.name, b.d60, b.d240, scale), `${scene.name}<br>고친 뒤`)}</body>`);
      await page.screenshot({ path: join(out, `비교-${scene.id}.png`), fullPage: true });
    }
  }
} finally {
  await browser.close();
  server.stop();
}
writeFileSync(join(out, "결과.json"), JSON.stringify({ limits: KICK_LIMITS, results, consoleErrors }, null, 2));
console.log("\n" + table(["장면", "판", "60Hz 한 장 가장 큰 움직임", "그때 동작", "240Hz 같은 구간 한 장 (비)", "총 방향 가장 큰 변화", "시점 가장 큰 변화", "부품 가장 큰 움직임", "첫 발 가장 멀리 (총구, 총 방향, 걸린 틱)"], rows));
console.log("\n시점과 조준점 (240Hz 로 잰 어긋남)\n" + table(["장면", "판", "한 발 반동 (가장 큼)", "시점이 한 장에 (그 발의 몫)", "조준점과 탄 방향 가장 큰 어긋남", "어긋난 채 가장 오래", "쏜 탄과 직전 조준점"], aimRows));
if (beforeDir) {
  const before = JSON.parse(readFileSync(join(beforeDir, "결과.json"), "utf8")).results;
  const cmp = [];
  for (const scene of SCENES) {
    const a = before[scene.id].sway.s, b = results[scene.id].sway.s;
    const aa = a.aim ?? {}, ba = b.aim;
    const n = (v, k = 2) => (v === undefined ? "-" : v.toFixed(k));
    cmp.push([scene.name, `${a.top.pxMax.toFixed(1)} → ${b.top.pxMax.toFixed(1)}px`, `${a.topDeg.gunDeg.toFixed(2)} → ${b.topDeg.gunDeg.toFixed(2)}도`, `${a.peak.deg.toFixed(1)} → ${b.peak.deg.toFixed(1)}도`, `${a.cam.toFixed(2)} → ${b.cam.toFixed(2)}도`, `${n(aa.camShare && aa.camShare * 100, 0)} → ${(ba.camShare * 100).toFixed(0)}%`, `${n(aa.offAimMax)} → ${ba.offAimMax.toFixed(2)}도`, `${n(aa.offAimTicks)} → ${ba.offAimTicks.toFixed(2)}틱`, `${n(aa.shotOff, 4)} → ${ba.shotOff.toFixed(4)}도`]);
  }
  console.log("\n앞 판과 견줌 (흔들림 켬)\n" + table(["장면", "한 장 손과 총", "한 장 총 방향", "한 발 총 방향", "한 장 시점", "그 발의 몫", "조준점 어긋남", "어긋난 시간", "쏜 탄과 조준점"], cmp));
}
console.log(failures.length ? "\n상한 넘음:\n- " + failures.join("\n- ") : "\n상한 안 (KICK_LIMITS)");
console.log(`콘솔 오류 ${consoleErrors.length}개`);
console.log(`결과: ${out}`);
exitWith(consoleErrors.length || failures.length ? 1 : 0, "콘솔 오류나 실패한 확인이 있다");
