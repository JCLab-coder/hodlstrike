"""총과 손의 소리를 만든다 (docs/기획서.md '2-1 더함. 총과 손의 소리', docs/출처.md '소리').

총소리 앞의 찢는 소리와 몸통은 CC0 실총 녹음(The Free Firearm Sound Library)에서 한 발씩 잘라 쓰고, 낮은 울림, 꼬리,
기계음(노리쇠, 방아쇠, 탄창, 칼)은 여기서 합성해 섞는다. 같은 씨앗이면 늘 같은 파일이 나온다.

받은 원본은 저장소 밖에 둔다 (기본 ~/bookwork/sounds-raw). 이 스크립트는 원본을 읽기만 하고 인터넷에 접속하지 않는다.

    python3 tools/sounds.py                                   # assets/sounds/*.m4a (형식은 --format, 기본은 하네스로 고른 것)
    python3 tools/sounds.py --wav /tmp/x                      # 다듬은 소리를 WAV 로만 (형식 고르기 검사용)

다듬기: 모노 48kHz, 40Hz 아래를 거름(마이크 바람 같은 울렁임), 앞 무음 1ms 이하(가장 큰 크기의 10% 를 처음 넘는 곳이 1ms 안),
꼬리를 소리마다 정한 길이에서 자르고 20ms 페이드, 최고점 -1dBFS. 총은 무기마다 변주 셋(다른 발 녹음과 다른 씨앗의 합성).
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


def modes(rng, sec, freqs, decays, gains, jitter=0.02):
    """쇠붙이가 부딪친 울림: 서로 배수가 아닌 여러 주파수의 줄어드는 사인파 (무기마다 다른 주파수)"""
    t = t_axis(sec)
    out = np.zeros_like(t)
    for f, d, g in zip(freqs, decays, gains):
        f = f * (1 + rng.uniform(-jitter, jitter))
        out += g * np.sin(2 * np.pi * f * t + rng.uniform(0, 2 * np.pi)) * np.exp(-t / d)
    return out


def click(rng, sec, freqs, decays, gains, tick_hz, tick_gain=0.6):
    """기계음 하나: 맞부딪는 순간의 짧은 잡음(대역 tick_hz)과 쇠 울림"""
    n = noise(rng, 0.004) * np.hanning(int(0.004 * RATE))
    lo, hi = tick_hz
    n = sosfilt(sos("bandpass", [lo, hi], 2), n)
    out = modes(rng, sec, freqs, decays, gains)
    place(out, tick_gain * n / (np.abs(n).max() + 1e-9), 0)
    return out


def boom(rng, sec, f0, f1, decay, gain=1.0):
    """낮은 울림: f0 에서 f1 로 떨어지는 사인과 거른 잡음"""
    t = t_axis(sec)
    f = f1 + (f0 - f1) * np.exp(-t / (decay * 0.6))
    phase = 2 * np.pi * np.cumsum(f) / RATE
    s = np.sin(phase) * np.exp(-t / decay)
    n = sosfilt(sos("lowpass", f0 * 1.5, 2), noise(rng, sec)) * np.exp(-t / (decay * 0.8))
    return gain * (s + 0.5 * n / (np.abs(n).max() + 1e-9))


def tail(rng, sec, band, decay, gain, delay=0.0):
    """총소리의 꼬리: 띠로 거른 잡음이 길게 줄어든다 (총 자체의 울림, 공간 울림은 2-17)"""
    t = t_axis(sec)
    n = sosfilt(sos("bandpass", band, 2), noise(rng, sec))
    n = n / (np.abs(n).max() + 1e-9)
    e = np.where(t < delay, 0, np.exp(-(t - delay) / decay)) * np.minimum(1, t / 0.01)
    return gain * n * e


def whoosh(rng, sec, f_from, f_peak, f_to, q, peak_at):
    """칼이 바람을 가르는 소리: 가운데 주파수가 오르내리는 띠 잡음, 가운데에서 가장 크다"""
    n = noise(rng, sec)
    t = t_axis(sec)
    out = np.zeros_like(t)
    hop = 256
    for s in range(0, len(t) - hop, hop):
        x = t[s] / sec
        fc = f_from + (f_peak - f_from) * min(1, x / peak_at) if x < peak_at else f_peak + (f_to - f_peak) * (x - peak_at) / (1 - peak_at)
        bw = fc / q
        seg = sosfilt(sos("bandpass", [max(40, fc - bw / 2), min(RATE / 2 - 100, fc + bw / 2)], 2), n[max(0, s - 2048) : s + hop])[-hop:]
        out[s : s + hop] = seg
    e = np.exp(-(((t / sec) - peak_at) ** 2) / (2 * 0.18**2))
    return out * e


def finish(x, length):
    """앞 무음 1ms 이하, length 에서 자르고 20ms 페이드, 최고점 -1dBFS"""
    top = np.abs(x).max()
    first = int(np.argmax(np.abs(x) > top * 0.1))
    start = max(0, first - int(LEAD * RATE * 0.5))
    x = x[start:]
    x = x[: int(length * RATE)].copy()
    f = int(FADE * RATE)
    x[-f:] *= np.linspace(1, 0, f) ** 2
    x *= 10 ** (PEAK_DB / 20) / (np.abs(x).max() + 1e-12)
    return x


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
    """총소리 한 발. 무기마다 녹음 층과 합성 층의 섞임이 다르다"""
    rng = np.random.default_rng(1000 * (1 + ["rifle", "pistol", "sniper"].index(weapon)) + k)
    rel, at = SHOTS[weapon][k]
    rec = recorded_shot(raw, rel, at)
    if weapon == "rifle":
        # 중간 무게: 녹음(가운데 1.6kHz, 250Hz~4kHz 로 거름) + 짧은 울림 + 노리쇠가 돌아오는 '척' + 0.35초 꼬리
        out = np.zeros(int(0.6 * RATE))
        place(out, sosfilt(sos("bandpass", [250, 3000], 2), rec) * 1.4, 0)
        place(out, boom(rng, 0.3, 220, 120, 0.04, 0.3), 0.001)
        place(out, 0.18 * click(rng, 0.06, [1900, 3150, 4700], [0.012, 0.009, 0.006], [1, 0.6, 0.4], (2500, 6000)), 0.045 + rng.uniform(0, 0.006))
        place(out, tail(rng, 0.6, [300, 2200], 0.09, 0.22, 0.015), 0)
        return finish(out, 0.42)
    if weapon == "pistol":
        # 작고 날카롭다: 900Hz 아래를 걷고 3~9kHz 를 올린 녹음 + 높은 '탁' + 짧은 꼬리 (0.2초 안)
        r = sosfilt(sos("highpass", 900, 2), rec)
        bright = sosfilt(sos("bandpass", [3000, 9000], 2), rec)
        out = np.zeros(int(0.35 * RATE))
        place(out, r + 1.6 * bright, 0)
        place(out, 0.35 * click(rng, 0.03, [4100, 6300, 8900], [0.006, 0.004, 0.003], [1, 0.7, 0.4], (4000, 10000)), 0.0005)
        place(out, 0.15 * click(rng, 0.03, [3300, 5200], [0.005, 0.004], [1, 0.5], (3000, 8000)), 0.03 + rng.uniform(0, 0.004))
        place(out, tail(rng, 0.3, [1500, 5000], 0.035, 0.12, 0.01), 0)
        return finish(out, 0.2)
    # 저격총: 무겁다. 녹음 + 60Hz 대로 길게 떨어지는 울림 + 낮은 꼬리 1초
    out = np.zeros(int(1.4 * RATE))
    place(out, rec * 0.9, 0)
    place(out, boom(rng, 1.2, 110, 42, 0.22, 1.3), 0.001)
    place(out, boom(rng, 0.6, 260, 120, 0.05, 0.4), 0.0)
    place(out, tail(rng, 1.4, [60, 500], 0.32, 0.45, 0.02), 0)
    place(out, tail(rng, 1.4, [400, 1600], 0.12, 0.12, 0.02), 0)
    return finish(out, 1.15)


# ------------------------------------------------------------ 손 소리 (모두 합성, 무기마다 다른 쇠 울림)

# 무기마다 쇠붙이의 울림 주파수 (큰 부품일수록 낮다). 소총은 중간, 권총은 높고 가볍다, 저격총은 낮고 무겁다
METAL = {
    "rifle": dict(freqs=[1150, 2300, 3300], decays=[0.03, 0.02, 0.012], gains=[1, 0.6, 0.35], tick=(1000, 3500)),
    "pistol": dict(freqs=[3600, 5900, 8300], decays=[0.012, 0.008, 0.006], gains=[1, 0.6, 0.4], tick=(4000, 11000)),
    "sniper": dict(freqs=[420, 980, 1650], decays=[0.07, 0.045, 0.03], gains=[1, 0.7, 0.4], tick=(300, 1800)),
}


def metal(rng, w, sec=0.12, scale=1.0, gain=1.0):
    m = METAL[w]
    return gain * click(rng, sec, [f * scale for f in m["freqs"]], m["decays"], m["gains"], m["tick"])


def thunk(rng, sec, f, decay, gain):
    """둔하게 끼워지는 소리 (탄창이 걸리는 '턱'): 낮은 사인과 짧은 잡음"""
    t = t_axis(sec)
    s = np.sin(2 * np.pi * f * t) * np.exp(-t / decay)
    n = sosfilt(sos("lowpass", f * 4, 2), noise(rng, sec)) * np.exp(-t / (decay * 0.5))
    return gain * (s + 0.4 * n / (np.abs(n).max() + 1e-9))


def rustle(rng, sec, band, gain, rise=0.3):
    """천이나 가죽이 스치는 소리: 띠 잡음이 천천히 커졌다 줄어든다"""
    t = t_axis(sec)
    n = sosfilt(sos("bandpass", band, 2), noise(rng, sec))
    n = n / (np.abs(n).max() + 1e-9)
    e = np.sin(np.pi * np.clip(t / sec, 0, 1)) ** 2 * (0.6 + 0.4 * np.abs(np.sin(2 * np.pi * 9 * t + rng.uniform(0, 6))))
    return gain * n * e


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


def hand(name, seed):
    w = name.split("_")[1]
    act = name.split("_")[0]
    x = hand_raw(name, seed)
    return finish(voice(x, w, act), len(x) / RATE)


def hand_raw(name, seed):
    rng = np.random.default_rng(seed)
    w = name.split("_")[1]
    act = name.split("_")[0]
    if act == "draw":
        if w == "rifle":  # 멜빵이 스치고(천 소리, 0.45초) 걸쇠가 '찰칵'
            out = np.zeros(int(0.6 * RATE))
            place(out, rustle(rng, 0.42, [700, 3000], 0.5), 0)
            place(out, thunk(rng, 0.1, 140, 0.03, 0.4), 0.33)
            place(out, metal(rng, w, 0.1, 1.0, 0.7), 0.36)
            return finish(out, 0.5)
        if w == "pistol":  # 가죽집에서 빼는 짧고 높은 소리, 슬라이드 '틱'
            out = np.zeros(int(0.3 * RATE))
            place(out, rustle(rng, 0.14, [2000, 5000], 0.35), 0)
            place(out, metal(rng, w, 0.05, 0.8, 0.8), 0.13)
            return finish(out, 0.2)
        if w == "sniper":  # 무거운 몸통이 길게 스치고 낮게 '덜컥'
            out = np.zeros(int(1.0 * RATE))
            place(out, rustle(rng, 0.7, [80, 500], 0.6), 0)
            place(out, thunk(rng, 0.2, 90, 0.07, 0.9), 0.62)
            place(out, metal(rng, w, 0.2, 1.0, 0.6), 0.64)
            return finish(out, 0.85)
        # 칼: 칼집에서 빼는 높은 '스릉' (오르는 쇠 긁힘과 7kHz 울림)
        out = np.zeros(int(0.5 * RATE))
        place(out, whoosh(rng, 0.32, 4000, 8000, 9500, 3, 0.7) * 0.6, 0)
        place(out, modes(rng, 0.25, [6200, 9100, 11800], [0.08, 0.05, 0.03], [1, 0.5, 0.3]) * 0.25, 0.22)
        return finish(out, 0.4)
    if act == "dry":
        if w == "rifle":  # 공이치기가 떨어지는 '착', 낮은 받침
            out = np.zeros(int(0.15 * RATE))
            place(out, metal(rng, w, 0.1, 1.0, 1.0), 0)
            place(out, thunk(rng, 0.08, 170, 0.02, 0.5), 0.002)
            return finish(out, 0.1)
        if w == "pistol":  # 공이 '틱' 하나
            out = np.zeros(int(0.06 * RATE))
            place(out, metal(rng, w, 0.04, 1.0, 1.0), 0)
            return finish(out, 0.045)
        # 저격총: 공이 '딱' 과 무거운 노리쇠가 흔들리는 소리
        out = np.zeros(int(0.3 * RATE))
        place(out, metal(rng, w, 0.2, 1.0, 1.0), 0)
        place(out, thunk(rng, 0.15, 110, 0.05, 0.7), 0.003)
        place(out, metal(rng, w, 0.1, 1.15, 0.35), 0.09)
        return finish(out, 0.24)
    if act == "magout":
        if w == "rifle":
            out = np.zeros(int(0.35 * RATE))
            place(out, metal(rng, w, 0.08, 1.0, 0.8), 0)
            place(out, rustle(rng, 0.2, [600, 2500], 0.35), 0.02)
            return finish(out, 0.3)
        out = np.zeros(int(0.22 * RATE))  # 권총, 저격총
        place(out, metal(rng, w, 0.06, 1.0, 0.8), 0)
        place(out, rustle(rng, 0.12, [1500, 6000] if w == "pistol" else [200, 1000], 0.3), 0.015)
        return finish(out, 0.2)
    if act == "magin":
        if w == "rifle":  # 탄창이 '턱' 걸리고 '찰칵'
            out = np.zeros(int(0.2 * RATE))
            place(out, thunk(rng, 0.12, 150, 0.03, 0.35), 0)
            place(out, metal(rng, w, 0.1, 1.0, 0.9), 0.05)
            return finish(out, 0.17)
        if w == "pistol":
            out = np.zeros(int(0.12 * RATE))
            place(out, metal(rng, w, 0.05, 1.0, 1.0), 0)
            place(out, metal(rng, w, 0.05, 1.1, 0.6), 0.03)
            return finish(out, 0.09)
        out = np.zeros(int(0.25 * RATE))
        place(out, thunk(rng, 0.2, 95, 0.06, 1.0), 0)
        place(out, metal(rng, w, 0.15, 1.0, 0.6), 0.04)
        return finish(out, 0.22)
    if act == "bolt":
        if w == "rifle":  # 장전 손잡이를 당겼다 놓아 '촤-착'
            out = np.zeros(int(0.3 * RATE))
            place(out, rustle(rng, 0.09, [1500, 5000], 0.3), 0)
            place(out, metal(rng, w, 0.08, 0.9, 0.6), 0.0)
            place(out, metal(rng, w, 0.12, 1.0, 1.0), 0.13)
            place(out, thunk(rng, 0.08, 170, 0.02, 0.15), 0.13)
            return finish(out, 0.26)
        # 권총 슬라이드: 짧고 높은 '착칵'
        out = np.zeros(int(0.16 * RATE))
        place(out, metal(rng, w, 0.04, 0.95, 0.7), 0)
        place(out, metal(rng, w, 0.05, 1.05, 1.0), 0.07)
        return finish(out, 0.13)
    if act == "boltopen":  # 저격총 노리쇠를 들어 뒤로: 낮은 '덜컥'과 긁힘
        out = np.zeros(int(0.3 * RATE))
        place(out, metal(rng, w, 0.15, 1.0, 1.0), 0)
        place(out, rustle(rng, 0.18, [500, 2000], 0.3), 0.04)
        return finish(out, 0.25)
    if act == "boltclose":  # 앞으로 밀어 눕힘: 긁힘과 무거운 '철컥'
        out = np.zeros(int(0.3 * RATE))
        place(out, rustle(rng, 0.12, [500, 2200], 0.3), 0)
        place(out, metal(rng, w, 0.18, 1.0, 1.0), 0.1)
        place(out, thunk(rng, 0.12, 100, 0.04, 0.6), 0.1)
        return finish(out, 0.27)
    if act == "swing":  # 칼 휘두르기: 넓게 오르내리는 '휘익' (0.3초, 가운데 2~5kHz)
        out = whoosh(rng, 0.34, 900, 4200, 1500, 2.5, 0.45)
        return finish(out, 0.32)
    if act == "stab":  # 칼 찌르기: 짧고 낮게 내지르는 '훅' 과 손목의 천 소리 (0.15초, 가운데 500Hz~1.2kHz)
        out = np.zeros(int(0.25 * RATE))
        place(out, whoosh(rng, 0.16, 300, 1200, 500, 1.6, 0.35), 0)
        place(out, thunk(rng, 0.08, 120, 0.025, 0.25), 0.05)
        return finish(out, 0.17)
    raise ValueError(name)


# ------------------------------------------------------------ 수류탄 (2-17)

# 녹음에서 쓰는 발: 폭발 앞소리는 12게이지 산탄총을 반 빠르기로 늘여 낮게, 섬광 앞소리는 .380 권총의 날카로운 한 발
GRENADE_SHOTS = {
    "frag": [("Mossberg/N_30P.wav", 1.70), ("Mossberg/N_30P.wav", 4.96)],
    "flash": [("Bersa/F_47P.wav", 0.33)],
}


def stretch(x, k):
    """빠르기 k 배로 (k < 1 이면 길고 낮게). 사이를 곧게 잇는다"""
    n = int(len(x) / k)
    return np.interp(np.arange(n) * k, np.arange(len(x)), x)


def debris(rng, sec, count, start, end):
    """파편이 흩어지는 자잘한 소리: 짧은 띠 잡음과 작은 쇠 울림을 아무렇게나 흩뿌린다 (뒤로 갈수록 작다)"""
    out = np.zeros(int(sec * RATE))
    times = np.sort(rng.uniform(start, end, count))
    for t in times:
        g = 0.9 * np.exp(-(t - start) / (end - start) * 2.2) * rng.uniform(0.4, 1.0)
        if rng.random() < 0.6:
            n = int(rng.uniform(0.002, 0.006) * RATE)
            burst = sosfilt(sos("bandpass", [2500, 8000], 2), rng.standard_normal(n)) * np.hanning(n)
            place(out, g * burst / (np.abs(burst).max() + 1e-9), t)
        else:
            f = rng.uniform(1800, 5200)
            place(out, g * 0.6 * modes(rng, 0.05, [f, f * 1.47], [0.012, 0.008], [1, 0.5]), t)
    return out


def grenade(raw, name, k=0):
    rng = np.random.default_rng(7000 + 97 * ["frag", "flash", "smoke", "throw", "pin", "bounce"].index(name) + k)
    if name == "frag":
        # 폭발: 산탄총 앞소리를 반 빠르기로 + 60Hz 에서 32Hz 로 떨어지는 긴 충격(1/e 0.5초) + 흙과 파편 + 2초 넘는 꼬리
        rel, at = GRENADE_SHOTS["frag"][k]
        front = stretch(recorded_shot(raw, rel, at), 0.5)
        out = np.zeros(int(3.0 * RATE))
        place(out, front * 1.6, 0)
        place(out, tail(rng, 0.5, [300, 3500], 0.06, 0.9, 0.0), 0.001)  # 터지는 '퍽' (가운데 대역, 가까이서만 들린다)
        place(out, boom(rng, 2.5, 60, 32, 0.5, 1.0), 0.002)
        place(out, boom(rng, 0.8, 140, 60, 0.12, 0.5), 0.0)
        place(out, debris(rng, 2.0, 46, 0.15, 1.5) * 1.0, 0)
        place(out, tail(rng, 3.0, [80, 900], 0.75, 0.35, 0.03), 0)
        place(out, tail(rng, 3.0, [600, 3000], 0.35, 0.10, 0.05), 0)
        return finish(out, 2.6)
    if name == "flash":
        # 섬광: .380 권총의 찢는 앞소리 + 높은 '빵'(3kHz 위 잡음 0.15초) + 낮은 받침. 귀 울림은 게임이 따로 낸다 (audio.js)
        rel, at = GRENADE_SHOTS["flash"][0]
        front = recorded_shot(raw, rel, at)
        out = np.zeros(int(0.8 * RATE))
        place(out, sosfilt(sos("highpass", 600, 2), front) * 1.6, 0)
        place(out, tail(rng, 0.6, [3000, 12000], 0.05, 0.5, 0.003), 0)
        place(out, boom(rng, 0.5, 200, 90, 0.06, 0.15), 0.004)
        return finish(out, 0.6)
    if name == "smoke":
        # 연막: 깡통이 터지는 '퉁'(쇠 울림과 낮은 턱) 뒤에 연기가 퍼지는 동안 쉬익 (0.1초에 커져 1.6초까지 이어지다가 줄어든다)
        out = np.zeros(int(2.8 * RATE))
        place(out, 1.0 * click(rng, 0.25, [720, 1680, 2950], [0.06, 0.04, 0.025], [1, 0.6, 0.35], (500, 4000)), 0)
        place(out, thunk(rng, 0.2, 150, 0.04, 0.8), 0)
        t = t_axis(2.6)
        n = sosfilt(sos("bandpass", [1800, 9000], 2), rng.standard_normal(len(t)))
        n = n / (np.abs(n).max() + 1e-9)
        e = np.minimum(1, np.maximum(0, (t - 0.08) / 0.12)) * np.where(t < 1.7, 1.0, np.exp(-(t - 1.7) / 0.35))
        e = e * (0.85 + 0.15 * np.sin(2 * np.pi * 7 * t + rng.uniform(0, 6)))
        place(out, 0.11 * n * e, 0.05)
        return finish(out, 2.7)
    if name == "throw":
        # 던지기: 팔을 휘두르는 낮은 '휙' (400Hz~1.5kHz) 과 소매 스치는 소리
        out = np.zeros(int(0.35 * RATE))
        place(out, whoosh(rng, 0.28, 300, 1400, 600, 1.8, 0.5), 0)
        place(out, rustle(rng, 0.2, [300, 1200], 0.3), 0.02)
        return finish(out, 0.3)
    if name == "pin":
        # 안전핀 뽑기: 가는 쇠고리가 '칭' 하고 오래 운다 (높다)
        out = np.zeros(int(0.4 * RATE))
        place(out, click(rng, 0.35, [3300, 5250, 7600], [0.12, 0.08, 0.05], [1, 0.6, 0.35], (4000, 12000)), 0)
        place(out, 0.4 * click(rng, 0.08, [2400, 3900], [0.02, 0.012], [1, 0.5], (2000, 8000)), 0.05)
        return finish(out, 0.36)
    if name == "bounce":
        # 튕김: 쇠 몸통이 바닥에 부딪는 둔한 '텅' (낮은 턱과 짧은 쇠 울림, 0.1초)
        out = np.zeros(int(0.15 * RATE))
        place(out, thunk(rng, 0.12, 190 * rng.uniform(0.92, 1.08), 0.025, 1.0), 0)
        place(out, 0.35 * modes(rng, 0.08, [950, 2250], [0.018, 0.01], [1, 0.4]), 0.001)
        return finish(out, 0.11)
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
    for i, (name, n) in enumerate(HANDS.items()):
        for k in range(n):
            out[f"{name}_{k + 1}" if n > 1 else name] = hand(name, 5000 + 37 * i + k)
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
    a = ap.parse_args()
    sounds = all_sounds(a.raw)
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
