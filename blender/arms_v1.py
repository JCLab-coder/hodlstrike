"""1인칭 손 v1: 받은 PSX First Person Arms(Drillimpact, CC0)에 장갑과 군복 소매를 입히고, 무기 일곱마다 쥐는 자세를 만든다.

받은 원본: assets/imported/drillimpact_psx_arms/ (arms_rig.glb, 텍스처, 라이선스 근거 LICENSE_page.txt)

하는 일:
1. 원본을 불러와 쓰지 않는 공(Icosphere)과 원본 동작을 지운다. 뼈대가 -y 를 보므로 180도 돌리고,
   눈 뼈(camera) 머리가 원점에 오게 옮긴다. 그러면 무기 스크립트와 같이 +y 가 앞, +x 가 오른쪽, 원점이 눈이다.
2. 팔 늘이기: 위팔을 1.25배, 아래팔을 1.5배 늘인다(손과 손가락 크기는 그대로). 실제 팔 길이로는 총을 눈 가까이
   끌어와야 손이 닿아 총이 화면을 덮는다. 그 시절 1인칭 손처럼 팔을 길게 해 총을 멀리, 오른쪽 아래에 둔다.
3. 텍스처: 손 부분은 손가락까지 덮는 검은 가죽 장갑으로, 팔 부분은 국방색 군복 천으로 새로 칠한다
   (원본 장갑 텍스처의 명암을 살리고 색을 바꾼다). assets/textures/arms_soldier_512.jpg
4. 소매: 손이 아닌 팔 정점을 법선 방향으로 6mm 부풀려 천 두께를 내고, 손목에 소매 끝단 고리를 붙인다.
5. 무기마다 쥐는 자세 (동작 hold_<무기 id>, 한 틀):
   - 무기 glb(assets/<id>_v1.glb)를 1인칭 자리(viewOffset, viewTilt, viewYaw, viewRoll)에 놓는다.
   - 손바닥 가운데를 무기의 grip_r, grip_l 점에, 손바닥이 GRIPS 의 방향을 보게 손 뼈를 놓는다.
   - 소총, 저격총, 권총(ARMS_FROM_HANDS)은 팔을 손에서부터 놓는다: 아래팔은 손목이 자연스럽게 휘는 만큼만
     꺾여 아래 뒤로 빠지고, 팔꿈치에서 위팔이 뻗은 끝에 어깨를 양쪽 따로 둔다(화면 밖). 그래서 왼팔은 덮개 밑
     손 아래로 짧게만 보이고 권총 손목이 위로 꺾이지 않는다.
   - 칼과 수류탄은 어깨(뿌리 뼈)를 눈보다 22cm 아래에 두고 두 손 모두 팔꿈치를 굽힌 채(뻗은 길이의 55~92%)
     닿는 앞당김을 찾는다. 두 뼈 IK 를 직접 풀어 팔꿈치를 아래 바깥으로 둔다.
   - 손가락: 마디마다 그 마디가 무기 겉면(장갑 두께 8mm)에 닿을 때까지 3도씩 굽힌다. 엄지도 같다.
   - 확인: 손바닥이 무기에서 떠 있지 않은지, 깊이 파묻히지 않았는지, 몇 손가락이 닿았는지 잰다.
6. 동작 (blender/arms_actions.py 의 열쇠 자세): 꺼내기, 쏘기, 빈 탄창 당김, 장전, 빈 탄창 장전, 칼 휘두르기,
   수류탄 던지기. 손, 무기, 부품을 보조 뼈(w_root, w_mag, w_bolt, w_trigger, w_lever, w_pin)로 함께 굽는다.
   열쇠 자세 사이를 촘촘히 짚으며 짚는 곳마다 IK 를 다시 풀고, 손가락은 열쇠 자세마다 굽힌 것을 섞는다.
7. assets/arms_v1.glb (뼈대, 메시, 손에 든 자세와 동작), assets/arms_v1.blend 로 낸다.
   harness-output/arms_v1/<id>_eye.png (눈에서 본 모습), <id>_side.png (오른쪽 옆) 을 그린다.

실행 (weapons_v1.py 를 먼저 돌려 둔다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/arms_v1.py
  MCP: runpy.run_path("<프로젝트>/blender/arms_v1.py", run_name="not_main")["build"]()
  (MCP 로 부르면 지금 열린 파일을 비우고 새로 시작한다. 저장하지 않은 작업이 있으면 먼저 저장한다.)
  ARMS_ONLY_FRAMES=1 을 주면 텍스처와 손의 기준 틀까지만 만들고 멈춘다 (자세, 내보내기 없음. 기준 틀을 볼 때).

프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
"""

import json
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


SRC_DIR = project_path("assets", "imported", "drillimpact_psx_arms")
GLB_OUT = project_path("assets", "arms_v1.glb")
BLEND_OUT = project_path("assets", "arms_v1.blend")
TEX_OUT = project_path("assets", "textures", "arms_soldier_512.jpg")
RENDER_DIR = project_path("harness-output", "arms_v1")
WEAPON_IDS = ("rifle", "pistol", "sniper", "smg", "knife", "frag", "flash", "smoke")

SLEEVE_THICKNESS = 0.006  # 소매 천 두께 (m)
ARM_STRETCH = {"upper_arm": 1.25, "forearm": 1.5}  # 팔 늘이기 배율
FINGER_RADIUS = 0.0095  # 장갑 낀 손가락 반지름(마디가 굵은 곳). 무기 겉면에서 이만큼 안이면 닿은 것으로 본다
# 쥔 자세 기준. 하나라도 어기면 build() 가 멈춘다.
GRIP_RULES = {"palm_gap_max_m": 0.005, "inside_ratio_max": 0.05, "touching_min": 4}
# 총(소총, 저격총, 권총)의 1인칭 모습 기준: 거의 앞을 보고 총구가 조준점 아래를 향한다. 손목은 오른손 45도,
# 손바닥을 위로 한 왼손 80도(손바닥 쪽 굽힘) 안으로 꺾인다. 하나라도 어기면 build() 가 멈춘다.
GUN_VIEW_RULES = {"aim_down_deg": (2.0, 10.0), "aim_side_max_deg": 12.0, "wrist_max_deg": {"R": 55.0, "L": 80.0}}
PALM_CLEARANCE = 0.003  # 손바닥 가운데를 무기의 grip 점에서 손바닥 반대쪽으로 이만큼 띄운다
REACH = (0.55, 0.92)  # 어깨에서 손목까지 거리 / 팔을 다 뻗은 길이 (이 사이, 0.78 에 가깝게)
SHOULDER_DROP = -0.22  # 어깨를 눈보다 얼마나 더 내리는지 (m). 화면 아래 밖에 둔다
VIEW_FOV = 40  # 손과 총을 그리는 카메라의 세로 시야각 (client/src/config.js 의 VIEW.viewmodelFov). 세상은 75도

# 무기마다 손의 방향 (무기 좌표). p: 손바닥이 보는 쪽(무기 쪽), t: 새끼에서 집게 쪽.
# 손가락이 뻗는 쪽은 오른손 p × t, 왼손 t × p 다. 손바닥 가운데 자리는 무기의 grip_r, grip_l 점.
RAKE = (0.0, math.sin(math.radians(18)), math.cos(math.radians(18)))  # 손잡이 축 (위가 앞으로 18도)
# 덮개를 받친 왼손: 손바닥이 위, 손가락은 앞 오른쪽으로 비스듬히 뻗어 덮개 오른쪽을 감싼다 (집게가 왼쪽 앞)
SUPPORT_L = ((0, 0, 1), (-0.8, 0.55, 0.0))
GRIPS = {
    "rifle": {"R": ((-1, 0, 0), RAKE), "L": SUPPORT_L},
    "pistol": {"R": ((-1, 0, 0), RAKE), "L": ((1, 0, 0), RAKE)},
    # 저격총 손목도 권총 손잡이처럼 손가락이 앞아래(20도)로 감싼다
    "sniper": {"R": ((-1, 0, 0), (0.0, 0.34, 0.94)), "L": SUPPORT_L},
    # 기관단총 '제비' (4-6): 소총과 같은 손잡이와 앞 덮개 받침
    "smg": {"R": ((-1, 0, 0), RAKE), "L": SUPPORT_L},
    "knife": {"R": ((-1, 0, 0), (0, 1, 0))},
    "frag": {"R": ((-1, 0, 0), (0, 0, 1))},
    "flash": {"R": ((-1, 0, 0), (0, 0, 1))},
    "smoke": {"R": ((-1, 0, 0), (0, 0, 1))},
}
# 팔을 손에서부터 놓는 무기 (눈 좌표). 아래팔은 손가락 반대쪽(-f)에서 toward 쪽으로 bend 도까지만 꺾어 손목이
# 자연스럽게 휘고, 팔꿈치에서 위팔은 upper 쪽으로 뻗는다. 어깨는 그 끝에 양쪽 따로 둔다(화면 밖).
# 그 시절 화면처럼 아래팔이 손에서 바로 아래 뒤로 빠져 왼팔은 거의 보이지 않고, 권총 손목이 위로 꺾이지 않는다.
ARMS_FROM_HANDS = {
    "rifle": {
        "R": {"bend": 30, "toward": (0.45, -0.35, -0.82), "upper": (0.55, -0.5, -0.67)},
        # 왼 아래팔은 덮개 밑 손에서 거의 곧장 아래로 떨어져 손 아래 짧은 소매만 보인다.
        # 손바닥이 위라 손목을 손바닥 쪽으로 80도까지 굽힐 수 있다 (손바닥을 위로 한 손목 굽힘)
        # 아래팔이 곧게 서 기둥처럼 보이지 않게 뒤아래(눈 쪽)로 비스듬히 빠진다. 좁은 시야각이라 가까운 쪽이 덜 부푼다
        "L": {"bend": 80, "toward": (-0.35, -0.65, -0.68), "upper": (-0.35, -0.55, -0.75)},
    },
    # 권총: 두 아래팔이 화면 오른쪽 아래 밖에서 들어와 손목 언저리만 보이고, 손목은 55도까지만 아래로 꺾는다 (위로 꺾여 보이지 않게).
    # 2026-10-10 저자 판정('두 팔이 굵은 관처럼 화면 아래 절반을 덮는다') 뒤 바꿈. 그 전 오른팔 (0.3, -0.45, -0.85), 왼팔 (-0.3, ...)
    "pistol": {
        "R": {"bend": 55, "toward": (0.55, -0.5, -0.67), "upper": (0.6, -0.5, -0.62)},
        "L": {"bend": 55, "toward": (0.2, -0.65, -0.73), "upper": (0.15, -0.65, -0.74)},
    },
}
ARMS_FROM_HANDS["sniper"] = ARMS_FROM_HANDS["rifle"]
ARMS_FROM_HANDS["smg"] = ARMS_FROM_HANDS["rifle"]
# 팔꿈치가 향하는 쪽 (눈 좌표, ARMS_FROM_HANDS 에 없는 무기)
POLE = {"R": Vector((0.35, -0.15, -0.92)), "L": Vector((-0.45, 0.0, -0.89))}
# 한 손 무기일 때 쉬는 손: 어깨에서 이만큼 (화면 아래 밖)
IDLE_HAND = {"L": Vector((-0.05, 0.2, -0.4))}

FINGERS = ("thumb", "f_index", "f_middle", "f_ring", "f_pinky")


def is_hand_group(name):
    return name.startswith(("hand.", "palm.", "f_", "thumb."))


# ---------------------------------------------------------------- 불러오기와 정리


def load_source():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=project_path(SRC_DIR, "arms_rig.glb"))
    rig = bpy.data.objects["ArmsRig"]
    mesh = bpy.data.objects["ArmsMesh"]
    for o in list(bpy.context.scene.objects):
        if o not in (rig, mesh):
            bpy.data.objects.remove(o)
    rig.animation_data_clear()
    for a in list(bpy.data.actions):
        bpy.data.actions.remove(a)
    # 180도 돌려 +y 를 앞으로, 눈 뼈 머리를 원점으로
    eye = rig.data.bones["camera"].head_local.copy()
    rig.matrix_world = Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Translation(-eye)
    bpy.ops.object.select_all(action="DESELECT")
    for o in (rig, mesh):
        o.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    rig.name = "arms_v1"
    rig.data.name = "arms_v1_rig"
    mesh.name = "arms_v1_mesh"
    mesh.data.name = "arms_v1_mesh"
    add_weapon_bones(rig)
    for pb in rig.pose.bones:
        pb.rotation_mode = "QUATERNION"
    return rig, mesh


WEAPON_BONES = ("w_mag", "w_bolt", "w_trigger", "w_lever", "w_pin")


def add_weapon_bones(rig):
    """무기와 부품의 움직임을 동작에 함께 굽는 보조 뼈. 살에는 붙지 않는다(변형 안 함).
    w_root 의 자세가 눈 좌표의 무기 자리(맨 위 물체), w_<부품> 은 w_root 에 대한 부품의 옮김과 돌림이다.
    쉬는 자세가 원점에서 +y 를 보는 단위 행렬이라, 뼈 행렬이 곧 물체 행렬이다."""
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = rig.data.edit_bones
    root = eb.new("w_root")
    root.head, root.tail, root.roll = (0, 0, 0), (0, 0.05, 0), 0.0
    root.use_deform = False
    for name in WEAPON_BONES:
        b = eb.new(name)
        b.head, b.tail, b.roll = (0, 0, 0), (0, 0.05, 0), 0.0
        b.parent = root
        b.use_deform = False
    bpy.ops.object.mode_set(mode="OBJECT")


# ---------------------------------------------------------------- 팔 늘이기


def lengthen_arms(rig, mesh):
    """위팔과 아래팔을 ARM_STRETCH 배로 늘인다. 뼈는 편집 모드에서, 정점은 붙은 뼈의 무게만큼 같이 옮긴다."""
    bones = rig.data.bones
    disp = {}  # 무리 이름 -> 정점 자리 -> 옮길 양
    for side in ("R", "L"):
        up, fo = bones[f"upper_arm.{side}"], bones[f"forearm.{side}"]
        d1 = (up.tail_local - up.head_local) * (ARM_STRETCH["upper_arm"] - 1)
        d2 = (fo.tail_local - fo.head_local) * (ARM_STRETCH["forearm"] - 1)
        uh, ut, fh, ft = up.head_local.copy(), up.tail_local.copy(), fo.head_local.copy(), fo.tail_local.copy()

        def along(co, h, t):
            v = t - h
            return max(0.0, min(1.0, (co - h).dot(v) / v.length_squared))

        disp[up.name] = lambda co, d1=d1, uh=uh, ut=ut: d1 * along(co, uh, ut)
        disp[fo.name] = lambda co, d1=d1, d2=d2, fh=fh, ft=ft: d1 + d2 * along(co, fh, ft)
        for b in bones[f"hand.{side}"].children_recursive + [bones[f"hand.{side}"]]:
            disp[b.name] = lambda co, d=d1 + d2: d
        disp[f"_bones_{side}"] = (up.name, fo.name, d1, d2)
    # 정점
    groups = {g.index: g.name for g in mesh.vertex_groups}
    for v in mesh.data.vertices:
        total, move = 0.0, Vector()
        for g in v.groups:
            total += g.weight
            fn = disp.get(groups[g.group])
            if fn:
                move += fn(v.co) * g.weight
        if total > 0:
            v.co += move / total
    # 뼈
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = rig.data.edit_bones
    for side in ("R", "L"):
        up_name, fo_name, d1, d2 = disp[f"_bones_{side}"]
        hand_names = [b.name for b in eb[f"hand.{side}"].children_recursive] + [f"hand.{side}"]
        for n in hand_names:
            eb[n].head += d1 + d2
            eb[n].tail += d1 + d2
        eb[fo_name].tail += d1 + d2
        eb[fo_name].head += d1
        eb[up_name].tail += d1
    bpy.ops.object.mode_set(mode="OBJECT")
    return {s: round(bones[f"upper_arm.{s}"].length + bones[f"forearm.{s}"].length, 3) for s in ("R", "L")}


# ---------------------------------------------------------------- 텍스처: 장갑과 군복


def sleeve_boundary_v(mesh):
    """팔 띠(손이 아닌 면)의 UV 가 차지하는 v 의 위 끝. 이보다 아래가 소매, 위가 손이다."""
    me = mesh.data
    groups = {g.index: g.name for g in mesh.vertex_groups}
    hand_w = [sum(g.weight for g in v.groups if is_hand_group(groups[g.group])) for v in me.vertices]
    uv = me.uv_layers.active.data
    top = 0.0
    for poly in me.polygons:
        if all(hand_w[me.loops[i].vertex_index] < 0.01 for i in poly.loop_indices):
            top = max(top, max(uv[i].uv.y for i in poly.loop_indices))
    return top


def blur(a, r):
    """가로세로 (2r+1) 칸 평균 (가장자리는 이어 붙인다)"""
    for axis in (0, 1):
        pad = np.concatenate([a.take(range(-r, 0), axis=axis), a, a.take(range(r), axis=axis)], axis=axis)
        c = np.cumsum(pad, axis=axis)
        c = np.concatenate([np.zeros_like(c.take([0], axis=axis)), c], axis=axis)
        n = a.shape[axis]
        a = (c.take(range(2 * r + 1, 2 * r + 1 + n), axis=axis) - c.take(range(0, n), axis=axis)) / (2 * r + 1)
    return a


def make_texture(mesh):
    size = 512
    # 파일에 적힌 값(sRGB) 그대로 다루려고 읽고 쓸 때 모두 Non-Color 로 둔다.
    # sRGB 로 두면 Blender 가 읽을 때는 선형으로 바꿔 주고 쓸 때는 그대로 써서 밝기가 어긋난다 (2026-10-10 확인).
    src = bpy.data.images.load(project_path(SRC_DIR, "arms_gloves_01.png"))
    src.colorspace_settings.name = "Non-Color"
    px = np.empty(size * size * 4, dtype=np.float32)
    src.pixels.foreach_get(px)
    bpy.data.images.remove(src)
    px = px.reshape(size, size, 4)  # 아래 줄부터
    rgb = px[..., :3]
    lum = rgb @ np.array([0.3, 0.59, 0.11], dtype=np.float32)
    rng = np.random.default_rng(20261010)
    out = np.zeros_like(px)
    out[..., 3] = 1.0
    boundary = int(round(sleeve_boundary_v(mesh) * size)) + 2

    # 손: 맨살(빨강이 파랑보다 꽤 큰 곳)을 검은 가죽으로. 원래 장갑은 그대로. 명암은 원본에서 가져온다.
    skin = np.clip(((rgb[..., 0] - rgb[..., 2]) - 0.03) / 0.06, 0.0, 1.0)[..., None]
    leather = (0.16 + (lum[..., None] - 0.6) * 0.45 + rng.normal(0, 0.008, (size, size, 1))) * np.array([1.0, 0.97, 0.94])
    glove = 0.1 + rgb * 0.9  # 원래 장갑의 검은 가죽도 명암이 보이게 조금 밝힌다
    hand = glove * (1 - skin) + np.clip(leather, 0.04, 0.32) * skin
    # 소매: 국방색 천. 원본 팔의 근육 명암을 주름처럼 약하게, 실 무늬와 얼룩을 더한다.
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    weave = 0.012 * np.sin(xx * math.pi / 1.5) * np.sin(yy * math.pi / 1.5)
    blotch = blur(np.kron(rng.normal(0, 1, (size // 16, size // 16)), np.ones((16, 16))), 24)
    blotch = (blotch - blotch.mean()) / (blotch.std() + 1e-6) * 0.015
    fabric = np.array([0.30, 0.32, 0.21], dtype=np.float32) * (1 + (lum[..., None] - lum[:boundary].mean()) * 0.9)
    fabric = fabric + (weave + blotch)[..., None] + rng.normal(0, 0.01, (size, size, 1))
    # 띠의 위아래 가장자리 근처에 박음질 줄
    for row in (6, boundary - 8):
        fabric[row:row + 2] *= 0.7
    out[..., :3] = np.where((yy < boundary)[..., None], np.clip(fabric, 0, 1), np.clip(hand, 0, 1))

    img = bpy.data.images.new("arms_soldier_512", size, size, alpha=False)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(out.ravel())
    img.filepath_raw = TEX_OUT
    img.file_format = "JPEG"
    bpy.context.scene.render.image_settings.quality = 88
    img.save()
    bpy.data.images.remove(img)
    img = bpy.data.images.load(TEX_OUT)
    img.name = "arms_soldier_512"

    mat = mesh.data.materials[0]
    mat.name = "arms_soldier"
    nt = mat.node_tree
    for n in nt.nodes:
        if n.type == "TEX_IMAGE":
            n.image = img
        if n.type == "BSDF_PRINCIPLED":
            n.inputs["Roughness"].default_value = 0.85
            n.inputs["Metallic"].default_value = 0.0
    return boundary / size


# ---------------------------------------------------------------- 소매 두께와 끝단


def inflate_sleeves(mesh):
    me = mesh.data
    groups = {g.index: g.name for g in mesh.vertex_groups}
    moved = 0
    for v in me.vertices:
        hand_w = sum(g.weight for g in v.groups if is_hand_group(groups[g.group]))
        k = max(0.0, min(1.0, 1.0 - hand_w * 4))
        if k > 0:
            v.co += v.normal * SLEEVE_THICKNESS * k
            moved += 1
    return moved


def add_cuffs(rig, mesh, v_sleeve):
    """손목 소매 끝단: 아래팔 뼈 88~93% 자리에 아래팔보다 조금 굵은 고리. 아래팔 뼈에 붙는다."""
    me = mesh.data
    bm = bmesh.new()
    bm.from_mesh(me)
    deform = bm.verts.layers.deform.verify()
    uv = bm.loops.layers.uv.active
    groups = {g.name: g.index for g in mesh.vertex_groups}
    added = 0
    new_faces = []
    for side in ("R", "L"):
        bone = rig.data.bones[f"forearm.{side}"]
        e, w = bone.head_local, bone.tail_local
        axis = (w - e).normalized()
        # 그 자리의 팔 굵기
        radius = 0.0
        for v in me.vertices:
            t = (v.co - e).dot(axis) / (w - e).length
            if 0.82 < t < 0.95:
                radius = max(radius, ((v.co - e) - axis * (v.co - e).dot(axis)).length)
        r_out, r_in = radius + 0.004, radius - 0.002
        side_vec = axis.orthogonal().normalized()
        up_vec = axis.cross(side_vec)
        seg = 10
        rings = []
        for t, r in ((0.87, r_out), (0.93, r_out), (0.93, r_in), (0.87, r_in)):
            c = e + (w - e) * t
            ring = []
            for i in range(seg):
                a = 2 * math.pi * i / seg
                vert = bm.verts.new(c + (side_vec * math.cos(a) + up_vec * math.sin(a)) * r)
                vert[deform][groups[f"forearm.{side}"]] = 1.0
                ring.append(vert)
            rings.append(ring)
        for k in range(4):
            a_ring, b_ring = rings[k], rings[(k + 1) % 4]
            for i in range(seg):
                j = (i + 1) % seg
                f = bm.faces.new((a_ring[i], a_ring[j], b_ring[j], b_ring[i]))
                new_faces.append(f)
                for li, loop in enumerate(f.loops):
                    # 소매 천 가운데쯤의 UV
                    loop[uv].uv = (0.3 + 0.02 * ((i + (li in (1, 2))) % seg), v_sleeve * (0.4 + 0.1 * (li in (2, 3))))
                added += 1
    bmesh.ops.recalc_face_normals(bm, faces=new_faces)
    bm.to_mesh(me)
    bm.free()
    return added * 2


# ---------------------------------------------------------------- 손의 기준 틀 (쉬는 자세)


def hand_rest_frames(rig, mesh, v_sleeve):
    """손마다: 손목 W, 손바닥 겉면 가운데 S, 손바닥이 보는 쪽 n, 손가락 쪽 f, 새끼에서 집게 쪽 r (쉬는 자세)"""
    me = mesh.data
    groups = {g.index: g.name for g in mesh.vertex_groups}
    uvs = {}
    for poly in me.polygons:
        for li in poly.loop_indices:
            uvs.setdefault(me.loops[li].vertex_index, []).append(me.uv_layers.active.data[li].uv.copy())
    frames = {}
    for side in ("R", "L"):
        bones = rig.data.bones
        W = bones[f"hand.{side}"].head_local.copy()
        K = bones[f"f_middle.01.{side}"].head_local.copy()
        r = (bones[f"f_index.01.{side}"].head_local - bones[f"f_pinky.01.{side}"].head_local).normalized()
        f = (K - W).normalized()
        # 손바닥: 텍스처의 오른쪽 섬(손금이 있는 쪽)에 놓인, 이 손의 손바닥 뼈 정점
        pts, idx, nrm = [], [], Vector()
        for v in me.vertices:
            names = {groups[g.group]: g.weight for g in v.groups}
            if sum(w for n, w in names.items() if n.startswith("palm.") and n.endswith(side)) < 0.5:
                continue
            us = uvs.get(v.index, [])
            if not us or min(u.x for u in us) < 0.5 or min(u.y for u in us) < v_sleeve:
                continue
            pts.append(v.co.copy())
            idx.append(v.index)
            nrm += v.normal
        S = sum(pts, Vector()) / len(pts)
        n = (nrm - f * nrm.dot(f)).normalized()
        frames[side] = {"W": W, "S": S, "f": f, "n": n, "r": r, "palm_count": len(pts), "palm_idx": idx}
    return frames


def basis(f, n, r_sign_vec):
    """f 를 첫 축, n 을 f 에 직교하게 다듬어 둘째 축, 셋째 축은 f × n (r 쪽 부호 확인)"""
    f = f.normalized()
    n = (n - f * n.dot(f)).normalized()
    third = f.cross(n)
    if third.dot(r_sign_vec) < 0:
        third = -third
    return Matrix((f, n, third)).transposed()


# ---------------------------------------------------------------- 자세 잡기


def reset_pose(rig):
    for pb in rig.pose.bones:
        pb.location = (0, 0, 0)
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.scale = (1, 1, 1)
    bpy.context.view_layer.update()


def place_weapon(weapon_id):
    """무기 glb 를 불러와 눈 좌표의 1인칭 자리에 둔다. 돌려주는 것: 맨 위 물체, 불러온 물체들"""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=project_path("assets", f"{weapon_id}_v1.glb"))
    objs = [o for o in bpy.data.objects if o not in before]
    root = bpy.data.objects[f"{weapon_id}_v1"]
    vx, vy, vz = root["viewOffset"]
    tilt = math.radians(root.get("viewTilt", 0.0))
    yaw = math.radians(root.get("viewYaw", 0.0))
    roll = math.radians(root.get("viewRoll", 0.0))
    # 게임(main.js)과 같은 순서: roll(앞뒤 축), tilt(x 축), yaw(위 축). three.js 에서는 Euler(tilt, yaw, -roll, "YXZ")
    root.matrix_world = (Matrix.Translation((vx, -vz, vy)) @ Matrix.Rotation(yaw, 4, "Z") @ Matrix.Rotation(tilt, 4, "X")
                         @ Matrix.Rotation(roll, 4, "Y"))
    bpy.context.view_layer.update()
    return root, objs


def world_bvh(objs, extra=None):
    deps = bpy.context.evaluated_depsgraph_get()
    verts, polys = [], []
    for o in objs:
        if o.type != "MESH":
            continue
        ev = o.evaluated_get(deps)
        m = ev.to_mesh()
        base = len(verts)
        verts += [o.matrix_world @ v.co for v in m.vertices]
        polys += [[base + i for i in p.vertices] for p in m.polygons]
        ev.to_mesh_clear()
    if extra:
        base = len(verts)
        verts += extra[0]
        polys += [[base + i for i in p] for p in extra[1]]
    return BVHTree.FromPolygons(verts, polys)


def root_matrix(rig, yaw_deg, oy):
    """뿌리 뼈: 머리를 축으로 yaw 만큼 돌리고(음수면 왼어깨가 앞으로) 앞으로 oy, 아래로 SHOULDER_DROP 옮긴다"""
    rest = rig.data.bones["root"].matrix_local
    h = rest.translation
    return Matrix.Translation(Vector((0, oy, SHOULDER_DROP)) + h) @ Matrix.Rotation(math.radians(yaw_deg), 4, "Z") @ Matrix.Translation(-h) @ rest


def solve_root(rig, wrists):
    """손마다 어깨에서 손목까지가 REACH 안에 들고 0.78 에 가장 가깝게 하는 (yaw, oy). 못 찾으면 가장 덜 어긋난 것."""
    bones = rig.data.bones
    best = None
    for yaw in (range(-50, 1, 2) if len(wrists) > 1 else (0,)):  # 한 손 무기는 상체를 돌리지 않는다
        for k in range(0, 26):
            oy = k * 0.01
            m = root_matrix(rig, yaw, oy) @ bones["root"].matrix_local.inverted()
            score, worst = 0.0, 0.0
            for side, W in wrists.items():
                A = m @ bones[f"upper_arm.{side}"].head_local
                L = bones[f"upper_arm.{side}"].length + bones[f"forearm.{side}"].length
                r = (W - A).length / L
                score += (r - 0.78) ** 2
                worst = max(worst, max(0.0, r - REACH[1], REACH[0] - r))
            key = (worst > 0, worst, score + 0.00002 * abs(yaw))
            if best is None or key < best[0]:
                best = (key, yaw, oy)
    return best[1], best[2]


def set_bone_world(rig, name, matrix):
    rig.pose.bones[name].matrix = matrix
    bpy.context.view_layer.update()


def bone_frame(y_axis, x_hint):
    y = y_axis.normalized()
    x = (x_hint - y * x_hint.dot(y)).normalized()
    z = x.cross(y)
    return Matrix((x, y, z)).transposed()


def rotate_towards(v, target, max_deg):
    """v 를 target 쪽으로 max_deg 도까지만 돌린다"""
    v, target = v.normalized(), target.normalized()
    ang = v.angle(target)
    if ang <= math.radians(max_deg):
        return target
    axis = v.cross(target).normalized()
    return (Matrix.Rotation(math.radians(max_deg), 3, axis) @ v).normalized()


def place_shoulder(rig, side, A):
    """위팔 머리가 A 에 오게 어깨 뼈를 옮긴다 (돌리지 않고). 어깨 살이 위팔과 떨어지지 않는다."""
    rest_head = rig.data.bones[f"upper_arm.{side}"].head_local
    sh = rig.data.bones[f"shoulder.{side}"]
    set_bone_world(rig, sh.name, Matrix.Translation(A - rest_head) @ rig.pose.bones[sh.name].matrix)


def solve_arm(rig, side, W, hand_rot, pole=None):
    """두 뼈 IK 를 직접 푼다: 어깨 A, 손목 W, 팔꿈치는 pole(없으면 POLE) 쪽. 위팔, 아래팔, 손 뼈의 자세를 정한다."""
    bones = rig.data.bones
    up, fo = bones[f"upper_arm.{side}"], bones[f"forearm.{side}"]
    A = rig.pose.bones[f"upper_arm.{side}"].head.copy()
    L1, L2 = up.length, fo.length
    d = W - A
    D = min(d.length, (L1 + L2) * 0.999)
    u = d.normalized()
    cos_a = (L1 * L1 + D * D - L2 * L2) / (2 * L1 * D)
    sin_a = math.sqrt(max(0.0, 1 - cos_a * cos_a))
    q = POLE[side] if pole is None else pole
    v = (q - u * q.dot(u)).normalized()
    E = A + (u * cos_a + v * sin_a) * L1
    # 위팔: 쉬는 자세의 x 축을 최소 회전으로 옮긴 것을 힌트로
    rest_up = up.matrix_local.to_3x3()
    rot = rest_up.col[1].rotation_difference((E - A).normalized()).to_matrix()
    set_bone_world(rig, up.name, Matrix.Translation(A) @ bone_frame(E - A, rot @ rest_up.col[0]).to_4x4())
    # 아래팔: 손을 따라 비틀리게 (손의 쉬는 x 축을 손과 함께 돌린 것을 힌트로)
    rest_fo = fo.matrix_local.to_3x3()
    rest_hand = bones[f"hand.{side}"].matrix_local.to_3x3()
    hint = hand_rot @ rest_hand.inverted() @ rest_fo.col[0]
    set_bone_world(rig, fo.name, Matrix.Translation(E) @ bone_frame(W - E, hint).to_4x4())
    set_bone_world(rig, f"hand.{side}", Matrix.Translation(W) @ hand_rot.to_4x4())
    # 팔꿈치가 화면 안에 보이는지: 눈 앞(y>0)이고 아래로 시야각 반보다 덜 내려갔으면 보인다
    below = math.degrees(math.atan2(-E.z, E.y)) if E.y > 0 else 90.0
    # 손목 꺾임: 아래팔이 뻗는 쪽(팔꿈치→손목)과 손이 뻗는 쪽(손목→가운뎃손가락 뿌리)의 각도
    knuckle = hand_rot @ rig.data.bones[f"hand.{side}"].matrix_local.to_3x3().inverted() @ (
        rig.data.bones[f"f_middle.01.{side}"].head_local - rig.data.bones[f"hand.{side}"].head_local)
    wrist = math.degrees((W - E).angle(knuckle))
    return {"elbow": [round(c, 3) for c in E], "reach": round(d.length / (L1 + L2), 3),
            "elbow_below_view_deg": round(below - VIEW_FOV / 2, 1), "wrist_bend_deg": round(wrist, 1),
            "arm_on_screen_m": round(on_screen_length([A, E, W]), 3)}


def on_screen_length(points):
    """A→E→W 선 가운데 화면(눈에서 본 시야각 안)에 드는 길이. 가려지는 것은 따지지 않는다."""
    tv = math.tan(math.radians(VIEW_FOV / 2))
    th = tv * 16 / 9
    total = 0.0
    for a, b in zip(points, points[1:]):
        n = 50
        for i in range(n):
            p = a.lerp(b, (i + 0.5) / n)
            if p.y > 0.01 and abs(p.x / p.y) < th and abs(p.z / p.y) < tv:
                total += (b - a).length / n
    return total


def chain(side, finger):
    return [f"{finger}.0{i}.{side}" for i in (1, 2, 3)]


def contact_points(rig, names):
    pts = []
    for n in names:
        pb = rig.pose.bones[n]
        pts += [rig.matrix_world @ ((pb.head + pb.tail) / 2), rig.matrix_world @ pb.tail]
    return pts


RAY_DIRS = (Vector((0.577, 0.577, 0.577)), Vector((-0.6, 0.48, -0.64)), Vector((0.1, -0.7, 0.707)))


def is_inside(bvh, p):
    """p 에서 세 방향으로 광선을 쏘아 겉면을 지나는 횟수가 홀수인 방향이 둘 이상이면 안쪽 (얇은 부품 근처에서도 맞다)"""
    odd = 0
    for d in RAY_DIRS:
        n, origin = 0, p.copy()
        for _ in range(64):
            loc, _, _, _ = bvh.ray_cast(origin, d)
            if loc is None:
                break
            n += 1
            origin = loc + d * 1e-5
        odd += n % 2
    return odd >= 2


def touching(bvh, pts, radius):
    for p in pts:
        loc, normal, _, dist = bvh.find_nearest(p)
        if loc is None:
            continue
        if dist < radius or is_inside(bvh, p):
            return True
    return False


def tip_distance(bvh, rig, name):
    p = rig.matrix_world @ rig.pose.bones[name].tail
    loc, normal, _, dist = bvh.find_nearest(p)
    return dist if (p - loc).dot(normal) >= 0 else -dist


def curl_fingers(rig, side, bvh):
    """마디마다: 끝이 무기에 가까워지는 쪽(손가락은 ±x, 엄지는 ±x, ±z 축)을 고르고, 그 마디가 무기에 닿을 때까지
    3도씩 굽힌다. 처음부터 닿아 있으면 그 마디는 굽히지 않는다."""
    result = {}
    for finger in FINGERS:
        names = chain(side, finger)
        limit = 50 if finger == "thumb" else 95
        joints = []
        for name in names:
            pb = rig.pose.bones[name]
            base_q = pb.rotation_quaternion.copy()
            axes = [Vector((1, 0, 0)), Vector((-1, 0, 0))]
            if finger == "thumb":
                axes += [Vector((0, 0, 1)), Vector((0, 0, -1))]
            best = None
            for axis in axes:
                pb.rotation_quaternion = base_q @ Quaternion(axis, math.radians(6))
                bpy.context.view_layer.update()
                dd = tip_distance(bvh, rig, names[-1])
                if best is None or dd < best[0]:
                    best = (dd, axis)
            angle = 0

            def inside_count():
                return sum(is_inside(bvh, q) for q in contact_points(rig, names[len(joints):]))

            # 처음부터 이 마디나 그 끝 마디가 무기 안에 있으면(쉬는 자세의 엄지가 그렇다), 네 방향 가운데
            # 가장 잘 빠지는 쪽으로 3도씩 돌려 끝까지 꺼낸다 (60도까지)
            if inside_count():
                trial = []
                for axis in (Vector((1, 0, 0)), Vector((-1, 0, 0)), Vector((0, 0, 1)), Vector((0, 0, -1))):
                    pb.rotation_quaternion = base_q @ Quaternion(axis, math.radians(15))
                    bpy.context.view_layer.update()
                    trial.append((inside_count(), axis))
                out_axis = min(trial, key=lambda t: t[0])[1]
                k = 0
                pb.rotation_quaternion = base_q
                bpy.context.view_layer.update()
                while k < 60 and inside_count():
                    k += 3
                    pb.rotation_quaternion = base_q @ Quaternion(out_axis, math.radians(k))
                    bpy.context.view_layer.update()
                joints.append(-k)
                continue
            if angle == 0:
                while angle < limit:
                    pb.rotation_quaternion = base_q @ Quaternion(best[1], math.radians(angle))
                    bpy.context.view_layer.update()
                    if touching(bvh, contact_points(rig, [name]), FINGER_RADIUS):
                        angle = max(0, angle - 3) if angle else 0
                        break
                    angle += 3
            pb.rotation_quaternion = base_q @ Quaternion(best[1], math.radians(angle))
            bpy.context.view_layer.update()
            joints.append(angle)
        touched = touching(bvh, contact_points(rig, names), FINGER_RADIUS + 0.004)
        result[finger] = {"touch": touched, "curl_deg": joints}
    return result


def hand_mesh_check(mesh, side, bvh):
    """손 정점(장갑) 가운데 무기 겉면 안으로 4mm 넘게 들어간 수, 손바닥에서 무기까지 가장 가까운 거리"""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = mesh.evaluated_get(deps)
    m = ev.to_mesh()
    groups = {g.index: g.name for g in mesh.vertex_groups}
    inside, total, palm_min, where, deepest = 0, 0, 1.0, {}, 0.0
    for v, ov in zip(m.vertices, mesh.data.vertices):
        names = {groups[g.group]: g.weight for g in ov.groups}
        hand_w = sum(w for n, w in names.items() if is_hand_group(n) and n.endswith(side))
        if hand_w < 0.5:
            continue
        total += 1
        p = mesh.matrix_world @ v.co
        loc, normal, _, dist = bvh.find_nearest(p)
        depth = dist if is_inside(bvh, p) else -dist
        if depth > 0.004:
            inside += 1
            top = max(names.items(), key=lambda kv: kv[1])[0]
            where[top.split(".")[0]] = where.get(top.split(".")[0], 0) + 1
            deepest = max(deepest, depth)
        if sum(w for n, w in names.items() if n.startswith("palm.") and n.endswith(side)) > 0.5:
            palm_min = min(palm_min, max(0.0, (p - loc).dot(normal)) if depth <= 0 else 0.0)
    ev.to_mesh_clear()
    return {"hand_verts": total, "inside_4mm": inside, "inside_where": where, "deepest_m": round(deepest, 4), "palm_gap_m": round(palm_min, 4)}


def palm_after(mesh, side, frames):
    """자세를 잡은 뒤 손바닥 정점(쉬는 자세에서 고른 것)의 가운데와 평균 법선"""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = mesh.evaluated_get(deps)
    m = ev.to_mesh()
    idx = frames[side]["palm_idx"]
    c = sum((mesh.matrix_world @ m.vertices[i].co for i in idx), Vector()) / len(idx)
    n = sum((m.vertices[i].normal for i in idx), Vector()).normalized()
    ev.to_mesh_clear()
    return c, n


def hand_mesh_polys(mesh, side):
    """한 손(장갑)의 변형된 면 (권총 왼손이 오른손 손가락 위를 감쌀 때 부딪칠 것으로 쓴다)"""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = mesh.evaluated_get(deps)
    m = ev.to_mesh()
    groups = {g.index: g.name for g in mesh.vertex_groups}
    keep = set()
    for ov in mesh.data.vertices:
        if sum(g.weight for g in ov.groups if is_hand_group(groups[g.group]) and groups[g.group].endswith(side)) > 0.5:
            keep.add(ov.index)
    verts = [mesh.matrix_world @ v.co for v in m.vertices]
    polys = [list(p.vertices) for p in m.polygons if all(i in keep for i in p.vertices)]
    ev.to_mesh_clear()
    return verts, polys


def pose_for(rig, mesh, frames, weapon_id):
    reset_pose(rig)
    root, objs = place_weapon(weapon_id)
    R_root = root.matrix_world.to_3x3()
    spec = GRIPS[weapon_id]
    targets = {}
    for side, (p, t) in spec.items():
        S = bpy.data.objects[f"grip_{side.lower()}_{weapon_id}"].matrix_world.translation.copy()
        p = (R_root @ Vector(p)).normalized()
        t = (R_root @ Vector(t)).normalized()
        f = p.cross(t) if side == "R" else t.cross(p)
        fr = frames[side]
        B_rest = basis(fr["f"], fr["n"], fr["r"])
        B_tgt = basis(f, p, t)
        delta = B_tgt @ B_rest.inverted()
        hand_rot = delta @ rig.data.bones[f"hand.{side}"].matrix_local.to_3x3()
        W = S - p * PALM_CLEARANCE - delta @ (fr["S"] - fr["W"])
        targets[side] = (W, hand_rot, S, p)
    d = R_root @ Vector((0, 1, 0))
    aim = {"right_deg": round(math.degrees(math.atan2(d.x, d.y)), 1), "up_deg": round(math.degrees(math.atan2(d.z, math.hypot(d.x, d.y))), 1)}
    info = {"gun_aim": aim, "hands": {}}
    if weapon_id in ARMS_FROM_HANDS:
        # 손에서부터: 아래팔 방향 → 팔꿈치 → 위팔 방향 → 어깨
        info["arms"] = "from_hands"
        for side, (W, hand_rot, S, p) in targets.items():
            a = ARMS_FROM_HANDS[weapon_id][side]
            bones = rig.data.bones
            knuckle_dir = (hand_rot @ bones[f"hand.{side}"].matrix_local.to_3x3().inverted()
                           @ (bones[f"f_middle.01.{side}"].head_local - bones[f"hand.{side}"].head_local)).normalized()
            fore = rotate_towards(-knuckle_dir, Vector(a["toward"]), a["bend"])
            E = W + fore * bones[f"forearm.{side}"].length
            A = E + Vector(a["upper"]).normalized() * bones[f"upper_arm.{side}"].length
            place_shoulder(rig, side, A)
            info["hands"][side] = solve_arm(rig, side, W, hand_rot, pole=E - (A + W) / 2)
    else:
        # 어깨 돌리기와 당기기
        yaw, oy = solve_root(rig, {s: v[0] for s, v in targets.items()})
        set_bone_world(rig, "root", root_matrix(rig, yaw, oy))
        info.update({"arms": "from_shoulders", "shoulder_yaw_deg": yaw, "shoulder_forward_m": round(oy, 3)})
        for side in ("R", "L"):
            if side in targets:
                W, hand_rot = targets[side][:2]
            else:
                A = rig.pose.bones[f"upper_arm.{side}"].head.copy()
                W = A + IDLE_HAND[side]
                hand_rot = rig.data.bones[f"hand.{side}"].matrix_local.to_3x3()
            info["hands"][side] = solve_arm(rig, side, W, hand_rot)
    bvh = world_bvh(objs)
    for side in ("R", "L"):
        if side not in targets:
            continue
        c, n = palm_after(mesh, side, frames)
        S, p = targets[side][2], targets[side][3]
        info["hands"][side]["palm_error_m"] = round((c - S).length, 4)
        info["hands"][side]["palm_facing"] = round(n.dot(p), 3)
        b = bvh
        if weapon_id == "pistol" and side == "L":
            b = world_bvh(objs, hand_mesh_polys(mesh, "R"))
        info["hands"][side]["fingers"] = curl_fingers(rig, side, b)
        info["hands"][side].update(hand_mesh_check(mesh, side, bvh))
        info["hands"][side]["touching"] = sum(v["touch"] for v in info["hands"][side]["fingers"].values())
    return root, objs, info


REST_VALUE = {"location": (0, 0, 0), "rotation_quaternion": (1, 0, 0, 0), "scale": (1, 1, 1)}


def make_linear(act):
    """동작의 모든 열쇠를 직선 보간으로 하고, 처음부터 끝까지 쉬는 자세 값인 칸은 지운다.
    게임(three.js)은 동작에 칸이 없는 뼈를 쉬는 자세로 두므로 모습은 같고, 손 파일이 작아진다 (화풍 기준 1MB).
    (Blender 5 의 층, 띠, 채널 묶음을 따라간다)"""
    for layer in act.layers:
        for strip in layer.strips:
            for cb in strip.channelbags:
                groups = {}
                for fc in cb.fcurves:
                    for kp in fc.keyframe_points:
                        kp.interpolation = "LINEAR"
                    groups.setdefault(fc.data_path, []).append(fc)
                for path, fcs in groups.items():
                    prop = path.rsplit(".", 1)[-1]
                    rest = REST_VALUE.get(prop)
                    if rest and all(abs(kp.co[1] - rest[fc.array_index]) < 1e-6 for fc in fcs for kp in fc.keyframe_points):
                        for fc in fcs:
                            cb.fcurves.remove(fc)


def keyed_paths(name):
    """뼈마다 동작에 적을 값. 손가락과 손바닥 뼈는 돌기만 하고, 크기는 숨김에 쓰는 w_root, w_pin 만 바뀐다.
    바뀌지 않는 값을 적지 않아 손 파일이 화풍 기준(1MB) 안에 든다. 손에 든 자세(hold)는 모든 값을 적는다."""
    if name.startswith(("f_", "thumb.", "palm.")):
        return ("rotation_quaternion",)
    if name in ("w_root", "w_pin"):
        return ("location", "rotation_quaternion", "scale")
    return ("location", "rotation_quaternion")


def bake(rig, weapon_id):
    act = bpy.data.actions.new(f"hold_{weapon_id}")
    rig.animation_data_create()
    rig.animation_data.action = act
    for pb in rig.pose.bones:
        for path in ("location", "rotation_quaternion", "scale"):
            pb.keyframe_insert(path, frame=1)
    make_linear(act)
    act.use_fake_user = True
    rig.animation_data.action = None
    return act


# ---------------------------------------------------------------- 동작 (blender/arms_actions.py 의 열쇠 자세)

import importlib.util as _ilu  # noqa: E402

_spec = _ilu.spec_from_file_location("arms_actions", project_path("blender", "arms_actions.py"))
ACT = _ilu.module_from_spec(_spec)
_spec.loader.exec_module(ACT)

# 손이 잡는 곳마다 손바닥 가운데 자리와 방향 (부품 물체 좌표): (부품 이름 앞부분, 손바닥 점, p, t)
MODE_FRAMES = {
    "rifle": {"L": {"mag": ("magazine", (-0.017, 0.01, -0.08), (1, 0, 0), (0, 0, 1)),
                    "bolt": ("bolt", (-0.03, 0.0, 0.03), (0, 0, -1), (0, -1, 0))}},
    "sniper": {"L": {"mag": ("magazine", (-0.019, 0.0, -0.025), (1, 0, 0), (0, 0, 1))},
               "R": {"bolt": ("bolt", (0.085, -0.004, -0.026), (-1, 0, 0), (0, 0, 1))}},
    # 기관단총: 소총과 같은 자리 규칙 (탄창은 곧고 길어 손바닥이 탄창 위끝에서 9cm 아래)
    "smg": {"L": {"mag": ("magazine", (-0.016, 0.0, -0.09), (1, 0, 0), (0, 0, 1)),
                  "bolt": ("bolt", (-0.03, 0.0, 0.03), (0, 0, -1), (0, -1, 0))}},
    "pistol": {"L": {"mag": ("magazine", (-0.017, -0.015, -0.05), (1, 0, 0), (0, 0, 1)),
                     "bolt": ("bolt", (0.0, -0.08, 0.03), (0, 0, -1), (0, -1, 0))}},
}
for _g in ("frag", "flash", "smoke"):
    MODE_FRAMES[_g] = {"L": {"pin": ("pin", (0.05, 0.0, 0.0), (-1, 0, 0), (0, 0, 1))}}
# 손에서부터 팔을 놓을 때 왼손이 쉬는 자리 (눈 좌표, 화면 아래 밖)
REST_EYE = {"L": Vector((-0.2, 0.3, -0.55)), "R": Vector((0.3, 0.25, -0.55))}
# 잡는 곳마다 따로 둔 팔 방향 (손에서부터 놓을 때). 노리쇠를 잡는 왼팔은 덮개용 방향(아래 뒤)으로 두면 아래팔이
# 눈 앞으로 와 화면을 덮으므로, 왼쪽 아래에서 들어온다. 없는 곳은 무기의 ARMS_FROM_HANDS 를 쓴다.
ARM_BY_MODE = {
    ("L", "bolt"): {"bend": 45, "toward": (-0.75, -0.25, -0.6), "upper": (-0.4, -0.5, -0.75)},
    ("R", "bolt"): {"bend": 45, "toward": (0.6, -0.35, -0.72), "upper": (0.5, -0.5, -0.7)},
}
# 수류탄 왼손은 안전핀을 뽑으러 오른쪽까지 오므로 손에서부터 팔을 놓는다 (어깨는 화면 밖)
GRENADE_LEFT_ARM = {"bend": 70, "toward": (-0.3, -0.5, -0.8), "upper": (-0.35, -0.55, -0.75)}
HIDDEN = 1e-4  # 숨긴 물건의 뼈 크기 (게임은 0.5 보다 작으면 숨긴다)


def to_blender(v3):
    """three.js 좌표 (x, y 위, z 뒤) -> Blender (x, -z, y)"""
    x, y, z = v3
    return Vector((x, -z, y))


class WeaponPose:
    """불러온 무기를 열쇠 자세 값대로 놓는다. 무기 자리와 부품의 옮김, 돌림을 보조 뼈 값으로도 돌려준다."""

    def __init__(self, weapon_id, root, objs):
        self.id = weapon_id
        self.root = root
        self.hold = root.matrix_world.copy()
        self.parts = {}
        for o in objs:
            for key in ("magazine", "bolt", "trigger", "lever", "pin"):
                if o.name.startswith(key + "_"):
                    o.rotation_mode = "QUATERNION"
                    self.parts[key] = {"obj": o, "loc": o.location.copy(),
                                       "travel": to_blender(o["travel"]) if "travel" in o else Vector(),
                                       "turn": math.radians(o.get("turn", 0.0))}

    def part_delta(self, key, v):
        """부품 key 를 값 v 만큼 움직인 (옮김, 돌림)"""
        p = self.parts[key]
        if key in ("trigger", "lever"):
            return Vector(), Quaternion(Vector((1, 0, 0)), p["turn"] * v)
        if key == "bolt" and self.id == "sniper":
            turn = Quaternion(Vector((0, 1, 0)), p["turn"] * min(v, 1.0))
            return p["travel"] * max(0.0, v - 1.0), turn
        return p["travel"] * v, Quaternion()

    def apply(self, s):
        """열쇠 자세 표본 s 대로 무기와 부품을 놓는다"""
        rx, ry, rz = (math.radians(a) for a in s["rot"])
        extra = Matrix.Rotation(rz, 4, "Z") @ Matrix.Rotation(rx, 4, "X") @ Matrix.Rotation(ry, 4, "Y")
        self.matrix = Matrix.Translation(Vector(s["pos"])) @ self.hold @ extra
        self.root.matrix_world = self.matrix
        self.deltas = {}
        for key, p in self.parts.items():
            value = {"magazine": s["mag"], "bolt": s["bolt"], "trigger": s["trigger"], "lever": s["lever"], "pin": s["pin"]}[key]
            d, q = self.part_delta(key, value)
            p["obj"].location = p["loc"] + d
            p["obj"].rotation_quaternion = q
            self.deltas[key] = (d, q)
        self.hidden = s["hide"]
        self.pin_hidden = s["pin_hide"]
        bpy.context.view_layer.update()

    def set_bones(self, rig):
        scale = HIDDEN if self.hidden else 1.0
        set_bone_world(rig, "w_root", self.matrix @ Matrix.Scale(scale, 4))
        names = {"magazine": "w_mag", "bolt": "w_bolt", "trigger": "w_trigger", "lever": "w_lever", "pin": "w_pin"}
        for key, (d, q) in self.deltas.items():
            pb = rig.pose.bones[names[key]]
            pb.location = d
            pb.rotation_quaternion = q
            pb.scale = (HIDDEN,) * 3 if (key == "pin" and self.pin_hidden) else (1, 1, 1)
        bpy.context.view_layer.update()


def wrist_for(rig, frames, side, S, p, t):
    """손바닥 가운데 S, 손바닥이 보는 쪽 p, 새끼에서 집게 쪽 t 에 맞는 손목 자리와 손 뼈 회전"""
    p, t = p.normalized(), t.normalized()
    f = p.cross(t) if side == "R" else t.cross(p)
    fr = frames[side]
    delta = basis(f, p, t) @ basis(fr["f"], fr["n"], fr["r"]).inverted()
    hand_rot = delta @ rig.data.bones[f"hand.{side}"].matrix_local.to_3x3()
    return S - p * PALM_CLEARANCE - delta @ (fr["S"] - fr["W"]), hand_rot


class ActionBaker:
    """한 무기의 동작을 굽는다. pose_for 로 손에 든 자세를 잡은 뒤에 만든다 (그 무기 물체를 그대로 쓴다)."""

    def __init__(self, rig, mesh, frames, weapon_id, root, objs):
        self.rig, self.mesh, self.frames, self.id, self.objs = rig, mesh, frames, weapon_id, objs
        self.wp = WeaponPose(weapon_id, root, objs)
        self.from_hands = weapon_id in ARMS_FROM_HANDS
        self.root_matrix = rig.pose.bones["root"].matrix.copy()
        self.rest = {}
        for side in ("R", "L"):
            hb = rig.pose.bones[f"hand.{side}"]
            self.rest[side] = (hb.head.copy(), hb.matrix.to_3x3())

    def arm_mode(self, side, mode="grip"):
        if (side, mode) in ARM_BY_MODE and (self.from_hands or self.id in ("frag", "flash", "smoke") and side == "L"):
            return ARM_BY_MODE[(side, mode)]
        if self.from_hands:
            return ARMS_FROM_HANDS[self.id][side]
        if side == "L" and self.id in ("frag", "flash", "smoke"):
            return GRENADE_LEFT_ARM
        return None  # 어깨에서 (손에 든 자세의 뿌리 뼈 그대로)

    def target(self, side, mode):
        R_root = self.wp.matrix.to_3x3()
        if mode == "rest":
            if self.from_hands:
                return REST_EYE[side].copy(), self.rig.data.bones[f"hand.{side}"].matrix_local.to_3x3()
            return self.rest[side]
        if mode == "grip":
            p, t = GRIPS[self.id][side]
            S = bpy.data.objects[f"grip_{side.lower()}_{self.id}"].matrix_world.translation.copy()
            return wrist_for(self.rig, self.frames, side, S, R_root @ Vector(p), R_root @ Vector(t))
        part, palm, p, t = MODE_FRAMES[self.id][side][mode]
        obj = self.wp.parts[part]["obj"]
        M = obj.matrix_world
        Rm = M.to_3x3().normalized()
        return wrist_for(self.rig, self.frames, side, M @ Vector(palm), Rm @ Vector(p), Rm @ Vector(t))

    def pose_arms(self, s):
        """표본 s 의 무기 자세에서 두 팔을 놓는다 (손가락은 쉬는 자세)"""
        rig = self.rig
        reset_pose(rig)
        if not self.from_hands:
            set_bone_world(rig, "root", self.root_matrix)
        self.wp.apply(s)
        for side in ("R", "L"):
            Wa, ra = self.target(side, s["a"][side])
            Wb, rb = self.target(side, s["b"][side])
            e = s["e"] if s["a"][side] != s["b"][side] else 0.0
            W = Wa.lerp(Wb, e)
            hand_rot = ra.to_quaternion().slerp(rb.to_quaternion(), e).to_matrix()
            a, b = self.arm_mode(side, s["a"][side]), self.arm_mode(side, s["b"][side])
            if a is not None and b is not None and a is not b:
                # 잡는 곳이 바뀌는 동안 팔 방향도 섞는다 (팔꿈치가 튀지 않게)
                mix = lambda x, y: tuple(p + (q - p) * e for p, q in zip(x, y))  # noqa: E731
                a = {"bend": a["bend"] + (b["bend"] - a["bend"]) * e, "toward": mix(a["toward"], b["toward"]), "upper": mix(a["upper"], b["upper"])}
            if a is not None:
                bones = rig.data.bones
                knuckle = (hand_rot @ bones[f"hand.{side}"].matrix_local.to_3x3().inverted()
                           @ (bones[f"f_middle.01.{side}"].head_local - bones[f"hand.{side}"].head_local)).normalized()
                fore = rotate_towards(-knuckle, Vector(a["toward"]), a["bend"])
                E = W + fore * bones[f"forearm.{side}"].length
                A = E + Vector(a["upper"]).normalized() * bones[f"upper_arm.{side}"].length
                place_shoulder(rig, side, A)
                solve_arm(rig, side, W, hand_rot, pole=E - (A + W) / 2)
            else:
                solve_arm(rig, side, W, hand_rot)

    def finger_bones(self, side):
        return [n for f in FINGERS for n in chain(side, f)]

    def key_curls(self, keys):
        """열쇠 자세마다 그 자세에서 손가락을 무기에 닿을 때까지 굽힌 회전"""
        out = []
        for k in keys:
            s = ACT.sample(keys, k["t"])
            s["a"] = s["b"] = k
            self.pose_arms(s)
            curls = {}
            for side in ("R", "L"):
                if k[side] == "rest":
                    curls[side] = {n: Quaternion() for n in self.finger_bones(side)}
                    continue
                objs = self.objs
                extra = hand_mesh_polys(self.mesh, "R") if (self.id == "pistol" and side == "L") else None
                curl_fingers(self.rig, side, world_bvh(objs, extra))
                curls[side] = {n: self.rig.pose.bones[n].rotation_quaternion.copy() for n in self.finger_bones(side)}
            out.append(curls)
        return out

    def bake(self, name, keys, samples):
        rig = self.rig
        keys = ACT.expand(keys, ACT.HOLD_OVERRIDE.get(self.id))
        curls = self.key_curls(keys)
        act = bpy.data.actions.new(f"{name}_{self.id}")
        rig.animation_data_create()
        rig.animation_data.action = act
        for j in range(samples):
            u = j / (samples - 1)
            s = ACT.sample(keys, u)
            self.pose_arms(s)
            ia = next(i for i, k in enumerate(keys) if k is s["a"])
            ib = next(i for i, k in enumerate(keys) if k is s["b"])
            for side in ("R", "L"):
                for n in self.finger_bones(side):
                    rig.pose.bones[n].rotation_quaternion = curls[ia][side][n].slerp(curls[ib][side][n], s["e"])
            bpy.context.view_layer.update()
            self.wp.set_bones(rig)
            for pb in rig.pose.bones:
                for path in keyed_paths(pb.name):
                    pb.keyframe_insert(path, frame=j)
        act.use_frame_range = True
        act.frame_start, act.frame_end = 0, samples - 1
        make_linear(act)
        act.use_fake_user = True
        rig.animation_data.action = None
        return {"samples": samples, "keys": len(keys)}


# ---------------------------------------------------------------- 그림


def setup_render():
    scene = bpy.context.scene
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
    world = bpy.data.worlds.new("arms_render_world")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.55, 0.57, 0.6, 1.0)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.0
    scene.world = world
    sun = bpy.data.objects.new("arms_render_sun", bpy.data.lights.new("arms_render_sun", "SUN"))
    sun.data.energy = 4.0
    sun.rotation_euler = Euler((math.radians(50), math.radians(-20), math.radians(30)))
    fill = bpy.data.objects.new("arms_render_fill", bpy.data.lights.new("arms_render_fill", "SUN"))
    fill.data.energy = 2.0
    fill.rotation_euler = Euler((math.radians(-60), 0, math.radians(200)))
    scene.collection.objects.link(fill)
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("arms_render_cam", bpy.data.cameras.new("arms_render_cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    return cam


def render_views(cam, weapon_id, root):
    scene = bpy.context.scene
    files = []
    # 눈: 게임과 같은 세로 시야각, 16:9
    cam.data.type = "PERSP"
    cam.data.sensor_fit = "VERTICAL"
    cam.data.angle = math.radians(VIEW_FOV)
    cam.data.clip_start = 0.01
    cam.location = (0, 0, 0)
    cam.rotation_euler = Euler((math.radians(90), 0, 0))
    scene.render.resolution_x, scene.render.resolution_y = 960, 540
    scene.render.filepath = os.path.join(RENDER_DIR, f"{weapon_id}_eye.png")
    bpy.ops.render.render(write_still=True)
    files.append(os.path.relpath(scene.render.filepath, ROOT))
    # 오른쪽 옆: 쥔 손 가까이
    c = bpy.data.objects[f"grip_r_{weapon_id}"].matrix_world.translation
    cam.data.type = "ORTHO"
    cam.data.sensor_fit = "AUTO"
    cam.data.ortho_scale = 0.6 if weapon_id in ("rifle", "sniper", "smg") else 0.3
    cam.location = c + Vector((1.0, 0.1 if weapon_id in ("rifle", "sniper", "smg") else 0.0, 0.0))
    cam.rotation_euler = Euler((math.radians(90), 0, math.radians(90)))
    scene.render.resolution_x, scene.render.resolution_y = 800, 600
    scene.render.filepath = os.path.join(RENDER_DIR, f"{weapon_id}_side.png")
    bpy.ops.render.render(write_still=True)
    files.append(os.path.relpath(scene.render.filepath, ROOT))
    return files


# ---------------------------------------------------------------- 만들기


def build():
    os.makedirs(RENDER_DIR, exist_ok=True)
    # 짚는 곳마다 열쇠를 넣으므로 그 사이는 직선으로 잇는다 (glTF 에 값만 나가 파일이 작다. 곡선이면 기울기까지 세 배)
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"
    rig, mesh = load_source()
    arm_length = lengthen_arms(rig, mesh)
    v_sleeve = make_texture(mesh)
    inflated = inflate_sleeves(mesh)
    cuff_tris = add_cuffs(rig, mesh, v_sleeve)
    frames = hand_rest_frames(rig, mesh, v_sleeve)
    cam = setup_render()
    result = {"arm_length_m": arm_length, "sleeve_verts": inflated, "cuff_tris": cuff_tris, "palm_verts": {s: f["palm_count"] for s, f in frames.items()},
              "rest_frames": {s: {k: [round(c, 3) for c in v] for k, v in f.items() if k not in ("palm_count", "palm_idx")} for s, f in frames.items()},
              "weapons": {}}
    if os.environ.get("ARMS_ONLY_FRAMES"):
        return result
    anim_sounds = {}
    hold_points = {}
    for weapon_id in WEAPON_IDS:
        root, objs, info = pose_for(rig, mesh, frames, weapon_id)
        baker = ActionBaker(rig, mesh, frames, weapon_id, root, objs)
        # 손에 든 자세: 보조 뼈에 무기 자리를 적는다 (수류탄은 안전핀을 뽑은 채)
        hold_sample = ACT.sample(ACT.expand([{"t": 0}], ACT.HOLD_OVERRIDE.get(weapon_id)), 0.0)
        baker.wp.apply(hold_sample)
        baker.wp.set_bones(rig)
        bake(rig, weapon_id)
        # 게임이 무기를 손과 같은 자리에 놓는지 대 볼 점 (눈 좌표, three.js 축)
        three_of = lambda v: [round(v.x, 4), round(v.z, 4), round(-v.y, 4)]  # noqa: E731
        hold_points[weapon_id] = {o.name: three_of(o.matrix_world.translation)
                                  for o in objs if o.name.startswith(("grip_r_", "grip_l_", "muzzle_", "tip_"))}
        info["renders"] = render_views(cam, weapon_id, root)
        info["actions"] = {}
        for name, (keys, samples, cues) in ACT.ACTIONS[weapon_id].items():
            info["actions"][name] = baker.bake(name, keys, samples)
            anim_sounds[f"{name}_{weapon_id}"] = cues
        result["weapons"][weapon_id] = info
        for o in objs:
            bpy.data.objects.remove(o)
        for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
            for b in [b for b in coll if b.users == 0 and b.name != "arms_soldier_512"]:
                coll.remove(b)
    failures = []
    for w in ARMS_FROM_HANDS:
        info = result["weapons"][w]
        down, side = -info["gun_aim"]["up_deg"], info["gun_aim"]["right_deg"]
        lo, hi = GUN_VIEW_RULES["aim_down_deg"]
        if not (lo <= down <= hi) or abs(side) > GUN_VIEW_RULES["aim_side_max_deg"]:
            failures.append(f"{w}: 총이 조준점에서 오른쪽 {side}도, 아래 {down}도를 향한다")
        for hand_side, h in info["hands"].items():
            if h["wrist_bend_deg"] > GUN_VIEW_RULES["wrist_max_deg"][hand_side]:
                failures.append(f"{w} {hand_side}: 손목이 {h['wrist_bend_deg']}도 꺾였다")
    for w, info in result["weapons"].items():
        for side, h in info["hands"].items():
            if "fingers" not in h:
                continue
            if h["palm_gap_m"] > GRIP_RULES["palm_gap_max_m"]:
                failures.append(f"{w} {side}: 손바닥이 {h['palm_gap_m']}m 떠 있다")
            if h["inside_4mm"] > GRIP_RULES["inside_ratio_max"] * h["hand_verts"]:
                failures.append(f"{w} {side}: 장갑 정점 {h['inside_4mm']}/{h['hand_verts']} 가 4mm 넘게 파묻혔다")
            if h["touching"] < GRIP_RULES["touching_min"]:
                failures.append(f"{w} {side}: 무기에 닿은 손가락이 {h['touching']} 개뿐이다")
    if failures:
        print("arms_v1:", json.dumps(result, ensure_ascii=False))  # 무엇이 어긋났는지 숫자로 보이게 먼저 찍는다
        raise RuntimeError("쥔 자세 기준을 어겼다:\n" + "\n".join(failures))
    result["grip_rules"] = GRIP_RULES
    result["gun_view_rules"] = GUN_VIEW_RULES
    reset_pose(rig)
    for o in (cam, bpy.data.objects["arms_render_sun"], bpy.data.objects["arms_render_fill"]):
        bpy.data.objects.remove(o)

    # 내보내기: 뼈대와 메시, 무기마다 동작들
    bpy.ops.object.select_all(action="DESELECT")
    for o in (rig, mesh):
        o.select_set(True)
    bpy.context.view_layer.objects.active = rig
    rig["hodl_kind"] = "arms"
    rig["eye"] = "origin"
    rig["forward"] = "+y in Blender, -z in three.js"
    rig["poses"] = [f"hold_{w}" for w in WEAPON_IDS]
    rig["actions"] = {w: sorted(ACT.ACTIONS[w]) for w in WEAPON_IDS}
    rig["anim_sounds"] = anim_sounds
    rig["hold_points"] = hold_points
    bpy.ops.export_scene.gltf(
        filepath=GLB_OUT, export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
        export_extras=True, export_cameras=False, export_lights=False, export_image_format="AUTO",
        export_animations=True, export_animation_mode="ACTIONS", export_skins=True,
        export_force_sampling=False, export_frame_range=False, export_optimize_animation_size=True,
    )
    bpy.context.preferences.filepaths.save_version = 0  # 덮어쓸 때 .blend1 백업을 남기지 않는다
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_OUT, compress=True, relative_remap=True)
    mesh.data.calc_loop_triangles()
    result["triangles"] = len(mesh.data.loop_triangles)
    result["glb_bytes"] = os.path.getsize(GLB_OUT)
    return result


if __name__ == "__main__":
    print("arms_v1:", json.dumps(build(), ensure_ascii=False))
