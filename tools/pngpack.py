"""PNG 를 그림 그대로(무손실) 다시 압축한다 (기획서 4-7, docs/화풍.md 2.2 의 첫 로딩).

Blender 가 저장한 PNG(blender/effects_v1.py 의 save_png)는 압축을 약하게 해 크다. 같은 픽셀을 zlib 최고 압축으로 다시 쓴다.
다시 쓰기 전과 뒤의 픽셀(RGBA)이 하나라도 다르면 쓰지 않고 멈춘다. 프로젝트 폴더 안의 파일만 받는다. 인터넷에 접속하지 않는다.

    python3 tools/pngpack.py assets/fx/hole_*.png

blender/effects_v1.py 로 효과 그림을 다시 만들면 이것을 다시 돌린다 (돌리지 않으면 화풍 검사의 첫 로딩이 금을 넘는다).
"""

import io
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def pack(path):
    full = os.path.abspath(path)
    if not full.startswith(ROOT + os.sep):
        raise SystemExit(f"프로젝트 폴더 밖의 파일: {path}")
    before = os.path.getsize(full)
    with Image.open(full) as im:
        im.load()
        mode = im.mode
        pixels = im.convert("RGBA").tobytes()
        buf = io.BytesIO()
        im.save(buf, "PNG", optimize=True, compress_level=9)
    data = buf.getvalue()
    with Image.open(io.BytesIO(data)) as again:
        if again.mode != mode or again.convert("RGBA").tobytes() != pixels:
            raise SystemExit(f"픽셀이 달라졌다, 쓰지 않음: {path}")
    if len(data) >= before:
        print(f"{os.path.relpath(full, ROOT)}: {before} 바이트 그대로 (더 줄지 않음)")
        return 0
    with open(full, "wb") as f:
        f.write(data)
    print(f"{os.path.relpath(full, ROOT)}: {before} → {len(data)} 바이트 (픽셀 같음)")
    return before - len(data)


if __name__ == "__main__":
    saved = sum(pack(p) for p in sys.argv[1:])
    print(f"줄어든 것 {saved} 바이트")
