#!/usr/bin/env python3
"""Build the Cloudflare site from the board source.

Wraps board/index.html (the page exported from the Claude artifact, unchanged)
in site/shell.html, and copies the shim and theme into public/.

    python3 scripts/build.py           # writes public/
    python3 scripts/build.py --test    # also writes test/index.html, which
                                       # runs the Worker in the browser
                                       # against made-up ClickUp data
"""
import pathlib
import shutil
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
PUBLIC = ROOT / "public"


def compose(head_extra: str = "", asset_prefix: str = "") -> str:
    shell = (SITE / "shell.html").read_text(encoding="utf-8")
    board = (ROOT / "board" / "index.html").read_text(encoding="utf-8")
    if "<!--TB_BOARD-->" not in shell:
        sys.exit("site/shell.html is missing the <!--TB_BOARD--> marker")
    out = shell.replace("<!--TB_BOARD-->", board).replace("<!--TB_HEAD_EXTRA-->", head_extra)
    if asset_prefix:
        out = out.replace('href="theme.css"', f'href="{asset_prefix}theme.css"')
        out = out.replace('src="dash-shim.js"', f'src="{asset_prefix}dash-shim.js"')
    return out


def main() -> None:
    PUBLIC.mkdir(exist_ok=True)
    (PUBLIC / "index.html").write_text(compose(), encoding="utf-8")
    for name in ("dash-shim.js", "theme.css"):
        shutil.copyfile(SITE / name, PUBLIC / name)
    print("wrote public/index.html, public/dash-shim.js, public/theme.css")

    if "--test" in sys.argv:
        test = ROOT / "test"
        # A build stamp on the URLs makes the browser load fresh copies after each build.
        v = str(int(time.time()))
        extra = (
            '<script type="importmap">{"imports":{"/worker/index.js":"/worker/index.js?v=' + v + '"}}</script>'
            '<script type="module" src="/test/mock.js?v=' + v + '"></script>'
        )
        (test / "index.html").write_text(compose(extra, "/public/"), encoding="utf-8")
        print("wrote test/index.html (serve the repo root and open /test/)")


if __name__ == "__main__":
    main()
