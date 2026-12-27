import contextlib, importlib.util, io, json, subprocess, tempfile, unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('set_surface', Path(__file__).with_name('set-surface.py'))
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
NOW = {'version': 1, 'surface': 'kitchen', 'render': 'software', 'gateway': {'host': 'h.example', 'port': 9445, 'server_name': 's'}, 'features': ['tv', 'doorbell']}


class SetSurface(unittest.TestCase):
    def test_only_the_surface_and_features_change(self):
        new = tool.changed(NOW, 'seasonal', ['comms', 'doorbell'])
        self.assertEqual({k for k in NOW if NOW[k] != new[k]}, {'surface', 'features'})
        for surface, features in (('Seasonal', ['comms']), ('seasonal; ls', ['comms']), ('seasonal', []), ('seasonal', ['comms', 'comms']), ('seasonal', ['a b'])):
            with self.assertRaises(ValueError):
                tool.changed(NOW, surface, features)

    def test_the_stage_is_whole_and_the_manifest_is_one_the_tablet_takes(self):
        with tempfile.TemporaryDirectory() as b, tempfile.TemporaryDirectory() as d:
            (Path(b) / 'tablet').mkdir()
            (Path(b) / 'tablet/rupert-surface').write_text('x')
            (Path(b) / 'tablet/SHA256SUMS').write_text('old')
            tool.stage(b, tool.changed(NOW, 'seasonal', ['doorbell', 'comms']), Path(d))
            self.assertEqual(subprocess.run(['shasum', '-a', '256', '-c', '--quiet', 'SHA256SUMS'], cwd=d).returncode, 0)
            self.assertEqual(json.loads((Path(d) / 'unit.json').read_text())['surface'], 'seasonal')
            check = subprocess.run(['python3', tool.ROOT / 'runtime/appliance/unit.py', 'check', Path(d) / 'unit.json', '--surfaces', 'kitchen,seasonal', '--supported', 'comms,doorbell'], capture_output=True, text=True)
            self.assertEqual(check.returncode, 0, check.stdout + check.stderr)

    def test_the_installer_is_made_from_it(self):
        with tempfile.TemporaryDirectory() as b, tempfile.TemporaryDirectory() as d:
            (Path(b) / 'tablet').mkdir()
            for name in ('rupert-surface', 'set-unit.sh', 'surface-lib.sh', 'session.sh', 'unit.py'):
                (Path(b) / 'tablet' / name).write_text('x')
            made = tool.installer(b, tool.changed(NOW, 'seasonal', ['comms']), Path(d), 'seasonal-abc1234')
            self.assertEqual(made.returncode, 0)
            self.assertIn(b'set-unit.sh', made.stdout)

    def test_the_same_surface_again_is_said_and_installed_only_when_asked(self):
        sent, real = [], tool.tablet
        tool.tablet = lambda unit, script: (sent.append(script), (0, json.dumps(NOW)))[1]
        try:
            with tempfile.TemporaryDirectory() as d:
                b = Path(d) / 'bundle-abc1234'
                (b / 'tablet').mkdir(parents=True)
                for name in ('rupert-surface', 'set-unit.sh', 'surface-lib.sh', 'session.sh', 'unit.py'):
                    (b / 'tablet' / name).write_text('x')
                same = ['t', str(b), '--surface', 'kitchen', '--features', 'tv,doorbell']
                with contextlib.redirect_stdout(io.StringIO()) as said:
                    self.assertEqual(tool.main(same), 3)
                self.assertIn('Nothing was installed', said.getvalue())
                self.assertEqual(len(sent), 1)
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(tool.main(same + ['--app']), 0)
                self.assertEqual(len(sent), 3)
                self.assertIn(b'set-unit.sh', sent[2])
        finally:
            tool.tablet = real


if __name__ == '__main__':
    unittest.main()
