// 운영 (기획서 5-10) 의 일부러 틀린 판. 하네스가 서버를 띄울 때만 끼워 넣는다:
//   HODL_OPS_BAD=nokey,live node --import ./harness/opsbad.mjs server/src/main.js --stats <파일>
// 이 파일은 harness/ 에만 있고 배포에는 server/ 와 shared/ 만 올라가므로 배포 서버에서는 켤 수 없다. 켜지면 서버가 시작할 때 표준 오류에
// 경고를 찍는다 (server/src/ops.js 의 opsBad). 끄는 곳:
//   nokey       상태 화면이 운영자 비밀을 보지 않는다            live        상태 화면의 접속자, 방, 봇 수를 1초 기록 대신 물은 때 센다
//   droperror   오류 기록이 '규약 판이 다름' 을 빠뜨린다           leak        상태 화면의 방 표에 자리의 다시 붙기 열쇠(token)를 싣는다
//   noban       강퇴가 자리만 지우고 막지 않는다                  anykick     방장이 아닌 사람의 강퇴도 받는다
//   nofilter    낱말 거르기를 끈다                                broad       낱말 해시의 끝 두 자만 견준다 (멀쩡한 말을 막는 셈)
//   noflood     1초 3줄을 끈다                                    dropreport  신고를 기록 파일에 쓰지 않는다
//   noreportlimit 1분 3건을 끈다                                botcount    상태의 접속자와 봇을 고치기 전 셈으로 (봇 자리의 가짜 conn 을 사람으로)

globalThis[Symbol.for("hodlstrike.harness.opsBad")] = new Set(String(process.env.HODL_OPS_BAD ?? "").split(",").filter(Boolean));
