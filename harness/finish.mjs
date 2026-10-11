// 편 마무리 검사: 편을 마무리할 때 돈다 (커밋 전 검사는 이것의 빠른 일부만 돈다, docs/하네스.md 17).
// 차례로 돌리고 걸린 시간과 결과를 표로 낸다. 하나라도 실패하면 종료 코드 1. 모두 40분쯤 걸린다. perf, livefire, playlive 는
// 이 맥의 실제 크롬을 화면 없이 그래픽 카드로 띄운다 (화면 있는 창은 각 스크립트에 --headed 를 주고 따로 돌린다).
//   cd harness && npm run finish
//   cd harness && npm run finish -- --skip perf,live   # 그래픽 카드를 쓸 수 없을 때 (그 칸은 '건너뜀' 으로 적는다)
//   cd harness && npm run finish -- --only perf        # 그 열쇠의 항목만 (나머지는 '건너뜀')

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { makeOutDir, table } from "./lib.mjs";

const JOBS = [
  ["단위 시험", "npm", ["test", "--silent"], "../client"],
  ["화풍 검사", "node", ["art.mjs"]],
  ["실사용 검증 (전부)", "node", ["verify.mjs"]],
  ["손 자리 사진", "node", ["viewmodels.mjs"]],
  ["손 동작", "node", ["actions.mjs"]],
  ["흔들림 크기", "node", ["sway.mjs"]],
  ["쏠 때 튐", "node", ["kick.mjs"]],
  ["쏘는 순간 꾸밈 사진", "node", ["shotfx.mjs"]],
  ["맞은 자리 사진", "node", ["impacts.mjs"]],
  ["구멍 크기", "node", ["holes.mjs"]],
  ["두 팀 군인 사진", "node", ["soldiers.mjs"]],
  ["군인 동작과 피", "node", ["soldiermotion.mjs"]],
  ["탄착군", "node", ["spray.mjs"]],
  ["한 판 플레이", "node", ["playthrough.mjs"]],
  ["실제 크롬 프레임과 첫 로딩", "node", ["perf.mjs"], ".", "perf"],
  // 화면 없는 실제 크롬(그래픽 카드)과 실제 시계로 (docs/하네스.md 19, 20장). 화면 있는 창으로 보려면 따로 --headed 를 주고 돌린다
  ["실제 시계로 그린 화면의 손과 총", "node", ["livefire.mjs"], ".", "live"],
  ["배포 빌드를 사람처럼 (영상)", "node", ["playlive.mjs", "--modes", "display,60,jitter"], ".", "live"],
  ["조준선 틈 (배포 빌드와 개발 빌드)", "node", ["crosshair.mjs"], ".", "live"],
  ["반동 (배포 빌드와 개발 빌드)", "node", ["recoil.mjs"], ".", "live"],
  ["처음 꺼내고 쓸 때 멈추지 않음", "node", ["firstuse.mjs"], ".", "live"],
  ["저격총 확대 (실제 오른쪽 클릭)", "node", ["scope.mjs"], ".", "live"],
  ["무기 무게 (실제 키로 달리기)", "node", ["speed.mjs"], ".", "live"],
  ["총과 손의 소리 (배포 빌드 녹음)", "node", ["soundtap.mjs"], ".", "live"],
  ["폭발과 공간의 소리 (두 귀 녹음)", "node", ["soundworld.mjs"], ".", "live"],
];

const skip = new Set(process.argv.flatMap((a, i) => (a === "--skip" ? process.argv[i + 1].split(",") : [])));
const only = process.argv.includes("--only") ? new Set(process.argv[process.argv.indexOf("--only") + 1].split(",")) : null;
const out = makeOutDir("finish");
const rows = [];
let failed = 0;
for (const [name, cmd, args, cwd = ".", key] of JOBS) {
  if ((key && skip.has(key)) || (only && !only.has(key))) {
    rows.push([name, "건너뜀", "-", only ? "--only" : "--skip"]);
    continue;
  }
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: join(import.meta.dirname, cwd), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const sec = Math.round((Date.now() - t0) / 1000);
  const log = (r.stdout ?? "") + (r.stderr ?? "");
  const file = `${String(rows.length + 1).padStart(2, "0")}-${args[0].replace(/\.mjs$/, "")}.log`;
  writeFileSync(join(out, file), log);
  const ok = r.status === 0;
  if (!ok) failed++;
  rows.push([name, ok ? "통과" : "실패", `${sec}초`, file]);
  console.log(`${ok ? "통과" : "실패"} ${name} (${sec}초)`);
}
console.log("\n" + table(["검사", "결과", "걸린 시간", "출력"], rows));
console.log(`출력: ${out}`);
writeFileSync(join(out, "결과.json"), JSON.stringify(rows, null, 2));
process.exit(failed ? 1 : 0);
