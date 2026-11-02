// 총과 손의 소리 검사 (편 마무리에서 돈다, docs/하네스.md 27장). 목표는 docs/기획서.md '2-1 더함. 총과 손의 소리' 의 표.
// 배포 빌드(`vite build`, 하네스 통로가 없다)의 코드는 건드리지 않는다. 페이지가 열리기 전에 넣는 스크립트(audioTap)가
// AudioNode.connect 를 감싸, 소리가 AudioContext 의 destination 으로 가는 길 사이에 갈림길 하나를 둔다. 갈림길은 소리를 그대로
// destination 으로 보내고, 같은 소리를 AudioWorklet 으로 받아 토막(많아야 4096 표본)마다 시작 표본 번호(currentFrame)와 함께 적는다.
// 실제 크롬(화면 없음, 그래픽 카드)에서 실제 시계로, 크롬 안으로 넣는 진짜 키와 마우스로 무기마다 꺼내고, 쏘고, 연사하고,
// 빈 방아쇠를 당기고, 장전하고, 칼을 휘두르고 찌른다. 누른 시각(이벤트의 timeStamp)도 페이지 안에서 적는다.
// 소리 시각은 AudioContext.getOutputTimestamp 로 실제 시계(performance.now)로 옮겨, 누른 뒤 소리가 들리기까지 늦음을 잰다.
// 녹음을 누른 시각으로 잘라 소리마다 soundlib.mjs 로 잰다.
//
//   cd harness && npm run sounds                                        # 이 폴더의 client
//   cd harness && npm run sounds -- --client <다른 폴더>/client --label 고치기전
// 결과: harness-output/sounds-<시각>/<label>-녹음.wav (전체), <label>-소리/*.wav (소리마다), <label>-결과.json, 그림

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildColliders, rayBoxes } from "../client/src/sim/collision.js";
import { rayBox } from "../client/src/sim/raycast.js";
import { build, serveStatic } from "./playlive.mjs";
import { CLIENT, exitWith, launchLive, liveGpu, makeOutDir, plan, pointerLockStandIn, ROOT, table, VIEWPORT } from "./lib.mjs";
import { readBudget, readShotTargets } from "./soundlimits.mjs";
import { lineShare, measure, onsetOf, reverb, sections, similarity, differ, wav } from "./soundlib.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const CLIENT_DIR = resolve(opt("--client", CLIENT));
const LABEL = opt("--label", "지금");
// --block: 첫 블록(시험장)에서 같은 것을 재어 견준다 (docs/하네스.md 41장의 '견줄 바탕')
const BLOCK = args.includes("--block");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CX = VIEWPORT.width / 2;
const CY = VIEWPORT.height / 2;

// ------------------------------------------------------------ 페이지가 열리기 전에 넣는 갈림길

// opts.dry: 공간 꼬리(ConvolverNode 의 출력)를 잇지 않는다. 총과 손의 소리 검사는 무기 자체의 소리를 견주려고 끄고 잰다
// (2-17 부터 모든 소리에 같은 공간 꼬리가 붙어, 켠 채로는 권총과 소총의 길이가 꼬리로 같아졌다). 공간 꼬리는 soundworld.mjs 가 잰다
export function audioTap(opts = {}) {
  const tap = (window.__tap = { chunks: [], stamps: [], presses: [], label: null, rate: 0, ready: false, dry: !!opts.dry });
  const connect = AudioNode.prototype.connect;
  const buses = new WeakMap();
  // 128 표본마다 currentFrame 이 앞 토막에 이어지는지 본다. 끊기면(빠지거나 겹치면) 그때까지를 보내고 새 토막을 시작해,
  // 토막마다 시작 표본 번호가 정확하다 (4096 마다 시작만 적던 처음 판은 토막 안의 128 어긋남을 다음 토막의 ±128 로 잘못 셌다)
  const code = `class Tap extends AudioWorkletProcessor {
    constructor() { super(); this.l = new Float32Array(4096); this.r = new Float32Array(4096); this.n = 0; this.t = 0; this.next = -1; }
    flush() {
      if (this.n) this.port.postMessage({ t: this.t, l: this.l.slice(0, this.n), r: this.r.slice(0, this.n) });
      this.n = 0;
    }
    process(inputs) {
      const ch = inputs[0];
      if (this.next >= 0 && currentFrame !== this.next) this.flush();
      this.next = currentFrame + 128;
      if (this.n === 0) this.t = currentFrame;
      // 왼쪽 귀와 오른쪽 귀 (한 채널이면 같다)
      for (let j = 0; j < 128; j++) {
        this.l[this.n + j] = ch.length ? ch[0][j] : 0;
        this.r[this.n + j] = ch.length > 1 ? ch[1][j] : ch.length ? ch[0][j] : 0;
      }
      this.n += 128;
      if (this.n === this.l.length) this.flush();
      return true;
    }
  }
  registerProcessor("hodl-tap", Tap);`;
  AudioNode.prototype.connect = function (dest, ...rest) {
    // 공간 울림을 잇지 않는다: 길게 우는 꼬리(ConvolverNode)와 담에서 되튀는 소리(DelayNode. 게임은 되튐에만 쓴다).
    // 되튐을 끊지 않던 처음 판은 '무기 자체의 소리' 를 견주는 이 검사에서 소총과 권총의 무게중심을 1.5~1.8배로 벌렸다 (2026-11-02)
    if (tap.dry && (this instanceof ConvolverNode || this instanceof DelayNode)) return dest;
    if (!(dest instanceof AudioDestinationNode)) return connect.call(this, dest, ...rest);
    const ctx = dest.context;
    let bus = buses.get(ctx);
    if (!bus) {
      bus = ctx.createGain();
      buses.set(ctx, bus);
      connect.call(bus, dest);
      tap.rate = ctx.sampleRate;
      const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      ctx.audioWorklet.addModule(url).then(() => {
        const node = new AudioWorkletNode(ctx, "hodl-tap", { channelCount: 2, channelCountMode: "explicit" });
        node.port.onmessage = (e) => tap.chunks.push(e.data);
        const mute = ctx.createGain();
        mute.gain.value = 0;
        connect.call(bus, node);
        connect.call(node, mute);
        connect.call(mute, dest);
        tap.ready = true;
        tap.ctx = ctx;
        setInterval(() => {
          const s = ctx.getOutputTimestamp();
          if (s.performanceTime > 0) tap.stamps.push([s.contextTime, s.performanceTime]);
        }, 50);
      });
    }
    connect.call(this, bus, ...rest);
    return dest;
  };
  // 시작된 소리 원천 (무엇이 소리를 냈는지 가리려고): 버퍼(길이, 채널 수)와 발진기, 그때의 이름.
  // made: 그 자리에서 만든 소리 (발진기, 또는 파일을 풀어 얻지 않은 버퍼. 풀어 얻은 버퍼는 decodeAudioData 에서 적어 둔다)
  tap.starts = [];
  const decoded = new WeakSet();
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (...a) {
    return decode.apply(this, a).then((b) => (decoded.add(b), b));
  };
  for (const C of [AudioBufferSourceNode, OscillatorNode]) {
    const start = C.prototype.start;
    C.prototype.start = function (...a) {
      const made = this instanceof OscillatorNode || !decoded.has(this.buffer);
      tap.starts.push({ label: tap.label, kind: this.buffer ? `버퍼 ${this.buffer.duration.toFixed(3)}s` : `발진기 ${this.type}`, freq: this.frequency?.value, made, t: performance.now() });
      return start.apply(this, a);
    };
  }
  const note = (kind, e) => tap.presses.push({ kind, code: e.code ?? `mouse${e.button}`, t: e.timeStamp, label: tap.label, repeat: !!e.repeat });
  window.addEventListener("keydown", (e) => note("key", e), true);
  window.addEventListener("mousedown", (e) => note("mouse", e), true);
}

// 무기 자체의 소리를 재려고, 평면도의 시작 자리 가운데 **앞이 가장 트인 곳**에서 녹음한다. 하늘을 보고 쏘아도 각이
// 45도까지라, 앞이 좁으면 탄이 가까운 담이나 모서리에 맞고 그 '맞은 소리' 가 총소리 꼬리에 섞여 소리가 어두워진다
// (2026-11-01: 볕골 첫 시작 자리는 앞이 3.9m 라 45도 탄이 5.5m 앞 모서리에 맞아 권총 무게중심이 4453Hz 파일에
// 견주어 943Hz 로 잡혔다. 앞이 15.9m 인 자리에서는 탄이 날아가 4202~4617Hz 다. 첫 블록은 앞이 6.5m 에 담이 낮아
// 45도 탄이 넘어갔다)
function openSpawn() {
  const boxes = buildColliders(plan);
  const ahead = (sp) => {
    const r = ((sp.yaw ?? 0) * Math.PI) / 180;
    const dir = [-Math.sin(r), Math.cos(r), 0];
    const from = [sp.at[0], sp.at[1], 1.6];
    let best = 60;
    for (const b of rayBoxes(boxes, from, dir, 60)) {
      const h = rayBox(from, dir, b, 60);
      if (h && h.dist < best) best = h.dist;
    }
    return best;
  };
  return plan.spawns.reduce((a, b) => (ahead(b) > ahead(a) ? b : a)).id;
}

// ------------------------------------------------------------ 사람처럼 하기

// 소리마다 이름과 종류. kind: shot(이어진 꼬리를 잰다), span(여러 소리가 이어진 것), burst(연사), none(재지 않음)
async function play(page) {
  const k = page.keyboard;
  const m = page.mouse;
  const label = (name) => page.evaluate((n) => (window.__tap.label = n), name);
  const press = async (name, code, wait) => {
    await label(name);
    await k.press(code, { delay: 90 });
    await sleep(wait);
  };
  const click = async (name, wait, button = "left", hold = 60) => {
    await label(name);
    await m.down({ button });
    await sleep(hold);
    await m.up({ button });
    await sleep(wait);
  };
  const hud = () => page.evaluate(() => document.querySelector("#weapon").textContent);
  // 소총: 처음 무기. 권총을 거쳐 다시 꺼낸다 (처음 꺼내기는 클릭으로 들어가는 동안 끝난다)
  await press("권총 꺼내기", "Digit2", 1000);
  await press("소총 꺼내기", "Digit1", 1300);
  await click("소총 한 발", 900);
  await click("소총 한 발 2", 900);
  await click("소총 연사 10발", 1000, "left", 960);
  await click("소총 남은 탄 비우기", 1500, "left", 2200); // 떨어지는 탄피 소리가 빈 방아쇠에 섞이지 않게 쉰다
  await click("소총 빈 방아쇠", 800);
  await press("소총 장전", "KeyR", 2700);
  // 권총: 다섯 번 (1.0초마다: 앞 발의 탄피가 쏜 뒤 0.67, 1.2, 1.43초에 바닥에 닿아, 0.6초 간격이면 다음 발 처음 0.07초에
  // 섞여 무게중심을 끌었다. 2026-10-12), 남은 탄 비우고 빈 방아쇠, 장전
  await press("권총 꺼내기 2", "Digit2", 900);
  for (let n = 1; n <= 5; n++) await click(n === 1 ? "권총 한 발" : `권총 한 발 ${n}`, 1000);
  for (let n = 0; n < 7; n++) await click("권총 남은 탄 비우기", 220);
  await sleep(1500);
  await click("권총 빈 방아쇠", 800);
  await press("권총 장전", "KeyR", 2100);
  // 저격총: 1 은 마지막에 든 주무기(소총)를 꺼내므로 한 번 더. 두 발(쏜 뒤 노리쇠), 남은 탄, 빈 방아쇠, 장전
  await press("소총 다시 꺼내기", "Digit1", 900);
  await press("저격총 꺼내기", "Digit1", 1700);
  const sniper = await hud();
  await click("저격총 한 발", 1900);
  await click("저격총 한 발 2", 1900);
  for (let n = 0; n < 3; n++) await click("저격총 남은 탄 비우기", 1650);
  await sleep(600);
  await click("저격총 빈 방아쇠", 900);
  // 장전의 마지막 소리(노리쇠 닫기)가 누른 뒤 3.55초쯤에 난다. 녹음으로 바꾼 무거운 노리쇠 소리는 0.4초 울려, 3.5초 뒤에 칼을
  // 꺼내면 그 소리가 칼 꺼내기 토막에 섞였다 (2026-10-12)
  await press("저격총 장전", "KeyR", 4200);
  // 칼: 꺼내기, 휘두르기, 찌르기
  await press("칼 꺼내기", "Digit3", 1000);
  await click("칼 휘두르기", 900);
  await click("칼 찌르기", 1500, "right");
  await label("끝");
  return { sniper };
}

// 소리마다 재는 방식
const KIND = (name) =>
  /남은 탄|다시 꺼내기|끝/.test(name) ? "none" : /연사/.test(name) ? "burst" : /한 발|빈 방아쇠/.test(name) ? "shot" : "span";

// ------------------------------------------------------------ 녹음 받기와 자르기

export async function pull(page) {
  const meta = await page.evaluate(() => {
    const t = window.__tap;
    return { rate: t.rate, n: t.chunks.length, first: t.chunks[0]?.t, stamps: t.stamps, presses: t.presses, ready: t.ready };
  });
  if (!meta.ready || !meta.n) throw new Error("소리를 받지 못했다 (AudioWorklet 이 켜지지 않음)");
  const parts = [];
  for (let s = 0; s < meta.n; s += 200) {
    const b64 = await page.evaluate(
      ([s, e]) => {
        const cs = window.__tap.chunks.slice(s, e);
        const out = new Float32Array(cs.reduce((n, c) => n + 2 * c.l.length + 3, 0));
        let o = 0;
        for (const c of cs) {
          out[o++] = Math.floor(c.t / 65536); // 토막의 표본 번호 (Float32 에 정수로 담으려고 둘로 나눈다)
          out[o++] = c.t % 65536;
          out[o++] = c.l.length;
          out.set(c.l, o);
          out.set(c.r, o + c.l.length);
          o += 2 * c.l.length;
        }
        const u8 = new Uint8Array(out.buffer);
        let bin = "";
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
        return btoa(bin);
      },
      [s, s + 200],
    );
    parts.push(Buffer.from(b64, "base64"));
  }
  const raw = Buffer.concat(parts);
  const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  // 토막을 표본 번호대로 이어 붙인다 (빠지거나 겹친 곳을 센다. 빠진 곳은 0)
  const chunks = [];
  for (let o = 0; o < f.length; ) {
    const len = f[o + 2];
    chunks.push({ frame: f[o] * 65536 + f[o + 1], l: f.subarray(o + 3, o + 3 + len), r: f.subarray(o + 3 + len, o + 3 + 2 * len), d: { length: len } });
    o += 3 + 2 * len;
  }
  const f0 = chunks[0].frame;
  const t0 = f0 / meta.rate;
  const last = chunks.at(-1);
  const xl = new Float32Array(last.frame - f0 + last.d.length);
  const xr = new Float32Array(xl.length);
  // 크롬이 알려 주는 currentFrame 이 한두 단위(128)씩 늦게 바뀌어 F, F, F+256 이나 F, F, F, F+384 처럼 오는 때가 있다
  // (2026-10-12, 한 판에 1~4번). 소리 표본은 이어져 있으므로 이어 붙이고(놓는 자리는 이어진 자리), 어긋남이 8 토막 안에
  // 0 으로 돌아오지 않는 끊김만 빠진(또는 겹친) 것으로 센다
  let gaps = 0;
  const gapAt = [];
  let cursor = 0;
  for (let c = 0; c < chunks.length; c++) {
    const at = chunks[c].frame - f0;
    if (c && at !== cursor) {
      let back = false;
      let cur = cursor + chunks[c].d.length;
      for (let k = c + 1; k < Math.min(chunks.length, c + 9); k++) {
        if (chunks[k].frame - f0 === cur) {
          back = true;
          break;
        }
        cur += chunks[k].d.length;
      }
      if (!back) gaps++, gapAt.push({ s: +(at / meta.rate).toFixed(3), samples: at - cursor }), (cursor = at);
    }
    if (cursor >= 0) {
      const n = Math.min(chunks[c].d.length, xl.length - cursor);
      xl.set(chunks[c].l.subarray(0, n), cursor);
      xr.set(chunks[c].r.subarray(0, n), cursor);
    }
    cursor += chunks[c].d.length;
  }
  // 총소리 검사는 두 귀의 평균을 잰다
  const x = new Float32Array(xl.length);
  for (let i = 0; i < x.length; i++) x[i] = (xl[i] + xr[i]) / 2;
  // 소리 시각 → 실제 시계: getOutputTimestamp 쌍에 직선을 맞춘다
  const st = meta.stamps;
  const mx = st.reduce((s, p) => s + p[0], 0) / st.length;
  const my = st.reduce((s, p) => s + p[1], 0) / st.length;
  const slope = st.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / st.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
  const perfOf = (ctxT) => my + slope * (ctxT - mx);
  const ctxOf = (perf) => mx + (perf - my) / slope;
  return { x, xl, xr, rate: meta.rate, t0, gaps, gapAt, presses: meta.presses, perfOf, ctxOf, slope };
}

// 누른 것마다 녹음 토막으로 자른다: 누른 때부터 다음 누름(이름이 다른 것)까지, 많아야 4초
function cut(rec) {
  const named = [];
  for (const p of rec.presses) if (p.label && p.label !== "끝" && !named.some((q) => q.label === p.label)) named.push(p);
  const ends = rec.presses.map((p) => p.t);
  return named.map((p) => {
    const next = ends.find((t) => t > p.t + 1) ?? p.t + 4000;
    const from = Math.max(0, Math.round((rec.ctxOf(p.t) - rec.t0) * rec.rate));
    const to = Math.min(rec.x.length, Math.round((rec.ctxOf(Math.min(next, p.t + 4000)) - rec.t0) * rec.rate));
    return { name: p.label, kind: KIND(p.label), pressT: p.t, startS: +(from / rec.rate).toFixed(3), from, to };
  });
}

function analyse(rec, seg) {
  const { x, rate } = rec;
  // 시작: 그 토막에서 가장 큰 소리의 10%(총소리, 빈 방아쇠 -20dB) 또는 3%(장전처럼 이어진 것 -30dB)를 처음 넘는 곳.
  // 앞 소리의 꼬리나 탄피 소리를 시작으로 잡지 않게 (2026-10-11 권총 넷째 발이 앞 탄피 소리에서 시작했다)
  const on = onsetOf(x, rate, seg.from, seg.to, seg.kind === "span" ? 0.03 : 0.1);
  if (on === null) return { ...seg, silent: true };
  const latency = rec.perfOf(rec.t0 + on / rate) - seg.pressT;
  const clip = x.subarray(on, seg.to);
  const r = { ...seg, onset: on, latencyMs: +latency.toFixed(1), ...measure(clip, rate, seg.kind === "shot" ? "shot" : "span") };
  const ls = lineShare(clip.subarray(0, Math.round(r.length * rate)), rate);
  r.lineShare = ls.share;
  r.lines = ls.lines;
  if (seg.kind === "burst") {
    // 연사: 첫 발부터 0.1초마다 그 둘레 ±25ms 에서 시작한 곳을 찾아 발마다 처음 0.1초 파형
    const shots = [];
    let at = on;
    for (let n = 0; n < 10 && at < seg.to; n++) {
      shots.push(at);
      const guess = at + Math.round(0.1 * rate);
      const w = Math.round(0.025 * rate);
      let best = guess;
      let jump = 0;
      const k = Math.round(0.001 * rate);
      for (let i = guess - w; i < guess + w; i++) {
        const d = Math.abs(x[i + k]) - Math.abs(x[i]);
        if (d > jump) (jump = d), (best = i);
      }
      at = best;
    }
    r.shots = shots.length;
    r.pairSimilarity = shots.slice(1).map((s, i) => similarity(x.subarray(shots[i], shots[i] + Math.round(0.1 * rate)), x.subarray(s, s + Math.round(0.1 * rate)), rate));
    let clips = 0;
    for (let i = on; i < seg.to; i++) if (Math.abs(x[i]) > 0.999) clips++;
    r.clips = clips;
  }
  return r;
}

// ------------------------------------------------------------ 그림

// 소리 하나의 그림: 위는 파형(크기 1 이 위아래 끝), 아래는 스펙트럼(가로 시간, 세로 주파수 로그 20Hz~20kHz). 가로는 늘 1.5초
export function picture(wavFile, out) {
  const f = `[0:a]apad=whole_dur=1.5,atrim=0:1.5,asplit=2[a][b];[a]showwavespic=s=600x120:colors=0x5ab4e6:scale=cbrt:split_channels=0[w];` +
    `[b]showspectrumpic=s=600x200:legend=0:scale=log:fscale=log:color=intensity:start=20:stop=20000[s];[w][s]vstack[out]`;
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", wavFile, "-filter_complex", f, "-map", "[out]", "-frames:v", "1", out]);
  if (r.status !== 0) throw new Error(`그림: ${String(r.stderr).slice(0, 300)}`);
  return out;
}

// ------------------------------------------------------------ 판정 (기획서 표)

export function readSoundTargets() {
  const md = readFileSync(join(ROOT, "docs", "기획서.md"), "utf8");
  const from = md.indexOf("#### 2-1 더함. 총과 손의 소리");
  if (from < 0) throw new Error("기획서에 소리 기준 표가 없다");
  const rows = md.slice(from, md.indexOf("**됐다 확인:**", from)).split("\n").filter((l) => l.startsWith("| ")).slice(1);
  // 값 칸에서 숫자 하나 (re 를 주면 그 꼴의 숫자, 예: '6dB 이상' 의 6. '10ms 크기' 같은 앞 숫자를 잘못 읽지 않게)
  const num = (name, re = /(\d+(?:\.\d+)?)/) => {
    const row = rows.find((l) => l.split("|")[1].trim() === name);
    if (!row) throw new Error(`기획서 소리 표에 '${name}' 줄이 없다`);
    return Number(re.exec(row.split("|")[2])[1]);
  };
  return {
    dist: num("두 소리의 대역 지문 거리"),
    ratio: num("길이, 무게중심, 저음 몫"), // 둘 이상이 이 배율 넘게
    sniperLouder: num("저격총 최고 크기"),
    sniperLow: num("저격총 저음 몫") / 100,
    sniperLength: num("저격총 길이"),
    pistolCentroid: num("권총 무게중심"),
    pistolLength: num("권총 길이"),
    similarity: num("같은 총 연속 두 발 파형 상관"),
    shotOverHand: num("총소리와 손 소리 크기", /(\d+(?:\.\d+)?)dB 이상/),
    variantCentroid: num("같은 총 변주끼리 무게중심"),
    clips: num("클리핑"),
    latency: num("내 총소리 늦음"),
    budgetKB: readBudget().budgetKB, // 예산만 docs/소리.md 3.4 에 있다 (3장에서 올렸다)
    leadMs: num("풀었을 때 앞 무음"),
    lineShare: num("줄 음 몫") / 100,
  };
}

export const PAIRS = {
  "총소리 한 발": [["소총 한 발", "권총 한 발"], ["소총 한 발", "저격총 한 발"], ["권총 한 발", "저격총 한 발"]],
  꺼내기: [["소총 꺼내기", "권총 꺼내기"], ["소총 꺼내기", "저격총 꺼내기"], ["소총 꺼내기", "칼 꺼내기"], ["권총 꺼내기", "저격총 꺼내기"], ["권총 꺼내기", "칼 꺼내기"], ["저격총 꺼내기", "칼 꺼내기"]],
  "빈 방아쇠": [["소총 빈 방아쇠", "권총 빈 방아쇠"], ["소총 빈 방아쇠", "저격총 빈 방아쇠"], ["권총 빈 방아쇠", "저격총 빈 방아쇠"]],
  장전: [["소총 장전", "권총 장전"], ["소총 장전", "저격총 장전"], ["권총 장전", "저격총 장전"]],
  칼: [["칼 휘두르기", "칼 찌르기"]],
};

// 멀리서 들리는 소리 검사 (docs/소리.md 3.3): 가까이 녹음한 소리와 멀리 녹음한 소리를 파일로 견준다.
// clips 는 이름마다의 변주들이고, 숫자는 그 가운데값으로 본다
function farChecks(clips, S, add) {
  const mid = (v) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)] : null);
  const of = (name, key) => {
    const set = clips[name];
    return set?.length ? mid(set.map((c) => c[key])) : null;
  };
  const weapons = [["소총", "rifle"], ["권총", "pistol"], ["저격총", "sniper"]];
  // 권총은 애초에 200Hz 아래가 거의 없다 (진짜 녹음도 멀리서 오히려 늘었다, docs/소리.md 3.3)
  const lowWeapons = weapons.filter(([, id]) => id !== "pistol");
  const got = [];
  let ok = true;
  for (const [w, id] of lowWeapons) {
    const near = of(`shot_${id}`, "lowShare");
    const far = of(`shotfar_${id}`, "lowShare");
    if (near === null || far === null) {
      ok = false;
      got.push(`${w} 파일 없음`);
      continue;
    }
    if (far > near * S.farLowRatio) ok = false;
    got.push(`${w} ${(near * 100).toFixed(1)}% → ${(far * 100).toFixed(1)}% (${(far / Math.max(near, 1e-9)).toFixed(2)}배)`);
  }
  add(`30m 밖 총소리의 낮은 쪽 몫이 내 총소리의 ${S.farLowRatio}배 아래 (소총과 저격총)`, ok, got.join(", "));
  const rifleLow = of("shot_rifle", "lowShare");
  add(`내 소총 소리의 낮은 쪽 몫 ${S.nearLow * 100}% 이상`, rifleLow !== null && rifleLow >= S.nearLow, `${((rifleLow ?? 0) * 100).toFixed(1)}%`);
  const slaps = [];
  let slapOk = true;
  for (const [w, id] of weapons) {
    const set = clips[`shotfar_${id}`] ?? [];
    for (const c of set) {
      slaps.push(`${w} ${c.slapMs ?? "없다"}ms`);
      if (c.slapMs === null || c.slapMs < S.farSlapLo || c.slapMs > S.farSlapHi) slapOk = false;
    }
  }
  add(`30m 밖 총소리의 첫 되튐이 ${S.farSlapLo}~${S.farSlapHi}ms 안에 있다 (${slaps.length}개)`, slaps.length >= 6 && slapOk, slaps.join(", "));
  const tails = [];
  let tailOk = true;
  for (const [w, id] of weapons) {
    const near = of(`shot_${id}`, "tailS");
    const far = of(`shotfar_${id}`, "tailS");
    if (near === null || far === null) {
      tailOk = false;
      tails.push(`${w} 파일 없음`);
      continue;
    }
    if (far < near * S.farTail) tailOk = false;
    tails.push(`${w} ${near}초 → ${far}초 (${(far / Math.max(near, 1e-9)).toFixed(2)}배)`);
  }
  add(`30m 밖 총소리의 울림 시간이 내 총소리의 ${S.farTail}배 이상`, tailOk, tails.join(", "));
  // 먼 소리끼리도 무기마다 다르다
  const pairs = [["소총", "rifle", "권총", "pistol"], ["소총", "rifle", "저격총", "sniper"], ["권총", "pistol", "저격총", "sniper"]];
  const dists = [];
  let distOk = true;
  for (const [an, ai, bn, bi] of pairs) {
    const A = clips[`shotfar_${ai}`]?.[0];
    const B = clips[`shotfar_${bi}`]?.[0];
    if (!A || !B) {
      distOk = false;
      dists.push(`${an}, ${bn} 파일 없음`);
      continue;
    }
    const d = differ(A, B, S.farDist);
    if (!d.ok) distOk = false;
    dists.push(`${an}, ${bn} ${d.dist}dB (${d.many}/3)`);
  }
  add(`먼 총소리끼리 대역 지문 거리 ${S.farDist}dB 이상, 길이와 무게중심과 저음 몫 가운데 둘 이상 다르다`, distOk, dists.join(", "));
  // 폭발
  const bn = of("grenade_frag", "lowShare");
  const bf = of("grenade_fragfar", "lowShare");
  add(`가까운 폭발의 낮은 쪽 몫 ${S.burstLow * 100}% 이상`, bn !== null && bn >= S.burstLow, `${((bn ?? 0) * 100).toFixed(1)}%`);
  add(`먼 폭발의 낮은 쪽 몫이 가까운 것의 ${S.burstFarRatio}배 아래`, bn !== null && bf !== null && bf <= bn * S.burstFarRatio, `${((bn ?? 0) * 100).toFixed(1)}% → ${((bf ?? 0) * 100).toFixed(1)}% (${(bf / Math.max(bn, 1e-9)).toFixed(2)}배)`);
}

export function judge(r, T) {
  const checks = [];
  const add = (label, ok, got) => checks.push({ label, ok: !!ok, got: String(got) });
  const g = (n) => r.segs.find((s) => s.name === n && !s.silent);
  add("콘솔 오류 없음", r.errors.length === 0, r.errors.join(" / ") || 0);
  // 소리 그래프가 막 켜질 때(첫 누름 전) 몇 백 표본이 빠질 때가 있다 (2026-10-12, 0.09초째 256 표본). 첫 누름부터 센다
  const firstPress = r.segs.find((s) => s.startS !== undefined)?.startS ?? 0;
  const lost = (r.gapAt ?? []).filter((g) => g.s >= firstPress);
  add("녹음에 빠진 토막이 없다 (첫 누름부터)", lost.length === 0, lost.length ? JSON.stringify(lost) : `0 (그 앞 ${r.gaps})`);
  for (const [group, pairs] of Object.entries(PAIRS)) {
    for (const [a, b] of pairs) {
      const A = g(a);
      const B = g(b);
      if (!A || !B) {
        add(`${group}: ${a}, ${b} 가 서로 다르다`, false, `소리 없음 (${A ? b : a})`);
        continue;
      }
      const d = differ(A, B, T.dist, T.ratio);
      add(`${group}: ${a}, ${b} 가 서로 다르다 (지문 거리 ${T.dist}dB 이상, 셋 가운데 둘 이상 ${T.ratio}배 넘게)`, d.ok, `거리 ${d.dist}dB, 길이 ${d.parts.length}배, 무게중심 ${d.parts.centroid}배, 저음 몫 ${d.parts.lowShare}배`);
    }
  }
  const R = g("소총 한 발");
  const P = g("권총 한 발");
  const S = g("저격총 한 발");
  if (R && P && S) {
    add(`저격총이 소총보다 ${T.sniperLouder}dB 이상 크다`, S.peakDb - R.peakDb >= T.sniperLouder, `저격총 ${S.peakDb}, 소총 ${R.peakDb} dBFS (${(S.peakDb - R.peakDb).toFixed(2)}dB)`);
    add(`저격총 저음 몫 ${T.sniperLow * 100}% 이상`, S.lowShare >= T.sniperLow, `${(S.lowShare * 100).toFixed(1)}%`);
    add(`저격총 길이가 소총의 ${T.sniperLength}배 이상`, S.length >= T.sniperLength * R.length, `${S.length}s, 소총 ${R.length}s (${(S.length / R.length).toFixed(2)}배)`);
    add(`권총 무게중심이 소총의 ${T.pistolCentroid}배 이상`, P.centroid >= T.pistolCentroid * R.centroid, `${P.centroid}Hz, 소총 ${R.centroid}Hz (${(P.centroid / R.centroid).toFixed(2)}배)`);
    add(`권총 길이가 소총의 ${T.pistolLength}배 아래`, P.length < T.pistolLength * R.length, `${P.length}s, 소총 ${R.length}s (${(P.length / R.length).toFixed(2)}배)`);
  }
  // 총소리 한 발이 같은 무기 손 소리보다 크다 (10ms 크기)
  for (const [w, name] of [["소총", "소총"], ["권총", "권총"], ["저격총", "저격총"]]) {
    const shot = g(`${w} 한 발`);
    const hands = [`${name} 꺼내기`, `${name} 빈 방아쇠`, `${name} 장전`].map(g).filter(Boolean);
    if (!shot || hands.length < 3) continue;
    const loud = hands.reduce((a, b) => (b.loudDb > a.loudDb ? b : a));
    add(`${w} 한 발의 10ms 크기가 손 소리 어느 것보다 ${T.shotOverHand}dB 이상 크다`, shot.loudDb - loud.loudDb >= T.shotOverHand, `한 발 ${shot.loudDb}, 가장 큰 손 소리 ${loud.loudDb} (${loud.name}) dBFS, 차이 ${(shot.loudDb - loud.loudDb).toFixed(2)}dB`);
  }
  // 같은 총 변주끼리 무게중심: 녹음한 발들과 소리 파일의 변주
  for (const [w, id] of [["소총", "rifle"], ["권총", "pistol"], ["저격총", "sniper"]]) {
    const shots = r.segs.filter((s) => !s.silent && new RegExp(`^${w} 한 발`).test(s.name)).map((s) => s.centroid);
    const files = (r.variants?.[id] ?? []).map((v) => v.centroid);
    const all = [...shots, ...files];
    if (!all.length) continue;
    const ratio = Math.max(...all) / Math.min(...all);
    add(`${w} 변주끼리 무게중심 ${T.variantCentroid}배 안 (녹음 ${shots.length}발, 파일 ${files.length}개)`, ratio <= T.variantCentroid, `${ratio.toFixed(2)}배 (녹음 ${shots.join(", ")}Hz, 파일 ${files.join(", ") || "-"}Hz)`);
  }
  const sims = [];
  for (const [a, b] of [["소총 한 발", "소총 한 발 2"], ["저격총 한 발", "저격총 한 발 2"], ...[1, 2, 3, 4].map((n) => [n === 1 ? "권총 한 발" : `권총 한 발 ${n}`, `권총 한 발 ${n + 1}`])]) {
    const s = r.similar?.[`${a}|${b}`];
    if (s !== undefined) sims.push([`${a}, ${b.replace(/.* /, "")}`, s]);
  }
  const burst = g("소총 연사 10발");
  if (burst?.pairSimilarity) sims.push(["소총 연사 이웃한 발", Math.max(...burst.pairSimilarity)]);
  const worst = sims.reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0]);
  add(`같은 총 연속 두 발 파형 상관 ${T.similarity} 아래`, sims.length >= 6 && worst[1] < T.similarity, `가장 큰 ${worst[1]} (${worst[0]}), ${sims.map((s) => s[1]).join(", ")}`);
  if (burst) add(`소총 연사 10발: 발 ${burst.shots}, 클리핑 ${T.clips}`, burst.shots === 10 && burst.clips <= T.clips, `발 ${burst.shots}, 클리핑 ${burst.clips}`);
  const allClips = r.segs.filter((s) => !s.silent && s.kind !== "none").reduce((n, s) => n + s.clips, 0);
  add(`모든 소리 클리핑 ${T.clips}`, allClips <= T.clips, allClips);
  const shots = r.segs.filter((s) => !s.silent && (s.kind === "shot" || s.kind === "burst") && /한 발|연사/.test(s.name));
  const late = shots.reduce((a, b) => (b.latencyMs > a.latencyMs ? b : a), { latencyMs: 0 });
  add(`내 총소리 늦음 ${T.latency}ms 안 (한 발, 연사 첫 발 ${shots.length}개)`, shots.length >= 10 && late.latencyMs <= T.latency, `가장 늦은 ${late.latencyMs}ms (${late.name}), 가운데값 ${shots.map((s) => s.latencyMs).sort((a, b) => a - b)[Math.floor(shots.length / 2)]}ms`);
  // 줄 음 몫 (soundlib.mjs 의 lineShare): 녹음한 손 소리(꺼내기, 빈 방아쇠, 장전), 그리고 배포 빌드의 소리 파일 모두
  const hands = r.segs.filter((s) => !s.silent && /꺼내기|빈 방아쇠|장전/.test(s.name) && !/다시 꺼내기/.test(s.name) && s.lineShare !== undefined);
  const handOver = hands.filter((s) => s.lineShare >= T.lineShare);
  add(`녹음한 손 소리 줄 음 몫 ${T.lineShare * 100}% 아래 (${hands.length}개)`, hands.length >= 11 && !handOver.length, handOver.length ? handOver.map((s) => `${s.name} ${(s.lineShare * 100).toFixed(1)}% (${s.lines.join(", ")}Hz)`).join(", ") : `가장 큰 ${Math.max(...hands.map((s) => s.lineShare * 100)).toFixed(1)}%`);
  const lined = r.files.list.filter((f) => f.lineShare !== undefined);
  const base = (f) => f.file.split("/").at(-1).replace(/-[\w-]+\.\w+$/, "");
  const handFiles = lined.filter((f) => /^(draw|dry|magout|magin|bolt|boltopen|boltclose)_/.test(base(f)));
  for (const [label, set] of [["손 소리 파일 (꺼내기, 탄창 빼기와 끼우기, 노리쇠, 빈 방아쇠)", handFiles], ["소리 파일 모두", lined]]) {
    const over = set.filter((f) => f.lineShare >= T.lineShare);
    const top = set.reduce((a, b) => (b.lineShare > a.lineShare ? b : a), { lineShare: 0, file: "-" });
    add(`${label} 줄 음 몫 ${T.lineShare * 100}% 아래 (${set.length}개)`, set.length > 0 && !over.length, over.length ? `${over.length}개: ${over.map((f) => `${base(f)} ${(f.lineShare * 100).toFixed(1)}% (${f.lines.join(", ")}Hz)`).join(", ")}` : `가장 큰 ${(top.lineShare * 100).toFixed(1)}% (${base(top)})`);
  }
  // 멀리서 들리는 총소리와 폭발 (docs/소리.md 3.3). 같은 총을 멀리에서 녹음한 소리를 그대로 쓰므로 파일로 잰다
  if (r.clips) farChecks(r.clips, readShotTargets(), add);
  add(`소리 파일 전체 ${T.budgetKB}KB 안`, r.files.totalKB <= T.budgetKB, `${r.files.totalKB}KB (${r.files.list.length}개)`);
  if (r.files.list.length) {
    const lead = r.files.list.reduce((a, b) => (b.leadMs > a.leadMs ? b : a));
    add(`실제 크롬에서 풀었을 때 앞 무음 ${T.leadMs}ms 안`, lead.leadMs <= T.leadMs, `가장 긴 ${lead.leadMs}ms (${lead.file})`);
  }
  return checks;
}

// 배포 빌드의 소리 파일: 크기와, 실제 크롬에서 풀었을 때(decodeAudioData) 앞 무음 (그 파일 가장 큰 크기의 10% 를 처음 넘기까지)
async function filesOf(page, dist) {
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const files = walk(dist).filter((f) => /\.(ogg|opus|webm|mp3|m4a|aac|wav|flac)$/i.test(f));
  const list = [];
  for (const f of files) {
    const rel = f.slice(dist.length + 1);
    const lead = await page.evaluate(async (url) => {
      const buf = await (await fetch(url)).arrayBuffer();
      const ctx = new OfflineAudioContext(1, 48000, 48000);
      const a = await ctx.decodeAudioData(buf);
      const d = a.getChannelData(0);
      let top = 0;
      for (const v of d) top = Math.max(top, Math.abs(v));
      const i = d.findIndex((v) => Math.abs(v) > top * 0.1);
      return { leadMs: +((i / a.sampleRate) * 1000).toFixed(2), seconds: +a.duration.toFixed(3), rate: a.sampleRate };
    }, rel);
    list.push({ file: rel, bytes: statSync(f).size, ...lead });
  }
  return { list, totalKB: +(list.reduce((s, f) => s + f.bytes, 0) / 1024).toFixed(1) };
}

// ------------------------------------------------------------ 한 판

export async function record(clientDir, label, out) {
  const dist = mkdtempSync(join(tmpdir(), "hodlstrike-sounds-"));
  await build(clientDir, dist);
  const stat = await serveStatic(dist, 5307);
  const browser = await launchLive();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript({ content: `(${pointerLockStandIn})();(${audioTap})({ dry: true })` });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
    await page.goto(stat.url + (BLOCK ? "?map=block" : `?spawn=${openSpawn()}`));
    await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("클릭"), null, { timeout: 60_000 });
    const gpu = await liveGpu(page);
    await page.mouse.click(CX, CY);
    await page.waitForFunction(() => window.__tap.ready, null, { timeout: 10_000 });
    // 하늘을 본다: 탄이 아무 데도 맞지 않아 맞은 자리 소리가 총소리에 섞이지 않는다. 벽에 쏘면 세 총에 같은 돌 맞는
    // 소리가 섞여 총끼리의 차이를 흐렸다 (2026-10-12). 탄피 소리는 남는다.
    // 올라가는 각은 화면 높이에 걸린다: 하네스의 마우스는 화면 안의 자리로만 옮길 수 있어, 가운데(360px)에서 위로
    // 올릴 수 있는 것은 360px, 곧 0.79rad(45도)까지다 (2026-11-01에 알았다. 전에는 545px 를 옮긴다고 적었지만
    // 화면 끝에서 잘렸다). 그래서 45도로 쏴도 탄이 날아가는 자리에서 녹음한다 (openSpawn)
    for (let k = 1; k <= 20; k++) await page.mouse.move(CX, CY - (CY * k) / 20);
    await sleep(1200);
    const info = await play(page);
    await sleep(500);
    const rec = await pull(page);
    // 크롬이 알려 주는 출력 장치 지연 (화면 없는 크롬의 가짜 출력 장치는 24ms). 늦음은 이것을 뺀, 소리가 브라우저를 떠나기까지
    const latencyInfo = await page.evaluate(() => ({ base: window.__tap.ctx.baseLatency, output: window.__tap.ctx.outputLatency }));
    const files = await filesOf(page, dist);
    // 배포 빌드의 소리 파일마다 잰다 (ffmpeg 로 풀어 soundlib 로, 녹음과 같은 셈). 파일 하나를 한 번만 풀고
    // 줄 음 몫, 지문, 울림, 토막 몫을 함께 잰다. clips 는 이름(변주 번호를 뗀 것)마다 모은 것이다
    const variants = {};
    const clips = {};
    for (const f of files.list) {
      const pcm = spawnSync("ffmpeg", ["-v", "error", "-i", join(dist, f.file), "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 1 << 26 }).stdout;
      const x = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
      const ls = lineShare(x, 48000);
      f.lineShare = ls.share;
      f.lines = ls.lines;
      const base = f.file.split("/").at(-1).replace(/-[\w-]+\.\w+$/, "");
      const name = base.replace(/_\d+$/, "");
      const one = { file: f.file, ...measure(x, 48000, "shot"), ...reverb(x, 48000), ...sections(x, 48000) };
      (clips[name] ??= []).push(one);
      const m = /^shot_(\w+?)_(\d+)$/.exec(base);
      if (m) (variants[m[1]] ??= []).push({ k: +m[2], ...one });
    }
    const dir = join(out, `${label}-소리`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(out, `${label}-녹음.wav`), wav(rec.x, rec.rate));
    const segs = cut(rec).map((s) => analyse(rec, s));
    for (const s of segs) if (!s.silent) (s.totalMs = s.latencyMs), (s.latencyMs = +(s.latencyMs - latencyInfo.output * 1000).toFixed(1));
    const pics = [];
    for (const s of segs) {
      if (s.silent || s.kind === "none") continue;
      const file = join(dir, `${s.name.replace(/\s/g, "_")}.wav`);
      writeFileSync(file, wav(rec.x.subarray(s.onset, Math.min(s.to, s.onset + Math.round(4 * rec.rate))), rec.rate));
      pics.push([picture(file, file.replace(/\.wav$/, ".png")), `${label} ${s.name}: ${s.length}s, ${s.centroid}Hz, 저음 ${(s.lowShare * 100).toFixed(0)}%, 최고 ${s.peakDb}dBFS`]);
    }
    const { sheet } = await import("./playlive.mjs");
    await sheet(browser, pics.map((p) => p[0]), pics.map((p) => p[1]), join(out, `${label}-소리모음.png`), 3, 600);
    // 같은 총 연속 두 발: 처음 0.1초 파형의 비슷함
    const similar = {};
    const seg = (n) => segs.find((s) => s.name === n && !s.silent);
    const pairs = [["소총 한 발", "소총 한 발 2"], ["저격총 한 발", "저격총 한 발 2"], ...[1, 2, 3, 4].map((n) => [n === 1 ? "권총 한 발" : `권총 한 발 ${n}`, `권총 한 발 ${n + 1}`])];
    for (const [a, b] of pairs) {
      const A = seg(a);
      const B = seg(b);
      if (A && B) similar[`${a}|${b}`] = similarity(rec.x.subarray(A.onset), rec.x.subarray(B.onset), rec.rate);
    }
    return { label, gpu, rate: rec.rate, gaps: rec.gaps, gapAt: rec.gapAt, slope: rec.slope, latencyInfo, files, variants, clips, similar, info, errors, segs: segs.map(({ from, to, onset, ...r }) => r), dir };
  } finally {
    await browser.close();
    stat.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = makeOutDir("sounds");
  const r = await record(CLIENT_DIR, LABEL, out);
  const rows = r.segs.filter((s) => s.kind !== "none").map((s) => s.silent ? [s.name, "소리 없음", "", "", "", "", "", "", ""] : [s.name, `${s.length}s`, `${s.peakDb}`, `${s.loudDb}`, `${s.centroid}Hz`, `${(s.lowShare * 100).toFixed(1)}%`, String(s.clips), `${s.latencyMs}ms`, s.pairSimilarity ? Math.max(...s.pairSimilarity).toFixed(3) : ""]);
  console.log(`소리 (${CLIENT_DIR}, 표본율 ${r.rate}, 빠진 토막 ${r.gaps}, 시계 기울기 ${r.slope.toFixed(5)}, 오류 ${r.errors.length})`);
  console.log(table(["소리", "길이", "최고 dBFS", "10ms 크기 dBFS", "무게중심", "200Hz 아래", "클리핑", "늦음", "연사 이웃 상관 최대"], rows));
  const checks = judge(r, readSoundTargets());
  console.log(table(["확인", "결과", "값"], checks.map((c) => [c.label, c.ok ? "○" : "×", c.got])));
  writeFileSync(join(out, `${LABEL}-결과.json`), JSON.stringify({ ...r, checks }, null, 1));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${failed ? `실패 ${failed}` : "모두 통과"}. 기록: ${out}`);
  exitWith(failed ? 1 : 0, "실패가 있다 (위 표의 × 줄)");
}
