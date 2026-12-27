"""Pre-render the bedroom pack's gradients, glows, dashed outlines and icons.

The tablet's GPU budget rules out runtime blur and shadow effects, so everything soft is baked
here. Output is deterministic: run it again and the PNGs are byte-identical.

    python3 generate.py            # needs Pillow and numpy

Sizes are logical pixels at 400 x 640; files are written at 2x for the 800 x 1280 panel.
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

OUT = Path(__file__).parent
S = 2  # device pixels per logical pixel
# The primitives every pack draws the same way (tools/surface_assets.py). One Kit
# per pack: its noise generator is used in the order the files are written, so the
# output is the same bytes as when these were written out here.
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'tools'))
from surface_assets import Kit  # noqa: E402
KIT = Kit(OUT, seed=385, scale=S)
rgb, save, ramp, grid, rounded_mask, sweep = KIT.rgb, KIT.save, KIT.ramp, KIT.grid, KIT.rounded_mask, KIT.sweep
RNG = KIT.rng  # the bedroom's own halo adds noise from the same generator


def background(name, cx, cy, rx, ry, stops):
    x, y = grid(400, 640)
    save(ramp(np.hypot((x - cx) / rx, (y - cy) / ry), stops), name)


def lamp(name, w, h):
    """Lit-lamp tile fill: radial-gradient(130% 110% at 30% 0%, ...), corners baked at radius 22."""
    x, y = grid(w, h)
    t = np.hypot((x - 0.30 * w) / (1.30 * w), y / (1.10 * h))
    c = ramp(t, [(0.0, np.array([255, 201, 150, 0.32])),
                 (0.55, np.array([232, 160, 191, 0.12])),
                 (1.0, np.array([232, 160, 191, 0.05]))])
    c[..., 3] *= rounded_mask(w, h, 22) * 255
    save(c, name)


def glow(name, size, dot, blur, spread, colour, alpha):
    """A CSS box-shadow (0 0 blur spread) around a round dot, without the dot itself."""
    x, y = grid(size, size)
    r = np.hypot(x - size / 2, y - size / 2)
    sigma = blur / 2
    # A blurred disc is close to a smooth step at the disc edge with this sigma.
    edge = dot / 2 + spread
    cover = 0.5 * (1 - np.vectorize(_erf)((r - edge) / (sigma * np.sqrt(2))))
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = colour
    out[..., 3] = cover * alpha * 255
    save(out, name)


def _erf(v):
    import math
    return math.erf(v)


def dashed(name, w, h, r=22, on=4.0, off=3.0, colour=(242, 233, 236), alpha=0.16):
    """1px dashed rounded outline, drawn 4x oversampled then reduced."""
    k = S * 4
    img = Image.new('L', (w * k, h * k), 0)
    d = ImageDraw.Draw(img)
    inset, rr = 0.5, r - 0.5
    pts = []
    def arc(cx, cy, a0, a1):
        for a in np.linspace(a0, a1, 48):
            pts.append((cx + rr * np.cos(a), cy + rr * np.sin(a)))
    left, top, right, bottom = inset, inset, w - inset, h - inset
    arc(right - rr, top + rr, -np.pi / 2, 0)
    arc(right - rr, bottom - rr, 0, np.pi / 2)
    arc(left + rr, bottom - rr, np.pi / 2, np.pi)
    arc(left + rr, top + rr, np.pi, 1.5 * np.pi)
    pts.append(pts[0])
    pts = np.array(pts)
    seg = np.hypot(*np.diff(pts, axis=0).T)
    total = seg.sum()
    n = max(1, round(total / (on + off)))
    period = total / n
    cum = np.concatenate([[0], np.cumsum(seg)])
    def at(s):
        i = min(np.searchsorted(cum, s, side='right') - 1, len(seg) - 1)
        f = (s - cum[i]) / seg[i]
        return pts[i] + (pts[i + 1] - pts[i]) * f
    for j in range(n):
        s0, s1 = j * period, j * period + period * on / (on + off)
        run = [tuple(at(s) * k) for s in np.linspace(s0, s1, 12)]
        d.line(run, fill=255, width=k, joint='curve')
    a = np.asarray(img.resize((w * S, h * S), Image.LANCZOS), dtype=np.float64) / 255
    out = np.zeros((h * S, w * S, 4))
    out[..., :3] = colour
    out[..., 3] = a * alpha * 255
    Image.fromarray(np.clip(np.rint(out), 0, 255).astype(np.uint8)).save(OUT / name, optimize=True)


def dpad(name, size=224):
    x, y = grid(size, size)
    r = np.hypot(x - size / 2, y - size / 2)
    t = r / (size / 2 * np.sqrt(2))  # CSS default radial extent is the farthest corner
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = (242, 233, 236)
    out[..., 3] = (0.04 + (0.01 - 0.04) * t) * np.clip((size / 2 - r) * S + 0.5, 0, 1) * 255
    save(out, name)


def icon(name, size, stroke, colour, alpha, draw):
    """Stroke icon authored on a 24-unit grid, as in the prototype's inline SVG."""
    k = S * 8
    img = Image.new('L', (size * k, size * k), 0)
    d = ImageDraw.Draw(img)
    u = size * k / 24
    wpx = max(1, round(stroke * u))
    def line(*p):
        pts = [(x * u, y * u) for x, y in p]
        d.line(pts, fill=255, width=wpx, joint='curve')
        for x, y in (pts[0], pts[-1]):  # round caps
            d.ellipse((x - wpx / 2, y - wpx / 2, x + wpx / 2, y + wpx / 2), fill=255)
    def arc(cx, cy, r, a0, a1):
        d.arc(((cx - r) * u - wpx / 2, (cy - r) * u - wpx / 2, (cx + r) * u + wpx / 2, (cy + r) * u + wpx / 2),
              a0, a1, fill=255, width=wpx)
    def rrect(x, y, w, h, r):
        d.rounded_rectangle((x * u - wpx / 2, y * u - wpx / 2, (x + w) * u + wpx / 2, (y + h) * u + wpx / 2),
                            radius=r * u + wpx / 2, outline=255, width=wpx)
    draw(line, arc, rrect)
    a = np.asarray(img.resize((size * S, size * S), Image.LANCZOS), dtype=np.float64) / 255
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = colour
    out[..., 3] = a * alpha * 255
    Image.fromarray(np.clip(np.rint(out), 0, 255).astype(np.uint8)).save(OUT / name, optimize=True)


def halo(name, size, colour, alpha):
    """A soft round glow that is gone by the edge: what a blur would give, baked."""
    x, y = grid(size, size)
    t = np.clip(np.hypot(x - size / 2, y - size / 2) / (size / 2), 0, 1)
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = colour
    out[..., 3] = (1 - t) ** 2.2 * alpha * 255
    out[..., 3] += RNG.uniform(-0.5, 0.5, out[..., 3].shape)
    Image.fromarray(np.clip(np.rint(out), 0, 255).astype(np.uint8)).save(OUT / name, optimize=True)


def solid(name, w, h, colour, alpha, points):
    """A filled shape authored on a w x h grid of logical pixels, 8x oversampled."""
    k = S * 8
    img = Image.new('L', (w * k, h * k), 0)
    ImageDraw.Draw(img).polygon([(px * k, py * k) for px, py in points], fill=255)
    a = np.asarray(img.resize((w * S, h * S), Image.LANCZOS), dtype=np.float64) / 255
    out = np.zeros((h * S, w * S, 4))
    out[..., :3] = colour
    out[..., 3] = a * alpha * 255
    Image.fromarray(np.clip(np.rint(out), 0, 255).astype(np.uint8)).save(OUT / name, optimize=True)



def tv_card(name, w, h, r):
    """The TV card behind "what is on": a 135-degree gradient in the bedroom's rose and plum,
    with a soft light at the upper right. Corners are baked."""
    x, y = grid(w, h)
    d = np.sqrt(0.5)
    t = ((x - w / 2) * d + (y - h / 2) * d) / (w * d + h * d) + 0.5
    c = ramp(t, [(0.0, rgb('#4A1730')), (0.55, rgb('#2A0F22')), (1.0, rgb('#170914'))])
    a = np.clip(1 - np.hypot((x - 0.8 * w) / (0.6 * w), (y - 0.2 * h) / (0.8 * h)) / 0.6, 0, 1) * 0.30
    c = c + (rgb('#E8A0BF') - c) * a[..., None]
    out = np.zeros((h * S, w * S, 4))
    out[..., :3] = c
    out[..., 3] = rounded_mask(w, h, r) * 255
    save(out, name)


def filled(name, size, colour, polygons):
    """Filled marks authored on a 24-unit grid, 8x oversampled."""
    k = S * 8
    img = Image.new('L', (size * k, size * k), 0)
    d = ImageDraw.Draw(img)
    u = size * k / 24
    for poly in polygons:
        d.polygon([(px * u, py * u) for px, py in poly], fill=255)
    a = np.asarray(img.resize((size * S, size * S), Image.LANCZOS), dtype=np.float64) / 255
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = colour
    out[..., 3] = a * 255
    Image.fromarray(np.clip(np.rint(out), 0, 255).astype(np.uint8)).save(OUT / name, optimize=True)


if __name__ == '__main__':
    # Page backgrounds
    background('bg.png', 200, -64, 480, 448,
               [(0.0, rgb('#2A0C19')), (0.55, rgb('#12070C')), (1.0, rgb('#0B0508'))])
    background('bg-idle.png', 200, 0, 360, 320,
               [(0.0, rgb('#1A0710')), (0.70, rgb('#070304'))])

    # Light tiles: standard height, and the tall variant used when level and scenes are hidden
    for h in (188, 356):
        lamp(f'lamp-on-{h}.png', 172, h)
        dashed(f'tile-dashed-{h}.png', 172, h)

    # Dot glows
    glow('glow-lamp.png', 48, 8, 12, 2, (255, 200, 150), 0.70)
    glow('glow-idle.png', 40, 7, 10, 0, (255, 200, 150), 0.60)
    glow('glow-live.png', 32, 6, 8, 0, tuple(rgb('#4ECDC4')), 1.0)
    glow('glow-syncing.png', 32, 6, 8, 0, tuple(rgb('#F2C46D')), 1.0)
    glow('glow-offline.png', 32, 6, 8, 0, tuple(rgb('#E0705A')), 1.0)

    # TV remote
    dpad('dpad.png')
    soft, pink = (242, 233, 236), (232, 160, 191)
    icon('chevron-up.png', 20, 1.6, soft, 0.8, lambda line, arc, rr: line((6, 15), (12, 9), (18, 15)))
    icon('chevron-down.png', 20, 1.6, soft, 0.8, lambda line, arc, rr: line((6, 9), (12, 15), (18, 9)))
    icon('chevron-left.png', 20, 1.6, soft, 0.8, lambda line, arc, rr: line((15, 6), (9, 12), (15, 18)))
    icon('chevron-right.png', 20, 1.6, soft, 0.8, lambda line, arc, rr: line((9, 6), (15, 12), (9, 18)))
    icon('power.png', 22, 1.6, pink, 1.0,
         lambda line, arc, rr: (line((12, 3), (12, 11)), arc(12, 12, 8.06, 315, 225)))

    # Lights tab with room power: one wide tile for both lamps, a short tile for each lamp.
    # Added last so every file above keeps the noise it was first written with.
    for name, w, h in (('room', 356, 112), ('66', 172, 66)):
        lamp(f'lamp-on-{name}.png', w, h)
        dashed(f'tile-dashed-{name}.png', w, h)
    # Wake screen: the highlight that travels round the mark's circle (72 across, so radius
    # 35.5 to the middle of its 1px ring) and the glow behind it. Charging bolt for the top
    # bar moved to the shared system controls (runtime/system/assets), with the lock. Added last, as above.
    sweep('wake-arc.png', 80, 35.5, 2.0, 120, tuple(rgb('#E8A0BF')), 1.0)
    halo('wake-glow.png', 200, tuple(rgb('#E0558F')), 0.13)
    # The shared TV remote (runtime/system/TvRemote.qml), 2026-12-09: the family room's marks
    # in this pack's colours. Added last so every file above keeps the noise it was written with.
    tv_card('tv-art-slim.png', 356, 84, 20)
    ink = rgb('#0B0508')
    icon('back.png', 22, 1.6, soft, 1.0, lambda line, arc, rr: (arc(12, 12, 8, 231.1, 540), line((4, 4), (4, 8), (8, 8))))
    icon('forward.png', 22, 1.6, soft, 1.0, lambda line, arc, rr: (arc(12, 12, 8, 0, 308.9), line((20, 4), (20, 8), (16, 8))))
    filled('play.png', 28, ink, [[(8, 5), (8, 19), (19, 12)]])
    filled('pause.png', 28, ink, [[(7, 5), (10.5, 5), (10.5, 19), (7, 19)], [(13.5, 5), (17, 5), (17, 19), (13.5, 19)]])
    filled('play-pause.png', 28, ink, [[(3.5, 6), (3.5, 18), (12, 12)], [(14, 6), (16.5, 6), (16.5, 18), (14, 18)],
                                       [(18.5, 6), (21, 6), (21, 18), (18.5, 18)]])
    print('wrote', len(list(OUT.glob('*.png'))), 'PNG files to', OUT)
