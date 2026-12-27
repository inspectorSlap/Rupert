"""The drawing primitives every surface pack's assets/generate.py shares.

A pack's generator keeps only its palette and its own art (lamp tiles, backgrounds, the TV
card, the tree); what every pack draws the same way is here. Output stays deterministic: each
generator makes one Kit with its own seed, and the noise comes from that one generator in the
order the files are written, so a refactored generator writes byte-identical PNGs
(tools/test_surface_assets.py runs every generator and compares).

    import sys; sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'tools'))
    from surface_assets import Kit
    KIT = Kit(Path(__file__).parent, seed=385)

Sizes are logical pixels (400 x 640 screen); files are written at `scale` (2: 800 x 1280).
Needs numpy and Pillow.
"""
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def rgb(h):
    """'#RRGGBB' as a float colour array."""
    h = h.lstrip('#')
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float64)


def ramp(t, stops):
    """Piecewise-linear colour ramp. stops: [(position, colour array)]."""
    t = np.clip(t, stops[0][0], stops[-1][0])
    out = np.zeros(t.shape + (len(stops[0][1]),))
    for (p0, c0), (p1, c1) in zip(stops, stops[1:]):
        m = (t >= p0) & (t <= p1)
        f = ((t - p0) / (p1 - p0))[..., None]
        out[m] = (c0 + (c1 - c0) * f)[m]
    return out


class Kit:
    """One pack's output folder, scale and noise generator, and the shared drawings."""

    rgb = staticmethod(rgb)
    ramp = staticmethod(ramp)

    def __init__(self, out, seed, scale=2):
        self.out = Path(out)
        self.S = scale
        self.rng = np.random.default_rng(seed)

    def write(self, arr, name):
        """Exact float RGBA in 0..255, rounded, no noise."""
        Image.fromarray(np.clip(np.rint(arr), 0, 255).astype(np.uint8)).save(self.out / name, optimize=True)

    def save(self, arr, name):
        """arr: float RGB(A) in 0..255. A little noise before rounding hides banding in dark ramps."""
        noisy = arr.copy()
        noisy[..., :3] += self.rng.uniform(-0.5, 0.5, noisy[..., :3].shape)
        self.write(noisy, name)

    def grid(self, w, h):
        S = self.S
        y, x = np.mgrid[0:h * S, 0:w * S]
        return (x + 0.5) / S, (y + 0.5) / S

    def rounded_mask(self, w, h, r):
        """Antialiased coverage of a w x h rounded rectangle."""
        x, y = self.grid(w, h)
        dx = np.maximum(np.maximum(r - x, x - (w - r)), 0)
        dy = np.maximum(np.maximum(r - y, y - (h - r)), 0)
        return np.clip((r - np.hypot(dx, dy)) * self.S + 0.5, 0, 1)

    def sweep(self, name, size, radius, stroke, degrees, colour, alpha):
        """The wake screen's travelling highlight: an arc that fades from nothing at its tail to
        full at its round head. The head points right (0 degrees); the tail trails anticlockwise
        on screen, so turning the image clockwise leads with the head."""
        S = self.S
        x, y = self.grid(size, size)
        dx, dy = x - size / 2, y - size / 2
        r = np.hypot(dx, dy)
        band = np.clip((stroke / 2 - np.abs(r - radius)) * S + 0.5, 0, 1)
        behind = np.degrees(np.arctan2(-dy, dx)) % 360           # how far behind the head, 0..360
        along = np.where(behind <= degrees, 1 - behind / degrees, 0.0) ** 1.5
        hx, hy = size / 2 + radius, size / 2
        cap = np.clip((stroke / 2 - np.hypot(x - hx, y - hy)) * S + 0.5, 0, 1)
        out = np.zeros((size * S, size * S, 4))
        out[..., :3] = colour
        out[..., 3] = np.maximum(band * along, cap) * alpha * 255
        self.write(out, name)

    def halo(self, name, size, colour, alpha):
        """A soft round glow that is gone by the edge: what a blur would give, baked. No noise
        (the bedroom's own halo adds some; it keeps its own)."""
        S = self.S
        x, y = self.grid(size, size)
        t = np.clip(np.hypot(x - size / 2, y - size / 2) / (size / 2), 0, 1)
        out = np.zeros((size * S, size * S, 4))
        out[..., :3] = colour
        out[..., 3] = (1 - t) ** 2.2 * alpha * 255
        self.write(out, name)

    def icon(self, name, size, colour, draw, stroke=1.6):
        """An icon authored on a 24-unit grid, as in the prototypes' inline SVG. draw(line, arc,
        fill) draws it: round-capped lines, round-capped arcs (degrees), filled polygons."""
        S = self.S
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
            for a in (a0, a1):
                x, y = (cx + r * math.cos(math.radians(a))) * u, (cy + r * math.sin(math.radians(a))) * u
                d.ellipse((x - wpx / 2, y - wpx / 2, x + wpx / 2, y + wpx / 2), fill=255)

        def fill(*p):
            d.polygon([(x * u, y * u) for x, y in p], fill=255)

        draw(line, arc, fill)
        a = np.asarray(img.resize((size * S, size * S), Image.LANCZOS), dtype=np.float64) / 255
        out = np.zeros((size * S, size * S, 4))
        out[..., :3] = colour
        out[..., 3] = a * 255
        self.write(out, name)
