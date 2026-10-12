// 조준선 목표 표 읽기: docs/기획서.md '2-1 더함. 조준선이 벌어지고 모인다' 의 표를 무기 id 마다 숫자로 낸다.
// 하네스(crosshair.mjs)와 클라이언트 단위 시험(client/test/crosshair_targets.test.js)이 함께 쓴다. 무거운 것을 가져오지 않는다.

import { readFileSync } from "node:fs";

import { WEAPONS } from "../client/src/weapons.js";

const PLAN = new URL("../docs/기획서.md", import.meta.url);

const num = (s, re) => {
  const m = re.exec(s);
  return m ? Number(m[1]) : null;
};

// 기획서 표를 읽어 무기 id 마다 목표를 낸다. 각도는 도, 시간은 초.
export function readTargets() {
  const md = readFileSync(PLAN, "utf8");
  const from = md.indexOf("#### 2-1 더함. 조준선");
  if (from < 0) throw new Error("기획서에 조준선 표가 없다");
  const lines = md.slice(from).split("\n");
  const head = lines.findIndex((l) => l.startsWith("| 무기"));
  const rows = [];
  for (let i = head + 2; i < lines.length && lines[i].startsWith("|"); i++) rows.push(lines[i].split("|").slice(1, -1).map((c) => c.trim()));
  const out = {};
  for (const c of rows) {
    const ids = Object.keys(WEAPONS).filter((id) => c[0].includes(WEAPONS[id].name) || (c[0].includes("수류탄") && WEAPONS[id].kind === "grenade"));
    const deg = (cell) => (cell.includes("확대") ? num(cell, /(?:^|, )확대 ([\d.]+)°/) : num(cell, /([\d.]+)°/));
    const t = {
      dot: c[1] === "점",
      unscoped: num(c[1], /확대 안 함 ([\d.]+)°/),
      stand: deg(c[1]),
      crouch: deg(c[2]),
      walk: deg(c[3]),
      run: deg(c[4]),
      jump: deg(c[5]),
      spray: c[6],
      max: num(c[6], /상한 ([\d.]+)°/),
      release: num(c[7], /([\d.]+)초/),
      stop: num(c[8], /([\d.]+)초/),
    };
    const step = num(c[6], /누를 때마다 ([\d.]+)°/);
    const after = /([\d]+)발 뒤 ([\d.]+)°/.exec(c[6]);
    t.step = step ?? (after && t.stand !== null ? (Number(after[2]) - t.stand) / Number(after[1]) : null);
    t.shots = [...c[6].matchAll(/(\d+)발(째| 뒤) ([\d.]+)°/g)].map((m) => ({ n: Number(m[1]), after: m[2] === " 뒤", deg: Number(m[3]) }));
    for (const id of ids) out[id] = t;
  }
  return out;
}


// '조준선이 잘 보이는 기준' 표: 갈래 길이(화면 높이에 대한 몫), 가운데 선 굵기(720px 마다), 테두리 밝기 위 끝,
// 밝기 차이(갈래 길이를 따라 몇 % 자리에서 얼마 넘게)
export function readLook() {
  const md = readFileSync(PLAN, "utf8");
  const from = md.indexOf("조준선이 잘 보이는 기준");
  if (from < 0) throw new Error("기획서에 조준선이 잘 보이는 기준 표가 없다");
  const rows = md.slice(from).split("\n").filter((l) => l.startsWith("| ")).slice(1);
  const cell = (name) => {
    const r = rows.find((l) => l.split("|")[1].trim() === name);
    if (!r) throw new Error(`기준 표에 '${name}' 줄이 없다`);
    return r.split("|")[2];
  };
  const n = (s, re) => Number(re.exec(s)[1]);
  const contrast = cell("배경과의 밝기 차이");
  return {
    armOfHeight: n(cell("갈래 길이"), /([\d.]+)%/) / 100,
    thickPer720: n(cell("갈래 굵기"), /([\d.]+)px/),
    outlineMax: n(cell("테두리"), /밝기 (\d+) 아래/),
    contrastShare: n(contrast, /(\d+)% 넘는/) / 100,
    contrastMin: n(contrast, /밝기 차이 (\d+) 이상/),
  };
}

// '2-1 더함. 반동이 무겁다' 의 두 표: 무기마다 오름(첫 발, 3발, 10발 뒤, 도), 손 떼면 돌아오는 빠르기(도/초), 한 발마다 화면 튐(도),
// 그리고 맞았을 때 시점 튐(피해 10마다, 많아야, 도)과 느려짐(초, 배).
export function readRecoil() {
  const md = readFileSync(PLAN, "utf8");
  const from = md.indexOf("#### 2-1 더함. 반동이 무겁다");
  if (from < 0) throw new Error("기획서에 반동 표가 없다");
  const lines = md.slice(from).split("\n");
  const cells = (l) => l.split("|").slice(1, -1).map((c) => c.trim());
  const deg = (c) => (/([\d.]+)°/.exec(c) ? Number(/([\d.]+)°/.exec(c)[1]) : null);
  const weapons = {};
  const head = lines.findIndex((l) => l.startsWith("| 무기"));
  for (let i = head + 2; lines[i]?.startsWith("|"); i++) {
    const c = cells(lines[i]);
    const id = Object.keys(WEAPONS).find((k) => c[0].includes(WEAPONS[k].name));
    weapons[id] = { first: deg(c[1]), three: deg(c[2]), ten: deg(c[3]), recover: Number(/초당 ([\d.]+)°/.exec(c[4])[1]), punch: deg(c[5]) };
  }
  const hurtHead = lines.findIndex((l) => l.startsWith("| 맞았을 때"));
  const hurt = {};
  for (let i = hurtHead + 2; lines[i]?.startsWith("|"); i++) {
    const c = cells(lines[i]);
    if (c[0] === "시점 튐") Object.assign(hurt, { per10: Number(/피해 10마다 ([\d.]+)°/.exec(c[1])[1]), max: Number(/많아야 ([\d.]+)°/.exec(c[1])[1]), yawShare: c[1].includes("그 반만큼") ? 0.5 : 0 });
    if (c[0] === "느려짐") Object.assign(hurt, { seconds: Number(/([\d.]+)초 동안/.exec(c[1])[1]), scale: Number(/([\d.]+)배/.exec(c[1])[1]) });
  }
  return { weapons, hurt };
}

// '2-1 더함. 저격총 확대' 의 표: 확대 단계의 세로 시야각, 흔들림 몫, 무기 칸 안내 시간, 구멍 텍셀 상한(px), 벽 기울기 비 상한
export function readScope() {
  const md = readFileSync(PLAN, "utf8");
  const from = md.indexOf("#### 2-1 더함. 저격총 확대");
  if (from < 0) throw new Error("기획서에 저격총 확대 표가 없다");
  const rows = md.slice(from).split("\n").filter((l) => l.startsWith("| ")).slice(1);
  const cell = (name) => {
    const r = rows.find((l) => l.split("|")[1].trim() === name);
    if (!r) throw new Error(`저격총 확대 표에 '${name}' 줄이 없다`);
    return r.split("|")[2];
  };
  const n = (s, re) => Number(re.exec(s)[1]);
  return {
    levels: [n(cell("확대 1단계"), /시야각 ([\d.]+)°/), n(cell("확대 2단계"), /시야각 ([\d.]+)°/)],
    swayShare: n(cell("확대한 채 움직일 때 조준경 흔들림"), /크기의 ([\d.]+)/),
    hintSeconds: n(cell("무기 칸 안내"), /([\d.]+)초 동안/),
    holeTexelPx: n(cell("확대해도 구멍이 깨지지 않음"), /화면 (\d+)px 안/),
    wallRatio: n(cell("확대해도 벽이 깨지지 않음"), /([\d.]+) 배 안/),
  };
}

