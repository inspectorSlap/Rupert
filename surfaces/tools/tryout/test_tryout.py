"""The try-out's own parts, without a panel: the pretend house, its description, the picture.
The whole of it is checked by `sh tools/tryout/tryout.sh --self-test` (Docker; not part of CI)."""
import json
import struct
import sys
import unittest
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / 'gateway'))
import make_room_stage  # noqa: E402
import tryout  # noqa: E402
from light_groups import lamp_state  # noqa: E402

DESCRIBED = json.loads((HERE / 'house.json').read_text())


class TryOut(unittest.TestCase):
    def setUp(self):
        self.house = tryout.House(DESCRIBED['house'])

    def test_the_room_names_only_what_the_house_has(self):
        files = make_room_stage.files_of(DESCRIBED['room'], 'invented-home-assistant-token-0001')
        named = list(files['lights.json'][0]['bindings'].values()) + [files['tv.json'][0]['tv'][k] for k in ('media_player', 'remote')]
        for entity in named:
            self.assertIsNotNone(self.house.state(entity), entity)
        self.assertIsNone(self.house.state('light.elsewhere'))

    def test_a_light_answers_as_home_assistant_does(self):
        lamp = 'light.dining_table_lamp'
        self.assertFalse(lamp_state(self.house.state(lamp), lamp)['on'])
        self.assertTrue(self.house.service('light/turn_on', {'entity_id': lamp, 'brightness_pct': 60, 'color_temp_kelvin': 2000}))
        self.assertEqual(lamp_state(self.house.state(lamp), lamp), {'available': True, 'on': True, 'level': 60, 'kelvin': 2000, 'rgb': None})
        self.house.by_hand(lamp)
        self.assertFalse(lamp_state(self.house.state(lamp), lamp)['on'])
        self.assertEqual([a['service'] for a in self.house.shown()['asked']], ['light/turn_on'])

    def test_the_remote_works_the_tv(self):
        self.house.service('remote/send_command', {'entity_id': 'remote.kitchen_tv', 'command': 'KEY_POWER'})
        self.assertEqual(self.house.state('media_player.kitchen_tv')['state'], 'on')
        self.house.service('media_player/turn_off', {'entity_id': 'media_player.kitchen_tv'})
        self.assertEqual(self.house.state('media_player.kitchen_tv')['state'], 'off')

    def test_the_picture_is_a_png_of_the_screen(self):
        screen = tryout.Screen()
        screen.size, screen.number = (2, 1), 5
        screen.pixels = bytearray([255, 0, 0, 0, 0, 0, 255, 0])
        self.assertIsNone(screen.picture(after=5))
        number, png = screen.picture()
        self.assertEqual(number, 5)
        self.assertEqual(struct.unpack('>II', png[16:24]), (2, 1))
        at = png.index(b'IDAT')
        self.assertEqual(zlib.decompress(png[at + 4:at + 4 + struct.unpack('>I', png[at - 4:at])[0]]), b'\x00\xff\x00\x00\x00\x00\xff')


if __name__ == '__main__':
    unittest.main()
