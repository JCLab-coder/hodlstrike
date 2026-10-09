// Claude Code PostToolUse 훅 (Edit, Write, Bash 뒤): 게임 코드나 평면도가 바뀌었으면 바로 단위 시험(client 의 npm test)을 돌린다.
// 실패하면 종료 코드 2 로 끝내 시험 출력을 Claude 에게 보여 준다. 이미 고친 파일은 되돌리지 않는다.
//
// Edit, Write 는 고친 파일 이름이 오니 그 파일이 지켜보는 파일이면 돌린다.
// Bash 는 무엇을 고쳤는지 모른다 (python, sed, 리다이렉트로도 고칠 수 있다). 그래서 지켜보는 파일 전체의 내용 해시를
// 마지막으로 시험이 통과했을 때의 해시와 대 보고, 다르면 돌린다. 같으면(대부분의 Bash) 시험 없이 바로 끝난다.
// 통과했을 때만 해시를 남긴다. 실패한 채로 두면 다음 Bash 때도 다시 알린다.
// 사람이 편집기로 고친 것은 여기 걸리지 않는다. 그건 커밋 전 git 훅(.githooks/pre-commit)이 잡는다.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
// 마지막으로 시험이 통과한 때의 지켜보는 파일 해시 (.gitignore 에 있다)
const STATE = join(root, ".claude", "unit-tests-state.json");

let payload = {};
try {
  payload = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}

// 단위 시험에 영향을 주는 것: client/ 의 코드와 시험, client/package.json, maps/ 의 평면도
const isWatched = (rel) => /^client\/(src|test)\/.+\.(js|mjs)$/.test(rel) || rel === "client/package.json" || /^maps\/.+\.json$/.test(rel);

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// 지켜보는 파일 전체의 이름과 내용으로 만든 해시. 파일이 늘거나 지워져도 바뀐다.
function fingerprint() {
  const files = [...walk(join(root, "client", "src"), []), ...walk(join(root, "client", "test"), []), ...walk(join(root, "maps"), []), join(root, "client", "package.json")]
    .map((p) => relative(root, p).split(sep).join("/"))
    .filter(isWatched)
    .sort();
  const h = createHash("sha256");
  for (const rel of files) {
    h.update(rel);
    h.update("\0");
    h.update(readFileSync(join(root, rel)));
    h.update("\0");
  }
  return h.digest("hex");
}

function lastPassed() {
  try {
    return JSON.parse(readFileSync(STATE, "utf8")).fingerprint;
  } catch {
    return null;
  }
}

const now = fingerprint();
let reason;
if (payload.tool_name === "Bash") {
  if (now === lastPassed()) process.exit(0);
  reason = "Bash 명령 뒤 지켜보는 파일이 바뀌었다";
} else {
  const file = payload.tool_input?.file_path ?? "";
  const rel = relative(root, file).split(sep).join("/");
  if (!isWatched(rel)) process.exit(0);
  reason = `${rel} 를 고쳤다`;
}

const r = spawnSync("npm", ["test", "--silent"], { cwd: join(root, "client"), encoding: "utf8" });
if (r.status === 0) {
  writeFileSync(STATE, JSON.stringify({ fingerprint: now, passedAt: new Date().toISOString() }) + "\n");
  process.exit(0);
}

const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n");
// 실패한 시험 부분만 추린다
const at = out.findIndex((l) => l.includes("failing tests"));
const tail = (at >= 0 ? out.slice(at) : out.slice(-40)).slice(0, 60).join("\n");
process.stderr.write(`단위 시험 실패 (${reason}. client 에서 npm test):\n${tail}\n`);
process.exit(2);
