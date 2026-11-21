// 서울 게임 서버에 닿는 길 (기획서 3-11, docs/배포.md). 접속 주소와 키는 저장소 밖에만 있고, 이 파일은 그것을 읽어 쓰기만 한다.
// 주소, 키 내용, 계정 번호는 화면, 로그, 문서, 커밋 어디에도 남기지 않는다 (CLAUDE.md 9번). 그래서:
//  - 주소는 HS_ADDR_FILE (기본 /tmp/hs-서버주소.txt, '사용자@IPv4' 한 줄) 에서 읽는다. 키는 HS_SSH_KEY (기본 ~/.ssh/hodlstrike-lightsail.pem).
//  - ssh 와 scp 의 출력은 가린다: 그 주소, 모든 IPv4 꼴, 'ip-1-2-3-4' 꼴 호스트 이름을 [가림] 으로 바꾼다. ssh 의 알림 줄(known hosts 에
//    더했다 등)은 LogLevel=ERROR 로 끈다.
//
//   node server/deploy/remote.mjs '명령'        # 서버에서 명령 하나 (출력은 가려서)

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ADDR_FILE = process.env.HS_ADDR_FILE ?? "/tmp/hs-서버주소.txt";
const KEY = process.env.HS_SSH_KEY ?? join(homedir(), ".ssh", "hodlstrike-lightsail.pem");

export function target() {
  const t = readFileSync(ADDR_FILE, "utf8").trim();
  if (!/^[a-z_][a-z0-9_-]*@\d+\.\d+\.\d+\.\d+$/.test(t)) throw new Error(`${ADDR_FILE} 가 '사용자@IPv4' 한 줄이 아니다 (내용은 찍지 않는다)`);
  return { dest: t, host: t.split("@")[1], user: t.split("@")[0] };
}

// 출력에서 주소를 가린다
export function mask(text) {
  const { host } = target();
  let t = String(text);
  for (const key of [process.env.HS_UNLISTED, process.env.HS_OPS_KEY]) if (key) t = t.split(key).join("[열쇠 가림]"); // 하네스 열쇠, 운영자 비밀 (기획서 5-10)
  return t
    .split(host)
    .join("[가림]")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "[가림]")
    .replace(/\bip-\d+-\d+-\d+-\d+\b/g, "[가림]");
}

const SSH_OPTS = ["-i", KEY, "-o", "LogLevel=ERROR", "-o", "StrictHostKeyChecking=accept-new", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15"];

function run(cmd, argv, { input = null, quiet = false } = {}) {
  return new Promise((res) => {
    const p = spawn(cmd, argv, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => {
      out += d;
      if (!quiet) process.stdout.write(mask(d));
    });
    p.stderr.on("data", (d) => {
      err += d;
      if (!quiet) process.stderr.write(mask(d));
    });
    if (input) p.stdin.end(input);
    p.on("close", (code) => res({ code, out: mask(out), err: mask(err) }));
  });
}

// 서버에서 셸 명령 하나 (bash -s 로 넘겨 명령 줄이 프로세스 목록에 남지 않게)
export function ssh(script, opts = {}) {
  return run("ssh", [...SSH_OPTS, target().dest, "bash -s"], { ...opts, input: script });
}

// 이 맥의 파일을 서버로
export function scp(local, remote, opts = {}) {
  return run("scp", [...SSH_OPTS, "-q", local, `${target().dest}:${remote}`], opts);
}

// ssh 로 서버의 포트를 이 맥으로 당긴다 (서버 안에서만 듣는 것을 잴 때). 돌려주는 것: { close }
export function tunnel(localPort, remotePort) {
  const p = spawn("ssh", [...SSH_OPTS, "-N", "-L", `${localPort}:127.0.0.1:${remotePort}`, target().dest], { stdio: ["ignore", "ignore", "pipe"] });
  p.stderr.on("data", (d) => process.stderr.write(mask(d)));
  return { close: () => p.kill("SIGTERM"), proc: p };
}

// 게임은 https 앞단(nginx) 뒤에 있다 (기획서 3-12). 게임 서버의 8080 은 서버 안에서만 듣는다. HS_SITE 로 바꿀 수 있다
export const SITE = process.env.HS_SITE ?? "https://hodlstrike.com";
export const DOMAIN = new URL(SITE).hostname;
export const gameUrl = () => `${SITE.replace(/^http/, "ws")}/ws`;
// port 를 주면 그 포트를 서버 주소로 (지연 시험 echo 8090). 주소는 문자열로만 쓰고 찍지 않는다
export const pageUrl = (port) => (port ? `http://${target().host}:${port}/` : `${SITE}/`);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await ssh(process.argv.slice(2).join(" "));
  process.exit(r.code ?? 1);
}
