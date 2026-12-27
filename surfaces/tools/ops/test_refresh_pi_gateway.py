import os, subprocess, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SSH = '''#!/bin/sh
# Stands for the Pi: says which files it has and keeps what it is sent.
case "$*" in *sha256sum*) cat "$FAKE/pi" ;; *) tar -C "$FAKE" -xf - ;; esac
'''


class Sender(unittest.TestCase):
    def test_the_pi_is_told_never_guessed(self):
        def pi(**env):
            with tempfile.TemporaryDirectory() as d:
                subprocess.run(['git', 'init', '-q', d], check=True)
                for name, text in env.pop('files', {}).items():
                    (Path(d) / name).parent.mkdir(parents=True)
                    (Path(d) / name).write_text(text)
                return subprocess.run(['sh', '-euc', '. %s/tools/ops/the-pi.sh; echo "$P"' % ROOT], cwd=d, capture_output=True, text=True,
                                      env={'PATH': os.environ['PATH'], **env})
        self.assertEqual(pi(RUPERT_PI='someone@gateway.test').stdout, 'someone@gateway.test\n')
        self.assertEqual(pi(files={'artifacts/private/the-pi.txt': 'other@gateway.test\nmore\n'}).stdout, 'other@gateway.test\n')
        for refused in (pi(), pi(RUPERT_PI='-oProxyCommand=x'), pi(RUPERT_PI='a b')):
            self.assertEqual((refused.returncode, refused.stdout), (2, ''))

    def test_one_changed_capability_takes_the_whole_package_with_it(self):
        names = subprocess.run(['git', 'ls-tree', '--name-only', 'HEAD', 'gateway/capabilities/'], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
        names = sorted(n.removeprefix('gateway/') for n in names if n.endswith('.py'))
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / 'ssh').write_text(SSH)
            os.chmod(Path(d) / 'ssh', 0o755)
            run = subprocess.run(['sh', 'tools/ops/refresh-pi-gateway.sh', 'HEAD', 'capabilities/comms.py', 'tv.py'], cwd=ROOT, capture_output=True, text=True,
                                 env={**os.environ, 'PATH': d + ':' + os.environ['PATH'], 'FAKE': d, 'RUPERT_PI': 'someone@gateway.test'})
            self.assertEqual(run.returncode, 0, run.stderr)
            sent = sorted(str(p.relative_to(Path(d) / 'stage')) for p in (Path(d) / 'stage').rglob('*.py'))
            self.assertEqual(sent, sorted(names + ['tv.py']))
            self.assertEqual(subprocess.run(['shasum', '-a', '256', '-c', '--quiet', 'SHA256SUMS'], cwd=Path(d) / 'stage').returncode, 0)
            self.assertEqual(len((Path(d) / 'stage/SHA256SUMS').read_text().splitlines()), len(sent))


if __name__ == '__main__':
    unittest.main()
