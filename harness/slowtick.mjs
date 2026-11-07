// 서버의 틱 계산을 일부러 늦추는 길 (docs/하네스.md 49.2 '진단이 가르는지'). 서버 코드가 정말 느릴 때 netbots 의 진단이
// '서버 계산 탓 의심' 을 붙이는지 보려고, 하네스가 서버를 띄울 때만 끼워 넣는다:
//   node --import ./harness/slowtick.mjs server/src/main.js --stats <파일>
// 이 파일은 harness/ 에만 있고 배포에는 server/ 와 shared/ 만 올라가므로 배포 서버에서는 켤 수 없다. 서버는 --stats 가 없으면
// 이 자리를 읽지 않고, 읽으면 시작할 때 표준 오류에 경고를 찍는다.
//   HODL_SLOW_TICK_MS: 늦출 ms (기본 40), HODL_SLOW_TICK_EVERY_S: 몇 초에 한 번 (기본 5). 일이 있었던 틱만 늦춘다

const ms = Number(process.env.HODL_SLOW_TICK_MS ?? 40);
const everyMs = Number(process.env.HODL_SLOW_TICK_EVERY_S ?? 5) * 1000;
let last = performance.now();

globalThis[Symbol.for("hodlstrike.harness.afterRoomTick")] = (events) => {
  const now = performance.now();
  if (events === 0 || now - last < everyMs) return;
  last = now;
  while (performance.now() - now < ms); // 서버 코드가 오래 걸린 것처럼 그 틱 안에서 붙잡는다
};
