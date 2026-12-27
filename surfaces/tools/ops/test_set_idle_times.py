import json, os, stat, subprocess, tempfile, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
CODE = HERE.parents[1] / 'runtime/appliance'
BEFORE = {'dim_seconds': 120, 'off_seconds': 300, 'battery_suspend_seconds': 600, 'dim_percent': 25}


class SetIdleTimes(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory(); self.addCleanup(self.dir.cleanup)
        self.root = Path(self.dir.name); self.file = self.root / 'power.json'; self.file.write_text(json.dumps(BEFORE))
        (self.root / 'bin').mkdir()
        # install without the owner, a service that may be told to fail, no waiting.
        for name, body in {'install': 'while [ $# -gt 2 ]; do shift; done; cp "$1" "$2"',
                           'systemctl': f'echo "$*" >> {self.root}/calls; case "$1" in is-active) ! grep -q "$(cat {self.root}/bad 2>/dev/null || echo none)" {self.file} ;; esac',
                           'sleep': ':'}.items():
            p = self.root / 'bin' / name; p.write_text('#!/bin/sh\n' + body + '\n'); p.chmod(p.stat().st_mode | stat.S_IEXEC)

    def run_it(self, **env):
        r = subprocess.run(['sh', str(HERE / 'set-idle-times.sh')], capture_output=True, text=True,
                           env={**os.environ, 'PATH': f"{self.root}/bin:{os.environ['PATH']}", 'POWER_JSON': str(self.file), 'POWER_CODE': str(CODE), **env})
        return r.returncode, r.stdout, json.loads(self.file.read_text())

    def test_sets_both_and_undoes_to_the_first(self):
        code, said, now = self.run_it(OFF='1800', SLEEP='2100')
        self.assertEqual((code, now), (0, {**BEFORE, 'off_seconds': 1800, 'battery_suspend_seconds': 2100}), said)
        self.run_it(OFF='900', SLEEP='1200')
        code, said, now = self.run_it(UNDO='1')
        self.assertEqual((code, now), (0, BEFORE), said)
        self.assertEqual(self.run_it(UNDO='1')[0], 1)
        self.assertEqual([p.name for p in self.root.glob('power.json*')], ['power.json'])

    def test_times_the_service_refuses_change_nothing(self):
        for off, sleep in (('60', '600'), ('1800', '1200'), ('5000', '6000'), ('1800', '9000'), ('x', '1')):
            code, said, now = self.run_it(OFF=off, SLEEP=sleep)
            self.assertEqual((code != 0, now), (True, BEFORE), said)
        self.assertFalse((self.root / 'calls').exists())

    def test_a_service_that_does_not_run_gets_the_old_times_back(self):
        (self.root / 'bad').write_text('1800')
        code, said, now = self.run_it(OFF='1800', SLEEP='2100')
        self.assertEqual((code, now), (1, BEFORE), said)
        self.assertIn('old times are back', said)


if __name__ == '__main__':
    unittest.main()
