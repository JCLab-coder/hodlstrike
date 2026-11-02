// 발소리 검사 (docs/소리.md 3.1 의 표를 읽는다, docs/하네스.md 42장).
//
// 2026-11-02 저자가 시험 서버에서 '이 발자국 소리 어떻게 좀 개선이 안 될까? 탁탁탁...' 이라고 했다. 그 느낌을 숫자로 바꿔
// 진짜 녹음(docs/소리.md 2.1)과 같은 셈으로 잰다.
//
//   1) 소리 파일 (브라우저 없이, 빠르다): 바닥 재질마다 변주 수, 걸음 하나하나의 앞머리와 봉우리 솟음과 몸통 몫과
//      높은 쪽 몫과 닿는 횟수, 그리고 변주끼리 크기와 무게중심이 얼마나 흩어졌는지와 파형이 얼마나 닮았는지.
//   2) 배포 빌드에서 걸어 보기 (실제 크롬, 실제 시계, 두 귀 녹음): 재질마다 그 바닥을 걷는 자리까지 플레이 프로그램이
//      사람처럼 걸어가게 하고, 닿기 바로 앞 몇 초를 녹음해 걸음을 하나씩 잘라 잰다. 이어지는 두 걸음이 같은 소리인지,
//      걸음마다 크기가 흔들리는지를 본다 (파일이 여러 개여도 틀 때 같은 것만 고르면 '탁탁탁' 은 그대로다).
//   2026-11-02 까지 나무는 상자 위에서만 밟아 걸어 보기에서 빠졌다. 1층 실내의 나무 바닥이 생겨 이제 걷는다.
//
//   cd harness && npm run soundstep
//   cd harness && npm run soundstep -- --files                              # 파일만
//   cd harness && npm run soundstep -- --client <다른 폴더>/client --label 고치기전
// 결과: harness-output/soundstep-<시각>/<label>-결과.json, 걸음_*.wav, 걷기_*.wav

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildColliders, groundMaterialAt } from "../client/src/sim/collision.js";
import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, plan, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { build, serveStatic } from "./playlive.mjs";
import { readStepTargets } from "./soundlimits.mjs";
import { footstep, pairStats, stepOnsets, stepSpread, wav } from "./soundlib.mjs";
import { audioTap, pull } from "./soundtap.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
const FILES_ONLY = args.includes("--files");
const RATE = 48000;
const STEP_S = 0.3; // 걸음 하나를 자르는 길이
const WALK_S = 7; // 걸어 보기에서 재는 마지막 몇 초
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 바닥 재질: 평면도의 이름과 소리 파일 이름
export const MATERIALS = [
  { id: "dirt", name: "다진 흙", walk: [74, 12], note: "동쪽 큰길" },
  // 2026-11-02: 타일과 철판의 끝 자리를 들어오는 쪽의 반대편 끝으로 옮겼다. 구역 가운데에 세우면 들어온 쪽에서
  // 가운데까지만 걸어 타일 1.45초(세 걸음), 철판 1.2초(한두 걸음)였다. 반대편 끝에 세우면 구역을 가로질러 걷는다.
  // 철판은 남문 쪽에서 들어오므로 북쪽 끝(y=57)이다. 남쪽 끝(y=51)로 두었더니 0.72초에 0걸음이었다
  { id: "tile", name: "닳은 타일", walk: [16, 58], note: "장터 (북쪽 깊은 쪽까지 가로지른다)" },
  { id: "stone", name: "돌", walk: [80, 66], note: "우물터" },
  { id: "metal", name: "녹슨 철판", walk: [84, 57], note: "우물터 남문 앞 (남문에서 들어와 북쪽 끝까지)" },
  // 2026-11-02: 1층 실내가 들어오면서 나무 바닥을 밟을 수 있게 됐다 (docs/맵.md 3.15). 시장 골목 가게는
  // 장마당 쪽 동문이 가까워 봇이 그리로 들어오므로, 끝 자리를 반대편인 서쪽 끝에 두어 집을 가로질러 걷게 한다
  { id: "wood", name: "나무", walk: [29, 13], note: "시장 골목 가게 안 (동문으로 들어와 서쪽 끝까지)" },
];

// ------------------------------------------------------------ 소리 파일

function decode(path) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", path, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg 실패 ${path}`);
  const o = new Float32Array(r.stdout.length / 4);
  for (let i = 0; i < o.length; i++) o[i] = r.stdout.readFloatLE(i * 4);
  return o;
}

const mid = (v) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)] : null);
const sd = (v) => {
  if (v.length < 2) return 0;
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
};

export function measureFiles(dir = join(ROOT, "assets", "sounds")) {
  const out = {};
  for (const m of MATERIALS) {
    const files = readdirSync(dir).filter((f) => new RegExp(`^footstep_${m.id}_\\d+\\.`).test(f)).sort();
    if (!files.length) continue;
    const xs = files.map((f) => decode(join(dir, f)));
    const ms = xs.map((x) => footstep(x, RATE));
    const pairs = pairStats(xs, RATE);
    const cent = ms.map((x) => x.centroid);
    const two = ms.filter((x) => x.contacts >= 2);
    out[m.id] = {
      name: m.name,
      variants: files.length,
      files,
      attackMs: mid(ms.map((x) => x.attackMs)),
      crestDb: mid(ms.map((x) => x.crestDb)),
      bodyShare: mid(ms.map((x) => x.bodyShare)),
      sharpShare: mid(ms.map((x) => x.sharpShare)),
      twoShare: +(two.length / ms.length).toFixed(2),
      gapMs: mid(two.map((x) => x.gapMs)),
      loudSd: +sd(ms.map((x) => x.loudDb)).toFixed(2),
      centroidSpread: +((sd(cent) / (cent.reduce((s, v) => s + v, 0) / cent.length)) * 100).toFixed(1),
      similarMid: pairs.mid,
      similarTop: pairs.top,
      lengths: ms.map((x) => x.length),
    };
  }
  return out;
}

// ------------------------------------------------------------ 배포 빌드에서 걸어 보기

async function walkOn(browser, url, m, out, label) {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  await page.addInitScript({ content: `(${pointerLockStandIn})();(${audioTap})()` });
  await page.goto(`${url}?play=${encodeURIComponent(`goto:${m.walk[0]},${m.walk[1]}`)}&seed=1`);
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
  const gpu = await liveGpu(page);
  await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
  await page.waitForFunction(() => window.__tap.ready, null, { timeout: 10_000 });
  await page.waitForFunction(() => window.__autoplay?.done === true, null, { timeout: 180_000 });
  await sleep(250);
  const rec = await pull(page);
  const ticks = await page.evaluate(() => window.__autoplay.ticks);
  await page.close();

  // 걸어온 길의 끝에서, 그 바닥을 밟고 있던 동안만 자른다 (틱 기록의 자리로 재질을 안다).
  // 늘 마지막 WALK_S 초를 자르던 처음 판은 그 앞의 다른 바닥까지 끌어와 '그 바닥 몫' 이 0.17 까지 떨어졌다 (2026-11-02)
  const boxes = buildColliders(plan);
  const matOf = (t) => groundMaterialAt(boxes, t[1], t[2], t[3], 0.4);
  let back = 0;
  while (back < ticks.length && back < WALK_S * 60 && matOf(ticks[ticks.length - 1 - back]) === m.id) back++;
  const lastTicks = ticks.slice(ticks.length - Math.max(1, back));
  const mats = {};
  for (const t of lastTicks) mats[matOf(t)] = (mats[matOf(t)] ?? 0) + 1;
  const seconds = Math.min(WALK_S, back / 60);
  const from = Math.max(0, rec.x.length - Math.round(seconds * RATE));
  const seg = rec.x.subarray(from);
  writeFileSync(join(out, `${label}-걷기_${m.name}.wav`), wav(seg, RATE));
  // 걸음 사이 금은 걸음 하나 반(0.3초). 걸음 사이가 0.44초니 뒤꿈치와 앞꿈치(15~90ms)를 두 걸음으로 세지 않는다.
  // 봉우리를 둘레와 견주는 셈이라 유별나게 큰 걸음이 조용한 걸음을 가리지 않는다 (까닭은 soundlib.mjs 의 stepOnsets)
  const onsets = stepOnsets(seg, RATE, { minGapS: 0.3 });
  const steps = [];
  for (const o of onsets) {
    const s = seg.subarray(o.at, o.at + Math.round(STEP_S * RATE));
    if (s.length < Math.round(STEP_S * RATE)) continue; // 토막 끝에 잘린 걸음은 재지 않는다 (크기를 견주려면 창이 같아야 한다)
    steps.push({ x: s, m: footstep(s, RATE) });
  }
  const spread = steps.length >= 2 ? stepSpread(steps.map((s) => ({ x: s.x, m: { loudDb: s.m.loudDb, centroid: s.m.centroid } })), RATE) : null;
  return {
    id: m.id,
    name: m.name,
    at: lastTicks.at(-1)?.slice(1, 3) ?? null,
    want: m.walk,
    onMaterial: +((mats[m.id] ?? 0) / Math.max(1, lastTicks.length)).toFixed(2),
    seconds: +seconds.toFixed(2),
    mats,
    steps: steps.length,
    gpu,
    errors,
    // 빠진 토막은 소리 그래프가 켜지고 0.5초 뒤부터 녹음 끝 0.3초 앞까지만 센다 (soundtap.mjs 와 같은 까닭:
    // 그래프가 막 켜질 때 몇 백 표본이 빠지고, 끝에는 뒤에 볼 토막이 없어 끊김을 가릴 수 없다)
    gaps: (rec.gapAt ?? []).filter((q) => q.s >= 0.5 && q.s < rec.x.length / RATE - 0.3).length,
    attackMs: mid(steps.map((s) => s.m.attackMs)),
    crestDb: mid(steps.map((s) => s.m.crestDb)),
    bodyShare: mid(steps.map((s) => s.m.bodyShare)),
    sharpShare: mid(steps.map((s) => s.m.sharpShare)),
    twoShare: steps.length ? +(steps.filter((s) => s.m.contacts >= 2).length / steps.length).toFixed(2) : null,
    loudDbs: steps.map((s) => +s.m.loudDb.toFixed(2)), // 모아서 재는 흩어짐에 쓴다 (judgeSteps)
    ...(spread ?? {}),
  };
}

export async function walkAll(clientDir, out, label) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-step-"));
  await build(clientDir, dist);
  const stat = await serveStatic(dist, 5312);
  const browser = await launchLive();
  const res = [];
  try {
    for (const m of MATERIALS.filter((m) => m.walk)) res.push(await walkOn(browser, stat.url, m, out, label));
  } finally {
    await browser.close();
    stat.stop();
  }
  return res;
}

// ------------------------------------------------------------ 판정

export function judgeSteps(files, walks, T) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const list = MATERIALS.filter((m) => files[m.id]);
  add(`바닥 재질 다섯의 발소리 파일이 모두 있다`, list.length === MATERIALS.length, `${list.length}개 (${list.map((m) => m.name).join(", ")})`);
  const few = list.filter((m) => files[m.id].variants < T.variants);
  add(`재질마다 변주 ${T.variants}개 이상`, !few.length, list.map((m) => `${m.name} ${files[m.id].variants}`).join(", "));
  const slow = list.filter((m) => files[m.id].attackMs < T.attackMs);
  add(`앞머리 가운데값 ${T.attackMs}ms 이상 (딱딱한 클릭이 아니다)`, !slow.length, list.map((m) => `${m.name} ${files[m.id].attackMs}`).join(", "));
  const sharpPeak = list.filter((m) => files[m.id].crestDb >= T.crestDb);
  add(`봉우리 솟음 가운데값 ${T.crestDb}dB 아래`, !sharpPeak.length, list.map((m) => `${m.name} ${files[m.id].crestDb}`).join(", "));
  const thin = list.filter((m) => files[m.id].bodyShare < (m.id === "dirt" ? T.bodyDirt : T.bodyOther));
  add(`몸통 몫: 다진 흙 ${T.bodyDirt * 100}% 이상, 나머지 ${T.bodyOther * 100}% 이상`, !thin.length, list.map((m) => `${m.name} ${(files[m.id].bodyShare * 100).toFixed(1)}%`).join(", "));
  const bright = list.filter((m) => files[m.id].sharpShare >= (m.id === "dirt" ? T.sharpDirt : T.sharpOther));
  add(`높은 쪽 몫 가운데값: 다진 흙 ${T.sharpDirt * 100}% 아래, 나머지 ${T.sharpOther * 100}% 아래`, !bright.length, list.map((m) => `${m.name} ${(files[m.id].sharpShare * 100).toFixed(1)}%`).join(", "));
  const once = list.filter((m) => files[m.id].twoShare < T.twoShare);
  const pooled = list.reduce((s, m) => s + files[m.id].twoShare * files[m.id].variants, 0) / list.reduce((s, m) => s + files[m.id].variants, 0);
  add(`두 번 닿은 걸음 몫: 재질마다 ${T.twoShare} 이상, 모두 모아 ${T.twoSharePooled} 이상 (뒤꿈치와 앞꿈치)`, !once.length && pooled >= T.twoSharePooled, `모아 ${pooled.toFixed(2)}, ${list.map((m) => `${m.name} ${files[m.id].twoShare}`).join(", ")}`);
  const gapBad = list.filter((m) => files[m.id].gapMs === null || files[m.id].gapMs < T.gapLo || files[m.id].gapMs > T.gapHi);
  add(`두 닿음 사이 ${T.gapLo}~${T.gapHi}ms`, !gapBad.length, list.map((m) => `${m.name} ${files[m.id].gapMs ?? "-"}ms`).join(", "));
  const flat = list.filter((m) => files[m.id].loudSd < T.loudSd);
  add(`변주끼리 크기 흩어짐 ${T.loudSd}dB 이상`, !flat.length, list.map((m) => `${m.name} ${files[m.id].loudSd}dB`).join(", "));
  const same = list.filter((m) => files[m.id].centroidSpread < T.centroidSpread);
  add(`변주끼리 무게중심 흩어짐 ${T.centroidSpread}% 이상`, !same.length, list.map((m) => `${m.name} ${files[m.id].centroidSpread}%`).join(", "));
  const alike = list.filter((m) => files[m.id].similarMid >= T.variantSimilar);
  add(`변주끼리 파형 상관: 짝 가운데값 ${T.variantSimilar} 아래`, !alike.length, list.map((m) => `${m.name} ${files[m.id].similarMid} (가장 닮은 짝 ${files[m.id].similarTop})`).join(", "));
  if (!walks) return checks;
  // 철판 구역은 4m x 8m 라 가로질러도 두 걸음이다 (평면도의 well_gate_plate). 재질마다 둘 이상, 모두 모아 열 이상으로 본다
  const steps = walks.reduce((n, w) => n + w.steps, 0);
  add("걸어 보기: 재질마다 그 바닥만 밟으며 두 걸음 이상, 모두 모아 열 걸음 이상", walks.every((w) => w.onMaterial >= 0.9 && w.steps >= 2) && steps >= 10, `모두 ${steps}걸음. ${walks.map((w) => `${w.name} ${w.steps}걸음 (${w.seconds}초, 그 바닥 몫 ${w.onMaterial})`).join(", ")}`);
  add("걸어 보기: 콘솔 오류 없음, 녹음에 빠진 토막 없음", walks.every((w) => !w.errors.length && w.gaps === 0), walks.map((w) => `${w.name} 오류 ${w.errors.length}, 빠짐 ${w.gaps}`).join(", "));
  // 걸음마다 크기 흩어짐은 바닥마다의 평균을 뺀 모든 걸음을 모아서 본다. 바닥 하나로는 믿을 수 없다 (2026-11-02):
  // 걸음 여섯으로 잰 흩어짐이 같은 빌드에서 1.12dB 와 3.59dB 로 갈렸다. 그 바닥(돌)의 변주 여덟은 크기가 2.61dB
  // 벌어져 있고 걸음마다 자루에서 서로 다른 변주를 꺼내는데도 그렇다. 표본 여섯으로 흩어짐을 재면 그만큼 흔들린다.
  // 바닥마다의 변주 흩어짐은 소리 파일에서(위의 '변주끼리 크기 흩어짐'), 바닥마다 소리가 되풀이되지 않는 것은
  // 이어지는 두 걸음 상관과 같은 소리 연속으로 본다. 둘 다 걸음이 적어도 흔들리지 않는 셈이다
  const spread = walks.flatMap((w) => {
    const v = w.loudDbs ?? [];
    const mean = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
    return v.map((q) => q - mean);
  });
  const pooledSd = +Math.sqrt(spread.reduce((a, b) => a + b * b, 0) / Math.max(1, spread.length)).toFixed(2);
  add(
    `걸어 보기: 걸음마다 크기 흩어짐 ${T.walkLoudSd}dB 이상 (바닥마다의 평균을 뺀 모든 걸음을 모아서)`,
    spread.length >= 10 && pooledSd >= T.walkLoudSd,
    `모아 ${pooledSd}dB (걸음 ${spread.length}개). 바닥마다 ${walks.map((w) => `${w.name} ${w.loudSd ?? "-"}dB (${w.steps}걸음)`).join(", ")}`,
  );
  const rep = walks.filter((w) => (w.pairTop ?? 1) >= T.stepSimilar);
  add(`걸어 보기: 이어지는 두 걸음 파형 상관 ${T.stepSimilar} 아래`, !rep.length, walks.map((w) => `${w.name} ${w.pairTop ?? "-"}`).join(", "));
  const run = walks.filter((w) => (w.sameRun ?? 1) > T.sameRun);
  add(`걸어 보기: 같은 소리가 이어진 연속 ${T.sameRun}`, !run.length, walks.map((w) => `${w.name} ${w.sameRun ?? "-"}`).join(", "));
  return checks;
}

// ------------------------------------------------------------ 돌리기

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("soundstep");
  const T = readStepTargets();
  const files = measureFiles(join(CLIENT_DIR, "..", "assets", "sounds"));
  console.log(`\n1) 발소리 파일 (${Object.keys(files).length} 재질)\n`);
  console.log(
    table(
      ["재질", "변주", "앞머리 ms", "봉우리 솟음 dB", "몸통 몫", "높은 쪽 몫", "두 번 닿음", "사이 ms", "변주끼리 크기", "무게중심 흩어짐", "짝 닮음 가운데/가장 큰"],
      MATERIALS.filter((m) => files[m.id]).map((m) => {
        const f = files[m.id];
        return [m.name, String(f.variants), String(f.attackMs), String(f.crestDb), `${(f.bodyShare * 100).toFixed(1)}%`, `${(f.sharpShare * 100).toFixed(1)}%`, String(f.twoShare), String(f.gapMs ?? "-"), `${f.loudSd}dB`, `${f.centroidSpread}%`, `${f.similarMid} / ${f.similarTop}`];
      }),
    ),
  );
  let walks = null;
  if (!FILES_ONLY) {
    walks = await walkAll(CLIENT_DIR, out, LABEL);
    console.log(`\n2) 배포 빌드에서 걸어 보기 (화면 없는 크롬, ${walks[0]?.gpu ?? ""})\n`);
    console.log(
      table(
        ["바닥", "선 자리", "그 바닥 몫", "걸음", "앞머리 ms", "봉우리 솟음 dB", "몸통 몫", "높은 쪽 몫", "두 번 닿음", "걸음마다 크기", "이웃 닮음", "같은 소리 연속"],
        walks.map((w) => [`${w.name} (${w.note ?? ""}${w.want.join(", ")})`, w.at ? w.at.map((v) => v.toFixed(1)).join(", ") : "-", String(w.onMaterial), String(w.steps), String(w.attackMs ?? "-"), String(w.crestDb ?? "-"), `${((w.bodyShare ?? 0) * 100).toFixed(1)}%`, `${((w.sharpShare ?? 0) * 100).toFixed(1)}%`, String(w.twoShare ?? "-"), `${w.loudSd ?? "-"}dB`, String(w.pairTop ?? "-"), String(w.sameRun ?? "-")]),
      ),
    );
  }
  const checks = judgeSteps(files, walks, T);
  console.log();
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  writeFileSync(join(out, `${LABEL}-결과.json`), JSON.stringify({ label: LABEL, client: CLIENT_DIR, targets: T, files, walks, checks }, null, 1));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
