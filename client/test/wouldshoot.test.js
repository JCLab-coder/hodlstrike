// 누른 순간 먼저 내는 첫 발 소리(main.js)가 sim 의 판정과 어긋나지 않는지: 여러 무기로 아무렇게나 누르고, 바꾸고, 장전하며
// 틱마다 '지금 새로 당기면 나가나' (wouldShootNow) 와 실제로 그 틱에 새로 당겼을 때 나갔는지를 견준다. 실행: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createGame, stepGame, wouldShootNow } from "../../shared/sim/game.js";

const plan = JSON.parse(readFileSync(new URL("../../maps/map_block.json", import.meta.url), "utf8"));

test("wouldShootNow 가 참이면 그 틱에 새로 당긴 방아쇠로 총알이 나가고, 거짓이면(무기를 바꾸는 입력이 없을 때) 나가지 않는다", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const g = createGame(plan, 3);
  let held = false;
  let checked = 0;
  let yes = 0;
  for (let i = 0; i < 12000; i++) {
    const input = { yaw: g.player.yaw, pitch: g.player.pitch };
    const r = rand();
    if (r < 0.01) input.slotQueued = 1 + Math.floor(rand() * 3);
    if (r > 0.99) input.reload = true;
    const press = !held && rand() < 0.3; // 새로 당긴다
    held = press ? true : held && rand() < 0.7;
    input.fire = held;
    const want = press ? wouldShootNow(g, input) : null;
    const shot = stepGame(g, input).some((e) => e.type === "shot");
    if (press) {
      checked++;
      if (want) yes++;
      // 무기를 바꾸는 입력이 같은 틱에 있으면 '안 나간다' 고 본다 (그때는 틱에 나간 발의 소리를 낸다, 소리가 빠지지 않는다)
      if (!want && (input.slotQueued != null || input.wheelQueued)) continue;
      assert.equal(shot, want, `틱 ${g.tick - 1} ${g.weapon.id} 탄 ${g.weapon.ammo}: 예상 ${want}, 실제 ${shot}, 입력 ${JSON.stringify(input)}`);
    }
  }
  assert.ok(checked > 1000 && yes > 300, `새로 당김 ${checked}, 나간다고 본 것 ${yes}`);
});
