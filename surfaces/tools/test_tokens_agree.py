"""docs/layouts/tokens.json says what each pack's Tokens.qml draws.

    python3 -m unittest tools/test_tokens_agree.py

Tokens.qml is what the tablet draws with, so it is the source; tokens.json is the design's
record of it. Every colour a pack's Tokens.qml writes out as "#RRGGBB" must be in that pack's
tokens.json "color" block under the same name with the same value, and the fonts must be the
ones the packs load (runtime/system/frame/BaseTokens.qml). A change to one without the other
fails here.
"""
import json
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
TOKENS = REPO / 'docs/layouts/tokens.json'
PACKS = ('twolamps', 'seasonal', 'manylights')
COLOUR = re.compile(r'^\s*readonly property color (\w+): "(#[0-9A-Fa-f]{6})"', re.M)
FONT = re.compile(r'FontLoader \{ source: "[^"]*/([A-Za-z-]+)-(?:Variable|Regular)\.ttf" \}')
NAMES = {'DMSans': 'DM Sans', 'SpaceMono': 'Space Mono', 'JosefinSlab': 'Josefin Slab'}


def qml_colours(pack):
    return {name: value.upper() for name, value in COLOUR.findall((REPO / f'runtime/surfaces/{pack}/Tokens.qml').read_text())}


class TokensAgree(unittest.TestCase):
    def setUp(self):
        self.design = json.loads(TOKENS.read_text())

    def test_every_written_colour_is_in_tokens_json_with_the_same_value(self):
        for pack in PACKS:
            colours = qml_colours(pack)
            self.assertTrue(colours, pack)
            design = {k: str(v).upper() for k, v in self.design[pack]['color'].items()}
            for name, value in colours.items():
                with self.subTest(pack=pack, colour=name):
                    self.assertIn(name, design, f'{pack}: {name} is drawn but not in tokens.json')
                    self.assertEqual(design[name], value, f'{pack}: {name}')

    def test_a_pack_of_two_looks_has_both_of_each_colour_in_tokens_json(self):
        text = (REPO / 'runtime/surfaces/household/Tokens.qml').read_text()
        looks = {name: [dark.upper(), light.upper()] for name, light, dark in re.findall(r'^\s*readonly property color (\w+): light \? "(#[0-9A-Fa-f]{6})" : "(#[0-9A-Fa-f]{6})"', text, re.M)}
        self.assertGreater(len(looks), 8)
        design = self.design['household']['color']
        self.assertEqual({k: [x.upper() for x in v] for k, v in design.items() if isinstance(v, list)}, looks)
        self.assertEqual(qml_colours('household'), {k: v.upper() for k, v in design.items() if isinstance(v, str)})

    def test_the_fonts_are_the_ones_the_packs_load(self):
        base = (REPO / 'runtime/system/frame/BaseTokens.qml').read_text()
        loaded = [NAMES[f] for f in FONT.findall(base)]
        self.assertEqual(loaded, ['DM Sans', 'Space Mono', 'Josefin Slab'])
        for pack in PACKS:
            fonts = self.design[pack]['fonts']
            with self.subTest(pack=pack):
                self.assertEqual((fonts['display'], fonts['label'], fonts['mark']), tuple(loaded))
            # No pack loads a font of its own.
            self.assertNotIn('FontLoader', (REPO / f'runtime/surfaces/{pack}/Tokens.qml').read_text())

    def test_the_check_notices_a_drift(self):
        design = {k: str(v).upper() for k, v in self.design['manylights']['color'].items()}
        self.assertEqual(design['accent'], qml_colours('manylights')['accent'])
        self.assertNotEqual('#000000', qml_colours('manylights')['accent'])


if __name__ == '__main__':
    unittest.main()
