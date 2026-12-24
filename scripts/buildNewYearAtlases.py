"""Rebuild the New Year sprite atlases from resources/sprites/newyear.

Starts from the normal atlas and swaps in the New Year strips, so rows without
a New Year version keep their normal art. Rerun after changing either.

    python scripts/buildNewYearAtlases.py    (needs Pillow)
"""

import json
from pathlib import Path

from PIL import Image

RESOURCES = Path(__file__).resolve().parent.parent / "resources"
ATLASES = RESOURCES / "atlases"
ART = RESOURCES / "sprites" / "newyear"

# fx-atlas row -> (strip, frame width). Rows are the FX_* values in FxThemes.ts;
# frame counts and timings are in NewYearArt.ts.
FX_ROWS = {
    0: ("firework", 60),
    1: ("sam_confetti", 48),
    6: ("firework_red", 30),
    7: ("firework_cyan", 30),
    8: ("firework_yellow", 30),
    11: ("conquest", 28),
}


def load(path: Path) -> Image.Image:
    return Image.open(path).convert("RGBA")


def build_fx() -> None:
    base = load(ATLASES / "fx-atlas.png")
    meta = json.loads((ATLASES / "fx-atlas-meta.json").read_text("utf8"))
    strips = []
    for i, row in enumerate(meta["rows"]):
        if i in FX_ROWS:
            name, frame_width = FX_ROWS[i]
            strip = load(ART / f"{name}.png")
        else:
            top = row["yOffset"]
            strip = base.crop((0, top, base.width, top + row["height"]))
            frame_width = row["worldWidth"]
        strips.append((strip, frame_width))

    width = max(strip.width for strip, _ in strips)
    height = sum(strip.height for strip, _ in strips)
    atlas = Image.new("RGBA", (width, height))
    rows = []
    y = 0
    for strip, frame_width in strips:
        atlas.paste(strip, (0, y))
        rows.append(
            {
                "yOffset": y,
                "height": strip.height,
                "worldWidth": frame_width,
                "worldHeight": strip.height,
            }
        )
        y += strip.height
    atlas.save(ATLASES / "fx-atlas-newyear.png", optimize=True)
    (ATLASES / "fx-atlas-newyear-meta.json").write_text(
        json.dumps({"width": width, "height": height, "rows": rows}, indent=2) + "\n",
        "utf8",
        newline="\n",
    )


if __name__ == "__main__":
    build_fx()
