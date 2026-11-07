// 가짜 플레이어의 손: 사람이 하는 것처럼 키와 마우스 일을 클라이언트의 입력 모듈(client/src/input.js)에 넣는다.
// 시드로 정하는 대본. 처음에는 정한 자리(spot)까지 길을 찾아 걷고, 닿으면 시드 난수로 걷기, 뛰기, 점프, 앉기, 시점 돌리기,
// 연사, 끊어 쏘기, 재장전, 확대, 숫자키와 휠과 G 로 무기 바꾸기, 칼, 세 수류탄 던지기(폭발 수류탄은 발밑에도)를 한다.
// 쓰러지면 둘러보기만 하고, 다시 태어나면 다시 걸어간다. 같은 시드와 같은 게임이면 같은 일을 한다.
// 같은 입력 같은 상태(simsync.mjs, docs/하네스.md 49.1)가 쓰고, 가짜 플레이어 여럿(49.2)도 쓴다.

import { VIEW } from "../shared/config.js";
import { inputButton, inputKey, inputLock, inputMouseMove, inputWheel } from "../client/src/input.js";
import { createNav, findPath } from "../client/src/bot/nav.js";

const GUNS = new Set(["rifle", "sniper", "pistol"]);
const MOVE_KEYS = ["KeyW", "KeyS", "KeyA", "KeyD", "ShiftLeft", "Space", "KeyC", "KeyR"];

function mulberry(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const navCache = new Map();

// plan: 평면도, spot: 걸어갈 자리 [x, y], look: 닿은 뒤 겨누는 자리 [x, y, z]
export function createPlayerScript({ plan, seed, spot, look }) {
  if (!navCache.has(plan)) navCache.set(plan, createNav(plan));
  const nav = navCache.get(plan);
  const rand = mulberry(seed);
  const between = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const jobs = []; // [틱, 할 일]
  let act = null; // { end, each }
  let path = null;
  let pathTick = -1e9;
  let wasDead = false;

  const at = (tick, fn) => jobs.push([tick, fn]);
  const key = (state, code, down) => inputKey(state, code, down);
  const hold = (state, tick, code, n) => {
    key(state, code, true);
    at(tick + n, (s) => key(s, code, false));
  };
  const button = (state, tick, b, n) => {
    inputButton(state, b, true);
    at(tick + n, (s) => inputButton(s, b, false));
  };
  // 마우스를 한 틱에 maxPx 픽셀까지 움직여 yaw, pitch 쪽으로
  const turn = (state, yaw, pitch, maxPx) => {
    const k = VIEW.mouseSensitivity * state.sensitivityScale;
    const dx = Math.max(-maxPx, Math.min(maxPx, -wrap(yaw - state.yaw) / k));
    const dy = pitch == null ? 0 : Math.max(-maxPx, Math.min(maxPx, -(pitch - state.pitch) / k));
    inputMouseMove(state, Math.round(dx), Math.round(dy));
  };
  const lookAngles = (p, [x, y, z]) => {
    const eyeZ = p.z + 1.6;
    return { yaw: Math.atan2(-(x - p.x), y - p.y), pitch: Math.atan2(z - eyeZ, Math.hypot(x - p.x, y - p.y)) };
  };
  // 겨눈 채로: 사람처럼 반동만큼 마우스를 거꾸로 당긴다 (쏘는 곳 = 시점 + 반동, sim/game.js 의 aimAngles)
  const aimAt = (a) => (s, t, g) => turn(s, a.yaw - g.recoil.yaw, a.pitch - g.recoil.pitch, 60);
  const releaseAll = (state) => {
    for (const c of MOVE_KEYS) key(state, c, false);
    inputButton(state, 0, false);
  };

  // 쏘기 전에 사람처럼: 총이 아니면 소총(1)이나 권총(2)을 꺼내고, 탄이 없으면 장전한다. 준비에 든 틱 수를 돌려준다
  const ready = (state, tick, game) => {
    const w = game.weapon;
    if (!GUNS.has(w.id)) {
      key(state, rand() < 0.7 ? "Digit1" : "Digit2", true);
      return 45;
    }
    if (w.ammo === 0) {
      hold(state, tick, "KeyR", 6);
      return 150;
    }
    return 0;
  };

  // 닿은 뒤 할 일 하나를 고른다. 돌려주는 것은 끝나는 틱과 틱마다 할 일
  function pick(state, tick, game) {
    const p = game.player;
    const r = rand();
    const aimNoise = () => ({ yaw: lookAngles(p, look).yaw + (rand() - 0.5) * 0.04, pitch: lookAngles(p, look).pitch + (rand() - 0.5) * 0.02 });
    if (r < 0.3) {
      // 겨누고 연사 (누른 채). 셋에 하나는 앉아서
      const t0 = tick + 20 + ready(state, tick, game);
      const n = between(20, 90);
      const a = aimNoise();
      if (rand() < 0.35) at(t0 - 6, (s, t) => hold(s, t, "KeyC", n + 12));
      at(t0, (s, t) => button(s, t, 0, n));
      return { end: t0 + n + 14, each: aimAt(a) };
    }
    if (r < 0.42) {
      // 끊어 쏘기
      const t0 = tick + 20 + ready(state, tick, game);
      const a = aimNoise();
      const n = between(3, 6);
      for (let i = 0; i < n; i++) at(t0 + i * 14, (s, t) => button(s, t, 0, 3));
      return { end: t0 + 4 + n * 14, each: aimAt(a) };
    }
    if (r < 0.46) {
      hold(state, tick, "KeyR", 6);
      return { end: tick + 30 };
    }
    if (r < 0.53) {
      hold(state, tick, "Space", 6);
      if (rand() < 0.5) hold(state, tick, rand() < 0.5 ? "KeyA" : "KeyD", 30);
      return { end: tick + 40 };
    }
    if (r < 0.6) {
      hold(state, tick, "KeyC", between(30, 120));
      if (rand() < 0.5) hold(state, tick, "KeyW", 40);
      return { end: tick + 40 };
    }
    if (r < 0.66) {
      // 옆으로, 앞뒤로 (Shift 로 천천히도)
      const n = between(20, 60);
      if (rand() < 0.4) hold(state, tick, "ShiftLeft", n);
      hold(state, tick, ["KeyA", "KeyD", "KeyW", "KeyS"][between(0, 3)], n);
      return { end: tick + n };
    }
    if (r < 0.73) {
      // 무기 바꾸기: 숫자키, 휠, G
      const w = rand();
      if (w < 0.6) key(state, `Digit${between(1, 4)}`, true);
      else if (w < 0.85) inputWheel(state, rand() < 0.5 ? 100 : -100);
      else key(state, "KeyG", true);
      return { end: tick + between(20, 50) };
    }
    if (r < 0.77) {
      // 확대 (저격총이 아니면 아무 일도 없다)
      if (rand() < 0.5) key(state, "Digit1", true);
      at(tick + 30, (s) => button(s, tick + 30, 2, 3));
      const a = aimNoise();
      at(tick + 50, (s, t) => button(s, t, 0, 3));
      return { end: tick + 90, each: (s) => turn(s, a.yaw, a.pitch, 20) };
    }
    if (r < 0.83) {
      // 칼: 휘두르기(왼쪽 누른 채)나 찌르기(오른쪽)
      key(state, "Digit3", true);
      at(tick + 30, (s, t) => button(s, t, rand() < 0.5 ? 0 : 2, between(3, 40)));
      return { end: tick + 90 };
    }
    if (r < 0.94) {
      // 수류탄: 4 로 꺼내고 G 로 0 ~ 2 번 넘기고 던진다. 반은 발밑에
      key(state, "Digit4", true);
      const g = between(0, 2);
      for (let i = 0; i < g; i++) at(tick + 30 + i * 25, (s) => key(s, "KeyG", true));
      const down = rand() < 0.5;
      const a = aimNoise();
      const t0 = tick + 90;
      at(t0, (s, t) => button(s, t, 0, 4));
      at(t0 + 70, (s) => key(s, "Digit1", true));
      return { end: t0 + 100, each: (s) => turn(s, a.yaw, down ? -1.3 : a.pitch + 0.15, 30) };
    }
    // 둘러보기
    const yaw = state.yaw + (rand() - 0.5) * 2.5;
    const pitch = (rand() - 0.5) * 0.6;
    return { end: tick + between(20, 50), each: (s) => turn(s, yaw, pitch, 12) };
  }

  return {
    // 틱마다 takeTickInput 바로 전에 부른다. game: 이 클라이언트가 돌리는 sim (자기 자리를 본다)
    beforeTick(state, game) {
      const tick = game.tick;
      if (!state.locked) inputLock(state, true);
      const due = [];
      for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i][0] <= tick) due.unshift(jobs.splice(i, 1)[0]);
      for (const [, fn] of due) fn(state, tick);
      const p = game.player;
      if (game.health.dead) {
        if (!wasDead) {
          releaseAll(state);
          jobs.length = 0;
          act = null;
          path = null;
        }
        wasDead = true;
        if (tick % 30 === 0) inputMouseMove(state, between(-40, 40), 0);
        return;
      }
      wasDead = false;
      if (act && tick >= act.end) act = null;
      if (!act && Math.hypot(spot[0] - p.x, spot[1] - p.y) > 4) {
        // 길을 따라 걷는다. 2초마다 길을 다시 찾는다 (밀리거나 걸렸을 때)
        if (!path || tick - pathTick > 120) {
          path = findPath(nav, [p.x, p.y], spot) ?? [spot];
          pathTick = tick;
        }
        while (path.length > 1 && Math.hypot(path[0][0] - p.x, path[0][1] - p.y) < 0.6) path.shift();
        const [wx, wy] = path[0];
        const yaw = Math.atan2(-(wx - p.x), wy - p.y);
        turn(state, yaw, 0, 25);
        key(state, "KeyW", Math.abs(wrap(yaw - state.yaw)) < 0.6);
        if (tick % 97 === 0) hold(state, tick, "Space", 5);
        return;
      }
      path = null;
      if (!act) {
        key(state, "KeyW", false);
        act = pick(state, tick, game);
      }
      act.each?.(state, tick, game);
    },
  };
}
