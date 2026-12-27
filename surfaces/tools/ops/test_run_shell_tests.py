"""Tests for run-shell-tests.sh with a fake docker on PATH: what it builds and how it runs tests.

    python3 -m unittest discover -s tools/ops -p 'test_*.py'
"""
import os
import re
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNNER = HERE / 'run-shell-tests.sh'
DOCKERFILE = HERE.parent / 'docker' / 'test.Dockerfile'


class Runner(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        src = self.dir / 'src'
        (src / 'gateway/home-assistant').mkdir(parents=True)
        for t in ('gateway/test_a.sh', 'gateway/home-assistant/test_b.sh', 'gateway/home-assistant/test_fail.sh'):
            (src / t).write_text('echo ok\n')
        self.src = src
        bin_dir = self.dir / 'bin'
        bin_dir.mkdir()
        docker = bin_dir / 'docker'
        # image inspect fails once (so the image is built); a run whose command names
        # test_fail.sh fails; every call is logged.
        docker.write_text('#!/bin/sh\n'
                          f'echo "$*" >> "{self.dir}/docker.log"\n'
                          'case "$1 $2" in "image inspect") exit 1 ;; esac\n'
                          'case "$*" in *test_fail.sh*) echo boom; exit 1 ;; esac\n'
                          'case "$*" in *unittest*) echo "Ran 3 tests in 0.1s"; echo OK ;; *) echo done ;; esac\n')
        docker.chmod(docker.stat().st_mode | stat.S_IEXEC)
        self.env = dict(os.environ, PATH=f'{bin_dir}:{os.environ["PATH"]}')

    def run_runner(self, *args):
        return subprocess.run(['sh', str(RUNNER), *args], capture_output=True, text=True, env=self.env)

    def test_dockerfile_pins_home_assistant_by_digest(self):
        text = DOCKERFILE.read_text()
        self.assertRegex(text, r'(?m)^FROM ghcr\.io/home-assistant/home-assistant:2026\.12\.0@sha256:[0-9a-f]{64}$')
        self.assertNotIn('c9919da0a62f ', RUNNER.read_text())

    def test_dry_run_lists_tests_and_runs_nothing(self):
        result = self.run_runner('--dry-run', str(self.src))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('test: gateway/test_a.sh', result.stdout)
        self.assertIn('test: gateway/home-assistant/test_b.sh', result.stdout)
        self.assertRegex(result.stdout, r'image: rupert-surfaces-shell-test:[0-9a-f]{12}')
        self.assertFalse((self.dir / 'docker.log').exists())

    def test_each_test_runs_isolated_and_failures_are_reported(self):
        out = self.dir / 'result.txt'
        result = self.run_runner(str(self.src), str(out))
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        calls = (self.dir / 'docker.log').read_text().splitlines()
        self.assertTrue(calls[0].startswith('image inspect rupert-surfaces-shell-test:'))
        self.assertTrue(calls[1].startswith('build -q -t rupert-surfaces-shell-test:'))
        self.assertIn(str(DOCKERFILE), calls[1])
        runs = [c for c in calls if c.startswith('run ')]
        self.assertEqual(len(runs), 4)
        for run in runs:
            self.assertIn('--rm --network none', run)
            self.assertIn(f'-v {self.src}:/src:ro', run)
        image = re.search(r'rupert-surfaces-shell-test:[0-9a-f]{12}', calls[1]).group(0)
        self.assertTrue(all(image in r for r in runs))
        lines = out.read_text().splitlines()
        self.assertIn('FAIL gateway/home-assistant/test_fail.sh: boom ', lines)
        self.assertIn('PASS gateway/test_a.sh: done', lines)
        self.assertIn('PASS gateway/home-assistant python: Ran 3 tests in 0.1s', lines)


if __name__ == '__main__':
    unittest.main()
