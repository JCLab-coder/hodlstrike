"""Kenney 조각을 팔레트 색 칸으로 나눠, 칸마다 넓이와 자리와 면 방향을 찍는다. 아무것도 저장하지 않는다.

`kit_byeotgol.py` 가 조각을 다시 칠할 때 어느 면에 담 재질을 주고 어느 면에 테 재질을 줄지 정하려고 쓴다.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/inspect_kit_faces.py

프로젝트 폴더 밖의 파일은 읽거나 쓰지 않고, 인터넷에 접속하지 않는다. 결과는 표준 출력의 JSON 한 줄(FACES: ...)이다.
"""

import json
import os
import sys

import bmesh
import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kit_byeotgol as kb  # noqa: E402  (모듈 수준은 상수와 함수 뿐이라 불러오기만 해도 아무것도 만들지 않는다)


def report(name, close_door, palette, scene):
    mesh, slots, areas = kb.import_kenney(name, close_door, palette, scene)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.normal_update()
    lo = [min(v.co[i] for v in bm.verts) for i in range(3)]
    hi = [max(v.co[i] for v in bm.verts) for i in range(3)]
    out = {}
    for f in bm.faces:
        key = slots[f.material_index]
        c = f.calc_center_median()
        n = f.normal
        axis = "xyz"[max(range(3), key=lambda i: abs(n[i]))]
        edge = any(abs(c[i] - lo[i]) < 1e-3 or abs(c[i] - hi[i]) < 1e-3 for i in range(3))
        d = out.setdefault(key, {"area": 0.0, "faces": 0, "axis": {}, "겉면": 0.0, "안쪽면": 0.0})
        d["area"] += f.calc_area()
        d["faces"] += 1
        d["axis"][axis] = round(d["axis"].get(axis, 0.0) + f.calc_area(), 3)
        d["겉면" if edge else "안쪽면"] += f.calc_area()
    boundary = len([e for e in bm.edges if len(e.link_faces) == 1])
    loose = len([e for e in bm.edges if len(e.link_faces) == 0])
    multi = len([e for e in bm.edges if len(e.link_faces) > 2])
    out["_edges"] = {"테두리": boundary, "떠 있는": loose, "셋 이상": multi, "꼭짓점": len(bm.verts), "면": len(bm.faces)}
    bm.free()
    bpy.data.meshes.remove(mesh)
    for key, d in out.items():
        if key == "_edges":
            continue
        for k in ("area", "겉면", "안쪽면"):
            d[k] = round(d[k], 3)
    return {"bounds": [round(v, 3) for v in lo + hi], "slots": out}


def main():
    scene = kb.make_scene()
    palette = kb.colormap_pixels()
    seen = {}
    for _, kfile, _, _, _, close in kb.KENNEY:
        if kfile not in seen:
            seen[kfile] = report(kfile, close, palette, scene)
    print("FACES:", json.dumps(seen, ensure_ascii=False))


if __name__ == "__main__":
    main()
