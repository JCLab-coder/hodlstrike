import { defineConfig } from "vite";

// 맵과 총은 저장소 루트의 assets/, maps/ 에 있다. client/ 밖이라 읽기를 허용한다.
export default defineConfig({
  server: {
    fs: { allow: [".."] },
  },
});
