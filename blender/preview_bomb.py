"""폭탄 v1 미리보기 (기획서 4-2): assets/bomb_v1.glb 를 빈 장면에 불러 비스듬히 위와 옆에서 찍는다.

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/preview_bomb.py

결과: harness-output/bomb_preview/bomb_위.png, bomb_옆.png. 프로젝트 밖은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
"""

import math
import os

import bpy
from mathutils import Vector

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
OUT = os.path.join(ROOT, "harness-output", "bomb_preview")
os.makedirs(OUT, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "assets", "bomb_v1.glb"))
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items] else "BLENDER_EEVEE"
scene.render.resolution_x, scene.render.resolution_y = 800, 600
world = bpy.data.worlds.new("w")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.5, 0.42, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.8
scene.world = world
# 바닥 (모래빛)
bpy.ops.mesh.primitive_plane_add(size=2)
floor = bpy.context.object
m = bpy.data.materials.new("floor")
m.use_nodes = True
m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.6, 0.5, 0.36, 1)
floor.data.materials.append(m)
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.data.energy = 4
sun.rotation_euler = (math.radians(50), 0, math.radians(30))
scene.collection.objects.link(sun)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
cam.data.lens = 50
scene.collection.objects.link(cam)
scene.camera = cam


def shoot(name, pos):
    cam.location = pos
    d = Vector((0, 0, 0.06)) - cam.location
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = os.path.join(OUT, name)
    bpy.ops.render.render(write_still=True)


shoot("bomb_위.png", (0.35, -0.45, 0.45))
shoot("bomb_옆.png", (0.0, -0.75, 0.12))
print("preview:", OUT)
