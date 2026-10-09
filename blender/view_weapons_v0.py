"""weapons_v0.py 가 만든 무기 장면(weapons_v0_<id>: pistol, sniper, knife, frag, flash, smoke)을 3D 뷰에 띄운다. 결과를 눈으로 확인할 때 쓴다.

화면이 있는 Blender 에서 MCP 로 실행한다. 장면의 데이터는 바꾸지 않고 시점과 표시 방식만 바꾼다.
  runpy.run_path("<프로젝트>/blender/view_weapons_v0.py", run_name="not_main")["view"]("pistol", "side")

시점:
  side : 오른쪽 옆에서 본 모습 (직교, 앞이 오른쪽)
  fps  : 1인칭 화면에서 눈이 있을 자리에서 앞을 본다 (weapons_v0.py 의 VIEW_OFFSET 과 같은 자리)
"""

import math

import bpy
from mathutils import Euler, Vector

# 옆모습에서 무기 길이에 맞춘 가운데와 거리
SIDE = {
    "pistol": dict(target=Vector((0.0, 0.07, 0.03)), dist=0.45),
    "sniper": dict(target=Vector((0.0, 0.27, 0.06)), dist=1.5),
    "knife": dict(target=Vector((0.0, 0.1, 0.0)), dist=0.5),
    "frag": dict(target=Vector((0.0, 0.0, 0.01)), dist=0.18),
    "flash": dict(target=Vector((0.0, 0.0, 0.0)), dist=0.18),
    "smoke": dict(target=Vector((0.0, 0.0, 0.0)), dist=0.18),
}


def eye_position(weapon_id):
    """무기에 적힌 viewOffset(three.js 좌표의 카메라 기준 무기 자리)을 뒤집어 Blender 무기 좌표의 눈 자리로 바꾼다."""
    x, y, z = bpy.data.objects[f"{weapon_id}_v0"]["viewOffset"]
    return Vector((-x, z, -y))


def view(weapon_id="pistol", name="side"):
    scene = bpy.data.scenes[f"weapons_v0_{weapon_id}"]
    window = bpy.context.window_manager.windows[0]
    window.scene = scene
    if name == "side":
        target, rot, dist, persp, lens = SIDE[weapon_id]["target"], (90, 0, 90), SIDE[weapon_id]["dist"], False, 50
    else:
        target, rot, dist, persp, lens = eye_position(weapon_id), (90, 0, 0), 0.001, True, 24
    for area in window.screen.areas:
        if area.type != "VIEW_3D":
            continue
        space = area.spaces.active
        space.shading.type = "MATERIAL"
        space.overlay.show_floor = name == "side"
        space.overlay.show_axis_x = False
        space.overlay.show_axis_y = False
        space.clip_start = 0.005
        space.lens = lens
        r3d = space.region_3d
        r3d.view_perspective = "PERSP" if persp else "ORTHO"
        r3d.view_rotation = Euler([math.radians(a) for a in rot]).to_quaternion()
        r3d.view_location = target
        r3d.view_distance = dist
        area.tag_redraw()
    return {"view": name, "weapon": weapon_id}
