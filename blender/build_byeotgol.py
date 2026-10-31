"""볕골을 세운다: 평면도(maps/byeotgol.json)대로 조각을 놓아 맵 하나를 만든다 (기획서 2-2-3).

자리는 모두 평면도에서 읽는다. 이 스크립트에 박아 넣은 자리는 하나도 없다.
  - 담: 평면도의 walls 를 2m 칸으로 끊어, 그 담이 둘러싼 덩어리의 층 수(heights, 없으면 wallRows)만큼 쌓는다.
        칸마다 꼭대기에 갓돌. 이름 붙인 작은 건물(landmarks)의 담은 돌, 나머지는 회벽.
  - 모서리: 담이 꺾이는 점마다, 그 점에 모이는 담 가운데 가장 높은 층 수만큼 기둥.
  - 바닥: 배치(layout)의 길 칸마다 한 장. 재질은 floors 구역, 구역 밖은 materials.default.floor.
  - 지붕과 천막: roofs 구역의 칸마다 (kind 가 wood 면 나무 지붕, cloth 면 천막).
  - 아치: 폭이 2칸 이하인 병목(chokepoints)마다 하나.
  - 상자: crates 마다 하나 (size, yaw, z, material).
  - 문틀과 문, 창, 낮은 담과 담 끝: 평면도에 doors, windows, lowWalls 가 있으면 놓는다 (장식 2-2-4 에서 올린다).
조각은 조각 모음(`kit_byeotgol.py`)이 만드는 것을 그대로 쓴다.

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/build_byeotgol.py
  MCP: runpy.run_path("<프로젝트>/blender/build_byeotgol.py", run_name="__main__")

지키는 것: 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않고, 인터넷에 접속하지 않는다.

만드는 것:
- assets/map_byeotgol.glb   : 게임이 읽을 맵 (2-2-6 에서 넣는다)
- assets/map_byeotgol.blend : 원본
- docs/맵/세운맵_위에서.png  : 위에서 본 그림
- docs/맵/세운맵_<자리>.png  : 사람 눈높이(1.7m) 그림, preview_byeotgol.py 와 같은 자리
  (한 장으로 묶는 것은 tools/sheet.py)
세운 것이 평면도와 같은지는 `harness/mapbuild.mjs` 가 잰다 (docs/맵.md 3.7).
"""

import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit_byeotgol as kb  # noqa: E402
import preview_byeotgol as pv  # noqa: E402

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
WRONG = "--wrong" in ARGS  # 일부러 틀리게 세운다 (세우기 검사가 잡는지 보려고)

PLAN = kb.project_path("maps", "byeotgol.json")
GLB_OUT = (kb.project_path("harness-output", "wrongbuild", "map_byeotgol_wrong.glb") if WRONG
           else kb.project_path("assets", "map_byeotgol.glb"))
BLEND_OUT = kb.project_path("assets", "map_byeotgol.blend")
DOC_DIR = kb.project_path("docs", "맵")
SCENE_NAME = "byeotgol"


# ---------------------------------------------------------------- 조각 만들기


def make_pieces(scene):
    """조각 모음과 같은 조각을 만든다. 돌려주는 값: {조각 id: 메시}"""
    palette = kb.colormap_pixels()
    mats = kb.make_materials()
    coll = bpy.data.collections.new(kb.PREFIX + "pieces")
    scene.collection.children.link(coll)
    out = {}
    sources = {}
    for pid, kfile, _, body, trim, close in kb.KENNEY:
        if kfile not in sources:
            sources[kfile] = kb.import_kenney(kfile, close, palette, scene)
        obj, _ = kb.kenney_repainted(pid, sources[kfile], body, trim, mats, coll)
        out[pid] = obj.data
    for pid, _ in kb.CUSTOM:
        obj, _ = kb.build_custom(pid, mats, coll)
        out[pid] = obj.data
    for obj in list(coll.objects):
        bpy.data.objects.remove(obj)
    bpy.data.collections.remove(coll)
    for mesh in [m for m in bpy.data.meshes if m.name.startswith(kb.PREFIX + "tmp_")]:
        bpy.data.meshes.remove(mesh)
    return out


# ---------------------------------------------------------------- 평면도 읽기


def plan_helpers(plan):
    s = plan["module"]
    W, H = plan["size"]

    def in_rect(x, y, rect):
        return rect[0] < x < rect[2] and rect[1] < y < rect[3]

    def in_block(x, y):
        if x < 0 or y < 0 or x > W or y > H:
            return True
        return plan["layout"][int((H - y) // s)][int(x // s)] != "."

    def rows_at(x, y):
        for h in plan.get("heights", []):
            if in_rect(x, y, h["rect"]):
                return h["rows"]
        return plan.get("wallRows", 2)

    def is_landmark(x, y):
        return any(in_rect(x, y, lm["rect"]) for lm in plan.get("landmarks", []))

    def floor_piece(x, y):
        mat = plan.get("materials", {}).get("default", {}).get("floor", "stone")
        for f in plan.get("floors", []):
            if in_rect(x, y, f["rect"]):
                mat = f["material"]
        return {"dirt": "floor_dirt", "tile": "floor_tile", "stone": "floor_stone", "metal": "floor_metal"}[mat]

    return s, W, H, in_rect, in_block, rows_at, is_landmark, floor_piece


# ---------------------------------------------------------------- 세우기


def build_map(scene, pieces, plan):
    s, W, H, in_rect, in_block, rows_at, is_landmark, floor_piece = plan_helpers(plan)
    row_h = plan.get("rowHeight", kb.WALL_ROW)
    coll = scene.collection  # 물체는 장면에 바로 둔다 (배경 모드에서 자식 컬렉션은 깊이 계산이 꼬인다)
    counts = {}
    groups = {}

    # 조각마다 하나의 메시로 합친다 (물체 수천 개는 내보내기도 그리기도 무겁다)
    def put(pid, name, x, y, z, yaw):
        bm = groups.get(pid)
        if bm is None:
            bm = groups[pid] = bmesh.new()
        tmp = pieces[pid].copy()
        tmp.transform(Matrix.Translation((x, y, z)) @ Matrix.Rotation(yaw, 4, "Z"))
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
        counts[pid] = counts.get(pid, 0) + 1

    # 담: 칸마다 층 수만큼 쌓고 꼭대기에 갓돌. 담 조각은 두께가 x, 길이가 y 축이다
    corners = {}
    # --wrong: 일부러 틀리게. 담 한 칸을 빼고, 다른 담 한 칸을 2m 옆으로 옮긴다
    drop = (0, 0) if WRONG else None
    shift = (1, 0) if WRONG else None
    for wi, w in enumerate(plan["walls"]):
        ax, ay = w["from"]
        bx, by = w["to"]
        length = math.hypot(bx - ax, by - ay)
        dx, dy = (bx - ax) / length, (by - ay) / length
        yaw = math.atan2(dy, dx) - math.pi / 2  # 담의 길이(y 축)를 담 방향에 맞춘다
        top = 0
        for i in range(int(round(length / s))):
            if drop == (wi, i):
                continue
            cx = ax + dx * (s * i + s / 2)
            cy = ay + dy * (s * i + s / 2)
            if shift == (wi, i):
                cx += dx * s
                cy += dy * s
            # 담 양쪽 반 칸 안쪽 가운데에서 덩어리 쪽을 찾는다 (그 덩어리의 층 수가 이 담의 높이다)
            sides = [(cx - dy * 0.5, cy + dx * 0.5), (cx + dy * 0.5, cy - dx * 0.5)]
            bxk, byk = next((p for p in sides if in_block(*p)), sides[0])
            rows = rows_at(bxk, byk)
            top = max(top, rows)
            pid = "wall_stone" if is_landmark(bxk, byk) else "wall"
            for r in range(rows):
                put(pid, f"wall_{i}_{r}_{int(cx)}_{int(cy)}", cx, cy, r * row_h, yaw)
            put("cap", f"cap_{int(cx)}_{int(cy)}", cx, cy, rows * row_h, yaw)
        for p in (w["from"], w["to"]):
            key = (p[0], p[1])
            corners[key] = max(corners.get(key, 0), top)
    for (cx, cy), rows in sorted(corners.items()):
        for r in range(rows):
            put("corner", f"corner_{r}_{int(cx)}_{int(cy)}", cx, cy, r * row_h, 0.0)

    # 바닥: 길 칸마다
    for r, line in enumerate(plan["layout"]):
        for c, ch in enumerate(line):
            if ch != ".":
                continue
            x = c * s + s / 2
            y = H - r * s - s / 2
            put(floor_piece(x, y), f"floor_{c}_{r}", x, y, 0.0, 0.0)

    # 지붕과 천막: 지붕 구역의 칸마다
    for rf in plan.get("roofs", []):
        x0, y0, x1, y1 = rf["rect"]
        pid = "awning" if rf["kind"] == "cloth" else "arcade_roof"
        for y in range(int(y0), int(y1), s):
            for x in range(int(x0), int(x1), s):
                put(pid, f"roof_{rf['id']}_{x}_{y}", x + s / 2, y + s / 2, 0.0, 0.0)

    # 아치: 폭이 두 칸 이하인 병목마다 (조각이 4m 를 가로지른다)
    for ch in plan["chokepoints"]:
        ax, ay = ch["from"]
        bx, by = ch["to"]
        width = math.hypot(bx - ax, by - ay)
        if width > 2 * s + 1e-6:
            continue
        yaw = math.atan2(by - ay, bx - ax) - math.pi / 2
        put("arch", f"arch_{ch['id']}", (ax + bx) / 2, (ay + by) / 2, 0.0, yaw)

    # 상자
    for cr in plan.get("crates", []):
        pid = "crate_metal" if cr.get("material") == "metal" else "crate_big" if cr["size"] >= 1 else "crate_small"
        put(pid, f"crate_{cr['id']}", cr["at"][0], cr["at"][1], cr.get("z", 0.0), math.radians(cr.get("yaw", 0)))

    # 문틀과 문, 창, 낮은 담 (평면도에 있으면. 장식 2-2-4 에서 올린다)
    for d in plan.get("doors", []):
        yaw = math.radians(d.get("yaw", 0))
        put("arch_door" if d.get("kind") == "arch" else "doorway", f"doorway_{d['id']}", d["at"][0], d["at"][1], d.get("z", 0.0), yaw)
        if d.get("kind") == "closed":
            put("door", f"door_{d['id']}", d["at"][0], d["at"][1], d.get("z", 0.0), yaw)
    for wd in plan.get("windows", []):
        put("window", f"window_{wd['id']}", wd["at"][0], wd["at"][1], wd.get("z", 0.0), math.radians(wd.get("yaw", 0)))
    for lw in plan.get("lowWalls", []):
        ax, ay = lw["from"]
        bx, by = lw["to"]
        length = math.hypot(bx - ax, by - ay)
        dx, dy = (bx - ax) / length, (by - ay) / length
        yaw = math.atan2(dy, dx) - math.pi / 2
        for i in range(int(round(length / s))):
            put("wall_low", f"lowwall_{lw['id']}_{i}", ax + dx * (s * i + s / 2), ay + dy * (s * i + s / 2), 0.0, yaw)
        for (px, py) in (lw["from"], lw["to"]):
            put("wall_end", f"wallend_{lw['id']}_{int(px)}_{int(py)}", px, py, 0.0, 0.0)

    for pid, bm in groups.items():
        mesh = bpy.data.meshes.new(kb.PREFIX + "map_" + pid)
        bm.to_mesh(mesh)
        bm.free()
        for mat in pieces[pid].materials:
            mesh.materials.append(mat)
        coll.objects.link(bpy.data.objects.new(kb.PREFIX + "map_" + pid, mesh))
    return coll, counts


# ---------------------------------------------------------------- 사진과 내보내기


def render_views(scene, plan):
    W, H = plan["size"]
    cam = scene.camera
    os.makedirs(DOC_DIR, exist_ok=True)
    shots = []
    # 위에서 본 그림
    cam.data.type = "ORTHO"
    cam.data.sensor_fit = "HORIZONTAL"
    cam.data.ortho_scale = max(W, H) * 1.02
    cam.location = (W / 2, H / 2, 160)
    cam.rotation_euler = (0.0, 0.0, 0.0)
    scene.render.resolution_x = scene.render.resolution_y = 1400
    scene.render.film_transparent = False
    path = kb.project_path(DOC_DIR, "세운맵_위에서.png")
    kb.render_to(scene, path)
    shots.append(("위에서", path))
    # 사람 눈높이: 미리보기와 같은 자리
    cam.data.type = "PERSP"
    cam.data.sensor_fit = "VERTICAL"
    cam.data.angle = math.radians(pv.FOV)
    scene.render.resolution_x, scene.render.resolution_y = pv.RES
    for name, (x, y), yaw in pv.SHOTS:
        cam.location = Vector((x, y, pv.EYE))
        cam.rotation_euler = (math.radians(90), 0.0, math.radians(-yaw))
        path = kb.project_path(DOC_DIR, f"세운맵_{name}.png")
        kb.render_to(scene, path)
        shots.append((name, path))
    return shots


def export_glb(scene, coll):
    # 장면에는 맵 컬렉션과 해, 카메라뿐이고 해와 카메라는 내보내지 않는다
    with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
        bpy.ops.export_scene.gltf(
            filepath=GLB_OUT, export_format="GLB", use_selection=False,
            export_apply=False, export_yup=True, export_cameras=False, export_lights=False,
            export_image_format="JPEG", export_jpeg_quality=80,
        )


def build():
    plan = json.load(open(PLAN, encoding="utf-8"))
    kb.clear_previous()
    scene = kb.make_scene()
    scene.name = SCENE_NAME
    # 내보내기는 문맥의 장면을 본다. 배경 모드에는 창이 없어 바꿀 수 없으므로 기본 장면을 지워 이것만 남긴다
    for other in list(bpy.data.scenes):
        if other is not scene:
            bpy.data.scenes.remove(other)
    cam = bpy.data.objects.new(kb.PREFIX + "camera", bpy.data.cameras.new(kb.PREFIX + "camera"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    window = bpy.context.window
    if window is not None:
        window.scene = scene

    pieces = make_pieces(scene)
    coll, counts = build_map(scene, pieces, plan)
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in coll.objects if o.type == "MESH")
    os.makedirs(os.path.dirname(GLB_OUT), exist_ok=True)
    export_glb(scene, coll)
    shots = []
    if not WRONG:
        shots = render_views(scene, plan)
        bpy.data.libraries.write(BLEND_OUT, {scene}, path_remap="RELATIVE_ALL", compress=True)
    return {
        "pieces": counts,
        "objects": len([o for o in coll.objects if o.type == "MESH"]),
        "tris": tris,
        "glbMB": round(os.path.getsize(GLB_OUT) / 1e6, 3),
        "shots": [n for n, _ in shots],
        "wrong": WRONG,
    }


if __name__ == "__main__":
    print("BUILD_RESULT:", json.dumps(build(), ensure_ascii=False))
