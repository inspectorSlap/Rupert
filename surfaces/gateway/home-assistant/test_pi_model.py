"""Every script that checks which Pi it is on takes the Pi 3 and a Pi 5, and nothing else."""
import subprocess
import tempfile
import unittest
from pathlib import Path

import start_on_boot

ROOT = Path(__file__).resolve().parents[1]
TAKEN = ('Raspberry Pi 3 Model B Rev 1.2', 'Raspberry Pi 5 Model B Rev 1.0', 'Raspberry Pi 5 Model B Rev 1.1')
REFUSED = ('', 'Raspberry Pi 4 Model B Rev 1.5', 'Raspberry Pi 3 Model B Plus Rev 1.3', 'Raspberry Pi 5 Model B Rev 1.10',
           'Raspberry Pi 5 Model B Rev 1.x', 'Raspberry Pi 500 Rev 1.0', 'x Raspberry Pi 5 Model B Rev 1.0')


class Model(unittest.TestCase):
    def test_the_boot_starter(self):
        for model in TAKEN:
            self.assertTrue(start_on_boot.known_model(model.encode() + b'\0'), model)
        for model in REFUSED:
            self.assertFalse(start_on_boot.known_model(model.encode() + b'\0'), model)

    def test_every_installer(self):
        lines = {}
        for path in ROOT.rglob('*.sh'):
            if not path.name.startswith('test_'):
                found = [l for l in path.read_text().splitlines() if '/proc/device-tree/model' in l]
                if found:
                    self.assertEqual(len(found), 1, path)
                    lines.setdefault(found[0], []).append(path.name)
        self.assertEqual(len(lines), 1, lines)          # one check, the same everywhere
        (line, names), = lines.items()
        self.assertIn('refresh_gateway.sh', names)
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / 'model'
            script = 'set -eu\n' + line.replace('/proc/device-tree/model', str(file))
            for models, status in ((TAKEN, 0), (REFUSED, 1)):
                for model in models:
                    file.write_bytes(model.encode() + b'\0')
                    done = subprocess.run(['sh', '-c', script], capture_output=True)
                    self.assertEqual(done.returncode, status, model)


if __name__ == '__main__':
    unittest.main()
