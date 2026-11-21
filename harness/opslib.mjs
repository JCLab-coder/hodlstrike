// 운영 검사의 공용 (기획서 5-10, docs/하네스.md 58장): 운영 차림으로 서버 띄우기, 상태 묻기, 가짜 사람, 낱말을 섞은 줄.
// 운영자 비밀은 이 맥의 임시 폴더(저장소 밖, 권한 600)에 판마다 새로 만들고 판이 끝나면 지운다. 찍지 않는다.
// 낱말 표의 평문은 저장소 밖 (~/.hodlstrike/chatwords.txt) 에서만 읽고, 출력에는 낱말을 찍지 않는다 (수와 가린 꼴만).

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { onShutdown, ROOT } from "./lib.mjs";
import { PROTOCOL } from "../shared/net/protocol.js";

export const WORDS_FILE = process.env.HODL_CHATWORDS_FILE ?? join(homedir(), ".hodlstrike", "chatwords.txt");
export const CLEAN_FILE = join(ROOT, "harness", "chatclean.txt");
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(cond, ms, step = 10) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (await cond()) return true;
    await wait(step);
  }
  return !!(await cond());
}

// 서버를 운영 차림으로 띄운다: --stats, 운영자 비밀 파일, 신고 기록 파일. bad: 일부러 틀린 판 (harness/opsbad.mjs 의 이름들)
// staticDir: 배포 빌드 폴더 (크롬 검사). extraArgs: --admit 같은 것
// imports: 하네스만 끼워 넣는 파일 더 (harness/quickbad.mjs 처럼, node --import). env: 서버에 더 줄 환경 변수
export async function startOpsServer({ out, bad = [], staticDir = null, extraArgs = [], root = ROOT, imports = [], env = {} }) {
  const secretDir = mkdtempSync(join(tmpdir(), "hs-ops-"));
  const keyFile = join(secretDir, "ops-key");
  const key = randomBytes(32).toString("hex");
  writeFileSync(keyFile, key, { mode: 0o600 });
  const statsFile = join(out, "stats.jsonl");
  const reportsFile = join(out, "reports.jsonl");
  const args = [];
  if (bad.length) args.push("--import", pathToFileURL(join(ROOT, "harness", "opsbad.mjs")).href);
  for (const f of imports) args.push("--import", pathToFileURL(join(ROOT, "harness", f)).href);
  args.push(join(root, "server", "src", "main.js"), "--stats", statsFile, ...extraArgs);
  if (staticDir) args.push("--static", staticDir);
  const proc = spawn(process.execPath, args, {
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", HODL_OPS_KEY_FILE: keyFile, HODL_REPORTS_FILE: reportsFile, HODL_OPS_BAD: bad.join(","), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let text = "";
  proc.stdout.on("data", (d) => (text += d));
  proc.stderr.on("data", (d) => (text += d));
  const stop = () => {
    if (proc.exitCode == null) proc.kill("SIGTERM");
    rmSync(secretDir, { recursive: true, force: true });
  };
  onShutdown(stop);
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("서버가 60초 안에 듣기 시작하지 않았다")), 60_000);
    proc.stdout.on("data", () => {
      const m = text.match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
    proc.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
  });
  return { port, base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws`, key, statsFile, reportsFile, output: () => text, stop, proc };
}

// 상태를 묻는다 (운영자 비밀을 머리글로). 돌려주는 것: { code, body, json }
export async function opsGet(base, path = "/ops/status", headers = {}, method = "GET") {
  try {
    const r = await fetch(`${base}${path}`, { method, headers, redirect: "manual" });
    const body = method === "HEAD" ? "" : await r.text();
    let json = null;
    try {
      json = JSON.parse(body);
    } catch {}
    return { code: r.status, body, json };
  } catch (e) {
    return { code: 0, body: "", json: null, err: String(e.message ?? e) };
  }
}
export const opsStatus = (srv) => opsGet(srv.base, "/ops/status", { "x-ops-key": srv.key }).then((r) => r.json);

// 가짜 사람: 받은 것을 모두 적는다. where: hello 에 더할 것 ({ create: true, mode } 또는 { room }). device: 기기 표 (브라우저의 localStorage 값과 같은 꼴)
export function person(wsUrl, { name, device = null, where = {}, resume = null, protocol = PROTOCOL } = {}) {
  const p = { name, device, welcome: null, refused: null, errors: [], chats: [], kicked: null, reported: [], closed: null, msgs: 0 };
  const ws = new WebSocket(wsUrl);
  p.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", protocol, name, ...(device ? { device } : {}), ...(resume ? { resume } : {}), ...where }));
  ws.onmessage = (e) => {
    const at = performance.now();
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    p.msgs += 1;
    if (m.t === "ping") return ws.readyState === 1 && ws.send(`{"t":"pong","n":${m.n}}`);
    if (m.t === "welcome") p.welcome = m;
    else if (m.t === "error") (p.welcome ? p.errors : (p.refusedAll ??= [])).push({ ...m, at }), p.welcome || (p.refused = m);
    else if (m.t === "chat") p.chats.push({ ...m, at });
    else if (m.t === "kicked") p.kicked = { ...m, at };
    else if (m.t === "reported") p.reported.push({ ...m, at });
    else if (m.t === "roster") p.roster = m;
  };
  ws.onclose = (e) => (p.closed = { code: e.code, at: performance.now() });
  ws.onerror = () => {};
  p.send = (msg) => ws.readyState === 1 && (ws.send(typeof msg === "string" ? msg : JSON.stringify(msg)), true);
  p.say = (text, team = false) => p.send({ t: "chat", text, team });
  p.close = () => {
    try {
      if (ws.readyState === 1) ws.send('{"t":"bye"}');
      ws.close();
    } catch {}
  };
  p.ready = () => until(() => p.welcome || p.refused || p.closed, 8000);
  return p;
}
export const newDevice = () => randomBytes(16).toString("hex");

// 글자만: 한글 음절, 자모, 영문자 (작게). '그대로 간 줄' 을 가르는 셈 (서버의 거르는 셈과 따로 쓴다)
export const letters = (s) => String(s).normalize("NFC").toLowerCase().replace(/[^\p{Script=Hangul}a-z]/gu, "");

// 낱말 표 (평문, 저장소 밖): 걸러야 할 낱말 (괜찮은 말 '!' 과 주석 '#' 은 뺀다). 없으면 null
export function readWords() {
  if (!existsSync(WORDS_FILE)) return null;
  return readFileSync(WORDS_FILE, "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#") && !s.startsWith("!"));
}
export const readClean = () => readFileSync(CLEAN_FILE, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);

// 섞은 줄 (기획서 5-10): 멀쩡한 줄의 앞, 가운데, 끝에 낱말을 넣고 그대로, 빈칸을 끼움, 기호를 끼움, 숫자를 끼움 넷으로. 씨앗을 정한 난수
export const VARIANTS = ["그대로", "빈칸", "기호", "숫자"];
export function badLines(clean, words, n = 1000, seed = 5010) {
  let s = seed >>> 0;
  const rnd = (k) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * k);
  };
  const out = [];
  for (let i = 0; i < n; i++) {
    const word = words[i % words.length];
    const variant = VARIANTS[Math.floor(i / words.length) % VARIANTS.length];
    const chars = [...word];
    const sep = { 그대로: "", 빈칸: " ", 기호: [".", "*", "-", "_", "~"][rnd(5)], 숫자: String(1 + rnd(9)) }[variant];
    const w = chars.join(sep);
    const base = clean[rnd(clean.length)];
    const parts = base.split(" ");
    const where = ["앞", "가운데", "끝"][rnd(3)];
    let text;
    if (where === "앞") text = `${w} ${base}`;
    else if (where === "끝") text = `${base} ${w}`;
    else {
      const at = 1 + rnd(Math.max(1, parts.length - 1));
      text = [...parts.slice(0, at), w, ...parts.slice(at)].join(" ");
    }
    out.push({ i, word, variant, where, text: [...text].slice(0, 120).join("") });
  }
  return out;
}

// 줄을 찍을 때 낱말을 가린 꼴 (출력과 결과.json 에 평문 낱말을 남기지 않는다)
export function hideWord(text, word) {
  let s = String(text);
  const chars = [...word];
  // 낱말 글자 사이에 무엇이 끼었든 그 토막을 가린다
  const re = new RegExp(chars.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{Script=Hangul}a-zA-Z]*"), "giu");
  s = s.replace(re, (m) => "□".repeat([...m].length));
  return s;
}

// IP 와 token 찾기: 글자 묶음에서 IPv4 꼴, IPv6 꼴 (::ffff:, ::1), 그리고 주어진 비밀들(token, 기기 표, 운영자 비밀)이 나온 수
export function findSecrets(text, secrets) {
  const s = String(text);
  const v4 = (s.match(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g) ?? []).length;
  const v6 = (s.match(/::ffff:|(?<![0-9a-f:])::1(?![0-9a-f:])|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){5,7}\b/gi) ?? []).length;
  let given = 0;
  for (const x of secrets) if (x && x.length >= 8) given += s.split(x).length - 1;
  return { v4, v6, given };
}
