// 상태 지문: 한 판의 상태와 한 틱에 일어난 일을 짧은 글자 하나로. 서버와 클라이언트가 같은 입력으로 같은 상태가 되었는지
// 틱마다 견주는 데 쓴다 (기획서 3-1, docs/하네스.md 49.1). 맞지 않는 자리가 하나라도 있으면 지문이 다르다.

// 지문에 넣는 상태: 판에서 바뀌는 것 모두. 충돌 상자(boxes)는 평면도에서 만들어 바뀌지 않으므로 뺀다.
// 든 무기(weapon)는 inventory 안의 하나라 이름만 넣는다.
export function stateOf(g) {
  // bodies 는 판 밖이 틱마다 넣는 다른 사람의 몸 (기획서 3-7). 그 틱의 움직임에 들어간 결과만 지문에 남는다
  const { boxes, weapon, bodies, ...rest } = g;
  return { ...rest, weapon: weapon.id };
}

// 그 틱을 돈 뒤의 상태와 그 틱에 일어난 일 (stepGame 이 돌려준 것)
export function tickDigest(g, events) {
  return digest(JSON.stringify([stateOf(g), events]));
}

// FNV-1a 두 갈래(씨앗이 다른 32비트 둘)로 16자. 암호가 아니라 견주기용이다.
export function digest(text) {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}
