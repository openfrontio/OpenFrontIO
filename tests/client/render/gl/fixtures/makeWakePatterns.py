"""Rebuild wake-patterns.json, which WakePass.test.ts compares the game with.

Each film shows a wake as it was designed: a PNG strip of 48 frames of 82 x 31 pixels,
12 frames a second, two pixels per tile, with the boat at (74, 15) going right. Give a
film for every style and number of colours in FILMS:

    python tests/client/render/gl/fixtures/makeWakePatterns.py \\
        wakeGradient-4=film.png wakePaddles-6=film.png ...    (needs Pillow)

Out of it come some frames as rows of pixels, from the boat back: the number of the
colour that each has, or "." for nothing. "colors" is the film's own colours in their
order, which --colors gives:  --colors wakeGradient-4="061637 09596c 23dab7 efff9a"
"""

import json
import sys
from pathlib import Path

from PIL import Image

WIDTH, HEIGHT = 82, 31
BOAT_X = 74
COLUMNS = 43
FRAMES = (0, 12, 24, 36)

FILMS = [
    *(f"{style}-4" for style in ("wakeGradient", "wakeFlame", "wakeSplit", "wakeStepped")),
    *(
        f"{style}-{count}"
        for style in (
            "wakeTransition",
            "wakePaddles",
            "wakeFoamBeads",
            "wakeScales",
            "wakeEddies",
            "wakePlait",
        )
        for count in (6, 8)
    ),
]


def read(film: Image.Image, frame: int, colors: list[str]) -> list[str]:
    inks = [tuple(bytes.fromhex(color)) for color in colors]
    rows = []
    for y in range(HEIGHT):
        row = ""
        for back in range(COLUMNS):
            *color, alpha = film.getpixel((frame * WIDTH + BOAT_X - back, y))
            row += str(inks.index(tuple(color))) if alpha else "."
        rows.append(row.rstrip("."))
    return rows


def main() -> None:
    args = [arg for arg in sys.argv[1:] if arg != "--colors"]
    given = [arg.split("=", 1) for arg in args]
    films = {name: value for name, value in given if value.endswith(".png")}
    colors = {name: value for name, value in given if not value.endswith(".png")}
    out = []
    for name in FILMS:
        film = Image.open(films[name]).convert("RGBA")
        style, count = name.split("-")
        out.append(
            {
                "style": style,
                "colorCount": int(count),
                "frames": {f: read(film, f, colors[name].split()) for f in FRAMES},
            }
        )
    target = Path(__file__).with_name("wake-patterns.json")
    target.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8", newline="\n")


main()
