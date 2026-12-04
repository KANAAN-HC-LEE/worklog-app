#!/usr/bin/env python3
"""옵시디언 플러그인 만들기: main.template.js + sync.js + 앱 html → dist/main.js"""
import json, sys, os, re, zipfile
here = os.path.dirname(os.path.abspath(__file__))
app_path = sys.argv[1]
app_html = open(app_path, encoding="utf8").read()
# 웹앱 묶음(dist/app.html)을 쓰면 옆 파일(folders.js·drafts.js)을 html 안에 넣는다. 화면 번역(i18n)은 한국어만 쓰므로 뺀다.
app_dir = os.path.dirname(os.path.abspath(app_path))
app_html = re.sub(r'<script src="i18n\.js"></script>\n<script>window\.WLI18N[^\n]*</script>\n?', "", app_html)
def inline(m):
    f = os.path.join(app_dir, m.group(1))
    if not os.path.exists(f): sys.exit("없는 파일: " + f)
    return "<script>\n" + open(f, encoding="utf8").read().replace("</script", "<\\/script") + "\n</script>"
app_html = re.sub(r'<script src="([\w.-]+\.js)"></script>', inline, app_html)
if re.search(r'<script src=', app_html): sys.exit("남은 외부 스크립트가 있습니다")
t = open(os.path.join(here, "main.template.js"), encoding="utf8").read()
sync = open(os.path.join(here, "sync.js"), encoding="utf8").read()
sync = "\n".join(l for l in sync.split("\n") if not l.startswith("if (typeof module !== \"undefined\""))
sbsync = open(os.path.join(here, "sbsync.js"), encoding="utf8").read()
sbsync = "\n".join(l for l in sbsync.split("\n") if not l.startswith("if (typeof module !== \"undefined\""))
out = t.replace("__SBSYNC_JS__", sbsync).replace("__SYNC_JS__", sync).replace("__APP_HTML__", json.dumps(app_html, ensure_ascii=False))
d = os.path.join(here, "dist"); os.makedirs(d, exist_ok=True)
open(os.path.join(d, "main.js"), "w", encoding="utf8").write(out)
for f in ("manifest.json", "styles.css"): open(os.path.join(d, f), "w", encoding="utf8").write(open(os.path.join(here, f), encoding="utf8").read())
with zipfile.ZipFile(os.path.join(d, "worklog-ios.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    for f in ("main.js", "manifest.json", "styles.css"): z.write(os.path.join(d, f), "worklog-ios/" + f)
print("built", os.path.join(d, "main.js"), len(out))
