"""Replace OpenFront's proprietary assets with GrosFront placeholders.

Usage (from the repo root, needs: pip install pillow fonttools):
    python selfhost/gen_placeholder_assets.py . GrosFront
Keeps the same file names so no code needs to change.
"""
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

root = Path(sys.argv[1])
NAME = sys.argv[2] if len(sys.argv) > 2 else "GrosFront"
SHORT = "".join(c for c in NAME if c.isupper())[:2] or NAME[:2].upper()
prop = root / "proprietary"
BG = (17, 24, 39)
ACCENT = (234, 88, 12)
WHITE = (255, 255, 255)

# 1. Font: Overpass Bold (SIL OFL, already in resources/) converted to TTF.
font_path = prop / "fonts" / "OpenFront.ttf"
f = TTFont(str(root / "resources" / "fonts" / "overpass-bold.woff"))
f.flavor = None
f.save(str(font_path))


def font(size):
    return ImageFont.truetype(str(font_path), size)


def centered_text(draw, box, text, size, fill):
    fnt = font(size)
    l, t, r, b = draw.textbbox((0, 0), text, font=fnt)
    x = box[0] + (box[2] - box[0] - (r - l)) / 2 - l
    y = box[1] + (box[3] - box[1] - (b - t)) / 2 - t
    draw.text((x, y), text, font=fnt, fill=fill)


def wordmark(w, h, text, fill=WHITE):
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    size = h
    while size > 8:
        l, t, r, b = d.textbbox((0, 0), text, font=font(size))
        if r - l <= w * 0.96 and b - t <= h * 0.9:
            break
        size -= 2
    centered_text(d, (0, 0, w, h), text, size, fill)
    return im


img = prop / "images"
for fname, (w, h) in {
    "OpenFront.png": (1310, 298),
    "OpenFrontLogo.png": (450, 85),
}.items():
    wordmark(w, h, NAME.upper()).save(img / fname)
wordmark(1917, 361, NAME.upper()).save(img / "OpenFront.webp")
wordmark(517, 298, SHORT).save(img / "OF.png")
wordmark(617, 361, SHORT).save(img / "OF.webp")

# Key art (social preview)
ka = Image.new("RGB", (1200, 675), BG)
d = ImageDraw.Draw(ka)
d.rectangle((0, 600, 1200, 675), fill=ACCENT)
ka.paste(wordmark(1000, 200, NAME.upper()), (100, 200), wordmark(1000, 200, NAME.upper()))
ka.save(img / "KeyArt.jpg", quality=90)

# Icons
icons = prop / "icons"
ic = Image.new("RGB", (512, 512), BG)
centered_text(ImageDraw.Draw(ic), (0, 0, 512, 512), SHORT, 240, ACCENT)
ic.save(icons / "icon512_maskable.png")
ir = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
dr = ImageDraw.Draw(ir)
dr.rounded_rectangle((0, 0, 511, 511), radius=96, fill=BG)
centered_text(dr, (0, 0, 512, 512), SHORT, 280, ACCENT)
ir.save(icons / "icon512_rounded.png")


# SVGs (text uses the page's/system sans-serif font)
def svg_logo(fill):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 450 85" width="450" height="85">'
        f'<text x="225" y="64" text-anchor="middle" font-family="Overpass, Arial, sans-serif" '
        f'font-weight="800" font-size="62" letter-spacing="2" fill="{fill}">{NAME.upper()}</text></svg>\n'
    )


(img / "OpenFrontLogo.svg").write_text(svg_logo("#ffffff"), encoding="utf-8")
(img / "OpenFrontLogoDark.svg").write_text(svg_logo("#111827"), encoding="utf-8")
(img / "Favicon.svg").write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    '<rect width="64" height="64" rx="12" fill="#111827"/>'
    '<text x="32" y="44" text-anchor="middle" font-family="Arial, sans-serif" '
    f'font-weight="900" font-size="30" fill="#ea580c">{SHORT}</text></svg>\n',
    encoding="utf-8",
)

# Sounds: short silent MP3s (MPEG-1 Layer III, 128 kbps, 44.1 kHz, zeroed frames).
frame = bytes([0xFF, 0xFB, 0x90, 0x64]) + bytes(417 - 4)
silent = frame * 40  # ~1 second
snd = prop / "sounds"
for rel in [
    "effects/game-start-alert.mp3",
    "music/gameplay.mp3",
    "music/gameplay-2.mp3",
    "music/gameplay-3.mp3",
    "music/menu-theme.mp3",
]:
    (snd / rel).write_bytes(silent)

print("done")
