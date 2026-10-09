// src/sim/ 은 나중에 서버로 옮길 게임 규칙이다. 화면, 소리, 브라우저에 기대지 않는지 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../src/sim/", import.meta.url);
const FORBIDDEN = [/from\s+["']three/, /\bwindow\./, /\bdocument\./, /\bperformance\.now/, /\bDate\.now/, /AudioContext/, /requestAnimationFrame/, /Math\.random/];

test("src/sim/ 은 three.js, 브라우저, 컴퓨터 시계, 맘대로 난수를 쓰지 않는다", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 6);
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), "utf8");
    for (const re of FORBIDDEN) assert.ok(!re.test(src), `${f} 에 ${re} 가 있다`);
    for (const [, path] of src.matchAll(/from\s+["']([^"']+)["']/g)) {
      assert.ok(path.startsWith("./") || path === "../config.js" || path === "../weapons.js", `${f} 가 ${path} 를 불러온다`);
    }
  }
});
