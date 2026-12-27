"""tools/ops/make-tvtitles.py: the titles file from the discovered TVs and the helper key on
standard input, never printing an address or the key; and the gateway takes what it writes."""
import contextlib, getpass, importlib.util, io, json, os, stat, sys, tempfile, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('make_tvtitles', HERE / 'make-tvtitles.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
sys.path.insert(0, str(HERE.parent.parent / 'gateway'))

TVS = {'found': 1, 'tvs': [{'model': 'UN43AB1000', 'host': '192.0.2.43'}, {'model': 'QN55C20D', 'host': '192.0.2.55'},
                           {'model': 'UN32E3300', 'host': '192.0.2.32'}]}
KEY = '5a' * 32
SERVICES = 'app_netflix,app_hulu,app_hbo,app_disney,app_prime,app_plex,app_youtube'


class MakeTvTitles(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.tvs = self.home / 'tvs.json'
        self.tvs.write_text(json.dumps(TVS))
        self.target = self.home / 'tvtitles.json'

    def tearDown(self):
        self.tmp.cleanup()

    def run_tool(self, *words, key=KEY + '\n', **change):
        options = dict({'--size': '43', '--family': 'samsung-tizen-2024', '--port': '9451', '--services': SERVICES, '--source': 'sample'}, **change)
        argv = ['--tvs', str(self.tvs), '--owner', getpass.getuser()]
        for name, value in options.items():
            if value is not None:
                argv += [name, value]
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = tool.main(argv + list(words) + [str(self.target)], stdin=io.StringIO(key))
        return code, out.getvalue() + err.getvalue()

    def test_the_file_the_gateway_takes_and_nothing_private_printed(self):
        code, said = self.run_tool()
        self.assertEqual(code, 0, said)
        written = json.loads(self.target.read_text())
        self.assertEqual(written, {'host': '192.0.2.43', 'family': 'samsung-tizen-2024', 'helper': {'key': KEY, 'port': 9451},
                                   'services': SERVICES.split(','), 'catalogue': {'source': 'sample', 'country': 'US'}})
        self.assertEqual(stat.S_IMODE(os.stat(self.target).st_mode), 0o600)
        self.assertIn('UN43AB1000', said)
        for secret in ('192.0.2', KEY, KEY[:16]):
            self.assertNotIn(secret, said)
        # The gateway's own reader takes it, and its family is one the launch table names.
        import tv_launch, tv_titles
        config = tv_titles.parse_config(written)
        self.assertEqual(config['key'], bytes.fromhex(KEY))
        self.assertIn(config['family'], tv_launch.load().families)

    def test_with_the_households_plex_account_file(self):
        code, said = self.run_tool(**{'--plex': '/etc/rupert-gateway/plex.json'})
        self.assertEqual(code, 0, said)
        self.assertEqual(json.loads(self.target.read_text())['catalogue'], {'source': 'sample', 'country': 'US', 'plex': '/etc/rupert-gateway/plex.json'})

    def test_only_the_library_servers(self):
        code, said = self.run_tool(**{'--source': 'none', '--plex': '/etc/rupert-gateway/plex.json'})
        self.assertEqual(code, 0, said)
        self.assertEqual(json.loads(self.target.read_text())['catalogue'], {'plex': '/etc/rupert-gateway/plex.json'})

    def test_what_is_refused_writes_nothing_and_shows_nothing_private(self):
        cases = [({'--size': '65'}, KEY), ({'--size': '4'}, KEY), ({'--port': '8080'}, KEY), ({'--port': '9460'}, KEY),
                 ({'--services': 'netflix'}, KEY), ({'--services': 'app_netflix,app_netflix'}, KEY), ({'--services': ''}, KEY),
                 ({'--family': 'Samsung 2024'}, KEY), ({'--plex': '/home/someone/plex.json'}, KEY), ({'--plex': 'plex.json'}, KEY), ({'--source': 'none'}, KEY), ({'--source': 'A name'}, KEY),
                 ({}, ''), ({}, 'not a key'), ({}, KEY[:-2]), ({}, KEY.upper()), ({}, KEY + KEY)]
        for change, key in cases:
            code, said = self.run_tool(key=key, **change)
            self.assertEqual(code, 1, (change, key))
            self.assertFalse(self.target.exists(), change)
            self.assertFalse(Path(str(self.target) + '.new').exists(), change)
            for secret in ('192.0.2', KEY[:16]):
                self.assertNotIn(secret, said)

    def test_two_tvs_of_one_size(self):
        self.tvs.write_text(json.dumps({'tvs': TVS['tvs'] + [{'model': 'UN43JK5000', 'host': '192.0.2.44'}]}))
        code, said = self.run_tool()
        self.assertEqual(code, 1)
        self.assertIn('2 TVs of 43 inches', said)
        self.assertNotIn('192.0.2', said)


if __name__ == '__main__':
    unittest.main()
