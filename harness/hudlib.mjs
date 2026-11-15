// 화면 정보 검사가 함께 쓰는 것 (기획서 4-7, docs/하네스.md 51.7): 배포 빌드와 게임 서버 띄우기, 창 열기와 방 들어가기,
// 페이지 안에서 받은 소식과 화면 글자를 적는 것, 화면 요소를 브라우저가 계산한 값으로 재는 것, docs/화풍.md 2.7 의 표 읽기.
// harness/hudlook.mjs 와 roundlive.mjs 가 쓴다.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { onShutdown, pointerLockStandIn, ROOT, TEST_SEAT, VIEWPORT } from "./lib.mjs";

// 폭탄전 규칙 표 (기획서 4-1)
export function ruleTable() {
  const doc = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const out = {};
  for (const line of doc.slice(doc.indexOf("<!-- 폭탄전 규칙 표 시작 -->"), doc.indexOf("<!-- 폭탄전 규칙 표 끝 -->")).split("\n")) {
    const c = line.split("|").map((x) => x.trim());
    const k = c[2]?.match(/^`(\w+)`$/)?.[1];
    if (k) out[k] = Number(c[3]);
  }
  return out;
}

// docs/화풍.md 2.7 의 화면 정보 기준표: 칸 → { name, min, max }
export function hudRules() {
  const doc = readFileSync(join(ROOT, "docs", "화풍.md"), "utf8");
  const a = doc.indexOf("<!-- 화면 정보 기준표 시작 -->");
  const b = doc.indexOf("<!-- 화면 정보 기준표 끝 -->");
  if (a < 0 || b < 0) throw new Error("docs/화풍.md 에 화면 정보 기준표가 없다");
  const out = {};
  for (const line of doc.slice(a, b).split("\n")) {
    const c = line.split("|").map((x) => x.trim());
    const k = c[2]?.match(/^`(\w+)`$/)?.[1];
    if (!k) continue;
    const n = (v) => (v === "-" || v === "" ? null : Number(v));
    out[k] = { name: c[1], min: n(c[3]), max: n(c[4]) };
  }
  return out;
}

// 배포 빌드를 내주는 게임 서버 (시험 자리 길을 켠다). stats: 서버 기록 파일 (round 줄)
export async function startServer(src, dist, stats = null) {
  const server = spawn(process.execPath, [...TEST_SEAT, join(src, "server", "src", "main.js"), "--static", dist, ...(stats ? ["--stats", stats] : [])], { env: { ...process.env, PORT: "0", HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "ignore"] });
  onShutdown(() => server.exitCode == null && server.kill("SIGTERM"));
  const port = await new Promise((res, rej) => {
    let buf = "";
    const t = setTimeout(() => rej(new Error("서버가 10초 안에 듣기 시작하지 않았다")), 10_000);
    server.stdout.on("data", (d) => {
      const m = (buf += d).match(/"listening":(\d+)/);
      if (m) clearTimeout(t), res(Number(m[1]));
    });
    server.on("exit", (c) => rej(new Error(`서버가 꺼졌다 (종료 코드 ${c})`)));
  });
  return { server, base: `http://127.0.0.1:${port}` };
}

// 페이지 안 (init script): 받은 소식(round, snap 의 hits 와 방 시각, roster, board)과 받은 때, 킬 알림과 피해 표시의 줄이 붙은 때
export function hudTrace() {
  const tr = (window.__hud = { msgs: [], feed: [], dmg: [], samples: [], me: null, team: null, lastSnap: null });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      // 게임의 받기보다 먼저 붙는다 (생성자 안): 받은 때가 화면이 그리기 전이다
      this.addEventListener("message", (e) => {
        const t = performance.now();
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        if (m.t === "welcome") {
          tr.me = m.id;
          tr.team = m.team;
          if (m.round) tr.msgs.push({ k: "round", t, m: m.round });
        } else if (m.t === "round") tr.msgs.push({ k: "round", t, m });
        else if (m.t === "snap") {
          tr.lastSnap = { rt: m.rt, t };
          if (m.hits?.length) tr.msgs.push({ k: "hits", t, rt: m.rt, hits: m.hits });
        } else if (m.t === "roster") tr.msgs.push({ k: "roster", t, m });
        else if (m.t === "board") tr.msgs.push({ k: "board", t, m });
      });
    }
  };
  const lines = (id, into) => {
    const el = document.getElementById(id);
    if (!el) return;
    new MutationObserver((recs) => {
      const t = performance.now();
      for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1) into.push({ t, text: n.textContent.replace(/\s+/g, " ").trim() });
    }).observe(el, { childList: true });
  };
  const start = () => {
    lines("killfeed", tr.feed);
    lines("dmg", tr.dmg);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  // 화면 글자 읽기 (보이지 않으면 "", 요소가 없으면 null)
  const shown = (el) => !!el && (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : el.offsetParent !== null);
  const txt = (id) => {
    const el = document.getElementById(id);
    if (!el) return null;
    return shown(el) ? el.textContent.replace(/\s+/g, " ").trim() : "";
  };
  window.__hudRead = () => {
    const box = document.getElementById("bomb-status");
    const bomb = box ? [...box.children].filter(shown).map((c) => c.textContent.replace(/\s+/g, " ").trim()).join(" ") : null;
    return {
      t: performance.now(),
      roomNow: tr.lastSnap ? tr.lastSnap.rt + ((performance.now() - tr.lastSnap.t) / 1000) * 60 : null,
      round: txt("rb-round"),
      phase: txt("rb-phase"),
      time: txt("rb-time"),
      wolf: txt("rb-wolf"),
      tiger: txt("rb-tiger"),
      wolfSide: txt("rb-wolf-side"),
      tigerSide: txt("rb-tiger-side"),
      bomb: box && shown(box) ? bomb : box ? "" : null,
      banner: txt("round-end-winner"),
      boardOpen: !!document.getElementById("board") && !document.getElementById("board").hidden,
      reason: txt("round-end-reason"),
    };
  };
  // 1초마다 읽는다 (start 를 부른 뒤부터)
  window.__hudSample = (on) => {
    clearInterval(tr.timer);
    if (on) tr.timer = setInterval(() => tr.samples.push(window.__hudRead()), 1000);
  };
}

// 페이지 안: 화면 요소를 브라우저가 계산한 값으로 잰다. 대비는 판의 색을 흰 바탕과 검은 바탕 위에 겹쳐 셈한 바탕과 글자색
export function hudMeasure() {
  const W = innerWidth;
  const H = innerHeight;
  const shown = (el) => !!el && (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : el.offsetParent !== null);
  const rgba = (s) => {
    const m = s.match(/rgba?\(([^)]+)\)/);
    if (!m) return [0, 0, 0, 0];
    const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return [v[0], v[1], v[2], v[3] ?? 1];
  };
  const over = (top, a, base) => base.map((b, i) => top[i] * a + b * (1 - a));
  const lum = (c) => {
    const f = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  // 요소에서 body 까지의 조상 (바깥부터)
  const chain = (el) => {
    const out = [];
    for (let e = el; e && e !== document.body; e = e.parentElement) out.unshift(e);
    return out;
  };
  const contrastOf = (el) => {
    let worst = Infinity;
    for (const backdrop of [[255, 255, 255], [0, 0, 0]]) {
      let bg = backdrop;
      let op = 1;
      for (const e of chain(el)) {
        const cs = getComputedStyle(e);
        op *= Number(cs.opacity);
        const c = rgba(cs.backgroundColor);
        if (c[3] > 0) bg = over(c, c[3] * op, bg);
      }
      const t = rgba(getComputedStyle(el).color);
      const fg = over(t, t[3] * op, bg);
      worst = Math.min(worst, ratio(fg, bg));
    }
    return worst;
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  // 글자를 직접 가진 보이는 요소마다 글자 크기와 대비
  const texts = (root) => {
    const out = [];
    if (!shown(root)) return out;
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (!shown(el)) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
      if (!own) continue;
      out.push({ id: el.id || null, cls: el.className || null, tag: el.tagName, text: own.slice(0, 30), px: parseFloat(getComputedStyle(el).fontSize), contrast: +contrastOf(el).toFixed(2) });
    }
    return out;
  };
  // 바탕이 있는 판들의 모서리 둥글기 (px, 가장 큰 것)
  const corners = (root) => {
    let m = 0;
    if (!shown(root)) return m;
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (!shown(el)) continue;
      const cs = getComputedStyle(el);
      if (rgba(cs.backgroundColor)[3] <= 0) continue;
      m = Math.max(m, ...["borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius"].map((k) => parseFloat(cs[k]) || 0));
    }
    return m;
  };
  const one = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return { exists: false };
    const vis = shown(el);
    return { exists: true, shown: vis, rect: vis ? rect(el) : null, texts: texts(el), corner: corners(el) };
  };
  const fontOf = (sel) => {
    const els = [...document.querySelectorAll(sel)].filter(shown);
    return els.map((e) => parseFloat(getComputedStyle(e).fontSize));
  };
  // 체력, 방탄, 탄 판: 보이는 칸들을 묶은 네모
  const hud = document.getElementById("hud");
  const boxes = hud ? [...hud.querySelectorAll(".box")].filter(shown).map(rect) : [];
  const union = boxes.length ? boxes.reduce((u, r) => ({ x: Math.min(u.x, r.x), y: Math.min(u.y, r.y), x2: Math.max(u.x2, r.x + r.w), y2: Math.max(u.y2, r.y + r.h) }), { x: Infinity, y: Infinity, x2: -Infinity, y2: -Infinity }) : null;
  return {
    W,
    H,
    vitals: { exists: !!hud, shown: shown(hud) && boxes.length > 0, rect: union && { x: union.x, y: union.y, w: union.x2 - union.x, h: union.y2 - union.y }, boxes, texts: hud ? texts(hud) : [], corner: hud ? corners(hud) : 0 },
    roundbar: one("#roundbar"),
    bomb: one("#bomb-status"),
    feed: one("#killfeed"),
    dmg: one("#dmg"),
    banner: one("#round-end"),
    board: one("#board"),
    result: one("#result"),
    spectate: one("#spectate"),
    // 5-7 둘째 지시: 처음 온 사람의 길잡이
    task: one("#task"),
    mystat: one("#mystat"),
    hint: one("#use-hint"),
    prog: one("#use-progress"),
    swap: one("#swap"),
    marks: one("#marks"),
    fonts: {
      big: fontOf("#hp, #armor, #ammo, #rb-time, #rb-wolf, #rb-tiger, #kills"),
      label: fontOf("#hud .label, #mystat .label, #mag, #rb-wolf-name, #rb-tiger-name, #rb-wolf-side, #rb-tiger-side, #board th, #roundbar .won, #task-rule, #task-last, #round-end-rule, #marks .dist"),
      text: fontOf("#weapon, #rb-round, #rb-phase, #killfeed > *, #dmg > *, #round-end-reason, #board td, #spectate-who, #task-line, #use-hint, #use-progress-label, #swap-side, #round-end-score, #marks .mark b"),
      bomb: fontOf("#bomb-status > *"),
      banner: fontOf("#round-end-winner"),
      result: fontOf("#result-winner"),
      resultRow: fontOf("#result-table td"),
    },
  };
}

// 창 하나를 연다 (화면 없는 크롬, 마우스 잠금 대역, 받은 소식 기록). errors: 페이지 오류를 모을 배열
export async function openPage(browser, url, errors, viewport = VIEWPORT, extraInit = []) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(pointerLockStandIn);
  await ctx.addInitScript(hudTrace);
  for (const f of extraInit) await ctx.addInitScript(f);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url, { timeout: 30_000 });
  await page.waitForFunction(() => /클릭/.test(document.querySelector("#status")?.textContent ?? ""), null, { timeout: 30_000 });
  return page;
}

export async function joinRoom(page, name, how) {
  await page.click("#nick");
  await page.keyboard.type(name, { delay: 60 });
  await page.click(how);
  await page.waitForFunction(() => document.body.dataset.net === "in-room", null, { timeout: 20_000 });
}

export async function screencast(page, dir, nth = 1) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const shots = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = join(dir, String(shots.length + 1).padStart(5, "0") + ".jpg");
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: 1920, maxHeight: 1080, everyNthFrame: nth });
  return { shots, stop: () => cdp.send("Page.stopScreencast") };
}

export const TEAM_NAME = { wolf: "청랑", tiger: "적호" };
export const PART_NAME = { head: "머리", body: "몸통", arms: "팔", legs: "다리", blast: "폭발" };
export const PHASE_WORD = { prep: "준비", fight: "", end: "끝", over: "판 끝" };
export const REASON_TEXT = (reason, attack) => {
  const defend = attack === "wolf" ? "tiger" : "wolf";
  return { exploded: "폭탄이 터졌다", defendersDown: `${TEAM_NAME[defend]} 모두 쓰러짐`, defused: "폭탄을 풀었다", timeUp: "시간이 다 됐다", attackersDown: `${TEAM_NAME[attack]} 모두 쓰러짐` }[reason] ?? "";
};
export const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

// 화면 요소끼리 겹침 (페이지 안에서 부른다). 보이는 화면 글자와 칸의 상자(getBoundingClientRect)가 서로 1px 넘게 겹치는 짝과, 창 밖으로
// 1px 넘게 나간 상자. 조준점은 글자나 칸이 아니라 뺀다. 처음에는 chatlive 안에만 있어, 4-9 에서 조작 안내를 넷 늘려 안내 글자와 겹친 것을
// 첫 화면을 고친 편의 검사(firstlive)가 보지 못했다 (2026-11-10 4-10). 그래서 firstlive 와 chatlive 가 함께 쓴다
export function overlapsNow() {
  const items = [];
  const add = (name, el) => {
    if (!el || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) items.push({ name, r });
  };
  add("같이 하기 칸", document.getElementById("net"));
  add("채팅", document.getElementById("chat"));
  add("기다림 판", document.getElementById("waiting"));
  add("설정 판", document.getElementById("settings"));
  // 4단계 화면 정보 (2026-11-10 4-10 더함: 처음 목록에 없어, 방에 선 첫 화면에서 폭탄 상태 줄이 제목에 겹친 것을 사진으로만 알았다).
  // 화면 전체를 덮는 효과(피격, 섬광, 폭발 빛, 조준경)와 조준점 둘레의 글자(헤드샷, 피해)는 칸이 아니라 뺀다
  for (const [id, name] of [["roundbar", "라운드 줄"], ["bomb-status", "폭탄 상태"], ["round-end", "라운드 끝 글자"], ["killfeed", "킬 알림"], ["board", "점수판"], ["pick", "무기 고르기"], ["spectate", "구경 글자"], ["down", "쓰러짐 글자"], ["result", "결과 화면"], ["slot-hint", "무기 칸 알림"]])
    add(name, document.getElementById(id));
  for (const box of document.querySelectorAll("#hud .box")) add(`${box.querySelector(".label")?.textContent ?? "?"} 칸`, box);
  // 5-7 둘째 지시 (2026-11-15 재기 전에 더함): 처음 온 사람의 길잡이. 지점 표시는 세상 자리에 붙어 움직이므로 표시마다
  for (const [id, name] of [["mystat", "내 쓰러뜨림"], ["use-hint", "설치 안내"], ["use-progress", "진행 막대"], ["task", "할 일 줄"], ["swap", "공수 바뀜"]]) add(name, document.getElementById(id));
  for (const m of document.querySelectorAll("#marks .mark")) add(`지점 표시 ${m.querySelector("b")?.textContent ?? ""}`, m);
  add("제목", document.querySelector("#overlay h1"));
  add("안내", document.getElementById("status"));
  add("조작 도움말", document.querySelector("#overlay ul"));
  const out = [];
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i].r;
      const b = items[j].r;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 1 && h > 1) out.push(`${items[i].name} × ${items[j].name}`);
    }
  for (const { name, r } of items) if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push(`${name} 창 밖`);
  return out;
}
// 크기마다 창을 바꿔 잰다. 돌려준 뒤 창 크기는 back 으로
// shot(이름, 크기 글자) 를 주면 크기마다 사진을 찍는다 (사람이 겹침을 눈으로 본다)
export async function measureOverlaps(page, scene, sizes, back = VIEWPORT, shot = null) {
  const log = [];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await new Promise((r) => setTimeout(r, 150));
    if (shot) await shot(page, `${scene}_${width}x${height}`);
    for (const pair of await page.evaluate(overlapsNow)) log.push(`${scene} ${width}x${height}: ${pair}`);
  }
  await page.setViewportSize(back);
  await new Promise((r) => setTimeout(r, 150));
  return log;
}
