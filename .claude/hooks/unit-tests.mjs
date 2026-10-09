// Claude Code PostToolUse 훅 (Edit, Write 뒤): 게임 코드나 평면도를 고치면 바로 단위 시험(client 의 npm test)을 돌린다.
// 실패하면 종료 코드 2 로 끝내 시험 출력을 Claude 에게 보여 준다. 이미 고친 파일은 되돌리지 않는다.
// 사람이 편집기로 고친 것은 여기 걸리지 않는다. 그건 커밋 전 git 훅(.githooks/pre-commit)이 잡는다.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
let file = "";
try {
  file = JSON.parse(readFileSync(0, "utf8")).tool_input?.file_path ?? "";
} catch {
  process.exit(0);
}

// 단위 시험에 영향을 주는 것만: client/ 의 코드와 시험, maps/ 의 평면도
const rel = relative(root, file).split(sep).join("/");
const watched = /^client\/(src|test)\/.+\.(js|mjs)$/.test(rel) || /^client\/package\.json$/.test(rel) || /^maps\/.+\.json$/.test(rel);
if (!watched) process.exit(0);

const r = spawnSync("npm", ["test", "--silent"], { cwd: join(root, "client"), encoding: "utf8" });
if (r.status === 0) process.exit(0);

const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n");
// 실패한 시험 부분만 추린다
const at = out.findIndex((l) => l.includes("failing tests"));
const tail = (at >= 0 ? out.slice(at) : out.slice(-40)).slice(0, 60).join("\n");
process.stderr.write(`단위 시험 실패 (${rel} 를 고친 뒤 client 에서 npm test):\n${tail}\n`);
process.exit(2);
