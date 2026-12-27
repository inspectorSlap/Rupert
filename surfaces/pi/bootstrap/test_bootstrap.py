"""pi/bootstrap: the rebuild phases and the backup, offline, against a pretend Pi in a temporary
directory. Nothing here runs a command on this machine that changes anything, or contacts a host.

    python3 -m unittest discover -s pi/bootstrap -p 'test_*.py'
"""
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import bootstrap as b  # noqa: E402

KEY = 'ssh-ed25519 AAAAfixture-not-a-key mac\n'
PI_JSON = {'format': 'rupert-pi/1', 'account': 'raspberrypi', 'interface': 'wlan0',
           'tls_name': 'gateway.local', 'rooms': {'familyroom': 9444, 'kitchen': 9445}}


class FakeHost(b.Host):
    """A pretend Pi: files under a temporary root, canned answers to read-only commands, and a
    record of every change (a change may also have an effect on the pretend files)."""

    def __init__(self, root, dry_run=False):
        super().__init__(root, dry_run, out=io.StringIO())
        self.answers = {}
        self.effects = {}
        self.ran = []

    def probe(self, cmd):
        for key, answer in self.answers.items():
            if tuple(cmd[:len(key)]) == key:
                return answer
        return 1, ''

    def change(self, cmd, what):
        self.planned.append(what)
        if self.dry_run:
            self.say(f'    would: {what}')
            return 0, ''
        self.ran.append(cmd)
        for key, effect in self.effects.items():
            if key in ' '.join(cmd):
                effect(cmd)
        return 0, ''

    def text(self):
        return self.out.getvalue()


def write(host, path, text, mode=None):
    f = host.path(path)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(text)
    if mode is not None:
        os.chmod(f, mode)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name) / 'root'
        self.private = Path(self.tmp.name) / 'private'
        self.private.mkdir(mode=0o700)
        os.chmod(self.private, 0o700)
        (self.private / 'pi.json').write_text(json.dumps(PI_JSON))
        self.h = FakeHost(root)
        write(self.h, '/proc/device-tree/model', 'Raspberry Pi 3 Model B Rev 1.2\0')
        write(self.h, '/etc/os-release', 'ID=debian\nVERSION_ID="13"\n')
        write(self.h, '/home/raspberrypi/.ssh/authorized_keys', KEY)
        write(self.h, '/boot/firmware/cmdline.txt', 'console=tty1 root=PARTUUID=x rootwait\n')
        self.ctx = b.Context(self.h, self.private)

    def tearDown(self):
        self.tmp.cleanup()

    def make_done(self):
        """Every phase's end state on the pretend Pi."""
        h = self.h
        fw = b.REPO / 'pi/firewall'
        for src, dst in ((b.FILES / '10-rupert-keys-only.conf', '/etc/ssh/sshd_config.d/10-rupert-keys-only.conf'),
                         (b.FILES / '52rupert-unattended', '/etc/apt/apt.conf.d/52rupert-unattended'),
                         (b.FILES / '20auto-upgrades', '/etc/apt/apt.conf.d/20auto-upgrades'),
                         (fw / 'rupert-firewall.sh', '/usr/local/sbin/rupert-firewall'),
                         (fw / 'rupert-firewall.service', '/etc/systemd/system/rupert-firewall.service')):
            write(h, dst, src.read_text())
        write(h, '/sys/fs/cgroup/cgroup.controllers', 'cpuset cpu io memory pids\n')
        write(h, f'{b.HA_DIR}/.storage/core.config_entries',
              json.dumps({'data': {'entries': [{'domain': 'cync'}, {'domain': 'lutron_caseta'}]}}))
        write(h, f'{b.HA_DIR}/image-digest.txt', b.PINNED + '\n')
        write(h, f'{b.HA_DIR}/publish', 'lan\n')
        write(h, '/var/lib/rupert-cync-routing/restore.sh', '#!/bin/sh\n')
        write(h, '/etc/systemd/system/rupert-home-assistant-boot.service', '[Unit]\n')
        write(h, '/etc/systemd/system/rupert-gateway.service', '[Unit]\n')
        for room in PI_JSON['rooms']:
            write(h, f'/etc/systemd/system/rupert-gateway-{room}.service', '[Unit]\n')
        for name in b.REFRESHED:
            write(h, f'/opt/rupert-gateway/{name}', (b.REPO / 'gateway' / name).read_text())
        h.answers = {
            ('dpkg-query',): (0, 'install ok installed'),
            ('systemctl', 'is-enabled', 'rupert-firewall.service'): (0, 'enabled'),
            ('systemctl', 'is-active'): (3, 'inactive'),
            ('docker', 'info'): (0, ''),
            ('docker', 'container', 'inspect'): (0, '[]'),
            ('docker', 'exec'): (0, b.FRAME_REPAIRED + '  /x'),
            ('systemctl', 'is-enabled', 'rupert-home-assistant-boot.service'): (0, 'enabled'),
            ('systemctl', 'show', 'rupert-gateway'): (0, 'python3 server.py --tv-config x --light-group-entity y'),
        }


class Preflight(Base):
    def test_refuses_another_model(self):
        write(self.h, '/proc/device-tree/model', 'Raspberry Pi 4 Model B\0')
        self.assertEqual(b.run(self.ctx), 2)
        self.assertIn('REFUSED: not the expected Pi model', self.h.text())
        self.assertEqual(self.h.planned, [])

    def test_takes_a_pi_5(self):
        write(self.h, '/proc/device-tree/model', 'Raspberry Pi 5 Model B Rev 1.1\0')
        b.run(self.ctx)
        self.assertNotIn('not the expected Pi model', self.h.text())

    def test_refuses_without_an_ssh_key(self):
        write(self.h, '/home/raspberrypi/.ssh/authorized_keys', '# none\n')
        self.assertEqual(b.run(self.ctx), 2)
        self.assertIn('lock everyone out', self.h.text())

    def test_refuses_a_private_directory_others_can_read(self):
        os.chmod(self.private, 0o755)
        self.assertEqual(b.run(self.ctx), 2)
        self.assertIn('owner-only', self.h.text())

    def test_pi_json_is_checked(self):
        for bad in ({**PI_JSON, 'format': 'x'}, {**PI_JSON, 'tls_name': 'Bad Name'},
                    {**PI_JSON, 'rooms': {'bedroom': 9446}}, {**PI_JSON, 'rooms': {'a': 9444, 'b': 9444}},
                    {**PI_JSON, 'rooms': {'den': 9443}}):
            (self.private / 'pi.json').write_text(json.dumps(bad))
            with self.assertRaises(b.Stop) as stop:
                b.load_pi_json(self.private / 'pi.json')
            self.assertEqual(stop.exception.code, 2, bad)


class Phases(Base):
    def test_a_done_pi_changes_nothing_twice(self):
        self.make_done()
        for _ in range(2):
            self.assertEqual(b.run(self.ctx), 0, self.h.text())
        self.assertEqual(self.h.planned, [])
        self.assertIn('all phases done', self.h.text())

    def test_fresh_pi_dry_run_plans_and_waits_for_the_reboot(self):
        self.h.dry_run = True
        self.assertEqual(b.run(self.ctx), 3)
        text = self.h.text()
        self.assertIn('install /etc/ssh/sshd_config.d/10-rupert-keys-only.conf', text)
        self.assertIn('apt-get install unattended-upgrades', text)
        self.assertIn('WAITING: the memory controller needs a reboot', text)
        # The dry run changed nothing.
        self.assertFalse(self.h.path('/etc/ssh/sshd_config.d/10-rupert-keys-only.conf').exists())
        self.assertNotIn('cgroup_enable=memory', self.h.path('/boot/firmware/cmdline.txt').read_text())
        self.assertEqual(self.h.ran, [])

    def test_keys_only_installs_and_reloads(self):
        self.h.answers = {('sshd', '-t'): (0, '')}
        self.assertEqual(b.ssh_keys_only(self.ctx), b.CHANGED)
        self.assertEqual(self.h.path('/etc/ssh/sshd_config.d/10-rupert-keys-only.conf').read_text(),
                         (b.FILES / '10-rupert-keys-only.conf').read_text())
        self.assertEqual(self.h.ran, [['systemctl', 'reload', 'ssh']])
        self.assertEqual(b.ssh_keys_only(self.ctx), b.DONE)

    def test_keys_only_takes_the_file_back_when_sshd_refuses_it(self):
        self.h.answers = {('sshd', '-t'): (1, 'bad')}
        with self.assertRaises(b.Stop) as stop:
            b.ssh_keys_only(self.ctx)
        self.assertEqual(stop.exception.code, 1)
        self.assertFalse(self.h.path('/etc/ssh/sshd_config.d/10-rupert-keys-only.conf').exists())
        self.assertEqual(self.h.ran, [])

    def test_memory_appends_once_with_a_backup(self):
        before = self.h.path('/boot/firmware/cmdline.txt').read_text()
        for _ in range(2):
            with self.assertRaises(b.Stop) as stop:
                b.memory(self.ctx)
            self.assertEqual(stop.exception.code, 3)
        after = self.h.path('/boot/firmware/cmdline.txt').read_text()
        self.assertEqual(after.split().count('cgroup_enable=memory'), 1)
        self.assertEqual(self.h.path('/boot/firmware/cmdline.txt.before-rupert-memcg').read_text(), before)
        write(self.h, '/sys/fs/cgroup/cgroup.controllers', 'cpu memory\n')
        self.assertEqual(b.memory(self.ctx), b.DONE)

    def test_firewall_waits_to_be_kept_and_does_not_reload_while_its_undo_runs(self):
        with self.assertRaises(b.Stop) as stop:
            b.firewall(self.ctx)
        self.assertEqual(stop.exception.code, 3)
        self.assertEqual(len(self.h.ran), 1)
        self.assertIn('--keep', str(stop.exception))
        self.make_done()
        self.h.ran.clear()
        self.h.answers[('systemctl', 'is-active')] = (0, 'active')
        with self.assertRaises(b.Stop):
            b.firewall(self.ctx)
        self.assertEqual(self.h.ran, [])
        self.h.answers[('systemctl', 'is-active')] = (3, 'inactive')
        self.assertEqual(b.firewall(self.ctx), b.DONE)

    def test_home_assistant_config_is_restored_only_where_there_is_none(self):
        (self.private / 'home-assistant-config.tar').write_bytes(b'')
        self.assertEqual(b.ha_config(self.ctx), b.CHANGED)
        self.assertEqual([c[0] for c in self.h.ran], ['install', 'tar'])
        self.h.ran.clear()
        write(self.h, f'{b.HA_DIR}/.storage/x', '{}')
        self.assertEqual(b.ha_config(self.ctx), b.DONE)
        self.assertEqual(self.h.ran, [])

    def test_a_container_on_another_image_is_refused(self):
        self.h.answers = {('docker', 'container', 'inspect'): (0, '[]')}
        write(self.h, f'{b.HA_DIR}/image-digest.txt', 'ghcr.io/home-assistant/home-assistant@sha256:' + '0' * 64)
        with self.assertRaises(b.Stop) as stop:
            b.ha_container(self.ctx)
        self.assertEqual(stop.exception.code, 2)

    def test_the_trial_installer_must_pull_the_pinned_image(self):
        self.h.effects = {'install_trial.sh': lambda cmd: write(self.h, f'{b.HA_DIR}/image-digest.txt', b.PINNED + '\n')}
        self.assertEqual(b.ha_container(self.ctx), b.CHANGED)
        self.h.effects = {'install_trial.sh': lambda cmd: write(self.h, f'{b.HA_DIR}/image-digest.txt', 'other\n')}
        with self.assertRaises(b.Stop) as stop:
            b.ha_container(self.ctx)
        self.assertEqual(stop.exception.code, 2)

    def test_integrations_wait_for_cync(self):
        with self.assertRaises(b.Stop) as stop:
            b.ha_integrations(self.ctx)
        self.assertEqual(stop.exception.code, 3)
        self.assertIn('Rupert gateways', str(stop.exception))
        write(self.h, f'{b.HA_DIR}/.storage/core.config_entries', json.dumps({'data': {'entries': [{'domain': 'cync'}]}}))
        self.assertEqual(b.ha_integrations(self.ctx), b.DONE)

    def test_frame_repair_waits_while_its_rollback_is_armed(self):
        self.h.answers = {('docker', 'exec'): (0, b.FRAME_REPAIRED + '  f'), ('systemctl', 'is-active'): (0, 'active')}
        with self.assertRaises(b.Stop) as stop:
            b.cync_frame(self.ctx)
        self.assertEqual(stop.exception.code, 3)
        self.assertEqual(self.h.ran, [])
        self.h.answers[('systemctl', 'is-active')] = (3, 'inactive')
        self.assertEqual(b.cync_frame(self.ctx), b.DONE)

    def test_frame_repair_refuses_a_backup_without_the_repair(self):
        self.h.answers = {('docker', 'exec'): (0, b.FRAME_ORIGINAL + '  f')}
        write(self.h, '/var/lib/rupert-cync-frame-trial/tcp_manager.original.py', 'x')
        with self.assertRaises(b.Stop) as stop:
            b.cync_frame(self.ctx)
        self.assertEqual(stop.exception.code, 2)

    def test_lan_and_boot_starter_stage_the_reviewed_files(self):
        self.assertEqual(b.ha_lan(self.ctx), b.CHANGED)
        stage = Path(self.h.ran[-1][-1])
        self.assertEqual(sorted(p.name for p in stage.iterdir()), ['SHA256SUMS', 'start_on_boot.py'])
        for line in (stage / 'SHA256SUMS').read_text().splitlines():
            digest, name = line.split('  ')
            self.assertEqual(b.sha256(stage / name), digest)
        self.assertEqual(b.ha_boot(self.ctx), b.CHANGED)
        stage = Path(self.h.ran[-1][-1])
        self.assertEqual(sorted(p.name for p in stage.iterdir()),
                         ['SHA256SUMS', 'rupert-home-assistant-boot.service', 'start_on_boot.py'])

    def test_gateway_keeps_a_saved_ca_and_needs_the_bedroom_files(self):
        with self.assertRaises(b.Stop) as stop:
            b.gateway(self.ctx)
        self.assertEqual(stop.exception.code, 2)
        bedroom = self.private / 'gateway-bedroom'
        bedroom.mkdir()
        for name in ('devices.json', 'room.json'):
            (bedroom / name).write_text('{}')
        (self.private / 'gateway-ca.tar').write_bytes(b'')
        self.ctx.config = PI_JSON
        self.assertEqual(b.gateway(self.ctx), b.CHANGED)
        self.assertIn('restore the gateway CA', ' '.join(self.h.planned))
        cmd = self.h.ran[-1]
        self.assertEqual(cmd[2:], ['raspberrypi', 'wlan0', 'gateway.local'])
        stage = Path(cmd[1]).parent
        self.assertEqual(oct(os.stat(stage / 'devices.json').st_mode & 0o777), '0o600')
        self.assertTrue((stage / 'install_home_gateway.sh').is_file())
        # Everything the installer reads from its stage is there.
        for name in b.GATEWAY_CODE:
            self.assertTrue((stage / name).is_file(), name)

    def test_bedroom_waits_for_its_chain(self):
        with self.assertRaises(b.Stop) as stop:
            b.bedroom(self.ctx)
        self.assertEqual(stop.exception.code, 3)

    def test_rooms_install_each_missing_instance_from_its_private_stage(self):
        self.ctx.config = PI_JSON
        with self.assertRaises(b.Stop) as stop:
            b.rooms(self.ctx)
        self.assertEqual(stop.exception.code, 2)
        for room in PI_JSON['rooms']:
            (self.private / 'rooms' / room).mkdir(parents=True)
            (self.private / 'rooms' / room / 'SHA256SUMS').write_text('')
        write(self.h, '/etc/systemd/system/rupert-gateway-familyroom.service', '[Unit]\n')
        self.assertEqual(b.rooms(self.ctx), b.CHANGED)
        self.assertEqual(len(self.h.ran), 1)
        self.assertEqual(self.h.ran[0][2:4], ['kitchen', '9445'])

    def test_code_refreshes_only_what_differs(self):
        self.make_done()
        write(self.h, '/opt/rupert-gateway/tv.py', '# older\n')
        self.assertEqual(b.code(self.ctx), b.CHANGED)
        self.assertIn('tv.py', self.h.planned[-1])
        stage = Path(self.h.ran[-1][2])
        self.assertTrue((stage / 'refresh_gateway.sh').is_file())
        self.assertIn('refresh_gateway.sh', (stage / 'SHA256SUMS').read_text())

    def test_phase_and_through(self):
        self.make_done()
        self.assertEqual(b.run(self.ctx, only='docker'), 0)
        self.assertEqual(self.h.text().count('== '), 2)
        self.h.out = io.StringIO()
        self.assertEqual(b.run(self.ctx, through='memory'), 0)
        self.assertEqual(self.h.text().count('== '), 4)


NEW = {'format': 'rupert-pi/1', 'house': 'new', 'account': 'panels', 'interface': 'eth0', 'tls_name': 'panels.local',
       'timezone': 'America/Chicago'}


class NewHouse(Base):
    """"house": "new": a Pi that never had a gateway (docs/build/4-pi.md)."""

    def setUp(self):
        super().setUp()
        self.config = dict(NEW)
        self.save()
        write(self.h, '/etc/hostname', 'panels\n')
        write(self.h, '/usr/share/zoneinfo/America/Chicago', 'TZif')
        write(self.h, '/sys/class/net/eth0/address', '')
        write(self.h, '/home/panels/.ssh/authorized_keys', KEY)

    def save(self):
        (self.private / 'pi.json').write_text(json.dumps(self.config))

    def done(self):
        self.make_done()
        write(self.h, '/etc/systemd/system/rupert-firewall.service.d/interface.conf', '[Service]\nEnvironment=RUPERT_FW_IFACE=eth0\n')
        write(self.h, f'{b.HA_DIR}/.storage/onboarding', json.dumps({'data': {'done': ['user', 'core_config', 'analytics', 'integration']}}))
        self.h.path(f'{b.HA_DIR}/publish').unlink()

    def test_the_example_loads_once_its_account_is_filled_in(self):
        with self.assertRaises(b.Stop):
            b.load_pi_json(HERE / 'pi.new-house.example.json')
        text = (HERE / 'pi.new-house.example.json').read_text().replace('YOUR-PI-ACCOUNT', 'panels')
        (self.private / 'pi.json').write_text(text)
        self.assertEqual(b.load_pi_json(self.private / 'pi.json')['house'], 'new')

    def test_preflight_uses_its_own_account_and_checks_what_was_typed(self):
        self.assertEqual(b.run(self.ctx, only='preflight'), 0, self.h.text())
        for key, value, words in (('account', 'someone', 'no someone account'), ('tls_name', 'gateway.local', 'panels.local'),
                                  ('timezone', 'Mars/Base', 'timezone'), ('interface', 'eth7', 'interface'),
                                  ('rooms', {'kitchen': 9444}, 'first tablet'), ('cync', 'yes', 'true or false'),
                                  ('account', 'root', 'unprivileged'), ('house', 'old', 'house')):
            self.config = {**NEW, key: value}
            self.save()
            self.h.out = io.StringIO()
            self.assertEqual(b.run(self.ctx, only='preflight'), 2, key)
            self.assertIn(words, self.h.text())

    def test_a_done_house_changes_nothing(self):
        self.done()
        self.assertEqual(b.run(self.ctx), 0, self.h.text())
        self.assertEqual(self.h.planned, [])

    def test_the_firewall_and_the_clock_are_this_houses(self):
        self.ctx.config = NEW
        with self.assertRaises(b.Stop):
            b.firewall(self.ctx)
        self.assertEqual(self.h.ran[0][:2], ['env', 'RUPERT_FW_IFACE=eth0'])
        self.assertIn('RUPERT_FW_IFACE=eth0', self.h.path('/etc/systemd/system/rupert-firewall.service.d/interface.conf').read_text())
        self.h.ran.clear()
        self.h.effects = {'install_trial.sh': lambda cmd: write(self.h, f'{b.HA_DIR}/image-digest.txt', b.PINNED + '\n')}
        b.ha_container(self.ctx)
        self.assertEqual(self.h.ran[0][:2], ['env', 'RUPERT_TIMEZONE=America/Chicago'])

    def test_it_waits_for_the_owner_and_not_for_cync(self):
        self.ctx.config = NEW
        with self.assertRaises(b.Stop) as stop:
            b.ha_integrations(self.ctx)
        self.assertEqual(stop.exception.code, 3)
        self.assertIn('panels@panels.local', str(stop.exception))
        self.done()
        self.assertEqual(b.ha_integrations(self.ctx), b.DONE)
        self.assertEqual(b.cync_frame(self.ctx), b.DONE)
        self.assertEqual(b.cync_routing(self.ctx), b.DONE)
        self.ctx.config = {**NEW, 'cync': True}
        self.h.path('/var/lib/rupert-cync-routing/restore.sh').unlink()
        self.assertEqual(b.cync_routing(self.ctx), b.DONE)
        self.assertIn('not yet', self.h.text())
        write(self.h, '/etc/rupert-gateway-kitchen/lights.json', '{}')
        self.assertEqual(b.cync_routing(self.ctx), b.CHANGED)
        self.assertTrue(self.h.ran[-1][1].startswith('RUPERT_WATCH_LIGHTS=') and self.h.ran[-1][1].endswith('rupert-gateway-kitchen/lights.json'))

    def test_the_gateway_is_every_module_and_no_room(self):
        self.ctx.config = NEW
        self.assertEqual(b.gateway(self.ctx), b.CHANGED)
        cmd = self.h.ran[-1]
        self.assertEqual(cmd[2:], ['panels', 'eth0', 'panels.local', 'http://127.0.0.1:8123'])
        stage = Path(cmd[1]).parent
        for name in b.REFRESHED + ['renew_certificate.py']:
            self.assertEqual((stage / name).read_bytes(), (b.REPO / 'gateway' / name).read_bytes(), name)
        self.assertEqual(b.bedroom(self.ctx), b.DONE)

    def test_home_assistant_stays_on_the_pi_unless_asked(self):
        self.ctx.config = NEW
        self.assertEqual(b.ha_lan(self.ctx), b.DONE)
        self.ctx.config = {**NEW, 'home_assistant_on_lan': True}
        with self.assertRaises(b.Stop) as stop:
            b.ha_lan(self.ctx)
        self.assertEqual(stop.exception.code, 3)
        self.assertEqual(self.h.ran, [])
        token = 'invented-home-assistant-token-0001'
        (self.private / 'home-assistant-token').write_text(token + '\n')
        seen = {}

        def opened(cmd):
            path = Path(cmd[1].split('=', 1)[1])
            seen.update(json.loads(path.read_text()), mode=path.stat().st_mode & 0o777, path=path)
        self.h.effects = {'open_home_assistant_lan.sh': opened}
        self.assertEqual(b.ha_lan(self.ctx), b.CHANGED)
        self.assertEqual((seen['token'], seen['bindings'], seen['mode']), (token, {}, 0o600))
        self.assertFalse(seen['path'].exists())
        self.assertNotIn(token, ' '.join(' '.join(c) for c in self.h.ran) + self.h.text())


class Files(unittest.TestCase):
    def test_the_lists_are_the_installers_own(self):
        for name in ('protocol_validators.py', 'room.py', 'capabilities/__init__.py', 'capabilities/tv.py'):
            self.assertIn(name, b.GATEWAY_CODE)
            self.assertIn(name, b.REFRESHED)
        self.assertIn('tv-titles/launch-table.json', b.REFRESHED)
        self.assertGreater(len(b.REFRESHED), 40)

    def test_what_reads_the_lamps_or_needs_every_module_comes_after_the_bedroom(self):
        at = b.NAMES.index
        self.assertLess(at('ha-boot'), at('ha-lan'))
        for name in ('cync-routing', 'ha-lan', 'code', 'rooms'):
            self.assertLess(at('bedroom'), at(name))
        self.assertLess(at('code'), at('rooms'))

    def test_keys_only_file(self):
        lines = [l for l in (b.FILES / '10-rupert-keys-only.conf').read_text().splitlines() if l and not l.startswith('#')]
        self.assertEqual(lines, ['PasswordAuthentication no', 'KbdInteractiveAuthentication no',
                                 'PermitRootLogin no', 'AuthenticationMethods publickey'])

    def test_docker_never_updates_unattended_and_no_automatic_reboot(self):
        text = (b.FILES / '52rupert-unattended').read_text()
        for package in ('docker.io', 'docker-cli', 'containerd', 'runc'):
            self.assertIn(f'"{package}";', text)
        self.assertIn('Automatic-Reboot "false"', text)

    def test_every_installer_the_phases_name_exists(self):
        source = (HERE / 'bootstrap.py').read_text()
        for script in ('gateway/home-assistant/install_trial.sh', 'gateway/home-assistant/install_cync_frame_trial.sh',
                       'gateway/home-assistant/cync_routing.py', 'gateway/home-assistant/install_cync_routing.sh',
                       'gateway/home-assistant/open_home_assistant_lan.sh', 'gateway/home-assistant/install_boot_start.sh',
                       'gateway/install_room_instance.sh', 'gateway/home-assistant/refresh_gateway.sh',
                       'gateway/home-assistant/cync_frame_buffer.py', 'pi/firewall/install.sh'):
            self.assertIn(script.rsplit('/', 1)[-1], source)
            self.assertTrue((b.REPO / script).is_file(), script)
        for name in b.GATEWAY_CODE + b.REFRESHED + ['install_home_gateway.sh']:
            self.assertTrue((b.REPO / 'gateway' / name).is_file(), name)

    def test_the_pinned_image_is_the_one_the_tests_use(self):
        self.assertIn(b.PINNED, (b.REPO / 'tools/test-all.sh').read_text())

    def test_the_example_pi_json_loads(self):
        b.load_pi_json(HERE / 'pi.example.json')


class Backup(unittest.TestCase):
    def test_backup_layout_instance_env_and_quiet_output(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)

            def put(path, text, mode=0o600):
                f = root / path.lstrip('/')
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_text(text)
                os.chmod(f, mode)
            put('/var/lib/rupert-home-assistant/configuration.yaml', 'x: 1\n')
            put('/var/lib/rupert-home-assistant/home-assistant_v2.db', 'big')
            put('/var/lib/rupert-home-assistant/.storage/core.config_entries', '{"token": "SECRET-HA"}')
            put('/var/lib/rupert-gateway/signer/ca.key', 'SECRET-KEY')
            put('/etc/rupert-gateway/devices.json', '{"tablet": "SECRET-TABLET"}')
            put('/etc/systemd/system/rupert-gateway.service',
                'ExecStart=/usr/bin/python3 -u /opt/rupert-gateway/server.py --bind-interface wlan0 --port 9443\n', 0o644)
            put('/etc/systemd/system/rupert-gateway-renew.service',
                'ExecStart=/usr/bin/python3 /opt/rupert-gateway/renew_certificate.py --base /var/lib/rupert-gateway --name gateway.local --group g\n', 0o644)
            put('/etc/systemd/system/rupert-gateway-familyroom.service',
                'ExecStart=/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway-familyroom/devices.json '
                '--port 9444 --tv-config /etc/rupert-gateway-familyroom/tv.json --light-group familyroom '
                '--light-group-entity light.secret_group --light-group-members a,b --tv-extra-keys app_netflix '
                '--room-scenes /etc/rupert-gateway-familyroom/room-scenes.json --tv-recents /var/lib/x/tv-recents.json\n', 0o644)
            put('/etc/rupert-gateway-familyroom/lights.json', '{"token": "SECRET-ROOM"}')
            put('/etc/rupert-gateway-familyroom/room-scenes.json', '{}', 0o644)
            put('/etc/rupert-gateway-familyroom/.install_room_instance', 'marker')
            put('/var/lib/rupert-gateway-familyroom-cache/light-actions.sqlite3', 'ledger')
            put('/var/lib/rupert-recipes/recipes/r1.json', '{"name": "SECRET-SOUP"}')
            put('/home/raspberrypi/.ssh/authorized_keys', KEY)
            env = {**os.environ, 'RUPERT_BACKUP_ROOT': str(root)}
            p = subprocess.run([sys.executable, str(HERE / 'backup.py')], env=env, capture_output=True)
            self.assertEqual(p.returncode, 0, p.stderr)
            for secret in (b'SECRET', b'light.secret'):
                self.assertNotIn(secret, p.stderr)
            with tarfile.open(fileobj=io.BytesIO(p.stdout)) as t:
                names = set(t.getnames())
                env_text = t.extractfile('rooms/familyroom/instance.env').read().decode()
                pi = json.loads(t.extractfile('pi.json').read())
                ha = tarfile.open(fileobj=io.BytesIO(t.extractfile('home-assistant-config.tar').read()))
                ha_names = set(ha.getnames())
                sums = t.extractfile('rooms/familyroom/SHA256SUMS').read().decode()
            self.assertTrue({'pi.json', 'home-assistant-config.tar', 'gateway-ca.tar', 'gateway-bedroom/devices.json',
                             'gateway-bedroom/systemd/rupert-gateway.service', 'rooms/familyroom/lights.json',
                             'rooms/familyroom/room-scenes.json', 'gateway-state.tar', 'recipes.tar', 'ssh/authorized_keys'} <= names)
            self.assertNotIn('rooms/familyroom/.install_room_instance', names)
            self.assertEqual(env_text.splitlines(), ['LIGHT_GROUP_ENTITY=light.secret_group', 'LIGHT_GROUP_MEMBERS=a,b',
                                                     'TV_EXTRA_KEYS=app_netflix', 'ROOM_SCENES=room-scenes.json',
                                                     'TV_RECENTS=yes'])
            self.assertEqual(pi['rooms'], {'familyroom': 9444})
            self.assertEqual((pi['tls_name'], pi['interface']), ('gateway.local', 'wlan0'))
            self.assertIn('configuration.yaml', ha_names)
            self.assertNotIn('home-assistant_v2.db', ha_names)
            self.assertIn('instance.env', sums)
            self.assertIn('room-scenes.json', sums)

    def test_backup_refuses_a_terminal(self):
        src = (HERE / 'backup.py').read_text()
        self.assertIn('isatty', src)

    def test_unknown_unit_option_is_reported_not_guessed(self):
        sys.path.insert(0, str(HERE))
        import backup
        with self.assertRaises(ValueError):
            backup.instance_env(['--port', '1', '--something-new', 'x'])


if __name__ == '__main__':
    unittest.main()
