"""tools/ops/ha-read: arguments, the ssh plan, and the gateway-side program against a fake
Home Assistant. Nothing here contacts the gateway host.

    python3 -m unittest discover -s tools/ops -p 'test_*.py'
"""
import contextlib
import http.server
import io
import json
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ha_read  # noqa: E402

TOKEN = 'fake-token-never-printed-0123456789'


class FakeHA(http.server.BaseHTTPRequestHandler):
    states = {}
    seen = []

    def do_GET(self):
        FakeHA.seen.append(('GET', self.path, self.headers.get('Authorization')))
        entity = self.path.rsplit('/', 1)[-1]
        if self.headers.get('Authorization') != 'Bearer ' + TOKEN or entity not in self.states:
            self.send_response(404); self.end_headers(); return
        body = json.dumps(self.states[entity]).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        FakeHA.seen.append(('POST', self.path, None))
        self.send_response(500); self.end_headers()

    def log_message(self, *args):
        pass


class Remote(unittest.TestCase):
    """The program ha-read sends to the gateway host, run here against a fake room directory."""

    @classmethod
    def setUpClass(cls):
        cls.server = http.server.HTTPServer(('127.0.0.1', 0), FakeHA)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base_url = f'http://127.0.0.1:{cls.server.server_port}'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        FakeHA.seen = []
        FakeHA.states = {
            'media_player.secret_tv': {'state': 'on', 'last_changed': '2026-12-10T10:11:12+00:00',
                                       'attributes': {'friendly_name': 'Private Name TV', 'volume_level': 0.2,
                                                      'source': 'TV', 'entity_picture': '/x', 'device_id': 'abc',
                                                      'ip_address': '192.0.2.5', 'app_name': 'Netflix'}},
            'remote.secret_tv': {'state': 'on', 'attributes': {}},
            'light.secret_left': {'state': 'off', 'attributes': {'friendly_name': 'Private lamp', 'entity_id': ['light.a']}},
            'light.secret_right': {'state': 'on', 'attributes': {'brightness': 128}},
            'event.secret_chime': {'state': '2026-12-10T09:00:00+00:00', 'attributes': {}},
            'event.secret_motion': {'state': 'unknown', 'attributes': {}},
        }
        self.dir = tempfile.TemporaryDirectory()
        root = Path(self.dir.name)
        common = {'base_url': self.base_url, 'token': TOKEN, 'allow_local_http': True}
        bedroom = root / 'rupert-gateway'
        bedroom.mkdir()
        (bedroom / 'tv.json').write_text(json.dumps({**common, 'tv': {'media_player': 'media_player.secret_tv', 'remote': 'remote.secret_tv'}}))
        (bedroom / 'lights.json').write_text(json.dumps({**common, 'bindings': {'left': 'light.secret_left', 'right': 'light.secret_right'}}))
        kitchen = root / 'rupert-gateway-kitchen'
        kitchen.mkdir()
        (kitchen / 'doorbell.json').write_text(json.dumps({**common, 'doorbell': {'events': {'chime': 'event.secret_chime', 'motion': 'event.secret_motion'}}}))
        self.program = ha_read.REMOTE.replace("'/etc/rupert-gateway'", repr(str(bedroom))).replace(
            "'/etc/rupert-gateway-'", repr(str(root / 'rupert-gateway-')))

    def tearDown(self):
        self.dir.cleanup()

    def run_remote(self, *args):
        p = subprocess.run([sys.executable, '-', *args], input=self.program, capture_output=True, text=True)
        out = p.stdout + p.stderr
        for secret in (TOKEN, 'secret_', 'Private'):
            self.assertNotIn(secret, out)
        self.assertTrue(all(method == 'GET' for method, _, _ in FakeHA.seen))
        return p.returncode, out

    def test_tv_shows_state_and_harmless_attributes_only(self):
        status, out = self.run_remote('bedroom', 'tv')
        self.assertEqual(status, 0, out)
        self.assertIn('tv: on  changed 10:11:12', out)
        self.assertIn('volume_level = 0.2', out)
        self.assertIn('source = "TV"', out)
        for hidden in ('friendly_name', 'entity_picture', 'device_id', 'ip_address', 'app_name', '192.0.2.5'):
            self.assertNotIn(hidden, out)
        self.assertEqual([p for _, p, _ in FakeHA.seen], ['/api/states/media_player.secret_tv'])

    def test_lights_by_control_id(self):
        status, out = self.run_remote('bedroom', 'lights')
        self.assertEqual(status, 0, out)
        self.assertIn('light left: off', out)
        self.assertIn('light right: on', out)
        status, out = self.run_remote('bedroom', 'light', 'left')
        self.assertEqual(status, 0, out)
        self.assertNotIn('entity_id', out)

    def test_unknown_control_names_the_known_ones(self):
        status, out = self.run_remote('bedroom', 'light', 'middle')
        self.assertNotEqual(status, 0)
        self.assertIn('known: left, right', out)
        self.assertEqual(FakeHA.seen, [])

    def test_doorbell_room_instance(self):
        status, out = self.run_remote('kitchen', 'doorbell')
        self.assertEqual(status, 0, out)
        self.assertIn('doorbell chime: ', out)
        self.assertIn('doorbell motion: unknown', out)

    def test_a_room_without_the_file(self):
        status, out = self.run_remote('kitchen', 'tv')
        self.assertNotEqual(status, 0)
        self.assertIn('no tv.json', out)

    def test_refused_token_is_a_state_not_a_crash(self):
        FakeHA.states = {}
        status, out = self.run_remote('bedroom', 'tv-remote')
        self.assertEqual(status, 0, out)
        self.assertIn('tv-remote: http 404', out)


class Local(unittest.TestCase):
    def test_arguments(self):
        ha_read.check_args('bedroom', 'tv', None)
        ha_read.check_args('familyroom', 'light', 'familyroom_left')
        for room, what, control in (('Bedroom', 'tv', None), ('bed room', 'tv', None), ('a;b', 'tv', None),
                                    ('bedroom', 'key', None), ('bedroom', 'light', None),
                                    ('bedroom', 'light', 'x;rm'), ('bedroom', 'tv', 'extra')):
            with self.assertRaises(ValueError, msg=(room, what, control)):
                ha_read.check_args(room, what, control)

    def test_dry_run_contacts_nothing(self):
        def run(*a, **k):
            raise AssertionError('contacted')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(ha_read.main(['kitchen', 'doorbell', '--dry-run'], run=run), 0)
        self.assertIn('sudo -n python3 - kitchen doorbell', out.getvalue())

    def test_the_program_goes_on_stdin_and_output_is_masked(self):
        calls = []

        def run(cmd, **kw):
            calls.append((cmd, kw))
            return subprocess.CompletedProcess(cmd, 0, 'tv: on 198.51.100.7 aa:bb:cc:dd:ee:07\n', '')
        with tempfile.TemporaryDirectory() as d:
            fleet = Path(d) / 'fleet.json'
            unit = {'model': 'SM-T380', 'room': 'bedroom', 'user': 'user', 'known_hosts': 'kh',
                    'host_key_alias': None, 'address': {'method': 'fixed', 'value': 'tablet.local'}}
            fleet.write_text(json.dumps({'format': 'rupert-fleet/1', 'gateway': {'ssh': 'gw@gateway.local'},
                                         'units': {'unit-a': unit}}))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                status = ha_read.main(['bedroom', 'tv', '--fleet', str(fleet)], run=run)
        self.assertEqual(status, 0)
        cmd, kw = calls[0]
        self.assertEqual(cmd[-2:], ['gw@gateway.local', 'sudo -n python3 - bedroom tv'])
        self.assertEqual(kw['input'], ha_read.REMOTE)
        self.assertNotIn('198.51', out.getvalue())
        self.assertNotIn('aa:bb', out.getvalue())

    def test_the_program_sends_nothing_but_gets(self):
        self.assertIn("method='GET'", ha_read.REMOTE)
        for word in ('/api/services', 'POST', 'send_command', 'urlopen('):
            self.assertNotIn(word, ha_read.REMOTE)


if __name__ == '__main__':
    unittest.main()
