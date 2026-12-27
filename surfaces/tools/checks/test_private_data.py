"""tools/checks/private-data.py: what it reports and what it lets through.

    python3 -m unittest discover -s tools/checks -p 'test_*.py'

Every value below is invented (documentation ranges, placeholder MACs, fake serials).
"""
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('private_data', HERE / 'private-data.py')
pd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pd)

ALLOW = {'values': [
    {'kind': 'address', 'value': '172.16.42.1', 'reason': 'usb'},
    {'kind': 'address', 'value': '10.9.9.9', 'paths': ['gateway/test_*.py'], 'reason': 'fixture'},
], 'files': [{'path': 'vendor/*', 'kinds': ['email'], 'reason': 'upstream'}]}


def kinds(text, rel='docs/x.md', terms=(), names=()):
    return [k for _, k, _ in pd.scan_text(rel, text, ALLOW, list(enumerate(terms, 1)), list(enumerate(names, 1)))]


class Addresses(unittest.TestCase):
    def test_home_network_addresses_are_reported(self):
        for text in ('host 192.168.1.20 up', 'at 10.1.2.3:9443', 'peer 172.20.0.4', 'll 169.254.7.7'):
            self.assertEqual(kinds(text), ['address'], text)

    def test_a_public_address_is_reported(self):
        self.assertEqual(kinds('wan 8.8.4.4'), ['address'])

    def test_documentation_loopback_and_usb_default_pass(self):
        text = '192.0.2.10 198.51.100.7 203.0.113.9 127.0.0.1 0.0.0.0 224.0.0.251 172.16.42.1/16'
        self.assertEqual(kinds(text), [])

    def test_package_versions_and_impossible_octets_are_not_addresses(self):
        self.assertEqual(kinds('alsa-lib-1.2.16.1-r0 libcdio-10.2.2.0.2_git inotify 4.25.9.0-r0 300.1.1.1 10.0.0.256'), [])

    def test_allowlisted_fixture_only_in_its_paths(self):
        self.assertEqual(kinds("host='10.9.9.9'", rel='gateway/test_tv.py'), [])
        self.assertEqual(kinds("host='10.9.9.9'", rel='docs/notes.md'), ['address'])

    def test_ipv6(self):
        self.assertEqual(kinds('fe80::1 fd00::1 2001:db8::5 ::1 ff02::fb fe80::/10'), [])
        self.assertEqual(kinds('lease fe80::1c2b:3d4e:5f60:7182'), ['address'])
        self.assertEqual(kinds('prefix 2600:1700:abcd:1234::17'), ['address'])
        self.assertEqual(kinds('at 12:30:45 and std::string 1:2:3::'), [])


class OtherKinds(unittest.TestCase):
    def test_macs_except_placeholders(self):
        self.assertEqual(kinds('wlan 3c:22:fb:12:34:56'), ['mac'])
        self.assertEqual(kinds('3C-22-FB-12-34-56'), ['mac'])
        self.assertEqual(kinds('ba:ad:f0:0d:ca:fe de:ad:be:ef:ca:fe aa:bb:cc:dd:ee:01 00:00:00:00:00:00'), [])

    def test_serials(self):
        self.assertEqual(kinds('fastboot -s R52FAKE0001 getvar product'), ['serial'])
        self.assertEqual(kinds('adb -s 52003fake1234 shell getprop'), ['serial'])
        self.assertEqual(kinds('serialno=R52FAKE0001'), ['serial'])
        self.assertEqual(kinds('fastboot -s <SERIAL> reboot; adb -s "$serial" shell; fastboot -s {unit}'), [])

    def test_secrets(self):
        jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJmYWtlZmFrZSJ9.c2lnbmF0dXJlZmFrZQ'
        self.assertEqual(kinds(f'token {jwt}'), ['secret'])
        self.assertEqual(kinds('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeFakeFakeFakeFakeFakeFakeFakeFake op'), ['secret'])
        self.assertEqual(kinds('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAA\n'), ['secret'])
        self.assertEqual(kinds('Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789'), ['secret'])
        # Fixture stubs and templates are not secrets.
        self.assertEqual(kinds("ssh-ed25519 AAAA\n-----BEGIN PRIVATE KEY-----\n'Bearer {token}' Bearer $TOKEN"), [])

    def test_home_paths_and_email(self):
        self.assertEqual(kinds('cd /Users/someone/Sites/x'), ['path'])
        self.assertEqual(kinds('mail person@example-mail.com'), ['email'])
        self.assertEqual(kinds('ssh someone@gateway.local; systemctl start foo@usb0.service; a@b.test'), [])
        self.assertEqual(kinds('Author <dev@upstream.org>', rel='vendor/APKBUILD'), [])

    def test_private_terms_match_whole_words_and_are_not_printed(self):
        found = list(pd.scan_text('docs/x.md', 'Lamp for Quillon tonight; Quillonish is fine',
                                  ALLOW, [(4, 'quillon')]))
        self.assertEqual([(line, kind) for line, kind, _ in found], [(1, 'term')])
        self.assertNotIn('uillon', found[0][2])
        self.assertIn('line 4', found[0][2])

    def test_first_names_in_words_and_identifiers(self):
        for text in ('for Quillon tonight', "QUILLON'S lamp", 'the_lamp_of_quillon', 'quillonLamp', 'lampOfQuillon', 'quillon2'):
            self.assertEqual(kinds(text, names=['Quillon']), ['name'], text)
        for text in ('Quillonish', 'tranquillon', 'QUILLONS'):
            self.assertEqual(kinds(text, names=['Quillon']), [], text)
        shown = list(pd.scan_text('x.md', 'ask Quillon', ALLOW, [], [(7, 'quillon')]))[0][2]
        self.assertNotIn('uillon', shown)
        self.assertIn('line 7', shown)

    def test_records_of_a_room(self):
        self.assertEqual(kinds('seconds,entity,value\n0.1,sensor.count,2\n'), ['room'])
        self.assertEqual(kinds('{"places": {"den": {}}, "doors": [{"between": ["den", "hall"]}]}'), ['room'])
        self.assertEqual(kinds('[{"entity_id": "light.den", "attributes": {"level": 3}, "last_changed": "2031-01-02T03:04"}]'), ['room'])
        self.assertEqual(kinds('{"places": 3}\n{"entity_id": "light.den", "state": "on"}\nthe seconds, entity and value'), [])

    def test_masked_output(self):
        shown = [s for _, _, s in pd.scan_text('d.md', '192.168.7.9 3c:22:fb:12:34:56', ALLOW, [])]
        self.assertEqual(shown, ['192.168.*.*', '3c:**:**:**:**:**'])


class Files(unittest.TestCase):
    def test_private_file_names_and_artifacts_are_reported(self):
        with tempfile.TemporaryDirectory() as d:
            old = pd.REPO
            pd.REPO = Path(d)
            try:
                problems = pd.check(['gateway/lights.json', 'artifacts/private/x.txt', 'x/my-login-notes.txt',
                                     'tools/ops/fleet.example.json'], ALLOW, [])
            finally:
                pd.REPO = old
        self.assertEqual([p.split(':')[0] for p in problems],
                         ['gateway/lights.json', 'artifacts/private/x.txt', 'x/my-login-notes.txt'])

    def test_a_name_in_a_path_and_a_recording(self):
        problems = pd.check(['docs/quillon-lamp.md', 'x/one.looks'], ALLOW, [], [(3, 'Quillon')])
        self.assertEqual(problems, ['(a file path): name: private name on line 3 of private-names.txt',
                                    'x/one.looks: room: a record of a room is tracked'])

    def test_pictures_need_somebody_to_have_looked(self):
        with tempfile.TemporaryDirectory() as d:
            old, listed = pd.REPO, Path(d) / 'pictures.json'
            pd.REPO = Path(d)
            try:
                for name in ('a.png', 'b.jpg'):
                    (Path(d) / name).write_bytes(b'\0' + name.encode())
                (Path(d) / 'c.html').write_text('<img src="data:image/png;base64,' + 'A' * 300 + '">')
                (Path(d) / 'd.html').write_text('data:image/png;base64,<not one>')
                files = ['a.png', 'b.jpg', 'c.html', 'd.html']
                found = lambda public=False: [p.split(': ')[::2] for p in
                                              pd.check(files, ALLOW, [], pictures=pd.load_pictures(listed), is_public=public)]
                new = 'nobody has looked at it'
                self.assertEqual(found(), [['a.png', new], ['b.jpg', new], ['c.html', new]])
                pd.approve(['a.png', 'c.html'], 'approved', listed)
                pd.approve(['b.jpg'], 'private', listed)
                self.assertEqual(found(), [])
                self.assertEqual(found(public=True), [['b.jpg', 'it shows the household']])
                (Path(d) / 'a.png').write_bytes(b'another')
                self.assertEqual(found(), [['a.png', 'it has changed since it was looked at']])
                (Path(d) / 'a.png').unlink()
                pd.approve(['b.jpg'], 'approved', listed)
                self.assertEqual(pd.load_pictures(listed)['private'], {})
                self.assertEqual(sorted(pd.load_pictures(listed)['approved']), ['b.jpg', 'c.html'])
            finally:
                pd.REPO = old

    def test_what_only_a_private_repository_tolerates(self):
        allow = {'values': [], 'files': [{'path': 'docs/*', 'kinds': ['name'], 'private': True, 'reason': 'records'}]}
        with tempfile.TemporaryDirectory() as d:
            old = pd.REPO
            pd.REPO = Path(d)
            try:
                (Path(d) / 'docs').mkdir()
                (Path(d) / 'docs/x.md').write_text('for Quillon')
                self.assertEqual(pd.check(['docs/x.md'], allow, [], [(1, 'Quillon')]), [])
                self.assertEqual(len(pd.check(['docs/x.md'], allow, [], [(1, 'Quillon')], is_public=True)), 1)
            finally:
                pd.REPO = old

    def test_the_private_lists_can_be_elsewhere(self):
        old = os.environ.get('RUPERT_PRIVATE_LISTS')
        os.environ['RUPERT_PRIVATE_LISTS'] = '/somewhere/else'
        try:
            self.assertEqual(pd.private_lists(), Path('/somewhere/else'))
        finally:
            os.environ.pop('RUPERT_PRIVATE_LISTS') if old is None else os.environ.update(RUPERT_PRIVATE_LISTS=old)

    def test_the_allowlist_needs_reasons(self):
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            f.write('{"values": [{"kind": "address", "value": "10.0.0.1"}]}')
        try:
            with self.assertRaises(SystemExit):
                pd.load_allow(Path(f.name))
        finally:
            Path(f.name).unlink()

    def test_the_committed_allowlist_loads(self):
        allow = pd.load_allow()
        self.assertTrue(allow['values'])

    def test_terms_file_skips_comments_and_short_lines(self):
        with tempfile.NamedTemporaryFile('w', delete=False) as f:
            f.write('# names\n\nab\nSomename\n  light.something_private  \n')
        try:
            self.assertEqual(pd.load_terms(Path(f.name)), [(4, 'Somename'), (5, 'light.something_private')])
            self.assertIsNone(pd.load_terms(Path(f.name + '.missing')))
        finally:
            Path(f.name).unlink()


if __name__ == '__main__':
    unittest.main()
