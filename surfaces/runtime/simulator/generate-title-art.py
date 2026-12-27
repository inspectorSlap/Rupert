"""Generate the simulator's stand-ins for title thumbnails (title-art/*.jpg).

The gateway sends a title's poster as one small JPEG (tv-titles-v1: the catalogue's smallest
poster, 166 px wide, 2:3; at most 24 KiB). These are drawn stand-ins for the simulator's invented
titles (TitleFixtures.js): a ground in the title's hue, a light and a horizon. They reproduce no
artwork and carry no words. One is a 16:9 still, for a source that has no poster. They are
fixtures: they exist only in the simulator and the pack tests, never in a device build.

    uv run --no-project --with pillow python generate-title-art.py

Output is deterministic: run it again and the JPEGs are byte-identical.
"""
import colorsys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).parent / 'title-art'
POSTER, STILL = (166, 250), (256, 144)
# name -> (hue in degrees, size).
ART = {
    'keepers': (28, POSTER), 'lanternfish': (196, POSTER), 'tapes-still': (48, STILL), 'winter': (215, POSTER),
    'harbor': (205, POSTER), 'saltmarsh': (140, POSTER), 'copper': (18, POSTER), 'marrow': (172, POSTER),
}
MOST = 24576        # constants.json tv_title_thumb_bytes_most


def rgb(hue, saturation, lightness):
    r, g, b = colorsys.hls_to_rgb(hue / 360, lightness, saturation)
    return round(r * 255), round(g * 255), round(b * 255)


def draw(name, hue, size):
    w, h = size
    seed = sum(map(ord, name))
    top, bottom = rgb(hue, 0.46, 0.42), rgb(hue, 0.52, 0.17)
    img = Image.new('RGB', size)
    d = ImageDraw.Draw(img)
    for y in range(h):                                   # the ground, light to dark
        k = y / (h - 1)
        d.line((0, y, w, y), fill=tuple(round(a + (b - a) * k) for a, b in zip(top, bottom)))
    band = int(h * (0.20 + (seed % 12) / 100))            # a horizon
    d.rectangle((0, h - band, w, h), fill=rgb(hue, 0.55, 0.08))
    r = int(min(w, h) * (0.10 + (seed % 7) / 100))        # a light
    cx = int(w * ((70 + seed % 19) if seed % 2 else (12 + seed % 19)) / 100)
    cy = int(h * (10 + seed % 11) / 100) + r
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=rgb((hue + 40) % 360, 0.75, 0.78))
    img = img.filter(ImageFilter.GaussianBlur(1.2))
    path = OUT / (name + '.jpg')
    img.save(path, 'JPEG', quality=72, optimize=False, progressive=False)
    assert path.stat().st_size <= MOST, name


def main():
    OUT.mkdir(exist_ok=True)
    for name, (hue, size) in ART.items():
        draw(name, hue, size)


if __name__ == '__main__':
    main()
