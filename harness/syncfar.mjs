// 멈춤 없는 판의 왕복 100ms 맞춤을 다른 기계에서 잰다 (기획서 3-11, docs/하네스.md 49.10).
// 이 맥은 하네스와 다른 일로 멈춰 멈춤 없는 판을 얻지 못했다. 그래서 가짜 플레이어를 서버와 다른 기계(가짜 플레이어 기계)에서 돌린다.
// 그 기계 안의 중계가 지연을 넣는다 (sync.mjs --remote 와 같은 셈: 실제 왕복을 재어 모자란 만큼 더해 왕복 100ms, 흔들림 30ms).
//  1) sync 가 쓰는 것만 묶어 가짜 플레이어 기계에 올리고 harness 의 의존성을 깐다
//  2) 게임 서버 주소 파일을 그 기계의 /tmp/hs-서버주소.txt 로 올린다 (권한 600, 찍지 않는다. 끝나면 지운다)
//  3) 그 기계의 Node 22(~/node22, 전역 WebSocket 이 있는 판. 운영체제의 Node 18 에는 없다)로 sync.mjs --remote 를 돌린다
//  4) 결과를 이 맥의 harness-output/syncfar-<시각>/ 로 가져온다
// 주소는 파일 이름으로만: 게임 서버는 HS_ADDR_FILE (기본 /tmp/hs-서버주소.txt), 가짜 플레이어 기계는 HS_BOT_ADDR_FILE
// (기본 /tmp/hs-옛서버주소.txt). 출력은 remote.mjs 가 가린다 (CLAUDE.md 9번).
//
//   cd harness && npm run syncfar

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { exitWith, makeOutDir, ROOT } from "./lib.mjs";

const GAME_ADDR = process.env.HS_ADDR_FILE ?? "/tmp/hs-서버주소.txt";
// remote.mjs 는 부를 때 HS_ADDR_FILE 을 읽는다: 이 스크립트에서 ssh 가 닿는 곳은 가짜 플레이어 기계
process.env.HS_ADDR_FILE = process.env.HS_BOT_ADDR_FILE ?? "/tmp/hs-옛서버주소.txt";
const bot = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
const out = makeOutDir("syncfar");
const DIR = "hs-bots";
const T0 = performance.now();
const step = (s) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초] ${s}`);
const fail = (why) => {
  console.error(`syncfar 멈춤: ${bot.mask(why)}`);
  exitWith(1);
};

step("1. 묶기: sync 와 가짜 플레이어, 중계, shared, maps, remote.mjs");
const work = mkdtempSync(join(tmpdir(), "hodlstrike-syncfar-"));
const tgz = join(work, "bots.tgz");
const files = ["sync.mjs", "syncbot.mjs", "syncroot.mjs", "relayworker.mjs", "netbad.mjs", "unlisted.mjs", "lib.mjs", "package.json", "package-lock.json"].map((f) => `harness/${f}`);
const t = spawnSync("tar", ["-czf", tgz, "--exclude", ".DS_Store", "-C", ROOT, ...files, "shared", "maps", "server/deploy/remote.mjs"], { env: { ...process.env, COPYFILE_DISABLE: "1" }, encoding: "utf8" });
if (t.status !== 0) fail(`묶기: ${t.stderr}`);
if ((await bot.scp(tgz, "/tmp/hs-bots.tgz", { quiet: true })).code !== 0) fail("올리기");
rmSync(work, { recursive: true, force: true });
const prep = await bot.ssh(`set -e
test -x ~/node22/bin/node || { echo "가짜 플레이어 기계에 ~/node22 가 없다 (docs/배포.md 6)"; exit 1; }
rm -rf ~/${DIR} && mkdir -p ~/${DIR} && tar -xzf /tmp/hs-bots.tgz -C ~/${DIR} 2>/dev/null && rm -f /tmp/hs-bots.tgz
cd ~/${DIR}/harness && PATH=~/node22/bin:$PATH npm ci --no-audit --no-fund --loglevel=error >/dev/null
echo 준비됨`, { quiet: true });
if (prep.code !== 0 || !/준비됨/.test(prep.out)) fail(`준비: ${prep.out}${prep.err}`);

step("2. 게임 서버 주소 파일을 올린다 (찍지 않는다)");
if ((await bot.scp(GAME_ADDR, "/tmp/hs-서버주소.txt", { quiet: true })).code !== 0) fail("주소 파일 올리기");

step("3. 가짜 플레이어 기계에서 sync.mjs --remote");
const run = await bot.ssh(`chmod 600 /tmp/hs-서버주소.txt; cd ~/${DIR}/harness && ~/node22/bin/node sync.mjs --remote; code=$?; rm -f /tmp/hs-서버주소.txt; echo "종료 코드 $code"`);
const code = Number(run.out.match(/종료 코드 (\d+)/)?.[1] ?? 1);

step("4. 기록을 가져온다");
const dir = run.out.match(/harness-output\/(sync-[^/\s]+)/)?.[1];
if (dir) {
  const got = await bot.ssh(`cat ~/${DIR}/harness-output/${dir}/결과.json`, { quiet: true });
  if (got.code === 0) (await import("node:fs")).writeFileSync(join(out, "결과.json"), got.out);
}
console.log(`기록: ${relative(ROOT, out)}/ (가짜 플레이어 기계의 ${dir ?? "기록 없음"})`);
exitWith(code);
