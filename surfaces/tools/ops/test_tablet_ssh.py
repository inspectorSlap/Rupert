"""Tests for tablet_ssh.py. No network: ssh is a fake on PATH where a test needs one.

    python3 -m unittest discover -s tools/ops -p 'test_*.py'
"""
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import tablet_ssh  # noqa: E402

SS_OUTPUT = """Recv-Q Send-Q Local Address:Port Peer Address:Port Process
0      0      192.0.2.10:9443    192.0.2.31:51514
0      0      192.0.2.10:9445    192.0.2.44:40022
0      0      [::ffff:192.0.2.10]:9445 [::ffff:192.0.2.44]:40023
"""


def write_fleet(directory, units, gateway='pi@gateway.local'):
    data = {'format': tablet_ssh.FORMAT, 'identity_file': 'id_test', 'units': units}
    if gateway:
        data['gateway'] = {'ssh': gateway}
    path = Path(directory) / 'fleet.json'
    path.write_text(json.dumps(data))
    return path


def unit(address, **extra):
    base = {'model': 'SM-T380', 'room': 'test-room', 'user': 'user', 'known_hosts': 'kh',
            'host_key_alias': '192.0.2.1', 'address': address}
    base.update(extra)
    return base


class Fleet(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def test_the_example_is_valid_and_uses_every_method(self):
        fleet = tablet_ssh.load_fleet(HERE / 'fleet.example.json')
        methods = {u['address']['method'] for u in fleet['units'].values()}
        self.assertEqual(methods, {'file', 'fixed', 'gateway-peer'})
        self.assertIsNone(fleet['units']['unit-k']['identity_file'])

    def test_the_example_holds_no_address(self):
        text = (HERE / 'fleet.example.json').read_text()
        self.assertIsNone(tablet_ssh.IPV4.search(text))
        self.assertIsNone(tablet_ssh.MAC.search(text))

    def test_relative_paths_are_relative_to_the_fleet_file(self):
        fleet = tablet_ssh.load_fleet(write_fleet(self.dir, {'a': unit({'method': 'fixed', 'value': 'host'})}))
        self.assertEqual(fleet['units']['a']['known_hosts'], self.dir.resolve() / 'kh')
        self.assertEqual(fleet['units']['a']['identity_file'], self.dir.resolve() / 'id_test')

    def test_transcripts_are_refused(self):
        for bad in ('~/.claude/projects/x/abc.jsonl', 'session.jsonl', '/home/u/.claude/projects/p/kh'):
            path = write_fleet(self.dir, {'a': unit({'method': 'fixed', 'value': 'h'}, known_hosts=bad)})
            with self.assertRaises(tablet_ssh.FleetError, msg=bad):
                tablet_ssh.load_fleet(path)
            path = write_fleet(self.dir, {'a': unit({'method': 'file', 'path': bad})})
            with self.assertRaises(tablet_ssh.FleetError, msg=bad):
                tablet_ssh.load_fleet(path)

    def test_bad_entries_are_refused(self):
        bad_units = [
            {'A B': unit({'method': 'fixed', 'value': 'h'})},
            {'a': unit({'method': 'guess'})},
            {'a': unit({'method': 'fixed', 'value': 'h; rm -rf /'})},
            {'a': unit({'method': 'gateway-peer', 'ports': []})},
            {'a': unit({'method': 'gateway-peer', 'ports': [70000]})},
            {'a': unit({'method': 'gateway-peer', 'ports': [9443], 'fallback': [{'gateway_subnet_host': 300}]})},
            {'a': unit({'method': 'fixed', 'value': 'h'}, user='root;')},
        ]
        self.assertEqual(tablet_ssh.load_fleet(write_fleet(self.dir, {}), allow_empty=True)['units'], {})
        for units in bad_units:
            with self.assertRaises(tablet_ssh.FleetError, msg=units):
                tablet_ssh.load_fleet(write_fleet(self.dir, units))
        with self.assertRaises(tablet_ssh.FleetError):
            tablet_ssh.load_fleet(write_fleet(self.dir, {'a': unit({'method': 'gateway-peer', 'ports': [9443]})},
                                              gateway=None))
        with self.assertRaises(tablet_ssh.FleetError):
            tablet_ssh.load_fleet(self.dir / 'absent.json')


class Commands(unittest.TestCase):
    def setUp(self):
        d = tempfile.mkdtemp()
        self.fleet = tablet_ssh.load_fleet(write_fleet(d, {
            'a': unit({'method': 'fixed', 'value': 'host-a'}),
            'k': unit({'method': 'gateway-peer', 'ports': [9443, 9445],
                       'fallback': ['host-x', {'gateway_subnet_host': 222}]}, identity_file=None),
        }))

    def test_host_keys_are_always_checked(self):
        cmd = tablet_ssh.ssh_command(self.fleet['units']['a'], 'host-a', 'sudo -n sh -s')
        joined = ' '.join(cmd)
        for option in ('StrictHostKeyChecking=yes', 'BatchMode=yes', 'IdentitiesOnly=yes',
                       'HostKeyAlias=192.0.2.1', 'UserKnownHostsFile='):
            self.assertIn(option, joined)
        self.assertEqual(cmd[-2:], ['user@host-a', 'sudo -n sh -s'])
        cmd = tablet_ssh.ssh_command(self.fleet['units']['k'], 'h', 'true', stdin=False)
        self.assertNotIn('-i', cmd)
        self.assertIn('-n', cmd)

    def test_peer_and_subnet_parsing(self):
        self.assertEqual(tablet_ssh.parse_peers(SS_OUTPUT), ['192.0.2.31', '192.0.2.44'])
        self.assertEqual(tablet_ssh.parse_peers('header only\n'), [])
        self.assertEqual(tablet_ssh.parse_subnet_prefix('192.0.2.10 fd00::1 \n'), '192.0.2')
        self.assertIsNone(tablet_ssh.parse_subnet_prefix('fd00::1\n'))
        self.assertEqual(tablet_ssh.peers_query([9443, 9445]),
                         'ss -tn state established "( sport = :9443 or sport = :9445 )"')

    def fake_run(self, answers):
        calls = []

        def run(cmd):
            calls.append(cmd)
            remote = cmd[-1]
            if remote.startswith('ss '):
                return 0, SS_OUTPUT
            if remote == 'hostname -I':
                return 0, '192.0.2.10\n'
            return (0, '') if answers.get(cmd[-2].split('@')[1]) else (255, '')
        return run, calls

    def test_gateway_peer_tries_candidates_in_order(self):
        run, calls = self.fake_run({'192.0.2.44': True})
        unit_k = self.fleet['units']['k']
        self.assertEqual(tablet_ssh.candidates(self.fleet, unit_k, run),
                         ['192.0.2.31', '192.0.2.44', 'host-x', '192.0.2.222'])
        run, calls = self.fake_run({'192.0.2.44': True})
        self.assertEqual(tablet_ssh.choose(self.fleet, unit_k, run), '192.0.2.44')
        probes = [c for c in calls if c[-1] == 'true']
        self.assertEqual([p[-2] for p in probes], ['user@192.0.2.31', 'user@192.0.2.44'])
        self.assertTrue(all('StrictHostKeyChecking=yes' in p for p in probes))

    def test_gateway_peer_fallback_and_failure(self):
        run, _ = self.fake_run({'192.0.2.222': True})
        self.assertEqual(tablet_ssh.choose(self.fleet, self.fleet['units']['k'], run), '192.0.2.222')
        run, _ = self.fake_run({})
        with self.assertRaises(tablet_ssh.FleetError):
            tablet_ssh.choose(self.fleet, self.fleet['units']['k'], run)

    def test_redact(self):
        self.assertEqual(tablet_ssh.redact('a 192.0.2.4 b AA:bb:cc:dd:ee:01'), 'a x.x.x.x b MAC')


class CommandLine(unittest.TestCase):
    """The tool as run, with a fake ssh on PATH that records its arguments and stdin."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        bin_dir = self.dir / 'bin'
        bin_dir.mkdir()
        fake = bin_dir / 'ssh'
        fake.write_text('#!/bin/sh\n'
                        f'printf "%s\\n" "$@" > "{self.dir}/args"\n'
                        f'cat > "{self.dir}/stdin"\n'
                        'echo "seen 192.0.2.77 aa:bb:cc:dd:ee:ff"\n'
                        'exit 3\n')
        fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
        (self.dir / 'kh').write_text('')
        (self.dir / 'addr').write_text('192.0.2.50\n')
        self.fleet = write_fleet(self.dir, {
            'a': unit({'method': 'file', 'path': 'addr'}),
            'k': unit({'method': 'gateway-peer', 'ports': [9443]}),
        })
        self.env = dict(os.environ, PATH=f'{bin_dir}:{os.environ["PATH"]}')

    def run_tool(self, *args, stdin=''):
        return subprocess.run([str(HERE / 'tablet-ssh'), '--fleet', str(self.fleet), *args],
                              input=stdin, capture_output=True, text=True, env=self.env)

    def test_dry_run_contacts_nothing_and_shows_no_address(self):
        for name in ('a', 'k'):
            result = self.run_tool(name, '--dry-run')
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse((self.dir / 'args').exists())
            self.assertIsNone(tablet_ssh.IPV4.search(result.stdout), result.stdout)
            self.assertIn('StrictHostKeyChecking=yes', result.stdout)

    def test_runs_the_script_as_root_redacts_and_keeps_the_status(self):
        result = self.run_tool('a', stdin='id -u\n')
        self.assertEqual(result.returncode, 3)
        self.assertEqual(result.stdout, 'seen x.x.x.x MAC\n')
        args = (self.dir / 'args').read_text().splitlines()
        self.assertEqual(args[-2:], ['user@192.0.2.50', 'sudo -n sh -s'])
        self.assertEqual((self.dir / 'stdin').read_text(), 'id -u\n')

    def test_as_user_and_no_redact(self):
        result = self.run_tool('a', '--as-user', '--no-redact')
        self.assertEqual(result.returncode, 3)
        self.assertIn('192.0.2.77', result.stdout)
        self.assertEqual((self.dir / 'args').read_text().splitlines()[-1], 'sh -s')

    def test_unknown_unit_and_missing_known_hosts(self):
        self.assertEqual(self.run_tool('zz', '--dry-run').returncode, 2)
        (self.dir / 'kh').unlink()
        result = self.run_tool('a')
        self.assertEqual(result.returncode, 2)
        self.assertFalse((self.dir / 'args').exists())


if __name__ == '__main__':
    unittest.main()
