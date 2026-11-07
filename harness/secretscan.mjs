// 비밀값 모양 찾기 (기획서 3-10 넷째 줄, CLAUDE.md 9번, docs/하네스.md 49.14). 커밋 전 검사가 돈다.
// 어디를: 저장소의 모든 커밋에 든 파일(git 의 모든 blob), 작업 폴더의 파일(추적하는 것과 무시하지 않는 새 파일), 하네스 기록(harness-output/).
// 무엇을 (금은 모두 0건):
//  - 계정 번호 모양: 앞뒤가 숫자, 영문자, 점이 아닌 12자리 숫자
//  - 접근 키 모양: AKIA 와 대문자, 숫자 16자 (모두 20자)
//  - 비밀 키 모양: 앞뒤가 끊긴 40자의 base64 글자(영문 대소문자, 숫자, /, +) 가운데 대문자, 소문자, 숫자가 모두 든 것
//  - SSH 개인 키 머리줄: -----BEGIN ... PRIVATE KEY-----
//  - 서버 주소: /tmp/hs-서버주소.txt 의 주소 (파일이 있을 때), 그리고 이 맥에서 알 수 있는 계정 번호와 같은 12자리 (aws 프로필이 될 때)
// 찾은 값은 찍지 않는다. 파일 이름(커밋 안이면 커밋과 길)과 모양마다 개수만.
// 글자 파일만 본다 (앞 8KB 에 NUL 이 있으면 그림, 소리, 모양 같은 이진 파일로 보고 건너뛰되 수는 적는다).
// 한 번 본 것은 다시 보지 않는다: git blob 은 id 로 (바뀌지 않는다), 기록 파일은 길과 크기와 고친 때로. 찾는 모양이 바뀌면 처음부터.
// --self-test: 일부러 만든 가짜 값(모양마다 하나, 이 파일에는 글자 그대로 적지 않고 돌릴 때 이어 붙인다)을 임시 폴더에 넣어 모두 잡히는지,
//   비슷하지만 아닌 것(소수점 뒤 12자리, 13자리 시각, 40자 소문자 해시)은 잡히지 않는지 본다.
//
//   cd harness && npm run secretscan
//   cd harness && npm run secretscan -- --self-test
//   cd harness && npm run secretscan -- --fresh      # 본 것 기록을 버리고 처음부터

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { exitWith, ROOT, table } from "./lib.mjs";

const args = process.argv.slice(2);
// 모양은 조각을 이어 만든다 (이 파일 자신이 걸리지 않게)
const K = "AK" + "IA";
const BEGIN = "-----" + "BEGIN";
const base = {
  account: /(?<![0-9A-Za-z._])[0-9]{12}(?![0-9A-Za-z])/g,
  accessKey: new RegExp(`(?<![0-9A-Z])${K}[0-9A-Z]{16}(?![0-9A-Z])`, "g"),
  secretKey: /(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+]*[a-z])(?=[A-Za-z0-9/+]*[A-Z])(?=[A-Za-z0-9/+]*[0-9])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g,
  sshKey: new RegExp(`${BEGIN} ?[A-Z ]*PRIVATE KEY-----`, "g"),
};
const NAMES = { account: "계정 번호 모양", accessKey: "접근 키 모양", secretKey: "비밀 키 모양", sshKey: "SSH 개인 키 머리줄", server: "서버 주소", myAccount: "이 계정의 번호" };

// 이 맥에서만 알 수 있는 진짜 값 (있으면): 찍지 않고 견주기만 한다
function known() {
  const k = {};
  try {
    const t = readFileSync(process.env.HS_ADDR_FILE ?? "/tmp/hs-서버주소.txt", "utf8").trim();
    const host = t.split("@")[1];
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) k.server = host;
  } catch {}
  if (!args.includes("--no-aws")) {
    const r = spawnSync("aws", ["sts", "get-caller-identity", "--query", "Account", "--output", "text"], { env: { ...process.env, AWS_PROFILE: "hodlstrike", AWS_PAGER: "" }, encoding: "utf8", timeout: 20_000 });
    if (r.status === 0 && /^\d{12}$/.test(r.stdout.trim())) k.myAccount = r.stdout.trim();
  }
  return k;
}

function scanText(text, real) {
  const found = {};
  for (const [name, re] of Object.entries(base)) {
    re.lastIndex = 0;
    const n = text.match(re)?.length ?? 0;
    if (n) found[name] = n;
  }
  for (const [name, value] of Object.entries(real)) {
    const n = text.split(value).length - 1;
    if (n) found[name] = n;
  }
  return found;
}
const isBinary = (buf) => buf.subarray(0, 8192).includes(0);

// 모든 커밋의 blob 을 cat-file --batch 로 한 번에 읽는다
async function gitBlobs(cache, real, report, counts) {
  const list = execFileSync("git", ["rev-list", "--all", "--objects"], { cwd: ROOT, maxBuffer: 1 << 28 }).toString().trim().split("\n");
  const pathOf = new Map();
  for (const l of list) {
    const [id, ...p] = l.split(" ");
    if (p.length && !pathOf.has(id)) pathOf.set(id, p.join(" "));
  }
  const ids = [...pathOf.keys()];
  const kinds = execFileSync("git", ["cat-file", "--batch-check=%(objecttype) %(objectname)"], { cwd: ROOT, input: ids.join("\n") + "\n", maxBuffer: 1 << 28 }).toString().trim().split("\n");
  const blobs = kinds.map((l) => l.split(" ")).filter(([t]) => t === "blob").map(([, id]) => id).filter((id) => !cache.blobs[id]);
  counts.blobs = kinds.filter((l) => l.startsWith("blob")).length;
  counts.blobsNew = blobs.length;
  if (!blobs.length) return;
  const proc = spawn("git", ["cat-file", "--batch"], { cwd: ROOT });
  let buf = Buffer.alloc(0);
  let i = 0;
  await new Promise((res, rej) => {
    proc.on("error", rej);
    proc.stdout.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const nl = buf.indexOf(10);
        if (nl < 0) return;
        const [id, , size] = buf.subarray(0, nl).toString().split(" ");
        const n = Number(size);
        if (buf.length < nl + 1 + n + 1) return;
        const body = buf.subarray(nl + 1, nl + 1 + n);
        buf = buf.subarray(nl + 2 + n);
        if (isBinary(body)) {
          counts.binary += 1;
          cache.blobs[id] = 1;
        } else {
          const f = scanText(body.toString("utf8"), real);
          if (Object.keys(f).length) report.push({ where: `커밋 속 ${pathOf.get(id)} (blob ${id.slice(0, 7)})`, found: f });
          else cache.blobs[id] = 1;
        }
        if (++i === blobs.length) res();
      }
    });
    proc.stdin.end(blobs.join("\n") + "\n");
  });
  proc.kill();
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}
function scanFiles(files, label, cache, real, report, counts) {
  for (const f of files) {
    let st;
    try {
      st = statSync(f);
    } catch {
      continue;
    }
    const key = `${relative(ROOT, f)}|${st.size}|${st.mtimeMs}`;
    if (cache.files[key]) continue;
    const body = readFileSync(f);
    if (isBinary(body)) {
      counts.binary += 1;
      cache.files[key] = 1;
      continue;
    }
    counts[label] += 1;
    const found = scanText(body.toString("utf8"), real);
    if (Object.keys(found).length) report.push({ where: relative(ROOT, f), found });
    else cache.files[key] = 1;
  }
}

async function scan(cache, real) {
  const report = [];
  const counts = { blobs: 0, blobsNew: 0, binary: 0, work: 0, output: 0 };
  await gitBlobs(cache, real, report, counts);
  const work = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: ROOT, maxBuffer: 1 << 28 }).toString().split("\0").filter(Boolean).map((p) => join(ROOT, p)).filter((p) => existsSync(p));
  scanFiles(work, "work", cache, real, report, counts);
  const outDir = join(ROOT, "harness-output");
  if (existsSync(outDir)) scanFiles(walk(outDir), "output", cache, real, report, counts);
  return { report, counts };
}

const show = (report) => report.map((r) => [r.where, Object.entries(r.found).map(([k, n]) => `${NAMES[k]} ${n}`).join(", ")]);

if (args.includes("--self-test")) {
  // 가짜 값: 돌릴 때 이어 붙인다 (어느 것도 진짜가 아니다)
  const dir = mkdtempSync(join(tmpdir(), "hs-secretscan-"));
  const d12 = "9".repeat(6) + "1".repeat(6);
  const fake = {
    account: `arn:aws:iam::${d12}:user/someone`,
    accessKey: `id = ${K}${"Z".repeat(8)}${"7".repeat(8)}`,
    secretKey: `secret = ${"Ab1/".repeat(10)}`,
    sshKey: `${BEGIN} OPENSSH PRIVATE KEY-----\nxxxx\n-----END OPENSSH PRIVATE KEY-----`,
    server: "ssh ubuntu@203.0.113.77",
  };
  const near = { 소수점뒤: "x = 0.123456789012", 시각13자리: "at: 1762530000000", 해시40자: "commit " + "a1b2c3d4e5".repeat(4), 짧은AKIA: `${K}SHORT` };
  const rows = [];
  for (const [k, v] of Object.entries(fake)) {
    const f = scanText(v, { server: "203.0.113.77" });
    rows.push([`가짜 ${NAMES[k]}`, Object.keys(f).map((x) => NAMES[x]).join(", ") || "못 잡음", NAMES[k], !!f[k]]);
  }
  for (const [k, v] of Object.entries(near)) {
    const f = scanText(v, {});
    rows.push([`아닌 것: ${k}`, Object.keys(f).map((x) => NAMES[x]).join(", ") || "안 잡음", "안 잡음", !Object.keys(f).length]);
  }
  // 파일로 넣어 길 전체(파일 읽기)로도 잡히는지
  writeFileSync(join(dir, "새는파일.txt"), Object.values(fake).join("\n"));
  const rep = [];
  const c = { binary: 0, test: 0 };
  scanFiles([join(dir, "새는파일.txt")], "test", { files: {} }, { server: "203.0.113.77" }, rep, c);
  const kinds = Object.keys(rep[0]?.found ?? {});
  rows.push(["임시 폴더의 파일 하나에 다섯 가지", show(rep).map((r) => r[1]).join("") || "못 잡음", "다섯 모두", ["account", "accessKey", "secretKey", "sshKey", "server"].every((k) => kinds.includes(k))]);
  rmSync(dir, { recursive: true, force: true });
  console.log(table(["줄", "잡은 것", "금", ""], rows.map((r) => [r[0], r[1], r[2], r[3] ? "○" : "×"])));
  exitWith(rows.every((r) => r[3]) ? 0 : 1);
} else {
  const real = known();
  const pattern = createHash("sha1").update(JSON.stringify(Object.values(base).map(String)) + Object.values(real).map((v) => createHash("sha1").update(v).digest("hex")).join()).digest("hex");
  const cacheFile = join(ROOT, ".git", "hs-secretscan.json");
  let cache = { pattern, blobs: {}, files: {} };
  if (!args.includes("--fresh") && existsSync(cacheFile)) {
    try {
      const c = JSON.parse(readFileSync(cacheFile, "utf8"));
      if (c.pattern === pattern) cache = c;
    } catch {}
  }
  const t0 = performance.now();
  const { report, counts } = await scan(cache, real);
  writeFileSync(cacheFile, JSON.stringify(cache));
  console.log(`본 것: git blob ${counts.blobs}개 (이번에 새로 ${counts.blobsNew}), 작업 폴더 글자 파일 ${counts.work}, 기록 글자 파일 ${counts.output}, 이진 파일 건너뜀 ${counts.binary} (${((performance.now() - t0) / 1000).toFixed(1)}초)`);
  console.log(`견준 진짜 값: ${["server", "myAccount"].map((k) => `${NAMES[k]} ${real[k] ? "있음" : "없음 (못 견줌)"}`).join(", ")}`);
  if (report.length) console.log(table(["파일", "찾은 것 (값은 찍지 않는다)"], show(report)));
  console.log(`비밀값 모양: ${report.length}개 파일에서 ${report.reduce((s, r) => s + Object.values(r.found).reduce((a, b) => a + b, 0), 0)}건 (금 0건)`);
  exitWith(report.length === 0 ? 0 : 1);
}
