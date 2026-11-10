"""쏘는 순간 꾸밈 v1: 탄피 셋(소총, 권총, 저격총)과 총구 불꽃 그림 넷, 총구 연기 그림 하나.

모두 이 파일의 치수와 식으로 새로 그린다 (받은 재료 없음). 기준은 docs/화풍.md 의 기준표:
탄피 `shell_*.glb` 삼각형 100, 텍스처 64, 0.05MB. 효과 그림 `fx/*.png` 한 변 128, 0.1MB (총알 구멍 `fx/hole_*.png` 은 512, 0.4MB).

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/effects_v1.py
  MCP: runpy.run_path("<프로젝트>/blender/effects_v1.py", run_name="not_main")["build"]()

탄피 좌표: 단위 m, 원점은 탄피 가운데. 길이 방향은 Blender 의 +y(three.js 의 -z, 총구 쪽이 입), 둘레는 8각.
게임(client/src/view/effects.js)은 탄피를 총의 방향 그대로 배출구에서 내보낸다.
  소총: 길이 45mm, 몸통 지름 9.6mm, 목 지름 6.4mm
  권총: 길이 19mm, 지름 9.8mm (곧은 통)
  저격총: 길이 70mm, 몸통 지름 15mm, 목 지름 8.6mm
재질은 황동 하나(텍스처 없음, 금속 1, 거칠기 0.35).

그림 (RGBA PNG, 시드를 정해 늘 같은 그림):
  assets/fx/muzzle_0.png ~ muzzle_3.png (128x128): 총구 불꽃을 정면에서 본 모양. 갈래 수(4~6)와 길이, 굵기가 다르다.
    게임은 더하기 섞기로 그려 검은 곳은 보이지 않는다.
  assets/fx/smoke_puff.png (64x64): 총구 연기 한 덩이. 흰 회색, 가장자리로 갈수록 투명. 맞은 자리의 먼지도 색을 곱해 쓴다.
  assets/fx/hole_stone.png, hole_wood.png, hole_metal.png, hole_dirt.png, hole_tile.png (512x512, 2x2 로 촘촘히 계산해 평균): 재질마다 총알 구멍.
    (2026-11-10 4-7: Blender 의 PNG 는 압축이 약하다. 다시 만들면 python3 tools/pngpack.py assets/fx/hole_*.png 로 그림 그대로 다시 압축한다.
     첫 로딩 10MB 를 지키는 몫이다, docs/화풍.md 2.2)
    2026-10-11 128 에서 512 로: 저격총 2단계(12°)로 1m 앞 구멍을 보면 텍셀 하나가 화면 2.9px 로 커져 가장자리가 계단처럼 깨졌다. 가운데는 작게 어둡고, 돌은 들쭉날쭉
    깨진 회색 테와 금에 옅은 가루 테, 나무는 결 따라 쪼개진 밝은 생나무 조각, 쇠는 밝게 긁힌 은빛 테와 뻗은 긁힘에 그을음.
  assets/fx/blood_splat.png (128x128): 핏자국. 짙은 붉은 덩어리에 들쭉날쭉한 가장자리, 한쪽으로 튄 방울과 줄기.
    게임은 사람을 맞힌 뒤쪽 벽이나 바닥에 돌려 붙인다.
결과를 눈으로 보려고 harness-output/effects_v1/ 에 탄피 셋을 그린 사진과 그림 다섯 장을 늘어놓은 사진을 남긴다.

지키는 것:
- 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
- 이 스크립트가 만드는 물체와 데이터는 이름이 "fx1_" 로 시작한다. 다시 실행하면 그것과 이 스크립트의 장면만 지운다.
"""

import json
import math
import os
import random
import sys

import bpy

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.realpath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


# ------------------------------------------------------------ 탄피

# 옆모습 (길이 방향 y, 반지름 r) 을 아래(뒤)에서 위(입)로. 단위 m.
SHELLS = {
    "rifle": [(-0.0225, 0.0048), (0.010, 0.0048), (0.014, 0.0032), (0.0225, 0.0032)],
    "pistol": [(-0.0095, 0.0049), (0.0095, 0.0049)],
    "sniper": [(-0.035, 0.0075), (0.018, 0.0075), (0.024, 0.0043), (0.035, 0.0043)],
}
SIDES = 8


def clear():
    for scene in list(bpy.data.scenes):
        if scene.name.startswith("fx1_"):
            bpy.data.scenes.remove(scene)
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.cameras, bpy.data.lights, bpy.data.worlds):
        for d in list(coll):
            if d.name.startswith("fx1_"):
                coll.remove(d)


def brass():
    m = bpy.data.materials.new("fx1_brass")
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.78, 0.55, 0.22, 1)
    bsdf.inputs["Metallic"].default_value = 1.0
    bsdf.inputs["Roughness"].default_value = 0.35
    return m


def shell_mesh(kind):
    """옆모습을 8각으로 돌려 만든 통. 양 끝은 막는다 (입도 막아 뒤집혀 보이지 않게)."""
    profile = SHELLS[kind]
    verts, faces = [], []
    for y, r in profile:
        for i in range(SIDES):
            a = 2 * math.pi * i / SIDES
            verts.append((r * math.cos(a), y, r * math.sin(a)))
    for k in range(len(profile) - 1):
        for i in range(SIDES):
            a, b = k * SIDES + i, k * SIDES + (i + 1) % SIDES
            c, d = a + SIDES, b + SIDES
            faces.append((a, b, d, c))
    last = (len(profile) - 1) * SIDES
    faces.append(tuple(reversed(range(SIDES))))  # 바닥 (뒤)
    faces.append(tuple(range(last, last + SIDES)))  # 입
    mesh = bpy.data.meshes.new(f"fx1_shell_{kind}")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for p in mesh.polygons:
        p.use_smooth = False
    return mesh


def triangles(mesh):
    return sum(len(p.vertices) - 2 for p in mesh.polygons)


def build_shells(mat):
    report = {}
    for kind in SHELLS:
        scene = bpy.data.scenes.new(f"fx1_shell_{kind}")
        mesh = shell_mesh(kind)
        mesh.materials.append(mat)
        obj = bpy.data.objects.new(f"fx1_shell_{kind}", mesh)
        obj["hodl_kind"] = "shell"
        obj["shell"] = kind
        scene.collection.objects.link(obj)
        path = project_path("assets", f"shell_{kind}.glb")
        with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
            bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_active_scene=True, export_extras=True, export_apply=True, export_yup=True)
        report[kind] = {"triangles": triangles(mesh), "bytes": os.path.getsize(path), "length_m": round(SHELLS[kind][-1][0] - SHELLS[kind][0][0], 4)}
    return report


# ------------------------------------------------------------ 그림

def save_png(name, size, pixels, folder):
    """pixels: 위에서 아래로, 한 줄에 RGBA 값 size*4 개 (0~1). Blender 그림은 아래에서 위로 채우므로 뒤집는다."""
    img = bpy.data.images.new(f"fx1_{name}", size, size, alpha=True)
    flat = []
    for row in range(size - 1, -1, -1):
        flat.extend(pixels[row * size * 4:(row + 1) * size * 4])
    img.pixels = flat
    path = project_path(*folder, f"{name}.png")
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    return path


def flash_pixels(seed, size=128):
    """갈래 n 개의 별 모양 불꽃. 가운데는 희고 노랗고, 갈래 끝으로 갈수록 주황에 투명."""
    rnd = random.Random(seed)
    n = rnd.choice([4, 5, 5, 6])
    base = rnd.random() * math.pi
    prongs = [(base + 2 * math.pi * i / n + rnd.uniform(-0.25, 0.25), rnd.uniform(0.62, 0.98), rnd.uniform(0.10, 0.18)) for i in range(n)]
    out = []
    c = (size - 1) / 2
    for y in range(size):
        for x in range(size):
            dx, dy = (x - c) / c, (y - c) / c
            r = math.hypot(dx, dy)
            a = math.atan2(dy, dx)
            core = max(0.0, 1 - r / 0.32) ** 1.5
            prong = 0.0
            for ang, length, width in prongs:
                d = math.atan2(math.sin(a - ang), math.cos(a - ang))
                if r < length:
                    # 갈래는 뿌리에서 굵고 끝에서 가늘다
                    w = width * (1 - r / length) + 0.015
                    prong = max(prong, max(0.0, 1 - abs(d) * r / w) * (1 - r / length) ** 0.7)
            v = min(1.0, core + prong * 0.9)
            # 가운데 흰색 -> 노랑 -> 주황
            hot = min(1.0, core * 1.4)
            col = (1.0, 0.62 + 0.38 * hot, 0.22 + 0.7 * hot)
            out.extend([col[0] * v, col[1] * v, col[2] * v, v])
    return out, n


def smoke_pixels(seed, size=64):
    rnd = random.Random(seed)
    blobs = [(rnd.uniform(-0.3, 0.3), rnd.uniform(-0.3, 0.3), rnd.uniform(0.35, 0.6)) for _ in range(6)]
    out = []
    c = (size - 1) / 2
    for y in range(size):
        for x in range(size):
            dx, dy = (x - c) / c, (y - c) / c
            v = 0.0
            for bx, by, br in blobs:
                v += max(0.0, 1 - math.hypot(dx - bx, dy - by) / br) ** 2
            v = min(1.0, v * 0.6) * max(0.0, 1 - math.hypot(dx, dy)) ** 0.5
            g = 0.82 + 0.1 * v
            out.extend([g, g, g, v * 0.8])
    return out


HOLE_SIZE = 512  # 총알 구멍 그림 한 변 (docs/기획서.md '2-1 더함. 저격총 확대', docs/화풍.md 기준표)


def supersample(pixels, size):
    """size 의 RGBA 그림을 2x2 씩 평균해 반으로 (가장자리 계단을 부드럽게). 색은 알파를 곱해 섞고 다시 나눈다"""
    half = size // 2
    out = []
    for y in range(half):
        for x in range(half):
            r = g = b = a = 0.0
            for dy in (0, 1):
                for dx in (0, 1):
                    i = ((2 * y + dy) * size + 2 * x + dx) * 4
                    al = pixels[i + 3]
                    r += pixels[i] * al
                    g += pixels[i + 1] * al
                    b += pixels[i + 2] * al
                    a += al
            out.extend([r / a, g / a, b / a, a / 4] if a > 0 else [0.0, 0.0, 0.0, 0.0])
    return out


def hole_pixels(kind, seed, size=128):
    """총알 구멍 (128px). 가운데는 작게 어둡고(반지름 0.2 남짓), 둘레는 재질마다: 돌은 들쭉날쭉 깨진 회색 테와 금,
    나무는 결 따라 쪼개진 밝은 생나무 조각, 쇠는 밝게 긁힌 은빛 테와 바깥으로 뻗은 긁힘,
    다진 흙은 흙이 튀어 쌓인 얕은 구덩이(금도 테도 없다), 닳은 타일은 유약이 날아가 드러난 흰 속과 쪼개진 조각
    (2026-11-01, 기획서 2-2-6 에서 새 바닥 재질을 더함). 바깥은 투명.
    2026-10-10 세 번째 판. 처음 판(64px)은 둘레가 가늘어 멀리서 점이었고, 두 번째 판(어두운 가운데 반지름 0.4~0.46,
    한 변 18cm)은 포탄 자국처럼 컸다. 이번은 한 변 10cm 에 작은 구멍, 둘레를 굵게."""
    rnd = random.Random(seed)
    jag = [rnd.uniform(0.82, 1.18) for _ in range(24)]  # 테 가장자리를 들쭉날쭉하게
    cracks = [(rnd.random() * 2 * math.pi, rnd.uniform(0.7, 0.98), rnd.uniform(0.03, 0.05)) for _ in range(6)]
    splinters = [(rnd.choice([-1, 1]) * rnd.uniform(0.6, 0.98), rnd.uniform(-0.25, 0.25), rnd.uniform(0.06, 0.1)) for _ in range(8)]
    scratches = [(rnd.random() * 2 * math.pi, rnd.uniform(0.8, 0.98), rnd.uniform(0.035, 0.055)) for _ in range(10)]
    out = []
    c = (size - 1) / 2

    def over(base, col, a):
        """base(색, 알파) 위에 col 을 a 만큼 얹는다"""
        (r0, g0, b0), a0 = base
        na = a + a0 * (1 - a)
        if na <= 0:
            return (0, 0, 0), 0.0
        return tuple((col[i] * a + (r0, g0, b0)[i] * a0 * (1 - a)) / na for i in range(3)), na

    for y in range(size):
        for x in range(size):
            dx, dy = (x - c) / c, (y - c) / c
            r = math.hypot(dx, dy)
            a = math.atan2(dy, dx)
            # 둘레 24 칸의 들쭉날쭉함을 칸 사이에서 부드럽게 잇는다 (칸마다 뚝 끊으면 확대했을 때 톱니와 쐐기로 깨져 보였다, 2026-10-11)
            fpos = (a + math.pi) / (2 * math.pi) * 24
            k0 = int(fpos) % 24
            ft = fpos - int(fpos)
            ft = ft * ft * (3 - 2 * ft)
            j = jag[k0] * (1 - ft) + jag[(k0 + 1) % 24] * ft
            rr = r / j
            px = ((0, 0, 0), 0.0)
            if kind == "stone":
                if rr < 0.95:  # 옅은 가루 테 (돌가루가 묻은 곳)
                    px = over(px, (0.62, 0.6, 0.56), 0.45 * (1 - rr / 0.95) ** 0.7)
                if rr < 0.78:  # 깨져 나간 회색 테 (들쭉날쭉, 바탕보다 어둡지만 구멍만큼은 아니게)
                    t = max(0.0, (rr - 0.24) / 0.54)
                    px = over(px, (0.36 + 0.1 * t, 0.35 + 0.1 * t, 0.32 + 0.09 * t), 0.97 * (1 - t) ** 0.3)
                for ca, cl, w in cracks:  # 바깥으로 뻗은 금
                    d = abs(math.atan2(math.sin(a - ca), math.cos(a - ca)))
                    if 0.22 < r < cl and d * r < w * (1.2 - r / cl):
                        px = over(px, (0.2, 0.19, 0.17), 0.9 * (1 - r / cl) + 0.1)
                if rr < 0.24:  # 작은 어두운 구멍
                    px = over(px, (0.02, 0.02, 0.02) if rr < 0.19 else (0.1, 0.1, 0.1), 1.0)
            elif kind == "wood":
                ex = math.hypot(dx * 0.75, dy * 1.1) / j
                for sx, sy, w in splinters:  # 결(가로)을 따라 쪼개진 밝은 생나무 조각
                    along = dx / sx
                    if 0 < along < 1 and abs(dy - sy * along) < w * (1 - along) * 1.3 + 0.015:
                        px = over(px, (0.95, 0.82, 0.58), 0.98 * (1 - along) ** 0.25)
                if ex < 0.66:  # 쪼개진 둘레 (밝은 나무 속)
                    t = max(0.0, (ex - 0.24) / 0.42)
                    px = over(px, (0.9, 0.74, 0.48), 0.97 * (1 - t) ** 0.4)
                if ex < 0.26:
                    px = over(px, (0.03, 0.02, 0.01) if ex < 0.21 else (0.15, 0.08, 0.03), 1.0)
            elif kind == "dirt":
                # 다진 흙: 얕은 구덩이. 테두리 없이 흙이 튀어 쌓인 옅은 띠, 가운데는 눅눅하게 어둡다
                if rr < 1.0:  # 튀어 쌓인 흙 (가장자리로 갈수록 옅게)
                    px = over(px, (0.47, 0.37, 0.25), 0.5 * (1 - rr) ** 0.6)
                if rr < 0.62:  # 파인 자리 (마른 흙보다 어둡고 붉다)
                    t = max(0.0, (rr - 0.2) / 0.42)
                    px = over(px, (0.3 + 0.12 * t, 0.22 + 0.1 * t, 0.14 + 0.07 * t), 0.95 * (1 - t) ** 0.5)
                for ca, cl, w in splinters:  # 튀어 나간 흙덩이 몇 개 (금이 아니라 알갱이)
                    bx, by = 0.55 * ca, 1.4 * cl - 0.7
                    if math.hypot(dx - bx, dy - by) < w * 0.45:
                        px = over(px, (0.4, 0.31, 0.2), 0.75)
                if rr < 0.22:  # 박힌 자리
                    px = over(px, (0.05, 0.04, 0.03) if rr < 0.17 else (0.12, 0.09, 0.06), 1.0)
            elif kind == "tile":
                # 닳은 타일: 유약이 날아가 드러난 흰 속. 조각이 모서리를 지어 쪼개지고 가느다란 금이 뻗는다
                for ca, cl, w in cracks:  # 가느다란 금 (돌보다 얇고 밝다)
                    d = abs(math.atan2(math.sin(a - ca), math.cos(a - ca)))
                    if 0.2 < r < cl and d * r < w * 0.55 * (1.2 - r / cl):
                        px = over(px, (0.72, 0.68, 0.62), 0.85 * (1 - r / cl) + 0.15)
                if rr < 0.72:  # 드러난 흰 속 (조각마다 밝기가 조금 다르다)
                    t = max(0.0, (rr - 0.22) / 0.5)
                    k0 = int((a + math.pi) / (2 * math.pi) * 7) % 7
                    shade = 0.84 + 0.1 * (jag[k0 * 3 % 24] - 1.0)
                    px = over(px, (shade, shade * 0.96, shade * 0.89), 0.97 * (1 - t) ** 0.35)
                if rr < 0.3:  # 깨져 나간 검은 구멍
                    px = over(px, (0.02, 0.02, 0.02) if rr < 0.24 else (0.13, 0.12, 0.11), 1.0)
            else:  # metal
                if rr < 0.85:  # 바깥 그을음 (옅게: 어두운 가운데로 세지 않을 만큼)
                    px = over(px, (0.08, 0.075, 0.07), 0.3 * (1 - rr / 0.85) ** 0.7)
                for ca, cl, w in scratches:  # 바깥으로 뻗은 밝은 긁힘
                    d = abs(math.atan2(math.sin(a - ca), math.cos(a - ca)))
                    if 0.3 < r < cl and d * r < w * 1.3:
                        px = over(px, (0.97, 0.97, 0.95), 0.95 * (1 - (r - 0.3) / (cl - 0.3)) ** 0.5)
                if r < 0.56:  # 밝게 긁혀 눌린 은빛 테
                    px = over(px, (0.95, 0.95, 0.93) if (r < 0.5 or rnd.random() < 0.5) else (0.72, 0.72, 0.7), 1.0)
                if r < 0.27:  # 작은 어두운 구멍 (2026-10-11 512px 로 키우며 반지름 0.2 → 0.23: 10m 에서 1px 남짓이라 놓쳤다)
                    px = over(px, (0.01, 0.01, 0.01) if r < 0.23 else (0.15, 0.15, 0.15), 1.0)
            (cr, cg, cb), al = px
            out.extend([cr, cg, cb, al])
    return out


def blood_pixels(seed, size=128):
    """핏자국: 가운데 짙은 붉은 덩어리(들쭉날쭉), 한쪽(+x)으로 튀어 나간 줄기와 방울, 가장자리는 조금 밝고 옅게"""
    rnd = random.Random(seed)
    jag = [rnd.uniform(0.75, 1.2) for _ in range(20)]
    streaks = [(rnd.uniform(-0.7, 0.7), rnd.uniform(0.55, 0.95), rnd.uniform(0.025, 0.05)) for _ in range(7)]
    drops = [(rnd.uniform(-0.3, 0.95), rnd.uniform(-0.75, 0.75), rnd.uniform(0.025, 0.07)) for _ in range(16)]
    out = []
    c = (size - 1) / 2
    for y in range(size):
        for x in range(size):
            dx, dy = (x - c) / c, (y - c) / c
            r = math.hypot(dx + 0.15, dy)
            a = math.atan2(dy, dx + 0.15)
            j = jag[int((a + math.pi) / (2 * math.pi) * 20) % 20]
            rr = r / (0.42 * j)
            al = 0.0
            if rr < 1:
                al = 0.95 if rr < 0.8 else 0.95 * (1 - (rr - 0.8) / 0.2)
            for ang, ln, w in streaks:  # 탄 방향(+x 쪽)으로 뻗은 줄기, 끝으로 갈수록 가늘다
                ux, uy = math.cos(ang), math.sin(ang)
                along = (dx + 0.15) * ux + dy * uy
                across = abs(-(dx + 0.15) * uy + dy * ux)
                if 0 < along < ln and across < w * (1 - along / ln) + 0.01:
                    al = max(al, 0.9 * (1 - along / ln) ** 0.3)
            for px, py, pr in drops:  # 둘레의 방울
                if math.hypot(dx - px, dy - py) < pr:
                    al = max(al, 0.9)
            # 가운데는 짙고, 엷게 묻은 가장자리는 조금 밝은 붉은색
            t = min(1.0, r / 0.6)
            col = (0.24 + 0.14 * t, 0.015 + 0.02 * t, 0.012 + 0.015 * t)
            out.extend([*col, al])
    return out


def build_images():
    os.makedirs(project_path("assets", "fx"), exist_ok=True)
    report = {}
    for i in range(4):
        px, n = flash_pixels(1000 + i)
        path = save_png(f"muzzle_{i}", 128, px, ("assets", "fx"))
        report[f"muzzle_{i}"] = {"prongs": n, "bytes": os.path.getsize(path)}
    path = save_png("smoke_puff", 64, smoke_pixels(77), ("assets", "fx"))
    report["smoke_puff"] = {"bytes": os.path.getsize(path)}
    for i, kind in enumerate(["stone", "wood", "metal", "dirt", "tile"]):
        path = save_png(f"hole_{kind}", HOLE_SIZE, supersample(hole_pixels(kind, 300 + i, HOLE_SIZE * 2), HOLE_SIZE * 2), ("assets", "fx"))
        report[f"hole_{kind}"] = {"bytes": os.path.getsize(path)}
    path = save_png("blood_splat", 128, blood_pixels(555), ("assets", "fx"))
    report["blood_splat"] = {"bytes": os.path.getsize(path)}
    return report


# ------------------------------------------------------------ 눈으로 보기

def render_check(mat):
    """탄피 셋을 옆에서 비스듬히 그린 사진과, 그림 다섯 장을 검은 바탕에 늘어놓은 사진"""
    out = project_path("harness-output", "effects_v1")
    os.makedirs(out, exist_ok=True)
    scene = bpy.data.scenes.new("fx1_check")
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = 900, 420
    world = bpy.data.worlds.new("fx1_world")
    world.color = (0.35, 0.37, 0.4)
    scene.world = world
    for k, kind in enumerate(SHELLS):
        obj = bpy.data.objects.new(f"fx1_view_{kind}", bpy.data.meshes[f"fx1_shell_{kind}"])
        obj.location = (-0.05 + k * 0.05, 0, 0)
        obj.rotation_euler = (0, 0, math.radians(20))
        scene.collection.objects.link(obj)
    cam = bpy.data.objects.new("fx1_cam", bpy.data.cameras.new("fx1_cam"))
    cam.data.lens = 85
    cam.location = (0.0, -0.32, 0.16)
    cam.rotation_euler = (math.radians(64), 0, 0)
    scene.collection.objects.link(cam)
    scene.camera = cam
    light = bpy.data.objects.new("fx1_sun", bpy.data.lights.new("fx1_sun", "SUN"))
    light.data.energy = 4
    light.rotation_euler = (math.radians(40), math.radians(20), math.radians(30))
    scene.collection.objects.link(light)
    scene.render.filepath = os.path.join(out, "탄피.png")
    with bpy.context.temp_override(scene=scene):
        bpy.ops.render.render(write_still=True, scene=scene.name)

    # 그림 다섯 장: 검은 바탕에 더하기로 보이는 모습 그대로 (알파를 곱한 색)
    names = ["muzzle_0", "muzzle_1", "muzzle_2", "muzzle_3", "smoke_puff", "hole_stone", "hole_wood", "hole_metal", "hole_dirt", "hole_tile", "blood_splat"]
    size, gap = 128, 8
    w = len(names) * size + (len(names) + 1) * gap
    h = size + 2 * gap
    sheet = [0.0] * (w * h * 4)
    for i, name in enumerate(names):
        img = bpy.data.images[f"fx1_{name}"]
        n = img.size[0]
        px = list(img.pixels)
        for y in range(size):
            for x in range(size):
                # 그림 크기(64, 128, 512)와 상관없이 한 칸 128 에 맞춰 고른다
                sx, sy = x * n // size, y * n // size
                j = (sy * n + sx) * 4
                r, g, b, a = px[j:j + 4]
                if name == "smoke_puff":
                    r, g, b = r * a, g * a, b * a
                if name.startswith("hole_") or name == "blood_splat":
                    # 구멍은 회색 벽 위에 얹은 모습으로
                    r, g, b = [v * a + 0.62 * (1 - a) for v in (r, g, b)]
                k = ((gap + y) * w + gap + i * (size + gap) + x) * 4
                sheet[k:k + 4] = [r, g, b, 1.0]
    img = bpy.data.images.new("fx1_sheet", w, h, alpha=True)
    for k in range(3, len(sheet), 4):
        sheet[k] = 1.0
    img.pixels = sheet
    img.filepath_raw = os.path.join(out, "그림.png")
    img.file_format = "PNG"
    img.save()
    return [os.path.join("harness-output", "effects_v1", "탄피.png"), os.path.join("harness-output", "effects_v1", "그림.png")]


def build():
    clear()
    mat = brass()
    report = {"shells": build_shells(mat), "images": build_images()}
    report["renders"] = render_check(mat)
    print("effects_v1: " + json.dumps(report, ensure_ascii=False))
    return report


if __name__ == "__main__":
    ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if "--images" in ARGS:
        # 그림만 다시 만든다 (새 재질의 총알 구멍을 더할 때. 탄피 glb 는 그대로 둔다)
        print("effects_v1: " + json.dumps({"images": build_images()}, ensure_ascii=False))
    else:
        build()
