// '아무 방이나 들어가기' (기획서 5-11) 의 일부러 틀린 판. 하네스가 서버를 띄울 때만 끼워 넣는다:
//   HODL_QUICK_BAD=nofilter node --import ./harness/quickbad.mjs server/src/main.js --stats <파일>
// 가상 시계 로비 (harness/quickscene.mjs) 는 같은 표를 프로세스 안에서 직접 켠다.
// 이 파일은 harness/ 에만 있고 배포에는 server/ 와 shared/ 만 올라가므로 배포 서버에서는 켤 수 없다. 켜지면 서버가 시작할 때 표준 오류에
// 경고를 찍는다 (server/src/lobby.js 의 quickBad). 끄는 곳:
//   nofilter    빼는 기준을 끈다 (하네스 방, 비밀 방, 강퇴된 방, 끝나 가는 방, 사람 없는 방, 곧 싸울 수 없는 방, 자유 방도 고른다)
//   nocap       정원 셈을 끈다 (꽉 찬 방도 고른다)
//   nosteal     싸움 중 봇과 바로 바꾸기를 끈다 (5-4 그대로 구경이나 기다림으로 시작)
//   alwaysnew   늘 새 방을 연다 (사람 방이 있어도)

globalThis[Symbol.for("hodlstrike.harness.quickBad")] = new Set(String(process.env.HODL_QUICK_BAD ?? "").split(",").filter(Boolean));
