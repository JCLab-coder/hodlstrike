// 일부러 틀린 볕골 (기획서 2-2-7). 옮긴 검사가 **정말 볕골을 보는지** 보이려고, 평면도를 일부러 틀리게 고친 판에서
// 검사를 돌려 떨어지는 것을 본다. 고치는 것 셋 (모두 2-2-7 이 옮긴 검사가 보는 것):
//   1) 우물터(동쪽 지점)로 드는 길 셋을 담으로 막는다 -> 평면도 검사의 '닿는 시간', 달린 시간 검사가 떨어진다
//   2) 우물터 남문 앞 철판 바닥을 없앤다 -> 검증의 '검증 자리' (floorMetal) 와 맞은 자리 재질이 떨어진다
//   3) 과녁 하나를 가게 덩어리 안으로 되돌린다 -> 평면도 검사의 '과녁이 보인다' 가 떨어진다
//
//   cd harness && node wrongmap.mjs            # 평면도 검사와 달린 시간 (빠르다, 1분쯤)
//   cd harness && node wrongmap.mjs --verify   # 실사용 검증까지 (5분쯤)
//
// 틀린 평면도는 maps/byeotgol.json 에 잠깐 덮어썼다가 끝나면 되돌린다 (게임과 하네스가 같은 파일 하나를 읽는다).
// 되돌린 것은 끝에 파일을 견줘 확인한다.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const WITH_VERIFY = process.argv.includes("--verify");
const PLAN = join(ROOT, "maps", "byeotgol.json");
const out = makeOutDir("wrongmap");
const backup = join(out, "byeotgol_원래.json");
const wrongFile = join(out, "byeotgol_틀린판.json");
copyFileSync(PLAN, backup);
const original = readFileSync(PLAN, "utf8");

// 틀린 판 만들기
const plan = JSON.parse(original);
// 1) 우물터로 드는 길 셋을 담으로 막는다 (병목 자리에 담을 한 줄 세운다)
const walls = plan.chokepoints.filter((c) => c.site === "well").map((c) => ({ from: c.from, to: c.to }));
plan.walls = [...plan.walls, ...walls];
// 2) 우물터 남문 앞 철판 바닥을 없앤다
plan.floors = plan.floors.filter((f) => f.material !== "metal");
// 3) 과녁 하나를 가게 덩어리 안으로 (2026-11-01 에 고친 자리로 되돌린다)
plan.targets = plan.targets.map((t) => (t.id === "target_02" ? { ...t, at: [10, 56] } : t));
const wrong = JSON.stringify(plan, null, 1);
writeFileSync(wrongFile, wrong);

const rows = [];
const run = (name, cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: import.meta.dirname, encoding: "utf8", env: { ...process.env, VERIFY_PORT: "5331" } });
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  writeFileSync(join(out, `${name}.log`), text);
  const bad = text.split("\n").filter((l) => /\|\s*(넘음|×)\s*\|/.test(l)).map((l) => l.split("|")[1].trim());
  rows.push([name, r.status === 0 ? "통과 (떨어져야 하는데!)" : "떨어짐", String(bad.length), bad.slice(0, 6).join(" / ")]);
  return r.status !== 0;
};

let allFell = true;
try {
  writeFileSync(PLAN, wrong);
  allFell = run("평면도 검사", process.execPath, ["mapplan.mjs", "--no-png"]) && allFell;
  allFell = run("달린 시간", process.execPath, ["maprun.mjs", "--no-live"]) && allFell;
  if (WITH_VERIFY) allFell = run("실사용 검증 (main)", process.execPath, ["verify.mjs", "--part", "main"]) && allFell;
} finally {
  writeFileSync(PLAN, original);
}
const back = readFileSync(PLAN, "utf8") === original;

console.log("\n일부러 틀린 볕골 (우물터 길 셋을 막고, 철판 바닥을 없애고, 과녁 하나를 가게 안으로)");
console.log(table(["검사", "결과", "떨어진 줄", "떨어진 줄 (앞 여섯)"], rows));
console.log(`\n틀린 평면도: ${wrongFile}\n되돌림: ${back ? "원래 파일과 같다" : "다르다!"}`);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "결과.json"), JSON.stringify({ rows, back }, null, 2));
exitWith(allFell && back ? 0 : 1, allFell ? "평면도를 되돌리지 못했다" : "틀린 판에서도 떨어지지 않은 검사가 있다");
