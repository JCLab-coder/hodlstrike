"""평면도를 덩어리째 세워 사람 눈높이(1.7m)에서 본 그림을 찍는다 (기획서 2-2-1 크기 확인용).

맵을 제대로 세우는 것은 2-2-3 이다. 이것은 평면도의 크기와 층이 '건물 안 같지 않은지' 를
세우기 전에 눈으로 보려는 미리보기다. 조각을 놓지 않고 덩어리마다 상자 하나를 세운다.
재질과 빛은 조각 모음(`kit_byeotgol.py`)의 것을 그대로 쓴다.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/preview_byeotgol.py

프로젝트 폴더 밖의 파일은 읽거나 쓰지 않고, 인터넷에 접속하지 않는다.
만드는 것: docs/맵/눈높이_<자리>.png. 한 장으로 묶는 것은 tools/sheet.py 가 한다:
  python3 tools/sheet.py docs/맵/눈높이.png 4 "docs/맵/눈높이_시장 골목.png" "시장 골목" ...
"""

import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit_byeotgol as kb  # noqa: E402

PLAN = kb.project_path("maps", "byeotgol.json")
OUT_DIR = kb.project_path("docs", "맵")
EYE = 1.7  # 눈 높이 (client/src/config.js 의 PLAYER.eyeHeight)
FOV = 75  # 세로 시야각 (VIEW.fov)
RES = (960, 540)

# 볼 자리: 이름, 눈이 선 자리 (x, y), 바라보는 쪽 (도, 0 = 북, 시계 방향)
SHOTS = [
    ("시장 골목", (26, 12), 0),
    ("장터 쪽길에서", (29, 53), 270),
    ("장터 안", (9, 47), 25),
    ("가운데 마당", (38, 38), 50),
    ("동쪽 큰길", (74, 16), 0),
    ("우물터 남문에서", (84, 57), 0),
    ("공격 시작에서 가운데 길로", (50, 10), 350),
    ("수비 광장", (40, 88), 95),
    ("장터 가운데 가게 안", (16, 50.5), 0),
    ("시장 골목 가게 안", (33, 13), 270),
]


def cells(plan):
    """배치에서 덩어리 칸을 줄마다 이어 붙여 (x0, y0, x1, y1, 층 수) 로 돌려준다"""
    s = plan["module"]
    W, H = plan["size"]
    rows = plan["layout"]
    out = []
    for r, line in enumerate(rows):
        y0 = H - (r + 1) * s
        run = None
        for c in range(len(line) + 1):
            blocked = c < len(line) and line[c] == "#"
            x = c * s
            rows_here = kb_rows(plan, x + s / 2, y0 + s / 2) if blocked else None
            if run and (not blocked or rows_here != run[2]):
                out.append((run[0], y0, x, y0 + s, run[2]))
                run = None
            if blocked and not run:
                run = (x, y0, rows_here)
        if run:
            out.append((run[0], y0, len(line) * s, y0 + s, run[2]))
    return out


def kb_rows(plan, x, y):
    for h in plan.get("heights", []):
        x0, y0, x1, y1 = h["rect"]
        if x0 < x < x1 and y0 < y < y1:
            return h["rows"]
    return plan.get("wallRows", 2)


def is_landmark(plan, x, y):
    """담을 돌로 세울 자리인가 ("stone": false 인 이름표는 회벽이다, build_byeotgol.py 와 같은 규칙)"""
    for lm in plan.get("landmarks", []):
        x0, y0, x1, y1 = lm["rect"]
        if x0 < x < x1 and y0 < y < y1 and lm.get("stone", True):
            return True
    return False


def floor_material(plan, x, y, mats):
    for f in plan.get("floors", []):
        x0, y0, x1, y1 = f["rect"]
        if x0 < x < x1 and y0 < y < y1:
            return mats[{"tile": "tile", "stone": "stone", "metal": "rust", "dirt": "dirt"}[f["material"]]]
    return mats["dirt"]


def box(bm, x0, y0, x1, y1, z0, z1, tile):
    part = bmesh.new()
    bmesh.ops.create_cube(part, size=1.0)
    bmesh.ops.scale(part, vec=(x1 - x0, y1 - y0, z1 - z0), verts=part.verts)
    bmesh.ops.translate(part, vec=((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), verts=part.verts)
    part.normal_update()
    kb.box_uv(part, part.faces, tile)
    tmp = bpy.data.meshes.new(kb.PREFIX + "tmp_box")
    part.to_mesh(tmp)
    part.free()
    bm.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)


def add_mesh(name, bm, mat, scene):
    m = bpy.data.meshes.new(kb.PREFIX + name)
    bm.normal_update()
    for f in bm.faces:
        f.smooth = False
    bm.to_mesh(m)
    bm.free()
    m.materials.append(mat)
    obj = bpy.data.objects.new(kb.PREFIX + name, m)
    scene.collection.objects.link(obj)
    return obj


def build():
    plan = json.load(open(PLAN, encoding="utf-8"))
    W, H = plan["size"]
    row_h = plan.get("rowHeight", 2.4)
    kb.clear_previous()
    scene = kb.make_scene()
    cam = bpy.data.objects.new(kb.PREFIX + "camera", bpy.data.cameras.new(kb.PREFIX + "camera"))
    cam.data.sensor_fit = "VERTICAL"
    cam.data.angle = math.radians(FOV)
    scene.collection.objects.link(cam)
    scene.camera = cam
    window = bpy.context.window
    if window is not None:
        window.scene = scene
    mats = kb.make_materials()

    # 담과 건물: 덩어리 칸마다 층 수만큼 솟은 상자. 이름 붙인 작은 건물은 돌, 나머지는 회벽
    for kind, mat in (("plaster", mats["plaster"]), ("stone", mats["stone"])):
        bm = bmesh.new()
        for (x0, y0, x1, y1, rows) in cells(plan):
            want = "stone" if is_landmark(plan, (x0 + x1) / 2, (y0 + y1) / 2) else "plaster"
            if want != kind:
                continue
            box(bm, x0, y0, x1, y1, 0, rows * row_h, mat["tile"])
            box(bm, x0 - 0.1, y0 - 0.1, x1 + 0.1, y1 + 0.1, rows * row_h, rows * row_h + 0.25, mats["stone"]["tile"])
        add_mesh("block_" + kind, bm, mat, scene)

    # 바닥: 재질 구역마다 한 판, 나머지는 기본 흙
    done = set()
    for f in plan.get("floors", []):
        x0, y0, x1, y1 = f["rect"]
        bm = bmesh.new()
        box(bm, x0, y0, x1, y1, -0.1, 0.02, 2.0)
        add_mesh("floor_" + f["id"], bm, floor_material(plan, (x0 + x1) / 2, (y0 + y1) / 2, mats), scene)
        done.add(f["id"])
    bm = bmesh.new()
    box(bm, 0, 0, W, H, -0.2, -0.05, 2.0)
    add_mesh("floor_base", bm, mats["dirt"], scene)

    # 상자
    bm_w, bm_m = bmesh.new(), bmesh.new()
    for c in plan.get("crates", []):
        s = c["size"]
        z = c.get("z", 0)
        x, y = c["at"]
        (bm_m if c.get("material") == "metal" else bm_w)
        box(bm_m if c.get("material") == "metal" else bm_w, x - s / 2, y - s / 2, x + s / 2, y + s / 2, z, z + s, s)
    add_mesh("crates_wood", bm_w, mats["wood"], scene)
    add_mesh("crates_metal", bm_m, mats["rust"], scene)

    # 지붕과 천막
    for rf in plan.get("roofs", []):
        x0, y0, x1, y1 = rf["rect"]
        bm = bmesh.new()
        box(bm, x0, y0, x1, y1, 3.0, 3.15, 2.0)
        add_mesh("roof_" + rf["id"], bm, mats["cloth"] if rf["kind"] == "cloth" else mats["timber"], scene)

    scene.render.resolution_x, scene.render.resolution_y = RES
    scene.render.film_transparent = False
    os.makedirs(OUT_DIR, exist_ok=True)
    shots = []
    for name, (x, y), yaw in SHOTS:
        cam.location = Vector((x, y, EYE))
        cam.rotation_euler = (math.radians(90), 0.0, math.radians(-yaw))
        path = kb.project_path(OUT_DIR, f"눈높이_{name}.png")
        kb.render_to(scene, path)
        shots.append((name, path))
    return shots


if __name__ == "__main__":
    out = build()
    print("PREVIEW:", json.dumps([n for n, _ in out], ensure_ascii=False))
