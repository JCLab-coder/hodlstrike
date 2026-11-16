"""볕골 조각 모음: 맵을 세울 조각을 모아 다시 칠하고, 만화풍이 남았는지 재고, 사진을 찍는다 (기획서 2-2-2).

Kenney Building Kit 의 조각은 가져와 실사 CC0 텍스처로 다시 칠하고, 세트에 없는 조각만 직접 만든다.
모든 조각은 평면도의 2m 칸에 맞물린다 (담 한 줄 2m x 2.4m, 바닥 2m x 2m).

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/kit_byeotgol.py
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/kit_byeotgol.py -- --originals
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/kit_byeotgol.py -- --references
  MCP: runpy.run_path("<프로젝트>/blender/kit_byeotgol.py", run_name="__main__")

--originals 를 주면 Kenney 원래 조각(세트의 팔레트 그대로)만 렌더해 재고 다시 칠하지 않는다.
--references 를 주면 모래빛 기준이 되는 CC0 사진만 같은 빛으로 재서 docs/조각/모래빛.json 과 모래빛기준.png 를 만든다.

지키는 것:
- 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 모든 경로는 project_path() 를 거친다.
- 인터넷에 접속하지 않는다. 텍스처는 미리 받아 둔 assets/imported/ 의 원본을 쓴다.
- 이 스크립트가 만드는 데이터는 모두 이름이 "kb_" 로 시작하고 "kit_byeotgol" 장면에만 놓인다.
  다시 실행하면 그것들만 지우고 새로 만든다.

만드는 것:
- assets/textures/<텍스처>_{diff,arm,nor_gl}_{512,256}.jpg : 받은 1k 텍스처를 줄인 것 (이미 있으면 그대로 쓴다)
- assets/kit_byeotgol.blend   : 조각 모음 원본. 조각마다 컬렉션 하나(kb_piece_<id>), 원점에 놓여 있다
- docs/조각/조각.json          : 조각마다 출처, 크기, 삼각형, 재질, 겉모습 숫자(원래 조각의 숫자도)
- docs/조각/늘어놓은.png       : 다시 칠한 조각과 직접 만든 조각을 모두 늘어놓은 사진
- docs/조각/나란히.png         : Kenney 원래 조각(왼쪽)과 다시 칠한 조각(오른쪽)
- docs/조각/모래빛.json        : (--references) 모래빛 기준 사진의 해를 받는 쪽 평균 색
- docs/조각/모래빛기준.png     : (--references) 그 기준 사진들을 담 판에 붙여 늘어놓은 사진
- harness-output/kit-<시각>/  : 조각 하나씩 잰 렌더 (겉모습 숫자를 잰 그림)
겉모습 숫자를 재는 방법은 docs/화풍.md 2.3, 조각 목록과 맞물리는 규칙은 docs/조각.md, 텍스처 출처는 docs/출처.md 에 있다.
"""

import colorsys
import json
import math
import os
import sys
import time

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ORIGINALS_ONLY = "--originals" in ARGS
REFERENCES_ONLY = "--references" in ARGS

KIT_DIR = project_path("assets", "imported", "kenney_building-kit", "glb")
COLORMAP = project_path(KIT_DIR, "Textures", "colormap.png")
PH_DIR = project_path("assets", "imported", "polyhaven")
TEX_DIR = project_path("assets", "textures")
DOC_DIR = project_path("docs", "조각")
BLEND_OUT = project_path("assets", "kit_byeotgol.blend")
OUT_DIR = project_path("harness-output", "kit-" + time.strftime("%Y-%m-%dT%H-%M-%S"))

PREFIX = "kb_"
SCENE_NAME = "kit_byeotgol"
WALL_ROW = 3.0  # 담 한 줄 = 한 층의 높이 (m). docs/맵.md 3.6: 중동 마을 안뜰집 두세 층을 한 층 3m 로 본다
KIT_ROW = 2.4  # Kenney 벽 조각이 원래 가진 높이
KEEP_BELOW = 2.1  # 이 높이 아래는 그대로 두고 그 위만 늘인다 (문과 창 구멍의 크기를 지키려고)

# 재질: (Poly Haven 텍스처 id, 한 장이 덮는 길이 m, 색 곱하기)
# 한 장이 덮는 길이는 2m 칸의 약수로 둬서 조각을 이어 놓아도 이음매에서 무늬가 끊기지 않는다.
# 텍스처는 docs/화풍.md 2.3 의 겉모습 기준(매끈한 단색 면)을 지나야 한다. 떨어져 바꾼 것은 docs/출처.md 에 적었다.
SURFACES = {
    "plaster": ("sandstone_cracks", 2.0, (0.80, 0.81, 0.76)),  # 모래빛 회벽 (갈라진 회칠)
    "plaster_pale": ("sandstone_cracks", 2.0, (0.70, 0.71, 0.69)),  # 얼룩진 회벽 (같은 담이 이어져 보이지 않게)
    "plaster_worn": ("mud_cracked_dry_03", 2.0, (0.84, 0.81, 0.74)),  # 갈라진 흙 회벽
    "stone": ("sandstone_blocks_05", 2.0, (1.0, 1.0, 1.0)),  # 낡은 돌
    "dirt": ("mud_cracked_dry_03", 2.0, (1.0, 1.0, 1.0)),  # 다진 흙 바닥 (잔돌 섞인 마른 흙)
    "tile": ("old_mosaic_floor", 2.0, (2.6, 2.4, 2.0)),  # 닳은 타일
    "rust": ("rust_coarse_01", 1.0, (1.0, 1.0, 1.0)),  # 녹슨 철판
    "timber": ("weathered_planks", 2.0, (1.45, 1.30, 1.12)),  # 낡은 나무 (지붕, 문틀, 덧문)
}
WOOD_TINT = (1.65, 1.50, 1.32)  # 나무 상자: 지붕 판자보다 밝은 나무
CLOTH_TINT = (1.0, 0.86, 0.68)  # 천막: 바랜 흙빛 (원색이 되지 않게 채도를 낮게)
SHUTTER_TINT = (0.55, 0.45, 0.38)  # 창의 덧문: 어두운 나무

# Kenney 에서 골라 다시 칠하는 조각: id, Kenney 파일, 이름, 몸통 재질, 테두리 재질, 문을 닫을지
# 몸통 = 조각에서 가장 넓게 칠해진 팔레트 색의 면, 테두리 = 나머지 팔레트 색의 면. 유리는 덧문으로 바꾼다.
KENNEY = [
    ("wall", "wall", "담 한 줄 (회벽)", "plaster", "plaster", False),
    ("wall_pale", "wall", "담 한 줄 (얼룩진 회벽)", "plaster_pale", "plaster_pale", False),
    ("wall_worn", "wall", "담 한 줄 (갈라진 흙 회벽)", "plaster_worn", "plaster_worn", False),
    ("wall_stone", "wall", "담 한 줄 (돌)", "stone", "stone", False),
    ("wall_low", "wall-low", "낮은 담 (몸만 가림)", "stone", "stone", False),
    ("doorway", "wall-doorway-square", "문틀", "plaster", "timber", False),
    ("door", "door-rotate-square-a", "철문 문짝", "rust", "rust", True),
    ("window", "wall-window-square", "창 (덧문)", "plaster", "timber", False),
    ("arch_door", "wall-doorway-round", "아치 문틀", "plaster", "stone", False),
    ("floor_dirt", "floor", "바닥 (다진 흙)", "dirt", "dirt", False),
    ("floor_tile", "floor", "바닥 (닳은 타일)", "tile", "tile", False),
    ("floor_stone", "floor", "바닥 (돌)", "stone", "stone", False),
    ("floor_metal", "floor", "바닥 (녹슨 철판)", "rust", "rust", False),
    ("floor_wood", "floor", "바닥 (낡은 나무, 실내)", "timber", "timber", False),
]
# 직접 만드는 조각: id, 이름, 만드는 함수 이름 (아래 build_custom)
# 장식 조각 (2-2-4). trim_* 은 한 변 1m 짜리 상자로, 세우기가 띠, 난간, 지붕판, 간판, 전깃줄, 덧문으로 늘려 쓴다
CUSTOM = [
    ("cap", "담 위 갓돌 2m (담 꼭대기 난간)"),
    ("corner", "모서리 기둥 (한 줄 높이)"),
    ("trim_plaster", "회벽 띠 2m (띠, 난간, 지붕판)"),
    ("trim_stone", "돌 띠 2m (갓돌 띠, 지붕판)"),
    ("trim_timber", "나무 띠 2m (간판, 차양, 문 위 들보)"),
    ("trim_rust", "쇠 띠 2m (물통, 전깃줄, 문짝)"),
    ("trim_dark", "어두운 띠 2m (덧문, 그을음)"),
    ("gate_frame", "문틀 (가로 0.9m, 높이 2.1m 구멍)"),
    ("gate_open", "실내 출입구 문틀 (가로 1.6m, 높이 2.4m 구멍)"),
    ("wall_window", "창이 뚫린 담 (가로 1.0m, 창턱 1.1m, 높이 1.2m 구멍)"),
    ("drum", "드럼통 (지붕 위)"),
    ("wall_end", "담 끝 (낮은 담의 끝 기둥)"),
    ("arch", "아치 (4m 병목을 가로지름)"),
    ("arcade_roof", "시장 골목 나무 지붕 (2m x 2m)"),
    ("awning", "시장 골목 천막 (2m x 2m)"),
    ("crate_big", "나무 상자 1.2m"),
    ("crate_small", "나무 상자 0.8m"),
    ("crate_metal", "쇠 상자 1.2m"),
    ("pillar", "실내 나무 기둥 (한 층)"),
    ("table", "실내 나무 탁자 (1.2m x 0.8m)"),
    ("sacks", "실내 자루 더미 (0.9m)"),
    ("lamp", "실내 등 (천장에 매단 쇠 등갓)"),
    ("well", "우물 돌 둘레 (지름 1.6m, 높이 0.86m, 나무 뚜껑)"),
    ("well_frame", "우물 도르래 틀 (기둥 둘, 가로대, 도르래, 두레박)"),
    ("stall", "장터 좌판 (나무 탁자, 기둥 넷, 천 차양, 물건 상자 둘)"),
]

# 조각이 맵에서 하는 일. 담과 바닥만 모래빛을 잰다 (docs/화풍.md 2.4). 쇠, 나무, 천은 모래빛이 아니다
ROLE = {
    "wall": "담", "wall_pale": "담", "wall_worn": "담", "wall_stone": "담", "wall_low": "담", "doorway": "담", "window": "담",
    "arch_door": "담", "cap": "담", "corner": "담", "wall_end": "담", "arch": "담",
    "floor_dirt": "바닥", "floor_tile": "바닥", "floor_stone": "바닥",
    "door": "그 밖", "floor_metal": "그 밖", "arcade_roof": "그 밖", "awning": "그 밖",
    "crate_big": "그 밖", "crate_small": "그 밖", "crate_metal": "그 밖",
    "trim_plaster": "담", "trim_stone": "담", "trim_timber": "그 밖", "trim_rust": "그 밖",
    "trim_dark": "그 밖", "gate_frame": "담", "drum": "그 밖",
    "gate_open": "담", "wall_window": "담", "floor_wood": "그 밖",
    "pillar": "그 밖", "table": "그 밖", "sacks": "그 밖", "lamp": "그 밖",
    "well": "그 밖", "well_frame": "그 밖", "stall": "그 밖",
}

# 모래빛 기준이 되는 사진 (docs/화풍.md 2.4). 볕에 바랜 흙 회벽, 흙벽돌, 사암 담, 마른 흙바닥의 CC0 사진.
# --references 로 돌리면 이것들을 같은 빛과 같은 카메라로 찍어 재고 docs/조각/모래빛.json 에 쓴다. 색 지도만 쓴다
REFERENCES = [
    ("clay_plaster", "흙 회벽"),
    ("clay_block_wall", "흙벽돌 담"),
    ("sandstone_cracks", "갈라진 사암 담"),
    ("old_sandstone_02", "낡은 사암 담"),
    ("sandstone_blocks_05", "사암 블록 담"),
    ("mud_cracked_dry_03", "갈라진 마른 흙바닥"),
    ("dense_sand", "다져진 모래 바닥"),
]

# 겉모습 재기 (docs/화풍.md 2.3, 2.4)
LOOK_RES = 512
LOOK_PX_PER_M = 85
LOOK_AZIMUTH = 35
LOOK_ELEVATION = 25
TRIM = (2.0, 0.3, 0.3)  # trim_* 조각의 크기 (m). 띠 모양이다. 세우기는 이것으로 나눠 늘인다
SUN_FACING_MIN = 0.5  # 면 방향과 햇빛 방향의 코사인이 이보다 크면 '해를 받는 쪽'


# ---------------------------------------------------------------- 정리와 장면


def clear_previous():
    scene = bpy.data.scenes.get(SCENE_NAME)
    if scene is not None:
        bpy.data.scenes.remove(scene)
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.collections, bpy.data.cameras, bpy.data.lights, bpy.data.worlds, bpy.data.curves):
        for block in [b for b in coll if b.name.startswith(PREFIX)]:
            coll.remove(block)


def make_scene():
    scene = bpy.data.scenes.new(SCENE_NAME)
    scene.unit_settings.system = "METRIC"
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 16
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    world = bpy.data.worlds.new(PREFIX + "world")
    nt = world.node_tree
    bg = nt.nodes.get("Background") or nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.55, 0.6, 0.68, 1.0)
    bg.inputs["Strength"].default_value = 0.7
    out = nt.nodes.get("World Output") or nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    scene.world = world
    sun = bpy.data.lights.new(PREFIX + "sun", "SUN")
    sun.energy = 3.0
    sun.angle = math.radians(2)
    sun_obj = bpy.data.objects.new(PREFIX + "sun", sun)
    sun_obj.rotation_euler = (math.radians(50), 0.0, math.radians(LOOK_AZIMUTH + 200))
    scene.collection.objects.link(sun_obj)
    return scene


# ---------------------------------------------------------------- 텍스처와 재질


def load_texture(tex_id, kind, size, non_color, src=None):
    """1k 원본을 size 로 줄여 assets/textures 에 저장하고 불러온다. 이미 있으면 그것을 쓴다."""
    dst = project_path(TEX_DIR, f"{tex_id}_{kind}_{size}.jpg")
    if not os.path.exists(dst):
        img = bpy.data.images.load(src or project_path(PH_DIR, tex_id, f"{tex_id}_{kind}_1k.jpg"))
        img.name = f"{PREFIX}tmp_{tex_id}_{kind}"
        if non_color:
            img.colorspace_settings.name = "Non-Color"
        img.scale(size, size)
        img.filepath_raw = dst
        img.file_format = "JPEG"
        img.save()
        bpy.data.images.remove(img)
    img = bpy.data.images.load(dst)
    img.name = f"{PREFIX}{tex_id}_{kind}_{size}"
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    return img


def principled(name):
    mat = bpy.data.materials.new(PREFIX + name)
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    mat.use_backface_culling = False
    return mat, nt, bsdf


def tinted(nt, color_socket, tint):
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.inputs["B"].default_value = (*tint, 1.0)
    nt.links.new(color_socket, mix.inputs["A"])
    return mix.outputs["Result"]


_TINTED_CACHE = {}


def tinted_image(src, tint, name):
    """색 곱하기를 텍스처 그림에 미리 발라 둔다.

    glTF 의 바탕색 곱하기(baseColorFactor)는 1 을 넘을 수 없다. 1 을 넘는 곱하기를 재질 마디로 두면
    Blender 화면에서는 밝아 보이지만 내보낼 때 **말없이 사라져** 게임에서만 어두워진다
    (2026-11-01: 닳은 타일, 낡은 나무, 나무 상자가 정답보다 절반 밝기였다. docs/맵.md 3.11).
    그래서 1 을 넘는 곱하기는 그림에 미리 발라, 재는 것과 내보내는 것을 같게 만든다.
    """
    key = (src.name, tuple(round(v, 4) for v in tint))
    if key in _TINTED_CACHE:
        return _TINTED_CACHE[key]
    w, h = src.size
    px = np.empty(w * h * 4, dtype=np.float32)
    src.pixels.foreach_get(px)
    px = px.reshape(-1, 4)
    # 8비트 그림의 pixels 는 '그림에 적힌 값'(sRGB) 이다. 빛의 세기로 되돌려 곱하고 다시 적는다
    rgb = px[:, :3]
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    lin = np.clip(lin * np.array(tint, dtype=np.float32), 0.0, 1.0)
    px[:, :3] = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.pixels.foreach_set(px.reshape(-1))
    img.update()
    _TINTED_CACHE[key] = img
    return img


def make_surface(name, tex_id, tile, tint, extra_tint=None):
    mat, nt, bsdf = principled(name)
    bsdf.inputs["Metallic"].default_value = 0.0
    tex = lambda img: (lambda n: (setattr(n, "image", img), n)[1])(nt.nodes.new("ShaderNodeTexImage"))
    total = tint if extra_tint is None else tuple(a * b for a, b in zip(tint, extra_tint))
    src = load_texture(tex_id, "diff", 512, False)
    if max(total) > 1.0:
        # 1 을 넘는 곱하기는 그림에 미리 바른다 (내보낼 때 사라지지 않게)
        diff = tex(tinted_image(src, total, f"{PREFIX}{tex_id}_{name}_diff"))
        color = diff.outputs["Color"]
    else:
        diff = tex(src)
        color = tinted(nt, diff.outputs["Color"], total)
    nt.links.new(color, bsdf.inputs["Base Color"])
    arm = tex(load_texture(tex_id, "arm", 256, True))
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(arm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nor = tex(load_texture(tex_id, "nor_gl", 256, True))
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mat["tile"] = tile
    return mat


def make_cloth():
    """천막: 성긴 삼베(한 장 2m). 고운 천은 겉모습 기준의 '매끈한 단색 면' 에 걸린다 (docs/출처.md)."""
    mat, nt, bsdf = principled("cloth")
    node = nt.nodes.new("ShaderNodeTexImage")
    node.image = load_texture("hessian_230", "diff", 512, False)
    nt.links.new(tinted(nt, node.outputs["Color"], CLOTH_TINT), bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.95
    mat["tile"] = 2.0
    return mat


def make_materials():
    mats = {name: make_surface(name, tex_id, tile, tint) for name, (tex_id, tile, tint) in SURFACES.items()}
    tex_id, tile, tint = SURFACES["timber"]
    mats["shutter"] = make_surface("shutter", tex_id, tile, tint, SHUTTER_TINT)
    mats["wood"] = make_surface("wood", tex_id, tile, tint, WOOD_TINT)
    mats["cloth"] = make_cloth()
    return mats


def make_original_materials():
    """Kenney 원래 겉모습: 팔레트 그림 한 장(가장 가까운 픽셀로 읽음)과 푸른 유리"""
    mat, nt, bsdf = principled("orig_colormap")
    node = nt.nodes.new("ShaderNodeTexImage")
    img = bpy.data.images.load(COLORMAP)
    img.name = PREFIX + "colormap"
    node.image = img
    node.interpolation = "Closest"
    nt.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.8
    glass, _, gb = principled("orig_glass")
    gb.inputs["Base Color"].default_value = (0.45, 0.65, 0.85, 1.0)
    gb.inputs["Roughness"].default_value = 0.2
    return {"colormap": mat, "glass": glass}


# ---------------------------------------------------------------- Kenney 조각 불러오기


def world_matrix(obj):
    m = obj.matrix_basis.copy()
    if obj.parent is not None:
        m = world_matrix(obj.parent) @ obj.matrix_parent_inverse @ m
    return m


def colormap_pixels():
    img = bpy.data.images.load(COLORMAP)
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    bpy.data.images.remove(img)
    return px


def import_kenney(name, close_door, palette, scene):
    """Kenney glb 하나를 메시 하나로 합친다. 면마다 '칸' 을 단다: 팔레트 색(r,g,b 를 16 단계로) 또는 'glass'.

    돌려주는 값: (Mesh, 칸 이름 목록, 칸마다 넓이)
    """
    before = {c: set(getattr(bpy.data, c)) for c in ("objects", "meshes", "materials", "images")}
    with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0], collection=scene.collection):
        bpy.ops.import_scene.gltf(filepath=project_path(KIT_DIR, name + ".glb"))
    new = {c: [b for b in getattr(bpy.data, c) if b not in before[c]] for c in before}
    if close_door:
        for obj in new["objects"]:
            if obj.name.startswith("door") and obj.type == "MESH":
                obj.rotation_mode = "QUATERNION"
                obj.rotation_quaternion = (1, 0, 0, 0)

    h, w = palette.shape[:2]
    slots, areas = [], {}
    bm = bmesh.new()
    for obj in sorted(new["objects"], key=lambda o: o.name):
        if obj.type != "MESH":
            continue
        tmp = obj.data.copy()
        tmp.transform(world_matrix(obj))
        if tmp.uv_layers.active is not None:
            keep = tmp.uv_layers.active.name
            for other in [l.name for l in tmp.uv_layers if l.name != keep]:
                tmp.uv_layers.remove(tmp.uv_layers[other])
            tmp.uv_layers[keep].name = "UVMap"
        part = bmesh.new()
        part.from_mesh(tmp)
        uv = part.loops.layers.uv.active
        for f in part.faces:
            mname = (tmp.materials[f.material_index].name if tmp.materials else "colormap").split(".")[0]
            if mname == "glass":
                key = "glass"
            else:
                u = sum(l[uv].uv.x for l in f.loops) / len(f.loops)
                v = sum(l[uv].uv.y for l in f.loops) / len(f.loops)
                c = palette[min(h - 1, max(0, int(v % 1.0 * h))), min(w - 1, max(0, int(u % 1.0 * w)))]
                key = "c" + "".join(f"{int(x * 15 + 0.5):x}" for x in c[:3])
            if key not in slots:
                slots.append(key)
            f.material_index = slots.index(key)
            areas[key] = areas.get(key, 0.0) + f.calc_area()
        merged = bpy.data.meshes.new(PREFIX + "tmp_part")
        part.to_mesh(merged)
        part.free()
        bm.from_mesh(merged)
        bpy.data.meshes.remove(merged)
        bpy.data.meshes.remove(tmp)
    mesh = bpy.data.meshes.new(f"{PREFIX}tmp_src_{name}")
    bm.to_mesh(mesh)
    bm.free()
    for obj in new["objects"]:
        bpy.data.objects.remove(obj)
    for c in ("meshes", "materials", "images"):
        for block in new[c]:
            if block.name in getattr(bpy.data, c):
                getattr(bpy.data, c).remove(block)
    return mesh, slots, areas


def box_uv(bm, faces, tile, local_size=None):
    """면이 향하는 축으로 투영해 UV 를 단다. tile 은 텍스처 한 장이 덮는 길이(m). local_size 를 주면 면마다 한 장."""
    uv = bm.loops.layers.uv.verify()
    for f in faces:
        n = f.normal
        axis = max(range(3), key=lambda i: abs(n[i]))
        for loop in f.loops:
            co = loop.vert.co
            u, v = (co.x, co.y) if axis == 2 else (co.y, co.z) if axis == 0 else (co.x, co.z)
            loop[uv].uv = (u / local_size + 0.5, v / local_size + 0.5) if local_size else (u / tile, v / tile)


def piece_object(name, mesh, collection):
    obj = bpy.data.objects.new(PREFIX + name, mesh)
    collection.objects.link(obj)
    return obj


def kenney_original(pid, src, omats, collection):
    mesh, slots, _ = src
    m = mesh.copy()
    m.name = PREFIX + "orig_" + pid
    m.materials.clear()
    for key in slots:
        m.materials.append(omats["glass"] if key == "glass" else omats["colormap"])
    return piece_object("orig_" + pid, m, collection)


def kenney_repainted(pid, src, body, trim, mats, collection):
    """담 면에는 몸통 재질, 문이나 창 구멍을 두른 안쪽 면에만 테 재질을 칠한다.

    Kenney 팔레트는 '담 면'과 '테'로 나뉘어 있지 않고 음영마다 색이 갈려 있어서
    (`blender/inspect_kit_faces.py` 로 봤다), 색 칸의 넓이로 고르면 담 면에 나무가 칠해진다.
    그래서 면 방향과 자리로 나눈다:
      - 조각이 얇은 쪽(담은 두께, 바닥은 높이)을 향한 면 = 담 면이나 바닥 면 -> 몸통
      - 바깥 테두리(조각 상자의 겉면)에 닿은 면 -> 몸통
      - 그 밖(구멍을 두른 안쪽 면) -> 테. 좁은 나무 테나 돌 테가 된다
    유리만 팔레트 칸으로 가려 덧문으로 바꾼다.
    """
    mesh, slots, _ = src
    bm = bmesh.new()
    bm.from_mesh(mesh)
    # 세트의 기준점 바로잡기: 바닥은 윗면이 0.1m 떠 있어 0 으로
    if pid.startswith("floor_"):
        off = -max(v.co.z for v in bm.verts)
        for v in bm.verts:
            v.co.z += off
    # 한 층을 KIT_ROW(2.4m) 에서 WALL_ROW(3.0m) 로 늘인다. 문과 창 구멍은 그대로 두려고
    # KEEP_BELOW 아래는 손대지 않고 그 위(민무늬 담)만 늘인다
    if abs(max(v.co.z for v in bm.verts) - KIT_ROW) < 1e-3 and WALL_ROW != KIT_ROW:
        k = (WALL_ROW - KEEP_BELOW) / (KIT_ROW - KEEP_BELOW)
        for v in bm.verts:
            if v.co.z > KEEP_BELOW:
                v.co.z = KEEP_BELOW + (v.co.z - KEEP_BELOW) * k
    # 속이 찬 덩어리로 만든다. 세트의 조각은 면마다 꼭짓점이 따로여서 먼저 붙이고, 뚫린 바닥을 메운다.
    # 세우기 검사가 '속이 찼는지' 를 면의 수로 세기 때문이다 (harness/mapbuild.mjs). UV 는 아래에서 다시 단다
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-4)
    holes = [e for e in bm.edges if len(e.link_faces) == 1]
    if holes:
        bmesh.ops.holes_fill(bm, edges=holes, sides=0)
    bm.normal_update()
    lo = [min(v.co[i] for v in bm.verts) for i in range(3)]
    hi = [max(v.co[i] for v in bm.verts) for i in range(3)]
    plane = min(range(3), key=lambda i: hi[i] - lo[i])
    order = []
    for f in bm.faces:
        c = f.calc_center_median()
        n = f.normal
        face_of_wall = max(range(3), key=lambda i: abs(n[i])) == plane
        on_rim = any(abs(c[i] - lo[i]) < 1e-3 or abs(c[i] - hi[i]) < 1e-3 for i in range(3))
        if slots[f.material_index] == "glass":
            mat = mats["shutter"]
        else:
            mat = mats[body] if (face_of_wall or on_rim) else mats[trim]
        if mat not in order:
            order.append(mat)
        f.material_index = order.index(mat)
        f.smooth = False
        box_uv(bm, [f], mat["tile"])
    m = bpy.data.meshes.new(PREFIX + pid)
    bm.to_mesh(m)
    bm.free()
    for mat in order:
        m.materials.append(mat)
    return piece_object(pid, m, collection), sorted({mat.name[len(PREFIX):] for mat in order})


# ---------------------------------------------------------------- 직접 만드는 조각


def add_box(bm, size, center, mat_index, tile=None, local=False):
    part = bmesh.new()
    bmesh.ops.create_cube(part, size=1.0)
    bmesh.ops.scale(part, vec=size, verts=part.verts)
    bmesh.ops.translate(part, vec=Vector(center), verts=part.verts)
    part.normal_update()
    box_uv(part, part.faces, tile, local_size=max(size) if local else None)
    for f in part.faces:
        f.material_index = mat_index
    tmp = bpy.data.meshes.new(PREFIX + "tmp_box")
    part.to_mesh(tmp)
    part.free()
    bm.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)


def finish(pid, bm, materials, collection):
    m = bpy.data.meshes.new(PREFIX + pid)
    bm.normal_update()
    for f in bm.faces:
        f.smooth = False
    bm.to_mesh(m)
    bm.free()
    for mat in materials:
        m.materials.append(mat)
    return piece_object(pid, m, collection), sorted(mat.name[len(PREFIX):] for mat in materials)


def build_custom(pid, mats, collection):
    bm = bmesh.new()
    if pid.startswith("trim_"):
        # 2m x 0.3m x 0.3m 짜리 띠. 세우기가 눌러 늘여 띠, 난간, 지붕판, 간판, 전깃줄, 덧문으로 쓴다.
        # 쓰는 꼴과 비슷하게 띠 모양으로 둔 것은 겉모습을 그 꼴로 재려는 것이다 (docs/화풍.md 2.3)
        mat = {"trim_plaster": "plaster", "trim_stone": "stone", "trim_timber": "timber",
               "trim_rust": "rust", "trim_dark": "shutter"}[pid]
        add_box(bm, TRIM, (0, 0, TRIM[2] / 2), 0, mats[mat]["tile"])
        return finish(pid, bm, [mats[mat]], collection)
    if pid == "cap":
        # 담 꼭대기 난간. 담(두께 0.1m)보다 양쪽으로 5cm 내밀어 처마처럼 그늘을 떨군다.
        # 세트의 갓돌(border-high)은 같은 모양에 삼각형이 20개였다. 담 칸마다 하나씩 600개라
        # 맵 전체 삼각형의 2할을 썼고, 두 번째 UV 때문에 꼭짓점을 나눠 쓸 수 없어 파일이 첫 로딩 상한을
        # 넘었다. 눈높이에서 보이는 것은 같은 네모 띠여서 상자(삼각형 12개)로 바꿨다 (docs/조각.md)
        add_box(bm, (0.2, 2.0, 0.5), (0, 0, 0.25), 0, mats["stone"]["tile"])
        return finish(pid, bm, [mats["stone"]], collection)
    if pid == "gate_frame":
        # 담 한 칸(2m x 한 층)에 가로 0.9m, 높이 2.1m 구멍. 두께 0.2m 로 게임 충돌(DOORWAY_THICKNESS)과 같다
        t, hw, dh = 0.2, 0.45, 2.1
        add_box(bm, (t, 1.0 - hw, WALL_ROW), (0, -(1.0 + hw) / 2, WALL_ROW / 2), 0, mats["plaster"]["tile"])
        add_box(bm, (t, 1.0 - hw, WALL_ROW), (0, (1.0 + hw) / 2, WALL_ROW / 2), 0, mats["plaster"]["tile"])
        add_box(bm, (t, 2 * hw, WALL_ROW - dh), (0, 0, (WALL_ROW + dh) / 2), 0, mats["plaster"]["tile"])
        return finish(pid, bm, [mats["plaster"]], collection)
    if pid == "gate_open":
        # 실내 출입구 (docs/맵.md 3.15): 담 한 칸에 가로 1.6m, 높이 2.4m 구멍. 두께 0.2m 로 게임 충돌과 같다.
        # 문짝이 없어 몸이 지나간다. 평면도의 collision.openHalfWidth, openHeight 와 같은 값이어야 한다
        t, hw, dh = 0.2, 0.8, 2.4
        add_box(bm, (t, 1.0 - hw, WALL_ROW), (0, -(1.0 + hw) / 2, WALL_ROW / 2), 0, mats["plaster"]["tile"])
        add_box(bm, (t, 1.0 - hw, WALL_ROW), (0, (1.0 + hw) / 2, WALL_ROW / 2), 0, mats["plaster"]["tile"])
        add_box(bm, (t, 2 * hw, WALL_ROW - dh), (0, 0, (WALL_ROW + dh) / 2), 0, mats["plaster"]["tile"])
        return finish(pid, bm, [mats["plaster"]], collection)
    if pid == "wall_window":
        # 창이 뚫린 담 (docs/맵.md 3.15): 창턱 아래, 창 위, 창 좌우 네 토막.
        # 두께는 담과 같은 0.1m 다. 0.2m 로 두면 아래 토막의 바닥면이 담 아래 띠(plinth)의 바닥면과
        # 같은 평면에서 겹쳐 한 면이 사라지고, 세우기 검사의 막힘 지도가 그 칸을 '덜 막힘' 으로 잡는다.
        # 문틀이 0.2m 인 것은 담 아래 띠가 문 칸을 비우기 때문이다. 평면도의 decor.window 의
        # width, sill, height 와 collision.windowThick 과 같은 값이어야 한다
        t, w, sill, h = 0.1, 1.0, 1.1, 1.2
        add_box(bm, (t, 2.0, sill), (0, 0, sill / 2), 0, mats["plaster"]["tile"])
        add_box(bm, (t, 2.0, WALL_ROW - sill - h), (0, 0, (sill + h + WALL_ROW) / 2), 0, mats["plaster"]["tile"])
        add_box(bm, (t, (2.0 - w) / 2, h), (0, -(2.0 + w) / 4, sill + h / 2), 0, mats["plaster"]["tile"])
        add_box(bm, (t, (2.0 - w) / 2, h), (0, (2.0 + w) / 4, sill + h / 2), 0, mats["plaster"]["tile"])
        return finish(pid, bm, [mats["plaster"]], collection)
    if pid == "pillar":
        # 실내 나무 기둥 (docs/맵.md 3.15): 한 변 0.3m, 바닥에서 천장까지. 눈 높이를 넘어 시야를 끊는다
        add_box(bm, (0.3, 0.3, 2.8), (0, 0, 1.4), 0, mats["timber"]["tile"])
        return finish(pid, bm, [mats["timber"]], collection)
    if pid == "table":
        # 실내 나무 탁자: 판 하나와 다리 넷. 눈 높이 아래라 시야는 막지 않고 몸만 막는다
        add_box(bm, (1.2, 0.8, 0.08), (0, 0, 0.76), 0, mats["timber"]["tile"])
        for sx in (-0.5, 0.5):
            for sy in (-0.3, 0.3):
                add_box(bm, (0.08, 0.08, 0.72), (sx, sy, 0.36), 0, mats["timber"]["tile"])
        return finish(pid, bm, [mats["timber"]], collection)
    if pid == "sacks":
        # 실내 자루 더미: 아래 둘과 위 하나를 비스듬히 얹는다 (삼베 자루)
        add_box(bm, (0.5, 0.42, 0.38), (-0.18, 0, 0.19), 0, mats["cloth"]["tile"])
        add_box(bm, (0.5, 0.42, 0.38), (0.2, 0.04, 0.19), 0, mats["cloth"]["tile"])
        add_box(bm, (0.46, 0.4, 0.32), (0, -0.02, 0.54), 0, mats["cloth"]["tile"])
        return finish(pid, bm, [mats["cloth"]], collection)
    if pid == "lamp":
        # 실내 등 (docs/맵.md 3.15): 천장에 매단 줄과 쇠 등갓. 조각의 원점은 천장에 닿는 자리다.
        # 굽기에서는 이 자리에 점 광원을 두어 방 안을 밝힌다 (게임에는 실시간 빛이 없다)
        add_box(bm, (0.04, 0.04, 0.3), (0, 0, -0.15), 0, mats["rust"]["tile"])
        add_box(bm, (0.28, 0.28, 0.16), (0, 0, -0.38), 0, mats["rust"]["tile"])
        return finish(pid, bm, [mats["rust"]], collection)
    if pid == "well":
        # 우물터의 우물 (기획서 5-7 셋째 지시, docs/맵.md 3.17): 돌로 쌓은 둘레를 상자 셋 (가로로 긴 것, 세로로 긴 것, 가운데 네모) 으로
        # 겹쳐 둥근 꼴로. 평면도의 collision.props.well 과 같은 상자다 (그림과 충돌이 같아야 한다, harness/mapsolid.mjs).
        # 위에 어두운 나무 뚜껑을 둘레보다 5mm 높게 얹는다 (같은 높이면 면이 겹쳐 깜박인다)
        # 높이 0.86m (세우기 검사가 발 높이 0.9m 로 자르므로 꼭 그 높이에 윗면을 두지 않는다)
        H = 0.86
        add_box(bm, (1.6, 0.9, H), (0, 0, H / 2), 0, mats["stone"]["tile"])
        add_box(bm, (0.9, 1.6, H), (0, 0, H / 2), 0, mats["stone"]["tile"])
        add_box(bm, (1.36, 1.36, H), (0, 0, H / 2), 0, mats["stone"]["tile"])
        add_box(bm, (0.9, 0.9, 0.005), (0, 0, H + 0.0025), 1, mats["shutter"]["tile"])
        return finish(pid, bm, [mats["stone"], mats["shutter"]], collection)
    if pid == "well_frame":
        # 우물 도르래 틀: 둘레 바깥 동서쪽에 기둥 둘 (0.14m, 2.2m), 그 위 가로대, 가운데 도르래, 줄, 두레박. 평면도의 collision.props.well_frame 과 같다
        for sx in (-0.86, 0.86):
            add_box(bm, (0.14, 0.14, 2.2), (sx, 0, 1.1), 0, mats["timber"]["tile"])
        add_box(bm, (1.86, 0.1, 0.1), (0, 0, 2.15), 0, mats["timber"]["tile"])
        add_box(bm, (0.08, 0.2, 0.2), (0, 0, 2.0), 0, mats["timber"]["tile"])
        add_box(bm, (0.02, 0.02, 0.6), (0, 0, 1.6), 1, mats["rust"]["tile"])
        add_box(bm, (0.3, 0.3, 0.3), (0, 0, 1.15), 0, mats["timber"]["tile"])
        return finish(pid, bm, [mats["timber"], mats["rust"]], collection)
    if pid == "stall":
        # 장터 좌판 (기획서 5-7 셋째 지시: 장터에 이름에 맞는 것이 보이게): 탁자 (실내 탁자와 같은 꼴), 모서리 기둥 넷 (2.25m), 머리 위 천 차양
        # (2.2 ~ 2.45m, 눈 높이 위라 시야를 바꾸지 않는다), 탁자 위 물건 상자 둘. 평면도의 collision.props.stall 과 같은 상자다
        add_box(bm, (1.2, 0.8, 0.08), (0, 0, 0.76), 0, mats["timber"]["tile"])
        for sx in (-0.5, 0.5):
            for sy in (-0.3, 0.3):
                add_box(bm, (0.08, 0.08, 0.72), (sx, sy, 0.36), 0, mats["timber"]["tile"])
        for sx in (-0.7, 0.7):
            for sy in (-0.5, 0.5):
                add_box(bm, (0.06, 0.06, 2.25), (sx, sy, 1.125), 0, mats["timber"]["tile"])
        add_box(bm, (0.3, 0.25, 0.22), (-0.3, 0.05, 0.91), 1, mats["cloth"]["tile"])
        add_box(bm, (0.28, 0.28, 0.18), (0.3, -0.05, 0.89), 0, mats["timber"]["tile"])
        # 차양: 앞뒤 끝(2.2m)에서 가운데 마루(2.45m)로 솟은 천. 마루를 따라 세 군데 묶어 그 사이가 처진다.
        # 평평한 판 차양은 햇빛을 고르게 받아 매끈한 단색 면으로 재졌다 (flat 0.387, docs/화풍.md 2.3, 2026-11-16)
        nx, ny, ties, rise, sag = 12, 8, 3, 0.25, 0.35
        grid = []
        for i in range(nx + 1):
            x = -0.8 + 1.6 * i / nx
            droop = 1 - sag * (1 - math.cos(2 * math.pi * ties * i / nx)) / 2
            row = []
            for j in range(ny + 1):
                y = -0.6 + 1.2 * j / ny
                row.append(bm.verts.new((x, y, 2.2 + rise * (1 - abs(y) / 0.6) * droop)))
            grid.append(row)
        sheet = []
        for i in range(nx):
            for j in range(ny):
                sheet.append(bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1])))
        bm.normal_update()
        uv = bm.loops.layers.uv.verify()
        for f in sheet:
            f.material_index = 1
            for loop in f.loops:
                loop[uv].uv = ((loop.vert.co.x + 0.8) / 2, (loop.vert.co.y + 0.6) / 2)
        return finish(pid, bm, [mats["timber"], mats["cloth"]], collection)
    if pid == "drum":
        # 지붕에 올리는 드럼통. 열 모서리 기둥
        n, r, h = 10, 0.3, 0.9
        ring = [(math.cos(2 * math.pi * i / n) * r, math.sin(2 * math.pi * i / n) * r) for i in range(n)]
        bot = [bm.verts.new((x, y, 0.0)) for x, y in ring]
        top = [bm.verts.new((x, y, h)) for x, y in ring]
        bm.faces.new(list(reversed(bot)))
        bm.faces.new(top)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((bot[i], bot[j], top[j], top[i]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.normal_update()
        box_uv(bm, bm.faces, mats["rust"]["tile"])
        return finish(pid, bm, [mats["rust"]], collection)
    if pid == "corner":
        # 담 두 줄이 만나는 모서리에 서는 기둥. 담 두께(0.1)보다 굵어 모서리 틈을 덮는다
        add_box(bm, (0.24, 0.24, WALL_ROW), (0, 0, WALL_ROW / 2), 0, mats["plaster"]["tile"])
        return finish(pid, bm, [mats["plaster"]], collection)
    if pid == "wall_end":
        # 낮은 담(1.2m)의 끝: 담보다 조금 높은 돌기둥과 머릿돌
        add_box(bm, (0.32, 0.32, 1.3), (0, 0, 0.65), 0, mats["stone"]["tile"])
        add_box(bm, (0.4, 0.4, 0.08), (0, 0, 1.34), 0, mats["stone"]["tile"])
        return finish(pid, bm, [mats["stone"]], collection)
    if pid == "arch":
        # 4m 병목을 가로지르는 돌 아치: 양쪽 담에 걸쳐 한 층(WALL_ROW)에서 솟아 두 층 꼭대기까지. 두께 0.4m, 아래는 9각
        n = 9
        half = 2.0
        prof = [(-half + 2 * half * i / n, WALL_ROW + 1.1 * math.sin(math.pi * i / n)) for i in range(n + 1)]
        top = 2 * WALL_ROW
        verts_f, verts_b = [], []
        for x0 in (-0.2, 0.2):
            ring = [bm.verts.new((x0, y, z)) for y, z in prof] + [bm.verts.new((x0, half, top)), bm.verts.new((x0, -half, top))]
            (verts_f if x0 < 0 else verts_b).extend(ring)
        k = len(verts_f)
        bm.faces.new(verts_f)
        bm.faces.new(list(reversed(verts_b)))
        for i in range(k):
            j = (i + 1) % k
            bm.faces.new((verts_f[i], verts_f[j], verts_b[j], verts_b[i]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.normal_update()
        box_uv(bm, bm.faces, mats["stone"]["tile"])
        return finish(pid, bm, [mats["stone"]], collection)
    if pid == "arcade_roof":
        # 2m 골목 위 3.0m: 담에서 담으로 건너지른 들보 둘과 그 위 **살 지붕**.
        # 널빤지를 띄엄띄엄 걸어 2/3 가까이 트여 있다. 막힌 판자로 덮으면 골목이 새까매져 바닥도 담도 보이지 않는다.
        # 틈은 33cm 로 넓게 둔다. 좁은 틈이 내는 가는 햇살 줄무늬는 라이트맵 한 텍셀(18cm)보다 가늘어 담기지 않는다
        # (docs/맵.md 3.11 의 '지붕 아래 밝기'). 트인 틈으로 햇살이 줄무늬로 떨어지는 것이 그 시절 시장 골목이다
        for y in (-0.6, 0.6):
            add_box(bm, (2.0, 0.14, 0.16), (0, y, 3.0), 0, mats["timber"]["tile"])
        slats, open_ratio = 3, 0.62
        pitch = 2.0 / slats
        for i in range(slats):
            y = -1.0 + pitch * (i + 0.5)
            add_box(bm, (2.0, pitch * (1 - open_ratio), 0.05), (0, y, 3.105), 0, mats["timber"]["tile"])
        return finish(pid, bm, [mats["timber"]], collection)
    if pid == "awning":
        # 2m 골목 위 천막: 한쪽 담(3.3m)에서 맞은쪽 담(2.9m)으로 처지며 걸린 천. 앞뒤 2m.
        # 골목을 따라 2/3m 마다 줄로 묶어 그 사이가 처진다 (물결). 칸 끝(y = ±1)에서는 처짐이 0 이라
        # 천막을 이어 놓아도 맞물린다. 평평한 천은 햇빛을 고르게 받아 만화 같은 단색 면이 된다 (docs/화풍.md 2.3).
        nx, ny, scallops, sag = 6, 12, 3, 0.13
        grid = []
        for i in range(nx + 1):
            x = -1.0 + 2.0 * i / nx
            span = 3.3 - 0.4 * i / nx - 0.18 * math.sin(math.pi * i / nx)
            hang = sag * math.sin(math.pi * i / nx) ** 0.5 if 0 < i < nx else 0.0
            row = []
            for j in range(ny + 1):
                y = -1.0 + 2.0 * j / ny
                row.append(bm.verts.new((x, y, span - hang * (1 - math.cos(2 * math.pi * scallops * j / ny)) / 2)))
            grid.append(row)
        for i in range(nx):
            for j in range(ny):
                bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
        bm.normal_update()
        uv = bm.loops.layers.uv.verify()
        for f in bm.faces:
            for loop in f.loops:
                loop[uv].uv = ((loop.vert.co.x + 1) / 2, (loop.vert.co.y + 1) / 2)
        return finish(pid, bm, [mats["cloth"]], collection)
    if pid in ("crate_big", "crate_small", "crate_metal"):
        s = 0.8 if pid == "crate_small" else 1.2
        mat = mats["rust"] if pid == "crate_metal" else mats["wood"]
        add_box(bm, (s, s, s), (0, 0, s / 2), 0, local=True)
        return finish(pid, bm, [mat], collection)
    raise ValueError(pid)


# ---------------------------------------------------------------- 겉모습 재기


def look_camera(scene, obj):
    deps = bpy.context.evaluated_depsgraph_get()
    pts = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    center = sum(pts, Vector()) / 8
    cam = scene.camera
    az, el = math.radians(LOOK_AZIMUTH), math.radians(LOOK_ELEVATION)
    d = Vector((-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    cam.location = center + d * 30
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = LOOK_RES / LOOK_PX_PER_M


def sun_direction(scene):
    """해가 있는 쪽을 가리키는 단위 벡터 (해 빛이 오는 방향의 반대)"""
    sun = next(o for o in scene.collection.objects if o.type == "LIGHT")
    return -(sun.matrix_world.to_quaternion() @ Vector((0, 0, -1))).normalized()


def make_sunface_material(sun_dir):
    """면이 해를 바라보는 정도(면 방향과 햇빛 방향의 코사인)를 그대로 밝기로 내보내는 재질.

    이것으로 한 장 더 찍어 '해를 받는 쪽' 픽셀을 가린다 (docs/화풍.md 2.4). 빛을 받지 않는 발광이라
    그늘이나 하늘빛이 섞이지 않고, 면 방향만 들어온다.
    """
    mat = bpy.data.materials.new(PREFIX + "sunface")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    dot = nt.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = tuple(sun_dir)
    clamp = nt.nodes.new("ShaderNodeMath")
    clamp.operation = "MAXIMUM"
    clamp.inputs[1].default_value = 0.0
    nt.links.new(geo.outputs["Normal"], dot.inputs[0])
    nt.links.new(dot.outputs["Value"], clamp.inputs[0])
    nt.links.new(clamp.outputs["Value"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def srgb(x):
    """선형 밝기를 그림 파일에 적히는 값으로 (Blender 의 '표준' 색 변환과 같다)"""
    return 12.92 * x if x <= 0.0031308 else 1.055 * x ** (1 / 2.4) - 0.055


def measure(path, sun_path=None):
    """docs/화풍.md 2.3: 매끈한 단색 면의 몫, 밝은 원색의 몫. 2.4: 해를 받는 쪽의 평균 색"""
    img = bpy.data.images.load(path)
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float64).reshape(h, w, 4)
    bpy.data.images.remove(img)
    mask = px[..., 3] > 0.99
    inner = mask.copy()
    for _ in range(2):
        inner = inner & np.roll(inner, 1, 0) & np.roll(inner, -1, 0) & np.roll(inner, 1, 1) & np.roll(inner, -1, 1)
    rgb = px[..., :3]
    lum = rgb @ np.array([0.2126, 0.7152, 0.0722])
    # 5x5 둘레의 평균과 표준편차 (적분 그림)
    def box5(a):
        p = np.pad(a, 2, mode="edge")
        c = np.cumsum(np.cumsum(p, 0), 1)
        c = np.pad(c, ((1, 0), (1, 0)))
        return (c[5:, 5:] - c[:-5, 5:] - c[5:, :-5] + c[:-5, :-5]) / 25.0
    mean = box5(lum)
    std = np.sqrt(np.maximum(box5(lum * lum) - mean * mean, 0))
    flat = (std / (mean + 0.05)) < 0.02
    mx = rgb.max(-1)
    mn = rgb.min(-1)
    sat = np.where(mx > 1e-6, (mx - mn) / np.maximum(mx, 1e-6), 0)
    vivid = (sat > 0.45) & (mx > 0.55)
    n = int(inner.sum())
    out = {"flat": round(float(flat[inner].sum() / n), 3), "vivid": round(float(vivid[inner].sum() / n), 3), "pixels": n}
    if sun_path is not None:
        face = bpy.data.images.load(sun_path)
        fpx = np.array(face.pixels[:], dtype=np.float64).reshape(h, w, 4)
        bpy.data.images.remove(face)
        sunlit = inner & (fpx[..., 0] >= srgb(SUN_FACING_MIN))
        k = int(sunlit.sum())
        if k >= 300:
            r, g, b = (rgb[sunlit].mean(0) ** 1.0).tolist()
            hue, s, v = colorsys.rgb_to_hsv(r, g, b)
            out["sun"] = {"hue": round(hue * 360, 1), "sat": round(s, 3), "val": round(v, 3), "pixels": k}
        else:
            out["sun"] = None
    return out


def render_to(scene, path):
    scene.render.filepath = path
    with bpy.context.temp_override(scene=scene):
        bpy.ops.render.render(write_still=True, scene=scene.name)


def look_of(scene, obj, all_objs, tag, sunface):
    for o in all_objs:
        o.hide_render = o is not obj
    look_camera(scene, obj)
    scene.render.resolution_x = scene.render.resolution_y = LOOK_RES
    scene.render.film_transparent = True
    path = project_path(OUT_DIR, f"{tag}.png")
    render_to(scene, path)
    # 해를 받는 쪽을 가리려고 재질을 잠깐 바꿔 한 장 더 찍는다
    keep = list(obj.data.materials)
    for i in range(len(obj.data.materials)):
        obj.data.materials[i] = sunface
    sun_path = project_path(OUT_DIR, f"{tag}_해.png")
    render_to(scene, sun_path)
    for i, m in enumerate(keep):
        obj.data.materials[i] = m
    return measure(path, sun_path)


def tris_of(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def size_of(obj):
    pts = [Vector(c) for c in obj.bound_box]
    lo = Vector(map(min, *pts))
    hi = Vector(map(max, *pts))
    return [round(v, 2) for v in (hi - lo)]


# ---------------------------------------------------------------- 사진


LINEUP_EL = 36  # 사진 카메라의 높이 각도
LINEUP_YAW = -24  # 조각을 돌려 놓는 각도: 넓은 면이 카메라를 보되 옆면도 조금 보이게
LINEUP_LABEL = 1.5  # 이름을 적을 자리 (m). 두 줄짜리 이름도 들어간다


def local_bounds(mesh, yaw):
    """메시를 yaw 만큼 돌렸을 때의 상자. 돌려 놓고 자리를 잡는 데 쓴다."""
    m = Matrix.Rotation(yaw, 4, "Z")
    pts = [m @ v.co for v in mesh.vertices]
    return Vector(map(min, *pts)), Vector(map(max, *pts))


def lineup(scene, grid, path, hide, res_x=1800):
    """조각들을 격자로 늘어놓고 비스듬히 위에서 한 장 찍는다.

    grid: 줄마다 [(조각, 이름), ...] (빈 칸은 None). 조각은 저마다
      - 긴 쪽이 가로로 오게 돌리고 (담이 옆날만 보이지 않게)
      - 다시 LINEUP_YAW 만큼 비스듬히 돌려 넓은 면과 옆면이 함께 보이게
      - 바닥에 내려놓고 칸 가운데에 맞춘다 (원점에 세운 그대로 두면 서로 겹친다)
    줄 간격은 뒷줄 조각의 머리가 앞줄 이름을 덮지 않을 만큼 둔다.
    hide: 이 장면의 조각 모두. 늘어놓는 것은 인스턴스라 원본은 모두 숨긴다.
    """
    for o in hide:
        o.hide_render = True
    obl = math.radians(LINEUP_YAW)
    placed = {}
    for row in grid:
        for cell in row:
            if cell is None or cell[0] in placed:
                continue
            obj = cell[0]
            lo, hi = local_bounds(obj.data, 0.0)
            yaw = obl + (math.pi / 2 if (hi.y - lo.y) > (hi.x - lo.x) + 1e-6 else 0.0)
            placed[obj] = (yaw, *local_bounds(obj.data, yaw))
    cell_w = max(hi.x - lo.x for _, lo, hi in placed.values()) + 0.9
    el = math.radians(LINEUP_EL)
    # 화면 위아래는 y*sin(el) + z*cos(el) 로 쌓인다. 앞줄 이름이 뒷줄 조각의 머리에 덮이지 않으려면
    # 줄 간격 > 그 줄 조각의 키*cot(el) + 앞뒤 줄 깊이의 반씩 + 이름 자리. 줄마다 따로 잰다
    def span(row, i):
        vals = [(hi[i] - lo[i]) for cell in row if cell is not None for _, lo, hi in [placed[cell[0]]]]
        return max(vals)

    depths = [span(r, 1) for r in grid]
    tops = [span(r, 2) for r in grid]
    ys = [0.0]
    for r in range(1, len(grid)):
        gap = tops[r] * math.cos(el) / math.sin(el) + (depths[r - 1] + depths[r]) / 2 + LINEUP_LABEL + 0.35
        ys.append(ys[-1] - gap)
    cols = max(len(r) for r in grid)
    rows = len(grid)

    coll = bpy.data.collections.new(PREFIX + "lineup_" + os.path.basename(path).split(".")[0])
    scene.collection.children.link(coll)
    label_mat, _, lb = principled("label")
    lb.inputs["Base Color"].default_value = (0.05, 0.05, 0.05, 1)
    made = []
    for r, row in enumerate(grid):
        for c, cell in enumerate(row):
            if cell is None:
                continue
            obj, label = cell
            yaw, lo, hi = placed[obj]
            cx, cy = c * cell_w, ys[r]
            inst = bpy.data.objects.new(PREFIX + "inst_" + obj.name, obj.data)
            inst.rotation_euler = (0, 0, yaw)
            inst.location = (cx - (lo.x + hi.x) / 2, cy - (lo.y + hi.y) / 2, -lo.z)
            coll.objects.link(inst)
            made.append(inst)
            curve = bpy.data.curves.new(PREFIX + "label_" + obj.name, "FONT")
            curve.body = label
            curve.size = 0.3
            curve.align_x = "CENTER"
            curve.align_y = "TOP"
            curve.materials.append(label_mat)
            t = bpy.data.objects.new(PREFIX + "label_" + obj.name, curve)
            t.location = (cx, cy - depths[r] / 2 - 0.45, 0.01)
            coll.objects.link(t)
            made.append(t)
    # 바닥판 (밝은 회색)
    ground_mat, _, gb = principled("ground")
    gb.inputs["Base Color"].default_value = (0.62, 0.62, 0.6, 1)
    gm = bpy.data.meshes.new(PREFIX + "ground")
    bm = bmesh.new()
    back = ys[0] + depths[0] / 2 + 1.5
    front = ys[-1] - depths[-1] / 2 - LINEUP_LABEL - 0.8
    add_box(bm, (cols * cell_w + 2, back - front, 0.02), ((cols - 1) * cell_w / 2, (back + front) / 2, -0.02), 0, 1.0)
    bm.to_mesh(gm)
    bm.free()
    gm.materials.append(ground_mat)
    g = bpy.data.objects.new(PREFIX + "ground_" + coll.name, gm)
    coll.objects.link(g)
    made.append(g)

    # 화면의 위아래는 y*sin(el) + z*cos(el) 로 쌓인다. 맨 뒷줄 머리부터 맨 앞줄 이름까지가 담겨야 한다
    sky = depths[0] / 2 * math.sin(el) + tops[0] * math.cos(el)
    floorline = (ys[-1] - depths[-1] / 2 - LINEUP_LABEL) * math.sin(el)
    width = cols * cell_w + 1.6
    height = sky - floorline + 0.6
    cam = scene.camera
    cam.data.type = "ORTHO"
    cam.data.sensor_fit = "HORIZONTAL"
    cam.data.ortho_scale = width
    center = Vector(((cols - 1) * cell_w / 2, (sky + floorline) / 2 / math.sin(el), 0.0))
    d = Vector((0, -math.cos(el), math.sin(el)))
    cam.location = center + d * 80
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    scene.render.resolution_x = res_x
    scene.render.resolution_y = int(round(res_x * height / width))
    scene.render.film_transparent = False
    render_to(scene, path)
    for o in made:
        bpy.data.objects.remove(o)
    bpy.data.collections.remove(coll)


# ---------------------------------------------------------------- 모래빛 기준


def build_albedo_plates(scene, sunface):
    """반사율을 아는 민무늬 판을 같은 빛으로 찍어, 반사율과 '해를 받는 쪽 밝기' 의 변환표를 만든다.

    사진마다 찍은 밝기가 달라서(기준 사진 일곱 장의 밝기가 0.47~0.82 로 벌어진다) 밝기 목표를
    사진에 걸 수 없다. 대신 실제 재료의 반사율에 건다 (docs/화풍.md 2.4).
    """
    coll = bpy.data.collections.new(PREFIX + "albedo")
    scene.collection.children.link(coll)
    rows, objs = [], []
    for a in (0.15, 0.20, 0.25, 0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60):
        mat, _, bsdf = principled(f"albedo_{int(a * 100):02d}")
        bsdf.inputs["Base Color"].default_value = (a, a, a, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.9
        bsdf.inputs["Metallic"].default_value = 0.0
        mat["tile"] = 2.0
        bm = bmesh.new()
        add_box(bm, (0.1, 2.0, WALL_ROW), (0, 0, WALL_ROW / 2), 0, 2.0)
        obj, _ = finish(f"albedo_{int(a * 100):02d}", bm, [mat], coll)
        objs.append(obj)
        rows.append({"albedo": a})
    for rec, obj in zip(rows, objs):
        m = look_of(scene, obj, objs, "반사율_%02d" % int(rec["albedo"] * 100), sunface)
        rec["val"] = m["sun"]["val"]
    for o in objs:
        bpy.data.objects.remove(o)
    bpy.data.collections.remove(coll)
    return rows


def build_references(scene, sunface, mats_dir):
    """모래빛 기준 사진(REFERENCES)을 담 한 장 크기의 판에 붙여 같은 빛, 같은 카메라로 재고 사진을 찍는다.

    조각과 견줄 수 있게 담 조각과 같은 크기(2m x 2.4m, 두께 0.1m)와 같은 한 장 2m 로 붙인다.
    기준은 사진의 색 자체라서 받은 색 지도만 쓰고 거칠기, 노멀 지도는 쓰지 않는다.
    """
    coll = bpy.data.collections.new(PREFIX + "references")
    scene.collection.children.link(coll)
    rows, objs = [], []
    for tex_id, label in REFERENCES:
        mat, nt, bsdf = principled("ref_" + tex_id)
        node = nt.nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(project_path(PH_DIR, tex_id, f"{tex_id}_diff_1k.jpg"))
        img.name = f"{PREFIX}ref_{tex_id}"
        node.image = img
        nt.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.9
        bsdf.inputs["Metallic"].default_value = 0.0
        mat["tile"] = 2.0
        bm = bmesh.new()
        add_box(bm, (0.1, 2.0, WALL_ROW), (0, 0, WALL_ROW / 2), 0, 2.0)
        obj, _ = finish("ref_" + tex_id, bm, [mat], coll)
        objs.append(obj)
        rows.append({"id": tex_id, "name": label})
    for rec, obj in zip(rows, objs):
        rec.update(look_of(scene, obj, objs, "기준_" + rec["id"], sunface))
    lineup(scene, [[(o, f"{r['id']}\n{r['name']}") for o, r in list(zip(objs, rows))[i:i + 4]]
                   for i in range(0, len(objs), 4)],
           project_path(DOC_DIR, "모래빛기준.png"), hide=objs, res_x=1400)
    return rows


# ---------------------------------------------------------------- 조립


def build():
    clear_previous()
    scene = make_scene()
    cam = bpy.data.objects.new(PREFIX + "camera", bpy.data.cameras.new(PREFIX + "camera"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    window = bpy.context.window
    if window is not None:
        window.scene = scene
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(DOC_DIR, exist_ok=True)

    sunface = make_sunface_material(sun_direction(scene))
    if REFERENCES_ONLY:
        plates = build_albedo_plates(scene, sunface)
        rows = build_references(scene, sunface, TEX_DIR)
        result = {
            "note": "blender/kit_byeotgol.py --references 가 만든다. 모래빛 기준이 되는 CC0 사진을 담 한 장 크기 판에 "
                    "붙여 조각과 같은 빛, 같은 카메라로 재서 해를 받는 쪽의 평균 색을 적는다 (docs/화풍.md 2.4). 출처는 docs/출처.md.",
            "measure": {"resolution": LOOK_RES, "px_per_m": LOOK_PX_PER_M, "azimuth": LOOK_AZIMUTH,
                        "elevation": LOOK_ELEVATION, "sunFacingMin": SUN_FACING_MIN},
            "albedoPlates": plates,
            "references": rows,
            "renders": os.path.relpath(OUT_DIR, ROOT),
        }
        with open(project_path(DOC_DIR, "모래빛.json"), "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=1)
        return result
    palette = colormap_pixels()
    omats = make_original_materials()
    mats = None if ORIGINALS_ONLY else make_materials()
    root = bpy.data.collections.new(PREFIX + "pieces")
    scene.collection.children.link(root)
    originals_coll = bpy.data.collections.new(PREFIX + "originals")
    scene.collection.children.link(originals_coll)

    sources = {}
    records = {}
    originals = {}
    repainted = {}
    for pid, kfile, label, body, trim, close in KENNEY:
        if kfile not in sources:
            sources[kfile] = import_kenney(kfile, close, palette, scene)
        if kfile not in originals:
            originals[kfile] = kenney_original(kfile, sources[kfile], omats, originals_coll)
        rec = {"name": label, "source": f"Kenney {kfile}", "kenney": kfile}
        if not ORIGINALS_ONLY:
            coll = bpy.data.collections.new(PREFIX + "piece_" + pid)
            root.children.link(coll)
            obj, used = kenney_repainted(pid, sources[kfile], body, trim, mats, coll)
            repainted[pid] = obj
            rec.update({"tris": tris_of(obj), "size": size_of(obj), "materials": used})
        records[pid] = rec
    if not ORIGINALS_ONLY:
        for pid, label in CUSTOM:
            coll = bpy.data.collections.new(PREFIX + "piece_" + pid)
            root.children.link(coll)
            obj, used = build_custom(pid, mats, coll)
            repainted[pid] = obj
            records[pid] = {"name": label, "source": "직접", "tris": tris_of(obj), "size": size_of(obj), "materials": used}

    every = list(originals.values()) + list(repainted.values())
    orig_look = {kfile: look_of(scene, obj, every, "원래_" + kfile, sunface) for kfile, obj in originals.items()}
    for pid, rec in records.items():
        rec["role"] = ROLE[pid]
        if "kenney" in rec:
            rec["original"] = {**orig_look[rec["kenney"]], "tris": tris_of(originals[rec["kenney"]])}
        if pid in repainted:
            rec["look"] = look_of(scene, repainted[pid], every, pid, sunface)

    if not ORIGINALS_ONLY:
        # 나란히: Kenney 파일 하나가 한 줄. 왼쪽이 원래 조각, 오른쪽이 그 파일로 다시 칠한 조각들
        grid = []
        for kfile, obj in originals.items():
            mine = [(repainted[k[0]], k[0]) for k in KENNEY if k[1] == kfile]
            for i in range(0, len(mine), 2):  # 한 파일에서 여럿을 칠했으면 두 개씩 줄을 나눈다
                head = (obj, f"{kfile}\n(Kenney 원래)") if i == 0 else None
                row = [head] + mine[i:i + 2]
                grid.append(row + [None] * (3 - len(row)))
        lineup(scene, grid, project_path(DOC_DIR, "나란히.png"), hide=every, res_x=1200)
        # 늘어놓은: 다시 칠한 조각과 직접 만든 조각 모두
        pieces = [(repainted[pid], pid) for pid in records if pid in repainted]
        cols = 5
        grid = [pieces[i:i + cols] for i in range(0, len(pieces), cols)]
        grid[-1] += [None] * (cols - len(grid[-1]))
        lineup(scene, grid, project_path(DOC_DIR, "늘어놓은.png"), hide=every, res_x=1800)

    for mesh in [m for m in bpy.data.meshes if m.name.startswith(PREFIX + "tmp_")]:
        bpy.data.meshes.remove(mesh)
    for o in every:
        o.hide_render = False

    result = {
        "note": "blender/kit_byeotgol.py 가 만든다. look 은 다시 칠한(또는 직접 만든) 조각, original 은 Kenney 원래 조각의 겉모습 숫자 (docs/화풍.md 2.3, 2.4). sun 은 해를 받는 쪽의 평균 색.",
        "measure": {"resolution": LOOK_RES, "px_per_m": LOOK_PX_PER_M, "azimuth": LOOK_AZIMUTH,
                    "elevation": LOOK_ELEVATION, "sunFacingMin": SUN_FACING_MIN},
        "originalsOnly": ORIGINALS_ONLY,
        "pieces": records,
        "renders": os.path.relpath(OUT_DIR, ROOT),
    }
    with open(project_path(DOC_DIR, "조각.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    if not ORIGINALS_ONLY:
        bpy.data.libraries.write(BLEND_OUT, {scene}, path_remap="RELATIVE_ALL", compress=True)
    return result


if __name__ == "__main__":
    out = build()
    if REFERENCES_ONLY:
        print("REF_RESULT:", json.dumps({"plates": out["albedoPlates"], "refs": out["references"]}, ensure_ascii=False))
    else:
        print("KIT_RESULT:", json.dumps({k: {kk: v.get(kk) for kk in ("tris", "role", "look", "original")} for k, v in out["pieces"].items()}, ensure_ascii=False))
