// 채팅 낱말 거르기 (기획서 5-10). 낱말 표는 저장소에 평문으로 두지 않는다: chatwords.json 에는 낱말마다 소금을 친 53비트 해시만 있고,
// 평문은 저장소 밖 (맥의 ~/.hodlstrike/chatwords.txt) 에만 있다. 표를 고치는 것은 tools/chatwords.mjs.
// 해시 표를 읽어서는 낱말을 알 수 없다. 낱말을 하나씩 넣어 보아야 아는데, 그것은 게임 안에서 쳐 보는 것과 같은 일이다.
//
// 셈: 줄을 NFC 로 맞춘다. 빈칸으로 나눈 말마다 한글(음절, 자모)과 영문자(작게)만 남기고 기호와 숫자를 건너뛴다 ('시.발', '시1발' 꼴).
// 글자가 하나뿐인 말이 잇달아 서 있으면 붙인다 ('시 발' 꼴. 두 글자 넘는 말과는 붙이지 않는다: '철수씨 발', '시 발표회' 가 걸리지 않게).
// 그 글자열마다 표에 있는 길이의 모든 토막을 해시해 견준다. 걸린 토막이 '괜찮은 말' 토막 안에 들면 넘긴다.
// 걸린 글자는 원래 줄의 자리에서 '*' 로 가린다 (줄은 막지 않는다). 서버만 한다.

import { readFileSync } from "node:fs";

import { wordHash as hashWith } from "./wordhash.js";

const TABLE = JSON.parse(readFileSync(new URL("./chatwords.json", import.meta.url), "utf8"));
const WORDS = new Set(TABLE.words);
const ALLOW = new Set(TABLE.allow);
const LENS = [...new Set(TABLE.lens)].sort((a, b) => a - b);
const ALLOW_LENS = [...new Set(TABLE.allowLens)].sort((a, b) => a - b);
const LETTER = /[\p{Script=Hangul}A-Za-z]/u;
const SPACE = /\s/u;
const wordHash = (text) => hashWith(text, TABLE.seed);

// 견줄 글자열들: [{ chars: [작게 한 글자], at: [원래 줄의 글자 자리] }]
function runs(cps) {
  const tokens = [];
  let cur = null;
  for (let i = 0; i < cps.length; i++) {
    if (SPACE.test(cps[i])) {
      cur = null;
      continue;
    }
    if (!cur) tokens.push((cur = { chars: [], at: [] }));
    if (LETTER.test(cps[i])) cur.chars.push(cps[i].toLowerCase()), cur.at.push(i);
  }
  const out = [];
  let single = null;
  for (const t of tokens) {
    if (!t.chars.length) continue;
    if (t.chars.length === 1) {
      if (single) single.chars.push(t.chars[0]), single.at.push(t.at[0]);
      else out.push((single = { chars: [...t.chars], at: [...t.at] }));
    } else {
      single = null;
      out.push(t);
    }
  }
  return out;
}

// bad: 하네스의 일부러 틀린 판 (harness/opsbad.mjs). 'broad' 는 해시를 짧게 잘라 견준다 (멀쩡한 말이 걸리는지 보는 판)
// 돌려주는 것: { text: 가린 줄, hits: 가린 토막 수 }
export function filterChat(text, bad = null) {
  const cps = [...String(text).normalize("NFC")];
  const short = bad?.has("broad");
  const shortWords = short ? new Set(TABLE.words.map((h) => h.slice(-2))) : null;
  const inWords = (h) => (short ? shortWords.has(h.slice(-2)) : WORDS.has(h));
  let hits = 0;
  for (const run of runs(cps)) {
    const n = run.chars.length;
    const str = run.chars.join(""); // 한글과 영문자는 모두 UTF-16 한 칸이라 글자 자리와 문자열 자리가 같다
    const allowed = [];
    for (const L of ALLOW_LENS) for (let s = 0; s + L <= n; s++) if (ALLOW.has(wordHash(str.slice(s, s + L)))) allowed.push([s, s + L]);
    const mask = new Array(n).fill(false);
    for (const L of LENS) {
      for (let s = 0; s + L <= n; s++) {
        if (!inWords(wordHash(str.slice(s, s + L)))) continue;
        if (allowed.some(([a, b]) => a <= s && s + L <= b)) continue;
        hits += 1;
        for (let k = s; k < s + L; k++) mask[k] = true;
      }
    }
    for (let k = 0; k < n; k++) if (mask[k]) cps[run.at[k]] = "*";
  }
  return { text: hits ? cps.join("") : String(text), hits };
}
