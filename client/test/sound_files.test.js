// 총과 손의 소리 파일(assets/sounds, tools/sounds.py)이 게임이 찾는 이름으로 다 있는지. 실행: npm test
// audio.js 는 shot_<무기>_<변주>, draw_<무기>, dry_<무기>, 손 동작 소리 신호(magOut 같은 이름, 손 파일의 anim_sounds)를 낮춘
// <신호>_<무기> 로 찾고, 없으면 그 자리에서 만든 옛 소리를 낸다. 빠지면 소리 검사(harness/soundtap.mjs)는 다르다고 잴 수 없다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";

import { WEAPONS } from "../src/weapons.js";
import { SOUND_ALIAS, resolveSound } from "../src/soundalias.js";

const dir = new URL("../../assets/sounds/", import.meta.url);
const files = new Set(readdirSync(dir).filter((f) => f.endsWith(".m4a")).map((f) => f.replace(/\.m4a$/, "")));
// 별칭(soundalias.js)이 있는 무기는 그 녹음 이름으로 찾는다 (기획서 4-6)
const has = (raw) => {
  const name = resolveSound(raw).name;
  return files.has(name) || [...files].some((f) => f.startsWith(`${name}_`) && /_\d+$/.test(f));
};

test("총마다 한 발 변주가 둘 이상, 꺼내기와 빈 방아쇠가 있다", () => {
  for (const [id, def] of Object.entries(WEAPONS)) {
    if (def.kind !== "gun") continue;
    const shots = [...files].filter((f) => f.startsWith(`shot_${SOUND_ALIAS[id]?.as ?? id}_`));
    assert.ok(shots.length >= 2, `${id} 한 발 변주 ${shots.length}`);
    assert.ok(has(`draw_${id}`), `draw_${id}`);
    assert.ok(has(`dry_${id}`), `dry_${id}`);
  }
  for (const n of ["draw_knife", "swing_knife", "stab_knife"]) assert.ok(has(n), n);
});

test("손 동작 소리 신호마다 총의 소리 파일이 있다 (안전핀은 수류탄, 2-17)", () => {
  const glb = readFileSync(new URL("../../assets/arms_v1.glb", import.meta.url));
  const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
  const cues = json.nodes.find((n) => n.extras?.hodl_kind === "arms").extras.anim_sounds;
  let n = 0;
  for (const [clip, set] of Object.entries(cues)) {
    const weapon = clip.split("_").at(-1);
    if (WEAPONS[weapon]?.kind !== "gun") continue;
    for (const cue of Object.keys(set)) {
      assert.ok(has(`${cue.toLowerCase()}_${weapon}`), `${clip}: ${cue.toLowerCase()}_${weapon}`);
      n++;
    }
  }
  assert.ok(n >= 10, `신호 ${n}`);
});

test("소리 파일 전체가 예산 안이다 (docs/소리.md 3.4 의 '소리 파일 전체')", () => {
  const md = readFileSync(new URL("../../docs/소리.md", import.meta.url), "utf8");
  const row = md.slice(md.indexOf("### 3.4 소리 파일 예산")).split("\n").find((l) => l.startsWith("| 소리 파일 전체"));
  const budget = Number(/(\d+)KB/.exec(row.split("|")[2])[1]);
  const total = [...readdirSync(dir)].filter((f) => f.endsWith(".m4a")).reduce((s, f) => s + statSync(new URL(f, dir)).size, 0);
  assert.ok(total <= budget * 1024, `${(total / 1024).toFixed(1)}KB / ${budget}KB`);
});
