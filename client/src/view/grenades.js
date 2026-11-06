// 던진 수류탄과 그 효과의 겉모습: 날아가는 수류탄, 폭발 불덩이와 그 뒤에 남는 연기, 섬광 번쩍임, 연막 구름.
// 판정에는 관여하지 않는다. 수류탄 자리와 연막 구름의 크기, 짙기는 sim(sim/grenade.js)이 정하고 여기서는 따라 그린다.
// 폭발의 불덩이와 남는 연기는 view/blastfx.js 가 게임 시계로 계산하고 여기서는 미리 만들어 둔 그림에 얹어 그린다
// (화면 흔들림과 둘레가 밝아지는 것은 main.js 가 같은 계산에서 가져다 쓴다). 모두 게임 시계의 틱으로 움직인다.
// three.js 좌표는 평면도 (x, y, z) 를 (x, z, -y) 로 옮긴 것이다.

import * as THREE from "three";
import { BLAST } from "../config.js";
import { smokeState } from "../sim/grenade.js";
import { firePieces, nearFade, smokePuffs } from "./blastfx.js";

const FLASH_TICKS = 6; // 섬광 번쩍임이 보이는 틱 수
const SMOKE_PUFFS = 72; // 연기 구름 하나를 이루는 판 수

const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);

// 캔버스에 그린 부드러운 둥근 점 (가운데가 짙고 가장자리로 옅어진다)
function softTexture(inner, outer) {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.55, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// 불덩이 조각 그림: 가운데가 노랗게 밝고 둘레로 주황, 붉은 밤색으로 식는 울퉁불퉁한 덩이 (캔버스에 그린다, 첫 로딩 0바이트).
// 처음에는 부드러운 둥근 점을 더하기로 섞었는데, 볕 받은 모래 바닥 위에서는 가운데가 바닥과 같이 하얗게 날아가
// 15m 에서 불덩이가 '빛나는 고리' 로 보였다 (2026-11-06 배포 빌드 영상). 그래서 덮어 칠하고(더하지 않고) 색을 짙게 둔다
function fireTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const lobe = (x, y, r, a) => {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(255, 236, 170, ${a})`);
    grad.addColorStop(0.35, `rgba(255, 168, 52, ${a * 0.92})`);
    grad.addColorStop(0.7, `rgba(206, 78, 16, ${a * 0.55})`);
    grad.addColorStop(1, "rgba(110, 34, 8, 0)");
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  };
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.5;
    lobe(64 + Math.cos(a) * 24, 64 + Math.sin(a) * 24, 30 + (i % 2) * 6, 0.85);
  }
  lobe(64, 64, 44, 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// 연기 판의 자리는 연기 id 로 정해지는 난수로 뿌린다 (같은 연기는 매번 같은 모양)
function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// models: { 무기 id: 1인칭에 쓰는 것과 같은 수류탄 모양(glb 장면) }
export function createGrenadeViews(scene, models) {
  const flying = new Map(); // 수류탄 id → 모양
  const blasts = []; // { mesh, tick, kind }
  const clouds = new Map(); // 연기 id → { group, puffs }

  const smokeTex = softTexture("rgba(205, 205, 200, 1)", "rgba(205, 205, 200, 0)");
  const fireTex = fireTexture();
  const whiteTex = softTexture("rgba(255, 255, 255, 1)", "rgba(255, 255, 255, 0)");

  // 섬광 번쩍임: 미리 만들어 숨겨 두고 돌려 쓴다. 터질 때마다 새 스프라이트와 재질을 만들면 처음 터지는 장이
  // 무거웠다 (2026-10-11 편 마무리의 배포 빌드 판, CPU 4배 느리게 하면 첫 폭발 장 50.1ms). 숨겨 둔 것도 불러올 때 한 번 그린다
  const BLAST_POOL = 4;
  const pool = { flash: [] };
  for (let i = 0; i < BLAST_POOL; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: whiteTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    s.visible = false;
    scene.add(s);
    pool.flash.push(s);
  }

  // 폭발의 불덩이 조각과 그 뒤에 남는 연기: 동시에 보일 수 있는 수만큼 미리 만들어 돌려 쓴다 (그리는 물체 수가 늘지 않는다).
  // 불덩이는 짙은 색을 덮어 칠하고(톤 매핑 없이 밝게), 연기는 흙먼지 색을 곱해 옅게 그린다
  const firePool = Array.from({ length: BLAST.fire.max * BLAST.fire.pieces }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: fireTex, transparent: true, depthWrite: false, toneMapped: false }));
    s.visible = false;
    scene.add(s);
    return s;
  });
  const blastSmokePool = Array.from({ length: BLAST.smoke.max * BLAST.smoke.puffs }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, color: BLAST.smoke.color, transparent: true, depthWrite: false, opacity: 0 }));
    s.visible = false;
    scene.add(s);
    return s;
  });

  function cloneModel(type) {
    const m = models[type].clone(true);
    m.position.set(0, 0, 0);
    m.traverse((o) => {
      if (o.isMesh) o.castShadow = true;
    });
    return m;
  }

  return {
    // 쓰기 전에는 장면에 붙지 않는 그림과 날아가는 수류탄 모양 (불러올 때 미리 올리고 그린다, main.js 의 warmUpShaders)
    textures: [smokeTex, fireTex, whiteTex],
    warmModels: () => Object.keys(models).map(cloneModel),

    // sim 이 낸 'burst' 일 가운데 섬광탄만: 흰 번쩍임. 폭발(frag)은 main.js 가 view/blastfx.js 에 넘긴다
    // (눈에서 터진 자리까지의 거리와 보이는지를 알아야 흔들림과 밝아짐을 정할 수 있다)
    onBurst(ev, tick) {
      if (ev.weapon !== "flash") return;
      // 쉬는 것을 고르고, 다 쓰고 있으면 가장 오래된 것을 다시 쓴다
      const s = pool[ev.weapon].find((m) => !m.visible) ?? blasts.find((b) => b.kind === ev.weapon).mesh;
      const old = blasts.findIndex((b) => b.mesh === s);
      if (old >= 0) blasts.splice(old, 1);
      s.position.copy(toThree(ev.at)).add(new THREE.Vector3(0, 0.3, 0));
      s.visible = true;
      blasts.push({ mesh: s, tick, kind: ev.weapon });
    },

    // 매 화면마다. tick 은 소수점이 있는 게임 시계, game 은 sim 의 게임 상태, blastFx 는 폭발 겉모습 상태(view/blastfx.js).
    update(tick, game, blastFx, eye) {
      // 날아가는 수류탄: 새로 생긴 것은 만들고, 터진 것은 치운다. 날아가는 동안 굴러 돈다.
      const alive = new Set();
      for (const gr of game.grenades) {
        alive.add(gr.id);
        let m = flying.get(gr.id);
        if (!m) {
          m = cloneModel(gr.type);
          scene.add(m);
          flying.set(gr.id, m);
        }
        m.position.copy(toThree([gr.x, gr.y, gr.z]));
        if (!gr.resting) m.rotation.set((tick - gr.thrownTick) * 0.35, 0, (tick - gr.thrownTick) * 0.2);
      }
      for (const [id, m] of flying) {
        if (alive.has(id)) continue;
        scene.remove(m);
        flying.delete(id);
      }

      // 섬광 번쩍임: 짧게 커지며 옅어진다
      for (const b of [...blasts]) {
        const age = tick - b.tick;
        if (age >= FLASH_TICKS) {
          b.mesh.visible = false;
          blasts.splice(blasts.indexOf(b), 1);
          continue;
        }
        const p = Math.max(0, age) / FLASH_TICKS;
        b.mesh.scale.setScalar(3 * (0.4 + p));
        b.mesh.material.opacity = 1 - p * p;
      }

      // 폭발의 불덩이 조각과 남는 연기 (view/blastfx.js 가 틱으로 계산한 것을 그대로 얹는다).
      // eye 는 카메라 자리(three 좌표): 눈에 가까운 조각은 옅게 그린다 (blastfx.js 의 nearFade)
      const fade = (s, size) => (eye ? nearFade(s.position.distanceTo(eye), size) : 1);
      let nf = 0;
      for (const f of blastFx ? firePieces(blastFx, tick) : []) {
        if (nf >= firePool.length) break;
        const s = firePool[nf++];
        s.visible = true;
        s.position.copy(toThree(f.pos));
        s.scale.setScalar(f.size);
        s.material.opacity = f.opacity * fade(s, f.size);
      }
      for (let i = nf; i < firePool.length; i++) firePool[i].visible = false;
      let ns = 0;
      for (const q of blastFx ? smokePuffs(blastFx, tick) : []) {
        if (ns >= blastSmokePool.length) break;
        const s = blastSmokePool[ns++];
        s.visible = true;
        s.position.copy(toThree(q.pos));
        s.scale.setScalar(q.size);
        s.material.opacity = q.opacity * fade(s, q.size);
        s.material.rotation = q.rot;
      }
      for (let i = ns; i < blastSmokePool.length; i++) blastSmokePool[i].visible = false;

      // 연기 구름: sim 의 연기 공(반지름, 짙기)을 따라 판들을 키우고 옅게 한다
      const live = new Set();
      for (const sm of game.smokes) {
        live.add(sm.id);
        let c = clouds.get(sm.id);
        if (!c) {
          const group = new THREE.Group();
          group.position.copy(toThree(sm.at));
          const rnd = seeded(sm.id * 7919);
          const puffs = [];
          for (let i = 0; i < SMOKE_PUFFS; i++) {
            // 공 안에 고르게: 방향은 아무 쪽, 거리는 세제곱근으로. sim 의 연기 공(smokeBlocks)이 가리는 곳을
            // 화면에서도 가리도록 판 가운데를 반지름의 0.85 까지, 판 크기는 반지름만큼 둬서 공 끝까지 덮는다.
            const u = rnd() * 2 - 1;
            const a = rnd() * Math.PI * 2;
            const r = Math.cbrt(rnd()) * 0.85;
            const dir = new THREE.Vector3(Math.sqrt(1 - u * u) * Math.cos(a), u, Math.sqrt(1 - u * u) * Math.sin(a));
            const mat = new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false, color: new THREE.Color().setHSL(0.1, 0.03, 0.62 + rnd() * 0.15) });
            mat.rotation = rnd() * Math.PI * 2;
            const s = new THREE.Sprite(mat);
            group.add(s);
            puffs.push({ s, at: dir.multiplyScalar(r), size: 0.8 + rnd() * 0.5 });
          }
          scene.add(group);
          c = { group, puffs };
          clouds.set(sm.id, c);
        }
        const { radius, density } = smokeState(sm, Math.floor(tick));
        for (const p of c.puffs) {
          p.s.position.copy(p.at).multiplyScalar(radius);
          p.s.scale.setScalar(radius * p.size);
          p.s.material.opacity = 0.85 * density;
        }
      }
      for (const [id, c] of clouds) {
        if (live.has(id)) continue;
        scene.remove(c.group);
        for (const p of c.puffs) p.s.material.dispose();
        clouds.delete(id);
      }
    },

    // 하네스가 읽는 것: 지금 그린 불덩이 조각과 폭발 연기 덩이 수, 미리 만들어 둔 수
    debug() {
      return {
        fire: firePool.filter((s) => s.visible).length,
        smoke: blastSmokePool.filter((s) => s.visible).length,
        flash: pool.flash.filter((s) => s.visible).length,
        pool: { fire: firePool.length, smoke: blastSmokePool.length },
      };
    },
  };
}
