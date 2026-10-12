// 편 마무리 두 판 견주기 (docs/하네스.md 17장 '나눠 돌리기'). 나눠 돌린 판과 차례로 돌린 판의 결과가 같은지 본다.
// 검사마다 기록(NN-이름.log)의 표에서 확인 줄(결과 칸이 ○, ×, 통과, 실패)을 모아, 확인 수와 통과 수, 결과가 다른 줄,
// 그리고 같은 확인의 값 칸에서 첫 숫자를 나란히 놓는다 (숫자는 기준 안에서 판마다 조금씩 다를 수 있다).
//   cd harness && node finishcompare.mjs <차례로 돌린 판 폴더> <나눠 돌린 판 폴더>

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, table } from "./lib.mjs";

const [A, B] = process.argv.slice(2);
if (!A || !B) throw new Error("두 폴더를 준다: 차례로 돌린 판, 나눠 돌린 판");

function checks(dir) {
  const out = {};
  const seenBy = {};
  for (const f of readdirSync(dir).filter((x) => /^\d+-.*\.log$/.test(x))) {
    // 나눠 돌린 판의 verify-<묶음> 기록은 차례로 돌린 판의 verify 하나와 견준다
    const key = f.replace(/^\d+-/, "").replace(/\.log$/, "").replace(/^verify-.*/, "verify");
    const rows = out[key] ?? {};
    const seen = (seenBy[key] ??= {});
    for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
      if (!line.startsWith("|")) continue;
      const cells = line.split("|").slice(1, -1).map((c) => c.trim());
      const at = cells.findIndex((c) => ["○", "×", "통과", "실패"].includes(c));
      if (at < 1) continue;
      // 이름 칸은 앞의 둘까지, 숫자는 지운다 (livefire 처럼 이름 칸에 그린 장 수가 들어 판마다 달라진다)
      let label = cells.slice(0, Math.min(at, 2)).join(" / ").replace(/-?\d+(?:\.\d+)?/g, "#");
      seen[label] = (seen[label] ?? 0) + 1;
      if (seen[label] > 1) label += ` #${seen[label]}`;
      const value = cells.slice(at + 1).join(" ");
      rows[label] = { ok: cells[at] === "○" || cells[at] === "통과", value, num: /-?\d+(?:\.\d+)?/.exec(value)?.[0] ?? null };
    }
    out[key] = rows;
  }
  return out;
}

const a = checks(A);
const b = checks(B);
const ra = JSON.parse(readFileSync(join(A, "결과.json"), "utf8"));
const rb = JSON.parse(readFileSync(join(B, "결과.json"), "utf8"));
const summary = [];
const differ = [];
const nums = [];
for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
  const x = a[key] ?? {};
  const y = b[key] ?? {};
  const labels = [...new Set([...Object.keys(x), ...Object.keys(y)])];
  const passA = labels.filter((l) => x[l]?.ok).length;
  const passB = labels.filter((l) => y[l]?.ok).length;
  summary.push([key, `${Object.keys(x).length} / ${passA}`, `${Object.keys(y).length} / ${passB}`, Object.keys(x).length === Object.keys(y).length && passA === passB ? "같음" : "다름"]);
  for (const l of labels) {
    if (!x[l] || !y[l] || x[l].ok !== y[l].ok) differ.push([key, l.slice(0, 70), x[l] ? (x[l].ok ? "○" : "×") : "없음", y[l] ? (y[l].ok ? "○" : "×") : "없음"]);
    else if (x[l].num !== null && y[l].num !== null && x[l].num !== y[l].num) nums.push([key, l.slice(0, 60), x[l].num, y[l].num]);
  }
}
const timeA = ra.totalSeconds ?? null;
const timeB = rb.totalSeconds ?? null;
console.log(`차례로: ${A} (${timeA ?? "?"}초)\n나눠서: ${B} (${timeB ?? "?"}초)`);
console.log(table(["검사 기록", "차례로 (확인 / 통과)", "나눠서 (확인 / 통과)", "같은가"], summary));
console.log(differ.length ? table(["검사 기록", "확인", "차례로", "나눠서"], differ) : "결과(○, ×)가 다른 확인: 없음");
console.log(`값이 다른 확인 ${nums.length}개 (둘 다 같은 결과, 첫 숫자만 다름). 처음 40개:`);
console.log(table(["검사 기록", "확인", "차례로", "나눠서"], nums.slice(0, 40)));
writeFileSync(join(B, "견주기.json"), JSON.stringify({ serial: A, split: B, timeA, timeB, summary, differ, nums }, null, 1));
exitWith(differ.length ? 1 : 0, "두 판의 결과(○, ×)가 다른 확인이 있다");
