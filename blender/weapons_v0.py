"""임시 권총, 저격총, 칼, 수류탄 셋 v0 을 직접 만들어 assets/<이름>_v0.glb 로 내보낸다.

어느 실제 무기나 게임 속 무기도 본뜨지 않은 단순한 상자, 원통, 옆모습 덩어리 조립이다.
게임 이름: 권총 "물총새"(pistol), 저격총 "수리"(sniper), 칼 "부리"(knife),
폭발 수류탄 "천둥"(frag), 섬광탄 "번개"(flash), 연막탄 "안개"(smoke). client/src/weapons.js 의 id 와 같다.
수류탄은 1인칭 손에 들린 모양과 던져서 날아가는 모양을 같은 파일로 쓴다.

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/weapons_v0.py
  MCP: runpy.run_path("<프로젝트>/blender/weapons_v0.py", run_name="not_main")["build"]()

기준 (gun_rifle_v0.py 와 같다):
- 단위는 m. 원점은 손잡이를 쥔 손의 가운데.
- 앞(총구, 칼끝)은 Blender 의 +y, three.js 의 -z. 위는 Blender 의 +z, three.js 의 +y.
- 총은 총구 끝에 "muzzle" 빈 물체, 재장전 동작용 "magazine" 물체를 둔다. 칼은 칼끝에 "tip" 빈 물체를 둔다.
- 수류탄은 원점이 수류탄 몸의 가운데다 (날아갈 때 그 자리에서 돈다).
- 맨 위 물체(<id>_v0)의 extras 에 1인칭 화면에서 놓을 자리(viewOffset)를 적는다.

내보내는 것:
- assets/pistol_v0.glb, sniper_v0.glb, knife_v0.glb, frag_v0.glb, flash_v0.glb, smoke_v0.glb
  (무기마다 장면 weapons_v0_<id> 하나씩)
- assets/weapons_v0.blend (세 장면을 함께)

지키는 것:
- 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
- 이 스크립트가 만드는 물체에는 "hodl_owner" 표시를 단다. 다시 실행하면 그 물체와 "wv_" 로 시작하는
  데이터, 이 스크립트의 장면만 지우고 새로 만든다. 다른 장면과 물체(소총 gun_rifle_v0 포함)는 건드리지 않는다.
"""

import json
import math
import os

import bmesh
import bpy
from mathutils import Matrix

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


TEX_DIR = project_path("assets", "textures")
BLEND_OUT = project_path("assets", "weapons_v0.blend")

OWNER = "weapons_v0"
PREFIX = "wv_"
SEGMENTS = 12  # 원통의 둘레 칸 수
WEAPON_IDS = ("pistol", "sniper", "knife", "frag", "flash", "smoke")


def scene_name(weapon_id):
    # 맨 위 물체 이름(<id>_v0)과 달라야 한다. 같으면 three.js 가 glb 를 읽을 때 이름이 겹친다며 물체 이름 뒤에 _1 을 붙인다.
    return f"weapons_v0_{weapon_id}"


def glb_path(weapon_id):
    return project_path("assets", f"{weapon_id}_v0.glb")


# 1인칭 화면에서 카메라에 대한 무기 원점의 자리 (three.js 좌표, m)
VIEW_OFFSET = {
    "pistol": (0.17, -0.21, -0.38),  # 한 손으로 앞으로 내민다
    "sniper": (0.2, -0.25, -0.64),  # 소총과 비슷한 높이, 개머리가 화면을 가리지 않게 더 앞
    "knife": (0.15, -0.18, -0.34),  # 칼날이 화면 안에 다 들어오게 조금 위, 가운데 쪽
    "frag": (0.2, -0.2, -0.38),  # 수류탄은 셋 다 같은 자리에 오른손으로 든다
    "flash": (0.2, -0.2, -0.38),
    "smoke": (0.2, -0.2, -0.38),
}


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


# ---------------------------------------------------------------- 재질


def solid_material(name, color, metallic, roughness):
    mat = bpy.data.materials.new(PREFIX + name)
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    return mat


def wood_material():
    """골목 블록 때 받아 512 로 줄여 둔 Poly Haven wood_planks 를 쓴다 (칼 손잡이)."""
    mat = bpy.data.materials.new(PREFIX + "wood")
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.0
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    def image(kind, non_color):
        img = bpy.data.images.load(project_path(TEX_DIR, f"wood_planks_{kind}_512.jpg"))
        img.name = f"{PREFIX}wood_planks_{kind}"
        if non_color:
            img.colorspace_settings.name = "Non-Color"
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = img
        return node

    diff = image("diff", False)
    nt.links.new(diff.outputs["Color"], bsdf.inputs["Base Color"])
    arm = image("arm", True)
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(arm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nor = image("nor_gl", True)
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


# ---------------------------------------------------------------- 메시 조각 (gun_rifle_v0.py 와 같은 방식)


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
    """한 물체에 들어갈 조각을 모은다. 조각마다 재질 하나."""

    def __init__(self):
        self.bm = bmesh.new()
        self.materials = []

    def _merge(self, part, mat, tile):
        box_uv(part, tile)
        if mat not in self.materials:
            self.materials.append(mat)
        for f in part.faces:
            f.material_index = self.materials.index(mat)
            f.smooth = False
        tmp = bpy.data.meshes.new(PREFIX + "tmp")
        part.to_mesh(tmp)
        part.free()
        self.bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)

    def box(self, center, size, mat, rot_x=0.0, tile=0.6):
        """가운데 center, 크기 size(x 폭, y 길이, z 높이) 인 상자. rot_x 는 x 축 둘레 기울기(도)."""
        part = bmesh.new()
        bmesh.ops.create_cube(part, size=1.0)
        bmesh.ops.scale(part, vec=size, verts=part.verts)
        m = Matrix.Translation(center) @ Matrix.Rotation(math.radians(rot_x), 4, "X")
        bmesh.ops.transform(part, matrix=m, verts=part.verts)
        self._merge(part, mat, tile)

    def tube(self, y0, y1, radius, z, mat, tile=0.6):
        """y0 에서 y1 까지 y 축을 따라 놓인 원통. 축 높이는 z."""
        part = bmesh.new()
        bmesh.ops.create_cone(part, cap_ends=True, segments=SEGMENTS, radius1=radius, radius2=radius, depth=y1 - y0)
        m = Matrix.Translation((0.0, (y0 + y1) / 2, z)) @ Matrix.Rotation(math.radians(-90), 4, "X")
        bmesh.ops.transform(part, matrix=m, verts=part.verts)
        self._merge(part, mat, tile)

    def ball(self, center, radius, mat, stretch_z=1.0, tile=0.3):
        """가운데 center, 반지름 radius 인 공. stretch_z 로 위아래를 늘린다."""
        part = bmesh.new()
        bmesh.ops.create_uvsphere(part, u_segments=SEGMENTS, v_segments=8, radius=radius)
        bmesh.ops.scale(part, vec=(1.0, 1.0, stretch_z), verts=part.verts)
        bmesh.ops.translate(part, vec=center, verts=part.verts)
        self._merge(part, mat, tile)

    def post(self, z0, z1, radius, mat, x=0.0, y=0.0, tile=0.3):
        """z0 에서 z1 까지 위로 선 원통. 축은 (x, y)."""
        part = bmesh.new()
        bmesh.ops.create_cone(part, cap_ends=True, segments=SEGMENTS, radius1=radius, radius2=radius, depth=z1 - z0)
        bmesh.ops.translate(part, vec=(x, y, (z0 + z1) / 2), verts=part.verts)
        self._merge(part, mat, tile)

    def hull(self, side_profile, width, mat, tile=0.6):
        """옆에서 본 다각형(y, z 목록, 시계 반대 방향)을 x 방향으로 width 만큼 두께를 준 덩어리."""
        part = bmesh.new()
        left = [part.verts.new((-width / 2, y, z)) for y, z in side_profile]
        right = [part.verts.new((width / 2, y, z)) for y, z in side_profile]
        part.faces.new(list(reversed(left)))
        part.faces.new(right)
        n = len(side_profile)
        for i in range(n):
            j = (i + 1) % n
            part.faces.new((left[i], left[j], right[j], right[i]))
        bmesh.ops.recalc_face_normals(part, faces=part.faces)
        self._merge(part, mat, tile)

    def finish(self, name, collection, parent=None):
        mesh = bpy.data.meshes.new(PREFIX + name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for mat in self.materials:
            mesh.materials.append(mat)
        return make_object(name, mesh, collection, parent)


def make_object(name, data, collection, parent=None):
    if name in bpy.data.objects:
        raise RuntimeError(f"같은 이름의 물체가 이미 있다. 이름을 그대로 내보내야 하므로 멈춘다: {name}")
    obj = bpy.data.objects.new(name, data)
    obj["hodl_owner"] = OWNER
    collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def empty(name, collection, parent, location):
    obj = make_object(name, None, collection, parent)
    obj.empty_display_type = "ARROWS"
    obj.empty_display_size = 0.05
    obj.location = location
    return obj


def mark_root(root, weapon_id):
    root["hodl_kind"] = "weapon"
    root["weapon_id"] = weapon_id
    root["origin"] = "grip"
    root["forward"] = "+y in Blender, -z in three.js"
    root["viewOffset"] = list(VIEW_OFFSET[weapon_id])


# 물체 이름은 glb 에 그대로 들어간다. Blender 안에서는 장면이 달라도 물체 이름이 겹칠 수 없어서
# (소총의 "magazine", "muzzle" 도 있다) 탄창과 총구 이름 뒤에 무기 id 를 붙인다.
# 게임은 이름이 magazine 이나 muzzle 로 시작하는 노드를 찾는다.


# ---------------------------------------------------------------- 권총 "물총새"


def build_pistol(coll, m):
    # 높이 기준: 슬라이드 아래 z=0.07, 위 z=0.105, 총열 축 z=0.088
    body = Part()
    # 슬라이드 (위쪽 쇠 덩어리)
    body.box((0.0, 0.065, 0.0875), (0.03, 0.2, 0.035), m["steel"])
    # 몸체 앞쪽 (손잡이 위에서 앞으로)
    body.box((0.0, 0.07, 0.06), (0.026, 0.15, 0.022), m["polymer"])
    # 총열 끝
    body.tube(0.16, 0.172, 0.006, 0.088, m["steel"])
    # 가늠자와 가늠쇠
    body.box((0.0, -0.025, 0.108), (0.018, 0.008, 0.008), m["steel"])
    body.box((0.0, 0.155, 0.108), (0.004, 0.006, 0.008), m["steel"])
    # 손잡이: 아래가 뒤로 12도. 원점이 쥔 손의 가운데.
    body.box((0.0, 0.0, 0.0), (0.03, 0.045, 0.11), m["polymer"], rot_x=-12)
    # 방아쇠와 방아쇠울
    body.box((0.0, 0.04, 0.035), (0.005, 0.007, 0.022), m["steel"], rot_x=15)
    body.box((0.0, 0.05, 0.018), (0.01, 0.06, 0.005), m["polymer"])
    body.box((0.0, 0.078, 0.034), (0.01, 0.005, 0.035), m["polymer"])
    root = body.finish("pistol_v0", coll)
    mark_root(root, "pistol")

    # 탄창: 손잡이 안에서 손잡이 축을 따라 아래로 빠진다. 바닥판만 손잡이 밑으로 보인다.
    # 손잡이 축은 위가 앞으로 12도 기운다: 축 위 거리 d 의 점은 (0, d·sin12°, d·cos12°).
    def on_grip_axis(d):
        a = math.radians(12)
        return (0.0, d * math.sin(a), d * math.cos(a))

    mag = Part()
    mag.box(on_grip_axis(-0.025), (0.022, 0.034, 0.07), m["steel"], rot_x=-12)
    mag.box(on_grip_axis(-0.062), (0.032, 0.05, 0.008), m["polymer"], rot_x=-12)
    mag_obj = mag.finish("magazine_pistol", coll, parent=root)
    mag_obj.location = (0.0, 0.0, 0.0)

    muzzle = empty("muzzle_pistol", coll, root, (0.0, 0.172, 0.088))
    return root, [root, mag_obj], muzzle


# ---------------------------------------------------------------- 저격총 "수리"


def build_sniper(coll, m):
    # 높이 기준: 몸통 아래 z=0.055, 위 z=0.125, 총열 축 z=0.10, 조준경 축 z=0.175
    body = Part()
    # 몸통
    body.box((0.0, 0.05, 0.09), (0.048, 0.3, 0.07), m["steel"])
    # 몸통을 감싸는 국방색 덮개 (앞쪽)
    body.box((0.0, 0.33, 0.085), (0.06, 0.28, 0.06), m["olive"])
    # 긴 총열과 총구 덮개
    body.tube(0.2, 0.86, 0.011, 0.10, m["steel"])
    body.tube(0.82, 0.9, 0.02, 0.10, m["steel"])
    # 조준경: 가운데 관, 앞뒤의 굵은 통, 받침 둘
    body.tube(-0.04, 0.2, 0.017, 0.175, m["black"])
    body.tube(0.17, 0.25, 0.026, 0.175, m["black"])
    body.tube(-0.09, -0.03, 0.022, 0.175, m["black"])
    body.box((0.0, 0.0, 0.143), (0.016, 0.02, 0.04), m["steel"])
    body.box((0.0, 0.14, 0.143), (0.016, 0.02, 0.04), m["steel"])
    # 노리쇠 손잡이 (오른쪽, +x)
    body.box((0.04, -0.04, 0.11), (0.04, 0.008, 0.008), m["steel"])
    body.box((0.062, -0.04, 0.11), (0.016, 0.016, 0.016), m["black"])
    # 손잡이와 방아쇠
    body.box((0.0, 0.0, 0.0), (0.032, 0.045, 0.11), m["olive"], rot_x=-18)
    body.box((0.0, 0.05, 0.035), (0.006, 0.008, 0.03), m["steel"], rot_x=15)
    body.box((0.0, 0.055, 0.006), (0.012, 0.075, 0.006), m["steel"])
    body.box((0.0, 0.092, 0.03), (0.012, 0.006, 0.05), m["steel"])
    # 개머리: 소총보다 길고 뒤가 높다
    stock = [(-0.1, 0.06), (-0.36, -0.01), (-0.36, 0.14), (-0.1, 0.125)]
    body.hull(stock, 0.042, m["olive"])
    # 볼받침
    body.box((0.0, -0.24, 0.142), (0.036, 0.16, 0.022), m["olive"])
    # 개머리판
    body.box((0.0, -0.37, 0.065), (0.046, 0.02, 0.17), m["black"])
    root = body.finish("sniper_v0", coll)
    mark_root(root, "sniper")

    # 탄창: 짧은 상자
    mag = Part()
    mag.box((0.0, 0.0, -0.035), (0.03, 0.065, 0.07), m["black"], rot_x=5)
    mag_obj = mag.finish("magazine_sniper", coll, parent=root)
    mag_obj.location = (0.0, 0.12, 0.055)

    muzzle = empty("muzzle_sniper", coll, root, (0.0, 0.9, 0.10))
    return root, [root, mag_obj], muzzle


# ---------------------------------------------------------------- 칼 "부리"


def build_knife(coll, m):
    body = Part()
    # 손잡이 (나무), 원점이 쥔 손의 가운데
    body.box((0.0, 0.0, 0.0), (0.024, 0.11, 0.03), m["wood"], tile=0.3)
    # 칼코등이와 손잡이 끝 쇠
    body.box((0.0, 0.06, 0.0), (0.05, 0.01, 0.036), m["steel"])
    body.box((0.0, -0.06, 0.0), (0.028, 0.012, 0.034), m["steel"])
    # 칼날: 옆에서 본 모양. 등은 곧고 칼끝 쪽에서 아래로 내려온다. 얇게.
    blade = [(0.065, -0.012), (0.2, -0.012), (0.26, 0.004), (0.235, 0.014), (0.065, 0.014)]
    body.hull(blade, 0.004, m["blade"])
    root = body.finish("knife_v0", coll)
    mark_root(root, "knife")
    tip = empty("tip_knife", coll, root, (0.0, 0.26, 0.004))
    return root, [root], tip


# ---------------------------------------------------------------- 수류탄 셋
# 모두 위에 같은 뇌관 뭉치(뭉툭한 머리, 옆으로 내린 손잡이 쇠, 안전핀 고리)를 얹고, 몸 모양과 색으로 가른다.


def fuse_top(body, m, top):
    """몸 윗면 top 위에 뇌관 머리, 옆으로 내린 손잡이 쇠, 안전핀 고리"""
    body.post(top, top + 0.018, 0.011, m["steel"])
    body.box((0.0, -0.016, top - 0.012), (0.012, 0.006, 0.05), m["steel"], rot_x=-8)  # 손잡이 쇠 (뒤쪽으로 내려온다)
    body.box((0.0, -0.013, top + 0.016), (0.012, 0.014, 0.004), m["steel"])
    # 안전핀 고리: 옆(+x)에 납작한 네모 고리
    for (cx, cz, sx, sz) in ((0.022, top + 0.004, 0.003, 0.02), (0.034, top + 0.004, 0.003, 0.02), (0.028, top + 0.013, 0.015, 0.003), (0.028, top - 0.005, 0.015, 0.003)):
        body.box((cx, 0.0, cz), (sx, 0.003, sz), m["blade"])


def build_frag(coll, m):
    # 국방색 달걀 몸, 가운데에 홈 띠
    body = Part()
    body.ball((0.0, 0.0, 0.0), 0.03, m["olive"], stretch_z=1.2)
    body.post(-0.004, 0.004, 0.0305, m["black"])
    fuse_top(body, m, 0.034)
    root = body.finish("frag_v0", coll)
    mark_root(root, "frag")
    return root, [root], empty("fuse_frag", coll, root, (0.0, 0.0, 0.05))


def build_flash(coll, m):
    # 밝은 쇠빛 원통, 옆에 검은 구멍 넷
    body = Part()
    body.post(-0.05, 0.034, 0.021, m["light"])
    body.post(-0.054, -0.05, 0.022, m["black"])
    for i in range(4):
        a = math.radians(90 * i + 45)
        body.box((0.0211 * math.cos(a), 0.0211 * math.sin(a), -0.01), (0.006, 0.006, 0.03), m["black"])
    fuse_top(body, m, 0.034)
    root = body.finish("flash_v0", coll)
    mark_root(root, "flash")
    return root, [root], empty("fuse_flash", coll, root, (0.0, 0.0, 0.05))


def build_smoke(coll, m):
    # 굵은 회녹색 원통, 노란 띠 둘
    body = Part()
    body.post(-0.055, 0.034, 0.026, m["grey_green"])
    body.post(0.012, 0.02, 0.0265, m["yellow"])
    body.post(-0.035, -0.027, 0.0265, m["yellow"])
    fuse_top(body, m, 0.034)
    root = body.finish("smoke_v0", coll)
    mark_root(root, "smoke")
    return root, [root], empty("fuse_smoke", coll, root, (0.0, 0.0, 0.05))


BUILDERS = {
    "pistol": build_pistol,
    "sniper": build_sniper,
    "knife": build_knife,
    "frag": build_frag,
    "flash": build_flash,
    "smoke": build_smoke,
}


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


def summary(meshes, marker):
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in meshes)
    xs, ys, zs = [], [], []
    for o in meshes:
        mw = Matrix.Translation(o.location) if o.parent else Matrix.Identity(4)
        for v in o.data.vertices:
            w = mw @ v.co
            xs.append(w.x), ys.append(w.y), zs.append(w.z)
    return {
        "triangles": tris,
        "size_m": [round(max(xs) - min(xs), 3), round(max(ys) - min(ys), 3), round(max(zs) - min(zs), 3)],
        marker.name: [round(c, 3) for c in marker.location],
    }


def build():
    clear_previous()
    materials = None
    scenes = []
    result = {}
    for weapon_id in WEAPON_IDS:
        scene = bpy.data.scenes.new(scene_name(weapon_id))
        scene.unit_settings.system = "METRIC"
        scene.unit_settings.scale_length = 1.0
        coll = bpy.data.collections.new(PREFIX + weapon_id)
        scene.collection.children.link(coll)
        if materials is None:
            materials = {
                "steel": solid_material("steel", (0.09, 0.095, 0.10), metallic=0.85, roughness=0.42),
                "polymer": solid_material("polymer", (0.035, 0.035, 0.03), metallic=0.0, roughness=0.7),
                "black": solid_material("black", (0.02, 0.02, 0.022), metallic=0.3, roughness=0.5),
                "olive": solid_material("olive", (0.13, 0.15, 0.08), metallic=0.0, roughness=0.75),
                "blade": solid_material("blade", (0.55, 0.57, 0.6), metallic=1.0, roughness=0.25),
                "light": solid_material("light", (0.62, 0.64, 0.66), metallic=0.6, roughness=0.4),
                "grey_green": solid_material("grey_green", (0.22, 0.27, 0.22), metallic=0.0, roughness=0.7),
                "yellow": solid_material("yellow", (0.8, 0.62, 0.08), metallic=0.0, roughness=0.6),
                "wood": wood_material(),
            }
        root, meshes, marker = BUILDERS[weapon_id](coll, materials)
        export_scene(scene, weapon_id)
        scenes.append(scene)
        result[weapon_id] = {
            "glb": os.path.relpath(glb_path(weapon_id), ROOT),
            "glb_bytes": os.path.getsize(glb_path(weapon_id)),
            **summary(meshes, marker),
        }

    window = bpy.context.window
    if window is not None:
        window.scene = scenes[0]
    bpy.data.libraries.write(BLEND_OUT, set(scenes), path_remap="RELATIVE_ALL", compress=True)
    result["blend"] = os.path.relpath(BLEND_OUT, ROOT)
    return result


if __name__ == "__main__":
    print("weapons_v0:", json.dumps(build(), ensure_ascii=False))
