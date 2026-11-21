// 상태 화면의 틀 (기획서 5-10, server/src/ops.js). 숫자는 들어 있지 않다: 운영자 비밀을 넣으면 1초마다 /ops/status 를 머리글로 물어 그린다.
// 비밀은 그 창의 sessionStorage 에만 둔다 (창을 닫으면 사라진다). 글자는 모두 textContent 로 넣는다 (닉네임, 신고 까닭, 채팅 줄).
// 바깥 파일을 부르지 않는다 (글꼴, 스크립트 모두 이 안에).

export const OPS_PAGE = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>호들스트라이크 운영</title>
<style>
:root { --bg: #101310; --panel: #1a1f1a; --line: #2f3a2f; --text: #d8e2c8; --dim: #8b977c; --warn: #f0b45a; --bad: #ff6b5a; --ok: #8fd17a; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.45 ui-monospace, Menlo, Consolas, monospace; }
header { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: baseline; padding: 12px 16px; border-bottom: 1px solid var(--line); background: #0b0e0b; }
header h1 { margin: 0; font-size: 18px; color: var(--warn); }
header span { color: var(--dim); }
header b { color: var(--text); font-weight: 600; }
main { padding: 12px 16px 40px; display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
section { background: var(--panel); border: 1px solid var(--line); padding: 10px 12px; min-width: 0; }
section.wide { grid-column: 1 / -1; }
h2 { margin: 0 0 8px; font-size: 13px; color: var(--dim); font-weight: 600; }
.big { display: flex; gap: 22px; }
.big div { display: flex; flex-direction: column; }
.big b { font-size: 34px; line-height: 1.1; }
.big span { color: var(--dim); }
dl { display: grid; grid-template-columns: auto 1fr; gap: 2px 12px; margin: 0; }
dt { color: var(--dim); }
dd { margin: 0; text-align: right; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 2px 6px 2px 0; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; }
th { color: var(--dim); font-weight: 600; }
.scroll { max-height: 340px; overflow: auto; }
.warn { color: var(--warn); }
.bad { color: var(--bad); }
.dim { color: var(--dim); }
#gate { max-width: 420px; margin: 18vh auto 0; padding: 0 16px; }
#gate input { width: 100%; padding: 8px; font: inherit; background: #000; color: var(--text); border: 1px solid var(--line); }
#gate button { margin-top: 8px; padding: 6px 14px; font: inherit; }
#gate p { color: var(--dim); }
</style>
</head>
<body>
<div id="gate">
  <h1 style="color:var(--warn);font-size:18px">호들스트라이크 운영</h1>
  <p>운영자 비밀을 넣으면 서버 상태를 봅니다. 비밀은 이 창에만 남습니다.</p>
  <form id="key-form"><input id="key" type="password" autocomplete="off" spellcheck="false" placeholder="운영자 비밀"><button>열기</button></form>
  <p id="gate-msg"></p>
</div>
<div id="view" hidden>
<header>
  <h1>호들스트라이크 운영</h1>
  <span>기록 시각 <b id="at"></b></span>
  <span>판 <b id="release"></b></span>
  <span>Node <b id="node"></b></span>
  <span>규약 <b id="protocol"></b></span>
  <span>켜진 지 <b id="up"></b></span>
  <span id="stale" class="bad" hidden>기록이 멈췄습니다</span>
</header>
<main>
  <section>
    <h2>지금 (서버 1초 기록)</h2>
    <div class="big"><div><b id="people"></b><span>접속자</span></div><div><b id="rooms"></b><span>방</span></div><div><b id="bots"></b><span>봇</span></div></div>
  </section>
  <section>
    <h2>서버 틱</h2>
    <dl>
      <dt>지난 1초 가장 긴 틱 사이</dt><dd><span id="tick-max"></span> ms</dd>
      <dt>지난 1초 틱 일 99번째</dt><dd><span id="tick-work"></span> ms</dd>
      <dt>33ms 넘은 1초 (지난 10분)</dt><dd id="over10"></dd>
      <dt>33ms 넘은 1초 (켜진 뒤)</dt><dd><span id="over-total"></span> / <span id="seconds"></span></dd>
    </dl>
  </section>
  <section>
    <h2>방을 받는 문턱</h2>
    <dl>
      <dt>지금 짐 (상한)</dt><dd><span id="admit-load"></span> (<span id="admit-limit"></span>)</dd>
      <dt>셈한 짐, 잰 CPU</dt><dd><span id="admit-seat"></span>, <span id="admit-cpu"></span></dd>
      <dt>틱 일 가운데값 (지난 5초)</dt><dd><span id="admit-work"></span> ms</dd>
      <dt>busy 로 거절한 방</dt><dd id="busy"></dd>
      <dt>봇을 줄여 연 방</dt><dd id="cut"></dd>
    </dl>
  </section>
  <section>
    <h2>채팅과 강퇴</h2>
    <dl>
      <dt>낱말을 가린 줄</dt><dd id="masked"></dd>
      <dt>도배로 거절한 줄</dt><dd id="flood"></dd>
      <dt>방장이 내보낸 사람</dt><dd id="kicks"></dd>
    </dl>
  </section>
  <section class="wide">
    <h2>방</h2>
    <div class="scroll"><table><thead><tr><th>방</th><th>판</th><th>사람</th><th>봇</th><th>라운드</th></tr></thead><tbody id="room-rows"></tbody></table></div>
  </section>
  <section class="wide">
    <h2>오류 기록 (켜진 뒤 종류마다 수, 마지막 100줄)</h2>
    <p id="error-counts"></p>
    <div class="scroll"><table><thead><tr><th>시각</th><th>종류</th><th>방</th></tr></thead><tbody id="error-rows"></tbody></table></div>
  </section>
  <section class="wide">
    <h2>신고 (모두 <span id="report-total"></span>건, 마지막부터)</h2>
    <div class="scroll"><table><thead><tr><th>시각</th><th>방</th><th>신고한 사람</th><th>받은 사람</th><th>까닭</th><th>받은 사람의 마지막 채팅</th></tr></thead><tbody id="report-rows"></tbody></table></div>
  </section>
</main>
</div>
<script>
const KINDS = { bad: "읽지 못하는 메시지", big: "16KB 넘는 메시지", fast: "1초에 너무 많은 메시지", protocol: "규약 판이 다름", badname: "닉네임 틀림", noroom: "없는 방", full: "꽉 찬 방", teamfull: "꽉 찬 팀", busy: "문턱의 거절 (busy)", kicked: "강퇴된 사람이 다시 옴", nothost: "방장이 아닌 강퇴", nokick: "내보낼 수 없는 사람", nobots: "봇 없는 방의 봇 칸", chattext: "채팅 글자 수", chatfast: "채팅 빠르기", reportfast: "신고 빠르기", reportbad: "틀린 신고", reportsave: "신고 기록 실패", exception: "서버 예외", opskey: "틀린 운영자 비밀", protocolmsg: "규약 메시지" };
const MODES = { bomb: "폭탄전", free: "자유" };
const $ = (id) => document.getElementById(id);
const set = (id, v) => ($(id).textContent = v == null ? "-" : String(v));
const time = (ms) => (ms ? new Date(ms).toLocaleTimeString("ko-KR", { hour12: false }) : "-");
const day = (ms) => (ms ? new Date(ms).toLocaleString("ko-KR", { hour12: false }) : "-");
const cell = (tr, text, cls) => { const td = document.createElement("td"); td.textContent = text == null ? "-" : String(text); if (cls) td.className = cls; tr.append(td); return td; };
let key = null;
try { key = sessionStorage.getItem("hodlstrike.ops"); } catch {}
let timer = null;
function gate(msg) {
  $("gate").hidden = false;
  $("view").hidden = true;
  set("gate-msg", msg ?? "");
  clearTimeout(timer);
}
$("key-form").addEventListener("submit", (e) => {
  e.preventDefault();
  key = $("key").value.trim();
  $("key").value = "";
  try { sessionStorage.setItem("hodlstrike.ops", key); } catch {}
  poll();
});
function draw(s) {
  $("gate").hidden = true;
  $("view").hidden = false;
  set("at", time(s.at));
  $("at").dataset.at = s.at ?? "";
  set("release", s.release);
  set("node", s.node);
  set("protocol", s.protocol);
  const u = s.upSeconds;
  set("up", u >= 3600 ? Math.floor(u / 3600) + "시간 " + Math.floor((u % 3600) / 60) + "분" : Math.floor(u / 60) + "분 " + (u % 60) + "초");
  $("stale").hidden = !(s.at && Date.now() - s.at > 5000);
  set("people", s.people);
  set("rooms", s.rooms);
  set("bots", s.bots);
  set("tick-max", s.tick.maxGap);
  $("tick-max").className = s.tick.maxGap > 33.4 ? "bad" : "";
  set("tick-work", s.tick.work99);
  set("over10", s.tick.over33Last10m);
  $("over10").className = s.tick.over33Last10m ? "warn" : "";
  set("over-total", s.tick.over33Total);
  set("seconds", s.tick.seconds);
  const a = s.admit || {};
  if (a.on) {
    set("admit-load", a.load); set("admit-limit", a.limit); set("admit-seat", a.seatLoad); set("admit-cpu", a.cpu); set("admit-work", a.work);
    $("admit-load").className = a.load > a.limit ? "bad" : "";
  } else {
    set("admit-load", "꺼짐"); set("admit-limit", "-"); set("admit-seat", "-"); set("admit-cpu", "-"); set("admit-work", "-");
  }
  set("busy", a.busy ?? 0);
  set("cut", a.cut ?? 0);
  set("masked", s.chat.masked);
  set("flood", s.chat.flood);
  set("kicks", s.kicks);
  $("room-rows").replaceChildren(...s.roomList.map((r) => { const tr = document.createElement("tr"); cell(tr, r.name); cell(tr, MODES[r.mode] ?? r.mode); cell(tr, r.people); cell(tr, r.bots); cell(tr, r.round == null ? "-" : r.round + "라운드 " + (r.phase ?? "")); return tr; }));
  const counts = Object.entries(s.errors.counts).sort((x, y) => y[1] - x[1]);
  $("error-counts").replaceChildren(...counts.map(([k, n], i) => { const b = document.createElement("span"); b.dataset.kind = k; b.dataset.n = n; b.textContent = (i ? ", " : "") + (KINDS[k] ?? k) + " " + n; return b; }));
  if (!counts.length) set("error-counts", "없음");
  $("error-rows").replaceChildren(...s.errors.recent.slice().reverse().map((e) => { const tr = document.createElement("tr"); tr.dataset.kind = e.kind; tr.dataset.at = e.at; cell(tr, time(e.at)); cell(tr, KINDS[e.kind] ?? e.kind, e.kind === "exception" ? "bad" : ""); cell(tr, e.room); return tr; }));
  set("report-total", s.reports.total);
  $("report-rows").replaceChildren(...s.reports.recent.slice().reverse().map((r) => { const tr = document.createElement("tr"); cell(tr, day(r.at)); cell(tr, r.room); cell(tr, r.from); cell(tr, r.to == null ? "(게임 문제)" : r.to + (r.toBot ? " (봇)" : "")); cell(tr, r.reason); cell(tr, (r.chat || []).join(" / "), "dim"); return tr; }));
}
async function poll() {
  clearTimeout(timer);
  if (!key) return gate();
  try {
    const r = await fetch("/ops/status", { headers: { "x-ops-key": key }, cache: "no-store" });
    if (r.status === 404) {
      key = null;
      try { sessionStorage.removeItem("hodlstrike.ops"); } catch {}
      return gate("비밀이 맞지 않습니다");
    }
    draw(await r.json());
  } catch {
    set("gate-msg", "서버에 닿지 않습니다. 다시 묻는 중");
  }
  timer = setTimeout(poll, 1000);
}
poll();
</script>
</body>
</html>
`;
