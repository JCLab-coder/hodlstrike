// 쏘는 순간 꾸밈 사진과 그리는 양 재기: 총구 불꽃(발마다 다른 모양), 탄피가 튀어 나가 떨어지는 장들, 바닥의 탄피,
// 연사 끝 연기, 권총과 저격총. 그리고 오래 쏠 때 그리는 양과 한 장 그리는 시간.
// 확인하는 숫자(불꽃, 탄피 수, 소리, 상한, 그리는 양)는 verify.mjs 의 '쏘는 순간 꾸밈' 단계가 커밋마다 본다.
// 이것은 꾸밈을 바꿨을 때 사진으로 눈으로 보려고 돌린다.
//   cd harness && npm run shotfx   # harness-output/shotfx-<시각>/

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, launch, makeOutDir, openHarness, startServer, table } from "./lib.mjs";
import { yard } from "./spots.mjs";

const server = await startServer(5193);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("shotfx");
const H = (fn, a) => page.evaluate(fn, a);
const rows = [];
const shot = async (name, clip) => page.screenshot({ path: join(out, `${name}.png`), ...(clip ? { clip } : {}) });

// 여러 장을 한 장으로 (같은 크기, 가로 cols 장)
async function sheet(name, files, cols, w, h, labels) {
  const { readFileSync } = await import("node:fs");
  const img = (f) => `data:image/png;base64,${readFileSync(join(out, `${f}.png`)).toString("base64")}`;
  await page.setViewportSize({ width: cols * w, height: Math.ceil(files.length / cols) * (h + 22) });
  await page.setContent(`<body style="margin:0;background:#222;display:flex;flex-wrap:wrap;font:14px sans-serif;color:#eee">${files.map((f, i) => `<div style="width:${w}px"><div style="height:22px;padding-left:4px">${labels[i]}</div><img src="${img(f)}" width="${w}" height="${h}"></div>`).join("")}</body>`);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
}

try {
  await openHarness(page, server.url);
  const prep = (weaponSlots, place) =>
    H(({ weaponSlots, place }) => {
      const h = window.__harness;
      h.setShooting(false);
      h.resetWeapon();
      h.placePlayer(place);
      for (const s of weaponSlots) {
        h.selectSlot(s);
        h.step(1);
      }
      h.step(90);
    }, { weaponSlots, place });
  const frameAfter = (n) => H(async (n) => { const h = window.__harness; h.step(n); await h.frame(); return h.state().shotfx; }, n);

  // 자리는 모두 가운데 마당 (첫 블록 마당의 5, 2 를 옮긴 자리. harness/spots.mjs)
  // 1) 소총 불꽃 여섯 발: 쏜 틱의 장, 총구 둘레만
  await prep([], yard(5, 2, { yaw: 0, pitch: 0 }));
  const flashes = [];
  for (let i = 0; i < 6; i++) {
    await H(() => window.__harness.shoot());
    const fx = await frameAfter(1);
    flashes.push(fx.flash);
    await shot(`불꽃-${i}`, { x: 680, y: 300, width: 320, height: 240 });
    await H(() => window.__harness.step(20));
  }
  rows.push(["소총 불꽃 여섯 발", flashes.map((f) => (f ? `그림${f.variant} ${((f.rotation * 180) / Math.PI).toFixed(0)}도 ${f.scale.toFixed(2)}m` : "없음")).join(", ")]);

  // 2) 탄피가 튀어 나가는 장들: 한 발 뒤 2, 4, 6, 8, 10, 13틱
  await prep([], yard(5, 2, { yaw: 0, pitch: -12 }));
  await H(() => { window.__harness.shoot(); window.__harness.step(1); });
  let done = 1;
  for (const t of [2, 4, 6, 8, 10, 13]) {
    await frameAfter(t - done);
    done = t;
    await shot(`탄피-${t}`, { x: 640, y: 160, width: 640, height: 560 });
  }

  // 3) 연사 30발 끝: 총구 연기, 그리고 오른쪽 아래를 보아 바닥의 탄피
  await prep([], yard(5, 2, { yaw: 0, pitch: -5 }));
  await H(() => window.__harness.hold(["fire"], 190));
  await frameAfter(190);
  const smoke = await frameAfter(12);
  await shot("연기", { x: 560, y: 220, width: 480, height: 300 });
  await H(() => window.__harness.look(-60, -45));
  const ground = await frameAfter(60);
  await shot("바닥 탄피");
  rows.push(["연사 30발 끝", `연기 ${smoke.puffs}덩이, 바닥 탄피 ${ground.live.filter((x) => x.resting).length}개 (그린 것 ${ground.shells.rifle})`]);

  // 4) 권총과 저격총
  await prep([2], yard(5, 2, { yaw: 0, pitch: -8 }));
  await H(() => window.__harness.shoot());
  const pf = await frameAfter(1);
  await shot("권총 불꽃");
  await frameAfter(6);
  await shot("권총 탄피", { x: 640, y: 160, width: 640, height: 560 });
  await prep([1], yard(5, 2, { yaw: 0, pitch: -8 }));
  await H(() => window.__harness.shoot());
  const sf = await frameAfter(1);
  await shot("저격총 불꽃");
  const bolt = await H(async () => {
    const h = window.__harness;
    for (let i = 0; i < 90; i++) {
      h.step(1);
      if (h.state().shotfx.live.length) break;
    }
    h.step(5);
    await h.frame();
    return h.state().tick;
  });
  await shot("저격총 노리쇠 탄피", { x: 640, y: 160, width: 640, height: 560 });
  rows.push(["권총, 저격총 불꽃", `권총 그림${pf.flash?.variant} ${pf.flash?.scale.toFixed(2)}m, 저격총 그림${sf.flash?.variant} ${sf.flash?.scale.toFixed(2)}m`]);

  // 5) 오래 쏘기: 탄창 다섯 번. 그리는 양과 한 장 그리는 시간 (화면 없는 크롬의 소프트웨어 그리기라 절대값보다 처음과 끝의 비를 본다)
  const perf = await H(async (place) => {
    const h = window.__harness;
    h.resetWeapon();
    h.placePlayer(place);
    h.step(60);
    const timeFrames = async () => {
      const t = performance.now();
      for (let i = 0; i < 10; i++) await h.frame();
      return (performance.now() - t) / 20; // frame() 은 두 장을 기다린다
    };
    const r = [{ label: "쏘기 전", ms: await timeFrames(), ...h.state().render, shells: 0 }];
    for (let mag = 0; mag < 5; mag++) {
      for (let i = 0; i < 190; i++) {
        h.hold(["fire"], 1);
        h.step(1);
      }
      r.push({ label: `탄창 ${mag + 1} 뒤`, ms: await timeFrames(), ...h.state().render, shells: h.state().shotfx.live.length });
      h.hold(["reload"], 1);
      h.step(125);
    }
    return r;
  }, yard(5, 2, { yaw: 0, pitch: -20 }));
  for (const p of perf) rows.push([`오래 쏘기: ${p.label}`, `탄피 ${p.shells}개, 그리기 호출 ${p.calls}, 삼각형 ${p.triangles}, 모양 ${p.geometries}, 텍스처 ${p.textures}, 한 장 ${p.ms.toFixed(1)}ms`]);

  await sheet("불꽃 모음", flashes.map((_, i) => `불꽃-${i}`), 3, 320, 240, flashes.map((f, i) => `${i + 1}발: 그림 ${f?.variant}`));
  await sheet("탄피 모음", [2, 4, 6, 8, 10, 13].map((t) => `탄피-${t}`), 3, 426, 373, [2, 4, 6, 8, 10, 13].map((t) => `쏜 뒤 ${t}틱`));
  writeFileSync(join(out, "결과.json"), JSON.stringify({ flashes, perf, bolt, consoleErrors }, null, 2));
} finally {
  await browser.close();
  server.stop();
}
console.log("\n" + table(["본 것", "값"], rows));
console.log(`콘솔 오류 ${consoleErrors.length}개`);
console.log(`결과: ${out}`);
exitWith(consoleErrors.length ? 1 : 0, "콘솔 오류가 있다");
