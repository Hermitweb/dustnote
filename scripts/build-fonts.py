#!/usr/bin/env python3
"""生成自托管字体资源（Manrope，SIL Open Font License 1.1）。

为什么需要它：`--mn-font` / 设置页里的「Manrope」曾经是个死控件——仓库里没有任何
字体文件，写了名字也不会被加载。现在字体随包发布，这三个目录就是产物：

  web/public/fonts/                      woff2 子集 × 6（按 unicode-range 懒加载）
  miniprogram/src/assets/fonts/          woff2 子集（同上，H5 用）
  mobile/android/app/src/main/assets/fonts/   RN 约定的 Manrope.ttf / Manrope_bold.ttf

RN 侧只发 Regular 与 Bold：`ReactFontManager` 对 assets 字体只查
`fonts/<族名>.ttf` / `_bold` / `_italic` / `_bold_italic` 四个槽位（见
react-native/ReactAndroid/.../ReactFontManager.java 的 EXTENSIONS），
且 `getNearestStyle()` 只区分 400 与 >=700，多发的中间档不会被读到。

用法（需要网络 + fonttools）：
    pip install fonttools brotli
    python scripts/build-fonts.py
"""

from __future__ import annotations

import re
import subprocess
import sys
import urllib.request
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web" / "public" / "fonts"
MP_DIR = ROOT / "miniprogram" / "src" / "assets" / "fonts"
RN_DIR = ROOT / "mobile" / "android" / "app" / "src" / "main" / "assets" / "fonts"

CSS_URL = "https://fonts.googleapis.com/css2?family=Manrope:wght@400..800&display=swap"
VAR_TTF_URL = "https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/manrope/Manrope%5Bwght%5D.ttf"
OFL_URL = "https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/manrope/OFL.txt"

# RN 资产字体只认这四个后缀，这里只生成用得到的两档
RN_WEIGHTS = {400: "Manrope.ttf", 700: "Manrope_bold.ttf"}
# 子集化到 app 实际使用的语言（界面只有中文与英文），省下西里尔/希腊/越南
RN_UNICODES = "U+0000-024F,U+2000-206F"

UA = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
    )
}


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def download_woff2_subsets() -> list[tuple[str, str, str, str]]:
    """返回 [(子集名, 文件名, 下载 url, unicode-range), ...]，顺序与 Google 的 CSS 一致。"""
    css = fetch(CSS_URL).decode("utf-8")
    blocks = re.findall(r"/\* ([a-z-]+) \*/\s*@font-face \{(.*?)\}", css, re.DOTALL)
    if not blocks:
        raise SystemExit("Google Fonts CSS 解析失败：没找到 @font-face 块")
    out = []
    for name, body in blocks:
        url = re.search(r"url\((https://[^)]+)\)", body).group(1)
        urange = re.search(r"unicode-range: ([^;]+);", body).group(1).strip()
        out.append((name, f"manrope-{name}.woff2", url, urange))
    return out


def build_rn_fonts(var_ttf: Path) -> None:
    RN_DIR.mkdir(parents=True, exist_ok=True)
    for weight, filename in RN_WEIGHTS.items():
        font = TTFont(var_ttf)
        instantiateVariableFont(font, {"wght": weight}, inplace=True)
        for rec in font["name"].names:
            if rec.nameID in (1, 4, 16):
                rec.toUnicode("Manrope")
            elif rec.nameID in (2, 17):
                rec.toUnicode("Regular" if weight < 700 else "Bold")
            elif rec.nameID == 6:
                rec.toUnicode(f"Manrope-{filename[:-4]}")
        staged = var_ttf.parent / f"Manrope-{weight}.ttf"
        font.save(staged)
        font.close()
        target = RN_DIR / filename
        # 走 CLI：fontTools 的 Python API 在「请求了字体里不存在的码位」时
        # 会在报错路径上自己抛 TypeError（unicodes_missing 里混进字符串），
        # 而 CLI 会正常忽略缺失码位。这里用子进程复用同一个解释器。
        subprocess.run(
            [
                sys.executable,
                "-m",
                "fontTools.subset",
                str(staged),
                f"--unicodes={RN_UNICODES}",
                f"--output-file={RN_DIR / filename}",
                "--no-hinting",
                "--desubroutinize",
                "--name-IDs=*",
            ],
            check=True,
        )
        staged.unlink()
        print(f"  RN   {target.relative_to(ROOT)}  {target.stat().st_size} bytes")


def main() -> int:
    print("→ 下载 Manrope 可变字体与子集")
    var_bytes = fetch(VAR_TTF_URL)
    var_ttf = ROOT / ".tmp" / "Manrope-var.ttf"
    var_ttf.parent.mkdir(parents=True, exist_ok=True)
    var_ttf.write_bytes(var_bytes)

    for directory in (WEB_DIR, MP_DIR):
        directory.mkdir(parents=True, exist_ok=True)

    print("→ 写 woff2 子集")
    for name, filename, url, _urange in download_woff2_subsets():
        data = fetch(url)
        for directory in (WEB_DIR, MP_DIR):
            target = directory / filename
            target.write_bytes(data)
        print(f"  {name:<16} {len(data)} bytes × 2 端")

    print("→ 写 RN 静态字体")
    build_rn_fonts(var_ttf)

    print("→ 写许可证")
    license_text = fetch(OFL_URL).decode("utf-8")
    for directory in (WEB_DIR, MP_DIR, RN_DIR):
        (directory / "LICENSE-Manrope.txt").write_text(license_text, encoding="utf-8")

    print("完成。改动请用 git status 核对。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
