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
        place(out, lowpass(stretch(rec, 0.75), 300) * 0.35, 0.001)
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
    # 발소리: 바닥 재질마다 (기획서 2-2-6). 모두 같은 CC0 녹음을 자른 것이고, 재질마다 쓰는 녹음과 띠, 빠르기가 다르다.
    #   다진 흙: 자갈과 흙 발소리 그대로 (488070, 488071, 487866, 223154)
    #   닳은 타일: 콘크리트를 가볍게 친 '탁'(321477)에 부스러기를 조금, 높은 쪽을 살리고 조금 빠르게
    #   돌: 같은 '탁' 을 낮은 띠로 눅이고 흙 발소리를 겹쳐 (타일과 흙 사이)
    #   녹슨 철판: 쇠 손수레(532874)와 쇠를 친 소리(321482), 높고 빠르게
    #   나무 (상자와 지붕 위): 판자를 친 녹음 (569723, 547414, 381617)
    "footstep_dirt": ([[(fs(488070), 0.0, 0.3, 1, 0)], [(fs(488071), 0.0, 0.3, 1, 0)], [(fs(487866), 0.0, 0.3, 1, 0)], [(fs(223154), 0.01, 0.2, 1, 0)]], 0.3),
    "footstep_tile": ([
        [(fs(321477), 0.0, 0.12, 1, 0), (fs(223154), 0.01, 0.10, 0.22, 0.004)],
        [(fs(321477), 0.0, 0.12, 0.9, 0), (fs(513694), 0.10, 0.12, 0.18, 0.006)],
        [(fs(321477), 0.0, 0.12, 1, 0), (fs(370805), 0.12, 0.10, 0.15, 0.005)],
    ], 0.22, {"band": [350, 9000], "speed": 1.15}),
    "footstep_stone": ([
        [(fs(321477), 0.0, 0.13, 1.0, 0), (fs(513694), 0.10, 0.12, 0.3, 0.006)],
        [(fs(321477), 0.0, 0.13, 0.9, 0), (fs(223154), 0.01, 0.1, 0.2, 0.005)],
        [(fs(513694), 0.10, 0.14, 0.8, 0), (fs(321477), 0.0, 0.1, 0.5, 0.004)],
    ], 0.2, {"band": [260, 7000], "speed": 1.05}),
    "footstep_metal": ([
        [(fs(532874), 0.05, 0.16, 0.8, 0), (fs(223154), 0.01, 0.10, 0.2, 0.003)],
        [(fs(321482), 0.18, 0.16, 0.7, 0), (fs(223154), 0.01, 0.10, 0.2, 0.004)],
        [(fs(532874), 0.05, 0.14, 0.75, 0), (fs(321482), 0.18, 0.12, 0.35, 0.006)],
    ], 0.26, {"band": [420, 13000], "speed": 1.35}),
    "footstep_wood": ([
        [(fs(569723), 0.0, 0.14, 0.8, 0), (fs(223154), 0.01, 0.09, 0.15, 0.003)],
        # 둘째 변주에 자갈을 조금 겹친다: 판자 녹음만 쓰면 판이 울려 줄 음이 50% 였다 (2026-11-01 soundtap)
        [(fs(547414), 0.14, 0.14, 0.8, 0), (fs(223154), 0.01, 0.09, 0.18, 0.003)],
        [(fs(381617), 0.12, 0.16, 0.8, 0), (fs(223154), 0.01, 0.08, 0.12, 0.004)],
    ], 0.22, {"band": [170, 2600], "speed": 0.88}),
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

# 녹음에서 쓰는 발: 폭발 앞소리는 12게이지 산탄총을 반 빠르기로 늘여 낮게, 섬광 앞소리는 .380 권총의 날카로운 한 발
GRENADE_SHOTS = {
    "frag": [("Mossberg/N_30P.wav", 1.70), ("Mossberg/N_30P.wav", 4.96)],
    "flash": [("Bersa/F_47P.wav", 0.33)],
}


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
    rng = np.random.default_rng(7000 + 97 * ["frag", "flash", "smoke", "throw", "pin", "bounce"].index(name) + k)
    if name == "frag":
        # 폭발: 산탄총 앞소리를 반 빠르기로 + 숲에서 터진 폭발 녹음(530162) + 그 녹음을 반 빠르기로 늘인 120Hz 아래(긴 낮은 충격)
        # + 파편 알갱이 + 2초 넘는 꼬리
        rel, at = GRENADE_SHOTS["frag"][k]
        front = stretch(recorded_shot(raw, rel, at), 0.5)
        blast = grab(raw, fs(530162), 0.0, 2.0, 30)
        low = even(lowpass(stretch(blast, 0.5), 120), 0.6)
        # 30~60Hz 는 위의 고르게 편 낮은 울림 하나만: 앞소리와 폭발 녹음의 낮은 소리가 겹쳐 서로 지워, 터진 뒤 0.1초에
        # 그 대역이 20dB 가까이 꺼지는 판이 있었다 (2026-10-12)
        front = sosfilt(sos("highpass", 80), front)
        # 녹음의 3kHz 위는 터지는 순간만 (1/e 0.06초): 그 뒤의 높은 소리는 파편 알갱이가 낸다 (파편 낱소리가 묻히지 않게)
        hi = sosfilt(sos("highpass", 3000), blast) * np.exp(-np.arange(len(blast)) / RATE / 0.06)
        # 몸통은 1.5kHz 아래 (8차): 4차 3kHz 로는 숲의 되울림이 0.5초에도 3kHz 위에 -30dB 남아, 먹먹함을 재는 권총의
        # 고음을 판마다 흔들었다 (2026-10-12)
        blast = sosfilt(sos("highpass", 80), lowpass(blast, 1500, 8)) + hi
        out = np.zeros(int(3.0 * RATE))
        place(out, front * 1.6, 0)
        place(out, blast * [1.0, 0.9][k], 0.001)
        place(out, low * 1.0, 0.0)
        place(out, debris(raw, rng, 2.0, 46, 0.15, 1.5) * 0.35, 0)
        place(out, tail(rng, 3.0, [80, 900], 0.75, 0.35, 0.03), 0)
        place(out, tail(rng, 3.0, [600, 3000], 0.35, 0.10, 0.05), 0)
        return finish(out, 2.6)
    if name == "flash":
        # 섬광: .380 권총의 찢는 앞소리 + 섬광 화약이 터진 녹음(784163) + 높은 '빵'(3kHz 위 잡음 받침). 귀 울림은 게임이 따로 낸다
        rel, at = GRENADE_SHOTS["flash"][0]
        front = recorded_shot(raw, rel, at)
        out = np.zeros(int(0.8 * RATE))
        place(out, sosfilt(sos("highpass", 600, 2), front) * 1.6, 0)
        place(out, grab(raw, fs(784163), 0.0, 0.75, 40) * 0.3, 0.004)  # 찢는 앞소리가 가장 크게 (5m 에서도 올라감 3ms 안)
        place(out, tail(rng, 0.6, [3000, 12000], 0.05, 0.4, 0.003), 0)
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


GRENADES = {"frag": 2, "flash": 1, "smoke": 1, "throw": 1, "pin": 1, "bounce": 2}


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


def encode(wav_path, out_path, fmt):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav_path, *FORMATS[fmt], out_path], check=True)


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
            encode(wav, os.path.join(a.out, f"{name}.{ext}"), a.format)
            os.remove(wav)
    if not a.wav:
        os.rmdir(tmp)
    else:
        os.rmdir(tmp)
    json.dump(info, sys.stdout, ensure_ascii=False, indent=1)
    print()


if __name__ == "__main__":
    main()
