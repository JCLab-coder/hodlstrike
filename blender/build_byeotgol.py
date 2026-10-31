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
import time

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit_byeotgol as kb  # noqa: E402
import preview_byeotgol as pv  # noqa: E402

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
WRONG = "--wrong" in ARGS  # 일부러 틀리게 세운다 (세우기 검사가 잡는지 보려고)
NOBAKE = "--nobake" in ARGS or WRONG  # 빛을 굽지 않는다 (빨리 돌려 볼 때, 그리고 라이트맵 끈 판을 만들 때)
LIGHT_RES = 2048  # 라이트맵 한 변 (px)
LIGHT_SAMPLES = 256
LIGHT_QUALITY = 78  # 흑백의 부드러운 번짐이라 색 텍스처보다 낮춰도 눈에 안 띈다. 첫 로딩 상한 5.5MB 안에 넣는다
AO_DISTANCE = 0.9  # 이 거리 안에 있는 것만 가린다 (m). 담 아래 띠 높이쯤. 멀리까지 가리면 담 한 면이 위아래로 고르지 않게 번진다
AO_POWER = 1.0  # 가림을 이만큼 거듭제곱해 곱한다. 1 보다 작으면 구석이 덜 어두워진다  # 굽는 표본 수

PLAN = kb.project_path("maps", "byeotgol.json")
GLB_OUT = (kb.project_path("harness-output", "wrongbuild", "map_byeotgol_wrong.glb") if WRONG
           else kb.project_path("harness-output", "nolight", "map_byeotgol_nolight.glb") if NOBAKE
           else kb.project_path("assets", "map_byeotgol.glb"))
LIGHT_OUT = kb.project_path("assets", "lightmaps", "byeotgol_lightmap_%d.jpg" % LIGHT_RES)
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


def decorate_cell(put_box, dec, rec, cx, cy, out, yaw, rows, row_h, door, idx, only=None):
    """담 한 칸의 장식: 창(담 두께 안), 문짝과 들보와 차양과 간판 (모두 눈 높이 위이거나 담 안)"""
    nx, ny = out[0] * 2, out[1] * 2  # 길 쪽 단위 벡터
    wn = dec["window"]
    if door:
        g = dec["gate"]
        # 문짝: 게임 충돌과 같은 자리 (가로 0.9m, 높이 2.1m, 두께 0.2m)
        put_box(g["leafPiece"], f"leaf_{cx}_{cy}", (cx, cy), (0.9, 0.2, 2.1), 0.0, yaw + math.pi / 2)
        put_box(g["lintelPiece"], f"lintel_{cx}_{cy}", (cx + nx * 0.03, cy + ny * 0.03), (1.3, 0.16, 0.18), 2.1, yaw + math.pi / 2)
        o = g["awningOut"]
        put_box(g["awningPiece"], f"awn_{cx}_{cy}", (cx + nx * o / 2, cy + ny * o / 2), (1.6, o, 0.08), g["awningZ"], yaw + math.pi / 2)
        sg = dec["sign"]
        put_box(sg["piece"], f"sign_{cx}_{cy}", (cx + nx * sg["out"], cy + ny * sg["out"]),
                (sg["size"][0], 0.08, sg["size"][1]), sg["z"], yaw + math.pi / 2)
        rec["sign"] = True
        rec["awning"] = True
    for r in range(rows):
        if only is None and (idx + r) % wn["every"] != 0:
            continue
        if only is not None and r != only:
            continue
        if r == 0 and door:
            continue
        z = r * row_h + (wn["sill"] if r == 0 else wn["storeySill"])
        # 덧문은 담 바깥으로 wn["out"](2mm)만 내민다. 막힘 지도의 칸 가운데가 담 면에서 7.1mm 떨어진
        # 자리라 그보다 덜 내밀어야 몸이 지나가는 길이 바뀌지 않는다. 깊이는 눈 높이 위의 창턱과 인방이 낸다
        t = 0.05 + wn["out"]
        put_box(wn["piece"], f"win_{cx}_{cy}_{r}", (cx + nx * t / 2, cy + ny * t / 2),
                (wn["width"], t, wn["height"]), z, yaw + math.pi / 2)
        if z + wn["height"] >= wn["sillMinZ"]:  # 창 위 인방은 눈 높이 위에만
            put_box(wn["sillPiece"], f"lint_{cx}_{cy}_{r}", (cx + nx * 0.04, cy + ny * 0.04),
                    (wn["width"] + 0.24, 0.18, 0.12), z + wn["height"], yaw + math.pi / 2)
        if z >= wn["sillMinZ"]:  # 내민 창턱은 눈 높이 위에만 (몸과 시야를 바꾸지 않게)
            o = wn["sillOut"]
            put_box(wn["sillPiece"], f"sill_{cx}_{cy}_{r}", (cx + nx * o / 2, cy + ny * o / 2),
                    (wn["width"] + 0.2, o + 0.1, 0.1), z - 0.12, yaw + math.pi / 2)
        rec["windows"].append(r)


def build_map(scene, pieces, plan):
    s, W, H, in_rect, in_block, rows_at, is_landmark, floor_piece = plan_helpers(plan)
    row_h = plan.get("rowHeight", kb.WALL_ROW)
    coll = scene.collection  # 물체는 장면에 바로 둔다 (배경 모드에서 자식 컬렉션은 깊이 계산이 꼬인다)
    counts = {}
    groups = {}

    # 조각마다 하나의 메시로 합친다 (물체 수천 개는 내보내기도 그리기도 무겁다)
    def put(pid, name, x, y, z, yaw, scale=None):
        bm = groups.get(pid)
        if bm is None:
            bm = groups[pid] = bmesh.new()
        tmp = pieces[pid].copy()
        m = Matrix.Translation((x, y, z)) @ Matrix.Rotation(yaw, 4, "Z")
        if scale is not None:
            m = m @ Matrix.Diagonal((*scale, 1.0))
        tmp.transform(m)
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
        counts[pid] = counts.get(pid, 0) + 1

    # 띠 조각(trim_*)을 상자 크기로 눌러 늘여 놓는다. 조각은 가로 TRIM[0], 두께 TRIM[1], 높이 TRIM[2]
    def put_box(pid, name, center, size, z0, yaw=0.0):
        sx, sy, sz = size
        put(pid, name, center[0], center[1], z0, yaw,
            (sx / kb.TRIM[0], sy / kb.TRIM[1], sz / kb.TRIM[2]))

    # ---- 장식 (기획서 2-2-4). 규칙은 평면도의 decor 에 있다
    dec = plan.get("decor", {})
    doors = {f"{d['at'][0]:g},{d['at'][1]:g}": d for d in plan.get("doors", [])}
    variants = dec.get("wallVariants", ["wall"])
    built_walls = {}  # 어느 칸에 무엇을 놓았는지 (docs/맵/세운맵.json, docs/맵.md 3.8 이 읽는다)

    def variant_of(cx, cy):
        """담 칸마다 자리로 정한 값으로 재질을 고른다. 같은 자리면 늘 같은 재질"""
        h = (int(cx) * 73856093) ^ (int(cy) * 19349663)
        return variants[(h >> 4) % len(variants)]

    # 담: 칸마다 층 수만큼 쌓고 꼭대기에 갓돌(난간).
    # 담 조각은 두께가 x, 길이가 y 축이다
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
        face = []  # 이 담 면의 칸들 (층이 빠지면 창을 하나 더 놓는다)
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
            oxk, oyk = next((p for p in sides if not in_block(*p)), sides[0])
            out = (oxk - cx, oyk - cy)  # 길 쪽 (단위 벡터의 반)
            rows = rows_at(bxk, byk)
            top = max(top, rows)
            stone = is_landmark(bxk, byk)
            pid = "wall_stone" if stone else variant_of(cx, cy)
            key = f"{cx:g},{cy:g}"
            door = doors.get(key)
            rec = {"material": "wall_stone" if stone else pid, "windows": []}
            for r in range(rows):
                if r == 0 and door:
                    put(dec["gate"]["framePiece"], f"gate_{key}", cx, cy, 0.0, yaw)
                    rec["door"] = True
                else:
                    put(pid, f"wall_{i}_{r}_{int(cx)}_{int(cy)}", cx, cy, r * row_h, yaw)
            put("cap", f"cap_{int(cx)}_{int(cy)}", cx, cy, rows * row_h, yaw)
            if dec:
                decorate_cell(put_box, dec, rec, cx, cy, out, yaw, rows, row_h, door, i)
            built_walls[key] = rec
            face.append((rec, cx, cy, out, yaw, rows, i))
        # 층이 읽히게: 이 면에서 창도 문도 없는 층이 있으면 가장 높은 칸에 창을 하나 더 (docs/맵.md 3.8)
        if dec and face and len(face) * s >= 6:
            have = set()
            for rec, *_ in face:
                have.update(rec["windows"])
                if rec.get("door"):
                    have.add(0)
            tall = max(face, key=lambda f: f[5])
            for r in range(tall[5]):
                if r in have:
                    continue
                rec, cx, cy, out, yaw, rows, i = tall
                decorate_cell(put_box, dec, rec, cx, cy, out, yaw, rows, row_h, None, i, only=r)
        # 담 아래 띠와 층 사이 띠: 구간마다 한 줄씩 (칸마다 두면 삼각형이 너무 는다)
        if dec:
            mid = ((ax + bx) / 2, (ay + by) / 2)
            wyaw = math.atan2(dy, dx)
            rows0 = max((rows_at(*(next((p for p in [(ax + dx * (s * i + s / 2) - dy * 0.5, ay + dy * (s * i + s / 2) + dx * 0.5),
                                                     (ax + dx * (s * i + s / 2) + dy * 0.5, ay + dy * (s * i + s / 2) - dx * 0.5)]
                                         if in_block(*p)), (ax, ay))))
                        for i in range(int(round(length / s)))), default=plan.get("wallRows", 2))
            pl = dec["plinth"]
            put_box(pl["piece"], f"plinth_{wi}", mid, (length, 0.1 + 2 * pl["out"], pl["height"]), 0.0, wyaw)
            bd = dec["band"]
            for r in range(1, rows0):
                put_box(bd["piece"], f"band_{wi}_{r}", mid, (length, 0.1 + 2 * bd["out"], bd["height"]),
                        r * row_h - bd["height"] / 2, wyaw)
        for p in (w["from"], w["to"]):
            key = (p[0], p[1])
            corners[key] = max(corners.get(key, 0), top)
    for (cx, cy), rows in sorted(corners.items()):
        for r in range(rows):
            put("corner", f"corner_{r}_{int(cx)}_{int(cy)}", cx, cy, r * row_h, 0.0)

    # 평평한 지붕: 건물 덩어리 칸을 네모로 묶어 한 장씩. 난간은 담 꼭대기의 갓돌이 한다
    if dec:
        rf = dec["roof"]
        rows_grid = {}
        for r, line in enumerate(plan["layout"]):
            for c, ch in enumerate(line):
                if ch != ".":
                    x, y = c * s + s / 2, H - r * s - s / 2
                    rows_grid[(c, r)] = rows_at(x, y)
        done = set()
        slabs = 0
        for r in range(len(plan["layout"])):
            for c in range(len(plan["layout"][r])):
                if (c, r) in done or (c, r) not in rows_grid:
                    continue
                k = rows_grid[(c, r)]
                w2 = 0
                while (c + w2, r) in rows_grid and (c + w2, r) not in done and rows_grid[(c + w2, r)] == k:
                    w2 += 1
                h2 = 0
                while all((c + i, r + h2) in rows_grid and (c + i, r + h2) not in done and rows_grid[(c + i, r + h2)] == k
                          for i in range(w2)):
                    h2 += 1
                for i in range(w2):
                    for j in range(h2):
                        done.add((c + i, r + j))
                x0, x1 = c * s, (c + w2) * s
                y1, y0 = H - r * s, H - (r + h2) * s
                top = k * row_h - rf["drop"]
                put_box(rf["piece"], f"roof_{c}_{r}", ((x0 + x1) / 2, (y0 + y1) / 2),
                        (x1 - x0, y1 - y0, rf["thick"]), top - rf["thick"])
                slabs += 1
                # 지붕 소품: 드럼통과 물통 (모두 눈 높이 위라 길과 시야를 바꾸지 않는다)
                rp = dec["roofProp"]
                if slabs % rp["every"] == 0 and (x1 - x0) >= 4 and (y1 - y0) >= 4:
                    put(rp["drumPiece"], f"drum_{c}_{r}", x0 + 1.2, y0 + 1.2, top, 0.0)
                    put_box(rp["tankPiece"], f"tank_{c}_{r}", (x1 - 1.4, y1 - 1.4), (1.6, 1.0, 0.9), top)

    # 전깃줄: 담 칸에서 길 건너 맞은쪽 담까지 (눈 높이 위)
    if dec:
        wr = dec["wire"]
        seen = set()
        for wi, w in enumerate(plan["walls"]):
            ax, ay = w["from"]
            bx, by = w["to"]
            length = math.hypot(bx - ax, by - ay)
            dx, dy = (bx - ax) / length, (by - ay) / length
            for i in range(0, int(round(length / s)), wr["every"]):
                cx = ax + dx * (s * i + s / 2)
                cy = ay + dy * (s * i + s / 2)
                sides = [(cx - dy * 0.5, cy + dx * 0.5), (cx + dy * 0.5, cy - dx * 0.5)]
                opn = next((p for p in sides if not in_block(*p)), None)
                if opn is None:
                    continue
                nx, ny = (opn[0] - cx) * 2, (opn[1] - cy) * 2
                span = None
                for d in range(1, int(wr["maxSpan"] / s) + 1):
                    if in_block(cx + nx * s * d, cy + ny * s * d):
                        span = s * d
                        break
                if span is None or span < wr["minSpan"]:
                    continue
                # 담 꼭대기를 재는 자리(담 가운데 선)를 덮지 않게 양 끝을 조금 줄인다
                ex, ey = cx + nx * span, cy + ny * span
                key = tuple(sorted([(round(cx, 1), round(cy, 1)), (round(ex, 1), round(ey, 1))]))
                if key in seen:
                    continue
                seen.add(key)
                z = min(rows_at(cx - nx * 0.5, cy - ny * 0.5), rows_at(ex + nx * 0.5, ey + ny * 0.5)) * row_h - wr["drop"]
                put_box(wr["piece"], f"wire_{int(cx)}_{int(cy)}", ((cx + ex) / 2, (cy + ey) / 2),
                        (max(1.0, span - 0.7), wr["thick"], wr["thick"]), z, math.atan2(ny, nx))

    # 바닥: 길 칸을 같은 재질끼리 네모로 묶어 한 장씩 (칸마다 놓으면 삼각형이 만 개 가까이 는다)
    grid = {}
    for r, line in enumerate(plan["layout"]):
        for c, ch in enumerate(line):
            if ch == ".":
                grid[(c, r)] = floor_piece(c * s + s / 2, H - r * s - s / 2)
    taken = set()
    for r in range(len(plan["layout"])):
        for c in range(len(plan["layout"][r])):
            if (c, r) in taken or (c, r) not in grid:
                continue
            pid = grid[(c, r)]
            w2 = 0
            while grid.get((c + w2, r)) == pid and (c + w2, r) not in taken:
                w2 += 1
            h2 = 0
            while all(grid.get((c + i, r + h2)) == pid and (c + i, r + h2) not in taken for i in range(w2)):
                h2 += 1
            for i in range(w2):
                for j2 in range(h2):
                    taken.add((c + i, r + j2))
            x0, x1 = c * s, (c + w2) * s
            y1, y0 = H - r * s, H - (r + h2) * s
            # 바닥 조각은 2m x 2m, 윗면이 0 이다. 가로세로만 늘인다
            put(pid, f"floor_{c}_{r}", (x0 + x1) / 2, (y0 + y1) / 2, 0.0, 0.0, ((x1 - x0) / s, (y1 - y0) / s, 1.0))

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

    # 낮은 담 (평면도에 lowWalls 가 있으면. 2-2-4 에서는 쓰지 않았다)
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
        # 눌러 늘여 놓은 조각(띠, 지붕판, 바닥)은 UV 가 함께 늘어난다. 세상 좌표로 다시 달아 무늬 크기를 맞춘다
        if pid.startswith("trim_") or pid.startswith("floor_"):
            bm.normal_update()
            kb.box_uv(bm, bm.faces, pieces[pid].materials[0]["tile"])
        mesh = bpy.data.meshes.new(kb.PREFIX + "map_" + pid)
        bm.to_mesh(mesh)
        bm.free()
        for mat in pieces[pid].materials:
            mesh.materials.append(mat)
        coll.objects.link(bpy.data.objects.new(kb.PREFIX + "map_" + pid, mesh))
    build_map.walls = built_walls
    # 조각 종류마다 삼각형이 몇 개인지 (삼각형 상한을 어디서 줄일지 보려고. docs/화풍.md 재료 기준표)
    share = {pid: n * sum(len(poly.vertices) - 2 for poly in pieces[pid].polygons)
             for pid, n in counts.items()}
    return coll, counts, share


# ---------------------------------------------------------------- 빛 굽기 (기획서 2-2-5)


def bake_light(scene, coll):
    """해 하나와 하늘빛으로 그림자와 구석의 어두움을 라이트맵에 굽는다.

    브라우저는 실시간 그림자를 쓰지 않는다 (docs/화풍.md 1장). 게임 화면에서 그늘이 보이는 것은 이 라이트맵이다.
    굽는 것은 빛만이다 (Cycles 의 diffuse direct + indirect, 색은 빼고). 그래서 담 색과 따로 곱할 수 있다.
    두 번째 UV 는 스크립트가 만든다 (smart_project 로 펴고 한 장에 담는다).
    """
    t0 = time.time()
    layer = scene.view_layers[0]
    objs = [o for o in coll.objects if o.type == "MESH"]
    with bpy.context.temp_override(scene=scene, view_layer=layer, selected_objects=objs,
                                   selected_editable_objects=objs, active_object=objs[0], object=objs[0]):
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        layer.objects.active = objs[0]
        bpy.ops.object.join()
    obj = layer.objects.active
    mesh = obj.data
    # 합치면서 이름이 다른 UV 켜가 여럿 생긴다. 첫 장만 남긴다 (셋째 UV 까지 내보내면 파일이 1MB 넘게 는다)
    while len(mesh.uv_layers) > 1:
        mesh.uv_layers.remove(mesh.uv_layers[-1])
    mesh.uv_layers[0].name = "UVMap"
    uv2 = mesh.uv_layers.new(name="Lightmap")
    mesh.uv_layers.active = uv2
    with bpy.context.temp_override(scene=scene, view_layer=layer, active_object=obj, object=obj,
                                   selected_objects=[obj], selected_editable_objects=[obj]):
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        # 라이트맵 전용 펴기: 면마다 한 조각으로 잘라 한 장에 고르게 담는다 (smart_project 는 배경 모드에서 돌지 않는다)
        bpy.ops.uv.lightmap_pack(PREF_CONTEXT="ALL_FACES", PREF_PACK_IN_ONE=True,
                                 PREF_NEW_UVLAYER=False, PREF_BOX_DIV=12, PREF_MARGIN_DIV=0.2)
        bpy.ops.object.mode_set(mode="OBJECT")
    t_uv = time.time() - t0

    img = bpy.data.images.new(kb.PREFIX + "lightmap", LIGHT_RES, LIGHT_RES, float_buffer=False)
    # 재질마다 라이트맵을 두 번째 UV 로 읽는 마디를 달고, glTF 의 '가림(occlusion)' 칸으로 내보낸다.
    # 그래야 glb 에 두 번째 UV(TEXCOORD_1)와 라이트맵이 함께 들어간다. 게임과 하네스는 그것을 빛 지도로 쓴다
    group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
    group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    group.nodes.new("NodeGroupInput")
    for mat in mesh.materials:
        nt = mat.node_tree
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        tex.name = tex.label = "lightmap"
        uvn = nt.nodes.new("ShaderNodeUVMap")
        uvn.uv_map = uv2.name
        nt.links.new(uvn.outputs["UV"], tex.inputs["Vector"])
        gl = nt.nodes.new("ShaderNodeGroup")
        gl.node_tree = group
        nt.links.new(tex.outputs["Color"], gl.inputs["Occlusion"])
        for n in nt.nodes:
            n.select = False
        tex.select = True
        nt.nodes.active = tex  # 굽기는 재질마다 '지금 고른 그림' 에 쓴다

    # 라이트맵이 그늘을 맡으므로 맵 재질의 노멀과 거칠기 지도는 빼고 내보낸다 (파일을 줄인다)
    for mat in mesh.materials:
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        for slot in ("Normal", "Roughness"):
            if bsdf and bsdf.inputs[slot].links:
                nt.links.remove(bsdf.inputs[slot].links[0])
        bsdf.inputs["Roughness"].default_value = 0.85
    scene.render.engine = "CYCLES"
    scene.cycles.samples = LIGHT_SAMPLES
    scene.cycles.use_denoising = True
    # 그 시절 맛: 해를 받은 담은 밝고 그늘은 뚜렷이 어둡다. 빛이 여러 번 튀면 그늘이 메워지므로 한 번만 튀게 한다
    scene.cycles.max_bounces = 1
    scene.cycles.diffuse_bounces = 1
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for kind in ("METAL", "OPTIX", "CUDA", "HIP", "ONEAPI"):
            try:
                prefs.compute_device_type = kind
                break
            except TypeError:
                continue
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        scene.cycles.device = "GPU"
    except Exception:
        scene.cycles.device = "CPU"
    # 굽는 동안만 하늘빛을 낮춘다. 해를 받은 담과 그늘의 차이가 그 시절 맵처럼 뚜렷해진다 (docs/맵.md 3.9)
    bg = scene.world.node_tree.nodes.get("Background")
    sky_was = bg.inputs["Strength"].default_value
    bg.inputs["Strength"].default_value = sky_was * 0.55
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    scene.render.bake.use_pass_color = False
    scene.render.bake.margin = 2
    scene.render.bake.use_clear = True
    def bake(kind):
        with bpy.context.temp_override(scene=scene, view_layer=layer, active_object=obj, object=obj,
                                       selected_objects=[obj], selected_editable_objects=[obj]):
            bpy.ops.object.bake(type=kind)

    bake("DIFFUSE")
    bg.inputs["Strength"].default_value = sky_was
    # 구석의 어두움을 따로 굽는다. 해와 하늘빛만으로는 담과 바닥이 만나는 자리가 거의 어두워지지 않는다.
    # 가까운 것에만 가리는 거리를 두어, 담 아래와 안쪽 모서리가 그 거리만큼 어두워지게 한다 (docs/맵.md 3.9)
    ao = bpy.data.images.new(kb.PREFIX + "ao", LIGHT_RES, LIGHT_RES, float_buffer=False)
    for mat in mesh.materials:
        node = next(n for n in mat.node_tree.nodes if n.name == "lightmap")
        node.image = ao
        mat.node_tree.nodes.active = node
    scene.world.light_settings.distance = AO_DISTANCE
    bake("AO")
    lit = np.empty(LIGHT_RES * LIGHT_RES * 4, dtype=np.float32)
    shade = np.empty_like(lit)
    img.pixels.foreach_get(lit)
    ao.pixels.foreach_get(shade)
    # 가림을 부드럽게 쓴다. 그대로 곱하면 구석이 새카매진다
    lit *= np.power(np.clip(shade, 0.0, 1.0), AO_POWER)
    lit[3::4] = 1.0
    img.pixels.foreach_set(lit)
    img.update()
    for mat in mesh.materials:
        node = next(n for n in mat.node_tree.nodes if n.name == "lightmap")
        node.image = img
    bpy.data.images.remove(ao)
    # 빛만 담으므로 흑백으로 저장한다 (같은 품질에 파일이 작다). save_render 가 장면의 그림 설정을 쓴다.
    # 설정은 바로 되돌린다. JPEG 로 둔 채 두면 뒤따르는 눈높이 그림이 .png 이름 대신 .jpg 로 나간다
    was = scene.render.image_settings
    keep = (was.file_format, was.color_mode, was.quality)
    was.file_format = "JPEG"
    was.color_mode = "BW"
    was.quality = LIGHT_QUALITY
    os.makedirs(os.path.dirname(LIGHT_OUT), exist_ok=True)
    img.save_render(LIGHT_OUT, scene=scene)
    was.file_format, was.color_mode, was.quality = keep
    img.filepath_raw = LIGHT_OUT
    img.file_format = "JPEG"
    img.source = "FILE"
    img.reload()
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in [
        e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items] else "BLENDER_EEVEE"
    return {"uvSeconds": round(t_uv, 1), "bakeSeconds": round(time.time() - t0 - t_uv, 1),
            "res": LIGHT_RES, "samples": LIGHT_SAMPLES,
            "lightMB": round(os.path.getsize(LIGHT_OUT) / 1e6, 3)}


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
            # 맵은 모두 평평하게 그린다. 노멀을 빼면 glTF 규칙대로 면 노멀로 그려 모양이 같고 파일이 1MB 넘게 준다
            export_normals=False,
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
    coll, counts, share = build_map(scene, pieces, plan)
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in coll.objects if o.type == "MESH")
    os.makedirs(os.path.dirname(GLB_OUT), exist_ok=True)
    light = None if NOBAKE else bake_light(scene, coll)
    export_glb(scene, coll)
    shots = []
    if not WRONG and not NOBAKE:
        shots = render_views(scene, plan)
        bpy.data.libraries.write(BLEND_OUT, {scene}, path_remap="RELATIVE_ALL", compress=True)
    with open(kb.project_path(DOC_DIR, "세운맵.json"), "w", encoding="utf-8") as f:
        json.dump({"note": "blender/build_byeotgol.py 가 어느 담 칸에 무엇을 놓았는지 남긴다. "
                           "harness/mapbuild.mjs 가 '마을로 보이는가'(docs/맵.md 3.8)를 잴 때 읽는다.",
                   "walls": build_map.walls}, f, ensure_ascii=False, indent=1)
    return {
        "pieces": counts,
        "pieceTris": dict(sorted(share.items(), key=lambda kv: -kv[1])),
        "objects": len([o for o in coll.objects if o.type == "MESH"]),
        "tris": tris,
        "glbMB": round(os.path.getsize(GLB_OUT) / 1e6, 3),
        "shots": [n for n, _ in shots],
        "light": light,
        "wrong": WRONG,
    }


if __name__ == "__main__":
    print("BUILD_RESULT:", json.dumps(build(), ensure_ascii=False))
