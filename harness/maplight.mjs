// 빛 굽기 검사 (기획서 2-2-5): 구운 라이트맵이 제대로 들어갔는지 실제 크롬에서 잰다.
// Blender 렌더가 아니라 게임이 쓰는 길(three.js + glb + 라이트맵)로 재는 것이 요점이다.
//  - 맵만 띄운 화면에서 라이트맵을 켠 판과 끈 판을 같은 자리에서 찍어 나란히 남긴다.
//  - 숫자는 담 면마다 라이트맵을 찍어 본다: 해를 받는 담과 그늘진 담의 밝기 차이, 같은 담 면 안에서 튀는 밝기,
//    담 아래 구석이 어두워지는 정도, 라이트맵 한 텍셀이 몇 cm 인지.
// 목표는 docs/맵.md 3.9 의 '빛 굽기 목표' 표에서 읽는다.
//
//   cd harness && npm run maplight              # 표 출력, 그림은 harness-output/maplight-<시각>/
//   cd harness && npm run maplight -- --doc     # docs/맵/빛_*.png 에도 쓴다
//   cd harness && npm run maplight -- <다른.glb>  # 라이트맵 끈 판을 재 본다

import { createReadStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, relative } from "node:path";

import { CLIENT, exitWith, HEADED, launchLive, liveGpu, makeOutDir, ROOT, table } from "./lib.mjs";

const given = process.argv.slice(2).find((a) => a.endsWith(".glb"));
const GLB = given ? (given.startsWith("/") ? given : join(ROOT, given)) : join(ROOT, "assets", "map_byeotgol.glb");
const DOC = join(ROOT, "docs", "맵.md");
const EYE = 1.7;
const FOV = 75;
const SHOT = { width: 960, height: 540 };
// 눈높이 그림과 같은 여덟 자리 (blender/preview_byeotgol.py 의 SHOTS)
const SHOTS = [["시장 골목", 26, 12, 0], ["장터 쪽길에서", 29, 53, 270], ["장터 안", 9, 47, 25],
  ["가운데 마당", 38, 38, 50], ["동쪽 큰길", 74, 16, 0], ["우물터 남문에서", 84, 57, 0],
  ["공격 시작에서 가운데 길로", 50, 10, 350], ["수비 광장", 40, 88, 95]];

function readTargets(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/맵.md 에 '${name}' 표가 없다`);
  const out = {};
  for (const line of m[1].split("\n").filter((l) => l.trim().startsWith("|")).slice(2)) {
    const [label, key, min, max] = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]/g, "")));
    out[key.replace(/`/g, "")] = { name: label, min: num(min), max: num(max) };
  }
  return out;
}
const T = readTargets(readFileSync(DOC, "utf8"), "빛 굽기 목표");

const THREE = join(CLIENT, "node_modules", "three");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".glb": "model/gltf-binary", ".jpg": "image/jpeg" };

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden;background:#8fa3b8}</style>
<script type="importmap">{"imports":{"three":"/three.module.js","three/addons/":"/addons/"}}</script></head><body>
<script type="module">
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fa3b8);
// 브라우저는 실시간 그림자를 쓰지 않는다. 해는 고르게만 비추고 그늘은 라이트맵이 낸다 (docs/화풍.md 1장)
const sun = new THREE.DirectionalLight(0xfff3e0, 1.6);
sun.position.set(-62, 64, 43);
const sky = new THREE.HemisphereLight(0x9fb4cc, 0x8a7a5c, 0.55);
scene.add(sun, sky);
const camera = new THREE.PerspectiveCamera(${FOV}, innerWidth / innerHeight, 0.05, 400);

const gltf = await new GLTFLoader().loadAsync("/map.glb");
scene.add(gltf.scene);

// glTF 의 '가림(occlusion)' 칸으로 들어온 라이트맵을 three.js 의 빛 지도로 옮긴다 (두 번째 UV 를 쓴다)
let lightTex = null;
const mats = new Set();
gltf.scene.traverse((o) => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m)); });
for (const m of mats) {
  if (!m.aoMap) continue;
  lightTex = m.aoMap;
  m.lightMap = m.aoMap;
  m.lightMap.channel = 1;
  m.lightMapIntensity = 2.2;
  m.aoMap = null;
}
window.__hasLight = !!lightTex;
window.__mats = [...mats];
window.__setLight = (on) => { for (const m of mats) { m.lightMapIntensity = on ? 2.2 : 0; m.needsUpdate = true; } };

// 라이트맵 픽셀 읽기
let lmData = null, lmW = 0, lmH = 0;
if (lightTex) {
  const img = lightTex.image;
  lmW = img.width; lmH = img.height;
  const c = document.createElement("canvas");
  c.width = lmW; c.height = lmH;
  c.getContext("2d").drawImage(img, 0, 0);
  lmData = c.getContext("2d").getImageData(0, 0, lmW, lmH).data;
}
// 라이트맵이 없는 판은 '어디나 같은 밝기' 인 1픽셀 라이트맵을 끼워 같은 방법으로 잰다.
// 그늘도 구석의 어두움도 없다는 것이 숫자로 나온다 (기획서 2-2-5: 끈 판에서 실패하는 것부터 보인다)
window.__flat = () => { lmW = 1; lmH = 1; lmData = new Uint8ClampedArray([255, 255, 255, 255]); };
const sample = (u, v) => {
  if (!lmData) return null;
  const x = Math.min(lmW - 1, Math.max(0, Math.round(u * lmW - 0.5)));
  const y = Math.min(lmH - 1, Math.max(0, Math.round(v * lmH - 0.5)));  // glTF 텍스처는 v 가 위에서부터다
  const i = (y * lmW + x) * 4;
  const g = (lmData[i] * 0.2126 + lmData[i + 1] * 0.7152 + lmData[i + 2] * 0.0722) / 255;
  return g <= 0.04045 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4);  // 그림에 적힌 값 -> 빛의 세기
};

// 담 면(세로 면)의 삼각형을 모아 라이트맵 값을 잰다
window.__measure = (sunDir, chan = 1) => {
  const S = new THREE.Vector3(...sunDir).normalize();
  const faces = [];
  let uvArea = 0, worldArea = 0;
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    const pos = g.attributes.position, uv1 = chan === 1 ? g.attributes.uv1 : g.attributes.uv;
    if (!uv1) return;
    const idx = g.index;
    const n = idx ? idx.count : pos.count;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let k = 0; k + 2 < n; k += 3) {
      const i0 = idx ? idx.getX(k) : k, i1 = idx ? idx.getX(k + 1) : k + 1, i2 = idx ? idx.getX(k + 2) : k + 2;
      a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
      const e1 = b.clone().sub(a), e2 = c.clone().sub(a);
      const nrm = e1.clone().cross(e2);
      const area = nrm.length() / 2;
      nrm.normalize();
      const au = [uv1.getX(i0), uv1.getY(i0)], bu = [uv1.getX(i1), uv1.getY(i1)], cu = [uv1.getX(i2), uv1.getY(i2)];
      const ua = Math.abs((bu[0] - au[0]) * (cu[1] - au[1]) - (cu[0] - au[0]) * (bu[1] - au[1])) / 2;
      uvArea += ua; worldArea += area;
      // glTF 는 y 가 위다. 담 면 = 세로 면, 사람 눈 높이 언저리
      if (Math.abs(nrm.y) > 0.3 || area < 1.0) continue;  // 제대로 된 담 면만 (작은 띠와 창은 뺀다)
      const cz = (a.y + b.y + c.y) / 3;
      if (cz < 0.3 || cz > 7) continue;
      faces.push({ a: a.clone(), b: b.clone(), c: c.clone(), au, bu, cu, n: nrm.clone(), area, z: cz });
    }
  });
  const at = (f, w1, w2) => {
    const w0 = 1 - w1 - w2;
    return sample(f.au[0] * w0 + f.bu[0] * w1 + f.cu[0] * w2, f.au[1] * w0 + f.bu[1] * w1 + f.cu[1] * w2);
  };
  const zAt = (f, w1, w2) => (1 - w1 - w2) * f.a.y + w1 * f.b.y + w2 * f.c.y;  // glTF 는 y 가 위
  const lit = [], dark = [], blotch = [], low = [], mid = [];
  const PTS = [[0.25, 0.25], [0.5, 0.25], [0.25, 0.5], [0.15, 0.15], [0.6, 0.2], [0.2, 0.6], [0.4, 0.4], [0.1, 0.45], [0.45, 0.1]];
  for (const f of faces) {
    const vals = PTS.map(([u, v]) => at(f, u, v)).filter((v) => v !== null);
    if (!vals.length) continue;
    const m = vals.reduce((s, v) => s + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((s, v) => s + (v - m) * (v - m), 0) / vals.length);
    if (m > 0.02) blotch.push(sd / m);
    const facing = f.n.dot(S);
    if (f.z > 1.0 && f.z < 4.5) (facing > 0.3 ? lit : facing < -0.1 ? dark : []).push(m);
    // 담 아래 구석: 같은 면에서 무릎 아래와 눈높이를 견준다
    if (facing > 0.3) {
      PTS.forEach(([u, v]) => {
        const z = zAt(f, u, v);
        const q = at(f, u, v);
        if (q === null) return;
        if (z < 0.7) low.push(q); else if (z > 1.3 && z < 2.6) mid.push(q);
      });
    }
  }
  const avg = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : NaN);
  const pct = (xs, p) => (xs.length ? xs.slice().sort((a, b) => a - b)[Math.floor(xs.length * p)] : NaN);
  return {
    faces: faces.length, lit: avg(lit), dark: avg(dark), blotch: pct(blotch, 0.95),
    low: avg(low), mid: avg(mid), texelCm: Math.sqrt(worldArea / uvArea) / lmW * 100, lmW,
  };
};
window.__look = (x, y, yaw) => {
  camera.position.set(x, ${EYE}, -y);  // glTF 는 y 가 위다
  const r = (90 - yaw) * Math.PI / 180;
  camera.lookAt(x + Math.cos(r), ${EYE}, -(y + Math.sin(r)));
  renderer.render(scene, camera);
};
window.__ready = true;
</script></body></html>`;

function serve(port) {
  const disk = { "/three.module.js": join(THREE, "build", "three.module.js"), "/map.glb": GLB };
  return new Promise((ok) => {
    const s = createServer((req, res) => {
      const url = req.url.split("?")[0];
      if (url === "/" || url === "/index.html") return res.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
      const path = disk[url] ?? (url.startsWith("/addons/") ? join(THREE, "examples", "jsm", url.slice(8))
        : url.endsWith(".js") ? join(THREE, "build", url.slice(1)) : null);
      if (!path) return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream" });
      createReadStream(path).pipe(res);
    });
    s.listen(port, () => ok(s));
  });
}

const out = makeOutDir("maplight");
const server = await serve(5184);
const browser = await launchLive(HEADED);
const page = await browser.newPage({ viewport: SHOT });
page.on("pageerror", (e) => console.error("쪽 오류:", String(e).slice(0, 300)));
await page.goto("http://localhost:5184/", { waitUntil: "load" });
await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
const gpu = await liveGpu(page);
const hasLight = await page.evaluate(() => window.__hasLight);

// 해의 방향 (blender/kit_byeotgol.py 의 해와 같다). glTF 는 y 가 위라 블렌더 (x, y, z) -> (x, z, -y)
const SUN = [-0.6275, 0.643, -0.4394];
let m = hasLight ? await page.evaluate((s) => window.__measure(s, 1), SUN) : null;
let chan = 1;
if (!hasLight) {
  // 라이트맵을 끈 판: 어디나 같은 밝기인 1픽셀 라이트맵으로 같은 검사를 돌린다
  await page.evaluate(() => window.__flat());
  m = await page.evaluate((s) => window.__measure(s, 0), SUN);
  chan = 0;
}
if (hasLight) {
  // 라이트맵이 어느 UV 를 쓰는지 glb 가 또렷이 적어 주지 않는다. 둘 다 찍어 보고 얼룩이 적은 쪽을 쓴다
  const m0 = await page.evaluate((s) => window.__measure(s, 0), SUN);
  if (m0.blotch < m.blotch) { m = m0; chan = 0; }
  await page.evaluate((c) => { for (const mm of window.__mats) if (mm.lightMap) mm.lightMap.channel = c; }, chan);
  console.log(`라이트맵이 쓰는 UV: ${chan}번 (얼룩 ${m.blotch.toFixed(2)})`);
}

for (const on of [true, false]) {
  await page.evaluate((v) => window.__setLight(v), on);
  for (const [name, x, y, yaw] of SHOTS) {
    await page.evaluate(([x, y, yaw]) => window.__look(x, y, yaw), [x, y, yaw]);
    await page.screenshot({ path: join(out, `${on ? "켠" : "끈"}_${name}.png`) });
  }
}
await browser.close();
server.close();

const rows = [];
let failed = 0;
const check = (label, value, t, unit = "", digits = 2) => {
  const ok = Number.isFinite(value) && (t.min === null || value >= t.min - 1e-9) && (t.max === null || value <= t.max + 1e-9);
  if (!ok) failed++;
  const range = t.min !== null && t.max !== null ? `${t.min}~${t.max}${unit}` : t.max !== null ? `${t.max}${unit} 이하` : `${t.min}${unit} 이상`;
  rows.push([label, Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : "없음", range, ok ? "통과" : "넘음"]);
};
console.log(`빛 굽기 검사: ${relative(ROOT, GLB)} (${gpu}), 라이트맵 ${hasLight ? `있음 ${m.lmW}px` : "없음 (고른 밝기 1px 로 재기)"}, 담 면 ${m.faces}개`);
check("해를 받는 담 / 그늘진 담 밝기", m ? m.lit / m.dark : NaN, T.light_contrast, "배");
check("같은 담 면 안에서 튀는 밝기 (95%)", m ? m.blotch : NaN, T.light_blotch);
check("담 아래 / 담 가운데 밝기", m ? m.low / m.mid : NaN, T.light_corner, "배");
check("라이트맵 한 텍셀", m ? m.texelCm : NaN, T.light_texel, "cm", 1);
console.log(table(["잰 것", "값", "목표 (docs/맵.md 3.9)", "결과"], rows));
console.log(`\n그림: ${out} (켠_*.png, 끈_*.png)`);
writeFileSync(join(out, "결과.json"), JSON.stringify({ gpu, hasLight, m, rows }, null, 2));
exitWith(failed ? 1 : 0, "빛 굽기가 목표 밖이다");
