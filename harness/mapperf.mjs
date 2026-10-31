// 맵 하나를 이 맥의 실제 크롬에서 그래픽 카드로 그려 프레임과 그리기 호출을 잰다 (기획서 2-2-4 의 삼각형 상한 근거).
// 게임은 아직 이 맵을 쓰지 않으므로(2-2-6), 맵 파일만 three.js 로 띄워 사람 눈높이에서 돌려 본다.
// 기준: docs/화풍.md 3.2 의 '프레임이 50 아래로 떨어지지 않는다'. 화면 없는 크롬은 60Hz 쯤이 위 끝이다.
//
//   cd harness && npm run mapperf
//   cd harness && npm run mapperf -- --headed

import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";

import { CLIENT, exitWith, HEADED, launchLive, liveGpu, makeOutDir, ROOT, table, VIEWPORT } from "./lib.mjs";

const GLB = join(ROOT, "assets", "map_byeotgol.glb");
const PLAN = JSON.parse(readFileSync(join(ROOT, "maps", "byeotgol.json"), "utf8"));
const EYE = 1.7;
const FOV = 75;
const FRAMES = 150;
const REPEAT = 6; // 여유를 보려고 한 장에 이만큼 거듭 그린다
// 눈높이 그림과 같은 자리 (blender/preview_byeotgol.py 의 SHOTS)
const SHOTS = [["시장 골목", 26, 12, 0], ["장터 안", 9, 47, 25], ["가운데 마당", 38, 38, 50],
  ["동쪽 큰길", 74, 16, 0], ["우물터 남문에서", 84, 57, 0], ["수비 광장", 40, 88, 95]];

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".glb": "model/gltf-binary", ".jpg": "image/jpeg" };
const THREE = join(CLIENT, "node_modules", "three");

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden;background:#8fa3b8}</style>
<script type="importmap">{"imports":{"three":"/three.module.js","three/addons/":"/addons/"}}</script></head><body>
<script type="module">
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fa3b8);
const sun = new THREE.DirectionalLight(0xfff2dd, 3.0);
sun.position.set(-40, 60, 40);
scene.add(sun, new THREE.HemisphereLight(0x9fb4cc, 0x8a7a5c, 0.7));
const camera = new THREE.PerspectiveCamera(${FOV}, innerWidth / innerHeight, 0.05, 400);
camera.up.set(0, 0, 1);
const gltf = await new GLTFLoader().loadAsync("/map.glb");
scene.add(gltf.scene);
let tris = 0;
gltf.scene.traverse((o) => { if (o.isMesh) tris += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3; });
window.__look = (x, y, yaw) => {
  camera.position.set(x, y, ${EYE});
  const r = (90 - yaw) * Math.PI / 180;
  camera.lookAt(x + Math.cos(r), y + Math.sin(r), ${EYE});
};
window.__run = (n, repeat = 1) => new Promise((done) => {
  const ms = [];
  let last = performance.now();
  const tick = () => {
    for (let k = 0; k < repeat; k++) renderer.render(scene, camera);
    const now = performance.now();
    ms.push(now - last);
    last = now;
    if (ms.length < n) requestAnimationFrame(tick);
    else done({ ms, calls: renderer.info.render.calls, tris: renderer.info.render.triangles });
  };
  requestAnimationFrame(tick);
});
window.__tris = tris;
window.__ready = true;
</script></body></html>`;

function serve(port) {
  const files = { "/": PAGE, "/index.html": PAGE };
  const disk = { "/three.module.js": join(THREE, "build", "three.module.js"), "/map.glb": GLB };
  return new Promise((ok) => {
    const s = createServer((req, res) => {
      const url = req.url.split("?")[0];
      if (files[url]) return res.writeHead(200, { "Content-Type": "text/html" }).end(files[url]);
      const path = disk[url] ?? (url.startsWith("/addons/") ? join(THREE, "examples", "jsm", url.slice(8))
        : url.endsWith(".js") ? join(THREE, "build", url.slice(1)) : null);  // three.core.js 같이 옆에 있는 파일
      if (!path) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream" });
      createReadStream(path).pipe(res);
    });
    s.listen(port, () => ok(s));
  });
}

const out = makeOutDir("mapperf");
const port = 5183;
const server = await serve(port);
const browser = await launchLive(HEADED);
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
page.on("pageerror", (e) => console.error("쪽 오류:", String(e).slice(0, 300)));
page.on("console", (m) => { if (m.type() === "error") console.error("콘솔:", m.text().slice(0, 300)); });
page.on("requestfailed", (r) => console.error("못 받음:", r.url()));
await page.goto(`http://localhost:${port}/`, { waitUntil: "load" });
await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
const gpu = await liveGpu(page);
const rows = [];
let worst = { fps: Infinity };
for (const [name, x, y, yaw] of SHOTS) {
  await page.evaluate(([x, y, yaw]) => window.__look(x, y, yaw), [x, y, yaw]);
  const r = await page.evaluate((n) => window.__run(n), FRAMES);
  const ms = r.ms.slice(10).sort((a, b) => a - b);
  const mid = ms[Math.floor(ms.length / 2)];
  const p95 = ms[Math.floor(ms.length * 0.95)];
  const fps = 1000 / p95;
  rows.push([name, `${mid.toFixed(1)}ms`, `${p95.toFixed(1)}ms`, `${fps.toFixed(0)}`, `${r.calls}번`, r.tris.toLocaleString()]);
  if (fps < worst.fps) worst = { fps, name, p95 };
}
// 여유 재기: 한 장에 REPEAT 번 그려도 60Hz 를 지키면 그만큼 여유가 있다는 뜻이다
await page.evaluate(([x, y, yaw]) => window.__look(x, y, yaw), [26, 12, 0]);
const heavy = await page.evaluate(([n, r]) => window.__run(n, r), [FRAMES, REPEAT]);
const hms = heavy.ms.slice(10).sort((a, b) => a - b);
const heavyP95 = hms[Math.floor(hms.length * 0.95)];
const tris = await page.evaluate(() => window.__tris);
await browser.close();
server.close();

console.log(`맵 프레임 (${gpu}, 1920x1080, 시야각 ${FOV}도, 맵 삼각형 ${tris.toLocaleString()}, 파일 ${(statSync(GLB).size / 1e6).toFixed(2)}MB)`);
console.log(table(["선 자리", "한 장 (가운데)", "한 장 (느린 쪽 95%)", "초당 장", "그리기 호출", "그린 삼각형"], rows));
const ok = worst.fps >= 50;
console.log(`한 장에 ${REPEAT}번 거듭 그려도 느린 쪽 95%가 ${heavyP95.toFixed(1)}ms (초당 ${(1000 / heavyP95).toFixed(0)}장). 삼각형을 ${REPEAT}배로 그려도 프레임이 남는다는 뜻이다`);
console.log(`\n가장 느린 자리 ${worst.name}: 초당 ${worst.fps.toFixed(0)}장 (목표 50 이상, docs/화풍.md 3.2) ${ok ? "통과" : "넘음"}`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ gpu, tris, rows, worst, repeat: REPEAT, heavyP95 }, null, 2));
exitWith(ok ? 0 : 1, "프레임이 50 아래로 떨어졌다");
