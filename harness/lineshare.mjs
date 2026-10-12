// 소리 파일마다 줄 음 몫 (soundlib.mjs 의 lineShare). 진짜 녹음과 만든 소리를 같은 셈으로 견줄 때 쓴다.
//   node lineshare.mjs 파일... [--events]   # --events: 긴 녹음을 소리마다(-30dB 위가 이어진 곳) 잘라 따로 잰다
import { spawnSync } from "node:child_process";
import { lineShare } from "./soundlib.mjs";

export function decode(file, rate = 48000) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`${file}: ${String(r.stderr).slice(0, 200)}`);
  return new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 4);
}

// -30dB(가장 큰 10ms 크기 기준) 위가 이어진 곳마다, 0.15초 안의 틈은 잇는다. 앞뒤 20ms 를 붙인다
export function events(x, rate, db = 30, gapS = 0.15) {
  const w = Math.round(0.01 * rate);
  const env = [];
  for (let s = 0; s + w <= x.length; s += w) {
    let e = 0;
    for (let i = s; i < s + w; i++) e += x[i] * x[i];
    env.push(Math.sqrt(e / w));
  }
  const th = Math.max(...env) * 10 ** (-db / 20);
  const out = [];
  let cur = null;
  env.forEach((v, i) => {
    if (v >= th) {
      if (cur && i - cur[1] <= gapS * 100) cur[1] = i;
      else out.push((cur = [i, i]));
    }
  });
  return out.map(([a, b]) => x.subarray(Math.max(0, (a - 2) * w), Math.min(x.length, (b + 3) * w)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const ev = args.includes("--events");
  for (const f of args.filter((a) => !a.startsWith("--"))) {
    const x = decode(f);
    const parts = ev ? events(x, 48000) : [x];
    const r = parts.map((p) => lineShare(p, 48000));
    const worst = r.reduce((a, b) => (b.share > a.share ? b : a));
    console.log(`${(worst.share * 100).toFixed(1).padStart(5)}%  ${String(worst.lines).padEnd(18)} ${ev ? `소리 ${r.length}개, 가운데값 ${(r.map((q) => q.share).sort((a, b) => a - b)[r.length >> 1] * 100).toFixed(1)}%  ` : ""}${f.split("/").slice(-2).join("/")}`);
  }
}
