// 시험 자리 고르기 (기획서 3-7, docs/하네스.md 49.8): 들어갈 때(hello) 보낸 시작 자리(spawn)를 서버가 받게 하는 길.
// 하네스가 서버를 띄울 때만 끼워 넣는다 (3-3 의 slowtick.mjs 와 같은 길):
//   node --import ./harness/testseat.mjs server/src/main.js
// 이 파일은 harness/ 에만 있고 배포에는 server/ 와 shared/ 만 올라가므로 배포 서버에서는 켤 수 없다. 꺼져 있으면 서버는 spawn 을
// 무시하고 팀의 시작 자리를 고른다 (시작 자리는 서버가 정한다. 주소의 ?spawn= 을 바꿔도 소용없다, harness/seatgate.mjs 가 잰다)

globalThis[Symbol.for("hodlstrike.harness.testSeats")] = true;
