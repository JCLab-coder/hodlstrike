"""무기 일곱 v1: 소총 "참매", 권총 "물총새", 저격총 "수리", 칼 "부리", 수류탄 "천둥", 섬광탄 "번개", 연막탄 "안개".

v0(상자와 원통 조립)을 갈아 치운다. 실제 크기와 부품(총열, 덮개, 손잡이, 방아쇠울, 방아쇠, 탄창, 개머리,
가늠자와 가늠쇠, 노리쇠)을 갖추고, 금속, 나무, 고분자에 CC0 텍스처를 입힌다. 어느 실제 무기나 게임 속 무기의
모양도 본뜨지 않고 이 파일의 치수대로 새로 그린 모양이다. 기준은 docs/화풍.md 의 기준표(총 2,000, 수류탄 500
삼각형, 텍스처 총 512, 수류탄 256).

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/weapons_v1.py
  MCP: runpy.run_path("<프로젝트>/blender/weapons_v1.py", run_name="not_main")["build"]()

좌표 (v0 과 같다):
- 단위는 m. 원점은 손잡이 근처다 (수류탄은 몸 가운데, 저격총은 손목 아래). 손이 닿는 자리는 grip_r, grip_l 표시가 정한다.
- 앞(총구, 칼끝)은 Blender 의 +y, three.js 의 -z. 위는 Blender 의 +z, three.js 의 +y. 오른쪽은 +x.
- 맨 위 물체(<id>_v1)의 extras 에 1인칭 화면에서 놓을 자리(viewOffset, three.js 좌표), 앞을 들어 올리는 각도(viewTilt, 도, x 축 둘레), 총구를 돌리는 각도(viewYaw, 도, 위 축 둘레, 양수가 왼쪽), 앞뒤 축 둘레로 비트는 각도(viewRoll, 도, 양수면 윗면이 오른쪽)를 적는다.

다음 수업의 손 동작에 쓰려고 따로 움직이는 부품 (모두 맨 위 물체의 자식, 이름 뒤에 _<id>):
- magazine_<id> : 탄창. 원점은 탄창 윗면 가운데. 빼면 travel 방향으로 내려간다.
- bolt_<id>     : 노리쇠 (소총은 장전 손잡이, 권총은 슬라이드, 저격총은 노리쇠 손잡이). 원점이 움직이는 기준.
- trigger_<id>  : 방아쇠. 원점이 도는 축.
- lever_<id>, pin_<id> : 수류탄의 손잡이 쇠와 안전핀.
- grip_r_<id>, grip_l_<id> : 오른손, 왼손 손바닥 가운데가 닿는 점을 나타내는 빈 물체 (blender/arms_v1.py 가 손을 여기에 맞춘다).
- muzzle_<id>   : 총구 끝 빈 물체 (총구 불꽃). 칼은 tip_knife.
부품의 extras: role(무엇인지), travel(다 움직였을 때 원점이 옮겨 가는 양, three.js 좌표 m), turn(도는 각도, 도).

내보내는 것:
- assets/<id>_v1.glb (무기마다 장면 weapons_v1_<id> 하나씩), assets/weapons_v1.blend (일곱 장면을 함께)
- assets/textures/ 의 무기 텍스처 (1k 원본을 512, 256 으로 줄이고, 거칠기와 금속을 한 장으로 합친 것)

지키는 것:
- 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
- 이 스크립트가 만드는 물체에는 "hodl_owner" 표시를 단다. 다시 실행하면 그 물체와 "w1_" 로 시작하는
  데이터, 이 스크립트의 장면만 지우고 새로 만든다. 다른 장면과 물체는 건드리지 않는다.
"""

import json
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Matrix

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


IMPORTED = project_path("assets", "imported")
TEX_DIR = project_path("assets", "textures")
BLEND_OUT = project_path("assets", "weapons_v1.blend")

OWNER = "weapons_v1"
PREFIX = "w1_"
WEAPON_IDS = ("rifle", "pistol", "sniper", "smg", "knife", "frag", "flash", "smoke")
SMOOTH_ANGLE = 40  # 이보다 많이 꺾인 모서리는 각지게, 덜 꺾이면 부드럽게 보인다


def scene_name(weapon_id):
    # 맨 위 물체 이름(<id>_v1)과 달라야 한다. 같으면 three.js 가 이름 뒤에 _1 을 붙인다.
    return f"weapons_v1_{weapon_id}"


def glb_path(weapon_id):
    return project_path("assets", f"{weapon_id}_v1.glb")


# 1인칭 화면에서 카메라에 대한 무기 원점의 자리 (three.js 좌표, m)
VIEW_OFFSET = {
    # 손과 총은 세로 시야각 40도 카메라로 그린다 (세상은 75도, client/src/config.js 의 VIEW.viewmodelFov).
    # 소총, 저격총, 권총은 그 카메라의 화면 목표 자리에 맞춰 찾았다 (harness/fit_view.py, docs/하네스.md 7장).
    # 소총과 저격총은 화면 오른쪽 아래 4분의 1 쯤을 크게: 총구가 조준점 오른쪽 아래(가로 60~63%, 세로 60~62%),
    # 덮개 밑 왼손, 탄창과 오른손이 쥔 손잡이가 화면 아래 끝 안, 몸통 뒤는 오른쪽 끝, 개머리 끝은 화면 밖
    "rifle": (0.35, -0.17, -0.74),
    # 권총은 오른쪽 아래에서 조준점 아래 오른쪽으로 비스듬히 (2026-10-10 저자 판정 '화면 한가운데 아래에서 위로 서 있다' 뒤
    # harness/fit_view.py 의 새 목표로 찾은 (0.21, -0.2, -0.74) 에서 소매가 화면 끝 밖으로 더 빨리 나가게 오른쪽 아래로 옮겼다
    # (손 자리 사진의 소매 4.1% → 3.4%). 그 전 (0.08, -0.16, -0.66), 숙임 -9, 돌림 0, 비틀기 0)
    "pistol": (0.24, -0.21, -0.74),
    "sniper": (0.25, -0.19, -0.55),
    # 기관단총 '제비' (4-6): 총이 짧아 소총 자리 (0.35, -0.17, -0.74) 에 두면 총구가 가로 72%, 세로 64% 로 구석에 작게 앉았다.
    # 왼쪽 가까이로 옮겨 총구가 소총처럼 가로 63% 언저리에 오게 (Blender 의 눈 그림 harness-output/arms_v1/smg_eye.png 로 맞춤)
    "smg": (0.27, -0.16, -0.70),
    # 칼과 수류탄은 세상 시야각(75도)에서 맞춘 자리에서 앞뒤 거리만 tan(37.5°)/tan(20°) = 2.11배 늘린다 (수류탄은 넓이가 4% 아래로 줄어 조금 당긴 0.72m).
    # 옆과 아래 자리는 그대로 두어야 좁은 시야각에서도 화면 자리와 크기가 그대로다
    "knife": (0.17, -0.2, -0.759),
    "frag": (0.19, -0.18, -0.72),  # 수류탄은 셋 다 같은 자리에 오른손으로 든다
    "flash": (0.19, -0.18, -0.72),
    "smoke": (0.19, -0.18, -0.72),
}


# 1인칭 화면에서 무기 앞을 들어 올리는 각도 (도, x 축 둘레). 칼은 날이 앞위로 서게 쥔다.
# 총은 거의 앞을 보고 총구가 조준점 아래쪽을 향하게 조금 숙인다 (음수).
VIEW_TILT = {"knife": 37.0, "rifle": -2.0, "sniper": -2.0, "pistol": -2.0, "smg": -2.0}
# 1인칭 화면에서 총구를 돌리는 각도 (도, 위 축 둘레, 양수가 왼쪽). 조금 바깥(오른쪽)으로 돌려 총이 화면을
# 대각선으로 가로질러 왼쪽 위를 겨누는 것처럼 보이지 않게 한다.
VIEW_YAW = {"rifle": 12.0, "sniper": 12.0, "pistol": -2.0, "smg": 12.0}  # 권총은 바깥(오른쪽)으로 조금: 총구가 조준점 아래 오른쪽을 겨눈다
# 1인칭 화면에서 총을 앞뒤 축 둘레로 비트는 각도 (도, 양수면 윗면이 오른쪽 바깥으로). 왼쪽 위에서 보는 눈에
# 총몸 왼쪽 옆면과 탄창이 보인다. 돌리는 순서: viewRoll, viewTilt, viewYaw (Blender Rz·Rx·Ry,
# three.js Euler(tilt, yaw, -roll, 'YXZ'). three.js 의 z 축은 뒤를 보므로 부호가 바뀐다)
VIEW_ROLL = {"rifle": 16.0, "sniper": 16.0, "pistol": -10.0, "smg": 16.0}  # 권총은 윗면을 안쪽으로 조금 비틀어 손잡이 밑이 오른쪽 아래로 빠진다


def three(v):
    """Blender 좌표 (x, y, z) 를 three.js 좌표 (x, z, -y) 로"""
    x, y, z = v
    return [round(x, 4), round(z, 4), round(-y, 4)]


# ---------------------------------------------------------------- 정리


def clear_previous():
    for weapon_id in WEAPON_IDS:
        scene = bpy.data.scenes.get(scene_name(weapon_id))
        if scene is not None:
            bpy.data.scenes.remove(scene)
    for obj in [o for o in bpy.data.objects if o.get("hodl_owner") == OWNER]:
        bpy.data.objects.remove(obj)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.collections):
        for block in [b for b in coll if b.name.startswith(PREFIX)]:
            coll.remove(block)


# ---------------------------------------------------------------- 텍스처

# 받은 원본 (docs/출처.md). 지도마다 (폴더, 파일 이름)
SOURCES = {
    "steel": {  # ambientCG Metal038, 긁힌 강철
        "color": ("ambientcg/Metal038", "Metal038_1K-JPG_Color.jpg"),
        "normal": ("ambientcg/Metal038", "Metal038_1K-JPG_NormalGL.jpg"),
        "rough": ("ambientcg/Metal038", "Metal038_1K-JPG_Roughness.jpg"),
        "metal": ("ambientcg/Metal038", "Metal038_1K-JPG_Metalness.jpg"),
    },
    "polymer": {  # ambientCG Plastic012B, 긁힌 검은 고분자
        "color": ("ambientcg/Plastic012B", "Plastic012B_1K-JPG_Color.jpg"),
        "normal": ("ambientcg/Plastic012B", "Plastic012B_1K-JPG_NormalGL.jpg"),
        "rough": ("ambientcg/Plastic012B", "Plastic012B_1K-JPG_Roughness.jpg"),
    },
    "walnut": {  # Poly Haven walnut_veneer, 호두나무 결
        "color": ("polyhaven/walnut_veneer", "walnut_veneer_diff_1k.jpg"),
        "normal": ("polyhaven/walnut_veneer", "walnut_veneer_nor_gl_1k.jpg"),
        "arm": ("polyhaven/walnut_veneer", "walnut_veneer_arm_1k.jpg"),
    },
}


def _load_scaled(src, size, non_color):
    img = bpy.data.images.load(project_path(IMPORTED, *src))
    img.name = PREFIX + "tmp"
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    img.scale(size, size)
    px = np.empty(size * size * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    return px.reshape(size, size, 4)


def _save(name, px, non_color):
    """px(높이, 너비, 4)를 assets/textures/<name>.jpg 로 저장하고 다시 불러온다."""
    size = px.shape[0]
    dst = project_path(TEX_DIR, f"{name}.jpg")
    os.makedirs(TEX_DIR, exist_ok=True)
    img = bpy.data.images.new(PREFIX + "tmp_out", size, size, alpha=False)
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(px.ravel())
    img.filepath_raw = dst
    img.file_format = "JPEG"
    bpy.context.scene.render.image_settings.quality = 85
    img.save()
    bpy.data.images.remove(img)
    img = bpy.data.images.load(dst)
    img.name = PREFIX + name
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    return img


def make_textures(tex_id, color_size):
    """색은 color_size, 노멀과 차폐 거칠기 금속(arm)은 256. 돌려주는 것: {"color", "normal", "arm"} 이미지"""
    s = SOURCES[tex_id]
    out = {}
    # pixels 는 파일에 적힌 값 그대로라 줄여 저장해도 색이 바뀌지 않는다 (2026-10-10 원본과 평균색을 대 봄).
    out["color"] = _save(f"{tex_id}_diff_{color_size}", _load_scaled(s["color"], color_size, False), False)
    out["normal"] = _save(f"{tex_id}_nor_gl_256", _load_scaled(s["normal"], 256, True), True)
    if "arm" in s:
        arm = _load_scaled(s["arm"], 256, True)
    else:
        rough = _load_scaled(s["rough"], 256, True)
        arm = np.ones_like(rough)
        arm[..., 1] = rough[..., 0]
        arm[..., 2] = _load_scaled(s["metal"], 256, True)[..., 0] if "metal" in s else 0.0
    out["arm"] = _save(f"{tex_id}_arm_256", arm, True)
    return out


# ---------------------------------------------------------------- 재질


def textured_material(name, tex, tint, roughness_scale=1.0, metallic_scale=1.0, normal_strength=0.6, tile=0.35):
    """CC0 텍스처 + 색 곱하기(tint). glTF 로 나가면 baseColorFactor, metallic/roughnessFactor 가 된다."""
    mat = bpy.data.materials.new(PREFIX + name)
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    def image_node(img):
        n = nt.nodes.new("ShaderNodeTexImage")
        n.image = img
        return n

    color = image_node(tex["color"])
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.inputs["B"].default_value = (*tint, 1.0)
    nt.links.new(color.outputs["Color"], mix.inputs["A"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])

    arm = image_node(tex["arm"])
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(arm.outputs["Color"], sep.inputs["Color"])
    rough = nt.nodes.new("ShaderNodeMath")
    rough.operation = "MULTIPLY"
    rough.inputs[1].default_value = roughness_scale
    nt.links.new(sep.outputs["Green"], rough.inputs[0])
    nt.links.new(rough.outputs["Value"], bsdf.inputs["Roughness"])
    metal = nt.nodes.new("ShaderNodeMath")
    metal.operation = "MULTIPLY"
    metal.inputs[1].default_value = metallic_scale
    nt.links.new(sep.outputs["Blue"], metal.inputs[0])
    nt.links.new(metal.outputs["Value"], bsdf.inputs["Metallic"])

    nor = image_node(tex["normal"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = normal_strength
    nt.links.new(nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mat["tile"] = tile  # 텍스처 한 장이 덮는 길이 (m)
    return mat


def make_materials():
    steel = make_textures("steel", 512)
    steel_s = make_textures("steel", 256)
    polymer = make_textures("polymer", 512)
    walnut = make_textures("walnut", 512)
    # 금속성은 텍스처 값 × scale. Metal038 의 금속 지도는 거의 1 이다.
    gun = {
        "steel": textured_material("steel", steel, (0.42, 0.43, 0.46)),  # 검게 처리한 총 쇠
        "dark": textured_material("dark", steel, (0.16, 0.16, 0.17), roughness_scale=1.1),  # 총구, 구멍, 홈
        "blade": textured_material("blade", steel, (1.0, 1.0, 1.0), roughness_scale=0.6),  # 칼날
        "polymer": textured_material("polymer", polymer, (1.0, 1.0, 1.0), metallic_scale=0.0, tile=0.25),
        "walnut": textured_material("walnut", walnut, (0.5, 0.34, 0.24), metallic_scale=0.0, normal_strength=0.9, tile=0.7),
    }
    # 기관단총 제비는 색 텍스처도 256 (2026-11-10 기획서 4-6: 첫 로딩 10MB 안에 들게. 화면에서 소총보다 작다)
    polymer_s = make_textures("polymer", 256)
    gun["s_steel"] = textured_material("s_steel", steel_s, (0.42, 0.43, 0.46))
    gun["s_dark"] = textured_material("s_dark", steel_s, (0.16, 0.16, 0.17), roughness_scale=1.1)
    gun["s_polymer"] = textured_material("s_polymer", polymer_s, (1.0, 1.0, 1.0), metallic_scale=0.0, tile=0.25)
    # 수류탄은 256 텍스처만 쓴다 (화풍 기준표). 칠한 쇠는 금속성을 낮춘다.
    nade = {
        "olive": textured_material("n_olive", steel_s, (0.26, 0.3, 0.16), metallic_scale=0.25),
        "alu": textured_material("n_alu", steel_s, (1.0, 1.0, 1.0), metallic_scale=0.35),  # 밝은 회색 칠
        "smoke": textured_material("n_smoke", steel_s, (0.3, 0.36, 0.32), metallic_scale=0.25),
        "yellow": textured_material("n_yellow", steel_s, (0.95, 0.72, 0.1), metallic_scale=0.2),
        "fuse": textured_material("n_fuse", steel_s, (0.6, 0.6, 0.62)),
        "dark": textured_material("n_dark", steel_s, (0.12, 0.12, 0.13)),
    }
    return gun, nade


# ---------------------------------------------------------------- 메시 조각


def box_uv(bm, tile):
    """면이 향하는 축으로 투영해 UV 를 단다. 옆면은 u 가 무기의 길이 방향(y)을 따른다."""
    uv = bm.loops.layers.uv.verify()
    bm.normal_update()
    for f in bm.faces:
        n = f.normal
        axis = max(range(3), key=lambda i: abs(n[i]))
        for loop in f.loops:
            co = loop.vert.co
            if axis == 0:
                u, v = co.y, co.z
            elif axis == 1:
                u, v = co.x, co.z
            else:
                u, v = co.y, co.x
            loop[uv].uv = (u / tile, v / tile)


class Part:
    """한 물체에 들어갈 조각을 모은다. 조각마다 재질 하나. 좌표는 그 물체의 원점 기준."""

    def __init__(self, origin=(0.0, 0.0, 0.0)):
        self.bm = bmesh.new()
        self.materials = []
        self.origin = origin  # 무기 좌표로 적은 조각을 이만큼 빼서 물체 원점 기준으로 둔다

    def _merge(self, part, mat):
        bmesh.ops.translate(part, vec=[-c for c in self.origin], verts=part.verts)
        box_uv(part, mat.get("tile", 0.3))
        if mat not in self.materials:
            self.materials.append(mat)
        for f in part.faces:
            f.material_index = self.materials.index(mat)
        tmp = bpy.data.meshes.new(PREFIX + "tmp")
        part.to_mesh(tmp)
        part.free()
        self.bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)

    def box(self, center, size, mat, rot_x=0.0, rot_y=0.0, rot_z=0.0):
        """가운데 center, 크기 size(x 폭, y 길이, z 높이) 인 상자. rot_x, rot_y, rot_z 는 각 축 둘레 기울기(도)."""
        part = bmesh.new()
        bmesh.ops.create_cube(part, size=1.0)
        bmesh.ops.scale(part, vec=size, verts=part.verts)
        m = (Matrix.Translation(center) @ Matrix.Rotation(math.radians(rot_z), 4, "Z")
             @ Matrix.Rotation(math.radians(rot_y), 4, "Y") @ Matrix.Rotation(math.radians(rot_x), 4, "X"))
        bmesh.ops.transform(part, matrix=m, verts=part.verts)
        self._merge(part, mat)

    def tube(self, y0, y1, r0, mat, z, r1=None, x=0.0, seg=12, squash_x=1.0):
        """y0 에서 y1 까지 y 축을 따라 놓인 원통(r1 을 주면 원뿔대). 축은 (x, z)."""
        part = bmesh.new()
        bmesh.ops.create_cone(part, cap_ends=True, segments=seg, radius1=r0, radius2=r0 if r1 is None else r1, depth=y1 - y0)
        bmesh.ops.scale(part, vec=(squash_x, 1.0, 1.0), verts=part.verts)
        # create_cone 은 -z 쪽이 radius1. x 축으로 -90도 돌리면 -z 가 -y 로 간다.
        m = Matrix.Translation((x, (y0 + y1) / 2, z)) @ Matrix.Rotation(math.radians(-90), 4, "X")
        bmesh.ops.transform(part, matrix=m, verts=part.verts)
        self._merge(part, mat)

    def post(self, z0, z1, r0, mat, x=0.0, y=0.0, r1=None, seg=12):
        """z0 에서 z1 까지 위로 선 원통(원뿔대). 축은 (x, y)."""
        part = bmesh.new()
        bmesh.ops.create_cone(part, cap_ends=True, segments=seg, radius1=r0, radius2=r0 if r1 is None else r1, depth=z1 - z0)
        bmesh.ops.translate(part, vec=(x, y, (z0 + z1) / 2), verts=part.verts)
        self._merge(part, mat)

    def xtube(self, x0, x1, r, mat, y, z, seg=8):
        """x0 에서 x1 까지 옆으로 놓인 원통. 축은 (y, z)."""
        part = bmesh.new()
        bmesh.ops.create_cone(part, cap_ends=True, segments=seg, radius1=r, radius2=r, depth=x1 - x0)
        m = Matrix.Translation(((x0 + x1) / 2, y, z)) @ Matrix.Rotation(math.radians(90), 4, "Y")
        bmesh.ops.transform(part, matrix=m, verts=part.verts)
        self._merge(part, mat)

    def ball(self, center, radius, mat, stretch_z=1.0, u=12, v=8):
        part = bmesh.new()
        bmesh.ops.create_uvsphere(part, u_segments=u, v_segments=v, radius=radius)
        bmesh.ops.scale(part, vec=(1.0, 1.0, stretch_z), verts=part.verts)
        bmesh.ops.translate(part, vec=center, verts=part.verts)
        self._merge(part, mat)

    def hull(self, profile, width, mat, x=0.0):
        """옆에서 본 다각형(y, z 목록)을 x 방향으로 두께를 준 덩어리. width 는 숫자 또는 (y, z) → 폭 함수."""
        w = width if callable(width) else (lambda y, z: width)
        part = bmesh.new()
        left = [part.verts.new((x - w(y, z) / 2, y, z)) for y, z in profile]
        right = [part.verts.new((x + w(y, z) / 2, y, z)) for y, z in profile]
        part.faces.new(list(reversed(left)))
        part.faces.new(right)
        n = len(profile)
        for i in range(n):
            j = (i + 1) % n
            part.faces.new((left[i], left[j], right[j], right[i]))
        bmesh.ops.recalc_face_normals(part, faces=part.faces)
        self._merge(part, mat)

    def ring(self, outer, inner, width, mat, x=0.0):
        """바깥 테두리와 안 테두리(같은 점 수, 같은 방향의 y, z 목록) 사이를 x 방향으로 두께를 준 고리 (방아쇠울, 안전핀 고리)."""
        part = bmesh.new()
        n = len(outer)
        lo = [part.verts.new((x - width / 2, y, z)) for y, z in outer]
        ro = [part.verts.new((x + width / 2, y, z)) for y, z in outer]
        li = [part.verts.new((x - width / 2, y, z)) for y, z in inner]
        ri = [part.verts.new((x + width / 2, y, z)) for y, z in inner]
        for i in range(n):
            j = (i + 1) % n
            part.faces.new((lo[i], lo[j], li[j], li[i]))
            part.faces.new((ro[i], ri[i], ri[j], ro[j]))
            part.faces.new((lo[i], ro[i], ro[j], lo[j]))
            part.faces.new((li[i], li[j], ri[j], ri[i]))
        bmesh.ops.recalc_face_normals(part, faces=part.faces)
        self._merge(part, mat)

    def finish(self, name, collection, parent=None, **extras):
        mesh = bpy.data.meshes.new(PREFIX + name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for mat in self.materials:
            mesh.materials.append(mat)
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(SMOOTH_ANGLE))
        obj = make_object(name, mesh, collection, parent)
        obj.location = self.origin
        for k, v in extras.items():
            obj[k] = v
        return obj


def make_object(name, data, collection, parent=None):
    if name in bpy.data.objects:
        raise RuntimeError(f"같은 이름의 물체가 이미 있다. 이름을 그대로 내보내야 하므로 멈춘다: {name}")
    obj = bpy.data.objects.new(name, data)
    obj["hodl_owner"] = OWNER
    collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def empty(name, collection, parent, location, role):
    obj = make_object(name, None, collection, parent)
    obj.empty_display_type = "ARROWS"
    obj.empty_display_size = 0.03
    obj.location = location
    obj["role"] = role
    return obj


def mark_root(root, weapon_id):
    root["hodl_kind"] = "weapon"
    root["weapon_id"] = weapon_id
    root["origin"] = "grip" if weapon_id not in ("frag", "flash", "smoke") else "body"
    root["forward"] = "+y in Blender, -z in three.js"
    root["viewOffset"] = list(VIEW_OFFSET[weapon_id])
    root["viewTilt"] = VIEW_TILT.get(weapon_id, 0.0)
    root["viewYaw"] = VIEW_YAW.get(weapon_id, 0.0)
    root["viewRoll"] = VIEW_ROLL.get(weapon_id, 0.0)


def arc(cy, cz, r, a0, a1, n):
    """(cy, cz) 가운데 반지름 r 의 원호 위 n 점. 각도는 도, y 축에서 z 축 쪽으로."""
    return [(cy + r * math.cos(math.radians(a0 + (a1 - a0) * i / (n - 1))), cz + r * math.sin(math.radians(a0 + (a1 - a0) * i / (n - 1)))) for i in range(n)]


def guard_loop(y0, y1, z_top, z_bot, r):
    """방아쇠울 바깥 테두리: 위는 몸통에 붙는 곧은 줄, 앞과 아래 뒤 모서리는 반지름 r 로 둥글다."""
    pts = [(y0, z_top), (y1 - r * 0.3, z_top)]
    pts += arc(y1 - r, z_bot + r, r, 60, -90, 5)
    pts += arc(y0 + r * 0.8, z_bot + r * 0.8, r * 0.8, -90, -170, 3)
    return pts


def offset_loop(points, d):
    """닫힌 다각형을 가운데 쪽으로 d 만큼 줄인 점들 (방아쇠울 안쪽). 볼록한 고리에만 쓴다."""
    cy = sum(p[0] for p in points) / len(points)
    cz = sum(p[1] for p in points) / len(points)
    out = []
    for y, z in points:
        dy, dz = y - cy, z - cz
        L = math.hypot(dy, dz)
        out.append((y - dy / L * d, z - dz / L * d))
    return out


# ---------------------------------------------------------------- 소총 "참매"
# 길이 0.98m. 총열 축 z=0.085. 쇠 몸통, 호두나무 덮개와 개머리, 고분자 손잡이와 탄창(20발 곧은 상자형).


def build_rifle(coll, g):
    AX = 0.085
    body = Part()
    # 몸통 (쇠): 뒤가 비스듬히 깎이고 위가 평평하다
    body.hull([(-0.125, 0.05), (0.205, 0.05), (0.205, 0.113), (0.185, 0.12), (-0.09, 0.12), (-0.125, 0.108)], 0.05, g["steel"])
    # 탄창 들어가는 목 (쇠)
    body.hull([(0.088, 0.05), (0.178, 0.05), (0.176, 0.028), (0.092, 0.028)], 0.054, g["steel"])
    # 오른쪽 탄피 나가는 구멍과 장전 손잡이 홈 (검은 쇠)
    body.box((0.0255, 0.055, 0.092), (0.002, 0.06, 0.022), g["dark"])
    body.box((0.0255, 0.09, 0.108), (0.002, 0.11, 0.006), g["dark"])
    # 가늠자 (몸통 뒤 위): 받침과 구멍 뚫린 귀 둘
    body.box((0.0, -0.095, 0.126), (0.03, 0.03, 0.012), g["steel"])
    body.box((-0.009, -0.1, 0.142), (0.006, 0.012, 0.022), g["steel"])
    body.box((0.009, -0.1, 0.142), (0.006, 0.012, 0.022), g["steel"])
    body.xtube(-0.006, 0.006, 0.006, g["dark"], y=-0.1, z=0.143)
    # 덮개 (호두나무, 팔각 단면) 와 앞뒤 쇠 띠
    body.tube(0.205, 0.46, 0.031, g["walnut"], z=AX - 0.004, seg=8, squash_x=0.95)
    body.tube(0.205, 0.215, 0.033, g["steel"], z=AX - 0.004, seg=8, squash_x=0.95)
    body.tube(0.45, 0.465, 0.033, g["steel"], z=AX - 0.004, seg=8, squash_x=0.95)
    # 덮개 옆 바람 구멍 셋씩
    for y in (0.29, 0.33, 0.37):
        for sx in (-1, 1):
            body.box((sx * 0.0292, y, AX + 0.004), (0.002, 0.026, 0.008), g["dark"])
    # 총열과 가스 뭉치
    body.tube(0.46, 0.6, 0.0095, g["steel"], z=AX)
    body.box((0.0, 0.485, AX), (0.022, 0.03, 0.03), g["steel"])
    body.tube(0.47, 0.5, 0.006, g["steel"], z=AX + 0.022, seg=8)
    # 가늠쇠: 총열을 감싼 고리 위 낮은 받침, 기둥, 기둥을 덮는 둥근 덮개
    body.tube(0.51, 0.53, 0.014, g["steel"], z=AX, seg=10)
    body.box((0.0, 0.52, AX + 0.02), (0.014, 0.018, 0.016), g["steel"])
    body.box((0.0, 0.52, AX + 0.036), (0.003, 0.004, 0.018), g["steel"])
    # 덮개: 기둥 위로 반원을 그리는 쇠판 여섯 조각 (앞에서 보면 ∩ 모양)
    for i in range(6):
        a = math.radians(180 * (i + 0.5) / 6)
        body.box((0.012 * math.cos(a), 0.52, AX + 0.036 + 0.012 * math.sin(a)), (0.003, 0.016, 0.0068), g["steel"], rot_y=-math.degrees(a))
    # 총구 덮개 (검은 쇠, 옆에 홈)
    body.tube(0.6, 0.65, 0.013, g["dark"], z=AX, seg=8)
    body.box((0.0, 0.632, AX + 0.013), (0.004, 0.022, 0.003), g["steel"])
    # 손잡이 (고분자): 아래가 뒤로 기운다. 손가락 자리 굴곡
    body.hull([(0.026, 0.05), (0.02, 0.02), (0.014, -0.005), (0.016, -0.03), (0.006, -0.065), (-0.03, -0.075),
               (-0.036, -0.04), (-0.026, 0.0), (-0.024, 0.05)], lambda y, z: 0.03 if z > -0.06 else 0.028, g["polymer"])
    # 방아쇠울 (쇠): 손잡이 앞에서 탄창 목까지
    guard = guard_loop(0.022, 0.09, 0.03, -0.002, 0.018)
    body.ring(guard, offset_loop(guard, 0.007), 0.014, g["steel"])
    # 몸통 위아래 이음 줄, 탄창 멈치 단추 (오른쪽), 개머리 멜빵 고리
    for sx in (-1, 1):
        body.box((sx * 0.0252, 0.04, 0.072), (0.001, 0.32, 0.002), g["dark"])
    body.box((0.028, 0.08, 0.04), (0.004, 0.012, 0.01), g["dark"])
    body.box((0.0, -0.3, -0.03), (0.006, 0.02, 0.012), g["steel"])
    # 개머리 (호두나무)와 개머리판 (고분자)
    stock = [(-0.115, 0.115), (-0.115, 0.058), (-0.17, 0.042), (-0.33, -0.04), (-0.33, 0.105), (-0.2, 0.113)]
    body.hull(stock, lambda y, z: 0.044 if y > -0.2 else 0.046, g["walnut"])
    body.hull([(-0.33, -0.042), (-0.342, -0.044), (-0.342, 0.108), (-0.33, 0.107)], 0.048, g["polymer"])
    root = body.finish("rifle_v1", coll)
    mark_root(root, "rifle")
    parts = [root]

    # 탄창 (고분자, 20발 곧은 상자형, 아래가 조금 앞으로)
    top = (0.0, 0.133, 0.03)
    mag = Part(origin=top)
    mag.hull([(0.095, 0.03), (0.172, 0.03), (0.182, -0.08), (0.188, -0.122), (0.118, -0.13), (0.104, -0.08)], 0.026, g["polymer"])
    mag.hull([(0.112, -0.128), (0.192, -0.12), (0.194, -0.132), (0.112, -0.14)], 0.03, g["polymer"])
    parts.append(mag.finish("magazine_rifle", coll, root, role="magazine", travel=three((0.0, 0.02, -0.25))))

    # 장전 손잡이 (오른쪽 홈 앞쪽, 뒤로 당긴다)
    knob = (0.03, 0.13, 0.108)
    bolt = Part(origin=knob)
    bolt.box((0.03, 0.13, 0.108), (0.012, 0.014, 0.008), g["steel"])
    bolt.xtube(0.034, 0.056, 0.0075, g["steel"], y=0.13, z=0.108)
    parts.append(bolt.finish("bolt_rifle", coll, root, role="charging handle", travel=three((0.0, -0.085, 0.0))))

    # 방아쇠 (축이 위)
    pivot = (0.0, 0.05, 0.046)
    trig = Part(origin=pivot)
    trig.hull([(0.046, 0.046), (0.054, 0.046), (0.052, 0.03), (0.046, 0.016), (0.04, 0.018), (0.045, 0.031)], 0.006, g["steel"])
    parts.append(trig.finish("trigger_rifle", coll, root, role="trigger", turn=-12))

    empty("grip_r_rifle", coll, root, (0.017, -0.02, -0.005), "right palm (right side of the grip)")
    empty("grip_l_rifle", coll, root, (-0.01, 0.33, 0.048), "left palm (under the handguard)")
    marker = empty("muzzle_rifle", coll, root, (0.0, 0.65, AX), "muzzle")
    return root, parts, marker


# ---------------------------------------------------------------- 기관단총 "제비" (4-6)
# 길이 0.6m (개머리 포함). 총열 축 z=0.08. 쇠 몸통(손잡이 둘레는 소총과 같은 폭 5cm, 엄지가 닿는 자리) 위에 굵은 둥근 등줄기,
# 짧은 구멍 뚫린 총열 덮개와 고분자 앞 덮개, 곧은 긴 탄창, 접는 쇠 개머리.
# 손잡이, 방아쇠울, 쥐는 점, 부품 이름(magazine_, bolt_, trigger_)과 장전 손잡이 자리는 소총과 같은 규칙이라 1인칭 동작이 그대로 걸린다.
# 어느 실제 총이나 게임 총을 본뜨지 않았다: 상자 몸통 위에 둥근 등줄기를 얹은 우리 모양이다.


def build_smg(coll, g):
    AX = 0.08
    body = Part()
    # 몸통 (쇠): 상자에 위가 둥근 등줄기. 앞이 조금 높다
    body.hull([(-0.1, 0.05), (0.17, 0.05), (0.17, 0.112), (0.15, 0.118), (-0.08, 0.118), (-0.1, 0.105)], 0.05, g["s_steel"])
    body.tube(-0.08, 0.15, 0.021, g["s_steel"], z=0.112, seg=10)
    # 탄창 목 (쇠)
    body.hull([(0.09, 0.05), (0.158, 0.05), (0.156, 0.026), (0.094, 0.026)], 0.05, g["s_steel"])
    # 오른쪽 탄피 구멍과 장전 손잡이 홈 (검은 쇠)
    body.box((0.0255, 0.04, 0.09), (0.002, 0.05, 0.02), g["s_dark"])
    body.box((0.0255, 0.075, 0.104), (0.002, 0.09, 0.006), g["s_dark"])
    # 가늠자 (뒤 위, 낮은 귀 둘)
    body.box((-0.008, -0.06, 0.134), (0.005, 0.012, 0.018), g["s_steel"])
    body.box((0.008, -0.06, 0.134), (0.005, 0.012, 0.018), g["s_steel"])
    # 앞 덮개 (고분자, 왼손이 받친다) 와 구멍 뚫린 총열 덮개 (쇠)
    body.tube(0.17, 0.255, 0.03, g["s_polymer"], z=AX - 0.006, seg=8, squash_x=1.0)
    body.tube(0.255, 0.3, 0.02, g["s_steel"], z=AX, seg=10)
    for y in (0.265, 0.282):
        for a in range(0, 360, 60):
            r = math.radians(a)
            body.box((0.0205 * math.cos(r), y, AX + 0.0205 * math.sin(r)), (0.004, 0.008, 0.004), g["s_dark"], rot_y=-a)
    # 총열 끝과 총구 (검은 쇠), 가늠쇠 기둥
    body.tube(0.3, 0.335, 0.009, g["s_steel"], z=AX)
    body.tube(0.335, 0.35, 0.012, g["s_dark"], z=AX, seg=8)
    body.box((0.0, 0.285, AX + 0.028), (0.004, 0.006, 0.016), g["s_steel"])
    # 손잡이 (고분자, 소총과 같은 모양)
    body.hull([(0.026, 0.05), (0.02, 0.02), (0.014, -0.005), (0.016, -0.03), (0.006, -0.065), (-0.03, -0.075),
               (-0.036, -0.04), (-0.026, 0.0), (-0.024, 0.05)], lambda y, z: 0.03 if z > -0.06 else 0.028, g["s_polymer"])
    # 방아쇠울 (쇠, 소총과 같은 크기)
    guard = guard_loop(0.022, 0.09, 0.03, -0.002, 0.018)
    body.ring(guard, offset_loop(guard, 0.007), 0.014, g["s_steel"])
    # 탄창 멈치 단추 (오른쪽), 몸통 이음 줄
    body.box((0.027, 0.1, 0.04), (0.004, 0.01, 0.01), g["s_dark"])
    for sx in (-1, 1):
        body.box((sx * 0.0252, 0.035, 0.072), (0.001, 0.25, 0.002), g["s_dark"])
    # 접는 쇠 개머리: 몸통 뒤에서 위아래 쇠막대 둘이 뒤로 뻗고 끝에 개머리판
    body.box((0.0, -0.105, 0.075), (0.03, 0.012, 0.05), g["s_steel"])  # 접이 경첩 받침
    for z in (0.098, 0.05):
        for sx in (-1, 1):
            body.box((sx * 0.012, -0.17, z), (0.006, 0.13, 0.008), g["s_steel"])
    body.box((0.0, -0.24, 0.07), (0.036, 0.012, 0.075), g["s_steel"])
    body.box((0.0, -0.247, 0.07), (0.04, 0.004, 0.08), g["s_polymer"])
    root = body.finish("smg_v1", coll)
    mark_root(root, "smg")
    parts = [root]

    # 탄창 (고분자, 곧은 긴 상자형)
    top = (0.0, 0.124, 0.026)
    mag = Part(origin=top)
    mag.hull([(0.097, 0.026), (0.151, 0.026), (0.153, -0.15), (0.099, -0.15)], 0.024, g["s_polymer"])
    mag.hull([(0.095, -0.148), (0.157, -0.148), (0.157, -0.16), (0.095, -0.16)], 0.028, g["s_dark"])
    parts.append(mag.finish("magazine_smg", coll, root, role="magazine", travel=three((0.0, 0.02, -0.25))))

    # 장전 손잡이 (오른쪽 홈 앞쪽, 뒤로 당긴다)
    knob = (0.03, 0.11, 0.104)
    bolt = Part(origin=knob)
    bolt.box((0.03, 0.11, 0.104), (0.012, 0.014, 0.008), g["s_steel"])
    bolt.xtube(0.034, 0.056, 0.0075, g["s_steel"], y=0.11, z=0.104)
    parts.append(bolt.finish("bolt_smg", coll, root, role="charging handle", travel=three((0.0, -0.07, 0.0))))

    # 방아쇠 (축이 위)
    pivot = (0.0, 0.05, 0.046)
    trig = Part(origin=pivot)
    trig.hull([(0.046, 0.046), (0.054, 0.046), (0.052, 0.03), (0.046, 0.016), (0.04, 0.018), (0.045, 0.031)], 0.006, g["s_steel"])
    parts.append(trig.finish("trigger_smg", coll, root, role="trigger", turn=-12))

    empty("grip_r_smg", coll, root, (0.017, -0.02, -0.005), "right palm (right side of the grip)")
    empty("grip_l_smg", coll, root, (-0.01, 0.215, 0.044), "left palm (under the front cover)")
    marker = empty("muzzle_smg", coll, root, (0.0, 0.35, AX), "muzzle")
    return root, parts, marker


# ---------------------------------------------------------------- 권총 "물총새"
# 길이 0.19m, 높이 0.135m. 고분자 몸체, 쇠 슬라이드. 총열 축 z=0.088.


def build_pistol(coll, g):
    AX = 0.088
    frame = Part()
    # 손잡이 축: 탄창 윗면 가운데(MAG_TOP)를 지나 위가 앞으로 18도 기운다. 축 위 d, 축에서 앞으로 s 인 점.
    a = math.radians(18)
    MAG_TOP = (0.004, 0.04)

    def g_pt(d, s_):
        return (MAG_TOP[0] + d * math.sin(a) + s_ * math.cos(a), MAG_TOP[1] + d * math.cos(a) - s_ * math.sin(a))

    # 몸체 (고분자): 슬라이드 밑 레일 덮개
    frame.hull([(-0.04, 0.07), (0.142, 0.07), (0.142, 0.058), (0.09, 0.055), (0.03, 0.052), (-0.04, 0.052)], 0.026, g["polymer"])
    # 손잡이 (고분자): 폭 4.6cm 로 축을 따라 내려가고, 앞에 손가락 받침 굴곡, 뒤 위에 손등 받침
    grip = [g_pt(0.03, 0.022), g_pt(0.0, 0.021), g_pt(-0.02, 0.024), g_pt(-0.035, 0.02), g_pt(-0.06, 0.023),
            g_pt(-0.088, 0.021), g_pt(-0.092, 0.016), g_pt(-0.092, -0.02), g_pt(-0.086, -0.025), g_pt(-0.02, -0.025),
            g_pt(0.012, -0.027), (-0.054, 0.058), (-0.05, 0.068), (-0.03, 0.06)]
    frame.hull(grip, 0.03, g["polymer"])
    # 손잡이 옆 미끄럼 막이 판 (조금 튀어나온 거친 판)
    for sx in (-1, 1):
        frame.hull([g_pt(-0.01, 0.018), g_pt(-0.075, 0.018), g_pt(-0.075, -0.02), g_pt(-0.01, -0.02)], 0.002, g["polymer"], x=sx * 0.0155)
    # 방아쇠울 (고분자, 앞이 둥글다)
    guard = guard_loop(0.022, 0.08, 0.052, 0.014, 0.016)
    frame.ring(guard, offset_loop(guard, 0.006), 0.012, g["polymer"])
    # 총열 끝, 슬라이드 멈치 (왼쪽 쇠)
    frame.tube(0.145, 0.15, 0.0062, g["dark"], z=AX, seg=8)
    frame.box((-0.016, 0.055, 0.066), (0.003, 0.03, 0.006), g["steel"])
    # 드러난 공이치기 (뒤, 둥근 머리)
    frame.box((0.0, -0.046, 0.08), (0.008, 0.01, 0.02), g["steel"], rot_x=20)
    frame.xtube(-0.004, 0.004, 0.007, g["steel"], y=-0.05, z=0.092, seg=8)
    root = frame.finish("pistol_v1", coll)
    mark_root(root, "pistol")
    parts = [root]

    # 슬라이드 (노리쇠): 뒤는 높고 앞 1/3 은 한 층 낮다. 가늠자, 가늠쇠, 뒤쪽 비스듬한 홈, 탄피 구멍이 같이 움직인다.
    slide = Part(origin=(0.0, 0.06, AX))
    slide.hull([(-0.04, 0.07), (0.15, 0.07), (0.15, 0.099), (0.1, 0.099), (0.094, 0.106), (-0.034, 0.106), (-0.04, 0.1)],
               lambda y, z: 0.028 if z < 0.098 else 0.023, g["steel"])
    for i in range(4):
        for sx in (-1, 1):
            slide.box((sx * 0.0141, -0.028 + i * 0.007, 0.088), (0.0015, 0.0025, 0.026), g["dark"], rot_x=-15)
    slide.box((0.0, 0.06, 0.1065), (0.012, 0.036, 0.002), g["dark"])  # 탄피 구멍
    slide.box((0.0, -0.03, 0.111), (0.02, 0.008, 0.008), g["steel"])  # 가늠자
    slide.box((0.0, -0.03, 0.1155), (0.004, 0.0085, 0.004), g["dark"])  # 가늠자 홈
    slide.box((0.0, 0.142, 0.104), (0.0035, 0.008, 0.009), g["steel"])  # 가늠쇠
    parts.append(slide.finish("bolt_pistol", coll, root, role="slide", travel=three((0.0, -0.042, 0.0))))

    # 탄창: 손잡이 축을 따라 아래로 빠진다. 바닥판만 손잡이 밑으로 보인다.
    top = (0.0, *MAG_TOP)
    mag = Part(origin=top)

    def on_axis(d):
        return (0.0, top[1] + d * math.sin(a), top[2] + d * math.cos(a))

    mag.box(on_axis(-0.045), (0.022, 0.03, 0.09), g["steel"], rot_x=-18)
    mag.box(on_axis(-0.096), (0.031, 0.044, 0.008), g["polymer"], rot_x=-18)
    parts.append(mag.finish("magazine_pistol", coll, root, role="magazine", travel=three((0.0, -0.2 * math.sin(a), -0.2 * math.cos(a)))))

    pivot = (0.0, 0.042, 0.05)
    trig = Part(origin=pivot)
    trig.hull([(0.038, 0.05), (0.046, 0.05), (0.047, 0.038), (0.042, 0.026), (0.036, 0.028), (0.04, 0.038)], 0.006, g["steel"])
    parts.append(trig.finish("trigger_pistol", coll, root, role="trigger", turn=-10))

    empty("grip_r_pistol", coll, root, (0.018, -0.028, -0.003), "right palm (right side of the grip)")
    empty("grip_l_pistol", coll, root, (-0.038, -0.028, -0.012), "left palm (cups the right fingers)")
    marker = empty("muzzle_pistol", coll, root, (0.0, 0.15, AX), "muzzle")
    return root, parts, marker


# ---------------------------------------------------------------- 저격총 "수리"
# 길이 1.18m, 손으로 노리쇠를 당기는 한 발씩 쏘는 총. 통짜 호두나무 개머리, 둥근 쇠 몸통, 조준경. 총열 축 z=0.1.


def build_sniper(coll, g):
    AX = 0.1
    body = Part()
    # 통짜 개머리 (앞 덮개, 손목, 개머리): 손목 아래가 손잡이처럼 내려온다
    # 손목(오른손이 감싸는 곳, y -0.03 ~ -0.1)은 높이 7cm 로 가늘고, 그 뒤로 개머리가 내려간다
    stock = [(0.52, AX + 0.005), (0.52, AX - 0.03), (0.3, AX - 0.045), (0.12, AX - 0.052), (0.04, AX - 0.058),
             (-0.04, AX - 0.066), (-0.11, AX - 0.074), (-0.4, AX - 0.14), (-0.4, AX + 0.035), (-0.22, AX + 0.035),
             (-0.13, AX - 0.005), (-0.095, AX - 0.005), (-0.09, AX + 0.005)]

    def stock_w(y, z):
        if y > 0.06:
            return 0.05
        if y > -0.12:
            return 0.036
        return 0.044

    body.hull(stock, stock_w, g["walnut"])
    # 개머리판 (고분자)
    body.hull([(-0.4, AX - 0.137), (-0.418, AX - 0.14), (-0.418, AX + 0.04), (-0.4, AX + 0.037)], 0.048, g["polymer"])
    # 볼받침 (고분자, 개머리 위)
    body.hull([(-0.22, AX + 0.034), (-0.36, AX + 0.034), (-0.36, AX + 0.054), (-0.25, AX + 0.05)], 0.03, g["polymer"])
    # 몸통 (둥근 쇠)과 총열 (끝으로 가며 가늘어짐), 총구 덮개
    body.tube(-0.095, 0.2, 0.018, g["steel"], z=AX + 0.002)
    body.tube(0.2, 0.74, 0.013, g["steel"], z=AX, r1=0.0095)
    body.tube(0.74, 0.78, 0.013, g["dark"], z=AX, seg=8)
    for y in (0.75, 0.765):
        body.box((0.0, y, AX), (0.03, 0.006, 0.008), g["dark"])
    # 가늠쇠 (조준경이 고장 났을 때 쓰는 작은 쇠 기둥)
    body.box((0.0, 0.725, AX + 0.016), (0.004, 0.01, 0.014), g["steel"])
    # 탄피 나가는 구멍 (오른쪽)
    body.box((0.0175, 0.04, AX + 0.006), (0.002, 0.05, 0.016), g["dark"])
    # 조준경: 가운데 관, 앞 렌즈 통(넓어짐), 뒤 눈 대는 통, 위와 옆 손잡이, 받침 둘
    SZ = AX + 0.072
    body.tube(-0.06, 0.18, 0.015, g["dark"], z=SZ)
    body.tube(0.18, 0.22, 0.015, g["dark"], z=SZ, r1=0.024)
    body.tube(0.22, 0.29, 0.024, g["dark"], z=SZ)
    body.tube(-0.09, -0.06, 0.02, g["dark"], z=SZ, r1=0.015)
    body.tube(-0.13, -0.09, 0.02, g["dark"], z=SZ)
    body.post(SZ, SZ + 0.025, 0.009, g["dark"], y=0.06, seg=8)
    body.xtube(0.0, 0.025, 0.009, g["dark"], y=0.06, z=SZ)
    for y in (-0.03, 0.15):
        body.box((0.0, y, AX + 0.045), (0.016, 0.018, 0.04), g["steel"])
        body.tube(y - 0.009, y + 0.009, 0.018, g["steel"], z=SZ, seg=8)
    # 방아쇠울 (쇠)
    guard = guard_loop(-0.03, 0.05, AX - 0.056, AX - 0.098, 0.018)
    body.ring(guard, offset_loop(guard, 0.007), 0.013, g["steel"])
    root = body.finish("sniper_v1", coll)
    mark_root(root, "sniper")
    parts = [root]

    # 노리쇠: 뒤 덮개, 손잡이 팔, 둥근 손잡이 끝. 원점은 노리쇠 축 (들어 올려 돌리고 뒤로 당긴다)
    pivot = (0.0, -0.06, AX + 0.002)
    bolt = Part(origin=pivot)
    bolt.tube(-0.125, -0.095, 0.014, g["steel"], z=AX + 0.002, seg=10)
    bolt.box((0.03, -0.06, AX - 0.008), (0.05, 0.01, 0.008), g["steel"], rot_x=0)
    bolt.ball((0.06, -0.064, AX - 0.024), 0.011, g["steel"], u=8, v=6)
    bolt.box((0.048, -0.062, AX - 0.016), (0.008, 0.008, 0.02), g["steel"])
    parts.append(bolt.finish("bolt_sniper", coll, root, role="bolt", turn=60, travel=three((0.0, -0.09, 0.0))))

    # 탄창 (고분자, 5발 상자형). 개머리 밑으로 조금 나온다.
    top = (0.0, 0.11, AX - 0.04)
    mag = Part(origin=top)
    mag.hull([(0.08, AX - 0.035), (0.14, AX - 0.035), (0.142, AX - 0.08), (0.078, AX - 0.08)], 0.03, g["polymer"])
    mag.hull([(0.074, AX - 0.08), (0.146, AX - 0.08), (0.146, AX - 0.088), (0.074, AX - 0.088)], 0.034, g["polymer"])
    parts.append(mag.finish("magazine_sniper", coll, root, role="magazine", travel=three((0.0, 0.0, -0.2))))

    pivot = (0.0, 0.012, AX - 0.056)
    trig = Part(origin=pivot)
    trig.hull([(0.008, AX - 0.056), (0.016, AX - 0.056), (0.015, AX - 0.072), (0.008, AX - 0.084), (0.003, AX - 0.082), (0.008, AX - 0.07)], 0.006, g["steel"])
    parts.append(trig.finish("trigger_sniper", coll, root, role="trigger", turn=-10))

    empty("grip_r_sniper", coll, root, (0.02, -0.085, AX - 0.045), "right palm (right side of the wrist)")
    empty("grip_l_sniper", coll, root, (-0.01, 0.36, AX - 0.048), "left palm (under the forend)")
    marker = empty("muzzle_sniper", coll, root, (0.0, 0.78, AX), "muzzle")
    return root, parts, marker


# ---------------------------------------------------------------- 칼 "부리"
# 길이 0.29m. 칼날 0.17m(등이 곧고 칼끝이 살짝 올라간다, 날 쪽이 얇다), 쇠 칼코등이, 손가락 홈 있는 고분자 손잡이.


def build_knife(coll, g):
    body = Part()
    # 칼날: 등이 곧다가 칼끝 쪽에서 둥글게 내려오고, 날은 칼끝에서 올라간다. 등 뒤쪽에 엄지 받침 홈.
    blade = [(0.045, -0.012), (0.16, -0.014), (0.19, -0.011), (0.214, -0.004), (0.226, 0.004), (0.214, 0.01),
             (0.19, 0.014), (0.07, 0.014), (0.062, 0.016), (0.052, 0.016), (0.045, 0.014)]
    # 칼날 두께: 등(위) 4mm 에서 날(아래) 1mm 로
    body.hull(blade, lambda y, z: 0.0012 + 0.0028 * max(0.0, min(1.0, (z + 0.012) / 0.026)), g["blade"])
    for i in range(4):
        body.box((0.0, 0.054 + i * 0.004, 0.0165), (0.0042, 0.0012, 0.0012), g["dark"])  # 엄지 받침 홈
    # 칼코등이 (아래로만 내민 쇠)
    body.hull([(0.04, -0.024), (0.047, -0.024), (0.047, 0.016), (0.04, 0.016)], 0.01, g["steel"])
    # 손잡이 (호두나무, 가운데가 조금 부푼다), 쇠 고정 핀 둘
    handle = [(0.04, -0.012), (0.0, -0.016), (-0.04, -0.015), (-0.07, -0.012), (-0.07, 0.011), (-0.03, 0.014), (0.04, 0.012)]
    body.hull(handle, lambda y, z: 0.022 if abs(y + 0.015) < 0.04 else 0.019, g["walnut"])
    for y in (0.02, -0.04):
        body.xtube(-0.0115, 0.0115, 0.0025, g["steel"], y=y, z=0.0, seg=6)
    # 손잡이 끝 쇠 (끈 구멍)
    body.hull([(-0.07, -0.013), (-0.084, -0.01), (-0.086, 0.008), (-0.07, 0.012)], 0.021, g["steel"])
    body.xtube(-0.011, 0.011, 0.003, g["dark"], y=-0.079, z=0.0, seg=6)
    root = body.finish("knife_v1", coll)
    mark_root(root, "knife")
    empty("grip_r_knife", coll, root, (0.013, -0.012, 0.012), "right palm (right side of the handle)")
    tip = empty("tip_knife", coll, root, (0.0, 0.226, 0.004), "tip")
    return root, [root], tip


# ---------------------------------------------------------------- 수류탄 셋
# 위에 같은 뇌관 머리를 얹고, 손잡이 쇠(lever)와 안전핀(pin)을 따로 둔다. 몸 모양과 색으로 셋을 가른다.


def fuse(body, n, top):
    """몸 윗면 top 위의 뇌관 머리"""
    body.post(top, top + 0.016, 0.0115, n["fuse"], seg=8)
    body.post(top + 0.016, top + 0.022, 0.009, n["fuse"], seg=8)


def lever_and_pin(coll, n, root, wid, top, side_r):
    """손잡이 쇠: 뇌관 위에서 뒤(-y)로 넘어가 몸 옆을 따라 내려온다. 안전핀: 뇌관을 옆으로 꿰고 +x 쪽에 고리."""
    hinge = (0.0, -0.004, top + 0.02)
    lever = Part(origin=hinge)
    outer = [(0.012, top + 0.024), (-0.012, top + 0.024)] + [(-side_r - 0.004 + 0.004 * i / 4, top - 0.006 - 0.012 * i) for i in range(5)]
    inner = [(-side_r - 0.002 + 0.004 * i / 4, top - 0.006 - 0.012 * i) for i in reversed(range(5))] + [(-0.012, top + 0.021), (0.012, top + 0.021)]
    lever.hull(outer + inner, 0.014, n["fuse"])
    lv = lever.finish(f"lever_{wid}", coll, root, role="lever", turn=70)

    hole = (0.0, 0.004, top + 0.01)
    pin = Part(origin=hole)
    pin.xtube(-0.014, 0.022, 0.0012, n["fuse"], y=0.004, z=top + 0.01, seg=6)
    ring_c = (0.004, top + 0.004)
    outer = arc(ring_c[0], ring_c[1], 0.012, 0, 330, 10)
    inner = arc(ring_c[0], ring_c[1], 0.0095, 0, 330, 10)
    pin.ring(outer, inner, 0.002, n["fuse"], x=0.026)
    pn = pin.finish(f"pin_{wid}", coll, root, role="pin", travel=three((0.06, 0.0, 0.0)))
    return [lv, pn]


def build_frag(coll, n):
    # 국방색 칠한 쇠 달걀 (지름 6.4cm, 높이 7.4cm), 가운데 이음 띠
    body = Part()
    body.ball((0.0, 0.0, 0.0), 0.032, n["olive"], stretch_z=1.15)
    body.post(-0.003, 0.003, 0.0325, n["dark"], seg=12)
    body.post(-0.037, -0.03, 0.012, n["dark"], seg=8)  # 바닥 마개
    body.post(0.033, 0.039, 0.0125, n["olive"], seg=8)
    fuse(body, n, 0.039)
    root = body.finish("frag_v1", coll)
    mark_root(root, "frag")
    parts = [root] + lever_and_pin(coll, n, root, "frag", 0.039, 0.033)
    empty("grip_r_frag", coll, root, (0.034, -0.01, 0.0), "right palm")
    return root, parts, empty("fuse_frag", coll, root, (0.0, 0.0, 0.06), "fuse")


def build_flash(coll, n):
    # 밝은 쇠 육각 기둥 (맞모금 4.6cm, 높이 11cm), 면마다 빛이 나오는 둥근 구멍 둘
    body = Part()
    body.post(-0.06, 0.03, 0.023, n["alu"], seg=6)
    body.post(0.03, 0.04, 0.023, n["alu"], seg=6, r1=0.015)  # 위가 좁아지는 어깨
    body.post(-0.062, -0.058, 0.0235, n["dark"], seg=6)
    apothem = 0.023 * math.cos(math.radians(30))
    for i in range(6):
        a = math.radians(60 * i + 30)
        for z in (-0.035, 0.0):
            body.box((apothem * math.cos(a), apothem * math.sin(a), z), (0.002, 0.01, 0.01), n["dark"], rot_z=math.degrees(a))
    fuse(body, n, 0.04)
    root = body.finish("flash_v1", coll)
    mark_root(root, "flash")
    parts = [root] + lever_and_pin(coll, n, root, "flash", 0.04, 0.022)
    empty("grip_r_flash", coll, root, (0.025, -0.01, -0.01), "right palm")
    return root, parts, empty("fuse_flash", coll, root, (0.0, 0.0, 0.06), "fuse")


def build_smoke(coll, n):
    # 회녹색 칠한 굵은 원통 (지름 5.4cm, 높이 12cm), 노란 띠 둘, 위에 연기 구멍 넷
    body = Part()
    body.post(-0.065, 0.04, 0.027, n["smoke"])
    body.post(0.012, 0.02, 0.0275, n["yellow"])
    body.post(-0.045, -0.037, 0.0275, n["yellow"])
    for i in range(4):
        a = math.radians(90 * i)
        body.post(0.039, 0.0405, 0.004, n["dark"], x=0.018 * math.cos(a), y=0.018 * math.sin(a), seg=6)
    fuse(body, n, 0.04)
    root = body.finish("smoke_v1", coll)
    mark_root(root, "smoke")
    parts = [root] + lever_and_pin(coll, n, root, "smoke", 0.04, 0.027)
    empty("grip_r_smoke", coll, root, (0.029, -0.01, -0.01), "right palm")
    return root, parts, empty("fuse_smoke", coll, root, (0.0, 0.0, 0.06), "fuse")


BUILDERS = {
    "rifle": build_rifle,
    "pistol": build_pistol,
    "sniper": build_sniper,
    "smg": build_smg,
    "knife": build_knife,
    "frag": build_frag,
    "flash": build_flash,
    "smoke": build_smoke,
}
GRENADES = ("frag", "flash", "smoke")


# ---------------------------------------------------------------- 내보내기


def export_scene(scene, weapon_id):
    with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
        bpy.ops.export_scene.gltf(
            filepath=glb_path(weapon_id),
            export_format="GLB",
            use_active_scene=True,
            use_selection=False,
            export_yup=True,
            export_apply=True,
            export_extras=True,
            export_cameras=False,
            export_lights=False,
            export_image_format="AUTO",
        )


def summary(parts, marker):
    tris = 0
    xs, ys, zs = [], [], []
    for o in parts:
        o.data.calc_loop_triangles()
        tris += len(o.data.loop_triangles)
        mw = Matrix.Translation(o.location) if o.parent else Matrix.Identity(4)
        for v in o.data.vertices:
            w = mw @ v.co
            xs.append(w.x), ys.append(w.y), zs.append(w.z)
    return {
        "triangles": tris,
        "size_m": [round(max(xs) - min(xs), 3), round(max(ys) - min(ys), 3), round(max(zs) - min(zs), 3)],
        "parts": [o.name for o in parts],
        marker.name: [round(c, 3) for c in marker.location],
    }


def build():
    clear_previous()
    gun_mats, nade_mats = make_materials()
    scenes = []
    result = {}
    for weapon_id in WEAPON_IDS:
        scene = bpy.data.scenes.new(scene_name(weapon_id))
        scene.unit_settings.system = "METRIC"
        scene.unit_settings.scale_length = 1.0
        coll = bpy.data.collections.new(PREFIX + weapon_id)
        scene.collection.children.link(coll)
        mats = nade_mats if weapon_id in GRENADES else gun_mats
        root, parts, marker = BUILDERS[weapon_id](coll, mats)
        export_scene(scene, weapon_id)
        scenes.append(scene)
        result[weapon_id] = {
            "glb": os.path.relpath(glb_path(weapon_id), ROOT),
            "glb_bytes": os.path.getsize(glb_path(weapon_id)),
            **summary(parts, marker),
        }

    window = bpy.context.window
    if window is not None:
        window.scene = scenes[0]
    bpy.data.libraries.write(BLEND_OUT, set(scenes), path_remap="RELATIVE_ALL", compress=True)
    result["blend"] = os.path.relpath(BLEND_OUT, ROOT)
    return result


if __name__ == "__main__":
    print("weapons_v1:", json.dumps(build(), ensure_ascii=False))
