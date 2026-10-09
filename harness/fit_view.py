"""1인칭 총 자리 찾기: 무기의 주요 점을 게임 화면(세로 시야각 75도, 16:9)에 투영해, 화면 목표 자리에 가장
가깝게 하는 viewOffset, viewTilt, viewYaw 를 격자로 찾는다. 찾은 값은 blender/weapons_v1.py 에 손으로 옮긴다.

  python3 harness/fit_view.py            # 소총, 저격총, 권총
  python3 harness/fit_view.py rifle

목표 자리(화면 가로, 세로 비율, 위 왼쪽이 0)는 그 시절 1인칭 화면을 따른다 (docs/화풍.md 3.1, docs/하네스.md 7장):
총구가 조준점 오른쪽 아래, 덮개 밑 왼손 자리가 화면 아래쪽, 몸통 뒤는 오른쪽 아래 구석, 개머리 끝은 화면 밖.
권총은 총구를 들거나 안쪽으로 돌리지 않게 숙임 2도 이상, 돌림 0 이하로 묶는다 (묶지 않으면 총구를 위로 드는 답이 나온다).
좌표: 무기 점은 Blender 무기 좌표(+y 앞, +z 위), 눈 좌표는 +y 앞, +x 오른쪽, +z 위. viewOffset 은 three.js 좌표(x, y 위, z 뒤).
"""

import itertools
import math
import sys

import numpy as np

TV = math.tan(math.radians(75 / 2))
TH = TV * 16 / 9

GUNS = {
    "rifle": {
        "points": {"muzzle": (0, 0.65, 0.085), "handguard": (0, 0.33, 0.05), "rear_top": (0, -0.12, 0.11),
                   "stock_end": (0, -0.34, 0.1)},
        "target": {"muzzle": (0.61, 0.67), "handguard": (0.67, 0.80), "rear_top": (0.86, 0.92)},
        "offscreen": ["stock_end"],
        "grid": dict(x=(0.12, 0.34), y=(-0.32, -0.12), z=(-0.70, -0.36), tilt=(-8, 4), yaw=(-6, 7)),
    },
    "sniper": {
        "points": {"muzzle": (0, 0.78, 0.1), "handguard": (0, 0.36, 0.055), "rear_top": (0, -0.1, 0.12),
                   "stock_end": (0, -0.41, 0.13)},
        "target": {"muzzle": (0.61, 0.67), "handguard": (0.67, 0.80), "rear_top": (0.86, 0.92)},
        "offscreen": ["stock_end"],
        "grid": dict(x=(0.12, 0.34), y=(-0.32, -0.12), z=(-0.70, -0.36), tilt=(-8, 4), yaw=(-6, 7)),
    },
    "pistol": {
        "points": {"muzzle": (0, 0.15, 0.088), "rear_top": (0, -0.04, 0.105), "grip_bottom": (0, -0.02, -0.05)},
        "target": {"muzzle": (0.57, 0.66), "grip_bottom": (0.61, 0.95)},
        "offscreen": [],
        "grid": dict(x=(0.05, 0.24), y=(-0.30, -0.09), z=(-0.60, -0.30), tilt=(-10, -2), yaw=(-6, 0)),
    },
}


def project(p):
    x, y, z = p
    if y <= 0.01:
        return (9.0, 9.0)  # 눈 뒤: 화면 밖
    return (0.5 + x / y / (2 * TH), 0.5 - z / y / (2 * TV))


def rotation(tilt, yaw):
    """Blender Rz(yaw) · Rx(tilt), weapons_v1.py 와 arms_v1.py 의 순서와 같다"""
    t, w = math.radians(tilt), math.radians(yaw)
    rx = np.array([[1, 0, 0], [0, math.cos(t), -math.sin(t)], [0, math.sin(t), math.cos(t)]])
    rz = np.array([[math.cos(w), -math.sin(w), 0], [math.sin(w), math.cos(w), 0], [0, 0, 1]])
    return rz @ rx


def screen(gun, ox, oy, oz, tilt, yaw):
    r, p = rotation(tilt, yaw), np.array([ox, -oz, oy])
    return {k: project(p + r @ np.array(v)) for k, v in GUNS[gun]["points"].items()}


def error(gun, *prm):
    sc = screen(gun, *prm)
    e = sum((sc[k][0] - t[0]) ** 2 + (sc[k][1] - t[1]) ** 2 for k, t in GUNS[gun]["target"].items())
    for k in GUNS[gun]["offscreen"]:
        if not (sc[k][0] > 1.0 or sc[k][1] > 1.0):
            e += 1.0
    return e, sc


def fit(gun):
    g = GUNS[gun]["grid"]
    best = None
    for ox, oy, oz, tilt, yaw in itertools.product(np.arange(*g["x"], 0.01), np.arange(*g["y"], 0.01), np.arange(*g["z"], 0.02),
                                                    range(g["tilt"][0], g["tilt"][1] + 1), range(g["yaw"][0], g["yaw"][1] + 1)):
        e, sc = error(gun, ox, oy, oz, tilt, yaw)
        if best is None or e < best[0]:
            best = (e, (round(float(ox), 2), round(float(oy), 2), round(float(oz), 2), tilt, yaw), sc)
    return best


if __name__ == "__main__":
    for gun in sys.argv[1:] or list(GUNS):
        e, (ox, oy, oz, tilt, yaw), sc = fit(gun)
        print(f"{gun}: viewOffset ({ox}, {oy}, {oz}), viewTilt {tilt}, viewYaw {yaw}, 어긋남 {e:.4f}")
        for k, v in sc.items():
            print(f"   {k}: 가로 {v[0]:.2f}, 세로 {v[1]:.2f}")
