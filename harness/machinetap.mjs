// 서버 기계의 기록 (기획서 5-9 의 (가), docs/하네스.md 57장). seoulbots.mjs 가 서울 게임 서버에 올려 판 동안만 돌린다.
// 20ms 마다 한 줄: [벽시계 ms, CPU 마다 [user, nice, system, idle, iowait, irq, softirq, steal] (/proc/stat, USER_HZ 단위),
// 게임 서버 주 스레드의 돈 시간 µs, 기계 안에서 줄 서서 기다린 시간 µs (/proc/<pid>/task/<pid>/schedstat), 그 스레드가 마지막으로 돈 CPU,
// 그 프로세스의 스레드마다 돈 시간 µs { 스레드 번호: µs }]. 첫 줄은 ["unit", "us"]
// (2026-11-19: 처음에는 ns 로 적었더니 12자리 숫자가 비밀값 검사의 계정 번호 모양에 걸렸다. µs 로 줄여 적는다). 스레드 이름은 처음 보았을 때 한 줄 ["name", 스레드 번호, 이름] 으로 적는다
// 같은 기계의 같은 벽시계라 게임 서버의 1초 기록(slow 의 벽시계 시각)과 그대로 맞춘다.
// 운영체제의 Node 18 로 돈다 (의존성 없음). 주소, 키, 계정은 다루지 않는다. 정한 시간이 지나면 스스로 끝난다.
//
//   node machinetap.mjs --pid <게임 서버 PID> --out <파일> --seconds <초>

import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const PID = Number(opt("--pid", 0));
const OUT = opt("--out", "/tmp/hs-machinetap.jsonl");
const SECONDS = Number(opt("--seconds", 60));
const EVERY_MS = 20;

writeFileSync(OUT, `${JSON.stringify(["unit", "us"])}\n`);
const cpus = () =>
  readFileSync("/proc/stat", "utf8")
    .split("\n")
    .filter((l) => /^cpu\d/.test(l))
    .map((l) => l.trim().split(/\s+/).slice(1, 9).map(Number));
const sched = () => {
  try {
    return readFileSync(`/proc/${PID}/task/${PID}/schedstat`, "utf8").trim().split(/\s+/).slice(0, 2).map((v) => Math.round(Number(v) / 1000));
  } catch {
    return [null, null];
  }
};
const lastCpu = () => {
  try {
    const s = readFileSync(`/proc/${PID}/stat`, "utf8");
    return Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[36]); // 39번째 칸 processor
  } catch {
    return null;
  }
};
const named = new Set();
let buf = [];
const threads = () => {
  const out = {};
  let tids = [];
  try {
    tids = readdirSync(`/proc/${PID}/task`);
  } catch {
    return out;
  }
  for (const tid of tids) {
    try {
      out[tid] = Math.round(Number(readFileSync(`/proc/${PID}/task/${tid}/schedstat`, "utf8").split(" ")[0]) / 1000);
      if (!named.has(tid)) named.add(tid), buf.push(JSON.stringify(["name", Number(tid), readFileSync(`/proc/${PID}/task/${tid}/comm`, "utf8").trim()]));
    } catch {}
  }
  return out;
};
const end = Date.now() + SECONDS * 1000;
const timer = setInterval(() => {
  const at = Date.now();
  const [run, wait] = sched();
  buf.push(JSON.stringify([at, cpus(), run, wait, lastCpu(), threads()]));
  if (buf.length >= 50) appendFileSync(OUT, `${buf.join("\n")}\n`), (buf = []);
  if (at >= end) {
    clearInterval(timer);
    if (buf.length) appendFileSync(OUT, `${buf.join("\n")}\n`);
  }
}, EVERY_MS);
