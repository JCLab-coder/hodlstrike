// 운영자가 서울 서버의 상태 화면을 연다 (기획서 5-10, docs/배포.md 1.4). 운영자 비밀을 ssh 로 받아 찍지 않고 이 맥의 클립보드에 넣은 뒤
// 상태 화면(https://hodlstrike.com/ops)을 브라우저로 연다. 비밀 칸에 붙여 넣으면 그 창의 sessionStorage 에만 남는다.
// 비밀은 명령 인자로도, 주소로도 넘기지 않는다 (프로세스 목록과 nginx 기록에 남는다). 클립보드는 pbcopy 의 표준 입력으로.
//   node tools/opsopen.mjs

import { spawnSync } from "node:child_process";

import * as remote from "../server/deploy/remote.mjs";
import { opsKey } from "../harness/opskey.mjs";

const key = await opsKey(remote);
if (!key) {
  console.error("서버에 운영자 비밀이 없다 (배포를 한 번 돌리면 만든다)");
  process.exit(1);
}
const c = spawnSync("pbcopy", [], { input: key });
if (c.status !== 0) {
  console.error("클립보드에 넣지 못했다");
  process.exit(1);
}
spawnSync("open", [`${remote.SITE}/ops`]);
console.log("운영자 비밀을 클립보드에 넣었다 (찍지 않는다). 열린 상태 화면의 비밀 칸에 붙여 넣는다.");
