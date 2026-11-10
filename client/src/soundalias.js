// 소리 별칭 (기획서 4-6): 녹음을 따로 받지 않은 무기는 다른 무기의 녹음을 빠르기와 크기를 바꿔 낸다. audio.js 가 소리 이름 끝의 _<무기> 로 찾는다.
// 기관단총 '제비' 는 소총 '참매' 의 총소리와 손 소리 녹음(CC0, docs/출처.md 의 소총 줄)을 조금 높고 작게.
export const SOUND_ALIAS = { smg: { as: "rifle", speed: 1.12, gain: 0.85 } };

// 소리 이름(shot_smg, magout_smg, shotfar_smg ...)을 녹음 이름과 빠르기, 크기 배율로. 별칭이 없으면 그대로
export function resolveSound(name) {
  const m = name.match(/^(.*)_([a-z]+)$/);
  const a = m && SOUND_ALIAS[m[2]];
  return a ? { name: `${m[1]}_${a.as}`, speed: a.speed, gain: a.gain } : { name, speed: 1, gain: 1 };
}
