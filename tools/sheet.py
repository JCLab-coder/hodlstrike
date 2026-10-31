"""그림 여러 장을 이름표와 함께 한 장으로 묶는다.

  python3 tools/sheet.py <나온 그림.png> <칸 수> <그림1.png> <이름1> [<그림2.png> <이름2> ...]

Blender 가 찍은 눈높이 그림들을 docs 에 한 장으로 두려고 쓴다 (docs/맵/눈높이.png 등).
프로젝트 폴더 안에서만 읽고 쓴다.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
LABEL_H = 26
MAX_W = 1920  # 묶은 그림의 가로 상한 (px)
FONTS = ["/System/Library/Fonts/AppleSDGothicNeo.ttc", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc"]


def inside(path):
    full = os.path.realpath(path if os.path.isabs(path) else os.path.join(ROOT, path))
    if not full.startswith(ROOT + os.sep):
        raise SystemExit(f"프로젝트 폴더 밖 경로는 쓰지 않는다: {full}")
    return full


def main():
    out = inside(sys.argv[1])
    cols = int(sys.argv[2])
    pairs = [(inside(sys.argv[i]), sys.argv[i + 1]) for i in range(3, len(sys.argv), 2)]
    first = Image.open(pairs[0][0])
    w, h = first.size
    if w * cols > MAX_W:  # 묶은 그림이 너무 커지지 않게 줄인다
        k = MAX_W / (w * cols)
        w, h = int(w * k), int(h * k)
    rows = (len(pairs) + cols - 1) // cols
    sheet = Image.new("RGB", (w * cols, (h + LABEL_H) * rows), (247, 243, 234))
    draw = ImageDraw.Draw(sheet)
    font = None
    for f in FONTS:
        if os.path.exists(f):
            font = ImageFont.truetype(f, 20)
            break
    for i, (path, label) in enumerate(pairs):
        x, y = w * (i % cols), (h + LABEL_H) * (i // cols)
        sheet.paste(Image.open(path).convert("RGB").resize((w, h)), (x, y + LABEL_H))
        draw.text((x + 8, y + 4), label, fill=(60, 45, 30), font=font)
    sheet.save(out)
    print(f"{os.path.relpath(out, ROOT)} {sheet.size[0]}x{sheet.size[1]}")


main()
