"""make_room_stage.py: one description into the files install_room_instance.sh takes."""
import copy
import contextlib
import http.server
import io
import json
import tempfile
import threading
import unittest
from pathlib import Path

import make_room_stage as m

HERE = Path(__file__).resolve().parent
EXAMPLE = json.loads((HERE / 'room-description.example.json').read_text())
TOKEN = 'invented-home-assistant-token-0001'
LAMPS = {'room': 'den', 'title': 'Den', 'tablet': 'rupert-t380-den', 'lamp_group': 'light.den_lamps',
         'lights': [{'id': 'left', 'label': 'Left', 'entity': 'light.den_left'}, {'id': 'right', 'label': 'Right', 'entity': 'light.den_right'}],
         'scenes': {'movie': 25, 'all_off': 0}}


class Stage(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.token = self.dir / 'token'
        self.token.write_text(TOKEN + '\n')
        self.token.chmod(0o600)

    def tearDown(self):
        self.tmp.cleanup()

    def make(self, description, *more):
        path = self.dir / 'room.json'
        path.write_text(json.dumps(description))
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = m.main([str(path), '--token', str(self.token), '--out', str(self.dir / 'stage'), *more])
        self.assertNotIn(TOKEN, out.getvalue() + err.getvalue())
        return code, out.getvalue() + err.getvalue()

    def test_the_example_becomes_a_stage(self):
        code, said = self.make(EXAMPLE)
        self.assertEqual(code, 0, said)
        stage = self.dir / 'stage'
        self.assertEqual(sorted(p.name for p in stage.iterdir()),
                         ['SHA256SUMS', 'interface.json', 'lights.json', 'room-lights.json', 'room.json', 'tv.json'])
        self.assertEqual({p.name: oct(p.stat().st_mode & 0o777) for p in stage.iterdir() if p.name in ('lights.json', 'tv.json', 'room.json')},
                         {'lights.json': '0o600', 'tv.json': '0o600', 'room.json': '0o644'})
        for name in ('room.json', 'interface.json', 'room-lights.json'):
            self.assertNotIn(TOKEN, (stage / name).read_text())
        for line in (stage / 'SHA256SUMS').read_text().splitlines():
            digest, name = line.split('  ')
            self.assertEqual(m.hashlib.sha256((stage / name).read_bytes()).hexdigest(), digest)

    def test_a_room_without_a_tv(self):
        d = copy.deepcopy(EXAMPLE)
        del d['tv']
        self.assertEqual(self.make(d)[0], 0)
        self.assertFalse((self.dir / 'stage/tv.json').exists())
        self.assertNotIn('tv', json.loads((self.dir / 'stage/room.json').read_text())['capabilities'])

    def test_two_lamps_with_their_group(self):
        self.assertEqual(self.make(LAMPS)[0], 0)
        room = json.loads((self.dir / 'stage/room.json').read_text())
        self.assertEqual(room['capabilities']['light-groups'], {'id': 'den', 'room_entity': True, 'scenes': {'movie': 25, 'all_off': 0}})
        self.assertEqual(json.loads((self.dir / 'stage/lights.json').read_text())['group_entity'], 'light.den_lamps')

    def test_a_running_room_described_again_keeps_its_tablets_and_files(self):
        etc = self.dir / 'etc/rupert-gateway-kitchen'
        etc.mkdir(parents=True)
        home = {'base_url': 'https://example.invalid/house', 'token': 'invented'}
        for name, value in (('devices.json', {'rupert-t380-kitchen': 'a' * 43, 'second': 'b' * 43}), ('homedata.json', home),
                            ('groceries.json', home), ('room.json', {'capabilities': {'home-data': {'config': 'homedata.json'}}})):
            (etc / name).write_text(json.dumps(value))
            (etc / name).chmod(0o600)
        tablets, added = m.kept('kitchen', self.dir / 'etc')
        self.assertEqual(added, {'homedata.json': home})        # groceries.json is there and the room does not name it
        text = self.dir / 'tvtext.json'
        text.write_text('{"host": "192.0.2.7", "pairing_file": "/var/lib/rupert-gateway-kitchen-cache/tv-text-pairing.json"}')
        text.chmod(0o600)
        files = m.files_of({**EXAMPLE, 'recipes': True}, TOKEN, None, tablets, {**added, 'tvtext.json': m.read_private(text)})
        self.assertEqual(files['lights.json'][0]['allowed_devices'], ['rupert-t380-kitchen', 'second'])
        self.assertEqual(files['devices.json'], (tablets, True))
        caps = files['room.json'][0]['capabilities']
        self.assertEqual((caps['home-data'], caps['recipes'], caps['tv']), ({'config': 'homedata.json'}, {}, {'config': 'tv.json', 'tv_text': True}))
        with self.assertRaises(m.Wrong):
            m.files_of({k: v for k, v in EXAMPLE.items() if k != 'tv'}, TOKEN, added={'tvtext.json': {}})

    def test_a_doorbell_has_its_own_token(self):
        bell = {'label': 'Front door', 'device_id': '0' * 32, 'chime': 'event.front_door_chime', 'motion': 'event.front_door_motion', 'camera': 'camera.front_door'}
        code, said = self.make({**EXAMPLE, 'doorbell': bell})
        self.assertEqual(code, 1)
        self.assertIn('--doorbell-token', said)
        admin = self.dir / 'admin'
        admin.write_text('invented-administrator-token-01')
        admin.chmod(0o600)
        code, said = self.make({**EXAMPLE, 'doorbell': bell}, '--doorbell-token', str(admin))
        self.assertEqual(code, 0, said)
        written = json.loads((self.dir / 'stage/doorbell.json').read_text())
        self.assertEqual((written['token'], written['camera']), ('invented-administrator-token-01', 'camera.front_door'))
        self.assertEqual(json.loads((self.dir / 'stage/lights.json').read_text())['token'], TOKEN)
        self.assertNotEqual(self.make({**EXAMPLE, 'doorbell': {**bell, 'motion': 'light.x'}}, '--doorbell-token', str(admin))[0], 0)

    def test_a_mistake_is_said_and_nothing_written(self):
        def change(**more):
            return {**copy.deepcopy(EXAMPLE), **more}
        lights = copy.deepcopy(EXAMPLE['lights'])
        lights[1]['entity'] = lights[0]['entity']
        partly = copy.deepcopy(EXAMPLE['scenes'])
        del partly[0]['lights']['table']
        for bad, words in ((change(room='Kitchen'), 'lower-case'), (change(room='none'), 'lower-case'), (change(colour='red'), 'unknown: colour'),
                           (change(lights=lights), 'same Home Assistant light'), (change(scenes=partly), 'every light of the room'),
                           (change(tv={'media_player': 'light.x', 'remote': 'remote.x'}), 'media_player.example'),
                           ({**LAMPS, 'scenes': EXAMPLE['scenes']}, 'with a lamp_group'), ({**LAMPS, 'lamp_group': 'light.den_left'}, 'not one of the lamps')):
            code, said = self.make(bad)
            self.assertEqual(code, 1)
            self.assertIn(words, said)
            self.assertEqual(sorted(p.name for p in self.dir.iterdir()), ['room.json', 'token'])

    def test_a_token_others_can_read_is_refused(self):
        self.token.chmod(0o644)
        code, said = self.make(EXAMPLE)
        self.assertEqual(code, 1)
        self.assertIn('chmod 600', said)

    def test_a_stage_is_never_written_over(self):
        self.assertEqual(self.make(EXAMPLE)[0], 0)
        self.assertEqual(self.make(EXAMPLE)[0], 1)

    def test_check_asks_home_assistant_and_switches_nothing(self):
        states = {'light.den_left': {'state': 'on'}, 'light.den_right': {'state': 'unavailable'},
                  'light.den_lamps': {'state': 'on', 'attributes': {'entity_id': ['light.den_right']}}}
        posts = []

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_POST(self): posts.append(self.path)

            def do_GET(self):
                body = json.dumps(states.get(self.path.rsplit('/', 1)[1])).encode()
                self.send_response(401 if self.headers['Authorization'] != 'Bearer ' + TOKEN else 200 if body != b'null' else 404)
                self.end_headers()
                self.wfile.write(body)
        s = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        url = 'http://127.0.0.1:%d' % s.server_port
        try:
            files = m.files_of(LAMPS, TOKEN)
            self.assertEqual(m.missing(files, TOKEN, url), ['light.den_right: Home Assistant has it, and it is unavailable now',
                                                            'light.den_lamps: not a light group of exactly the lamps named here'])
            states['light.den_right'] = {'state': 'off'}
            states['light.den_lamps']['attributes']['entity_id'] = ['light.den_right', 'light.den_left']
            self.assertEqual(m.missing(files, TOKEN, url), [])
            del states['light.den_left']
            self.assertEqual(m.missing(files, TOKEN, url), ['light.den_left: not in Home Assistant (HTTP 404)'])
            with self.assertRaisesRegex(m.Wrong, 'refuses the token'):
                m.missing(files, 'another-invented-token-0002', url)
        finally:
            s.shutdown()
            s.server_close()
        self.assertEqual(posts, [])


if __name__ == '__main__':
    unittest.main()
