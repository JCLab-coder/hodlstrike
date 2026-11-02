"""CC0 소리 녹음을 찾아 받는다 (docs/출처.md '소리'). 저장소에서 인터넷에 접속하는 스크립트는 이것 하나뿐이다.

받은 원본은 저장소 밖(기본 ~/bookwork/sounds-raw/)에 두고, 파일마다 라이선스 근거(소리 페이지 주소, 페이지에서 찾은
라이선스 주소, SHA-256)를 받은 폴더의 `라이선스.json` 에 적는다. 그 근거를 `assets/imported/<출처>/라이선스.md` 와
`docs/출처.md` 에 옮긴다. 소리를 다듬어 게임 파일을 만드는 것은 tools/sounds.py 이고, 그것은 인터넷에 접속하지 않는다.

    python3 tools/getsounds.py --find "footsteps gravel" "footsteps metal"      # CC0 로 걸러 찾아 보여만 준다
    python3 tools/getsounds.py --get 488070 532874 --out ~/bookwork/sounds-raw/freesound

Freesound 는 원본 파일을 로그인해야 받을 수 있어, 누구나 받을 수 있는 고음질 미리듣기(`-hq.ogg`)를 받는다.
받기 전에 소리 페이지를 열어 라이선스가 Creative Commons 0 인지 파일마다 확인하고, 아니면 받지 않는다 (규칙 4).
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys

SEARCH = 'https://freesound.org/search/?q={q}&f=license%3A%22Creative+Commons+0%22'
PAGE = "https://freesound.org/people/{user}/sounds/{id}/"
CC0 = "creativecommons.org/publicdomain/zero/1.0"


def fetch(url, binary=False):
    """curl 로 받는다 (평범한 요청. 막은 것을 뚫지 않는다)"""
    r = subprocess.run(["curl", "-sSL", "--max-time", "120", url], capture_output=True, check=True)
    return r.stdout if binary else r.stdout.decode("utf-8", "replace")


def players(html):
    """페이지의 소리 칸(class="bw-player")마다 data-* 를 뽑는다: [{id, user, name, seconds, ogg}]"""
    out = []
    for block in html.split('class="bw-player"')[1:]:
        head = block[:2500]
        d = dict(re.findall(r'data-([a-z-]+)="([^"]*)"', head))
        sid = d.get("sound-id")
        if not sid:
            continue
        ogg = d.get("ogg", "")
        out.append(
            {
                "id": sid,
                "user": d.get("username"),
                "name": d.get("title"),
                "seconds": round(float(d.get("duration", 0) or 0), 2),
                "ogg": ogg.replace("-lq.ogg", "-hq.ogg") or None,
            }
        )
    return out


def find(query, limit=20):
    """CC0 로 걸러 찾은 소리들"""
    return players(fetch(SEARCH.format(q=query.replace(" ", "+"))))[:limit]


def license_of(sid):
    """소리 페이지에서 라이선스와 이름, 만든 이, 미리듣기 주소를 읽는다. CC0 가 아니면 ok=False"""
    html = fetch(f"https://freesound.org/s/{sid}/")
    user = re.search(r'/people/([^/"]+)/sounds/' + sid, html)
    mine = [p for p in players(html) if p["id"] == sid]
    p = mine[0] if mine else {}
    lic = CC0 in html
    return {
        "id": sid,
        "ok": lic,
        "user": user.group(1) if user else None,
        "name": p.get("name"),
        "seconds": p.get("seconds"),
        "page": PAGE.format(user=user.group(1), id=sid) if user else None,
        "license": "https://" + CC0 if lic else None,
        "ogg": p.get("ogg"),
    }


def get(ids, outdir):
    os.makedirs(outdir, exist_ok=True)
    path = os.path.join(outdir, "라이선스.json")
    book = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {}
    for sid in ids:
        info = license_of(sid)
        if not info["ok"] or not info["ogg"]:
            print(f"건너뜀 {sid}: 라이선스가 CC0 가 아니거나 미리듣기가 없다")
            continue
        data = fetch(info["ogg"], binary=True)
        dst = os.path.join(outdir, f"{sid}.ogg")
        with open(dst, "wb") as f:
            f.write(data)
        info["sha256"] = hashlib.sha256(data).hexdigest()
        info["bytes"] = len(data)
        book[sid] = info
        print(f"받음 {sid} {info['sha256'][:16]} {len(data):>8}바이트  {info['name']}")
    json.dump(book, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1, sort_keys=True)
    print(f"라이선스 근거: {path}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--find", nargs="*", default=[])
    ap.add_argument("--get", nargs="*", default=[])
    ap.add_argument("--out", default=os.path.expanduser("~/bookwork/sounds-raw/freesound"))
    ap.add_argument("--limit", type=int, default=20)
    a = ap.parse_args()
    for q in a.find:
        print(f"\n== {q}")
        for s in find(q, a.limit):
            print(f"{s['id']:>8}  {s['user'][:18]:<18}  {s['name'][:60]}")
    if a.get:
        get(a.get, a.out)
    if not a.find and not a.get:
        ap.print_help()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
