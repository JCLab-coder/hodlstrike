// 설정 (기획서 4-8): 마우스 감도, 시야각, 소리 크기, 피해 표시. 브라우저 저장소의 열쇠 하나에 JSON 으로 둔다.
// 저장소가 막혀 읽기나 쓰기가 오류를 내면(사이트 데이터를 막은 창) 기본값으로 뜨고 오류를 밖으로 내지 않는다. 바꾼 값은 그 창에서만 쓴다.
// 감도와 시야각은 화면에만 쓴다 (조준과 판정은 화면 가운데 방향이라 sim 은 모른다).

import { VIEW } from "./config.js";

export const SETTINGS_KEY = "hodlstrike.settings";
const OLD_DAMAGE_KEY = "hodlstrike.damageNumbers"; // 4-7 의 피해 표시 열쇠 (한 번 읽어 옮긴다)

// 칸마다 [가장 작은 값, 가장 큰 값, 한 칸, 기본값]
export const SETTING_RANGES = {
  sens: [0.2, 4, 0.1, 1], // 배 (마우스 1픽셀에 도는 각 VIEW.mouseSensitivity 에 곱한다)
  fov: [60, 100, 1, VIEW.fov], // 세로 시야각 (도)
  volume: [0, 100, 5, 100], // %
};
export const DEFAULTS = { sens: 1, fov: VIEW.fov, volume: 100, damage: true };

// 저장된 글자를 읽어 칸마다 범위 안의 값으로 (틀린 값은 기본값)
export function parseSettings(text, oldDamage = null) {
  const out = { ...DEFAULTS };
  let raw = null;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {}
  for (const [k, [lo, hi, step]] of Object.entries(SETTING_RANGES)) {
    const v = Number(raw?.[k]);
    if (raw && Number.isFinite(v)) out[k] = clampStep(v, lo, hi, step);
  }
  if (typeof raw?.damage === "boolean") out.damage = raw.damage;
  else if (oldDamage === "0") out.damage = false;
  return out;
}

export function clampStep(v, lo, hi, step) {
  const n = Math.round((Math.min(hi, Math.max(lo, v)) - lo) / step);
  return +(lo + n * step).toFixed(4);
}

function storage() {
  try {
    return window.localStorage; // 막힌 창에서는 읽기만 해도 SecurityError
  } catch {
    return null;
  }
}

export function loadSettings() {
  const s = storage();
  let text = null;
  let old = null;
  try {
    text = s?.getItem(SETTINGS_KEY) ?? null;
    old = s?.getItem(OLD_DAMAGE_KEY) ?? null;
  } catch {}
  return parseSettings(text, old);
}

export function saveSettings(v) {
  try {
    storage()?.setItem(SETTINGS_KEY, JSON.stringify(v));
  } catch {}
}

// 설정 화면 (#settings): 바꾸는 즉시 apply(값) 를 부르고 저장한다
export function createSettingsPanel(apply) {
  const $ = (id) => document.getElementById(id);
  const box = $("settings");
  let v = loadSettings();
  const show = () => {
    for (const k of Object.keys(SETTING_RANGES)) {
      $(`opt-${k}`).value = String(v[k]);
      $(`opt-${k}-value`).textContent = k === "sens" ? v[k].toFixed(1) : String(v[k]);
    }
    $("opt-dmg").checked = v.damage;
  };
  const changed = () => {
    saveSettings(v);
    show();
    apply(v);
  };
  for (const [k, [lo, hi, step]] of Object.entries(SETTING_RANGES)) {
    const el = $(`opt-${k}`);
    Object.assign(el, { min: String(lo), max: String(hi), step: String(step) });
    el.addEventListener("input", () => {
      v = { ...v, [k]: clampStep(Number(el.value), lo, hi, step) };
      changed();
    });
  }
  $("opt-dmg").addEventListener("change", () => {
    v = { ...v, damage: $("opt-dmg").checked };
    changed();
  });
  $("opt-reset").addEventListener("click", () => {
    v = { ...DEFAULTS };
    changed();
  });
  const close = () => {
    box.hidden = true;
    document.body.classList.remove("settings-open");
  };
  $("opt-close").addEventListener("click", close);
  for (const b of document.querySelectorAll(".open-settings"))
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      box.hidden = false;
      document.body.classList.add("settings-open");
      document.exitPointerLock?.();
    });
  addEventListener("keydown", (e) => e.code === "Escape" && !box.hidden && close());
  show();
  apply(v);
  return {
    get value() {
      return v;
    },
  };
}
