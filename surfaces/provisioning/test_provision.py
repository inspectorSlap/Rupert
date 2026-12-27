import contextlib
import io
import json
import re
import stat
import tempfile
import unittest
from pathlib import Path

import provision as p
from fixtures import make_bundle, make_keygen, make_stage, make_tablet, snapshot

HERE = Path(__file__).resolve().parent


class Case(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.bundle = self.tmp / 'bundle'
        self.bundle.mkdir()
        make_bundle(self.bundle, on_tablet_only=True)
        self.stage = make_stage(self.tmp / 'stage')
        self.keygen = make_keygen(self.tmp)

    def tablet(self, name='tablet', **kwargs):
        return p.Device(make_tablet(self.tmp / name, **kwargs), machine='aarch64')

    def first_boot(self, device, surface='bedroom', apply=True, **kwargs):
        return p.first_boot(device, self.bundle, self.stage, surface, apply=apply, keygen=self.keygen, **kwargs)


class Preflight(Case):
    def refused(self, text, bundle_change=None, machine='aarch64', **tablet):
        if bundle_change:
            self.bundle = self.tmp / 'other'
            self.bundle.mkdir()
            make_bundle(self.bundle, bundle_change, on_tablet_only=True)
        device = p.Device(make_tablet(self.tmp / 'refused', **tablet), machine=machine)
        before = snapshot(device.root)
        with self.assertRaisesRegex((p.Refused, p.bundle_manifest.ManifestError), text):
            p.guard(device, self.bundle)
        self.assertEqual(snapshot(device.root), before)

    def test_matching_board_passes_and_nothing_changes(self):
        device = self.tablet()
        before = snapshot(device.root)
        p.guard(device, self.bundle)
        self.assertEqual(snapshot(device.root), before)

    def test_the_development_tablet_is_always_refused(self):
        self.refused('SM-T385 development tablet', model='Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)',
                     compatible=('samsung,gta2slte', 'qcom,msm8917'), soc=303, revision=5)

    def test_first_tablet_device_tree_under_another_name_is_refused(self):
        self.refused('SM-T385 development tablet', compatible=('samsung,gta2slte', 'qcom,msm8917'))

    def test_wrong_board_revision(self):
        self.refused('board id', revision=5)

    def test_wrong_soc_in_device_tree(self):
        self.refused('device-tree SoC id 303', soc=303)

    def test_first_tablet_hardware_under_a_second_tablet_device_tree(self):
        # The case a model string cannot catch: the right device tree on the wrong chip.
        self.refused('the SoC reports id 303', sysfs_soc=303)

    def test_hardware_identity_is_required_not_optional(self):
        self.refused('does not expose the SoC id', sysfs_soc=None)

    def test_wrong_model_string_and_compatible(self):
        self.refused('device-tree model', model='Some other tablet')
        self.tmp.joinpath('refused').rename(self.tmp / 'gone')
        self.refused('not compatible', compatible=('qcom,msm8917',))

    def test_wrong_architecture(self):
        self.refused('architecture is arm64', machine='arm64')

    def test_qt_revision_differs(self):
        self.refused('package qt6-qtbase is 6.12.1-r0', qt='6.12.1-r0')

    def test_backlight_absent(self):
        self.refused('backlight 1a94000.dsi.0 is absent', backlight=None)

    def test_charge_profile_without_a_guard_in_the_bundle(self):
        self.refused('carries a charge profile', profile='sm-t385-rev05-v1')

    def test_guard_profile_must_match(self):
        def guard(x):
            x['components']['guard'] = {'state': 'ready', 'version': '1', 'board_specific': True,
                                        'profile': 'sm-t380-rev02-v1',
                                        'files': [{'path': 'guard/module.ko', 'role': 'module'}]}
        self.refused('charge profile in the device tree is absent', bundle_change=guard)
        p.guard(self.tablet('guarded', profile='sm-t380-rev02-v1'), self.bundle)

    def test_altered_bundle_is_refused(self):
        (self.bundle / 'runtime/rupert-surface').write_text('tampered')
        self.refused('differs')

    def test_draft_bundle_is_refused(self):
        self.refused('draft', bundle_change=lambda x: x.update(status='draft'))

    def test_this_computer_is_not_a_tablet(self):
        with self.assertRaisesRegex(p.Refused, 'not a tablet|not the board'):
            p.guard(p.Device(), self.bundle)


class FirstBoot(Case):
    def test_dry_run_is_the_default_and_changes_nothing(self):
        device = self.tablet()
        before = snapshot(device.root)
        lines = self.first_boot(device, apply=False)
        self.assertIn('DRY RUN', lines[0])
        self.assertEqual(snapshot(device.root), before)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            code = p.main(['first-boot', str(self.bundle), str(self.stage), '--surface', 'bedroom'], device=device)
        self.assertEqual(code, 0)
        self.assertIn('DRY RUN', out.getvalue())
        self.assertEqual(snapshot(device.root), before)

    def test_apply_generates_a_fresh_identity(self):
        device = self.tablet()
        baked = (device.root / 'etc/ssh/ssh_host_ed25519_key').read_text()
        self.first_boot(device, now=0)
        root = device.root
        record = json.loads((root / 'etc/rupert-surface/identity.json').read_text())
        client = json.loads((root / 'etc/rupert-surface/client.json').read_text())
        request = json.loads((root / 'var/lib/rupert-provision/credential-request.json').read_text())
        # The gateway's own rules for a device id and token (gateway/server.py).
        server = (HERE.parent / 'gateway/server.py').read_text()
        self.assertIn("'[a-z][a-z0-9_-]{0,63}'", server)
        self.assertIn("'[A-Za-z0-9_-]{43,128}'", server)
        self.assertRegex(client['device_id'], r'\A[a-z][a-z0-9_-]{0,63}\Z')
        self.assertRegex(client['token'], r'\A[A-Za-z0-9_-]{43}\Z')
        self.assertEqual(set(client), {'host', 'port', 'server_name', 'ca_file', 'device_id', 'token'})
        self.assertEqual(client['ca_file'], '/etc/rupert-surface/ca.pem')
        self.assertEqual((request['device_id'], request['token']), (client['device_id'], client['token']))
        self.assertEqual(record['device_id'], client['device_id'])
        self.assertEqual(record['created'], '1970-01-01T00:00:00Z')
        self.assertNotIn('token', record)
        for path in ('etc/rupert-surface/client.json', 'var/lib/rupert-provision/credential-request.json',
                     'etc/ssh/ssh_host_ed25519_key', 'etc/ssh/ssh_host_rsa_key'):
            self.assertEqual(stat.S_IMODE((root / path).stat().st_mode), 0o600, path)
        self.assertEqual(stat.S_IMODE((root / 'var/lib/rupert-provision').stat().st_mode), 0o700)
        # Host keys from the image are gone, including a type that was not regenerated.
        self.assertNotEqual((root / 'etc/ssh/ssh_host_ed25519_key').read_text(), baked)
        self.assertNotIn('baked', (root / 'etc/ssh/ssh_host_rsa_key.pub').read_text())
        self.assertEqual(sorted(x.name for x in (root / 'etc/ssh').iterdir()),
                         ['ssh_host_ed25519_key', 'ssh_host_ed25519_key.pub', 'ssh_host_rsa_key', 'ssh_host_rsa_key.pub'])
        self.assertEqual((root / 'etc/hostname').read_text().strip(), client['device_id'])
        self.assertEqual((root / 'etc/rupert-surface/surface').read_text(), 'bedroom\n')
        self.assertEqual((root / 'etc/rupert-surface/ca.pem').read_bytes(), (self.stage / 'ca.pem').read_bytes())
        self.assertFalse(list(root.rglob('.provision-*')), 'temporary files left behind')

    def test_two_tablets_share_nothing(self):
        one, two = self.tablet('one'), self.tablet('two')
        self.first_boot(one)
        self.first_boot(two)
        for path in ('etc/rupert-surface/client.json', 'etc/ssh/ssh_host_ed25519_key', 'etc/ssh/ssh_host_rsa_key',
                     'etc/hostname', 'var/lib/rupert-provision/credential-request.json'):
            self.assertNotEqual((one.root / path).read_bytes(), (two.root / path).read_bytes(), path)
        a = json.loads((one.root / 'etc/rupert-surface/client.json').read_text())
        b = json.loads((two.root / 'etc/rupert-surface/client.json').read_text())
        self.assertNotEqual(a['device_id'], b['device_id'])
        self.assertNotEqual(a['token'], b['token'])

    def test_an_identity_is_never_regenerated(self):
        device = self.tablet()
        self.first_boot(device)
        before = snapshot(device.root)
        for apply in (False, True):
            with self.assertRaisesRegex(p.Refused, 'already has an identity'):
                self.first_boot(device, apply=apply)
        self.assertEqual(snapshot(device.root), before)

    def refused(self, text, device=None, **kwargs):
        device = device or self.tablet()
        before = snapshot(device.root)
        with self.assertRaisesRegex(p.Refused, text):
            self.first_boot(device, **kwargs)
        self.assertEqual(snapshot(device.root), before, 'a refused run must leave nothing behind')

    def test_another_units_files_in_staging_are_refused(self):
        for name in ('client.json', 'ssh_host_ed25519_key', 'ssh_host_rsa_key.pub', 'identity.json',
                     'machine-id', 'id_ed25519', 'WCNSS_qcom_wlan_nv.bin', 'gateway.key'):
            (self.stage / name).write_text('from the first tablet')
            self.refused('Nothing is copied from another tablet')
            (self.stage / name).unlink()
            self.tmp.joinpath('tablet').rename(self.tmp / f'used-{name}')

    def test_staging_rules(self):
        (self.stage / 'notes.txt').write_text('x')
        self.refused('unexpected files')
        (self.stage / 'notes.txt').unlink()
        (self.stage / 'ca.pem').write_text('-----BEGIN PRIVATE KEY-----\n')
        self.refused('private key', device=p.Device(self.tmp / 'tablet', machine='aarch64'))
        make_stage(self.stage)
        (self.stage / 'site.json').write_text(json.dumps({'host': 'h', 'port': 8443, 'server_name': 'h', 'token': 't'}))
        self.refused('exactly host, port and server_name', device=p.Device(self.tmp / 'tablet', machine='aarch64'))

    def test_unknown_or_malformed_surface(self):
        device = self.tablet()
        for word in ('kitchen', 'Bedroom', 'bed room', '', '../x', 'a' * 33):
            self.refused('surface', device=device, surface=word)

    def test_credentials_from_an_image_are_refused_not_adopted(self):
        device = self.tablet()
        (device.root / 'etc/rupert-surface/client.json').write_text('{"device_id": "bedroom"}')
        self.refused('came from an image or another unit', device=device)

    def test_a_different_ca_already_installed_is_refused(self):
        device = self.tablet()
        (device.root / 'etc/rupert-surface/ca.pem').write_text('another home')
        self.refused('differs from the staged CA', device=device)

    def test_wrong_board_is_refused_before_anything_else(self):
        self.refused('SM-T385 development tablet',
                     device=self.tablet(model='Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'))

    def test_failed_key_generation_leaves_the_tablet_as_it_was(self):
        self.keygen = make_keygen(self.tmp, fail=True)
        self.refused('existing ones are untouched')

    def test_access_key_is_installed_only_from_staging(self):
        make_stage(self.stage, {'authorized_keys': 'ssh-ed25519 AAAAfixture operator\n'})
        device = self.tablet()
        self.first_boot(device)
        keys = device.root / 'home/user/.ssh/authorized_keys'
        self.assertEqual(keys.read_text(), 'ssh-ed25519 AAAAfixture operator\n')
        self.assertEqual(stat.S_IMODE(keys.stat().st_mode), 0o600)
        other = self.tablet('other')
        (other.root / 'home/user/.ssh').mkdir()
        (other.root / 'home/user/.ssh/authorized_keys').write_text('baked into the image\n')
        self.refused('base image must not carry one', device=other)


class Assign(Case):
    def test_dry_run_then_apply(self):
        device = self.tablet()
        self.first_boot(device, surface='legacy')
        before = snapshot(device.root)
        self.assertIn('DRY RUN', p.assign(device, self.bundle, 'bedroom')[0])
        self.assertEqual(snapshot(device.root), before)
        p.assign(device, self.bundle, 'bedroom', apply=True)
        after = snapshot(device.root)
        changed = {k for k in set(before) | set(after) if before.get(k) != after.get(k)}
        self.assertEqual(changed, {'etc/rupert-surface/surface'})
        self.assertEqual((device.root / 'etc/rupert-surface/surface').read_text(), 'bedroom\n')
        self.assertIn('already', p.assign(device, self.bundle, 'bedroom', apply=True)[0])

    def test_refusals(self):
        device = self.tablet()
        with self.assertRaisesRegex(p.Refused, 'no identity yet'):
            p.assign(device, self.bundle, 'bedroom', apply=True)
        self.first_boot(device)
        with self.assertRaisesRegex(p.Refused, 'does not include a surface'):
            p.assign(device, self.bundle, 'kitchen', apply=True)


class Report(Case):
    def test_report_is_content_free_and_only_complete_when_everything_holds(self):
        device = self.tablet()
        before = snapshot(device.root)
        fresh = p.report(device, self.bundle)
        self.assertEqual(snapshot(device.root), before)
        self.assertTrue(fresh['board_matches_bundle'])
        self.assertFalse(fresh['provisioned'])
        self.assertFalse(fresh['complete'])

        self.first_boot(device)
        pending = p.report(device, self.bundle)
        self.assertTrue(pending['credential_request_pending'])
        self.assertFalse(pending['complete'], 'not complete while the token still sits on the tablet')

        (device.root / 'var/lib/rupert-provision/credential-request.json').unlink()
        done = p.report(device, self.bundle)
        self.assertTrue(done['complete'], done)
        self.assertEqual(done['ssh_host_key_types'], ['ed25519', 'rsa'])
        self.assertEqual(done['installed_files_match'], {'/opt/rupert-surface/rupert-surface': True})

        client = json.loads((device.root / 'etc/rupert-surface/client.json').read_text())
        text = json.dumps(done)
        for secret in (client['device_id'], client['token'], client['host'], 'baked'):
            self.assertNotIn(secret, text)

        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(p.main(['report', str(self.bundle)], device=device), 0)
        (device.root / 'opt/rupert-surface/rupert-surface').write_text('replaced')
        self.assertFalse(p.report(device, self.bundle)['complete'])

    def test_report_on_the_wrong_board_or_a_bad_bundle(self):
        wrong = p.report(self.tablet(revision=5), self.bundle)
        self.assertFalse(wrong['board_matches_bundle'])
        self.assertFalse(wrong['complete'])
        (self.bundle / 'runtime/rupert-surface').write_text('tampered')
        bad = p.report(self.tablet('second'), self.bundle)
        self.assertFalse(bad['bundle_verified'])
        self.assertNotIn('complete', bad)


class CommandLine(Case):
    def test_exit_codes(self):
        device = self.tablet()
        quiet = contextlib.redirect_stdout(io.StringIO())
        errors = contextlib.redirect_stderr(io.StringIO())
        with quiet, errors:
            self.assertEqual(p.main(['preflight', str(self.bundle)], device=device), 0)
            self.assertEqual(p.main(['report', str(self.bundle)], device=device), 3)
            self.assertEqual(p.main(['assign', str(self.bundle), '--surface', 'bedroom'], device=device), 1)
            self.assertEqual(p.main(['preflight', str(self.bundle)]), 1)   # this computer

    def test_no_command_can_apply_without_the_flag(self):
        source = (HERE / 'provision.py').read_text()
        self.assertEqual(len(re.findall(r"add_argument\('--apply', action='store_true'\)", source)), 1)
        self.assertIn('def first_boot(device, bundle, stage, surface, apply=False', source)
        self.assertIn('def assign(device, bundle, surface, apply=False)', source)


if __name__ == '__main__':
    unittest.main()
