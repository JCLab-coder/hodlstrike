// 던진 수류탄과 그 효과의 겉모습: 날아가는 수류탄, 폭발 불덩이와 그 뒤에 남는 연기, 섬광 번쩍임, 연막 구름.
// 판정에는 관여하지 않는다. 수류탄 자리와 연막 구름의 크기, 짙기는 sim(sim/grenade.js)이 정하고 여기서는 따라 그린다.
// 폭발의 불덩이와 남는 연기는 view/blastfx.js 가 게임 시계로 계산하고 여기서는 미리 만들어 둔 그림에 얹어 그린다
// (화면 흔들림과 둘레가 밝아지는 것은 main.js 가 같은 계산에서 가져다 쓴다). 모두 게임 시계의 틱으로 움직인다.
// three.js 좌표는 평면도 (x, y, z) 를 (x, z, -y) 로 옮긴 것이다.

import * as THREE from "three";
import { BLAST } from "../config.js";
import { smokeState } from "../../../shared/sim/grenade.js";
import { firePieces, nearFade, smokePuffs } from "./blastfx.js";
import { createPuffBatch } from "./puffbatch.js";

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
    grad.addColorStop(0.7, `rgba(206, 78, 16, ${a * 0.75})`); // 바깥 주황 띠 (알파를 미리 곱해 그리면서 검은 테가 빠져 얇아졌다, 2026-11-07)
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

// 폭발 연기 덩이 그림: 작은 덩이 수십 개를 흩어 그린 구름 결 (캔버스, 첫 로딩 0바이트). 색은 덩이마다 재질 색을 곱한다.
// 가장자리가 고르지 않고 안쪽에 짙고 옅은 결이 있다. 처음에는 둥근 덩이 일곱을 겹친 그림이라 11.8m 에서 가장자리가 고른
// 크림색 공(풍선)으로 보였다 (2026-11-07 배포 빌드 장면). seed 가 다른 그림을 둘 만들어 번갈아 쓴다
function puffTexture(seed) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const rnd = seeded(seed);
  for (let i = 0; i < 46; i++) {
    const a = rnd() * Math.PI * 2;
    const d = Math.sqrt(rnd()) * 40;
    const x = 64 + Math.cos(a) * d;
    const y = 64 + Math.sin(a) * d * 0.85;
    const r = 9 + rnd() * 16;
    const v = Math.round(185 + rnd() * 60); // 결: 조금씩 다른 밝기
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${v}, ${v}, ${v - 4}, ${0.4 + rnd() * 0.25})`);
    grad.addColorStop(1, `rgba(${v}, ${v}, ${v - 4}, 0)`);
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  // 판 가장자리로 갈수록 모두 지운다 (판의 네모 모서리가 보이지 않게)
  g.globalCompositeOperation = "destination-in";
  const edge = g.createRadialGradient(64, 64, 0, 64, 64, 62);
  edge.addColorStop(0, "rgba(0, 0, 0, 1)");
  edge.addColorStop(0.55, "rgba(0, 0, 0, 0.9)");
  edge.addColorStop(1, "rgba(0, 0, 0, 0)");
  g.fillStyle = edge;
  g.fillRect(0, 0, 128, 128);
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
  const puffTex = [puffTexture(11), puffTexture(29)];
  // 덩이마다 색: 흙먼지는 밝은 흙빛에서 중간 흙빛까지, 그을음은 짙은 빛에서 조금 밝은 빛까지 (tone 0~1 로 섞는다)
  const dustColors = BLAST.smoke.dustColor.map((c) => new THREE.Color(c));
  const sootColors = BLAST.smoke.sootColor.map((c) => new THREE.Color(c));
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

  // 폭발의 불덩이 조각과 그 뒤에 남는 연기: 각각 한 번의 그리기 호출로 그린다 (view/puffbatch.js, 동시에 보일 수 있는 수만큼).
  // 불덩이는 짙은 색을 덮어 칠하고(톤 매핑 없이 밝게), 연기는 덩이마다 흙먼지나 그을음 색을 곱해 그린다.
  // 연기도 톤 매핑을 거치지 않는다: 거치면 정한 색이 어두워져 볕 받은 모래와 같은 빛으로 묻혔다 (2026-11-07)
  // 불덩이는 연기보다 나중에(위에) 그린다: 카메라 쪽으로 당긴 연기가 불덩이를 덮어 11.8m 에서 작아졌다 (2026-11-07)
  const fireBatch = createPuffBatch(fireTex, BLAST.fire.max * BLAST.fire.pieces, 2);
  const smokeBatch = createPuffBatch(puffTex[0], BLAST.smoke.max * (BLAST.smoke.dust + BLAST.smoke.soot), 1);
  const smokeBatch2 = createPuffBatch(puffTex[1], BLAST.smoke.max * (BLAST.smoke.dust + BLAST.smoke.soot), 1);
  scene.add(fireBatch.mesh, smokeBatch.mesh, smokeBatch2.mesh);
  const white = new THREE.Color(1, 1, 1);
  const drawn = { fire: 0, smoke: 0 };
  const look = new THREE.Vector3(); // 카메라가 보는 방향 (update 마다)
  const depthOf = new THREE.Vector3();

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
    textures: [smokeTex, fireTex, ...puffTex, whiteTex],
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
    // others: 남이 던진 수류탄 (5-5, 규약 판 15. net/online.js 가 이어 그리는 시각에 맞춘 자리) [{ id, type, x, y, z, resting, thrownTick }]
    update(tick, game, blastFx, camera, others = []) {
      // 날아가는 수류탄: 새로 생긴 것은 만들고, 터진 것은 치운다. 날아가는 동안 굴러 돈다.
      const alive = new Set();
      for (const gr of others.length ? [...game.grenades, ...others] : game.grenades) {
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
      // camera: 보는 방향으로 눈앞에 붙은 조각은 옅게 그린다 (blastfx.js 의 nearFade, 깊이는 보는 방향으로 잰 거리)
      const eye = camera?.position ?? null;
      if (camera) camera.getWorldDirection(look);
      const fade = (pos, size) => (eye ? nearFade(look.dot(depthOf.subVectors(pos, eye)), size) : 1);
      const fires = (blastFx ? firePieces(blastFx, tick) : []).map((f) => {
        const pos = toThree(f.pos);
        return { pos, size: f.size, rot: 0, color: white, alpha: f.opacity * fade(pos, f.size) };
      });
      drawn.fire = fireBatch.draw(fires, eye);
      // 연기 덩이: 그림 둘을 번갈아 쓴다 (덩이 순서로 나눈다)
      const puffs = [[], []];
      (blastFx ? smokePuffs(blastFx, tick) : []).forEach((q, i) => {
        const pos = toThree(q.pos);
        // 판을 카메라 쪽으로 당긴다: 덩이 바로 뒤의 담이나 바닥이 판을 반듯하게 자르지 않게 (가까이 붙은 것은 nearFade 가 옅게 한다)
        if (eye) {
          const back = pos.distanceTo(eye);
          if (back > 1e-3) pos.lerp(eye, Math.min(BLAST.smoke.toward * q.size, back * 0.5) / back);
        }
        const [c0, c1] = q.kind === "soot" ? sootColors : dustColors;
        // 그 자리의 빛 (blastfx.js 의 blastShade). shade 는 화면 밝기의 비라, 선형 색에는 2.2 제곱을 곱한다
        // (그대로 곱하니 0.55 가 화면에서 0.76 배밖에 어두워지지 않아 어두운 실내에서 하얀 덩이로 보였다)
        const color = c0.clone().lerp(c1, q.tone).multiplyScalar(q.shade ** 2.2);
        puffs[i % 2].push({ pos, size: q.size, rot: q.rot, color, alpha: q.opacity * fade(pos, q.size) });
      });
      drawn.smoke = smokeBatch.draw(puffs[0], eye) + smokeBatch2.draw(puffs[1], eye);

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
        fire: drawn.fire,
        smoke: drawn.smoke,
        flash: pool.flash.filter((s) => s.visible).length,
        pool: { fire: BLAST.fire.max * BLAST.fire.pieces, smoke: 2 * BLAST.smoke.max * (BLAST.smoke.dust + BLAST.smoke.soot) },
      };
    },
  };
}
