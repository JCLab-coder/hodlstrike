// 채팅 낱말 표를 해시 표로 (기획서 5-10, server/src/chatfilter.js). 평문은 저장소 밖에서 읽고, 저장소에는 해시만 쓴다.
//   node tools/chatwords.mjs                       # ~/.hodlstrike/chatwords.txt → server/src/chatwords.json
//   HODL_CHATWORDS_FILE=다른파일 node tools/chatwords.mjs
// 평문 파일: 한 줄에 낱말 하나. '#' 로 시작하면 주석, '!' 로 시작하면 괜찮은 말 (걸리는 낱말을 품은 멀쩡한 낱말, 예: 지명).
// 낱말은 빈칸, 기호, 숫자를 빼고 영문자는 작게 한 꼴로 넣는다 (거르는 셈이 견주는 꼴). 찍는 것은 수뿐이다 (낱말은 찍지 않는다).

import { randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { wordHash } from "../server/src/wordhash.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = process.env.HODL_CHATWORDS_FILE ?? join(homedir(), ".hodlstrike", "chatwords.txt");
const OUT = join(ROOT, "server", "src", "chatwords.json");
if (!existsSync(SRC)) {
  console.error("낱말 표 평문이 없다 (저장소 밖의 파일. 경로는 tools/chatwords.mjs 머리)");
  process.exit(1);
}
const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
// 소금(씨앗)은 처음 한 번 정하고 그대로 둔다 (표를 고쳐도 같은 낱말은 같은 해시)
const seed = old?.seed ?? randomInt(1, 2 ** 31);
const norm = (s) => [...s.normalize("NFC").toLowerCase()].filter((c) => /[\p{Script=Hangul}a-z]/u.test(c));
const words = [];
const allow = [];
for (const line of readFileSync(SRC, "utf8").split("\n")) {
  const s = line.trim();
  if (!s || s.startsWith("#")) continue;
  const ok = s.startsWith("!");
  const chars = norm(ok ? s.slice(1) : s);
  if (!chars.length || chars.length > 8) {
    console.error(`${ok ? "괜찮은 말" : "낱말"} 하나가 1 ~ 8 글자가 아니다 (찍지 않는다)`);
    process.exit(1);
  }
  (ok ? allow : words).push(chars);
}
const hash = (chars) => wordHash(chars.join(""), seed);
const table = {
  note: "채팅 낱말 표의 해시 (기획서 5-10). 평문은 저장소 밖. 만드는 것은 tools/chatwords.mjs",
  seed,
  lens: [...new Set(words.map((c) => c.length))].sort((a, b) => a - b),
  allowLens: [...new Set(allow.map((c) => c.length))].sort((a, b) => a - b),
  words: [...new Set(words.map(hash))].sort(),
  allow: [...new Set(allow.map(hash))].sort(),
};
writeFileSync(OUT, `${JSON.stringify(table, null, 1)}\n`);
console.log(`낱말 ${table.words.length}개, 괜찮은 말 ${table.allow.length}개, 길이 ${table.lens.join(", ")} → server/src/chatwords.json`);
