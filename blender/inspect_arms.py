"""받은 1인칭 손(assets/imported/drillimpact_psx_arms/arms_rig.glb)이 어떻게 생겼는지 숫자와 그림으로 본다. 아무것도 저장하지 않는다.

출력: 물체, 메시 삼각형, 재질과 텍스처, 뼈 이름과 머리 자리, 동작 이름과 길이, 손 전체의 크기,
      동작마다 가운데 틀에서 손과 눈 뼈의 자리(어느 쪽이 앞인지 보려고), 뼈에 붙은 제약.
그림: harness-output/arms_inspect/front.png, side.png, top.png (뼈대 기본 자세)

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/inspect_arms.py
프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
"""

import json
import math
import os

import bpy
from mathutils import Euler, Vector

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SRC = os.path.join(ROOT, "assets", "imported", "drillimpact_psx_arms", "arms_rig.glb")
OUT = os.path.join(ROOT, "harness-output", "arms_inspect")


def inspect():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=SRC)
    scene = bpy.context.scene
    deps = bpy.context.evaluated_depsgraph_get()
    info = {"objects": [], "actions": [], "bones": {}}
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in scene.objects:
        row = {"name": o.name, "type": o.type, "parent": o.parent.name if o.parent else None,
               "loc": [round(c, 3) for c in o.location], "rot": [round(math.degrees(c), 1) for c in o.rotation_euler],
               "scale": [round(c, 3) for c in o.scale]}
        if o.type == "MESH":
            m = o.evaluated_get(deps).to_mesh()
            m.calc_loop_triangles()
            row["tris"] = len(m.loop_triangles)
            row["verts"] = len(m.vertices)
            row["groups"] = len(o.vertex_groups)
            row["materials"] = []
            for mat in o.data.materials:
                imgs = [n.image for n in mat.node_tree.nodes if n.type == "TEX_IMAGE" and n.image] if mat and mat.node_tree else []
                row["materials"].append({"name": mat.name if mat else None, "images": [(i.name, list(i.size)) for i in imgs]})
            for v in m.vertices:
                w = o.matrix_world @ v.co
                lo = Vector(map(min, lo, w))
                hi = Vector(map(max, hi, w))
            o.evaluated_get(deps).to_mesh_clear()
        if o.type == "ARMATURE":
            for b in o.data.bones:
                info["bones"][b.name] = {"parent": b.parent.name if b.parent else None, "connected": b.use_connect,
                                         "head": [round(c, 3) for c in o.matrix_world @ b.head_local],
                                         "tail": [round(c, 3) for c in o.matrix_world @ b.tail_local]}
        info["objects"].append(row)
    for a in bpy.data.actions:
        info["actions"].append({"name": a.name, "frames": [round(f, 1) for f in a.frame_range]})
    info["bounds"] = {"min": [round(c, 3) for c in lo], "max": [round(c, 3) for c in hi], "size": [round(c, 3) for c in hi - lo]}
    info["fps"] = scene.render.fps
    return info, lo, hi


def probe_poses(names=("rest", "jab.R", "jab.L", "guard_idle", "knife_idle", "finger_gun_idle")):
    rig = bpy.data.objects["ArmsRig"]
    out = {}
    for name in names:
        act = bpy.data.actions[name]
        rig.animation_data.action = act
        if act.slots:
            rig.animation_data.action_slot = act.slots[0]
        f = int(sum(act.frame_range) / 2)
        bpy.context.scene.frame_set(f)
        out[name] = {"frame": f, **{b: [round(c, 3) for c in rig.matrix_world @ rig.pose.bones[b].head]
                                    for b in ("hand.R", "hand.L", "f_index.03.R", "camera")}}
    constraints = {pb.name: [(c.type, getattr(c, "subtarget", "")) for c in pb.constraints] for pb in rig.pose.bones if pb.constraints}
    return out, constraints


def render(lo, hi):
    os.makedirs(OUT, exist_ok=True)
    scene = bpy.context.scene
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
    world = bpy.data.worlds.new("inspect_world")
    world.color = (0.45, 0.47, 0.5)
    scene.world = world
    sun = bpy.data.objects.new("inspect_sun", bpy.data.lights.new("inspect_sun", "SUN"))
    sun.data.energy = 3.0
    sun.rotation_euler = Euler((math.radians(40), 0, math.radians(30)))
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("inspect_cam", bpy.data.cameras.new("inspect_cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = "ORTHO"
    center = (lo + hi) / 2
    size = max(hi - lo) * 1.2
    cam.data.ortho_scale = size
    scene.render.resolution_x = scene.render.resolution_y = 700
    views = {
        "front": (Vector((0, -3, 0)), (90, 0, 0)),  # -y 에서 +y 를 본다
        "side": (Vector((3, 0, 0)), (90, 0, 90)),  # +x 에서 본다
        "top": (Vector((0, 0, 3)), (0, 0, 0)),
    }
    files = []
    for name, (off, rot) in views.items():
        cam.location = center + off
        cam.rotation_euler = Euler([math.radians(r) for r in rot])
        scene.render.filepath = os.path.join(OUT, f"{name}.png")
        bpy.ops.render.render(write_still=True)
        files.append(os.path.relpath(scene.render.filepath, ROOT))
    return files


if __name__ == "__main__":
    info, lo, hi = inspect()
    info["poses"], info["constraints"] = probe_poses()
    info["renders"] = render(lo, hi)
    print("inspect_arms:", json.dumps(info, ensure_ascii=False))
