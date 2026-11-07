// 서울 지연 시험의 돌려주는 서버 (기획서 3-2). 웹소켓(/echo)으로 받은 글자를 그대로 돌려주고, 같은 포트로 시험 페이지(echo.html)를 내준다.
// 게임 서버(src/main.js)와 따로 돈다. shared/ 를 부르지 않으므로 이 파일, echo.html, package.json, package-lock.json 만 올리면 된다.
//
//   cd server && npm ci --omit=dev && node echo.js          # 0.0.0.0:8090
//   PORT=0 HOST=127.0.0.1 node echo.js                       # 빈 포트 (하네스). 듣기 시작하면 {"listening":포트} 한 줄
//
// 받는 사람의 IP 주소와 보낸 내용은 기록하지 않는다 (CLAUDE.md 9번). 아무나 붙을 수 있는 주소이므로 메시지 크기, 연결 수,
// 한 연결이 보내는 빠르기에 상한을 둔다 (시험 페이지는 초당 20개, 64바이트 남짓).

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT ?? 8090);
const HOST = process.env.HOST ?? "0.0.0.0";
const MAX_MESSAGE = 1024; // 바이트
const MAX_CLIENTS = 50;
const MAX_PER_SECOND = 100; // 한 연결이 1초에 보내는 메시지. 넘으면 그 연결을 닫는다

const page = readFileSync(new URL("./echo.html", import.meta.url));

const http = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (req.method === "GET" && (path === "/" || path === "/echo.html")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(page);
    return;
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("없다\n");
});

const wss = new WebSocketServer({ server: http, path: "/echo", maxPayload: MAX_MESSAGE });
wss.on("connection", (ws, req) => {
  if (wss.clients.size > MAX_CLIENTS) {
    ws.close(1013, "busy");
    return;
  }
  // 나글 알고리즘을 끈다: 작은 메시지를 모아 보내느라 늦추지 않게 (재는 것이 지연이다)
  req.socket.setNoDelay(true);
  let windowStart = performance.now();
  let count = 0;
  ws.on("message", (data, isBinary) => {
    const now = performance.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 0;
    }
    if (++count > MAX_PER_SECOND) {
      ws.close(1008, "too fast");
      return;
    }
    ws.send(data, { binary: isBinary });
  });
  ws.on("error", () => {});
});

http.listen(PORT, HOST, () => console.log(JSON.stringify({ listening: http.address().port })));

const stop = () => {
  for (const ws of wss.clients) ws.close(1001, "bye");
  http.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
