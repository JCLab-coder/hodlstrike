"""임시 소총 v0 를 직접 만들어 assets/gun_v0.glb 로 내보낸다.

어느 실제 총이나 게임 속 총도 본뜨지 않은 단순한 상자와 원통 조립이다.
몸통, 총열, 총열 덮개, 손잡이, 방아쇠, 탄창, 개머리, 가늠자, 가늠쇠, 소염기로 이루어진다.

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/gun_rifle_v0.py
  MCP: runpy.run_path("<프로젝트>/blender/gun_rifle_v0.py", run_name="not_main")["build"]()

기준 (1인칭 화면에 붙일 때 쓴다):
- 단위는 m. 길이 약 0.91m (개머리 끝 y=-0.29 에서 총구 끝 y=0.62).
- 원점은 손잡이를 쥔 손의 가운데. 그래서 손 모델이나 카메라 기준 위치에 원점만 맞추면 된다.
- 총구는 Blender 의 +y 쪽을 향한다. glb 로 내보내면 three.js 의 -z 쪽, 곧 카메라가 보는 쪽이 된다.
- 위는 Blender 의 +z, three.js 의 +y.
- 총구 끝에 "muzzle" 빈 물체가 있다. 총구 불꽃과 탄이 나가는 자리로 쓴다. 회전이 없어 축이 총과 같다.
- 탄창은 재장전 동작을 붙일 수 있게 "magazine" 이라는 따로 된 물체다.
- 맨 위 물체 "rifle_v0" 의 extras 에 1인칭 화면에서 놓을 자리(viewOffset)를 적어 둔다.

지키는 것:
- 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
- 이 스크립트가 만드는 물체에는 "hodl_owner" 표시를 단다. 다시 실행하면 그 물체와 "gr_" 로 시작하는
  데이터만 지우고 "gun_rifle_v0" 장면에 새로 만든다. 다른 장면과 물체는 건드리지 않는다.
"""

import json
import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


TEX_DIR = project_path("assets", "textures")
GLB_OUT = project_path("assets", "gun_v0.glb")
BLEND_OUT = project_path("assets", "gun_v0.blend")

OWNER = "gun_rifle_v0"
PREFIX = "gr_"
SCENE_NAME = "gun_rifle_v0"
SEGMENTS = 12  # 원통의 둘레 칸 수

# 1인칭 화면에서 카메라에 대한 총 원점의 자리 (three.js 좌표, m). 오른손 허리 높이쯤.
VIEW_OFFSET = (0.22, -0.27, -0.50)


# ---------------------------------------------------------------- 정리


def clear_previous():
    scene = bpy.data.scenes.get(SCENE_NAME)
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
    """골목 블록 때 받아 512 로 줄여 둔 Poly Haven wood_planks 를 쓴다."""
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


# ---------------------------------------------------------------- 메시 조각


def box_uv(bm, tile):
    """면이 향하는 축으로 투영해 UV 를 단다. 옆면은 u 가 총의 길이 방향(y)을 따른다."""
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
        length = y1 - y0
        bmesh.ops.create_cone(part, cap_ends=True, segments=SEGMENTS,
                              radius1=radius, radius2=radius, depth=length)
        m = Matrix.Translation((0.0, (y0 + y1) / 2, z)) @ Matrix.Rotation(math.radians(-90), 4, "X")
        bmesh.ops.transform(part, matrix=m, verts=part.verts)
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


# ---------------------------------------------------------------- 조립


def build():
    clear_previous()
    scene = bpy.data.scenes.new(SCENE_NAME)
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    coll = bpy.data.collections.new(PREFIX + "gun")
    scene.collection.children.link(coll)

    steel = solid_material("steel", (0.09, 0.095, 0.10), metallic=0.85, roughness=0.42)
    dark = solid_material("polymer", (0.035, 0.035, 0.03), metallic=0.0, roughness=0.7)
    wood = wood_material()

    # 높이 기준: 몸통 아래 z=0.055, 위 z=0.125, 총열 축 z=0.10, 조준선 z=0.165
    body = Part()
    # 몸통
    body.box((0.0, 0.06, 0.09), (0.05, 0.32, 0.07), steel)
    # 몸통 위 조준 받침
    body.box((0.0, 0.06, 0.131), (0.026, 0.24, 0.012), steel)
    # 가늠자: 받침 뒤쪽에 홈이 파인 두 기둥
    body.box((-0.009, -0.045, 0.151), (0.008, 0.02, 0.028), steel)
    body.box((0.009, -0.045, 0.151), (0.008, 0.02, 0.028), steel)
    # 총열 덮개 (나무)
    body.box((0.0, 0.33, 0.092), (0.056, 0.22, 0.058), wood, tile=0.5)
    # 총열과 소염기
    body.tube(0.22, 0.58, 0.011, 0.10, steel)
    body.tube(0.56, 0.62, 0.016, 0.10, steel)
    # 가늠쇠: 총열 위 받침과 가는 기둥, 위 끝이 조준선 높이
    body.box((0.0, 0.50, 0.118), (0.024, 0.03, 0.016), steel)
    body.box((0.0, 0.50, 0.145), (0.006, 0.006, 0.040), steel)
    # 손잡이: 아래가 뒤로 15도 기운다. 원점이 쥔 손의 가운데.
    body.box((0.0, 0.0, 0.0), (0.032, 0.045, 0.11), dark, rot_x=-15)
    # 방아쇠와 방아쇠울
    body.box((0.0, 0.05, 0.035), (0.006, 0.008, 0.03), steel, rot_x=15)
    body.box((0.0, 0.055, 0.006), (0.012, 0.075, 0.006), steel)
    body.box((0.0, 0.092, 0.03), (0.012, 0.006, 0.05), steel)
    # 개머리 (나무): 옆에서 본 모양, 뒤로 갈수록 아래로 넓어진다
    stock = [(-0.10, 0.065), (-0.27, -0.02), (-0.27, 0.13), (-0.10, 0.12)]
    body.hull(stock, 0.04, wood, tile=0.5)
    # 개머리판
    body.box((0.0, -0.28, 0.055), (0.044, 0.02, 0.155), dark)

    root = body.finish("rifle_v0", coll)
    root["hodl_kind"] = "gun"
    root["origin"] = "grip"
    root["forward"] = "+y in Blender, -z in three.js"
    root["viewOffset"] = list(VIEW_OFFSET)

    # 탄창: 재장전 동작을 붙일 수 있게 따로 둔다. 앞으로 8도 기운 곧은 상자.
    mag = Part()
    mag.box((0.0, 0.0, -0.095), (0.028, 0.075, 0.19), dark, rot_x=8)
    mag_obj = mag.finish("magazine", coll, parent=root)
    mag_obj.location = (0.0, 0.135, 0.055)  # 몸통 아래 탄창 구멍 자리

    muzzle = make_object("muzzle", None, coll, parent=root)
    muzzle.empty_display_type = "ARROWS"
    muzzle.empty_display_size = 0.06
    # 소염기 끝, 총열 축. 회전은 두지 않아 축이 총과 같다. three.js 에서 이 노드의 -z 가 총구 방향.
    muzzle.location = (0.0, 0.62, 0.10)

    window = bpy.context.window
    if window is not None:
        window.scene = scene

    with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
        bpy.ops.export_scene.gltf(
            filepath=GLB_OUT,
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

    bpy.data.libraries.write(BLEND_OUT, {scene}, path_remap="RELATIVE_ALL", compress=True)

    meshes = [root, mag_obj]
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in meshes)
    xs, ys, zs = [], [], []
    for o in meshes:
        mw = Matrix.Translation(o.location) if o.parent else Matrix.Identity(4)
        for v in o.data.vertices:
            w = mw @ v.co
            xs.append(w.x), ys.append(w.y), zs.append(w.z)
    return {
        "glb": os.path.relpath(GLB_OUT, ROOT),
        "glb_bytes": os.path.getsize(GLB_OUT),
        "blend": os.path.relpath(BLEND_OUT, ROOT),
        "triangles": tris,
        "size_m": [round(max(xs) - min(xs), 3), round(max(ys) - min(ys), 3), round(max(zs) - min(zs), 3)],
        "muzzle": [round(c, 3) for c in muzzle.location],
    }


if __name__ == "__main__":
    result = build()
    print("gun_rifle_v0:", json.dumps(result, ensure_ascii=False))
