"""Kenney Building Kit 조각마다 크기(바운딩 상자), 삼각형 수, 재질 이름을 잰다. 아무것도 저장하지 않는다.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/inspect_kit.py

프로젝트 폴더 밖의 파일은 읽거나 쓰지 않고, 인터넷에 접속하지 않는다. 결과는 표준 출력의 JSON 한 줄(KIT: ...)이다.
"""

import json
import os

import bpy
from mathutils import Vector

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
KIT_DIR = os.path.join(ROOT, "assets", "imported", "kenney_building-kit", "glb")


def measure(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    tris = 0
    mats = set()
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for v in obj.data.vertices:
            w = obj.matrix_world @ v.co
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
        tris += sum(len(p.vertices) - 2 for p in obj.data.polygons)
        mats |= {m.name.split(".")[0] for m in obj.data.materials if m}
    return {"min": [round(c, 3) for c in lo], "max": [round(c, 3) for c in hi], "tris": tris, "materials": sorted(mats)}


result = {}
for name in sorted(os.listdir(KIT_DIR)):
    if name.endswith(".glb"):
        result[name[:-4]] = measure(os.path.join(KIT_DIR, name))
print("KIT:", json.dumps(result, ensure_ascii=False))
