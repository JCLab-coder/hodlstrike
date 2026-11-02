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
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit_byeotgol as kb  # noqa: E402
import preview_byeotgol as pv  # noqa: E402

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
WRONG = "--wrong" in ARGS  # 일부러 틀리게 세운다 (세우기 검사가 잡는지 보려고)
TRUTH = "--truth" in ARGS  # 굽지 않고, 같은 자리를 Cycles 로 제대로 렌더해 '정답 그림' 을 만든다 (harness/maptruth.mjs)
NOBAKE = "--nobake" in ARGS or WRONG or TRUTH  # 빛을 굽지 않는다 (빨리 돌려 볼 때, 그리고 라이트맵 끈 판을 만들 때)
LIGHT_RES = 1792  # 라이트맵 한 변 (px). 2026-11-02 에 두 번 손댔다.
# (1) 1층 실내가 들어와 면이 늘자 맵 파일이 5.72MB 로 금(docs/맵.md 3.7 의 5.5MB)을 넘어 2048 에서 1728 로 내렸다
#     (1792 로는 5.51MB 였다). 한 텍셀 19.5 -> 23.9cm.
# (2) 지름길을 서로 다른 곳 셋으로 늘리며 방 셋(광, 남쪽 칸, 문간집)이 더 생겨 5.61MB 가 되었다. 한 변을 1600 으로
#     내려 보니 그늘이 정답과 어긋난 몫이 13.8 -> 15.9% 로 금(15%)을 넘었다. 한 변 대신 JPEG 를 내리고(LIGHT_QUALITY)
#     1792 로 되돌렸다: 맵 5.41MB, 첫 로딩 9.82MB, 한 텍셀 23.9cm, 어긋난 몫 14.1%, 무늬가 사라진 칸 0
LIGHT_SAMPLES = 2048
LIGHT_QUALITY = 90  # 라이트맵은 섬을 모아 담은 한 장이라 JPEG 가 뭉개면 담에 얼룩이 진다. 높게 둔다.
# 2026-11-02 에 94 에서 내렸다 (위 LIGHT_RES 의 (2)): 한 변을 줄이면 그늘 자체가 뭉개져 굽기 정답 검사가 떨어지는데,
# JPEG 만 94 -> 90 으로 내리니 '라이트맵에서 끊긴 몫 0%' 와 '어긋난 몫 14.1%' 가 그대로였다 (라이트맵 1.09 -> 0.89MB)
LAMP_WATT = 200.0  # 실내 등 하나의 세기 (W). 굽기와 정답 렌더에만 쓴다. 게임에는 실시간 빛이 없고
# 라이트맵만 있다. 값은 '실내 담 / 바깥 그늘진 담 밝기' 가 docs/맵.md 3.9 의 0.25~0.9배에 들도록 맞췄다
SKY_STRENGTH = 0.385  # 맵 장면의 하늘빛 (조각 장면 0.7 의 0.55배). 낮춰야 해를 받은 담과 그늘이 그 시절처럼 갈린다 (docs/맵.md 3.9)
TRUTH_SAMPLES = 160  # 정답 그림의 Cycles 표본 수
TRUTH_DIR = kb.project_path("docs", "맵", "정답")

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

    def char_at(x, y):
        """배치의 글자: '#' 덩어리, '.' 바깥 길, 'o' 1층 실내 (docs/맵.md 3.15). 맵 밖은 덩어리로 친다"""
        if x < 0 or y < 0 or x > W or y > H:
            return "#"
        return plan["layout"][int((H - y) // s)][int(x // s)]

    def in_block(x, y):
        """건물 쪽 (덩어리와 실내). 담 높이와 층 수, 지붕을 고르는 쪽"""
        return char_at(x, y) != "."

    def rows_at(x, y):
        for h in plan.get("heights", []):
            if in_rect(x, y, h["rect"]):
                return h["rows"]
        return plan.get("wallRows", 2)

    def is_landmark(x, y):
        # 이름은 붙었지만 담은 회벽인 것이 있다 ("stone": false). 시장 골목 가게처럼 긴 덩어리를 파낸 방은
        # '이름 붙인 작은 건물' 이 아니라서 돌로 세우면 장마당 한 면이 통째로 바뀐다 (docs/화풍.md 2.4)
        return any(in_rect(x, y, lm["rect"]) and lm.get("stone", True) for lm in plan.get("landmarks", []))

    def floor_piece(x, y):
        mat = plan.get("materials", {}).get("default", {}).get("floor", "stone")
        for f in plan.get("floors", []):
            if in_rect(x, y, f["rect"]):
                mat = f["material"]
        return {"dirt": "floor_dirt", "tile": "floor_tile", "stone": "floor_stone", "metal": "floor_metal", "wood": "floor_wood"}[mat]

    return s, W, H, in_rect, in_block, rows_at, is_landmark, floor_piece, char_at


# ---------------------------------------------------------------- 세우기


def decorate_cell(put_box, dec, rec, cx, cy, out, yaw, rows, row_h, door, idx, only=None, indoor=False):
    """담 한 칸의 장식: 창(담 두께 안), 문짝과 들보와 차양과 간판 (모두 눈 높이 위이거나 담 안)

    indoor=True 면 그 면은 방 안쪽을 본다. 바깥 장식(덧문과 그 인방과 창턱, 간판, 차양)은 놓지 않는다.
    붙이면 방 안이 길처럼 보인다 (저자 판정 2026-11-02, docs/맵.md 3.16). 방 안에 남는 것은 담에
    뚫은 창과 출입구(둘 다 평면도가 자리를 정한다), 소품, 담 아래 띠다. 문짝과 그 위 들보는
    출입구의 한 몫이라 그대로 둔다 (문짝은 게임 충돌과 같은 자리다)"""
    nx, ny = out[0] * 2, out[1] * 2  # 길 쪽 단위 벡터
    wn = dec["window"]
    if door:
        g = dec["gate"]
        # 실내 출입구('indoor')는 문짝이 없고 구멍이 넓고 높다 (docs/맵.md 3.15). 들보는 그 구멍 위에 얹는다
        wide = door.get("kind") == "indoor"
        hole_half = 0.8 if wide else 0.45
        hole_top = 2.4 if wide else 2.1
        # 문짝: 게임 충돌과 같은 자리 (가로 0.9m, 높이 2.1m, 두께 0.2m)
        if not wide:
            put_box(g["leafPiece"], f"leaf_{cx}_{cy}", (cx, cy), (0.9, 0.2, 2.1), 0.0, yaw + math.pi / 2)
        put_box(g["lintelPiece"], f"lintel_{cx}_{cy}", (cx + nx * 0.03, cy + ny * 0.03),
                (2 * hole_half + 0.4, 0.16, 0.18), hole_top, yaw + math.pi / 2)
        if not indoor:
            o = g["awningOut"]
            put_box(g["awningPiece"], f"awn_{cx}_{cy}", (cx + nx * o / 2, cy + ny * o / 2), (1.6, o, 0.08), g["awningZ"], yaw + math.pi / 2)
            sg = dec["sign"]
            put_box(sg["piece"], f"sign_{cx}_{cy}", (cx + nx * sg["out"], cy + ny * sg["out"]),
                    (sg["size"][0], 0.08, sg["size"][1]), sg["z"], yaw + math.pi / 2)
            rec["sign"] = True
            rec["awning"] = True
    for r in range(rows):
        if indoor:  # 방 안쪽 면에는 덧문도 그 인방도 창턱도 놓지 않는다
            break
        if only is None and (idx + r) % wn["every"] != 0:
            continue
        if only is not None and r != only:
            continue
        if r == 0 and (door or rec.get("hole")):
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
        rec["shutters"].append(r)  # 덧문(담에 붙인 판자)과 담에 뚫은 창을 가려 적는다


def build_map(scene, pieces, plan):
    s, W, H, in_rect, in_block, rows_at, is_landmark, floor_piece, char_at = plan_helpers(plan)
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
    windows = {f"{w['at'][0]:g},{w['at'][1]:g}": w for w in plan.get("windows", []) if isinstance(w, dict) and "at" in w}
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
            # 담 높이는 덩어리 쪽에서 읽고(없으면 실내 쪽), 장식은 열린 쪽을 향한다(바깥 길이 없으면 실내 쪽)
            bxk, byk = next((p for p in sides if char_at(*p) == "#"), None) or next((p for p in sides if char_at(*p) == "o"), sides[0])
            oxk, oyk = next((p for p in sides if char_at(*p) == "."), None) or next((p for p in sides if char_at(*p) == "o"), sides[0])
            out = (oxk - cx, oyk - cy)  # 길 쪽 (단위 벡터의 반)
            rows = rows_at(bxk, byk)
            top = max(top, rows)
            stone = is_landmark(bxk, byk)
            pid = "wall_stone" if stone else variant_of(cx, cy)
            key = f"{cx:g},{cy:g}"
            door = doors.get(key)
            win = windows.get(key)
            # 장식이 향하는 쪽: '.' 바깥 길, 'o' 방 안, 그 밖은 담에 묻혀 어디서도 안 보이는 면.
            # 방 안쪽 면에는 바깥 장식(덧문, 간판, 차양)을 놓지 않는다 (docs/맵.md 3.16, harness/mapbuild.mjs 가 센다)
            face_side = {".": "road", "o": "indoor"}.get(char_at(oxk, oyk), "block")
            rec = {"material": "wall_stone" if stone else pid, "face": face_side, "windows": [], "shutters": []}
            for r in range(rows):
                if r == 0 and door:
                    piece = dec["gate"]["openPiece"] if door.get("kind") == "indoor" else dec["gate"]["framePiece"]
                    put(piece, f"gate_{key}", cx, cy, 0.0, yaw)
                    rec["door"] = True
                elif r == 0 and win:
                    # 뚫린 창 (docs/맵.md 3.15). 덧문 장식이 아니라 담에 난 구멍이다
                    put(dec["window"]["holePiece"], f"hole_{key}", cx, cy, 0.0, yaw)
                    rec["windows"].append(0)
                    rec["hole"] = True
                else:
                    put(pid, f"wall_{i}_{r}_{int(cx)}_{int(cy)}", cx, cy, r * row_h, yaw)
            put("cap", f"cap_{int(cx)}_{int(cy)}", cx, cy, rows * row_h, yaw)
            if dec:
                decorate_cell(put_box, dec, rec, cx, cy, out, yaw, rows, row_h, door, i, indoor=face_side == "indoor")
            built_walls[key] = rec
            face.append((rec, cx, cy, out, yaw, rows, i, face_side))
        # 층이 읽히게: 이 면에서 창도 문도 없는 층이 있으면 가장 높은 칸에 창을 하나 더 (docs/맵.md 3.8).
        # 길에서 보이는 칸만 센다. 방 안쪽을 보는 칸에 놓으면 길에서는 그 층이 그대로 안 읽히고
        # 방 안에만 덧문이 생긴다 (docs/맵.md 3.16)
        road_face = [f for f in face if f[7] == "road"]
        if dec and road_face and len(road_face) * s >= 6:
            have = set()
            for rec, *_ in road_face:
                have.update(rec["windows"])
                if rec.get("door"):
                    have.add(0)
            tall = max(road_face, key=lambda f: f[5])
            for r in range(tall[5]):
                if r in have:
                    continue
                rec, cx, cy, out, yaw, rows, i, _ = tall
                decorate_cell(put_box, dec, rec, cx, cy, out, yaw, rows, row_h, None, i, only=r)
        # 담 아래 띠와 층 사이 띠: 구간마다 한 줄씩 (칸마다 두면 삼각형이 너무 는다)
        if dec:
            mid = ((ax + bx) / 2, (ay + by) / 2)
            wyaw = math.atan2(dy, dx)
            rows0 = max((rows_at(*(next((p for p in [(ax + dx * (s * i + s / 2) - dy * 0.5, ay + dy * (s * i + s / 2) + dx * 0.5),
                                                     (ax + dx * (s * i + s / 2) + dy * 0.5, ay + dy * (s * i + s / 2) - dx * 0.5)]
                                         if in_block(*p)), (ax, ay))))
                        for i in range(int(round(length / s)))), default=plan.get("wallRows", 2))
            # 담 아래 띠는 문이 난 칸을 비우고 토막내 놓는다. 문을 가로지르면 띠와 문짝이 같은 자리에서
            # 겹쳐 화면에 세로 줄무늬가 튄다 (2026-11-01 에 실제로 그랬다. docs/맵.md 3.11)
            pl = dec["plinth"]
            cells_n = int(round(length / s))
            seg0 = None
            for i in range(cells_n + 1):
                ccx = ax + dx * (s * i + s / 2)
                ccy = ay + dy * (s * i + s / 2)
                has_door = i < cells_n and f"{ccx:g},{ccy:g}" in doors
                if not has_door and i < cells_n:
                    if seg0 is None:
                        seg0 = i
                elif seg0 is not None:
                    n = i - seg0
                    cx0 = ax + dx * (s * seg0 + s * n / 2)
                    cy0 = ay + dy * (s * seg0 + s * n / 2)
                    put_box(pl["piece"], f"plinth_{wi}_{seg0}", (cx0, cy0),
                            (s * n, 0.1 + 2 * pl["out"], pl["height"]), 0.0, wyaw)
                    seg0 = None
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

    # 실내 소품: 기둥, 탁자, 자루, 등 (평면도의 props, docs/맵.md 3.15).
    # 등은 천장에 매달므로 조각의 원점이 천장 높이다
    ceil_z = (dec.get("ceiling") or {}).get("z", 2.8)
    for pr in plan.get("props", []):
        z0 = ceil_z if pr["kind"] == "lamp" else 0.0
        put(pr["kind"], f"prop_{pr['id']}", pr["at"][0], pr["at"][1], z0, math.radians(pr.get("yaw", 0)))
        if pr["kind"] == "lamp":
            # 등갓 안의 점 광원. 굽기(와 정답 렌더)에만 쓰고 내보내기에는 들어가지 않는다 (export_lights=False)
            ld = bpy.data.lights.new(kb.PREFIX + f"lamp_{pr['id']}", "POINT")
            ld.energy = LAMP_WATT
            ld.shadow_soft_size = 0.12
            lob = bpy.data.objects.new(kb.PREFIX + f"lamp_{pr['id']}", ld)
            lob.location = (pr["at"][0], pr["at"][1], ceil_z - 0.36)
            coll.objects.link(lob)

    # 실내 천장: 'o' 칸을 네모로 묶어 한 장씩 (docs/맵.md 3.15). 아래쪽 면이 천장 높이다.
    # 그 위 층과 평평한 지붕은 따로 덮이므로, 1층 실내가 있는 집은 두 층 이상이어야 한다
    if dec.get("ceiling"):
        ce = dec["ceiling"]
        cells = {(c, r) for r, line in enumerate(plan["layout"]) for c, ch in enumerate(line) if ch == "o"}
        done2 = set()
        for r in range(len(plan["layout"])):
            for c in range(len(plan["layout"][r])):
                if (c, r) in done2 or (c, r) not in cells:
                    continue
                w2 = 0
                while (c + w2, r) in cells and (c + w2, r) not in done2:
                    w2 += 1
                h2 = 0
                while all((c + i, r + h2) in cells and (c + i, r + h2) not in done2 for i in range(w2)):
                    h2 += 1
                for i in range(w2):
                    for j2 in range(h2):
                        done2.add((c + i, r + j2))
                x0, x1 = c * s, (c + w2) * s
                y1, y0 = H - r * s, H - (r + h2) * s
                put_box(ce["piece"], f"ceiling_{c}_{r}", ((x0 + x1) / 2, (y0 + y1) / 2),
                        (x1 - x0, y1 - y0, ce["thick"]), ce["z"])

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
            if ch in ".o":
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


def use_gpu(scene):
    """있으면 그래픽 카드로 Cycles 를 돌린다"""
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


def match_shipped_materials(materials):
    """내보내는 재질과 같은 상태로 만든다: 노멀 지도를 떼고, 반짝임(스페큘러)을 끈다.

    맵은 실시간 빛 없이 라이트맵만으로 그린다 (docs/맵.md 3.11). 실시간 해를 두면 그늘진 담에도 해가 들어
    구운 그늘이 씻기기 때문이다. 실시간 빛이 없으면 노멀 지도는 아무 일도 하지 않으므로, 파일만 키운다.
    굽는 데에도 쓰지 않는다. 라이트맵 한 텍셀이 18cm 인데 거기에 요철을 섞으면 얼룩이 된다.

    반짝임도 끈다. 브라우저에는 맵을 비추는 실시간 빛이 없어 반짝임이 생기지 않는다. 그대로 두면
    정답 그림에만 해가 비껴 반짝이고, 그 몫은 바탕색이 어두운 것(덧문, 들보, 철문)일수록 크다.
    2026-11-01 에 그 셋만 정답의 0.6~0.7배로 나온 까닭이었다 (docs/맵.md 3.11 의 재질마다 밝기).
    """
    for mat in materials:
        if mat is None or not mat.use_nodes:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        if bsdf.inputs["Normal"].links:
            nt.links.remove(bsdf.inputs["Normal"].links[0])
        for key in ("Specular IOR Level", "Specular"):
            if key in bsdf.inputs:
                for link in list(bsdf.inputs[key].links):
                    nt.links.remove(link)
                bsdf.inputs[key].default_value = 0.0
                break


def flat_color_materials(scene):
    """재질의 표면을 '바탕색을 그대로 내는 빛' 으로 바꾼다. 되돌릴 거리를 돌려준다"""
    done, seen = [], set()
    for obj in scene.collection.all_objects:
        for slot in getattr(obj, "material_slots", []):
            mat = slot.material
            if mat is None or mat.name in seen or not mat.use_nodes:
                continue
            seen.add(mat.name)
            nt = mat.node_tree
            out_node = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf is None or not out_node.inputs["Surface"].links:
                continue
            src = out_node.inputs["Surface"].links[0].from_socket
            emit = nt.nodes.new("ShaderNodeEmission")
            base = bsdf.inputs["Base Color"]
            if base.links:
                nt.links.new(base.links[0].from_socket, emit.inputs["Color"])
            else:
                emit.inputs["Color"].default_value = base.default_value
            nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])
            done.append((nt, out_node, src))
    return done


def render_truth(scene, plan):
    """같은 자리, 같은 해를 Cycles 로 제대로 렌더해 '정답 그림' 으로 남긴다.

    굽기가 제대로 됐는지는 이 그림과 실제 크롬 화면을 견줘서 본다 (harness/maptruth.mjs).
    라이트맵도 두 번째 UV 도 쓰지 않고, 재질은 손대지 않은 채로 렌더한다.
    """
    t0 = time.time()
    os.makedirs(TRUTH_DIR, exist_ok=True)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = TRUTH_SAMPLES
    scene.cycles.use_denoising = True
    use_gpu(scene)
    # 내보내는 재질과 같은 상태로 렌더해야 정답이 된다
    match_shipped_materials({slot.material for obj in scene.collection.all_objects
                       for slot in getattr(obj, "material_slots", [])})
    was = scene.render.image_settings
    keep = (was.file_format, was.color_mode, was.quality)
    was.file_format, was.color_mode, was.quality = "JPEG", "RGB", 92
    cam = scene.camera
    cam.data.type = "PERSP"
    cam.data.sensor_fit = "VERTICAL"
    cam.data.angle = math.radians(pv.FOV)
    scene.render.resolution_x, scene.render.resolution_y = pv.RES
    scene.render.film_transparent = False
    out = []
    for name, (x, y), yaw in pv.SHOTS:
        cam.location = Vector((x, y, pv.EYE))
        cam.rotation_euler = (math.radians(90), 0.0, math.radians(-yaw))
        kb.render_to(scene, kb.project_path(TRUTH_DIR, f"{name}.jpg"))
        out.append(name)
    # 색만 담은 그림도 함께 남긴다. 빛만 떼어 보려면 '빛 = 그린 것 / 색' 이 필요하다 (harness/maptruth.mjs).
    # 재질의 표면을 잠깐 '색 그대로 내는 빛' 으로 바꿔 렌더한다
    swapped = flat_color_materials(scene)
    scene.cycles.samples = 16  # 빛을 계산하지 않으니 표본이 많이 필요 없다
    for name, (x, y), yaw in pv.SHOTS:
        cam.location = Vector((x, y, pv.EYE))
        cam.rotation_euler = (math.radians(90), 0.0, math.radians(-yaw))
        kb.render_to(scene, kb.project_path(TRUTH_DIR, f"{name}_색.jpg"))
    for nt, out_node, src in swapped:
        nt.links.new(src, out_node.inputs["Surface"])
    was.file_format, was.color_mode, was.quality = keep
    return {"shots": out, "samples": TRUTH_SAMPLES, "seconds": round(time.time() - t0, 1)}


def pack_lightmap_uv(mesh, res, layer_name, scene=None, fine_rects=(), texel_start=0.11, margin=2):
    """두 번째 UV 를 직접 깐다. 같은 평면에 이어 붙은 면을 한 덩이로 묶어, 세상 좌표로 곧게 펴서 담는다.

    Blender 의 `uv.lightmap_pack` 은 면의 크기와 상관없이 **같은 크기의 네모**에 담는다. 그래서 담 한 면이
    예닐곱 텍셀로 줄고, 이웃 섬이 번져 한 면이 삼각형마다 갈라 보였다 (docs/맵.md 3.11).
    여기서는 (1) 같은 평면에 이어 붙은 삼각형을 한 덩이로 묶고, (2) 덩이의 실제 크기에 맞춰 섬을 잡고,
    (3) 섬마다 테를 두 텍셀 두르고, (4) 선반처럼 쌓아 담는다. 들어가지 않으면 텍셀을 키워 다시 담는다.
    면을 합치지는 않는다. 색 UV 와 삼각형 수를 건드리지 않으려는 것이다.
    """
    bm = bmesh.new()
    bm.from_mesh(mesh)
    # 맞닿은 조각들의 꼭짓점을 붙인다. 붙이지 않으면 나란히 선 담 두 칸이 서로 다른 섬에 담겨
    # 이음매에서 밝기가 턱지고, 꼭짓점도 두 벌씩 들어간다. 색 UV 는 꼭짓점이 아니라 모서리에 붙어 있어 그대로다
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-4)
    bm.faces.ensure_lookup_table()
    bm.normal_update()
    uv = bm.loops.layers.uv[layer_name]

    # 같은 평면에 이어 붙은 면 묶기 (너비 우선 탐색)
    groups = []
    seen = set()
    for start in bm.faces:
        if start.index in seen:
            continue
        n0 = start.normal.copy()
        if n0.length < 1e-6:
            n0 = Vector((0.0, 0.0, 1.0))
        d0 = n0.dot(start.verts[0].co)
        seen.add(start.index)
        group = [start]
        queue = [start]
        while queue:
            f = queue.pop()
            for e in f.edges:
                for g in e.link_faces:
                    if g.index in seen or g.normal.dot(n0) < 0.9995:
                        continue
                    if abs(n0.dot(g.verts[0].co) - d0) > 0.002:  # 같은 평면인가 (나란한 다른 면 제외)
                        continue
                    seen.add(g.index)
                    group.append(g)
                    queue.append(g)
        axis = max(range(3), key=lambda i: abs(n0[i]))
        ua, va = [i for i in range(3) if i != axis]
        xs = [v.co[ua] for f in group for v in f.verts]
        ys = [v.co[va] for f in group for v in f.verts]
        # 지붕이 덮인 자리는 텍셀을 반으로 잘게 쓴다. 살 틈으로 드는 햇살 줄무늬가 가늘어서,
        # 여느 텍셀로는 뭉개져 정답과 어긋난다 (docs/맵.md 3.11)
        nv = sum(len(f.verts) for f in group)
        cx = sum(v.co[0] for f in group for v in f.verts) / nv
        cy = sum(v.co[1] for f in group for v in f.verts) / nv
        cz = sum(v.co[2] for f in group for v in f.verts) / nv
        # 네모는 (x0, y0, x1, y1) 이거나 (x0, y0, x1, y1, 높이 상한) 이다. 실내 사각형에는 상한을 주어
        # 그 위 층과 지붕까지 잘게 굽지 않게 한다 (상한이 없으면 fine 섬이 4,334 에서 7,944 로 늘고
        # 라이트맵 한 텍셀이 25.9cm 에서 28.5cm 로 커져 바깥 자리가 정답과 더 어긋났다. 2026-11-02)
        fine = any(r[0] <= cx <= r[2] and r[1] <= cy <= r[3] and (len(r) < 5 or cz <= r[4]) for r in fine_rects)
        groups.append([group, ua, va, min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys), n0, True, fine])

    # 묻힌 면 (다른 조각 속에 들어가 보이지 않는 면) 은 라이트맵을 깔지 않는다. 섬 하나에 한 텍셀만 준다.
    # 상자 조각은 여섯 면인데 바닥과 뒷면은 담 속이나 땅 속이라 화면에 나오지 않는다. 그 자리를 아끼면
    # 보이는 면에 더 촘촘한 텍셀을 줄 수 있다
    buried = 0
    if scene is not None:
        deps = bpy.context.evaluated_depsgraph_get()
        for gi in groups:
            group, _, _, _, _, _, _, n0, _, _ = gi
            f = group[len(group) // 2]
            origin = f.calc_center_median() + n0 * 0.003
            hit, _, _, _, _, _ = scene.ray_cast(deps, origin, n0, distance=0.06)
            if hit:
                gi[8] = False
                buried += 1

    texel = texel_start
    ok = False
    for _ in range(40):
        boxes = []
        for i, gi in enumerate(groups):
            w, h, seen_, fine = gi[5], gi[6], gi[8], gi[9]
            t = texel * (0.5 if fine else 1.0)
            bw = (max(1, int(math.ceil(w / t))) + 2 * margin) if seen_ else 1 + 2 * margin
            bh = (max(1, int(math.ceil(h / t))) + 2 * margin) if seen_ else 1 + 2 * margin
            boxes.append((bh, bw, i))
        boxes.sort(reverse=True)  # 높은 것부터 선반에 올린다
        place = [None] * len(groups)
        x = y = row_h = 0
        ok = True
        for bh, bw, i in boxes:
            if bw > res or bh > res:
                ok = False
                break
            if x + bw > res:
                x, y, row_h = 0, y + row_h, 0
            if y + bh > res:
                ok = False
                break
            place[i] = (x, y)
            x += bw
            row_h = max(row_h, bh)
        if ok:
            break
        texel *= 1.1
    if not ok:
        raise RuntimeError("라이트맵에 다 담지 못했다")

    used = 0
    fine_n = 0
    for i, (group, ua, va, x0, y0, w, h, _, seen_, fine) in enumerate(groups):
        ox, oy = place[i]
        t = texel * (0.5 if fine else 1.0)
        fine_n += 1 if fine else 0
        sx = 1.0 / t if seen_ else (1.0 / max(w, 1e-6) if w > 0 else 0.0)
        sy = 1.0 / t if seen_ else (1.0 / max(h, 1e-6) if h > 0 else 0.0)
        used += ((int(math.ceil(w / t)) + 2 * margin) * (int(math.ceil(h / t)) + 2 * margin)
                 if seen_ else (1 + 2 * margin) ** 2)
        for f in group:
            for loop in f.loops:
                px = ox + margin + (loop.vert.co[ua] - x0) * sx
                py = oy + margin + (loop.vert.co[va] - y0) * sy
                loop[uv].uv = (px / res, py / res)
    bm.to_mesh(mesh)
    bm.free()
    return {"islands": len(groups), "buried": buried, "fine": fine_n, "texelCm": round(texel * 100, 1),
            "fill": round(used / (res * res), 3)}


def bake_light(scene, coll):
    """해 하나와 하늘빛으로 그림자와 구석의 어두움을 라이트맵에 굽는다.

    브라우저는 실시간 그림자를 쓰지 않는다 (docs/화풍.md 1장). 게임 화면에서 그늘이 보이는 것은 이 라이트맵이다.
    굽는 것은 빛만이다 (Cycles 의 diffuse direct + indirect, 색은 빼고). 그래서 담 색과 따로 곱할 수 있다.
    두 번째 UV 는 `pack_lightmap_uv` 가 직접 깐다.
    """
    t0 = time.time()
    layer = scene.view_layers[0]
    objs = [o for o in coll.objects if o.type == "MESH"]
    with bpy.context.temp_override(scene=scene, view_layer=layer, selected_objects=objs,
                                   selected_editable_objects=objs, active_object=objs[0], object=objs[0]):
        bpy.ops.object.select_all(action="DESELECT")
        # 합치기 전에 색 UV 켜의 이름을 모두 같게 맞춘다. 이름이 다르면 Blender 가 켜를 따로따로 만들어
        # 어떤 조각의 UV 는 둘째 켜에 들어간다. 그 켜를 지우면 그 조각만 UV 를 잃고 한 점만 가리켜
        # 화면에서 무늬 없는 단색 덩어리가 된다 (나무, 천, 덧문이 그랬다. docs/맵.md 3.11)
        for o in objs:
            if o.data.uv_layers:
                o.data.uv_layers[0].name = "UVMap"
                while len(o.data.uv_layers) > 1:
                    o.data.uv_layers.remove(o.data.uv_layers[-1])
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
    uv_info = pack_lightmap_uv(mesh, LIGHT_RES, uv2.name, scene, bake_light.fine_rects)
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

    match_shipped_materials(mesh.materials)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = LIGHT_SAMPLES
    scene.cycles.use_denoising = True
    # 빛이 튀는 횟수는 정답 그림(Cycles 기본값)과 맞춘다. 한 번만 튀게 두었더니 그늘에 잠긴 것들,
    # 곧 덧문과 들보와 철문이 정답보다 0.6배로 어두웠다 (docs/맵.md 3.11 의 재질마다 밝기)
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 4
    use_gpu(scene)
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    scene.render.bake.use_pass_color = False
    scene.render.bake.margin = 2
    scene.render.bake.use_clear = True
    def bake(kind):
        with bpy.context.temp_override(scene=scene, view_layer=layer, active_object=obj, object=obj,
                                       selected_objects=[obj], selected_editable_objects=[obj]):
            bpy.ops.object.bake(type=kind)

    # 가림(앰비언트 오클루전)을 따로 굽지 않는다. 하늘빛이 가려지는 것은 Cycles 가 이미 센다.
    # 전에는 AO 를 한 번 더 곱했는데, 그러면 정답 그림보다 구석이 더 어두워져 화면이 정답과 달라졌다
    bake("DIFFUSE")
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
            "res": LIGHT_RES, "samples": LIGHT_SAMPLES, "uv": uv_info,
            "lightMB": round(os.path.getsize(LIGHT_OUT) / 1e6, 3)}


# ---------------------------------------------------------------- 사진과 내보내기


def mark_lightmap_texcoord(path, texcoord=1):
    """내보낸 glb 의 '가림(occlusion)' 칸에 '둘째 UV 를 쓴다' 고 적어 준다.

    Blender 의 glTF 내보내기는 라이트맵을 TEXCOORD_1 로 내보내면서도 occlusionTexture.texCoord 를
    적지 않는다. 적히지 않으면 기본값 0 이라, 읽는 쪽은 색 UV 로 라이트맵을 읽어 엉뚱한 자리를 가리킨다.
    (2026-11-01: 하네스가 '1번이겠거니' 하고 짐작해 쓰는 바람에 오래 드러나지 않았다. docs/맵.md 3.9)
    """
    with open(path, "rb") as f:
        blob = bytearray(f.read())
    json_len = int.from_bytes(blob[12:16], "little")
    doc = json.loads(blob[20:20 + json_len].decode("utf-8"))
    changed = 0
    for mat in doc.get("materials", []):
        occ = mat.get("occlusionTexture")
        if occ is not None and occ.get("texCoord", 0) != texcoord:
            occ["texCoord"] = texcoord
            changed += 1
    if not changed:
        return 0
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    text += b" " * ((4 - len(text) % 4) % 4)
    rest = blob[20 + json_len:]
    out = bytearray(blob[:12])
    out += len(text).to_bytes(4, "little") + b"JSON" + text + rest
    out[8:12] = len(out).to_bytes(4, "little")
    with open(path, "wb") as f:
        f.write(out)
    return changed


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

    # 맵 장면의 하늘빛. 굽기, 정답 그림, 눈높이 그림이 모두 같은 빛을 쓴다 (docs/맵.md 3.9)
    scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = SKY_STRENGTH

    pieces = make_pieces(scene)
    coll, counts, share = build_map(scene, pieces, plan)
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in coll.objects if o.type == "MESH")
    if TRUTH:
        return {"pieces": counts, "tris": tris, "truth": render_truth(scene, plan)}
    os.makedirs(os.path.dirname(GLB_OUT), exist_ok=True)
    # 지붕이 덮인 자리는 라이트맵을 잘게 깐다
    # 지붕이 덮인 자리와 1층 실내는 텍셀을 반으로 잘게 쓴다. 살 틈으로 드는 햇살 줄무늬가 가늘고,
    # 실내는 작은 방을 등불 하나로 밝혀 밝기가 가파르게 바뀐다 (여느 텍셀로는 정답과 13.9% 어긋났다)
    s0 = plan["module"]
    H0 = plan["size"][1]
    bake_light.fine_rects = [tuple(rf["rect"]) for rf in plan.get("roofs", [])] + [
        (c * s0, H0 - (r + 1) * s0, (c + 1) * s0, H0 - r * s0, 3.1)
        for r, line in enumerate(plan["layout"]) for c, ch in enumerate(line) if ch == "o"]
    light = None if NOBAKE else bake_light(scene, coll)
    export_glb(scene, coll)
    marked = 0 if NOBAKE else mark_lightmap_texcoord(GLB_OUT)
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
        "lightTexCoordMarked": marked,
        "wrong": WRONG,
    }


if __name__ == "__main__":
    print("BUILD_RESULT:", json.dumps(build(), ensure_ascii=False))
