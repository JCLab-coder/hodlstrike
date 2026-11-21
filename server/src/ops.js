// 운영 (기획서 5-10): 상태 화면, 오류 기록, 신고 기록. 운영자만 연다.
//  - /ops 는 비밀 칸 하나뿐인 빈 틀 (opspage.js). 숫자는 /ops/status 가 머리글 x-ops-key 에 운영자 비밀을 받았을 때만 준다. 비밀이 없거나
//    틀리면 없는 길과 똑같이 404 빈 몸. 주소에 실은 비밀(?key=)은 받지 않는다 (nginx 기록에 남는다).
//  - 운영자 비밀은 서버 기계의 저장소 밖 파일 (HODL_OPS_KEY_FILE, 배포가 처음 한 번 만든다) 에만 있다. 없으면 상태 화면은 닫힌다 (모두 404).
//  - 상태의 접속자 수, 방 수, 봇 수는 서버가 1초마다 만드는 기록 한 줄 (--stats 파일에 쓰는 그 줄) 그대로다 (main.js 가 second 로 넣는다).
//  - 상태, 기록, 응답 어디에도 IP, token, 기기 표, 운영자 비밀을 싣지 않는다. 신고는 닉네임과 방 이름, 까닭, 채팅 줄만.
//  - 신고 기록 파일 (HODL_REPORTS_FILE): 한 줄에 신고 하나 (JSON). 판 넘기기 배포의 두 판이 함께 덧붙여 쓴다. 켜질 때 마지막 REPORTS_SHOWN 건을 읽는다.

import { createHash, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";

import { PROTOCOL } from "../../shared/net/protocol.js";
import { OPS_PAGE } from "./opspage.js";

const ERRORS_SHOWN = 100; // 오류 기록의 마지막 줄 수
const REPORTS_SHOWN = 200; // 상태에 싣는 신고 수 (마지막부터)
const TEN_MIN = 600; // 지난 10분 (1초 기록 수)
const OVER_MS = 1000 / 30; // 33ms: 서버 틱 사이의 금 (기획서 3-11)

// 하네스의 일부러 틀린 판 (harness/opsbad.mjs, node --import 로만 들어온다. 배포에는 그 파일이 없다)
export const opsBad = () => globalThis[Symbol.for("hodlstrike.harness.opsBad")] ?? new Set();

const digest = (s) => createHash("sha256").update(String(s)).digest();

// 배포 판 이름: 판 폴더 (/opt/hodlstrike/releases/<시각>-<커밋>) 의 이름. 작업 폴더에서 돌면 '개발'
function releaseName() {
  try {
    const name = basename(realpathSync(process.cwd()));
    if (/^\d{8}T\d{6}-[0-9a-f]{4,}/.test(name)) return name;
  } catch {}
  return "개발";
}

export function createOps({ keyFile = null, reportsFile = null } = {}) {
  let key = null;
  try {
    if (keyFile) key = readFileSync(keyFile, "utf8").trim();
  } catch {}
  if (key && key.length < 32) key = null;
  const bad = opsBad();
  if (bad.size) console.error(`경고: 하네스의 운영 틀린 판이 켜져 있다 (harness/opsbad.mjs: ${[...bad].join(", ")}). 시험에서만 쓴다`);
  const ops = {
    bad,
    started: performance.now(),
    release: releaseName(),
    errors: { counts: {}, recent: [] },
    counts: { masked: 0, flood: 0, kicks: 0, busy: 0, cut: 0 },
    last: null, // 지난 1초 기록 (main.js 가 넣는다)
    over: [], // 지난 10분의 1초마다 33ms 를 넘었는가
    overTotal: 0,
    seconds: 0,
    reports: { total: 0, recent: [] },
    reportsFile,
    lobby: null,
  };
  // 켜질 때 신고 기록 파일의 마지막 것들
  if (reportsFile && existsSync(reportsFile)) {
    try {
      const lines = readFileSync(reportsFile, "utf8").split("\n").filter(Boolean);
      ops.reports.total = lines.length;
      for (const l of lines.slice(-REPORTS_SHOWN)) {
        try {
          ops.reports.recent.push(JSON.parse(l));
        } catch {}
      }
    } catch {}
  }

  // 오류 하나 (kind: 기획서 5-10 의 오류 종류). room: 방 이름 (있으면). 벽시계 시각은 운영자가 읽는 때일 뿐 규칙 시간이 아니다
  ops.error = (kind, room = null) => {
    if (bad.has("droperror") && kind === "protocol") return;
    ops.errors.counts[kind] = (ops.errors.counts[kind] ?? 0) + 1;
    ops.errors.recent.push({ at: Date.now(), kind, ...(room ? { room } : {}) });
    if (ops.errors.recent.length > ERRORS_SHOWN) ops.errors.recent.shift();
  };
  ops.count = (name, n = 1) => (ops.counts[name] = (ops.counts[name] ?? 0) + n);

  // 1초 기록 (main.js): rec 은 --stats 파일에 쓰는 그 줄. 방 표도 같은 때에 만든다
  ops.second = (rec, roomList) => {
    ops.last = { at: rec.at, people: rec.people ?? 0, rooms: Object.keys(rec.rooms ?? {}).length, bots: rec.bots ?? 0, max: rec.max, work99: rec.work99, roomList };
    const over = rec.n > 0 && rec.max > OVER_MS;
    ops.over.push(over);
    if (ops.over.length > TEN_MIN) ops.over.shift();
    if (over) ops.overTotal += 1;
    ops.seconds += 1;
  };

  // 신고 하나를 기록 파일과 상태에. 돌려주는 것: 남겼는가
  ops.report = (entry) => {
    const line = { at: Date.now(), ...entry };
    if (!bad.has("dropreport") && ops.reportsFile) {
      try {
        appendFileSync(ops.reportsFile, `${JSON.stringify(line)}\n`);
      } catch {
        ops.error("reportsave");
        return false;
      }
    }
    ops.reports.total += 1;
    ops.reports.recent.push(line);
    if (ops.reports.recent.length > REPORTS_SHOWN) ops.reports.recent.shift();
    return true;
  };

  const keyOk = (given) => {
    if (bad.has("nokey")) return true;
    if (!key || typeof given !== "string" || !given) return false;
    return timingSafeEqual(digest(given), digest(key));
  };

  // 상태 (비밀을 확인한 뒤에만 부른다)
  ops.status = ({ live, admit }) => {
    const l = ops.last ?? { at: null, people: 0, rooms: 0, bots: 0, max: 0, work99: 0, roomList: [] };
    const counts = bad.has("live") && live ? live() : { people: l.people, rooms: l.rooms, bots: l.bots };
    return {
      at: l.at,
      release: ops.release,
      node: process.version,
      protocol: PROTOCOL,
      upSeconds: Math.round((performance.now() - ops.started) / 1000),
      ...counts,
      roomList: bad.has("leak") && ops.lobby ? l.roomList.map((r) => ({ ...r, tokens: [...(ops.lobby.rooms.get(r.name)?.seats.values() ?? [])].map((s) => s.token) })) : l.roomList,
      tick: { maxGap: round(l.max), work99: round(l.work99), over33Last10m: ops.over.filter(Boolean).length, over33Total: ops.overTotal, seconds: ops.seconds },
      admit: admit ? admit() : { on: false },
      errors: ops.errors,
      chat: { masked: ops.counts.masked, flood: ops.counts.flood },
      kicks: ops.counts.kicks,
      reports: ops.reports,
    };
  };

  // HTTP (main.js 가 모든 요청을 먼저 여기로). 돌려주는 것: 이 길을 맡았는가 (false 면 main.js 가 하던 대로)
  ops.handle = (req, res, { live, admit }) => {
    let path;
    try {
      path = new URL(req.url, "http://x").pathname;
    } catch {
      return false;
    }
    if (path !== "/ops" && path !== "/ops/" && path !== "/ops/status") return false;
    const notFound = () => (res.writeHead(404), res.end(), true);
    if (!key && !bad.has("nokey")) return notFound(); // 비밀 파일이 없으면 상태 화면은 닫힌다
    if (req.method !== "GET") return notFound();
    if (path === "/ops/status") {
      const given = req.headers["x-ops-key"];
      if (!keyOk(given)) {
        if (given) ops.error("opskey");
        return notFound();
      }
      const body = JSON.stringify(ops.status({ live, admit }));
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" });
      res.end(body);
      return true;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer" });
    res.end(OPS_PAGE);
    return true;
  };
  return ops;
}

const round = (v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v);
