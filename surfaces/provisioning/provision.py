#!/usr/bin/env python3
"""On-tablet provisioning for a Rupert surface. Stdlib only, Python 3.9+.

    python3 provision.py preflight  BUNDLE
    python3 provision.py first-boot BUNDLE STAGE --surface WORD [--apply]
    python3 provision.py assign     BUNDLE --surface WORD [--apply]
    python3 provision.py report     BUNDLE

BUNDLE is a verified bundle directory (manifest.json plus its files). STAGE is a private
directory holding this home's gateway address (site.json) and public CA (ca.pem), and
optionally the operator's public access key (authorized_keys). STAGE must hold nothing
that belongs to another tablet.

preflight and report only read. first-boot and assign change nothing unless --apply is
given: without it they run every check and print what they would do.

Every command first checks that this machine is the board the bundle was cut for and
refuses on any mismatch. The SM-T385 development tablet is always refused.

Nothing here contacts the gateway or the network. first-boot leaves a credential request
for the deployer to carry to the gateway by hand over the wired link.
"""
import argparse
import base64
import json
import os
import platform
import re
import secrets
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import manifest as bundle_manifest

IDENTITY_FORMAT = 'rupert-surface-identity/1'
REQUEST_FORMAT = 'rupert-surface-credential-request/1'
WORD = re.compile(r'[a-z]{1,32}')
HOST_KEY_TYPES = ('ed25519', 'rsa')
# Never accepted in a staging directory: each is one unit's identity or secret.
FOREIGN = re.compile(r'(client\.json|identity\.json|credential-request\.json|devices\.json|'
                     r'machine-id|ssh_host_.*|id_(rsa|ed25519|ecdsa).*|.*\.key|shadow|WCNSS_.*)$',
                     re.IGNORECASE)
STAGE_FILES = {'site.json', 'ca.pem', 'authorized_keys'}
T385 = ('SM-T385', 'gta2slte')
# The components installed from inside Linux. The bootloader and base image are written from
# the deployer's host and need not be on the tablet.
ON_TABLET = ('runtime', 'guard', 'tools')


class Refused(Exception):
    pass


class Device:
    """Read-only view of the machine, under a root directory so it can be tested."""

    def __init__(self, root='/', machine=None):
        self.root = Path(root)
        self.real = str(root) == '/'
        self.machine = machine if machine is not None else platform.machine()

    def path(self, absolute):
        return self.root / absolute.lstrip('/')

    def _bytes(self, absolute, limit=4096):
        try:
            with open(self.path(absolute), 'rb') as f:
                return f.read(limit)
        except OSError:
            return None

    def text(self, absolute):
        data = self._bytes(absolute)
        return None if data is None else data.rstrip(b'\0\n').decode('utf-8', 'replace')

    def strings(self, absolute):
        data = self._bytes(absolute)
        return [] if data is None else [s.decode('utf-8', 'replace') for s in data.split(b'\0') if s]

    def cells(self, absolute):
        data = self._bytes(absolute)
        if data is None or len(data) % 4:
            return None
        return list(struct.unpack(f'>{len(data) // 4}I', data))

    def packages(self):
        """name -> version from the apk database, without running apk."""
        found, name = {}, None
        try:
            with open(self.path('/lib/apk/db/installed'), encoding='utf-8', errors='replace') as f:
                for line in f:
                    if line.startswith('P:'):
                        name = line[2:].strip()
                    elif line.startswith('V:') and name:
                        found[name] = line[2:].strip()
                    elif not line.strip():
                        name = None
        except OSError:
            pass
        return found

    def charge_profiles(self):
        out = []
        base = self.path('/proc/device-tree')
        for directory, _, names in os.walk(base):
            if 'rupert,charge-profile' in names:
                out.append(Path(directory, 'rupert,charge-profile').read_bytes().rstrip(b'\0').decode('utf-8', 'replace'))
        return out


def mismatches(device, manifest):
    """Every way this machine is not the board the bundle was cut for. Reads only."""
    target = manifest['target']
    out = []
    model = device.text('/proc/device-tree/model')
    compatible = device.strings('/proc/device-tree/compatible')
    if model is None:
        return ['no device tree here: this is not a tablet']
    if any(mark in model for mark in T385) or any(T385[1] in c for c in compatible):
        return ['this is the SM-T385 development tablet (or its device tree); it is never provisioned by this bundle']
    if device.machine != target['arch']:
        out.append(f'architecture is {device.machine}, bundle is {target["arch"]}')
    if model != target['dt_model']:
        out.append(f'device-tree model is {model!r}, bundle expects {target["dt_model"]!r}')
    if target['dt_compatible'] not in compatible:
        out.append(f'device tree is not compatible with {target["dt_compatible"]}')
    msm = device.cells('/proc/device-tree/qcom,msm-id')
    if not msm or msm[0] not in target['soc_ids']:
        out.append(f'device-tree SoC id {msm[0] if msm else "unreadable"} is not in {target["soc_ids"]}')
    board = device.cells('/proc/device-tree/qcom,board-id')
    if board != target['board_id']:
        out.append(f'device-tree board id {board} is not {target["board_id"]}')
    # The device tree is whatever was installed, so it proves consistency, not hardware.
    # The kernel is built with QCOM_SOCINFO, which reports the id read from the chip itself;
    # that is the only hardware evidence available under Linux, so it is required.
    soc = device.text('/sys/devices/soc0/soc_id')
    if soc is None:
        out.append('the kernel does not expose the SoC id (/sys/devices/soc0/soc_id): '
                   'the hardware cannot be told apart from its device tree')
    elif not soc.isdigit() or int(soc) not in target['soc_ids']:
        out.append(f'the SoC reports id {soc}, bundle expects {target["soc_ids"]}')
    runtime = manifest['components']['runtime']
    requires = runtime.get('requires', {}) if runtime['state'] == 'ready' else {}
    installed = device.packages()
    for name, version in sorted(requires.get('packages', {}).items()):
        if installed.get(name) != version:
            out.append(f'package {name} is {installed.get(name, "absent")}, runtime was built against {version}')
    if 'backlight' in requires and not device.path('/sys/class/backlight/' + requires['backlight']).exists():
        out.append(f'backlight {requires["backlight"]} is absent')
    guard = manifest['components']['guard']
    profiles = device.charge_profiles()
    if guard['state'] == 'ready':
        if profiles != [guard['profile']]:
            out.append(f'charge profile in the device tree is {profiles or "absent"}, bundle expects {guard["profile"]}')
    elif profiles:
        out.append(f'device tree carries a charge profile {profiles} but the bundle has no guard')
    return out


def guard(device, bundle):
    manifest = bundle_manifest.verify(bundle, ON_TABLET)
    found = mismatches(device, manifest)
    if found:
        raise Refused('this machine is not the board the bundle was cut for:\n  - ' + '\n  - '.join(found))
    return manifest


def identity(device):
    path = device.path('/etc/rupert-surface/identity.json')
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        raise Refused('identity.json is unreadable; do not regenerate it, investigate') from None
    if not isinstance(data, dict) or data.get('format') != IDENTITY_FORMAT:
        raise Refused('identity.json is not one this tool wrote')
    return data


def surface_word(manifest, word):
    if not isinstance(word, str) or not WORD.fullmatch(word):
        raise Refused('the surface is one lower-case word of at most 32 letters')
    if word not in manifest['components']['runtime']['surfaces']:
        raise Refused(f'the runtime in this bundle does not include a surface called {word!r}; '
                      f'it has {manifest["components"]["runtime"]["surfaces"]}')
    return word


def read_stage(stage):
    stage = Path(stage)
    if not stage.is_dir() or stage.is_symlink():
        raise Refused('staging directory not found')
    names = sorted(p.name for p in stage.iterdir())
    foreign = [n for n in names if FOREIGN.fullmatch(n)]
    if foreign:
        raise Refused('the staging directory holds another unit\'s identity or secret: ' + ', '.join(foreign)
                      + '. Nothing is copied from another tablet.')
    extra = sorted(set(names) - STAGE_FILES)
    if extra:
        raise Refused('unexpected files in the staging directory: ' + ', '.join(extra))
    for name in ('site.json', 'ca.pem'):
        path = stage / name
        if not path.is_file() or path.is_symlink() or path.stat().st_size > 65536:
            raise Refused(f'staging directory needs a regular {name}')
    try:
        site = json.loads((stage / 'site.json').read_text(encoding='utf-8'))
    except ValueError:
        raise Refused('site.json is not valid JSON') from None
    if not isinstance(site, dict) or set(site) != {'host', 'port', 'server_name'} \
            or not all(isinstance(site[k], str) and 0 < len(site[k]) <= 253 for k in ('host', 'server_name')) \
            or type(site['port']) is not int or not 1 <= site['port'] <= 65535:
        raise Refused('site.json holds exactly host, port and server_name')
    if b'PRIVATE KEY' in (stage / 'ca.pem').read_bytes():
        raise Refused('ca.pem contains a private key; only the public CA certificate goes to a tablet')
    keys = stage / 'authorized_keys'
    if keys.exists():
        if not keys.is_file() or keys.is_symlink() or keys.stat().st_size > 16384 \
                or b'PRIVATE KEY' in keys.read_bytes():
            raise Refused('authorized_keys must be a small file of public keys')
    return site, stage


class Writer:
    """Creates files and removes every one of them again if the run does not finish."""

    def __init__(self, device):
        self.device = device
        self.created = []

    def owner(self, path, account):
        if self.device.real:
            shutil.chown(path, account, account)

    def directory(self, absolute, mode, account='root'):
        path = self.device.path(absolute)
        if not path.exists():
            path.mkdir(parents=True)
            self.created.append(path)
        os.chmod(path, mode)
        self.owner(path, account)
        return path

    def file(self, absolute, data, mode, account='root'):
        path = self.device.path(absolute)
        if path.exists() or path.is_symlink():
            raise Refused(f'{absolute} already exists; nothing is overwritten')
        handle, temporary = tempfile.mkstemp(dir=path.parent, prefix='.provision-')
        self.created.append(Path(temporary))
        with os.fdopen(handle, 'wb') as f:
            f.write(data if isinstance(data, bytes) else data.encode('utf-8'))
            f.flush()
            os.fsync(f.fileno())
        os.chmod(temporary, mode)
        self.owner(temporary, account)
        os.rename(temporary, path)
        self.created[-1] = path
        return path

    def undo(self):
        for path in reversed(self.created):
            try:
                if path.is_dir() and not path.is_symlink():
                    path.rmdir()
                else:
                    path.unlink()
            except OSError:
                pass


def replace_text(path, text):
    """Atomically set a small world-readable, non-secret file to one line."""
    temporary = path.with_name('.provision-' + path.name)
    temporary.write_text(text + '\n', encoding='utf-8')
    os.chmod(temporary, 0o644)
    os.replace(temporary, path)


def new_host_keys(device, keygen):
    """Generate fresh SSH host keys beside the live ones; return (temporary dir, names)."""
    ssh = device.path('/etc/ssh')
    if not ssh.is_dir():
        raise Refused('/etc/ssh not found')
    fresh = Path(tempfile.mkdtemp(dir=ssh, prefix='.provision-keys-'))
    names = []
    try:
        for kind in HOST_KEY_TYPES:
            name = f'ssh_host_{kind}_key'
            subprocess.run([keygen, '-q', '-t', kind, '-N', '', '-C', '', '-f', str(fresh / name)],
                           check=True, timeout=120, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for part in (name, name + '.pub'):
                if not (fresh / part).is_file() or (fresh / part).stat().st_size == 0:
                    raise Refused('ssh-keygen did not produce ' + part)
            os.chmod(fresh / name, 0o600)
            os.chmod(fresh / (name + '.pub'), 0o644)
            names += [name, name + '.pub']
    except (OSError, subprocess.SubprocessError, Refused) as error:
        shutil.rmtree(fresh, ignore_errors=True)
        raise Refused(f'could not generate SSH host keys ({error}); the existing ones are untouched') from None
    return fresh, names


def first_boot(device, bundle, stage, surface, apply=False, keygen=None, now=None):
    """Give this tablet its own identity. Returns the lines to print."""
    manifest = guard(device, bundle)
    word = surface_word(manifest, surface)
    site, stage = read_stage(stage)
    if identity(device) is not None:
        raise Refused('this tablet already has an identity; it is never regenerated')
    for leftover in ('/etc/rupert-surface/client.json', '/var/lib/rupert-provision/credential-request.json'):
        if device.path(leftover).exists():
            raise Refused(f'{leftover} exists but this tool has not provisioned this tablet: '
                          'it came from an image or another unit. Remove the cause, not the symptom.')
    if not device.path('/etc/rupert-surface').is_dir() or not device.path('/etc/ssh').is_dir():
        raise Refused('/etc/rupert-surface or /etc/ssh is missing: install the base and runtime first')
    ca = device.path('/etc/rupert-surface/ca.pem')
    ca_present = ca.exists()
    if ca_present and ca.read_bytes() != (stage / 'ca.pem').read_bytes():
        raise Refused('/etc/rupert-surface/ca.pem exists and differs from the staged CA certificate')
    wants_key = (stage / 'authorized_keys').exists()
    if wants_key and device.path('/home/user/.ssh/authorized_keys').exists():
        raise Refused('an access key is already installed; the base image must not carry one')
    if wants_key and not device.path('/home/user').is_dir():
        raise Refused('/home/user not found for the access key')
    if device.real:
        import pwd
        for account in ('greetd',) + (('user',) if wants_key else ()):
            try:
                pwd.getpwnam(account)
            except KeyError:
                raise Refused(f'account {account} not found: the base system is not the expected one') from None
    keygen = keygen or shutil.which('ssh-keygen')
    if apply and not keygen:
        raise Refused('ssh-keygen not found')
    if apply and device.real and os.geteuid() != 0:
        raise Refused('first-boot --apply must run as root')
    plan = ['generate a random device id and a 32-byte gateway token on this tablet',
            'write /etc/rupert-surface/ca.pem (public) and /etc/rupert-surface/client.json (owner-only)',
            'write /var/lib/rupert-provision/credential-request.json (root-only) for the deployer',
            'replace every SSH host key with newly generated ' + ' and '.join(HOST_KEY_TYPES) + ' keys',
            'set /etc/hostname to the device id',
            f'set /etc/rupert-surface/surface to {word}',
            'write /etc/rupert-surface/identity.json last, as the record that this completed']
    if wants_key:
        plan.insert(4, 'install the operator\'s public access key for the login account')
    if not apply:
        return ['DRY RUN: every check passed; nothing was changed. With --apply this would:'] + \
               ['  - ' + line for line in plan]

    created = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now if now is not None else time.time()))
    device_id = 'surface-' + secrets.token_hex(5)
    token = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b'=').decode('ascii')
    writer = Writer(device)
    fresh = None
    try:
        fresh, key_names = new_host_keys(device, keygen)
        if not ca_present:
            writer.file('/etc/rupert-surface/ca.pem', (stage / 'ca.pem').read_bytes(), 0o644)
        client = dict(site, ca_file='/etc/rupert-surface/ca.pem', device_id=device_id, token=token)
        writer.file('/etc/rupert-surface/client.json', json.dumps(client) + '\n', 0o600, 'greetd')
        writer.directory('/var/lib/rupert-provision', 0o700)
        request = {'format': REQUEST_FORMAT, 'device_id': device_id, 'token': token, 'created': created}
        writer.file('/var/lib/rupert-provision/credential-request.json', json.dumps(request) + '\n', 0o600)
        if wants_key:
            writer.directory('/home/user/.ssh', 0o700, 'user')
            writer.file('/home/user/.ssh/authorized_keys', (stage / 'authorized_keys').read_bytes(), 0o600, 'user')
        record = {'format': IDENTITY_FORMAT, 'device_id': device_id, 'created': created,
                  'bundle': manifest['bundle'], 'bundle_version': manifest['version'], 'surface': word}
        # Point of no return: new host keys and host name go live, then the record is written.
        ssh = device.path('/etc/ssh')
        for name in key_names:
            os.replace(fresh / name, ssh / name)
        for old in ssh.glob('ssh_host_*'):
            if old.name not in key_names:
                old.unlink()
        replace_text(device.path('/etc/hostname'), device_id)
        replace_text(device.path('/etc/rupert-surface/surface'), word)
        writer.file('/etc/rupert-surface/identity.json', json.dumps(record) + '\n', 0o644)
    except BaseException:
        writer.undo()
        raise
    finally:
        if fresh is not None:
            shutil.rmtree(fresh, ignore_errors=True)
    return ['Provisioned. This tablet now has its own identity, gateway token and SSH host keys.',
            'Next, by hand and over the wired link only:',
            '  1. Carry /var/lib/rupert-provision/credential-request.json to the gateway\'s private',
            '     credential file, then delete it here. Until the gateway knows this device it is refused.',
            '  2. Restart sshd and record the new host-key fingerprint in the private deployment record.',
            '  3. Reboot once so the new host name takes effect, then run: provision.py report BUNDLE']


def assign(device, bundle, surface, apply=False):
    manifest = guard(device, bundle)
    word = surface_word(manifest, surface)
    record = identity(device)
    if record is None:
        raise Refused('this tablet has no identity yet; run first-boot')
    path = device.path('/etc/rupert-surface/surface')
    current = path.read_text(encoding='utf-8').strip() if path.is_file() else None
    if current == word:
        return [f'surface is already {word}; nothing to do']
    if not apply:
        return [f'DRY RUN: would change the surface from {current or "(none)"} to {word}. Nothing was changed.',
                'The word selects which bundled interface is shown. It grants nothing at the gateway.']
    if device.real and os.geteuid() != 0:
        raise Refused('assign --apply must run as root')
    replace_text(path, word)
    return [f'surface changed from {current or "(none)"} to {word}. Restart the session to show it.',
            'Gateway permissions for this device are unchanged.']


def report(device, bundle):
    """Content-free post-install report: no device id, key, address or household name."""
    out = {'format': 'rupert-surface-install-report/1', 'bundle': None, 'bundle_version': None}
    try:
        manifest = bundle_manifest.verify(bundle, ON_TABLET)
    except bundle_manifest.ManifestError as error:
        out['bundle_verified'] = False
        out['refusal'] = str(error)
        return out
    out.update(bundle=manifest['bundle'], bundle_version=manifest['version'], bundle_verified=True,
               source_revision=manifest['source_revision'])
    found = mismatches(device, manifest)
    out['board_matches_bundle'] = not found
    out['mismatches'] = found
    try:
        record = identity(device)
    except Refused:
        record = None
        out['identity_unreadable'] = True
    out['provisioned'] = record is not None
    out['provisioned_by_this_bundle'] = bool(record) and record.get('bundle') == manifest['bundle'] \
        and record.get('bundle_version') == manifest['version']

    def mode(absolute):
        try:
            return stat.S_IMODE(os.stat(device.path(absolute)).st_mode)
        except OSError:
            return None

    out['client_config_owner_only'] = mode('/etc/rupert-surface/client.json') == 0o600
    out['credential_request_pending'] = device.path('/var/lib/rupert-provision/credential-request.json').exists()
    surface = device.text('/etc/rupert-surface/surface')
    out['surface'] = surface if surface and WORD.fullmatch(surface) else None
    out['surface_bundled'] = bool(out['surface']) and manifest['components']['runtime']['state'] == 'ready' \
        and out['surface'] in manifest['components']['runtime']['surfaces']
    ssh = device.path('/etc/ssh')
    keys = sorted(p.name for p in ssh.glob('ssh_host_*_key')) if ssh.is_dir() else []
    out['ssh_host_key_types'] = [k[len('ssh_host_'):-len('_key')] for k in keys]
    out['ssh_host_keys_private'] = bool(keys) and all(mode('/etc/ssh/' + k) == 0o600 for k in keys)
    hostname = device.text('/etc/hostname')
    out['hostname_is_device_id'] = bool(record) and hostname == record.get('device_id')
    machine_id = device.text('/etc/machine-id')
    out['machine_id_present'] = bool(machine_id)
    installed = {}
    for entry in bundle_manifest.files(manifest):
        if 'install_path' in entry:
            target = device.path(entry['install_path'])
            installed[entry['install_path']] = target.is_file() and bundle_manifest.digest(target) == entry['sha256']
    out['installed_files_match'] = installed
    out['complete'] = bool(out['board_matches_bundle'] and out['provisioned_by_this_bundle']
                           and out['client_config_owner_only'] and not out['credential_request_pending']
                           and out['surface_bundled'] and out['ssh_host_keys_private']
                           and out['hostname_is_device_id'] and out['machine_id_present']
                           and all(installed.values()))
    return out


def main(argv=None, device=None):
    parser = argparse.ArgumentParser(prog='provision.py', description='On-tablet provisioning; dry-run unless --apply.')
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('preflight', 'first-boot', 'assign', 'report'):
        sub = commands.add_parser(name)
        sub.add_argument('bundle')
        if name == 'first-boot':
            sub.add_argument('stage')
        if name in ('first-boot', 'assign'):
            sub.add_argument('--surface', required=True)
            sub.add_argument('--apply', action='store_true')
    args = parser.parse_args(argv)
    device = device or Device()
    try:
        if args.command == 'preflight':
            guard(device, args.bundle)
            print('preflight passed: this machine is the board the bundle was cut for. Nothing was changed.')
        elif args.command == 'first-boot':
            print('\n'.join(first_boot(device, args.bundle, args.stage, args.surface, args.apply)))
        elif args.command == 'assign':
            print('\n'.join(assign(device, args.bundle, args.surface, args.apply)))
        else:
            result = report(device, args.bundle)
            print(json.dumps(result, indent=2))
            return 0 if result.get('complete') else 3
    except (Refused, bundle_manifest.ManifestError) as error:
        print(f'refused: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
