"""Pre-render the kitchen pack's glows, TV art and icons, in the kitchen's white look.

The tablet draws the interface on the CPU, so everything soft is baked here. Output is
deterministic: run it again and the PNGs are byte-identical.

    python3 generate.py            # needs Pillow and numpy

Sizes are logical pixels at 400 x 640; files are written at 2x for the 800 x 1280 panel.
Colours are those of docs/layouts/tokens.json ("manylights"). The TV remote (runtime/system/
TvRemote.qml) loads tv-art-slim, dpad, the chevrons, back, forward, play, pause, play-pause
and power from this folder.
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
KIT = Kit(OUT, seed=385, scale=S)
rgb, save, ramp, grid, rounded_mask, sweep, halo, icon = KIT.rgb, KIT.save, KIT.ramp, KIT.grid, KIT.rounded_mask, KIT.sweep, KIT.halo, KIT.icon


def art(name, w, h, r):
    """The TV card: linear-gradient(135deg, #FBE3EE, #F3EEF7 55%, #EBEFF6). Corners baked."""
    x, y = grid(w, h)
    d = math.sqrt(0.5)
    t = ((x - w / 2) * d + (y - h / 2) * d) / (w * d + h * d) + 0.5
    out = np.zeros((h * S, w * S, 4))
    out[..., :3] = ramp(t, [(0.0, rgb('#FBE3EE')), (0.55, rgb('#F3EEF7')), (1.0, rgb('#EBEFF6'))])
    out[..., 3] = rounded_mask(w, h, r) * 255
    save(out, name)


def glow(name, size, dot, blur, colour, alpha=1.0):
    x, y = grid(size, size)
    r = np.hypot(x - size / 2, y - size / 2)
    cover = 0.5 * (1 - np.vectorize(math.erf)((r - dot / 2) / (blur / 2 * math.sqrt(2))))
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = colour
    out[..., 3] = cover * alpha * 255
    save(out, name)


def dpad(name, size):
    """radial-gradient(circle, #FFFFFF 0%, #F8F9FB 70%), opaque, inside the ring."""
    x, y = grid(size, size)
    r = np.hypot(x - size / 2, y - size / 2)
    out = np.zeros((size * S, size * S, 4))
    out[..., :3] = ramp(r / (size / 2) / 0.7, [(0.0, rgb('#FFFFFF')), (1.0, rgb('#F8F9FB'))])
    out[..., 3] = np.clip((size / 2 - r) * S + 0.5, 0, 1) * 255
    save(out, name)


def crescent(arc, big, r, small, q):
    """Two arcs between the points where the circles meet (the generator's angles run clockwise)."""
    d = math.dist(big, small)
    along = (r * r - q * q + d * d) / (2 * d)
    across = math.sqrt(r * r - along * along)
    ux, uy = (small[0] - big[0]) / d, (small[1] - big[1]) / d
    mx, my = big[0] + along * ux, big[1] + along * uy
    a, b = (mx - across * uy, my + across * ux), (mx + across * uy, my - across * ux)
    turn = lambda c, p: math.degrees(math.atan2(p[1] - c[1], p[0] - c[0])) % 360      # noqa: E731
    start, end = turn(big, a), turn(big, b)
    arc(*big, r, start, end if end > start else end + 360)
    start, end = turn(small, a), turn(small, b)
    arc(*small, q, start, end if end > start else end + 360)


# ---- the weather (WeatherCard.qml): filled shapes in colour, on a 24-unit grid ----------------------
SUN, MOON, CLOUD, CLOUD_DARK = '#F5A623', '#7C8BC4', '#B4BECC', '#8A96A8'
RAIN, SNOW, BOLT, AIR = '#3B82D6', '#7DB9E8', '#F2B01E', '#8A96A8'


def weather(name, size, shapes):
    """Shapes in order, each (kind, colour, numbers): disc (x, y, r); line (width, points...),
    round at its ends and joints; poly (points...); cut (x, y, r) takes a disc away again. Drawn
    eight times over and reduced."""
    k = size * S * 8 / 24
    side = size * S * 8
    out = np.zeros((size * S, size * S, 4))
    covered, colours = np.zeros((size * S, size * S)), np.zeros((size * S, size * S, 3))
    for kind, colour, v in shapes:
        img = Image.new('L', (side, side), 0)
        d = ImageDraw.Draw(img)
        disc = lambda x, y, r: d.ellipse(((x - r) * k, (y - r) * k, (x + r) * k, (y + r) * k), fill=255)     # noqa: E731
        if kind in ('disc', 'cut'):
            disc(*v)
        elif kind == 'poly':
            d.polygon([(x * k, y * k) for x, y in v], fill=255)
        else:
            width, points = v[0], v[1:]
            d.line([(x * k, y * k) for x, y in points], fill=255, width=round(width * k), joint='curve')
            for x, y in points:
                disc(x, y, width / 2)
        a = np.asarray(img.resize((size * S, size * S), Image.LANCZOS), dtype=np.float64) / 255
        if kind == 'cut':
            covered = covered * (1 - a)
            continue
        over = a + covered * (1 - a)                    # "over", on colours that are not premultiplied
        weight = np.divide(a, over, out=np.zeros_like(a), where=over > 0)[..., None]
        colours = np.array(rgb(colour)) * weight + colours * (1 - weight)
        covered = over
    out[..., :3] = colours
    out[..., 3] = covered * 255
    KIT.write(out, name)


def sun(x, y, r, rays, reach, hidden=()):
    spokes = [('line', SUN, (1.5, (x + math.cos(a) * rays, y + math.sin(a) * rays), (x + math.cos(a) * reach, y + math.sin(a) * reach)))
              for a in (math.radians(45 * i) for i in range(8) if i not in hidden)]
    return [('disc', SUN, (x, y, r))] + spokes


def moon(x, y, r):
    return [('disc', MOON, (x, y, r)), ('cut', None, (x + r * 0.55, y - r * 0.42, r * 0.84))]


def cloud(x, y, w, colour=CLOUD):
    """A cloud w wide whose flat base is centred on (x, y)."""
    u = w / 16
    return [('disc', colour, (x - 4.6 * u, y - 3.4 * u, 3.4 * u)), ('disc', colour, (x + 4.4 * u, y - 3.6 * u, 3.6 * u)),
            ('disc', colour, (x - 0.6 * u, y - 6.0 * u, 5.0 * u)), ('poly', colour, ((x - 4.6 * u, y - 4 * u), (x + 4.4 * u, y - 4 * u), (x + 4.4 * u, y), (x - 4.6 * u, y)))]


def clear_of(shapes, gap, cloud_shapes):
    """What is behind a cloud, with a clean gap round it: the shapes, the cloud's outline cut out
    wider by `gap`, then the cloud."""
    cuts = [('cut', None, (v[0], v[1], v[2] + gap)) for kind, _, v in cloud_shapes if kind == 'disc']
    return shapes + cuts + cloud_shapes


def falling(colour, points, length=3.2, slant=1.0, width=1.6):
    return [('line', colour, (width, (x, y), (x - slant, y + length))) for x, y in points]


def flakes(points, r=1.25):
    return [('disc', SNOW, (x, y, r)) for x, y in points]


WEATHER = {
    'clear': sun(12, 12, 4.9, 7.6, 9.8),
    'clear-night': moon(12, 12.2, 8.4),
    'partly-cloudy': clear_of(sun(15.4, 8.6, 3.9, 5.9, 7.6, hidden=(2, 3, 4)), 1.0, cloud(10.4, 20, 15.6)),
    'partly-cloudy-night': clear_of(moon(15.6, 8.4, 6.0), 1.0, cloud(10.4, 20, 15.6)),
    'cloudy': clear_of(cloud(15.6, 14.4, 12.4, CLOUD_DARK), 0.9, cloud(10.4, 20, 16.4)),
    'fog': cloud(12, 13.4, 16) + [('line', AIR, (1.6, (4.6, 16.8), (19.4, 16.8))), ('line', AIR, (1.6, (7, 20.4), (17, 20.4)))],
    'drizzle': cloud(12, 14, 17) + falling(RAIN, ((9, 16.8), (15.6, 16.8)), 2.2, 0.6),
    'rain': cloud(12, 13.4, 17, CLOUD_DARK) + falling(RAIN, ((8, 16.2), (12.6, 16.2), (17.2, 16.2)), 4.6, 1.6, 1.7),
    'snow': cloud(12, 13.4, 17) + flakes(((7.6, 17), (12, 17), (16.4, 17), (9.8, 20.8), (14.2, 20.8))),
    'sleet': cloud(12, 13.4, 17) + falling(RAIN, ((8.6, 16.4), (16.8, 16.4)), 4.2, 1.4, 1.7) + flakes(((12, 17.4), (12, 21.2))),
    'thunderstorm': cloud(12, 13.8, 17, CLOUD_DARK) + [('poly', BOLT, ((12.9, 12.6), (8.6, 18.4), (11.4, 18.4), (10.2, 23), (15.4, 16.6), (12.4, 16.6), (14.4, 12.6)))],
    'wind': [('line', AIR, (1.8, (3, 9.0), (12, 9.0))), ('line', AIR, (1.8, (3, 13.4), (18.8, 13.4))), ('line', AIR, (1.8, (3, 17.4), (11.4, 17.4)))]
            + [('line', AIR, (1.8,) + tuple((cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))) for a in range(a0, a1 + 1, 10)))
               for cx, cy, r, a0, a1 in ((12, 6.7, 2.3, -170, 90), (18.8, 10.9, 2.5, -120, 90), (11.4, 19.6, 2.2, -90, 160))],
}


if __name__ == '__main__':
    ink, white, red, accent = tuple(rgb('#111217')), tuple(rgb('#FFFFFF')), tuple(rgb('#DC2626')), tuple(rgb('#D4377A'))
    # Link badge: a green dot with its soft shadow; amber and red for the rest.
    glow('glow-live.png', 32, 6, 8, tuple(rgb('#16A34A')), 0.6)
    glow('glow-syncing.png', 32, 6, 8, tuple(rgb('#D97706')), 0.6)
    glow('glow-offline.png', 32, 6, 8, red, 0.6)
    sweep('wake-arc.png', 80, 35.5, 2.0, 120, accent, 1.0)
    halo('wake-glow.png', 200, accent, 0.10)
    # The TV remote, in white.
    art('tv-art-slim.png', 360, 84, 20)
    dpad('dpad.png', 184)
    # "M4 12a8 8 0 1 0 3-6.2M4 4v4h4" and its mirror image.
    icon('back.png', 22, ink, lambda line, arc, fill: (arc(12, 12, 8, 231.1, 540), line((4, 4), (4, 8), (8, 8))))
    icon('forward.png', 22, ink, lambda line, arc, fill: (arc(12, 12, 8, 0, 308.9), line((20, 4), (20, 8), (16, 8))))
    icon('play.png', 28, white, lambda line, arc, fill: fill((8, 5), (8, 19), (19, 12)))
    icon('pause.png', 28, white, lambda line, arc, fill: (fill((7, 5), (10.5, 5), (10.5, 19), (7, 19)),
                                                          fill((13.5, 5), (17, 5), (17, 19), (13.5, 19))))
    icon('play-pause.png', 28, white, lambda line, arc, fill: (fill((3.5, 6), (3.5, 18), (12, 12)),
                                                               fill((14, 6), (16.5, 6), (16.5, 18), (14, 18)),
                                                               fill((18.5, 6), (21, 6), (21, 18), (18.5, 18))))
    icon('chevron-up.png', 20, ink, lambda line, arc, fill: line((6, 15), (12, 9), (18, 15)))
    icon('chevron-down.png', 20, ink, lambda line, arc, fill: line((6, 9), (12, 15), (18, 9)))
    icon('chevron-left.png', 20, ink, lambda line, arc, fill: line((15, 6), (9, 12), (15, 18)))
    icon('chevron-right.png', 20, ink, lambda line, arc, fill: line((9, 6), (15, 12), (9, 18)))
    icon('power.png', 22, red, lambda line, arc, fill: (line((12, 3), (12, 12)), arc(12, 13, 8, 300, 600)), 1.8)
    # Home: the TV's mute key, "M4 9h4l5-4v14l-5-4H4z M17 9l4 6M21 9l-4 6".
    icon('mute.png', 18, ink, lambda line, arc, fill: (line((4, 9), (8, 9), (13, 5), (13, 19), (8, 15), (4, 15), (4, 9)),
                                                       line((17, 9), (21, 15)), line((21, 9), (17, 15))), 1.8)
    # The scene strip (SceneStrip.qml), each in ink and, for the dark key of the scene the room is
    # in, in the warm of a lit light.
    def bulb(line, arc):
        arc(12, 10, 5.5, 130, 410)
        line((8.5, 14.2), (9.3, 15.6), (9.3, 17.2), (14.7, 17.2), (14.7, 15.6), (15.5, 14.2))
        line((10.3, 20.2), (13.7, 20.2))
    scenes = {
        'morning': lambda line, arc, fill: (arc(12, 17, 4.6, 180, 360), line((2.8, 17), (4.6, 17)), line((19.4, 17), (21.2, 17)),
                                            line((12, 6.4), (12, 9)), line((4.9, 10), (6.5, 11.6)), line((19.1, 10), (17.5, 11.6)),
                                            line((6, 20.6), (18, 20.6))),
        'cooking': lambda line, arc, fill: (line((3, 10.5), (21, 10.5)), line((5, 10.5), (5, 17.4), (7, 19.4), (17, 19.4), (19, 17.4), (19, 10.5)),
                                            line((9, 4), (9, 7)), line((12, 3), (12, 7)), line((15, 4), (15, 7))),
        'dinner': lambda line, arc, fill: (line((8, 3.2), (8, 20.8)), line((5, 3.2), (5, 7.4), (6.2, 9.6), (8, 10.2), (9.8, 9.6), (11, 7.4), (11, 3.2)),
                                           line((17.4, 20.8), (17.4, 3.2), (14.8, 6.8), (14.8, 13), (17.4, 13))),
        # A crescent: the larger circle's long arc and the smaller one's that cuts it.
        'evening': lambda line, arc, fill: crescent(arc, (11.4, 12.6), 8.6, (16, 8), 7.2),
        'full_on': lambda line, arc, fill: (bulb(line, arc), line((12, 0.9), (12, 1.9)), line((2.6, 10), (3.8, 10)), line((20.2, 10), (21.4, 10)),
                                            line((5.2, 3.2), (6, 4)), line((18.8, 3.2), (18, 4))),
        'all_off': lambda line, arc, fill: (bulb(line, arc), line((4, 3), (20, 20.6)))}
    for name, drawing in scenes.items():
        icon('scene-%s.png' % name, 24, ink, drawing, 1.7)
        icon('scene-%s-on.png' % name, 24, tuple(rgb('#FFD3A6')), drawing, 1.7)
    # The weather at its two sizes: now, and the days to come.
    for name, shapes in WEATHER.items():
        weather('wx-%s.png' % name, 64, shapes)
        if not name.endswith('-night'):
            weather('wx-%s-small.png' % name, 32, shapes)
    print('wrote', len(list(OUT.glob('*.png'))), 'PNG files to', OUT)
