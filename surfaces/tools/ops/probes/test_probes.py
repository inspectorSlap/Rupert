"""The probes in tools/ops/probes parse as shell and only read.

    python3 -m unittest discover -s tools/ops/probes -p 'test_*.py'
"""
import re
import subprocess
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROBES = sorted(HERE.glob('*.sh'))
# Anything that changes a tablet. A probe that needs one of these is not a probe.
WRITES = re.compile(
    r'\b(?:apk\s+(?:add|del|upgrade)|rm|mv|cp|dd|tee|truncate|mkfs\w*|mount|umount|modprobe|insmod|rmmod|'
    r'reboot|poweroff|shutdown|kill|pkill|chmod|chown|ln|install|sed\s+-i|nmcli\s+(?:con|connection|dev|device)\s+'
    r'(?:add|modify|up|down|delete)|systemctl\s+(?:start|stop|restart|reload|kill|enable|disable|mask))\b')
# A redirection that writes somewhere other than /dev/null (awk's >= and n>0 comparisons aside).
REDIRECT = re.compile(r'(?<![<>=!])>(?![=&]|/dev/null)(?!\s*/dev/null)')


class Probes(unittest.TestCase):
    def test_there_are_probes(self):
        self.assertGreaterEqual(len(PROBES), 3)

    def test_each_parses(self):
        for probe in PROBES:
            subprocess.run(['sh', '-n', str(probe)], check=True)

    def test_each_only_reads(self):
        for probe in PROBES:
            for n, line in enumerate(probe.read_text().splitlines(), 1):
                if line.lstrip().startswith('#'):
                    continue
                code = re.sub(r"'[^']*'", "''", line)  # quoted awk and grep programs, labels
                code = re.sub(r'"[^"$]*"', '""', code)
                self.assertIsNone(WRITES.search(code), f'{probe.name}:{n}: {line}')
                self.assertIsNone(REDIRECT.search(code), f'{probe.name}:{n}: {line}')

    def test_each_says_how_to_run_it(self):
        for probe in PROBES:
            head = probe.read_text().split('\n', 8)
            self.assertEqual(head[0], '#!/bin/sh')
            self.assertIn(f'tools/ops/probes/{probe.name}', ''.join(head[:8]))

    def test_the_checker_catches_writes(self):
        for bad in ('apk add grim', 'rm -f /tmp/x', 'echo 1 > /sys/class/x', 'systemctl kill -s USR1 x',
                    'cat a | tee /etc/x', 'sed -i s/a/b/ f'):
            code = re.sub(r"'[^']*'", "''", bad)
            self.assertTrue(WRITES.search(code) or REDIRECT.search(code), bad)
        for good in ('ls /dev/video* 2>/dev/null | wc -l', "awk '{ n>=0x0c }' f", 'cat x >/dev/null 2>&1'):
            code = re.sub(r"'[^']*'", "''", good)
            self.assertFalse(WRITES.search(code) or REDIRECT.search(code), good)


if __name__ == '__main__':
    unittest.main()
