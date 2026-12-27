import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

import manifest as m
from fixtures import make_bundle

HERE = Path(__file__).resolve().parent


class Format(unittest.TestCase):
    def manifest(self, change):
        return make_bundle('/nonexistent', change, write=False)

    def refused(self, change, text):
        with self.assertRaisesRegex(m.ManifestError, text):
            m.validate(self.manifest(change))

    def test_example_is_a_draft_and_nothing_accepts_a_draft(self):
        path = HERE / 'manifest.example.json'
        self.assertEqual(m.load(path, allow_draft=True)['status'], 'draft')
        with self.assertRaisesRegex(m.ManifestError, 'draft'):
            m.load(path)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(m.main(['manifest.py', 'validate', str(path)]), 3)

    def test_candidate_bundle_is_accepted(self):
        m.validate(self.manifest(None))

    def test_only_the_second_tablet_model_is_supported(self):
        def t385(x): x['target'].update(product_model='SM-T385', codename='gta2slte')
        self.refused(t385, 'unsupported target model')
        self.refused(lambda x: x['target'].update(soc_ids=[303]), 'soc_ids')
        self.refused(lambda x: x['target'].update(dt_compatible='samsung,gta2slte'), 'dt_compatible')

    def test_board_identity_must_be_read_before_a_bundle_is_cut(self):
        self.refused(lambda x: x['target'].update(board_id=[8, None]), 'read from the device')
        self.refused(lambda x: x['target'].update(dt_model=None), 'read from the device')

    def test_write_targets_are_boot_and_userdata_only(self):
        for target in ('SYSTEM', 'EFS', 'PERSIST', 'RECOVERY', 'MODEMST1', 'PIT', 'boot'):
            def change(x, target=target): x['components']['base']['files'][0]['write_target'] = target
            self.refused(change, 'not an allowed write target')
        def runtime(x): x['components']['runtime']['files'][0]['write_target'] = 'BOOT'
        self.refused(runtime, 'only bootloader and base')

    def test_identity_credentials_and_calibration_never_ship(self):
        for name in ('client.json', 'etc/ssh/ssh_host_ed25519_key', 'etc/ssh/ssh_host_rsa_key.pub',
                     'firmware/WCNSS_qcom_wlan_nv.bin', 'ca.pem', 'server.key', 'home/authorized_keys',
                     'etc/machine-id', 'identity.json', 'site.json', 'id_ed25519', 'devices.json'):
            def change(x, name=name): x['components']['runtime']['files'][0]['path'] = name
            self.refused(change, 'never go in a bundle')

    def test_unsafe_paths(self):
        for name in ('../x', '/etc/passwd', 'a/../../b', 'manifest.json', 'a\\b', ''):
            def change(x, name=name): x['components']['runtime']['files'][0]['path'] = name
            self.refused(change, 'unsafe file path|non-empty')

    def test_first_tablet_charge_profile_is_refused(self):
        def change(x):
            x['components']['guard'] = {'state': 'ready', 'version': '1', 'board_specific': True,
                                        'profile': 'sm-t385-rev05-v1',
                                        'files': [{'path': 'guard/sm5703-charger.ko', 'role': 'module'}]}
        self.refused(change, 'never applied to another board')

    def test_missing_component_only_in_a_draft(self):
        def change(x): x['components']['runtime'] = {'state': 'missing', 'board_specific': False, 'reason': 'x'}
        self.refused(change, 'only a draft')
        def silent(x): x['components']['guard'] = {'state': 'not-applicable', 'board_specific': True}
        self.refused(silent, 'must say why')

    def test_shape_errors(self):
        self.refused(lambda x: x.update(format='other'), 'format')
        self.refused(lambda x: x.update(extra=1), 'fields must be exactly')
        self.refused(lambda x: x.update(source_revision='abc'), 'source_revision')
        self.refused(lambda x: x['components'].pop('tools'), 'components must be exactly')
        self.refused(lambda x: x['components']['bootloader'].pop('covers'), 'covers')
        self.refused(lambda x: x['components']['runtime'].update(surfaces=['Bedroom']), 'surfaces')
        def twice(x): x['components']['tools']['files'][0]['path'] = 'runtime/rupert-surface'
        self.refused(twice, 'listed twice')
        def digest(x): x['components']['tools']['files'][0]['sha256'] = 'XYZ'
        self.refused(digest, 'sha256')
        def size(x): x['components']['tools']['files'][0]['bytes'] = 0
        self.refused(size, 'bytes')


class Verify(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def test_intact_bundle_verifies(self):
        make_bundle(self.dir)
        self.assertEqual(len(m.files(m.verify(self.dir))), 4)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(m.main(['manifest.py', 'verify', str(self.dir)]), 0)

    def test_altered_resized_extra_missing_and_linked_files_are_refused(self):
        make_bundle(self.dir)
        target = self.dir / 'runtime/rupert-surface'
        original = target.read_bytes()
        target.write_bytes(original[:-1] + b'X')
        with self.assertRaisesRegex(m.ManifestError, 'checksum differs'):
            m.verify(self.dir)
        target.write_bytes(original + b'X')
        with self.assertRaisesRegex(m.ManifestError, 'size differs'):
            m.verify(self.dir)
        target.write_bytes(original)
        (self.dir / 'runtime/extra').write_text('x')
        with self.assertRaisesRegex(m.ManifestError, 'not listed'):
            m.verify(self.dir)
        (self.dir / 'runtime/extra').unlink()
        target.unlink()
        with self.assertRaisesRegex(m.ManifestError, 'listed but absent'):
            m.verify(self.dir)
        os.symlink('/etc/hosts', target)
        with self.assertRaisesRegex(m.ManifestError, 'links are not allowed'):
            m.verify(self.dir)
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(m.main(['manifest.py', 'verify', str(self.dir)]), 1)

    def test_draft_bundle_is_refused(self):
        make_bundle(self.dir)
        data = json.loads((self.dir / 'manifest.json').read_text())
        data['status'] = 'draft'
        (self.dir / 'manifest.json').write_text(json.dumps(data))
        with self.assertRaisesRegex(m.ManifestError, 'draft'):
            m.verify(self.dir)

    def test_tablet_copy_may_omit_host_written_components_but_not_alter_them(self):
        make_bundle(self.dir, on_tablet_only=True)
        with self.assertRaisesRegex(m.ManifestError, 'listed but absent'):
            m.verify(self.dir)
        m.verify(self.dir, required=('runtime', 'guard', 'tools'))
        (self.dir / 'base').mkdir()
        (self.dir / 'base/system.img').write_text('not the image')
        with self.assertRaisesRegex(m.ManifestError, 'differs'):
            m.verify(self.dir, required=('runtime', 'guard', 'tools'))


if __name__ == '__main__':
    unittest.main()
