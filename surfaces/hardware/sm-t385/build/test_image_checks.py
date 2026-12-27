"""Tests for image_checks.py.

    python3 -m unittest discover -s hardware/sm-t385/build -p 'test_*.py'
"""
import tempfile
import unittest
from pathlib import Path

import image_checks

SHADOW = (
    'root:*:20000:0:::::\n'
    'user:$6$salt$hash:20000:0:99999:7:::\n'
    'greetd:!:20000::::::\n'
)


class Shadow(unittest.TestCase):
    def test_lock_replaces_only_the_one_password_field(self):
        locked = image_checks.lock_shadow(SHADOW, 'user')
        self.assertEqual(locked.splitlines()[1], 'user:!:20000:0:99999:7:::')
        self.assertEqual(locked.splitlines()[0::2], SHADOW.splitlines()[0::2])
        self.assertEqual(image_checks.usable_passwords(locked), [])

    def test_lock_refuses_a_missing_or_repeated_user(self):
        with self.assertRaises(ValueError):
            image_checks.lock_shadow(SHADOW, 'nobody')
        with self.assertRaises(ValueError):
            image_checks.lock_shadow(SHADOW + 'user:x:1::::::\n', 'user')

    def test_usable_passwords(self):
        self.assertEqual(image_checks.usable_passwords(SHADOW), ['user'])
        self.assertEqual(image_checks.usable_passwords('root::1::::::\n'), ['root'])


class Identity(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        for d in ('etc/ssh', 'home/user/.ssh', 'root', 'var/lib/dbus'):
            (self.root / d).mkdir(parents=True)
        (self.root / 'etc/machine-id').write_text('')
        (self.root / 'etc/shadow').write_text(image_checks.lock_shadow(SHADOW, 'user'))
        (self.root / 'etc/ssh/sshd_config').write_text('# config\n')

    def test_a_clean_root_passes(self):
        self.assertEqual(image_checks.identity_problems(self.root), [])

    def test_each_kind_of_unit_identity_is_found(self):
        (self.root / 'etc/ssh/ssh_host_ed25519_key').write_text('k')
        (self.root / 'etc/machine-id').write_text('0123456789abcdef0123456789abcdef\n')
        (self.root / 'var/lib/dbus/machine-id').write_text('0123\n')
        (self.root / 'home/user/.ssh/authorized_keys').write_text('ssh-ed25519 AAAA\n')
        (self.root / 'etc/shadow').write_text(SHADOW)
        found = image_checks.identity_problems(self.root)
        self.assertEqual(len(found), 5, found)
        self.assertEqual(len(image_checks.identity_problems(self.root, allow_login=True)), 4)

    def test_first_boot_marker_and_dbus_link_are_not_identity(self):
        (self.root / 'etc/machine-id').write_text('uninitialized\n')
        (self.root / 'var/lib/dbus/machine-id').symlink_to('/etc/machine-id')
        self.assertEqual(image_checks.identity_problems(self.root), [])

    def test_missing_shadow_is_a_problem(self):
        (self.root / 'etc/shadow').unlink()
        self.assertEqual(image_checks.identity_problems(self.root), ['etc/shadow is missing'])


class OwnBuild(unittest.TestCase):
    """guard_in_rootfs: what validate-rootfs.py --own-build asks of someone's own build."""
    PACKAGES = ''.join(f'{name}-6.12.1-r0 aarch64 {{x}} (y) [installed]\n' for name in image_checks.PANEL_PACKAGES)

    def rootfs(self, model, tree, module=True):
        root = Path(tempfile.mkdtemp())
        power = root / 'usr/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply'
        power.mkdir(parents=True)
        (power / 'sm5703-charger.ko').write_bytes(b'ELF ' + (f'{model}-rev05-v1'.encode() if module else b'plain'))
        (root / 'boot/dtbs/qcom').mkdir(parents=True)
        (root / 'boot/dtbs/qcom' / image_checks.TREES[model]).write_bytes(b'tree ' + tree)
        return root

    def test_a_guarded_build_gives_its_receipt(self):
        for model in image_checks.TREES:
            facts = image_checks.guard_in_rootfs(self.rootfs(model, f'{model}-rev05-v1'.encode()), model, self.PACKAGES)
            self.assertEqual((facts['model'], facts['kernel_release'], facts['qt_version']), (model, '7.1.3-msm89x7', '6.12.1'))
            self.assertEqual({len(facts['charger_module_sha256']), len(facts['dtb_sha256'])}, {64})

    def test_a_build_without_the_guard_or_a_package_is_refused(self):
        good = b'sm-t380-rev05-v1'
        for root, packages, words in (
                (self.rootfs('sm-t380', good, module=False), self.PACKAGES, 'charger module'),
                (self.rootfs('sm-t380', b'plain'), self.PACKAGES, 'device tree'),
                (self.rootfs('sm-t380', b'sm-t385-rev05-v1'), self.PACKAGES, 'device tree'),
                (self.rootfs('sm-t380', good), self.PACKAGES.replace('wlopm', 'other'), 'wlopm')):
            with self.assertRaisesRegex(ValueError, words):
                image_checks.guard_in_rootfs(root, 'sm-t380', packages)


if __name__ == '__main__':
    unittest.main()
