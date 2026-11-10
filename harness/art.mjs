// 화풍 검사: assets/ 의 재료가 docs/화풍.md 의 기준표 숫자 안에 있는지 본다.
//  - 기준 숫자는 이 파일이 아니라 docs/화풍.md 의 두 표에서 읽는다. 문서를 고치면 검사도 바뀐다.
//  - 재료마다: 삼각형 수(장면에 놓인 대로, 같은 모양을 두 번 놓으면 두 번 센다), 텍스처 한 변, 파일 용량
//  - 첫 로딩: 배포 빌드를 임시 폴더에 만들어 브라우저가 처음 받는 파일 전체 용량을 잰다
//  - assets/ 의 배포 재료(.glb, 그림)는 표의 어느 한 줄에 꼭 들어가야 한다. 기준이 없는 재료는 실패다.
//  - .blend 원본과 assets/imported/ 의 받은 원본은 배포되지 않으므로 재지 않는다.
//
//   cd harness && npm run art              # 표 출력, 하나라도 넘으면 종료 코드 1
//   cd harness && npm run art -- --no-build  # 첫 로딩은 재지 않는다

import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ASSETS = join(ROOT, "assets");
const CLIENT = join(ROOT, "client");
const VITE = join(CLIENT, "node_modules", "vite", "bin", "vite.js");
const DOC = join(ROOT, "docs", "화풍.md");
const MB = 1024 * 1024;

// ------------------------------------------------------------ 기준표 읽기

// <!-- 이름 시작 --> 과 <!-- 이름 끝 --> 사이의 표를 칸 배열로 돌려준다 (머리줄과 구분줄 빼고)
function readTable(md, name) {
  const m = md.match(new RegExp(`<!-- ${name} 시작 -->([\\s\\S]*?)<!-- ${name} 끝 -->`));
  if (!m) throw new Error(`docs/화풍.md 에 '${name}' 표 표시가 없다`);
  const rows = m[1].split("\n").filter((l) => l.trim().startsWith("|"))
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
  return rows.slice(2);
}

// "3,000" → 3000, "-" → null
const num = (s) => (s === "-" ? null : Number(s.replace(/[, ]|MB|px/g, "")));
const globs = (s) => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const globRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*") + "$");

function readBudget() {
  const md = readFileSync(DOC, "utf8");
  const kinds = readTable(md, "재료 기준표").map(([name, files, tris, tex, size]) => ({
    name, globs: globs(files), re: globs(files).map(globRe), tris: num(tris), tex: num(tex), size: num(size),
  }));
  const load = Object.fromEntries(readTable(md, "첫 로딩 기준표").map(([name, size]) => [name, num(size)]));
  for (const k of kinds) {
    if (!k.globs.length || [k.tex, k.size].some((v) => Number.isNaN(v))) throw new Error(`기준표 줄을 읽지 못했다: ${k.name}`);
  }
  if (!("전체" in load) || !("코드" in load)) throw new Error("첫 로딩 기준표에 '전체' 와 '코드' 줄이 있어야 한다");
  return { kinds, load };
}

// ------------------------------------------------------------ 그림 크기

function imageSize(buf) {
  // PNG: 8바이트 표지 뒤 IHDR 의 너비, 높이
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), type: "png" };
  // JPEG: SOFn 표지에서 높이, 너비
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5), type: "jpeg" };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  // WebP: VP8X, VP8L, VP8
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3), type: "webp" };
    if (chunk === "VP8L") { const b = buf.readUInt32LE(21); return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff), type: "webp" }; }
    if (chunk === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff, type: "webp" };
  }
  return null;
}

// ------------------------------------------------------------ glb 읽기

function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.toString("ascii", 0, 4) !== "glTF") throw new Error("glb 가 아니다");
  let json = null, bin = null;
  for (let off = 12; off < buf.length;) {
    const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString("utf8"));
    else if (type === 0x004e4942) bin = data;
    off += 8 + len;
  }
  if (!json) throw new Error("JSON 덩이가 없다");

  // 삼각형: 장면의 노드를 따라가며 놓인 모양마다 센다
  const primTris = (p) => {
    const mode = p.mode ?? 4;
    const count = json.accessors[p.indices ?? p.attributes.POSITION].count;
    if (mode === 4) return Math.floor(count / 3);
    if (mode === 5 || mode === 6) return Math.max(0, count - 2);
    return 0; // 점, 선
  };
  const meshTris = (json.meshes ?? []).map((m) => m.primitives.reduce((s, p) => s + primTris(p), 0));
  let tris = 0;
  const visit = (i) => {
    const n = json.nodes[i];
    if (n.mesh !== undefined) {
      const inst = n.extensions?.EXT_mesh_gpu_instancing?.attributes;
      const copies = inst ? json.accessors[Object.values(inst)[0]].count : 1;
      tris += meshTris[n.mesh] * copies;
    }
    (n.children ?? []).forEach(visit);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  if (scene) scene.nodes.forEach(visit);
  else tris = meshTris.reduce((a, b) => a + b, 0);

  // 텍스처: 안에 든 그림, data: 주소, 옆 파일
  const images = (json.images ?? []).map((img, i) => {
    let data = null;
    if (img.bufferView !== undefined) {
      const bv = json.bufferViews[img.bufferView];
      data = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
    } else if (img.uri?.startsWith("data:")) {
      data = Buffer.from(img.uri.split(",")[1], "base64");
    } else if (img.uri) {
      data = readFileSync(join(dirname(path), decodeURIComponent(img.uri)));
    }
    const size = data && imageSize(data);
    return { name: img.name ?? `그림 ${i}`, ...(size ?? { w: NaN, h: NaN, type: img.mimeType ?? "모름" }) };
  });
  return { tris, images, meshes: meshTris.length, materials: (json.materials ?? []).length };
}

// ------------------------------------------------------------ 재료 재기

function listShipped() {
  return readdirSync(ASSETS, { recursive: true })
    .map((f) => f.split(sep).join("/"))
    .filter((f) => !f.startsWith("imported/"))
    .filter((f) => /\.(glb|png|jpe?g|webp)$/i.test(f))
    .sort();
}

function measure(file) {
  const path = join(ASSETS, file);
  const bytes = statSync(path).size;
  if (extname(file).toLowerCase() === ".glb") {
    const g = readGlb(path);
    return { bytes, ...g };
  }
  const size = imageSize(readFileSync(path));
  return { bytes, tris: null, images: [{ name: file, ...(size ?? { w: NaN, h: NaN, type: "모름" }) }] };
}

function checkAssets(kinds) {
  const rows = [];
  for (const file of listShipped()) {
    const matched = kinds.filter((k) => k.re.some((re) => re.test(file)));
    if (matched.length !== 1) {
      rows.push({ file, kind: matched.map((k) => k.name).join(", ") || "기준 없음", fails: [matched.length ? "기준표의 두 줄에 걸린다" : "기준표에 맞는 줄이 없다"] });
      continue;
    }
    const k = matched[0];
    let m;
    try { m = measure(file); } catch (e) { rows.push({ file, kind: k.name, fails: [`읽지 못함: ${e.message}`] }); continue; }
    const fails = [];
    const maxSide = m.images.length ? Math.max(...m.images.map((im) => Math.max(im.w, im.h))) : 0;
    if (k.tris !== null && m.tris > k.tris) fails.push(`삼각형 ${m.tris} > ${k.tris}`);
    if (k.tris === null && m.tris) fails.push("이 줄은 그림만 받는다");
    for (const im of m.images.filter((im) => Number.isNaN(im.w))) fails.push(`${im.name}: 크기를 읽지 못함(${im.type})`);
    // glb 안에 든 라이트맵은 '맵 라이트맵' 줄의 상한으로 잰다. 타일처럼 되풀이할 수 없어 다른 텍스처보다 크다 (docs/화풍.md 2.1)
    const lightKind = kinds.find((kk) => kk.name.startsWith("맵 라이트맵"));
    const isLight = (im) => lightKind && /lightmap/i.test(im.name);
    const big = m.images.filter((im) => Math.max(im.w, im.h) > (isLight(im) ? lightKind.tex : k.tex));
    if (big.length) fails.push(`텍스처 ${big.length}장 > ${k.tex} (${big.slice(0, 2).map((im) => `${im.name} ${im.w}×${im.h}`).join(", ")}${big.length > 2 ? " 등" : ""})`);
    if (m.bytes > k.size * MB) fails.push(`용량 ${(m.bytes / MB).toFixed(2)}MB > ${k.size}MB`);
    rows.push({ file, kind: k.name, tris: m.tris, maxSide, images: m.images.length, bytes: m.bytes, limit: k, fails });
  }
  return rows;
}

// ------------------------------------------------------------ 첫 로딩

async function measureFirstLoad() {
  const dir = mkdtempSync(join(tmpdir(), "hodlstrike-art-"));
  try {
    await new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [VITE, "build", "--outDir", dir, "--emptyOutDir", "--logLevel", "error"], { cwd: CLIENT });
      let log = "";
      p.stdout.on("data", (d) => (log += d));
      p.stderr.on("data", (d) => (log += d));
      p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`빌드 실패:\n${log}`))));
    });
    const files = readdirSync(dir, { recursive: true }).filter((f) => statSync(join(dir, f)).isFile());
    const all = files.map((f) => ({ f, bytes: statSync(join(dir, f)).size }));
    // 첫 로딩에 받지 않는 파일은 빼고 센다: 시험장 맵(map_block)은 주소에 ?map=block 을 줄 때만 받는다 (기획서 2-2-6).
    // 정말 받지 않는지는 harness/perf.mjs 가 실제 크롬에서 확인한다
    // 다른 사람의 걸음 동작(soldier_moves)은 방에 들어갈 때만 받는다 (기획서 3-6). 혼자 연습에서 받지 않는 것은 lobby.mjs 가 실제 크롬의 요청으로 본다
    // 폭탄 모양(bomb_v1)은 폭탄전 방의 round 소식을 처음 받을 때만 받는다 (기획서 4-2, client/src/view/bomb.js 의 onRound). 2026-11-10 4-6 에서
    // 바로잡음: 그때까지 첫 로딩에 넣어 셌다
    const LATER = /map_block|soldier_moves|bomb_v1/;
    const later = all.filter((s) => LATER.test(s.f));
    const sizes = all.filter((s) => !LATER.test(s.f));
    const code = sizes.filter((s) => /\.(js|css|html)$/.test(s.f)).reduce((a, s) => a + s.bytes, 0);
    const total = sizes.reduce((a, s) => a + s.bytes, 0);
    const biggest = [...sizes].sort((a, b) => b.bytes - a.bytes).slice(0, 3).map((s) => `${s.f.split(sep).pop()} ${(s.bytes / MB).toFixed(2)}MB`);
    return { total, code, count: sizes.length, biggest, later: later.reduce((a, s) => a + s.bytes, 0), laterCount: later.length };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ 출력

function table(head, rows) {
  const width = (s) => [...String(s)].reduce((w, ch) => w + (/[ㄱ-힝×]/.test(ch) ? 2 : 1), 0);
  const cols = head.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i]))));
  const line = (r) => "| " + r.map((c, i) => String(c) + " ".repeat(cols[i] - width(c))).join(" | ") + " |";
  return [line(head), "|" + cols.map((w) => "-".repeat(w + 2)).join("|") + "|", ...rows.map(line)].join("\n");
}

const { kinds, load } = readBudget();
const rows = checkAssets(kinds);
console.log("\n화풍 검사: 재료 (기준은 docs/화풍.md)\n");
console.log(table(
  ["파일", "재료", "삼각형", "텍스처", "용량", "결과"],
  rows.map((r) => [
    r.file,
    r.kind,
    r.tris === undefined ? "" : r.tris === null ? "-" : `${r.tris} / ${r.limit.tris}`,
    r.maxSide === undefined ? "" : r.images ? `${r.maxSide} / ${r.limit.tex} (${r.images}장)` : "없음",
    r.bytes === undefined ? "" : `${(r.bytes / MB).toFixed(2)} / ${r.limit.size}MB`,
    r.fails.length ? "넘음: " + r.fails.join(", ") : "통과",
  ]),
));

let loadFails = [];
if (!process.argv.includes("--no-build")) {
  const fl = await measureFirstLoad();
  if (fl.total > load["전체"] * MB) loadFails.push(`전체 ${(fl.total / MB).toFixed(2)}MB > ${load["전체"]}MB`);
  if (fl.code > load["코드"] * MB) loadFails.push(`코드 ${(fl.code / MB).toFixed(2)}MB > ${load["코드"]}MB`);
  console.log("\n화풍 검사: 첫 로딩 (배포 빌드에서 첫 화면까지 받는 파일, 압축 전)\n");
  console.log(table(["잰 것", "값", "상한", "결과"], [
    ["전체", `${(fl.total / MB).toFixed(2)}MB (파일 ${fl.count}개)`, `${load["전체"]}MB`, fl.total > load["전체"] * MB ? "넘음" : "통과"],
    ["코드 (js, css, html)", `${(fl.code / MB).toFixed(2)}MB`, `${load["코드"]}MB`, fl.code > load["코드"] * MB ? "넘음" : "통과"],
    ["큰 파일 셋", fl.biggest.join(", "), "", ""],
    ["나중에 받는 것 (시험장 맵, 방에서 받는 걸음 동작, 폭탄전 방의 폭탄)", `${(fl.later / MB).toFixed(2)}MB (파일 ${fl.laterCount}개)`, "-", "참고"],
  ]));
}

const failed = rows.filter((r) => r.fails.length).length + loadFails.length;
console.log(failed ? `\n화풍 검사 실패: ${failed}건\n` : `\n화풍 검사 통과 (재료 ${rows.length}개)\n`);
process.exit(failed ? 1 : 0);
