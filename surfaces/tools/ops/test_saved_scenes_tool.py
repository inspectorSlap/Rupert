"""tools/ops/saved-scenes.py: list, history and restore on a room's saved scenes, with the gateway's own store."""
import contextlib
import importlib.util
import io
import json
import pathlib
import sys
import tempfile
import unittest
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('saved_scenes_tool', ROOT / 'tools/ops/saved-scenes.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
sys.path.insert(0, str(ROOT / 'gateway'))
import saved_scenes  # noqa: E402


class Tool(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = str(pathlib.Path(self.dir.name) / 'saved-scenes.json')
        self.store = saved_scenes.SavedScenes(self.path)
        for level in (30, 40, 50):
            self.assertEqual(self.store.save(str(uuid.uuid4()), 'dinner', {'kitchen': {'level': level}}), 'saved')

    def tearDown(self):
        self.dir.cleanup()

    def run_tool(self, *words):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = tool.main([self.path, *words, '--gateway', str(ROOT / 'gateway')])
        return code, out.getvalue()

    def test_list_and_history(self):
        code, out = self.run_tool('list')
        self.assertEqual(code, 0)
        self.assertIn('dinner', out); self.assertIn('v3', out)
        code, out = self.run_tool('history', 'dinner')
        self.assertEqual([json.loads(l)['lights'] for l in out.splitlines()], [{'kitchen': {'level': v}} for v in (30, 40, 50)])

    def test_restore_an_earlier_version_and_the_room_files_own(self):
        self.assertEqual(self.run_tool('restore', 'dinner', '1'), (0, 'saved\n'))
        self.assertEqual(self.store.latest()['dinner']['lights'], {'kitchen': {'level': 30}})
        self.assertEqual(self.store.latest()['dinner']['how'], 'restored')
        self.assertEqual(self.run_tool('restore', 'dinner', '0'), (0, 'saved\n'))
        self.assertIsNone(self.store.latest()['dinner']['lights'])
        self.assertEqual(self.run_tool('restore', 'dinner', '99'), (1, 'refused\n'))


if __name__ == '__main__':
    unittest.main()
