"""Tests for make-stdin-installer.py. The generated script runs locally against fakes only.

    python3 -m unittest discover -s tools/ops -p 'test_*.py'
"""
import base64
import hashlib
import importlib.util
import os
import re
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('installer', HERE / 'make-stdin-installer.py')
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)

HAVE_TOOLS = all(shutil.which(t) for t in ('sha256sum', 'base64', 'cmp'))


def make_bundle(root, upgrader_body='#!/bin/sh\nexit 0\n'):
    stage = Path(root) / 'bundle' / 'tablet'
    stage.mkdir(parents=True)
    files = {
        'rupert-surface': b'\x7fELF new runtime\n',
        'session.sh': b'#!/bin/sh\necho session\n',
        'upgrade-bedroom-runtime.sh': upgrader_body.encode(),
        'upgrade-bedroom-room.sh': b'#!/bin/sh\nexit 0\n',
        'upgrade-bedroom-tv.sh': b'#!/bin/sh\nexit 0\n',
    }
    lines = []
    for name, data in files.items():
        (stage / name).write_bytes(data)
        lines.append(f'{hashlib.sha256(data).hexdigest()}  {name}')
    (stage / 'SHA256SUMS').write_text('\n'.join(lines) + '\n')
    return stage.parent, files


def embedded(script):
    """name -> bytes for every base64 heredoc in a generated script."""
    found = {}
    for name, body in re.findall(r"base64 -d > '([^']+)' <<'B64'\n(.*?)B64", script, re.S):
        found[name] = base64.decodebytes(body.encode())
    return found


class Build(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.bundle, self.files = make_bundle(self.dir)

    def test_every_staged_file_travels_byte_for_byte(self):
        script = installer.build(self.bundle / 'tablet', 'runtime', '4cb19ca')
        found = embedded(script)
        self.assertEqual(set(found), set(self.files) | {'SHA256SUMS'})
        for name, data in self.files.items():
            self.assertEqual(found[name], data, name)
        self.assertIn("upgrade-bedroom-runtime.sh\" \"$d\" '4cb19ca'", script)
        self.assertIn('systemctl disable --now rupert-bedroom-runtime-4cb19ca-rollback.timer', script)
        self.assertIn('systemd-inhibit --what=sleep', script)
        subprocess.run(['sh', '-n'], input=script, text=True, check=True)

    def test_a_stage_with_the_room_neutral_name_runs_it(self):
        # Bundles since 2026-12-10 carry upgrade-runtime.sh and the old name as its wrapper;
        # the new name runs, the rollback unit keeps its name. A stage with only the old name
        # (the test above) still runs that.
        stage = self.bundle / 'tablet'
        data = b'#!/bin/sh\nexit 0\n'
        (stage / 'upgrade-runtime.sh').write_bytes(data)
        with open(stage / 'SHA256SUMS', 'a') as f:
            f.write(f'{hashlib.sha256(data).hexdigest()}  upgrade-runtime.sh\n')
        script = installer.build(stage, 'runtime', '4cb19ca')
        self.assertIn("sh \"$d/upgrade-runtime.sh\" \"$d\" '4cb19ca'", script)
        self.assertNotIn('sh "$d/upgrade-bedroom-runtime.sh"', script)
        self.assertIn('systemctl disable --now rupert-bedroom-runtime-4cb19ca-rollback.timer', script)

    def test_unit_migrate_and_switch(self):
        stage = self.dir / 'unit'
        stage.mkdir()
        lines = []
        for name in installer.UNIT_FILES:
            data = f'# {name}\n'.encode()
            (stage / name).write_bytes(data)
            lines.append(f'{hashlib.sha256(data).hexdigest()}  {name}')
        (stage / 'SHA256SUMS').write_text('\n'.join(lines) + '\n')
        script = installer.build(stage, 'unit', 'migrate-1210')
        self.assertIn("set-unit.sh\" \"$d\" 'migrate-1210' > ", script)
        self.assertIn('session=new', script)
        self.assertIn('systemctl disable --now rupert-surface-unit-migrate-1210-rollback.timer', script)
        with self.assertRaises(installer.BundleError):                      # no rooms/kitchen.json yet
            installer.build(stage, 'unit', 'sw', switch='kitchen')
        (stage / 'rooms').mkdir()
        room = b'{"surface": "kitchen"}\n'
        (stage / 'rooms' / 'kitchen.json').write_bytes(room)
        lines.append(f'{hashlib.sha256(room).hexdigest()}  rooms/kitchen.json')
        (stage / 'SHA256SUMS').write_text('\n'.join(lines) + '\n')
        script = installer.build(stage, 'unit', 'sw', switch='kitchen')
        self.assertIn("'sw' '--switch' 'kitchen'", script)
        self.assertEqual(embedded(script)['rooms/kitchen.json'], room)
        self.assertIn("mkdir -p -m700 'rooms'", script)
        subprocess.run(['sh', '-n'], input=script, text=True, check=True)
        with self.assertRaises(installer.BundleError):
            installer.build(stage, 'unit', 'sw', switch='Kitchen;rm')
        with self.assertRaises(installer.BundleError):
            installer.build(self.bundle / 'tablet', 'runtime', 'abc', switch='kitchen')
        (stage / 'unit.py').unlink()
        with self.assertRaises((installer.BundleError, OSError)):
            installer.build(stage, 'unit', 'x')

    def test_room_and_tv_take_a_mode(self):
        script = installer.build(self.bundle / 'tablet', 'tv', 'abc', mode='dormant')
        self.assertIn("upgrade-bedroom-tv.sh\" \"$d\" 'dormant'", script)
        self.assertIn('rupert-bedroom-tv-rollback.timer', script)
        with self.assertRaises(installer.BundleError):
            installer.build(self.bundle / 'tablet', 'room', 'abc')
        with self.assertRaises(installer.BundleError):
            installer.build(self.bundle / 'tablet', 'runtime', 'abc', mode='enabled')

    def test_refusals(self):
        for label in ('', 'A1', '-a', 'a-', 'a b', 'x' * 25, "a'b"):
            with self.assertRaises(installer.BundleError, msg=label):
                installer.build(self.bundle / 'tablet', 'runtime', label)
        with self.assertRaises(installer.BundleError):
            installer.build(self.bundle / 'tablet', 'pack', 'abc')
        with self.assertRaises(installer.BundleError):
            installer.build(self.bundle / 'tablet', 'runtime', 'abc', stage_dir='/tmp/a b')
        (self.bundle / 'tablet' / 'session.sh').write_text('changed\n')
        with self.assertRaises(installer.BundleError):
            installer.build(self.bundle / 'tablet', 'runtime', 'abc')

    def test_an_upgrader_missing_from_the_stage_is_refused(self):
        sums = self.bundle / 'tablet' / 'SHA256SUMS'
        sums.write_text(''.join(l + '\n' for l in sums.read_text().splitlines()
                                if not l.endswith('upgrade-bedroom-tv.sh')))
        with self.assertRaises(installer.BundleError):
            installer.build(self.bundle / 'tablet', 'tv', 'abc', mode='enabled')

    def test_command_line(self):
        out = self.dir / 'install.sh'
        result = subprocess.run([str(HERE / 'make-stdin-installer.py'), str(self.bundle),
                                 '--upgrader', 'runtime', '--label', 'abc', '--out', str(out)],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('stage-ok=yes', out.read_text())
        result = subprocess.run([str(HERE / 'make-stdin-installer.py'), str(self.dir / 'none'),
                                 '--upgrader', 'runtime', '--label', 'abc'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)


@unittest.skipUnless(HAVE_TOOLS, 'needs sha256sum, base64 and cmp')
class RunLocally(unittest.TestCase):
    """Run the generated script with sh, its system paths moved into a temporary directory and
    systemd-inhibit, systemctl, journalctl, id and cut replaced by fakes."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.opt = self.dir / 'opt'
        self.run_dir = self.dir / 'run'
        self.opt.mkdir()
        self.run_dir.mkdir()
        (self.run_dir / 'heartbeat.json').write_text('x,1\n')
        upgrader = f'#!/bin/sh\ncp "$1/rupert-surface" "{self.opt}/rupert-surface"\n'
        self.bundle, _ = make_bundle(self.dir, upgrader)
        bin_dir = self.dir / 'bin'
        bin_dir.mkdir()
        fakes = {
            'systemd-inhibit': 'while [ "${1#--}" != "$1" ]; do shift; done; exec "$@"',
            'systemctl': f'echo "$@" >> "{self.dir}/systemctl.log"',
            'journalctl': f'cat "{self.dir}/journal" 2>/dev/null; true',
            'id': 'echo 0',
            'cut': f'n=$(cat "{self.dir}/beat" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "{self.dir}/beat"; echo $n',
        }
        for name, body in fakes.items():
            path = bin_dir / name
            path.write_text('#!/bin/sh\n' + body + '\n')
            path.chmod(path.stat().st_mode | stat.S_IEXEC)
        self.env = dict(os.environ, PATH=f'{bin_dir}:{os.environ["PATH"]}')

    def generate(self, **kw):
        script = installer.build(self.bundle / 'tablet', 'runtime', 'abc',
                                 stage_dir=str(self.dir / 'stage'), **kw)
        return (script.replace('/opt/rupert-surface/', f'{self.opt}/')
                      .replace('/run/rupert-surface/', f'{self.run_dir}/')
                      .replace('sleep 30', 'true').replace('sleep 6', 'true'))

    def run_script(self, script):
        return subprocess.run(['sh'], input=script, capture_output=True, text=True, env=self.env)

    def test_stage_only_stages_and_checks(self):
        result = self.run_script(self.generate(stage_only=True))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('stage-ok=yes', result.stdout)
        self.assertTrue((self.dir / 'stage' / 'rupert-surface').is_file())
        self.assertFalse((self.opt / 'rupert-surface').exists())

    def test_a_corrupted_file_stops_before_anything_runs(self):
        script = self.generate()
        name = 'session.sh'
        good = base64.encodebytes(b'#!/bin/sh\necho session\n').decode()
        bad = base64.encodebytes(b'#!/bin/sh\necho tampered\n').decode()
        self.assertIn(good, script)
        result = self.run_script(script.replace(good, bad))
        self.assertEqual(result.returncode, 1)
        self.assertIn('stage-ok=NO', result.stdout)
        self.assertFalse((self.opt / 'rupert-surface').exists(), name)
        self.assertFalse((self.dir / 'stage').exists())

    def test_checks_pass_and_the_rollback_is_disarmed(self):
        result = self.run_script(self.generate())
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for line in ('stage-ok=yes', 'upgrade=ok', 'binary=new', 'qml-warnings=0', 'accepted'):
            self.assertIn(line, result.stdout)
        self.assertEqual((self.dir / 'systemctl.log').read_text(),
                         'disable --now rupert-bedroom-runtime-abc-rollback.timer\n')
        self.assertFalse((self.dir / 'stage').exists())

    def test_a_qml_warning_leaves_the_rollback_armed(self):
        (self.dir / 'journal').write_text('qml: TypeError: x is undefined\n')
        result = self.run_script(self.generate())
        self.assertEqual(result.returncode, 1)
        self.assertIn('NOT accepted', result.stdout)
        self.assertFalse((self.dir / 'systemctl.log').exists())


if __name__ == '__main__':
    unittest.main()
