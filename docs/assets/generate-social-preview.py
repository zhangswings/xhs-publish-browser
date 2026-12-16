#!/usr/bin/env python3
"""Generate the repository social preview card. Requires Pillow and macOS system fonts."""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

W, H = 1280, 640
BG_TOP = (10, 15, 31)
BG_BOTTOM = (20, 29, 57)
RED = (255, 54, 80)
TEAL = (48, 213, 180)
INK = (245, 247, 255)
MUTED = (165, 177, 208)
CARD = (23, 33, 63)

def font(size, kind="cjk"):
    if kind == "latin-bold":
        return ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", size)
    return ImageFont.truetype("/System/Library/Fonts/Hiragino Sans GB.ttc", size)

img = Image.new("RGB", (W, H), BG_TOP)
pix = img.load()
for y in range(H):
    t = y / (H - 1)
    for x in range(W):
        glow = max(0, 1 - ((x - 1020) ** 2 + (y - 110) ** 2) ** 0.5 / 520)
        r = int(BG_TOP[0] * (1 - t) + BG_BOTTOM[0] * t + 28 * glow)
        g = int(BG_TOP[1] * (1 - t) + BG_BOTTOM[1] * t + 8 * glow)
        b = int(BG_TOP[2] * (1 - t) + BG_BOTTOM[2] * t + 34 * glow)
        pix[x, y] = (min(r, 255), min(g, 255), min(b, 255))

d = ImageDraw.Draw(img)
# subtle grid dots
for y in range(34, H, 34):
    for x in range(34, W, 34):
        d.ellipse((x, y, x + 2, y + 2), fill=(35, 48, 82))

# brand mark (geometric, not the platform logo)
d.rounded_rectangle((72, 66, 140, 134), radius=18, fill=RED)
d.rounded_rectangle((90, 84, 104, 116), radius=4, fill="white")
d.rounded_rectangle((112, 84, 126, 104), radius=4, fill="white")

# eyebrow
d.text((164, 77), "OPEN SOURCE  ·  CLI / AGENT SKILL / MCP", font=font(23, "latin-bold"), fill=(196, 207, 234))
# title
d.text((72, 164), "xhs-publish-browser", font=font(74, "latin-bold"), fill=INK)
# subtitle
d.text((76, 266), "面向 AI Agent 的小红书图文发布与校验工具", font=font(38), fill=(226, 232, 248))
d.text((76, 326), "独立 Chrome CDP  ·  默认 dry-run  ·  严格回读与安全门禁", font=font(29), fill=MUTED)

# feature cards
features = [
    ("01", "dry-run 预览", "先核对，再显式发布", RED),
    ("02", "严格回读", "标题 / 正文 / 图片 / 话题", TEAL),
    ("03", "MCP + Skill", "可接入本地 AI 工作流", (255, 182, 72)),
]
x = 72
for num, title, desc, color in features:
    d.rounded_rectangle((x, 414, x + 348, 554), radius=22, fill=CARD, outline=(42, 58, 102), width=2)
    d.rounded_rectangle((x + 24, 440, x + 72, 488), radius=14, fill=color)
    d.text((x + 35, 449), num, font=font(19, "latin-bold"), fill=(10, 15, 31))
    d.text((x + 90, 442), title, font=font(28), fill=INK)
    d.text((x + 24, 506), desc, font=font(21), fill=MUTED)
    x += 372

# footer
d.text((76, 588), "Node.js 22.12+  ·  MIT License  ·  github.com/zhangswings/xhs-publish-browser", font=font(20), fill=(137, 151, 187))

out = Path(__file__).with_name("social-preview.png")
img.save(out, optimize=True)
print(out)
