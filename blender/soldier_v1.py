"""두 팀 군인 v1: Quaternius Universal Base Characters(CC0) 의 남자 몸을 두 팀 군인으로 고쳐 만든다.

두 팀 (이름과 생김새는 새로 지었다. 어느 게임의 팀 외형도 본뜨지 않았다). 군복 색과 머리 모양으로 갈리고, 장비는 가라앉은 색이다:
  청랑 (wolf):  찬 팀. 강철빛 전투복과 검은 장비. 헬멧을 쓰면 고글을 얹은 헬멧, 벗으면 털모자
  적호 (tiger): 따뜻한 팀. 짙은 벽돌빛 전투복과 검은 장비. 헬멧을 쓰면 천을 씌우고 목 가리개를 늘어뜨린 헬멧,
                벗으면 챙 넓은 천 모자, 늘 메는 배낭
  둘 다 몸에서 떨어진 헐렁한 전투복(ambientCG Fabric 001 천 무늬), 팔꿈치까지 걷은 소매, 무릎 보호대, 두툼한 군화,
  가슴과 허리, 허벅지 주머니. (2026-10-10 처음 판은 쨍한 남색과 붉은색이 몸에 붙어 '쫄쫄이 슈퍼히어로 같다' 는 판정)

하는 일:
  1. 받은 몸에서 눈썹과 보조 구를 빼고, 팔을 내린 서 있는 자세로 바꿔 그 자세를 쉬는 자세로 굳힌다
     (뼈대는 그대로다. 동작은 8 에서 붙인다).
  2. 앞이 게임의 앞(three.js -z, Blender +y)을 보게 돌리고, 판정 상자(client/src/config.js 의 TARGET.parts)에 맞게 줄인다.
  3. 삼각형을 줄인다 (몸과 눈 BODY_TRIS 안, 장비까지 docs/화풍.md 의 군인 3,000 안).
  4. 512px 텍스처 한 장에 부위별로 칠한다 (뼈 무게로 부위를 가린다): 군복 윗옷과 바지(천 무늬를 실제 크기로 입힌다),
     허리띠, 팀 표시, 장갑, 군화, 걷은 소매 아래 맨팔, 얼굴(받은 살갗 텍스처 위에 위장 칠), 짧은 머리, 눈.
  5. 헬멧(헬멧을 켜면), 모자(끄면), 방탄조끼(켜고 끔)는 따로 켜고 끄는 메시, 배낭(적호)과 장비 묶음(군화, 무릎 보호대,
     걷은 소매 단, 주머니)은 늘 보이는 메시로 만든다. 옷 입은 곳은 근육 굴곡을 매끄럽게 하고 뼈마다 정한 두께만큼
     부풀린다. 장비는 그 자리의 뼈(Head, spine_03, pelvis, 허벅지, 종아리, 발, 위팔)에 붙어 동작을 따라간다.
  6. 판정 상자와 겉모습이 맞는지 잰다 (부위마다 꼭짓점이 상자 안에 드는 몫과 상자를 덮는 몫).
  7. assets/soldier_wolf.glb, assets/soldier_tiger.glb, assets/soldier_v1.blend 로 내보내고, 팀마다 앞, 옆, 뒤와 장비를 벗은
     모습, 판정 상자를 겹친 모습을 harness-output/soldier_v1/ 에 그린다.
  8. 동작: 같은 제작자의 Universal Animation Library(CC0, assets/imported/quaternius_ual/)의 몸 동작으로 열세 동작(CLIPS)을
     군인 뼈대로 옮겨 30fps 로 굽고(retarget), 판정 상자에 맞게 서 있는 동작의 다리, 골반, 상체, 고개를 바로잡는다(LIMB_FIX).
     팀 소총 참매를 낮은 다각형으로 만들어 소총 뼈(gun, 몸통 뼈의 자식)와 총구 뼈(muzzle)에 달고, 두 팔을 두 뼈 IK 로 소총에
     붙인다(rifle_rig, 자세는 RIFLE_POSTURES). 쓰러지는 동작이 머리를 눕히는 쪽(death_fall)을 재서 파일에 적는다. 동작마다
     처음, 가운데, 끝 장(동작-*)과 두 손 가까이(손-*)를 harness-output/soldier_v1/ 에 그린다.

실행 (어느 쪽이든 같은 결과가 나온다):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/soldier_v1.py
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/soldier_v1.py -- inspect   # 받은 몸 살펴보기만
  MCP: runpy.run_path("<프로젝트>/blender/soldier_v1.py", run_name="not_main")["build"]()

지키는 것:
- 프로젝트 폴더 밖의 파일은 읽거나 쓰지 않는다. 인터넷에 접속하지 않는다.
- 실행하면 빈 장면에서 시작한다 (blender/arms_v1.py 와 같다. 열려 있던 장면은 버리니 MCP 로 돌릴 때는 저장하지 않은
  작업이 없는지 먼저 본다). 만드는 물체와 데이터는 이름이 "sd1_" 로 시작한다.
"""

import json
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.realpath(__file__)), ".."))


def project_path(*parts):
    path = os.path.realpath(os.path.join(ROOT, *parts))
    if not path.startswith(ROOT + os.sep):
        raise RuntimeError(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {path}")
    return path


SRC = project_path("assets", "imported", "quaternius_ubc", "Superhero_Male_FullBody.gltf")
SKIN = project_path("assets", "imported", "quaternius_ubc", "T_Superhero_Male_Dark.png")
PREFIX = "sd1_"
OUT = project_path("harness-output", "soldier_v1")
TEX_SIZE = 512
BODY_TRIS = 1900  # 몸과 눈을 합친 삼각형 (장비는 따로 세어 합이 3,000 안)
BARE_TOP = 1.76  # 헬멧 없는 머리 꼭대기 높이 (m). 머리 판정 상자 위 끝은 1.78 이고 헬멧은 그보다 1~2cm 위까지

# 판정 상자 (client/src/config.js 의 TARGET.parts 와 같다. 바꾸면 둘 다 고친다. 단위 시험이 glb 와 대 본다)
#   width: 좌우, depth: 앞뒤, z: [아래, 위], side: 가운데에서 좌우로 떨어진 거리 (팔)
HITBOX = {
    "legs": {"width": 0.4, "depth": 0.26, "z": (0.0, 0.85)},
    "body": {"width": 0.4, "depth": 0.34, "z": (0.85, 1.5)},
    "arms": {"width": 0.18, "depth": 0.18, "z": (0.78, 1.47), "side": 0.29},
    "head": {"width": 0.22, "depth": 0.24, "z": (1.5, 1.78)},
}

# 팀 색은 화면에 보이는 sRGB 값 (0~1). 두 팀은 쨍한 색이 아니라 가라앉은 색이고, 밝기와 머리 모양으로 갈린다.
#   2026-10-10 처음 판(쨍한 남색과 붉은색, 몸에 붙는 옷)은 '군인이 아니라 쫄쫄이 슈퍼히어로 같다' 는 판정을 받았다
#   2026-11-01 볕골에서 두 팀 색을 옮겼다. 전에는 적호가 모래빛(#94754f), 청랑이 짙은 남색(#363b47)이었는데
#     볕골의 바탕이 죄다 같은 흙빛 계열(Lab 색상 60~70도, 밝기 L 5~48)이라 적호가 담과 바닥에 묻혔다
#     (30m 에서 바탕과의 색 차이가 바탕 다섯 가운데 가장 나쁜 값으로 ΔE 11.5. 짙은 흙빛 #4a3a26 은 9.4 로 더 나빴다).
#   2026-11-01 두 번째로 옮겼다. 처음 옮긴 판(적호 진홍 #8b0032, 청랑 강청 #2a6f96)은 바탕과는 잘 갈렸지만
#     '분홍과 하늘빛 군인은 장난감 같아서 그 시절 총싸움의 화풍이 깨진다' 는 판정을 받았다. 그래서 화풍을 지키는
#     금을 하나 더 두었다: 군복과 팀 색 부위의 맑기(Lab 의 C)가 28 을 넘지 않는다. 28 은 1, 2 편에서 가장 맑았던
#     적호 팀 표시(27.9)와 소총 개머리(25.6)에서 쟀다. 바탕과의 금은 18, 두 팀 사이는 30 으로 다시 두었다
#     (docs/화풍.md 3.3, 재는 것은 harness/soldiers.mjs).
#     부위 색을 만드는 규칙: 천(바지, 팀 표시, 조끼, 헬멧, 모자, 배낭)은 군복과 같은 물을 먹고(맑기 금까지),
#     장비(장갑, 군화, 허리띠, 띠와 주머니)는 군복이 밝아져도 따라 밝아지지 않고 짙게 남는다. 밝기는 군복과 같은
#     비율(60 까지), 색상은 같은 각만큼 돌린다 (harness/teamcolors.mjs 의 SOAK, KIT, partsFrom).
#     잰 값(가장 나쁜 자리): 적호와 바탕 19.7, 청랑과 바탕 30.9, 두 팀 30.6, 맑기 적호 27.4, 청랑 27.5.
TEAMS = {
    "wolf": {
        "name": "청랑",  # 찬 팀: 강철빛 전투복과 검은 장비
        "uniform": (0.31, 0.6, 0.729),
        "pants": (0.218, 0.513, 0.624),
        "band": (0.269, 0.61, 0.702),  # 어깨 아래 팀 표시 (가라앉은 회청색)
        "gloves": (0.028, 0.076, 0.106),
        "boots": (0.042, 0.086, 0.115),
        "belt": (0.046, 0.096, 0.131),
        "gear": (0.067, 0.116, 0.152),  # 무릎 보호대, 주머니 끈
        "vest": (0.079, 0.369, 0.461),
        "helmet": (0.122, 0.398, 0.509),
        "helmet_band": (0.031, 0.087, 0.121),
        "cap": (0, 0.198, 0.301),
        "lens": (0.272, 0.619, 0.614),
        "head_on": "helmet_goggles",  # 헬멧을 쓰면: 고글을 얹은 헬멧
        "head_off": "beanie",  # 벗으면: 털모자
        "pack": None,
    },
    "tiger": {
        "name": "적호",  # 따뜻한 팀: 짙은 벽돌빛 전투복 (모래빛은 볕골 담과 바닥에 묻혔다)
        "uniform": (0.392, 0.169, 0.208),
        "pants": (0.359, 0.15, 0.19),
        "band": (0.325, 0.117, 0.205),
        "gloves": (0.233, 0.102, 0.132),
        "boots": (0.213, 0.092, 0.125),
        "belt": (0.269, 0.118, 0.143),
        "gear": (0.288, 0.144, 0.158),
        "vest": (0.333, 0.153, 0.156),
        "helmet": (0.37, 0.172, 0.193),  # 천을 씌운 헬멧
        "helmet_band": (0.288, 0.144, 0.158),
        "cap": (0.383, 0.172, 0.199),
        "lens": None,
        "head_on": "helmet_cloth",  # 헬멧을 쓰면: 천을 씌우고 목 가리개를 늘어뜨린 헬멧
        "head_off": "boonie",  # 벗으면: 챙 넓은 천 모자
        "pack": (0.334, 0.153, 0.159),
    },
}
# 군복 천 무늬: ambientCG Fabric 001 (CC0) 의 색 지도. 실제 크기로 입히고(한 장이 FABRIC_TILE m) 팀 색을 곱한다
FABRIC = project_path("assets", "imported", "ambientcg", "Fabric001", "Fabric001_1K-JPG_Color.jpg")
FABRIC_TILE = 0.45
FABRIC_STRENGTH = 0.8  # 천 무늬의 밝기 차를 이만큼 남긴다
# 옷 두께 (m, 뼈마다 무게를 곱한다). 몸에서 떨어진 헐렁한 전투복으로: 바지가 가장 두껍고, 군화 위에서 부푼다.
# 아래팔은 소매를 팔꿈치까지 걷어 맨살이라 부풀리지 않는다
CLOTH = 0.034
CLOTH_WEIGHT = {"pelvis": 0.9, "spine": 0.85, "clavicle": 0.7, "upperarm": 0.75, "thigh": 1.0, "calf": 0.95}
HAIR = (0.07, 0.055, 0.045)
# 얼굴 위장 칠 (짙은 국방색과 검정 줄무늬). 살갗만으로는 모래벽과 색이 가까워(ΔE 18) 헬멧을 벗은 머리가 벽에 섞였다
# (harness/verify.mjs '과녁 머리가 벽 앞에서 보인다', 기준 ΔE 40). 두 팀 같고, 팀은 군복 색으로 가린다
# 2026-10-10 밝은 흙빛 팀(적호)의 챙 넓은 모자가 얼굴 둘레에 섞여 ΔE 38.8 이 되어 칠을 더 짙게 했다 (덮는 몫 0.85 → 0.92)
CAMO = ((0.13, 0.15, 0.09), (0.05, 0.05, 0.04))
CAMO_COVER = 0.92
EYE = (0.08, 0.06, 0.05)

# 뼈 이름으로 부위를 가린다
HEAD_BONES = {"Head"}
ARM_BONES = ("clavicle", "upperarm", "lowerarm", "hand", "index", "middle", "pinky", "ring", "thumb")
HAND_BONES = ("hand", "index", "middle", "pinky", "ring", "thumb")
LEG_BONES = ("thigh", "calf", "foot", "ball")


def srgb_to_linear(c):
    return tuple((v / 12.92) if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)


# ---------------------------------------------------------------- 불러오기와 자세


def import_body():
    """받은 몸을 빈 장면에 불러온다. 돌려주는 것: (뼈대, [메시들])"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=SRC)
    new = [o for o in bpy.data.objects if o not in before]
    for o in new:
        o.name = PREFIX + o.name
        if o.data is not None and hasattr(o.data, "name"):
            o.data.name = PREFIX + o.data.name
    arm = next(o for o in new if o.type == "ARMATURE")
    meshes = [o for o in new if o.type == "MESH"]
    return arm, meshes


def select_only(objs, active=None):
    bpy.context.view_layer.update()
    for o in bpy.context.scene.objects:
        if o is not None:
            o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = active or objs[0]


def rotate_bone(arm, name, axis, degrees):
    """뼈를 뼈대 좌표의 축 둘레로 머리(뿌리)를 축으로 돌린다"""
    pb = arm.pose.bones[name]
    m = pb.matrix.copy()
    head = m.translation.copy()
    r = Matrix.Rotation(math.radians(degrees), 4, axis)
    pb.matrix = Matrix.Translation(head) @ r @ Matrix.Translation(-head) @ m
    bpy.context.view_layer.update()


def pose_and_fit(arm, meshes):
    """팔을 내린 서 있는 자세를 쉬는 자세로 굳히고, 앞을 +y 로 돌리고, 키를 맞춘다. 돌려주는 것: 몸 메시"""
    for o in list(meshes):
        if o.name.startswith(PREFIX + "Icosphere") or o.name.startswith(PREFIX + "Eyebrows"):
            meshes.remove(o)
            bpy.data.objects.remove(o)
    bpy.context.view_layer.update()
    body = next(o for o in meshes if "SuperHero" in o.name)
    eyes = next(o for o in meshes if "Eyes" in o.name)
    # 눈 꼭짓점을 표시해 둔다 (합친 뒤 칠할 때 눈 색으로)
    g = eyes.vertex_groups.new(name="sd1_eye")
    g.add(range(len(eyes.data.vertices)), 1.0, "REPLACE")

    # 팔을 내린다 (팔은 +x/-x 로 뻗어 있다). 아래팔은 앞으로 조금 굽힌다 (앞은 아직 -y)
    select_only([arm])
    bpy.ops.object.mode_set(mode="POSE")
    rotate_bone(arm, "upperarm_l", Vector((0, 1, 0)), 72)
    rotate_bone(arm, "upperarm_r", Vector((0, 1, 0)), -72)
    for side in ("l", "r"):
        rotate_bone(arm, f"lowerarm_{side}", Vector((1, 0, 0)), -18)
    bpy.ops.object.mode_set(mode="OBJECT")

    # 그 자세를 쉬는 자세로: 메시에 뼈대 변형을 굳히고, 뼈대의 자세를 쉬는 자세로 한 뒤 뼈대를 다시 단다
    for o in meshes:
        select_only([o])
        mod = next(m for m in o.modifiers if m.type == "ARMATURE")
        bpy.ops.object.modifier_apply(modifier=mod.name)
    select_only([arm])
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode="OBJECT")

    # 앞을 +y 로 돌리고 키를 맞춘다 (뼈대와 메시를 함께, 변형을 굳힌다)
    top = max((o.matrix_world @ v.co).z for o in [body] for v in o.data.vertices)
    s = BARE_TOP / top
    # 불러온 뼈대에는 축 맞춤 회전이 이미 들어 있을 수 있어 덮어쓰지 않고 곱한다 (처음에 rotation_euler 를 덮어써 돌지 않았다)
    arm.matrix_world = Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Scale(s, 4) @ arm.matrix_world
    bpy.context.view_layer.update()
    select_only([arm] + meshes, arm)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    eye_y = sum((eyes.matrix_world @ v.co).y for v in eyes.data.vertices) / len(eyes.data.vertices)
    if eye_y <= 0.02:
        raise RuntimeError(f"앞이 +y 가 아니다 (눈 y = {eye_y:.3f})")
    for o in meshes:
        mod = o.modifiers.new("Armature", "ARMATURE")
        mod.object = arm

    # 옷 입은 곳은 근육 굴곡을 매끄럽게 하고, 뼈마다 정한 두께만큼 부풀려 몸에서 떨어진 헐렁한 전투복으로 만든다
    names = {g.index: g.name for g in body.vertex_groups}
    cloth = body.vertex_groups.new(name="sd1_cloth")
    for v in body.data.vertices:
        gs = sorted(((names[g.group], g.weight) for g in v.groups), key=lambda q: -q[1])
        bone = gs[0][0] if gs else "pelvis"
        w = next((cw for key, cw in CLOTH_WEIGHT.items() if bone.startswith(key)), 0.0)
        if bone.startswith("calf"):
            w = min(1.0, w + max(0.0, (0.45 - v.co.z) * 0.6))  # 군화 위 바짓단이 부푼다
        if w > 0:
            cloth.add([v.index], w, "REPLACE")
    cloth_name = cloth.name
    sm = body.modifiers.new("Smooth", "SMOOTH")
    sm.factor, sm.iterations, sm.vertex_group = 0.8, 12, cloth_name
    dp = body.modifiers.new("Displace", "DISPLACE")
    dp.strength, dp.mid_level, dp.vertex_group = CLOTH, 0.0, cloth_name
    for mod in (dp, sm):
        body.modifiers.move(len(body.modifiers) - 1, 0)
    select_only([body])
    for mod in (sm, dp):
        bpy.ops.object.modifier_apply(modifier=mod.name)
    body.vertex_groups.remove(body.vertex_groups[cloth_name])  # 적용한 뒤에는 이름으로 다시 찾는다

    # 눈을 줄여 몸에 합친다
    dec = eyes.modifiers.new("Decimate", "DECIMATE")
    dec.ratio = 0.06
    eyes.modifiers.move(len(eyes.modifiers) - 1, 0)
    select_only([eyes])
    bpy.ops.object.modifier_apply(modifier=dec.name)
    select_only([body, eyes], body)
    bpy.ops.object.join()
    # 몸 삼각형을 줄인다 (뼈대 변형보다 먼저)
    dec = body.modifiers.new("Decimate", "DECIMATE")
    tris = sum(len(p.vertices) - 2 for p in body.data.polygons)
    dec.ratio = BODY_TRIS / tris
    body.modifiers.move(len(body.modifiers) - 1, 0)
    select_only([body])
    bpy.ops.object.modifier_apply(modifier=dec.name)
    body.name = PREFIX + "body"
    # 겹치지 않는 새 UV (atlas) 를 편다. 받은 UV 는 줄이며 이음매를 가로질러 늘어나고 좌우가 같은 자리를 써서
    # 칠한 것이 서로 덮였다. 받은 UV(src) 는 얼굴 살갗을 가져올 때만 쓰고 내보내기 전에 지운다
    for i, layer in enumerate(list(body.data.uv_layers)):
        if i > 0:
            body.data.uv_layers.remove(body.data.uv_layers[1])
    body.data.uv_layers[0].name = "src"
    atlas = body.data.uv_layers.new(name="atlas")
    body.data.uv_layers.active = atlas
    select_only([body])
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.006)
    bpy.ops.object.mode_set(mode="OBJECT")
    return body, s


# ---------------------------------------------------------------- 부위


def vertex_part(body, arm):
    """꼭짓점마다 부위: head, body, arm_l, arm_r, legs, eye. 그리고 칠할 때 쓰는 세부(hand, foot, upperarm)"""
    names = {g.index: g.name for g in body.vertex_groups}
    legs_top = HITBOX["legs"]["z"][1]
    out = []
    for v in body.data.vertices:
        groups = sorted(((names[g.group], g.weight) for g in v.groups), key=lambda x: -x[1])
        if any(n == "sd1_eye" and w > 0.5 for n, w in groups):
            out.append(("eye", "eye"))
            continue
        bone = next((n for n, w in groups if n != "sd1_eye"), "pelvis")
        z = v.co.z
        if bone in HEAD_BONES:
            out.append(("head", "head"))
        elif bone.startswith(ARM_BONES) and not bone.startswith("clavicle"):
            side = "arm_l" if bone.endswith("_l") else "arm_r"
            detail = "hand" if bone.startswith(HAND_BONES) else ("upperarm" if bone.startswith("upperarm") else "arm")
            out.append((side, detail))
        elif bone.startswith(LEG_BONES) or (bone == "pelvis" and z < legs_top):
            out.append(("legs", "foot" if bone.startswith(("foot", "ball")) else "leg"))
        elif bone == "neck_01":
            out.append(("body", "neck"))
        else:
            out.append(("body", "torso"))
    return out


# ---------------------------------------------------------------- 칠하기


def load_skin():
    img = bpy.data.images.load(SKIN)
    img.name = PREFIX + "skin_src"
    w, h = img.size
    px = list(img.pixels)
    return w, h, px


def load_fabric():
    img = bpy.data.images.load(FABRIC)
    img.name = PREFIX + "fabric_src"
    w, h = img.size
    px = list(img.pixels)
    lum = [0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2] for k in range(0, len(px), 4)]
    return w, h, lum, sum(lum) / len(lum)


def paint_texture(body, parts, team_id, skin, fabric):
    """부위마다 칠한 512 텍스처를 만든다 (UV 삼각형을 칠한다). 군복과 바지에는 천 무늬(fabric)를 실제 크기로 입힌다.
    돌려주는 것: bpy 이미지"""
    t = TEAMS[team_id]
    fw, fh, flum, fmean = fabric

    def fabric_at(q, axes):
        u = (q[axes[0]] / FABRIC_TILE) % 1.0
        v = (q[axes[1]] / FABRIC_TILE) % 1.0
        return flum[int(v * (fh - 1)) * fw + int(u * (fw - 1))] / fmean
    W = TEX_SIZE
    buf = [0.5] * (W * W * 4)
    painted = bytearray(W * W)  # 칠한 텍셀 (칠이 닿지 않은 틈은 나중에 옆 색으로 채운다)
    sw, sh, spx = skin
    uv = body.data.uv_layers["atlas"].data
    src_uv = body.data.uv_layers["src"].data
    body.data.calc_loop_triangles()
    verts = body.data.vertices
    rnd = random.Random(7)
    noise = [rnd.uniform(-1, 1) for _ in range(4096)]
    # 머리 가운데와 어깨 높이 (머리카락, 팔띠를 정한다)
    head_pts = [verts[i].co for i, p in enumerate(parts) if p[0] == "head"]
    hc = sum(head_pts, Vector()) / len(head_pts)
    hz_top = max(p.z for p in head_pts)
    shoulder_z = max(v.co.z for v, p in zip(verts, parts) if p[1] == "upperarm")

    def skin_at(u, v):
        x = min(sw - 1, max(0, int(u * sw)))
        y = min(sh - 1, max(0, int(v * sh)))
        k = (y * sw + x) * 4
        return spx[k], spx[k + 1], spx[k + 2]

    def color_for(part, detail, c):
        """세모 하나의 색 (c: 가운데 자리). 'skin' 이면 받은 살갗 텍스처를 쓴다"""
        if part == "eye":
            return EYE
        if part == "head":
            back = c.y < hc.y - 0.02  # 뒤통수 (앞은 +y)
            if c.z > hz_top - 0.07 or (back and c.z > hc.z - 0.05):
                return HAIR
            return "camo"
        if detail in ("neck", "arm"):
            return "skin"  # 목, 그리고 소매를 팔꿈치까지 걷은 아래팔
        if detail == "hand":
            return t["gloves"]
        if detail == "foot" or (part == "legs" and c.z < 0.2):
            return t["boots"]
        if part == "legs":
            return ("fab", t["uniform"] if c.z > HITBOX["legs"]["z"][1] - 0.02 else t["pants"])
        if part == "body" and c.z < 0.9:
            return ("fab", t["pants"])  # 몸통 뼈에 붙은 사타구니 앞도 바지
        if part == "body" and c.z < 0.95:
            return t["belt"]
        if detail == "upperarm" and shoulder_z - 0.16 < c.z < shoulder_z - 0.09:
            return ("fab", t["band"])
        return ("fab", t["uniform"])

    for tri in body.data.loop_triangles:
        vids = tri.vertices
        ps = [parts[i] for i in vids]
        part = max(set(p[0] for p in ps), key=lambda q: sum(1 for p in ps if p[0] == q))
        detail = max(set(p[1] for p in ps), key=lambda q: sum(1 for p in ps if p[1] == q))
        pos = [verts[i].co for i in vids]
        nrm = (pos[1] - pos[0]).cross(pos[2] - pos[0])
        big = max(range(3), key=lambda i: abs(nrm[i]))
        axes = [i for i in range(3) if i != big]  # 천 무늬를 면 방향에 가장 가까운 평면으로 투영한다
        uvs = [uv[li].uv for li in tri.loops]
        suv = [src_uv[li].uv for li in tri.loops]
        xs = [q.x * W for q in uvs]
        ys = [q.y * W for q in uvs]
        x0, x1 = max(0, int(min(xs)) - 1), min(W - 1, int(max(xs)) + 1)
        y0, y1 = max(0, int(min(ys)) - 1), min(W - 1, int(max(ys)) + 1)
        (ax, ay), (bx, by), (cx, cy) = zip(xs, ys)
        den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(den) < 1e-9:
            continue
        for py in range(y0, y1 + 1):
            for pxl in range(x0, x1 + 1):
                X, Y = pxl + 0.5, py + 0.5
                l1 = ((by - cy) * (X - cx) + (cx - bx) * (Y - cy)) / den
                l2 = ((cy - ay) * (X - cx) + (ax - cx) * (Y - cy)) / den
                l3 = 1 - l1 - l2
                # 가장자리 반 픽셀까지 칠한다 (이음매 틈이 없게)
                e = -0.6 / max(1.0, max(x1 - x0, y1 - y0))
                if l1 < e or l2 < e or l3 < e:
                    continue
                k = (py * W + pxl) * 4
                # 경계(허리띠, 팔띠, 군화, 머리카락)가 세모 모양으로 들쭉날쭉하지 않게 픽셀마다 실제 자리로 색을 정한다
                q = pos[0] * l1 + pos[1] * l2 + pos[2] * l3
                col = color_for(part, detail, q)
                if col == "camo":
                    sk = skin_at(l1 * suv[0].x + l2 * suv[1].x + l3 * suv[2].x, l1 * suv[0].y + l2 * suv[1].y + l3 * suv[2].y)
                    paint = CAMO[1] if math.sin(q.x * 48 + q.z * 33) > 0.35 else CAMO[0]
                    rgb = tuple(sk[i] * (1 - CAMO_COVER) + paint[i] * CAMO_COVER for i in range(3))
                elif col == "skin":
                    rgb = skin_at(l1 * suv[0].x + l2 * suv[1].x + l3 * suv[2].x, l1 * suv[0].y + l2 * suv[1].y + l3 * suv[2].y)
                elif col[0] == "fab":
                    f = 1 + FABRIC_STRENGTH * (fabric_at(q, axes) - 1)
                    rgb = tuple(min(1, max(0, v * f)) for v in col[1])
                else:
                    n = 1 + 0.06 * noise[(pxl * 31 + py * 17) % 4096]
                    rgb = tuple(min(1, v * n) for v in col)
                buf[k:k + 4] = [rgb[0], rgb[1], rgb[2], 1.0]
                painted[py * W + pxl] = 1
    # UV 섬 사이 틈과 작은 섬의 칠하지 않은 텍셀을 옆 색으로 채운다 (처음 판에서 회색 0.5 가 얼룩으로 보였다)
    for _ in range(6):
        grow = []
        for i in range(W * W):
            if painted[i]:
                continue
            x, y = i % W, i // W
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                j = (y + dy) * W + (x + dx)
                if 0 <= x + dx < W and 0 <= y + dy < W and painted[j]:
                    grow.append((i, j))
                    break
        if not grow:
            break
        for i, j in grow:
            buf[i * 4:i * 4 + 4] = buf[j * 4:j * 4 + 4]
            painted[i] = 1
    img = bpy.data.images.new(f"{PREFIX}tex_{team_id}", W, W, alpha=False)
    img.pixels = buf
    # JPEG 로 남긴다 (천 무늬가 들어간 PNG 는 0.25MB 를 넘었다. glb 안에도 JPEG 로 들어간다)
    path = project_path("assets", "textures", f"soldier_{team_id}_{W}.jpg")
    settings = bpy.context.scene.render.image_settings
    settings.file_format, settings.quality = "JPEG", 90
    img.save_render(path, scene=bpy.context.scene)
    settings.file_format = "PNG"  # 확인 그림은 PNG 로 (처음에 되돌리지 않아 그 뒤 렌더가 모두 JPEG 로 나갔다)
    img.filepath_raw = path
    img.file_format = "JPEG"
    return img


def textured_material(name, img):
    mat = bpy.data.materials.new(PREFIX + name)
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.85
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def flat_material(name, rgb, rough=0.8):
    mat = bpy.data.materials.new(PREFIX + name)
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*srgb_to_linear(rgb), 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    return mat


# ---------------------------------------------------------------- 장비


def mesh_object(name, bm, mats, arm, bone, gear):
    me = bpy.data.meshes.new(PREFIX + name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(PREFIX + name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = arm
    g = ob.vertex_groups.new(name=bone)
    g.add(range(len(me.vertices)), 1.0, "REPLACE")
    mod = ob.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    ob["hodl_gear"] = gear
    for p in me.polygons:
        p.use_smooth = False
    return ob


def body_extent(body, parts, part, zlo, zhi):
    """부위 꼭짓점 가운데 높이가 [zlo, zhi] 인 것의 x, y 범위"""
    pts = [v.co for v, p in zip(body.data.vertices, parts) if p[0] == part and zlo <= v.co.z <= zhi]
    return (min(p.x for p in pts), max(p.x for p in pts)), (min(p.y for p in pts), max(p.y for p in pts))


def add_box(bm, center, size, mat=0):
    r = bmesh.ops.create_cube(bm, size=1.0)
    vs = r["verts"]
    bmesh.ops.scale(bm, vec=Vector(size), verts=vs)
    bmesh.ops.translate(bm, vec=Vector(center), verts=vs)
    for f in {f for v in vs for f in v.link_faces}:
        f.material_index = mat
    return vs


def head_frame(body, parts):
    head = [v.co for v, p in zip(body.data.vertices, parts) if p[0] == "head"]
    lo = Vector([min(p[i] for p in head) for i in range(3)])
    hi = Vector([max(p[i] for p in head) for i in range(3)])
    c = (lo + hi) / 2
    return c, (hi.x - lo.x) / 2, (hi.y - lo.y) / 2, hi.z


def dome(bm, c, rx, ry, base, top, segs=12, rings=8, mat=0, flat=1.0):
    """윗반구를 (rx, ry) 타원, base~top 높이로. flat < 1 이면 위를 그만큼에서 잘라 평평하게"""
    r = bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    bmesh.ops.delete(bm, geom=[v for v in r["verts"] if v.co.z < -0.01], context="VERTS")
    new = [v for v in bm.verts if v.is_valid and v.index == -1 or True]
    vs = [v for v in r["verts"] if v.is_valid]
    for v in vs:
        z = min(max(0.0, v.co.z), flat) / flat
        v.co = Vector((c.x + v.co.x * rx, c.y + v.co.y * ry, base + z * (top - base)))
    bmesh.ops.remove_doubles(bm, verts=vs, dist=0.0015)
    for f in {f for v in vs if v.is_valid for f in v.link_faces}:
        f.material_index = mat
    return vs


def ring(bm, c, rx, ry, z, h, segs=12, mat=0, rot=0.0):
    """테 (뚜껑 없는 짧은 통)"""
    r = bmesh.ops.create_cone(bm, segments=segs, radius1=1.0, radius2=1.0, depth=1.0, cap_ends=False)
    for v in r["verts"]:
        v.co = Vector((c.x + v.co.x * rx, c.y + v.co.y * ry, z + v.co.z * h))
    if rot:
        bmesh.ops.rotate(bm, cent=Vector((c.x, c.y, z)), matrix=Matrix.Rotation(rot, 3, "Z"), verts=r["verts"])
    for f in {f for v in r["verts"] for f in v.link_faces}:
        f.material_index = mat
    return r["verts"]


def brim(bm, c, r_in_x, r_in_y, r_out, z, droop, segs=12, mat=0):
    """챙: 안쪽 타원에서 바깥으로 r_out 만큼 나간 고리 판. 바깥 끝이 droop 만큼 처진다"""
    inner, outer = [], []
    for i in range(segs):
        a = 2 * math.pi * i / segs
        ca, sa = math.cos(a), math.sin(a)
        inner.append(bm.verts.new((c.x + ca * r_in_x, c.y + sa * r_in_y, z)))
        outer.append(bm.verts.new((c.x + ca * (r_in_x + r_out), c.y + sa * (r_in_y + r_out), z - droop)))
    vs = inner + outer
    for i in range(segs):
        j = (i + 1) % segs
        f = bm.faces.new((inner[i], inner[j], outer[j], outer[i]))
        f.material_index = mat
    return vs


def build_headgear(team_id, kind, body, parts, arm):
    """머리 장비. 헬멧(판정의 헬멧을 켜면 보인다)과 모자(헬멧을 끄면 보인다)를 팀마다 하나씩:
      청랑: 헬멧은 납작한 반구에 테와 고글(두 알과 끈), 모자는 머리에 붙는 털모자와 접은 단
      적호: 헬멧은 천을 씌운 둥근 반구에 뒤로 늘어뜨린 목 가리개, 모자는 챙 넓은 천 모자
    헬멧 꼭대기는 머리 판정 상자 위 끝(1.78)보다 1~2cm 위"""
    t = TEAMS[team_id]
    c, hx, hy, top_z = head_frame(body, parts)
    bm = bmesh.new()
    mats = []
    if kind == "helmet_goggles":
        rx, ry = hx + 0.024, hy + 0.024
        base, top = top_z - 0.1, HITBOX["head"]["z"][1] + 0.012
        dome(bm, c, rx, ry, base, top, mat=0, flat=0.9)
        ring(bm, c, rx + 0.006, ry + 0.006, base + 0.008, 0.016, mat=1)  # 테
        ring(bm, c, rx + 0.004, ry + 0.004, base + 0.04, 0.014, mat=1)  # 고글 끈
        for side in (-1, 1):  # 고글 두 알 (헬멧 앞, 테 위)
            r = bmesh.ops.create_cone(bm, segments=8, radius1=0.024, radius2=0.024, depth=0.022, cap_ends=True)
            bmesh.ops.rotate(bm, cent=Vector(), matrix=Matrix.Rotation(math.pi / 2, 3, "X"), verts=r["verts"])
            bmesh.ops.translate(bm, vec=Vector((c.x + side * 0.034, c.y + ry + 0.006, base + 0.042)), verts=r["verts"])
            for f in {f for v in r["verts"] for f in v.link_faces}:
                f.material_index = 2
        mats = [flat_material(f"{team_id}_helmet", t["helmet"], 0.55), flat_material(f"{team_id}_helmet_band", t["helmet_band"], 0.7), flat_material(f"{team_id}_lens", t["lens"], 0.2)]
        gear, bone = "helmet", "Head"
    elif kind == "helmet_cloth":
        rx, ry = hx + 0.026, hy + 0.026
        base, top = top_z - 0.105, HITBOX["head"]["z"][1] + 0.015
        dome(bm, c, rx, ry, base, top, mat=0)
        ring(bm, c, rx + 0.006, ry + 0.006, base + 0.022, 0.02, mat=1)  # 천을 묶은 끈
        add_box(bm, (c.x, c.y - ry + 0.005, base - 0.04), (rx * 1.5, 0.014, 0.085), 0)  # 목 가리개
        mats = [flat_material(f"{team_id}_helmet", t["helmet"], 0.9), flat_material(f"{team_id}_helmet_band", t["helmet_band"], 0.9)]
        gear, bone = "helmet", "Head"
    elif kind == "beanie":
        rx, ry = hx + 0.012, hy + 0.012
        base, top = top_z - 0.085, top_z + 0.016
        dome(bm, c, rx, ry, base, top, segs=10, rings=7, mat=0)
        ring(bm, c, rx + 0.006, ry + 0.006, base + 0.015, 0.03, segs=10, mat=0)  # 접은 단
        mats = [flat_material(f"{team_id}_cap", t["cap"], 0.95)]
        gear, bone = "cap", "Head"
    else:  # boonie
        rx, ry = hx + 0.02, hy + 0.02
        base, top = top_z - 0.075, top_z + 0.03
        r = bmesh.ops.create_cone(bm, segments=10, radius1=1.0, radius2=0.84, depth=1.0, cap_ends=True)  # 운두
        for v in r["verts"]:
            v.co = Vector((c.x + v.co.x * rx, c.y + v.co.y * ry, base + (v.co.z + 0.5) * (top - base)))
        ring(bm, c, rx + 0.004, ry + 0.004, base + 0.022, 0.018, segs=10, mat=1)  # 띠
        brim(bm, c, rx, ry, 0.05, base, 0.018, segs=12, mat=0)  # 처진 챙
        mats = [flat_material(f"{team_id}_cap", t["cap"], 0.95), flat_material(f"{team_id}_cap_band", t["helmet_band"], 0.95)]
        gear, bone = "cap", "Head"
    return mesh_object(f"{team_id}_{gear}", bm, mats, arm, bone, gear)


def bone_head(arm, name):
    return arm.data.bones[name].head_local.copy()


def build_kit(team_id, body, parts, arm):
    """늘 보이는 장비 묶음: 군화, 무릎 보호대, 팔꿈치까지 걷은 소매 단, 가슴 주머니, 허리 주머니, 허벅지 건빵 주머니.
    조각마다 그 자리의 뼈에 붙는다"""
    t = TEAMS[team_id]
    verts = body.data.vertices
    bm = bmesh.new()
    pieces = []  # (뼈, [꼭짓점])

    def girth(part_key, zlo, zhi, side):
        pts = [v.co for v, p in zip(verts, parts) if p[0] == part_key and zlo < v.co.z < zhi and (side == 0 or v.co.x * side > 0)]
        lo = Vector([min(q[i] for q in pts) for i in range(3)])
        hi = Vector([max(q[i] for q in pts) for i in range(3)])
        return lo, hi

    for side, s in ((-1, "l"), (1, "r")):  # 앞(+y)을 보고 선 몸의 왼쪽(_l)은 -x
        # 군화: 발목을 감싸는 통과 앞코
        lo, hi = girth("legs", 0.0, 0.2, side)
        cx, cy = (lo.x + hi.x) / 2, (lo.y + hi.y) / 2
        vs = ring(bm, Vector((cx, cy - 0.02, 0)), (hi.x - lo.x) / 2 + 0.018, 0.075, 0.12, 0.14, segs=8, mat=0)
        vs += add_box(bm, (cx, hi.y - 0.04, 0.035), ((hi.x - lo.x) + 0.03, 0.11, 0.07), 0)
        pieces.append((f"foot_{s}", vs))
        # 무릎 보호대: 종아리 뼈 머리(무릎) 앞
        knee = bone_head(arm, f"calf_{s}")
        klo, khi = girth("legs", knee.z - 0.06, knee.z + 0.06, side)
        pieces.append((f"calf_{s}", add_box(bm, ((klo.x + khi.x) / 2, khi.y + 0.012, knee.z + 0.01), (0.11, 0.045, 0.13), 1)))
        # 걷은 소매 단: 팔꿈치 바로 위에서 위팔을 두르는 두툼한 고리. 위팔 방향을 축으로 세우고, 반지름은 그 둘레
        # 꼭짓점이 축에서 떨어진 거리 (처음에 수평으로 두었더니 팔꿈치에서 옆으로 뻗은 판처럼 보였다)
        shoulder, elbow = bone_head(arm, f"upperarm_{s}"), bone_head(arm, f"lowerarm_{s}")
        axis = (elbow - shoulder).normalized()
        center = elbow - axis * 0.035
        arm_key = "arm_l" if s == "l" else "arm_r"
        near = [v.co for v, p in zip(verts, parts) if p[0] == arm_key and abs((v.co - center).dot(axis)) < 0.03]
        rad = max(((q - center) - axis * (q - center).dot(axis)).length for q in near) + 0.012
        r = bmesh.ops.create_cone(bm, segments=8, radius1=rad, radius2=rad, depth=0.05, cap_ends=False)
        bmesh.ops.rotate(bm, cent=Vector(), matrix=Vector((0, 0, 1)).rotation_difference(axis).to_matrix(), verts=r["verts"])
        bmesh.ops.translate(bm, vec=center, verts=r["verts"])
        for f in {f for v in r["verts"] for f in v.link_faces}:
            f.material_index = 2
        pieces.append((f"upperarm_{s}", list(r["verts"])))
        # 허벅지 건빵 주머니 (바깥쪽)
        tlo, thi = girth("legs", 0.5, 0.62, side)
        xo = thi.x if side > 0 else tlo.x
        pieces.append((f"thigh_{s}", add_box(bm, (xo + side * 0.016, (tlo.y + thi.y) / 2, 0.56), (0.035, 0.13, 0.15), 3)))
    # 가슴 주머니 둘 (조끼를 입으면 그 안에 든다)
    blo, bhi = girth("body", 1.22, 1.36, 0)
    vs = []
    for side in (-1, 1):
        vs += add_box(bm, (side * 0.085, bhi.y + 0.006, 1.29), (0.09, 0.02, 0.1), 3)
    pieces.append(("spine_03", vs))
    # 허리 주머니 셋 (허리띠 위 앞 양옆과 뒤)
    wlo, whi = girth("body", 0.86, 0.95, 0)
    vs = add_box(bm, (whi.x - 0.02, 0.0, 0.9), (0.05, 0.1, 0.09), 1) + add_box(bm, (wlo.x + 0.02, 0.0, 0.9), (0.05, 0.1, 0.09), 1)
    vs += add_box(bm, (0.0, wlo.y - 0.02, 0.91), (0.14, 0.05, 0.08), 1)
    pieces.append(("pelvis", vs))

    bm.verts.index_update()
    groups = [(bone, [v.index for v in vs]) for bone, vs in pieces]
    me = bpy.data.meshes.new(f"{PREFIX}{team_id}_kit")
    bm.to_mesh(me)
    bm.free()
    for m in (flat_material(f"{team_id}_boots", t["boots"], 0.7), flat_material(f"{team_id}_gear", t["gear"], 0.85), flat_material(f"{team_id}_cuff", t["uniform"], 0.95), flat_material(f"{team_id}_pocket", tuple(c * 0.9 for c in t["uniform"]), 0.95)):
        me.materials.append(m)
    ob = bpy.data.objects.new(me.name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = arm
    for bone, idx in groups:
        g = ob.vertex_groups.get(bone) or ob.vertex_groups.new(name=bone)
        g.add(idx, 1.0, "REPLACE")
    ob.modifiers.new("Armature", "ARMATURE").object = arm
    ob["hodl_gear"] = "kit"
    for p in me.polygons:
        p.use_smooth = False
    return ob


def build_vest(team_id, body, parts, arm):
    """몸통을 두르는 조끼 (몸통 판정 상자 안팎으로 2~3cm), 어깨끈, 앞 주머니. 청랑은 높은 깃"""
    t = TEAMS[team_id]
    zlo, zhi = 1.0, 1.42
    (x0, x1), (y0, y1) = body_extent(body, parts, "body", zlo, zhi)
    pad = 0.028  # 가슴 주머니(2cm)를 덮을 만큼만 (더 띄우면 몸통 판정 상자 밖으로 나간다)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    hx = min((x1 - x0) / 2 + pad, HITBOX["body"]["width"] / 2 + 0.02)
    hy = (y1 - y0) / 2 + pad
    bm = bmesh.new()
    r = bmesh.ops.create_cone(bm, segments=8, radius1=1.0, radius2=0.92, depth=1.0, cap_ends=False)
    vs = r["verts"]
    for v in vs:
        v.co = Vector((v.co.x * hx * 1.08, v.co.y * hy * 1.08, (v.co.z + 0.5) * (zhi - zlo)))
    bmesh.ops.rotate(bm, cent=Vector(), matrix=Matrix.Rotation(math.pi / 8, 3, "Z"), verts=vs)
    bmesh.ops.translate(bm, vec=Vector((cx, cy, zlo)), verts=vs)
    for side in (-1, 1):  # 어깨끈
        add_box(bm, (cx + side * hx * 0.55, cy, zhi + 0.03), (0.08, hy * 2 + 0.01, 0.07))
    for i in (-1, 0, 1):  # 앞 주머니 셋
        add_box(bm, (cx + i * 0.1, cy + hy + 0.018, zlo + 0.1), (0.085, 0.04, 0.11))
    if team_id == "wolf":  # 높은 깃
        r2 = bmesh.ops.create_cone(bm, segments=8, radius1=1.0, radius2=0.9, depth=1.0, cap_ends=False)
        for v in r2["verts"]:
            v.co = Vector((v.co.x * 0.11, v.co.y * 0.1, (v.co.z + 0.5) * 0.07))
        bmesh.ops.translate(bm, vec=Vector((cx, cy - 0.01, zhi + 0.02)), verts=r2["verts"])
    return mesh_object(f"{team_id}_vest", bm, [flat_material(f"{team_id}_vest", t["vest"], 0.85)], arm, "spine_03", "vest")


def build_pack(team_id, body, parts, arm):
    """적호의 배낭: 등에 붙은 상자와 위에 얹은 말린 침낭"""
    t = TEAMS[team_id]
    (x0, x1), (y0, y1) = body_extent(body, parts, "body", 1.05, 1.4)
    bm = bmesh.new()
    add_box(bm, ((x0 + x1) / 2, y0 - 0.085, 1.2), (0.3, 0.13, 0.36))
    r = bmesh.ops.create_cone(bm, segments=8, radius1=0.055, radius2=0.055, depth=0.34, cap_ends=True)
    bmesh.ops.rotate(bm, cent=Vector(), matrix=Matrix.Rotation(math.pi / 2, 3, "Y"), verts=r["verts"])
    bmesh.ops.translate(bm, vec=Vector(((x0 + x1) / 2, y0 - 0.085, 1.43)), verts=r["verts"])
    return mesh_object(f"{team_id}_pack", bm, [flat_material(f"{team_id}_pack", t["pack"], 0.9)], arm, "spine_03", "pack")


# ---------------------------------------------------------------- 소총 (팀 소총 '참매'를 군인 크기로 낮은 다각형으로)
# 치수는 blender/weapons_v1.py 의 참매(길이 0.98m, 총열 축 높이 0.085)를 따른다. 총 좌표: 손잡이(오른 손바닥) 가까이가
# 원점, 앞 +y, 위 +z. 옆모습 다각형을 두께만큼 밀어 낸 조각들 (삼각형 200 안).
RIFLE_AX = 0.085
RIFLE_PARTS = [
    # (옆모습 [(y, z)], 두께, 재질)
    ([(-0.125, 0.05), (0.205, 0.05), (0.205, 0.113), (0.185, 0.12), (-0.09, 0.12), (-0.125, 0.108)], 0.05, "steel"),  # 몸통
    ([(0.088, 0.05), (0.178, 0.05), (0.176, 0.028), (0.092, 0.028)], 0.054, "steel"),  # 탄창 목
    ([(0.205, RIFLE_AX - 0.033), (0.46, RIFLE_AX - 0.031), (0.46, RIFLE_AX + 0.027), (0.205, RIFLE_AX + 0.027)], 0.058, "walnut"),  # 덮개
    ([(0.46, RIFLE_AX - 0.009), (0.65, RIFLE_AX - 0.009), (0.65, RIFLE_AX + 0.009), (0.46, RIFLE_AX + 0.009)], 0.018, "steel"),  # 총열
    ([(0.6, RIFLE_AX - 0.013), (0.65, RIFLE_AX - 0.013), (0.65, RIFLE_AX + 0.013), (0.6, RIFLE_AX + 0.013)], 0.026, "dark"),  # 총구 덮개
    ([(0.47, RIFLE_AX + 0.009), (0.5, RIFLE_AX + 0.009), (0.5, RIFLE_AX + 0.03), (0.47, RIFLE_AX + 0.03)], 0.02, "steel"),  # 가스 뭉치
    ([(0.512, RIFLE_AX + 0.009), (0.528, RIFLE_AX + 0.009), (0.524, RIFLE_AX + 0.05), (0.516, RIFLE_AX + 0.05)], 0.008, "steel"),  # 가늠쇠
    ([(-0.11, 0.12), (-0.08, 0.12), (-0.08, 0.15), (-0.11, 0.15)], 0.028, "steel"),  # 가늠자
    ([(0.026, 0.05), (0.014, -0.005), (0.006, -0.065), (-0.03, -0.075), (-0.036, -0.04), (-0.024, 0.05)], 0.03, "polymer"),  # 손잡이
    ([(0.022, 0.03), (0.09, 0.03), (0.08, 0.0), (0.03, -0.003)], 0.012, "steel"),  # 방아쇠울
    ([(-0.115, 0.115), (-0.115, 0.058), (-0.17, 0.042), (-0.33, -0.04), (-0.33, 0.105), (-0.2, 0.113)], 0.045, "walnut"),  # 개머리
    ([(-0.33, -0.042), (-0.342, -0.044), (-0.342, 0.108), (-0.33, 0.107)], 0.048, "polymer"),  # 개머리판
    ([(0.095, 0.03), (0.172, 0.03), (0.188, -0.122), (0.118, -0.13)], 0.026, "polymer"),  # 탄창 (20발 곧은 상자형)
]
RIFLE_COLORS = {"steel": (0.16, 0.16, 0.17), "dark": (0.07, 0.07, 0.075), "walnut": (0.33, 0.2, 0.11), "polymer": (0.08, 0.08, 0.08)}
RIFLE_MUZZLE = (0.0, 0.65, RIFLE_AX)
RIFLE_GRIP_R = (0.0, -0.01, 0.005)  # 오른 손바닥 가운데 (손잡이)
# 자세마다: 총 원점의 자리(몸 기준, 앞 +y, 오른쪽 +x)와 돌림, 왼손이 덮개 아래를 쥐는 자리(총 좌표 y), 팔꿈치가 향하는 쪽
RIFLE_POSTURES = {
    # 몸 앞에 비스듬히: 총구가 왼쪽 앞 아래, 개머리는 오른 옆구리. 팔꿈치는 몸 옆으로 붙인다
    "ready": {"at": (0.12, 0.17, 1.08), "yaw": 28.0, "pitch": -38.0, "left_y": 0.22, "pole_r": (0.6, -0.4, -1.0), "pole_l": (-0.5, -0.3, -1.0)},
    # 개머리를 오른 어깨에, 총열은 눈 아래로 앞을 본다. 오른 팔꿈치는 옆으로, 왼 팔꿈치는 아래로
    "aim": {"shoulder": (-0.035, 0.06, 0.1), "x": 0.07, "yaw": 0.0, "pitch": 0.0, "left_y": 0.27, "pole_r": (1.0, -0.2, -0.5), "pole_l": (-0.3, 0.0, -1.0)},
}
RIFLE_KICK = {"back": 0.04, "pitch": 5.0, "rise": 0.03, "fall": 0.08}  # 쏠 때: 뒤로 m, 총구 위로 도, 오르는 초, 가라앉는 시정수 초
FINGER_RE = ("index_", "middle_", "ring_", "pinky_", "thumb_")


def rifle_matrix(pos, yaw, pitch):
    return Matrix.Translation(Vector(pos)) @ Matrix.Rotation(math.radians(yaw), 4, "Z") @ Matrix.Rotation(math.radians(pitch), 4, "X")


def rifle_rest():
    """소총 뼈(gun)의 쉬는 자세 자리 = 서 있는 자세의 총 자리 (군인 파일의 소총 메시가 이 자리에 묶인다)"""
    r = RIFLE_POSTURES["ready"]
    return rifle_matrix(r["at"], r["yaw"], r["pitch"])


class rifle_rig:
    """동작을 굽는 동안 소총 뼈와 두 팔을 놓는다. 소총 뼈(gun)는 몸통 뼈(spine_03)의 자식이라 숨 쉬는 움직임을 따른다"""

    def __init__(self, arm):
        self.arm = arm
        select_only([arm])
        bpy.ops.object.mode_set(mode="EDIT")
        inv = arm.matrix_world.inverted()
        g = rifle_rest()
        eb = arm.data.edit_bones.new("gun")
        eb.head = inv @ g.translation
        eb.tail = inv @ (g @ Vector((0, 0.1, 0)))
        eb.parent = arm.data.edit_bones["spine_03"]
        eb.use_deform = True
        bpy.ops.object.mode_set(mode="OBJECT")
        bpy.context.view_layer.update()
        self.bone_rest = arm.matrix_world @ arm.data.bones["gun"].matrix_local
        reset_pose(arm)
        W = lambda n: world_m(arm, arm.pose.bones[n]).translation
        self.len = {s: ((W(f"lowerarm_{s}") - W(f"upperarm_{s}")).length, (W(f"hand_{s}") - W(f"lowerarm_{s}")).length) for s in "lr"}
        self.rel = {}  # 자세마다 몸통 뼈 기준 총 자리
        self.grip = None
        self.hand_rel = None  # 쓰러질 때: 오른손 기준 총 자리

    def w(self, name):
        return world_m(self.arm, self.arm.pose.bones[name])

    def measure_grip(self):
        """권총을 두 손으로 쥔 장에서 손의 각도(세상 기준 = 총 기준, 총은 앞을 본다), 손목에서 손바닥까지, 손가락 굽힘"""
        g = {}
        for s in "lr":
            h = self.w(f"hand_{s}")
            palm = h.translation.lerp(self.w(f"middle_01_{s}").translation, 0.55)
            g[s] = {"rot": h.to_quaternion(), "palm": h.to_quaternion().inverted() @ (palm - h.translation)}
        g["fingers"] = {pb.name: pb.matrix_basis.copy() for pb in self.arm.pose.bones if pb.name.startswith(FINGER_RE)}
        self.grip = g

    def place(self, posture, name):
        """그 동작 첫 장의 몸에 맞춰 자세의 총 자리를 정한다 (같은 자세는 처음 정한 것을 쓴다)"""
        if posture in self.rel:
            return
        P = RIFLE_POSTURES[posture]
        if posture == "aim":
            sh = self.w("upperarm_r").translation
            butt = sh + Vector(P["shoulder"])
            G = rifle_matrix((P["x"], butt.y + 0.342, butt.z - RIFLE_AX + 0.03), P["yaw"], P["pitch"])
        else:
            G = rifle_matrix(P["at"], P["yaw"], P["pitch"])
        self.rel[posture] = self.w("spine_03").inverted() @ G
        self.rel[posture + "_pelvis"] = self.w("pelvis").inverted() @ G

    def gun_at(self, posture, name, t):
        if posture == "hand":
            return self.w("hand_r") @ self.hand_rel
        if name.startswith("hit_") and posture == "aim":
            # 겨눈 채 맞으면 소총은 골반 기준 자리에 둔다: 상체와 고개만 움찔하고 두 손은 겨눈 소총에 남는다
            # (몸통 뼈 기준으로 두면 상체를 따라 소총과 팔이 들려 팔 판정 상자 안 몫이 0.16 까지 떨어졌다)
            return self.w("pelvis") @ self.rel["aim_pelvis"]
        G = self.w("spine_03") @ self.rel[posture]
        if name == "shoot":
            K = RIFLE_KICK
            k = t / K["rise"] if t < K["rise"] else math.exp(-(t - K["rise"]) / K["fall"])
            G = G @ Matrix.Translation((0, -K["back"] * k, 0)) @ Matrix.Rotation(math.radians(K["pitch"] * k), 4, "X")
        return G

    def reach(self, s, palm_target, hand_rot, pole):
        """두 뼈 IK: 손바닥이 palm_target 에, 손이 hand_rot 각도가 되게 위팔과 아래팔을 돌린다. 닿지 못하면 뻗은 만큼만"""
        arm = self.arm
        wrist = palm_target - hand_rot @ self.grip[s]["palm"]
        a, b = self.len[s]
        S = self.w(f"upperarm_{s}").translation
        d = wrist - S
        dist = max(0.05, min(d.length, (a + b) * 0.999))
        u = d.normalized()
        c = max(-1.0, min(1.0, (a * a + dist * dist - b * b) / (2 * a * dist)))
        p = Vector(pole) - u * Vector(pole).dot(u)
        p.normalize()
        E = S + u * (a * c) + p * (a * math.sqrt(1 - c * c))
        Wt = S + u * dist
        cur = self.w(f"lowerarm_{s}").translation - S
        rotate_about_head(arm, f"upperarm_{s}", cur.rotation_difference(E - S))
        lo = self.w(f"lowerarm_{s}").translation
        cur = self.w(f"hand_{s}").translation - lo
        rotate_about_head(arm, f"lowerarm_{s}", cur.rotation_difference(Wt - lo))
        hp = arm.pose.bones[f"hand_{s}"]
        hp.matrix = arm.matrix_world.inverted() @ Matrix.LocRotScale(self.w(f"hand_{s}").translation, hand_rot, Vector((1, 1, 1)))
        bpy.context.view_layer.update()
        return d.length / (a + b)

    def pose(self, posture, name, t):
        """이번 장의 총 자리를 정하고 (서 있는 자세와 겨눈 자세면) 두 손을 소총에 붙인 뒤 소총 뼈를 놓는다"""
        arm = self.arm
        G = self.gun_at(posture, name, t)
        if posture in ("ready", "aim"):
            P = RIFLE_POSTURES[posture]
            q = G.to_quaternion()
            self.last_reach = {
                "r": self.reach("r", G @ Vector(RIFLE_GRIP_R), q @ self.grip["r"]["rot"], P["pole_r"]),
                "l": self.reach("l", G @ Vector((0.0, P["left_y"], RIFLE_AX - 0.045)), q @ self.grip["l"]["rot"], P["pole_l"]),
            }
            for n, basis in self.grip["fingers"].items():
                arm.pose.bones[n].matrix_basis = basis
            bpy.context.view_layer.update()
            if name == "idle" and self.hand_rel is None:
                self.hand_rel = self.w("hand_r").inverted() @ G
        pb = arm.pose.bones["gun"]
        pb.matrix = arm.matrix_world.inverted() @ G @ rifle_rest().inverted() @ self.bone_rest
        bpy.context.view_layer.update()


def build_rifle(arm):
    """소총 메시 (소총 뼈 gun 에 묶는다)와 총구 뼈(muzzle, gun 의 자식, 변형하지 않는다). 게임은 총구 뼈에 불꽃을 붙인다"""
    bm = bmesh.new()
    mats = list(RIFLE_COLORS)
    for prof, width, mat in RIFLE_PARTS:
        n = len(prof)
        vs = [bm.verts.new((sx * width / 2, y, z)) for sx in (-1, 1) for y, z in prof]
        left, right = vs[:n], vs[n:]
        faces = [bm.faces.new(list(reversed(left))), bm.faces.new(right)]
        for i in range(n):
            j = (i + 1) % n
            faces.append(bm.faces.new((left[i], left[j], right[j], right[i])))
        for f in faces:
            f.material_index = mats.index(mat)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.transform(bm, matrix=rifle_rest(), verts=bm.verts)
    ob = mesh_object("rifle", bm, [flat_material(f"rifle_{k}", RIFLE_COLORS[k], 0.5 if k != "walnut" else 0.7) for k in mats], arm, "gun", "rifle")
    if "muzzle" not in arm.data.bones:
        select_only([arm])
        bpy.ops.object.mode_set(mode="EDIT")
        inv = arm.matrix_world.inverted()
        eb = arm.data.edit_bones.new("muzzle")
        eb.head = inv @ (rifle_rest() @ Vector(RIFLE_MUZZLE))
        eb.tail = inv @ (rifle_rest() @ (Vector(RIFLE_MUZZLE) + Vector((0, 0.04, 0))))
        eb.parent = arm.data.edit_bones["gun"]
        eb.use_deform = False
        bpy.ops.object.mode_set(mode="OBJECT")
    return ob


# ---------------------------------------------------------------- 동작 옮기기 (Universal Animation Library)

UAL = project_path("assets", "imported", "quaternius_ual", "AnimationLibrary_Godot_Standard.glb")
ANIM_FPS = 30
# 게임에서 쓰는 이름: (동작 팩의 동작 이름, 소총 자세). 무료 판에는 소총 동작이 없어, 몸은 동작 팩의 동작을 쓰고 두 손은
# 소총에 붙인다 (rifle_arms: 소총을 몸통 뼈 기준 정한 자리에 두고 두 팔을 두 뼈 IK 로 손잡이와 덮개에 닿게 한다).
#   ready 서 있는 자세: 소총을 몸 앞에 비스듬히 낮춰 두 손으로 든다
#   aim   겨눈 자세: 개머리를 오른 어깨에 대고 눈높이로 앞을 겨눈다
#   hand  쓰러질 때: 팔은 동작 팩 그대로, 소총은 오른손을 따라간다
# 맞는 동작은 서 있는 자세와 겨눈 자세로 따로 굽는다 (움찔하는 동안에도 두 손이 소총에 있게). 차례가 중요하다:
# aim 에서 손 쥐는 모양을 재고, idle 에서 쓰러질 때 쓸 오른손과 소총의 관계를 잰다.
CLIPS = {
    "aim": ("Pistol_Idle_Loop", "aim"),  # 겨누고 숨 쉰다 (되쏘는 군인, 되풀이)
    "shoot": ("Pistol_Shoot", "aim"),  # 쏜다 (소총이 뒤로 4cm, 총구가 5도 튄다)
    "idle": ("Idle_Loop", "ready"),  # 서서 숨 쉰다 (되풀이)
    "hit_head": ("Hit_Head", "ready"),  # 머리를 맞아 고개가 젖혀진다
    "hit_chest": ("Hit_Chest", "ready"),  # 몸통이나 팔을 맞아 움찔한다
    "hit_head_aim": ("Hit_Head", "aim"),  # 겨눈 채로 머리를 맞음
    "hit_chest_aim": ("Hit_Chest", "aim"),  # 겨눈 채로 몸통, 팔을 맞음
    "death": ("Death01", "hand"),  # 뒤로 쓰러진다 (게임이 맞은 쪽 반대로 돌려 눕힌다. 일어나기는 이것을 거꾸로 튼다)
    # 움직이는 다른 사람 (기획서 3-6, 2026-11-07 더함). 동작 팩의 제자리 되풀이 동작. 게임이 걸은 거리로 동작의 진행을 정한다
    "walk": ("Walk_Loop", "ready"),  # Shift 로 천천히 걷기
    "run": ("Jog_Fwd_Loop", "ready"),  # 그냥 걷기 (게임의 '달리기' 자세, 5m/s)
    "crouch_walk": ("Crouch_Fwd_Loop", "ready"),  # 앉아 걷기 (앉아 서 있을 때는 게임이 이 동작의 첫 장에 멈춘다)
}
# 다리 맞추기(LIMB_FIX)를 걸지 않는다: 걸면 보폭이 지워진다. 두 장마다 한 장만 굽는다 (초당 15장, 사이는 게임이 잇는다).
# 처음에는 앉아 서기(Crouch_Idle_Loop)와 공중(Jump_Loop)도 넣고 모든 장을 두 팀 파일에 구웠는데 첫 로딩이 10.38MB 로 금(10MB)을
# 넘었다 (2026-11-07). 둘을 빼고 장을 반으로 줄여도 10.12MB 였다 (같은 동작이 두 팀 파일에 하나씩 들어간다). 그래서 이 셋은 두 팀
# 파일에서 빼고, 뼈대와 이 셋만 담은 assets/soldier_moves.glb 하나로 내보낸다 (게임은 방에 들어갈 때만 받는다, 첫 로딩에 들지 않음).
# 앉아 서기는 앉아 걷기의 첫 장, 공중은 뛰기의 한 장으로 대신한다
LOCO = ("walk", "run", "crouch_walk")
LOCO_STEP = 2
GRIP_CLIP = "aim"  # 이 동작(권총을 두 손으로 쥔 동작 팩 동작)의 첫 장에서 손 쥐는 각도와 손가락 굽힘을 잰다
REF_CLIP = "A_TPose"
# 팔다리 맞추기: 동작 팩의 대기 자세는 발을 넓게 벌리고 한 발을 뒤로 뺀 자세라(발이 옆으로 0.30, 뒤로 0.39m) 다리 판정 상자
# (폭 0.4, 두께 0.26)를 크게 벗어난다. 그래서 동작마다 팔다리를 뿌리(엉덩이, 어깨) 둘레로 통째로 돌려 끝(발목, 손목)의 방향을
# 쉬는 자세(판정 상자에 맞춘 자세)와 같게 한다. 무릎과 팔꿈치의 굽힘은 동작 그대로 남는다. 쓰러지기는 맞추지 않는다.
# 팔은 서 있을 때만 (맞는 동작의 팔 휘두름과 겨눈 팔은 그대로 둔다). 상체와 팔은 첫 장에서 잰 고정 회전 하나로 돌려
# 숨 쉬는 움직임과 팔 흔들림은 남기고, 다리는 장마다 맞춰 발이 땅에서 미끄러지지 않게 한다.
# 이 동작들은 골반도 쉬는 자세의 수평 자리에 두고, 낮은 쪽 발목이 쉬는 자세 높이에 오게 골반 높이를 맞춘다 (두 뼈대의 다리
# 비율이 달라 그대로 옮기면 몸이 5cm 뒤로, 발이 바닥 밑으로 7cm 들어갔다).
LIMB_FIX = {name: ("legs", "head") if name == "idle" else ("legs",) for name in CLIPS if name != "death" and name not in LOCO}
SPINE = ("spine_01", "Head")  # 상체의 숙임: 허리에서 머리로 가는 방향을 쉬는 자세와 같게 (첫 장 기준 고정 회전)
LIMBS = {
    "legs": [("thigh_l", "foot_l"), ("thigh_r", "foot_r")],
    "arms": [("upperarm_l", "hand_l"), ("upperarm_r", "hand_r")],
}


def bone_map():
    """동작 팩 뼈 이름 -> 군인 뼈 이름"""
    m = {"root": "root", "DEF-hips": "pelvis", "DEF-spine.001": "spine_01", "DEF-spine.002": "spine_02", "DEF-spine.003": "spine_03", "DEF-neck": "neck_01", "DEF-head": "Head"}
    for S, s in (("L", "l"), ("R", "r")):
        m.update({f"DEF-shoulder.{S}": f"clavicle_{s}", f"DEF-upper_arm.{S}": f"upperarm_{s}", f"DEF-forearm.{S}": f"lowerarm_{s}", f"DEF-hand.{S}": f"hand_{s}", f"DEF-thigh.{S}": f"thigh_{s}", f"DEF-shin.{S}": f"calf_{s}", f"DEF-foot.{S}": f"foot_{s}", f"DEF-toe.{S}": f"ball_{s}"})
        for f in ("index", "middle", "pinky", "ring"):
            for k in (1, 2, 3):
                m[f"DEF-f_{f}.0{k}.{S}"] = f"{f}_0{k}_{s}"
        for k in (1, 2, 3):
            m[f"DEF-thumb.0{k}.{S}"] = f"thumb_0{k}_{s}"
    return m


def import_ual():
    bpy.context.scene.render.fps = ANIM_FPS
    before, acts_before = set(bpy.data.objects), set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=UAL)
    new = [o for o in bpy.data.objects if o not in before]
    src = next(o for o in new if o.type == "ARMATURE")
    for o in new:
        if o is not src:
            bpy.data.objects.remove(o)
    actions = {}
    for a in bpy.data.actions:
        if a in acts_before:
            continue
        for name in [c[0] for c in CLIPS.values()] + [REF_CLIP]:
            if a.name == name or a.name.startswith(name + "_") or a.name.startswith(name + "."):
                actions.setdefault(name, a)
    missing = [n for n in [c[0] for c in CLIPS.values()] + [REF_CLIP] if n not in actions]
    if missing:
        raise RuntimeError(f"동작 팩에 없는 동작: {missing} (있는 것: {[a.name for a in bpy.data.actions if a not in acts_before][:60]})")
    return src, actions


def world_m(obj, pb):
    return obj.matrix_world @ pb.matrix


def reset_pose(arm):
    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"
        pb.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()


def retarget(src, actions, tgt):
    """동작을 군인 뼈대로 옮겨 굽는다. 두 뼈대를 같은 T 자세에 두고 뼈마다 세상 방향의 차이(off)를 잰 뒤, 장마다
    원본 뼈의 세상 방향에 그 차이를 곱해 군인 뼈에 넣는다. 골반의 움직임은 키 비율만큼 줄이고 몸이 보는 쪽에 맞춰 돌린다.
    돌려주는 것: {게임 이름: 군인 동작}"""
    m = {s: t for s, t in bone_map().items() if s in src.pose.bones and t in tgt.pose.bones}
    scene = bpy.context.scene
    src.animation_data_create()
    tgt.animation_data_create()
    # 기준 자세: 동작 팩은 A_TPose, 군인은 내렸던 팔을 다시 올린 T 자세 (pose_and_fit 의 회전을 거꾸로, 아래팔 먼저)
    src.animation_data.action = actions[REF_CLIP]
    scene.frame_set(int(actions[REF_CLIP].frame_range[0]))
    reset_pose(tgt)
    select_only([tgt])
    bpy.ops.object.mode_set(mode="POSE")
    for side in ("l", "r"):
        rotate_bone(tgt, f"lowerarm_{side}", Vector((1, 0, 0)), -18)
    rotate_bone(tgt, "upperarm_l", Vector((0, 1, 0)), 72)
    rotate_bone(tgt, "upperarm_r", Vector((0, 1, 0)), -72)
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.context.view_layer.update()
    # 기준 자세에서 두 뼈대의 뼈 방향을 잰다 (팔은 같은 T 자세여야 한다. 보는 쪽이 반대라 좌우 부호만 바뀐다)
    for s_, t_ in m.items():
        if t_ in ("upperarm_l", "upperarm_r", "lowerarm_l", "thigh_l", "spine_02", "Head", "clavicle_l"):
            ds = world_m(src, src.pose.bones[s_]).to_3x3() @ Vector((0, 1, 0))
            dt = world_m(tgt, tgt.pose.bones[t_]).to_3x3() @ Vector((0, 1, 0))
            print(f"기준 자세 {t_}: 동작 팩 {tuple(round(v, 2) for v in ds)} 군인 {tuple(round(v, 2) for v in dt)} 사이 {math.degrees(ds.angle(dt)):.0f}도")
    sh = world_m(src, src.pose.bones["DEF-hips"]).translation.copy()
    th = world_m(tgt, tgt.pose.bones["pelvis"]).translation.copy()
    k = th.z / sh.z
    left_s = world_m(src, src.pose.bones["DEF-thigh.L"]).translation - world_m(src, src.pose.bones["DEF-thigh.R"]).translation
    left_t = world_m(tgt, tgt.pose.bones["thigh_l"]).translation - world_m(tgt, tgt.pose.bones["thigh_r"]).translation
    yaw = math.atan2(left_t.y, left_t.x) - math.atan2(left_s.y, left_s.x)
    face = Matrix.Rotation(yaw, 3, "Z")
    # 원본 뼈의 세상 방향을 군인이 보는 쪽으로 돌려서 쓴다. 동작 팩은 -y, 군인은 +y 를 본다. 돌리지 않고 차이(off)만 곱하면
    # 원본에서 왼팔을 내리는 회전이 반대쪽을 보는 군인에게는 팔을 드는 회전이 된다 (처음에 그래서 맞는 동작에서 팔이 들렸다)
    fq = face.to_quaternion()
    src_rot = lambda s: fq @ world_m(src, src.pose.bones[s]).to_quaternion()
    off = {t: src_rot(s).inverted() @ world_m(tgt, tgt.pose.bones[t]).to_quaternion() for s, t in m.items()}
    # 뼈를 깊이 차례로 (부모가 먼저 놓여야 자식의 자리를 안다)
    depth = lambda b: 0 if b.parent is None else 1 + depth(b.parent)
    levels = {}
    for s, t in m.items():
        levels.setdefault(depth(tgt.pose.bones[t]), []).append((s, t))
    # 쉬는 자세의 팔다리 방향 (뿌리에서 끝으로)
    reset_pose(tgt)
    rest_head = world_m(tgt, tgt.pose.bones["Head"]).to_quaternion()
    rest_foot = min(world_m(tgt, tgt.pose.bones[f]).translation.z for f in ("foot_l", "foot_r"))
    rest_dir = {root: world_m(tgt, tgt.pose.bones[end]).translation - world_m(tgt, tgt.pose.bones[root]).translation for root, end in [c for chains in LIMBS.values() for c in chains] + [SPINE]}
    out = {}
    rifle = rifle_rig(tgt)
    for game_name, (src_name, posture) in CLIPS.items():
        act = actions[src_name]
        src.animation_data.action = act
        new = bpy.data.actions.new(f"{game_name}")
        tgt.animation_data.action = new
        f0, f1 = int(round(act.frame_range[0])), int(round(act.frame_range[1]))
        fixes = LIMB_FIX.get(game_name, ())

        def pose_at(f):
            scene.frame_set(f)
            reset_pose(tgt)
            for lv in sorted(levels):
                for s, t in levels[lv]:
                    pb = tgt.pose.bones[t]
                    rot = src_rot(s) @ off[t]
                    if t == "pelvis":
                        loc = th + face @ ((world_m(src, src.pose.bones[s]).translation - sh) * k)
                        if fixes:
                            loc = Vector((th.x, th.y, loc.z))
                    else:
                        loc = world_m(tgt, pb).translation
                    pb.matrix = tgt.matrix_world.inverted() @ Matrix.LocRotScale(loc, rot, Vector((1, 1, 1)))
                bpy.context.view_layer.update()

        # 상체와 팔은 첫 장에서 잰 고정 회전 하나로 (장마다 맞추면 숨 쉬는 움직임과 팔 흔들림까지 지워진다)
        const = {}
        if fixes:
            pose_at(f0)
            const[SPINE[0]] = turn_to(tgt, SPINE[0], SPINE[1], rest_dir[SPINE[0]], apply=True)
            if "head" in fixes:
                # 서 있을 때는 고개도 쉬는 자세의 각도로 (동작 팩의 대기 자세는 고개를 조금 숙여 모자 챙이 얼굴을 가렸다.
                # 얼굴이 뒤 벽과 섞여 verify 의 머리 색 검사가 ΔE 50 → 38 로 떨어졌다)
                const["Head"] = rest_head @ world_m(tgt, tgt.pose.bones["Head"]).to_quaternion().inverted()
                rotate_about_head(tgt, "Head", const["Head"])
            if game_name == GRIP_CLIP:
                rifle.measure_grip()
            if posture in ("ready", "aim"):
                rifle.place(posture, game_name)
        frames = list(range(f0, f1 + 1, LOCO_STEP if game_name in LOCO else 1))
        if frames[-1] != f1:
            frames.append(f1)  # 되풀이의 끝 장은 꼭 (처음과 이어지게)
        for f in frames:
            pose_at(f)
            if fixes:
                rotate_about_head(tgt, SPINE[0], const[SPINE[0]])
                for root, end in LIMBS["legs"]:  # 다리는 장마다 (발이 땅에서 미끄러지지 않게 늘 쉬는 자세 방향)
                    turn_to(tgt, root, end, rest_dir[root], apply=True)
                if "head" in fixes:
                    rotate_about_head(tgt, "Head", const["Head"])
                pb = tgt.pose.bones["pelvis"]
                low = min(world_m(tgt, tgt.pose.bones[b]).translation.z for b in ("foot_l", "foot_r"))
                pw = world_m(tgt, pb)
                pb.matrix = tgt.matrix_world.inverted() @ Matrix.Translation((0, 0, rest_foot - low)) @ pw
                bpy.context.view_layer.update()
            rifle.pose(posture, game_name, (f - f0) / ANIM_FPS)
            for s, t in list(m.items()) + [(None, "gun")]:
                pb = tgt.pose.bones[t]
                pb.keyframe_insert("rotation_quaternion", frame=f - f0)
                if t in ("pelvis", "gun"):
                    pb.keyframe_insert("location", frame=f - f0)
        out[game_name] = new
    tgt.animation_data.action = None
    reset_pose(tgt)
    return out


def rotate_about_head(arm, name, q):
    """뼈를 그 머리(뿌리) 둘레로 세상 기준 회전 q 만큼 돌린다 (자식 뼈는 따라 돈다)"""
    pb = arm.pose.bones[name]
    w = world_m(arm, pb)
    head = w.translation.copy()
    pb.matrix = arm.matrix_world.inverted() @ Matrix.Translation(head) @ q.to_matrix().to_4x4() @ Matrix.Translation(-head) @ w
    bpy.context.view_layer.update()


def turn_to(arm, root, end, want, apply):
    """뿌리 뼈를 돌려 뿌리에서 끝 뼈로 가는 방향을 want 와 같게 하는 회전. apply 면 돌린다"""
    v = world_m(arm, arm.pose.bones[end]).translation - world_m(arm, arm.pose.bones[root]).translation
    q = v.rotation_difference(want)
    if apply:
        rotate_about_head(arm, root, q)
    return q


def death_fall(arm, act):
    """쓰러지는 동작이 머리를 어느 쪽으로 눕히는지 (Blender x, y. 앞이 +y). 게임은 이것으로 맞은 쪽 반대로 눕도록 돌린다"""
    scene = bpy.context.scene
    arm.animation_data.action = act
    pos = []
    for f in (0, int(act.frame_range[1])):
        scene.frame_set(f)
        bpy.context.view_layer.update()
        pos.append((arm.matrix_world @ arm.pose.bones["Head"].matrix).translation.copy())
    arm.animation_data.action = None
    reset_pose(arm)
    scene.frame_set(0)
    d = pos[1] - pos[0]
    return [round(d.x, 3), round(d.y, 3), round(pos[1].z, 3)]


def render_clips(arm, clips, team_objs, hands=True):
    """동작마다 처음, 가운데, 끝 장을 옆과 앞에서 그려 한 장으로 (눈으로 본다). hands: 서 있기, 겨누기, 쏘기의 두 손 확대도"""
    scene = bpy.context.scene
    for objs in team_objs.values():
        for o in objs["gear"]:
            o.hide_render = True
    for o in team_objs["wolf"]["gear"]:
        o.hide_render = o["hodl_gear"] in ("helmet", "vest")
    files = []
    for name, act in clips.items():
        arm.animation_data.action = act
        f1 = int(act.frame_range[1])
        for label, f in (("0", 0), ("1", f1 // 2), ("2", f1)):
            scene.frame_set(f)
            for view, (x, y, yaw) in (("옆", (6, 0, math.pi / 2)), ("앞", (0, 6, math.pi))):
                scene.camera.location = (x, y, 0.95)
                scene.camera.rotation_euler = (math.radians(90), 0, yaw)
                path = os.path.join(OUT, f"동작-{name}-{label}-{view}.png")
                scene.render.filepath = path
                bpy.ops.render.render(write_still=True)
                files.append(path)
    # 두 손과 소총을 가까이 (서 있을 때, 겨눌 때, 쏠 때 가운데 장)
    cam = scene.camera
    lens = cam.data.lens
    cam.data.lens = lens * 3
    for name, f in (("idle", 0), ("aim", 0), ("shoot", int(clips["shoot"].frame_range[1]) // 3)) if hands else ():
        arm.animation_data.action = clips[name]
        scene.frame_set(f)
        bpy.context.view_layer.update()
        hand = (arm.matrix_world @ arm.pose.bones["hand_r"].matrix).translation
        for view, off in (("옆", Vector((2.2, 0.6, 0.15))), ("앞", Vector((0.5, 2.3, 0.15)))):
            cam.location = hand + off
            cam.rotation_euler = (-off).to_track_quat("-Z", "Y").to_euler()
            path = os.path.join(OUT, f"손-{name}-{view}.png")
            scene.render.filepath = path
            bpy.ops.render.render(write_still=True)
            files.append(path)
    cam.data.lens = lens
    arm.animation_data.action = None
    reset_pose(arm)
    scene.frame_set(0)
    return files


# ---------------------------------------------------------------- 판정 상자와 맞는지


def hitbox_bounds(part, side=0):
    h = HITBOX[part]
    cx = side * h.get("side", 0.0)
    return (cx - h["width"] / 2, cx + h["width"] / 2), (-h["depth"] / 2, h["depth"] / 2), h["z"]


def gear_fit(gear):
    """장비 꼭짓점이 판정 상자(헬멧은 머리, 조끼는 몸통과 팔)에서 6cm 안에 드는 몫. 판정 상자 밖으로 크게 나간 장비는
    보이는데 맞지 않는 곳이 된다 (배낭, 주머니는 겉모습만이라 재지 않는다)"""
    tol = 0.06
    rep = {}
    for o in gear:
        kind = o["hodl_gear"]
        boxes = {"helmet": [hitbox_bounds("head")], "vest": [hitbox_bounds("body"), hitbox_bounds("arms", -1), hitbox_bounds("arms", 1)]}.get(kind)
        if not boxes:
            continue
        pts = [v.co for v in o.data.vertices]
        inside = sum(1 for q in pts if any(all(b[i][0] - tol <= q[i] <= b[i][1] + tol for i in range(3)) for b in boxes)) / len(pts)
        rep[kind] = round(inside, 3)
    return rep


def fit_report(body, parts):
    """부위마다: 꼭짓점이 판정 상자(가장자리 5cm 넉넉히) 안에 드는 몫(inside)과, 부위 꼭짓점의 범위가 판정 상자를
    덮는 몫(cover, 세 축 가운데 가장 작은 것)"""
    tol = 0.05
    # 앞(+y)을 보고 선 몸의 왼팔(_l 뼈)은 -x 쪽이다. 판정 상자의 side 는 과녁이 보는 쪽에서 -1 왼쪽, 1 오른쪽
    groups = {"head": ("head", 0), "body": ("body", 0), "legs": ("legs", 0), "arm_l": ("arms", -1), "arm_r": ("arms", 1)}
    rep = {}
    for key, (part, side) in groups.items():
        pts = [v.co for v, p in zip(body.data.vertices, parts) if p[0] == key]
        b = hitbox_bounds(part, side)
        inside = sum(1 for q in pts if all(b[i][0] - tol <= q[i] <= b[i][1] + tol for i in range(3))) / len(pts)
        lo = [min(q[i] for q in pts) for i in range(3)]
        hi = [max(q[i] for q in pts) for i in range(3)]
        cover = min((min(hi[i], b[i][1]) - max(lo[i], b[i][0])) / (b[i][1] - b[i][0]) for i in range(3))
        rep[key] = {"inside": round(inside, 3), "cover": round(cover, 3), "min": [round(v, 3) for v in lo], "max": [round(v, 3) for v in hi], "verts": len(pts)}
    return rep


# ---------------------------------------------------------------- 그리기와 내보내기


def render_views(team_id, objs, show_gear, name):
    scene = bpy.context.scene
    for o in objs["gear"]:
        kind = o["hodl_gear"]
        # 장비를 입으면 헬멧과 조끼, 벗으면 모자. 배낭과 장비 묶음은 늘 보인다
        o.hide_render = (kind in ("helmet", "vest") and not show_gear) or (kind == "cap" and show_gear)
    cam = scene.camera
    shots = {"앞": (0, 6, 0, math.pi), "옆": (6, 0, 0, math.pi / 2), "뒤": (0, -6, 0, 0)}
    for label, (x, y, _, yaw) in shots.items():
        cam.location = (x, y, 0.95)
        cam.rotation_euler = (math.radians(90), 0, yaw)
        scene.render.filepath = os.path.join(OUT, f"{team_id}-{name}-{label}.png")
        bpy.ops.render.render(write_still=True)
    for o in objs["gear"]:
        o.hide_render = False


def setup_render():
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = 520, 720
    world = bpy.data.worlds.new(PREFIX + "world")
    world.color = (0.55, 0.55, 0.58)
    scene.world = world
    cam = bpy.data.objects.new(PREFIX + "cam", bpy.data.cameras.new(PREFIX + "cam"))
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = 2.1
    scene.collection.objects.link(cam)
    scene.camera = cam
    for i, (rx, rz, e) in enumerate([(50, 30, 3.0), (60, 210, 1.2)]):
        sun = bpy.data.objects.new(f"{PREFIX}sun{i}", bpy.data.lights.new(f"{PREFIX}sun{i}", "SUN"))
        sun.data.energy = e
        sun.rotation_euler = (math.radians(rx), 0, math.radians(rz))
        scene.collection.objects.link(sun)


def hitbox_overlay():
    """판정 상자를 반투명 상자로 (확인 사진에만)"""
    mat = bpy.data.materials.new(PREFIX + "hitbox")
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (1.0, 0.85, 0.1, 1.0)
    bsdf.inputs["Alpha"].default_value = 0.25
    mat.surface_render_method = "BLENDED"
    boxes = []
    for part, sides in (("legs", [0]), ("body", [0]), ("arms", [-1, 1]), ("head", [0])):
        for side in sides:
            (x0, x1), (y0, y1), (z0, z1) = hitbox_bounds(part, side)
            bm = bmesh.new()
            add_box(bm, ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), (x1 - x0, y1 - y0, z1 - z0))
            me = bpy.data.meshes.new(f"{PREFIX}hb_{part}{side}")
            bm.to_mesh(me)
            bm.free()
            me.materials.append(mat)
            ob = bpy.data.objects.new(me.name, me)
            bpy.context.scene.collection.objects.link(ob)
            boxes.append(ob)
    return boxes


def triangles(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


def export_team(team_id, arm, body, gear, fit):
    if "src" in body.data.uv_layers:
        body.data.uv_layers.remove(body.data.uv_layers["src"])
    select_only([arm, body] + gear, arm)
    arm["hodl_kind"] = "soldier"
    arm["team"] = team_id
    arm["team_name"] = TEAMS[team_id]["name"]
    arm["fit"] = json.dumps(fit)
    arm["hitbox"] = json.dumps(HITBOX)
    arm["death_fall"] = json.dumps(death_fall(arm, bpy.data.actions["death"]))
    path = project_path("assets", f"soldier_{team_id}.glb")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_extras=True,
        export_yup=True,
        export_skins=True,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_optimize_animation_size=True,
        export_apply=False,
        export_image_format="JPEG",
        export_jpeg_quality=88,
    )
    return path


def build():
    arm, meshes = import_body()
    body, scale = pose_and_fit(arm, meshes)
    parts = vertex_part(body, arm)
    skin = load_skin()
    fabric = load_fabric()
    fit = fit_report(body, parts)
    setup_render()
    os.makedirs(OUT, exist_ok=True)
    report = {"scale": round(scale, 4), "body_tris": triangles(body), "fit": fit, "teams": {}}
    # 동작: 동작 팩을 불러와 군인 뼈대로 옮겨 굽고, 동작 팩 뼈대와 그 동작은 지운다
    src, src_actions = import_ual()
    clips = retarget(src, src_actions, arm)
    for a in set(src_actions.values()) | {a for a in bpy.data.actions if a not in clips.values()}:
        bpy.data.actions.remove(a)
    bpy.data.objects.remove(src)
    # 걸음 동작은 두 팀 파일에 넣지 않는다 (마지막에 soldier_moves.glb 로 따로)
    for name in LOCO:
        bpy.data.actions.remove(clips.pop(name))
    report["clips"] = {n: round((a.frame_range[1] - a.frame_range[0]) / ANIM_FPS, 3) for n, a in clips.items()}
    report["death_fall"] = death_fall(arm, clips["death"])
    for act in clips.values():
        act.use_fake_user = True  # 쉬는 자세로 그리는 동안 어디에도 달려 있지 않아도 지워지지 않게
    team_objs = {}
    for team_id in TEAMS:
        img = paint_texture(body, parts, team_id, skin, fabric)
        t = TEAMS[team_id]
        gear = [build_headgear(team_id, t["head_on"], body, parts, arm), build_headgear(team_id, t["head_off"], body, parts, arm), build_vest(team_id, body, parts, arm), build_kit(team_id, body, parts, arm)]
        if TEAMS[team_id]["pack"]:
            gear.append(build_pack(team_id, body, parts, arm))
        gear.append(build_rifle(arm))  # 두 팀 모두 팀 소총 참매 (총구 뼈는 처음 한 번만 만든다)
        team_objs[team_id] = {"img": img, "gear": gear}
    body.data.materials.clear()
    for team_id, objs in team_objs.items():
        body.data.materials.clear()
        body.data.materials.append(textured_material(f"{team_id}_body", objs["img"]))
        for tid, other in team_objs.items():
            for o in other["gear"]:
                o.hide_render = tid != team_id
                o.hide_set(tid != team_id)
        team_fit = {**fit, "gear": gear_fit(objs["gear"])}
        path = export_team(team_id, arm, body, objs["gear"], team_fit)
        tris = triangles(body) + sum(triangles(o) for o in objs["gear"])
        report["teams"][team_id] = {"glb": os.path.relpath(path, ROOT), "bytes": os.path.getsize(path), "triangles": tris, "gear": {o["hodl_gear"]: triangles(o) for o in objs["gear"]}, "gear_fit": team_fit["gear"]}
        render_views(team_id, objs, True, "장비")
        render_views(team_id, objs, False, "맨몸")
        boxes = hitbox_overlay()
        for o in objs["gear"]:
            o.hide_render = o["hodl_gear"] != "helmet"  # 판정 상자와 겹친 사진에는 헬멧만 (머리 상자와 견준다)
        bpy.context.scene.camera.location = (0, 6, 0.95)
        bpy.context.scene.camera.rotation_euler = (math.radians(90), 0, math.pi)
        bpy.context.scene.render.filepath = os.path.join(OUT, f"{team_id}-판정상자-앞.png")
        bpy.ops.render.render(write_still=True)
        bpy.context.scene.camera.location = (6, 0, 0.95)
        bpy.context.scene.camera.rotation_euler = (math.radians(90), 0, math.pi / 2)
        bpy.context.scene.render.filepath = os.path.join(OUT, f"{team_id}-판정상자-옆.png")
        bpy.ops.render.render(write_still=True)
        for b in boxes:
            bpy.data.objects.remove(b)
        for o in objs["gear"]:
            o.hide_render = False
    report["clip_renders"] = len(render_clips(arm, clips, team_objs))
    for objs in team_objs.values():
        for o in objs["gear"]:
            o.hide_set(False)
    bpy.ops.wm.save_as_mainfile(filepath=project_path("assets", "soldier_v1.blend"), compress=True)
    report["moves"] = export_moves(arm, team_objs)
    print("soldier_v1: " + json.dumps(report, ensure_ascii=False))
    return report


def export_moves(arm, team_objs):
    """걸음 동작(LOCO)만 담은 파일: 뼈대와 동작만, 몸과 장비는 없다. 게임이 두 팀 군인의 같은 이름 뼈에 붙여 튼다.
    손 쥐는 각도는 겨누기 동작에서 재므로 모든 동작을 다시 옮긴 뒤 걸음 동작만 남긴다 (.blend 는 저장한 뒤라 바뀌지 않는다)"""
    src, src_actions = import_ual()
    clips = retarget(src, src_actions, arm)
    keep = {clips[n] for n in LOCO}
    for a in list(bpy.data.actions):
        if a not in keep:
            bpy.data.actions.remove(a)
    bpy.data.objects.remove(src)
    for name in LOCO:
        clips[name].name = name  # 첫 차례에서 지운 이름을 다시 쓴다
        clips[name].use_fake_user = True
    renders = render_clips(arm, {n: clips[n] for n in LOCO}, team_objs, hands=False)
    select_only([arm], arm)
    arm["hodl_kind"] = "soldier_moves"
    path = project_path("assets", "soldier_moves.glb")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_extras=True,
        export_yup=True,
        export_skins=True,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_optimize_animation_size=True,
        export_apply=False,
    )
    return {"glb": os.path.relpath(path, ROOT), "bytes": os.path.getsize(path), "clips": {n: round((clips[n].frame_range[1] - clips[n].frame_range[0]) / ANIM_FPS, 3) for n in LOCO}, "renders": len(renders)}


def inspect():
    arm, meshes = import_body()
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    rep = {"armature": arm.name, "meshes": {}}
    for m in meshes:
        pts = [m.matrix_world @ v.co for v in m.data.vertices]
        rep["meshes"][m.name] = {"tris": triangles(m), "min": [round(min(p[i] for p in pts), 3) for i in range(3)], "max": [round(max(p[i] for p in pts), 3) for i in range(3)]}
    print("soldier_v1 inspect: " + json.dumps(rep, ensure_ascii=False))


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    inspect() if "inspect" in args else build()
