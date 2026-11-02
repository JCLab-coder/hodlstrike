// 맵 하나를 실제 크롬에 띄워 사람 눈높이에서 찍고 재는 바탕 (maplight.mjs, maptruth.mjs 가 함께 쓴다).
// 게임이 쓰는 길 그대로다: three.js + glb + 두 번째 UV + 라이트맵. 맵에는 실시간 그림자를 쓰지 않는다.

import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";

import { CLIENT, HEADED, launchLive, liveGpu, ROOT } from "./lib.mjs";

export const EYE = 1.7;
export const FOV = 75;
export const SHOT = { width: 960, height: 540 };  // blender/preview_byeotgol.py 의 RES 와 같다
// 눈높이 그림과 같은 여덟 자리 (blender/preview_byeotgol.py 의 SHOTS)
export const SHOTS = [["시장 골목", 26, 12, 0], ["장터 쪽길에서", 29, 53, 270], ["장터 안", 9, 47, 25],
  ["가운데 마당", 38, 38, 50], ["동쪽 큰길", 74, 16, 0], ["우물터 남문에서", 84, 57, 0],
  ["공격 시작에서 가운데 길로", 50, 10, 350], ["수비 광장", 40, 88, 95],
  // 1층 실내 (2026-11-02, docs/맵.md 3.15). blender/preview_byeotgol.py 의 SHOTS 와 같아야 한다
  ["장터 가운데 가게 안", 16, 50.5, 0], ["시장 골목 가게 안", 33, 13, 270]];
// 해의 방향 (blender/kit_byeotgol.py 의 해와 같다). glTF 는 y 가 위라 블렌더 (x, y, z) -> (x, z, -y)
export const SUN = [-0.6275, 0.643, -0.4394];

export function glbArg(argv) {
  const given = argv.find((a) => a.endsWith(".glb"));
  return given ? (given.startsWith("/") ? given : join(ROOT, given)) : join(ROOT, "assets", "map_byeotgol.glb");
}

export function readTargets(md, name) {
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
// 맵에는 실시간 빛을 하나도 쓰지 않는다. 밝기도 그늘도 모두 라이트맵이 낸다 (docs/화풍.md 1장).
// 실시간 해를 조금이라도 두면 그늘진 담에도 해가 들어 구운 그늘이 씻기고, 정답 그림과 더 어긋난다
// (docs/맵.md 3.11 의 눈금 맞추기 표). 군인과 총은 2-2-6 에서 따로 빛을 받는다
const SUN_RT = 0.0, SKY_RT = 0.0;
const sun = new THREE.DirectionalLight(0xfff3e0, SUN_RT);
sun.position.set(-62, 64, 43);
const sky = new THREE.HemisphereLight(0x9fb4cc, 0x8a7a5c, SKY_RT);
const flat = new THREE.AmbientLight(0xffffff, 0);  // '색만' 그림을 찍을 때만 켠다
scene.add(sun, sky, flat);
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
  // 어느 UV 를 쓰는지는 glb 가 적어 둔다 (occlusionTexture.texCoord). 짐작하지 않는다
  m.lightMap.channel = m.aoMap.channel ?? 0;
  window.__lightChannel = m.lightMap.channel;
  // 라이트맵은 섬을 모아 담은 한 장이다. 밉맵을 만들면 멀리서 이웃 섬이 섞여 한 면이 갈라 보인다
  m.lightMap.generateMipmaps = false;
  m.lightMap.minFilter = THREE.LinearFilter;
  m.lightMap.magFilter = THREE.LinearFilter;
  // 라이트맵은 JPEG 에 sRGB 로 적혀 있다. 글TF 의 가림 칸은 선형으로 읽히므로 바로잡아 준다.
  // 바로잡지 않으면 어두운 쪽이 들려 올라가 구운 그늘이 흐릿해진다
  m.lightMap.colorSpace = THREE.SRGBColorSpace;
  m.lightMap.needsUpdate = true;
  m.lightMapIntensity = 3.0;
  m.aoMap = null;
}
window.__hasLight = !!lightTex;
window.__mats = [...mats];
// '끈 판' 은 어디나 같은 밝기인 1픽셀 라이트맵으로 그린다. 세기를 0 으로 두면 맵에 빛이 하나도 없어
// 새까맣게만 나오고, 구운 그늘이 무엇을 바꾸는지 눈으로 견줄 수 없다
const flatTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
flatTex.colorSpace = THREE.SRGBColorSpace;
flatTex.needsUpdate = true;
let lightPower = 3.0;  // 정답 그림과 밝기를 맞춘 값 (docs/맵.md 3.11 의 눈금 맞추기)
window.__setLight = (on) => {
  for (const m of mats) {
    if (!lightTex) { m.lightMapIntensity = on ? lightPower : 0; m.needsUpdate = true; continue; }
    m.lightMap = on ? lightTex : flatTex;
    m.lightMapIntensity = on ? lightPower : lightPower * 0.26;  // 고른 빛은 구운 빛의 평균쯤으로
    m.needsUpdate = true;
  }
};
// 재질 그림: 재질마다 다른 단색으로 칠해 어느 픽셀이 어느 재질인지 알아보게 한다.
// 정답 그림과 크롬 화면은 같은 자리 같은 크기라, 크롬에서 만든 이 덮개를 정답 그림에도 그대로 쓴다
const maskOf = new Map();
const named = [...mats].filter((m) => m.name).sort((a, b) => (a.name < b.name ? -1 : 1));
named.forEach((m, i) => {
  const c = new THREE.Color().setRGB((i % 4) * 85 / 255, (Math.floor(i / 4) % 4) * 85 / 255,
    (Math.floor(i / 16) % 4) * 85 / 255, THREE.SRGBColorSpace);
  const mm = new THREE.MeshBasicMaterial({ color: c, toneMapped: false });
  mm.userData.rgb = [(i % 4) * 85, (Math.floor(i / 4) % 4) * 85, (Math.floor(i / 16) % 4) * 85];
  maskOf.set(m, mm);
});
window.__maskPalette = named.map((m) => ({ name: m.name, rgb: maskOf.get(m).userData.rgb }));
const realMat = new Map();
window.__matmask = (on) => {
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    if (on) {
      if (!realMat.has(o)) realMat.set(o, o.material);
      const src = realMat.get(o);
      o.material = Array.isArray(src) ? src.map((m) => maskOf.get(m) ?? m) : (maskOf.get(src) ?? src);
    } else if (realMat.has(o)) {
      o.material = realMat.get(o);
    }
  });
};

// 거리 그림: 어느 자리가 얼마나 먼지 회색으로 그린다. 멀리 있는 면은 밉맵이 무늬를 지우므로
// '무늬가 사라졌나' 를 따질 때 빼야 한다 (40m 를 흰색으로 본다)
const depthMat = new THREE.ShaderMaterial({
  vertexShader: "varying float d; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); d = -mv.z; gl_Position = projectionMatrix * mv; }",
  fragmentShader: "varying float d; void main(){ float v = clamp(d/40.0, 0.0, 1.0); gl_FragColor = vec4(v,v,v,1.0); }",
});
window.__depth = (on) => { scene.overrideMaterial = on ? depthMat : null; };

// 색만 그리기: 빛을 다 끄고 고른 빛 하나만 켠다. 화면에서 빛만 떼어 보려면 '그린 것 / 색' 이 필요하다
window.__albedo = (on) => {
  flat.intensity = on ? 1 : 0;
  sun.intensity = on ? 0 : SUN_RT;
  sky.intensity = on ? 0 : SKY_RT;
  for (const m of mats) { m.lightMap = on ? null : lightTex; m.lightMapIntensity = on ? 0 : lightPower; m.needsUpdate = true; }
};
// 눈금 맞추기: 실시간 해와 하늘빛, 라이트맵 세기를 바꿔 본다 (harness/maptruth.mjs -- --tune)
window.__setMix = (a) => {
  if (a.sun !== undefined) sun.intensity = a.sun;
  if (a.sky !== undefined) sky.intensity = a.sky;
  if (a.light !== undefined) lightPower = a.light;
  window.__setLight(true);
};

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
window.__measure = (sunDir, chan = 1, indoorRects = []) => {
  // 실내를 향한 담 면은 따로 모은다 (docs/맵.md 3.9 의 실내 밝기). 면이 보는 쪽 0.3m 앞이 실내 칸이면 실내다
  const inIndoor = (x, y) => indoorRects.some((r) => x > r[0] && y > r[1] && x < r[2] && y < r[3]);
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
      faces.push({ a: a.clone(), b: b.clone(), c: c.clone(), au, bu, cu, n: nrm.clone(), area, z: cz,
        i0, i1, i2, mesh: o.id });
    }
  });
  const at = (f, w1, w2) => {
    const w0 = 1 - w1 - w2;
    return sample(f.au[0] * w0 + f.bu[0] * w1 + f.cu[0] * w2, f.au[1] * w0 + f.bu[1] * w1 + f.cu[1] * w2);
  };
  const zAt = (f, w1, w2) => (1 - w1 - w2) * f.a.y + w1 * f.b.y + w2 * f.c.y;  // glTF 는 y 가 위
  // 같은 평면에 이어 붙은 두 삼각형이 라이트맵에서도 이어져 있는가. 찍어 보는 대신 UV 로 바로 센다.
  // 한쪽 삼각형의 'UV 를 내는 식' 에 다른 쪽 꼭짓점을 넣어, 그 쪽이 실제로 쓰는 UV 와 몇 텍셀 어긋나는지 본다.
  // 면마다 조각을 따로 떼어 담으면 (Blender 의 lightmap_pack 이 그렇다) 여기서 수십 텍셀씩 어긋난다.
  // 그늘 경계가 지나가도 걸리지 않는다. 밝기가 아니라 UV 만 보기 때문이다 (docs/맵.md 3.9)
  // 꼭짓점 번호가 아니라 **자리**로 이웃을 찾는다. 라이트맵 UV 가 다르면 내보낼 때 꼭짓점이 갈라지므로,
  // 번호로 찾으면 '따로 노는 조각' 이 아예 이웃으로 보이지 않는다
  const key3 = (v) => Math.round(v.x * 1e4) + "," + Math.round(v.y * 1e4) + "," + Math.round(v.z * 1e4);
  const byEdge = new Map();
  for (const f of faces) {
    for (const [p, q] of [[f.a, f.b], [f.b, f.c], [f.c, f.a]]) {
      const kp = key3(p), kq = key3(q);
      const key = kp < kq ? kp + "|" + kq : kq + "|" + kp;
      (byEdge.get(key) ?? byEdge.set(key, []).get(key)).push(f);
    }
  }
  const seam = [];
  for (const [, fs] of byEdge) {
    if (fs.length !== 2) continue;
    const [f, g] = fs;
    if (f.n.dot(g.n) < 0.999) continue;
    // f 의 세 꼭짓점으로 무게를 내어 g 의 꼭짓점 UV 를 미리 말해 본다
    const e1 = f.b.clone().sub(f.a), e2 = f.c.clone().sub(f.a);
    const d11 = e1.dot(e1), d12 = e1.dot(e2), d22 = e2.dot(e2);
    const den = d11 * d22 - d12 * d12;
    if (Math.abs(den) < 1e-12) continue;
    for (const [pt, uvTrue] of [[g.a, g.au], [g.b, g.bu], [g.c, g.cu]]) {
      const v0 = pt.clone().sub(f.a);
      const w1 = (d22 * v0.dot(e1) - d12 * v0.dot(e2)) / den;
      const w2 = (d11 * v0.dot(e2) - d12 * v0.dot(e1)) / den;
      const w0 = 1 - w1 - w2;
      const pu = f.au[0] * w0 + f.bu[0] * w1 + f.cu[0] * w2;
      const pv = f.au[1] * w0 + f.bu[1] * w1 + f.cu[1] * w2;
      seam.push(Math.hypot(pu - uvTrue[0], pv - uvTrue[1]) * lmW);  // 텍셀 단위
    }
  }
  const lit = [], dark = [], blotch = [], low = [], mid = [], inside = [];
  const PTS = [[0.25, 0.25], [0.5, 0.25], [0.25, 0.5], [0.15, 0.15], [0.6, 0.2], [0.2, 0.6], [0.4, 0.4], [0.1, 0.45], [0.45, 0.1]];
  for (const f of faces) {
    const vals = PTS.map(([u, v]) => at(f, u, v)).filter((v) => v !== null);
    if (!vals.length) continue;
    const m = vals.reduce((s, v) => s + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((s, v) => s + (v - m) * (v - m), 0) / vals.length);
    if (m > 0.02) blotch.push(sd / m);
    const facing = f.n.dot(S);
    // 면 가운데에서 보는 쪽으로 0.3m 간 자리 (glTF 는 y 가 위라 세상 y 는 -z 다)
    const fx = (f.a.x + f.b.x + f.c.x) / 3 + f.n.x * 0.3;
    const fy = -((f.a.z + f.b.z + f.c.z) / 3 + f.n.z * 0.3);
    const indoors = inIndoor(fx, fy);
    if (indoors) {
      if (f.z > 1.0 && f.z < 2.6) inside.push(m);
    } else if (f.z > 1.0 && f.z < 4.5) (facing > 0.3 ? lit : facing < -0.1 ? dark : []).push(m);
    // 담 아래 구석: 같은 면에서 무릎 아래와 눈높이를 견준다 (바깥 담만)
    if (facing > 0.3 && !indoors) {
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
    faces: faces.length, lit: avg(lit), dark: avg(dark), indoor: avg(inside), indoorFaces: inside.length, blotch: pct(blotch, 0.95),
    seam: seam.length ? seam.filter((v) => v > 1).length / seam.length * 100 : NaN, seams: seam.length,
    seamQ: [0.5, 0.9, 0.99, 1].map((q) => pct(seam, Math.min(q, 0.999))),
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

function serve(port, glb) {
  const disk = { "/three.module.js": join(THREE, "build", "three.module.js"), "/map.glb": glb };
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


// 맵을 띄운 쪽을 열어 준다. 쓰고 나면 close() 를 부른다
export async function openMap(glb, port) {
  const server = await serve(port, glb);
  const browser = await launchLive(HEADED);
  const page = await browser.newPage({ viewport: SHOT });
  page.on("pageerror", (e) => console.error("쪽 오류:", String(e).slice(0, 300)));
  await page.goto(`http://localhost:${port}/`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
  const gpu = await liveGpu(page);
  const hasLight = await page.evaluate(() => window.__hasLight);
  const shoot = async (x, y, yaw, path) => {
    await page.evaluate(([x, y, yaw]) => window.__look(x, y, yaw), [x, y, yaw]);
    await page.screenshot({ path });
  };
  return { page, gpu, hasLight, shoot, close: async () => { await browser.close(); server.close(); } };
}
