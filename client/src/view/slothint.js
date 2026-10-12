// 무기 칸 안내: 숫자키나 휠, G 로 무기를 바꾸면 잠깐 뜬다. 같은 칸에 무엇이 있는지, 지금 든 것, 한 번 더 누르면 무엇이 되는지.
// 2026-10-11 저자가 '저격총에 확대가 없다' 고 느낀 까닭이 저격총을 드는 길을 몰라서였다(권총에서 1 을 누르면 소총이 나온다).
// 목표는 docs/기획서.md '2-1 더함. 저격총 확대'.

import { WEAPON_ORDER, weaponDef } from "../weapons.js";

// 예: "1번 칸: [참매 소총], 수리 저격총 (1 을 한 번 더 누르면 수리)"
export function slotHint(id) {
  const def = weaponDef(id);
  const inSlot = WEAPON_ORDER.filter((w) => weaponDef(w).slot === def.slot);
  const label = (w) => `${weaponDef(w).name} ${weaponDef(w).role}`;
  const list = inSlot.map((w) => (w === id ? `[${label(w)}]` : label(w))).join(", ");
  let more = "";
  if (inSlot.length > 1) {
    const next = weaponDef(inSlot[(inSlot.indexOf(id) + 1) % inSlot.length]).name;
    more = def.kind === "grenade" ? ` (G 를 누르면 ${next})` : ` (${def.slot} 을 한 번 더 누르면 ${next})`;
  }
  return `${def.slot}번 칸: ${list}${more}`;
}
