"""폭탄 v1 (기획서 4-2): 공격팀이 설치 지점에 놓는 폭탄의 겉모습.

국방색 쇠 상자(가로 0.30, 세로 0.20, 높이 0.10m) 위에 어두운 유리 숫자판, 둥근 전선 세 가닥, 들고 다니는 손잡이 띠,
깜빡이는 작은 빨간 등 하나. 어느 게임 속 폭탄의 생김새도 본뜨지 않고 이 파일의 치수대로 새로 그린 모양이다.
기준은 docs/화풍.md 의 기준표 '폭탄' 줄 (삼각형 500, 텍스처 한 변 256, 0.2MB).

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/bomb_v1.py
  MCP: runpy.run_path("<프로젝트>/blender/bomb_v1.py", run_name="not_main")["build"]()

좌표: 단위는 m. 원점은 바닥 가운데 (바닥에 놓으면 그대로 선다). 위는 Blender +z, three.js +y. 긴 쪽이 x.
클라이언트가 쓰는 이름: 맨 위 물체 bomb, 빨간 등 물체와 재료 bomb_led (재료의 emissive 를 깜빡인다), 숫자판 재료 bomb_screen.

내보내는 것: assets/bomb_v1.glb, assets/bomb_v1.blend
텍스처: assets/textures/steel_diff_256.jpg (CC0 ambientCG Metal038 을 줄인 것, docs/출처.md 의 무기 텍스처) 를 국방색으로 물들여 쓴다.

지키는 것: 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다. 다시 실행하면 이 스크립트의 장면과
"b1_" 로 시작하는 데이터만 지우고 새로 만든다.
"""

import json
import math
import os

import bmesh
import bpy

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


GLB_OUT = project_path("assets", "bomb_v1.glb")
BLEND_OUT = project_path("assets", "bomb_v1.blend")
STEEL_TEX = project_path("assets", "textures", "steel_diff_256.jpg")
SCENE = "bomb_v1_scene"  # 맨 위 물체 이름(bomb)과 달라야 한다
PREFIX = "b1_"

W, D, H = 0.30, 0.20, 0.10  # 상자: 가로(x), 세로(y), 높이(z)


def clear_previous():
    s = bpy.data.scenes.get(SCENE)
    if s is not None:
        for o in list(s.objects):
            bpy.data.objects.remove(o)
        bpy.data.scenes.remove(s)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.collections):
        for block in [b for b in coll if b.name.startswith(PREFIX) or b.name in ("bomb_led", "bomb_screen")]:
            coll.remove(block)


def material(name, color, rough, metal, tex=None, emissive=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if tex:
        img = bpy.data.images.load(tex, check_existing=True)
        img.name = PREFIX + "steel"
        node = m.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = img
        mix = m.node_tree.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        m.node_tree.links.new(node.outputs["Color"], mix.inputs[6])
        mix.inputs[7].default_value = (*color, 1)
        m.node_tree.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    if emissive:
        bsdf.inputs["Emission Color"].default_value = (*emissive, 1)
        bsdf.inputs["Emission Strength"].default_value = 1.0
    return m


def box_uv(bm, tile):
    uv = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        a, b = [i for i in range(3) if i != ax]
        for loop in f.loops:
            loop[uv].uv = (loop.vert.co[a] / tile, loop.vert.co[b] / tile)


def mesh_obj(name, bm, mat, coll, parent=None):
    box_uv(bm, 0.25)
    me = bpy.data.meshes.new(PREFIX + name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = False
    o = bpy.data.objects.new(name, me)
    coll.objects.link(o)
    if parent:
        o.parent = parent
    return o


def cube(bm, center, size):
    r = bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=r["verts"])
    bmesh.ops.translate(bm, vec=center, verts=r["verts"])


def bevel_box(bm, center, size, off):
    cube(bm, center, size)
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=off, segments=1, affect="EDGES", profile=0.5)


def wire(bm, pts, r, seg=6):
    """점들을 잇는 둥근 전선 (마디마다 원통)"""
    for p0, p1 in zip(pts, pts[1:]):
        dx, dy, dz = (p1[i] - p0[i] for i in range(3))
        L = math.sqrt(dx * dx + dy * dy + dz * dz)
        res = bmesh.ops.create_cone(bm, cap_ends=False, segments=seg, radius1=r, radius2=r, depth=L)
        vs = res["verts"]
        # z 축 원통을 마디 방향으로
        from mathutils import Vector

        rot = Vector((0, 0, 1)).rotation_difference(Vector((dx, dy, dz)).normalized()).to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=rot, verts=vs)
        bmesh.ops.translate(bm, vec=((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2), verts=vs)


def build():
    clear_previous()
    scene = bpy.data.scenes.new(SCENE)
    coll = bpy.data.collections.new(PREFIX + "bomb")
    scene.collection.children.link(coll)

    olive = material(PREFIX + "olive", (0.20, 0.22, 0.11), 0.65, 0.35, tex=STEEL_TEX)
    dark = material(PREFIX + "dark", (0.05, 0.05, 0.05), 0.6, 0.2)
    screen = material("bomb_screen", (0.02, 0.05, 0.03), 0.15, 0.0, emissive=(0.05, 0.25, 0.08))
    led = material("bomb_led", (0.35, 0.02, 0.02), 0.3, 0.0, emissive=(1.0, 0.05, 0.03))
    wires = [material(PREFIX + "w_red", (0.45, 0.05, 0.04), 0.5, 0.0), material(PREFIX + "w_yel", (0.55, 0.45, 0.06), 0.5, 0.0), material(PREFIX + "w_blu", (0.06, 0.12, 0.40), 0.5, 0.0)]

    # 몸: 모서리를 깎은 상자와 아래 받침 테두리
    bm = bmesh.new()
    bevel_box(bm, (0, 0, (H + 0.006) / 2), (W, D, H - 0.006), 0.008)  # 받침(0 ~ 0.006) 위부터 H 까지
    root = mesh_obj("bomb", bm, olive, coll)
    bm = bmesh.new()
    cube(bm, (0, 0, 0.003), (W - 0.01, D - 0.01, 0.006))  # 고무 받침
    cube(bm, (-W / 2 + 0.06, 0, H + 0.004), (0.07, 0.11, 0.008))  # 숫자판 테두리
    for x in (-0.11, 0.11):  # 손잡이 띠의 쇠고리
        cube(bm, (x, D / 2 - 0.035, H + 0.004), (0.025, 0.02, 0.008))
    mesh_obj("bomb_trim", bm, dark, coll, root)
    # 숫자판 (어두운 유리, 테두리 안)
    bm = bmesh.new()
    cube(bm, (-W / 2 + 0.06, 0, H + 0.009), (0.055, 0.09, 0.003))
    mesh_obj("bomb_screen", bm, screen, coll, root)
    # 손잡이 띠: 두 고리 사이를 낮게 넘는 납작한 띠
    bm = bmesh.new()
    pts = [(-0.11, D / 2 - 0.035, H + 0.008), (-0.09, D / 2 - 0.035, H + 0.03), (0.09, D / 2 - 0.035, H + 0.03), (0.11, D / 2 - 0.035, H + 0.008)]
    for p0, p1 in zip(pts, pts[1:]):
        cx, cy, cz = ((p0[i] + p1[i]) / 2 for i in range(3))
        L = math.dist(p0, p1)
        res = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(L, 0.022, 0.005), verts=res["verts"])
        ang = math.atan2(p1[2] - p0[2], p1[0] - p0[0])
        from mathutils import Matrix

        bmesh.ops.transform(bm, matrix=Matrix.Rotation(-ang, 4, "Y"), verts=res["verts"])
        bmesh.ops.translate(bm, vec=(cx, cy, cz), verts=res["verts"])
    mesh_obj("bomb_strap", bm, dark, coll, root)
    # 전선 세 가닥: 숫자판 옆에서 나와 둥글게 넘어 반대쪽 단자로
    for k, mat in enumerate(wires):
        y = -0.05 + k * 0.035
        z0 = H + 0.004
        bm = bmesh.new()
        wire(bm, [(-0.07, y, z0), (-0.03, y, z0 + 0.025 + 0.006 * k), (0.04, y + 0.01, z0 + 0.03 + 0.006 * k), (0.10, y, z0)], 0.0045)
        mesh_obj(f"bomb_wire_{k}", bm, mat, coll, root)
    # 빨간 등: 숫자판 위쪽 작은 둥근 알
    bm = bmesh.new()
    res = bmesh.ops.create_uvsphere(bm, u_segments=8, v_segments=4, radius=0.008)
    bmesh.ops.translate(bm, vec=(-W / 2 + 0.06, -0.075, H + 0.012), verts=res["verts"])
    mesh_obj("bomb_led", bm, led, coll, root)

    with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
        bpy.ops.export_scene.gltf(filepath=GLB_OUT, export_format="GLB", use_active_scene=True, use_selection=False, export_yup=True, export_apply=True, export_extras=True, export_cameras=False, export_lights=False, export_image_format="AUTO")
    tris = 0
    for o in coll.objects:
        o.data.calc_loop_triangles()
        tris += len(o.data.loop_triangles)
    window = bpy.context.window
    if window is not None:
        window.scene = scene
    bpy.data.libraries.write(BLEND_OUT, {scene}, path_remap="RELATIVE_ALL", compress=True)
    return {"glb": os.path.relpath(GLB_OUT, ROOT), "glb_bytes": os.path.getsize(GLB_OUT), "triangles": tris, "objects": [o.name for o in coll.objects]}


if __name__ == "__main__":
    print("bomb_v1:", json.dumps(build(), ensure_ascii=False))
