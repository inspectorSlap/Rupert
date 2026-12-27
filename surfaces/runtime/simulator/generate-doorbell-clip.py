"""Generate the simulator's stand-in for a doorbell clip (doorbell-clip.gif).

A battery Nest doorbell sends a short animated GIF preview, not a still. This is a drawn
stand-in: a figure stepping up to the door, eight
frames, played once. It is a fixture: it exists only in the simulator and the pack tests, never
in a device build, and shows nobody.

    uv run --no-project --with pillow python generate-doorbell-clip.py

Output is deterministic: run it again and the GIF is byte-identical.
"""
from pathlib import Path
from PIL import Image, ImageDraw

W, H = 320, 180
FRAMES = 8
SKY, GROUND = (93, 107, 125), (60, 58, 54)
SKIN, COAT = (201, 178, 154), (138, 123, 106)


def frame(i):
    img = Image.new('RGB', (W, H), SKY)
    d = ImageDraw.Draw(img)
    d.rectangle((0, int(H * 0.55), W, H), fill=GROUND)
    # The door frame at the left, the figure coming closer frame by frame.
    d.rectangle((18, 22, 70, H), outline=(120, 132, 148), width=3)
    grow = 0.78 + 0.22 * i / (FRAMES - 1)
    cx = int(W * (0.62 - 0.05 * i / (FRAMES - 1)))
    head = int(22 * grow)
    body_w, body_h = int(46 * grow), int(52 * grow)
    top = int(H * 0.30)
    d.ellipse((cx - head, top - head, cx + head, top + head), fill=SKIN)
    d.ellipse((cx - body_w, top + head + 4, cx + body_w, top + head + 4 + 2 * body_h), fill=COAT)
    return img.quantize(colors=32, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)


def main():
    frames = [frame(i) for i in range(FRAMES)]
    path = Path(__file__).parent / 'doorbell-clip.gif'
    frames[0].save(path, save_all=True, append_images=frames[1:], duration=180, loop=0, optimize=False)
    print('wrote', path, path.stat().st_size, 'bytes')


if __name__ == '__main__':
    main()
