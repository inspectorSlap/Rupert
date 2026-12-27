"""Safety/failure checks for the detached qualification harness; no device I/O."""
import json
import subprocess
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
import endurance


class EnduranceFailureTests(unittest.TestCase):
    def run_failure(self, *, battery=80, temperature=35, reject=False):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            root = Path(tmp)
            (root / 'model').write_bytes(b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\0')
            (root / 'counter').write_text('0')
            clock = [0.0]
            calls = []

            def path(value):
                if value == '/proc/device-tree/model':
                    return root / 'model'
                if value.startswith('/sys/power/suspend_stats/'):
                    return root / 'counter'
                raise AssertionError('Unexpected device read: ' + value)

            def sample(start):
                clock[0] += 121
                return dict(kind='sample', pid=17, max_c=temperature,
                            battery_percent=battery, heartbeat_age_s=1)

            def run(argv, **kwargs):
                calls.append(argv)
                if argv == ['systemctl', '--check-inhibitors=yes', 'suspend']:
                    self.assertTrue(reject)
                    return subprocess.CompletedProcess(argv, 1, b'', b'inhibited by session')
                return subprocess.CompletedProcess(argv, 0, b'', b'')

            stack.enter_context(patch.object(endurance, 'ROOT', root))
            stack.enter_context(patch.object(endurance, 'Path', path))
            stack.enter_context(patch.object(endurance, 'boot', lambda: clock[0]))
            stack.enter_context(patch.object(endurance.time, 'monotonic', lambda: clock[0]))
            stack.enter_context(patch.object(endurance.time, 'sleep', side_effect=AssertionError('Must not wait after failure')))
            stack.enter_context(patch.object(endurance, 'sample', sample))
            stack.enter_context(patch.object(endurance.subprocess, 'run', run))
            stack.enter_context(patch.object(endurance.signal, 'signal'))
            stack.enter_context(patch.object(endurance.os, 'umask'))
            stack.enter_context(patch('sys.argv', ['endurance.py', '--duration', '600', '--cycle', '120', '--name', 'failure-test']))
            with self.assertRaises(RuntimeError):
                endurance.main()
            rows = [json.loads(line) for line in (root / 'failure-test.jsonl').read_text().splitlines()]
            self.assertEqual(rows[-1]['status'], 'failed')
            self.assertEqual(rows[-1]['cycles'], 0)
            self.assertEqual(calls[-1], ['rtcwake', '-m', 'disable'])
            return rows, calls

    def test_rejected_suspend_records_reason_and_clears_alarm_without_waiting(self):
        rows, _ = self.run_failure(reject=True)
        rejected = next(row for row in rows if row['kind'] == 'suspend_rejected')
        self.assertEqual(rejected['returncode'], 1)
        self.assertEqual(rejected['stderr'], 'inhibited by session')

    def test_low_battery_clears_alarm_without_requesting_suspend(self):
        _, calls = self.run_failure(battery=19)
        self.assertFalse(any('suspend' in call for call in calls))

    def test_thermal_limit_clears_alarm_without_requesting_suspend(self):
        _, calls = self.run_failure(temperature=65)
        self.assertFalse(any('suspend' in call for call in calls))


if __name__ == '__main__':
    unittest.main()
