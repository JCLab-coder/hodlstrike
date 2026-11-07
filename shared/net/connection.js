// 클라이언트의 연결: 서버에 붙어 hello 를 보내고, 끊기면 RETRY_MS 간격으로 스스로 다시 붙는다 (기획서 3-3).
// 다시 붙을 때는 지난 welcome 의 token 을 실어 같은 자리로 돌아간다. 브라우저와 Node(가짜 플레이어, harness/netbots.mjs)가 함께 쓴다.
//
//   const conn = createConnection({ url, hello: () => ({ t: "hello", protocol: PROTOCOL }), onMessage(msg) {} });
//   conn.send({ t: "input", seq, input });   // welcome 을 받은 뒤에만 보낸다. 못 보냈으면 false
//   conn.close();                            // 나가기 (bye 를 보내고 닫는다. 다시 붙지 않는다)

import { RETRY_MS } from "./protocol.js";

// onStatus(상태, 기다릴 ms): "open" 받아들여짐, "retry" 끊겨서 다시 붙을 차례를 기다림
export function createConnection({ url, hello, onMessage, onStatus = () => {}, WebSocketImpl = globalThis.WebSocket }) {
  let ws = null;
  let token = null; // 서버가 준 비밀. 화면이나 기록에 찍지 않는다
  let attempt = 0;
  let welcomed = false;
  let closed = false;
  let timer = null;

  function open() {
    timer = null;
    welcomed = false;
    const sock = new WebSocketImpl(url);
    ws = sock;
    sock.onopen = () => sock.send(JSON.stringify(token ? { ...hello(), resume: token } : hello()));
    sock.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      // 서버가 게임 안 왕복을 재는 ping: 받자마자 답한다 (기획서 3-9, server/src/main.js). 게임은 모른다
      if (msg.t === "ping") {
        if (sock.readyState === 1) sock.send(`{"t":"pong","n":${Number(msg.n) || 0}}`);
        return;
      }
      if (msg.t === "welcome") {
        token = msg.token;
        attempt = 0;
        welcomed = true;
        onStatus("open", 0);
      }
      onMessage(msg);
    };
    sock.onerror = () => {};
    sock.onclose = () => {
      if (ws !== sock) return;
      welcomed = false;
      if (closed) return;
      const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
      attempt += 1;
      onStatus("retry", wait);
      timer = setTimeout(open, wait);
    };
  }
  open();

  return {
    send(msg) {
      if (!welcomed || ws.readyState !== 1) return false;
      ws.send(JSON.stringify(msg));
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: "bye" }));
      ws.close();
    },
    get open() {
      return welcomed;
    },
  };
}
