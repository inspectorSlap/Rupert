"""make-homedata.py: the private file, its mode, and that the credential is never printed."""
import contextlib, getpass, importlib.util, io, json, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('make_homedata', ROOT / 'tools/ops/make-homedata.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
TOKEN = 'synthetic-token-' + 'x' * 30
URL = 'https://us-central1-example-house.cloudfunctions.net/house'


class MakeHomeData(unittest.TestCase):
    def run_tool(self, out, *args, token=TOKEN):
        path = list(sys.path)
        said = io.StringIO()
        try:
            with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
                code = tool.main(['--gateway', str(ROOT / 'gateway'), '--owner', getpass.getuser(), '--base-url', URL, *args, str(out)], io.StringIO(token + '\n'))
        finally:
            sys.path[:] = path
        self.assertNotIn(token, said.getvalue())
        return code

    def test_the_file_is_the_gateways_own_and_a_bad_one_is_never_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'homedata.json'
            for args, token in (((), 'short'), (('--base-url', 'https://example.com/house'), TOKEN), (('--owner', 'no-such-account'), TOKEN)):
                self.assertEqual(self.run_tool(out, *args, token=token), 1)
                self.assertEqual(list(Path(tmp).iterdir()), [])
            self.assertEqual(self.run_tool(out), 0)
            self.assertEqual(out.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(out.read_text()), {'base_url': URL, 'token': TOKEN})
            self.assertEqual(self.run_tool(Path(tmp) / 'groceries.json', '--channel', 'groceries'), 0)
            self.assertEqual(self.run_tool(Path(tmp) / 'home.json', '--channel', 'recipes'), 0)


if __name__ == '__main__':
    unittest.main()
