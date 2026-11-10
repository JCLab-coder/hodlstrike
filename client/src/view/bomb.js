// 폭탄의 겉모습과 소리 (기획서 4-2). 서버의 round 소식(폭탄 주인, 설치하는 중, 설치된 자리, 해체하는 중)을 그리기만 한다. 판정은 서버.
//  - 설치된 폭탄을 그 자리 바닥에 그린다 (assets/bomb_v1.glb, blender/bomb_v1.py). 빨간 등(bomb_led)이 똑딱임마다 깜빡인다
//  - 설치 중: 설치하는 사람 자리에서 KEY_EVERY 초마다 숫자판 버튼 소리
//  - 똑딱임: 폭탄 자리에서 1초마다, 터지기 FAST_FROM 초 전부터 간격이 FAST_START 에서 FAST_END 로 고르게 준다 (beepInterval)
//  - 해체 중: 해체하는 사람 자리에서 DEFUSE_EVERY 초마다 딸깍
//  - 폭발: 라운드가 폭발로 갈린 소식을 받은 때 onExplode(폭탄 자리)
// 시각은 방 시각(틱)으로 센다: 받은 snap 의 방 시각에서 실제 시간만큼 나아간 값 (online.roomNow). 규칙은 서버의 틱이 정하고 여기는 소리의 때만.
//  - 떨어진 폭탄 (4-3): 공격팀만 그 자리를 받는다. 바닥에 옆으로 누인 폭탄을 그리고 '폭탄 떨어짐' 글자를 띄운다 (#bomb-note)
// 배포 빌드의 하네스가 읽는 기록 (사람에게는 보이지 않는다, harness/bomblive.mjs, droplive.mjs): data-bomb (설치된 방 시각:x:y:z, 그린 자리),
// data-bomb-beeps (똑딱임 수:마지막 방 시각), data-bomb-dropped (떨어진 방 시각:x:y:z, 그린 자리. 없으면 지운다)

import * as THREE from "three";

import { ticks } from "../config.js";
import { BOMB } from "../../../shared/rules.js";

export const BOMB_SOUND = { slow: 1.0, fastFrom: 10, fastStart: 0.3, fastEnd: 0.15, keyEvery: 0.4, defuseEvery: 0.25, ledSeconds: 0.12 };

// 다음 똑딱임까지 간격 (초). left: 터지기까지 남은 초
export function beepInterval(left) {
  const S = BOMB_SOUND;
  if (left > S.fastFrom) return S.slow;
  return S.fastEnd + (S.fastStart - S.fastEnd) * (Math.max(0, left) / S.fastFrom);
}

const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);

// positionOf(id): 그 사람의 지금 자리 [x, y, z] (나는 내 판, 다른 사람은 받은 가장 새 자리). sounds: audio.js 의 sounds
// load(): 폭탄 glb 를 불러오는 약속
export function createBombView({ scene, load, sounds, positionOf, onExplode }) {
  let model = null;
  let loading = null;
  let led = null;
  const st = { shownAt: null, nextBeep: null, nextKey: null, nextClick: null, beeps: 0, ledUntil: 0, explodedRound: null, round: null };
  const ensure = () => {
    loading ??= load().then((g) => {
      model = g.scene;
      model.name = "bomb";
      model.visible = false;
      model.traverse((o) => {
        if (o.isMesh && [o.material].flat().some((m) => m.name === "bomb_led")) led = [o.material].flat().find((m) => m.name === "bomb_led");
      });
      scene.add(model);
    });
    return loading;
  };

  return {
    // 폭탄전 방에 들어오면 미리 받는다 (첫 로딩에 들지 않는다)
    prepare: ensure,
    // 새 round 소식
    onRound(r) {
      st.round = r;
      const note = document.getElementById("bomb-note");
      // 준비와 싸움 동안만 (라운드의 끝과 판 끝에는 숨긴다)
      if (note) note.hidden = !(r.bomb?.dropped && (r.phase === "prep" || r.phase === "fight"));
      if (r.planted == null) (st.nextBeep = null), (st.shownAt = null);
      if (r.result?.reason === "exploded" && st.explodedRound !== r.round && r.bomb?.at) {
        st.explodedRound = r.round;
        onExplode?.(r.bomb.at);
      }
      ensure();
    },
    // 화면 한 장마다. roomNow: 지금 방 시각 (틱, 소수)
    frame(roomNow, nowMs) {
      const r = st.round;
      const b = r?.bomb;
      const planted = r && r.planted != null && b?.at && !(r.result?.reason === "exploded" || r.result?.reason === "defused");
      const ticking = planted && r.phase === "fight" && !r.result;
      // 그리기
      const dropped = r && r.planted == null && r.phase !== "end" ? b?.dropped : null;
      if (model) {
        model.visible = !!(r && r.planted != null && b?.at && r.result?.reason !== "exploded") || !!dropped;
        if (dropped) {
          // 떨어진 폭탄은 옆으로 누인다 (설치된 폭탄과 다르게 보이게)
          model.position.copy(toThree(dropped.at));
          model.rotation.set(0, 0.6, Math.PI / 2);
          model.position.y += 0.1;
        } else {
          model.rotation.set(0, 0, 0);
          if (model.visible) model.position.copy(toThree(b.at));
        }
        if (led) led.emissiveIntensity = nowMs < st.ledUntil ? 6 : 0.4;
      }
      const dropKey = dropped && model?.visible ? `${dropped.since}:${dropped.at.map((v) => v.toFixed(3)).join(":")}` : null;
      if (dropKey !== (document.body.dataset.bombDropped ?? null)) {
        if (dropKey) document.body.dataset.bombDropped = dropKey;
        else delete document.body.dataset.bombDropped;
      }
      if (planted && st.shownAt !== r.planted && model?.visible) {
        st.shownAt = r.planted;
        document.body.dataset.bomb = `${r.planted}:${b.at.map((v) => v.toFixed(3)).join(":")}`;
      }
      if (roomNow == null) return;
      // 똑딱임
      if (ticking) {
        const explodeAt = r.planted + ticks(BOMB.bombSeconds);
        st.nextBeep ??= r.planted;
        // 늦게 들어와 밀린 똑딱임은 몰아 내지 않는다
        if (st.nextBeep < roomNow - 30) st.nextBeep = roomNow;
        while (roomNow >= st.nextBeep && st.nextBeep < explodeAt) {
          sounds.bombBeep(b.at);
          st.beeps += 1;
          st.ledUntil = nowMs + BOMB_SOUND.ledSeconds * 1000;
          document.body.dataset.bombBeeps = `${st.beeps}:${st.nextBeep.toFixed(1)}`;
          st.nextBeep += beepInterval((explodeAt - st.nextBeep) / 60) * 60;
        }
      } else st.nextBeep = null;
      // 설치 중의 숫자판 버튼, 해체 중의 딸깍 (그 사람 자리에서)
      const every = (kind, key, sec, play) => {
        const who = r && r.phase === "fight" && !r.result ? b?.[kind] : null;
        if (!who) return void (st[key] = null);
        st[key] ??= who.since;
        if (st[key] < roomNow - 30) st[key] = roomNow;
        while (roomNow >= st[key]) {
          const at = positionOf(who.id);
          if (at) play(at);
          st[key] += sec * 60;
        }
      };
      every("planting", "nextKey", BOMB_SOUND.keyEvery, (at) => sounds.bombKey(at));
      every("defusing", "nextClick", BOMB_SOUND.defuseEvery, (at) => sounds.bombDefuse(at));
    },
  };
}
