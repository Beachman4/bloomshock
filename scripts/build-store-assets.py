#!/usr/bin/env python3
"""
Bloomshock Store Marketing Asset Builder
========================================
Reproducible Pillow pipeline that produces high-impact, conversion-focused
marketing PNGs (strictly RGB, zero alpha channel) for Google Play and Apple
App Store in `dist/store-marketing/`.

Generated assets:
  1. App Icons (strictly RGB, no alpha):
     - dist/store-marketing/google-play/icon-512x512.png        (512x512)
     - dist/store-marketing/apple-app-store/icon-1024x1024.png  (1024x1024)
  2. 6-Slide Phone Screenshot Sets (strictly RGB, no alpha):
     - dist/store-marketing/google-play/01..06                  (1080x1920)
     - dist/store-marketing/apple-app-store/6.7-inch/01..06     (1290x2796)
     - dist/store-marketing/apple-app-store/6.5-inch/01..06     (1242x2688)
  3. Optional Google Play Feature Graphic (if raw-feature-art.png exists):
     - dist/store-marketing/google-play/feature-graphic-1024x500.png (1024x500)

Usage:
    python scripts/build-store-assets.py
"""

from __future__ import annotations

import math
import random
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Tuple

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

# ---------------------------------------------------------------------------
# Paths & Constants
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = REPO_ROOT / "dist"
OUT_ROOT = DIST_DIR / "store-marketing"
ICON_SRC = REPO_ROOT / "apps" / "mobile" / "assets" / "icon.png"
RAW_FEATURE_ART = OUT_ROOT / "raw-feature-art.png"

FONT_HEADLINE = (
    REPO_ROOT
    / "node_modules"
    / "@expo-google-fonts"
    / "im-fell-double-pica"
    / "400Regular"
    / "IMFellDoublePica_400Regular.ttf"
)
FONT_KICKER = (
    REPO_ROOT
    / "node_modules"
    / "@expo-google-fonts"
    / "barlow-semi-condensed"
    / "700Bold"
    / "BarlowSemiCondensed_700Bold.ttf"
)

# Android system chrome crop ratios for 1080x2400 captures:
# - Status bar icons end at y=53; game top header badge begins at y=80 -> crop top 64px (2.67%)
# - Bottom tab labels end at y=2300; Android white gesture pill is y=2364..2373 -> crop bottom 60px (2.50%)
CROP_TOP_FRAC = 64 / 2400
CROP_BOTTOM_FRAC = 60 / 2400


@dataclass(frozen=True)
class SlideSpec:
    filename: str
    source_rel: str
    crop_top_px: int
    crop_bottom_px: int
    kicker: str
    headline_line1: str
    headline_line2: str
    accent_primary: str
    accent_secondary: str
    seed: int


@dataclass(frozen=True)
class TargetSpec:
    name: str
    out_dir: Path
    width: int
    height: int
    top_pad_frac: float
    kicker_font_frac: float
    headline_font_frac: float
    phone_top_frac: float
    phone_bottom_margin_frac: float


SLIDES: Tuple[SlideSpec, ...] = (
    SlideSpec(
        filename="01-grow-mutant-blooms.png",
        source_rel="mobile-verification/v3/ftue-07-eclipse.png",
        crop_top_px=128,
        crop_bottom_px=60,
        kicker="MUTANT BOTANY",
        headline_line1="Grow Giant",
        headline_line2="Mutant Blooms",
        accent_primary="#3EE6C5",
        accent_secondary="#E3B86A",
        seed=101,
    ),
    SlideSpec(
        filename="02-chain-storm-combos.png",
        source_rel="mobile-verification/v3/ftue-05-conducted.png",
        crop_top_px=128,
        crop_bottom_px=60,
        kicker="STORM COMBOS",
        headline_line1="Chain Storms",
        headline_line2="For Mega Combos",
        accent_primary="#58C4FF",
        accent_secondary="#F0C66E",
        seed=202,
    ),
    SlideSpec(
        filename="03-harvest-or-risk.png",
        source_rel="mobile-verification/v3/ftue-06-siren.png",
        crop_top_px=128,
        crop_bottom_px=60,
        kicker="RISK VS REWARD",
        headline_line1="Harvest Safe",
        headline_line2="Or Risk It All",
        accent_primary="#E6645A",
        accent_secondary="#F0C66E",
        seed=303,
    ),
    SlideSpec(
        filename="04-raid-rivals.png",
        source_rel="mobile-verification/v3/ftue-10-raid.png",
        crop_top_px=128,
        crop_bottom_px=60,
        kicker="RIVAL RAIDS",
        headline_line1="Raid Rivals",
        headline_line2="Cut Deeper Or Run",
        accent_primary="#4CE0A8",
        accent_secondary="#E05A72",
        seed=404,
    ),
    SlideSpec(
        filename="05-museum-trophies.png",
        source_rel="mobile-verification/v3/32-social-dome.png",
        crop_top_px=186,
        crop_bottom_px=60,
        kicker="TROPHY DOME",
        headline_line1="Preserve Rare",
        headline_line2="Museum Trophies",
        accent_primary="#F0C66E",
        accent_secondary="#B68742",
        seed=505,
    ),
    SlideSpec(
        filename="06-collect-mythic-seeds.png",
        source_rel="mobile-verification/v3/ftue-11-consignment.png",
        crop_top_px=128,
        crop_bottom_px=60,
        kicker="MYTHIC SPECIMENS",
        headline_line1="Collect Rare",
        headline_line2="Mythic Seeds",
        accent_primary="#B07EF2",
        accent_secondary="#E3B86A",
        seed=606,
    ),
)

TARGETS: Tuple[TargetSpec, ...] = (
    TargetSpec(
        name="Google Play Phone (1080x1920)",
        out_dir=OUT_ROOT / "google-play",
        width=1080,
        height=1920,
        top_pad_frac=0.026,
        kicker_font_frac=0.030,
        headline_font_frac=0.114,
        phone_top_frac=0.238,
        phone_bottom_margin_frac=0.008,
    ),
    TargetSpec(
        name="Apple App Store 6.9-inch (1320x2868)",
        out_dir=OUT_ROOT / "apple-app-store" / "6.9-inch",
        width=1320,
        height=2868,
        top_pad_frac=0.030,
        kicker_font_frac=0.0305,
        headline_font_frac=0.120,
        phone_top_frac=0.222,
        phone_bottom_margin_frac=0.024,
    ),
    TargetSpec(
        name="Apple App Store 6.7-inch (1290x2796)",
        out_dir=OUT_ROOT / "apple-app-store" / "6.7-inch",
        width=1290,
        height=2796,
        top_pad_frac=0.030,
        kicker_font_frac=0.0305,
        headline_font_frac=0.120,
        phone_top_frac=0.222,
        phone_bottom_margin_frac=0.024,
    ),
    TargetSpec(
        name="Apple App Store 6.5-inch (1242x2688)",
        out_dir=OUT_ROOT / "apple-app-store" / "6.5-inch",
        width=1242,
        height=2688,
        top_pad_frac=0.030,
        kicker_font_frac=0.0305,
        headline_font_frac=0.120,
        phone_top_frac=0.222,
        phone_bottom_margin_frac=0.024,
    ),
    TargetSpec(
        name="Apple App Store 6.3-inch (1206x2622)",
        out_dir=OUT_ROOT / "apple-app-store" / "6.3-inch",
        width=1206,
        height=2622,
        top_pad_frac=0.030,
        kicker_font_frac=0.0305,
        headline_font_frac=0.120,
        phone_top_frac=0.222,
        phone_bottom_margin_frac=0.024,
    ),
)


# ---------------------------------------------------------------------------
# Color & Drawing Helpers
# ---------------------------------------------------------------------------

def hex_to_rgb(hex_color: str) -> Tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def lerp_rgb(
    c1: Tuple[int, int, int], c2: Tuple[int, int, int], t: float
) -> Tuple[int, int, int]:
    return (
        int(round(lerp(c1[0], c2[0], t))),
        int(round(lerp(c1[1], c2[1], t))),
        int(round(lerp(c1[2], c2[2], t))),
    )


def make_vertical_gradient(
    width: int, height: int, stops: Tuple[Tuple[float, Tuple[int, int, int]], ...]
) -> Image.Image:
    """Create a smooth multi-stop vertical RGB gradient."""
    col = Image.new("RGB", (1, height))
    px = col.load()
    for y in range(height):
        pos = y / max(1, height - 1)
        color = stops[-1][1]
        for i in range(len(stops) - 1):
            p0, c0 = stops[i]
            p1, c1 = stops[i + 1]
            if p0 <= pos <= p1:
                t = (pos - p0) / max(1e-6, p1 - p0)
                color = lerp_rgb(c0, c1, t)
                break
        px[0, y] = color
    return col.resize((width, height), Image.Resampling.BILINEAR)


def add_radial_glow(
    base_rgba: Image.Image,
    center: Tuple[float, float],
    radius_xy: Tuple[float, float],
    color_rgb: Tuple[int, int, int],
    max_alpha: int,
    power: float = 2.0,
) -> None:
    """Composite a smooth elliptical radial glow onto base_rgba in-place."""
    w, h = base_rgba.size
    # Render at 1/4 resolution for speed and ultra-smooth interpolation
    sw = max(64, w // 4)
    sh = max(64, h // 4)
    cx = center[0] * sw / w
    cy = center[1] * sh / h
    rx = max(1.0, radius_xy[0] * sw / w)
    ry = max(1.0, radius_xy[1] * sh / h)

    glow = Image.new("RGBA", (sw, sh), (color_rgb[0], color_rgb[1], color_rgb[2], 0))
    alpha = Image.new("L", (sw, sh), 0)
    apx = alpha.load()

    x0 = max(0, int(cx - rx - 2))
    x1 = min(sw, int(cx + rx + 3))
    y0 = max(0, int(cy - ry - 2))
    y1 = min(sh, int(cy + ry + 3))

    for y in range(y0, y1):
        dy = (y - cy) / ry
        dy2 = dy * dy
        if dy2 >= 1.0:
            continue
        for x in range(x0, x1):
            dx = (x - cx) / rx
            d2 = dx * dx + dy2
            if d2 < 1.0:
                falloff = (1.0 - math.sqrt(d2)) ** power
                a = int(max_alpha * falloff)
                if a > 0:
                    apx[x, y] = a

    glow.putalpha(alpha)
    glow_full = glow.resize((w, h), Image.Resampling.BICUBIC)
    base_rgba.alpha_composite(glow_full)


def add_vignette(base_rgba: Image.Image, edge_alpha: int = 125) -> None:
    """Apply a gentle radial dark obsidian vignette to frame the composition."""
    w, h = base_rgba.size
    sw = max(64, w // 4)
    sh = max(64, h // 4)
    vig = Image.new("RGBA", (sw, sh), (4, 7, 9, 0))
    alpha = Image.new("L", (sw, sh), 0)
    apx = alpha.load()
    cx, cy = sw * 0.5, sh * 0.46
    rx, ry = sw * 0.62, sh * 0.58

    for y in range(sh):
        dy = (y - cy) / ry
        dy2 = dy * dy
        for x in range(sw):
            dx = (x - cx) / rx
            dist = math.sqrt(dx * dx + dy2)
            if dist > 0.68:
                t = min(1.0, (dist - 0.68) / 0.55)
                apx[x, y] = int(edge_alpha * (t ** 1.7))

    vig.putalpha(alpha)
    base_rgba.alpha_composite(vig.resize((w, h), Image.Resampling.BICUBIC))


def draw_diamond(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    fill: Tuple[int, int, int, int],
) -> None:
    pts = [(cx, cy - ry), (cx + rx, cy), (cx, cy + ry), (cx - rx, cy)]
    draw.polygon(pts, fill=fill)


def draw_glasshouse_ornaments(
    base_rgba: Image.Image,
    accent_primary: Tuple[int, int, int],
    accent_secondary: Tuple[int, int, int],
    phone_box: Tuple[int, int, int, int],
    seed: int,
) -> None:
    """Draw subtle Victorian Art Nouveau brass arches, corner hairlines, rain streaks & spores."""
    w, h = base_rgba.size
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)

    brass = (158, 128, 76)
    brass_hi = (224, 188, 118)
    s = w / 1080.0

    # 1. Subtle sweeping Victorian glasshouse arch rising behind the phone
    px0, py0, px1, py1 = phone_box
    arch_margin = int(52 * s)
    arch_left = max(int(26 * s), px0 - int(115 * s))
    arch_right = min(w - int(26 * s), px1 + int(115 * s))
    arch_top = py0 - int(60 * s)
    arch_span = arch_right - arch_left

    # Outer & inner conservatory arch ribs
    for idx, inset in enumerate((0, int(18 * s))):
        al = arch_left + inset
        ar = arch_right - inset
        at = arch_top + inset
        aw = ar - al
        alpha_line = 38 if idx == 0 else 22
        line_w = max(1, int(round((2.0 if idx == 0 else 1.2) * s)))
        col = (*brass, alpha_line)
        # Semicircular glasshouse arch top
        arc_bbox = [al, at, ar, at + aw]
        draw.arc(arc_bbox, start=180, end=360, fill=col, width=line_w)
        # Vertical mullion legs
        leg_y0 = at + aw // 2
        draw.line([(al, leg_y0), (al, h - arch_margin)], fill=col, width=line_w)
        draw.line([(ar, leg_y0), (ar, h - arch_margin)], fill=col, width=line_w)

    # Radial glasshouse mullions behind the phone
    arch_cx = w / 2.0
    arch_cy = arch_top + arch_span / 2.0
    r_outer = arch_span / 2.0
    r_inner = r_outer * 0.52
    for deg in (205, 225, 248, 292, 315, 335):
        rad = math.radians(deg)
        x0 = arch_cx + math.cos(rad) * r_inner
        y0 = arch_cy + math.sin(rad) * r_inner
        x1 = arch_cx + math.cos(rad) * r_outer
        y1 = arch_cy + math.sin(rad) * r_outer
        draw.line([(x0, y0), (x1, y1)], fill=(*brass, 20), width=max(1, int(1.2 * s)))

    # 2. Delicate Art Nouveau outer brass frame with notched corners
    pad = int(28 * s)
    notch = int(22 * s)
    bw = max(1, int(round(1.5 * s)))
    frame_col = (*brass, 44)
    corner_col = (*brass_hi, 78)

    # Full octagonal-cornered subtle perimeter frame
    pts = [
        (pad + notch, pad),
        (w - pad - notch, pad),
        (w - pad, pad + notch),
        (w - pad, h - pad - notch),
        (w - pad - notch, h - pad),
        (pad + notch, h - pad),
        (pad, h - pad - notch),
        (pad, pad + notch),
        (pad + notch, pad),
    ]
    draw.line(pts, fill=frame_col, width=bw)

    # Crisp corner L-accents and tiny brass diamonds at top corners
    accent_len = int(42 * s)
    corners = [
        # Top-left
        [(pad, pad + notch + accent_len), (pad, pad + notch), (pad + notch, pad), (pad + notch + accent_len, pad)],
        # Top-right
        [(w - pad - notch - accent_len, pad), (w - pad - notch, pad), (w - pad, pad + notch), (w - pad, pad + notch + accent_len)],
        # Bottom-left
        [(pad, h - pad - notch - accent_len), (pad, h - pad - notch), (pad + notch, h - pad), (pad + notch + accent_len, h - pad)],
        # Bottom-right
        [(w - pad - notch - accent_len, h - pad), (w - pad - notch, h - pad), (w - pad, h - pad - notch), (w - pad, h - pad - notch - accent_len)],
    ]
    for cpts in corners:
        draw.line(cpts, fill=corner_col, width=max(1, int(round(2.0 * s))))

    for dcx, dcy in (
        (pad + notch * 0.5, pad + notch * 0.5),
        (w - pad - notch * 0.5, pad + notch * 0.5),
        (pad + notch * 0.5, h - pad - notch * 0.5),
        (w - pad - notch * 0.5, h - pad - notch * 0.5),
    ):
        draw_diamond(draw, dcx, dcy, 4.0 * s, 4.0 * s, (*brass_hi, 110))

    # 3. Faint diagonal storm rain streaks across the glasshouse atmosphere
    rng = random.Random(seed)
    rain_layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    rdraw = ImageDraw.Draw(rain_layer)
    num_streaks = 52
    for i in range(num_streaks):
        rx = rng.uniform(-0.05 * w, 1.05 * w)
        ry = rng.uniform(0.0, 0.96 * h)
        length = rng.uniform(42 * s, 145 * s)
        angle = math.radians(rng.uniform(112, 117))  # Crisp storm diagonal slant
        ex = rx + math.cos(angle) * length
        ey = ry + math.sin(angle) * length
        # Keep rain extra delicate in the headline zone
        in_header = ry < py0 * 0.95
        base_a = rng.randint(10, 22) if in_header else rng.randint(14, 34)
        col = lerp_rgb((175, 220, 218), accent_primary, 0.35) if i % 3 else lerp_rgb((225, 200, 145), accent_secondary, 0.35)
        rw = max(1, int(round(rng.uniform(1.0, 1.8) * s)))
        rdraw.line([(rx, ry), (ex, ey)], fill=(*col, base_a), width=rw)

    # 4. Tiny floating bioluminescent pollen / storm motes framing the phone flanks
    mote_layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    mdraw = ImageDraw.Draw(mote_layer)
    for i in range(28):
        # Prefer flanks and around phone halo, avoid obscuring headline text
        side = -1 if i % 2 == 0 else 1
        mx = w * 0.5 + side * rng.uniform(0.24 * w, 0.47 * w)
        my = rng.uniform(py0 * 0.72, h * 0.94)
        mr = rng.uniform(2.0 * s, 5.5 * s)
        col = accent_primary if i % 3 != 0 else accent_secondary
        ma = rng.randint(36, 95)
        mdraw.ellipse([mx - mr, my - mr, mx + mr, my + mr], fill=(*col, ma))

    mote_layer = mote_layer.filter(ImageFilter.GaussianBlur(radius=max(1.2, 2.2 * s)))

    base_rgba.alpha_composite(layer)
    base_rgba.alpha_composite(rain_layer)
    base_rgba.alpha_composite(mote_layer)


# ---------------------------------------------------------------------------
# Typography Helpers
# ---------------------------------------------------------------------------

def measure_tracked_text(
    draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, tracking: float
) -> Tuple[float, float, float]:
    """Return (width, height, top_offset) for tracked single-line text."""
    if not text:
        return 0.0, 0.0, 0.0
    total_w = 0.0
    min_top = 1e9
    max_bot = -1e9
    for idx, ch in enumerate(text):
        bbox = draw.textbbox((0, 0), ch, font=font)
        adv = font.getlength(ch)
        total_w += adv + (tracking if idx < len(text) - 1 else 0.0)
        min_top = min(min_top, bbox[1])
        max_bot = max(max_bot, bbox[3])
    return total_w, max(1.0, max_bot - min_top), min_top


def draw_tracked_text(
    draw: ImageDraw.ImageDraw,
    x: float,
    y: float,
    text: str,
    font: ImageFont.FreeTypeFont,
    tracking: float,
    fill: Tuple[int, int, int, int],
) -> None:
    cur_x = x
    for idx, ch in enumerate(text):
        draw.text((cur_x, y), ch, font=font, fill=fill)
        cur_x += font.getlength(ch) + (tracking if idx < len(text) - 1 else 0.0)


def draw_gradient_text_line(
    base_rgba: Image.Image,
    text: str,
    font: ImageFont.FreeTypeFont,
    cx: float,
    top_y: float,
    top_color: Tuple[int, int, int],
    bot_color: Tuple[int, int, int],
    shadow_blur: float,
    shadow_offset_y: float,
) -> float:
    """Render a centered serif line with vertical gradient fill + warm obsidian drop shadow.
    Returns bottom y coordinate of the rendered ink."""
    w, h = base_rgba.size
    tmp = ImageDraw.Draw(base_rgba)
    bbox = tmp.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    pad = int(max(24, shadow_blur * 3.0))

    # Build tight text alpha mask
    mask_w = tw + pad * 2
    mask_h = th + pad * 2
    mask = Image.new("L", (mask_w, mask_h), 0)
    mdraw = ImageDraw.Draw(mask)
    tx = pad - bbox[0]
    ty = pad - bbox[1]
    mdraw.text((tx, ty), text, font=font, fill=255)

    paste_x = int(round(cx - tw / 2.0)) - pad
    paste_y = int(round(top_y)) - pad

    # 1. Soft wide obsidian drop shadow
    soft_shadow = mask.filter(ImageFilter.GaussianBlur(radius=shadow_blur))
    soft_shadow = soft_shadow.point(lambda v: int(v * 0.72))
    shadow_layer = Image.new("RGBA", (mask_w, mask_h), (4, 6, 8, 0))
    shadow_layer.putalpha(soft_shadow)
    base_rgba.alpha_composite(
        shadow_layer, (paste_x, paste_y + int(round(shadow_offset_y)))
    )

    # 2. Crisp close contact shadow for instant readability at 140px thumbnail size
    tight_shadow = mask.filter(ImageFilter.GaussianBlur(radius=max(1.5, shadow_blur * 0.25)))
    tight_shadow = tight_shadow.point(lambda v: int(v * 0.78))
    tight_layer = Image.new("RGBA", (mask_w, mask_h), (3, 5, 6, 0))
    tight_layer.putalpha(tight_shadow)
    base_rgba.alpha_composite(
        tight_layer, (paste_x, paste_y + max(2, int(round(shadow_offset_y * 0.55))))
    )

    # 3. Gradient-filled text foreground
    grad = make_vertical_gradient(mask_w, mask_h, ((0.0, top_color), (1.0, bot_color))).convert("RGBA")
    grad.putalpha(mask)
    base_rgba.alpha_composite(grad, (paste_x, paste_y))

    return top_y + th


def draw_kicker_pill(
    base_rgba: Image.Image,
    kicker: str,
    cx: float,
    top_y: float,
    font_size: int,
    scale: float,
) -> float:
    """Render an antique-brass-bordered obsidian kicker pill. Returns pill bottom y."""
    font = ImageFont.truetype(str(FONT_KICKER), font_size)
    tracking = max(2.2, 3.6 * scale)
    tmp_draw = ImageDraw.Draw(base_rgba)
    tw, th, top_off = measure_tracked_text(tmp_draw, kicker, font, tracking)

    diamond_r = 3.5 * scale
    diamond_gap = 14.0 * scale
    pad_x = 26.0 * scale
    pad_y = 13.0 * scale

    pill_w = tw + 2 * (pad_x + diamond_r * 2 + diamond_gap)
    pill_h = th + 2 * pad_y
    pill_r = pill_h / 2.0

    # Supersample pill box at 2x for razor-sharp border antialiasing
    ss = 2
    pw = int(round((pill_w + 24 * scale) * ss))
    ph = int(round((pill_h + 24 * scale) * ss))
    ox = int(round(12 * scale * ss))
    oy = int(round(12 * scale * ss))

    pill_hi = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    pdraw = ImageDraw.Draw(pill_hi)

    box = [ox, oy, ox + int(round(pill_w * ss)), oy + int(round(pill_h * ss))]
    r_ss = int(round(pill_r * ss))

    # Subtle outer shadow
    shadow_hi = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow_hi)
    sdraw.rounded_rectangle(
        [box[0], box[1] + int(3 * scale * ss), box[2], box[3] + int(3 * scale * ss)],
        radius=r_ss,
        fill=(2, 4, 6, 150),
    )
    shadow_hi = shadow_hi.filter(ImageFilter.GaussianBlur(radius=4 * scale * ss))
    pill_hi.alpha_composite(shadow_hi)

    # Obsidian fill + crisp antique brass rim
    pdraw.rounded_rectangle(
        box,
        radius=r_ss,
        fill=(9, 16, 19, 224),
        outline=(206, 166, 92, 215),
        width=max(2, int(round(1.6 * scale * ss))),
    )
    # Inner faint gold sheen hairline
    inset = int(round(3.0 * scale * ss))
    pdraw.rounded_rectangle(
        [box[0] + inset, box[1] + inset, box[2] - inset, box[3] - inset],
        radius=max(1, r_ss - inset),
        outline=(245, 214, 142, 42),
        width=max(1, int(round(1.0 * scale * ss))),
    )

    # Flanking vector brass diamonds
    cy_ss = (box[1] + box[3]) / 2.0
    left_dx = box[0] + (pad_x + diamond_r) * ss
    right_dx = box[2] - (pad_x + diamond_r) * ss
    draw_diamond(pdraw, left_dx, cy_ss, diamond_r * ss, diamond_r * ss, (236, 196, 114, 210))
    draw_diamond(pdraw, right_dx, cy_ss, diamond_r * ss, diamond_r * ss, (236, 196, 114, 210))

    pill_lo = pill_hi.resize((pw // ss, ph // ss), Image.Resampling.LANCZOS)
    px = int(round(cx - pill_w / 2.0 - 12 * scale))
    py = int(round(top_y - 12 * scale))
    base_rgba.alpha_composite(pill_lo, (px, py))

    # Draw crisp tracked kicker text centered inside pill
    text_x = cx - tw / 2.0
    text_y = top_y + (pill_h - th) / 2.0 - top_off
    tdraw = ImageDraw.Draw(base_rgba)
    draw_tracked_text(tdraw, text_x, text_y, kicker, font, tracking, (244, 204, 118, 255))

    return top_y + pill_h


def draw_header(
    base_rgba: Image.Image,
    slide: SlideSpec,
    target: TargetSpec,
    phone_top_y: int,
) -> None:
    """Draw the kicker pill and massive 2-line IM Fell Double Pica headline."""
    w, h = base_rgba.size
    scale = w / 1080.0
    cx = w / 2.0

    # Measure & fit headline font cleanly so neither line exceeds 90% of canvas width
    # and total header sits with comfortable breathing room above phone_top_y.
    max_text_w = w * 0.90
    kicker_size = int(round(w * target.kicker_font_frac))
    hl_size = int(round(w * target.headline_font_frac))

    tmp_draw = ImageDraw.Draw(base_rgba)
    while hl_size > 48:
        hl_font = ImageFont.truetype(str(FONT_HEADLINE), hl_size)
        b1 = tmp_draw.textbbox((0, 0), slide.headline_line1, font=hl_font)
        b2 = tmp_draw.textbbox((0, 0), slide.headline_line2, font=hl_font)
        w1 = b1[2] - b1[0]
        w2 = b2[2] - b2[0]
        h1 = b1[3] - b1[1]
        h2 = b2[3] - b2[1]
        line_gap = int(round(hl_size * 0.13))
        est_kicker_h = kicker_size + 24 * scale
        est_gap_after_kicker = 20 * scale
        est_total_h = est_kicker_h + est_gap_after_kicker + h1 + line_gap + h2
        avail_h = phone_top_y - int(round(h * target.top_pad_frac)) - int(round(28 * scale))
        if max(w1, w2) <= max_text_w and est_total_h <= avail_h:
            break
        hl_size -= 2

    hl_font = ImageFont.truetype(str(FONT_HEADLINE), hl_size)
    b1 = tmp_draw.textbbox((0, 0), slide.headline_line1, font=hl_font)
    b2 = tmp_draw.textbbox((0, 0), slide.headline_line2, font=hl_font)
    h1 = b1[3] - b1[1]
    h2 = b2[3] - b2[1]
    line_gap = int(round(hl_size * 0.13))
    gap_after_kicker = int(round(20 * scale))
    est_kicker_h = kicker_size + 24 * scale
    block_h = est_kicker_h + gap_after_kicker + h1 + line_gap + h2

    # Vertically center the header block gracefully inside the top zone above phone_top_y
    min_top = int(round(h * target.top_pad_frac))
    safe_bottom = phone_top_y - int(round(26 * scale))
    extra = max(0, (safe_bottom - min_top) - block_h)
    cur_y = min_top + extra * 0.44

    # 1. Kicker pill
    pill_bot = draw_kicker_pill(base_rgba, slide.kicker, cx, cur_y, kicker_size, scale)

    # 2. Headline line 1 — crisp warm ivory
    l1_top = pill_bot + gap_after_kicker
    l1_bot = draw_gradient_text_line(
        base_rgba,
        slide.headline_line1,
        hl_font,
        cx=cx,
        top_y=l1_top,
        top_color=(252, 248, 238),
        bot_color=(236, 226, 204),
        shadow_blur=max(6.0, 10.0 * scale),
        shadow_offset_y=max(3.0, 5.0 * scale),
    )

    # 3. Headline line 2 — luminous heirloom gold gradient
    l2_top = l1_bot + line_gap
    draw_gradient_text_line(
        base_rgba,
        slide.headline_line2,
        hl_font,
        cx=cx,
        top_y=l2_top,
        top_color=(253, 236, 186),
        bot_color=(226, 178, 86),
        shadow_blur=max(6.0, 10.0 * scale),
        shadow_offset_y=max(3.0, 5.0 * scale),
    )


# ---------------------------------------------------------------------------
# Screenshot Cropping & Sleek Titanium/Brass Phone Mockup
# ---------------------------------------------------------------------------

def load_cropped_screenshot(path: Path, crop_top_px: int, crop_bottom_px: int) -> Image.Image:
    """Load source screenshot, flatten to RGB, and cleanly strip Android & offline chrome."""
    im = Image.open(path)
    if im.mode != "RGB":
        bg = Image.new("RGB", im.size, (8, 12, 14))
        if im.mode == "RGBA":
            bg.paste(im, mask=im.split()[3])
        else:
            bg.paste(im.convert("RGB"))
        im = bg
    w, h = im.size
    y0 = min(max(0, crop_top_px), h - 100)
    y1 = max(y0 + 100, h - max(0, crop_bottom_px))
    return im.crop((0, y0, w, y1))


def build_phone_mockup(
    screen_rgb: Image.Image,
    target_outer_h: int,
    max_outer_w: int,
    accent_primary: Tuple[int, int, int],
) -> Tuple[Image.Image, Tuple[int, int, int, int]]:
    """Render a 2x-supersampled dark titanium frameless phone with a razor-thin brass rim.

    Returns (rgba_image_with_shadow_padding, (pad_left, pad_top, outer_w, outer_h)).
    """
    sw_src, sh_src = screen_rgb.size
    aspect = sw_src / sh_src  # ~0.4745

    # Compute screen & bezel dimensions
    bezel_ratio = 0.0255  # Sleek modern frameless bezel relative to outer width
    # First derive from target_outer_h
    # outer_h = screen_h + 2*bezel; outer_w = screen_w + 2*bezel = screen_h*aspect + 2*bezel
    # bezel ≈ bezel_ratio * outer_w
    est_outer_w = target_outer_h * aspect / (1.0 - 2.0 * bezel_ratio * (1.0 - aspect))
    if est_outer_w > max_outer_w:
        outer_w = int(round(max_outer_w))
        bezel = max(14, int(round(outer_w * bezel_ratio)))
        screen_w = outer_w - 2 * bezel
        screen_h = int(round(screen_w / aspect))
        outer_h = screen_h + 2 * bezel
    else:
        outer_w = int(round(est_outer_w))
        bezel = max(14, int(round(outer_w * bezel_ratio)))
        screen_w = outer_w - 2 * bezel
        screen_h = int(round(screen_w / aspect))
        outer_h = screen_h + 2 * bezel

    r_outer = int(round(outer_w * 0.088))
    r_screen = max(8, r_outer - bezel)

    # Extra transparent margin around the phone for grounded drop shadow & side buttons
    pad_x = int(round(outer_w * 0.14))
    pad_top = int(round(outer_w * 0.08))
    pad_bot = int(round(outer_w * 0.16))
    cw = outer_w + 2 * pad_x
    ch = outer_h + pad_top + pad_bot

    canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))

    # 1. Multi-layer grounded drop shadow
    # Wide ambient shadow
    amb_mask = Image.new("L", (cw, ch), 0)
    adraw = ImageDraw.Draw(amb_mask)
    adraw.rounded_rectangle(
        [pad_x, pad_top + int(outer_w * 0.035), pad_x + outer_w, pad_top + outer_h + int(outer_w * 0.035)],
        radius=r_outer,
        fill=185,
    )
    amb_mask = amb_mask.filter(ImageFilter.GaussianBlur(radius=outer_w * 0.055))
    amb_layer = Image.new("RGBA", (cw, ch), (2, 4, 6, 0))
    amb_layer.putalpha(amb_mask)
    canvas.alpha_composite(amb_layer)

    # Tight grounded shadow
    tight_mask = Image.new("L", (cw, ch), 0)
    tdraw = ImageDraw.Draw(tight_mask)
    tdraw.rounded_rectangle(
        [pad_x + 4, pad_top + int(outer_w * 0.015), pad_x + outer_w - 4, pad_top + outer_h + int(outer_w * 0.018)],
        radius=r_outer,
        fill=200,
    )
    tight_mask = tight_mask.filter(ImageFilter.GaussianBlur(radius=outer_w * 0.016))
    tight_layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    tight_layer.putalpha(tight_mask)
    canvas.alpha_composite(tight_layer)

    # 2. Supersampled (2x) titanium chassis + razor-thin antique brass highlight rim
    ss = 2
    btn_protrude = max(3, int(round(outer_w * 0.0055)))
    body_pad = btn_protrude + 6
    bw_hi = (outer_w + 2 * body_pad) * ss
    bh_hi = (outer_h + 2 * body_pad) * ss
    bx0 = body_pad * ss
    by0 = body_pad * ss
    bx1 = bx0 + outer_w * ss
    by1 = by0 + outer_h * ss
    ro_hi = r_outer * ss

    body_hi = Image.new("RGBA", (bw_hi, bh_hi), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(body_hi)

    # Sleek neutral hardware buttons (left volume pair, right power)
    btn_w = btn_protrude * ss
    btn_r = max(2, btn_w // 2)
    btn_col = (128, 108, 70, 210)
    # Left buttons
    for frac_y, frac_h in ((0.18, 0.055), (0.255, 0.055)):
        y_a = by0 + int(outer_h * frac_y * ss)
        y_b = y_a + int(outer_h * frac_h * ss)
        bdraw.rounded_rectangle([bx0 - btn_w, y_a, bx0 + 4, y_b], radius=btn_r, fill=btn_col)
    # Right power button
    py_a = by0 + int(outer_h * 0.22 * ss)
    py_b = py_a + int(outer_h * 0.08 * ss)
    bdraw.rounded_rectangle([bx1 - 4, py_a, bx1 + btn_w, py_b], radius=btn_r, fill=btn_col)

    # Outer chassis fill with subtle vertical dark-titanium gradient
    chassis_mask = Image.new("L", (bw_hi, bh_hi), 0)
    ImageDraw.Draw(chassis_mask).rounded_rectangle([bx0, by0, bx1, by1], radius=ro_hi, fill=255)
    chassis_grad = make_vertical_gradient(
        bw_hi,
        bh_hi,
        (
            (0.0, (34, 41, 46)),
            (0.16, (20, 25, 29)),
            (0.85, (12, 16, 19)),
            (1.0, (22, 26, 29)),
        ),
    ).convert("RGBA")
    chassis_grad.putalpha(chassis_mask)
    body_hi.alpha_composite(chassis_grad)

    # Razor-thin antique brass outer rim (1.75px effective width, specular gold gradient)
    rim_w = max(2, int(round(1.75 * (outer_w / 700.0) * ss)))
    rim_mask = Image.new("L", (bw_hi, bh_hi), 0)
    ImageDraw.Draw(rim_mask).rounded_rectangle(
        [bx0, by0, bx1, by1], radius=ro_hi, outline=255, width=rim_w
    )
    rim_grad = make_vertical_gradient(
        bw_hi,
        bh_hi,
        (
            (0.0, (244, 214, 146)),
            (0.22, (192, 152, 84)),
            (0.65, (126, 98, 54)),
            (1.0, (186, 148, 84)),
        ),
    ).convert("RGBA")
    rim_grad.putalpha(rim_mask)
    body_hi.alpha_composite(rim_grad)

    # Inner obsidian glass bezel well around screen
    in_inset = max(4, int(round(bezel * 0.45 * ss)))
    bdraw.rounded_rectangle(
        [bx0 + in_inset, by0 + in_inset, bx1 - in_inset, by1 - in_inset],
        radius=max(4, ro_hi - in_inset),
        fill=(6, 9, 11, 255),
    )

    # Subtle top specular glint along bezel crown
    glint_mask = Image.new("L", (bw_hi, bh_hi), 0)
    gdraw = ImageDraw.Draw(glint_mask)
    gdraw.rounded_rectangle(
        [bx0 + rim_w, by0 + rim_w, bx1 - rim_w, by0 + int(outer_h * 0.25 * ss)],
        radius=max(4, ro_hi - rim_w),
        outline=110,
        width=max(2, int(round(1.2 * ss))),
    )
    # Fade glint downward
    fade = make_vertical_gradient(bw_hi, bh_hi, ((0.0, (255, 255, 255)), (0.14, (0, 0, 0)), (1.0, (0, 0, 0)))).convert("L")
    glint_mask = ImageChops.multiply(glint_mask, fade)
    glint_col = lerp_rgb((255, 244, 214), accent_primary, 0.25)
    glint_layer = Image.new("RGBA", (bw_hi, bh_hi), (*glint_col, 0))
    glint_layer.putalpha(glint_mask)
    body_hi.alpha_composite(glint_layer)

    body_lo = body_hi.resize((outer_w + 2 * body_pad, outer_h + 2 * body_pad), Image.Resampling.LANCZOS)
    canvas.alpha_composite(body_lo, (pad_x - body_pad, pad_top - body_pad))

    # 3. Crisp LANCZOS-resized game screenshot masked cleanly into rounded display aperture
    screen_resized = screen_rgb.resize((screen_w, screen_h), Image.Resampling.LANCZOS).convert("RGBA")
    smask_hi = Image.new("L", (screen_w * ss, screen_h * ss), 0)
    ImageDraw.Draw(smask_hi).rounded_rectangle(
        [0, 0, screen_w * ss - 1, screen_h * ss - 1], radius=r_screen * ss, fill=255
    )
    smask = smask_hi.resize((screen_w, screen_h), Image.Resampling.LANCZOS)
    screen_resized.putalpha(smask)
    canvas.alpha_composite(screen_resized, (pad_x + bezel, pad_top + bezel))

    # Hairline inner screen-edge bevel (gives the screen crisp glass depth)
    lip_hi = Image.new("RGBA", (screen_w * ss, screen_h * ss), (0, 0, 0, 0))
    ImageDraw.Draw(lip_hi).rounded_rectangle(
        [0, 0, screen_w * ss - 1, screen_h * ss - 1],
        radius=r_screen * ss,
        outline=(235, 206, 146, 38),
        width=max(2, int(round(1.0 * ss))),
    )
    lip_lo = lip_hi.resize((screen_w, screen_h), Image.Resampling.LANCZOS)
    canvas.alpha_composite(lip_lo, (pad_x + bezel, pad_top + bezel))

    return canvas, (pad_x, pad_top, outer_w, outer_h)


# ---------------------------------------------------------------------------
# Slide Composition
# ---------------------------------------------------------------------------

def render_slide(slide: SlideSpec, target: TargetSpec, cropped_screen: Image.Image) -> Image.Image:
    """Compose one complete store marketing screenshot slide (strictly RGB)."""
    w, h = target.width, target.height
    c_pri = hex_to_rgb(slide.accent_primary)
    c_sec = hex_to_rgb(slide.accent_secondary)

    # 1. Deep obsidian botanical vertical gradient backdrop
    bg_rgb = make_vertical_gradient(
        w,
        h,
        (
            (0.00, (7, 11, 14)),     # #070B0E
            (0.42, (12, 23, 27)),    # #0C171B
            (0.76, (14, 26, 29)),    # #0E1A1D
            (1.00, (8, 13, 16)),     # #080D10
        ),
    )
    canvas = bg_rgb.convert("RGBA")

    # Compute phone geometry first so glows & glasshouse arch align tightly to it
    phone_top_y = int(round(h * target.phone_top_frac))
    phone_bot_margin = int(round(h * target.phone_bottom_margin_frac))
    avail_phone_h = h - phone_top_y - phone_bot_margin
    max_phone_w = int(round(w * 0.82))

    phone_img, (p_pad_x, p_pad_top, p_outer_w, p_outer_h) = build_phone_mockup(
        cropped_screen,
        target_outer_h=avail_phone_h,
        max_outer_w=max_phone_w,
        accent_primary=c_pri,
    )
    # Center phone horizontally; anchor cleanly at phone_top_y + tiny vertical centering
    extra_v = max(0, avail_phone_h - p_outer_h)
    phone_y = phone_top_y + int(round(extra_v * 0.45))
    phone_x = (w - p_outer_w) // 2
    phone_box = (phone_x, phone_y, phone_x + p_outer_w, phone_y + p_outer_h)

    # 2. Large soft bioluminescent & gold radial auras behind the phone
    # Primary aura: upper-left/behind top half of phone
    add_radial_glow(
        canvas,
        center=(w * 0.36, phone_y + p_outer_h * 0.24),
        radius_xy=(w * 0.78, h * 0.38),
        color_rgb=c_pri,
        max_alpha=126,
        power=2.05,
    )
    # Secondary aura: lower-right/behind mid-lower half of phone
    add_radial_glow(
        canvas,
        center=(w * 0.68, phone_y + p_outer_h * 0.68),
        radius_xy=(w * 0.75, h * 0.38),
        color_rgb=c_sec,
        max_alpha=114,
        power=2.05,
    )
    # Warm rim halo directly behind the phone crown to separate bezel & headline
    add_radial_glow(
        canvas,
        center=(w * 0.50, phone_y + p_outer_h * 0.06),
        radius_xy=(w * 0.52, h * 0.16),
        color_rgb=lerp_rgb(c_pri, (240, 198, 110), 0.55),
        max_alpha=72,
        power=2.3,
    )
    # Gentle vignette to concentrate visual energy
    add_vignette(canvas, edge_alpha=118)

    # 3. Victorian glasshouse brass arches, Art Nouveau corner frame, rain streaks & spores
    draw_glasshouse_ornaments(canvas, c_pri, c_sec, phone_box, seed=slide.seed)

    # 4. Crisp kicker pill + massive 2-line IM Fell Double Pica headline
    draw_header(canvas, slide, target, phone_top_y=phone_y)

    # 5. Composite grounded phone mockup on top
    canvas.alpha_composite(phone_img, (phone_x - p_pad_x, phone_y - p_pad_top))

    # Flatten strictly to RGB (no alpha channel!)
    out_rgb = Image.new("RGB", (w, h), (7, 11, 14))
    out_rgb.paste(canvas, mask=canvas.split()[3])
    return out_rgb


# ---------------------------------------------------------------------------
# Icons & Feature Graphic
# ---------------------------------------------------------------------------

def flatten_to_rgb(im: Image.Image, bg_color: Tuple[int, int, int] = (7, 11, 14)) -> Image.Image:
    if im.mode == "RGB":
        return im.copy()
    if im.mode == "RGBA":
        out = Image.new("RGB", im.size, bg_color)
        out.paste(im, mask=im.split()[3])
        return out
    return im.convert("RGB")


def build_icons() -> list[Path]:
    """Generate 512x512 (Google Play) and 1024x1024 (Apple App Store) strict-RGB icons."""
    src = flatten_to_rgb(Image.open(ICON_SRC))
    # Zoom subject by ~5.5% for stronger thumbnail presence while staying inside Android's 66% mask
    sw, sh = src.size
    inset = int(round(min(sw, sh) * 0.028))
    zoomed = src.crop((inset, inset, sw - inset, sh - inset))
    outputs: list[Path] = []

    gp_icon_path = OUT_ROOT / "google-play" / "icon-512x512.png"
    gp_icon_path.parent.mkdir(parents=True, exist_ok=True)
    zoomed.resize((512, 512), Image.Resampling.LANCZOS).save(gp_icon_path, "PNG", optimize=True)
    outputs.append(gp_icon_path)

    ios_icon_path = OUT_ROOT / "apple-app-store" / "icon-1024x1024.png"
    ios_icon_path.parent.mkdir(parents=True, exist_ok=True)
    zoomed.resize((1024, 1024), Image.Resampling.LANCZOS).save(ios_icon_path, "PNG", optimize=True)
    outputs.append(ios_icon_path)

    return outputs


def build_feature_graphic() -> Path | None:
    """If dist/store-marketing/raw-feature-art.png exists, composite 1024x500 RGB feature graphic."""
    if not RAW_FEATURE_ART.exists():
        print(f"[info] Skipping feature graphic (not found: {RAW_FEATURE_ART})")
        return None

    w, h = 1024, 500
    raw = flatten_to_rgb(Image.open(RAW_FEATURE_ART))
    fitted = ImageOps.fit(
        raw, (w, h), method=Image.Resampling.LANCZOS, centering=(0.62, 0.50)
    )
    canvas = fitted.convert("RGBA")

    # 1. Smooth left-side dark obsidian gradient scrim for bulletproof legibility
    scrim_row = Image.new("RGBA", (w, 1), (6, 10, 13, 0))
    spx = scrim_row.load()
    for x in range(w):
        pos = x / (w - 1)
        if pos <= 0.36:
            a = int(round(lerp(240, 218, pos / 0.36)))
        elif pos <= 0.66:
            t = (pos - 0.36) / 0.30
            a = int(round(218 * ((1.0 - t) ** 1.65)))
        else:
            a = 0
        spx[x, 0] = (6, 10, 13, a)
    canvas.alpha_composite(scrim_row.resize((w, h), Image.Resampling.BILINEAR))

    # Gentle bottom/top edge vignette
    add_vignette(canvas, edge_alpha=75)

    # 2. Subtle Art Nouveau antique brass inset border
    border = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(border)
    pad = 18
    notch = 16
    pts = [
        (pad + notch, pad),
        (w - pad - notch, pad),
        (w - pad, pad + notch),
        (w - pad, h - pad - notch),
        (w - pad - notch, h - pad),
        (pad + notch, h - pad),
        (pad, h - pad - notch),
        (pad, pad + notch),
        (pad + notch, pad),
    ]
    bdraw.line(pts, fill=(196, 160, 92, 95), width=2)
    for dcx, dcy in (
        (pad + notch * 0.5, pad + notch * 0.5),
        (w - pad - notch * 0.5, pad + notch * 0.5),
        (pad + notch * 0.5, h - pad - notch * 0.5),
        (w - pad - notch * 0.5, h - pad - notch * 0.5),
    ):
        draw_diamond(bdraw, dcx, dcy, 3.5, 3.5, (238, 198, 118, 155))
    canvas.alpha_composite(border)

    # 3. Crisp left-aligned typography inside Google Play safe area (>= 56px padding)
    # Sized so title ends cleanly before x=470 (clear of center Play button & Starfruit frond)
    # and optically centered vertically around y=250.
    safe_x = 56
    # Supersampled 2x pill: STORM-MUTATED BOTANY (eliminates corner aliasing)
    pill_font = ImageFont.truetype(str(FONT_KICKER), 17)
    pill_text = "STORM-MUTATED BOTANY"
    pill_track = 2.4
    tmp = ImageDraw.Draw(canvas)
    ptw, pth, ptop = measure_tracked_text(tmp, pill_text, pill_font, pill_track)
    pill_w = ptw + 38
    pill_h = pth + 18
    pill_y = 162

    ss = 2
    pw_i = int(math.ceil(pill_w)) + 8
    ph_i = int(math.ceil(pill_h)) + 8
    pill_ss = Image.new("RGBA", (pw_i * ss, ph_i * ss), (0, 0, 0, 0))
    psdraw = ImageDraw.Draw(pill_ss)
    psdraw.rounded_rectangle(
        [4 * ss, 4 * ss, (4 + pill_w) * ss, (4 + pill_h) * ss],
        radius=(pill_h / 2.0) * ss,
        fill=(9, 16, 19, 228),
        outline=(212, 172, 98, 224),
        width=2 * ss,
    )
    pill_smooth = pill_ss.resize((pw_i, ph_i), Image.Resampling.LANCZOS)
    canvas.alpha_composite(pill_smooth, (safe_x - 4, pill_y - 4))
    draw_tracked_text(
        ImageDraw.Draw(canvas),
        safe_x + 19,
        pill_y + (pill_h - pth) / 2.0 - ptop,
        pill_text,
        pill_font,
        pill_track,
        (244, 204, 118, 255),
    )

    # Main Title: BLOOMSHOCK in IM Fell Double Pica (54px -> ends ~x=465, clear of center)
    title_font = ImageFont.truetype(str(FONT_HEADLINE), 54)
    title_text = "BLOOMSHOCK"
    tb = tmp.textbbox((0, 0), title_text, font=title_font)
    ttw = tb[2] - tb[0]
    tth = tb[3] - tb[1]
    title_y = pill_y + pill_h + 22
    draw_gradient_text_line(
        canvas,
        title_text,
        title_font,
        cx=safe_x + ttw / 2.0,
        top_y=title_y,
        top_color=(253, 249, 238),
        bot_color=(238, 225, 196),
        shadow_blur=8.0,
        shadow_offset_y=4.0,
    )

    # Gold horizontal rule with diamond cap
    rule_y = title_y + tth + 18
    rule_w = min(int(ttw * 0.92), 360)
    rule_layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    rdraw = ImageDraw.Draw(rule_layer)
    draw_diamond(rdraw, safe_x + 5, rule_y, 5.0, 5.0, (244, 204, 118, 235))
    for rx in range(safe_x + 14, safe_x + rule_w):
        t = (rx - (safe_x + 14)) / max(1, rule_w - 14)
        a = int(round(220 * (1.0 - t * 0.85)))
        rdraw.line([(rx, rule_y - 1), (rx, rule_y + 1)], fill=(232, 188, 102, a))
    canvas.alpha_composite(rule_layer)

    # Subheadline: GROW MUTANT GARDEN in Barlow Semi Condensed Bold
    sub_font = ImageFont.truetype(str(FONT_KICKER), 23)
    sub_text = "GROW MUTANT GARDEN"
    sub_track = 3.0
    _, sth, stop = measure_tracked_text(tmp, sub_text, sub_font, sub_track)
    sub_y = rule_y + 18 - stop

    sub_layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(sub_layer)
    draw_tracked_text(sdraw, safe_x + 1, sub_y + 3, sub_text, sub_font, sub_track, (3, 5, 7, 190))
    sub_shadow = sub_layer.filter(ImageFilter.GaussianBlur(radius=3.0))
    canvas.alpha_composite(sub_shadow)

    sub_fg = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw_tracked_text(
        ImageDraw.Draw(sub_fg),
        safe_x,
        sub_y,
        sub_text,
        sub_font,
        sub_track,
        (246, 212, 134, 255),
    )
    canvas.alpha_composite(sub_fg)

    out_path = OUT_ROOT / "google-play" / "feature-graphic-1024x500.png"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_rgb = flatten_to_rgb(canvas)
    out_rgb.save(out_path, "PNG", optimize=True)
    return out_path


# ---------------------------------------------------------------------------
# Entrypoint & Verification
# ---------------------------------------------------------------------------

def verify_required_inputs() -> None:
    missing = []
    for p in (ICON_SRC, FONT_HEADLINE, FONT_KICKER):
        if not p.exists():
            missing.append(str(p))
    for slide in SLIDES:
        sp = DIST_DIR / slide.source_rel
        if not sp.exists():
            missing.append(str(sp))
    if missing:
        print("ERROR: Missing required input files:", file=sys.stderr)
        for m in missing:
            print(f"  - {m}", file=sys.stderr)
        sys.exit(1)


def main() -> None:
    verify_required_inputs()
    generated: list[Path] = []

    print("Building strict-RGB app icons...")
    generated.extend(build_icons())

    # Pre-crop all 6 screenshots once
    cropped_cache: dict[str, Image.Image] = {}
    for slide in SLIDES:
        cropped_cache[slide.filename] = load_cropped_screenshot(
            DIST_DIR / slide.source_rel,
            slide.crop_top_px,
            slide.crop_bottom_px,
        )

    for target in TARGETS:
        print(f"Rendering {target.name}...")
        target.out_dir.mkdir(parents=True, exist_ok=True)
        # Remove stale numbered slides from earlier runs before writing fresh set
        for old in target.out_dir.glob("0[1-6]-*.png"):
            old.unlink()
        for slide in SLIDES:
            out_path = target.out_dir / slide.filename
            rendered = render_slide(slide, target, cropped_cache[slide.filename])
            rendered.save(out_path, "PNG", optimize=True)
            generated.append(out_path)

    fg_path = build_feature_graphic()
    if fg_path is not None:
        generated.append(fg_path)

    # Final strict verification pass
    print("\nVerification Summary:")
    all_ok = True
    for p in generated:
        im = Image.open(p)
        size_kb = p.stat().st_size / 1024.0
        ok_mode = im.mode == "RGB"
        if not ok_mode:
            all_ok = False
        rel = p.relative_to(REPO_ROOT).as_posix()
        print(f"  {'OK' if ok_mode else 'FAIL'}  {rel:<68}  {im.size[0]}x{im.size[1]}  {im.mode}  {size_kb:6.1f} KB")

    if not all_ok:
        print("\nERROR: One or more outputs are not strict RGB!", file=sys.stderr)
        sys.exit(1)

    print(f"\nSuccessfully generated and verified {len(generated)} RGB store marketing PNGs.")


if __name__ == "__main__":
    main()
