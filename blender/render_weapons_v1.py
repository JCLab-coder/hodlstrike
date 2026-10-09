"""weapons_v1.blend 의 무기 일곱을 그림으로 그려 눈으로 확인한다. 장면 데이터는 저장하지 않는다.

무기마다 세 장을 harness-output/weapons_v1/ 에 남긴다 (git 에 들어가지 않는 폴더):
  <id>_side.png  : 오른쪽 옆모습 (직교, 총구가 오른쪽, 바닥에 10cm 눈금)
  <id>_angle.png : 앞 오른쪽 위에서 비스듬히 본 모습 (원근)
  <id>_parts.png : 움직이는 부품(탄창, 노리쇠, 방아쇠, 손잡이 쇠, 안전핀)을 extras 의 travel, turn 만큼 옮긴 옆모습

실행 (weapons_v1.py 를 먼저 돌려 둔다):
  /Applications/Blender.app/Contents/MacOS/Blender -b assets/weapons_v1.blend --python blender/render_weapons_v1.py
  MCP: runpy.run_path("<프로젝트>/blender/render_weapons_v1.py", run_name="not_main")["render_all"]()

프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
"""

import math
import os

import bpy
from mathutils import Euler, Vector

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
OUT = os.path.join(ROOT, "harness-output", "weapons_v1")
WEAPON_IDS = ("rifle", "pistol", "sniper", "knife", "frag", "flash", "smoke")
TEMP = "w1r_"  # 그림을 그리려고 잠깐 더하는 것. 끝나면 지운다


def bounds(scene):
    lo, hi = Vector((1e9, 1e9, 1e9)), Vector((-1e9, -1e9, -1e9))
    for o in scene.objects:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    return lo, hi


def add(scene, name, data):
    obj = bpy.data.objects.new(TEMP + name, data)
    scene.collection.objects.link(obj)
    return obj


def setup(scene):
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    world = bpy.data.worlds.new(TEMP + "world")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.42, 0.44, 0.47, 1.0)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.6
    scene.world = world
    sun = add(scene, "sun", bpy.data.lights.new(TEMP + "sun", "SUN"))
    sun.data.energy = 3.5
    sun.rotation_euler = Euler((math.radians(50), math.radians(10), math.radians(40)))
    fill = add(scene, "fill", bpy.data.lights.new(TEMP + "fill", "SUN"))
    fill.data.energy = 1.0
    fill.rotation_euler = Euler((math.radians(70), 0, math.radians(-140)))


def scale_bar(scene, lo, hi):
    """바닥에 10cm 마다 흰 칸과 검은 칸을 번갈아 깐 자 (크기를 눈으로 보려고)"""
    white = bpy.data.materials.new(TEMP + "white")
    white.diffuse_color = (0.9, 0.9, 0.9, 1)
    white.use_nodes = True
    white.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.9, 0.9, 0.9, 1)
    black = bpy.data.materials.new(TEMP + "black")
    black.use_nodes = True
    black.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.02, 0.02, 0.02, 1)
    y = math.floor(lo.y * 10) / 10
    i = 0
    while y < hi.y:
        mesh = bpy.data.meshes.new(TEMP + f"bar{i}")
        z = lo.z - 0.01
        mesh.from_pydata([(0.0, y, z), (0.0, y + 0.1, z), (0.0, y + 0.1, z - 0.008), (0.0, y, z - 0.008)], [], [(0, 1, 2, 3)])
        mesh.materials.append(white if i % 2 == 0 else black)
        add(scene, f"bar{i}", mesh).location.x = 0.06
        y += 0.1
        i += 1


def camera(scene, kind, lo, hi):
    cam = add(scene, "cam", bpy.data.cameras.new(TEMP + "cam"))
    scene.camera = cam
    center = (lo + hi) / 2
    size = hi - lo
    if kind in ("side", "parts"):
        cam.data.type = "ORTHO"
        cam.data.ortho_scale = max(size.y, size.z * 2.0) * 1.2
        cam.location = center + Vector((2.0, 0.0, 0.0))
        cam.rotation_euler = Euler((math.radians(90), 0, math.radians(90)))
        scene.render.resolution_x, scene.render.resolution_y = 1200, 600
    else:
        cam.data.type = "PERSP"
        cam.data.lens = 50
        d = max(size) * 1.9
        cam.location = center + Vector((0.75, 0.55, 0.45)).normalized() * d
        cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.resolution_x, scene.render.resolution_y = 1000, 750
    cam.data.clip_start = 0.005
    return cam


def move_parts(scene, sign):
    """extras 의 travel(three.js 좌표)과 turn(도)만큼 부품을 옮긴다. sign=-1 이면 되돌린다."""
    for o in scene.objects:
        if "travel" in o:
            x, y, z = o["travel"]
            o.location += Vector((x, -z, y)) * sign
        if "turn" in o:
            # 노리쇠는 총열 축(y) 둘레로 들어 올리고, 방아쇠와 손잡이 쇠는 옆 축(x) 둘레로 돈다
            axis = 1 if o.name.startswith("bolt_") else 0
            o.rotation_euler[axis] += math.radians(o["turn"]) * sign


def cleanup():
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.lights, bpy.data.cameras, bpy.data.materials, bpy.data.worlds):
        for b in [b for b in coll if b.name.startswith(TEMP)]:
            coll.remove(b)


def render_one(weapon_id):
    scene = bpy.data.scenes[f"weapons_v1_{weapon_id}"]
    setup(scene)
    lo, hi = bounds(scene)
    scale_bar(scene, lo, hi)
    files = []
    for kind in ("side", "angle", "parts"):
        if kind == "parts":
            move_parts(scene, 1)
        cam = camera(scene, kind, *bounds(scene))
        path = os.path.join(OUT, f"{weapon_id}_{kind}.png")
        scene.render.filepath = path
        with bpy.context.temp_override(scene=scene):
            bpy.ops.render.render(write_still=True, scene=scene.name)
        files.append(os.path.relpath(path, ROOT))
        bpy.data.objects.remove(cam)
        if kind == "parts":
            move_parts(scene, -1)
    cleanup()
    return files


def render_all():
    os.makedirs(OUT, exist_ok=True)
    return {w: render_one(w) for w in WEAPON_IDS}


if __name__ == "__main__":
    print("render_weapons_v1:", render_all())
