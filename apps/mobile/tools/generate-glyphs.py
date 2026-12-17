"""Extend the bundled glyph font in place. Requires fonttools and skia-pathops.
Pass --specimen PATH to render a proof sheet with Pillow.
"""

import argparse
from pathlib import Path

import pathops
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from fontTools.ttLib import TTFont

FONT = Path(__file__).resolve().parents[1] / "assets" / "BloomshockGlyphs.ttf"

# The order assigns U+E001 onward. Append new entries to keep existing codepoints stable.
OUTLINES = {
    "garden": "M3 21H21 M4 20V12 Q4 6 12 3 Q20 6 20 12V20 M12 20V13 M12 16Q6 16 7 11Q12 11 12 16 M12 14Q12 9 17 9Q17 14 12 14",
    "shop": "M4 9H20L18 21H6Z M8 9V7C8 2 16 2 16 7V9 M10 15Q10 12 15 12Q15 17 10 17 M9 18L13 14",
    "daily": "M5 14C1 13 3 7 7 8C8 2 17 2 18 8C23 8 23 15 18 15H16 M12 10L8 16H12L10 22L16 14H12Z",
    "hatchery": "M20 15C20 24 4 24 4 15C4 10 9 3 12 3C15 3 20 10 20 15Z M5 12L9 14L12 10L14 15L18 12",
    "social": "M2 20H22 M4 19V12Q4 6 12 3Q20 6 20 12V19 M12 6V19 M7 14Q12 14 12 18Q7 18 7 14Z M17 11Q17 15 12 15Q12 11 17 11Z",
    "close": "M6 6L18 18M18 6L6 18",
    "back": "M19 12H5M11 6L5 12L11 18",
    "chevron": "M9 5L16 12L9 19",
    "dome": "M2 20H22 M4 19V13C4 8 7 5 12 4C17 5 20 8 20 13V19 M9 19V13Q9 8 12 4Q15 8 15 13V19 M4 13H20",
    "auction": "M3 21H15 M5 18H13 M10 11L17 18 M7 8L13 2L18 7L12 13Z M15 3L19 7 M6 8L11 13",
    "guild": "M12 22C9 20 4 17 4 12V5L12 3L20 5V12C20 17 15 20 12 22Z M8 13L12 17L16 13L12 8Z",
    "invite": "M9 17L6 20Q3 21 2 18Q1 16 3 14L7 10Q10 8 12 10 M15 7L18 4Q21 3 22 6Q23 8 21 10L17 14Q14 16 12 14 M8 16L16 8",
    "dewdrop": "M12 2C10 7 5 10 5 15C5 19 8 22 12 22C16 22 19 19 19 15C19 10 14 7 12 2Z M8 15Q8 18 11 19",
    "leaf": "M4 20L16 8 M6 17C1 7 13 4 21 3C21 12 17 22 6 17Z M10 14V10",
    "bolt": "M13 2L5 13H11L10 22L19 10H13Z",
    "shield": "M12 22C8 20 4 16 4 11V5L12 2L20 5V11C20 16 16 20 12 22Z M8 12L11 15L16 9",
    "check": "M5 12L10 17L19 7",
    "star": "M12 2L15 9L22 12L15 15L12 22L9 15L2 12L9 9Z",
    "jar": "M7 3H17V6H7Z M8 6V9Q5 11 5 15V19Q5 22 8 22H16Q19 22 19 19V15Q19 11 16 9V6 M8 16Q12 13 16 16",
    "replay": "M5 7C8 2 16 2 20 7C24 14 19 21 12 21C8 21 5 19 4 16 M4 4V9H9 M10 9L16 12L10 16Z",
    "trophy": "M8 3H16V10Q16 15 12 15Q8 15 8 10Z M8 5H3V7Q3 11 8 12 M16 5H21V7Q21 11 16 12 M12 15V20 M7 21H17",
    "gift": "M3 9H21V13H3Z M5 13V21H19V13 M12 9V21 M12 9Q5 9 6 5Q8 1 12 9Q16 1 18 5Q19 9 12 9",
    "wind": "M3 8H15Q20 8 20 5Q20 2 17 3 M2 12H20Q23 12 22 9 M5 16H14Q18 16 18 19Q18 22 15 21",
    "alert": "M12 3L22 21H2Z M12 9V14 M12 17V17.4",
    "settings": "M10 3H14L15 6L18 6L20 9L18 12L20 15L18 18L15 18L14 21H10L9 18L6 18L4 15L6 12L4 9L6 6L9 6Z M15 12C15 16 9 16 9 12C9 8 15 8 15 12Z",
    "rain": "M5 13C1 13 2 7 7 7C8 2 16 2 18 7C23 7 23 13 19 13H5 M7 16L5 20 M13 16L11 20 M19 16L17 20",
    "frost": "M12 2V22 M3.3 7L20.7 17 M3.3 17L20.7 7 M9 4L12 7L15 4 M9 20L12 17L15 20 M3.5 10.5L7.7 9.5L6.5 5.4 M17.5 18.6L16.3 14.5L20.5 13.5 M3.5 13.5L7.7 14.5L6.5 18.6 M17.5 5.4L16.3 9.5L20.5 10.5",
    "lightning": "M13 2L5 13H11L10 22L19 10H13Z",
    "blood_moon": "M16 3C9 2 4 6 4 12C4 18 8 21 13 21C17 21 20 18 21 15C14 17 10 10 16 3Z M19 5V9 M17 7H21",
    "aurora": "M3 6C10 16 14 0 21 6 M3 11C10 21 14 5 21 11 M3 16C10 26 14 10 21 16",
    "clear": "M17 12C17 18.67 7 18.67 7 12C7 5.33 17 5.33 17 12Z M12 2V4 M12 20V22 M2 12H4 M20 12H22 M5 5L6.4 6.4 M17.6 17.6L19 19 M5 19L6.4 17.6 M17.6 6.4L19 5",
    "arrow_n": "M12 20V4 M6 10L12 4L18 10",
    "arrow_e": "M4 12H20 M14 6L20 12L14 18",
    "arrow_s": "M12 4V20 M6 14L12 20L18 14",
    "arrow_w": "M20 12H4 M10 6L4 12L10 18",
}


def add_icons():
    font = TTFont(FONT, recalcTimestamp=False)
    units = font["head"].unitsPerEm
    scale = units / 24
    glyph_order = font.getGlyphOrder()
    for codepoint, (name, outline) in enumerate(OUTLINES.items(), 0xE001):
        path = pathops.Path()
        parse_path(outline, path.getPen())
        path.stroke(1.6, pathops.LineCap.ROUND_CAP, pathops.LineJoin.ROUND_JOIN, 4)
        path.convertConicsToQuads(0.02)
        path = pathops.simplify(path)
        pen = TTGlyphPen(None)
        # Fit the existing 850/-150 line metrics and flip SVG coordinates.
        path.draw(TransformPen(Cu2QuPen(pen, 0.75), (scale, 0, 0, -scale, 0, font["hhea"].ascent)))
        glyph = pen.glyph()
        glyph.recalcBounds(font["glyf"])
        glyph_name = "icon." + name
        if glyph_name not in glyph_order:
            glyph_order.append(glyph_name)
        font["glyf"][glyph_name] = glyph
        font["hmtx"][glyph_name] = (units, glyph.xMin)
        for table in font["cmap"].tables:
            if table.isUnicode():
                table.cmap[codepoint] = glyph_name
    font.setGlyphOrder(glyph_order)
    font.save(FONT)


def render_specimen(destination):
    from PIL import Image, ImageDraw, ImageFont

    names = ["currency drop", *OUTLINES]
    columns = 6
    image = Image.new("RGB", (columns * 130, ((len(names) + columns - 1) // columns) * 92), "#152423")
    draw = ImageDraw.Draw(image)
    small, large = (ImageFont.truetype(FONT, size) for size in (22, 48))
    for i, name in enumerate(names):
        x, y = i % columns * 130, i // columns * 92
        glyph = chr(0xE000 + i)
        draw.text((x + 12, y + 20), glyph, font=small, fill="#E5BC74")
        draw.text((x + 49, y + 6), glyph, font=large, fill="#E5BC74")
        draw.text((x + 12, y + 64), name, fill="#F1EADB")
    image.save(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--specimen", type=Path)
    args = parser.parse_args()
    add_icons()
    if args.specimen:
        render_specimen(args.specimen)
