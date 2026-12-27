"""Lay the TV's titles renders out as contact sheets, one PNG per group of states.

render.sh writes one PNG per state (ts01 ... of tv_titles). This puts them side by side under
their names so a whole group is looked at in one image: the Search tab, the thirty-result list,
the title sheet and the TV card, the description's MORE / LESS, the hold notice, the recents.

    sh render.sh bedroom <surface-simulator> <renders> 2
    uv run --no-project --with pillow python contact-sheets.py <renders> <output directory>

The renders are simulator images drawn by Qt's software renderer, in the one orientation the
surface has (portrait, 400 x 640): they are not evidence of how the tablet draws or responds.
A state named here that render.sh did not write is an error, as is a ts state left out of every
sheet: the sheets and the script stay in step.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

# sheet -> the states on it, by their number, in reading order.
SHEETS = {
    'contact-search-tab': [1, 2, 3, 4, 5, 6, 7, 8, 9, 28],
    'contact-results-thirty': [29, 30, 31, 32],
    'contact-sheet-and-tv-card': [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 27],
    'contact-description': [33, 34, 35, 36],
    'contact-hold-and-tv-off': [37, 38, 39, 40, 41, 42],
    'contact-recents': [21, 22, 23, 24, 25, 26],
}
TILE = (400, 640)          # the surface's logical size; a 2x render is drawn down to it
GAP, LABEL, COLUMNS = 12, 24, 5
GROUND, INK = (24, 26, 30), (214, 216, 222)


def states(renders):
    found = {}
    for path in sorted(Path(renders).glob('ts[0-9][0-9]-*.png')):
        found[int(path.name[2:4])] = path
    return found


def sheet(paths, out):
    columns = min(COLUMNS, len(paths))
    rows = -(-len(paths) // columns)
    size = (GAP + columns * (TILE[0] + GAP), GAP + rows * (TILE[1] + LABEL + GAP))
    image = Image.new('RGB', size, GROUND)
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(15)          # Pillow's own sans; a label, not the surface's type
    for i, path in enumerate(paths):
        x = GAP + (i % columns) * (TILE[0] + GAP)
        y = GAP + (i // columns) * (TILE[1] + LABEL + GAP)
        draw.text((x + 2, y + 3), path.stem, fill=INK, font=font)
        tile = Image.open(path).convert('RGB')
        if tile.size != TILE:
            tile = tile.resize(TILE, Image.LANCZOS)
        image.paste(tile, (x, y + LABEL))
    image.save(out, 'PNG', optimize=True)


def main(renders, out):
    found = states(renders)
    used = [n for numbers in SHEETS.values() for n in numbers]
    missing = sorted(set(used) - set(found))
    left_out = sorted(set(found) - set(used))
    if missing or left_out or len(used) != len(set(used)):
        sys.exit(f'contact-sheets: not rendered {missing}, on no sheet {left_out}')
    Path(out).mkdir(parents=True, exist_ok=True)
    for name, numbers in SHEETS.items():
        sheet([found[n] for n in numbers], Path(out) / (name + '.png'))
        print(Path(out) / (name + '.png'))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('usage: contact-sheets.py RENDERS OUTDIR')
    main(sys.argv[1], sys.argv[2])
