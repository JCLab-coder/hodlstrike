// 같은 와이파이로 (기획서 3-9, docs/배포.md 7장, docs/하네스.md 49.13). 이 맥에서 게임 서버와 배포 빌드를 이 맥의 와이파이 주소(집 안
// 주소, 127.0.0.1 이 아니다)로 띄운다. 같은 와이파이의 다른 노트북이 그 주소로 들어온다.
// 서버는 1초마다 게임 안 왕복(ping, pong)과 끊김을 기록(--stats)에 남긴다. 이 명령은 10초마다 그 기록을 읽어 터미널에 한 줄
// (붙은 사람, 최근 10초의 왕복 평균과 가장 큰 것, 처음부터의 끊김)을 찍고, 끝낼 때(Ctrl-C) 판 전체를 찍는다.
// 주소는 사람이 다른 노트북에 쳐야 하므로 이 명령의 터미널에만 찍는다. 기록 파일(harness-output/)에는 남기지 않는다.
//
//   cd harness && npm run lan                    # 8080
//   cd harness && npm run lan -- --port 8081
//   cd harness && npm run lan -- --root <작업 사본>   # 다른 작업 사본의 client 와 server 로 (고치기 전 판을 잴 때)

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CLIENT, makeOutDir, onShutdown, ROOT } from "./lib.mjs";
import { build } from "./playlive.mjs";

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
// 이 맥의 집 안 주소: 와이파이(맥은 보통 en0)의 IPv4 를 먼저, 없으면 다른 사설 IPv4
export function lanAddress() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? []).filter((a) => a.family === "IPv4" && !a.internal && PRIVATE.test(a.address)).map((a) => ({ name, address: a.address })));
  return (all.find((a) => a.name === "en0") ?? all[0]) ?? null;
}

// 기록 줄들(1초마다)을 판 하나로: 왕복은 모든 pong 의 평균(자리마다도), 끊김은 lost 의 합
export function summarize(lines) {
  const ticks = lines.filter((l) => l.t === "tick");
  const seats = {};
  let n = 0, sum = 0, max = 0, lost = 0, measured = 0;
  for (const l of ticks) {
    if (l.rtt) measured += 1;
    if (typeof l.lost === "number") lost += l.lost;
    for (const [id, [k, s, m]] of Object.entries(l.rtt ?? {})) {
      n += k;
      sum += s;
      max = Math.max(max, m);
      const t = (seats[id] ??= [0, 0, 0]);
      t[0] += k;
      t[1] += s;
      t[2] = Math.max(t[2], m);
    }
  }
  return { seconds: ticks.length, measured, pongs: n, mean: n ? sum / n : NaN, max, lost: measured ? lost : NaN, seats: Object.fromEntries(Object.entries(seats).map(([id, [k, s, m]]) => [id, { pongs: k, mean: s / k, max: m }])), connected: ticks.at(-1)?.connected ?? 0 };
}
export const readStats = (file) => {
  try {
    return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

// 띄운다. 돌려주는 것: { address, port, url, stats, stop }
export async function startLan({ port = 8080, root = ROOT, stats }) {
  const lan = lanAddress();
  if (!lan) throw new Error("이 맥에 와이파이(사설 IPv4) 주소가 없다");
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-lan-"));
  await build(resolve(root) === resolve(ROOT) ? CLIENT : join(root, "client"), dist);
  const server = spawn(process.execPath, [join(root, "server", "src", "main.js"), "--static", dist, "--stats", stats], { env: { ...process.env, PORT: String(port), HOST: lan.address }, stdio: ["ignore", "pipe", "inherit"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const got = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
    server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c}). 포트 ${port} 를 다른 것이 쓰고 있지 않은가`)));
  });
  return { address: lan.address, iface: lan.name, port: got, url: `http://${lan.address}:${got}/`, stats, server, stop: () => server.exitCode == null && server.kill("SIGTERM") };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, d) => (args.includes(name) ? args[args.indexOf(name) + 1] : d);
  const out = makeOutDir("lan");
  const stats = join(out, "서버기록.jsonl");
  const lan = await startLan({ port: Number(opt("--port", 8080)), root: resolve(opt("--root", ROOT)), stats });
  console.log(`\n다른 노트북의 크롬에서 열 주소: ${lan.url}   (이 맥의 ${lan.iface})`);
  console.log("방을 만들고 '방 링크' 를 다른 노트북에서 열거나, 같은 주소에서 방 이름으로 들어온다. 끝내려면 Ctrl-C.\n");
  const t0 = Date.now();
  const line = (s, label) => `${label} 붙은 사람 ${s.connected}, 왕복 평균 ${Number.isFinite(s.mean) ? s.mean.toFixed(1) : "-"}ms 가장 큰 ${s.max.toFixed(1)}ms (pong ${s.pongs}), 끊김 ${Number.isFinite(s.lost) ? s.lost : "못 잼"}`;
  const timer = setInterval(() => {
    const all = readStats(stats);
    const recent = summarize(all.slice(-10));
    const total = summarize(all);
    console.log(line({ ...recent, lost: total.lost }, `[${((Date.now() - t0) / 60000).toFixed(1)}분]`));
  }, 10_000);
  const finish = () => {
    clearInterval(timer);
    const s = summarize(readStats(stats));
    console.log(`\n판 전체 ${(s.seconds / 60).toFixed(1)}분: ${line(s, "")}`);
    for (const [id, x] of Object.entries(s.seats)) console.log(`  자리 ${id}: 왕복 평균 ${x.mean.toFixed(1)}ms, 가장 큰 ${x.max.toFixed(1)}ms (pong ${x.pongs})`);
    writeFileSync(join(out, "요약.json"), JSON.stringify(s, null, 1));
    console.log(`기록: ${relative(ROOT, out)}/ (주소는 남기지 않는다)`);
    lan.stop();
    process.exit(0);
  };
  process.on("SIGINT", finish);
}
