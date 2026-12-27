import tempfile
import unittest
from pathlib import Path
from unittest import mock

import enroll_device
from enroll_device import enrolled, removed

FIRST = 'a' * 43
SECOND = 'b' * 43
DEVICES = {'first-tablet': FIRST}
LIGHTS = {'allowed_devices': ['first-tablet'], 'token': 'kept', 'bindings': {'lamp_a': 'x'}}
TV = {'allowed_devices': ['first-tablet'], 'token': 'kept', 'tv': {'k': 'v'}}


class Enroll(unittest.TestCase):
    def test_adds_one_tablet_and_changes_nothing_else(self):
        devices, lights, tv = enrolled(DEVICES, LIGHTS, TV, 'second-tablet', SECOND, True, True)
        self.assertEqual(devices, {'first-tablet': FIRST, 'second-tablet': SECOND})
        self.assertEqual(lights, {**LIGHTS, 'allowed_devices': ['first-tablet', 'second-tablet']})
        self.assertEqual(tv, {**TV, 'allowed_devices': ['first-tablet', 'second-tablet']})
        self.assertEqual(DEVICES, {'first-tablet': FIRST})                 # inputs untouched
        self.assertEqual(LIGHTS['allowed_devices'], ['first-tablet'])

    def test_lamps_and_tv_are_each_opt_in(self):
        devices, lights, tv = enrolled(DEVICES, LIGHTS, TV, 'second-tablet', SECOND, False, False)
        self.assertIn('second-tablet', devices)
        self.assertEqual(lights, LIGHTS)
        self.assertEqual(tv, TV)
        _, lights, tv = enrolled(DEVICES, LIGHTS, TV, 'second-tablet', SECOND, True, False)
        self.assertIn('second-tablet', lights['allowed_devices'])
        self.assertEqual(tv, TV)

    def test_refuses_a_taken_name_a_shared_token_and_bad_formats(self):
        for ident, token in (('first-tablet', SECOND), ('second-tablet', FIRST),
                             ('Second', SECOND), ('second-tablet', 'short'),
                             ('second-tablet', SECOND + 'x'), ('', SECOND)):
            with self.assertRaises(ValueError):
                enrolled(DEVICES, LIGHTS, TV, ident, token, True, True)

    def test_refuses_past_the_gateway_limit(self):
        full = {'t%d' % i: ('%02d' % i) * 21 + 'x' for i in range(32)}
        with self.assertRaises(ValueError):
            enrolled(full, LIGHTS, TV, 'second-tablet', SECOND, False, False)

    def test_remove_undoes_enroll_and_never_empties_a_list(self):
        after = enrolled(DEVICES, LIGHTS, TV, 'second-tablet', SECOND, True, True)
        self.assertEqual(removed(*after, 'second-tablet'), (DEVICES, LIGHTS, TV))
        with self.assertRaises(ValueError):
            removed(DEVICES, LIGHTS, TV, 'first-tablet')
        with self.assertRaises(ValueError):
            removed(DEVICES, LIGHTS, TV, 'never-there')

    def test_refuses_once_the_gateway_is_a_room_instance(self):
        # After install_room_instance.sh --adopt-existing the files here are only the restore's.
        with tempfile.TemporaryDirectory() as tmp:
            anchor = Path(tmp) / 'zzzz-room-instance-anchor.conf'
            anchor.write_text('# room=bedroom\n')
            with mock.patch.object(enroll_device, 'ANCHOR', anchor), mock.patch.object(enroll_device, 'CONFIG', Path(tmp) / 'absent'), \
                    mock.patch('os.geteuid', return_value=0):
                with self.assertRaisesRegex(SystemExit, 'install_room_instance.sh --enrol-device'):
                    enroll_device.main(['enroll_device.py', 'second-tablet', '--lights'])


if __name__ == '__main__':
    unittest.main()
