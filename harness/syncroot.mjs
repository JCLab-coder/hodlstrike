// 위치 동기화 검사의 워커가 lib.mjs(띄울 때 하는 일이 있다)를 부르지 않고 저장소 자리를 알게
import { fileURLToPath } from "node:url";
export const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));
