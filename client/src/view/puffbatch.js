// 카메라를 보는 판 여럿을 한 번의 그리기 호출로: 폭발의 연기 덩이와 불덩이 조각 (view/grenades.js 가 쓴다).
// 처음에는 덩이마다 스프라이트 하나라 폭발 셋의 연기만 그리기 호출 60번이었고, 연막 안 폭발에서 화면 한 장이 느려졌다
// (2026-11-07 편 마무리, 장터 안 연막 안 폭발 느린 1% 20.2ms. docs/화풍.md 2.5).
// 그림은 알파를 미리 곱해 올리고 미리 곱한 섞기로 그린다: 캔버스의 투명한 바깥은 색이 검정이라, 그대로 올리면 멀리서
// 줄어든 그림의 가장자리에 검정이 섞여 연기 구름 둘레에 짙은 고리가 보였다 (같은 날 실내 장면).
// 톤 매핑을 거치지 않는다 (정한 색 그대로). 판끼리는 먼 것부터 그리도록 놓을 때 줄 세운다.

import * as THREE from "three";

const VERTEX = /* glsl */ `
attribute vec4 iPosSize; // 자리 xyz, 지름
attribute vec4 iColor; // 선형 색 rgb, 짙기
attribute float iRot; // 판을 돌린 각 (라디안)
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = uv;
  vColor = iColor;
  vec4 mv = modelViewMatrix * vec4(iPosSize.xyz, 1.0);
  float c = cos(iRot);
  float s = sin(iRot);
  mv.xy += vec2(c * position.x - s * position.y, s * position.x + c * position.y) * iPosSize.w;
  gl_Position = projectionMatrix * mv;
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 t = texture2D(map, vUv); // 알파를 미리 곱한 그림
  float a = t.a * vColor.a;
  if (a < 0.002) discard;
  gl_FragColor = vec4((t.a > 0.0 ? t.rgb / t.a : vec3(0.0)) * vColor.rgb, a);
  #include <colorspace_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
}
`;

// max: 한 번에 그릴 수 있는 판 수. texture 는 알파를 미리 곱해 올린다 (premultiplyAlpha)
export function createPuffBatch(texture, max, renderOrder = 0) {
  texture.premultiplyAlpha = true;
  const geometry = new THREE.PlaneGeometry(1, 1);
  const posSize = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const color = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const rot = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("iPosSize", posSize);
  geometry.setAttribute("iColor", color);
  geometry.setAttribute("iRot", rot);
  const material = new THREE.ShaderMaterial({
    uniforms: { map: { value: texture } },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthWrite: false,
    premultipliedAlpha: true,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, max);
  mesh.frustumCulled = false; // 판 자리는 속성에 있어 모양의 경계로는 가릴 수 없다
  mesh.renderOrder = renderOrder;
  mesh.count = 0;
  const items = [];
  return {
    mesh,
    // 이번 장에 그릴 판들: [{ pos: THREE.Vector3, size, rot, color: THREE.Color(선형), alpha }]. 먼 것부터 그린다
    draw(list, eye) {
      items.length = 0;
      for (const it of list) if (it.alpha > 0.002 && items.length < max) items.push(it);
      if (eye) {
        for (const it of items) it.far = it.pos.distanceToSquared(eye);
        items.sort((a, b) => b.far - a.far);
      }
      items.forEach((it, i) => {
        posSize.setXYZW(i, it.pos.x, it.pos.y, it.pos.z, it.size);
        color.setXYZW(i, it.color.r, it.color.g, it.color.b, it.alpha);
        rot.setX(i, it.rot ?? 0);
      });
      mesh.count = items.length;
      posSize.needsUpdate = color.needsUpdate = rot.needsUpdate = true;
      return items.length;
    },
  };
}
