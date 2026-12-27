"""tools/ops/tv-grid-key: dry run by default, the ssh plan, and the gateway-side program against
a fake Home Assistant with the repository's own gateway/tv.py. Nothing here contacts the
gateway host or a TV.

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
import tv_grid_key  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
TOKEN = 'fake-token-never-printed-0123456789'


class FakeHA(http.server.BaseHTTPRequestHandler):
    state = 'on'
    post_status = 200
    seen = []

    def do_GET(self):
        FakeHA.seen.append(('GET', self.path, None))
        body = json.dumps({'entity_id': 'media_player.secret_tv', 'state': FakeHA.state, 'attributes': {}}).encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        FakeHA.seen.append(('POST', self.path, payload))
        self.send_response(FakeHA.post_status)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'[]')

    def log_message(self, *args):
        pass


class Remote(unittest.TestCase):
    """The program tv-grid-key sends to the gateway host, run here against a fake room directory."""

    @classmethod
    def setUpClass(cls):
        cls.server = http.server.HTTPServer(('127.0.0.1', 0), FakeHA)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        FakeHA.seen, FakeHA.state, FakeHA.post_status = [], 'on', 200
        self.dir = tempfile.TemporaryDirectory()
        root = Path(self.dir.name)
        room = root / 'rupert-gateway-familyroom'
        room.mkdir()
        (room / 'tv.json').write_text(json.dumps({
            'base_url': f'http://127.0.0.1:{self.server.server_port}', 'token': TOKEN, 'allow_local_http': True,
            'allowed_devices': ['test-tablet'],
            'tv': {'id': 'test_tv', 'media_player': 'media_player.secret_tv', 'remote': 'remote.secret_tv',
                   'keys': ['power_on', 'volume_up', 'up', 'down', 'left', 'right', 'ok']}}))
        self.program = (tv_grid_key.REMOTE
                        .replace("'/etc/rupert-gateway'", repr(str(root / 'rupert-gateway')))
                        .replace("'/etc/rupert-gateway-'", repr(str(root / 'rupert-gateway-')))
                        .replace("'/opt/rupert-gateway'", repr(str(REPO / 'gateway')))
                        .replace("'/run/rupert-tv-grid-key.'", repr(str(root / 'stamp.'))))
        self.assertNotIn('/etc/', self.program)
        self.assertNotIn('/run/', self.program)

    def tearDown(self):
        self.dir.cleanup()

    def run_remote(self, *args):
        p = subprocess.run([sys.executable, '-B', '-', *args], input=self.program, capture_output=True, text=True)
        out = p.stdout + p.stderr
        for secret in (TOKEN, 'secret_tv', '127.0.0.1'):
            self.assertNotIn(secret, out)
        return p.returncode, out

    def posts(self):
        return [(path, payload) for method, path, payload in FakeHA.seen if method == 'POST']

    def test_one_state_read_then_the_one_key_once(self):
        status, out = self.run_remote('familyroom', 'up')
        self.assertEqual(status, 0, out)
        self.assertIn('sent up once', out)
        self.assertEqual([(m, p) for m, p, _ in FakeHA.seen],
                         [('GET', '/api/states/media_player.secret_tv'), ('POST', '/api/services/remote/send_command')])
        self.assertEqual(self.posts()[0][1], {'entity_id': 'remote.secret_tv', 'command': ['KEY_UP']})

    def test_each_mapping_key_is_the_gateways_own_code_for_it(self):
        sys.path.insert(0, str(REPO / 'gateway'))
        try:
            import tv
        finally:
            sys.path.pop(0)
        for key in tv_grid_key.KEYS:
            self.assertEqual(tv.KEYS[key][:2], ('remote', 'send_command'), key)

    def test_a_tv_that_does_not_report_on_is_sent_nothing(self):
        for state in ('off', 'unavailable', 'unknown'):
            FakeHA.seen, FakeHA.state = [], state
            status, out = self.run_remote('familyroom', 'ok')
            self.assertNotEqual(status, 0)
            self.assertIn('does not report on; nothing sent', out)
            self.assertEqual(self.posts(), [])

    def test_a_key_the_room_does_not_offer_is_sent_nothing(self):
        status, out = self.run_remote('familyroom', 'back')             # a mapping key, but not in this room's list
        self.assertNotEqual(status, 0)
        self.assertIn('does not offer that key', out)
        self.assertEqual(FakeHA.seen, [])

    def test_only_the_six_mapping_keys(self):
        for key in ('volume_up', 'power_on', 'power_off', 'home', 'KEY_UP', 'app_netflix'):
            status, out = self.run_remote('familyroom', key)
            self.assertNotEqual(status, 0)
            self.assertIn('not a mapping key', out)
        self.assertEqual(FakeHA.seen, [])

    def test_a_failed_request_is_not_confirmed_and_never_sent_again(self):
        FakeHA.post_status = 500
        status, out = self.run_remote('familyroom', 'left')
        self.assertNotEqual(status, 0)
        self.assertIn('NOT CONFIRMED', out)
        self.assertIn('not sent again', out)
        self.assertEqual(len(self.posts()), 1)

    def test_two_keys_are_never_closer_than_half_a_second(self):
        self.assertEqual(self.run_remote('familyroom', 'right')[0], 0)
        status, out = self.run_remote('familyroom', 'right')
        if status == 0:                                                   # a slow machine: half a second had passed
            self.skipTest('the second run began more than half a second after the first')
        self.assertIn('too soon after the last key; nothing sent', out)
        self.assertEqual(len(self.posts()), 1)

    def test_a_room_without_a_tv(self):
        status, out = self.run_remote('kitchen', 'up')
        self.assertNotEqual(status, 0)
        self.assertIn('no tv.json', out)

    def test_the_program_has_no_loop_and_one_send(self):
        self.assertNotIn('while ', tv_grid_key.REMOTE)
        self.assertNotIn('for ', tv_grid_key.REMOTE)
        self.assertEqual(tv_grid_key.REMOTE.count('adapter.send('), 1)
        self.assertEqual(tv_grid_key.REMOTE.count('adapter.read('), 1)


class Local(unittest.TestCase):
    def call(self, *argv, run=None):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append((cmd, kwargs))
            return subprocess.CompletedProcess(cmd, 0, stdout='sent up once at 10:11:12\n', stderr='')
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                status = tv_grid_key.main(list(argv), run=run or fake_run)
            except SystemExit as exit_:
                status = exit_.code
        return status, out.getvalue(), err.getvalue(), calls

    def test_dry_run_is_the_default_and_contacts_nothing(self):
        status, out, _, calls = self.call('bedroom', 'up')
        self.assertEqual(status, 0)
        self.assertTrue(out.startswith('DRY RUN, nothing contacted.'))
        self.assertIn('sudo -n python3 - bedroom up', out)
        self.assertEqual(calls, [])

    def test_send_runs_the_fixed_program_on_the_gateway_host(self):
        fleet = Path(__file__).with_name('fleet.example.json')                # placeholders only
        status, out, _, calls = self.call('familyroom', 'ok', '--send', '--fleet', str(fleet))
        self.assertEqual(status, 0)
        self.assertEqual(len(calls), 1)
        cmd, kwargs = calls[0]
        self.assertEqual(cmd, ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'gateway-user@gateway.local', 'sudo -n python3 - familyroom ok'])
        self.assertEqual(kwargs['input'], tv_grid_key.REMOTE)
        self.assertIn('sent up once', out)

    def test_arguments_are_checked_before_anything_runs(self):
        for argv in (('bedroom', 'volume_up'), ('bedroom', 'KEY_UP', '--send'), ('Bed Room', 'up', '--send'), ('bedroom; reboot', 'up', '--send'), ('bedroom',)):
            status, _, _, calls = self.call(*argv)
            self.assertEqual(status, 2, argv)
            self.assertEqual(calls, [])

    def test_without_a_fleet_file_nothing_is_sent(self):
        status, _, err, calls = self.call('bedroom', 'up', '--send', '--fleet', '/nonexistent/fleet.json')
        self.assertEqual(status, 2)
        self.assertEqual(calls, [])
        self.assertIn('tv-grid-key:', err)


if __name__ == '__main__':
    unittest.main()
