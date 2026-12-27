"""tools/ops/make-tvtext.py: the keyboard file from the discovered TVs, never printing an address."""
import contextlib, getpass, importlib.util, io, json, os, stat, tempfile, unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('make_tvtext', Path(__file__).resolve().parent / 'make-tvtext.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

TVS = {'found': 1, 'tvs': [{'model': 'UN43AB1000', 'host': '192.0.2.43'}, {'model': 'QN55C20D', 'host': '192.0.2.55'},
                           {'model': 'UN32E3300', 'host': '192.0.2.32'}]}
PAIRING = '/var/lib/rupert-gateway-familyroom-cache/tv-text-pairing.json'


class MakeTvText(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.tvs = self.home / 'tvs.json'
        self.tvs.write_text(json.dumps(TVS))

    def tearDown(self):
        self.tmp.cleanup()

    def run_tool(self, *words):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = tool.main(['--tvs', str(self.tvs), '--owner', getpass.getuser()] + list(words))
        return code, out.getvalue() + err.getvalue()

    def test_picks_the_tv_by_size_and_prints_no_address(self):
        target = self.home / 'tvtext.json'
        code, said = self.run_tool('--size', '55', '--pairing-file', PAIRING, str(target))
        self.assertEqual(code, 0, said)
        self.assertEqual(json.loads(target.read_text()), {'host': '192.0.2.55', 'pairing_file': PAIRING})
        self.assertEqual(stat.S_IMODE(os.stat(target).st_mode), 0o600)
        self.assertIn('QN55C20D', said)
        self.assertNotIn('192.0.2', said)

    def test_refuses_no_tv_two_tvs_or_a_pairing_file_elsewhere(self):
        target = self.home / 'tvtext.json'
        for words in (['--size', '65', '--pairing-file', PAIRING], ['--size', '55', '--pairing-file', '/etc/x.json'],
                      ['--size', '5', '--pairing-file', PAIRING]):
            code, said = self.run_tool(*words, str(target))
            self.assertEqual(code, 1, words)
            self.assertNotIn('192.0.2', said)
            self.assertFalse(target.exists())
        self.tvs.write_text(json.dumps({'tvs': TVS['tvs'] + [{'model': 'UN55GH4000', 'host': '192.0.2.56'}]}))
        code, said = self.run_tool('--size', '55', '--pairing-file', PAIRING, str(target))
        self.assertEqual(code, 1)
        self.assertIn('2 TVs of 55 inches', said)
        self.assertNotIn('192.0.2', said)


if __name__ == '__main__':
    unittest.main()
