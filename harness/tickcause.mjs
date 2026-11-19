// 서버 틱 사이가 33ms 를 넘은 1초의 까닭 가르기 (기획서 5-9 의 '정한 것' (가), docs/하네스.md 57장). seoulbots.mjs 가 부른다.
// 셈은 재기 전에 정했다 (2026-11-19):
//  그 1초의 가장 긴 틱 사이 하나. X = 틱 사이 - 16.67ms (넘친 몫). U = 그 사이 프로세스 CPU - 판 전체 틱 사이 CPU 의 가운데값.
//  S = 그 창의 steal (CPU 마다 셈해 큰 것), Q = 게임 서버 주 스레드가 기계 안에서 줄 서서 기다린 시간.
//  U >= X/2 → 코드 탓. 아니면 프로세스 밖: S >= X/2 → 기계 탓 (steal), Q >= X/2 → 기계 안 다른 일, 둘 다 아니면 가르지 못함.
//  U 와 S 가 함께 X/2 넘으면 'steal 이 CPU 에 섞임?' 을 붙인다. 그 분의 버스트 여유 10% 이하면 '버스트 바닥'.

export const TICK_MS = 1000 / 60;
export const OVER_MS = 33;
export const BURST_FLOOR = 10; // %
const USER_HZ_MS = 10; // /proc/stat 의 한 칸 (USER_HZ 100)

const median = (a) => {
  const s = a.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

// 기계 기록에서 벽시계 [from, to] 창의 steal (CPU 마다, ms) 과 줄 선 시간 (ms). 창에 걸친 표본 사이를 모두 센다 (창 끝의 표본 하나만큼 넉넉히)
export function machineWindow(taps, from, to) {
  if (!taps?.length) return null;
  // taps 는 시각 차례. from 앞의 마지막 표본부터 to 뒤의 첫 표본까지
  let i = taps.findIndex((t) => t[0] >= from);
  if (i < 0) return null;
  i = Math.max(0, i - 1);
  let j = taps.findIndex((t) => t[0] >= to);
  if (j < 0) return null;
  if (j === i) j = Math.min(taps.length - 1, i + 1);
  const a = taps[i];
  const b = taps[j];
  const per = taps.us ? 1e3 : 1e6; // 기계 기록의 단위 (machinetap.mjs: 처음 판은 ns, 2026-11-19 부터 µs)
  const steal = b[1].map((c, k) => (c[7] - a[1][k][7]) * USER_HZ_MS);
  const queue = a[3] != null && b[3] != null ? (b[3] - a[3]) / per : null;
  const run = a[2] != null && b[2] != null ? (b[2] - a[2]) / per : null;
  // 스레드 이름마다 돈 시간 (ms)
  const byName = {};
  if (a[5] && b[5]) for (const [tid, ns] of Object.entries(b[5])) if (a[5][tid] != null) {
    const nm = taps.names?.get(Number(tid)) ?? tid;
    byName[nm] = (byName[nm] ?? 0) + (ns - a[5][tid]) / per;
  }
  return { from: a[0], to: b[0], steal, stealMax: Math.max(...steal), queue, run, cpu: b[4], threads: byName };
}

// lines: 서버 1초 기록 (t: tick), taps: 기계 기록, burst: [{ at(ms), pct }] (Lightsail BurstCapacityPercentage, 1분)
export function classify(lines, { taps = null, burst = null, cpuUtil = null } = {}) {
  const base = median(lines.filter((l) => l.n > 0 && l.cpuMs != null).map((l) => l.cpuMs / l.n));
  const out = [];
  for (const l of lines) {
    if (!(l.max > OVER_MS)) continue;
    const slow = (l.slow ?? []).reduce((w, s) => (!w || s[1] > w[1] ? s : w), null);
    const gap = slow?.[1] ?? l.max;
    const at = slow?.[0] ?? (l.cause?.at != null ? Math.round(l.cause.at) : null);
    const gapCpu = slow?.[2] ?? l.cause?.gapCpu ?? null;
    const X = gap - TICK_MS;
    const U = gapCpu != null && base != null ? gapCpu - base : null;
    const m = at != null ? machineWindow(taps, at - gap, at) : null;
    const S = m?.stealMax ?? null;
    const Q = m?.queue ?? null;
    const minute = at != null ? Math.floor(at / 60000) * 60000 : null;
    const near = (series) => (series && minute != null ? series.reduce((w, p) => (!w || Math.abs(p.at - minute) < Math.abs(w.at - minute) ? p : w), null) : null);
    const b = near(burst);
    const cu = near(cpuUtil);
    let cause;
    if (U == null) cause = "못 가름 (CPU 기록 없음)";
    else if (U >= X / 2) cause = S != null && S >= X / 2 ? "코드 탓 (steal 이 CPU 에 섞임?)" : "코드 탓";
    else if (S != null && S >= X / 2) cause = "기계 탓 (steal)";
    else if (Q != null && Q >= X / 2) cause = "기계 안 다른 일";
    else cause = taps ? "가르지 못함" : "프로세스 밖 (기계 기록 없음)";
    const floor = b && b.pct <= BURST_FLOOR;
    out.push({
      at,
      utc: at != null ? new Date(at).toISOString().slice(11, 23) : null,
      secOfMinute: at != null ? (at % 60000) / 1000 : null,
      gap,
      X,
      gapCpu,
      base,
      U,
      prevWork: slow?.[3] ?? l.cause?.prevWork,
      prevWorkCpu: slow?.[4] ?? l.cause?.prevWorkCpu,
      late: slow?.[5] ?? l.cause?.late,
      gc: slow?.[6] ?? null,
      S,
      steal: m?.steal ?? null,
      Q,
      run: m?.run ?? null,
      threads: m?.threads ?? null,
      gcKinds: slow?.[7] ?? null,
      burst: b?.pct ?? null,
      cpuUtil: cu?.pct ?? null,
      cause: floor ? `${cause}, 버스트 바닥` : cause,
      kind: cause.startsWith("코드") ? "code" : cause.startsWith("못") ? "unknown" : "outside",
    });
  }
  return { base, rows: out };
}

// 판 전체에서 steal 이 있었던 1초와 25ms 넘은 틱 사이가 같은 때 겹쳤는가 (근거 표의 '같은 시각에 겹치는지')
export function stealOverlap(taps, lines) {
  if (!taps?.length) return null;
  const perSec = new Map(); // 벽시계 초 → steal ms (CPU 마다 큰 것)
  for (let k = 1; k < taps.length; k++) {
    const a = taps[k - 1];
    const b = taps[k];
    const s = Math.max(...b[1].map((c, i) => (c[7] - a[1][i][7]) * USER_HZ_MS));
    if (s > 0) perSec.set(Math.floor(b[0] / 1000), (perSec.get(Math.floor(b[0] / 1000)) ?? 0) + s);
  }
  const slowSecs = new Set();
  for (const l of lines) for (const s of l.slow ?? []) slowSecs.add(Math.floor(s[0] / 1000));
  const overSecs = new Set();
  for (const l of lines) if (l.max > OVER_MS) for (const s of l.slow ?? []) if (s[1] > OVER_MS) overSecs.add(Math.floor(s[0] / 1000));
  const stealSecs = [...perSec.entries()].filter(([, v]) => v >= 10);
  const total = [...perSec.values()].reduce((a, b) => a + b, 0);
  const span = (taps.at(-1)[0] - taps[0][0]) / 1000;
  const near = (set, sec) => set.has(sec) || set.has(sec - 1) || set.has(sec + 1);
  return {
    seconds: span,
    stealTotalMs: total,
    stealSecs10: stealSecs.length,
    stealSecs10WithSlow: stealSecs.filter(([s]) => near(slowSecs, s)).length,
    slowSecs: slowSecs.size,
    slowSecsWithSteal: [...slowSecs].filter((s) => [s - 1, s, s + 1].some((q) => (perSec.get(q) ?? 0) >= 10)).length,
    overSecs: overSecs.size,
    overSecsWithSteal: [...overSecs].filter((s) => [s - 1, s, s + 1].some((q) => (perSec.get(q) ?? 0) >= 10)).length,
    stealAtMinuteTop: stealSecs.filter(([s]) => s % 60 <= 3).length,
  };
}
