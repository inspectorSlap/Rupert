"""The room description (room.py, protocol/room-v1.md): --room room.json in place of the options.

The frames a gateway writes started from a room file are the frames it wrote started from the
options (tools/codegen/tests/test_instance_frames.py). These are the room file's own rules.
Run: python3 -m unittest test_room_description (from this directory)
"""
import argparse, contextlib, io, json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import room  # noqa: E402
import server  # noqa: E402

TOKEN = 'room-description-test-token-not-a-real-secret'
HA = {'base_url': 'https://homeassistant.example', 'token': 'placeholder', 'allow_local_http': False, 'allowed_devices': ['tablet-a']}
LIGHTS = dict(HA, bindings={'left': 'light.example_left', 'right': 'light.example_right'}, labels={'left': 'Left', 'right': 'Right'})
TV = dict(HA, tv={'id': 'room_tv', 'media_player': 'media_player.example_tv', 'remote': 'remote.example_tv', 'keys': ['up', 'down', 'rewind']})


class RoomFiles(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        (self.home / 'state').mkdir(mode=0o700)
        self.write('devices.json', {'tablet-a': TOKEN}, 0o600)
        self.write('lights.json', dict(LIGHTS, group_entity='light.example_room'), 0o600)
        self.write('tv.json', TV, 0o600)
        self.write('interface.json', {'version': 1, 'title': 'Room', 'controls': [{'id': 'notice', 'type': 'text', 'label': 'Hello'}]}, 0o644)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, value, mode=0o644):
        path = self.home / name
        path.write_text(value if isinstance(value, str) else json.dumps(value))
        os.chmod(path, mode)
        return str(path)

    def room(self, capabilities, **more):
        return self.write('room.json', dict({'version': 1, 'room': 'den', 'state': str(self.home / 'state'), 'capabilities': capabilities}, **more))

    def args(self, path, *more):
        return server.parser().parse_args(['--credentials', str(self.home / 'devices.json'), '--interface', str(self.home / 'interface.json'),
                                           '--cert', 'c', '--key', 'k', '--room', path] + list(more))

    def test_a_room_file_stands_for_its_options(self):
        path = self.room({'lights': {'config': 'lights.json', 'pacing': 1.5, 'second_attempt': False},
                          'light-groups': {'id': 'den', 'room_entity': True, 'scenes': {'movie': 25, 'all_off': 0}},
                          'tv': {'config': 'tv.json', 'extra_keys': ['rewind'], 'recents': False},
                          'rupertlife': {'config': 'adapter.json', 'cache': True}})
        d = room.describe(self.args(path))
        state = self.home / 'state'
        self.assertEqual(d['room'], 'den')
        self.assertEqual(d['lights'], {'config': str(self.home / 'lights.json'), 'ledger': str(state / 'light-actions.sqlite3')})
        self.assertEqual((d['pacing'], d['second_attempt']), (1.5, 'off'))
        self.assertEqual(d['light-groups'], {'id': 'den', 'entity': room.IN_LIGHTS_CONFIG, 'members': None, 'scenes': {'movie': 25, 'all_off': 0},
                                             'room_scenes': None, 'ceiling': None})
        self.assertEqual(d['tv'], {'config': str(self.home / 'tv.json'), 'extra_keys': ('rewind',), 'recents': None, 'follow_front': False, 'direct_power': None})
        self.assertEqual(d['rupertlife'], {'config': str(self.home / 'adapter.json'), 'cache': str(state / 'display.json')})
        self.assertIsNone(d['doorbell'])
        self.assertIsNone(d['room-lights'])

    def test_the_room_file_is_a_plain_file_only_its_owner_may_write(self):
        path = self.room({'tv': {'config': 'tv.json'}})
        for mode, why in ((0o664, 'written by others'), (0o646, 'written by others')):
            os.chmod(path, mode)
            with self.assertRaisesRegex(ValueError, why):room.describe(self.args(path))
        os.chmod(path, 0o644)
        os.symlink(path, self.home / 'link.json')
        with self.assertRaisesRegex(ValueError, 'not a plain file'):room.describe(self.args(str(self.home / 'link.json')))
        with self.assertRaisesRegex(ValueError, 'no such file'):room.describe(self.args(str(self.home / 'absent.json')))
        self.write('room.json', ' ' * 16385)
        with self.assertRaisesRegex(ValueError, 'more than 16384 bytes'):room.describe(self.args(path))
        for text, why in (('{"version":1,"version":1}', 'a key is given twice'), ('{"version":NaN}', 'not a number'), ('{', 'not JSON')):
            self.write('room.json', text)
            with self.assertRaisesRegex(ValueError, '^room: ' + why):room.describe(self.args(path))

    def test_the_schema_decides_what_a_room_file_may_say(self):
        for capabilities in ({'garage': {'config': 'garage.json'}}, {'lights': {'config': '../lights.json'}},
                             {'light-groups': {'id': 'den', 'room_entity': True}}, {'tv': {'config': 'tv.json', 'follow': True}},
                             {'lights': {'config': 'lights.json'}, 'room-lights': {'config': 'lights.json', 'file': 'room-lights.json'}},
                             {'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'den', 'room_entity': 'light.example_room'}}):
            path = self.room(capabilities)
            with self.subTest(capabilities=capabilities), self.assertRaisesRegex(ValueError, '^room: '):room.describe(self.args(path))
        with self.assertRaisesRegex(ValueError, '^room: '):room.describe(self.args(self.room({}, state='relative/state')))

    def test_what_the_options_check_is_checked_for_a_room_file_too(self):
        # A scene file the gateway does not take, read by the same code as --room-scenes.
        self.write('room-scenes.json', {'version': 1, 'scenes': []})
        path = self.room({'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'den', 'room_entity': True, 'room_scenes': 'room-scenes.json'}})
        with self.assertRaisesRegex(ValueError, '^room: --room-scenes: '):room.describe(self.args(path))
        self.write('tv.json', dict(TV, tv=dict(TV['tv'], keys=['up', 'down'])), 0o600)
        path = self.room({'tv': {'config': 'tv.json', 'recents': True}})
        d = room.describe(self.args(path))        # recents without an app key: refused when the TV is built
        self.assertEqual(d['tv']['recents'], str(self.home / 'state' / 'tv-recents.json'))
        with self.assertRaisesRegex(ValueError, 'app key'):server.build(self.args(path))

    def test_no_capability_option_beside_a_room_file(self):
        path = self.room({'tv': {'config': 'tv.json'}})
        for more in (['--tv-config', 'tv.json'], ['--light-group', 'den'], ['--light-min-interval', '1'], ['--doorbell-call-window', '60'],
                     ['--light-second-attempt', 'off'], ['--tv-follow-front'], ['--rupertlife-config', 'a.json']):
            with self.subTest(more=more), self.assertRaisesRegex(ValueError, '^--room is not taken with --'):room.describe(self.args(path, *more))

    def test_the_room_entity_is_in_the_private_lights_file(self):
        config = dict(LIGHTS, group_entity='light.example_room')
        d = {'light-groups': {'entity': room.IN_LIGHTS_CONFIG}}
        self.assertEqual(room.resolve_entity(d, config), 'light.example_room')
        self.assertNotIn('group_entity', config)                 # the lamp adapter reads exactly its own fields
        with self.assertRaisesRegex(ValueError, 'names no group_entity'):room.resolve_entity(d, dict(LIGHTS))
        with self.assertRaisesRegex(ValueError, 'not a Home Assistant light'):room.resolve_entity(d, dict(LIGHTS, group_entity='switch.x'))
        # Started from the options the option names it; the file may say the same, never another.
        self.assertEqual(room.resolve_entity({'light-groups': {'entity': 'light.example_room'}}, dict(LIGHTS)), 'light.example_room')
        self.assertEqual(room.resolve_entity({'light-groups': {'entity': 'light.example_room'}}, dict(LIGHTS, group_entity='light.example_room')), 'light.example_room')
        with self.assertRaisesRegex(ValueError, 'names another group_entity'):
            room.resolve_entity({'light-groups': {'entity': 'light.example_room'}}, dict(LIGHTS, group_entity='light.example_other'))
        # A gateway without a lamp group takes the field out and uses nothing.
        config = dict(LIGHTS, group_entity='light.example_room')
        self.assertIsNone(room.resolve_entity({'light-groups': None}, config))
        self.assertNotIn('group_entity', config)

    def test_a_gateway_built_from_a_room_file(self):
        path = self.room({'lights': {'config': 'lights.json', 'pacing': 0.5, 'second_attempt': False},
                          'light-groups': {'id': 'den', 'room_entity': True}, 'tv': {'config': 'tv.json', 'extra_keys': ['rewind']}})
        with contextlib.redirect_stdout(io.StringIO()):
            gateway, adapter, description = server.build(self.args(path))
        try:
            self.assertIsNone(adapter)
            self.assertEqual(gateway.groups.entity, 'light.example_room')
            self.assertEqual(gateway.light_pace, 0.5)
            self.assertFalse(gateway.lighting.adapter.second.enabled)
            self.assertEqual(gateway.tv.keys, ['up', 'down', 'rewind'])
            self.assertEqual(gateway.context('tablet-a')['groups']['room_entity'], True)
        finally:
            gateway.lighting.close();gateway.tv.close()
        # Started from the options, a lights file that names the room entity is taken as well.
        args = server.parser().parse_args(['--credentials', str(self.home / 'devices.json'), '--interface', str(self.home / 'interface.json'), '--cert', 'c', '--key', 'k',
                                           '--home-assistant-config', str(self.home / 'lights.json'), '--light-ledger', str(self.home / 'state' / 'other.sqlite3'),
                                           '--light-group', 'den', '--light-group-entity', 'light.example_room'])
        with contextlib.redirect_stdout(io.StringIO()):
            gateway, _, _ = server.build(args)
        gateway.lighting.close()

    def test_a_room_file_the_gateway_does_not_take_stops_it_at_start_with_one_line(self):
        path = self.room({'garage': {}})
        done = subprocess.run([sys.executable, str(HERE / 'server.py'), '--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k', '--room', path],
                              capture_output=True, text=True, timeout=30)
        self.assertEqual(done.returncode, 2)
        self.assertIn('error: room: ', done.stderr)
        self.assertNotIn('Traceback', done.stderr)

    def test_the_room_file_a_gateway_on_options_would_have(self):
        # install_room_instance.sh --adopt-existing: the room file of a gateway that runs with the
        # options (the bedroom), whose options give back the same description, every file and
        # state file by its fixed name in the instance's directories.
        scenes = str(HERE / 'examples' / 'familyroom-scenes.json')
        for words, entity in (
                (['--home-assistant-config', 'L', '--light-ledger', '/var/old/light-actions.sqlite3', '--tv-config', 'T', '--light-group', 'den',
                  '--light-group-entity', 'light.example_room', '--rupertlife-config', 'A', '--rupertlife-cache', '/var/old/display.json'], 'light.example_room'),
                (['--home-assistant-config', 'L', '--light-ledger', '/var/old/ledger.db', '--light-min-interval', '1.5', '--light-second-attempt', 'off',
                  '--tv-config', 'T', '--tv-extra-keys', 'rewind', '--light-group', 'den', '--light-scenes', 'movie=25,all_off=0'], None),
                (['--home-assistant-config', 'L', '--light-ledger', '/var/old/l.db', '--tv-config', 'T', '--light-group', 'den', '--light-group-entity',
                  'light.example_room', '--room-scenes', scenes, '--light-ceiling-group', 'den_ceiling', '--light-group-members', 'left,right',
                  '--doorbell', 'B', '--doorbell-call-window', '60'], 'light.example_room')):
            args = server.parser().parse_args(['--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k'] + words)
            before = room.from_options(args)
            obj, files, states, named = room.room_file_of(args, 'den', '/var/lib/rupert-gateway-den-cache')
            self.assertEqual(named, entity)
            self.assertNotIn('light.', json.dumps(obj))                     # no entity in the room file
            self.assertEqual(files['lights.json'], 'L')
            self.assertEqual(states['light-actions.sqlite3'], args.light_ledger)
            # The room file's options, beside it, are the options it was made from.
            target = self.home / 'den'; target.mkdir(exist_ok=True)
            for name, given in files.items():
                if Path(given).is_file():(target / name).write_bytes(Path(given).read_bytes())
            after = room.from_options(room.options_of(obj, target))
            if named:
                self.assertEqual(after['light-groups']['entity'], room.IN_LIGHTS_CONFIG)
                after['light-groups']['entity'] = named
            renamed = {str(target / name): given for name, given in files.items()}
            renamed.update({str(Path('/var/lib/rupert-gateway-den-cache') / name): given for name, given in states.items()})
            def plain(d):
                text = json.dumps({k: v for k, v in d.items() if k != 'room'}, sort_keys=True, default=str)
                for new, given in renamed.items():
                    text = text.replace(json.dumps(new), json.dumps(given))
                return json.loads(text)
            self.assertEqual(plain(after), plain(before), words)
        args = server.parser().parse_args(['--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k', '--home-assistant-config', 'L',
                                           '--light-ledger', 'x', '--tv-config', 'T', '--light-group', 'other'])
        with self.assertRaisesRegex(ValueError, 'not the room word'):
            room.room_file_of(args, 'den', '/var/lib/rupert-gateway-den-cache')


if __name__ == '__main__':
    unittest.main()
