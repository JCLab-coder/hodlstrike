// 설정 읽기 (기획서 4-8, src/settings.js): 틀린 값과 범위 밖은 기본값이나 끝 값, 4-7 의 피해 표시 열쇠를 옮긴다. 그리고 기다림 판단 (src/view/hud.js)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, clampStep, parseSettings } from "../src/settings.js";
import { isWaiting } from "../src/view/hud.js";

test("저장된 설정이 없거나 깨졌으면 기본값 (감도 1, 시야각 75, 소리 100, 피해 표시 켬)", () => {
  assert.deepEqual(parseSettings(null), DEFAULTS);
  assert.deepEqual(parseSettings("{깨짐"), DEFAULTS);
  assert.deepEqual(DEFAULTS, { sens: 1, fov: 75, volume: 100, damage: true });
});

test("값은 범위 안의 한 칸으로 맞추고, 4-7 의 피해 표시 끔을 옮긴다", () => {
  assert.deepEqual(parseSettings(JSON.stringify({ sens: 2.04, fov: 140, volume: -3, damage: false })), { sens: 2, fov: 100, volume: 0, damage: false });
  assert.equal(parseSettings(null, "0").damage, false);
  assert.equal(parseSettings(JSON.stringify({ damage: true }), "0").damage, true);
  assert.equal(clampStep(1.27, 0.2, 4, 0.1), 1.3);
});

test("기다림: 폭탄전 방의 준비이고 상대 팀에 붙어 있는 사람이 없을 때만", () => {
  const prep = { phase: "prep" };
  assert.equal(isWaiting(prep, "wolf", [{ team: "wolf", connected: true }]), true);
  assert.equal(isWaiting(prep, "wolf", [{ team: "wolf", connected: true }, { team: "tiger", connected: false }]), true);
  assert.equal(isWaiting(prep, "wolf", [{ team: "tiger", connected: true }]), false);
  assert.equal(isWaiting({ phase: "fight" }, "wolf", []), false);
  assert.equal(isWaiting(null, "wolf", []), false);
});
