"""gun_rifle_v0 장면을 3D 뷰에 띄운다. 결과를 눈으로 확인할 때 쓴다.

화면이 있는 Blender 에서 MCP 로 실행한다. 장면의 데이터는 바꾸지 않고 시점과 표시 방식만 바꾼다.
  runpy.run_path("<프로젝트>/blender/view_gun_v0.py", run_name="not_main")["view"]("side")

시점:
  side : 오른쪽 옆에서 본 모습 (직교, 총구가 오른쪽)
  fps  : 1인칭 화면에서 눈이 있을 자리에서 앞을 본다 (gun_rifle_v0.py 의 VIEW_OFFSET 과 같은 자리)
"""

import math

import bpy
from mathutils import Euler, Vector

SCENE_NAME = "gun_rifle_v0"

VIEWS = {
    "side": dict(target=Vector((0.0, 0.165, 0.05)), rot=(90, 0, 90), dist=1.2, persp=False, lens=50),
    "fps": dict(target=None, rot=(90, 0, 0), dist=0.0, persp=True, lens=24),
}


def eye_position():
    """총에 적힌 viewOffset(three.js 좌표의 카메라 기준 총 자리)을 뒤집어 Blender 총 좌표의 눈 자리로 바꾼다."""
    x, y, z = bpy.data.objects["rifle_v0"]["viewOffset"]
    # three.js (x, y, z) 는 Blender (x, -z, y). 카메라에서 본 총 자리를 뒤집으면 총에서 본 눈 자리.
    return Vector((-x, z, -y))


def view(name="side"):
    scene = bpy.data.scenes[SCENE_NAME]
    window = bpy.context.window_manager.windows[0]
    window.scene = scene
    v = dict(VIEWS[name])
    if v["target"] is None:
        v["target"] = eye_position()
    for area in window.screen.areas:
        if area.type != "VIEW_3D":
            continue
        space = area.spaces.active
        space.shading.type = "MATERIAL"
        space.overlay.show_floor = name == "side"
        space.overlay.show_axis_x = False
        space.overlay.show_axis_y = False
        space.clip_start = 0.005
        space.lens = v["lens"]
        r3d = space.region_3d
        r3d.view_perspective = "PERSP" if v["persp"] else "ORTHO"
        r3d.view_rotation = Euler([math.radians(a) for a in v["rot"]]).to_quaternion()
        r3d.view_location = v["target"]
        r3d.view_distance = v["dist"] if v["dist"] > 0 else 0.001
        area.tag_redraw()
    return {"view": name}
