// 서울 게임 서버에 배포한다 (기획서 3-11). 순서와 까닭은 docs/배포.md. 스크립트 하나로: 빌드, 올리기, 다시 켜기, 확인.
// 같은 순서로 다시 하면 똑같이 올라간다 (판마다 새 폴더에 풀고 current 를 돌린다. 옛 판 둘을 남겨 되돌릴 수 있다).
// 주소와 키는 remote.mjs 가 저장소 밖에서 읽는다. 화면에 찍히는 것은 가린다 (CLAUDE.md 9번).
//
//   node server/deploy/deploy.mjs              # 이 작업 폴더를 올린다
//   node server/deploy/deploy.mjs --rollback   # 바로 전 판으로 되돌린다

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PROTOCOL } from "../../shared/net/protocol.js";
import { gameUrl, mask, pageUrl, scp, ssh } from "./remote.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = "/opt/hodlstrike";
const KEEP = 3; // 남겨 둘 판 수
const T0 = performance.now();
const step = (name) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초] ${name}`);
const fail = (why) => {
  console.error(`배포 실패: ${mask(why)}`);
  process.exit(1);
};

// 서버에 붙어 welcome 을 받아 본다 (하네스 없이 이 스크립트만으로)
function welcome(ms = 8000) {
  return new Promise((res) => {
    const ws = new WebSocket(gameUrl());
    const t = setTimeout(() => (ws.close(), res(null)), ms);
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: "배포확인", create: true }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "welcome") clearTimeout(t), ws.close(), res(m);
    };
    ws.onerror = () => {};
  });
}

if (process.argv.includes("--rollback")) {
  step("바로 전 판으로 되돌리기");
  const r = await ssh(`set -e
cd ${APP}/releases
prev=$(ls -1t | sed -n 2p)
[ -n "$prev" ] || { echo "되돌릴 판이 없다"; exit 1; }
ln -sfn ${APP}/releases/$prev ${APP}/current
sudo systemctl restart hodlstrike
echo "되돌림: $prev"`);
  if (r.code !== 0) fail("되돌리지 못했다");
  const w = await welcome();
  if (!w) fail("되돌린 뒤 welcome 을 받지 못했다");
  step("되돌린 서버에서 welcome 을 받았다");
  process.exit(0);
}

// ---------------------------------------------------- 1. 빌드 (이 맥)
step("1. 배포 빌드 (vite build)");
const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT }).toString().trim() ? "-고치는중" : "";
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const rel = `${stamp}-${sha}${dirty}`;
const work = mkdtempSync(join(tmpdir(), "hodlstrike-deploy-"));
const dist = join(work, "dist");
const vite = join(ROOT, "client", "node_modules", "vite", "bin", "vite.js");
if (!existsSync(vite)) fail("client/node_modules 가 없다 (cd client && npm ci)");
const b = spawnSync(process.execPath, [vite, "build", "--outDir", dist, "--emptyOutDir", "--logLevel", "error"], { cwd: join(ROOT, "client"), encoding: "utf8" });
if (b.status !== 0) fail(`빌드: ${b.stderr || b.stdout}`);

// ---------------------------------------------------- 2. 묶기 (서버가 쓰는 것만)
step("2. 묶기: server/src, server/package*.json, server/echo.*, server/deploy, shared, maps, dist");
const tgz = join(work, "hodlstrike.tgz");
const t = spawnSync(
  "tar",
  ["-czf", tgz, "--exclude", "node_modules", "--exclude", ".DS_Store", "-C", ROOT, "server/src", "server/package.json", "server/package-lock.json", "server/echo.js", "server/echo.html", "server/deploy", "shared", "maps", "-C", work, "dist"],
  { env: { ...process.env, COPYFILE_DISABLE: "1" }, encoding: "utf8" },
);
if (t.status !== 0) fail(`묶기: ${t.stderr}`);

// ---------------------------------------------------- 3. 올리기
step("3. 올리기");
const up = await scp(tgz, `/tmp/hodlstrike-${rel}.tgz`, { quiet: true });
if (up.code !== 0) fail(`올리기: ${up.err}`);
rmSync(work, { recursive: true, force: true });

// ---------------------------------------------------- 4. 풀기, 의존성, 서비스, 다시 켜기 (서버)
step("4. 서버에서 풀고 의존성을 깔고 서비스를 다시 켠다");
const r = await ssh(`set -e
sudo mkdir -p ${APP}/releases
sudo chown ubuntu:ubuntu ${APP} ${APP}/releases
mkdir -p ${APP}/releases/${rel}
tar -xzf /tmp/hodlstrike-${rel}.tgz -C ${APP}/releases/${rel}
rm -f /tmp/hodlstrike-${rel}.tgz
cd ${APP}/releases/${rel}/server
npm ci --omit=dev --no-audit --no-fund --loglevel=error
sudo install -m 644 ${APP}/releases/${rel}/server/deploy/hodlstrike.service /etc/systemd/system/hodlstrike.service
# 옛 정적 파일 서비스(8080)는 끈다 (처음 한 번)
if systemctl is-enabled --quiet hs-test.service 2>/dev/null || systemctl is-active --quiet hs-test.service 2>/dev/null; then
  sudo systemctl disable --now hs-test.service
  echo "옛 정적 파일 서비스(hs-test)를 껐다"
fi
ln -sfn ${APP}/releases/${rel} ${APP}/current
sudo systemctl daemon-reload
sudo systemctl enable --quiet hodlstrike
sudo systemctl restart hodlstrike
for i in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/ || true)
  [ "$code" = "200" ] && break
  sleep 0.5
done
[ "$code" = "200" ] || { echo "서버가 20초 안에 8080 에서 답하지 않았다"; sudo journalctl -u hodlstrike -n 20 --no-pager; exit 1; }
# 지연 시험 echo (8090, 기획서 3-2): 판과 따로 ${APP}/echo 에 둔다 (게임 판을 되돌려도 echo 는 그대로).
# 손으로 띄운 옛 echo(hs-echo) 가 돌면 건드리지 않는다. 바뀐 것이 없고 돌고 있으면 다시 켜지 않는다 (누가 재는 중일 수 있다)
if systemctl is-active --quiet hs-echo.service 2>/dev/null; then
  echo "손으로 띄운 echo(hs-echo)가 돈다: 건드리지 않는다"
else
  new=${APP}/releases/${rel}/server
  mkdir -p ${APP}/echo
  changed=0
  for f in echo.js echo.html package.json package-lock.json; do cmp -s $new/$f ${APP}/echo/$f || changed=1; done
  cmp -s $new/deploy/hodlstrike-echo.service /etc/systemd/system/hodlstrike-echo.service || changed=1
  if [ $changed = 1 ]; then
    cp $new/echo.js $new/echo.html $new/package.json $new/package-lock.json ${APP}/echo/
    rm -rf ${APP}/echo/node_modules && cp -r $new/node_modules ${APP}/echo/
    sudo install -m 644 $new/deploy/hodlstrike-echo.service /etc/systemd/system/hodlstrike-echo.service
    sudo systemctl daemon-reload
    sudo systemctl enable --quiet hodlstrike-echo
    sudo systemctl restart hodlstrike-echo
    echo "echo 를 새로 깔고 켰다"
  elif ! systemctl is-active --quiet hodlstrike-echo; then
    sudo systemctl start hodlstrike-echo
    echo "echo 를 켰다"
  fi
  for i in $(seq 1 20); do
    code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8090/ || true)
    [ "$code" = "200" ] && break
    sleep 0.5
  done
  [ "$code" = "200" ] || { echo "echo 가 10초 안에 8090 에서 답하지 않았다"; sudo journalctl -u hodlstrike-echo -n 20 --no-pager; exit 1; }
fi
# 옛 판은 ${KEEP} 개만 남긴다
cd ${APP}/releases && ls -1t | tail -n +$((${KEEP} + 1)) | xargs -r rm -rf
echo "판 ${rel} 이 돈다"`);
if (r.code !== 0) fail("서버에서 풀기와 다시 켜기");

// ---------------------------------------------------- 5. 확인 (이 맥에서 바깥 주소로)
step("5. 확인: 페이지와 welcome");
const page = await fetch(pageUrl()).then((x) => x.status).catch(() => 0);
if (page !== 200) fail(`페이지가 200 이 아니다 (${page})`);
const w = await welcome();
if (!w) fail("welcome 을 받지 못했다");
const echoPage = await fetch(pageUrl(8090)).then((x) => x.status).catch(() => 0);
if (echoPage !== 200) fail(`지연 시험 echo 페이지(8090)가 200 이 아니다 (${echoPage})`);
step(`끝: 페이지 200, welcome 받음, echo 페이지 200 (규약 ${w.protocol}, 방 ${w.room}). 판 ${rel}`);
