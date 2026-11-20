// 봇 따라가기 판의 서버 쪽 기록 (2026-11-19 저자 지시, 기획서 5-9 더함 '봇이 움직일 때 막 헛돈다', docs/하네스.md 57장).
// harness/botfollow.mjs 가 서버를 띄울 때만 끼운다: node --import ./harness/botfollowtap.mjs server/src/main.js --stats <파일>
// (배포에는 harness/ 가 올라가지 않아 켤 수 없다. 서버는 --stats 일 때만 이 자리를 읽는다.)
// 봇마다 세 틱에 한 줄: [벽시계 ms, 방 시각, 자리 번호, 팀, x, y, 시선 yaw, 할 일, 가는 곳 (없으면 null), 볼 곳이 있는가, 의도의 켠 칸,
//  누른 키, 몸의 길이 남았는가, 비켜 기다림, 간격 기다림, 싸움, 던지기 단계, 막힘, 던지기의 칸 찾기와 옮기기, E 누름, 상대가 보임, 몸의 시선을 정한 것 (wantSrc)]. 파일은 HODL_BOTTAP_FILE

import { appendFileSync, writeFileSync } from "node:fs";

const FILE = process.env.HODL_BOTTAP_FILE;
if (FILE) writeFileSync(FILE, "");
let buf = [];
let n = 0;
const r2 = (v) => Math.round(v * 100) / 100;
// HODL_BOTFOLLOW_DOWN=1: 싸움이 열리고 60틱 뒤 사람 자리를 서버의 피해 길 (hurtByOther, 그 사람 snap 의 hurts) 로 한 번 쓰러뜨린다 (그 라운드에 한 번).
// 폭탄을 떨어뜨리고 같은 팀 봇을 구경하게. (처음에는 발 앞 세열로 했는데 폭탄전은 제 수류탄 피해가 없어 쓰러지지 않고, 폭탄을 든 채 서 있어
// 공격 봇이 기다리다 라운드가 시간으로 끝났다)
const { hurtByOther } = await import(new URL("../shared/sim/game.js", import.meta.url).href);
const DOWN = process.env.HODL_BOTFOLLOW_DOWN === "1";
const downed = new Set();
globalThis[Symbol.for("hodlstrike.harness.afterRoomTick")] = (events, lobby) => {
  if (DOWN && lobby)
    for (const room of lobby.rooms.values()) {
      const key = `${room.name}:${room.match?.round}`;
      if (room.match?.phase !== "fight" || downed.has(key) || room.tick - (room.match.since ?? room.tick) < 60) continue;
      // 그 사람의 이 틱 입력 (applied) 이 있을 때만 넣는다 (2026-11-20: 서버가 snap 을 보낸 틱에는 applied 가 비어 자리 번호가 -1 이 되어,
      // 화면이 피해를 제 판에 넣지 못한 것으로 보인다 (8라운드 가운데 둘만 쓰러졌다). 진짜 피해 길 hurtSeat 는 입력을 처리하는 동안 돈다. 이렇게 고치니 8라운드 모두 쓰러졌다). 넣을 때까지 틱마다 다시 본다
      const humans = [...room.seats.values()].filter((s) => !s.bot && s.game && !s.game.health.dead);
      if (humans.some((s) => !s.applied?.length)) continue;
      downed.add(key);
      for (const s of humans) {
        const p = s.game.player;
        const from = [p.x, p.y + 1, p.z + 1.5];
        hurtByOther(s.game, "head", 1000, 1, from);
        s.hurts.push([s.applied.length - 1, "head", 1000, 1, ...from]);
      }
    }
  if (!FILE || !lobby || n++ % 3) return;
  const now = Date.now();
  for (const room of lobby.rooms.values()) {
    for (const s of room.seats.values()) {
      if (!s.bot || !s.game || s.game.health.dead) continue;
      const brain = s.bot.brain;
      const body = brain.body;
      const it = brain.intent ?? {};
      const c = s.last ?? {};
      const p = s.game.player;
      buf.push(JSON.stringify([now, room.tick, s.id, s.team, r2(p.x), r2(p.y), r2(p.yaw), brain.task ?? null, it.goal ? it.goal.slice(0, 2).map(r2) : null, it.look != null, Object.keys(it).filter((k) => it[k] === true), [c.forward, c.back, c.left, c.right].map((v) => (v ? 1 : 0)).join(""), !!body.route, body.waited ?? 0, body.gapWait ?? 0, !!body.eng, body.nade?.stage ?? null, body.stuckOnGoal ?? 0, body.nade ? { spot: !!body.nade.spot, move: !!body.nade.moveTo, moved: !!body.nade.moved } : null, !!c.use, !!s.bot.pc?.seen?.some((x) => x.team !== s.team), body.wantSrc ?? null]));
    }
  }
  if (buf.length > 200) appendFileSync(FILE, `${buf.join("\n")}\n`), (buf = []);
};
process.on("exit", () => FILE && buf.length && appendFileSync(FILE, `${buf.join("\n")}\n`));
