#!/usr/bin/env python3
"""Rebuild the Rupert Pi from this repository.

    sudo python3 pi/bootstrap/bootstrap.py --private DIR [--dry-run] [--phase NAME | --through NAME]
    python3 pi/bootstrap/bootstrap.py --list

Run as root on a fresh Raspberry Pi 3 B or 5 with Debian 13 (Raspberry Pi OS), from a copy of this
repository on the Pi (`git archive` of a reviewed revision), with DIR a root-only directory
holding the private files the phases ask for (never in Git, never printed).

Each phase first checks whether its end state is already there and does nothing if it is, so
running the script again is always safe: it resumes where it stopped. A phase changes the host
only through the repository's own guarded installers (each with its backup and undo) or by
installing one file from pi/bootstrap/files. Phases, in order:

  preflight        read-only: model, OS, architecture, account, its SSH key, disk, private dir
  ssh-keys-only    /etc/ssh/sshd_config.d/10-rupert-keys-only.conf; refused without an SSH key
  updates          unattended-upgrades with 52rupert-unattended and 20auto-upgrades
  memory           cgroup_enable=memory on the kernel command line (then a reboot: stops)
  firewall         pi/firewall/install.sh (3-minute undo; stops until it is checked and kept)
  docker           Debian's docker.io and docker-cli
  ha-config        restores Home Assistant's configuration from DIR/home-assistant-config.tar
                   when the Pi has none (otherwise Home Assistant starts fresh)
  ha-container     gateway/home-assistant/install_trial.sh, then the image digest must be PINNED
  ha-integrations  stops until Cync is configured in Home Assistant (restored, or by hand)
  cync-frame       the retained Cync frame-buffer repair (install_cync_frame_trial.sh)
  ha-boot          the boot starter (install_boot_start.sh)
  gateway          the gateway code, certificates and renewal timer (install_home_gateway.sh),
                   keeping a CA restored from DIR/gateway-ca.tar
  bedroom          stops until the bedroom's features are on (the migration chain, by hand)
  cync-routing     the Cync routing repair (cync_routing.py + install_cync_routing.sh)
  ha-lan           Home Assistant on the home network (open_home_assistant_lan.sh)
  code             gateway code to this revision for every instance (refresh_gateway.sh)
  rooms            every room instance staged in DIR/rooms/ROOM/ (install_room_instance.sh)

The last four read /etc/rupert-gateway/lights.json or need every module of the gateway, so they
come after the bedroom (found 2026-12-24, reading them for a Pi that has nothing: before, the
rebuild asked for them too early).

A house of your own (docs/build/4-pi.md): pi.json with "house": "new"
(pi/bootstrap/pi.new-house.example.json). The same phases, with these differences: the account,
time zone and network interface are the ones pi.json names; there is no bedroom; the gateway is
install_new_house.sh, which every room runs beside; the Cync repairs run only with "cync": true;
Home Assistant stays reachable from the Pi alone unless "home_assistant_on_lan" is true; rooms are
installed with their tablets, not here.

Exit status: 0 every phase done, 1 a step failed, 2 refused by a check, 3 waiting for a person
(the message says what to do; run the same command again afterwards).

--dry-run runs the read-only checks and prints what each phase would change; it changes
nothing. Tests: python3 -m unittest discover -s pi/bootstrap -p 'test_*.py' (no Pi needed).
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
FILES = Path(__file__).resolve().parent / 'files'
MODEL = r'Raspberry Pi (3 Model B Rev 1\.2|5 Model B Rev 1\.[0-9])'
ACCOUNT = 'raspberrypi'
CONTAINER = 'rupert-home-assistant'
HA_DIR = '/var/lib/rupert-home-assistant'
# The image tools/test-all.sh pins, the one the Pi runs (2026.12.0).
PINNED = ('ghcr.io/home-assistant/home-assistant@sha256:'
          'c9919da0a62f34530d1c640e15c4ec145e86360e22c30d6c55fb59304824f6b6')
PYCYNC = '/usr/local/lib/python3.14/site-packages/pycync'
FRAME_ORIGINAL = '69ae781716517829089c16e9a59dc2920e9a21b24e632b884b9c963b0413ff6d'
FRAME_REPAIRED = 'ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16'
ROOM = re.compile(r'^[a-z]{1,24}$')
DONE, CHANGED = 'done', 'changed'


class Stop(Exception):
    """A phase cannot go on: code 2 refused, 3 waiting for a person, 1 a step failed."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class Host:
    """Everything the phases do to the machine goes through here, so tests can fake it.

    `root` prefixes every absolute path (tests point it at a temporary tree). `probe` runs a
    read-only command even in a dry run; `change` runs a command that changes the host and in a
    dry run only prints it."""

    def __init__(self, root='/', dry_run=False, out=sys.stdout):
        self.root = Path(root)
        self.dry_run = dry_run
        self.out = out
        self.planned = []

    def path(self, p):
        return self.root / str(p).lstrip('/')

    def say(self, text):
        print(text, file=self.out, flush=True)

    def probe(self, cmd):
        try:
            p = subprocess.run(cmd, capture_output=True, text=True, errors='replace', timeout=120)
        except (OSError, subprocess.TimeoutExpired) as e:
            return 127, type(e).__name__
        return p.returncode, p.stdout.strip()

    def change(self, cmd, what):
        self.planned.append(what)
        if self.dry_run:
            self.say(f'    would: {what}')
            return 0, ''
        self.say(f'    {what}')
        p = subprocess.run(cmd, text=True, errors='replace')
        if p.returncode != 0:
            raise Stop(1, f'{what}: exit status {p.returncode}')
        return 0, ''

    def install_file(self, source, target, mode=0o644):
        """Copy one file from pi/bootstrap/files, root-owned, atomically."""
        target_path = self.path(target)
        self.planned.append(f'install {target}')
        if self.dry_run:
            self.say(f'    would: install {target}')
            return
        self.say(f'    install {target}')
        target_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = target_path.with_name(target_path.name + '.rupert-new')
        tmp.write_bytes(Path(source).read_bytes())
        os.chmod(tmp, mode)
        os.replace(tmp, target_path)


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def same_file(host, source, target):
    t = host.path(target)
    return t.is_file() and t.read_bytes() == Path(source).read_bytes()


def read(host, p, default=''):
    try:
        return host.path(p).read_text(errors='replace')
    except OSError:
        return default


class Context:
    def __init__(self, host, private):
        self.host = host
        self.private = Path(private) if private else None
        self.config = {}

    @property
    def new_house(self):
        return self.config.get('house') == 'new'

    @property
    def account(self):
        return self.config.get('account', ACCOUNT)

    @property
    def cync(self):
        return not self.new_house or self.config.get('cync') is True

    def private_file(self, name):
        return self.private / name if self.private else None


# ---- phases. Each returns DONE (nothing to do) or CHANGED, or raises Stop.

def preflight(ctx):
    h = ctx.host
    model = read(h, '/proc/device-tree/model').replace('\0', '').strip()
    if not re.fullmatch(MODEL, model):
        raise Stop(2, f'not the expected Pi model ({model or "unknown"})')
    osr = read(h, '/etc/os-release')
    if 'ID=debian' not in osr or 'VERSION_ID="13"' not in osr:
        raise Stop(2, 'expected Debian 13')
    if ctx.private is None or not ctx.private.is_dir():
        raise Stop(2, '--private DIR is required and must exist')
    if not h.dry_run and (ctx.private.stat().st_mode & 0o077):
        raise Stop(2, 'the private directory must be owner-only (chmod 700)')
    pi = ctx.private_file('pi.json')
    if not pi.is_file():
        raise Stop(2, 'the private directory has no pi.json (format: pi/bootstrap/pi.example.json)')
    ctx.config = load_pi_json(pi)
    if not h.path(f'/home/{ctx.account}').is_dir():
        raise Stop(2, f'no {ctx.account} account home directory')
    if not has_ssh_key(h, ctx.account):
        raise Stop(2, f'{ctx.account} has no SSH key in ~/.ssh/authorized_keys: add your computer\'s public key '
                      'first, or key-only SSH would lock everyone out')
    if ctx.new_house:
        name = read(h, '/etc/hostname').strip()
        if ctx.config['tls_name'] != f'{name}.local':
            raise Stop(2, f'pi.json: tls_name must be this Pi\'s own name, {name}.local (tablets find it by that name)')
        if not h.path(f'/usr/share/zoneinfo/{ctx.config["timezone"]}').is_file():
            raise Stop(2, 'pi.json: timezone is not one this Pi knows (`timedatectl list-timezones`)')
        if not h.path(f'/sys/class/net/{ctx.config["interface"]}').exists():
            raise Stop(2, 'pi.json: this Pi has no such network interface (`ip link`)')
    h.say('    model, Debian 13, account, SSH key and private directory: ok')
    return DONE


def load_pi_json(path):
    try:
        c = json.loads(Path(path).read_text())
    except ValueError:
        raise Stop(2, 'pi.json is not JSON') from None
    if not isinstance(c, dict) or c.get('format') != 'rupert-pi/1':
        raise Stop(2, 'pi.json: format must be rupert-pi/1')
    if not re.fullmatch(r'[a-z0-9.-]{1,253}', str(c.get('tls_name', ''))):
        raise Stop(2, 'pi.json: tls_name must be the gateway\'s certificate name (lower-case)')
    if not re.fullmatch(r'[a-zA-Z0-9_.:-]{1,15}', str(c.get('interface', ''))):
        raise Stop(2, 'pi.json: interface must be a network interface name')
    rooms = c.get('rooms', {})
    if not isinstance(rooms, dict) or not all(ROOM.match(r) and r != 'bedroom' and isinstance(p, int)
                                              and 1024 <= p <= 65535 and p not in (8123, 9443)
                                              for r, p in rooms.items()):
        raise Stop(2, 'pi.json: rooms maps room words to ports (not 8123 or 9443)')
    if len(set(rooms.values())) != len(rooms):
        raise Stop(2, 'pi.json: two rooms share a port')
    if not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', str(c.get('account', ACCOUNT))) or c.get('account') == 'root':
        raise Stop(2, 'pi.json: account must be the Pi\'s own unprivileged account')
    if c.get('house', 'rebuild') not in ('rebuild', 'new'):
        raise Stop(2, 'pi.json: house is "new", or absent for a rebuild')
    if c.get('house') == 'new':
        if not re.fullmatch(r'[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}', str(c.get('timezone', ''))):
            raise Stop(2, 'pi.json: timezone must be a name such as America/Chicago')
        if any(not isinstance(c.get(k, False), bool) for k in ('cync', 'home_assistant_on_lan')):
            raise Stop(2, 'pi.json: cync and home_assistant_on_lan are true or false')
        if rooms:
            raise Stop(2, 'pi.json: a new house names no rooms here; each is installed with its first tablet (docs/build/4-pi.md)')
    return c


def has_ssh_key(h, account=ACCOUNT):
    keys = read(h, f'/home/{account}/.ssh/authorized_keys')
    return any(re.match(r'^\s*(ssh-(ed25519|rsa)|ecdsa-sha2-\S+|sk-\S+)\s+AAAA', line) for line in keys.splitlines())


def ssh_keys_only(ctx):
    h = ctx.host
    source, target = FILES / '10-rupert-keys-only.conf', '/etc/ssh/sshd_config.d/10-rupert-keys-only.conf'
    if same_file(h, source, target):
        return DONE
    if not has_ssh_key(h, ctx.account):
        raise Stop(2, 'refusing key-only SSH: no SSH key for the account')
    h.install_file(source, target)
    if not h.dry_run:
        rc, _ = h.probe(['sshd', '-t'])
        if rc != 0:
            h.path(target).unlink()
            raise Stop(1, 'sshd -t refused the configuration; the file was removed again')
    h.change(['systemctl', 'reload', 'ssh'], 'systemctl reload ssh')
    h.say('    undo: rm /etc/ssh/sshd_config.d/10-rupert-keys-only.conf && systemctl reload ssh')
    return CHANGED


def updates(ctx):
    h = ctx.host
    pairs = [(FILES / '52rupert-unattended', '/etc/apt/apt.conf.d/52rupert-unattended'),
             (FILES / '20auto-upgrades', '/etc/apt/apt.conf.d/20auto-upgrades')]
    rc, status = h.probe(['dpkg-query', '-W', '-f=${Status}', 'unattended-upgrades'])
    installed = rc == 0 and status.endswith('install ok installed')
    if installed and all(same_file(h, s, t) for s, t in pairs):
        return DONE
    if not installed:
        h.change(['apt-get', 'update'], 'apt-get update')
        h.change(['apt-get', 'install', '-y', '--no-install-recommends', 'unattended-upgrades'],
                 'apt-get install unattended-upgrades')
    for s, t in pairs:
        if not same_file(h, s, t):
            h.install_file(s, t)
    return CHANGED


def memory(ctx):
    h = ctx.host
    if 'memory' in read(h, '/sys/fs/cgroup/cgroup.controllers').split():
        return DONE
    cmdline = h.path('/boot/firmware/cmdline.txt')
    text = read(h, '/boot/firmware/cmdline.txt')
    if not text.strip() or '\n' in text.strip():
        raise Stop(2, '/boot/firmware/cmdline.txt is not the one-line file expected')
    if 'cgroup_enable=memory' not in text.split():
        backup = h.path('/boot/firmware/cmdline.txt.before-rupert-memcg')
        h.planned.append('cgroup_enable=memory on the kernel command line')
        if h.dry_run:
            h.say('    would: back up cmdline.txt and append cgroup_enable=memory')
        else:
            if not backup.exists():
                backup.write_bytes(cmdline.read_bytes())
            cmdline.write_text(text.strip() + ' cgroup_enable=memory\n')
            h.say('    cgroup_enable=memory added (backup cmdline.txt.before-rupert-memcg)')
    raise Stop(3, 'the memory controller needs a reboot: `sudo systemctl reboot`, then run this again. '
                  'Undo: copy cmdline.txt.before-rupert-memcg back and reboot')


def firewall(ctx):
    h = ctx.host
    here = REPO / 'pi/firewall'
    installed = (same_file(h, here / 'rupert-firewall.sh', '/usr/local/sbin/rupert-firewall')
                 and same_file(h, here / 'rupert-firewall.service', '/etc/systemd/system/rupert-firewall.service'))
    rc, enabled = h.probe(['systemctl', 'is-enabled', 'rupert-firewall.service'])
    _, undo = h.probe(['systemctl', 'is-active', 'rupert-firewall-undo.timer'])
    # The rules are for the interface the home network is on: wlan0, unless a new house says another.
    command = ['sh', str(here / 'install.sh')]
    interface = ctx.config.get('interface', 'wlan0')
    if ctx.new_house and interface != 'wlan0':
        command = ['env', f'RUPERT_FW_IFACE={interface}'] + command
        dropin, text = '/etc/systemd/system/rupert-firewall.service.d/interface.conf', f'[Service]\nEnvironment=RUPERT_FW_IFACE={interface}\n'
        if read(h, dropin) != text:
            h.planned.append(f'write {dropin}')
            h.say(f'    {"would: " if h.dry_run else ""}write {dropin}')
            if not h.dry_run:
                h.path(dropin).parent.mkdir(parents=True, exist_ok=True)
                h.path(dropin).write_text(text)
    if installed and enabled == 'enabled' and undo != 'active':
        return DONE
    if not (installed and undo == 'active'):
        h.change(command, 'pi/firewall/install.sh (loaded with a 3-minute unload)')
    raise Stop(3, 'from a NEW connection check that SSH and Home Assistant still answer, then '
                  f'`sudo sh {here}/install.sh --keep` and run this again (no answer: wait 3 minutes, '
                  'the rules unload themselves)')


def docker(ctx):
    h = ctx.host
    rc, _ = h.probe(['docker', 'info'])
    if rc == 0:
        return DONE
    h.change(['apt-get', 'update'], 'apt-get update')
    h.change(['apt-get', 'install', '-y', '--no-install-recommends', 'docker.io', 'docker-cli', 'ca-certificates'],
             'apt-get install docker.io docker-cli ca-certificates')
    h.change(['systemctl', 'enable', '--now', 'docker'], 'systemctl enable --now docker')
    return CHANGED


def ha_config(ctx):
    h = ctx.host
    if h.path(f'{HA_DIR}/.storage').is_dir():
        return DONE
    tar = ctx.private_file('home-assistant-config.tar')
    if not tar.is_file():
        h.say('    no saved configuration: Home Assistant will start fresh')
        return DONE
    h.change(['install', '-d', '-m', '700', str(h.path(HA_DIR))], f'install -d -m700 {HA_DIR}')
    h.change(['tar', '-x', '-p', '-f', str(tar), '-C', str(h.path(HA_DIR))],
             f'restore {HA_DIR} from the private home-assistant-config.tar')
    return CHANGED


def recorded_digest(h):
    return read(h, f'{HA_DIR}/image-digest.txt').strip()


def ha_container(ctx):
    h = ctx.host
    rc, _ = h.probe(['docker', 'container', 'inspect', CONTAINER])
    if rc == 0:
        digest = recorded_digest(h)
        if digest and digest != PINNED:
            raise Stop(2, 'Home Assistant runs an image other than the pinned one: upgrade it '
                          'deliberately (open_home_assistant_lan.sh recreates a container), not here')
        return DONE
    command = ['sh', str(REPO / 'gateway/home-assistant/install_trial.sh')]
    if ctx.new_house:
        command = ['env', f'RUPERT_TIMEZONE={ctx.config["timezone"]}'] + command
    h.change(command,
             'gateway/home-assistant/install_trial.sh (Home Assistant 2026.12.0, limits, loopback)')
    if not h.dry_run and recorded_digest(h) != PINNED:
        raise Stop(2, 'the pulled image is not the pinned digest; stop the container and check '
                      'before going on (`docker stop rupert-home-assistant`)')
    return CHANGED


def ha_integrations(ctx):
    h = ctx.host
    if ctx.new_house and not ctx.cync:
        try:
            done = json.loads(read(h, f'{HA_DIR}/.storage/onboarding'))['data']['done']
        except (ValueError, KeyError, TypeError):
            done = []
        if isinstance(done, list) and {'user', 'integration'} <= set(done):
            return DONE
        name = ctx.config['tls_name']
        raise Stop(3, 'Home Assistant is running and has no owner yet. On your computer: '
                      f'`ssh -L 8123:127.0.0.1:8123 {ctx.account}@{name}`, leave it open, and at '
                      'http://localhost:8123 make your account and finish its first screens. '
                      'Then run this again (docs/build/4-pi.md)')
    entries = read(h, f'{HA_DIR}/.storage/core.config_entries')
    try:
        domains = {e.get('domain') for e in json.loads(entries)['data']['entries']}
    except (ValueError, KeyError, TypeError):
        domains = set()
    if 'cync' in domains:
        h.say(f'    integrations present: {", ".join(sorted(d for d in domains if d in ("cync", "lutron_caseta", "samsungtv", "smartthings", "nest")))}')
        return DONE
    raise Stop(3, 'Home Assistant has no Cync integration yet. Onboard Home Assistant '
                  '(ssh -L 8123:127.0.0.1:8123 to the Pi, then http://localhost:8123), add Cync with '
                  'its login, Lutron Caseta (press the hub\'s button), SmartThings and Google Nest; '
                  'create the users "Rupert gateways" (not admin) and "Rupert doorbell" (admin) and '
                  'one token per gateway. Then run this again.')


def container_sha(h, path):
    rc, out = h.probe(['docker', 'exec', CONTAINER, 'sha256sum', path])
    return out.split()[0] if rc == 0 and out else ''


def cync_frame(ctx):
    h = ctx.host
    if not ctx.cync:
        return DONE
    target = f'{PYCYNC}/tcp/tcp_manager.py'
    _, timer = h.probe(['systemctl', 'is-active', 'rupert-cync-frame-rollback.timer'])
    in_place = container_sha(h, target) == FRAME_REPAIRED
    if in_place and timer != 'active':
        return DONE
    if not in_place:
        if h.path('/var/lib/rupert-cync-frame-trial/tcp_manager.original.py').exists():
            raise Stop(2, 'a frame-repair backup exists but the container has another file: look before '
                          'repeating (/var/lib/rupert-cync-frame-trial/rollback.sh)')
        work = Path(tempfile.mkdtemp(prefix='rupert-frame-')) if not h.dry_run else Path('/tmp/rupert-frame')
        original, candidate = work / 'tcp_manager.original.py', work / 'tcp_manager.py'
        if not h.dry_run:
            h.change(['docker', 'cp', f'{CONTAINER}:{target}', str(original)], 'copy pycync tcp_manager.py out')
            if sha256(original) != FRAME_ORIGINAL:
                raise Stop(2, 'the container\'s tcp_manager.py is not pycync 0.6.1 as recorded')
            spec = importlib.util.spec_from_file_location('cfb', REPO / 'gateway/home-assistant/cync_frame_buffer.py')
            cfb = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(cfb)
            candidate.write_text(cfb.patch_source(original.read_text()))
            if sha256(candidate) != FRAME_REPAIRED:
                raise Stop(2, 'the generated frame repair is not the recorded one')
        h.change(['sh', str(REPO / 'gateway/home-assistant/install_cync_frame_trial.sh'), str(candidate)],
                 'install_cync_frame_trial.sh (5-minute rollback armed)')
    raise Stop(3, 'check that Home Assistant answers and the lamps report (from the Mac: '
                  'tools/ops/ha-read ROOM lights), then keep the repair with '
                  '`sudo systemctl stop rupert-cync-frame-rollback.timer` and run this again')


def cync_routing(ctx):
    h = ctx.host
    if not ctx.cync:
        return DONE
    command = ['sh']
    if ctx.new_house:
        # The repair is kept only if the lamps it watches report again: those of the first room there is.
        rooms_with_lamps = sorted(h.path('/etc').glob('rupert-gateway-*/lights.json'))
        if not rooms_with_lamps:
            h.say('    not yet: the Cync routing repair watches a room\'s lamps; run this again once a room is installed')
            return DONE
        command = ['env', f'RUPERT_WATCH_LIGHTS={rooms_with_lamps[0]}', 'sh']
    if h.path('/var/lib/rupert-cync-routing/restore.sh').is_file():
        return DONE
    work = Path(tempfile.mkdtemp(prefix='rupert-routing-')) if not h.dry_run else Path('/tmp/rupert-routing')
    originals, stage = work / 'originals', work / 'stage'
    if not h.dry_run:
        (originals / 'tcp').mkdir(parents=True)
    h.change(['docker', 'cp', f'{CONTAINER}:{PYCYNC}/tcp/command_client.py', str(originals / 'tcp/command_client.py')],
             'copy pycync tcp/command_client.py out')
    h.change(['docker', 'cp', f'{CONTAINER}:{PYCYNC}/cync.py', str(originals / 'cync.py')], 'copy pycync cync.py out')
    h.change(['python3', str(REPO / 'gateway/home-assistant/cync_routing.py'), str(originals), str(stage)],
             'cync_routing.py: make the repaired pair (refuses any other source)')
    h.change(command + [str(REPO / 'gateway/home-assistant/install_cync_routing.sh'), str(stage)],
             'install_cync_routing.sh (15-minute rollback; kept only if every watched entity reports)')
    return CHANGED


def stage_of(names, source_dir, extra=()):
    """A temporary stage directory with copies of the named repository files (each under its name,
    capabilities/tv.py too; and any extra paths, by their own names), and a SHA256SUMS covering
    all of them."""
    d = Path(tempfile.mkdtemp(prefix='rupert-stage-'))
    lines = []
    for name, path in [(n, source_dir / n) for n in names] + [(Path(e).name, Path(e)) for e in extra]:
        data = path.read_bytes()
        (d / name).parent.mkdir(parents=True, exist_ok=True)
        (d / name).write_bytes(data)
        lines.append(f'{hashlib.sha256(data).hexdigest()}  {name}\n')
    (d / 'SHA256SUMS').write_text(''.join(lines))
    return d


def ha_lan(ctx):
    h = ctx.host
    if read(h, f'{HA_DIR}/publish').strip() == 'lan':
        return DONE
    command = ['sh']
    if ctx.new_house:
        if ctx.config.get('home_assistant_on_lan') is not True:
            return DONE
        # The installer reads what Home Assistant reports before and after, with a token. This
        # house's shared files hold none, so it is given one for this step.
        source = ctx.private_file('home-assistant-token')
        if not source.is_file():
            raise Stop(3, f'to put Home Assistant on the home network, write one of its access tokens into {source} '
                          '(owner-only; docs/build/4-pi.md), then run this again')
        token = source.read_text().strip()
        if not re.fullmatch(r'[A-Za-z0-9._-]{20,1024}', token):
            raise Stop(2, f'{source} is not one access token on one line')
        if not h.dry_run:
            watch = Path(tempfile.mkdtemp(prefix='rupert-watch-')) / 'lights.json'
            watch.touch(mode=0o600)
            watch.write_text(json.dumps({'base_url': 'http://127.0.0.1:8123', 'token': token, 'bindings': {}}))
            command = ['env', f'RUPERT_WATCH_LIGHTS={watch}'] + command
    ha = REPO / 'gateway/home-assistant'
    stage = stage_of(['start_on_boot.py'], ha) if not h.dry_run else Path('/tmp/rupert-stage')
    try:
        h.change(command + [str(ha / 'open_home_assistant_lan.sh'), str(stage)],
                 'open_home_assistant_lan.sh (port 8123 on the home network; 15-minute rollback; carries the Cync repairs)')
    finally:
        if ctx.new_house and not h.dry_run:
            watch.unlink()
            watch.parent.rmdir()
    return CHANGED


def ha_boot(ctx):
    h = ctx.host
    unit = '/etc/systemd/system/rupert-home-assistant-boot.service'
    _, enabled = h.probe(['systemctl', 'is-enabled', 'rupert-home-assistant-boot.service'])
    if h.path(unit).is_file() and enabled == 'enabled':
        return DONE
    if h.path(unit).exists():
        raise Stop(2, 'the boot starter unit exists but is not enabled: look before changing it')
    ha = REPO / 'gateway/home-assistant'
    stage = (stage_of(['start_on_boot.py', 'rupert-home-assistant-boot.service'], ha)
             if not h.dry_run else Path('/tmp/rupert-stage'))
    h.change(['sh', str(ha / 'install_boot_start.sh'), str(stage)], 'install_boot_start.sh (boot-only start task)')
    return CHANGED


# What install_home_gateway.sh installs, and every module refresh_gateway.sh may replace or add,
# read from the two installers themselves: a list kept here fell behind them (found 2026-12-24).
def names_in(script, pattern):
    return [n for line in re.findall(pattern, (REPO / script).read_text(), re.M) for n in line.split()]


GATEWAY_CODE = (names_in('gateway/install_home_gateway.sh', r'^for name in (protocol_validators\.py .*); do$')
                + ['capabilities/' + n for n in names_in('gateway/install_home_gateway.sh', r'^for name in (__init__\.py .*); do$')])
REFRESHED = names_in('gateway/home-assistant/refresh_gateway.sh', r'^known="(.*)"$')
REFRESHED[REFRESHED.index('catalogue.py') + 1:1 + REFRESHED.index('catalogue.py')] = sorted(p.name for p in (REPO / 'gateway').glob('catalogue_*.py'))


def new_house_stage():
    """Every module of the gateway, for install_new_house.sh."""
    return stage_of(REFRESHED + ['renew_certificate.py', 'install_new_house.sh'], REPO / 'gateway')


def gateway(ctx):
    h = ctx.host
    if h.path('/etc/systemd/system/rupert-gateway.service').is_file():
        return DONE
    ca = ctx.private_file('gateway-ca.tar')
    if ca.is_file() and not h.path('/var/lib/rupert-gateway/signer').exists():
        h.change(['install', '-d', '-o', 'root', '-g', 'root', '-m', '755', str(h.path('/var/lib/rupert-gateway'))],
                 'install -d /var/lib/rupert-gateway')
        h.change(['tar', '-x', '-p', '-f', str(ca), '-C', str(h.path('/var/lib/rupert-gateway'))],
                 'restore the gateway CA and certificate from the private gateway-ca.tar')
    elif not ca.is_file():
        h.say('    no saved CA: a NEW CA is made; every tablet then needs the new ca.pem')
    if ctx.new_house:
        stage = new_house_stage() if not h.dry_run else Path('/tmp/rupert-stage')
        h.change(['sh', str(stage / 'install_new_house.sh'), ctx.account, ctx.config['interface'], ctx.config['tls_name'], 'http://127.0.0.1:8123'],
                 'install_new_house.sh (code, certificate, renewal timer; the rooms are added beside it)')
        return CHANGED
    bedroom = ctx.private_file('gateway-bedroom')
    for name in ('devices.json', 'room.json'):
        if not (bedroom / name).is_file():
            raise Stop(2, f'the private gateway-bedroom/ has no {name}')
    if h.dry_run:
        stage = Path('/tmp/rupert-stage')
    else:
        stage = stage_of(GATEWAY_CODE + ['install_home_gateway.sh'], REPO / 'gateway')
        for name in ('devices.json', 'room.json'):
            (stage / name).write_bytes((bedroom / name).read_bytes())
            os.chmod(stage / name, 0o600)
    c = ctx.config
    h.change(['sh', str(stage / 'install_home_gateway.sh'), ctx.account, c['interface'], c['tls_name']],
             'install_home_gateway.sh (code, certificate, renewal timer; port 9443)')
    return CHANGED


def bedroom(ctx):
    h = ctx.host
    if ctx.new_house:
        return DONE
    rc, command = h.probe(['systemctl', 'show', 'rupert-gateway', '-p', 'ExecStart', '--value'])
    if rc == 0 and '--light-group-entity' in command and '--tv-config' in command:
        return DONE
    raise Stop(3, 'the bedroom gateway runs without its lights, TV and room controls: replay its '
                  'migration chain (gateway/home-assistant/migrations/), then run this again')


def rooms(ctx):
    h = ctx.host
    changed = False
    for room, port in sorted(ctx.config.get('rooms', {}).items()):
        if h.path(f'/etc/systemd/system/rupert-gateway-{room}.service').is_file():
            continue
        stage = ctx.private_file(f'rooms/{room}')
        if not (stage / 'SHA256SUMS').is_file():
            raise Stop(2, f'the private rooms/{room}/ stage is missing or has no SHA256SUMS')
        h.change(['sh', str(REPO / 'gateway/install_room_instance.sh'), room, str(port), str(stage)],
                 f'install_room_instance.sh {room} {port} (validated, watched; NOT KEPT removes it)')
        changed = True
    return CHANGED if changed else DONE


def code(ctx):
    h = ctx.host
    differ = [n for n in REFRESHED if not same_file(h, REPO / 'gateway' / n, f'/opt/rupert-gateway/{n}')]
    if not differ:
        return DONE
    rc, rev = h.probe(['git', '-C', str(REPO), 'rev-parse', '--short', 'HEAD'])
    label = 'rebuild-' + (rev if rc == 0 and re.fullmatch(r'[0-9a-f]{4,12}', rev) else 'repo')
    if h.dry_run:
        stage = Path('/tmp/rupert-stage')
    else:
        stage = stage_of(REFRESHED, REPO / 'gateway', [REPO / 'gateway/home-assistant/refresh_gateway.sh'])
    h.change(['sh', str(stage / 'refresh_gateway.sh'), str(stage), label],
             f'refresh_gateway.sh {label}: {", ".join(differ[:6])}{f" and {len(differ) - 6} more" if len(differ) > 6 else ""} (300 s rollback; every instance watched)')
    return CHANGED


PHASES = [('preflight', preflight), ('ssh-keys-only', ssh_keys_only), ('updates', updates), ('memory', memory),
          ('firewall', firewall), ('docker', docker), ('ha-config', ha_config), ('ha-container', ha_container),
          ('ha-integrations', ha_integrations), ('cync-frame', cync_frame), ('ha-boot', ha_boot),
          ('gateway', gateway), ('bedroom', bedroom), ('cync-routing', cync_routing), ('ha-lan', ha_lan),
          ('code', code), ('rooms', rooms)]
NAMES = [n for n, _ in PHASES]


def run(ctx, only=None, through=None):
    """Run the phases in order; preflight always runs. Returns the exit status."""
    h = ctx.host
    selected = NAMES[:NAMES.index(through) + 1] if through else NAMES
    for name, phase in PHASES:
        if name not in selected or (only and name not in ('preflight', only)):
            continue
        h.say(f'== {name}')
        try:
            result = phase(ctx)
        except Stop as stop:
            label = {1: 'FAILED', 2: 'REFUSED', 3: 'WAITING'}[stop.code]
            h.say(f'{label}: {stop}')
            return stop.code
        h.say(f'   {result}' if not h.dry_run or result == DONE else '   (dry run: nothing changed)')
    h.say('all phases done' if not h.dry_run else 'dry run complete')
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog='bootstrap.py', description=__doc__.splitlines()[0])
    ap.add_argument('--private', help='root-only directory with the private rebuild files')
    ap.add_argument('--dry-run', action='store_true', help='check and print the plan; change nothing')
    group = ap.add_mutually_exclusive_group()
    group.add_argument('--phase', choices=NAMES, help='run only this phase (after preflight)')
    group.add_argument('--through', choices=NAMES, help='run the phases up to and including this one')
    ap.add_argument('--list', action='store_true', help='list the phases')
    ap.add_argument('--root', default='/', help=argparse.SUPPRESS)  # tests only
    args = ap.parse_args(argv)
    if args.list:
        print('\n'.join(NAMES))
        return 0
    if args.root == '/' and not args.dry_run and os.geteuid() != 0:
        print('run as root (sudo), or with --dry-run', file=sys.stderr)
        return 2
    host = Host(args.root, args.dry_run)
    return run(Context(host, args.private), args.phase, args.through)


if __name__ == '__main__':
    sys.exit(main())
