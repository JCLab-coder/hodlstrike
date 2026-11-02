// docs/소리.md 3장의 금을 읽는다. 검사(soundstep.mjs, mapspace.mjs, soundtap.mjs)가 숫자를 코드에 두지 않고 문서에서 읽는다
// (화풍 검사가 docs/화풍.md 를, 평면도 검사가 docs/맵.md 를 읽는 것과 같다).

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "./lib.mjs";

const DOC = join(ROOT, "docs", "소리.md");

// 절(### 3.x) 안의 표 줄들. 가름줄(|---|)은 "| " 로 시작하지 않아 걸러지고, 첫 줄은 머리글이다
function rowsOf(heading, next) {
  const md = readFileSync(DOC, "utf8");
  const from = md.indexOf(heading);
  if (from < 0) throw new Error(`docs/소리.md 에 '${heading}' 가 없다`);
  const to = next ? md.indexOf(next, from) : md.length;
  return md.slice(from, to < 0 ? md.length : to).split("\n").filter((l) => l.startsWith("| ")).slice(1);
}

function reader(heading, next) {
  const rows = rowsOf(heading, next);
  const cell = (name) => {
    const row = rows.find((l) => l.split("|")[1].trim() === name);
    if (!row) throw new Error(`docs/소리.md 의 '${heading}' 표에 '${name}' 줄이 없다`);
    return row.split("|")[2];
  };
  return (name, re = /(\d+(?:\.\d+)?)/) => {
    const m = re.exec(cell(name));
    if (!m) throw new Error(`docs/소리.md 의 '${name}' 줄에서 ${re} 를 찾지 못했다: ${cell(name)}`);
    const v = Number(m[1].replace("−", "-")); // 문서의 뺄셈 기호는 유니코드 −
    if (!Number.isFinite(v)) throw new Error(`docs/소리.md 의 '${name}' 줄에서 숫자를 읽지 못했다: ${m[1]}`);
    return v;
  };
}

export function readStepTargets() {
  const num = reader("### 3.1 발소리", "### 3.2");
  return {
    variants: num("재질마다 변주"),
    attackMs: num("앞머리"),
    crestDb: num("봉우리 솟음"),
    bodyDirt: num("몸통 몫 (80~350Hz)", /흙 (\d+(?:\.\d+)?)%/) / 100,
    bodyOther: num("몸통 몫 (80~350Hz)", /재질 (\d+(?:\.\d+)?)%/) / 100,
    sharpDirt: num("높은 쪽 몫 (2kHz 위)", /흙 (\d+(?:\.\d+)?)%/) / 100,
    sharpOther: num("높은 쪽 몫 (2kHz 위)", /재질 (\d+(?:\.\d+)?)%/) / 100,
    twoShare: num("두 번 닿은 걸음 몫"),
    gapLo: num("두 닿음 사이", /(\d+(?:\.\d+)?)~/),
    gapHi: num("두 닿음 사이", /~(\d+(?:\.\d+)?)/),
    loudSd: num("변주끼리 크기 흩어짐"),
    centroidSpread: num("변주끼리 무게중심 흩어짐"),
    variantSimilar: num("변주끼리 파형 상관"),
    twoSharePooled: num("두 번 닿은 걸음 몫", /모아 (\d+(?:\.\d+)?) 이상/),
    stepSimilar: num("이어지는 두 걸음 파형 상관 (배포 빌드)"),
    sameRun: num("같은 소리가 이어진 연속 (배포 빌드)"),
    walkLoudSd: num("걸음마다 크기 흩어짐 (배포 빌드)"),
  };
}

export function readReverbTargets() {
  const num = reader("### 3.2 울림", "### 3.3");
  return {
    openShotTail: num("트인 곳, 한 발의 울림 시간"),
    shotWindow: num("트인 곳, 한 발이 창 끝에 남지 않는다"),
    openTail: num("트인 곳, 빈 방아쇠의 울림 시간"),
    openReverbDb: num("트인 곳, 빈 방아쇠의 직접음 대비 울림", /([-−]?\d+(?:\.\d+)?)dB/),
    openEarly: num("트인 곳의 이른 되울림 (소리 파일 홀로보다)"),
    roofTailLo: num("지붕 덮인 길, 빈 방아쇠의 울림 시간", /(\d+(?:\.\d+)?)~/),
    roofTailHi: num("지붕 덮인 길, 빈 방아쇠의 울림 시간", /~(\d+(?:\.\d+)?)/),
    roofTailRatio: num("지붕 덮인 길의 울림 시간이 트인 곳보다"),
    roofOverOpen: num("지붕 덮인 길과 트인 곳의 직접음 대비 울림 차이"),
  };
}

export function readShotTargets() {
  const num = reader("### 3.3 총소리와 폭발", "### 3.4");
  return {
    nearLow: num("내 총소리의 낮은 쪽 몫", /소총 (\d+(?:\.\d+)?)%/) / 100,
    farLowRatio: num("30m 밖 총소리의 낮은 쪽 몫"),
    farSlapLo: num("30m 밖 총소리의 첫 되튐", /(\d+(?:\.\d+)?)~/),
    farSlapHi: num("30m 밖 총소리의 첫 되튐", /~(\d+(?:\.\d+)?)/),
    farTail: num("30m 밖 총소리의 울림 시간"),
    farDist: num("먼 총소리끼리 대역 지문 거리"),
    burstLow: num("가까운 폭발의 낮은 쪽 몫") / 100,
    burstFarRatio: num("먼 폭발의 낮은 쪽 몫"),
  };
}

export function readBudget() {
  const num = reader("### 3.4 소리 파일 예산");
  return { budgetKB: num("소리 파일 전체") };
}
