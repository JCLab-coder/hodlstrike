// 방을 받을 문턱 (기획서 5-9 의 '서버가 감당할 만큼만 방을 받는다', 2026-11-19 감독 지시, docs/하네스.md 57장).
// 서버 하나가 감당할 짐을 넘기 전에 새 방을 줄인다: 새 봇 방은 봇 수를 줄여 열고, 그래도 넘으면 열지 않고 열린 방으로 안내한다 (busy).
// 이미 하는 방은 건드리지 않는다 (그 방의 틱을 지킨다). 방장이 봇 수를 늘리는 것도 그 방이 받은 봇 수까지만.
//
// 짐은 둘 가운데 큰 것으로 본다 (vCPU 하나를 1 로):
//  - 셈한 짐: 바탕 + 봇마다 + 사람마다. 방이 막 열려 아직 CPU 에 나타나지 않은 몫도 바로 든다
//  - 잰 짐: 지난 5초 동안 이 프로세스의 CPU 몫 (모든 스레드의 합)
// 그리고 지난 5초의 1초마다 틱 일 99번째의 가운데값이 한 틱(16.7ms)을 넘으면 새 방을 받지 않는다 ('틱 일이 금을 넘기 시작했다').
// 숫자는 재기 서버(small_3_0, 운영과 같은 등급, 버스트 여유 0%)에서 방 수와 봇 수마다 세 판씩 잰 표에서 정했다 (harness/loadtable.mjs,
// 기획서 5-9 의 문턱 표). 버스트 여유가 바닥인 때의 표로 정한 까닭: 오래 무거우면 버스트는 반드시 바닥나고, 그때 견디는 것이 서버가
// 늘 감당하는 몫이다.
//  - 바탕 0.08, 봇마다 0.009, 사람마다 0.013: 표의 CPU 를 봇방 1 ~ 5, 사람방 1 ~ 3 에서 3%p 안으로 맞춘다
//  - 짐 상한 0.45: 표에서 버틴 가장 무거운 차림이 사람방3 (0.47 ~ 0.48), 봇방4 (0.42 ~ 0.43). 무너진 차림은 봇방5 둘째, 셋째 판
//    (0.83, 1.00), 사람방4 (1.12 ~ 1.23)
//  - 틱 일 16.7ms: 버틴 차림의 1초마다 틱 일 99번째 가운데값은 9.8ms 까지, 무너진 차림은 57.9ms 부터
//  - 봇이 셋보다 적게 남으면 봇 방을 열지 않는다 (사람 하나와 봇 둘로는 폭탄전이 되지 않는다. 열린 방으로 안내한다)

import { TEAMS, TEAM_MAX } from "../../shared/net/protocol.js";

export const ADMIT = { base: 0.08, perBot: 0.009, perPerson: 0.013, limit: 0.45, tickWorkMs: 1000 / 60, minBots: 3, windowS: 5 };

// 셈한 짐: 지금 앉은 자리 (기다리는 사람도 곧 앉는다). 사람은 붙어 있는 자리만 센다: 끊긴 사람의 자리는 다시 붙기를 기다리며
// 남겨 둘 뿐 셈이 거의 없다 (2026-11-19 운영 첫 배포: 처음에는 모두 세어, 배포 확인이 1초마다 연 방 100여 개의 남은 자리 때문에 새 방이 busy 로 막혔다)
export function seatLoad(lobby) {
  let bots = 0;
  let people = 0;
  for (const room of lobby.rooms.values()) {
    for (const s of room.seats.values()) s.bot ? bots++ : s.conn ? people++ : 0;
    people += room.waiting?.length ?? 0;
  }
  return ADMIT.base + bots * ADMIT.perBot + people * ADMIT.perPerson;
}

// 잰 짐: main.js 가 1초마다 넣는 [CPU 몫, 틱 일 99번째 ms] 의 지난 windowS 초
export function noteLoad(lobby, cpu, work99) {
  (lobby.loadRing ??= []).push([cpu, work99]);
  if (lobby.loadRing.length > ADMIT.windowS) lobby.loadRing.shift();
}
function measured(lobby) {
  const r = lobby.loadRing ?? [];
  if (!r.length) return { cpu: 0, work: 0 };
  const w = r.map((x) => x[1]).sort((a, b) => a - b);
  return { cpu: r.reduce((a, x) => a + x[0], 0) / r.length, work: w[Math.floor(w.length / 2)] };
}

// 새 방을 열 때: 받을 봇 수 (0 이상), 또는 null (열지 않는다). wantBots 는 사람 하나가 연 방에 채울 봇 수
export function admitRoom(lobby, wantBots) {
  const m = measured(lobby);
  const now = Math.max(seatLoad(lobby), m.cpu);
  const why = { load: Math.round(now * 1000) / 1000, cpu: Math.round(m.cpu * 1000) / 1000, work: Math.round(m.work * 100) / 100 };
  if (m.work > ADMIT.tickWorkMs) return { bots: null, why: { ...why, reason: "tick" } };
  const room = now + ADMIT.perPerson; // 연 사람
  if (room > ADMIT.limit) return { bots: null, why: { ...why, reason: "load" } };
  if (!wantBots) return { bots: 0, why };
  const fits = Math.max(0, Math.floor((ADMIT.limit - room) / ADMIT.perBot + 1e-9));
  const bots = Math.min(wantBots, fits);
  if (bots < Math.min(wantBots, ADMIT.minBots)) return { bots: null, why: { ...why, reason: "load" } };
  return { bots, why };
}

// 봇 수를 팀마다 채울 수로: 사람 하나가 연 방에서 봇 bots 개가 들도록 (사람 팀은 사람 + 봇)
export function fillFor(bots) {
  const total = bots + 1;
  const big = Math.min(TEAM_MAX, Math.ceil(total / 2));
  return Object.fromEntries(TEAMS.map((t, i) => [t, Math.max(1, i === 0 ? big : Math.min(TEAM_MAX, total - big))]));
}

// 상태 화면 (기획서 5-10): 지금 짐 (셈한 짐과 잰 CPU 가운데 큰 것), 상한, 지난 5초 틱 일 가운데값
export function admitInfo(lobby) {
  const m = measured(lobby);
  const seat = seatLoad(lobby);
  const r = (v, k = 1000) => Math.round(v * k) / k;
  return { on: !!lobby.admit, load: r(Math.max(seat, m.cpu)), seatLoad: r(seat), cpu: r(m.cpu), work: r(m.work, 100), limit: ADMIT.limit };
}
