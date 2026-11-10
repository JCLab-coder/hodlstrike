// 무기 칸 안내 글 (view/slothint.js): 같은 칸의 무기와 하는 일, 지금 든 것, 한 번 더 누르면 무엇
import { test } from "node:test";
import assert from "node:assert/strict";

import { slotHint } from "../src/view/slothint.js";

test("1번 칸: 소총을 들면 저격총이 한 번 더 누르면 나온다고 보인다", () => {
  assert.equal(slotHint("rifle"), "1번 칸: [참매 소총], 수리 저격총, 제비 기관단총 (1 을 한 번 더 누르면 수리)");
  assert.equal(slotHint("sniper"), "1번 칸: 참매 소총, [수리 저격총], 제비 기관단총 (1 을 한 번 더 누르면 제비)");
});

test("한 칸에 하나면 '한 번 더' 가 없고, 수류탄 칸은 G 로 바꾼다고 보인다", () => {
  assert.equal(slotHint("pistol"), "2번 칸: [물총새 권총]");
  assert.match(slotHint("frag"), /^4번 칸: \[천둥 폭발 수류탄\], 번개 섬광탄, 안개 연막탄 \(G 를 누르면 번개\)$/);
});
