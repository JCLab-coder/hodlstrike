// 봇 이름 (기획서 5-4, docs/원작점검.md 4-2). 새로 지은 우리 말 이름이다. 원작 게임의 봇 이름은 쓰지 않는다 (CLAUDE.md 1번).
// 화면(점수판, 킬 알림, 구경)에 나오는 이름은 앞에 '봇 ' 을 붙여 사람과 가른다 (닉네임 12자 안).
// 이 파일의 이름은 harness/screentext.mjs 가 화면 글자로 읽어 원작 점검 표에 있는지 본다.

export const BOT_NAMES = ["도토리", "솔바람", "골목대장", "새벽별", "밤도깨비", "들고양이", "뚝배기", "강냉이", "호떡", "돌다리", "꽹과리", "감자떡"];

export const BOT_PREFIX = "봇 ";

// 방 안에서 겹치지 않는 이름 (taken: 그 방에 이미 있는 이름들). 열둘을 다 쓰면 번호를 붙인다
export function botName(taken, k = 0) {
  for (let i = 0; i < BOT_NAMES.length; i++) {
    const name = `${BOT_PREFIX}${BOT_NAMES[(k + i) % BOT_NAMES.length]}`;
    if (!taken.has(name)) return name;
  }
  for (let n = 2; ; n++) {
    const name = `${BOT_PREFIX}${BOT_NAMES[k % BOT_NAMES.length]}${n}`;
    if (!taken.has(name)) return name;
  }
}
