"""map_block 장면을 3D 뷰에 텍스처가 보이게 띄운다. 결과를 눈으로 확인할 때 쓴다.

화면이 있는 Blender 에서 MCP 로 실행한다. 장면의 데이터는 바꾸지 않고 시점과 표시 방식만 바꾼다.
  runpy.run_path("<프로젝트>/blender/view_map_block.py", run_name="not_main")["view"]("overview")

시점:
  overview : 남서쪽 위에서 블록 전체를 내려다본다
  top      : 바로 위에서 내려다본 평면도
  spawn    : 시작 위치에서 사람 눈높이(1.7m)로 북쪽을 본다
  gate     : 샛골목 서쪽 끝에서 동쪽의 지나가는 문을 본다
  door     : 마당에서 동쪽의 닫힌 문을 본다
"""

import math

import bpy
from mathutils import Euler, Vector

SCENE_NAME = "map_block"
CENTER = Vector((10.0, 10.0, 0.0))

VIEWS = {
    "overview": dict(target=CENTER + Vector((0, 0, 1.0)), rot=(55, 0, -35), dist=34.0, persp=True),
    "top": dict(target=CENTER, rot=(0, 0, 0), dist=30.0, persp=False),
    "spawn": dict(target=Vector((2.0, 1.5, 1.7)), rot=(90, 0, 0), dist=0.0, persp=True),
    "gate": dict(target=Vector((10.5, 9.0, 1.7)), rot=(90, 0, -90), dist=0.0, persp=True),
    "door": dict(target=Vector((6.0, 3.0, 1.7)), rot=(90, 0, -90), dist=0.0, persp=True),
}


def view(name="overview", hide_roofs=False):
    scene = bpy.data.scenes[SCENE_NAME]
    window = bpy.context.window_manager.windows[0]
    window.scene = scene
    roofs = bpy.data.objects.get("mb_roofs")
    if roofs is not None:
        roofs.hide_viewport = hide_roofs

    v = VIEWS[name]
    for area in window.screen.areas:
        if area.type != "VIEW_3D":
            continue
        space = area.spaces.active
        space.shading.type = "MATERIAL"
        space.overlay.show_floor = False
        space.overlay.show_axis_x = False
        space.overlay.show_axis_y = False
        space.clip_start = 0.05
        r3d = space.region_3d
        r3d.view_perspective = "PERSP" if v["persp"] else "ORTHO"
        r3d.view_rotation = Euler([math.radians(a) for a in v["rot"]]).to_quaternion()
        r3d.view_location = v["target"]
        r3d.view_distance = v["dist"] if v["dist"] > 0 else 0.001
        if v["dist"] == 0.0:
            space.lens = 24
        else:
            space.lens = 50
        area.tag_redraw()
    return {"view": name}
