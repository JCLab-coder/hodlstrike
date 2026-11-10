"""1인칭 손 동작의 열쇠 자세 표. blender/arms_v1.py 가 읽어 손, 무기, 부품의 움직임을 함께 굽는다.

동작은 길이 1 로 적는다 (t 는 0~1 의 진행도). 게임(client/src/view/viewmodel.js)이 무기 수치표의 시간
(꺼내기 drawTicks, 재장전 reloadTicks, 연사 간격 fireIntervalTicks, 칼 찌르기 stab.intervalTicks)에 맞춰 늘이고 줄여 게임 시계로 튼다.
빈 탄창 당김(dry)만 수치표에 시간이 없어 config.js 의 VIEWMODEL.dryTicks 를 쓴다.

열쇠 자세 한 칸:
  t      진행도
  pos    무기를 손에 든 자세(hold)에서 옮기는 양 (눈 좌표 m: +x 오른쪽, +y 앞, +z 위)
  rot    무기를 제 원점(손잡이) 둘레로 더 돌리는 각도 (도): (앞 들기, 윗면 오른쪽으로 비틀기, 총구 왼쪽으로)
  mag    탄창이 빠지는 정도 (1 이면 extras 의 travel 만큼, 2.5 면 화면 밖까지)
  bolt   노리쇠 (소총 장전 손잡이, 권총 슬라이드: 0~1 뒤로 당김. 저격총: 0~1 들어 올림, 1~2 뒤로 당김)
  trigger 방아쇠 당김 (0~1), lever 수류탄 손잡이 쇠 (0~1), pin 안전핀 빼기 (0~1, 1 이면 travel 만큼)
  hide   손에 든 물건을 숨김 (던져서 손을 떠난 수류탄), pin_hide 안전핀을 숨김 (뽑아 버림)
  R, L   오른손, 왼손이 잡는 곳: grip(손잡이, 덮개), mag(탄창), bolt(노리쇠), pin(안전핀 고리), rest(화면 밖에서 쉼)
빠진 칸은 앞 열쇠 자세의 값을 잇는다. 첫 칸의 기본값은 손에 든 자세다.
열쇠 자세 사이는 부드럽게(smoothstep) 이어진다.

sounds: 그 동작에서 소리를 낼 진행도. 게임이 그 틱에 소리를 낸다 (magOut 탄창 빼기, magIn 탄창 끼우기,
bolt 노리쇠 당겼다 놓기, boltOpen 노리쇠 열기, boltClose 노리쇠 닫기, pin 안전핀 뽑기).
"""

HOLD = {"pos": (0, 0, 0), "rot": (0, 0, 0), "mag": 0, "bolt": 0, "trigger": 0, "lever": 0, "pin": 0,
        "hide": False, "pin_hide": False, "R": "grip", "L": "grip"}

# 쏘기와 빈 탄창 당김 (총마다 튀는 정도만 다르다)
# 튀는 크기는 harness/kick.mjs 로 화면 한 장 사이 움직임을 재서 정했다 (docs/하네스.md '만들다 생긴 문제').
# 2026-10-10 처음 값(소총 4도 2.5cm, 권총 9도 2cm 를 진행도 0.25 에, 저격총 7도 4cm 를 0.04 에)은 쏘는 순간
# 한 장에 총 방향이 1.2~4.1도 바뀌어 '갑자기 너무 튄다' 는 판정을 받았다.
def fire(kick_back, kick_up_deg, bolt=1.0, peak=0.2):
    return [
        {"t": 0},
        {"t": peak, "pos": (0, -kick_back, kick_back * 0.35), "rot": (kick_up_deg, 0, 0), "trigger": 1, "bolt": bolt},
        {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0), "trigger": 0, "bolt": 0},
    ]


DRY = [
    {"t": 0},
    {"t": 0.3, "pos": (0, -0.003, 0), "trigger": 1},
    {"t": 0.55, "trigger": 1},
    {"t": 1, "pos": (0, 0, 0), "trigger": 0},
]


# 두 손 총 꺼내기: 화면 아래에서 기울어진 채 올라오고, 왼손은 끝에 덮개를 잡는다
def draw_two_hands(drop, pitch, roll):
    return [
        {"t": 0, "pos": (0.02, -0.05, -drop), "rot": (-pitch, roll, 0), "L": "rest"},
        {"t": 0.55, "pos": (0, -0.01, -0.03), "rot": (-6, 6, 0), "L": "rest"},
        {"t": 0.82, "pos": (0, 0, 0), "rot": (0, 0, 0), "L": "grip"},
        {"t": 1},
    ]


# 탄창을 왼손으로 뽑아 화면 밖에서 바꿔 끼우는 장전. empty 면 끝에 노리쇠를 당긴다 (bolt_hand 손으로).
def reload_mag(empty, tilt=(10, 25, 0), bolt_hand="L", sniper_bolt=False):
    if not empty:
        k = [
            {"t": 0},
            {"t": 0.12, "pos": (-0.03, 0, 0.02), "rot": tilt, "L": "mag"},
            {"t": 0.24, "mag": 0, "L": "mag"},
            {"t": 0.36, "mag": 1.0},
            {"t": 0.48, "mag": 2.5},
            {"t": 0.6, "mag": 2.5},
            {"t": 0.72, "mag": 1.0},
            {"t": 0.82, "mag": 0},
            {"t": 0.9, "pos": (-0.01, 0, 0.01), "rot": (tilt[0] / 3, tilt[1] / 3, 0), "L": "grip"},
            {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
        ]
        return k, {"magOut": 0.28, "magIn": 0.82}
    k = [
        {"t": 0},
        {"t": 0.1, "pos": (-0.03, 0, 0.02), "rot": tilt, "L": "mag"},
        {"t": 0.18, "mag": 0, "L": "mag"},
        {"t": 0.28, "mag": 1.0},
        {"t": 0.36, "mag": 2.5},
        {"t": 0.44, "mag": 2.5},
        {"t": 0.54, "mag": 1.0},
        {"t": 0.62, "mag": 0},
    ]
    if sniper_bolt:
        # 오른손이 손잡이를 놓고 노리쇠를 들어 올려 당겼다 밀고 내린다
        k += [
            {"t": 0.68, "pos": (-0.01, 0, 0.01), "rot": (tilt[0] / 2, tilt[1] / 2, 0), "L": "grip", "R": "bolt"},
            {"t": 0.73, "bolt": 1, "R": "bolt"},
            {"t": 0.8, "bolt": 2},
            {"t": 0.86, "bolt": 1},
            {"t": 0.9, "bolt": 0},
            {"t": 0.95, "R": "grip"},
            {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
        ]
        return k, {"magOut": 0.22, "magIn": 0.62, "boltOpen": 0.8, "boltClose": 0.88}
    k += [
        {"t": 0.7, "pos": (-0.01, 0, 0.01), "rot": (tilt[0] / 2, tilt[1] / 2, 0), bolt_hand: "bolt"},
        {"t": 0.78, "bolt": 1},
        {"t": 0.84, "bolt": 0},
        {"t": 0.93, bolt_hand: "grip"},
        {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
    ]
    return k, {"magOut": 0.22, "magIn": 0.62, "bolt": 0.8}


# 권총 장전: 탄창은 저절로 떨어지고, 왼손이 화면 밖에서 새 탄창을 가져와 밀어 넣는다
def reload_pistol(empty):
    k = [
        {"t": 0},
        {"t": 0.12, "pos": (-0.01, 0, 0.02), "rot": (12, -12, 0), "L": "rest"},
        {"t": 0.2, "mag": 0.3},
        {"t": 0.32, "mag": 2.5},
        {"t": 0.45, "mag": 2.5, "L": "mag"},
    ]
    if not empty:
        k += [
            {"t": 0.62, "mag": 1.0},
            {"t": 0.72, "mag": 0},
            {"t": 0.85, "pos": (0, 0, 0.005), "rot": (4, -4, 0), "L": "grip"},
            {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
        ]
        return k, {"magOut": 0.2, "magIn": 0.72}
    k += [
        {"t": 0.55, "mag": 1.0},
        {"t": 0.62, "mag": 0},
        {"t": 0.7, "L": "bolt"},
        {"t": 0.78, "bolt": 1},
        {"t": 0.84, "bolt": 0},
        {"t": 0.93, "pos": (0, 0, 0.005), "rot": (4, -4, 0), "L": "grip"},
        {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
    ]
    return k, {"magOut": 0.2, "magIn": 0.62, "bolt": 0.8}


# 저격총 쏘기: 튀고 나서 오른손이 노리쇠를 들어 당겼다 밀고 내린 뒤 손잡이로 돌아온다 (1.5초 안에)
SNIPER_FIRE = [
    {"t": 0},
    {"t": 0.06, "pos": (0, -0.025, 0.009), "rot": (3.5, 0, 0), "trigger": 1},
    {"t": 0.16, "pos": (0, 0, 0), "rot": (0, 0, 0), "trigger": 0},
    {"t": 0.26, "R": "bolt"},
    {"t": 0.34, "bolt": 1, "R": "bolt"},
    {"t": 0.46, "bolt": 2},
    {"t": 0.58, "bolt": 2},
    {"t": 0.66, "bolt": 1},
    {"t": 0.74, "bolt": 0},
    {"t": 0.86, "R": "grip"},
    {"t": 1},
]

KNIFE_DRAW = [
    {"t": 0, "pos": (0.05, -0.05, -0.25), "rot": (-50, 0, -20), "L": "rest"},
    {"t": 0.7, "pos": (0, 0.005, 0.005), "rot": (5, 0, 0)},
    {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
]
KNIFE_SWING = [
    {"t": 0, "L": "rest"},
    {"t": 0.2, "pos": (0.05, -0.02, 0.04), "rot": (0, -20, -30)},
    {"t": 0.45, "pos": (-0.15, 0.12, -0.02), "rot": (-20, 30, 40)},
    {"t": 0.7, "pos": (-0.05, 0.05, -0.03), "rot": (-5, 10, 10)},
    {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
]

# 칼 찌르기 (오른쪽 버튼, 1.0초): 뒤로 당겨 모았다가 칼끝을 앞으로 눕혀 화면 가운데로 곧게 내지르고, 잠깐 멈췄다가 천천히 거둔다.
# 게임은 누른 틱에 바로 판정하므로 내지른 끝은 앞쪽(진행도 0.28)에 두고, 나머지는 거두는 시간이다.
KNIFE_STAB = [
    {"t": 0, "L": "rest"},
    {"t": 0.12, "pos": (0.03, -0.08, 0.0), "rot": (10, 0, -5)},
    {"t": 0.28, "pos": (0.02, 0.2, 0.08), "rot": (-25, -20, 50)},
    {"t": 0.42, "pos": (0.02, 0.18, 0.075), "rot": (-23, -18, 47)},
    {"t": 0.75, "pos": (0, 0.03, 0.01), "rot": (-4, -3, 8)},
    {"t": 1, "pos": (0, 0, 0), "rot": (0, 0, 0)},
]

# 수류탄: 손에 든 자세는 안전핀을 이미 뽑은 것이다 (pin_hide). 꺼낼 때와 던진 뒤 새 수류탄을 올릴 때 핀을 뽑는다.
# 게임은 누르는 틱에 바로 던지므로(sim/weapon.js), 던지기 동작은 '팔을 앞으로 뿌림 → 새 수류탄을 아래에서 올림
# → 왼손으로 핀 뽑기' 순서다.
def pin_pull(t0):
    return [
        {"t": t0, "L": "pin", "pin": 0, "pin_hide": False},
        {"t": t0 + 0.15, "pin": 1, "L": "pin"},
        {"t": t0 + 0.22, "pin": 1.6, "pin_hide": True, "L": "rest"},
    ]


GRENADE_DRAW = [
    {"t": 0, "pos": (0, -0.04, -0.25), "rot": (-30, 0, 0), "L": "rest", "pin": 0, "pin_hide": False},
    {"t": 0.42, "pos": (0, 0, 0), "rot": (0, 0, 0)},
] + pin_pull(0.55) + [{"t": 1}]
GRENADE_THROW = [
    {"t": 0, "hide": True, "L": "rest", "pin_hide": True},
    {"t": 0.22, "pos": (-0.06, 0.16, -0.12), "rot": (-35, 0, 10)},
    {"t": 0.36, "pos": (0, -0.04, -0.3), "rot": (-30, 0, 0), "hide": True},
    {"t": 0.4, "hide": False, "pin": 0, "pin_hide": False},
    {"t": 0.58, "pos": (0, 0, 0), "rot": (0, 0, 0)},
] + pin_pull(0.62) + [{"t": 1}]

RIFLE_RELOAD, RIFLE_RELOAD_SOUNDS = reload_mag(False)
RIFLE_RELOAD_E, RIFLE_RELOAD_E_SOUNDS = reload_mag(True)
SNIPER_RELOAD, SNIPER_RELOAD_SOUNDS = reload_mag(False, tilt=(10, 20, 0))
SNIPER_RELOAD_E, SNIPER_RELOAD_E_SOUNDS = reload_mag(True, tilt=(10, 20, 0), sniper_bolt=True)
PISTOL_RELOAD, PISTOL_RELOAD_SOUNDS = reload_pistol(False)
PISTOL_RELOAD_E, PISTOL_RELOAD_E_SOUNDS = reload_pistol(True)

# 무기마다 동작: 이름 -> (열쇠 자세, 짚는 수, 소리)
ACTIONS = {
    "rifle": {
        "draw": (draw_two_hands(0.28, 35, 25), 13, {}),
        "fire": (fire(0.012, 1.5), 7, {}),
        "dry": (DRY, 9, {}),
        "reload": (RIFLE_RELOAD, 41, RIFLE_RELOAD_SOUNDS),
        "reloadEmpty": (RIFLE_RELOAD_E, 41, RIFLE_RELOAD_E_SOUNDS),
    },
    "sniper": {
        "draw": (draw_two_hands(0.3, 30, 20), 17, {}),
        "fire": (SNIPER_FIRE, 37, {"boltOpen": 0.4, "boltClose": 0.68}),
        "dry": (DRY, 9, {}),
        "reload": (SNIPER_RELOAD, 41, SNIPER_RELOAD_SOUNDS),
        "reloadEmpty": (SNIPER_RELOAD_E, 49, SNIPER_RELOAD_E_SOUNDS),
    },
    # 기관단총 '제비' (4-6): 소총의 동작 그대로, 쏘기 반동은 가볍게 (빠른 연사라 한 발이 짧다)
    "smg": {
        "draw": (draw_two_hands(0.26, 35, 25), 11, {}),
        "fire": (fire(0.008, 1.0), 5, {}),
        "dry": (DRY, 9, {}),
        "reload": (RIFLE_RELOAD, 41, RIFLE_RELOAD_SOUNDS),
        "reloadEmpty": (RIFLE_RELOAD_E, 41, RIFLE_RELOAD_E_SOUNDS),
    },
    "pistol": {
        "draw": (draw_two_hands(0.22, 40, 15), 11, {}),
        "fire": (fire(0.012, 3, bolt=1.0, peak=0.33), 10, {}),
        "dry": (DRY, 9, {}),
        "reload": (PISTOL_RELOAD, 33, PISTOL_RELOAD_SOUNDS),
        "reloadEmpty": (PISTOL_RELOAD_E, 33, PISTOL_RELOAD_E_SOUNDS),
    },
    "knife": {
        "draw": (KNIFE_DRAW, 11, {}),
        "swing": (KNIFE_SWING, 15, {}),
        "stab": (KNIFE_STAB, 25, {}),
    },
}
for _g in ("frag", "flash", "smoke"):
    ACTIONS[_g] = {
        "draw": (GRENADE_DRAW, 21, {"pin": 0.65}),
        "throw": (GRENADE_THROW, 31, {"pin": 0.72}),
    }

# 손에 든 자세(hold)에서 다른 값: 수류탄은 안전핀을 뽑은 채 든다
HOLD_OVERRIDE = {g: {"pin_hide": True, "pin": 1.6} for g in ("frag", "flash", "smoke")}


def smooth(x):
    return x * x * (3 - 2 * x)


def expand(keys, hold_override=None):
    """빠진 칸을 앞 열쇠 자세에서 이어 채운 열쇠 자세 목록"""
    cur = dict(HOLD)
    cur.update(hold_override or {})
    out = []
    for k in keys:
        cur = {**cur, **k}
        out.append(dict(cur))
    return out


def sample(keys, u):
    """진행도 u 에서의 값. 숫자는 부드럽게 잇고, 손 자리(R, L)와 숨김은 (앞 자세, 뒤 자세, 섞는 정도)로 돌려준다"""
    if u <= keys[0]["t"]:
        a = b = keys[0]
        e = 0.0
    elif u >= keys[-1]["t"]:
        a = b = keys[-1]
        e = 1.0
    else:
        i = max(j for j in range(len(keys) - 1) if keys[j]["t"] <= u)
        a, b = keys[i], keys[i + 1]
        e = smooth((u - a["t"]) / (b["t"] - a["t"]))
    lerp = lambda x, y: x + (y - x) * e  # noqa: E731
    out = {
        "pos": tuple(lerp(x, y) for x, y in zip(a["pos"], b["pos"])),
        "rot": tuple(lerp(x, y) for x, y in zip(a["rot"], b["rot"])),
        "e": e, "a": a, "b": b,
    }
    for k in ("mag", "bolt", "trigger", "lever", "pin"):
        out[k] = lerp(a[k], b[k])
    # 숨김은 바뀌는 열쇠 자세에 닿는 순간 바뀐다
    out["hide"] = b["hide"] if e >= 1.0 or u >= b["t"] else a["hide"]
    out["pin_hide"] = b["pin_hide"] if e >= 1.0 or u >= b["t"] else a["pin_hide"]
    return out
