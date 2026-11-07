// 반동이 기획서 표(docs/기획서.md '2-1 더함. 반동이 무겁다')를 따르는지, sim 을 돌려 본다.
// 오름은 방아쇠를 누른 채 쏴서 sim 의 반동(조준 = 마우스 시점 + 반동)을, 돌아오는 빠르기는 손을 뗀 틱마다 줄어드는 양을,
// 맞았을 때는 시점 튐과 걷는 빠르기를 잰다. 탄이 오른 시점으로 나가는지도 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { HURT, MOVE, TICK_RATE } from "../src/config.js";
import { WEAPONS } from "../src/weapons.js";
import { createGame, flinchPlayer, stepGame } from "../../shared/sim/game.js";
import { readRecoil } from "../../harness/crosshairtargets.mjs";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));
const T = readRecoil();
const DEG = 180 / Math.PI;
const NORTH = { yaw: 0, pitch: 0 };
const close = (got, want, label, eps = 0.06) => assert.ok(Math.abs(got - want) <= eps, `${label}: sim ${got.toFixed(3)}° / 표 ${want}°`);

function ready(id) {
  const g = createGame(plan, 3);
  const step = (input = {}) => stepGame(g, { ...NORTH, ...input });
  if (id !== "rifle") step({ slot: WEAPONS[id].slot });
  for (let i = 0; i < 90; i++) step();
  assert.equal(g.weapon.id, id);
  return { g, step };
}

for (const id of ["rifle", "pistol", "sniper"]) {
  const t = T.weapons[id];
  test(`${WEAPONS[id].name}: 오름, 돌아오는 빠르기, 화면 튐이 기획서 표와 같고 탄이 오른 시점으로 나간다`, () => {
    const { g, step } = ready(id);
    const rises = [];
    const aims = [];
    const n = t.ten ? 10 : t.three ? 3 : 1;
    let guard = 0;
    while (rises.length < n && guard++ < 600) {
      for (const ev of step({ fire: true })) {
        if (ev.type !== "shot") continue;
        aims.push(ev.aim.pitch * DEG);
        rises.push(g.recoil.pitch * DEG);
      }
      if (WEAPONS[id].semiAuto) step({});
    }
    close(rises[0], t.first, "첫 발 뒤");
    if (t.three) close(rises[2], t.three, "3발 뒤");
    if (t.ten) close(rises[9], t.ten, "10발 뒤");
    // 탄이 나가는 조준 = 마우스 시점 + 그때까지 오른 반동 (k 번째 발은 k-1 발 뒤의 오름으로 나간다)
    aims.forEach((a, k) => close(a, k === 0 ? 0 : rises[k - 1], `${k + 1}발째 조준`, 1e-6));
    // 손을 떼면 틱마다 돌아온다
    step({});
    const a = g.recoil.pitch;
    step({});
    close(((a - g.recoil.pitch) * DEG * TICK_RATE) / Math.cos(Math.atan2(g.recoil.yaw, g.recoil.pitch)), t.recover, "돌아오는 빠르기 (초당)", 0.1);
    close(WEAPONS[id].viewPunch * DEG, t.punch, "한 발마다 화면 튐", 1e-9);
  });
}

test("아래로 당겨 누르면 시점과 탄이 제자리에 머문다 (소총 20발)", () => {
  const { g, step } = ready("rifle");
  let pitch = 0;
  const aims = [];
  while (aims.length < 20) {
    // 그 발이 나간 조준 (쏜 뒤 반동이 더해지기 전)
    for (const ev of step({ fire: true, yaw: 0, pitch })) if (ev.type === "shot") aims.push(ev.aim.pitch * DEG);
    // 사람이 패턴을 익혀 방금 오른 만큼 마우스를 내린다
    pitch = -g.recoil.pitch;
  }
  assert.ok(aims.every((a) => Math.abs(a) < 0.01), `조준 ${aims.map((a) => a.toFixed(2)).join(", ")}`);
});

test("맞으면 피해 10마다 0.6° (많아야 2.4°) 위로, 좌우로 그 반 튀고, 0.4초 동안 걷는 빠르기가 0.65배", () => {
  const h = T.hurt;
  assert.deepEqual([HURT.flinchPer10Deg, HURT.flinchMaxDeg, HURT.flinchYawShare, HURT.slowSeconds, HURT.slowScale], [h.per10, h.max, h.yawShare, h.seconds, h.scale]);
  for (const damage of [10, 34, 80]) {
    const { g } = ready("rifle");
    flinchPlayer(g, damage, g.tick);
    const want = Math.min(h.max, (damage / 10) * h.per10);
    close(g.recoil.pitch * DEG, want, `피해 ${damage} 위로`, 1e-9);
    close(Math.abs(g.recoil.yaw * DEG), want * h.yawShare, `피해 ${damage} 좌우`, 1e-9);
  }
  // 걷는 빠르기: 오른쪽으로 걷다가 맞는다
  const { g, step } = ready("rifle");
  for (let i = 0; i < 30; i++) step({ right: true });
  flinchPlayer(g, 30, g.tick);
  const speeds = [];
  for (let i = 0; i < 40; i++) {
    const x = g.player.x;
    step({ right: true });
    speeds.push(((g.player.x - x) * TICK_RATE) / (MOVE.runSpeed * WEAPONS.rifle.moveSpeedMultiplier)); // 소총의 무게를 뺀 몫
  }
  const n = Math.round(h.seconds * TICK_RATE);
  assert.ok(speeds.slice(3, n - 1).every((v) => Math.abs(v - h.scale) < 0.01), `맞은 뒤 ${speeds.slice(0, n).map((v) => v.toFixed(2)).join(" ")}`);
  assert.ok(speeds.slice(n + 6).every((v) => Math.abs(v - 1) < 0.01), `${h.seconds}초 뒤 ${speeds.slice(n).map((v) => v.toFixed(2)).join(" ")}`);
});
