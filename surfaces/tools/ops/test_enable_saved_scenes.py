"""tools/ops/enable-saved-scenes.py: saved scenes on in a room file, checked by the gateway's code, with its undo."""
import contextlib
import importlib.util
import io
import json
import pathlib
import shutil
import tempfile
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('enable_saved_scenes', ROOT / 'tools/ops/enable-saved-scenes.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

KITCHEN = {'version': 1, 'room': 'kitchen', 'state': '/var/lib/rupert-gateway-kitchen-cache',
           'capabilities': {'room-lights': {'config': 'lights.json', 'file': 'room-lights.json'}}}


class Tool(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.here = pathlib.Path(self.dir.name)
        shutil.copy(ROOT / 'gateway/examples/kitchen-room-lights.json', self.here / 'room-lights.json')
        (self.here / 'lights.json').write_text('{}')
        self.file = self.here / 'room.json'

    def tearDown(self):
        self.dir.cleanup()

    def run_tool(self, *words):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return tool.main([*words, '--gateway', str(ROOT / 'gateway'), str(self.file)])

    def test_a_gateway_that_does_not_read_the_file_is_refused(self):
        self.here = self.here / 'rupert-gateway-kitchen'
        self.here.mkdir()
        self.file = self.here / 'room.json'
        self.file.write_text(json.dumps(KITCHEN))
        with mock.patch.object(tool.subprocess, 'run', return_value=mock.Mock(stdout='argv[]=python3 server.py --room-lights x --port 1')):
            self.assertEqual(self.run_tool(), 1)
        self.assertEqual(json.loads(self.file.read_text()), KITCHEN)
        with mock.patch.object(tool.subprocess, 'run', return_value=mock.Mock(stdout='argv[]=python3 server.py --room /etc/x/room.json')):
            self.assertIsNone(tool.runs_on_options(str(self.file)))

    def test_on_kept_and_undone(self):
        self.file.write_text(json.dumps(KITCHEN))
        self.assertEqual(self.run_tool(), 0)
        self.assertIs(json.loads(self.file.read_text())['capabilities']['room-lights']['saved_scenes'], True)
        self.assertEqual(json.loads((self.here / 'room.json.before-saved-scenes').read_text()), KITCHEN)
        self.assertEqual(self.run_tool(), 0)                                # already on: nothing changes
        self.assertEqual(self.run_tool('--undo'), 0)
        self.assertEqual(json.loads(self.file.read_text()), KITCHEN)
        self.assertFalse((self.here / 'room.json.before-saved-scenes').exists())

    def test_what_does_not_fit_changes_nothing(self):
        groups = {'version': 1, 'room': 'bedroom', 'state': '/var/lib/rupert-gateway-bedroom-cache',
                  'capabilities': {'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'bedroom'}}}
        for doc in (groups, dict(KITCHEN, capabilities={'room-lights': {'config': 'lights.json', 'file': 'missing.json'}})):
            self.file.write_text(json.dumps(doc))
            self.assertEqual(self.run_tool(), 1)
            self.assertEqual(json.loads(self.file.read_text()), doc)
            self.assertEqual(sorted(p.name for p in self.here.iterdir()), ['lights.json', 'room-lights.json', 'room.json'])


if __name__ == '__main__':
    unittest.main()
