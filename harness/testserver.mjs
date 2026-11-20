// 재기 서버 (2026-11-19 감독 지시, 기획서 5-9, docs/배포.md 9장): 운영 서버(hodlstrike-game)를 멈추지 않으려고, 무거운 재기 판과
// 옛 판 시험은 운영과 같은 등급의 서버를 잠깐 빌려 그 위에서 한다. 운영 서버의 등급, 이미지, 구역, 키 쌍을 읽어 그대로 만든다.
// 바깥 방화벽은 22 만 운영 서버와 같은 범위에 (80, 443 은 닫는다). 하네스는 ssh 터널로 그 서버 안의 nginx(80)에 붙는다.
// 주소와 범위는 찍지 않고 파일로만 넘긴다 (CLAUDE.md 9번): 주소는 HS_MEASURE_ADDR_FILE (기본 /tmp/hs-재기서버주소.txt, 권한 600).
//
//   node testserver.mjs up        # 만들고 (정지해 두었으면 켜고), Node 를 깔고, 이 작업 폴더를 --test-server 로 배포한다
//   node testserver.mjs tunnel    # 이 맥의 18080 → 재기 서버의 80 (끌 때까지). 하네스는 HS_ADDR_FILE=<주소 파일> HS_SITE=http://127.0.0.1:18080
//   node testserver.mjs direct on|off  # 80 을 22 와 같은 범위에만 열고 닫는다 (터널 없이 잴 때, sync.mjs 의 HS_TEST_DIRECT=1)
//   node testserver.mjs stop      # 정지한다 (재기가 끝나면. 지울지는 저자가 정한다)
//   node testserver.mjs down      # 지운다 (저자가 정한 뒤에만)
//
// 이름: hodlstrike-measure. 돈: 운영과 같은 등급이라 한 달 내내 두면 운영과 같은 값, 시간으로 나눠 낸다 (공식 요금표, 근거 표에 적는다)

import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ROOT } from "./lib.mjs";

const NAME = "hodlstrike-measure";
const PROD = "hodlstrike-game";
const ADDR = process.env.HS_MEASURE_ADDR_FILE ?? "/tmp/hs-재기서버주소.txt";
const REGION = "ap-northeast-2";
const cmd = process.argv[2];
const aws = (args) => {
  const r = spawnSync("aws", ["lightsail", ...args, "--region", REGION, "--output", "json"], { env: { ...process.env, AWS_PROFILE: "hodlstrike", AWS_PAGER: "" }, encoding: "utf8", timeout: 120_000 });
  if (r.status !== 0) throw new Error(`aws lightsail ${args[0]}: ${r.stderr?.match(/An error occurred \(([A-Za-z.]+)\)/)?.[1] ?? "실패"}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (s) => console.log(`[재기 서버] ${s}`);

if (cmd === "up") {
  const prod = aws(["get-instance", "--instance-name", PROD, "--query", "instance.[bundleId,blueprintId,location.availabilityZone,sshKeyName]"]);
  const [bundle, blueprint, az, key] = prod;
  const have = aws(["get-instances", "--query", "instances[].name"]);
  if (!have.includes(NAME)) {
    aws(["create-instances", "--instance-names", NAME, "--availability-zone", az, "--blueprint-id", blueprint, "--bundle-id", bundle, "--key-pair-name", key, "--tags", "key=purpose,value=measure", "--query", "operations[].status"]);
    say(`만듦: ${bundle}, ${blueprint}, ${az}, 키 쌍 ${key}`);
  } else {
    // 정지해 둔 서버는 켠다 (2026-11-20: 재기가 끝나면 stop 으로 정지해 두므로. 켜면 공개 주소가 바뀌어 아래에서 주소 파일을 다시 쓴다)
    const st0 = aws(["get-instance-state", "--instance-name", NAME, "--query", "state.name"]);
    if (st0 === "stopped") aws(["start-instance", "--instance-name", NAME, "--query", "operations[0].status"]), say("정지해 둔 것을 켬");
    else say(`이미 있다 (${st0})`);
  }
  for (let i = 0; i < 60; i++) {
    const st = aws(["get-instance-state", "--instance-name", NAME, "--query", "state.name"]);
    if (st === "running") break;
    await wait(5000);
  }
  // 방화벽: 22 만, 운영 서버와 같은 범위 (범위는 찍지 않고 저장소 밖 임시 파일로 넘긴다)
  const ports = aws(["get-instance-port-states", "--instance-name", PROD, "--query", "portStates[?fromPort==`22`]"]);
  const dir = join(ROOT, "harness-output", "testserver-ports"); // 저장소 안(추적하지 않는 곳)에 쓰고 쓴 뒤 지운다
  mkdirSync(dir, { recursive: true });
  const f = join(dir, "ports.json");
  writeFileSync(f, JSON.stringify({ instanceName: NAME, portInfos: ports.map((p) => ({ fromPort: 22, toPort: 22, protocol: "tcp", cidrs: p.cidrs, ipv6Cidrs: p.ipv6Cidrs, cidrListAliases: p.cidrListAliases })) }));
  chmodSync(f, 0o600);
  aws(["put-instance-public-ports", "--cli-input-json", `file://${f}`, "--query", "operation.status"]);
  rmSync(dir, { recursive: true, force: true });
  say("방화벽: 22 만 운영과 같은 범위");
  const ip = aws(["get-instance", "--instance-name", NAME, "--query", "instance.publicIpAddress"]);
  writeFileSync(ADDR, `ubuntu@${ip}\n`, { mode: 0o600 });
  say(`주소를 ${ADDR} 에 적었다 (찍지 않는다)`);
  process.env.HS_ADDR_FILE = ADDR;
  const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
  for (let i = 0; i < 30; i++) {
    if ((await remote.ssh("echo 붙음", { quiet: true })).out.includes("붙음")) break;
    await wait(5000);
  }
  say("Node 와 nginx 깔기 (운영과 같은 운영체제 꾸러미)");
  // 막 켜진 서버의 꾸러미 목록이 미러와 어긋나 404 가 난 적이 있다 (2026-11-19): 한 번 더 받아 다시 깐다
  const install = "sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --fix-missing nodejs npm curl nginx >/dev/null";
  const r = await remote.ssh(`cloud-init status --wait >/dev/null; ${install} || { sleep 20; sudo apt-get clean; ${install}; }; node --version`, { quiet: true });
  if (r.code !== 0) throw new Error("깔기 실패");
  say(`Node ${r.out.trim()}`);
  const d = spawnSync(process.execPath, [join(ROOT, "server", "deploy", "deploy.mjs"), "--test-server"], { env: { ...process.env, HS_ADDR_FILE: ADDR }, encoding: "utf8", stdio: "inherit" });
  process.exit(d.status ?? 1);
} else if (cmd === "tunnel") {
  process.env.HS_ADDR_FILE = ADDR;
  const remote = await import(pathToFileURL(join(ROOT, "server", "deploy", "remote.mjs")).href);
  const t = remote.tunnel(18080, 80);
  say("터널: 이 맥 127.0.0.1:18080 → 재기 서버 80 (끄면 닫힌다)");
  process.on("SIGTERM", () => (t.close(), process.exit(0)));
  process.on("SIGINT", () => (t.close(), process.exit(0)));
  t.proc.on("exit", (c) => (say(`터널이 닫혔다 (${c})`), process.exit(1)));
} else if (cmd === "direct") {
  // 터널 없이 재기 (2026-11-19, 기획서 5-9 의 (나)): 터널은 가짜 플레이어 열의 연결을 TCP 하나로 묶어, 그 TCP 가 한 번 늦으면 열이 함께
  // 들고 간 틱을 겪는다 (운영 길은 연결마다 따로). on 이면 80 을 22 와 같은 범위에만 열고, off 면 다시 22 만. 범위는 찍지 않는다
  const on = process.argv[3] === "on";
  const ports = aws(["get-instance-port-states", "--instance-name", NAME, "--query", "portStates[?fromPort==`22`]"]);
  const dir = join(ROOT, "harness-output", "testserver-ports");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, "ports.json");
  const rule = (port) => ports.map((p) => ({ fromPort: port, toPort: port, protocol: "tcp", cidrs: p.cidrs, ipv6Cidrs: p.ipv6Cidrs, cidrListAliases: p.cidrListAliases }));
  writeFileSync(f, JSON.stringify({ instanceName: NAME, portInfos: [...rule(22), ...(on ? rule(80) : [])] }));
  chmodSync(f, 0o600);
  aws(["put-instance-public-ports", "--cli-input-json", `file://${f}`, "--query", "operation.status"]);
  rmSync(dir, { recursive: true, force: true });
  say(on ? "방화벽: 22 와 80 을 운영의 22 와 같은 범위에만" : "방화벽: 22 만");
} else if (cmd === "stop") {
  // 정지 (2026-11-19 감독: 지울지는 저자가 정한다. 정지한 서버는 디스크와 고정 IP 값만 남는다)
  aws(["stop-instance", "--instance-name", NAME, "--query", "operations[].status"]);
  for (let i = 0; i < 60; i++) {
    const st = aws(["get-instance-state", "--instance-name", NAME, "--query", "state.name"]);
    if (st === "stopped") break;
    await wait(5000);
  }
  say(`정지: ${aws(["get-instance-state", "--instance-name", NAME, "--query", "state.name"])}`);
} else if (cmd === "down") {
  // 지우기는 저자가 정한 뒤에만 (2026-11-19 감독)
  const have = aws(["get-instances", "--query", "instances[].name"]);
  if (have.includes(NAME)) aws(["delete-instance", "--instance-name", NAME, "--query", "operations[].status"]), say("지웠다");
  else say("없다"); // 주소 파일은 저장소 밖이라 지우지 않는다 (다음 up 이 덮어쓴다)
} else {
  console.log("node testserver.mjs up | tunnel | stop | down");
  process.exit(1);
}
