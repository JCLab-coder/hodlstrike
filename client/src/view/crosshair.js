// 조준선: 네 갈래가 가운데에서 떨어진 거리(틈)가 다음 발의 퍼짐이다. 퍼짐은 sim 의 함수(sim/weapon.js 의 nextShotSpread)를
// 그대로 불러, 그 각도를 지금 카메라의 세로 시야각으로 화면 픽셀로 옮긴다. 조준선만 쓰는 숫자는 가장 작은 틈(CROSSHAIR)뿐이다.
// 그래서 조준선 안이 곧 다음 발이 떨어질 수 있는 곳이다. 칼과 수류탄은 퍼짐이 없어 가운데 점만 보인다.
// 목표와 까닭은 docs/기획서.md '2-1 더함. 조준선이 벌어지고 모인다'.

import { CROSSHAIR } from "../config.js";
import { posture } from "../../../shared/sim/player.js";
import { nextShotSpread } from "../../../shared/sim/weapon.js";
import { weaponDef } from "../weapons.js";

// 퍼짐 각도(라디안)를 화면 틈(px)으로: 세로 시야각 fovDeg, 화면 높이 heightPx
export function gapPixels(spread, fovDeg, heightPx) {
  return Math.max(CROSSHAIR.minGapPx, (Math.tan(spread) * (heightPx / 2)) / Math.tan((fovDeg * Math.PI) / 360));
}

// 지금 그릴 조준선: mode "lines" | "scoped" (조준경 안) | "dot", 퍼짐(라디안), 틈, 갈래 길이와 굵기(px, 정수로 그린다)
export function crosshairState(game, fovDeg, heightPx) {
  const w = game.weapon;
  const size = { arm: Math.round(heightPx * CROSSHAIR.armOfHeight), thick: CROSSHAIR.thickPer720 * Math.max(1, Math.round(heightPx / 720)) };
  if (weaponDef(w.id).kind !== "gun") return { mode: "dot", spread: 0, gap: 0, ...size };
  const spread = nextShotSpread(w, posture(game.player));
  return { mode: w.scoped ? "scoped" : "lines", spread, gap: Math.round(gapPixels(spread, fovDeg, heightPx)), ...size };
}

export function drawCrosshair(el, s, hidden) {
  el.hidden = hidden;
  if (el.dataset.mode !== s.mode) el.dataset.mode = s.mode;
  for (const [name, v] of [["--gap", s.gap], ["--arm", s.arm], ["--thick", s.thick]]) {
    const px = `${v}px`;
    if (el.style.getPropertyValue(name) !== px) el.style.setProperty(name, px);
  }
}
