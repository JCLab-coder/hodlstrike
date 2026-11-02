// 소리 장면 녹음 (편 마무리에서 돈다, docs/하네스.md 31장). 배포 빌드를 실제 크롬(화면 없음)과 실제 시계로 띄우고, 사람이
// 듣는 그대로(공간 꼬리를 켜고, 두 귀) 장면 넷을 녹음한다. 갈림길은 soundtap.mjs 의 audioTap 과 같다.
//   장전: 진짜 키와 마우스로 하늘을 보고 쏜 뒤 소총, 권총, 저격총(쏜 뒤 노리쇠) 장전, 칼 베기와 찌르기
//   칼: 플레이 프로그램 목표 knife (칼을 들고 군인에게 다가가 베고 찌른다, client/src/bot/brain.js)
//   맞히고 쓰러뜨리기: 목표 hunt (군인을 맞히고 쓰러뜨린다, 수류탄 하나, 군인이 되쏜다)
//   머리 맞히기: 목표 hunt:head
// 장면마다 두 귀 녹음(wav, 들을 m4a), 스펙트로그램, 그때 시작된 소리 원천(파일인지, 그 자리에서 만든 소리인지)을 남긴다.
//
//   cd harness && npm run soundscene                                       # 이 폴더의 client
//   cd harness && npm run soundscene -- --client <다른 폴더>/client --label 고치기전
//   cd harness && npm run soundscene -- --doc --before <고치기전 출력 폴더>  # docs/실제화면/ 에 소리와 나란한 그림
// 결과: harness-output/soundscene-<시각>/<label>-<장면>.wav, .m4a, .png, <label>-결과.json

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build, serveStatic, sheet } from "./playlive.mjs";
import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { audioTap, pull } from "./soundtap.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const DOC = args.includes("--doc");
const BEFORE = opt("--before", null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CX = VIEWPORT.width / 2;
const CY = VIEWPORT.height / 2;

// 장면: 이름, 주소 뒤에 붙일 것, 녹음 길이(초) 또는 사람처럼 할 일
export const SCENES = [
  { id: "장전", query: "", act: reloads },
  // 녹음 길이는 장면이 일어날 때까지 Node(sim, 같은 씨앗)로 재 보고 4초쯤 여유를 둔다. 실내가 생기고 지름길이 늘면
  // 플레이 프로그램이 다른 길로 걸어 적을 만나는 때가 밀린다 (2026-11-02 둘째 판: 문간집과 광을 파기 전과 뒤로
  // 첫 칼 17.5 -> 27.0초, 쓰러뜨림 19.1 -> 28.7초. 전에는 28초, 30초가 장면이 일어나는 때와 0.2초밖에 안 떨어져 있었다)
  { id: "칼", query: "?play=knife&seed=1", seconds: 33 }, // sim: 칼 닿음 27.0, 28.7초, 쓰러뜨림 28.7초
  { id: "맞히고_쓰러뜨리기", query: "?play=hunt&seed=1", seconds: 44 }, // sim: 다섯째 맞힘 37.9초, 둘째 쓰러뜨림 39.7초
  // 볕골은 96m 라 군인을 만나기까지 걷는 시간이 길다 (첫 블록 20m 에서는 14초에 머리를 둘 맞혔다)
  { id: "머리_맞히기", query: "?play=hunt:head&seed=1", seconds: 72 }, // sim: 머리 25.6, 67.3초 (씨앗 2, 3 도 66.7초)
  // 3장 소리 고치기 (2026-11-02): 저자가 두 귀로 견줄 장면들. 걷는 소리는 바닥과 공간이 다른 세 곳에서,
  // 총소리는 무기 넷을 하늘로 쏘고, 남의 총소리는 되쏘는 군인이 보는 가장 먼 자리에서 듣는다
  { id: "트인_큰길_걷기", query: "?play=goto:74,12&seed=1", seconds: 26, doc: true },
  { id: "지붕_덮인_시장_골목_걷기", query: "?play=goto:16,30&seed=1", seconds: 26, doc: true },
  { id: "우물터_돌바닥_걷기", query: "?play=goto:80,66&seed=1", seconds: 32, doc: true },
  { id: "무기_넷_쏘기", query: "", act: fourWeapons, doc: true },
  // 되쏘는 군인(target_04, 74/17)이 플레이어를 볼 수 있는 가장 먼 자리다. 14.4m: 둘레 0.6m 까지 모두 보이는 자리로
  // 골랐다 (65, 5 는 보이는 선이 담 모서리에 아슬아슬해, 도착 자리가 0.3m 어긋나자 군인이 못 보고 쏘지 않았다, 2026-11-02).
  // 저자가 말한 30m 는 지금 볕골에서는 일어나지 않는다 (가장 먼 시선이 15.4m. docs/소리.md 4.5)
  { id: "남의_총소리", query: "?play=goto:66,5&seed=1", seconds: 36, doc: true },
];

// 무기 넷을 하늘로 쏜다 (탄이 벽에 맞는 소리가 섞이지 않게). 소총 한 발과 연사, 권총, 저격총, 칼, 수류탄 하나
async function fourWeapons(page) {
  const k = page.keyboard;
  const m = page.mouse;
  const press = async (code, wait) => (await k.press(code, { delay: 90 }), await sleep(wait));
  const fire = async (n, gap) => {
    for (let i = 0; i < n; i++) (await m.down(), await sleep(60), await m.up(), await sleep(gap));
  };
  for (let s = 1; s <= 20; s++) await m.move(CX, CY - (CY * s) / 20); // 하늘을 본다
  await sleep(800);
  await fire(2, 700); // 소총 한 발씩
  await m.down();
  await sleep(900); // 소총 연사
  await m.up();
  await sleep(1200);
  await press("Digit2", 900);
  await fire(3, 600); // 권총
  await press("Digit1", 900);
  await press("Digit1", 1400); // 저격총
  await fire(1, 1800);
  await press("Digit3", 900); // 칼
  await fire(1, 900);
  await press("Digit4", 900); // 수류탄
  await m.down();
  await sleep(120);
  await m.up();
  await sleep(4000); // 던지고 터질 때까지
}

async function reloads(page) {
  const k = page.keyboard;
  const m = page.mouse;
  const press = async (code, wait) => (await k.press(code, { delay: 90 }), await sleep(wait));
  const fire = async (n, gap) => {
    for (let i = 0; i < n; i++) (await m.down(), await sleep(60), await m.up(), await sleep(gap));
  };
  for (let s = 1; s <= 20; s++) await m.move(CX, CY - (545 * s) / 20); // 하늘을 본다 (맞는 소리가 섞이지 않게)
  await sleep(800);
  await fire(3, 300);
  await press("KeyR", 3000); // 소총: 탄창 빼기, 끼우기, 장전 손잡이
  await press("Digit2", 1000);
  await fire(2, 400);
  await press("KeyR", 2400); // 권총: 탄창, 슬라이드
  await press("Digit1", 900);
  await press("Digit1", 1700); // 저격총
  await fire(1, 2000); // 쏜 뒤 노리쇠
  await press("KeyR", 4000); // 노리쇠 열기, 탄창, 노리쇠 닫기
  await press("Digit3", 1000);
  await fire(1, 900); // 칼 베기
  await m.down({ button: "right" });
  await sleep(60);
  await m.up({ button: "right" });
  await sleep(1500);
}

// 두 귀 32비트 실수 WAV
function wav2(l, r, rate) {
  const n = l.length;
  const b = Buffer.alloc(44 + n * 8);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(3, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 8, 28);
  b.writeUInt16LE(8, 32);
  b.writeUInt16LE(32, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 8, 40);
  for (let i = 0; i < n; i++) b.writeFloatLE(l[i], 44 + i * 8), b.writeFloatLE(r[i], 48 + i * 8);
  return b;
}

const ff = (a) => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...a]);
  if (r.status !== 0) throw new Error(`ffmpeg: ${String(r.stderr).slice(0, 300)}`);
};

// 스펙트로그램 (가로 시간, 세로 주파수 로그 20Hz~20kHz, 두 귀 평균, 오른쪽에 세기 범례)
export function spectrogram(file, out) {
  ff(["-i", file, "-lavfi", "aformat=channel_layouts=mono,showspectrumpic=s=1200x320:legend=1:scale=log:fscale=log:color=intensity:start=20:stop=20000", out]);
  return out;
}

async function scene(browser, url, s) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  await page.addInitScript({ content: `(${pointerLockStandIn})();(${audioTap})()` });
  await page.goto(url + s.query); // 맵은 볕골 (2-2-7 에서 옮겼다)
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
  const gpu = await liveGpu(page);
  await page.mouse.click(CX, CY);
  await page.waitForFunction(() => window.__tap.ready, null, { timeout: 10_000 });
  await page.evaluate((id) => (window.__tap.label = id), s.id);
  const t0 = Date.now();
  if (s.act) await s.act(page);
  else await sleep(s.seconds * 1000);
  await sleep(600);
  const rec = await pull(page);
  const info = await page.evaluate(() => ({ starts: window.__tap.starts, bot: window.__autoplay ? { events: window.__autoplay.events, kills: window.__autoplay.kills, ticks: window.__autoplay.ticks } : null }));
  await page.close();
  return { rec, gpu, errors, seconds: (Date.now() - t0) / 1000, ...info };
}

export async function recordScenes(clientDir, label, out) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-scene-"));
  await build(clientDir, dist);
  const stat = await serveStatic(dist, 5310);
  const browser = await launchLive();
  const results = [];
  try {
    for (const s of SCENES) {
      const r = await scene(browser, stat.url, s);
      const base = join(out, `${label}-${s.id}`);
      // 첫 누름(마우스 잠그는 클릭) 앞의 조용한 곳은 뺀다
      const from = Math.max(0, Math.round((r.rec.ctxOf(r.rec.presses[0]?.t ?? 0) - r.rec.t0) * r.rec.rate));
      const l = r.rec.xl.subarray(from);
      const rr = r.rec.xr.subarray(from);
      writeFileSync(`${base}.wav`, wav2(l, rr, r.rec.rate));
      ff(["-i", `${base}.wav`, "-c:a", "aac", "-b:a", "96k", `${base}.m4a`]);
      spectrogram(`${base}.wav`, `${base}.png`);
      let clips = 0;
      let peak = 0;
      for (let i = 0; i < l.length; i++) {
        const a = Math.max(Math.abs(l[i]), Math.abs(rr[i]));
        peak = Math.max(peak, a);
        if (a > 0.999) clips++;
      }
      // 귀 울림: 2~8kHz 사인 하나 (audio.js 의 ringing, 가까이 터진 폭발이나 섬광에 하얘졌을 때). 남기기로 한 하나라 따로 센다
      const isRing = (x) => x.kind === "발진기 sine" && x.freq >= 2000 && x.freq <= 8000;
      const rings = r.starts.filter((x) => x.made && isRing(x)).length;
      const made = r.starts.filter((x) => x.made && !isRing(x));
      const kinds = {};
      for (const x of made) kinds[x.kind] = (kinds[x.kind] ?? 0) + 1;
      const ev = r.bot?.events ?? [];
      results.push({
        id: s.id,
        doc: !!s.doc,
        seconds: +(l.length / r.rec.rate).toFixed(2),
        gpu: r.gpu,
        errors: r.errors,
        // 소리 그래프가 막 켜질 때 몇 백 표본이 빠질 때가 있다 (soundtap.mjs 의 '첫 누름부터' 와 같은 까닭). 소리 그래프는 마우스를
        // 잠그는 클릭에서 켜지므로, 녹음 처음 0.5초 안은 세지 않는다. 녹음 끝 0.3초도 세지 않는다: pull() 은 어긋난 뒤 8 토막 안에
        // 제자리로 돌아오는지로 끊김을 가리는데, 끝에는 뒤에 볼 토막이 없다 (장면 끝에 0.6초를 쉬고 받는다. 2026-10-12, 마지막 토막에서 -128)
        gaps: (r.rec.gapAt ?? []).filter((q) => q.s >= 0.5 && q.s < r.rec.x.length / r.rec.rate - 0.3).length,
        gapAt: r.rec.gapAt,
        clips,
        peakDb: +(20 * Math.log10(peak || 1e-9)).toFixed(2),
        starts: r.starts.length,
        files: r.starts.length - made.length - rings,
        rings,
        bursts: (r.bot?.events ?? []).filter((e) => e.type === "burst").length,
        made: made.length,
        madeKinds: kinds,
        hits: ev.filter((e) => e.type === "hit").length,
        heads: ev.filter((e) => e.type === "hit" && e.part === "head").length,
        kills: ev.filter((e) => e.type === "hit" && e.killed).length,
        knifeHits: ev.filter((e) => (e.type === "swing" || e.type === "stab") && e.hit === "target").length,
        // 3장: 걸음 소리(파일 이름으로 센다), 내 총소리, 남의 총소리와 그 거리
        steps: ev.filter((e) => e.type === "footstep").length,
        stepMaterials: [...new Set(ev.filter((e) => e.type === "footstep").map((e) => e.material))],
        shots: ev.filter((e) => e.type === "shot").length,
        enemyShots: ev.filter((e) => e.type === "enemyShot").length,
        enemyDist: (() => {
          const me = r.bot?.ticks;
          return ev.filter((e) => e.type === "enemyShot" && e.at).map((e) => {
            const t = me?.find((q) => q[0] >= e.tick) ?? me?.at(-1);
            return t ? +Math.hypot(e.at[0] - t[1], e.at[1] - t[2]).toFixed(1) : null;
          });
        })(),
        playerHits: ev.filter((e) => e.type === "playerHit").length,
        events: ev,
        wav: `${base}.wav`,
        m4a: `${base}.m4a`,
        png: `${base}.png`,
      });
    }
  } finally {
    await browser.close();
    stat.stop();
  }
  return results;
}

export function judgeScenes(res) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const g = (id) => res.find((r) => r.id === id);
  add("콘솔 오류 없음", res.every((r) => !r.errors.length), res.flatMap((r) => r.errors).join(" / ") || 0);
  add("녹음에 빠진 토막이 없다 (소리 그래프가 켜지고 0.5초 뒤부터 끝 0.3초 앞까지)", res.every((r) => r.gaps === 0), res.map((r) => `${r.id} ${r.gaps}`).join(", "));
  add("장면이 일어났다: 칼이 군인에 닿고 쓰러뜨린다", g("칼").knifeHits >= 2 && g("칼").kills >= 1, `닿음 ${g("칼").knifeHits}, 쓰러뜨림 ${g("칼").kills}`);
  add("장면이 일어났다: 맞히고 쓰러뜨린다", g("맞히고_쓰러뜨리기").hits >= 5 && g("맞히고_쓰러뜨리기").kills >= 2, `맞힘 ${g("맞히고_쓰러뜨리기").hits}, 쓰러뜨림 ${g("맞히고_쓰러뜨리기").kills}, 내가 맞음 ${g("맞히고_쓰러뜨리기").playerHits}`);
  add("장면이 일어났다: 머리를 맞힌다", g("머리_맞히기").heads >= 2, `머리 ${g("머리_맞히기").heads}`);
  // 3장 소리 고치기: 걷는 장면 셋에서 실제로 걸었고, 총 장면에서 쏘았고, 남의 총소리가 났는가
  for (const id of ["트인_큰길_걷기", "지붕_덮인_시장_골목_걷기", "우물터_돌바닥_걷기"]) {
    const r = g(id);
    add(`장면이 일어났다: ${id.replace(/_/g, " ")} (걸음 소리가 났다)`, (r?.steps ?? 0) >= 6, `걸음 ${r?.steps ?? 0}, 시작된 소리 ${r?.starts ?? 0}`);
  }
  // 무기 넷 쏘기는 플레이 프로그램 없이 사람처럼 키와 마우스로 하는 장면이라 봇 기록이 없다.
  // 그래서 시작된 소리 수와 귀 울림(가까이 터진 수류탄이 낸다)으로 장면이 일어났는지 본다
  const four = g("무기_넷_쏘기");
  add("장면이 일어났다: 무기 넷을 쏘고 수류탄을 터뜨렸다", (four?.starts ?? 0) >= 40 && (four?.rings ?? 0) >= 1, `시작된 소리 ${four?.starts ?? 0}, 귀 울림 ${four?.rings ?? 0}`);
  const far = g("남의_총소리");
  add("장면이 일어났다: 남이 쏘는 소리를 들었다", (far?.enemyShots ?? 0) >= 2, `남의 총소리 ${far?.enemyShots ?? 0}발, 거리 ${far?.enemyDist?.join(", ") ?? "-"}m`);
  // 게임 안 소리는 모두 녹음을 다듬은 파일이다. 그 자리에서 만든 소리(발진기, 풀지 않고 만든 버퍼)는 귀 울림 하나만 남겼고
  // 이 장면들에서는 귀가 울 만큼 가까이 터지지 않는다 (docs/기획서.md '2-1 더함. 총과 손의 소리' 의 소리 목록)
  for (const r of res) {
    add(`${r.id}: 그 자리에서 만든 소리 0 (시작된 소리 ${r.starts}개가 파일과 귀 울림)`, r.starts > 0 && r.made === 0, `만든 소리 ${r.made}${r.made ? ` (${Object.entries(r.madeKinds).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}, 파일 ${r.files}, 귀 울림 ${r.rings}`);
    // 봇 기록이 없는 장면(사람처럼 하는 장면)은 터짐을 셀 수 없어 하나까지로 본다
    const cap = r.events.length ? r.bursts : 1;
    add(`${r.id}: 귀 울림은 수류탄 터짐마다 많아야 하나`, r.rings <= cap, `귀 울림 ${r.rings}, 터짐 ${r.events.length ? r.bursts : "셀 수 없다"}`);
  }
  add("클리핑 0 (두 귀, 장면 모두)", res.every((r) => r.clips === 0), res.map((r) => `${r.id} ${r.clips}`).join(", "));
  return checks;
}

// 고치기 전과 고친 뒤의 스펙트로그램을 장면마다 나란히 (왼쪽 고치기 전, 오른쪽 고친 뒤)
async function sideBySide(beforeDir, afterRes, out) {
  const browser = await launchLive();
  try {
    const files = [];
    const labels = [];
    for (const r of afterRes.filter((x) => x.doc)) {
      const b = join(beforeDir, `고치기전-${r.id}.png`);
      if (!existsSync(b)) throw new Error(`고치기 전 그림이 없다: ${b}`);
      files.push(b, r.png);
      labels.push(`고치기 전, ${r.id.replace(/_/g, " ")}`, `고친 뒤, ${r.id.replace(/_/g, " ")}`);
    }
    await sheet(browser, files, labels, out, 2, 760);
  } finally {
    await browser.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("soundscene");
  const res = await recordScenes(CLIENT_DIR, LABEL, out);
  console.log(`소리 장면 (${CLIENT_DIR}, 화면 없는 크롬, ${res[0]?.gpu ?? ""})`);
  console.log(table(["장면", "길이", "최고 dBFS", "시작된 소리", "파일", "귀 울림", "만든 소리", "맞힘", "머리", "쓰러뜨림", "칼 닿음", "내가 맞음"], res.map((r) => [r.id, `${r.seconds}s`, String(r.peakDb), String(r.starts), String(r.files), String(r.rings), String(r.made), String(r.hits), String(r.heads), String(r.kills), String(r.knifeHits), String(r.playerHits)])));
  const checks = judgeScenes(res);
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  writeFileSync(join(out, `${LABEL}-결과.json`), JSON.stringify({ label: LABEL, client: CLIENT_DIR, res, checks }, null, 1));
  if (BEFORE) {
    const pic = join(out, "고치기전_고친뒤_스펙트로그램.png");
    await sideBySide(resolve(BEFORE), res, pic);
    console.log(`나란한 그림: ${pic}`);
    if (DOC) {
      const docs = join(ROOT, "docs", "실제화면");
      // 2장의 그림(소리장면_스펙트로그램_고치기전_고친뒤.png)은 그때 장면 넷을 담은 것이라 덮지 않는다 (2026-11-02)
      copyFileSync(pic, join(docs, "소리장면_스펙트로그램_걷기와_총소리.png"));
      // 사람이 두 귀로 견줄 장면만 docs 에 둔다 (doc: true). 2장 장면들의 파일은 그때 두어 그대로 있다
      for (const r of res.filter((x) => x.doc)) {
        copyFileSync(join(resolve(BEFORE), `고치기전-${r.id}.m4a`), join(docs, `소리장면_${r.id}_고치기전.m4a`));
        copyFileSync(r.m4a, join(docs, `소리장면_${r.id}_고친뒤.m4a`));
      }
      console.log(`docs/실제화면/ 에 소리장면_*.m4a 와 그림을 두었다`);
    }
  }
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
