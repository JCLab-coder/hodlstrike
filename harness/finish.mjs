// 편 마무리 검사: 편을 마무리할 때 돈다 (커밋 전 검사는 이것의 빠른 일부만 돈다, docs/하네스.md 17).
// 하나라도 실패하면 종료 코드 1. perf, livefire, playlive 같은 실제 크롬 검사는 이 맥의 크롬을 화면 없이 그래픽 카드로 띄운다
// (화면 있는 창은 각 스크립트에 --headed 를 주고 따로 돌린다).
//
// 나눠 돌리기 (2026-10-12, docs/하네스.md 17장 '나눠 돌리기'): 검사끼리 서로 기대지 않으므로
//   - together: 게임 시계를 하네스가 한 틱씩 넘기거나 사진만 찍는 검사. 다른 일과 겹쳐도 숫자가 바뀌지 않아 동시에 셋까지 돌린다.
//   - alone: 실제 시계로 프레임, 늦음, 걸린 시간을 재는 검사. 다른 무거운 일과 겹치면 흔들리므로 together 가 다 끝난 뒤 하나씩.
// 포트는 검사마다 달라 겹치지 않는다. --serial 이면 예전처럼 차례로 하나씩 (견주기용).
//   cd harness && npm run finish
//   cd harness && npm run finish -- --serial
//   cd harness && npm run finish -- --jobs 2           # together 를 동시에 몇 개까지
//   cd harness && npm run finish -- --skip perf,live   # 그래픽 카드를 쓸 수 없을 때 (그 칸은 '건너뜀' 으로 적는다)
//   cd harness && npm run finish -- --skip seoul        # 서울 게임 서버에 닿을 수 없을 때 (서울 10명 판)
//   cd harness && npm run finish -- --skip cost         # 돈이 드는 검사 (한 달 비용의 Cost Explorer, 한 판 0.03달러) 를 빼고
//   cd harness && npm run finish -- --only perf        # 그 열쇠의 항목만 (나머지는 '건너뜀')
//   cd harness && npm run finish -- --from netnades.mjs # 멈춘 편 마무리를 그 검사부터 잇는다 (돌리는 차례에서 앞의 것은 '건너뜀', 53장 (라))

import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { exitWith, makeOutDir, onShutdown, table } from "./lib.mjs";

const JOBS = [
  ["단위 시험", "npm", ["test", "--silent"], "../client"],
  ["화풍 검사", "node", ["art.mjs"]],
  ["평면도 검사", "node", ["mapplan.mjs"]],
  ["우물터의 우물 (자리, 높이, 탄 막음, 봇 지도의 엄폐 자리와 설치 자리. 기획서 5-7 셋째 지시)", "node", ["mapwell.mjs"]],
  ["조각 검사", "node", ["kit.mjs"]],
  ["세우기 검사", "node", ["mapbuild.mjs"]],
  ["맵 프레임", "node", ["mapperf.mjs"]],
  ["빛 굽기 검사", "node", ["maplight.mjs"]],
  ["굽기 정답 검사", "node", ["maptruth.mjs"]],
  ["충돌 검사", "node", ["mapsolid.mjs"]],
  // 봇 (docs/하네스.md 52장). 길 찾기 시간을 재므로 혼자
  ["봇의 지도 (바른 걸을 곳 덮음, 길 찾기 2,000쌍의 시간과 길이, 엄폐, 설치, 목. 기획서 5-1)", "node", ["botmap.mjs"], ".", "live"],
  ["봇의 감각 (장면 판, 걷는 봇 열의 봇 대 봇 1,000라운드, 감각 셈 시간. 기획서 5-2)", "node", ["botsense.mjs"], ".", "live"],
  ["봇의 판단과 몸 (반응, 겨누기, 같은 입력, 보통 다섯 대 쉬움 다섯 1,000라운드. 기획서 5-3)", "node", ["botmind.mjs"], ".", "live"],
  ["남의 총소리와 수류탄 (배포 빌드 실제 크롬 두 창, 두 귀 녹음. 기획서 5-3)", "node", ["netshots.mjs"], ".", "live"],
  ["팀 작전과 빈자리 (서버의 봇 자리로 보통 다섯 대 보통 다섯 1,000라운드, 들고 나기 100번, 봇 이름. 기획서 5-4)", "node", ["botteam.mjs"], ".", "live"],
  ["혼자 연 방에서 봇과 한 판 (배포 빌드 실제 크롬 한 창, 판 끝까지, 설치와 해체 장면. 기획서 5-4)", "node", ["botsolo.mjs"], ".", "live"],
  ["봇 검증 (봇 대 봇 2,000라운드 두 번, 기준판, 나쁜 봇 셋, 경로 그림, 성능. 기획서 5-5)", "node", ["botcheck.mjs"], ".", "live"],
  ["봇 장면 열둘과 20초 나뉨, 엄폐 장면 (머리만 내놓기, 앉은 봇, 옆과 뒤에서 다가가기) (가상 시계. 기획서 5-5, 5-7)", "node", ["botscene.mjs"], ".", "live"],
  ["봇 장면 영상 (배포 빌드 실제 크롬 한 창, 장면 열둘. 기획서 5-5)", "node", ["botlive.mjs"], ".", "live"],
  ["남의 수류탄이 화면에 보인다 (배포 빌드 크롬 두 창. 기획서 5-5)", "node", ["netnades.mjs"], ".", "live"],
  // 렉 보정 (docs/하네스.md 53장). 실제 시계와 중계의 흔들림을 재므로 혼자
  ["렉 보정 (가짜 플레이어, 왕복 150, 300, 500ms, 되돌린 자리, 숨은 상대, 한도, 성능, 봇의 공격. 기획서 5-6)", "node", ["lagcomp.mjs"], ".", "live"],
  ["렉 보정 일부러 틀린 판 (한도를 끝없게 바꾼 사본, 숨은 상대가 잡히는가. 기획서 5-6)", "node", ["lagcomp.mjs", "--bad"], ".", "live"],
  ["렉 보정 실제 크롬 (배포 빌드, 왕복 150ms 의 입력에서 화면, 서 있는 상대 100발, 장면 넷. 기획서 5-6, 5-7)", "node", ["lagcomplive.mjs"], ".", "live"],
  // 벽 너머 정보 막기 (docs/하네스.md 56장). 봇 대 봇 워커 여덟과 실제 시계의 중계, 실제 크롬이라 혼자
  ["벽 너머 정보 막기 (봇 대 봇 1,000라운드의 snap, 소식 그대로, 구경, 받는 양, 막기 셈 시간, 왕복 100ms 의 모퉁이 나옴과 내밈 200번씩. 기획서 5-8)", "node", ["wallhide.mjs"], ".", "live"],
  ["벽 너머 정보 막기 실제 크롬 (배포 빌드 한 창, 모퉁이 나옴 20번과 내밈 20번, 보이는데 그리지 않은 장, 장면 그림. 기획서 5-8)", "node", ["wallhidelive.mjs"], ".", "live"],
  ["사람 판 (배포 빌드 실제 크롬 한 창, 혼자 연습, 자유 방, 폭탄전 청랑과 적호, 과녁 0, 봇이 알아채고 쏘기, 머리만 내놓기, 설치와 해체, 누운 몸, 쓰러뜨림 칸, 라운드 끝 판, 공수 바뀜. 기획서 5-7)", "node", ["humanplay.mjs"], ".", "live"],
  ["처음 온 사람 판 (배포 빌드 실제 크롬, 지점 표시만 따라 걸어가 E 안내를 보고 설치, 진행 막대, 라운드 끝 판, 열린 방 목록. 기획서 5-7 둘째 지시)", "node", ["newcomer.mjs"], ".", "live"],
  ["열린 방 목록 = 서버의 방 (방 열기, 들어가기, 나가기 200번, 2초 안. 기획서 5-7 둘째 지시)", "node", ["roomlist.mjs"], ".", "live"],
  ["봇 고르기 (배포 빌드 실제 크롬: 첫 화면의 넣음, 팀마다 수, 난이도, 방장의 봇 칸, 사람끼리만 방, 목록의 봇 칸, 판 끝. 기획서 5-7 셋째 지시)", "node", ["botpick.mjs"], ".", "live"],
  ["봇 방 틱 일 (이 맥, 사람 하나 + 봇 아홉 방 둘 3분, 방 하나 99번째 8ms. 서울 판은 배포 뒤 seoulbots. 기획서 5-7 둘째 지시)", "node", ["seoulbots.mjs", "--local", "--minutes", "3"], ".", "live"],
  // 운영 (docs/하네스.md 58장, 기획서 5-10)
  ["운영 장면 판 (강퇴, 낱말 거르기, 도배, 신고, 비밀 없는 요청, 오류 열 가지, IP 와 token)", "node", ["opsscene.mjs"]],
  ["운영 실제 크롬 (배포 빌드, 메뉴의 신고와 내보내기, 상태 화면 10분과 1초 기록, 오류 열 가지가 화면에 뜨기까지. 기획서 5-10)", "node", ["opslive.mjs"], ".", "live"],
  // 정식 공개 (docs/하네스.md 59장, 기획서 5-11)
  ["아무 방이나 장면 판 (고르는 기준 200가지, 빼는 방 열 차림, busy, 60명 동시)", "node", ["quickscene.mjs"]],
  ["아무 방이나 실제 크롬 (배포 빌드, 빈 서버 셋과 사람 방 셋의 30초, busy 알림과 다시 해 보기, 첫 화면 겹침, 조작 안내, 휴대폰. 기획서 5-11)", "node", ["quicklive.mjs"], ".", "live"],
  ["운영 서울 (서울 게임 서버의 상태 화면: 비밀 없는 요청 16가지, 판 이름과 Node 판, 문턱. 기획서 5-10)", "node", ["opsseoul.mjs"], ".", "seoul"],
  // 한 달 비용은 Cost Explorer 를 부를 때마다 0.01달러가 든다 (한 판 세 번). 돈이 드는 검사라 따로 cost 열쇠 (2026-11-22 5-13 에서 더함)
  ["한 달 비용 (공식 청구와 요금표, 상한 월 25달러. 기획서 5-10)", "node", ["opscost.mjs"], ".", "cost"],
  // 5-7 ~ 5-9 에 만들고 편 마무리에 빠져 있던 것 (2026-11-22 5-13 에서 더함, 기획서 5-13 의 첫 줄)
  ["쓰러뜨림 칸과 점수판의 차례 (서버 방을 봇으로, 일부러 틀린 꼴과 견줌. 기획서 5-7 다섯째 지시)", "node", ["killboard.mjs"]],
  ["방을 받을 문턱 장면 판 (가상 시계 로비, 줄여 열기와 busy, 이미 하는 방 그대로. 기획서 5-9)", "node", ["admitscene.mjs"]],
  ["폭탄 폭발 소리 (배포 빌드 크롬 두 창, 먼 자리, 벽 너머, 죽어서, 끝 판. 기획서 5-7 넷째 지시)", "node", ["bombsound.mjs"], ".", "live"],
  ["봇 따라가기 (배포 빌드 실제 크롬 한 창 8라운드, 옆걸음, 구경한 라운드. 기획서 5-9)", "node", ["botfollow.mjs"], ".", "live"],
  ["쓰러진 몸이 다시 서지 않음 (배포 빌드 크롬 한 창, 왕복 100ms. 기획서 5-9)", "node", ["corpselive.mjs"], ".", "live"],
  ["같은 팀 던짐 알림 (배포 빌드 크롬 한 창, 왕복 100ms, 1초 안, 상대에게 0. 기획서 5-9)", "node", ["teamcall.mjs"], ".", "live"],
  ["느려진 느낌, 서버 쪽 (가상 시계 방 셋 10분, 한 틱 99.9번째. 기획서 5-9, 5-12)", "node", ["botroomtick.mjs", "--minutes", "10"], ".", "live"],
  ["느려진 느낌, 화면 쪽 (배포 빌드 크롬 한 창, 왕복 100ms, 누르고 화면까지와 장 사이. 기획서 5-9)", "node", ["screencmp.mjs"], ".", "live"],
  // 멀티 (docs/하네스.md 49장): 클라이언트와 서버가 같은 sim 을 부르고 같은 입력에 틱마다 같은 상태를 내는가
  ["같은 입력 같은 상태", "node", ["simsync.mjs"]],
  ["가짜 플레이어 10분 (틱, 다시 붙기 100번, 장난 셋 1분씩, 들고 나기 100번)", "node", ["netbots.mjs", "--long"]],
  ["방 10분 (40명 방 8개 섞임, 꽉 찬 방, 빈 방, 닉네임)", "node", ["rooms.mjs", "--long"]],
  ["로비와 방 (배포 빌드, 실제 크롬 여러 창)", "node", ["lobby.mjs"], ".", "live"],
  ["채팅 (가짜 플레이어 10명, 1,000줄)", "node", ["chat.mjs"]],
  ["채팅 (배포 빌드, 실제 크롬 두 창, 키가 새지 않음)", "node", ["chatlive.mjs"], ".", "live"],
  ["위치 동기화 10분 (가짜 플레이어 10명)", "node", ["sync.mjs", "--long"]],
  ["발 미끄러짐 (걷기, 뛰기, 앉아 걷기)", "node", ["stride.mjs"], ".", "live"],
  ["다른 사람의 발소리 (배포 빌드, 두 귀 녹음)", "node", ["peersteps.mjs"], ".", "live"],
  ["두 창 영상 (배포 빌드, 다른 사람의 걸음 동작)", "node", ["synclive.mjs"], ".", "live"],
  ["멈췄다 돌아올 때의 시점 (배포 빌드, 150ms 멈춤 12번, 튐 지수)", "node", ["pauselive.mjs"], ".", "live"],
  ["서버 명중 판정 (가짜 플레이어, 거짓 메시지 1,000개, 부위별 피해, 수류탄, 다시 태어남, 먼저 그린 맞음)", "node", ["hits.mjs"]],
  ["맞은 표시 (배포 빌드 두 창, 피, 체력, 화살표, 맞은 소리)", "node", ["hitlive.mjs"], ".", "live"],
  ["몸끼리 막기 (가짜 플레이어 둘, 지연 없이와 왕복 100ms)", "node", ["bodies.mjs"]],
  ["몸끼리 막기 장면 판 (가상 시계, 무작위 각도 400번, 지연과 흔들림. 2026-11-23 5-13)", "node", ["bodyscene.mjs"]],
  ["폭탄전 규칙 표와 라운드 상태 (승리 조건 다섯을 일부러, 가장자리, 거짓 메시지, 실제 서버 한 판. 기획서 4-1)", "node", ["rounds.mjs"]],
  ["폭탄 설치와 해체 (지점 안팎 40곳, 끊기 셋과 해체 끊기 셋 × 10, 폭발 피해, 지운 시험 길. 기획서 4-2)", "node", ["bombs.mjs"]],
  ["폭탄이 다른 사람 화면에 보이고 똑딱임이 빨라진다 (배포 빌드 두 창, 실제 시계, 두 귀 녹음. 기획서 4-2)", "node", ["bomblive.mjs"], ".", "live"],
  ["폭탄 줍기와 같은 팀 사격 (떨어짐과 줍기 20번, 같은 팀 여섯 무기와 상대 팀 대조, 섬광. 기획서 4-3)", "node", ["bombteam.mjs"]],
  ["떨어진 폭탄이 같은 팀 화면에만 (배포 빌드 두 창, 실제 시계. 기획서 4-3)", "node", ["droplive.mjs"], ".", "live"],
  ["라운드 흐름과 전반 후반 (준비, 판 셋 38라운드, 들어오기, 모자람, 지연 아래 대본 다섯. 기획서 4-4)", "node", ["roundflow.mjs"]],
  ["결과 화면 (배포 빌드 두 창, 실제 시계로 8 대 0 한 판. 기획서 4-4)", "node", ["resultlive.mjs"], ".", "live"],
  ["죽은 뒤 구경의 상대 자리와 고르기 (가상 시계, 기획서 4-5)", "node", ["spectate.mjs"]],
  ["구경 시점 = 그 사람의 화면 (배포 빌드 세 창과 가짜 플레이어 둘. 기획서 4-5)", "node", ["spectatelive.mjs"], ".", "live"],
  ["무기 고르기와 기관단총 (수치표, 20m 와 5m 피해, 연사, 준비에만 고르기. 기획서 4-6)", "node", ["loadout.mjs"]],
  ["무기 고르기 메뉴 (배포 빌드 두 창, B 를 눌러 셋을 차례로, 제비로 쏘는 영상. 기획서 4-6)", "node", ["picklive.mjs"], ".", "live"],
  ["화면 글자 = 서버 판 (배포 빌드 두 창, 승리 조건 다섯과 피해 표시 끔, 킬 알림, 점수판. 기획서 4-7)", "node", ["roundlive.mjs"], ".", "live"],
  ["화면 정보 기준 (배포 빌드 두 창, 1920×1080 과 1280×720, docs/화풍.md 2.7. 기획서 4-7)", "node", ["hudlook.mjs"], ".", "live"],
  ["첫 화면에서 싸움까지 30초, 혼자 연 폭탄전 방의 기다림 (배포 빌드, 사람처럼. 기획서 4-8)", "node", ["firstlive.mjs"], ".", "live"],
  ["설정 넷과 새로고침, 저장소를 막은 창, 감도 2배 (배포 빌드 한 창. 기획서 4-8)", "node", ["setlive.mjs"], ".", "live"],
  // 폭탄전 세 겹(docs/하네스.md 51장)을 서울에서 한 판으로: 서울 게임 서버에 크롬 2창과 가짜 8명, 대본으로 승리 조건 다섯을 저마다 두 번 이상,
  // 진짜 망에서 설치와 해체 (기획서 4-9, 51.9). 2026-11-10 4-10 에서 더함 (51장 '언제 도는가' 의 표에는 4-9 부터 편 마무리 ○ 였는데 빠져 있었다)
  ["서울 10명 폭탄전 한 판 (배포 서버, 크롬 2창과 가짜 8명, 승리 조건 다섯 저마다 2번 이상. 기획서 4-9)", "node", ["seoulbomb.mjs"], ".", "seoul"],
  // 서울 공개 판 (2026-11-22 5-12 에서 더함, docs/하네스.md 60장): 방 셋 (방마다 크롬 1 + 가짜 2 + 봇 7) 30분. 운영에서는 지킴이가 사람이 못 들어온 초나 busy 에 멈춘다
  ["서울 공개 판 (배포 서버, 폭탄전 방 셋 30분, 방마다 크롬 1 + 가짜 2 + 봇 7. 기획서 5-12)", "node", ["seoulopen.mjs"], ".", "seoul"],
  ["몸끼리 막기 영상 (배포 빌드 두 창)", "node", ["bodylive.mjs"], ".", "live"],
  ["피 (배포 빌드 두 창, 세 거리 × 두 군복, docs/화풍.md 2.6)", "node", ["bloodlive.mjs"], ".", "live"],
  ["시작 자리와 팀을 주소로 고를 수 없음 (배포 빌드, 배포 서버)", "node", ["seatgate.mjs"], ".", "live"],
  ["지연과 끊김 시험 (다섯 판, 3초 끊었다 잇기 50번)", "node", ["badnet.mjs"]],
  ["150ms 에서 내 손 (배포 빌드, 입력에서 화면까지)", "node", ["inputlag.mjs"], ".", "live"],
  ["두 창 영상, 지연 100ms (배포 빌드, 사람이 연다)", "node", ["synclive.mjs", "--delay", "100", "--label", "지연100"], ".", "live"],
  ["지연 시험 페이지 (넣은 지연과 끊김을 읽는가)", "node", ["latencypage.mjs"]],
  ["실제 크롬과 서버의 같은 상태 (배포 빌드 1분, 이 맥의 서버)", "node", ["enginesync.mjs"], ".", "live"],
  ["수학 함수가 엔진마다 같은가 (이 맥의 Node 와 크롬, 서울은 따로)", "node", ["mathcheck.mjs", "--no-seoul"], ".", "live"],
  ["HTTPS 와 도메인 (https://hodlstrike.com, 넘기기, 인증서와 갱신, 두 창)", "node", ["https.mjs"], ".", "live"],
  ["같은 와이파이 판 (이 맥의 와이파이 주소, 크롬과 가짜 플레이어 10분)", "node", ["lanplay.mjs"], ".", "live"],
  ["프레임 기록 읽기가 맞는가 (개발자 도구 갈래의 기록과 rAF)", "node", ["frametrace.mjs", "--self-check"], ".", "live"],
  ["비밀값 모양이 잡히는가 (가짜 값과 비슷한 것)", "node", ["secretscan.mjs", "--self-test"]],
  ["AWS 권한과 비용 알림 (거절 둘, 서울 Lightsail, 예산 네 줄)", "node", ["awsperm.mjs"]],
  ["원작 점검의 화면 글자가 빠짐없는가 (3단계와 4단계 새 글자)", "node", ["screentext.mjs"]],
  ["실사용 검증 (전부)", "node", ["verify.mjs"]],
  ["손 자리 사진", "node", ["viewmodels.mjs"]],
  ["손 동작", "node", ["actions.mjs"]],
  ["흔들림 크기", "node", ["sway.mjs"]],
  ["쏠 때 튐", "node", ["kick.mjs"]],
  ["쏘는 순간 꾸밈 사진", "node", ["shotfx.mjs"]],
  ["맞은 자리 사진", "node", ["impacts.mjs"]],
  ["구멍 크기", "node", ["holes.mjs"]],
  ["두 팀 군인 사진", "node", ["soldiers.mjs"]],
  ["군인 동작과 피", "node", ["soldiermotion.mjs"]],
  ["탄착군", "node", ["spray.mjs"]],
  ["한 판 플레이", "node", ["playthrough.mjs"]],
  ["실제 크롬 프레임과 첫 로딩", "node", ["perf.mjs"], ".", "perf"],
  // 화면 없는 실제 크롬(그래픽 카드)과 실제 시계로 (docs/하네스.md 19, 20장). 화면 있는 창으로 보려면 따로 --headed 를 주고 돌린다
  ["실제 시계로 그린 화면의 손과 총", "node", ["livefire.mjs"], ".", "live"],
  ["배포 빌드를 사람처럼 (영상)", "node", ["playlive.mjs", "--modes", "display,60,jitter"], ".", "live"],
  ["조준선 틈 (배포 빌드와 개발 빌드)", "node", ["crosshair.mjs"], ".", "live"],
  ["폭발의 겉모습 (개발 빌드, 프레임, 배포 빌드 영상)", "node", ["blast.mjs"], ".", "live"],
  ["반동 (배포 빌드와 개발 빌드)", "node", ["recoil.mjs"], ".", "live"],
  ["처음 꺼내고 쓸 때 멈추지 않음", "node", ["firstuse.mjs"], ".", "live"],
  ["저격총 확대 (실제 오른쪽 클릭)", "node", ["scope.mjs"], ".", "live"],
  ["무기 무게 (실제 키로 달리기)", "node", ["speed.mjs"], ".", "live"],
  ["총과 손의 소리 (배포 빌드 녹음)", "node", ["soundtap.mjs"], ".", "live"],
  ["폭발과 공간의 소리 (두 귀 녹음)", "node", ["soundworld.mjs"], ".", "live"],
  ["소리 장면 (배포 빌드 두 귀 녹음)", "node", ["soundscene.mjs"], ".", "live"],
  // 클로드 한 판: 목표만 주고 플레이 프로그램이 배포 빌드를 실제 시계로 논다. 같은 판을 Node 에서 다시 돌려 견주고,
  // Node 에서 수백 판 돌며 끼임을 찾고, 내려다본 기록 그림을 그린다 (docs/하네스.md 29장)
  ["클로드 한 판", "node", ["autoplay.mjs"], ".", "live"],
  // 볕골을 게임에 넣고 더한 것 (기획서 2-2-6, docs/하네스.md 37~39장)
  ["걸어서 맵 전체 (배포 빌드)", "node", ["mapwalk.mjs"], ".", "live"],
  ["달린 시간 (배포 빌드, 평면도와 견주기)", "node", ["maprun.mjs"], ".", "live"],
  ["볕골 공간 울림 (두 귀 녹음)", "node", ["mapspace.mjs"], ".", "live"],
  ["발소리 (파일과 배포 빌드 걷기)", "node", ["soundstep.mjs"], ".", "live"],
  ["게임 눈높이 그림", "node", ["mapshots.mjs", "--doc"]],
];

// 실제 시계로 재는 검사 (혼자 돈다)
// 폭탄전의 배포 빌드 크롬 검사는 실제 시계로 100ms, 1초, 녹음 간격을 잰다 (2026-11-10 4-10 에서 옮김: 4-2 ~ 4-9 에 더할 때 '같이' 에 두었다)
// 피(bloodlive)는 0.1초 안의 화면 전송 장으로, 프레임 기록 읽기(frametrace)는 느린 1% 로 재므로 혼자 돈다 (2026-11-10 4-10 에서 옮김: '같이' 에서
// 다른 검사와 겹친 편 마무리에서 화면 전송 장 사이가 233ms 까지 벌어져 피 하나를 0px 로 세었고, 두 프레임 셈의 느린 1% 가 5.3fps 갈렸다)
const ALONE = new Set(["bombsound.mjs", "botfollow.mjs", "corpselive.mjs", "teamcall.mjs", "botroomtick.mjs", "screencmp.mjs", "opsseoul.mjs", "opscost.mjs", "opslive.mjs", "quicklive.mjs", "wallhide.mjs", "wallhidelive.mjs", "botmap.mjs", "botsense.mjs", "botmind.mjs", "botteam.mjs", "botsolo.mjs", "botcheck.mjs", "botscene.mjs", "botlive.mjs", "netnades.mjs", "lagcomp.mjs", "lagcomplive.mjs", "humanplay.mjs", "newcomer.mjs", "botpick.mjs", "seoulbots.mjs", "netshots.mjs", "bloodlive.mjs", "frametrace.mjs", "bomblive.mjs", "droplive.mjs", "resultlive.mjs", "spectatelive.mjs", "picklive.mjs", "roundlive.mjs", "hudlook.mjs", "firstlive.mjs", "setlive.mjs", "seoulbomb.mjs", "seoulopen.mjs", "perf.mjs", "livefire.mjs", "playlive.mjs", "crosshair.mjs", "blast.mjs", "recoil.mjs", "firstuse.mjs", "scope.mjs", "speed.mjs", "soundtap.mjs", "soundworld.mjs", "soundscene.mjs", "autoplay.mjs", "mapwalk.mjs", "mapspace.mjs", "soundstep.mjs"]);
const SERIAL = process.argv.includes("--serial");
// 같이 돌리는 검사 하나가 소프트웨어 렌더러로 10코어 가운데 평균 5코어 쯤을 쓴다 (구멍 크기: 실제 57.7초에 CPU 289초).
// 셋을 겹치면 CPU 가 넘쳐 서로 느려져 줄지 않았다 (2026-10-12 2863초, 차례로 2857초). 둘까지
const JOBS_AT_ONCE = process.argv.includes("--jobs") ? Number(process.argv[process.argv.indexOf("--jobs") + 1]) : 2;

// 나눠 돌릴 때 실사용 검증은 단계 묶음 다섯으로 쪼갠다 (묶음마다 포트가 다르다). 혼자 돌면 660초 쯤으로 같이 돌리는 일의 절반이라
// 그 하나가 끝을 정했다. 괄호는 혼자 돌린 걸린 시간 (2026-10-12): 긴 것부터 꺼낸다
const VERIFY_PARTS = [
  ["실사용 검증: 맞은 자리", "impacts", 5184, 280],
  ["실사용 검증: 흔들림은 화면에만", "sway", 5182, 230],
  ["실사용 검증: 주 단계", "main", 5181, 150],
  ["실사용 검증: 쏠 때 튐, 쏘는 순간 꾸밈", "kick,shotfx", 5183, 140],
  ["실사용 검증: 군인, 배포 빌드", "soldiers,build", 5185, 90],
];
const EST = { "blast.mjs": 600, "mapshots.mjs": 15, "mapwalk.mjs": 420, "mapspace.mjs": 120, "mapsolid.mjs": 4, "verify.mjs": 700, "actions.mjs": 160, "soldiermotion.mjs": 140, "shotfx.mjs": 90, "viewmodels.mjs": 60, "holes.mjs": 50, "kick.mjs": 40, "impacts.mjs": 40, "soldiers.mjs": 40, "spray.mjs": 35, "playthrough.mjs": 25, "sway.mjs": 10, "mapplan.mjs": 10, "art.mjs": 2, "kit.mjs": 1, "mapbuild.mjs": 2, "mapperf.mjs": 40, "maplight.mjs": 40, "maptruth.mjs": 120, "soundstep.mjs": 240 };

if (!SERIAL) {
  const k = JOBS.findIndex((j) => j[2][0] === "verify.mjs");
  JOBS.splice(k, 1, ...VERIFY_PARTS.map(([name, part, port]) => [name, "node", ["verify.mjs", "--part", part], ".", undefined, { VERIFY_PORT: String(port) }]));
}
const est = (j) => (j[2][0] === "verify.mjs" ? VERIFY_PARTS.find((v) => v[1] === j[2][2])?.[3] ?? EST["verify.mjs"] : EST[j[2][0]] ?? 30);

const skip = new Set(process.argv.flatMap((a, i) => (a === "--skip" ? process.argv[i + 1].split(",") : [])));
const only = process.argv.includes("--only") ? new Set(process.argv[process.argv.indexOf("--only") + 1].split(",")) : null;
const out = makeOutDir("finish");
const rows = new Array(JOBS.length);
let failed = 0;
const t00 = Date.now();
// 편 마무리가 끊기면(Ctrl+C, SIGTERM) 돌고 있는 검사에 같은 신호를 보내, 검사마다 브라우저와 임시 폴더를 치우고 끝나기를 기다린다
const children = new Set();
onShutdown((sig) =>
  Promise.race([
    Promise.all([...children].map((p) => new Promise((done) => (p.exitCode !== null ? done() : (p.once("close", done), p.kill(sig)))))),
    new Promise((r) => setTimeout(r, 30_000)),
  ]),
);

// 메모리 문턱 (2026-11-22 5-13 감독 지시): 검사를 띄우기 전마다 이 맥의 메모리 여유 몫을 보고, MEM_MIN 아래면 올라올 때까지 기다린다.
// 까닭: 작업하는 컴퓨터에 다른 일이 있고, 5-13 첫 편 마무리가 '혼자' 묶음의 봇 판 (워커 여덟) 을 띄운 때 메모리가 모자라 통째로 멈췄다.
// 여유 몫은 macOS 의 memory_pressure 가 내는 'System-wide memory free percentage' (비운 쪽과 곧 비울 수 있는 쪽을 함께 센 값). 읽지 못하면 기다리지 않는다
const MEM_MIN = 30;
function memFree() {
  try {
    return Number(execFileSync("memory_pressure", ["-Q"], { encoding: "utf8", timeout: 10_000 }).match(/free percentage:\s*(\d+)/)?.[1] ?? NaN);
  } catch {
    return NaN;
  }
}
const memWaits = [];
async function memGate(name) {
  let free = memFree();
  if (!(free < MEM_MIN)) return;
  const t0 = Date.now();
  console.log(`[메모리] 여유 ${free}% (문턱 ${MEM_MIN}%): ${name} 을 띄우기 전에 기다린다`);
  while (free < MEM_MIN) {
    await new Promise((r) => setTimeout(r, 30_000));
    free = memFree();
  }
  const sec = Math.round((Date.now() - t0) / 1000);
  memWaits.push({ name, sec, free });
  console.log(`[메모리] 여유 ${free}%, ${sec}초 기다린 뒤 ${name} 을 띄운다`);
}

async function runJob(k) {
  const [name, cmd, args, cwd = ".", key, env = {}] = JOBS[k];
  if ((key && skip.has(key)) || (only && !only.has(key))) {
    rows[k] = [name, "건너뜀", "-", only ? "--only" : "--skip", "-"];
    return;
  }
  await memGate(name);
  return new Promise((ok) => {
    const t0 = Date.now();
    const p = spawn(cmd, args, { cwd: join(import.meta.dirname, cwd), env: { ...process.env, ...env } });
    children.add(p);
    let log = "";
    p.stdout.on("data", (d) => (log += d));
    p.stderr.on("data", (d) => (log += d));
    // 검사 프로세스가 끝났는데 그 검사가 남긴 자식이 출력 줄을 쥐고 있으면 close 가 오지 않는다 (2026-11-14 5-6, netnades 의 서버가
    // 남아 편 마무리가 멈췄다. docs/하네스.md 53장 (라)). 끝나고 10초 안에 close 가 없으면 줄을 끊고 그 검사를 실패로 적는다
    let held = false;
    p.on("exit", () => {
      const t = setTimeout(() => {
        held = true;
        log += "\n[편 마무리] 검사는 끝났는데 10초 뒤에도 출력 줄이 닫히지 않았다: 검사가 띄운 프로세스가 남아 있다\n";
        p.stdout.destroy();
        p.stderr.destroy();
        p.emit("close", p.exitCode ?? 1);
      }, 10_000);
      p.once("close", () => clearTimeout(t));
    });
    let closed = false;
    p.on("close", (code) => {
      if (closed) return;
      closed = true;
      if (held) code = code || 1;
      children.delete(p);
      const sec = Math.round((Date.now() - t0) / 1000);
      const part = args.includes("--part") ? `-${args[args.indexOf("--part") + 1].replace(/,/g, "+")}` : "";
      const file = `${String(k + 1).padStart(2, "0")}-${args[0].replace(/\.mjs$/, "")}${part}.log`;
      writeFileSync(join(out, file), log);
      const pass = code === 0;
      if (!pass) failed++;
      const group = SERIAL ? "차례" : ALONE.has(args[0]) ? "혼자" : "같이";
      rows[k] = [name, pass ? "통과" : "실패", `${sec}초`, file, group];
      console.log(`${pass ? "통과" : "실패"} ${name} (${sec}초, ${group})`);
      ok();
    });
  });
}

// 동시에 n 개까지 차례대로 꺼내 돌린다
async function pool(ks, n) {
  const queue = [...ks];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await runJob(queue.shift());
  }));
}

const all = JOBS.map((_, k) => k);
const together = SERIAL ? all : all.filter((k) => !ALONE.has(JOBS[k][2][0])).sort((a, b) => est(JOBS[b]) - est(JOBS[a]));
const alone = SERIAL ? [] : all.filter((k) => ALONE.has(JOBS[k][2][0]));
// --from <검사 파일 [인자]>: 돌리는 차례(같이 묶음 다음 혼자 묶음)에서 그 검사보다 앞의 것은 '건너뜀' 으로 적고 그 검사부터 돈다
const FROM = process.argv.includes("--from") ? process.argv[process.argv.indexOf("--from") + 1] : null;
if (FROM) {
  const order = [...together, ...alone];
  const at = order.findIndex((k) => JOBS[k][2].join(" ") === FROM || JOBS[k][2][0] === FROM);
  if (at < 0) {
    console.error(`--from ${FROM}: 그런 검사가 없다`);
    exitWith(2, "--from 의 검사를 찾지 못했다");
    await new Promise(() => {}); // exitWith 가 출력을 내보내고 끝낼 때까지 아무 검사도 띄우지 않는다
  }
  for (const k of order.slice(0, at)) rows[k] = [JOBS[k][0], "건너뜀", "-", "--from", "-"];
  const later = new Set(order.slice(at));
  for (const list of [together, alone]) list.splice(0, list.length, ...list.filter((k) => later.has(k)));
}
await pool(together, SERIAL ? 1 : JOBS_AT_ONCE);
await pool(alone, 1);
const total = Math.round((Date.now() - t00) / 1000);
console.log("\n" + table(["검사", "결과", "걸린 시간", "출력", "돌린 방식"], rows));
console.log(`모두 ${total}초 (${SERIAL ? "차례로" : `나눠서, 같이 돌리는 묶음은 동시에 ${JOBS_AT_ONCE}개까지`}). 출력: ${out}`);
if (memWaits.length) console.log(`메모리 문턱으로 기다린 번 ${memWaits.length} (${memWaits.reduce((a, w) => a + w.sec, 0)}초)`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ mode: SERIAL ? "serial" : "split", jobsAtOnce: JOBS_AT_ONCE, totalSeconds: total, memMin: MEM_MIN, memWaits, rows }, null, 2));
exitWith(failed ? 1 : 0, "실패한 검사가 있다 (위 표)");
