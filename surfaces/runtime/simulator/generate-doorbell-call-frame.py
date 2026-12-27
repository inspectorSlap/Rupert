"""Generate the simulator's stand-in for one live doorbell-call picture (doorbell-call-frame.jpg).

The gateway sends the door's picture as JPEGs 400 px wide in the camera's proportions (the
battery Nest doorbell is 3:4 portrait, so 400 x 534). This is a drawn stand-in:
sky, step, a figure at the door. It is a fixture: it exists
only in the simulator and the pack tests, never in a device build, and shows nobody.

    uv run --no-project --with pillow python generate-doorbell-call-frame.py

Output is deterministic: run it again and the JPEG is byte-identical.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

W, H = 400, 534
SKY, GROUND = (93, 107, 125), (60, 58, 54)
SKIN, COAT = (201, 178, 154), (138, 123, 106)


def main():
    img = Image.new('RGB', (W, H), SKY)
    d = ImageDraw.Draw(img)
    d.rectangle((0, int(H * 0.55), W, H), fill=GROUND)
    d.rectangle((26, 40, 104, int(H * 0.55)), outline=(120, 132, 148), width=4)     # the door frame
    cx, top = 220, 170
    d.ellipse((cx - 34, top - 34, cx + 34, top + 34), fill=SKIN)
    d.ellipse((cx - 58, top + 44, cx + 58, top + 44 + 156), fill=COAT)
    img = img.filter(ImageFilter.GaussianBlur(6))                                     # soft
    img.save(Path(__file__).parent / 'doorbell-call-frame.jpg', 'JPEG', quality=60, optimize=False, progressive=False)


if __name__ == '__main__':
    main()
