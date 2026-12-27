"""Draws the household tablet's art at 2x for the panel: its icons, in the tones of both looks, the glows of the
connection badge and the wake screen's arc.

    python3 generate.py        # needs Pillow, numpy and Google Chrome (it draws the SVG shapes)

The tablet draws on
the CPU, so every colour is baked. An icon is NAME-TONE.png in the dark look and NAME-TONE-light.png in the light one.
"""
import math, subprocess, sys, tempfile
from pathlib import Path
import numpy as np
from PIL import Image

OUT = Path(__file__).parent
sys.path.insert(0, str(OUT.resolve().parents[3] / 'tools'))
from surface_assets import Kit  # noqa: E402

CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
KIT = Kit(OUT, seed=641, scale=2)
# Tokens.qml's text, accent, inkOnAccent and amber, dark then light.
TONES = {'lit': ('#2A1C08', '#2A1C08'), 'text': ('#E8E8EC', '#16181D'), 'accent': ('#7EC8E3', '#1B7593'), 'on': ('#07070B', '#FFFFFF'), 'amber': ('#F2C46D', '#8A5A00'), 'rose': ('#E0558F', '#C23A74')}
SHAPES = {
    'cart': '<path d="M3 4h2.5l2.2 11h10.6l2-8H6.4"/><circle cx="9.5" cy="19" r="1.4"/><circle cx="16.5" cy="19" r="1.4"/>',
    'house': '<path d="M3.5 11 12 4l8.5 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
    'list': '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
    'bag': '<path d="M6 8h12l1 12H5z"/><path d="M9 8a3 3 0 0 1 6 0"/>',
    'tv': '<rect x="3" y="5" width="18" height="12" rx="1.6"/><path d="M8.5 20.5h7"/>',
    'lamp': '<path d="M9.5 18h5M10.5 21h3"/><path d="M8.7 14.6a6 6 0 1 1 6.6 0c-.6.5-.8 1-.8 1.9h-5c0-.9-.2-1.4-.8-1.9z"/>',
    'back': '<path d="M15 5l-7 7 7 7"/>', 'next': '<path d="M9 5l7 7-7 7"/>', 'check': '<path d="M6 12.5l4 4 8-9"/>',
    'cal': '<rect x="4" y="5.5" width="16" height="14.5" rx="3"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/>', 'receipt': '<path d="M6 3.5h12v17l-2.4-1.6-2.4 1.6-2.4-1.6-2.4 1.6L6 20.5z"/><path d="M9 8.5h6M9 12.5h6"/>',
    'plus': '<path d="M12 5v14M5 12h14"/>', 'minus': '<path d="M5 12h14"/>', 'search': '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    'down': '<path d="M12 5v14M6 13l6 6 6-6"/>',
}
# name: (size, tones, stroke)
ICONS = {'cart': (28, ('accent', 'text'), 1.7), 'house': (28, ('accent', 'text'), 1.7), 'list': (22, ('accent', 'text'), 1.7), 'bag': (34, ('text',), 1.3),
         'tv': (22, ('text', 'accent', 'amber', 'lit'), 1.7), 'lamp': (24, ('text', 'amber', 'lit'), 1.7), 'back': (24, ('text',), 1.7), 'next': (20, ('text',), 1.7),
         'cal': (22, ('accent', 'text'), 1.6), 'receipt': (22, ('accent', 'text'), 1.6), 'check': (20, ('on', 'accent'), 2.6), 'plus': (24, ('accent', 'text'), 1.7), 'minus': (24, ('text',), 1.7), 'search': (22, ('accent',), 1.8),
         'down': (20, ('rose',), 1.8)}


def icons():
    cells, at, html = [], 0, ''
    for name, (size, tones, stroke) in ICONS.items():
        for tone in tones:
            for look, colour in zip(('', '-light'), TONES[tone]):
                cells.append((name + '-' + tone + look, size, at))
                html += (f'<div style="position:absolute;left:0;top:{at}px;line-height:0"><svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="{colour}" '
                         f'stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">{SHAPES[name]}</svg></div>')
                at += size + 4
    with tempfile.TemporaryDirectory() as d:
        page, shot = Path(d) / 'a.html', Path(d) / 'a.png'
        page.write_text(f'<body style="margin:0;background:transparent">{html}</body>')
        subprocess.run([CHROME, '--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2', '--default-background-color=00000000',
                        f'--window-size=600,{at}', f'--screenshot={shot}', page.as_uri()], check=True, capture_output=True)
        sheet = Image.open(shot).convert('RGBA')
        for name, size, top in cells:
            sheet.crop((0, top * 2, size * 2, (top + size) * 2)).save(OUT / f'{name}.png', optimize=True)


def glow(name, colour):
    x, y = KIT.grid(32, 32)
    r = np.hypot(x - 16, y - 16)
    out = np.zeros((64, 64, 4))
    out[..., :3] = KIT.rgb(colour)
    out[..., 3] = 0.5 * (1 - np.vectorize(math.erf)((r - 3) / (4 * math.sqrt(2)))) * 0.6 * 255
    KIT.save(out, name)


if __name__ == '__main__':
    icons()
    for name, colour in (('glow-live', '#4ECDC4'), ('glow-syncing', '#F2C46D'), ('glow-offline', '#E0705A')):
        glow(name + '.png', colour)
    KIT.sweep('wake-arc.png', 80, 36, 2.5, 110, tuple(KIT.rgb('#E0558F')), 1.0)
    KIT.halo('wake-glow.png', 200, tuple(KIT.rgb('#E0558F')), .18)
    print(len(list(OUT.glob('*.png'))), 'pictures')
