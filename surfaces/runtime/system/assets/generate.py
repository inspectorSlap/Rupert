"""Pre-render the icons of the shared system controls (every surface): the settings gear, the TV keyboard key,
the close mark, the charging bolt, the lock and the doorbell's bell. They are drawn in white; a pack's colour
comes from the opacity the shared QML gives them, so no pack needs its own copy. A light pack
(the kitchen: Tokens.icons "dark") gets the same icons drawn in ink, as *-dark.png.

    python3 generate.py            # needs Pillow and numpy

Sizes are logical pixels at 400 x 640; files are written at 2x for the 800 x 1280 panel.
Output is deterministic: run it again and the PNGs are byte-identical.
"""
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

OUT = Path(__file__).parent
S = 2  # device pixels per logical pixel
WHITE = (255, 255, 255)
INK = (17, 18, 23)        # the kitchen's text, #111217
COLOUR = WHITE


def finish(img, w, h, name):
    a = np.asarray(img.resize((w * S, h * S), Image.LANCZOS), dtype=np.float64) / 255
    out = np.zeros((h * S, w * S, 4))
    out[..., :3] = COLOUR
    out[..., 3] = a * 255
    Image.fromarray(np.clip(np.rint(out), 0, 255).astype(np.uint8)).save(OUT / name, optimize=True)


def icon(name, size, stroke, draw):
    """Stroke icon authored on a 24-unit grid (the packs' icon style)."""
    k = S * 8
    img = Image.new('L', (size * k, size * k), 0)
    d = ImageDraw.Draw(img)
    u = size * k / 24
    wpx = max(1, round(stroke * u))

    def line(*p):
        pts = [(x * u, y * u) for x, y in p]
        d.line(pts, fill=255, width=wpx, joint='curve')
        for x, y in (pts[0], pts[-1]):
            d.ellipse((x - wpx / 2, y - wpx / 2, x + wpx / 2, y + wpx / 2), fill=255)

    def arc(cx, cy, r, a0, a1):
        d.arc(((cx - r) * u - wpx / 2, (cy - r) * u - wpx / 2, (cx + r) * u + wpx / 2, (cy + r) * u + wpx / 2),
              a0, a1, fill=255, width=wpx)

    def rrect(x, y, w, h, r):
        d.rounded_rectangle((x * u - wpx / 2, y * u - wpx / 2, (x + w) * u + wpx / 2, (y + h) * u + wpx / 2),
                            radius=r * u + wpx / 2, outline=255, width=wpx)
    draw(line, arc, rrect)
    finish(img, size, size, name)


def gear(name, size, teeth=8, outer=10.4, root=7.6, hole=3.1):
    """A filled gear on a 24-unit grid with a round hole."""
    k = S * 8
    img = Image.new('L', (size * k, size * k), 0)
    d = ImageDraw.Draw(img)
    u = size * k / 24
    c = 12 * u
    pts = []
    step = 2 * math.pi / teeth
    for i in range(teeth):
        a = i * step
        # Each tooth: up the flank, across the top, down the flank, along the root.
        for frac, r in ((0.00, root), (0.16, outer), (0.42, outer), (0.58, root)):
            t = a + frac * step
            pts.append((c + r * u * math.cos(t), c + r * u * math.sin(t)))
    d.polygon(pts, fill=255)
    d.ellipse((c - hole * u, c - hole * u, c + hole * u, c + hole * u), fill=0)
    finish(img, size, size, name)


def solid(name, w, h, points):
    k = S * 8
    img = Image.new('L', (w * k, h * k), 0)
    ImageDraw.Draw(img).polygon([(px * k, py * k) for px, py in points], fill=255)
    finish(img, w, h, name)


def all_icons(suffix):
    gear('gear%s.png' % suffix, 20)
    icon('close%s.png' % suffix, 18, 1.8, lambda line, arc, rr: (line((6, 6), (18, 18)), line((18, 6), (6, 18))))
    icon('lock%s.png' % suffix, 14, 1.8,
         lambda line, arc, rr: (rr(5, 11, 14, 10, 2), line((8, 11), (8, 8)), line((16, 8), (16, 11)),
                                arc(12, 8, 4, 180, 360)))
    solid('bolt%s.png' % suffix, 9, 14, [(5.6, 0.6), (1.0, 7.9), (4.1, 7.9), (3.3, 13.4), (8.0, 5.8), (4.9, 5.8)])
    # The doorbell's ring card (DoorbellCard.qml), drawn on the accent disc.
    icon('bell%s.png' % suffix, 44, 1.8,
         lambda line, arc, rr: (line((6, 16), (6, 11)), arc(12, 11, 6, 180, 360), line((18, 11), (18, 16), (19.5, 18), (4.5, 18), (6, 16)),
                                arc(12, 20, 2, 0, 180)))
    # The TV remote's KEYBOARD key (TvRemote.qml): a keyboard, two rows of keys and a space bar.
    icon('keyboard%s.png' % suffix, 22, 1.6,
         lambda line, arc, rr: (rr(2, 6, 20, 13, 2.5),
                                *[line((x, 10), (x, 10)) for x in (6, 9.33, 12.67, 16)],
                                line((18, 10), (18, 10)),
                                *[line((x, 13), (x, 13)) for x in (7.5, 10.83, 14.17, 17.5)],
                                line((8, 16), (16, 16))))


if __name__ == '__main__':
    all_icons('')
    COLOUR = INK
    all_icons('-dark')
    print('wrote', len(list(OUT.glob('*.png'))), 'PNG files to', OUT)
