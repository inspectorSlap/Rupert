"""Fakes for --dry-run and the tests: one pretend SM-T380 that moves from Android to Download
mode, lk2nd and Linux as the real one does, a pretend reference unit and gateway host, and the
Mac's adb, fastboot, samloader, ioreg and ssh answering for them. Nothing here contacts
anything. Every command still passes the real command policy (t380lib.check_command) first.
"""
import base64
import hashlib
import io
import json
import os
import re
import tempfile
from pathlib import Path

import t380lib as L

SERIAL = 'FAKE0SERIAL00001'          # 16 characters, like a Samsung serial
USB = 'usb-address.invalid'
GATEWAY_HOST = 'gateway.invalid'
WIFI_ADDRESS = '.'.join(['192', '0', '2', '44'])   # a documentation-range address, built at run time
PRIMA = ['a' * 64, 'b' * 64, 'c' * 64]


def partition_listing(boot=(23, 32768), userdata=48, count=48):
    names = ['BOOT', 'USERDATA', 'SYSTEM', 'RECOVERY', 'EFS', 'MODEM']
    names += [f'PART{i}' for i in range(count - len(names))]
    numbers = {'BOOT': boot[0], 'USERDATA': userdata, 'SYSTEM': 45, 'RECOVERY': 24}
    free = iter(n for n in range(1, 80) if n not in numbers.values())
    by_name, proc = [], ['major minor  #blocks  name', '']
    for name in names:
        n = numbers.get(name) or next(free)
        size = boot[1] if name == 'BOOT' else 11092339 if name == 'USERDATA' else 4096
        by_name.append(f'lrwxrwxrwx 1 root root 21 2018-01-01 00:00 {name} -> /dev/block/mmcblk0p{n}')
        proc.append(f' 179 {n} {size} mmcblk0p{n}')
    return '\n'.join(by_name), '\n'.join(proc)


class FakeWorld:
    """The pretend devices. Attributes change what they answer, for the failure tests."""

    def __init__(self):
        self.mode = 'android'            # android, download, lk2nd, linux
        self.adb_serials = [SERIAL]
        self.adb_state = 'device'
        self.adb_not_usb = []           # what adb lists for a port of this computer, not a tablet
        self.model, self.device, self.bootloader, self.soc = L.MODEL, L.DEVICE, L.FIRMWARE, L.SOC_ID
        self.unlock_allowed = '1'
        self.revision = '5'
        self.battery = 60
        self.partitions = partition_listing()
        self.extra_download_devices = 0
        self.samloader_rc = 0
        self.fastboot_serial = SERIAL[:L.LK2ND_SERIAL_CHARS]
        self.fastboot_product = L.LK2ND_PRODUCT
        self.flash_rc = 0
        self.restart_polls = 0
        self.first_start = {}            # overrides for first-start.sh facts
        self.fix_lines = None
        self.reference_prima = list(PRIMA)
        self.tablet_scripts = []         # names of the tablet scripts run, in order
        self.piped_into_mac = []         # anything a pipe handed back to the Mac process
        self.commands = []
        self.writes = []                 # (tool, partition)
        self.enrolled = []
        self.installed = False
        self.now = 1_800_000_000.0
        self.guard = 'profile=sm-t380-rev05-v1 reason=8 enabled=1 input_ceiling_ma=1500 pack_candidate_decic=284 gauge_decic=291'
        self.sensed = {}                 # overrides for the physical checks
        self.in_pipe = False
        self.token = None

    # ---- the backend interface (see t380lib.RealBackend)
    def sleep(self, seconds):
        self.now += seconds

    def run(self, argv, data=None, timeout=None):
        self.commands.append(list(argv))
        tool = Path(argv[0]).name
        handler = getattr(self, '_' + tool)
        return handler(list(argv[1:]), data)

    def pipe(self, src, dst):
        self.in_pipe = True
        try:
            a = self.run(src)
        finally:
            self.in_pipe = False
        # the Mac never holds the bytes: they go straight to the second command
        b = self.run(dst, data=a.out)
        return a.rc, b.rc, b.out

    def stream(self, argv, on_line, data=None, timeout=None):
        r = self.run(argv, data=data)
        for line in r.out.splitlines():
            on_line(line)
        return r

    # ---- adb
    def _adb(self, args, data):
        if args == ['devices']:
            rows = [f'{s}\t{self.adb_state}' for s in self.adb_serials] if self.mode == 'android' else []
            rows += self.adb_not_usb
            return L.Result(0, 'List of devices attached\n' + '\n'.join(rows) + '\n')
        serial, rest = args[1], args[2:]
        if serial not in self.adb_serials or self.mode != 'android':
            return L.Result(1, 'error: device not found\n')
        if rest == ['reboot', 'download']:
            self.mode = 'download'
            return L.Result(0, '')
        cmd = rest[1]
        props = {'ro.product.model': self.model, 'ro.product.device': self.device,
                 'ro.bootloader': self.bootloader, 'ro.build.version.release': '8.1.0',
                 'ro.boot.verifiedbootstate': 'green', 'ro.boot.flash.locked': '1',
                 'sys.oem_unlock_allowed': self.unlock_allowed, 'ro.boot.warranty_bit': '0',
                 'ro.revision': self.revision}
        if cmd.startswith('getprop '):
            return L.Result(0, props.get(cmd.split()[1], '') + '\r\n')
        if cmd == 'cat /sys/devices/soc0/soc_id':
            return L.Result(0, self.soc + '\n')
        if cmd.startswith('ls -l /dev/block/bootdevice/by-name'):
            return L.Result(0, self.partitions[0] + '\n')
        if cmd == 'cat /proc/partitions':
            return L.Result(0, self.partitions[1] + '\n')
        if cmd == 'dumpsys battery':
            return L.Result(0, f'Current Battery Service state:\n  level: {self.battery}\n')
        if cmd == 'dumpsys account':
            return L.Result(0, 'Accounts: 0\n')
        return L.Result(0, '')

    # ---- ioreg (macOS USB registry)
    def _ioreg(self, args, data):
        n = (1 if self.mode == 'download' else 0) + self.extra_download_devices
        block = '+-o SAMSUNG USB\n  "idProduct" = 26717\n  "idVendor" = 1256\n'
        other = '+-o Keyboard\n  "idProduct" = 1\n  "idVendor" = 1452\n'
        return L.Result(0, other + block * n)

    # ---- samloader
    def _samloader(self, args, data):
        if self.mode != 'download':
            return L.Result(1, 'Failed to detect compatible download-mode device.\n')
        self.writes.append(('samloader', args[4]))
        if self.samloader_rc == 0:
            self.mode = 'download-written'
        return L.Result(self.samloader_rc, 'Uploading BOOT\nDone\n' if self.samloader_rc == 0 else 'FAIL\n')

    # ---- fastboot
    def _fastboot(self, args, data):
        if args == ['devices']:
            if self.mode == 'download-written':
                # the person's restart into the bootloader happens while the run waits for it
                self.restart_polls += 1
                if self.restart_polls > 1:
                    self.mode = 'lk2nd'
            return L.Result(0, f'{self.fastboot_serial}\tfastboot\n' if self.mode == 'lk2nd' else '')
        if self.mode != 'lk2nd' or args[1] != self.fastboot_serial:
            return L.Result(1, '< waiting for device >\n')
        rest = args[2:]
        if rest[:1] == ['getvar']:
            values = {'product': self.fastboot_product, 'partition-size:userdata': '0x2a5000000',
                      'version-bootloader': 'next-5dacb3f-20231214-dirty', 'serialno': self.fastboot_serial}
            if rest[1] == 'all':
                return L.Result(0, '\n'.join(f'(bootloader) {k}:{v}' for k, v in values.items()) + '\n')
            return L.Result(0, f'{rest[1]}: {values.get(rest[1], "")}\nFinished.\n')
        if rest[:3] == ['-S', '256M', 'flash']:
            self.writes.append(('fastboot', rest[3]))
            if self.flash_rc:
                return L.Result(self.flash_rc, 'FAILED (remote: failed)\n')
            return L.Result(0, ''.join(f'Sending sparse userdata {i}/9\nWriting userdata OKAY\n' for i in range(1, 10)))
        if rest == ['reboot']:
            self.mode = 'linux'
            return L.Result(0, 'Rebooting\n')
        return L.Result(1, 'unknown\n')

    # ---- ssh: the new unit, the reference unit, the gateway host
    def _ssh(self, args, data):
        remote = args[-1]
        target = args[-2]
        if target.endswith(GATEWAY_HOST) and '@' in target:
            return self._gateway(remote, data)
        name = None
        if data and '# rupert-provision:' in data:
            name = re.findall(r'# rupert-provision: ([a-z0-9-]+)', data)[-1]
        m = re.search(r'echo ([A-Za-z0-9+/=]+) \| base64 -d', remote)
        if m:
            name = re.search(r'# rupert-provision: ([a-z0-9-]+)', base64.b64decode(m.group(1)).decode()).group(1)
        if target.endswith('@reference.invalid'):
            if 'cat ' in remote:
                return L.Result(0, '[connection]\nid=home\nuuid=00000000-0000-0000-0000-000000000000\n'
                                   'type=wifi\n[wifi-security]\npsk=not-a-real-one\n')
            if remote.startswith('sha256sum'):
                return L.Result(0, ''.join(f'{h}  /lib/firmware/wlan/prima/f{i}\n' for i, h in enumerate(self.reference_prima)))
            return L.Result(0, '')
        if self.mode != 'linux':
            return L.Result(255, 'ssh: connect to host: Connection refused\n')
        if remote == 'true':
            return L.Result(0, '')
        if remote == 'sudo -n systemctl reboot':
            return L.Result(0, '')
        if name is None:
            return L.Result(1, 'unexpected\n')
        self.tablet_scripts.append(name)
        return getattr(self, '_t_' + name.replace('-', '_'))(remote, data)

    def _gateway(self, remote, data):
        if remote.startswith('ss '):
            return L.Result(0, 'Recv-Q Send-Q Local Peer\n')
        if 'enroll' in remote or 'enrol' in remote:
            token = (data or '').strip()
            if not re.fullmatch(r'[A-Za-z0-9_-]{43}', token):
                return L.Result(1, 'enroll_device: nothing changed: token format\n')
            self.enrolled.append(remote)
            return L.Result(0, 'enroll_device: enrolled; devices=2 lamps_allowed=2 tv_allowed=2; backup kept\n')
        return L.Result(0, '')

    # ---- the tablet scripts, as the real unit would answer them
    def _t_first_start(self, remote, data):
        fixes = [a for a in remote.split("'") if a.startswith('/') and len(a.split()) == 3]
        facts = {'model': L.DT_MODEL, 'compatible': L.DT_COMPATIBLE, 'soc_id': L.SOC_ID,
                 'kernel': '7.1.3-msm89x7', 'hostname': 'rupert-surface-4', 'hostname_expected': 'yes',
                 'serialno_sha256': hashlib.sha256(SERIAL[:12].encode()).hexdigest(),
                 'guard_srcversion': L.GUARD_SRCVERSION, 'guard_profile_in_tree': L.GUARD_PROFILE,
                 'guard_line': f'profile={L.GUARD_PROFILE} reason=1 enabled=0 input_ceiling_ma=100 '
                               'pack_candidate_decic=290 gauge_decic=330',
                 'guard_module_file': 'present', 'guard_kernel_complaints': '0',
                 'root_size_kb': '10166000', 'root_free_kb': '7300000', 'grow_root_done': 'yes',
                 'speaker_level_done': 'yes', 'speaker_level_unit': 'success',
                 'fixes_checked': str(len(fixes)), 'fixes_missing': '0', 'stage_verifies': 'yes',
                 'surface_active': 'no', 'display': 'connected', 'touch_controller': '1',
                 'battery_capacity': '58', 'battery_temp_decic': '291', 'system_state': 'running',
                 'failed_units': '0', 'first_start_checks': 'done'}
        facts.update(self.first_start)
        return L.Result(0, ''.join(f'{k}={v}\n' for k, v in facts.items()))

    def _t_wifi_firmware(self, remote, data):
        return L.Result(0, 'wifi_firmware=copied\nsystem_unmounted=yes\n'
                        + ''.join(f'file.{i + 1}=f{i} {h}\n' for i, h in enumerate(PRIMA)) + 'files=3\n')

    def _t_wifi_join(self, remote, data):
        if data:
            self.piped_into_mac.append('setting went to the unit, not the Mac')
        return L.Result(0, 'wifi_setting=installed\nwifi_setting_mode=600 0:0\nwlan0_state=100 (connected)\n'
                        f'wifi_address={WIFI_ADDRESS}\nrouter_answers=3 of 3\nclock_synchronised=yes\n'
                        + ('gateway_name_resolves=yes\ngateway_port_answers=yes\n' if GATEWAY_HOST in remote else '')
                        + 'wifi_join=done\n')

    def _physical(self, name, facts):
        facts = {**facts, **self.sensed.get(name, {})}
        return L.Result(0, 'LISTENING\nWINDOW-CLOSED\n' + ''.join(f'{k}={v}\n' for k, v in facts.items()) + 'WINDOW-END\n')

    def _t_hw_touch(self, remote, data):
        return self._physical('touch', {'touch_contacts': 9, 'touch_samples': 1200, 'touch_across': '0-100',
                                        'touch_down': '0-100', 'touch_edges': 4, 'touch_grid': 16})

    def _t_hw_keys(self, remote, data):
        return self._physical('keys', {'keys_down_and_up': 'home,power,volume-down,volume-up', 'keys_missing': 'none'})

    def _t_hw_sound(self, remote, data):
        return self._physical('sound', {'speaker_level': '50%', 'recorded_seconds': '3.00', 'clipped': 0,
                                        'quiet_floor': 12.0, 'loudest': 900.0, 'replay_exit': 0})

    def _t_hw_charger(self, remote, data):
        return self._physical('charger', {'guard_profile': L.GUARD_PROFILE, 'supply_seen_at_s': 4,
                                          'guard_enabled_at_s': 10, 'guard_reasons': 'source,stabilizing,ready',
                                          'hot_stop': 'no', 'battery_ma_while_enabled': 610,
                                          'pack_decic': '270-274', 'gauge_decic': '337-357', 'battery_capacity': 57})

    def _t_hw_cameras(self, remote, data):
        facts = {'camera_back_frames': 240, 'camera_back_picture': 'present mean=38 spread=15',
                 'camera_front_frames': 200, 'camera_front_picture': 'present mean=111 spread=72',
                 'frames_deleted': 'yes'}
        facts.update(self.sensed.get('cameras', {}))
        return L.Result(0, ''.join(f'{k}={v}\n' for k, v in facts.items()))

    def _t_surface_bundle(self, remote, data):
        return L.Result(0, 'bundle=unpacked\nbundle_files=16\n')

    def _t_surface_stage(self, remote, data):
        self.token = 'Tk' * 21 + 'x'
        return L.Result(0, 'credential=created\nstage=ready\nstage_files=17\n'
                           'unit_summary=surface=room render=software gateway-port=9446 features=tv\n')

    def _t_sample_install(self, remote, data):
        import base64, tarfile
        with tarfile.open(fileobj=io.BytesIO(base64.b64decode(data)), mode='r:gz') as tar:
            self.sample = {m.name for m in tar.getmembers()}
        return L.Result(0, 'sample=installed\n')

    def _t_guard(self, remote, data):
        return L.Result(0, f'guard_line={self.guard}\nbattery_ma=410\nbattery_capacity=97\n')

    def _t_sample_panel(self, remote, data):
        return L.Result(0, f'panel={"on" if self.installed else "off"}\n')

    def _t_sample_enrol(self, remote, data):
        return L.Result(0, 'enrol=done\nlistens=127.0.0.1:8123 127.0.0.1:9444 \n')

    def _t_sample_remove(self, remote, data):
        self.sample, self.installed = None, False
        return L.Result(0, 'sample=removed\n')

    def _t_surface_token(self, remote, data):
        if not self.in_pipe:
            raise AssertionError('the token script ran outside a pipe')
        return L.Result(0, self.token + '\n')

    def _t_surface_install(self, remote, data):
        self.installed = True
        return L.Result(0, 'install-unit: installed\naccept-unit: KEPT\ninstall=kept\ngateway_connections=1\n'
                           'unit_summary=surface=room render=software gateway-port=9446 features=tv\n'
                           'staged_credential_removed=yes\n')


class FakeBackend:
    def __init__(self, world):
        self.world = world

    def run(self, argv, data=None, timeout=None):
        return self.world.run(argv, data=data, timeout=timeout)

    def pipe(self, src, dst):
        return self.world.pipe(src, dst)

    def stream(self, argv, on_line, data=None, timeout=None):
        return self.world.stream(argv, on_line, data=data, timeout=timeout)

    def sleep(self, seconds):
        self.world.sleep(seconds)

    def now(self):
        return self.world.now


def fixture(directory, unit='unit-c', host='rupert-surface-4', fixes=True):
    """Stand-in files in DIRECTORY: a BOOT file, a unit image, its manifest, a private
    configuration and a fleet file. Returns (config, fleet_path, private_dir, image_sha256,
    boot_sha256)."""
    d = Path(directory)
    images = d / 'images'
    images.mkdir(parents=True)
    boot = images / L.BOOT_FILE
    boot.write_bytes(b'stand-in lk2nd image\n' * 64)
    image = images / f'samsung-gta2swifi-{unit}.img'
    image.write_bytes(b'stand-in unit image\n' * 4096)
    image_sha = L.sha256_file(image)
    fix_text = ''.join(f'wifi_powersave_dropin=644 0:0 sha256={f["sha256"]}\n' for f in L.load_fixes()) if fixes else ''
    (images / f'samsung-gta2swifi-{unit}.manifest.txt').write_text(
        f'unit={unit}\nhostname={host}\netc_deviceinfo=deviceinfo_dtb="qcom/msm8917-samsung-gta2swifi"\n'
        'fdt_line=fdt /msm8917-samsung-gta2swifi.dtb\nt385_top_level_dtb_present=no\n'
        'credential_in_image=0\nsurface_active=no\n'
        f'charger_module_srcversion={L.GUARD_SRCVERSION}\n' + fix_text
        + f'image_bytes={image.stat().st_size}\nimage_sha256={image_sha}\n')
    private = d / 'private'
    private.mkdir(mode=0o700)
    (private / 'second-tablet').mkdir(mode=0o700)
    ref = private / 'reference'
    ref.mkdir()
    (ref / 'known_hosts').write_text('reference.invalid ssh-ed25519 AAAA\n')
    fleet = private / 'fleet.json'
    fleet.write_text(json.dumps({'format': 'rupert-fleet/1', 'gateway': {'ssh': f'pi@{GATEWAY_HOST}'},
                                 'units': {'t380-a': {'model': 'SM-T380', 'room': 'bedroom', 'user': 'user',
                                                      'known_hosts': 'reference/known_hosts', 'host_key_alias': None,
                                                      'address': {'method': 'fixed', 'value': 'reference.invalid'}}}},
                                indent=2))
    config = {'format': 'rupert-provision-t380/1', 'usb_address': USB, 'identity_file': None,
              'login_user': 'user', 'samloader': str(d / 'samloader'), 'images': str(images),
              'wifi': {'source_unit': 't380-a'},
              'gateway_check': {'host': GATEWAY_HOST, 'port': 9443},
              'rooms': {'room': {'host': GATEWAY_HOST, 'port': 9446, 'server_name': GATEWAY_HOST,
                                 'render': 'software', 'features': ['tv'],
                                 'enrol': {'command': ['sudo', '-n', 'enroll-room', 'room', '{device_id}'],
                                           'undo': ['sudo', '-n', 'enroll-room', 'room', '{device_id}', '--remove']}}}}
    return config, fleet, private / 'second-tablet', image_sha, L.sha256_file(boot), boot.stat().st_size


def dry_run(args):
    """Walk every phase against the fakes, in a throw-away directory; contacts nothing."""
    import provision
    print('DRY RUN: fakes for adb, fastboot, samloader, ioreg and ssh; stand-in files in a temporary '
          'directory; nothing is contacted and nothing is written outside it.')
    with tempfile.TemporaryDirectory(prefix='provision-t380-dry-') as tmp:
        config, fleet, private, image_sha, boot_sha, boot_bytes = fixture(tmp, unit=args.unit)
        real = (L.BOOT_SHA256, L.BOOT_BYTES)
        L.BOOT_SHA256, L.BOOT_BYTES = boot_sha, boot_bytes   # the stand-in BOOT file
        print(f'(the stand-in BOOT file replaces the pinned hash {real[0][:12]}… for this dry run only)')
        try:
            world = FakeWorld()
            args.approve_write = ['boot', 'userdata', 'enrol']
            args.boot_sha256, args.image_sha256 = boot_sha, image_sha
            args.room = args.room or 'room'
            args.phase = None
            return provision.run(args, FakeBackend(world), config, fleet, private, interactive=False)
        finally:
            L.BOOT_SHA256, L.BOOT_BYTES = real
