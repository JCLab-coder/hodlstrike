// 폭탄전 판 하나의 라운드 상태와 승리 판정 (기획서 4-1). 서버가 방마다 하나를 쥐고 틱마다 부른다. 화면과 소켓을 모르는 순수한 셈이다.
// 시간은 방의 게임 시계 틱으로만 잰다 (CLAUDE.md 3번). 규칙 숫자는 shared/rules.js 에서만 읽는다.
//
// 라운드 상태: 준비(prep) → 싸움(fight) → 끝(end) → 다음 라운드의 준비. 승리 판정은 싸움일 때만 한다.
// 승리 조건 다섯 (까닭 → 이기는 쪽):
//   exploded 폭발 → 공격, defendersDown 수비팀 전멸 → 공격,
//   defused 해체 → 수비, timeUp 시간 종료(설치되지 않았을 때) → 수비, attackersDown 설치 전 공격팀 전멸 → 수비
// 가장자리 (기획서 4-1 의 '정한 것'): 설치 뒤 공격팀 전멸은 끝내지 않는다. 같은 틱 동시 전멸은 설치 전이면 수비, 설치 뒤면 공격.
// 해체를 마친 틱과 터질 틱이 같으면 해체가 먼저 (방은 그 틱의 입력과 해체를 돌린 뒤 stepMatch 를 부른다).
// 점수는 팀 이름에 붙는다 (공수를 바꿔도 따라간다, 4-4).

import { BOMB, ruleTicks } from "../rules.js";

// 판 끝(over, 기획서 4-4): 한 팀이 winRounds 에 닿은 라운드가 갈린 틱부터 overSeconds 동안 결과를 보인 뒤 새 판의 1라운드 준비
export const PHASES = ["prep", "fight", "end", "over"];
export const SIDE_OF_REASON = { exploded: "attack", defendersDown: "attack", defused: "defend", timeUp: "defend", attackersDown: "defend" };

// tick: 판을 연 방 시각. 첫 라운드는 그 틱에 준비로 시작한다. teams: [첫 공격팀, 첫 수비팀] (서버가 규약의 TEAMS 를 넘긴다.
// 첫 공격은 청랑, 3단계부터 청랑이 공격 시작 자리를 쓴다). 판정 코드는 규약(net/)에 기대지 않는다
export function createMatch(tick, [attack, defend]) {
  return {
    teams: [attack, defend], // 새 판의 첫 공격과 수비
    round: 1,
    phase: "prep",
    since: tick, // 지금 상태가 시작된 방 시각
    attack,
    defend,
    score: { [attack]: 0, [defend]: 0 },
    plantTick: null, // 폭탄이 설치된 방 시각
    bomb: freshBomb(), // 폭탄 주인, 설치된 자리, 설치하는 중, 해체하는 중 (sim/bomb.js, 기획서 4-2)
    result: null, // { winner: 팀, side: "attack" | "defend", reason, tick }
    final: null, // 판 끝의 결과 { winner, score } (방이 사람마다의 쓰러뜨린 수와 쓰러진 수 players 를 더한다)
    changed: true, // 방이 소식을 보낼 차례인가 (보낸 뒤 방이 내린다)
  };
}

// 라운드마다 새 폭탄 상태. blocked: 끊긴 뒤 아직 E 를 떼지 않은 자리 (다시 누르기 전에는 세지 않는다)
function freshBomb() {
  return { carrier: null, carrierAt: null, dropped: null, planter: null, at: null, planting: null, defusing: null, blocked: {} };
}

// 설치: 싸움 중이고 아직 갈리지 않았고 설치되지 않았을 때만. 설치하면 라운드 시계는 멈추고 폭탄 시계가 간다. at: 폭탄 자리 [x, y, z]
export function plantBomb(m, tick, at = null) {
  if (m.phase !== "fight" || m.result || m.plantTick !== null) return false;
  m.plantTick = tick;
  m.bomb.at = at;
  m.changed = true;
  return true;
}

// 해체: 싸움 중이고 설치되어 있고 아직 갈리지 않았을 때만. 그 틱에 수비가 이긴다
export function defuseBomb(m, tick) {
  if (m.phase !== "fight" || m.result || m.plantTick === null) return false;
  endRound(m, tick, "defused");
  return true;
}

function endRound(m, tick, reason) {
  const side = SIDE_OF_REASON[reason];
  const winner = side === "attack" ? m.attack : m.defend;
  m.score[winner] += 1;
  m.result = { winner, side, reason, tick };
  // 이긴 팀이 winRounds 에 닿았으면 라운드의 끝 대신 판 끝
  if (m.score[winner] >= BOMB.winRounds) {
    m.phase = "over";
    m.final = { winner, score: { ...m.score } };
  } else m.phase = "end";
  m.since = tick;
  m.changed = true;
}

// 사람이 있는데 산 사람이 없는 팀 (사람이 하나도 없는 팀은 전멸로 보지 않는다)
const wiped = (t) => !!t && t.members > 0 && t.alive === 0;

// 다음 라운드(또는 다시 하는 준비)의 준비를 연다
function openPrep(m, tick) {
  m.phase = "prep";
  m.since = tick;
  m.plantTick = null;
  m.bomb = freshBomb();
  m.result = null;
  m.changed = true;
  return "prep";
}

// 붙어 있는 사람이 있는 팀 (connected 를 주지 않으면 members 로)
const present = (t) => !!t && (t.connected ?? t.members) > 0;

// 한 틱: tick 은 이 틱을 돈 방 시각, alive 는 팀마다 { members, alive, connected } (산 사람: 붙어 있고 쓰러지지 않은 자리).
// 한 틱에 상태는 한 번만 넘어간다. 준비가 이 틱에 열렸으면 "prep" (방이 모든 자리를 새 판으로 시작한다), 라운드가 이 틱에 갈렸으면 그 결과
export function stepMatch(m, tick, alive) {
  if (m.phase === "prep") {
    if (tick - m.since < ruleTicks("prepSeconds")) return null;
    // 사람이 모자라면 준비를 처음부터 다시 (기획서 4-4: 따로 기다림 상태를 두지 않는다)
    // 사람이 모자라 다시 연 준비는 표시해 둔다: 방이 시선을 되돌리지 않는 welcome 을 보낸다 (기획서 4-8)
    if (!present(alive[m.attack]) || !present(alive[m.defend])) return (m.reprep = true), openPrep(m, tick);
    m.phase = "fight";
    m.since = tick;
    m.changed = true;
    return null;
  }
  if (m.phase === "end") {
    if (tick - m.since < ruleTicks("endSeconds")) return null;
    m.round += 1;
    // 전반이 끝났다: 공격과 수비를 바꾼다 (점수는 팀 이름에 붙어 따라간다)
    if (m.round === BOMB.halfRounds + 1) [m.attack, m.defend] = [m.defend, m.attack];
    return openPrep(m, tick);
  }
  if (m.phase === "over") {
    if (tick - m.since < ruleTicks("overSeconds")) return null;
    // 새 판: 0 대 0, 1라운드, 첫 공격
    [m.attack, m.defend] = m.teams;
    m.score = { [m.attack]: 0, [m.defend]: 0 };
    m.round = 1;
    m.final = null;
    m.newMatch = true;
    return openPrep(m, tick);
  }
  if (m.result) return null;
  const attackDown = wiped(alive[m.attack]);
  const defendDown = wiped(alive[m.defend]);
  if (m.plantTick !== null) {
    if (tick - m.plantTick >= ruleTicks("bombSeconds")) endRound(m, tick, "exploded");
    else if (defendDown) endRound(m, tick, "defendersDown");
  } else if (attackDown) endRound(m, tick, "attackersDown");
  else if (defendDown) endRound(m, tick, "defendersDown");
  else if (tick - m.since >= ruleTicks("roundSeconds")) endRound(m, tick, "timeUp");
  return m.result;
}

// 방 사람에게 보내는 소식 (규약 판 7). 남은 시간은 받는 쪽이 방 시각과 규칙 표로 셈한다.
// team: 받는 사람의 팀. 폭탄 주인과 떨어진 자리는 공격팀에게만 싣는다 (기획서 4-3, 상대에게 알리지 않는다). 설치된 자리는 모두에게
export function roundMessage(m, rt, team = null) {
  const b = m.bomb;
  const bomb = { at: b.at, planting: b.planting && { id: b.planting.id, since: b.planting.since }, defusing: b.defusing && { ...b.defusing } };
  if (team === m.attack) Object.assign(bomb, { carrier: b.carrier, dropped: b.dropped && { at: b.dropped.at, since: b.dropped.since } });
  const msg = { t: "round", rt, round: m.round, phase: m.phase, since: m.since, attack: m.attack, score: { ...m.score }, planted: m.plantTick, bomb, result: m.result ? { winner: m.result.winner, side: m.result.side, reason: m.result.reason } : null };
  if (m.final) msg.final = m.final;
  return msg;
}
