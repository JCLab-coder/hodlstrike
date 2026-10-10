"""두 팀 군인 v1: Quaternius Universal Base Characters(CC0) 의 남자 몸을 두 팀 군인으로 고쳐 만든다.

두 팀 (이름과 생김새는 새로 지었다. 어느 게임의 팀 외형도 본뜨지 않았다). 가라앉은 색이고 밝기와 머리 모양으로 갈린다:
  청랑 (wolf):  어두운 팀. 짙은 남색 전투복과 검은 장비. 헬멧을 쓰면 고글을 얹은 헬멧, 벗으면 털모자
  적호 (tiger): 밝은 팀. 흙빛, 모래빛 전투복. 헬멧을 쓰면 천을 씌우고 목 가리개를 늘어뜨린 헬멧, 벗으면 챙 넓은 천 모자,
                늘 메는 배낭
  둘 다 몸에서 떨어진 헐렁한 전투복(ambientCG Fabric 001 천 무늬), 팔꿈치까지 걷은 소매, 무릎 보호대, 두툼한 군화,
  가슴과 허리, 허벅지 주머니. (2026-10-10 처음 판은 쨍한 남색과 붉은색이 몸에 붙어 '쫄쫄이 슈퍼히어로 같다' 는 판정)

하는 일:
  1. 받은 몸에서 눈썹과 보조 구를 빼고, 팔을 내린 서 있는 자세로 바꿔 그 자세를 쉬는 자세로 굳힌다
     (뼈대는 그대로라 다음 수업에서 같은 제작자의 Universal Animation Library 동작을 붙인다).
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
TEAMS = {
    "wolf": {
        "name": "청랑",  # 어두운 팀: 짙은 남색과 검정
        "uniform": (0.21, 0.23, 0.28),
        "pants": (0.18, 0.2, 0.24),
        "band": (0.34, 0.39, 0.45),  # 어깨 아래 팀 표시 (가라앉은 회청색)
        "gloves": (0.07, 0.07, 0.08),
        "boots": (0.08, 0.08, 0.09),
        "belt": (0.09, 0.09, 0.1),
        "gear": (0.11, 0.11, 0.12),  # 무릎 보호대, 주머니 끈
        "vest": (0.14, 0.15, 0.17),
        "helmet": (0.15, 0.16, 0.19),
        "helmet_band": (0.08, 0.08, 0.09),
        "cap": (0.09, 0.09, 0.11),
        "lens": (0.32, 0.42, 0.46),
        "head_on": "helmet_goggles",  # 헬멧을 쓰면: 고글을 얹은 헬멧
        "head_off": "beanie",  # 벗으면: 털모자
        "pack": None,
    },
    "tiger": {
        "name": "적호",  # 밝은 팀: 흙빛, 모래빛 (게임 빛에서 희게 날아가지 않게 조금 짙고 따뜻하게)
        "uniform": (0.58, 0.46, 0.31),
        "pants": (0.52, 0.41, 0.28),
        "band": (0.5, 0.33, 0.22),
        "gloves": (0.33, 0.25, 0.17),
        "boots": (0.3, 0.22, 0.15),
        "belt": (0.38, 0.3, 0.2),
        "gear": (0.42, 0.35, 0.25),
        "vest": (0.46, 0.4, 0.28),
        "helmet": (0.54, 0.45, 0.32),  # 천을 씌운 헬멧
        "helmet_band": (0.42, 0.35, 0.25),
        "cap": (0.56, 0.46, 0.32),
        "lens": None,
        "head_on": "helmet_cloth",  # 헬멧을 쓰면: 천을 씌우고 목 가리개를 늘어뜨린 헬멧
        "head_off": "boonie",  # 벗으면: 챙 넓은 천 모자
        "pack": (0.46, 0.4, 0.29),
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
    path = project_path("assets", f"soldier_{team_id}.glb")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_extras=True,
        export_yup=True,
        export_skins=True,
        export_animations=False,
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
    team_objs = {}
    for team_id in TEAMS:
        img = paint_texture(body, parts, team_id, skin, fabric)
        t = TEAMS[team_id]
        gear = [build_headgear(team_id, t["head_on"], body, parts, arm), build_headgear(team_id, t["head_off"], body, parts, arm), build_vest(team_id, body, parts, arm), build_kit(team_id, body, parts, arm)]
        if TEAMS[team_id]["pack"]:
            gear.append(build_pack(team_id, body, parts, arm))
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
    for objs in team_objs.values():
        for o in objs["gear"]:
            o.hide_set(False)
    bpy.ops.wm.save_as_mainfile(filepath=project_path("assets", "soldier_v1.blend"), compress=True)
    print("soldier_v1: " + json.dumps(report, ensure_ascii=False))
    return report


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
