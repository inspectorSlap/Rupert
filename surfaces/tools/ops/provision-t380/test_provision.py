"""Tests for the SM-T380 provisioner, against fakes only. Nothing is contacted.

    python3 -m unittest discover -s tools/ops/provision-t380 -p 'test_*.py'
"""
import contextlib
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import fake_world as F  # noqa: E402
import phase6  # noqa: E402
import phase7  # noqa: E402
import provision  # noqa: E402
import t380lib as L  # noqa: E402


class SerialPrefix(__import__('unittest').TestCase):
    def test_lk2nd_reports_a_leading_part_of_eight_or_more(self):
        import t380lib as T
        full='ABCDEFGH12345678'
        for n in (8,12,16):self.assertTrue(T.lk2nd_serial_matches(full[:n],full),n)
        for bad in (full[:7],'XBCDEFGH',full+'9','',full[1:9]):self.assertFalse(T.lk2nd_serial_matches(bad,full),bad)
        self.assertFalse(T.lk2nd_serial_matches(full[:8],''))
        self.assertEqual(T.serial_prefixes('ABCDEFGHIJ'),['ABCDEFGH','ABCDEFGHI','ABCDEFGHIJ'])


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        (self.config, self.fleet, self.private, self.image_sha, self.boot_sha,
         boot_bytes) = F.fixture(self.tmp.name)
        self.real = (L.BOOT_SHA256, L.BOOT_BYTES)
        L.BOOT_SHA256, L.BOOT_BYTES = self.boot_sha, boot_bytes
        self.world = F.FakeWorld()
        self.lines = []

    def tearDown(self):
        L.BOOT_SHA256, L.BOOT_BYTES = self.real
        self.tmp.cleanup()

    def args(self, *extra, approve=('boot', 'userdata', 'enrol'), hashes=True, room='room'):
        argv = ['unit-c', '--no-input'] + list(extra)
        for a in approve:
            argv += ['--approve-write', a]
        if hashes:
            argv += ['--boot-sha256', self.boot_sha, '--image-sha256', self.image_sha]
        if room:
            argv += ['--room', room]
        return provision.parse_args(argv)

    def go(self, *extra, auto=False, **kw):
        a = self.args(*extra, **kw)
        a.dry_run = auto
        return provision.run(a, F.FakeBackend(self.world), self.config, self.fleet, self.private,
                             out=self.lines.append, interactive=False)

    def state(self):
        return json.loads((self.private / 't380-unit-c-provision-state.json').read_text())

    def text(self):
        return '\n'.join(self.lines)


class FirstTablet(Base):
    """Someone's first tablet: no unit to copy from, another firmware, a Linux computer."""

    def setting(self, text='[connection]\nid=home\nuuid=x\ntype=wifi\n[wifi-security]\npsk=typed-by-hand\n', mode=0o600):
        path = Path(self.tmp.name) / 'home-wifi.nmconnection'
        path.write_text(text)
        path.chmod(mode)
        self.config['wifi'] = {'setting_file': str(path)}

    def no_other_unit(self):
        data = json.loads(self.fleet.read_text())
        data['units'] = {}
        self.fleet.write_text(json.dumps(data))

    def test_a_whole_run_with_no_other_unit(self):
        self.no_other_unit()
        self.setting()
        self.assertEqual(self.go(auto=True), L.DONE, self.text())
        self.assertFalse([c for c in self.world.commands if c[0] == 'ssh' and 'sudo -n cat' in c[-1]])
        self.assertNotIn('typed-by-hand', self.text())
        for path in self.private.iterdir():
            self.assertNotIn('typed-by-hand', path.read_text(), path.name)
        self.assertIn('t380-c', L.tablet_ssh.load_fleet(self.fleet)['units'])

    def test_wifi_and_the_hand_checks_need_no_gateway(self):
        self.fleet.unlink()             # the list of tablets is only made with the Pi
        self.setting()
        del self.config['gateway_check']
        self.assertEqual(self.go('--through', '6', auto=True), L.DONE, self.text())
        self.assertIn('no gateway in the settings', self.text())
        self.assertNotIn('gateway port answers', self.text())

    def test_a_setting_others_can_read_or_not_filled_in_is_refused(self):
        self.no_other_unit()
        for kw, words in (({'mode': 0o644}, 'chmod 600'), ({'text': 'psk=YOUR-WIFI-PASSWORD\n'}, 'placeholders')):
            self.setting(**kw)
            self.world.writes.clear()
            with self.assertRaisesRegex(L.Stop, words):
                import phase5
                phase5.own_setting(self.config['wifi']['setting_file'])

    def test_other_firmware_only_when_named_and_said_out_loud(self):
        self.world.bootloader = 'T380DXS4CUD3'
        self.assertEqual(self.go('--phase', '0'), L.STOPPED)
        self.config['untested_firmware'] = 'T380DXS4CUD3'
        self.assertEqual(self.go('--phase', '0'), L.DONE, self.text())
        self.assertIn('may not start afterwards', self.text())
        self.world.bootloader = 'T380DXU3XXX1'
        self.assertEqual(self.go('--phase', '0'), L.STOPPED)

    def test_a_board_the_charging_guard_does_not_know_is_stopped_before_anything_is_written(self):
        self.world.revision = '3'
        self.assertEqual(self.go('--phase', '0'), L.STOPPED)
        self.assertIn('charging guard does not start', self.text())
        self.assertEqual(self.world.writes, [])

    def test_the_configuration_refuses_a_firmware_of_another_model(self):
        path = Path(self.tmp.name) / 'config.json'
        path.write_text(json.dumps({**self.config, 'untested_firmware': 'T385DXS4CUD3'}))
        with self.assertRaisesRegex(L.Stop, 'untested_firmware'):
            provision.load_config(path, Path(self.tmp.name))

    def test_download_mode_is_counted_on_linux(self):
        import phase1
        root = Path(self.tmp.name) / 'usb'
        for name, vendor, product in (('1-1', '04e8', '685d'), ('1-2', '04e8', '6860'), ('usb1', '1d6b', '0002')):
            (root / name).mkdir(parents=True)
            (root / name / 'idVendor').write_text(vendor + '\n')
            (root / name / 'idProduct').write_text(product + '\n')
        (root / '1-0:1.0').mkdir()
        self.assertEqual(phase1.download_devices_linux(root), 1)


class WholeRun(Base):
    def test_every_phase_with_the_person_answering(self):
        self.assertEqual(self.go(auto=True), L.DONE, self.text())
        s = self.state()
        self.assertEqual({k: v['status'] for k, v in s['phases'].items()}, {str(n): 'done' for n in range(9)})
        self.assertEqual(self.world.writes, [('samloader', 'BOOT'), ('fastboot', 'userdata')])
        self.assertEqual(len(self.world.enrolled), 1)
        self.assertTrue(self.world.installed)
        self.assertEqual(set(s['physical']), {'touch', 'keys', 'sound', 'charger', 'cameras', 'screen'})

    def test_console_carries_no_identifier_address_token_or_wifi_setting(self):
        self.go(auto=True)
        out = self.text()
        for secret in (F.SERIAL, F.SERIAL[:12], F.WIFI_ADDRESS, F.USB, F.GATEWAY_HOST, self.world.token,
                       'psk=', 'not-a-real-one'):
            self.assertNotIn(secret, out)
        self.assertIsNone(re.search(r'\b\d+\.\d+\.\d+\.\d+\b', out))

    def test_identifiers_are_kept_privately_owner_only(self):
        self.go(auto=True)
        for name in ('serial.txt', 'wifi-address.txt', 'provision-state.json', 'adb-preflight.txt',
                     'boot-write.log', 'userdata-write.log', 'fastboot-getvar.txt'):
            p = self.private / f't380-unit-c-{name}'
            self.assertTrue(p.is_file(), name)
            self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o600, name)
        self.assertEqual((self.private / 't380-unit-c-serial.txt').read_text().strip(), F.SERIAL)
        self.assertEqual(stat.S_IMODE(self.private.stat().st_mode), 0o700)

    def test_the_wifi_setting_and_the_token_only_travel_through_pipes(self):
        self.go(auto=True)
        cats = [c for c in self.world.commands if c[0] == 'ssh' and c[-1].startswith('sudo -n cat ')]
        self.assertEqual(len(cats), 1)
        log = (self.private / 't380-unit-c-provision-commands.log').read_text()
        self.assertTrue([l for l in log.splitlines() if 'sudo -n cat' in l and ' | ' in l])
        self.assertEqual(self.world.piped_into_mac, ['setting went to the unit, not the Mac'])
        # the token script raises inside the fake if it is ever run outside a pipe
        self.assertIn('surface-token', self.world.tablet_scripts)
        self.assertNotIn(self.world.token, log)

    def test_the_fleet_file_gets_both_entries_and_loads(self):
        self.go(auto=True)
        fleet = L.tablet_ssh.load_fleet(self.fleet)
        self.assertIn('t380-c', fleet['units'])
        self.assertEqual(fleet['units']['t380-c-usb']['address'], {'method': 'fixed', 'value': F.USB})
        self.assertEqual(fleet['units']['t380-c']['address']['method'], 'file')
        self.assertTrue(list(self.fleet.parent.glob('fleet.json.before-*')))
        self.assertEqual(stat.S_IMODE(self.fleet.stat().st_mode) & 0o077, 0)

    def test_the_summary_record_has_no_identifier(self):
        self.go(auto=True)
        record = (self.private / 't380-unit-c-summary.md').read_text()
        for secret in (F.SERIAL, F.SERIAL[:12], F.WIFI_ADDRESS, F.USB, F.GATEWAY_HOST):
            self.assertNotIn(secret, record)
        self.assertIn('rupert-surface-4', record)

    def test_a_second_run_does_nothing_more(self):
        self.go(auto=True)
        writes = list(self.world.writes)
        self.assertEqual(self.go(auto=True), L.DONE)
        self.assertEqual(self.world.writes, writes)
        self.assertEqual(len(self.world.enrolled), 1)


class Policy(unittest.TestCase):
    ok = [['adb', 'devices'], ['adb', '-s', 'X', 'reboot', 'download'],
          ['adb', '-s', 'X', 'shell', 'getprop ro.product.model'],
          ['adb', '-s', 'X', 'shell', 'ls -l /dev/block/bootdevice/by-name'],
          ['fastboot', 'devices'], ['fastboot', '-s', 'X', 'getvar', 'all'], ['fastboot', '-s', 'X', 'reboot'],
          ['fastboot', '-s', 'X', '-S', '256M', 'flash', 'userdata', '/x/samsung-gta2swifi-unit-c.img'],
          ['/x/samloader', 'flash', '--wait', '--no-reboot', '--partition', 'BOOT', '/x/' + L.BOOT_FILE]]
    refused = [['adb', '-s', 'X', 'push', 'a', '/b'], ['adb', '-s', 'X', 'shell', 'rm -rf /data'],
               ['adb', '-s', 'X', 'shell', 'dd if=/dev/zero of=/dev/block/mmcblk0p23'],
               ['adb', '-s', 'X', 'reboot', 'bootloader'],
               ['fastboot', '-s', 'X', 'erase', 'userdata'], ['fastboot', '-s', 'X', 'format', 'userdata'],
               ['fastboot', '-s', 'X', 'oem', 'unlock'], ['fastboot', '-s', 'X', 'flashing', 'unlock'],
               ['fastboot', '-s', 'X', '-S', '256M', 'flash', 'boot', 'x.img'],
               ['fastboot', '-s', 'X', '-S', '256M', 'flash', 'modem', 'x.img'],
               ['fastboot', '-s', 'X', '-S', '256M', 'flash', 'efs', 'x.img'],
               ['fastboot', '-s', 'X', 'flash', 'userdata', 'x.img'],
               ['fastboot', '-s', 'X', 'boot', 'x.img'], ['fastboot', '-w'],
               ['samloader', 'flash', '--wait', '--no-reboot', '--partition', 'EFS', L.BOOT_FILE],
               ['samloader', 'flash', '--wait', '--no-reboot', '--partition', 'BOOT', 'lk2nd-gta2slte.img'],
               ['samloader', 'flash', '-a', 'AP.tar.md5'], ['samloader', 'dump-pit', '--output', 'x'],
               ['samloader', 'detect'], ['heimdall', 'flash'], ['dd', 'if=x'], ['sh', '-c', 'x']]

    def test_allowed(self):
        for argv in self.ok:
            L.check_command(argv)

    def test_refused(self):
        for argv in self.refused:
            with self.assertRaises(L.Stop, msg=argv):
                L.check_command(argv)


class Masking(unittest.TestCase):
    def test_masks(self):
        m = L.Masker()
        m.add('FAKE0SERIAL00001')
        m.add('FAKE0SERIAL0')
        ip = '.'.join(['10', '1', '2', '3'])
        mac = ':'.join(['0a', '1b', '2c', '3d', '4e', '5f'])
        text = m(f'serial FAKE0SERIAL00001 short FAKE0SERIAL0 at {ip} mac {mac} v6 fe80::1')
        self.assertNotIn('FAKE0SERIAL0', text)
        self.assertNotIn(ip, text)
        self.assertNotIn('0a:1b', text)
        self.assertNotIn('fe80::1', text)
        self.assertIn('12:34:56 stays', m('12:34:56 stays'))


class Phase0(Base):
    def stop0(self, **world):
        for k, v in world.items():
            setattr(self.world, k, v)
        return self.go('--phase', '0')

    def test_two_devices(self):
        self.assertEqual(self.stop0(adb_serials=[F.SERIAL, 'OTHER0000000000']), L.STOPPED)
        self.assertIn('exactly one', self.text())

    def test_a_program_adb_takes_for_an_emulator_is_not_a_tablet(self):
        self.world.adb_not_usb = ['emulator-5562\toffline', 'emulator-5554\tdevice']
        self.assertEqual(self.go(auto=True), L.DONE, self.text())

    def test_sm_t385_is_refused_by_name(self):
        self.assertEqual(self.stop0(model='SM-T385', device='gta2slte'), L.STOPPED)
        self.assertIn('SM-T385', self.text())

    def test_other_firmware(self):
        self.assertEqual(self.stop0(bootloader='T380DXS4CUD3'), L.STOPPED)

    def test_chip(self):
        self.assertEqual(self.stop0(soc='303'), L.STOPPED)

    def test_unlock_needs_hands(self):
        self.assertEqual(self.stop0(unlock_allowed='0'), L.NEEDS_HANDS)
        self.assertIn('OEM unlocking', self.text())

    def test_unauthorized_needs_hands(self):
        self.assertEqual(self.stop0(adb_state='unauthorized'), L.NEEDS_HANDS)

    def test_partition_table(self):
        self.assertEqual(self.stop0(partitions=F.partition_listing(boot=(24, 32768))), L.STOPPED)
        self.world = F.FakeWorld()
        self.assertEqual(self.stop0(partitions=F.partition_listing(count=47)), L.STOPPED)

    def test_low_battery(self):
        self.assertEqual(self.stop0(battery=12), L.NEEDS_HANDS)

    def test_fastboot_device_present(self):
        self.world.mode = 'lk2nd'
        self.assertEqual(self.go('--phase', '0'), L.STOPPED)

    def test_image_hash_must_match_the_command_line(self):
        a = self.args('--phase', '0', hashes=False)
        a.image_sha256 = '0' * 64
        self.assertEqual(provision.run(a, F.FakeBackend(self.world), self.config, self.fleet, self.private,
                                       out=self.lines.append, interactive=False), L.STOPPED)

    def test_an_image_without_a_fleet_fix_is_refused(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        config, fleet, private, *_ = F.fixture(tmp.name, fixes=False)
        a = self.args('--phase', '0', hashes=False)
        self.assertEqual(provision.run(a, F.FakeBackend(self.world), config, fleet, private,
                                       out=self.lines.append, interactive=False), L.STOPPED)
        self.assertIn('wifi-powersave-off', self.text())

    def test_the_pinned_boot_file(self):
        L.BOOT_SHA256 = self.real[0]
        self.assertEqual(self.go('--phase', '0'), L.STOPPED)
        self.assertIn('not the tested one', self.text())

    def test_another_tablet_than_the_identified_one(self):
        self.go('--phase', '0')
        self.world.adb_serials = ['OTHER0000000000']
        self.assertEqual(self.go('--phase', '0'), L.STOPPED)


class Writes(Base):
    def test_boot_needs_approval_and_the_hash(self):
        self.go('--phase', '0')
        self.assertEqual(self.go('--phase', '1', approve=()), L.NEEDS_APPROVAL)
        self.assertEqual(self.go('--phase', '1', hashes=False), L.STOPPED)
        self.assertEqual(self.world.writes, [])

    def test_boot_runs_once(self):
        self.go('--phase', '0')
        self.world.samloader_rc = 1
        self.assertEqual(self.go('--phase', '1'), L.STOPPED)
        self.assertEqual(self.state()['phases']['1']['status'], 'failed')
        self.world.samloader_rc = 0
        self.world.mode = 'android'
        self.assertEqual(self.go('--phase', '1'), L.STOPPED)
        self.assertEqual(self.go(), L.STOPPED)
        self.assertEqual(self.world.writes, [('samloader', 'BOOT')])

    def test_boot_refuses_a_second_download_device(self):
        self.go('--phase', '0')
        self.world.extra_download_devices = 1
        self.assertEqual(self.go('--phase', '1'), L.STOPPED)
        self.assertEqual(self.world.writes, [])

    def to_lk2nd(self):
        self.go('--phase', '0')
        self.go('--phase', '1')

    def test_lk2nd_serial_must_be_this_unit(self):
        self.to_lk2nd()
        self.world.fastboot_serial = 'ZZZZZZZZZZZZ'
        self.assertEqual(self.go('--phase', '2', '--ready', 'lk2nd'), L.STOPPED)

    def test_lk2nd_product(self):
        self.to_lk2nd()
        self.world.fastboot_product = 'fastbootd'
        self.assertEqual(self.go('--phase', '2', '--ready', 'lk2nd'), L.STOPPED)

    def test_lk2nd_waits_for_hands_without_ready(self):
        self.to_lk2nd()
        self.assertEqual(self.go('--phase', '2'), L.NEEDS_HANDS)
        self.assertIn('lk2nd', self.text())

    def test_userdata_needs_approval_and_matching_hashes(self):
        self.to_lk2nd()
        self.go('--phase', '2', '--ready', 'lk2nd')
        self.assertEqual(self.go('--phase', '3', approve=('boot',)), L.NEEDS_APPROVAL)
        a = self.args('--phase', '3')
        a.image_sha256 = '1' * 64
        self.assertEqual(provision.run(a, F.FakeBackend(self.world), self.config, self.fleet, self.private,
                                       out=self.lines.append, interactive=False), L.STOPPED)
        self.assertEqual(self.world.writes, [('samloader', 'BOOT')])

    def test_userdata_runs_once(self):
        self.to_lk2nd()
        self.go('--phase', '2', '--ready', 'lk2nd')
        self.world.flash_rc = 1
        self.assertEqual(self.go('--phase', '3'), L.STOPPED)
        self.world.flash_rc = 0
        self.assertEqual(self.go('--phase', '3'), L.STOPPED)
        self.assertEqual(self.world.writes, [('samloader', 'BOOT'), ('fastboot', 'userdata')])


class AfterTheWrites(Base):
    def through(self, phase):
        for _ in range(3):              # it stops after each check, before the write that needs it
            r = self.go('--through', str(phase), '--ready', 'lk2nd')
            if r != L.NEEDS_APPROVAL:
                break
        self.assertEqual(r, L.DONE, self.text())

    def test_first_start_failures_stop(self):
        self.through(3)
        for facts in ({'guard_srcversion': 'BF6D19A6500733CB8A75791'}, {'fixes_missing': '1'},
                      {'grow_root_done': 'no'}, {'model': 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'},
                      {'serialno_sha256': '0' * 64}, {'speaker_level_done': 'no'}, {'failed_units': '2'}):
            self.world.first_start = facts
            self.assertEqual(self.go('--phase', '4'), L.STOPPED, facts)

    def test_wifi_files_must_match_the_reference(self):
        self.through(4)
        self.world.reference_prima = ['d' * 64] * 3
        self.assertEqual(self.go('--phase', '5'), L.STOPPED)
        self.assertIn('differ', self.text())

    def test_physical_check_follows_the_protocol_in_chat_mode(self):
        self.through(5)
        self.assertEqual(self.go('--phase', '6'), L.NEEDS_HANDS)
        self.assertNotIn('hw-touch', self.world.tablet_scripts)     # nothing listens before "ready"
        self.assertIn('--ready touch', self.text())
        self.assertEqual(self.go('--phase', '6', '--ready', 'touch'), L.NEEDS_HANDS)
        self.assertEqual(self.world.tablet_scripts.count('hw-touch'), 1)
        out = self.text()
        self.assertLess(out.index('START (touch)'), out.index('END (touch)'))
        self.assertIn('--result touch=', out)
        self.assertEqual(self.go('--phase', '6', '--result', 'touch=yes all fine'), L.NEEDS_HANDS)
        self.assertEqual(self.world.tablet_scripts.count('hw-touch'), 1)  # the answer re-runs nothing
        self.assertEqual(self.state()['physical']['touch']['person'], 'yes all fine')
        self.assertIn('--ready keys', self.lines[-1])

    def test_a_sensed_failure_stops_before_the_surface(self):
        self.through(5)
        self.world.sensed['keys'] = {'keys_down_and_up': 'home,power', 'keys_missing': 'volume-up,volume-down'}
        self.assertEqual(self.go('--phase', '6', auto=True), L.STOPPED)
        self.assertIn('1 of 5 did not pass', self.text())
        self.assertIn('  --redo keys\n', self.text())       # only the one that failed
        self.assertEqual(self.go(auto=True), L.STOPPED)
        self.assertFalse(self.world.installed)
        self.assertEqual(self.world.enrolled, [])

    def test_a_no_from_the_person_stops(self):
        self.through(5)
        a = ['--phase', '6']
        for t in ('touch', 'keys', 'sound', 'charger'):
            a += ['--ready', t, '--result', f'{t}={"no, nothing happened" if t == "sound" else "yes"}']
        self.assertEqual(self.go(*a), L.NEEDS_HANDS)       # the cameras need the tablet held up
        self.assertNotIn('hw-cameras', self.world.tablet_scripts)
        self.assertEqual(self.go(*a, '--ready', 'cameras'), L.STOPPED)
        self.assertIn('  --redo sound\n', self.text())

    def test_a_sample_panel_without_a_pi_and_then_a_real_room(self):
        self.through(5)
        self.assertEqual(self.go('--sample', auto=True), L.STOPPED)             # not before the hand checks
        self.assertEqual(self.go('--phase', '6', auto=True), L.DONE)
        self.assertEqual(self.go('--sample', auto=True), L.DONE, self.text())
        self.assertIn('tools/tryout/sample.py', self.world.sample)
        self.assertTrue(self.world.installed)
        self.assertEqual(self.world.enrolled, [])                               # no gateway of a house was asked anything
        self.assertEqual(self.go('--sample', auto=True), L.DONE, self.text())   # again is harmless
        self.assertEqual(self.go(auto=True), L.DONE, self.text())
        self.assertIsNone(self.world.sample)                                    # the real room came in its place
        self.assertTrue(self.world.installed)
        self.assertEqual(self.go('--sample', auto=True), L.STOPPED)

    def test_the_check_and_the_write_are_two_runs(self):
        self.assertEqual(self.go('--through', '4', '--ready', 'lk2nd'), L.NEEDS_APPROVAL)
        self.assertEqual(self.world.writes, [])
        self.assertEqual(self.go('--through', '4', '--ready', 'lk2nd'), L.NEEDS_APPROVAL)
        self.assertEqual(self.world.writes, [('samloader', 'BOOT')])
        self.assertEqual(self.go('--through', '4', '--ready', 'lk2nd'), L.DONE, self.text())
        self.assertIn('piece 9 written', self.text())

    def test_done_is_only_said_of_what_is_done(self):
        self.assertEqual(self.go('--through', '0'), L.DONE)
        self.assertNotIn('every phase is done', self.text())
        self.assertIn('Next is phase 1', self.text())
        del self.lines[:]
        self.assertEqual(self.go('--through', '0'), L.DONE)
        self.assertIn('nothing was run now', self.text())
        self.assertIn('--phase 0', self.text())
        self.assertEqual(self.go(auto=True), L.DONE, self.text())
        self.assertIn('every phase is done', self.text())

    def test_the_guard_in_the_image_is_known_before_anything_is_erased(self):
        images = Path(self.config['images'])
        manifest = next(images.glob('*.manifest.txt'))
        good = manifest.read_text()
        for bad in (good.replace(L.GUARD_SRCVERSION, 'BF6D19A6500733CB8A75791'), good.replace(f'charger_module_srcversion={L.GUARD_SRCVERSION}\n', '')):
            manifest.write_text(bad)
            self.assertEqual(self.go('--phase', '0'), L.STOPPED)
            self.assertIn('charging guard', self.lines[-1])
        manifest.write_text(good)
        self.through(2)
        manifest.write_text(good.replace(L.GUARD_SRCVERSION, 'BF6D19A6500733CB8A75791'))    # the image was made again since
        self.assertEqual(self.go('--phase', '3'), L.STOPPED)
        self.assertEqual(self.world.writes, [('samloader', 'BOOT')])

    def test_a_speaker_that_was_not_set_is_one_failure_with_its_cure(self):
        self.through(3)
        self.world.first_start = {'speaker_level_done': 'no', 'speaker_level_unit': 'exit-code', 'failed_units': '1', 'greeter': 'no',
                                  'failed_names': 'rupert-speaker-level.service', 'system_state': 'degraded', 'battery_temp_decic': '357'}
        self.assertEqual(self.go('--phase', '4'), L.STOPPED)
        self.assertEqual(self.text().count('  FAIL  '), 1)
        self.assertIn('the screen is blank', self.text())
        self.assertIn('restart', self.lines[-1])
        self.assertIn('above 35 C', self.text())
        self.world.first_start['failed_names'] += ' other.service'
        self.world.first_start['failed_units'] = '2'
        self.assertEqual(self.go('--phase', '4'), L.STOPPED)
        self.assertIn('FAIL  no failed services: other.service', self.text())

    def test_a_serial_the_tablet_does_not_give_is_said(self):
        self.through(3)
        self.world.first_start = {'serialno_sha256': 'absent'}
        self.assertEqual(self.go('--phase', '4'), L.DONE, self.text())
        self.assertIn('not checked: the serial number', self.text())

    def test_the_guard_in_words(self):
        self.assertEqual(self.go('--guard'), L.STOPPED)             # no Wi-Fi yet
        self.through(5)
        self.assertEqual(self.go('--guard'), L.DONE)
        self.assertIn('lets it charge; 29.1 C', self.text())
        for line, words in (('', 'NO GUARD'), ('profile=sm-t385-rev05-v1 reason=8 enabled=1', 'NO GUARD'),
                            (f'profile={L.GUARD_PROFILE} reason=1 enabled=0 pack_candidate_decic=280 gauge_decic=300', 'no wall charger'),
                            (f'profile={L.GUARD_PROFILE} reason=8 enabled=1 pack_candidate_decic=280 gauge_decic=410', 'unplug')):
            self.world.guard = line
            self.assertEqual(self.go('--guard'), L.STOPPED, line)
            self.assertIn(words, self.lines[-1])

    def test_the_pis_certificate_can_come_with_the_room(self):
        self.assertEqual(self.go('--through', '6', auto=True), L.DONE)
        ca = Path(self.tmp.name) / 'ca.pem'
        room = self.config['rooms']['room']
        room['ca_file'] = str(ca)
        for text in ('no certificate', '-----BEGIN CERTIFICATE-----\nx\n-----BEGIN PRIVATE KEY-----\n'):
            ca.write_text(text)
            self.assertEqual(self.go('--phase', '7', auto=True), L.STOPPED)
        ca.write_text('-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n')
        self.assertEqual(self.go('--phase', '7', auto=True), L.DONE, self.text())
        self.assertIn('bundle-ca-', ' '.join(' '.join(c) for c in self.world.commands))

    def test_an_older_record_of_the_persons_word_still_counts(self):
        self.assertEqual(self.go('--through', '6', auto=True), L.DONE)
        path = next(Path(self.tmp.name).rglob('*-provision-state.json'))
        state = json.loads(path.read_text())
        word = state['physical']['touch'].pop('person')
        state['physical']['touch']['someone'] = word
        path.write_text(json.dumps(state))
        self.assertEqual(self.go('--phase', '6'), L.DONE, self.text())
        self.assertIn('touch: recorded (tablet pass; you: %s)' % word, self.text())

    def test_surface_needs_room_and_approval(self):
        self.assertEqual(self.go('--through', '6', '--ready', 'lk2nd', auto=True), L.DONE)
        self.assertEqual(self.go('--phase', '7', approve=('boot', 'userdata')), L.NEEDS_APPROVAL)
        self.assertEqual(self.go('--phase', '7', room=None), L.STOPPED)
        self.assertEqual(self.go('--phase', '7', room='kitchen'), L.STOPPED)
        self.assertEqual(self.world.enrolled, [])
        self.assertFalse(self.world.installed)

    def test_a_room_may_name_the_layout_that_draws_it(self):
        import phase7
        asked = []

        class Ctx:
            args = type('A', (), {'room': 'den', 'bundle': None})
            store = type('S', (), {'write': lambda *a: None})()
            config = {'rooms': {'den': {'host': 'h', 'port': 9444, 'server_name': 'h', 'render': 'software', 'features': [],
                                        'enrol': {'command': ['x'], 'undo': ['x']}}}}

            def tablet(self, name, args, **kw):
                asked.append(args)
                return L.Result(0, 'stage=ready\n') if hasattr(L, 'Result') else type('R', (), {'rc': 0, 'out': 'stage=ready\n'})

            def say(self, *a):
                pass
        ctx = Ctx()
        phase7.stage(ctx, *phase7.room_profile(ctx), 'd')
        self.assertEqual(asked[-1][-1], '/var/lib/rupert-surface-stage')        # as before
        ctx.config['rooms']['den']['surface'] = 'kitchen'
        phase7.stage(ctx, *phase7.room_profile(ctx), 'd')
        self.assertEqual(asked[-1][-3:], ['/var/lib/rupert-surface-stage', '-', 'kitchen'])
        ctx.config['rooms']['den']['surface'] = 'Kitchen 2'
        with self.assertRaises(L.Stop):
            phase7.room_profile(ctx)


class TabletScripts(unittest.TestCase):
    scripts = sorted((HERE / 'tablet').glob('*.sh'))

    def test_syntax(self):
        for s in self.scripts:
            r = subprocess.run(['sh', '-n', str(s)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, f'{s.name}: {r.stderr}')

    def test_each_names_itself_for_the_fakes(self):
        for s in self.scripts:
            self.assertIn(f'# rupert-provision: {s.stem}', s.read_text(), s.name)

    def test_nothing_writes_a_partition(self):
        for s in self.scripts:
            text = s.read_text()
            for bad in ('dd ', 'mkfs', 'fastboot', 'samloader', 'resize2fs', 'parted', 'sgdisk', '--setrw',
                        'gta2slte', 'SM-T385', 'mount -o rw', 'mount -t ext4 -o rw'):
                self.assertNotIn(bad, text, f'{s.name}: {bad}')
        firmware = (HERE / 'tablet/wifi-firmware.sh').read_text()
        self.assertIn('blockdev --setro', firmware)
        self.assertIn('-o ro,noload', firmware)

    def test_no_script_prints_the_token(self):
        for s in self.scripts:
            if s.name == 'surface-token.sh':
                continue
            self.assertNotRegex(s.read_text(), r'print\([^)]*token[^)]*\)', s.name)
            self.assertNotRegex(s.read_text(), r'echo[^\n]*\$token', s.name)


class Bundle(unittest.TestCase):
    def test_bundle_is_verified_and_never_carries_a_credential(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            (p / 'session.sh').write_text('x\n')
            digest = hashlib.sha256(b'x\n').hexdigest()
            (p / 'SHA256SUMS').write_text(f'{digest}  session.sh\n')
            payload, label = phase7.bundle_payload(p)
            self.assertTrue(payload and re.fullmatch(r'[0-9a-f]{12}', label))
            (p / 'session.sh').write_text('changed\n')
            with self.assertRaises(L.Stop):
                phase7.bundle_payload(p)
            (p / 'session.sh').write_text('x\n')
            (p / 'client.json').write_text('{}')
            with self.assertRaises(L.Stop):
                phase7.bundle_payload(p)


class Judge(unittest.TestCase):
    def test_touch_needs_edges_and_most_of_the_grid(self):
        self.assertFalse(phase6.judge('touch', {'touch_grid': '16', 'touch_edges': '3'})[0])
        self.assertFalse(phase6.judge('touch', {'touch_grid': '8', 'touch_edges': '4'})[0])
        self.assertTrue(phase6.judge('touch', {'touch_grid': '12', 'touch_edges': '4'})[0])

    def test_charger_needs_the_guard_to_enable_without_a_hot_stop(self):
        good = {'guard_enabled_at_s': '9', 'hot_stop': 'no', 'guard_profile': L.GUARD_PROFILE}
        self.assertTrue(phase6.judge('charger', good)[0])
        self.assertFalse(phase6.judge('charger', {**good, 'guard_enabled_at_s': 'never'})[0])
        self.assertFalse(phase6.judge('charger', {**good, 'hot_stop': 'yes'})[0])
        self.assertFalse(phase6.judge('charger', {**good, 'guard_profile': 'sm-t385-v1'})[0])

    def test_cameras_say_nothing_about_quality(self):
        ok, summary = phase6.judge('cameras', {'camera_back_picture': 'present mean=38 spread=15',
                                               'camera_front_picture': 'black-or-flat mean=2 spread=1'})
        self.assertFalse(ok)
        self.assertNotIn('quality', summary)


class RealBackendLocally(unittest.TestCase):
    """The real backend, with local commands only (no adb, fastboot, ssh: nothing is contacted)."""

    def test_a_command_without_data_never_reads_the_terminal(self):
        r = L.RealBackend().run(['sh', '-c', 'cat; echo end'], timeout=10)
        self.assertEqual((r.rc, r.out), (0, 'end\n'))

    def test_a_pipe_hands_bytes_straight_to_the_second_command(self):
        rc_a, rc_b, out = L.RealBackend().pipe(['printf', 'not-shown-secret'], ['wc', '-c'])
        self.assertEqual((rc_a, rc_b, out.strip()), (0, 0, '16'))
        self.assertNotIn('secret', out)

    def test_timeout(self):
        r = L.RealBackend().run(['sleep', '5'], timeout=0.2)
        self.assertEqual(r.rc, 124)


class CommandLine(unittest.TestCase):
    def test_dry_run_walks_every_phase_and_exits_zero(self):
        r = subprocess.run([sys.executable, str(HERE / 'provision.py'), 'unit-c', '--dry-run'],
                           capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, 0, r.stdout[-2000:] + r.stderr)
        for n in range(9):
            self.assertIn(f'phase {n}: done', r.stdout)
        self.assertNotIn(F.SERIAL[:12], r.stdout)

    def test_unit_name(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            provision.parse_args(['Unit C'])

    def test_example_configuration_has_placeholders_only(self):
        text = (HERE / 'provision-t380.example.json').read_text()
        json.loads(text)
        self.assertIsNone(re.search(r'\b\d+\.\d+\.\d+\.\d+\b', text))
        hosts = set(re.findall(r'[a-z0-9-]+\.local\b', text))
        self.assertEqual(hosts, {'gateway.local'})


if __name__ == '__main__':
    unittest.main()
