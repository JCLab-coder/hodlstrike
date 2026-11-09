// shared/sim/ 은 클라이언트와 서버가 함께 부르는 게임 규칙이다 (기획서 3-1). 화면, 소리, 브라우저에 기대지 않는지 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../../shared/sim/", import.meta.url);
const FORBIDDEN = [/from\s+["']three/, /\bwindow\./, /\bdocument\./, /\bperformance\.now/, /\bDate\.now/, /AudioContext/, /requestAnimationFrame/, /Math\.random/];

test("shared/sim/ 은 three.js, 브라우저, 컴퓨터 시계, 맘대로 난수를 쓰지 않는다", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 6);
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), "utf8");
    for (const re of FORBIDDEN) assert.ok(!re.test(src), `${f} 에 ${re} 가 있다`);
    for (const [, path] of src.matchAll(/from\s+["']([^"']+)["']/g)) {
      // 숫자를 모아 둔 표 셋만: 움직임과 화면(config), 무기(weapons), 폭탄전 규칙(rules, 기획서 4-1)
      assert.ok(path.startsWith("./") || path === "../config.js" || path === "../weapons.js" || path === "../rules.js", `${f} 가 ${path} 를 불러온다`);
    }
  }
});

// shared/ 는 서버(Node)와 브라우저가 함께 부른다. 클라이언트나 서버 쪽 코드, 깔아야 하는 패키지를 부르면 한쪽에서 깨진다.
test("shared/ 는 shared/ 안의 파일만 부른다 (client, server, 패키지를 부르지 않는다)", () => {
  const root = new URL("../../shared/", import.meta.url);
  const files = readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".js"));
  assert.ok(files.some((f) => f.startsWith("net")));
  for (const f of files) {
    const at = new URL(f, root);
    const src = readFileSync(at, "utf8");
    for (const [, path] of src.matchAll(/from\s+["']([^"']+)["']/g)) {
      assert.ok(path.startsWith("."), `${f} 가 패키지 ${path} 를 불러온다`);
      assert.ok(new URL(path, at).href.startsWith(root.href), `${f} 가 shared/ 밖의 ${path} 를 불러온다`);
    }
  }
});
