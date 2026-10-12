// 뒷정리 지킴이 (docs/하네스.md 30장). 하네스 프로세스마다 lib.mjs 가 하나 띄운다. 주인 프로세스가 SIGKILL 처럼 뒷정리를 못 하고
// 죽으면, 그 프로세스의 임시 폴더를 프로필로 쓰던 크롬을 끄고 임시 폴더를 지우고, 돌던 출력 폴더의 결과.json 에 까닭을 적는다.
// 주인이 스스로 뒷정리를 마쳐 임시 폴더가 없어지면 그냥 끝난다.
//   node cleanwatch.mjs <주인 pid> <임시 폴더> <harness-output>
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [pid, tmp, outRoot] = [Number(process.argv[2]), process.argv[3], process.argv[4]];
const alive = () => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const timer = setInterval(() => {
  if (!existsSync(tmp)) return clearInterval(timer); // 주인이 뒷정리를 마쳤다
  if (alive()) return;
  clearInterval(timer);
  spawnSync("pkill", ["-KILL", "-f", `user-data-dir=${tmp}/`]);
  rmSync(tmp, { recursive: true, force: true });
  for (const d of existsSync(outRoot) ? readdirSync(outRoot) : []) {
    const mark = join(outRoot, d, ".돌고있음");
    try {
      if (Number(readFileSync(mark, "utf8")) !== pid) continue;
    } catch {
      continue;
    }
    const file = join(outRoot, d, "결과.json");
    let json = {};
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch {}
    json.run = { ...json.run, exitCode: null, reason: "주인 프로세스가 뒷정리를 못 하고 끊겼다 (SIGKILL 등). 지킴이가 브라우저와 임시 폴더를 치웠다" };
    writeFileSync(file, JSON.stringify(json, null, 2));
    rmSync(mark, { force: true });
  }
}, 500);
