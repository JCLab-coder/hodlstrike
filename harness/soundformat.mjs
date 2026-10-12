// 소리 파일 형식 고르기 (docs/하네스.md 27장). tools/sounds.py 로 만든 소리를 형식마다 인코딩해, 실제 크롬(화면 없음)에서
// decodeAudioData 로 풀고, 다듬은 원본(WAV)과 견주어 앞에 붙은 무음(인코더 지연)을 잰다. 기준은 docs/기획서.md 소리 표의
// '풀었을 때 앞 무음' 과 '소리 파일 전체'. 앞 무음은 두 가지로 잰다: 풀린 소리에서 가장 큰 크기의 10% 를 처음 넘는 곳,
// 그리고 원본과 처음 0.1초 파형이 가장 잘 겹치는 어긋남(0~60ms).
//
//   cd harness && npm run soundformat

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

import { exitWith, launchLive, ROOT, table } from "./lib.mjs";
import { readSoundTargets } from "./soundtap.mjs";

const FORMATS = ["ogg", "webm", "mp3", "m4a", "wav"]; // Vorbis 는 이 맥의 ffmpeg 에 libvorbis 가 없어 뺐다
const TYPES = { ".ogg": "audio/ogg", ".webm": "audio/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".html": "text/html" };

function make(dir, format) {
  const args = ["-I", join(ROOT, "tools", "sounds.py"), ...(format ? ["--out", dir, "--format", format] : ["--wav", dir])];
  const r = spawnSync("python3", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`tools/sounds.py: ${r.stderr}`);
}

const base = mkdtempSync(join(tmpdir(), "hodlstrike-soundformat-"));
make(join(base, "wav"));
for (const f of FORMATS) make(join(base, f.replace(".", "_")), f);
const server = createServer((req, res) => {
  const p = join(base, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }), res.end("<!doctype html><title>소리 형식</title>");
  try {
    const body = readFileSync(p);
    res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((ok) => server.listen(5308, "127.0.0.1", ok));
const browser = await launchLive();
const T = readSoundTargets();
const rows = [];
let pick = null;
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:5308/");
  const names = readdirSync(join(base, "wav")).map((f) => f.replace(/\.wav$/, ""));
  for (const f of FORMATS) {
    const dir = f.replace(".", "_");
    const ext = f.split(".").at(-1);
    const r = await page.evaluate(
      async ({ dir, ext, names }) => {
        const ctx = new OfflineAudioContext(1, 48000, 48000);
        const get = async (url) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
        const out = [];
        for (const n of names) {
          try {
            const ref = (await get(`/wav/${n}.wav`)).getChannelData(0);
            const d = (await get(`/${dir}/${n}.${ext}`)).getChannelData(0);
            let top = 0;
            for (const v of d) top = Math.max(top, Math.abs(v));
            const lead = d.findIndex((v) => Math.abs(v) > top * 0.1);
            const refLead = ref.findIndex((v) => Math.abs(v) > top * 0.1);
            // 원본과 가장 잘 겹치는 어긋남 (0~60ms, 처음 0.1초)
            let best = 0;
            let bestLag = 0;
            for (let lag = 0; lag < 2880; lag += 1) {
              let s = 0;
              for (let i = 0; i < 4800; i++) s += ref[i] * (d[i + lag] ?? 0);
              if (s > best) (best = s), (bestLag = lag);
            }
            out.push({ n, leadMs: ((lead - refLead) / 48), lagMs: bestLag / 48, extraMs: ((d.length - ref.length) / 48) });
          } catch (e) {
            out.push({ n, error: String(e) });
          }
        }
        return out;
      },
      { dir, ext, names },
    );
    const bytes = readdirSync(join(base, dir)).reduce((s, x) => s + statSync(join(base, dir, x)).size, 0);
    const bad = r.filter((x) => x.error);
    const worst = Math.max(...r.filter((x) => !x.error).map((x) => Math.max(x.leadMs, x.lagMs)));
    const ok = !bad.length && worst <= T.leadMs && bytes / 1024 <= T.budgetKB;
    rows.push([f, `${(bytes / 1024).toFixed(1)}KB`, bad.length ? `풀지 못함 ${bad.length} (${bad[0].error.slice(0, 60)})` : `${worst.toFixed(2)}ms`, ok ? "○" : "×"]);
    // 기준을 지킨 것 가운데 앞 무음이 가장 짧은 것 (앞 무음은 내 총소리 늦음에 그대로 더해진다)
    if (ok && (!pick || worst < pick.worst)) pick = { f, worst };
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`소리 형식 (소리 ${readdirSync(join(base, "wav")).length}개, 기준: 앞 무음 ${T.leadMs}ms 안, 전체 ${T.budgetKB}KB 안)`);
console.log(table(["형식", "전체 크기", "풀었을 때 앞 무음 (가장 긴)", "기준"], rows));
console.log(pick ? `고른 형식: ${pick.f} (기준을 지킨 것 가운데 앞 무음이 가장 짧다, ${pick.worst.toFixed(2)}ms)` : "기준을 지킨 형식이 없다");
exitWith(pick ? 0 : 1, "기준에 맞는 형식이 없다");
