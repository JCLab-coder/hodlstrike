"""1인칭 총 자리 찾기: 무기의 주요 점을 게임 화면(손과 총을 그리는 카메라, 세로 시야각 40도, 16:9)에 투영해, 화면 목표 자리에 가장
가깝게 하는 viewOffset, viewTilt, viewYaw, viewRoll 을 격자로 찾는다. 찾은 값은 blender/weapons_v1.py 에 손으로 옮긴다.

  python3 harness/fit_view.py            # 소총, 저격총, 권총
  python3 harness/fit_view.py rifle

목표 자리(화면 가로, 세로 비율, 위 왼쪽이 0)는 그 시절 1인칭 화면을 따른다 (docs/화풍.md 3.1, docs/하네스.md 7장):
소총과 저격총은 화면 오른쪽 아래 4분의 1 쯤을 크게 차지한다: 총구가 조준점 오른쪽 아래, 덮개 밑 왼손, 탄창과
오른손이 쥔 손잡이가 화면 아래 끝 안, 몸통 뒤는 오른쪽 끝, 개머리 끝은 화면 밖. (2026-10-10 두 번째 판은 작고
화면 아래에 깔려 총몸이 거의 안 보인다는 판정으로 목표를 바꿨다)
권총은 총구를 들거나 안쪽으로 돌리지 않게 숙임 2도 이상, 돌림 0 이하로 묶는다 (묶지 않으면 총구를 위로 드는 답이 나온다).
좌표: 무기 점은 Blender 무기 좌표(+y 앞, +z 위), 눈 좌표는 +y 앞, +x 오른쪽, +z 위. viewOffset 은 three.js 좌표(x, y 위, z 뒤).
"""

import itertools
import math
import sys

import numpy as np

VIEWMODEL_FOV = 40  # client/src/config.js 의 VIEW.viewmodelFov (세상은 75도)
TV = math.tan(math.radians(VIEWMODEL_FOV / 2))
TH = TV * 16 / 9

LONG_TARGET = {"muzzle": (0.58, 0.58), "handguard": (0.65, 0.68), "mag_bottom": (0.73, 0.93),
               "grip_bottom": (0.87, 0.94), "rear_top": (1.0, 0.68)}
LONG_GRID = dict(x=(0.25, 0.75), y=(-0.5, -0.15), z=(-1.2, -0.5), tilt=(-8, -2), yaw=(-6, 12), roll=(0, 24), step=0.01)  # 안쪽 돌림은 12도까지(arms_v1.py 의 총 방향 기준 좌우 12도 안). 좁은 시야각은 원근이 약해 앞을 보는 총을 끝에서 보게 되므로, 총열 길이가 보이게 안쪽으로 돌린다 (좁은 시야각은 원근이 약해 총구 끝을 가운데 쪽에 두려면 조금 돌려야 한다)
SIDE_MIN = 0.7  # 총몸 왼쪽 옆면이 눈을 마주 보는 정도(옆면 법선과 눈 쪽 방향의 내적)의 아래 끝
GUNS = {
    "rifle": {
        "points": {"muzzle": (0, 0.65, 0.085), "handguard": (0, 0.33, 0.05), "rear_top": (0, -0.12, 0.11),
                   "mag_bottom": (0, 0.18, -0.13), "grip_bottom": (0, -0.03, -0.075), "stock_end": (0, -0.34, 0.1)},
        "target": LONG_TARGET,
        "offscreen": ["stock_end"],
        "side": ((0, 0.04, 0.08), (-1, 0, 0)),  # 총몸 가운데와 왼쪽 옆면 법선
        "grid": LONG_GRID,
    },
    "sniper": {
        "points": {"muzzle": (0, 0.78, 0.1), "handguard": (0, 0.36, 0.055), "rear_top": (0, -0.1, 0.12),
                   "mag_bottom": (0, 0.11, 0.012), "grip_bottom": (0, -0.06, 0.03), "stock_end": (0, -0.41, 0.13)},
        "target": LONG_TARGET,
        "offscreen": ["stock_end"],
        "side": ((0, 0.05, 0.1), (-1, 0, 0)),
        "grid": LONG_GRID,
    },
    "pistol": {
        "points": {"muzzle": (0, 0.15, 0.088), "rear_top": (0, -0.04, 0.105), "grip_bottom": (0, -0.02, -0.05)},
        # 오른쪽 아래에서 조준점 아래 오른쪽으로 비스듬히 뻗는다: 총구는 조준점 아래 오른쪽, 손잡이 밑은 오른쪽 아래 끝 가까이.
        # 2026-10-10 저자 판정('권총이 화면 한가운데 아래에서 위로 서 있다') 뒤 바꿈. 그 전 목표(총구 0.57, 0.66, 손잡이 밑
        # 0.61, 0.95)는 두 점이 거의 같은 세로줄이라 권총을 화면 가운데에 세우는 목표였다
        # 총구는 조준점 아래 오른쪽을 겨눈다: 돌림은 바깥(오른쪽, 음수) 2~8도로 묶는다. 안쪽으로 돌리거나 크게 비틀면(-30도) 목표
        # 점은 맞아도 권총이 옆으로 누워 총구가 화면 왼쪽을 겨누는 것처럼 보였다. 오른쪽 아래에 두면 화면에서는 거기서 겨누는 점
        # 쪽으로 비스듬히 뻗어 보인다
        # 찾은 자리 (0.21, -0.2, -0.74) 에서 weapons_v1.py 에는 오른쪽 아래로 옮긴 (0.24, -0.21, -0.74) 를 쓴다 (소매를 줄이려고)
        "target": {"muzzle": (0.63, 0.65), "rear_top": (0.68, 0.71), "grip_bottom": (0.80, 0.98)},
        "offscreen": [],
        "grid": dict(x=(0.08, 0.45), y=(-0.5, -0.1), z=(-1.0, -0.4), tilt=(-8, -2), yaw=(-8, -2), roll=(-10, 10), step=0.01, zstep=0.02, z_far=-0.74),
    },
}


def project(p):
    x, y, z = p
    if y <= 0.01:
        return (9.0, 9.0)  # 눈 뒤: 화면 밖
    return (0.5 + x / y / (2 * TH), 0.5 - z / y / (2 * TV))


def rotation(tilt, yaw, roll=0):
    """Blender Rz(yaw) · Rx(tilt) · Ry(roll), weapons_v1.py 와 arms_v1.py 의 순서와 같다.
    roll 양수는 총 윗면이 오른쪽(바깥)으로 기운다"""
    t, w, r = math.radians(tilt), math.radians(yaw), math.radians(roll)
    rx = np.array([[1, 0, 0], [0, math.cos(t), -math.sin(t)], [0, math.sin(t), math.cos(t)]])
    rz = np.array([[math.cos(w), -math.sin(w), 0], [math.sin(w), math.cos(w), 0], [0, 0, 1]])
    ry = np.array([[math.cos(r), 0, math.sin(r)], [0, 1, 0], [-math.sin(r), 0, math.cos(r)]])
    return rz @ rx @ ry


def screen(gun, ox, oy, oz, tilt, yaw, roll=0):
    r, p = rotation(tilt, yaw, roll), np.array([ox, -oz, oy])
    return {k: project(p + r @ np.array(v)) for k, v in GUNS[gun]["points"].items()}


def side_facing(gun, ox, oy, oz, tilt, yaw, roll=0):
    c, n = GUNS[gun]["side"]
    R, p = rotation(tilt, yaw, roll), np.array([ox, -oz, oy])
    q = p + R @ np.array(c)
    return float(-q @ (R @ np.array(n)) / np.linalg.norm(q))


def error(gun, *prm):
    sc = screen(gun, *prm)
    e = sum((sc[k][0] - t[0]) ** 2 + (sc[k][1] - t[1]) ** 2 for k, t in GUNS[gun]["target"].items())
    for k in GUNS[gun]["offscreen"]:
        if not (sc[k][0] > 1.0 or sc[k][1] > 1.0):
            e += 1.0
    if "side" in GUNS[gun]:
        e += max(0.0, SIDE_MIN - side_facing(gun, *prm)) ** 2
    return e, sc


def fit(gun):
    """각도마다 자리 격자 전체를 numpy 로 한꺼번에 잰다"""
    g = GUNS[gun]
    gr = g["grid"]
    xs, ys, zs = np.arange(*gr["x"], gr["step"]), np.arange(*gr["y"], gr["step"]), np.arange(*gr["z"], gr.get("zstep", gr["step"]))
    # 권총은 눈에서 0.74m 넘게 (손과 소매가 작아지게. 손목 꺾임 상한 55도 때문에 팔 방향으로는 소매를 줄이지 못한다)
    if "z_far" in gr:
        zs = zs[zs <= gr["z_far"] + 1e-9]
    X, Y, Z = np.meshgrid(xs, ys, zs, indexing="ij")
    offs = np.stack([X.ravel(), -Z.ravel(), Y.ravel()], axis=1)  # three.js (x, y, z) -> 눈 좌표 (x, -z, y)
    best = None
    for tilt in range(gr["tilt"][0], gr["tilt"][1] + 1):
        for yaw in range(gr["yaw"][0], gr["yaw"][1] + 1):
            for roll in range(gr["roll"][0], gr["roll"][1] + 1, 2):
                R = rotation(tilt, yaw, roll)
                err = np.zeros(len(offs))
                for k, t in g["target"].items():
                    q = offs + R @ np.array(g["points"][k])
                    yv = np.maximum(q[:, 1], 1e-3)
                    u, v = 0.5 + q[:, 0] / yv / (2 * TH), 0.5 - q[:, 2] / yv / (2 * TV)
                    err += (u - t[0]) ** 2 + (v - t[1]) ** 2 + np.where(q[:, 1] < 0.02, 9.0, 0.0)
                for k in g["offscreen"]:
                    q = offs + R @ np.array(g["points"][k])
                    yv = np.maximum(q[:, 1], 1e-3)
                    u, v = 0.5 + q[:, 0] / yv / (2 * TH), 0.5 - q[:, 2] / yv / (2 * TV)
                    err += np.where((q[:, 1] < 0.02) | (u > 1.0) | (v > 1.0), 0.0, 1.0)
                if "side" in g:
                    c, n = g["side"]
                    q = offs + R @ np.array(c)
                    side = (-q @ (R @ np.array(n))) / np.linalg.norm(q, axis=1)
                    err += np.maximum(0.0, SIDE_MIN - side) ** 2
                i = int(np.argmin(err))
                if best is None or err[i] < best[0]:
                    ox, oy, oz = X.ravel()[i], Y.ravel()[i], Z.ravel()[i]
                    best = (float(err[i]), (round(float(ox), 2), round(float(oy), 2), round(float(oz), 2), tilt, yaw, roll))
    e, sc = error(gun, *best[1])
    return e, best[1], sc


if __name__ == "__main__":
    for gun in sys.argv[1:] or list(GUNS):
        e, (ox, oy, oz, tilt, yaw, roll), sc = fit(gun)
        print(f"{gun}: viewOffset ({ox}, {oy}, {oz}), viewTilt {tilt}, viewYaw {yaw}, viewRoll {roll}, 어긋남 {e:.4f}")
        for k, v in sc.items():
            print(f"   {k}: 가로 {v[0]:.2f}, 세로 {v[1]:.2f}")
        if "side" in GUNS[gun]:
            print(f"   총몸 옆면이 눈을 마주 보는 정도: {side_facing(gun, ox, oy, oz, tilt, yaw, roll):.2f} (아래 끝 {SIDE_MIN})")
