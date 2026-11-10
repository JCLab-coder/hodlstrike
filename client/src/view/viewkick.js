// 시점 반동을 화면에만 몇 장에 나눠 그리기.
// sim 의 반동(sim/recoil.js)은 쏜 틱에 그 발의 양만큼 한 번에 더해지고, 조준과 판정은 그 값을 그대로 쓴다.
// 화면은 원래 두 틱 사이를 이어 그려 그 발의 반동이 한 틱(60Hz 에서 한 장)에 다 들어가 화면 전체가 확 들렸다.
// 여기서는 그 발의 반동을 VIEW.kickTicks 틱에 걸쳐 처음엔 빠르게, 끝엔 천천히(ease-out) 더해 그린다.
// 쏘지 않는 틱의 되돌아오기는 이미 틱마다 조금씩이라 그대로 이어 그린다.
//
// 조준점은 화면 가운데라, 나눠 그리는 동안(kickTicks 틱 안)만 조준점이 탄이 나갈 방향보다 덜 올라가 있다.
// 나누는 틱 수는 무기마다 min(kickTicks, 그 무기의 연사 간격) 이라(client/test/viewkick.test.js, 기획서 4-6 에서 무기마다로 고침:
// 기관단총이 6틱보다 빠르다), 다음 탄이 나가는 틱에는 늘 다 따라와 있어 쏜 탄은 조준점 그대로 나간다. 어긋남의 크기와 시간은 harness/kick.mjs 가 잰다.
// 게임 시계로 흐른다: 쏜 틱과 그릴 때의 게임 시계(소수점 있는 틱)로만 계산한다.
//
// 한 발마다 화면 튐 (2026-10-11 더함): 쏜 순간 화면이 무기 수치표의 viewPunch 만큼 짧게 위로 튀었다가(한 틱에 가장 크게)
// VIEW.punchTicks 틱에 0 으로 돌아온다. sim 의 반동과 따로 화면에만 더하며 조준과 탄에는 영향이 없다.
// 목표는 docs/기획서.md '2-1 더함. 반동이 무겁다'.

import { VIEW } from "../config.js";

const easeOut = (x) => 1 - (1 - x) * (1 - x);

export function createViewKick() {
  return { kicks: [] }; // { tick, yaw, pitch }: 그 틱에 튄 반동 (라디안)
}

// 나누는 틱 수: min(VIEW.kickTicks, 그 무기의 연사 간격)
export const kickSpan = (interval) => Math.max(1, Math.min(VIEW.kickTicks, interval ?? VIEW.kickTicks));

// 틱마다 sim 을 돌린 뒤: before, after 는 이 틱 전과 뒤의 반동 (sim 의 recoil, 읽기만 한다). punch 는 쏜 무기의 viewPunch,
// interval 은 쏜 무기의 연사 간격 (나눠 그리는 틱 수를 정한다)
export function noteViewKick(s, before, after, tick, punch = 0, interval = VIEW.kickTicks) {
  if (after.shots > before.shots) s.kicks.push({ tick, yaw: after.yaw - before.yaw, pitch: after.pitch - before.pitch, punch, span: kickSpan(interval) });
  s.kicks = s.kicks.filter((k) => tick - k.tick <= (k.span ?? VIEW.kickTicks));
}

// 한 발마다 화면 튐의 모양: 쏜 뒤 t 틱에 0 → 한 틱에 1 → VIEW.punchTicks 틱에 0
export function punchShape(t) {
  if (t <= 0 || t >= VIEW.punchTicks) return 0;
  return t < 1 ? t : 1 - (t - 1) / (VIEW.punchTicks - 1);
}

// 그릴 때: tickNow(소수점 있는 게임 시계)에 두 틱 사이를 이은 반동에 더할 값 (라디안).
// 틱 T 에 튄 반동은 이은 반동에 (tickNow - T) 만큼(한 틱에 다) 들어가 있다. 그것을 빼고 나눠 그린 만큼을 넣는다.
// withPunch 가 참이면 한 발마다 화면 튐도 더한다.
export function viewKickOffset(s, tickNow, withPunch = true) {
  let yaw = 0, pitch = 0;
  for (const k of s.kicks) {
    const t = tickNow - k.tick;
    if (t <= 0) continue;
    const share = easeOut(Math.min(1, t / (k.span ?? VIEW.kickTicks))) - Math.min(1, t);
    yaw += k.yaw * share;
    pitch += k.pitch * share + (withPunch ? (k.punch ?? 0) * punchShape(t) : 0);
  }
  return { yaw, pitch };
}
