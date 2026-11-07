// 게임 서버 (기획서 3-1). 웹소켓(ws)으로 사람을 받아 방(room.js)에 넣고, 서버의 게임 시계로 틱을 진행시킨다.
// 규칙 시간은 이 시계의 틱으로만 잰다 (CLAUDE.md 3번). 실제 시간은 '이번에 틱을 몇 번 돌릴지' 정하는 데만 쓴다 (shared/clock.js).
//
//   cd server && npm start                    # 127.0.0.1:4510
//   PORT=0 node server/src/main.js            # 빈 포트. 듣기 시작하면 표준 출력에 {"listening":포트} 한 줄
//
// 비밀값(키, 계정 정보)은 읽지도 출력하지도 않는다 (CLAUDE.md 9번). 기록에 IP 주소를 남기지 않는다.

import { readFileSync } from "node:fs";
import { WebSocketServer } from "ws";

import { advanceClock, createClock } from "../../shared/clock.js";
import { TICK_SECONDS } from "../../shared/config.js";
import { MAX_MESSAGE } from "../../shared/net/protocol.js";
import { createRoom, join, leave, receive, stepRoom } from "./room.js";

const PORT = Number(process.env.PORT ?? 4510);
const HOST = process.env.HOST ?? "127.0.0.1"; // 같은 와이파이에 여는 것은 기획서 3-9
const MAP = "byeotgol";

const plan = JSON.parse(readFileSync(new URL(`../../maps/${MAP}.json`, import.meta.url), "utf8"));
const room = createRoom({ plan, map: MAP, seed: 1 });

const wss = new WebSocketServer({ host: HOST, port: PORT, maxPayload: MAX_MESSAGE });
wss.on("connection", (ws) => {
  const id = join(room, (msg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg)));
  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    receive(room, id, data.toString());
  });
  ws.on("close", () => leave(room, id));
  ws.on("error", () => leave(room, id));
});
wss.on("listening", () => console.log(JSON.stringify({ listening: wss.address().port })));

// 서버의 게임 시계. 다음 틱까지 남은 시간만큼 쉬었다가 밀린 틱을 돌린다
const clock = createClock();
let timer = null;
function loop() {
  const alpha = advanceClock(clock, performance.now(), () => stepRoom(room));
  timer = setTimeout(loop, Math.max(1, Math.floor((1 - alpha) * TICK_SECONDS * 1000)));
}
loop();

function stop() {
  clearTimeout(timer);
  for (const ws of wss.clients) ws.close(1001, "서버를 끈다");
  wss.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
