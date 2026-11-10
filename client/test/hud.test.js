// 화면 정보의 글자 셈 (기획서 4-7, src/view/hud.js): 라운드 줄의 남은 시간, 폭탄 상태 (공격팀에게만), 라운드 끝 까닭
import { test } from "node:test";
import assert from "node:assert/strict";
import { bombText, clockText, reasonText, roundClock } from "../src/view/hud.js";
import { ruleTicks } from "../../shared/rules.js";

test("남은 시간은 그 상태의 남은 초를 올림한 m:ss, 설치되면 폭탄, 끝과 판 끝은 비운다", () => {
  const prep = ruleTicks("prepSeconds");
  const fight = ruleTicks("roundSeconds");
  assert.equal(roundClock({ phase: "prep", since: 100 }, 100), clockText(prep / 60));
  assert.equal(roundClock({ phase: "prep", since: 100 }, 100 + prep - 1), "0:01");
  assert.equal(roundClock({ phase: "prep", since: 100 }, 100 + prep + 30), "0:00");
  assert.equal(roundClock({ phase: "fight", since: 0, planted: null }, 61), clockText(Math.ceil((fight - 61) / 60)));
  assert.equal(roundClock({ phase: "fight", since: 0, planted: 50 }, 61), "폭탄");
  assert.equal(roundClock({ phase: "end", since: 0 }, 10), "");
  assert.equal(roundClock({ phase: "over", since: 0 }, 10), "");
  assert.equal(clockText(125), "2:05");
});

test("폭탄 상태는 공격팀에게만, 준비와 싸움 동안: 설치됨, 떨어짐, 내가 듦, 다른 사람이 듦", () => {
  const name = (id) => ({ 2: "가람" })[id];
  const r = (bomb, extra = {}) => ({ phase: "fight", attack: "wolf", planted: null, bomb, ...extra });
  assert.deepEqual(bombText(r({ carrier: 1 }), 1, "wolf", name), ["폭탄: 내가 들고 있음", false]);
  assert.deepEqual(bombText(r({ carrier: 2 }), 1, "wolf", name), ["폭탄: 가람 들고 있음", false]);
  assert.deepEqual(bombText(r({ dropped: { at: [0, 0, 0] } }), 1, "wolf", name), ["폭탄 떨어짐", true]);
  assert.deepEqual(bombText(r({ at: [0, 0, 0] }, { planted: 9 }), 1, "wolf", name), ["폭탄 설치됨", false]);
  assert.equal(bombText(r({ carrier: 2 }), 3, "tiger", name), null);
  assert.equal(bombText(r({ carrier: 1 }, { phase: "end" }), 1, "wolf", name), null);
});

test("라운드 끝 까닭 글자는 다섯 까닭마다 다르고, 전멸은 쓰러진 팀 이름을 쓴다", () => {
  const all = ["exploded", "defendersDown", "defused", "timeUp", "attackersDown"].map((k) => reasonText(k, "wolf"));
  assert.equal(new Set(all).size, 5);
  assert.equal(reasonText("defendersDown", "wolf"), "적호 모두 쓰러짐");
  assert.equal(reasonText("attackersDown", "wolf"), "청랑 모두 쓰러짐");
  assert.equal(reasonText("attackersDown", "tiger"), "적호 모두 쓰러짐");
});
