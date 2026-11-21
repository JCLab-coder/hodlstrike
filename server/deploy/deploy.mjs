// 서울 게임 서버에 배포한다 (기획서 3-11). 순서와 까닭은 docs/배포.md. 스크립트 하나로: 빌드, 올리기, 다시 켜기, 확인.
// 같은 순서로 다시 하면 똑같이 올라간다 (판마다 새 폴더에 풀고 current 를 돌린다. 옛 판 둘을 남겨 되돌릴 수 있다).
// 주소와 키는 remote.mjs 가 저장소 밖에서 읽는다. 화면에 찍히는 것은 가린다 (CLAUDE.md 9번).
//
//   node server/deploy/deploy.mjs              # 이 작업 폴더를 올린다
//   node server/deploy/deploy.mjs --rollback   # 바로 전 판으로 되돌린다
//   node server/deploy/deploy.mjs --hard       # 일부러 틀린 판 (harness/deploylive.mjs --bad): 지금 포트의 프로세스를 제자리에서 다시 켠다
// 판 넘기기는 server/deploy/switch.sh (2026-11-19, 기획서 5-9): 새 판을 쉬는 포트에 띄워 답하는 것을 본 뒤 nginx 를 넘기고, 옛 판은
// 붙어 있던 사람이 모두 나가면 끝난다. 그래서 배포하는 동안에도 페이지가 뜨고 새 사람이 들어오며, 놀던 사람은 끊기지 않는다

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PROTOCOL } from "../../shared/net/protocol.js";
import { gameUrl, mask, pageUrl, scp, ssh } from "./remote.mjs";
import { useUnlisted } from "../../harness/unlisted.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = "/opt/hodlstrike";
const KEEP = 3; // 남겨 둘 판 수
const DOMAIN = "hodlstrike.com";
const RENEW_DAYS = 35; // 인증서 남은 날이 이만큼이 되면 갱신을 시작한다 (기획서 3-12: 30일 아래로 내려가기 전에)
const T0 = performance.now();
const step = (name) => console.log(`[${((performance.now() - T0) / 1000).toFixed(1)}초] ${name}`);
const fail = (why) => {
  console.error(`배포 실패: ${mask(why)}`);
  process.exit(1);
};

// 서버에 붙어 welcome 을 받아 본다 (하네스 없이 이 스크립트만으로)
function welcome(ms = 8000) {
  return welcomeAt(gameUrl(), ms);
}
function welcomeAt(url, ms = 8000) {
  return new Promise((res) => {
    const ws = new WebSocket(url);
    const t = setTimeout(() => (ws.close(), res(null)), ms);
    // 하네스 열쇠가 있으면 싣는다: 확인용 방이 실제 사람의 열린 방 목록에 잠깐도 보이지 않게
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, name: "배포확인", ...(process.env.HS_UNLISTED ? { unlisted: process.env.HS_UNLISTED } : {}), create: true }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "welcome") clearTimeout(t), ws.close(), res(m);
      // 거절이면 그 까닭을 남긴다 (2026-11-19: 문턱의 busy 를 8초 기다림으로만 보아 까닭을 몰랐다)
      if (m.t === "error") clearTimeout(t), ws.close(), (welcomeAt.refused = m.code), res(null);
    };
    ws.onerror = () => {};
  });
}

const HARD = process.argv.includes("--hard") ? "--hard" : "";
// 재기 서버 (harness/testserver.mjs): 인증서, echo 없이. 바깥 확인은 ssh 터널로
const TEST = process.argv.includes("--test-server");
if (process.argv.includes("--rollback")) {
  step("바로 전 판으로 되돌리기");
  const r = await ssh(`set -e
cd ${APP}/releases
prev=$(ls -1t | sed -n 2p)
[ -n "$prev" ] || { echo "되돌릴 판이 없다"; exit 1; }
bash ${APP}/releases/$prev/server/deploy/switch.sh ${APP}/releases/$prev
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
// 서비스가 쓰는 Node (2026-11-20, 기획서 5-9): 서비스 파일이 ${APP}/node/<판>/bin/node 를 부르면, 서버에 그 판이 없을 때 nodejs.org 의 공식
// linux-x64 판을 받아 SHASUMS256 으로 확인하고 그 자리에 푼다 (전역 설치 없이. 운영체제 꾸러미의 Node 18 은 그대로 두어 옛 판으로 되돌릴 수 있다)
const nodeVer = readFileSync(join(ROOT, "server", "deploy", "hodlstrike@.service"), "utf8").match(/\/opt\/hodlstrike\/node\/(v\d+\.\d+\.\d+)\/bin\/node/)?.[1] ?? null;
const nodeSetup = nodeVer
  ? `V=${nodeVer}; D=${APP}/node/$V
if [ ! -x $D/bin/node ]; then
  f=node-$V-linux-x64.tar.xz
  cd /tmp && curl -sfLO https://nodejs.org/dist/$V/$f && curl -sfL https://nodejs.org/dist/$V/SHASUMS256.txt -o node-SHASUMS-$V.txt
  grep " $f\$" node-SHASUMS-$V.txt | sha256sum -c - >/dev/null
  sudo mkdir -p ${APP}/node && sudo tar -xJf $f -C ${APP}/node && sudo mv ${APP}/node/node-$V-linux-x64 $D
  rm -f $f node-SHASUMS-$V.txt
  echo "Node $V 를 ${APP}/node 에 풀었다"
fi
$D/bin/node --version`
  : "";
const r = await ssh(`set -e
${nodeSetup}
sudo mkdir -p ${APP}/releases
sudo chown ubuntu:ubuntu ${APP} ${APP}/releases
mkdir -p ${APP}/releases/${rel}
tar -xzf /tmp/hodlstrike-${rel}.tgz -C ${APP}/releases/${rel}
rm -f /tmp/hodlstrike-${rel}.tgz
cd ${APP}/releases/${rel}/server
npm ci --omit=dev --no-audit --no-fund --loglevel=error
# 옛 정적 파일 서비스(8080)는 끈다 (처음 한 번)
if systemctl is-enabled --quiet hs-test.service 2>/dev/null || systemctl is-active --quiet hs-test.service 2>/dev/null; then
  sudo systemctl disable --now hs-test.service
  echo "옛 정적 파일 서비스(hs-test)를 껐다"
fi
# 하네스 열쇠 (harness/unlisted.mjs): 없으면 한 번 만든다. 저장소 밖, 게임 서버 사용자만 읽는다. 찍지 않는다
if [ ! -s /var/lib/hodlstrike/harness-key ]; then
  sudo mkdir -p /var/lib/hodlstrike
  sudo sh -c 'umask 077; openssl rand -hex 32 > /var/lib/hodlstrike/harness-key'
  sudo chown ubuntu:ubuntu /var/lib/hodlstrike/harness-key
  echo "하네스 열쇠를 만들었다"
fi
# 운영자 비밀 (기획서 5-10, 상태 화면 /ops): 없으면 한 번 만든다. 저장소 밖, 게임 서버 사용자만 읽는다. 찍지 않는다 (운영자는 tools/opsopen.mjs 로 연다)
if [ ! -s /var/lib/hodlstrike/ops-key ]; then
  sudo sh -c 'umask 077; openssl rand -hex 32 > /var/lib/hodlstrike/ops-key'
  sudo chown ubuntu:ubuntu /var/lib/hodlstrike/ops-key
  echo "운영자 비밀을 만들었다"
fi
if [ "${TEST ? 1 : 0}" = 1 ]; then
  sudo mkdir -p /var/lib/hodlstrike && sudo touch /var/lib/hodlstrike/test-server
  bash ${APP}/releases/${rel}/server/deploy/switch.sh ${APP}/releases/${rel} ${HARD}
  cd ${APP}/releases && ls -1t | tail -n +$((${KEEP} + 1)) | xargs -r rm -rf
  echo "판 ${rel} 이 돈다 (재기 서버)"
  exit 0
fi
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
# https 앞단 (기획서 3-12): nginx 와 certbot. 인증서가 없으면 확인 길만 연 설정으로 먼저 받는다.
# 받을 때 전자우편은 넘기지 않는다 (만료 알림 대신 갱신 타이머와 harness/https.mjs 로 본다)
new=${APP}/releases/${rel}/server/deploy
if ! command -v nginx >/dev/null || ! command -v certbot >/dev/null; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx certbot >/dev/null
  echo "nginx 와 certbot 을 깔았다"
fi
sudo mkdir -p /var/www/letsencrypt
sudo rm -f /etc/nginx/sites-enabled/default
if ! sudo test -f /etc/letsencrypt/live/${DOMAIN}/fullchain.pem; then
  sudo install -m 644 $new/nginx-acme.conf /etc/nginx/sites-enabled/hodlstrike
  sudo nginx -t -q || { sudo rm -f /etc/nginx/sites-enabled/hodlstrike; echo "확인 길 nginx 설정이 틀렸다"; exit 1; }
  sudo systemctl reload nginx
  sudo certbot certonly --webroot -w /var/www/letsencrypt -d ${DOMAIN} -d www.${DOMAIN} --non-interactive --agree-tos --register-unsafely-without-email --deploy-hook "systemctl reload nginx" -q
  echo "인증서를 받았다"
fi
# 남은 날이 ${RENEW_DAYS}일이 되면 갱신을 시작한다 (30일 아래로 내려가기 전에)
conf=/etc/letsencrypt/renewal/${DOMAIN}.conf
if sudo grep -q '^renew_before_expiry' $conf; then sudo sed -i 's/^renew_before_expiry.*/renew_before_expiry = ${RENEW_DAYS} days/' $conf; else sudo sed -i '1i renew_before_expiry = ${RENEW_DAYS} days' $conf; fi
sudo systemctl enable --quiet --now nginx certbot.timer
# 판 넘기기: 새 판을 쉬는 포트에 띄워 답하는 것을 본 뒤 nginx 를 넘긴다 (nginx 설정이 바뀌었으면 함께, 틀리면 되돌린다)
bash ${APP}/releases/${rel}/server/deploy/switch.sh ${APP}/releases/${rel} ${HARD}
# 옛 판은 ${KEEP} 개만 남긴다
cd ${APP}/releases && ls -1t | tail -n +$((${KEEP} + 1)) | xargs -r rm -rf
echo "판 ${rel} 이 돈다"`);
if (r.code !== 0) fail("서버에서 풀기와 다시 켜기");

// ---------------------------------------------------- 5. 확인 (이 맥에서 바깥 주소로)
step("5. 확인: 페이지와 welcome");
await useUnlisted({ ssh });
if (TEST) {
  // 재기 서버: 터널로 서버 안의 nginx(80)에 붙어 본다
  const { tunnel } = await import("./remote.mjs");
  const tn = tunnel(18081, 80);
  await new Promise((r) => setTimeout(r, 2500));
  const pg = await fetch("http://127.0.0.1:18081/").then((x) => x.status).catch(() => 0);
  process.env.HS_SITE = "http://127.0.0.1:18081";
  const w2 = await welcomeAt("ws://127.0.0.1:18081/ws");
  tn.close();
  if (pg !== 200 || !w2) fail(`재기 서버 확인: 페이지 ${pg}, welcome ${w2 ? "받음" : "못 받음"}`);
  step(`끝 (재기 서버): 페이지 200, welcome 받음 (규약 ${w2.protocol}). 판 ${rel}`);
  process.exit(0);
}
const page = await fetch(pageUrl()).then((x) => x.status).catch(() => 0);
if (page !== 200) fail(`페이지가 200 이 아니다 (${page})`);
const w = await welcome();
if (!w) fail(`welcome 을 받지 못했다${welcomeAt.refused ? ` (거절: ${welcomeAt.refused})` : ""}`);
const echoPage = await fetch(pageUrl(8090)).then((x) => x.status).catch(() => 0);
if (echoPage !== 200) fail(`지연 시험 echo 페이지(8090)가 200 이 아니다 (${echoPage})`);
step(`끝: 페이지 200, welcome 받음, echo 페이지 200 (규약 ${w.protocol}, 방 ${w.room}). 판 ${rel}`);
