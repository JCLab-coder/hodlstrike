// 팀 알림판 (기획서 5-4, docs/봇.md 2-4). 같은 팀 봇끼리 아는 것은 사람이 팀 채팅으로 알릴 만큼만: 가는 지점과 넘을 목 (공격),
// 지키는 지점 (수비), 목을 넘는다. 봇이 말한 것(say)을 그 팀의 판에 적고, 같은 팀 봇은 알아챈 것의 team 칸으로 읽는다. 채팅처럼 받는 대로
// 바로 보인다 (같은 틱에 뒤에 생각하는 봇도 읽는다). 준비가 열리면 지운다. 서버(server/src/bots.js)와 하네스가 같은 파일을 부른다.

export const TEAM_CALLS = {
  max: 64, // 판 하나에 남기는 줄
};

export function createBoards() {
  return { key: null, teams: {} };
}

// 그 라운드의 그 팀 판. round: 그 팀이 받는 round 소식 (없으면 자유 방)
export function boardOf(boards, round, team) {
  const key = round ? `${round.round}:${round.attack}:${round.phase === "prep" ? round.since : "f"}` : "free";
  // 준비가 열리면 새 판 (싸움으로 넘어가도 이어 쓴다)
  if (round && round.phase === "prep" && boards.key !== key) (boards.key = key), (boards.teams = {});
  return (boards.teams[team] ??= []);
}

export function post(board, says, from, tick) {
  for (const c of says ?? []) board.push({ ...c, from, tick });
  if (board.length > TEAM_CALLS.max) board.splice(0, board.length - TEAM_CALLS.max);
}
