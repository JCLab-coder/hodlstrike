// 손과 총의 흔들림 크기 재기: 게임 안에서 장면마다 틱마다 흔들림(state().sway, 1인칭 묶음에 얹는 값)을 읽는다.
// 화면 없는 크롬은 그리기가 느려 틱마다 그리지는 않는다. 그린 화면에 실제로 얹히는지는 verify.mjs 가 본다.
//   cd harness && npm run sway   # 표 출력, harness-output/sway-<시각>/결과.json
// 잰 값은 docs/화풍.md 3.1 에 옮겨 적는다. 흔들림을 바꿨을 때 돌린다 (커밋마다 돌리지는 않는다).
// 흔들림이 화면에만 있다는 증명은 verify.mjs 의 "흔들림은 화면에만" 단계가 커밋마다 한다.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, launch, makeOutDir, openHarness, startServer, table } from "./lib.mjs";
import { place, SPOTS } from "./spots.mjs";

const server = await startServer(5187);
const { browser, page, consoleErrors } = await launch();
const out = makeOutDir("sway");
const H = (fn, arg) => page.evaluate(fn, arg);

// 장면 하나: plan.place 에 서서 n 틱 동안, 틱 i 에 plan.keys(문자열 식)의 키를 누르고 plan.turn 만큼 시점을 돌리며
// 틱마다 그린 흔들림을 모은다 (식은 페이지 안에서 i 로 계산한다)
async function scene(name, n, plan) {
  return H(async ({ n, plan }) => {
    const h = window.__harness;
    h.resetWeapon();
    h.resetHealth();
    h.placePlayer(plan.place);
    h.step(30); // 앞 장면의 흔들림이 가라앉게
    const rows = [];
    let yaw = plan.place.yaw;
    for (let i = 0; i < n; i++) {
      const keys = new Function("i", `return ${plan.keys}`)(i);
      if (plan.turn) {
        yaw += new Function("i", `return ${plan.turn}`)(i);
        h.look(yaw, 0);
      }
      if (keys.length) h.hold(keys, 1);
      if (plan.shootEvery && i % plan.shootEvery === 0 && i < (plan.shootUntil ?? n)) h.shoot();
      h.step(1);
      const s = h.state();
      rows.push({ i, sway: s.sway, grounded: s.player.grounded, speed: Math.hypot(s.player.vx, s.player.vy), shots: s.recoil?.shots, recoil: Math.hypot(s.recoil.yaw, s.recoil.pitch) });
    }
    return rows;
  }, { n, plan });
}

const rng = (xs) => Math.max(...xs) - Math.min(...xs);
const mm = (v) => `${(v * 1000).toFixed(1)}mm`;
const dg = (v) => `${v.toFixed(2)}도`;
const pos = (rows, k) => rows.map((r) => r.sway.pos[k]);
const rot = (rows, k) => rows.map((r) => r.sway.rot[k]);
const results = {};
const table_ = [];
const put = (name, what, value, raw) => {
  table_.push([name, what, value]);
  results[`${name} ${what}`] = raw;
};

try {
  await openHarness(page, server.url);
  await H(() => window.__harness.setShooting(false));
  // 달리기 자리 (harness/spots.mjs 의 run). 첫 블록에서는 마당 남쪽 줄의 서쪽 끝에서 동쪽을 보았다 (8.5m 트임).
  // 볕골 동쪽 큰길은 앞이 30m 트여 같은 조건이다
  const spot = place(SPOTS.run);

  // 서 있기 (숨 쉬기)
  const stand = await scene("서 있기", 480, { place: spot, keys: "[]" });
  put("서 있기", "아래위 폭", mm(rng(pos(stand, 1))), rng(pos(stand, 1)));
  put("서 있기", "앞 들기 폭", dg(rng(rot(stand, 0))), rng(rot(stand, 0)));

  // 걸음 흔들림: 움직이기 시작하고 30틱 뒤부터 60틱
  for (const [name, keys, speed] of [["그냥 움직이기", '["forward"]', "5.0m/s"], ["Shift 걷기", '["forward","walk"]', "2.2m/s"], ["앉아 걷기", '["forward","crouch"]', "1.6m/s"]]) {
    const rows = (await scene(name, 100, { place: spot, keys })).slice(30, 90);
    put(`${name} (${speed})`, "아래위 폭", mm(rng(pos(rows, 1))), rng(pos(rows, 1)));
    put(`${name} (${speed})`, "좌우 폭", mm(rng(pos(rows, 0))), rng(pos(rows, 0)));
    put(`${name} (${speed})`, "기울기 폭", dg(rng(rot(rows, 2))), rng(rot(rows, 2)));
    put(`${name} (${speed})`, "잰 동안 빠르기", `${Math.min(...rows.map((r) => r.speed)).toFixed(2)}~${Math.max(...rows.map((r) => r.speed)).toFixed(2)}m/s`, rows.map((r) => r.speed));
  }

  // 멈추기: 90틱 움직이다 놓고, 걸음 흔들림 크기가 10% 아래로 가는 틱
  const stop = await scene("멈추기", 150, { place: spot, keys: 'i < 90 ? ["forward"] : []' });
  const settle = stop.findIndex((r) => r.i >= 90 && r.sway.amp < 0.1) - 90;
  put("멈추기", "키를 놓고 10% 아래까지", `${settle}틱 (${(settle / 60).toFixed(2)}초)`, settle);

  // 시점을 빨리 돌리기: 20틱 동안 한 틱에 3도씩 왼쪽으로, 그다음 멈춤
  const turn = await scene("시점 돌리기", 80, { place: spot, keys: "[]", turn: "i < 20 ? 3 : 0" });
  const lag = rot(turn, 1);
  const back = turn.findIndex((r) => r.i >= 20 && Math.abs(r.sway.rot[1]) < 0.1) - 20;
  put("시점 돌리기 (180도/초)", "총이 늦는 각도 끝", dg(Math.min(...lag)), Math.min(...lag));
  put("시점 돌리기 (180도/초)", "멈추고 따라오기 (0.1도 안)", `${back}틱`, back);

  // 점프
  const jump = await scene("점프", 120, { place: spot, keys: 'i === 2 ? ["jump"] : []' });
  const landI = jump.findIndex((r, k) => k > 3 && r.grounded && !jump[k - 1].grounded);
  const airMin = Math.min(...pos(jump.slice(0, landI), 1));
  const landMin = Math.min(...pos(jump.slice(landI, landI + 20), 1));
  put("점프", "공중에서 내려감", mm(-airMin), -airMin);
  put("점프", "착지에서 가장 깊이", mm(-landMin), -landMin);

  // 앉기
  const crouch = await scene("앉기", 60, { place: spot, keys: '["crouch"]' });
  const c = crouch.at(-1).sway;
  put("앉기", "옮김 (오른쪽, 위, 뒤)", c.pos.map((v) => mm(v)).join(", "), c.pos);
  put("앉기", "기울기", dg(c.rot[2]), c.rot[2]);

  // 연사 30발 (방아쇠를 누르고 있기)
  const spray = await scene("연사", 450, { place: spot, keys: 'i < 190 ? ["fire"] : []' });
  put("연사 30발", "총구가 들린 끝", dg(Math.max(...rot(spray.slice(0, 190), 0))), Math.max(...rot(spray.slice(0, 190), 0)));
  put("연사 30발", "좌우 흔들림 폭", dg(rng(rot(spray.slice(20, 190), 1))), rng(rot(spray.slice(20, 190), 1)));
  // 놓으면 화면 반동이 돌아오는 몫만큼 함께 내려온다
  const down = spray.findIndex((r) => r.i >= 190 && r.sway.rot[0] < 0.5) - 190;
  put("연사 30발", "놓고 앞 들기 0.5도 아래까지", `${down}틱 (${(down / 60).toFixed(2)}초)`, down);
  const recoilBack = spray.findIndex((r) => r.i >= 190 && r.recoil === 0) - 190;
  put("연사 30발", "놓고 화면 반동이 다 돌아오기까지", `${recoilBack}틱 (${(recoilBack / 60).toFixed(2)}초)`, recoilBack);
  put("연사 30발", "놓고 260틱 뒤 앞 들기", dg(spray.at(-1).sway.rot[0]), spray.at(-1).sway.rot[0]);

  // 저격총 조준경: 손과 총을 숨긴다
  const scoped = await H(async () => {
    const h = window.__harness;
    h.selectSlot(1); h.step(1); // 소총을 든 채 1 → 저격총
    h.step(70);
    h.aim(); h.step(2);
    await h.frame();
    const a = h.state();
    h.aim(); h.step(2); // 2단계
    h.aim(); h.step(2); // 풀림
    await h.frame();
    const b = h.state();
    return { on: { scoped: a.weapon.scoped, visible: a.viewmodel.visible }, off: { scoped: b.weapon.scoped, visible: b.viewmodel.visible } };
  });
  put("저격총 조준경", "켜면 손과 총", scoped.on.scoped && !scoped.on.visible ? "숨김" : "보임 (어긋남)", scoped);
  put("저격총 조준경", "끄면 손과 총", !scoped.off.scoped && scoped.off.visible ? "보임" : "숨김 (어긋남)", scoped);
} finally {
  await browser.close();
  server.stop();
}
writeFileSync(join(out, "결과.json"), JSON.stringify({ results, consoleErrors }, null, 2));
console.log("\n" + table(["장면", "잰 것", "값"], table_));
console.log(`콘솔 오류 ${consoleErrors.length}개`);
console.log(`결과: ${out}`);
exitWith(consoleErrors.length ? 1 : 0, "콘솔 오류가 있다");
