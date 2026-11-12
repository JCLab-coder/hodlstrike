// 화면 글자의 원작 요소 점검이 빠짐없는가 (기획서 2.4, 3-13, docs/원작점검.md, docs/하네스.md 49.15).
// 원작 게임의 이름은 규칙 1 때문에 어디에도 적을 수 없어 '금지 낱말 목록' 으로는 잴 수 없다. 그래서 사람이 글자마다 판정한 표
// (docs/원작점검.md) 가 화면에 나오는 글자를 모두 덮는지를 잰다.
//  - 화면 글자: client/index.html 의 글자와 placeholder, title, aria-label, 그리고 client/src 의 문자열 가운데 한글이 든 것
//    (주석은 뺀다. 하네스 통로 client/src/harness.js 는 배포 빌드에 없으므로 뺀다). 템플릿의 ${...} 는 … 로 둔다.
//    그리고 봇 이름 shared/bot/names.js 의 문자열 (서버가 지어 명단으로 보내 화면의 점수판, 킬 알림, 구경에 나온다. 5-4 에서 더함)
//  - 새 글자: 2단계 끝(태그 ep3)에는 없던 것 (3단계에서 생긴 로비, 방, 채팅 문구)
//  - 금: 새 글자마다 docs/원작점검.md 의 '4-2. 3단계 화면 글자' 표에 그대로 있다 (빠진 것 0). 그 표에 × 판정 0.
//
//   cd harness && npm run screentext

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";

const BASE = "ep3";
const HANGUL = /[가-힣]/;
const out = makeOutDir("screentext");

// 한 판(커밋이나 작업 폴더)의 화면 글자
function texts(read, list) {
  const set = new Set();
  const add = (t) => {
    const s = t.replace(/\s+/g, " ").trim();
    if (s && HANGUL.test(s)) set.add(s);
  };
  const html = read("client/index.html");
  if (html) {
    const body = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)[\s\S]*?<\/\1>/g, "");
    for (const m of body.matchAll(/>([^<]+)</g)) add(m[1]);
    for (const m of body.matchAll(/\b(?:placeholder|title|aria-label|alt)="([^"]*)"/g)) add(m[1]);
  }
  for (const f of list().filter((p) => (/^client\/src\/.*\.js$/.test(p) && !p.endsWith("/harness.js")) || p === "shared/bot/names.js")) {
    const src = read(f);
    if (!src) continue;
    // 주석을 지운다 (문자열 안의 // 는 지우지 않게, 문자열과 주석을 함께 훑는다)
    const re = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|\$\{[^}]*\}|[^`\\])*`/g;
    for (const m of src.matchAll(re)) {
      const t = m[0];
      if (t.startsWith("/")) continue;
      add(t.slice(1, -1).replace(/\$\{[^}]*\}/g, "…").replace(/\\n/g, " "));
    }
  }
  return set;
}
const git = (args) => execFileSync("git", args, { cwd: ROOT, maxBuffer: 1 << 26 }).toString();
const now = texts(
  (p) => {
    try {
      return readFileSync(join(ROOT, p), "utf8");
    } catch {
      return null;
    }
  },
  () => git(["ls-files", "client", "shared/bot"]).trim().split("\n").concat("shared/bot/names.js"),
);
const before = texts(
  (p) => {
    try {
      return git(["show", `${BASE}:${p}`]);
    } catch {
      return null;
    }
  },
  () => git(["ls-tree", "-r", "--name-only", BASE, "client"]).trim().split("\n"),
);
const fresh = [...now].filter((t) => !before.has(t)).sort();

const doc = readFileSync(join(ROOT, "docs", "원작점검.md"), "utf8");
const sec = doc.match(/## 4-2\. 3단계 화면 글자[\s\S]*?(?=\n## )/)?.[0] ?? "";
const listed = new Set();
const verdicts = { "○": 0, "△": 0, "×": 0 };
for (const line of sec.split("\n").filter((l) => /^\| /.test(l) && !/^\| (어디|---)/.test(l))) {
  const cells = line.split("|").map((c) => c.trim());
  for (const m of (cells[2] ?? "").matchAll(/`([^`]+)`/g)) listed.add(m[1]);
  const v = (cells[3] ?? "").trim()[0];
  if (v in verdicts) verdicts[v] += 1;
}
const missing = fresh.filter((t) => !listed.has(t));
const rows = [
  ["화면 글자 (지금 판)", `${now.size}개 (2단계 끝 ${BASE} 에 ${before.size}개)`, "참고", true],
  ["3단계에서 새로 생긴 화면 글자", `${fresh.length}개`, "참고", true],
  ["새 글자 가운데 docs/원작점검.md 4-2 표에 없는 것", sec ? `${missing.length}개` : "못 잼 (4-2 표가 없다)", "0개", !!sec && missing.length === 0],
  ["4-2 표의 판정", sec ? `○ ${verdicts["○"]}, △ ${verdicts["△"]}, × ${verdicts["×"]}` : "없음", "× 0", !!sec && verdicts["×"] === 0 && verdicts["○"] + verdicts["△"] > 0],
];
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r[0], r[1], r[2], r[3] ? "○" : "×"])));
if (missing.length) console.log(`표에 없는 새 글자 (처음 ${Math.min(missing.length, 80)}개):\n${missing.slice(0, 80).map((t) => `  ${t}`).join("\n")}`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ base: BASE, now: [...now].sort(), fresh, missing, verdicts }, null, 1));
console.log(`기록: ${relative(ROOT, out)}/`);
exitWith(rows.every((r) => r[3]) ? 0 : 1);
