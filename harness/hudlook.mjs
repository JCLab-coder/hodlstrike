// 화면 정보가 docs/화풍.md 2.7 의 기준(글자 크기, 자리, 대비, 넓이, 모서리)을 지키는가 (기획서 4-7, docs/하네스.md 51.7).
// 배포 빌드 두 창, 실제 크롬(화면 없는 크롬, 그래픽 카드), 실제 시계로 폭탄전 한 판(8 대 0)을 돌며, 화면 정보가 떠 있는 때마다
// 창 크기를 1280×720 과 1920×1080 으로 바꿔 가며 브라우저가 계산한 자리와 글자 크기와 색을 읽는다 (harness/hudlib.mjs 의 hudMeasure).
// 때: 준비, 싸움(폭탄 들기), 피해 표시, 킬 알림과 라운드 끝 글자, 구경(B), 점수판(Tab), 결과 화면.
// 그림: 때마다 두 크기로 찍은 것을 화면정보_720.png, 화면정보_1080.png 로 모은다. 사람(Claude)이 연다.
//
//   cd harness && npm run hudlook -- --label 고친뒤
//   cd harness && npm run hudlook -- --root <다른 작업 사본> --label 고치기전

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, ROOT, table, VIEWPORT } from "./lib.mjs";
import { atSpawn, plantSpot } from "./bomblib.mjs";
import { build, sheet } from "./playlive.mjs";
import { hudMeasure, hudRules, joinRoom, openPage, overlapsNow, ruleTable, startServer } from "./hudlib.mjs";
import { buildColliders } from "../shared/sim/collision.js";
import { BOMB } from "../shared/rules.js";
const BOMB_HALF = BOMB.halfRounds;

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const SRC = resolve(opt("--root", ROOT));
const LABEL = opt("--label", "지금");
const RULES = hudRules();
const SIZES = [
  { name: "720", width: 1280, height: 720 },
  { name: "1080", width: 1920, height: 1080 },
];
const SENS = 0.0022;
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const BOXES = buildColliders(PLAN);
const DOC = ruleTable();
const LEG_PX = Math.round(Math.atan(1.2 / 4) / SENS);

const out = join(makeOutDir("hudlook"), LABEL);
mkdirSync(out, { recursive: true });
const rows = [];
const row = (name, value, gold, ok) => rows.push({ name, value: String(value), gold: String(gold), ok });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const P = plantSpot(PLAN, BOXES);

const dist = mkdtempSync(join(tmpdir(), "hodlstrike-hudlook-"));
await build(SRC === resolve(ROOT) ? CLIENT : join(SRC, "client"), dist);
const { server, base: BASE } = await startServer(SRC, dist);
const browser = await launchLive();
const errors = [];
const M = {}; // 때 → 크기 → 잰 것
const shots = { 720: [], 1080: [] };
const record = { label: LABEL, root: SRC, spot: P, rules: RULES };

// 그 창을 두 크기로 바꿔 가며 잰다 (끝나면 1280×720 으로 돌린다). before(size): 재기 전에 할 일 (피해 표시는 크기마다 새로 쏜다)
async function measureBoth(pg, stage, label, before = null) {
  M[stage] ??= {};
  for (const s of SIZES) {
    await pg.setViewportSize({ width: s.width, height: s.height });
    await wait(250);
    if (before && !(await before(s))) {
      M[stage][s.name] = null;
      continue;
    }
    M[stage][s.name] = await pg.evaluate(hudMeasure);
    // 칸끼리 겹침과 창 밖 (5-7 둘째 지시: 새 칸까지, hudlib.mjs 의 overlapsNow)
    M[stage][s.name].overlaps = await pg.evaluate(overlapsNow);
    const file = join(out, `${stage}_${s.name}.png`);
    await pg.screenshot({ path: file });
    shots[s.name].push({ file, label });
  }
  await pg.setViewportSize(VIEWPORT);
}

try {
  const A = await openPage(browser, `${BASE}/?mode=bomb&spawn=${atSpawn(P[0], P[1], 0)}`, errors);
  record.gpu = await liveGpu(A);
  await joinRoom(A, "가람", "#make-room");
  const link = await A.inputValue("#room-link");
  const B = await openPage(browser, `${link}?spawn=${atSpawn(P[0], P[1] + 4, 180)}`, errors);
  await joinRoom(B, "벼리", "#join-room");
  for (const pg of [B, A]) {
    await pg.bringToFront();
    await pg.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await pg.waitForFunction(() => !!document.pointerLockElement);
  }
  const lastRound = (pg) => pg.evaluate(() => window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m ?? null);
  const waitPhase = (pg, k, phase, sec) =>
    pg.waitForFunction(([k, phase]) => { const r = window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m; return r?.round === k && r.phase === phase; }, [k, phase], { timeout: sec * 1000 }).then(() => true, () => false);
  const tap = async () => {
    await A.mouse.down();
    await wait(40);
    await A.mouse.up();
  };
  const dmgCount = () => A.evaluate(() => window.__hud.dmg.length);

  // 1라운드: 준비, 싸움, 피해 표시, 킬 알림과 라운드 끝, 구경, 점수판
  if (await waitPhase(A, 1, "prep", 20)) {
    await wait(1500);
    await measureBoth(A, "준비", "A 준비 (체력, 탄, 라운드 줄, 폭탄 들기)");
  }
  if (await waitPhase(A, 1, "fight", DOC.prepSeconds + 10)) {
    await wait(400);
    await measureBoth(A, "싸움", "A 싸움");
    // 설치 안내와 진행 막대 (5-7 둘째 지시): A 는 설치 자리에 서 있다
    await A.bringToFront();
    await measureBoth(A, "설치안내", "A 설치 안내 (지점 안 폭탄 주인)");
    await A.keyboard.down("KeyE");
    await wait(500);
    await measureBoth(A, "설치중", "A 설치 중 (진행 막대)");
    await A.keyboard.up("KeyE");
    await A.bringToFront();
    await A.keyboard.press("Digit2");
    await wait(700);
    let my = VIEWPORT.height / 2;
    for (let i = 1; i <= 8; i++) {
      await A.mouse.move(VIEWPORT.width / 2, my + (LEG_PX * i) / 8);
      await wait(16);
    }
    my += LEG_PX;
    // 크기마다 한 발 쏘고 피해 표시가 뜨면 잰다
    await measureBoth(A, "피해표시", "A 피해 표시", async () => {
      const n = await dmgCount();
      await tap();
      return A.waitForFunction((n) => window.__hud.dmg.length > n, n, { timeout: 1500 }).then(async () => (await wait(60), true), () => false);
    });
    for (let i = 0; i < 30; i++) {
      const r = await lastRound(A);
      if (r?.result) break;
      await tap();
      await wait(320);
    }
    await A.waitForFunction(() => !!window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m?.result, null, { timeout: 5000 }).catch(() => {});
    await wait(300);
    await Promise.all([
      (async () => {
        await measureBoth(A, "라운드끝", "A 라운드 끝 (킬 알림, 라운드 끝 글자)");
        await A.keyboard.down("Tab");
        await measureBoth(A, "점수판", "A Tab 점수판");
        await A.keyboard.up("Tab");
      })(),
      measureBoth(B, "구경", "B 구경 (쓰러진 뒤)"),
    ]);
  }
  // 2 ~ 8라운드: 고개 0 이면 조준점이 B 의 머리 높이다. 소총으로 한 발씩
  for (let k = 2; k <= 8; k++) {
    // 공수가 바뀐 라운드의 준비 (5-7 둘째 지시의 공수 바뀜 알림)
    if (k === BOMB_HALF + 1 && (await waitPhase(A, k, "prep", DOC.endSeconds + 10))) {
      await wait(1200);
      await measureBoth(A, "공수바뀜", `A ${k}라운드 준비 (공수 바뀜 알림)`);
    }
    if (!(await waitPhase(A, k, "fight", DOC.prepSeconds + DOC.endSeconds + 10))) break;
    await A.bringToFront();
    for (let i = 0; i < 30; i++) {
      const r = await lastRound(A);
      if (r?.round !== k || r.result) break;
      await tap();
      await wait(200);
    }
  }
  const over = await A.waitForFunction(() => window.__hud.msgs.filter((m) => m.k === "round").at(-1)?.m?.phase === "over", null, { timeout: 15000 }).then(() => true, () => false);
  if (over) {
    await wait(800);
    await Promise.all([measureBoth(A, "결과", "A 결과 화면"), measureBoth(B, "결과B", "B 결과 화면")]);
  }
} catch (e) {
  row("돌리기", `멈춤: ${e.message.split("\n")[0]}`, "끝까지", false);
} finally {
  await browser.close();
  if (server.exitCode == null) server.kill("SIGTERM");
}

// ------------------------------------------------------------ 기준과 견주기
const pct = (v, base) => (v / base) * 100;
const f1 = (v) => (v == null || !Number.isFinite(v) ? "-" : v.toFixed(v >= 100 ? 0 : 2));
// 한 칸: 크기마다 값(들)을 셈해 [가장 작은 값, 가장 큰 값] 을 표와 견준다. get(m, size) → 숫자 배열 (재지 못하면 null)
function rule(key, stage, get) {
  const r = RULES[key];
  if (!r) throw new Error(`화면 정보 기준표에 ${key} 가 없다`);
  const parts = [];
  let ok = true;
  for (const s of SIZES) {
    const m = M[stage]?.[s.name];
    const vals = m ? get(m, s) : null;
    if (!vals || !vals.length || vals.some((v) => v == null || Number.isNaN(v))) {
      parts.push(`${s.name}: 못 잼`);
      ok = false;
      continue;
    }
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const good = (r.min == null || lo >= r.min - 1e-9) && (r.max == null || hi <= r.max + 1e-9);
    ok &&= good;
    parts.push(`${s.name}: ${lo === hi ? f1(lo) : `${f1(lo)} ~ ${f1(hi)}`}${good ? "" : " ×"}`);
  }
  row(`${r.name} [${stage}]`, parts.join(", "), `${r.min ?? ""} ~ ${r.max ?? ""}`, ok);
}
const vh = (arr, m) => (arr?.length ? arr.map((v) => pct(v, m.H)) : null);
const rectOf = (g) => (g?.shown && g.rect ? g.rect : null);
// 늘 떠 있는 것 (5-7 둘째 지시: 내 쓰러뜨림 칸을 더함)
const always = (m) => [m.vitals?.shown ? m.vitals.rect : null, rectOf(m.roundbar), rectOf(m.bomb), rectOf(m.mystat)];
const allTexts = (m) => [m.vitals, m.roundbar, m.bomb, m.feed, m.dmg, m.banner, m.board, m.result, m.spectate, m.mystat, m.task, m.hint, m.prog, m.swap, m.marks].flatMap((g) => g?.texts ?? []);

rule("big_font_vh", "싸움", (m) => vh(m.fonts.big, m));
rule("big_font_px", "싸움", (m) => (m.fonts.big.length ? m.fonts.big : null));
rule("label_font_vh", "싸움", (m) => vh(m.fonts.label, m));
rule("label_font_px", "싸움", (m) => (m.fonts.label.length ? m.fonts.label : null));
rule("text_font_vh", "싸움", (m) => vh(m.fonts.text, m));
rule("text_font_px", "싸움", (m) => (m.fonts.text.length ? m.fonts.text : null));
rule("bomb_font_vh", "싸움", (m) => vh(m.fonts.bomb, m));
rule("text_font_vh", "피해표시", (m) => vh(m.dmg?.texts?.map((t) => t.px), m));
rule("text_font_px", "피해표시", (m) => m.dmg?.texts?.map((t) => t.px) ?? null);
rule("text_font_vh", "라운드끝", (m) => vh(m.feed?.texts?.map((t) => t.px), m));
rule("text_font_px", "라운드끝", (m) => m.feed?.texts?.map((t) => t.px) ?? null);
rule("banner_font_vh", "라운드끝", (m) => vh(m.fonts.banner, m));
rule("text_font_vh", "점수판", (m) => vh(m.board?.texts?.filter((t) => t.tag === "TD").map((t) => t.px), m));
rule("result_font_vh", "결과", (m) => vh(m.fonts.result, m));
rule("result_row_vh", "결과", (m) => vh(m.fonts.resultRow, m));
rule("result_width_w", "결과", (m) => (rectOf(m.result) ? [pct(m.result.rect.w, m.W)] : null));
// 5-7 둘째 지시: 새 칸의 글자 크기 (보통, 작은 글자) 와 대비
rule("text_font_vh", "준비", (m) => vh(m.task?.texts?.filter((t) => t.id === "task-line").map((t) => t.px), m));
rule("label_font_vh", "준비", (m) => vh(m.task?.texts?.filter((t) => t.id === "task-rule").map((t) => t.px), m));
rule("text_font_vh", "설치안내", (m) => vh(m.hint?.texts?.map((t) => t.px), m));
rule("text_font_vh", "설치중", (m) => vh(m.prog?.texts?.map((t) => t.px), m));
rule("text_font_vh", "공수바뀜", (m) => vh(m.swap?.texts?.filter((t) => t.id === "swap-side").map((t) => t.px), m));
for (const st of ["준비", "싸움", "설치안내", "설치중", "피해표시", "라운드끝", "점수판", "구경", "공수바뀜", "결과"]) rule("contrast", st, (m) => {
  const t = allTexts(m);
  return t.length ? t.map((x) => x.contrast) : null;
});
// 모서리: 그때 떠 있어야 할 판이 모두 보일 때만 잰다 (없는 판을 0 으로 세면 판이 없는 화면도 통과한다)
const corners = (...gs) => (gs.every((g) => g?.shown) ? gs.map((g) => Number(g.corner)) : null);
rule("corner_px", "싸움", (m) => corners(m.vitals, m.roundbar, m.bomb));
rule("corner_px", "라운드끝", (m) => corners(m.feed, m.banner));
rule("corner_px", "결과", (m) => corners(m.result));
rule("area_share", "싸움", (m) => {
  const rs = always(m);
  return rs.every(Boolean) ? [pct(rs.reduce((a, r) => a + r.w * r.h, 0), m.W * m.H)] : null;
});
rule("center_overlap", "싸움", (m) => {
  const rs = always(m);
  if (!rs.every(Boolean)) return null;
  const c = { x: m.W * 0.3, y: m.H * 0.3, x2: m.W * 0.7, y2: m.H * 0.7 };
  return [rs.reduce((a, r) => a + Math.max(0, Math.min(r.x + r.w, c.x2) - Math.max(r.x, c.x)) * Math.max(0, Math.min(r.y + r.h, c.y2) - Math.max(r.y, c.y)), 0)];
});
rule("edge_margin_vh", "싸움", (m) => {
  const rs = always(m);
  return rs.every(Boolean) ? rs.map((r) => pct(Math.min(r.x, r.y, m.W - r.x - r.w, m.H - r.y - r.h), m.H)) : null;
});
rule("vitals_right_w", "싸움", (m) => (m.vitals?.shown ? [pct(m.vitals.rect.x + m.vitals.rect.w, m.W)] : null));
rule("vitals_top_h", "싸움", (m) => (m.vitals?.shown ? [pct(m.vitals.rect.y, m.H)] : null));
rule("roundbar_bottom_h", "싸움", (m) => (rectOf(m.roundbar) ? [pct(m.roundbar.rect.y + m.roundbar.rect.h, m.H)] : null));
rule("roundbar_center_w", "싸움", (m) => (rectOf(m.roundbar) ? [pct(Math.abs(m.roundbar.rect.x + m.roundbar.rect.w / 2 - m.W / 2), m.W)] : null));
rule("bomb_bottom_h", "싸움", (m) => (rectOf(m.bomb) ? [pct(m.bomb.rect.y + m.bomb.rect.h, m.H)] : null));
rule("feed_left_w", "라운드끝", (m) => (rectOf(m.feed) ? [pct(m.feed.rect.x, m.W)] : null));
rule("feed_top_h", "라운드끝", (m) => (rectOf(m.feed) ? [pct(m.feed.rect.y, m.H)] : null));
rule("dmg_dist_vh", "피해표시", (m) => (rectOf(m.dmg) ? [pct(Math.hypot(m.dmg.rect.x + m.dmg.rect.w / 2 - m.W / 2, m.dmg.rect.y + m.dmg.rect.h / 2 - m.H / 2), m.H)] : null));
rule("board_top_h", "점수판", (m) => (rectOf(m.board) ? [pct(m.board.rect.y, m.H)] : null));
rule("spectate_vitals", "구경", (m) => (m.spectate?.shown ? [m.vitals?.shown ? 1 : 0] : null));

{
  // 칸끼리 겹침과 창 밖 (5-7 둘째 지시, 금 0: 기획서 5-7 둘째 지시의 '화면 칸 겹침')
  const ov = [];
  let measured = 0;
  for (const [stage, bySize] of Object.entries(M))
    for (const [size, m] of Object.entries(bySize ?? {})) {
      if (!m) continue;
      measured++;
      for (const o of m.overlaps ?? []) ov.push(`${stage} ${size}: ${o}`);
    }
  row("화면 칸끼리 겹침과 창 밖 (때마다 두 크기, 새 칸 포함)", `${ov.length}곳${ov.length ? `: ${ov.slice(0, 4).join("; ")}` : ""} (잰 장 ${measured})`, "0곳", measured > 0 && ov.length === 0);
  for (const st of ["준비", "설치안내", "설치중", "공수바뀜"]) row(`그때 잰 장이 있다 [${st}]`, Object.values(M[st] ?? {}).filter(Boolean).length, "2 (두 크기)", Object.values(M[st] ?? {}).filter(Boolean).length === 2);
}
row("페이지 오류", `${errors.length}${errors.length ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`, "0", errors.length === 0);
for (const s of SIZES) if (shots[s.name].length) await (async () => {
  const b = await launchLive();
  await sheet(b, shots[s.name].map((x) => x.file), shots[s.name].map((x) => `${x.label} (${s.name})`), join(out, `화면정보_${s.name}.png`), 3, 560);
  await b.close();
})();
console.log(table(["줄", "잰 값", "금", ""], rows.map((r) => [r.name, r.value, r.gold, r.ok ? "○" : "×"])));
writeFileSync(join(out, "결과.json"), JSON.stringify({ ...record, measured: M, rows }, null, 1));
console.log(`그림: ${relative(ROOT, out)}/ (화면정보_720.png, 화면정보_1080.png, 때마다의 그림을 사람이 연다)`);
exitWith(rows.every((r) => r.ok) ? 0 : 1);
