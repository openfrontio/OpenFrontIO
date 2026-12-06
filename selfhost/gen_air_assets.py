"""GrosFront: draw the airport / plane icons and sprites.

Usage (from the repo root, needs: pip install pillow):
    python selfhost/gen_air_assets.py .

- Appends an airport column to resources/atlases/icon-atlas.png (64 px cells)
  and 3 plane columns to resources/atlases/unit-atlas.png (13 px cells), only
  if they are not there yet (safe to re-run).
- Writes the SVG icons used by the build and radial menus.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

root = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
res = root / "resources"

# Shapes in a 24x24 box (same as the SVG viewBox).
PLANE = [(12, 1), (13.5, 3), (13.5, 9), (22, 14), (22, 16.5), (13.5, 13.5),
         (13.5, 19), (16.5, 21.5), (16.5, 23), (12, 21.8), (7.5, 23),
         (7.5, 21.5), (10.5, 19), (10.5, 13.5), (2, 16.5), (2, 14),
         (10.5, 9), (10.5, 3)]
# Cargo plane: small, straight wings and a fat body, so it reads as a freighter
# next to the swept fighter jet.
CARGO = [(12, 4), (13.6, 6), (13.6, 10), (20, 11.5), (20, 14), (13.6, 13.5),
         (13.6, 18.5), (16, 20), (16, 21.5), (12, 20.8), (8, 21.5), (8, 20),
         (10.4, 18.5), (10.4, 13.5), (4, 14), (4, 11.5), (10.4, 10), (10.4, 6)]
JET = [(12, 0.5), (13.4, 5), (13.4, 9), (21.5, 18), (21.5, 20), (13.4, 17),
       (14.8, 21), (14.8, 23), (12, 21.8), (9.2, 23), (9.2, 21), (10.6, 17),
       (2.5, 20), (2.5, 18), (10.6, 9), (10.6, 5)]


def scaled(points, scale, dx=0.0, dy=0.0):
    return [(x * scale + dx, y * scale + dy) for x, y in points]


def svg(paths: str) -> str:
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" '
        f'fill="#fff">{paths}</svg>\n'
    )


def poly(points) -> str:
    return '<polygon points="' + " ".join(f"{x:g},{y:g}" for x, y in points) + '"/>'


AIRPORT_PLANE = scaled(PLANE, 0.75, 3, 0)
img = res / "images"
(img / "AirportIconWhite.svg").write_text(
    svg(poly(AIRPORT_PLANE) + '<rect x="2" y="20" width="20" height="2.5" rx="1"/>'),
    encoding="utf-8",
)
(img / "FighterJetIconWhite.svg").write_text(svg(poly(JET)), encoding="utf-8")
(img / "ParatrooperIconWhite.svg").write_text(
    svg(
        '<path d="M2 10a10 8 0 0 1 20 0z"/>'
        '<path d="M2.6 10.6 11 18M21.4 10.6 13 18M12 10v8" stroke="#fff" '
        'stroke-width="1.2" fill="none"/>'
        '<circle cx="12" cy="19" r="1.8"/><rect x="10.8" y="20" width="2.4" '
        'height="3.5" rx="1"/>'
    ),
    encoding="utf-8",
)

# Structure icon atlas: one more 64 px column for the airport.
icon_path = res / "atlases" / "icon-atlas.png"
icons = Image.open(icon_path).convert("RGBA")
if icons.width == 64 * 6:
    cell = Image.new("RGBA", (64 * 4, 64 * 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(cell)
    s = 64 * 4 / 24
    d.polygon(scaled(AIRPORT_PLANE, s * 0.8, 64 * 0.4, 64 * 0.3), fill="white")
    d.rounded_rectangle((2.5 * s, 21 * s, 21.5 * s, 23 * s), radius=s, fill="white")
    cell = cell.resize((64, 64), Image.LANCZOS)
    out = Image.new("RGBA", (64 * 7, 64), (0, 0, 0, 0))
    out.paste(icons, (0, 0))
    out.paste(cell, (64 * 6, 0))
    out.save(icon_path)

# Unit atlas: cargo plane, paratrooper plane, fighter jet (13 px, greys that
# the shader tints with the owner's colours).
unit_path = res / "atlases" / "unit-atlas.png"
units = Image.open(unit_path).convert("RGBA")
if units.width == 13 * 15:
    # Already extended: only repaint the cargo column (index 12).
    big = Image.new("RGBA", (13 * 8, 13 * 8), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    # Smaller than the other planes (65 %), centred in the cell.
    k = 13 * 8 / 24 * 0.65
    d.polygon(scaled(CARGO, k, 52 - 12 * k, 52 - 13 * k),
              fill=(235, 235, 235, 255), outline=(70, 70, 70, 255), width=4)
    units.paste((0, 0, 0, 0), (13 * 12, 0, 13 * 13, 13))
    units.paste(big.resize((13, 13), Image.NEAREST), (13 * 12, 0))
    units.save(unit_path)
elif units.width == 13 * 12:
    out = Image.new("RGBA", (13 * 15, 13), (0, 0, 0, 0))
    out.paste(units, (0, 0))
    for i, (shape, body) in enumerate(
        [(CARGO, 235), (PLANE, 100), (JET, 180)]
    ):
        big = Image.new("RGBA", (13 * 8, 13 * 8), (0, 0, 0, 0))
        d = ImageDraw.Draw(big)
        d.polygon(scaled(shape, 13 * 8 / 24), fill=(body, body, body, 255),
                  outline=(70, 70, 70, 255), width=6)
        cell = big.resize((13, 13), Image.NEAREST)
        out.paste(cell, (13 * (12 + i), 0))
    out.save(unit_path)

# GrosFront: oil derrick icon (a lattice tower with a crown and a pump arm).
DERRICK = [(12, 2), (14, 2), (19, 22), (16.5, 22), (12, 8), (7.5, 22),
           (5, 22), (10, 2)]
ARM = [(3, 6), (15, 5), (15, 7.2), (3, 8.2)]
(img / "OilDerrickIconWhite.svg").write_text(
    svg(poly(DERRICK) + poly(ARM) + '<rect x="3" y="21" width="18" height="2.5" rx="1"/>'),
    encoding="utf-8",
)
icons = Image.open(icon_path).convert("RGBA")
if icons.width == 64 * 7:
    big = Image.new("RGBA", (64 * 4, 64 * 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    k = 64 * 4 / 24
    for shape in (DERRICK, ARM):
        d.polygon(scaled(shape, k * 0.8, 64 * 0.4, 64 * 0.3), fill="white")
    d.rounded_rectangle((4 * k, 21.5 * k, 20 * k, 23 * k), radius=k, fill="white")
    cell = big.resize((64, 64), Image.LANCZOS)
    out = Image.new("RGBA", (64 * 8, 64), (0, 0, 0, 0))
    out.paste(icons, (0, 0))
    out.paste(cell, (64 * 7, 0))
    out.save(icon_path)

print("done")
