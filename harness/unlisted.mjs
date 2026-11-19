// 하네스 열쇠 (2026-11-19 감독 지시, 기획서 5-9, docs/하네스.md 57장): 서울 게임 서버에서 하네스가 연 방이 실제 사람의 열린 방 목록에
// 보이지 않게 한다. 열쇠는 서버 기계의 저장소 밖 파일(/var/lib/hodlstrike/harness-key, 배포가 처음 한 번 만든다)에만 있다.
// useUnlisted() 는 그 열쇠를 ssh 로 받아 이 프로세스의 환경(HS_UNLISTED, 워커 스레드도 물려받는다)에만 두고 찍지 않는다
// (remote.mask 가 출력에서도 가린다). 그 뒤 이 스레드의 웹소켓이 '방 열기' hello (create: true) 를 보낼 때 unlisted 로 싣고,
// 크롬은 harness/lib.mjs 가 창마다 sessionStorage 에 넣는다. 열쇠가 없는 서버(이 맥의 서버)에서는 아무 일도 하지 않는다.

const KEY_FILE = "/var/lib/hodlstrike/harness-key";

// 이 스레드의 WebSocket.send 에 열쇠를 끼운다 (워커 스레드는 저마다 부른다)
export function patchUnlisted(key = process.env.HS_UNLISTED) {
  if (!key || !globalThis.WebSocket || globalThis.WebSocket.prototype.__unlisted) return;
  const send = globalThis.WebSocket.prototype.send;
  globalThis.WebSocket.prototype.send = function (data) {
    if (typeof data === "string" && data.startsWith('{"t":"hello"') && data.includes('"create":true') && !data.includes('"unlisted"')) data = `{"unlisted":${JSON.stringify(key)},${data.slice(1)}`;
    return send.call(this, data);
  };
  globalThis.WebSocket.prototype.__unlisted = true;
}

// 서울 판의 시작에 한 번. remote: server/deploy/remote.mjs. 돌려주는 것: 열쇠가 있는가 (true/false, 열쇠 자체는 돌려주지 않는다)
export async function useUnlisted(remote) {
  if (process.env.HS_UNLISTED) return patchUnlisted(), true;
  if (process.argv.includes("--listed")) return false; // 일부러 틀린 판: 열쇠 없이 (방이 목록에 보여야 한다)
  const r = await remote.ssh(`cat ${KEY_FILE} 2>/dev/null`, { quiet: true });
  const key = r.out.trim();
  if (!/^[0-9a-f]{64}$/.test(key)) return false;
  process.env.HS_UNLISTED = key;
  patchUnlisted(key);
  return true;
}

// 실제 사람처럼 열린 방 목록을 묻는다 (첫 화면과 같은 { t: "rooms" }). 돌려주는 것: 방 이름 배열 (못 받으면 null)
export function listRooms(url, protocol, ms = 8000) {
  return new Promise((res) => {
    const ws = new WebSocket(url);
    const t = setTimeout(() => (ws.close(), res(null)), ms);
    ws.onopen = () => ws.send(JSON.stringify({ t: "rooms" }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "rooms") clearTimeout(t), ws.close(), res(m.rooms.map((r) => r.name));
    };
    ws.onerror = () => {};
  });
}
