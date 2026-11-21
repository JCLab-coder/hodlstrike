// 서울 게임 서버의 상태 화면 (기획서 5-10, docs/하네스.md 58장). 배포 뒤에 돌리는 가벼운 판 (운영 서버를 무겁게 하지 않는다).
//  1) 비밀 없이 연 요청 16가지 (opsscene.mjs 와 같은 꼴, https 앞단 nginx 를 거쳐) 에 보인 상태 값 0. 비밀로 연 요청은 상태를 받는다
//  2) 상태의 판 이름이 지금 판, Node 판이 서비스의 판, 문턱이 켜짐
//  3) 30초 동안 1초마다 물은 상태의 접속자 수, 방 수, 봇 수가 서버의 1초 기록 (ssh 로 받은 stats.jsonl 의 같은 시각 줄) 과 다른 초 0
//  4) 일부러 낸 오류 하나 (규약 판이 다른 hello) 가 10초 안에 상태의 오류 기록에
//  5) 상태 응답, 서버 1초 기록의 마지막 줄들, 신고 기록에 IP 꼴 0, 운영자 비밀 0 (받은 것은 메모리에서만 견주고 찍지 않는다)
// 운영자 비밀은 harness/opskey.mjs 가 ssh 로 받아 메모리에만 둔다. 주소는 찍지 않는다 (remote.mask).
//
//   cd harness && node opsseoul.mjs

import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import * as remote from "../server/deploy/remote.mjs";
import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { opsKey } from "./opskey.mjs";
import { findSecrets, opsGet, person, until, wait } from "./opslib.mjs";

const GOLD = { leak: 0, diff: 0, reads: 30, errorMs: 10_000, secrets: 0 };
const out = makeOutDir("opsseoul");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: remote.mask(String(value)), gold: String(gold), ok: !!ok });
const record = { gold: GOLD };
const base = remote.SITE;
const wsUrl = remote.gameUrl();
try {
  const key = await opsKey(remote);
  if (!key) throw new Error("서버에 운영자 비밀이 없다");
  const st = async () => (await opsGet(base, "/ops/status", { "x-ops-key": key })).json;
  // 1)
  const authed = await opsGet(base, "/ops/status", { "x-ops-key": key });
  const marks = new Set();
  if (authed.json) {
    for (const k of Object.keys(authed.json)) if (k.length >= 4) marks.add(`"${k}":`);
    for (const r of authed.json.roomList ?? []) marks.add(r.name);
    marks.add(authed.json.release);
  }
  const wrong = key.slice(0, -1) + (key.endsWith("0") ? "1" : "0");
  const tries = [
    ["비밀 없이", "/ops/status", {}], ["틀린 비밀", "/ops/status", { "x-ops-key": wrong }], ["빈 비밀", "/ops/status", { "x-ops-key": "" }],
    ["비밀 앞 절반", "/ops/status", { "x-ops-key": key.slice(0, 32) }], ["주소에 실은 비밀", `/ops/status?key=${key}`, {}], ["Authorization 머리글", "/ops/status", { authorization: `Bearer ${key}` }],
    ["쿠키", "/ops/status", { cookie: `ops=${key}` }], ["끝에 빗금", "/ops/status/", {}], ["큰 글자 길", "/OPS/STATUS", {}], ["두 겹 빗금", "//ops/status", {}],
    ["점 길", "/ops/./status", {}], ["인코딩한 길", "/ops%2Fstatus", {}], ["상태 페이지 틀", "/ops", {}], ["상태 페이지 틀 빗금", "/ops/", {}],
    ["POST", "/ops/status", {}, "POST"], ["HEAD", "/ops/status", {}, "HEAD"],
  ];
  let leak = 0;
  const seen = [];
  for (const [name, path, headers, method] of tries) {
    const r = await opsGet(base, path, headers, method);
    const hit = [...marks].filter((m) => r.body.includes(m)).length;
    leak += hit;
    seen.push({ name, code: r.code, bytes: r.body.length, shown: hit });
  }
  record.noSecret = seen;
  row("비밀로 연 요청이 상태를 받음", authed.json ? `받음 (방 ${authed.json.rooms}, 접속자 ${authed.json.people}, 봇 ${authed.json.bots})` : `못 받음 (${authed.code})`, "받음", !!authed.json);
  row(`비밀 없이 연 요청 ${tries.length}가지에 보인 상태 값 (https 앞단을 거쳐)`, leak, GOLD.leak, authed.json && leak === GOLD.leak);
  // 2)
  const cur = await remote.ssh("basename $(readlink -f /opt/hodlstrike/current)", { quiet: true });
  const rel = cur.out.trim();
  const s0 = authed.json ?? {};
  record.release = { status: s0.release, current: rel, node: s0.node, admit: s0.admit?.on };
  row("상태의 판 이름이 지금 판", `${s0.release} (current ${rel})`, "같다", s0.release && s0.release === rel);
  row("상태의 Node 판과 문턱", `${s0.node}, 문턱 ${s0.admit?.on ? "켜짐" : "꺼짐"} (짐 ${s0.admit?.load} / ${s0.admit?.limit}, busy ${s0.admit?.busy}, 33ms 넘은 1초 지난 10분 ${s0.tick?.over33Last10m}, 켜진 뒤 ${s0.tick?.over33Total} / ${s0.tick?.seconds})`, "v26.13.1, 켜짐", s0.node === "v26.13.1" && s0.admit?.on);
  // 3)
  const reads = [];
  for (let i = 0; i < GOLD.reads; i++) {
    const s = await st();
    if (s) reads.push({ at: s.at, people: s.people, rooms: s.rooms, bots: s.bots });
    await wait(1000);
  }
  await wait(1500);
  const tail = await remote.ssh("tail -n 200 /var/lib/hodlstrike/stats.jsonl", { quiet: true });
  const stats = new Map();
  for (const l of tail.out.split("\n")) {
    try {
      const j = JSON.parse(l);
      if (j.t === "tick") stats.set(j.at, j);
    } catch {}
  }
  let diff = 0;
  let compared = 0;
  for (const r of new Map(reads.map((r) => [r.at, r])).values()) {
    const s = stats.get(r.at);
    if (!s) continue;
    compared += 1;
    if (s.people !== r.people || Object.keys(s.rooms).length !== r.rooms || (s.bots ?? 0) !== r.bots) diff += 1;
  }
  record.compare = { reads: reads.length, compared, diff };
  row("30초 동안 상태의 접속자, 방, 봇 수가 서버 1초 기록과 다른 초", `${diff} / ${compared}초`, GOLD.diff, compared >= 25 && diff === GOLD.diff);
  // 4)
  const before = (await st())?.errors?.counts?.protocol ?? 0;
  const t0 = Date.now();
  const p = person(wsUrl, { name: "옛판시험", protocol: 1, where: { create: true } });
  const ok = await until(async () => ((await st())?.errors?.counts?.protocol ?? 0) > before, GOLD.errorMs, 500);
  const ms = Date.now() - t0;
  p.close();
  row("일부러 낸 오류 (규약 판이 다름) 가 상태의 오류 기록에 뜨기까지", ok ? `${ms}ms` : "안 뜸", `${GOLD.errorMs}ms 이하`, ok && ms <= GOLD.errorMs);
  // 5)
  const last = await opsGet(base, "/ops/status", { "x-ops-key": key });
  const reps = await remote.ssh("tail -n 500 /var/lib/hodlstrike/reports.jsonl 2>/dev/null", { quiet: true });
  let total = 0;
  const found = {};
  for (const [name, text] of Object.entries({ "상태 응답": last.body, "서버 1초 기록 (마지막 200줄)": tail.out, "신고 기록 (마지막 500줄)": reps.out })) {
    const f = findSecrets(text, [key]);
    found[name] = f;
    total += f.v4 + f.v6 + f.given;
  }
  // remote.ssh 의 출력은 이미 주소를 [가림] 으로 바꾼다: 가린 자국도 센다 (그 자리에 주소가 있었다는 뜻)
  const maskedMarks = (tail.out.match(/\[가림\]/g) ?? []).length + (reps.out.match(/\[가림\]/g) ?? []).length;
  record.secretScan = { found, maskedMarks };
  row("상태 응답과 서버 기록의 IP 꼴, 운영자 비밀", `${total + maskedMarks}`, GOLD.secrets, total + maskedMarks === GOLD.secrets);
} catch (e) {
  row("검사가 끝까지 돌았다", String(e.message ?? e), "끝까지", false);
}
record.rows = rows;
writeFileSync(join(out, "결과.json"), remote.mask(JSON.stringify(record, null, 1)));
console.log(table(["줄", "값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`결과: ${relative(ROOT, join(out, "결과.json"))}`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
