// Claude Code PreToolUse 훅 (Bash 앞): 커밋 전 검사(.githooks/pre-commit)를 건너뛰는 git 명령을 막는다.
// --no-verify, -n 으로 훅을 건너뛰거나, core.hooksPath 를 바꿔 훅을 끄는 것. 실수로 건너뛰는 것을 막는 장치이지 보안 장치는 아니다.

import { readFileSync } from "node:fs";

let cmd = "";
try {
  cmd = JSON.parse(readFileSync(0, "utf8")).tool_input?.command ?? "";
} catch {
  process.exit(0);
}
if (!/\bgit\b/.test(cmd)) process.exit(0);

// 따옴표 안의 글(커밋 메시지 등)은 빼고 본다
const bare = cmd.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '""');
const reasons = [];
if (/\bcommit\b/.test(bare) && /(^|\s)(--no-verify|-n|-[a-zA-Z]*n[a-zA-Z]*)(?=\s|$)/.test(bare.slice(bare.search(/\bcommit\b/)))) {
  reasons.push("git commit 의 --no-verify(-n) 는 커밋 전 검사를 건너뛴다");
}
// 읽기(값 없이 이름만, 또는 --get)는 두고, -c 로 덮어쓰거나 config 로 바꾸고 지우는 것만 막는다
const setsHooksPath =
  /-c\s*core\.hooksPath/i.test(bare) ||
  (/\bconfig\b/.test(bare) && /core\.hooksPath/i.test(bare) && (/--unset|--replace-all|--add|--edit|-e\b/.test(bare) || /core\.hooksPath\s+[^\s&|;]/i.test(bare)));
if (setsHooksPath) reasons.push("core.hooksPath 를 바꾸거나 지우면 커밋 전 검사가 꺼진다");
if (/\b(push|merge|rebase|cherry-pick|am)\b/.test(bare) && /(^|\s)--no-verify(?=\s|$)/.test(bare)) reasons.push("--no-verify 는 git 훅을 건너뛴다");

if (reasons.length) {
  process.stderr.write(`막음: ${reasons.join(", ")}. 검사가 실패하면 고쳐서 통과시킨 뒤 커밋한다. 정말 건너뛰어야 하면 사용자에게 직접 하도록 부탁한다.\n`);
  process.exit(2);
}
process.exit(0);
