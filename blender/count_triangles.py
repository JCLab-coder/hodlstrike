# 화풍 검사(harness/art.mjs)의 삼각형 수를 Blender 로 따로 세어 대 보는 스크립트.
# assets/ 바로 아래의 .glb 를 하나씩 빈 장면에 불러와, 장면의 모든 메시 삼각형을 더해 출력한다.
# 프로젝트 폴더 밖은 읽거나 쓰지 않고, 아무것도 저장하지 않는다.
#
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/count_triangles.py

import os

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")


def count_scene_triangles():
    deps = bpy.context.evaluated_depsgraph_get()
    total = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mesh = obj.evaluated_get(deps).to_mesh()
        mesh.calc_loop_triangles()
        total += len(mesh.loop_triangles)
        obj.evaluated_get(deps).to_mesh_clear()
    return total


for name in sorted(os.listdir(ASSETS)):
    if not name.endswith(".glb"):
        continue
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ASSETS, name))
    print(f"삼각형 {name} {count_scene_triangles()}")
