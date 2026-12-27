"""Every fix listed for the SM-T380 fleet is in the unit image script.

    python3 -m unittest discover -s hardware/sm-t380/fixes -p 'test_*.py'

A change made live on a running unit goes into fixes.json, its file into this directory, and
its installation into hardware/sm-t380/image/make_unit_image.sh. This test fails when the
image script does not install a listed fix, installs a different file, or pins another hash.
"""
import hashlib
import io
import json
import re
import shlex
import subprocess
import tempfile
import types
import unittest
import unittest.mock
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
IMAGE_SCRIPT = REPO / 'hardware/sm-t380/image/make_unit_image.sh'


def load_fixes():
    data = json.loads((HERE / 'fixes.json').read_text())
    assert data['format'] == 'rupert-fleet-fixes/1'
    return data['fixes']


def missing(script, fixes, directory=HERE):
    """What the image script lacks, one line per problem."""
    problems = []
    variables = dict(re.findall(r'(?m)^([A-Z_]+)=(\S+)$', script))
    for fix in fixes:
        name, path = fix['file'], fix['installed_path']
        digest = hashlib.sha256((directory / name).read_bytes()).hexdigest()
        if path not in script and path not in variables.values():
            problems.append(f'{fix["id"]}: {path} is not in the image script')
            continue
        installs = [line for line in script.splitlines()
                    if re.match(r'\s*install\b', line) and f'"$FIXES/{name}"' in line]
        targets = [v for v, value in variables.items() if value == path]
        if not any(path in line or any(f'${t}' in line for t in targets) for line in installs):
            problems.append(f'{fix["id"]}: the image script does not install $FIXES/{name} to {path}')
        if not re.search(rf'sha "\$FIXES/{re.escape(name)}"\)" = {digest}\b', script):
            problems.append(f'{fix["id"]}: the image script does not pin {name} at {digest[:12]}')
        if f'-m{fix["mode"]}' not in ' '.join(installs):
            problems.append(f'{fix["id"]}: not installed with mode {fix["mode"]}')
    return problems


class FixesInImage(unittest.TestCase):
    def setUp(self):
        self.fixes = load_fixes()
        self.script = IMAGE_SCRIPT.read_text()

    def test_every_listed_fix_is_in_the_image_script(self):
        self.assertTrue(self.fixes)
        self.assertEqual(missing(self.script, self.fixes), [])

    def test_the_check_notices_a_dropped_fix(self):
        for fix in self.fixes:
            dropped = '\n'.join(line for line in self.script.splitlines()
                                if fix['file'] not in line and fix['installed_path'] not in line)
            self.assertTrue(missing(dropped, [fix]), fix['id'])
            changed = self.script.replace(
                hashlib.sha256((HERE / fix['file']).read_bytes()).hexdigest(), '0' * 64)
            self.assertTrue(missing(changed, [fix]), fix['id'])

    def test_each_fix_has_its_file_record_and_matching_live_script(self):
        for fix in self.fixes:
            content = (HERE / fix['file']).read_text()
            if (REPO / 'docs/qualification').is_dir():       # the records are not in every copy
                self.assertTrue((REPO / fix['record']).is_file(), fix['record'])
            if fix.get('live_script'):
                live = (HERE / fix['live_script']).read_text()
                self.assertIn(fix['installed_path'], live)
                inline = re.search(r"<<'CONF'\n(.*?)^CONF$", live, re.S | re.M)
                self.assertIsNotNone(inline, fix['live_script'])
                self.assertEqual(inline.group(1), content, f'{fix["live_script"]} writes other bytes')

    def test_wifi_powersave_dropin_is_the_reviewed_text(self):
        text = (HERE / '60-rupert-wifi-powersave.conf').read_text()
        self.assertIn('[connection-rupert-wifi-powersave]\nmatch-device=interface-name:wlan0\n'
                      'wifi.powersave=2\n', text)
        record = REPO / 'docs/qualification/sm-t380-wifi-beacon-loss.md'
        if not record.is_file():
            self.skipTest('the qualification records are not in this copy')
        self.assertIn(text, record.read_text().replace('```\n', ''))

    def test_the_screen_is_put_back_to_text_and_automatic_switching(self):
        # The one line, taken apart as systemd does, and run with stand-ins for the console.
        line = next(l for l in (HERE / '10-rupert-release-screen.conf').read_text().splitlines() if l.startswith('ExecStartPre='))
        command = line.split('=', 1)[1]
        self.assertTrue(command.startswith('-'), 'a failure must not keep greetd from starting')
        self.assertNotIn('%', command)              # systemd's own sign
        program, flag, code = shlex.split(command[1:])
        self.assertEqual((program, flag), ('/usr/bin/python3', '-c'))
        asked, opened = [], []
        console = types.SimpleNamespace(open=lambda name, how: opened.append(name) or 7, O_RDWR=2, O_NOCTTY=256)
        control = types.SimpleNamespace(ioctl=lambda f, request, value: asked.append((f, request, value)))
        with unittest.mock.patch.dict('sys.modules', {'os': console, 'fcntl': control}):
            exec(code, {'open': lambda name: io.StringIO('tty1\n')})
        self.assertEqual(opened, ['/dev/tty1'])
        self.assertEqual(asked, [(7, 0x4B3A, 0), (7, 0x5602, bytes(8))])     # KDSETMODE KD_TEXT, VT_SETMODE VT_AUTO

    def test_scripts_parse(self):
        for script in (IMAGE_SCRIPT, HERE / 'wifi-powersave-off.sh'):
            subprocess.run(['sh', '-n', str(script)], check=True)

    def test_the_image_refuses_a_stage_whose_session_does_not_hold_the_orientation(self):
        # The image script's own grep, run on today's session.sh (accepted) and on the one
        # before 2026-12-10 (refused): unit C started in landscape with that one.
        line = next(l for l in self.script.splitlines() if 'does not hold the panel' in l)
        check = line.split(' || ')[0].replace('"$STAGE/session.sh"', '"$1"')
        session = REPO / 'runtime/appliance/session.sh'
        self.assertEqual(subprocess.run(['sh', '-c', check, 'sh', str(session)]).returncode, 0)
        old = session.read_text().replace("'drm-panel-orientation = false'", '')
        with tempfile.NamedTemporaryFile('w', suffix='.sh') as f:
            f.write(old); f.flush()
            self.assertEqual(subprocess.run(['sh', '-c', check, 'sh', f.name]).returncode, 1)

    def test_the_image_readme_mounts_the_fixes(self):
        readme = (REPO / 'hardware/sm-t380/image/README.md').read_text()
        self.assertIn('hardware/sm-t380/fixes:/fixes:ro', readme)
        self.assertIn('/fixes ', self.script)


if __name__ == '__main__':
    unittest.main()
