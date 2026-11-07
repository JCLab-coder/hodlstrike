import { defineConfig } from "vite";

// 맵과 총은 저장소 루트의 assets/, maps/ 에 있다. client/ 밖이라 읽기를 허용한다.
export default defineConfig({
  server: {
    fs: { allow: [".."] },
    // 같이 하기(기획서 3-4): 개발 서버에서도 페이지와 같은 주소의 /ws 로 게임 서버(server/, 127.0.0.1:4510)에 붙는다
    proxy: { "/ws": { target: "ws://127.0.0.1:4510", ws: true } },
  },
  // 소리 파일은 작아도 JS 안에 글자로 넣지 않는다 (따로 받아 풀고, 하네스가 파일마다 크기와 앞 무음을 잰다)
  build: {
    assetsInlineLimit: (file) => (file.endsWith(".m4a") ? false : undefined),
  },
});
