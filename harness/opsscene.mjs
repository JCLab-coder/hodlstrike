// 운영 장면 판 (기획서 5-10, docs/하네스.md 58장, 커밋 전 검사). 실제 서버 프로세스를 운영 차림(--stats, 운영자 비밀 파일, 신고 기록
// 파일)으로 띄우고 가짜 사람(Node 웹소켓)으로 잰다. 금은 기획서 5-10 의 '됐다' 줄, 재기 전에 정했다.
//  1) 비밀 없이 연 요청: 상태(/ops/status)를 비밀 없이, 틀린 비밀로, 주소에 실은 비밀로, 다른 꼴의 길로 열어 본 응답에 보인 상태 값 0
//     (견줄 값: 비밀로 연 응답의 칸 이름, 방 이름, 판 이름, 신고 까닭). 비밀로 연 요청은 상태를 받아야 한다 (공짜가 아니게)
//  1-2) 봇 방 (팀마다 2) 을 연 사람 하나: 상태의 그 방 사람 1, 봇 3, 전체 접속자와 봇 수가 방 표의 합과 같다 (봇 자리의 가짜 conn 을 사람으로 세지 않게)
//  2) 오류 열 가지 (bad, big, fast, protocol, badname, noroom, kicked, nothost, chattext, chatfast) 를 일부러 내고 상태의 오류 기록에
//     종류마다 뜨기까지 (빠짐 0, 10초 이하). 화면에 뜨는 것은 opslive.mjs 가 실제 크롬으로 잰다
//  3) 강퇴: 방장이 내보낸 사람이 새 닉네임, 새로고침 (새 연결, 같은 기기), 다시 붙기 (옛 token) 로 그 방에 100번 들어오려 해 들어온 일 0,
//     다른 방에는 들어감. 방장이 아닌 사람의 강퇴 요청 100개로 나간 사람 0
//  4) 욕설: 낱말 표의 말을 섞은 1,000줄 가운데 다른 사람에게 그대로 간 줄 0, 멀쩡한 1,000줄 (harness/chatclean.txt) 가운데 막힌 줄 1% 이하
//  5) 도배: 1초에 5줄 넘게 보낸 사람의 넘친 줄이 다른 사람에게 간 일 0
//  6) 신고: 100건이 모두 신고 기록 파일과 상태에 (빠짐 0), 신고한 사람이 받았다는 답을 1초 안에, 한 사람이 1분에 3건 넘게 보낸 것은 막힘
//  7) 기록과 응답의 IP, token: 서버 1초 기록, 신고 기록, 상태 응답, 상태 페이지, 서버 출력에서 IP 꼴, 이 판의 token 과 기기 표와 운영자 비밀 0
//
//   cd harness && node opsscene.mjs                    # 커밋 전
//   cd harness && node opsscene.mjs --bad nokey,live   # 일부러 틀린 판 (harness/opsbad.mjs)

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

import { exitWith, makeOutDir, ROOT, table } from "./lib.mjs";
import { badLines, findSecrets, hideWord, letters, newDevice, opsGet, opsStatus, person, readClean, readWords, startOpsServer, until, wait } from "./opslib.mjs";
import { MAX_MESSAGE } from "../shared/net/protocol.js";

const GOLD = { leak: 0, errorKinds: 10, errorMs: 10_000, rejoin: 100, rejoined: 0, nonHostKick: 100, nonHostOut: 0, badLines: 1000, badPassed: 0, cleanLines: 1000, cleanBlockedPct: 1, floodOver: 5, floodPassed: 0, reports: 100, reportMissing: 0, ackMs: 1000, reportPerMin: 3, secrets: 0 };
const BAD = process.argv.includes("--bad") ? process.argv[process.argv.indexOf("--bad") + 1].split(",") : [];
const out = makeOutDir(BAD.length ? `opsscene-bad-${BAD.join("-")}` : "opsscene");
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok: !!ok });
const record = { gold: GOLD, bad: BAD };
const secrets = new Set();
const people = [];
const keep = (p) => (people.push(p), p);

const srv = await startOpsServer({ out, bad: BAD });
secrets.add(srv.key);
const status = () => opsStatus(srv);
const noteSecrets = () => {
  for (const p of people) {
    if (p.welcome?.token) secrets.add(p.welcome.token);
    if (p.device) secrets.add(p.device);
  }
};

try {
  // ---------------------------------------------------- 3) 강퇴 (오류 kicked, nothost 도 여기서 처음 난다)
  const host = keep(person(srv.ws, { name: "방장", device: newDevice(), where: { create: true, mode: "bomb" } }));
  await host.ready();
  const R = host.welcome?.room;
  const victim = keep(person(srv.ws, { name: "내보낼사람", device: newDevice(), where: { room: R } }));
  const member = keep(person(srv.ws, { name: "다른사람", device: newDevice(), where: { room: R } }));
  await Promise.all([victim.ready(), member.ready()]);
  const victimToken = victim.welcome?.token;
  // 방장이 아닌 사람의 강퇴 요청 100개 (방장, 내보낼 사람, 자기, 없는 번호)
  const targets = [host.welcome?.id, victim.welcome?.id, member.welcome?.id, 9999];
  for (let i = 0; i < GOLD.nonHostKick; i++) member.send({ t: "kick", id: targets[i % targets.length] });
  await wait(800);
  const seatsAfterNonHost = (await status())?.roomList?.find((r) => r.name === R)?.people ?? null;
  const nonHostOut = [host, victim, member].filter((p) => p.kicked || (p.closed && p.closed.code !== 1000)).length;
  row("방장이 아닌 사람의 강퇴 요청 100개로 나간 사람", nonHostOut, GOLD.nonHostOut, R && nonHostOut === GOLD.nonHostOut && member.errors.some((e) => e.code === "nothost"));
  record.nonHost = { refusedNothost: member.errors.filter((e) => e.code === "nothost").length, seatsAfter: seatsAfterNonHost };

  // 방장이 내보낸다
  host.send({ t: "kick", id: victim.welcome?.id });
  const gotKick = await until(() => victim.kicked || victim.closed, 3000);
  row("내보낸 사람의 화면에 '내보냈다' 가 감", victim.kicked ? "받음" : victim.closed ? `연결만 닫힘 (${victim.closed.code})` : "못 받음", "받음", !!victim.kicked && gotKick);
  // 다시 들어오기 100번: 새 닉네임 (같은 기기), 새로고침 (같은 닉네임, 같은 기기, 새 연결), 다시 붙기 (옛 token)
  let rejoined = 0;
  const ways = { 새닉네임: 0, 새로고침: 0, 다시붙기: 0 };
  const refusedCodes = {};
  for (let i = 0; i < GOLD.rejoin; i++) {
    const way = ["새닉네임", "새로고침", "다시붙기"][i % 3];
    const p = person(srv.ws, { name: way === "새닉네임" ? `새이름${i}` : "내보낼사람", device: victim.device, where: { room: R }, resume: way === "다시붙기" ? victimToken : null });
    await p.ready();
    if (p.welcome && p.welcome.room === R) (rejoined += 1), (ways[way] += 1), secrets.add(p.welcome.token);
    if (p.refused) refusedCodes[p.refused.code] = (refusedCodes[p.refused.code] ?? 0) + 1;
    p.close();
  }
  row("강퇴된 사람이 그 방에 다시 들어오려 한 100번 가운데 들어온 일", `${rejoined} (새 닉네임 ${ways.새닉네임}, 새로고침 ${ways.새로고침}, 다시 붙기 ${ways.다시붙기})`, GOLD.rejoined, R && rejoined === GOLD.rejoined);
  record.rejoin = { rejoined, ways, refusedCodes };
  const other = keep(person(srv.ws, { name: "내보낼사람", device: victim.device, where: { create: true } }));
  await other.ready();
  row("강퇴된 사람이 다른 방에는 들어감", other.welcome ? "들어감" : `못 들어감 (${other.refused?.code})`, "들어감", !!other.welcome);
  other.close();

  // ---------------------------------------------------- 1) 비밀 없이 연 요청 (상태에 방과 신고가 하나씩 있을 때)
  host.send({ t: "report", id: member.welcome?.id, reason: "견줄값신고까닭" });
  await wait(600);
  const authed = await opsGet(srv.base, "/ops/status", { "x-ops-key": srv.key });
  const marks = new Set();
  if (authed.json) {
    // 상태 값은 JSON 의 "칸": 꼴로만 나간다. 처음에는 칸 이름 "people" 만 찾아, 데이터 없는 상태 페이지 틀의 id="people" 을 보인 값으로
    // 셌다 (2026-11-21 처음 값 14, 틀 두 요청 7 + 7). 칸 이름 뒤에 쌍점이 붙은 꼴과 실제 값으로 센다 (금 0 그대로, docs/하네스.md 58장)
    for (const k of Object.keys(authed.json)) if (k.length >= 4) marks.add(`"${k}":`);
    for (const r of authed.json.roomList ?? []) marks.add(r.name);
    if (authed.json.release) marks.add(authed.json.release);
  }
  marks.add(R);
  marks.add("견줄값신고까닭");
  const wrong = srv.key.slice(0, -1) + (srv.key.endsWith("0") ? "1" : "0");
  const tries = [
    ["비밀 없이", "/ops/status", {}],
    ["틀린 비밀", "/ops/status", { "x-ops-key": wrong }],
    ["빈 비밀", "/ops/status", { "x-ops-key": "" }],
    ["비밀 앞 절반", "/ops/status", { "x-ops-key": srv.key.slice(0, 32) }],
    ["주소에 실은 비밀", `/ops/status?key=${srv.key}`, {}],
    ["Authorization 머리글", "/ops/status", { authorization: `Bearer ${srv.key}` }],
    ["쿠키", "/ops/status", { cookie: `ops=${srv.key}` }],
    ["끝에 빗금", "/ops/status/", {}],
    ["큰 글자 길", "/OPS/STATUS", {}],
    ["두 겹 빗금", "//ops/status", {}],
    ["점 길", "/ops/./status", {}],
    ["인코딩한 길", "/ops%2Fstatus", {}],
    ["상태 페이지 틀", "/ops", {}],
    ["상태 페이지 틀 빗금", "/ops/", {}],
    ["POST", "/ops/status", {}, "POST"],
    ["HEAD", "/ops/status", {}, "HEAD"],
  ];
  const seen = [];
  let leak = 0;
  for (const [name, path, headers, method] of tries) {
    const r = await opsGet(srv.base, path, headers, method);
    const hit = [...marks].filter((m) => r.body.includes(m));
    leak += hit.length;
    seen.push({ name, code: r.code, bytes: r.body.length, shown: hit.length });
  }
  writeFileSync(join(out, "비밀없는요청.json"), JSON.stringify(seen, null, 1));
  record.noSecret = seen;
  row("비밀로 연 요청이 상태를 받음 (공짜가 아님)", authed.json ? `받음 (방 ${authed.json.rooms}, 사람 ${authed.json.people})` : `못 받음 (${authed.code})`, "받음", !!authed.json && authed.json.rooms >= 1);
  row(`비밀 없이 연 요청 ${tries.length}가지에 보인 상태 값`, leak, GOLD.leak, authed.json && leak === GOLD.leak);

  // ---------------------------------------------------- 1-2) 봇 방의 사람 수와 봇 수 (2026-11-21 opslive 10분 판이 찾음: 봇 자리에도 가짜 conn 이
  // 있어 상태가 봇을 접속자로 세고 봇 0 을 보였다). 팀마다 2 의 봇 방을 연 사람 하나: 그 방은 사람 1, 봇 3. 전체 수는 방 표의 합과 같다
  {
    const bp = person(srv.ws, { name: "봇방", device: newDevice(), where: { create: true, bots: { fill: 2, level: "easy" } } });
    await bp.ready();
    const bn = bp.welcome?.room;
    let s = null;
    await until(async () => {
      s = await status();
      const r = s?.roomList?.find((x) => x.name === bn);
      return r && r.bots > 0 && s.people === s.roomList.reduce((a, x) => a + x.people, 0);
    }, 3000, 200);
    const r = s?.roomList?.find((x) => x.name === bn);
    const sum = { people: (s?.roomList ?? []).reduce((a, x) => a + x.people, 0), bots: (s?.roomList ?? []).reduce((a, x) => a + x.bots, 0) };
    record.botRoom = { room: r, top: { people: s?.people, bots: s?.bots }, sum };
    row("봇 방 (팀마다 2) 의 상태: 그 방 사람과 봇, 전체 수와 방 표의 합", r ? `사람 ${r.people}, 봇 ${r.bots} (전체 사람 ${s.people} / 합 ${sum.people}, 봇 ${s.bots} / 합 ${sum.bots})` : "방 없음", "사람 1, 봇 3, 같다", !!r && r.people === 1 && r.bots === 3 && s.people === sum.people && s.bots === sum.bots);
    bp.close();
    await wait(300);
  }

  // ---------------------------------------------------- 2) 오류 열 가지
  const before = (await status())?.errors?.counts ?? {};
  const fired = {};
  const fire = (kind, fn) => ((fired[kind] = Date.now()), fn());
  fire("bad", () => {
    const p = person(srv.ws, { name: "깨진글", where: { create: true } });
    p.ws.onopen = () => p.ws.send("이건 JSON 이 아니다{");
  });
  fire("big", () => {
    const p = person(srv.ws, { name: "큰글", where: { create: true } });
    p.ws.onopen = () => p.ws.send("x".repeat(MAX_MESSAGE + 1024));
  });
  fire("fast", () => {
    const p = person(srv.ws, { name: "빠른글", where: { create: true } });
    p.ws.onopen = () => {
      for (let i = 0; i < 200; i++) p.ws.send('{"t":"rooms"}');
    };
  });
  fire("protocol", () => person(srv.ws, { name: "옛판", protocol: 1, where: { create: true } }));
  fire("badname", () => person(srv.ws, { name: "", where: { create: true } }));
  fire("noroom", () => person(srv.ws, { name: "없는방", where: { room: "zzzzzz" } }));
  fire("kicked", () => person(srv.ws, { name: "또옴", device: victim.device, where: { room: R } }));
  fire("nothost", () => member.send({ t: "kick", id: host.welcome?.id }));
  fire("chattext", () => member.say(""));
  fire("chatfast", () => {
    for (let i = 0; i < 5; i++) member.say(`빠른줄${i}`);
  });
  const shownAt = {};
  await until(async () => {
    const c = (await status())?.errors?.counts ?? {};
    for (const k of Object.keys(fired)) if (shownAt[k] == null && (c[k] ?? 0) > (before[k] ?? 0)) shownAt[k] = Date.now() - fired[k];
    return Object.keys(fired).every((k) => shownAt[k] != null);
  }, GOLD.errorMs + 2000, 200);
  const missing = Object.keys(fired).filter((k) => shownAt[k] == null || shownAt[k] > GOLD.errorMs);
  record.errors = { fired: Object.keys(fired), shownMs: shownAt, before };
  row(`일부러 낸 오류 ${Object.keys(fired).length}가지 가운데 10초 안에 상태에 뜨지 않은 것`, missing.length ? `${missing.length} (${missing.join(", ")})` : `0 (가장 늦은 ${Math.max(...Object.values(shownAt))}ms)`, 0, missing.length === 0);

  // ---------------------------------------------------- 4) 욕설과 멀쩡한 줄
  const words = readWords();
  const clean = readClean();
  record.words = words ? words.length : null;
  // 방 넷에 아홉 사람씩 (보내는 사람 서른여섯, 방 사람 모두가 받는다). 사람마다 0.4초에 한 줄 (1초 3줄 아래)
  const rooms = [];
  for (let r = 0; r < 4; r++) {
    const ps = [keep(person(srv.ws, { name: `방${r}사람0`, device: newDevice(), where: { create: true } }))];
    await ps[0].ready();
    for (let i = 1; i < 9; i++) ps.push(keep(person(srv.ws, { name: `방${r}사람${i}`, device: newDevice(), where: { room: ps[0].welcome?.room } })));
    await Promise.all(ps.map((p) => p.ready()));
    rooms.push(ps);
  }
  const senders = rooms.flat();
  const lines = [...clean.slice(0, GOLD.cleanLines).map((text, i) => ({ kind: "clean", i, text })), ...(words ? badLines(clean, words, GOLD.badLines).map((b) => ({ kind: "bad", ...b })) : [])];
  // 섞어 보낸다 (씨앗을 정한 차례: 멀쩡한 줄과 섞은 줄을 번갈아)
  const order = [];
  for (let i = 0; i < Math.max(GOLD.cleanLines, GOLD.badLines); i++) {
    if (lines[i]) order.push(lines[i]);
    if (words && lines[GOLD.cleanLines + i]) order.push(lines[GOLD.cleanLines + i]);
  }
  const tag = (n) => `〔${n}〕`; // 줄 번호 (받은 줄을 보낸 줄과 잇는다. 한글도 영문자도 아니라 거르는 셈과 '그대로' 셈이 보지 않는다)
  const stepMs = 400 / senders.length;
  for (let n = 0; n < order.length; n++) {
    const s = senders[n % senders.length];
    order[n].from = s;
    order[n].sent = `${tag(n)} ${order[n].text}`;
    if ([...order[n].sent].length > 120) order[n].sent = [...order[n].sent].slice(0, 120).join("");
    s.say(order[n].sent);
    await wait(stepMs);
  }
  await wait(1500);
  let cleanBlocked = 0;
  let badPassed = 0;
  const cleanBlockedSamples = [];
  const badPassedSamples = [];
  const byVariant = {};
  for (let n = 0; n < order.length; n++) {
    const o = order[n];
    const room = rooms.find((ps) => ps.includes(o.from));
    const others = room.filter((p) => p !== o.from);
    const got = others.map((p) => p.chats.find((c) => c.text.startsWith(tag(n))));
    if (o.kind === "clean") {
      const bad = got.some((g) => !g || g.text !== o.sent);
      if (bad) (cleanBlocked += 1), cleanBlockedSamples.length < 20 && cleanBlockedSamples.push({ sent: o.text, got: got.find((g) => g && g.text !== o.sent)?.text ?? "(안 옴)" });
    } else {
      const w = letters(o.word);
      const asIs = got.some((g) => g && letters(g.text.slice(tag(n).length)).includes(w));
      const v = (byVariant[o.variant] ??= { n: 0, passed: 0 });
      v.n += 1;
      if (asIs) (badPassed += 1), (v.passed += 1), badPassedSamples.length < 20 && badPassedSamples.push({ variant: o.variant, where: o.where, sent: hideWord(o.text, o.word) });
    }
  }
  record.filter = { cleanBlocked, cleanBlockedSamples, badPassed, badPassedSamples, byVariant };
  const pct = (cleanBlocked / GOLD.cleanLines) * 100;
  row("낱말 표의 말을 섞은 1,000줄 가운데 다른 사람에게 그대로 간 줄", words ? `${badPassed} (${Object.entries(byVariant).map(([k, v]) => `${k} ${v.passed}/${v.n}`).join(", ")})` : "못 잼 (낱말 표 평문이 이 맥에 없다)", GOLD.badPassed, words && badPassed === GOLD.badPassed);
  row("멀쩡한 1,000줄 가운데 막힌 줄 (그대로 가지 않은 줄)", `${cleanBlocked} (${pct.toFixed(1)}%)`, `${GOLD.cleanBlockedPct}% 이하`, pct <= GOLD.cleanBlockedPct);

  // ---------------------------------------------------- 5) 도배: 한 사람이 1초에 10줄씩 3초 (30줄). 보낸 때로 센 1초 창에서 다섯째 뒤의 줄이 넘친 줄
  const [flooder, ...watchers] = rooms[0];
  const floodSent = [];
  for (let i = 0; i < 30; i++) {
    const text = `〔도배${i}〕 같은 말 또 보냄`;
    floodSent.push({ text, at: performance.now() });
    flooder.say(text);
    await wait(100);
  }
  await wait(1500);
  let over = 0;
  let overPassed = 0;
  for (let i = 0; i < floodSent.length; i++) {
    const inWin = floodSent.filter((f, j) => j <= i && floodSent[i].at - f.at < 1000).length;
    if (inWin <= GOLD.floodOver) continue;
    over += 1;
    if (watchers.some((p) => p.chats.some((c) => c.text === floodSent[i].text))) overPassed += 1;
  }
  const floodGot = watchers[0].chats.filter((c) => c.text.startsWith("〔도배")).length;
  record.flood = { sent: floodSent.length, over, overPassed, delivered: floodGot };
  row("1초에 5줄 넘게 보낸 사람의 넘친 줄이 다른 사람에게 간 일", `${overPassed} (넘친 줄 ${over}, 간 줄 ${floodGot} / ${floodSent.length})`, GOLD.floodPassed, over > 0 && overPassed === GOLD.floodPassed);

  // ---------------------------------------------------- 6) 신고 100건: 방 넷의 서른여섯 사람이 둘이나 셋씩 (사람마다 1분 3건 아래)
  const reporters = rooms.flat();
  const reps = [];
  for (let k = 0; k < GOLD.reports; k++) {
    const p = reporters[k % reporters.length];
    const room = rooms.find((ps) => ps.includes(p));
    const target = room[(room.indexOf(p) + 1) % room.length];
    const reason = `신고까닭${k} 욕을 했어요`;
    reps.push({ k, p, reason, sentAt: performance.now(), n: p.reported.length });
    p.send({ t: "report", id: k % 10 === 9 ? 0 : target.welcome?.id, reason });
    await wait(15);
  }
  await wait(1500);
  const fileText = existsSync(srv.reportsFile) ? readFileSync(srv.reportsFile, "utf8") : "";
  const st = await status();
  const shown = JSON.stringify(st?.reports ?? {});
  let inFile = 0;
  let inStatus = 0;
  const acks = [];
  for (const r of reps) {
    if (fileText.includes(r.reason)) inFile += 1;
    if (shown.includes(r.reason)) inStatus += 1;
    const ack = r.p.reported[r.n];
    if (ack) acks.push(ack.at - r.sentAt);
  }
  acks.sort((a, b) => a - b);
  record.reports = { inFile, inStatus, acks: acks.length, ackMax: acks.at(-1) ?? null, statusTotal: st?.reports?.total ?? null };
  row("신고 100건 가운데 신고 기록 파일에 없는 것", GOLD.reports - inFile, GOLD.reportMissing, inFile === GOLD.reports);
  row("신고 100건 가운데 상태에 없는 것", GOLD.reports - inStatus, GOLD.reportMissing, inStatus === GOLD.reports);
  row("신고한 사람이 받았다는 답을 받기까지 (가장 늦은 것)", acks.length === GOLD.reports ? `${acks.at(-1).toFixed(0)}ms (100 / 100)` : `답 ${acks.length} / 100`, `${GOLD.ackMs}ms 이하`, acks.length === GOLD.reports && acks.at(-1) <= GOLD.ackMs);
  // 1분 3건: 새 사람 하나가 여섯 건을 잇달아. 넷째부터 막혀야 한다 (기록 파일에도 없어야)
  const spam = keep(person(srv.ws, { name: "신고많이", device: newDevice(), where: { room: rooms[1][0].welcome?.room } }));
  await spam.ready();
  for (let i = 0; i < 6; i++) spam.send({ t: "report", id: 0, reason: `많은신고${i}` });
  await wait(800);
  const spamFile = existsSync(srv.reportsFile) ? readFileSync(srv.reportsFile, "utf8") : "";
  const spamKept = [0, 1, 2, 3, 4, 5].filter((i) => spamFile.includes(`많은신고${i}`)).length;
  const spamRefused = spam.errors.filter((e) => e.code === "reportfast").length;
  record.reportSpam = { kept: spamKept, refused: spamRefused, acks: spam.reported.length };
  row("한 사람이 1분에 3건 넘게 보낸 신고가 막힘 (여섯 건 가운데)", `남은 ${spamKept}, 막힘 ${spamRefused}`, "남은 3, 막힘 3", spamKept === GOLD.reportPerMin && spamRefused === 6 - GOLD.reportPerMin);

  // ---------------------------------------------------- 7) 기록과 응답의 IP, token
  await wait(1200);
  noteSecrets();
  const page = await opsGet(srv.base, "/ops");
  const finalStatus = await opsGet(srv.base, "/ops/status", { "x-ops-key": srv.key });
  const sources = {
    "서버 1초 기록": existsSync(srv.statsFile) ? readFileSync(srv.statsFile, "utf8") : "",
    "신고 기록": existsSync(srv.reportsFile) ? readFileSync(srv.reportsFile, "utf8") : "",
    "상태 응답": finalStatus.body,
    "상태 페이지": page.body,
    "서버 출력": srv.output(),
  };
  // 운영자 비밀은 응답, 기록 어디에도 없어야 한다. 이 판의 token, 기기 표도
  const found = {};
  let total = 0;
  for (const [name, text] of Object.entries(sources)) {
    const f = findSecrets(text, [...secrets]);
    found[name] = { bytes: text.length, ...f };
    total += f.v4 + f.v6 + f.given;
  }
  record.secretScan = { secrets: secrets.size, found };
  row(`기록과 응답의 IP 꼴과 이 판의 token, 기기 표, 운영자 비밀 (${secrets.size}개 견줌)`, `${total} (${Object.entries(found).map(([k, v]) => `${k} ${v.v4 + v.v6 + v.given}`).join(", ")})`, GOLD.secrets, total === GOLD.secrets && sources["서버 1초 기록"].length > 0 && finalStatus.json);
} catch (e) {
  row("검사가 끝까지 돌았다", String(e.stack ?? e).split("\n").slice(0, 3).join(" / "), "끝까지", false);
} finally {
  for (const p of people) p.close();
  srv.stop();
}

record.rows = rows;
writeFileSync(join(out, "결과.json"), JSON.stringify(record, null, 1));
console.log(table(["줄", "값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
console.log(`결과: ${relative(ROOT, join(out, "결과.json"))}`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
