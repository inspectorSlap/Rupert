import contextlib, importlib.util, io, json, shutil, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('add_room_scene', ROOT / 'tools/ops/add-room-scene.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


class AddRoomScene(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.file = self.dir / 'room-lights.json'
        doc = json.loads((ROOT / 'gateway/examples/kitchen-room-lights.json').read_text())
        doc['scenes'] = doc['scenes'][:4]
        self.file.write_text(json.dumps(doc))
        self.before = self.file.read_text()

    def run_tool(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = tool.main([*args, '--gateway', str(ROOT / 'gateway'), str(self.file)])
        return code, out.getvalue() + err.getvalue()

    def test_every_light_gets_the_level_and_the_old_file_is_kept(self):
        code, said = self.run_tool('--id', 'full_on', '--label', 'Full on', '--level', '100', '--tone', 'warm', '--mode', 'bright')
        self.assertEqual(code, 0, said)
        scene = json.loads(self.file.read_text())['scenes'][-1]
        example = json.loads((ROOT / 'gateway/examples/kitchen-room-lights.json').read_text())['scenes'][-1]
        self.assertEqual(scene, example)
        self.assertEqual((self.dir / 'room-lights.json.before-full_on').read_text(), self.before)
        # Again: refused, and nothing changes.
        now = self.file.read_text()
        self.assertEqual(self.run_tool('--id', 'full_on', '--label', 'Full on', '--level', '100', '--mode', 'bright')[0], 1)
        self.assertEqual(self.file.read_text(), now)

    def test_what_the_gateway_would_not_take_changes_nothing(self):
        for args in (('--id', 'full_on', '--label', 'Full on', '--level', '100'),                      # the ceiling has modes
                     ('--id', 'full_on', '--label', 'Full on', '--level', '101', '--mode', 'bright'),
                     ('--id', 'room', '--label', '', '--level', '100', '--mode', 'bright')):
            code, said = self.run_tool(*args)
            self.assertEqual(code, 1, args); self.assertIn('nothing changed', said)
            self.assertEqual(self.file.read_text(), self.before)
            self.assertEqual([p.name for p in self.dir.iterdir()], ['room-lights.json'])


if __name__ == '__main__':
    unittest.main()
