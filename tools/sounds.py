"""게임 안 소리를 만든다 (docs/기획서.md '2-1 더함. 총과 손의 소리', '2-1 더함. 폭발과 공간의 소리', docs/출처.md '소리').

모든 소리는 CC0 녹음을 잘라 다듬은 것이다. 총소리, 손 소리(꺼내기, 빈 방아쇠, 탄창, 노리쇠), 조준경은 The Free Firearm Sound
Library(총소리는 Prepared 판, 손 소리는 원본 판 Raw Master Tracks)에서, 칼, 맞는 소리, 쓰러짐, 발소리, 탄 맞는 소리, 탄피,
수류탄은 Freesound 의 CC0 녹음에서 자른다. 합성(띠로 거른 잡음의 꼬리)은 녹음을 받치는 데만 쓰고, 사인파나 삼각파 같은 순음은
쓰지 않는다 (2026-10-12 고침: 손 소리가 무기마다 정한 주파수 셋의 사인파로 '팅팅' 울렸다). 같은 씨앗이면 늘 같은 파일이 나온다.

받은 원본은 저장소 밖에 둔다 (기본 ~/bookwork/sounds-raw: ffsl/, ffsl-raw/, freesound/). 이 스크립트는 원본을 읽기만 하고
인터넷에 접속하지 않는다.

    python3 tools/sounds.py                                   # assets/sounds/*.m4a (형식은 --format, 기본은 하네스로 고른 것)
    python3 tools/sounds.py --wav /tmp/x                      # 다듬은 소리를 WAV 로만 (형식 고르기 검사용)

다듬기: 모노 48kHz, 녹음 토막은 100Hz 아래(전기 험, 손 떨림)를 거르고, 앞 무음 1ms 이하(가장 큰 크기의 10% 를 처음 넘는 곳이
1ms 안), 꼬리를 소리마다 정한 길이에서 자르고 20ms 페이드, 최고점 -1dBFS. 무기마다 무게가 다르게 들리게 손 소리의 빠르기(높이)와
띠를 다르게 한다: 저격총은 낮고 느리게, 권총은 높고 빠르게.
"""

import argparse
import json
import os
import subprocess
import sys

import numpy as np
from scipy.signal import butter, sosfilt, sosfiltfilt

RATE = 48000
PEAK_DB = -1.0
FADE = 0.020
LEAD = 0.001
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FFSL = "ffsl/x/Prepared SFX Library"
FFRAW = "ffsl-raw/Master Tracks"  # 원본 판: 총마다 손 소리 (탄창, 노리쇠, 빈 방아쇠, 안전장치)
FREE = "freesound"  # Freesound CC0, 파일 이름은 소리 번호 (docs/출처.md)

# 녹음에서 쓰는 발: (원본 파일, 발이 시작하는 곳(초), 원래 이름, 주소). 시작은 대략이고 스크립트가 그 둘레 50ms 에서 다시 찾는다
FFSL_URL = "https://opengameart.org/content/the-free-firearm-sound-library"
SHOTS = {
    "rifle": [("AK-47/C_28P.wav", 0.61), ("AK-47/C_28P.wav", 3.26), ("AK-47/C_28P.wav", 6.02)],
    "pistol": [("Walther PPQ/X_39P.wav", 1.41), ("Walther PPQ/X_39P.wav", 6.44), ("Walther PPQ/X_39P.wav", 10.66)],
    "sniper": [("1917/B_24P.wav", 1.31), ("1917/B_24P.wav", 6.73), ("Tikka/W_29P.wav", 0.58)],
}

# 멀리서 들리는 총소리 (3장, 2026-11-02): 같은 묶음의 mid distance 녹음. 같은 총을 더 멀리에서 녹음한 것이라
# 거리 차이를 흉내 내지 않고 진짜 차이를 가져온다 (docs/소리.md 2.3: 낮은 쪽 몫이 떨어지고 담에서 돌아오는 꼬리가 붙는다).
# 자른 길이가 가까운 소리보다 길다 (진짜 꼬리를 남긴다)
SHOTS_FAR = {
    "rifle": [("AK-47/C_31P.wav", 0.354), ("AK-47/C_31P.wav", 4.417)],
    "pistol": [("Walther PPQ/X_31P.wav", 1.084), ("Walther PPQ/X_31P.wav", 5.241)],
    "sniper": [("1917/B_16P.wav", 0.605), ("Tikka/W_24P.wav", 0.754)],
}
FAR_SECONDS = 1.3  # 멀리서 들리는 한 발을 자르는 길이 (초). 저격총은 FAR_SECONDS_SNIPER
FAR_SECONDS_SNIPER = 1.6


# ------------------------------------------------------------ 바탕


def load(path):
    """ffmpeg 로 풀어 48kHz 모노 실수 (왼쪽 오른쪽 평균)"""
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], capture_output=True, check=True)
    return np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)


def sos(kind, f, order=4):
    return butter(order, f, kind, fs=RATE, output="sos")


def t_axis(sec):
    return np.arange(int(sec * RATE)) / RATE


def noise(rng, sec):
    return rng.standard_normal(int(sec * RATE))


def env_exp(sec, decay, attack=0.0005):
    """attack 동안 커졌다가 decay(초, 1/e) 로 줄어든다"""
    t = t_axis(sec)
    return np.minimum(1, t / max(attack, 1e-6)) * np.exp(-t / decay)


def place(dst, src, at):
    i = int(at * RATE)
    n = min(len(src), len(dst) - i)
    if n > 0:
        dst[i : i + n] += src[:n]
    return dst


def tail(rng, sec, band, decay, gain, delay=0.0):
    """총소리의 꼬리: 띠로 거른 잡음이 길게 줄어든다 (총 자체의 울림, 공간 울림은 2-17)"""
    t = t_axis(sec)
    n = sosfilt(sos("bandpass", band, 2), noise(rng, sec))
    n = n / (np.abs(n).max() + 1e-9)
    e = np.where(t < delay, 0, np.exp(-(t - delay) / decay)) * np.minimum(1, t / 0.01)
    return gain * n * e


def finish(x, length, onset=0.1):
    """앞 무음 1ms 이하, length 에서 자르고 20ms 페이드, 최고점 -1dBFS. 앞은 가장 큰 크기의 onset 몫을 처음 넘는 곳"""
    top = np.abs(x).max()
    first = int(np.argmax(np.abs(x) > top * onset))
    start = max(0, first - int(LEAD * RATE * 0.5))
    x = x[start:]
    x = x[: int(length * RATE)].copy()
    f = int(FADE * RATE)
    x[-f:] *= np.linspace(1, 0, f) ** 2
    x *= 10 ** (PEAK_DB / 20) / (np.abs(x).max() + 1e-12)
    return x


# ------------------------------------------------------------ 녹음 토막

_sources = {}


def source(raw, rel):
    if rel not in _sources:
        _sources[rel] = load(os.path.join(raw, rel))
    return _sources[rel]


def grab(raw, rel, at, sec, high=100, search=0.05):
    """녹음 한 토막: at(초) 둘레 ±search 에서 가장 큰 크기의 10% 를 처음 넘는 곳부터 sec 초. high Hz 아래를 거르고
    (전기 험, 손 떨림), 끝 10ms 를 줄이고, 최고점 1"""
    x = source(raw, rel)
    if high:
        x = sosfiltfilt(sos("highpass", high), x)
    a = max(0, int((at - search) * RATE))
    w = x[a : int((at + search + sec) * RATE)]
    top = np.abs(w).max()
    on = a + int(np.argmax(np.abs(w) > top * 0.1))
    y = x[max(0, on - 48) : on + int(sec * RATE)].copy()
    n = min(len(y), int(0.01 * RATE))
    y[-n:] *= np.linspace(1, 0, n)
    return y / (np.abs(y).max() + 1e-12)


def ff(gun, n):
    """FFSL 원본 판의 손 소리 (총 폴더, 트랙 이름)"""
    return f"{FFRAW}/{gun}/{n}.wav"


def fs(n):
    """Freesound 소리 번호"""
    return f"{FREE}/{n}.ogg"


def hump(x):
    """천천히 커졌다 줄어든다 (스치는 소리)"""
    return x * np.sin(np.pi * np.arange(len(x)) / len(x))


def lowpass(x, f, order=4):
    return sosfilt(sos("lowpass", f, order), x)


# ------------------------------------------------------------ 총소리


def recorded_shot(raw, rel, at):
    x = load(os.path.join(raw, FFSL, rel))
    x = sosfiltfilt(sos("highpass", 40), x)
    i = int(at * RATE)
    w = x[max(0, i - int(0.05 * RATE)) : i + int(0.05 * RATE)]
    top = np.abs(w).max()
    on = max(0, i - int(0.05 * RATE)) + int(np.argmax(np.abs(w) > top * 0.1))
    return x[max(0, on - 48) : on + int(0.3 * RATE)] / (top + 1e-12)


def shot(raw, weapon, k):
    """총소리 한 발. 무기마다 녹음 층과 받침의 섞임이 다르다. 낮은 울림은 같은 녹음을 늘여 낮춘 것, 쏜 뒤의 기계음은 같은 총의
    노리쇠 녹음 (2026-10-12 까지는 사인파로 만들었다)"""
    rng = np.random.default_rng(1000 * (1 + ["rifle", "pistol", "sniper"].index(weapon)) + k)
    rel, at = SHOTS[weapon][k]
    rec = recorded_shot(raw, rel, at)
    if weapon == "rifle":
        # 중간 무게: 녹음(250Hz~3kHz 로 거름) + 0.75 빠르기로 늘여 낮춘 녹음의 300Hz 아래 + 노리쇠가 돌아오는 '척'(AK-47 원본) + 0.35초 꼬리
        out = np.zeros(int(0.6 * RATE))
        place(out, sosfilt(sos("bandpass", [250, 3000], 2), rec) * 1.4, 0)
        # 0.35 에서 0.6 으로 (2026-11-02): 낮은 쪽 몫이 8.1% 로 진짜 가까운 AK-47(15.0%)의 절반이었다. 저자가 '총소리가
        # 현실감이 떨어진다' 고 한 소리다. 0.75 로 올렸더니 변주끼리 무게중심이 1.30배로 벌어져 금(1.3배)에 걸렸다
        place(out, lowpass(stretch(rec, 0.75), 300) * 0.6, 0.001)
        place(out, 0.18 * grab(raw, ff("AK-47", "C_1"), 0.29, 0.06, 1500), 0.045 + rng.uniform(0, 0.006))
        place(out, tail(rng, 0.6, [300, 2200], 0.09, 0.22, 0.015), 0)
        return finish(out, 0.42)
    if weapon == "pistol":
        # 작고 날카롭다: 900Hz 아래를 걷고 3~9kHz 를 올린 녹음 + 슬라이드가 돌아오는 '탁'(Walther PPQ 원본) + 짧은 꼬리 (0.2초 안)
        r = sosfilt(sos("highpass", 900, 2), rec)
        bright = sosfilt(sos("bandpass", [3000, 9000], 2), rec)
        out = np.zeros(int(0.35 * RATE))
        place(out, r + 1.6 * bright, 0)
        place(out, 0.2 * grab(raw, ff("Walther PPQ", "X_9"), 2.99, 0.04, 2500), 0.03 + rng.uniform(0, 0.004))
        place(out, tail(rng, 0.3, [1500, 5000], 0.035, 0.12, 0.01), 0)
        return finish(out, 0.2)
    # 저격총: 무겁다. 녹음 + 0.45 빠르기로 늘인 녹음의 150Hz 아래(길게 떨어지는 낮은 울림) + 0.8 빠르기의 400Hz 아래 + 낮은 꼬리 1초
    out = np.zeros(int(1.4 * RATE))
    place(out, rec * 0.9, 0)
    low = lowpass(stretch(rec, 0.45), 150)
    place(out, low / (np.abs(low).max() + 1e-12) * 1.3 * np.exp(-np.arange(len(low)) / RATE / 0.5), 0.001)
    mid = lowpass(stretch(rec, 0.8), 400)
    place(out, mid / (np.abs(mid).max() + 1e-12) * 0.4, 0.0)
    place(out, tail(rng, 1.4, [60, 500], 0.32, 0.45, 0.02), 0)
    place(out, tail(rng, 1.4, [400, 1600], 0.12, 0.12, 0.02), 0)
    return finish(out, 1.15)


def far_shot(raw, weapon, k):
    """멀리서 들리는 총소리 한 발: mid distance 녹음을 그대로 자른다. 꼬리를 합성으로 붙이지 않는다
    (담과 건물에서 돌아오는 소리가 녹음에 이미 있다). 40Hz 아래만 거르고 최고점을 -1dBFS 로 맞춘다"""
    rel, at = SHOTS_FAR[weapon][k]
    x = sosfiltfilt(sos("highpass", 40), source(raw, os.path.join(FFSL, rel)))
    i = int(at * RATE)
    w = x[max(0, i - int(0.05 * RATE)) : i + int(0.05 * RATE)]
    top = np.abs(w).max()
    on = max(0, i - int(0.05 * RATE)) + int(np.argmax(np.abs(w) > top * 0.1))
    sec = FAR_SECONDS_SNIPER if weapon == "sniper" else FAR_SECONDS
    return finish(x[max(0, on - 48) : on + int((sec + 0.1) * RATE)] / (top + 1e-12), sec)


# ------------------------------------------------------------ 손 소리 (FFSL 원본 판, 같은 총의 녹음)

# 무기마다 무게: 녹음을 이 빠르기로 (1 보다 작으면 길고 낮다). 띠는 VOICE
WEIGHT = {"rifle": 1.0, "pistol": 1.2, "sniper": 0.8, "knife": 1.0}

# 무기마다 소리의 자리 (띠): 소총은 가운데, 권총과 칼은 높게, 저격총은 낮게. 손 소리와 총소리 몸통을 이 띠로 걸러
# 무기끼리 대역 지문이 겹치지 않게 한다 (harness/soundtap.mjs 의 '대역 지문 거리')
VOICE = {
    "rifle": ("bandpass", [250, 3500]),
    "pistol": ("highpass", 1800),
    "sniper": ("lowpass", 2000),
    "knife": ("highpass", 3000),
}


def voice(x, w, act=""):
    if w == "knife" and act == "stab":
        return sosfilt(sos("lowpass", 1500, 2), x)  # 찌르기는 휘두르기와 다르게 낮다
    if w == "knife" and act == "draw":
        return sosfilt(sos("highpass", 6500, 2), x)  # 칼집에서 빼는 소리는 가장 높다 (권총 꺼내기와 겹치지 않게)
    if w == "pistol" and act == "draw":
        return sosfilt(sos("bandpass", [2200, 5500], 2), x)
    kind, f = VOICE[w]
    return sosfilt(sos(kind, f, 2), x)


def heavy(x, gain=0.45):
    """무거운 쇠붙이의 몸통: 같은 녹음을 반 빠르기로 늘인 250Hz 아래를 얹는다 (저격총 손 소리)"""
    low = lowpass(stretch(x, 0.5), 250)
    out = np.zeros(max(len(x), len(low)))
    out[: len(x)] += x
    out[: len(low)] += gain * low / (np.abs(low).max() + 1e-12)
    return out


def hand(raw, name, k):
    act, w = name.split("_")
    x = stretch(hand_raw(raw, act, w, k), WEIGHT[w])
    length = len(x) / RATE
    if w == "sniper" and act != "draw":
        x = heavy(x)
    # 찌르기는 '휙' 이 천천히 커져, 10% 를 처음 넘는 곳 뒤의 작은 골이 인코딩 뒤 10% 아래로 내려가 앞 무음이 5.8ms 로 재졌다
    return finish(voice(x, w, act), length, 0.3 if act == "stab" else 0.1)


AK, PPQ, TIKKA, M1917 = "AK-47", "Walther PPQ", "Tikka", "1917"


def hand_raw(raw, act, w, k):
    g = lambda rel, at, sec, high=100: grab(raw, rel, at, sec, high)  # noqa: E731
    out = np.zeros(int(1.2 * RATE))
    if act == "draw":
        if w == "rifle":  # 멜빵이 스치고(소매 천 소리) 조정간을 '착' (AK-47 C_6)
            place(out, hump(g(fs(19291), 0.6, 0.42)) * 0.45, 0)
            place(out, g(ff(AK, "C_6"), 0.36, 0.12), 0.33)
            return out[: int(0.5 * RATE)]
        if w == "pistol":  # 가죽집에서 빼고 손에 쥐는 소리 (Freesound 239959)
            place(out, g(fs(239959), 0.70, 0.6), 0)
            return out[: int(0.6 * RATE)]
        if w == "sniper":  # 무거운 몸통이 길게 스치고(천 소리를 0.6 빠르기로) 안전장치 '딸깍' (Tikka W_17)
            place(out, hump(stretch(g(fs(19291), 0.9, 0.42), 0.6)) * 0.5, 0)
            place(out, g(ff(TIKKA, "W_17"), 0.40, 0.12), 0.6)
            return out[: int(0.8 * RATE)]
        # 칼: 칼집에서 빼는 '스릉' (Freesound 466216, 329365)
        place(out, g(fs(466216), 0.03, 0.2), 0)
        place(out, g(fs(329365), 0.0, 0.2) * 0.6, 0.05)
        return out[: int(0.26 * RATE)]
    if act == "dry":
        rel, at, sec = {"rifle": (ff(AK, "C_7"), 0.33, 0.12), "pistol": (ff(PPQ, "X_18"), 0.58, 0.06), "sniper": (ff(TIKKA, "W_13"), 0.41, 0.22)}[w]
        return g(rel, at, sec)
    if act == "magout":
        rel, at, sec = {"rifle": (ff(AK, "C_11"), 0.23, 0.3), "pistol": (ff(PPQ, "X_5"), 1.35, 0.22), "sniper": (ff(TIKKA, "W_5"), 1.08, 0.22)}[w]
        return g(rel, at, sec)
    if act == "magin":
        rel, at, sec = {"rifle": (ff(AK, "C_10"), 0.21, 0.18), "pistol": (ff(PPQ, "X_4"), 0.86, 0.12), "sniper": (ff(TIKKA, "W_4"), 1.17, 0.2)}[w]
        return g(rel, at, sec)
    if act == "bolt":
        if w == "rifle":  # 장전 손잡이를 당겼다 놓는 한 번 (AK-47 C_2, 탄창 없이)
            return g(ff(AK, "C_2"), 0.27, 0.36)
        return g(ff(PPQ, "X_21"), 0.67, 0.2)  # 권총 슬라이드 한 번 (Walther PPQ X_21)
    if act == "boltopen":  # 저격총 노리쇠를 들고(Tikka W_6) 뒤로 (W_9)
        place(out, g(ff(TIKKA, "W_6"), 4.25, 0.14), 0)
        place(out, g(ff(TIKKA, "W_9"), 0.30, 0.2), 0.11)
        return out[: int(0.32 * RATE)]
    if act == "boltclose":  # 앞으로 밀고(Tikka W_12) 눕힌다 (Springfield 1917 B_6)
        place(out, g(ff(TIKKA, "W_12"), 0.53, 0.18), 0)
        place(out, g(ff(M1917, "B_6"), 0.35, 0.16), 0.14)
        return out[: int(0.32 * RATE)]
    if act == "swing":  # 칼 휘두르기: 막대를 휘두른 '휙'(Freesound 728718) 에 쇠붙이가 가르는 소리(475136)를 얹는다
        place(out, g(fs(728718), [0.89, 4.45][k], 0.3), 0)
        place(out, g(fs(475136), 0.13, 0.25) * 0.35, 0.02)
        return out[: int(0.32 * RATE)]
    if act == "stab":  # 칼 찌르기: 짧은 '휙'을 0.75 빠르기로 낮추고 소매 천 소리
        place(out, stretch(g(fs(728718), [6.22, 3.36][k], 0.16), 0.75), 0)
        place(out, g(fs(19291), 0.8, 0.12) * 0.3, 0.02)
        return out[: int(0.2 * RATE)]
    raise ValueError(f"{act}_{w}")


# ------------------------------------------------------------ 발소리 (사람이 걸은 녹음에서 걸음을 하나씩 자른다, 3장)

# 2026-11-02: 저자가 '탁탁탁 하는 딱딱한 클릭 같다' 고 했다. 앞의 판은 녹음 한둘을 대역만 바꿔 다섯 재질로 만들고
# 재질마다 변주를 3~4개만 두어, 변주끼리 파형 상관이 0.97 까지 닮았다 (docs/소리.md 3.1 의 '앞의 판').
# 이제 바닥마다 서로 다른 CC0 걸음 녹음을 두고, 사람이 걷는 녹음에서 걸음을 하나씩 잘라 재질마다 여덟 개를 만든다.
# 대역을 바꾸지 않는다: 신발 밑창과 바닥의 낮은 몸통(80~350Hz)과 뒤꿈치와 앞꿈치가 두 번 닿는 꼴이 녹음에 이미 있다.

# 재질: [(Freesound 번호, 그 녹음에서 몇 번째 걸음인지)...] (docs/출처.md)
FOOTSTEPS = {
    # 다진 흙: 자갈과 흙. 등산화 자갈(556002), 바깥 자갈(505831), 자갈(429182), 흙과 자갈(352870), 한 걸음 녹음 셋
    "dirt": [(556002, 0), (556002, 9), (505831, 2), (429182, 10), (352870, 4), (488070, 0), (487866, 1), (223154, 0)],
    # 돌: 돌 바닥(637555), 돌계단(811375), 돌과 운동화(677069), 등산화와 돌(521590)
    "stone": [(637555, 1), (637555, 5), (811375, 3), (811375, 11), (677069, 2), (677069, 12), (521590, 1), (521590, 4)],
    # 닳은 타일: 타일 바닥(117631), 낡은 콘크리트 판(868548), 콘크리트(459964)
    "tile": [(117631, 3), (117631, 6), (868548, 1), (868548, 4), (459964, 2), (459964, 10), (117631, 0), (868548, 2)],
    # 녹슨 철판: 쇠판과 양철(466618), 쇠 계단(749712, 749713), 쇠 바닥(834029, 463811)
    # 쇠 걸음은 실제로 울린다. 쇠 계단 녹음(749712, 749713)과 쇠 바닥(834029)의 걸음은 줄 음 몫이 30% 를 넘어
    # 받아만 두고 쓰지 않았다. 쇠판과 양철(466618), 쇠 바닥(463811)에서 줄 음 몫 0.5% 아래인 걸음을 골랐고,
    # 무게중심이 100Hz 에서 865Hz 까지 벌어지게 (쇠판을 어디를 밟는지에 따라 다르다) 골랐다 (2026-11-02)
    "metal": [(466618, 2), (466618, 18), (466618, 26), (466618, 11), (466618, 1), (463811, 5), (463811, 7), (463811, 9)],
    # 나무: 군화와 판자(463670), 나무 바닥(543685), 나무 위 걸음(682774), 빈 나무(459970)
    "wood": [(463670, 2), (463670, 5), (543685, 3), (543685, 12), (682774, 2), (682774, 6), (459970, 4), (543685, 7)],  # 459970 의 19, 7번째 걸음은 146Hz 로 울려(줄 음 몫 42~57%) 다른 녹음으로 바꿨다
}
STEP_MAX = 0.30  # 한 걸음을 자르는 가장 긴 길이 (초)
STEP_MIN = 0.12  # 이보다 짧게밖에 못 자르면 그 걸음은 쓰지 않는다 (다음 걸음이 바로 붙은 곳)
STEP_QUIET_DB = -12.0  # 묶음 안에서 이보다 작은 변주는 끌어올린다 (걸음마다 크기가 흔들려야 하지만 안 들리면 안 된다)


def onsets(x, share=0.2, gap=0.14, win=0.01):
    """소리가 시작하는 자리들 (초): win 초 크기가 문턱(가장 큰 크기 × share)을 넘는 곳, 서로 gap 초 넘게 떨어진 것"""
    n = int(win * RATE)
    e = np.sqrt(np.convolve(x * x, np.ones(n) / n, mode="same"))
    th = e.max() * share
    above = e > th
    out = []
    last = -1e9
    for i in range(1, len(e)):
        if above[i] and not above[i - 1] and i / RATE - last > gap:
            last = i / RATE
            out.append(last)
    return out


def step_cut(raw, rel, index):
    """녹음의 index 번째 걸음. 다음 걸음 앞에서 자르고 끝 15ms 를 줄인다. 크기는 그대로 둔다 (묶음에서 함께 맞춘다).
    60Hz 아래만 거른다: 100Hz 로 거르면 신발 밑창과 바닥의 몸통(80~350Hz)이 깎인다"""
    x = sosfiltfilt(sos("highpass", 60), source(raw, rel))
    o = onsets(x)
    if index >= len(o):
        raise ValueError(f"{rel}: {index} 번째 걸음이 없다 (걸음 {len(o)}개)")
    start = max(0.0, o[index] - 0.004)
    end = min(start + STEP_MAX, o[index + 1] - 0.015 if index + 1 < len(o) else start + STEP_MAX)
    if end - start < STEP_MIN:
        raise ValueError(f"{rel}: {index} 번째 걸음이 너무 짧다 ({end - start:.3f}초)")
    y = x[int(start * RATE) : int(end * RATE)].copy()
    # 앞 무음 1ms 이하 (finish 와 같은 규칙): 걸음 시작을 10ms 창으로 찾으므로 봉우리까지 몇 ms 가 남는다.
    # 그대로 두니 실제 크롬에서 풀었을 때 앞 무음이 8.9ms 로 재졌다 (금 5ms, 2026-11-02)
    top = np.abs(y).max()
    first = int(np.argmax(np.abs(y) > top * 0.1))
    y = y[max(0, first - int(LEAD * RATE * 0.5)) :].copy()
    n = int(0.015 * RATE)
    y[-n:] *= np.linspace(1, 0, n) ** 2
    return y


def footsteps(raw):
    """바닥 재질마다 변주 여덟. 묶음 안에서 가장 큰 변주가 -1dBFS 가 되게 한 배율을 모두에게 같이 걸어,
    걸음마다 크기가 다른 것을 그대로 남긴다 (변주마다 따로 -1dBFS 로 맞추면 크기 흩어짐이 0 이 된다)"""
    out = {}
    for mat, specs in FOOTSTEPS.items():
        clips = [step_cut(raw, fs(i), k) for i, k in specs]
        top = max(np.abs(c).max() for c in clips)
        g = 10 ** (PEAK_DB / 20) / (top + 1e-12)
        for n, c in enumerate(clips, 1):
            y = c * g
            peak = np.abs(y).max()
            if 20 * np.log10(peak + 1e-12) < STEP_QUIET_DB:
                y = y * (10 ** (STEP_QUIET_DB / 20) / peak)
            out[f"footstep_{mat}_{n}"] = y
    return out


# ------------------------------------------------------------ 맞는 소리, 쓰러짐, 발소리, 탄 맞는 소리, 탄피, 조준경 (녹음)

# 이름: (변주마다 [(녹음, 자리(초), 길이, 크기, 놓을 자리(초))...], 자를 길이)
FOLEY = {
    # 칼이 사람에 닿음: 멜론을 찌른 녹음 (Freesound 344404, 411742)
    "knifehit_body": ([[(fs(344404), 0.35, 0.3, 1, 0)], [(fs(411742), 0.38, 0.35, 1, 0), (fs(344404), 0.35, 0.3, 0.5, 0.01)]], 0.35),
    # 칼이 벽에 닿음 (504618)
    "knifehit_world": ([[(fs(504618), 0.31, 0.3, 1, 0)]], 0.3),
    # 탄이 몸에 박히는 둔한 소리 (344409 의 세 번)
    "hit_body": ([[(fs(344409), 0.94, 0.25, 1, 0)], [(fs(344409), 2.59, 0.25, 1, 0)], [(fs(344409), 4.16, 0.25, 1, 0)]], 0.25),
    # 머리(헬멧)에 맞음: 장갑 낀 손이 헬멧을 친 녹음(276600) 에 둔한 소리를 조금
    "hit_head": ([[(fs(276600), 0.22, 0.3, 1, 0), (fs(344409), 0.94, 0.2, 0.35, 0.004)]], 0.3),
    # 쓰러지는 몸과 장비: 몸이 흙바닥에 떨어짐(504626, 82027, 346694), 배낭(467118), 작은 쇠붙이(259553)
    "fall_body": (
        [
            [(fs(504626), 0.11, 1.1, 1, 0), (fs(467118), 0.40, 0.4, 0.5, 0.15), (fs(259553), 0.41, 0.4, 0.2, 0.22)],
            [(fs(82027), 0.0, 0.35, 1, 0), (fs(346694), 0.47, 0.4, 0.8, 0.12), (fs(467118), 0.40, 0.4, 0.5, 0.1)],
        ],
        1.1,
    ),
    # 탄이 돌과 회벽에: 도끼로 콘크리트를 친 '탁'(321477) 과 돌이 떨어지며 부스러지는 소리(513694)
    "impact_stone": ([[(fs(321477), 0.0, 0.16, 1, 0), (fs(513694), 0.10, 0.2, 0.5, 0.01)], [(fs(513694), 0.10, 0.25, 1, 0), (fs(223154), 0.01, 0.15, 0.4, 0)]], 0.25),
    # 나무: 판자를 친 소리 (569723, 547414, 381617)
    "impact_wood": ([[(fs(569723), 0.0, 0.15, 1, 0), (fs(547414), 0.14, 0.12, 0.5, 0.005)], [(fs(381617), 0.12, 0.25, 1, 0)]], 0.25),
    # 쇠: 쇠 손수레가 바닥에 떨어진 소리(532874) 와 도끼로 친 소리(321482)
    "impact_metal": ([[(fs(532874), 0.05, 0.3, 1, 0), (fs(321482), 0.18, 0.3, 0.5, 0)], [(fs(321482), 0.18, 0.35, 0.6, 0), (fs(532874), 0.05, 0.3, 1, 0)]], 0.3),
    # 다진 흙: 둔한 '툭' 과 흙먼지 (무거운 몸이 흙바닥에 쓰러진 녹음 504626, 82027 의 앞머리와 자갈 223154). 낮은 띠만
    "impact_dirt": ([
        [(fs(504626), 0.11, 0.22, 1, 0), (fs(223154), 0.01, 0.16, 0.3, 0.004)],
        [(fs(82027), 0.0, 0.22, 0.9, 0), (fs(223154), 0.01, 0.16, 0.3, 0.0)],
    ], 0.28, {"band": [50, 1700], "speed": 0.9}),
    # 닳은 타일: 날카로운 '딱' 과 깨진 조각 (321477, 513694). 돌보다 높은 띠로
    "impact_tile": ([
        [(fs(321477), 0.0, 0.16, 1, 0), (fs(513694), 0.10, 0.2, 0.55, 0.008)],
        [(fs(513694), 0.10, 0.22, 0.9, 0), (fs(321477), 0.0, 0.14, 0.7, 0)],
    ], 0.22, {"band": [420, 13000], "speed": 1.2}),
    # 탄피가 바닥에: 탁자에 던진 탄피(370805), 책상에 떨어진 .30 탄피(205126)
    "shell": ([[(fs(370805), 0.12, 0.3, 1, 0)], [(fs(205126), 7.36, 0.3, 1, 0)], [(fs(205126), 0.46, 0.25, 1, 0)]], 0.3),
    # 조준경 켜고 끄기: 안전장치 '딸깍' (Springfield 1917 B_7, B_8)
    "scope_on": ([[(ff(M1917, "B_7"), 1.90, 0.1, 1, 0)]], 0.1),
    "scope_off": ([[(ff(M1917, "B_8"), 0.59, 0.1, 1, 0)]], 0.1),
}


def foley(raw, name, k):
    """녹음 토막을 겹쳐 소리 하나. 이름에 shape 가 있으면 섞은 뒤 빠르기(speed)와 띠(band)를 매긴다
    (바닥 재질마다 다른 발소리와 맞은 소리를 같은 녹음에서 만드는 데 쓴다, 기획서 2-2-6)"""
    spec = FOLEY[name]
    layers, length = spec[0], spec[1]
    shape = spec[2] if len(spec) > 2 else None
    out = np.zeros(int((length + 0.2) * RATE))
    for rel, at, sec, gain, put in layers[k]:
        place(out, gain * grab(raw, rel, at, sec), put)
    if shape:
        if "speed" in shape:
            out = stretch(out, shape["speed"])
        if "band" in shape:
            out = sosfilt(sos("bandpass", shape["band"], 2), out)
    return finish(out, length)


# ------------------------------------------------------------ 수류탄 (2-17, 2026-10-12 녹음으로)

# 2026-11-02: 폭발과 섬광의 앞소리로 쓰던 총 녹음(산탄총을 반 빠르기로 늘인 것, .380 권총 한 발)은 쓰지 않는다.
# 진짜 바깥 폭발과 진짜 섬광 수류탄 녹음으로 바꿨다 (grenade 함수).


def stretch(x, k):
    """빠르기 k 배로 (k < 1 이면 길고 낮다). 사이를 곧게 잇는다"""
    n = int(len(x) / k)
    return np.interp(np.arange(n) * k, np.arange(len(x)), x)


# 파편 알갱이: 돌, 자갈, 탄피 녹음에서 2~6ms 씩
GRAINS = [(fs(513694), 0.10, 0.3), (fs(321477), 0.0, 0.16), (fs(223154), 0.01, 0.15), (fs(370805), 0.12, 0.3)]


def debris(raw, rng, sec, count, start, end):
    """파편이 흩어지는 자잘한 소리: 녹음 알갱이를 아무렇게나 흩뿌린다 (뒤로 갈수록 작다)"""
    out = np.zeros(int(sec * RATE))
    srcs = [grab(raw, *g) for g in GRAINS]
    times = np.sort(rng.uniform(start, end, count))
    for t in times:
        g = 0.9 * np.exp(-(t - start) / (end - start) * 2.2) * rng.uniform(0.4, 1.0)
        src = srcs[rng.integers(len(srcs))]
        n = int(rng.uniform(0.002, 0.006) * RATE)  # 짧게: 5ms 창에서는 솟고, 먹먹함을 재는 권총의 60ms 창에는 작다
        i = rng.integers(0, max(1, min(len(src), int(0.08 * RATE)) - n))
        grain = sosfilt(sos("bandpass", [2500, 8000], 2), src[i : i + n] * np.hanning(n))
        place(out, g * grain / (np.abs(grain).max() + 1e-9), t)
    return out


def even(x, tau, win=0.05):
    """녹음의 크기 흔들림을 고르게 펴고(50ms 크기로 나눈다) 1/e tau 초로 줄어들게 한다. 늘인 폭발 녹음의 낮은 울림이
    처음 0.3초 안에 꺼졌다 차오르는 골(30~60Hz 가 20dB 가까이 꺼짐)이 생겨 '긴 충격' 이 판마다 끊겼다 (2026-10-12)"""
    n = int(win * RATE)
    rms = np.sqrt(np.convolve(x * x, np.ones(n) / n, mode="same")) + 1e-9
    y = x / rms
    t = np.arange(len(x)) / RATE
    y *= np.minimum(1, t / 0.005) * np.exp(-t / tau)
    return y / (np.abs(y).max() + 1e-12)


def loop(x, sec, fade=0.1):
    """녹음을 겹쳐 이어 sec 초로 (이음마다 fade 초 겹친다)"""
    f = int(fade * RATE)
    out = x.copy()
    while len(out) < sec * RATE:
        w = np.linspace(0, 1, f)
        out = np.concatenate([out[:-f], out[-f:] * (1 - w) + x[:f] * w, x[f:]])
    return out[: int(sec * RATE)]


def grenade(raw, name, k=0):
    rng = np.random.default_rng(7000 + 97 * ["frag", "fragfar", "flash", "smoke", "throw", "pin", "bounce"].index(name) + k)
    if name == "frag":
        # 폭발 (2026-11-02 고침): 진짜 바깥 폭발 녹음을 바탕에 둔다. 첫 변주는 들판에서 터진 수류탄(752629),
        # 둘째는 숲에서 터진 폭발(530162)이고 숲의 긴 되울림은 0.35초로 줄인다 (공간 울림은 게임이 선 자리에 맞게 건다).
        # 앞의 판은 산탄총 한 발을 반 빠르기로 늘인 것을 앞소리로 썼다: 저자가 '현실감이 떨어진다' 고 한 소리다.
        src, cut = [(fs(752629), 2.2), (fs(530162), 2.0)][k]
        blast = grab(raw, src, 0.0, cut, 30)
        if k == 1:
            t = t_axis(len(blast) / RATE)
            blast = blast * np.minimum(1, np.maximum(0, 1 - (t - 0.25) / 0.35))
        low = even(lowpass(stretch(blast, 0.5), 120), 0.6)
        hi = sosfilt(sos("highpass", 3000), blast) * np.exp(-np.arange(len(blast)) / RATE / 0.08)
        body = sosfilt(sos("highpass", 35), lowpass(blast, 1500, 8)) + hi
        out = np.zeros(int(3.0 * RATE))
        place(out, body * 1.6, 0)
        place(out, low * 0.9, 0.0)
        place(out, debris(raw, rng, 2.0, 46, 0.15, 1.5) * 0.3, 0)
        # 합성 꼬리는 받침으로만 (0.22 에서 0.08 로, 2026-11-02): 진짜 바깥 폭발 녹음에 꼬리가 이미 있고,
        # 합성 꼬리가 크면 가까운 폭발이 먼 폭발보다 꼬리가 길어진다 (거꾸로다)
        place(out, tail(rng, 2.2, [80, 900], 0.45, 0.08, 0.03), 0)
        return finish(out, 2.2)
    if name == "fragfar":
        # 멀리서 터진 폭발 (3장, 2026-11-02): 건물 사이에서 멀리 터지는 폭발을 녹음한 것(613671)에서 터짐 하나.
        # 낮은 쪽이 없고 꼬리가 길다 (docs/소리.md 2.3). 꼬리를 합성으로 붙이지 않는다
        blast = grab(raw, fs(613671), [0.517, 1.766][k], 1.7, 30)
        return finish(sosfilt(sos("highpass", 40), blast), 1.6)
    if name == "flash":
        # 섬광 (2026-11-02 고침): 들판에서 터뜨린 진짜 섬광 수류탄 녹음(752628). 앞의 판은 .380 권총 한 발을
        # 앞소리로 쓰고 폭죽 녹음을 얹었다. 귀 울림은 게임이 따로 낸다
        bang = grab(raw, fs(752628), 0.0, 0.7, 40)
        out = np.zeros(int(0.8 * RATE))
        place(out, bang * 1.4, 0)
        place(out, tail(rng, 0.6, [3000, 12000], 0.05, 0.25, 0.003), 0)
        return finish(out, 0.6)
    if name == "smoke":
        # 연막: 깡통이 터지는 '퐁'(물 폭죽 녹음 195181 을 2.5kHz 아래로) 뒤에 연기가 퍼지는 동안 쉬익(분무기 녹음 464428 을 이어서)
        out = np.zeros(int(2.8 * RATE))
        place(out, lowpass(grab(raw, fs(195181), 0.12, 0.25), 2500, 2) * 1.0, 0)
        hiss = loop(grab(raw, fs(464428), 0.03, 0.74, 1500), 2.6, 0.15)
        t = t_axis(2.6)
        e = np.minimum(1, np.maximum(0, (t - 0.08) / 0.12)) * np.where(t < 1.7, 1.0, np.exp(-(t - 1.7) / 0.35))
        place(out, 0.15 * hiss * e[: len(hiss)], 0.05)
        return finish(out, 2.7)
    if name == "throw":
        # 던지기: 팔을 휘두르는 낮은 '휙'(막대 녹음 728718 을 0.8 빠르기로) 과 소매 천 소리(19291)
        out = np.zeros(int(0.5 * RATE))
        place(out, lowpass(stretch(grab(raw, fs(728718), 4.45, 0.25), 0.6), 450, 2), 0)
        place(out, grab(raw, fs(19291), 0.6, 0.2) * 0.3, 0.02)
        return finish(out, 0.3)
    if name == "pin":
        # 안전핀 뽑기: 쇠고리가 '찰칵' (카라비너 녹음 457460)
        return finish(grab(raw, fs(457460), 0.51, 0.3), 0.3)
    if name == "bounce":
        # 튕김: 쇠붙이가 바닥에 떨어진 소리(작은 쇠붙이 259553, 쇠 손수레 532874) 와 바닥을 치는 소리(돌 513694, 콘크리트 321477), 800Hz 위
        out = np.zeros(int(0.3 * RATE))
        place(out, grab(raw, fs([259553, 532874][k]), [0.41, 0.05][k], 0.12, 800), 0)
        place(out, grab(raw, fs([513694, 321477][k]), [0.10, 0.0][k], 0.1, 800) * 0.6, 0)
        return finish(out, 0.12)
    raise ValueError(name)


GRENADES = {"frag": 2, "fragfar": 2, "flash": 1, "smoke": 1, "throw": 1, "pin": 1, "bounce": 2}


# 폭탄 폭발 (2026-11-17, 기획서 5-7 넷째 지시, docs/소리.md 3.5): 수류탄보다 훨씬 크고 무거운 소리. 바탕은 노천광에서 터진 큰 다이너마이트
# 녹음(475780): 처음 4초 남짓이 200Hz 아래 99% 의 낮은 울림이고, 그 뒤 10초 넘게 낮게 우르릉거리며 돌이 떨어진다. 앞의 날카로운 터짐은
# 들판 수류탄 녹음(752629)의 3kHz 위 앞머리, 몸을 치는 낮은 쿵은 같은 녹음을 0.4 빠르기로 늘인 90Hz 아래, 잔해는 무거운 돌과 콘크리트
# 녹음(513694, 321477)에서 30 ~ 80ms 덩이를 0.5 ~ 4.5초에 흩뿌리고 파편 알갱이를 얹는다. 꼬리는 4초부터 1/e 1.1초로 줄여 9초에
# 바탕 아래로 잦아들게 한다 (잘리지 않게: 하네스가 50ms 사이 15dB 넘게 떨어진 곳을 끊김으로 센다)
BOMB_SECONDS = 9.5


def bomb(raw):
    rng = np.random.default_rng(9100)
    n = int(BOMB_SECONDS * RATE)
    t = np.arange(n) / RATE
    out = np.zeros(n)
    # 몸통과 꼬리: 다이너마이트 녹음 (2.5kHz 위는 마이크가 넘친 찌그러짐이라 거른다)
    body = grab(raw, fs(475780), 0.1, BOMB_SECONDS, 25, 0.1)
    body = lowpass(body, 2500, 4)
    body = body[:n] / (np.abs(body[:n]).max() + 1e-12)
    shape = np.where(t[: len(body)] < 4.0, 1.0, np.exp(-(t[: len(body)] - 4.0) / 1.1))
    place(out, body * shape * 0.9, 0)
    # 앞의 터짐: 들판 수류탄의 3kHz 위 앞머리
    field = grab(raw, fs(752629), 0.0, 1.0, 30)
    crack = sosfilt(sos("highpass", 3000), field) * np.exp(-np.arange(len(field)) / RATE / 0.12)
    place(out, crack / (np.abs(crack).max() + 1e-12) * 0.55, 0)
    # 몸을 치는 낮은 쿵: 같은 녹음을 0.4 빠르기로 늘인 90Hz 아래
    thump = even(lowpass(stretch(field, 0.4), 90), 1.2)
    place(out, thump * 0.8, 0)
    # 잔해: 무거운 돌과 콘크리트 덩이가 떨어진다 (뒤로 갈수록 드물고 작다)
    chunks = [grab(raw, fs(513694), 0.10, 0.3), grab(raw, fs(321477), 0.0, 0.2)]
    for at in np.sort(rng.uniform(0.5, 4.5, 34)):
        src = chunks[rng.integers(len(chunks))]
        m = int(rng.uniform(0.03, 0.08) * RATE)
        i = rng.integers(0, max(1, len(src) - m))
        piece = sosfilt(sos("bandpass", [300, 5000], 2), src[i : i + m] * np.hanning(m))
        g = 0.32 * np.exp(-(at - 0.5) / 2.2) * rng.uniform(0.4, 1.0)
        place(out, g * piece / (np.abs(piece).max() + 1e-9), at)
    place(out, debris(raw, rng, 4.0, 70, 0.2, 3.5) * 0.18, 0)
    # 끝 0.8초는 부드럽게 (이미 바탕 아래)
    f = int(0.8 * RATE)
    out[-f:] *= np.linspace(1, 0, f) ** 2
    return finish(out, BOMB_SECONDS)


# 손 소리 파일과 변주 수
HANDS = {
    "draw_rifle": 1, "draw_pistol": 1, "draw_sniper": 1, "draw_knife": 1,
    "dry_rifle": 1, "dry_pistol": 1, "dry_sniper": 1,
    "magout_rifle": 1, "magout_pistol": 1, "magout_sniper": 1,
    "magin_rifle": 1, "magin_pistol": 1, "magin_sniper": 1,
    "bolt_rifle": 1, "bolt_pistol": 1, "boltopen_sniper": 1, "boltclose_sniper": 1,
    "swing_knife": 2, "stab_knife": 2,
}


def all_sounds(raw):
    out = {}
    for w in SHOTS:
        for k in range(len(SHOTS[w])):
            out[f"shot_{w}_{k + 1}"] = shot(raw, w, k)
    for w in SHOTS_FAR:
        for k in range(len(SHOTS_FAR[w])):
            out[f"shotfar_{w}_{k + 1}"] = far_shot(raw, w, k)
    out.update(footsteps(raw))
    for name, n in HANDS.items():
        for k in range(n):
            out[f"{name}_{k + 1}" if n > 1 else name] = hand(raw, name, k)
    for name, spec in FOLEY.items():
        layers = spec[0]
        for k in range(len(layers)):
            out[f"{name}_{k + 1}" if len(layers) > 1 else name] = foley(raw, name, k)
    for name, n in GRENADES.items():
        for k in range(n):
            out[f"grenade_{name}_{k + 1}" if n > 1 else f"grenade_{name}"] = grenade(raw, name, k)
    out["bomb_explode"] = bomb(raw)
    return out


def write_wav(path, x):
    from scipy.io import wavfile

    wavfile.write(path, RATE, x.astype(np.float32))


# 형식마다 ffmpeg 인자 (harness/soundformat.mjs 가 실제 크롬에서 풀어 앞 무음과 크기로 고른다)
FORMATS = {
    "ogg": ["-c:a", "libopus", "-b:a", "48k", "-vbr", "on", "-application", "audio"],
    "webm": ["-c:a", "libopus", "-b:a", "48k", "-f", "webm"],
    "mp3": ["-c:a", "libmp3lame", "-b:a", "64k"],
    "m4a": ["-c:a", "aac", "-b:a", "64k"],
    "wav": ["-c:a", "pcm_s16le"],
}


# 이름마다 따로 정한 비트레이트 (폭탄 폭발은 9.5초로 길고 거의 낮은 소리라 32k. 소리 파일 예산 docs/소리.md 3.4)
BITRATE = {"bomb_explode": "32k"}


def encode(wav_path, out_path, fmt, name=None):
    args = list(FORMATS[fmt])
    if name in BITRATE and "-b:a" in args:
        args[args.index("-b:a") + 1] = BITRATE[name]
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav_path, *args, out_path], check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default=os.path.expanduser("~/bookwork/sounds-raw"))
    ap.add_argument("--out", default=os.path.join(ROOT, "assets", "sounds"))
    ap.add_argument("--format", default="m4a", choices=list(FORMATS))  # harness/soundformat.mjs 로 고른 것
    ap.add_argument("--wav", help="다듬은 소리를 이 폴더에 WAV 로만 쓴다")
    ap.add_argument("--only", help="이름이 이 앞머리들(쉼표로)로 시작하는 소리만 만든다 (새 소리를 더할 때)")
    a = ap.parse_args()
    sounds = all_sounds(a.raw)
    if a.only:
        pre = tuple(a.only.split(","))
        sounds = {k: v for k, v in sounds.items() if k.startswith(pre)}
    target = a.wav or a.out
    os.makedirs(target, exist_ok=True)
    tmp = os.path.join(target, ".wav-tmp")
    os.makedirs(tmp, exist_ok=True)
    info = {}
    for name, x in sounds.items():
        wav = os.path.join(a.wav, f"{name}.wav") if a.wav else os.path.join(tmp, f"{name}.wav")
        write_wav(wav, x)
        lead = int(np.argmax(np.abs(x) > np.abs(x).max() * 0.1)) / RATE * 1000
        info[name] = {"seconds": round(len(x) / RATE, 3), "lead_ms": round(lead, 2), "peak_db": round(20 * np.log10(np.abs(x).max()), 2)}
        if not a.wav:
            ext = a.format.split(".")[-1]
            encode(wav, os.path.join(a.out, f"{name}.{ext}"), a.format, name)
            os.remove(wav)
    if not a.wav:
        os.rmdir(tmp)
    else:
        os.rmdir(tmp)
    json.dump(info, sys.stdout, ensure_ascii=False, indent=1)
    print()


if __name__ == "__main__":
    main()
