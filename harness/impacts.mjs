// 맞은 자리 사진: 재질마다(담, 바닥, 나무 상자, 쇠 상자, 쇠 문) 한 발 맞은 뒤 2틱과 5틱(튀는 것), 아홉 발 뒤(구멍).
// 그리고 벽 하나에 300발 넘게 쏜 모습과 그때 그리는 양. 숫자 확인은 verify.mjs 의 '맞은 자리' 단계가 커밋마다 한다.
// 이것은 맞은 자리의 그림을 바꿨을 때 눈으로 보려고 돌린다.
//   cd harness && npm run impacts   # harness-output/impacts-<시각>/

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, launch, makeOutDir, openHarness, startServer, plan, table } from "./lib.mjs";
import { place, SPOTS, yard } from "./spots.mjs";

const server = await startServer(5192);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("impacts");
const H = (fn, a) => page.evaluate(fn, a);
const CLIP = { x: 440, y: 160, width: 400, height: 400 };
const rows = [];

// 자리는 harness/spots.mjs 에서 (첫 블록에서 볕골로 옮긴 표가 거기 있다). verify.mjs 의 '맞은 자리' 단계와 같은 자리다.
// 담과 문은 면을 따라(옆으로), 바닥은 동서로, 상자는 면을 따라 아홉 발을 3x3 으로 흩어 쏜다
const CRATE = plan.crates
  .filter((c) => !c.z && !(c.yaw ?? 0) && (c.material ?? "wood") === "wood")
  .sort((a, b) => Math.hypot(a.at[0] - 52, a.at[1] - 38) - Math.hypot(b.at[0] - 52, b.at[1] - 38))[0];
const SCENES = [
  { id: "stone", name: "담 (돌, 회벽)", place: yard(5, 1.3, { yaw: 180 }), aim: [52, 36.05, 1.4], spread: [[1, 0, 0], [0, 0, 1]] },
  { id: "floor", name: "바닥 (돌)", place: place(SPOTS.floorStone), aim: [SPOTS.floorStone.at[0], SPOTS.floorStone.at[1] + 1.2, 0], spread: [[1, 0, 0], [0, 1, 0]] },
  { id: "wood", name: "나무 상자", place: { x: CRATE.at[0], y: CRATE.at[1] - CRATE.size / 2 - 0.8, yaw: 0 }, aim: [CRATE.at[0], CRATE.at[1] - CRATE.size / 2, 0.6], spread: [[1, 0, 0], [0, 0, 1]] },
  { id: "metal", name: "바닥 (녹슨 철판)", place: place(SPOTS.floorMetal), aim: [SPOTS.floorMetal.at[0], SPOTS.floorMetal.at[1] + 1.2, 0], spread: [[1, 0, 0], [0, 1, 0]] },
  { id: "door", name: "쇠 문", place: place(SPOTS.door), aim: [SPOTS.door.at[0], SPOTS.door.at[1] + 1.3, 1.1], spread: [[1, 0, 0], [0, 0, 1]] },
];

try {
  await openHarness(page, server.url);
  for (const sc of SCENES) {
    const first = await H(async (sc) => {
      const h = window.__harness;
      h.setShooting(false);
      h.resetWeapon();
      h.clearImpacts();
      h.selectSlot(2);
      h.step(1);
      h.placePlayer({ ...sc.place, pitch: 0 });
      h.step(40);
      h.aimAt(sc.aim);
      h.shoot();
      const hit = h.step(1).find((e) => e.type === "shot")?.hit;
      h.step(1);
      await h.frame();
      return { material: hit?.material, particles: h.state().impacts.particles.length };
    }, sc);
    await page.screenshot({ path: join(out, `${sc.id}-1.png`), clip: CLIP });
    await H(async () => { window.__harness.step(3); await window.__harness.frame(); });
    await page.screenshot({ path: join(out, `${sc.id}-2.png`), clip: CLIP });
    const holes = await H(async (sc) => {
      const h = window.__harness;
      const [u, v] = sc.spread;
      h.step(6); // 권총 연사 간격(9틱)이 지나게
      for (let i = 0; i < 8; i++) {
        const a = (i % 3) - 1, b = Math.floor(i / 3) - 1;
        h.aimAt(sc.aim.map((x, k) => x + (u[k] * a + v[k] * b) * 0.12));
        h.shoot();
        h.step(12);
      }
      h.aimAt(sc.aim);
      h.step(20);
      await h.frame();
      return h.state().impacts.holes.length;
    }, sc);
    await page.screenshot({ path: join(out, `${sc.id}-3.png`), clip: CLIP });
    rows.push([sc.name, `재질 ${first.material}, 튀는 것 ${first.particles}개, 구멍 ${holes}개`]);
  }

  // 벽 하나에 계속 쏘기 (가운데 마당 남쪽 담. 첫 블록에서는 마당 5, 3 에서 남쪽 담 y = 0.05 였다)
  const wall = await H(async ({ place, wallY, x0 }) => {
    const h = window.__harness;
    h.resetWeapon();
    h.clearImpacts();
    h.placePlayer(place);
    h.step(30);
    for (let k = 0; k < 330; k++) {
      h.setAmmo(30);
      h.aimAt([x0 + (k % 22) * 0.18, wallY, 0.6 + Math.floor(k / 22) * 0.22]);
      h.shoot();
      h.step(7);
    }
    h.aimAt([place.x, wallY, 1.8]);
    h.step(20);
    await h.frame();
    return { holes: h.state().impacts.holes.length, shots: h.state().stats.shots, ...h.state().render };
  }, { place: yard(5, 3, { yaw: 180 }), wallY: 36.05, x0: 50 });
  await page.screenshot({ path: join(out, "벽 하나에 계속.png") });
  rows.push(["벽 하나에 계속 쏘기", `${wall.shots}발, 남은 구멍 ${wall.holes}개, 그리기 호출 ${wall.calls}, 삼각형 ${wall.triangles}`]);

  // 재질마다 세 장을 한 장으로
  const img = (f) => `data:image/png;base64,${readFileSync(join(out, `${f}.png`)).toString("base64")}`;
  await page.setViewportSize({ width: 3 * 300 + 150, height: SCENES.length * 300 + 30 });
  await page.setContent(`<body style="margin:0;background:#222;color:#eee;font:14px sans-serif"><div style="display:flex;padding-left:150px">${["맞고 2틱", "5틱", "아홉 발 뒤"].map((t) => `<div style="width:300px;height:30px">${t}</div>`).join("")}</div>${SCENES.map((sc) => `<div style="display:flex"><div style="width:150px">${sc.name}</div>${[1, 2, 3].map((k) => `<img src="${img(`${sc.id}-${k}`)}" width="300" height="300">`).join("")}</div>`).join("")}</body>`);
  await page.screenshot({ path: join(out, "재질 모음.png"), fullPage: true });
  writeFileSync(join(out, "결과.json"), JSON.stringify({ rows, wall, consoleErrors }, null, 2));
} finally {
  await browser.close();
  server.stop();
}
console.log("\n" + table(["본 것", "값"], rows));
console.log(`콘솔 오류 ${consoleErrors.length}개`);
console.log(`결과: ${out}`);
exitWith(consoleErrors.length ? 1 : 0, "콘솔 오류가 있다");
