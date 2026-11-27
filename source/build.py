#!/usr/bin/env python3
"""웹앱 묶기: src/ + 업무일지.html(원본 앱) → dist/
원본 앱은 그대로 두고, 웹앱(HOST.web)에서만 달라져야 하는 몇 곳만 바꾼다."""
import shutil, sys, time, pathlib

ROOT = pathlib.Path(__file__).parent
SRC_APP = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/mnt/project-files/업무일지앱/업무일지.html")
ICONS = pathlib.Path("/mnt/project-files/업무일지앱/웹앱 아이콘")
DIST = ROOT / "dist"

PATCHES = [
    # 웹앱에서는 "in-obsidian" 대신 "in-web" 표시 (PDF 새 탭 버튼 등은 그대로 보이게)
    ('if (HOST) document.documentElement.classList.add("in-obsidian");',
     'if (HOST) document.documentElement.classList.add(HOST.web ? "in-web" : "in-obsidian");'),
    ('.in-obsidian #btnChange, .in-obsidian [data-hnew], .in-obsidian #pdfNewTab{display:none !important}',
     '.in-obsidian #btnChange, .in-obsidian [data-hnew], .in-obsidian #pdfNewTab{display:none !important}\n.in-web #btnChange,.in-web #btnReorg{display:none !important}\n.in-web main{padding-bottom:56px}\n.ios-app header{padding-top:52px !important}'),
]

def main():
    if DIST.exists():
        shutil.rmtree(DIST)
    shutil.copytree(ROOT / "src", DIST)
    (DIST / "icons").mkdir(exist_ok=True)
    for n in ["icon-180.png", "icon-192.png", "icon-512.png", "icon-1024.png", "icon.svg"]:
        shutil.copy(ICONS / n, DIST / "icons" / n)
    app = SRC_APP.read_text(encoding="utf-8")
    for old, new in PATCHES:
        n = app.count(old)
        if n != 1:
            sys.exit(f"패치 위치를 찾지 못함({n}): {old[:70]}")
        app = app.replace(old, new)
    (DIST / "app.html").write_text(app, encoding="utf-8")
    ver = time.strftime("%Y%m%d%H%M%S")
    (DIST / "version.js").write_text(f'self.WL_VERSION = "{ver}";\n', encoding="utf-8")
    (DIST / ".nojekyll").write_text("")
    print("built", ver, "from", SRC_APP)

main()
