"""골목 첫 블록을 maps/map_block.json 평면도대로 조립해 assets/map_block.glb 로 내보낸다.

Kenney Building Kit 의 벽, 문, 창, 바닥, 지붕 조각을 가져와 Poly Haven 실사 텍스처로 다시 칠하고,
세트에 없는 나무 상자와 모서리 기둥은 직접 만든다.

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/build_map_block.py
  MCP: runpy.run_path("<프로젝트>/blender/build_map_block.py", run_name="__main__")

지키는 것:
- 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 모든 경로는 project_path() 를 거친다.
- 인터넷에 접속하지 않는다.
- 이 스크립트가 만드는 데이터는 모두 이름이 "mb_" 로 시작하고 "map_block" 장면에만 놓인다.
  다시 실행하면 그것들만 지우고 새로 만든다. 열려 있는 다른 장면과 물체는 건드리지 않는다.

만드는 것:
- assets/textures/*_512.jpg : 받은 1k 텍스처를 512 로 줄인 것
- assets/map_block.glb      : 게임에 쓰는 결과
- assets/map_block.blend    : 고칠 때 여는 Blender 원본 (map_block 장면만 들어 있다)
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


PLAN = project_path("maps", "map_block.json")
KIT_DIR = project_path("assets", "imported", "kenney_building-kit", "glb")
PH_DIR = project_path("assets", "imported", "polyhaven")
TEX_DIR = project_path("assets", "textures")
GLB_OUT = project_path("assets", "map_block.glb")
BLEND_OUT = project_path("assets", "map_block.blend")

PREFIX = "mb_"
SCENE_NAME = "map_block"
TEX_SIZE = 512
WALL_ROW = 2.4  # Kenney 벽 조각 한 줄의 높이
DOOR_OPENING_CENTER = 0.45  # 문짝 경첩에서 문틀 구멍 가운데까지 (Kenney 문 조각 기준)

# 재질 이름: (Poly Haven 텍스처 id, 텍스처 한 장이 덮는 길이 m)
SURFACES = {
    "sand_wall": ("sandstone_cracks", 2.0),
    "pavement": ("concrete_pavement", 1.8),
    "wood": ("wood_planks", 1.5),
}
# 쇠: 무기에 쓰는 CC0 쇠 텍스처(ambientCG Metal038, blender/weapons_v1.py 가 줄여 둔 것)를 그대로 쓴다. 칠한 회색 쇠
METAL = {"diff": "steel_diff_512.jpg", "arm": "steel_arm_256.jpg", "nor": "steel_nor_gl_256.jpg", "tint": (0.62, 0.66, 0.66), "tile": 1.0}

# 평면도의 겉 재질(maps/map_block.json 의 materials)을 그림 재질로. 담과 바닥의 돌은 모래벽과 바닥돌로 칠한다.
# 같은 평면도를 읽는 충돌 상자(client/src/sim/collision.js)가 맞은 자리의 흔적과 소리에 같은 재질을 쓴다.
SURFACE_OF = {
    "wall": {"stone": "sand_wall", "wood": "wood", "metal": "metal"},
    "floor": {"stone": "pavement", "wood": "wood", "metal": "metal"},
    "crate": {"stone": "sand_wall", "wood": "wood", "metal": "metal"},
    "door": {"stone": "sand_wall", "wood": "wood", "metal": "metal"},
}
MATERIAL_DEFAULTS = {"wall": "stone", "floor": "stone", "crate": "wood", "door": "metal"}


def material_of(plan, kind, item=None):
    defaults = {**MATERIAL_DEFAULTS, **plan.get("materials", {}).get("default", {})}
    return (item or {}).get("material", defaults[kind])


# ---------------------------------------------------------------- 정리


def clear_previous():
    scene = bpy.data.scenes.get(SCENE_NAME)
    if scene is not None:
        bpy.data.scenes.remove(scene)
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials,
                 bpy.data.images, bpy.data.collections):
        for block in [b for b in coll if b.name.startswith(PREFIX)]:
            coll.remove(block)


# ---------------------------------------------------------------- 텍스처와 재질


def load_texture(tex_id, kind, non_color):
    """1k 원본을 512 로 줄여 assets/textures 에 저장하고 그것을 불러온다."""
    src = project_path(PH_DIR, tex_id, f"{tex_id}_{kind}_1k.jpg")
    dst = project_path(TEX_DIR, f"{tex_id}_{kind}_{TEX_SIZE}.jpg")
    os.makedirs(TEX_DIR, exist_ok=True)

    img = bpy.data.images.load(src)
    img.name = f"{PREFIX}tmp_{tex_id}_{kind}"
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    img.scale(TEX_SIZE, TEX_SIZE)
    img.filepath_raw = dst
    img.file_format = "JPEG"
    img.save()
    bpy.data.images.remove(img)

    img = bpy.data.images.load(dst)
    img.name = f"{PREFIX}{tex_id}_{kind}"
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    return img


def make_surface_material(name, tex_id):
    mat = bpy.data.materials.new(PREFIX + name)
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.0
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    diff = nt.nodes.new("ShaderNodeTexImage")
    diff.image = load_texture(tex_id, "diff", non_color=False)
    nt.links.new(diff.outputs["Color"], bsdf.inputs["Base Color"])

    # arm: R=차폐, G=거칠기, B=금속. 거칠기만 쓴다.
    arm = nt.nodes.new("ShaderNodeTexImage")
    arm.image = load_texture(tex_id, "arm", non_color=True)
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(arm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])

    nor = nt.nodes.new("ShaderNodeTexImage")
    nor.image = load_texture(tex_id, "nor_gl", non_color=True)
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def make_metal_material():
    """이미 줄여 둔 쇠 텍스처(assets/textures/steel_*)로 칠한 쇠"""
    mat = bpy.data.materials.new(PREFIX + "metal")
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.6
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    def tex(name, non_color):
        img = bpy.data.images.load(project_path(TEX_DIR, name))
        img.name = PREFIX + name
        if non_color:
            img.colorspace_settings.name = "Non-Color"
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = img
        return node

    diff = tex(METAL["diff"], False)
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.inputs["B"].default_value = (*METAL["tint"], 1.0)
    nt.links.new(diff.outputs["Color"], mix.inputs["A"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    arm = tex(METAL["arm"], True)
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(arm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nor = tex(METAL["nor"], True)
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mat["tile"] = METAL["tile"]
    return mat


def make_glass_material():
    mat = bpy.data.materials.new(PREFIX + "glass")
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.35, 0.45, 0.5, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.15
    bsdf.inputs["Alpha"].default_value = 0.45
    mat.surface_render_method = "BLENDED"
    return mat


# ---------------------------------------------------------------- Kenney 조각


def world_matrix(obj):
    m = obj.matrix_basis.copy()
    if obj.parent is not None:
        m = world_matrix(obj.parent) @ obj.matrix_parent_inverse @ m
    return m


def merge_into(bm, part):
    """part 를 bm 에 덧붙이고 part 는 비운다.

    UV 층은 part 의 활성 층 하나만 "UVMap" 이름으로 남긴다. 이름이 다른 층이 섞이면
    합칠 때 층이 둘로 갈라져 텍스처가 빈 층을 읽는다. (Kenney 조각의 UV 층 이름은 "Float2")
    """
    tmp = bpy.data.meshes.new(PREFIX + "tmp_part")
    part.to_mesh(tmp)
    part.free()
    if tmp.uv_layers.active is not None:
        keep = tmp.uv_layers.active.name
        for other in [l.name for l in tmp.uv_layers if l.name != keep]:
            tmp.uv_layers.remove(tmp.uv_layers[other])
        tmp.uv_layers[keep].name = "UVMap"
    bm.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)


def import_piece(name, close_door=False):
    """Kenney glb 하나를 불러와 메시 하나로 합친다. 불러올 때 생긴 데이터는 모두 지운다.

    돌려주는 값: (합친 Mesh, 면의 material_index 별 원래 재질 이름 목록)
    """
    before = {c: set(getattr(bpy.data, c)) for c in ("objects", "meshes", "materials", "images")}
    scene = bpy.data.scenes[SCENE_NAME]
    with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0],
                                   collection=scene.collection):
        bpy.ops.import_scene.gltf(filepath=project_path(KIT_DIR, name + ".glb"))
    new = {c: [b for b in getattr(bpy.data, c) if b not in before[c]] for c in before}

    if close_door:
        # 문 조각은 조금 열린 채로 들어 있다. 문짝 회전을 없애 닫는다.
        for obj in new["objects"]:
            if obj.name.startswith("door") and obj.type == "MESH":
                obj.rotation_mode = "QUATERNION"
                obj.rotation_quaternion = (1, 0, 0, 0)

    mat_names = []
    bm = bmesh.new()
    for obj in sorted(new["objects"], key=lambda o: o.name):
        if obj.type != "MESH":
            continue
        part = bmesh.new()
        part.from_mesh(obj.data)
        bmesh.ops.transform(part, matrix=world_matrix(obj), verts=part.verts)
        for f in part.faces:
            mname = obj.data.materials[f.material_index].name if obj.data.materials else "colormap"
            mname = mname.split(".")[0]
            if mname not in mat_names:
                mat_names.append(mname)
            f.material_index = mat_names.index(mname)
        merge_into(bm, part)

    mesh = bpy.data.meshes.new(f"{PREFIX}tmp_src_{name}")
    bm.to_mesh(mesh)
    bm.free()

    for obj in new["objects"]:
        bpy.data.objects.remove(obj)
    for c in ("meshes", "materials", "images"):
        for block in new[c]:
            if block.name in getattr(bpy.data, c):
                getattr(bpy.data, c).remove(block)
    return mesh, mat_names


# ---------------------------------------------------------------- 메시 모으기


def box_uv(bm, uv_layer, faces, tile, local=False, size=1.0):
    """면이 향하는 축으로 투영해 UV 를 단다. tile 은 텍스처 한 장이 덮는 길이(m)."""
    for f in faces:
        n = f.normal
        axis = max(range(3), key=lambda i: abs(n[i]))
        for loop in f.loops:
            co = loop.vert.co
            if axis == 2:
                u, v = co.x, co.y
            elif axis == 0:
                u, v = co.y, co.z
            else:
                u, v = co.x, co.z
            if local:
                loop[uv_layer].uv = (u / size + 0.5, v / size + 0.5)
            else:
                loop[uv_layer].uv = (u / tile, v / tile)


class MeshBuilder:
    """여러 조각을 월드 좌표로 옮겨 메시 하나에 모은다."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.materials = []

    def _index(self, mat):
        if mat not in self.materials:
            self.materials.append(mat)
        return self.materials.index(mat)

    def _append(self, part):
        merge_into(self.bm, part)

    def add_piece(self, src, matrix, matmap):
        mesh, mat_names = src
        part = bmesh.new()
        part.from_mesh(mesh)
        bmesh.ops.transform(part, matrix=matrix, verts=part.verts)
        part.normal_update()
        uv = part.loops.layers.uv.verify()
        for f in part.faces:
            mat = matmap[mat_names[f.material_index]]
            f.material_index = self._index(mat)
            f.smooth = False
            if mat.get("tile"):
                box_uv(part, uv, [f], mat["tile"])
        self._append(part)

    def add_box(self, size, matrix, mat, local_uv=True):
        part = bmesh.new()
        bmesh.ops.create_cube(part, size=1.0)
        bmesh.ops.scale(part, vec=size, verts=part.verts)
        part.normal_update()
        uv = part.loops.layers.uv.verify()
        if local_uv:
            box_uv(part, uv, part.faces, None, local=True, size=max(size))
        bmesh.ops.transform(part, matrix=matrix, verts=part.verts)
        part.normal_update()
        if not local_uv:
            box_uv(part, uv, part.faces, mat["tile"])
        for f in part.faces:
            f.material_index = self._index(mat)
            f.smooth = False
        self._append(part)

    def finish(self, collection):
        mesh = bpy.data.meshes.new(PREFIX + self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for mat in self.materials:
            mesh.materials.append(mat)
        obj = bpy.data.objects.new(PREFIX + self.name, mesh)
        collection.objects.link(obj)
        return obj


# ---------------------------------------------------------------- 평면도 읽기


def wall_modules(plan):
    """벽 선분을 2m 칸으로 나눈다. (칸 가운데 x, y, 벽 방향 회전 라디안) 을 돌려준다."""
    step = plan["module"]
    for wall in plan["walls"]:
        a, b = Vector(wall["from"]), Vector(wall["to"])
        length = (b - a).length
        count = round(length / step)
        if abs(count * step - length) > 1e-6 or (a.x != b.x and a.y != b.y):
            raise ValueError(f"벽은 축에 나란하고 길이가 {step}m 의 배수여야 한다: {wall}")
        direction = (b - a).normalized()
        # Kenney 벽 조각은 y 축을 따라 놓여 있다.
        rot = 0.0 if abs(direction.y) > 0.5 else math.pi / 2
        for i in range(count):
            c = a + direction * (step * i + step / 2)
            yield (round(c.x, 4), round(c.y, 4)), rot


def wall_ends(plan):
    ends = set()
    for wall in plan["walls"]:
        ends.add(tuple(wall["from"]))
        ends.add(tuple(wall["to"]))
    return sorted(ends)


def cells(rect, step):
    x0, y0, x1, y1 = rect
    for i in range(round((x1 - x0) / step)):
        for j in range(round((y1 - y0) / step)):
            yield x0 + step * (i + 0.5), y0 + step * (j + 0.5)


def place(x, y, z=0.0, yaw=0.0):
    return Matrix.Translation((x, y, z)) @ Matrix.Rotation(yaw, 4, "Z")


def add_marker(collection, item, kind):
    empty = bpy.data.objects.new(PREFIX + item["id"], None)
    empty.empty_display_type = "SINGLE_ARROW" if kind == "spawn" else "PLAIN_AXES"
    empty.empty_display_size = 0.6
    x, y = item["at"]
    empty.location = (x, y, 0.0)
    # 빈 물체의 화살표(+z)를 바라보는 방향으로 눕힌다. yaw 0 = 북쪽(+y).
    empty.rotation_euler = (-math.pi / 2, 0.0, math.radians(item.get("yaw", 0)))
    empty["kind"] = kind
    empty["yaw"] = item.get("yaw", 0)
    if "name" in item:
        empty["name"] = item["name"]
    collection.objects.link(empty)
    return empty


# ---------------------------------------------------------------- 조립


def build():
    with open(PLAN, encoding="utf-8") as f:
        plan = json.load(f)

    clear_previous()
    scene = bpy.data.scenes.new(SCENE_NAME)
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    root = bpy.data.collections.new(PREFIX + "map_block")
    scene.collection.children.link(root)

    mats = {}
    for name, (tex_id, tile) in SURFACES.items():
        mats[name] = make_surface_material(name, tex_id)
        mats[name]["tile"] = tile
    mats["glass"] = make_glass_material()
    mats["metal"] = make_metal_material()

    def surface(kind, item=None):
        return mats[SURFACE_OF[kind][material_of(plan, kind, item)]]

    wall_map = {"colormap": surface("wall"), "glass": mats["glass"]}
    ground_map = {"colormap": surface("floor")}
    roof_map = {"colormap": mats["pavement"]}

    src = {
        "wall": import_piece("wall"),
        "doorway": import_piece("wall-doorway-square"),
        "window": import_piece("wall-window-square"),
        "door": import_piece("door-rotate-square-a", close_door=True),
        "floor": import_piece("floor"),
        "roof": import_piece("roof-flat-center"),
    }

    doors = {tuple(d["at"]): d for d in plan["doors"]}
    windows = {tuple(w) for w in plan["windows"]}
    step = plan["module"]
    height = plan["wallHeight"]
    rows = round(height / WALL_ROW)

    walls = MeshBuilder("walls")
    door_leaves = MeshBuilder("doors")
    used_doors, used_windows = set(), set()
    for (x, y), rot in wall_modules(plan):
        for row in range(rows):
            m = place(x, y, row * WALL_ROW, rot)
            door = doors.get((x, y)) if row == 0 else None
            if door is not None:
                used_doors.add((x, y))
                walls.add_piece(src["doorway"], m, wall_map)
                if door["kind"] == "closed":
                    leaf = m @ Matrix.Translation((0.0, DOOR_OPENING_CENTER, 0.0))
                    door_leaves.add_piece(src["door"], leaf, {"colormap": surface("door", door)})
            elif row == rows - 1 and (x, y) in windows:
                used_windows.add((x, y))
                walls.add_piece(src["window"], m, wall_map)
            else:
                walls.add_piece(src["wall"], m, wall_map)

    missing = (set(doors) - used_doors) | (windows - used_windows)
    if missing:
        raise ValueError(f"벽 위에 있지 않은 문이나 창: {sorted(missing)}")

    # 벽 끝마다 얇은 기둥을 세워 모서리 틈을 막는다. (세트에 맞는 조각이 없어 직접 만든다)
    for x, y in wall_ends(plan):
        walls.add_box((0.1, 0.1, height), place(x, y, height / 2), mats["sand_wall"], local_uv=False)

    floor = MeshBuilder("floor")
    for area in plan["areas"]:
        for x, y in cells(area["rect"], step):
            floor.add_piece(src["floor"], place(x, y, -0.1), ground_map)

    roofs = MeshBuilder("roofs")
    for building in plan["buildings"]:
        for x, y in cells(building["rect"], step):
            roofs.add_piece(src["roof"], place(x, y, height), roof_map)

    # 차양: 담에 붙은 얇은 쇠 지붕 판 (평면도의 canopies, 2-17 소리 검사의 '지붕 아래' 자리). 세트에 맞는 조각이 없어 직접 만든다
    canopies = MeshBuilder("canopies")
    for c in plan.get("canopies", []):
        x0, y0, x1, y1 = c["rect"]
        t = c["thickness"]
        canopies.add_box((x1 - x0, y1 - y0, t), place((x0 + x1) / 2, (y0 + y1) / 2, c["z"] + t / 2), mats["metal"], local_uv=False)

    objects = [walls.finish(root), door_leaves.finish(root), floor.finish(root), roofs.finish(root)]
    if plan.get("canopies"):
        objects.append(canopies.finish(root))

    # 나무 상자: 세트에 없어서 직접 만든다. 한 면에 판자 텍스처 한 장.
    for crate in plan["crates"]:
        b = MeshBuilder(crate["id"])
        s = crate["size"]
        x, y = crate["at"]
        b.add_box((s, s, s), place(x, y, crate.get("z", 0.0) + s / 2, math.radians(crate.get("yaw", 0))), surface("crate", crate))
        obj = b.finish(root)
        obj["kind"] = "crate"
        obj["size"] = s
        obj["material"] = material_of(plan, "crate", crate)
        objects.append(obj)

    markers = [add_marker(root, s, "spawn") for s in plan["spawns"]]
    markers += [add_marker(root, t, "target") for t in plan["targets"]]

    for mesh in [m for m in bpy.data.meshes if m.name.startswith(PREFIX + "tmp_")]:
        bpy.data.meshes.remove(mesh)

    # 화면이 있으면 이 장면을 띄운다. (배경 실행에는 화면이 없다)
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

    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objects)
    return {
        "glb": os.path.relpath(GLB_OUT, ROOT),
        "glb_bytes": os.path.getsize(GLB_OUT),
        "blend": os.path.relpath(BLEND_OUT, ROOT),
        "triangles": tris,
        "objects": [o.name for o in objects],
        "markers": [o.name for o in markers],
    }


if __name__ == "__main__":
    result = build()
    print("map_block:", json.dumps(result, ensure_ascii=False))
