// 크롬의 손 (기획서 4-9 에서 seoulbomb.mjs 안에 만들었고, 5-12 의 seoulopen.mjs 도 쓰도록 2026-11-22 이 파일로 옮김, docs/하네스.md 51.9, 60장).
// 배포 빌드 실제 크롬 창 하나를 사람처럼 부린다: data-cam 의 자리와 시선으로 마우스를 돌리고 W 를 누르고, 상대가 보이면 겨눠 쏜다.
// 역할은 roleFn (기본은 bombplay.mjs 의 라운드 대본 roleOf, 5-12 는 대본 없는 freeRole) 이 정한다.

import { VIEWPORT } from "./lib.mjs";
import { aimAt, near, roleOf, steer, targetOf } from "./bombplay.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SENS = 0.0022;

export const FRAME_PROBE = `(() => {
  let last = 0; window.__frames = [];
  const f = (t) => { if (last) window.__frames.push(t - last); last = t; requestAnimationFrame(f); };
  requestAnimationFrame(f);
  window.__takeFrames = () => { const a = window.__frames; window.__frames = []; return a; };
})();`;
// 연결마다의 기록 (2026-11-19 5-8 에서 더함: '크롬이 웹소켓을 다시 연 수' 가 처음으로 2 가 된 판의 근거를 남기려고). 연 때, 주소 꼴
// (호스트는 가린다), 처음 보낸 메시지의 종류, 닫힌 때와 코드와 까닭과 깨끗이 닫혔는가. 창이 닫히기 전에 하네스가 읽는다
export function sockTrace() {
  const list = (window.__socks = []);
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(url, ...rest) {
      super(url, ...rest);
      const u = new URL(String(url), location.href);
      const rec = { opened: Date.now(), url: `${u.protocol}//<호스트>${u.pathname}`, first: null, sent: 0, got: 0, closed: null, code: null, reason: null, clean: null, by: null };
      list.push(rec);
      const send = this.send.bind(this);
      this.send = (d) => {
        rec.sent += 1;
        if (rec.first === null) {
          try {
            rec.first = JSON.parse(d).t ?? "?";
          } catch {
            rec.first = "글자 아님";
          }
        }
        return send(d);
      };
      const close = this.close.bind(this);
      this.close = (...a) => ((rec.by = rec.by ?? "페이지가 닫음"), close(...a));
      this.addEventListener("message", () => (rec.got += 1));
      this.addEventListener("close", (e) => Object.assign(rec, { closed: Date.now(), code: e.code, reason: e.reason, clean: e.wasClean, by: rec.by ?? "서버나 망" }));
    }
  };
}

export function trace() {
  const tr = (window.__sb = { r: null, players: [], others: [], me: null, team: null, ends: [], result: null, rounds: [] });
  const Orig = window.WebSocket;
  window.WebSocket = class extends Orig {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.t === "welcome") (tr.me = m.id), (tr.team = m.team), (tr.room = m.room), m.round && (tr.r = m.round);
          else if (m.t === "round") (tr.r = m), tr.rounds.push({ round: m.round, phase: m.phase, t: performance.now() });
          else if (m.t === "roster") tr.players = m.players;
          else if (m.t === "snap") tr.others = m.others ?? [];
        } catch {}
      });
    }
  };
  const start = () => {
    const box = document.getElementById("round-end");
    const res = document.getElementById("result");
    const note = () => {
      if (box && !box.hidden) tr.ends.push({ round: document.getElementById("rb-round")?.textContent, winner: document.getElementById("round-end-winner")?.textContent, reason: document.getElementById("round-end-reason")?.textContent });
      if (res && !res.hidden) tr.result = { winner: document.getElementById("result-winner")?.textContent, score: document.getElementById("result-score")?.textContent };
    };
    if (box) new MutationObserver(note).observe(box, { attributes: true, attributeFilter: ["hidden"], subtree: true, childList: true, characterData: true });
    if (res) new MutationObserver(note).observe(res, { attributes: true, attributeFilter: ["hidden"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}
export const CHROME = {}; // 크롬 손의 라운드마다: 싸움이 열린 때부터 자기 자리에 닿기까지(초), 걸림, 쏜 수
export async function chromeHand(page, name, until, frames, stop, roleFn = roleOf) {
  const mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
  // 크롬 손은 80ms 남짓마다 한 번 고치므로 가짜보다 넓게 닿고 (0.5m) 일찍 Shift 로 걷는다 (2m). 처음 판은 0.25m 에 Shift 없이 달려 지나쳤다
  // 돌아오기를 되풀이해, 이 맥의 판에서 A 가 12라운드 가운데 6, B 가 3라운드만 자리에 닿았다 (2026-11-10)
  const st = { path: null, pathGoal: null, walkFrom: 2 };
  let shiftDown = false;
  const setShift = async (on) => {
    if (on === shiftDown) return;
    shiftDown = on;
    on ? await page.keyboard.down("ShiftLeft") : await page.keyboard.up("ShiftLeft");
  };
  const per = (CHROME[name] = {});
  const cur = (r) => (per[r.round] ??= { fightAt: null, arrived: null, stucks0: st.stucks ?? 0, shots: 0, dead: null });
  let wDown = false;
  let lastShot = 0;
  let picked = false;
  let tabbed = 0;
  const relock = async () => {
    await page.keyboard.press("Escape");
    await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 }).catch(() => {});
    mouse.x = VIEWPORT.width / 2;
    mouse.y = VIEWPORT.height / 2;
  };
  const look = async (dyaw, dpitch) => {
    let dx = Math.max(-220, Math.min(220, -dyaw / SENS));
    let dy = Math.max(-120, Math.min(120, -dpitch / SENS));
    if (mouse.x + dx < 30 || mouse.x + dx > VIEWPORT.width - 30 || mouse.y + dy < 120 || mouse.y + dy > VIEWPORT.height - 120) await relock();
    for (let k = 1; k <= 3; k++) await page.mouse.move(mouse.x + (dx * k) / 3, mouse.y + (dy * k) / 3);
    mouse.x += dx;
    mouse.y += dy;
  };
  // E (설치): 대본 없는 판에서 크롬이 폭탄을 들었으면 설치 자리에 닿은 뒤 누르고 있는다 (5-12. 4-9 의 대본에서는 가짜 0 이 들었다)
  let eDown = false;
  const setE = async (on) => {
    if (on === eDown) return;
    eDown = on;
    on ? await page.keyboard.down("KeyE") : await page.keyboard.up("KeyE");
  };
  const setW = async (on) => {
    if (on === wDown) return;
    wDown = on;
    on ? await page.keyboard.down("KeyW") : await page.keyboard.up("KeyW");
  };
  let n = 0;
  while (Date.now() < until && !stop.done) {
    const s = await page.evaluate(() => ({ cam: document.body.dataset.cam, tr: { r: window.__sb.r, players: window.__sb.players, others: window.__sb.others, me: window.__sb.me, team: window.__sb.team }, locked: !!document.pointerLockElement, spectating: !!document.body.dataset.spectate, ammo: document.getElementById("ammo")?.textContent, picking: !document.getElementById("pick")?.hidden }));
    if (++n % 50 === 0) frames.push(...(await page.evaluate(() => window.__takeFrames())));
    const r = s.tr.r;
    if (!s.cam || !r) {
      await wait(100);
      continue;
    }
    if (!s.locked && !s.picking) await relock();
    const [, x, y, z, yaw, pitch] = s.cam.split(":").map(Number);
    // 라운드가 바뀌면 길을 지운다 (시작 자리로 돌아갔다. 처음 판은 지난 라운드 끝에 점 하나만 남은 길을 목표가 같다고 그대로 써,
    // 시작 자리에서 목표로 곧게 달려 담에 막혔다. 2026-11-10 이 맥의 판, 크롬의 0.5초 자취)
    const key = `${r.round}:${r.phase === "prep" ? "p" : "f"}`;
    if (st.roundKey !== key) (st.roundKey = key), (st.path = null), (st.mark = null), (st.unstickUntil = 0);
    // 1라운드 준비: 무기 고르기를 열어 참매를 고른다 (사람처럼)
    if (r.phase === "prep" && !picked && r.round === 1) {
      picked = true;
      await page.keyboard.press("KeyB");
      await wait(400);
      const btn = await page.$('#pick button[data-weapon="rifle"]');
      if (btn) await btn.click();
      await wait(400);
      continue;
    }
    // 라운드 끝에 가끔 Tab
    if (r.phase === "end" && tabbed !== r.round && r.round % 3 === 0) {
      tabbed = r.round;
      await page.keyboard.down("Tab");
      await wait(900);
      await page.keyboard.up("Tab");
    }
    const players = s.tr.players;
    const others = s.tr.others.map((a) => ({ id: a[0], team: a[1] ? "tiger" : "wolf", x: a[2], y: a[3], z: a[4], dead: !!(a[8] & 1) }));
    const role = s.spectating ? null : roleFn({ id: s.tr.me, team: s.tr.team }, r, players);
    if (r.phase === "fight") {
      const c = cur(r);
      c.fightAt ??= Date.now();
      if (s.spectating && c.dead == null) c.dead = +((Date.now() - c.fightAt) / 1000).toFixed(1);
      c.stucks = (st.stucks ?? 0) - c.stucks0;
      c.trail ??= [];
      const tt = +((Date.now() - c.fightAt) / 1000).toFixed(1);
      if (!c.trail.length || tt - c.trail.at(-1)[0] >= 0.5) c.trail.push([tt, +Number(s.cam.split(":")[1]).toFixed(2), +Number(s.cam.split(":")[2]).toFixed(2), wDown ? 1 : 0, shiftDown ? 1 : 0, st.path?.length ?? -1]);
    }
    if (!role) {
      await setW(false);
      await setE(false);
      await wait(100);
      continue;
    }
    const pos = [x, y];
    const eye = [x, y, z];
    // 탄이 비면 R (사람처럼)
    if (s.ammo === "0" && Date.now() - (st.reloadAt ?? 0) > 2500) {
      st.reloadAt = Date.now();
      await page.keyboard.press("KeyR");
    }
    if (role.shoot) {
      const { target } = targetOf(s.tr.team, players, others, eye);
      // 자기 줄에 닿은 뒤에만 서서 쏜다 (골목과 어귀를 막지 않게, 가짜와 같다)
      // 대본 없는 판 (freeRole, 5-12) 은 보이면 바로 서서 쏜다 (shootAny)
      if (target && (role.shootAny || near(pos, role.goal, 1.0))) {
        await setW(false);
        await setE(false);
        const a = aimAt(eye, target);
        const dyaw = ((a.yaw - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        const dp = a.pitch - pitch;
        if (Math.abs(dyaw) > 0.02 || Math.abs(dp) > 0.03) await look(dyaw, dp);
        else if (Date.now() - lastShot > 220) {
          lastShot = Date.now();
          cur(r).shots += 1;
          await page.mouse.down();
          await wait(30);
          await page.mouse.up();
        }
        await wait(30);
        continue;
      }
    }
    const step = steer(st, pos, role.goal, Date.now() / 1000, 0.5);
    if (step) await setE(false);
    await setShift(!!step?.walk);
    if (step?.back) {
      await setW(false);
      const side = step.side === "left" ? "KeyA" : "KeyD";
      await page.keyboard.down("KeyS");
      await page.keyboard.down(side);
      await page.keyboard.press("Space");
      await wait(450);
      await page.keyboard.up(side);
      await page.keyboard.up("KeyS");
      continue;
    }
    if (step) {
      const dyaw = ((step.yaw - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      if (Math.abs(dyaw) > 0.08) await look(dyaw, -pitch);
      await setW(Math.abs(dyaw) < 0.6);
    } else {
      await setShift(false);
      const c = cur(r);
      if (c.arrived == null && c.fightAt) c.arrived = +((Date.now() - c.fightAt) / 1000).toFixed(1);
      await setW(false);
      const dyaw = ((role.face - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      if (Math.abs(dyaw) > 0.1) await look(dyaw, -pitch);
      else if (role.use) await setE(true);
    }
    await wait(30);
  }
  await setW(false);
  await setE(false);
  await setShift(false);
  frames.push(...(await page.evaluate(() => window.__takeFrames())));
}

