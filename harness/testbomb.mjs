// 폭탄 시험 길 (기획서 4-1, docs/하네스.md 51): 서버가 { t: "testbomb", act: "plant" | "defuse" } 를 받아 판정 코드의
// plantBomb, defuseBomb 를 바로 부르게 하는 길. 실제 설치와 해체(설치 지점, 키를 누르고 있기, 폭탄 들기)는 4-2 다.
// 하네스가 서버를 띄울 때만 끼워 넣는다 (testseat.mjs, slowtick.mjs 와 같은 길):
//   node --import ./harness/testbomb.mjs server/src/main.js
// 이 파일은 harness/ 에만 있고 배포에는 server/ 와 shared/ 만 올라가므로 배포 서버에서는 켤 수 없다. 꺼져 있으면 서버는 이
// 메시지를 읽지 않는다 (harness/rounds.mjs 의 거짓 메시지 판이 잰다).

globalThis[Symbol.for("hodlstrike.harness.testBomb")] = true;
