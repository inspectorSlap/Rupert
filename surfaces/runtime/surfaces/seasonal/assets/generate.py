"""Pre-render the family room pack's gradients, glows and icons.

The tablet draws the interface on the CPU, so everything soft is baked here. Output is
deterministic: run it again and the PNGs are byte-identical.

    python3 generate.py            # needs Pillow and numpy

Sizes are logical pixels at 400 x 640; files are written at 2x for the 800 x 1280 panel.
Colours are those of docs/layouts/tokens.json ("seasonal").
"""
import math
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

OUT = Path(__file__).parent
S = 2
# The primitives every pack draws the same way (tools/surface_assets.py). One Kit
# per pack: its noise generator is used in the order the files are written, so the
# output is the same bytes as when these were written out here.
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'tools'))
from surface_assets import Kit  # noqa: E402
KIT = Kit(OUT, seed=380, scale=S)
rgb, save, ramp, grid, rounded_mask, sweep, halo, icon = KIT.rgb, KIT.save, KIT.ramp, KIT.grid, KIT.rounded_mask, KIT.sweep, KIT.halo, KIT.icon


def background(name, stops):
    """radial-gradient(110% 60% at 100% 0%, ...) over the whole page."""
    x, y = grid(400, 640)
    save(ramp(np.hypot((x - 400) / 440, y / 384), stops), name)


def art(name, w, h, r, light):
    """The TV card's art: linear-gradient(135deg, ...) and, on the large card, a soft light
    from the upper right. Corners are baked."""
    x, y = grid(w, h)
    d = math.sqrt(0.5)
    t = ((x - w / 2) * d + (y - h / 2) * d) / (w * d + h * d) + 0.5
    c = ramp(t, [(0.0, rgb('#0F4A4E')), (0.55, rgb('#13284A')), (1.0, rgb('#1A1033'))])
    if light:
        a = np.clip(1 - np.hypot((x - 0.8 * w) / (0.6 * w), (y - 0.2 * h) / (0.8 * h)) / 0.6, 0, 1) * 0.35
        c = c + (rgb('#7EC8E3') - c) * a[..., None]
    out = np.zeros((h * S, w * S, 4))
    out[..., :3] = c
    out[..., 3] = rounded_mask(w, h, r) * 255
    save(out, name)


def glow(name, size, dot, blur, colour):
    x, y = grid(size, size)
    r = np.hypot(x - size / 2, y - size / 2)
    cover = 0.5 * (1 - np.vectorize(math.erf)((r - dot / 2) / (blur / 2 * math.sqrt(2))))
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = colour
    out[..., 3] = cover * 255
    save(out, name)


def disc(name, size, colour, a0, a1):
    """The d-pad's faint fill: a radial fade inside the ring."""
    x, y = grid(size, size)
    r = np.hypot(x - size / 2, y - size / 2)
    t = r / (size / 2 * np.sqrt(2))
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = colour
    out[..., 3] = (a0 + (a1 - a0) * t) * np.clip((size / 2 - r) * S + 0.5, 0, 1) * 255
    save(out, name)


def lit(name, w, h, r):
    """A lit light tile: warm light from the upper right over the tile, corners baked."""
    x, y = grid(w, h)
    a = np.clip(1 - np.hypot((x - 0.8 * w) / (0.9 * w), y / (0.8 * h)), 0, 1) ** 1.4 * 0.16
    out = np.zeros((h * S, w * S, 4))
    out[..., :3] = rgb('#FFC996')
    out[..., 3] = (a + 0.03) * rounded_mask(w, h, r) * 255
    save(out, name)


if __name__ == '__main__':
    background('bg.png', [(0.0, rgb('#0E2A2C')), (0.5, rgb('#08100F')), (1.0, rgb('#07070B'))])
    background('bg-idle.png', [(0.0, rgb('#0C2426')), (0.5, rgb('#070D0D')), (1.0, rgb('#050507'))])
    art('tv-art.png', 356, 158, 22, True)
    art('tv-art-idle.png', 64, 64, 12, False)
    glow('glow-live.png', 32, 6, 8, tuple(rgb('#4ECDC4')))
    glow('glow-syncing.png', 32, 6, 8, tuple(rgb('#F2C46D')))
    glow('glow-offline.png', 32, 6, 8, tuple(rgb('#E0705A')))

    text, ink = tuple(rgb('#E8E8EC')), tuple(rgb('#07070B'))
    # "M4 12a8 8 0 1 0 3-6.2M4 4v4h4" and its mirror image.
    icon('back.png', 22, text, lambda line, arc, fill: (arc(12, 12, 8, 231.1, 540), line((4, 4), (4, 8), (8, 8))))
    icon('forward.png', 22, text, lambda line, arc, fill: (arc(12, 12, 8, 0, 308.9), line((20, 4), (20, 8), (16, 8))))
    icon('play.png', 28, ink, lambda line, arc, fill: fill((8, 5), (8, 19), (19, 12)))
    icon('pause.png', 28, ink, lambda line, arc, fill: (fill((7, 5), (10.5, 5), (10.5, 19), (7, 19)),
                                                        fill((13.5, 5), (17, 5), (17, 19), (13.5, 19))))
    # For a TV that does not say whether it is playing: both marks, neither claimed.
    icon('play-pause.png', 28, ink, lambda line, arc, fill: (fill((3.5, 6), (3.5, 18), (12, 12)),
                                                             fill((14, 6), (16.5, 6), (16.5, 18), (14, 18)),
                                                             fill((18.5, 6), (21, 6), (21, 18), (18.5, 18))))
    # v2.2 (2026-12-09): wake screen, Lights page tiles, remote and holiday button.
    sweep('wake-arc.png', 80, 35.5, 2.0, 120, tuple(rgb('#4ECDC4')), 1.0)
    halo('wake-glow.png', 200, tuple(rgb('#4ECDC4')), 0.12)
    lit('lit-lamps.png', 218, 120, 20)
    lit('lit-ceiling.png', 126, 120, 20)
    art('tv-art-slim.png', 356, 84, 20, True)
    disc('dpad.png', 184, text, 0.04, 0.01)
    soft = text
    icon('chevron-up.png', 20, soft, lambda line, arc, fill: line((6, 15), (12, 9), (18, 15)))
    icon('chevron-down.png', 20, soft, lambda line, arc, fill: line((6, 9), (12, 15), (18, 9)))
    icon('chevron-left.png', 20, soft, lambda line, arc, fill: line((15, 6), (9, 12), (15, 18)))
    icon('chevron-right.png', 20, soft, lambda line, arc, fill: line((9, 6), (15, 12), (9, 18)))
    icon('power.png', 22, tuple(rgb('#F0A090')), lambda line, arc, fill: (line((12, 3), (12, 12)), arc(12, 13, 8, 300, 600)), 1.8)
    icon('tree.png', 22, tuple(rgb('#5BD08A')), lambda line, arc, fill: (fill((12, 2), (18, 10), (15, 10), (20, 17), (4, 17), (9, 10), (6, 10)),
                                                                       fill((11, 17), (13, 17), (13, 22), (11, 22))))
    print('wrote', len(list(OUT.glob('*.png'))), 'PNG files to', OUT)
