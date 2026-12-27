#!/usr/bin/env python3
"""Run a shell script from stdin as root on one fleet tablet, host key checked.

    tools/ops/tablet-ssh UNIT < script.sh          # runs `sudo -n sh -s` on UNIT
    tools/ops/tablet-ssh UNIT --as-user < s.sh     # runs `sh -s` as the login user
    tools/ops/tablet-ssh UNIT --dry-run            # says what it would do; contacts nothing
    tools/ops/tablet-ssh --list                    # units in the fleet file

Everything about the units comes from a private fleet file, `artifacts/private/fleet.json`
(git-ignored; `tools/ops/fleet.example.json` shows the format), or the file named by
--fleet or $RUPERT_FLEET. Per unit: where its address comes from, the known_hosts file
recorded at its first start, the host-key alias the key was recorded under, the login user,
and optionally an identity file. Strict host-key checking is always on, so a wrong address
fails instead of connecting. Nothing is read from session transcripts.

Address discovery methods:
  file          the address is the first line of a private file
  fixed         a fixed address (for example the USB network)
  gateway-peer  ask the gateway host which peers hold the given gateway ports, then fallbacks;
                each candidate is tried with a host-key-checked `true` and the first that
                answers is used

Output (stdout and stderr together) has IPv4 and MAC addresses replaced by x.x.x.x and MAC,
as the old per-unit wrappers did; --no-redact passes it through. The exit status is ssh's.
"""
import argparse
import ipaddress
import json
import os
import re
import subprocess
import sys
from pathlib import Path

FORMAT = 'rupert-fleet/1'
UNIT_NAME = re.compile(r'^[a-z0-9][a-z0-9-]{0,31}$')
USER_NAME = re.compile(r'^[a-z_][a-z0-9_-]{0,31}$')
HOST = re.compile(r'^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$')
SSH_TARGET = re.compile(r'^[a-z_][a-z0-9_-]{0,31}@[A-Za-z0-9][A-Za-z0-9.-]{0,252}$')
IPV4 = re.compile(r'[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+')
MAC = re.compile(r'([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}')
COMMON = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes']


class FleetError(Exception):
    pass


def redact(text):
    return MAC.sub('MAC', IPV4.sub('x.x.x.x', text))


def repo_root():
    return Path(__file__).resolve().parents[2]


def default_fleet_path():
    """artifacts/private/fleet.json of this checkout, else of the main checkout (worktrees)."""
    env = os.environ.get('RUPERT_FLEET')
    if env:
        return Path(env)
    here = repo_root() / 'artifacts/private/fleet.json'
    if here.exists():
        return here
    try:
        common, prefix = subprocess.run(['git', '-C', str(repo_root()), 'rev-parse', '--path-format=absolute',
                                         '--git-common-dir', '--show-prefix'], check=True, capture_output=True,
                                        text=True).stdout.split('\n')[:2]
    except (OSError, subprocess.CalledProcessError):
        return here
    main = Path(common).parent / prefix / 'artifacts/private/fleet.json'
    return main if main.exists() else here


def _private_path(base, value, what):
    if not isinstance(value, str) or not value:
        raise FleetError(f'{what}: a path is required')
    path = Path(os.path.expanduser(value))
    if not path.is_absolute():
        path = base / path
    # Never a session transcript or anything in an agent's own session state.
    parts = path.parts
    in_sessions = any(parts[i] == '.claude' and parts[i + 1] in ('projects', 'sessions', 'todos')
                      for i in range(len(parts) - 1))
    if path.suffix == '.jsonl' or in_sessions:
        raise FleetError(f'{what}: refusing a transcript or agent-state path')
    return path


def load_fleet(path, allow_empty=False):
    """Read and check the fleet file. Relative paths in it are relative to its own directory.
    allow_empty: a first tablet is set up from a file that names the gateway and no unit yet."""
    path = Path(path)
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        raise FleetError(f'no fleet file at {path}; copy tools/ops/fleet.example.json there '
                         'and fill it in') from None
    if not isinstance(data, dict) or data.get('format') != FORMAT:
        raise FleetError(f'{path}: not a {FORMAT} file')
    base = path.resolve().parent
    gateway = data.get('gateway') or {}
    if gateway and not SSH_TARGET.match(str(gateway.get('ssh', ''))):
        raise FleetError('gateway.ssh must be user@host')
    default_identity = data.get('identity_file')
    units = data.get('units')
    if not isinstance(units, dict) or not (units or allow_empty):
        raise FleetError('units: at least one unit is required')
    checked = {}
    for name, unit in units.items():
        if not UNIT_NAME.match(name) or not isinstance(unit, dict):
            raise FleetError(f'{name!r}: bad unit name or entry')
        user = unit.get('user', 'user')
        if not USER_NAME.match(str(user)):
            raise FleetError(f'{name}: bad user')
        alias = unit.get('host_key_alias')
        if alias is not None and not HOST.match(str(alias)):
            raise FleetError(f'{name}: bad host_key_alias')
        identity = unit.get('identity_file', default_identity)
        address = unit.get('address')
        if not isinstance(address, dict):
            raise FleetError(f'{name}: address is required')
        method = address.get('method')
        if method == 'file':
            address = {'method': 'file', 'path': _private_path(base, address.get('path'), f'{name}.address.path')}
        elif method == 'fixed':
            if not HOST.match(str(address.get('value', ''))):
                raise FleetError(f'{name}: fixed address is not a host')
            address = {'method': 'fixed', 'value': address['value']}
        elif method == 'gateway-peer':
            ports = address.get('ports')
            if not gateway:
                raise FleetError(f'{name}: gateway-peer needs gateway.ssh')
            if not isinstance(ports, list) or not ports or \
                    not all(isinstance(p, int) and 0 < p < 65536 for p in ports):
                raise FleetError(f'{name}: gateway-peer needs a list of ports')
            fallback = address.get('fallback', [])
            for item in fallback:
                ok = (isinstance(item, str) and HOST.match(item)) or (
                    isinstance(item, dict) and set(item) == {'gateway_subnet_host'}
                    and isinstance(item['gateway_subnet_host'], int) and 0 < item['gateway_subnet_host'] < 255)
                if not ok:
                    raise FleetError(f'{name}: bad fallback {item!r}')
            address = {'method': 'gateway-peer', 'ports': ports, 'fallback': fallback}
        else:
            raise FleetError(f'{name}: unknown address method {method!r}')
        checked[name] = {
            'name': name,
            'user': user,
            'known_hosts': _private_path(base, unit.get('known_hosts'), f'{name}.known_hosts'),
            'host_key_alias': alias,
            'identity_file': _private_path(base, identity, f'{name}.identity_file') if identity else None,
            'address': address,
            'model': unit.get('model'),
            'room': unit.get('room'),
        }
    return {'gateway': gateway.get('ssh'), 'units': checked}


def ssh_command(unit, address, remote, timeout=10, stdin=True):
    cmd = ['ssh']
    if not stdin:
        cmd.append('-n')
    if unit['identity_file']:
        cmd += ['-i', str(unit['identity_file']), '-o', 'IdentitiesOnly=yes']
    cmd += COMMON + ['-o', f'ConnectTimeout={timeout}',
                     '-o', f'UserKnownHostsFile={unit["known_hosts"]}', '-o', 'LogLevel=ERROR']
    if unit['host_key_alias']:
        cmd += ['-o', f'HostKeyAlias={unit["host_key_alias"]}']
    return cmd + [f'{unit["user"]}@{address}', remote]


def gateway_command(gateway, remote):
    return ['ssh', '-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', gateway, remote]


def peers_query(ports):
    clause = ' or '.join(f'sport = :{p}' for p in ports)
    return f'ss -tn state established "( {clause} )"'


def parse_peers(output):
    """Peer addresses from `ss -tn state established` output (columns without State)."""
    seen = []
    for line in output.splitlines()[1:]:
        fields = line.split()
        if len(fields) < 4:
            continue
        host = fields[3].rsplit(':', 1)[0].strip('[]')
        if host.startswith('::ffff:'):
            host = host[len('::ffff:'):]
        if HOST.match(host) and host not in seen:
            seen.append(host)
    return seen


def parse_subnet_prefix(output):
    """The first IPv4 address of `hostname -I`, without its last octet ('a.b.c')."""
    for word in output.split():
        try:
            if ipaddress.ip_address(word).version == 4:
                return word.rsplit('.', 1)[0]
        except ValueError:
            continue
    return None


def run_capture(cmd):
    result = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True)
    return result.returncode, result.stdout


def candidates(fleet, unit, run=run_capture):
    address = unit['address']
    if address['method'] == 'fixed':
        return [address['value']]
    if address['method'] == 'file':
        try:
            value = address['path'].read_text().strip().splitlines()[0].strip()
        except (OSError, IndexError):
            raise FleetError(f'{unit["name"]}: address file missing or empty') from None
        if not HOST.match(value):
            raise FleetError(f'{unit["name"]}: address file does not hold a host')
        return [value]
    found = []
    status, out = run(gateway_command(fleet['gateway'], peers_query(address['ports'])))
    if status == 0:
        found += parse_peers(out)
    prefix = None
    for item in address['fallback']:
        if isinstance(item, str):
            found.append(item)
            continue
        if prefix is None:
            status, out = run(gateway_command(fleet['gateway'], 'hostname -I'))
            prefix = parse_subnet_prefix(out) if status == 0 else ''
        if prefix:
            found.append(f'{prefix}.{item["gateway_subnet_host"]}')
    return list(dict.fromkeys(found))


def choose(fleet, unit, run=run_capture):
    """The address to use: the only candidate, or the first that passes a host-key-checked probe."""
    found = candidates(fleet, unit, run)
    if unit['address']['method'] != 'gateway-peer':
        return found[0]
    for address in found:
        status, _ = run(ssh_command(unit, address, 'true', timeout=8, stdin=False))
        if status == 0:
            return address
    raise FleetError(f'{unit["name"]}: not found among {len(found)} candidate address(es)')


def describe(fleet, unit, remote):
    """The plan, without contacting anything and without any address."""
    a = unit['address']

    def state(path):
        return 'present' if path.is_file() else 'MISSING'

    if a['method'] == 'file':
        where = f'address from {a["path"].name} ({state(a["path"])})'
    elif a['method'] == 'fixed':
        where = 'fixed address'
    else:
        fb = ', '.join('fixed fallback' if isinstance(f, str) else
                       f'gateway subnet host {f["gateway_subnet_host"]}' for f in a['fallback'])
        where = (f'ask the gateway for peers of port(s) {", ".join(map(str, a["ports"]))}'
                 + (f'; fallback: {fb}' if fb else '') + '; first candidate passing a host-key check')
    cmd = ssh_command(unit, '<ADDRESS>', remote)
    return '\n'.join([
        f'unit: {unit["name"]}' + (f' ({unit["model"]}, {unit["room"]})' if unit['model'] else ''),
        f'discovery: {where}',
        f'known_hosts: {unit["known_hosts"].name} ({state(unit["known_hosts"])})' + (
            f', alias {redact(unit["host_key_alias"])}' if unit['host_key_alias'] else ''),
        'command: ' + ' '.join(redact(c) if c.startswith('HostKeyAlias=') else c for c in cmd),
    ])


def main(argv=None):
    ap = argparse.ArgumentParser(prog='tablet-ssh', description=__doc__.splitlines()[0])
    ap.add_argument('unit', nargs='?')
    ap.add_argument('--fleet', help='fleet file (default: artifacts/private/fleet.json)')
    ap.add_argument('--as-user', action='store_true', help='run `sh -s` as the login user, not root')
    ap.add_argument('--dry-run', action='store_true', help='print the plan; contact nothing')
    ap.add_argument('--no-redact', action='store_true', help='do not mask addresses in the output')
    ap.add_argument('--list', action='store_true', help='list the units')
    args = ap.parse_args(argv)
    try:
        fleet = load_fleet(args.fleet or default_fleet_path())
        if args.list:
            for name, unit in sorted(fleet['units'].items()):
                print(f'{name}\t{unit["model"] or ""}\t{unit["room"] or ""}\t{unit["address"]["method"]}')
            return 0
        if not args.unit:
            ap.error('a unit is required (see --list)')
        unit = fleet['units'].get(args.unit)
        if unit is None:
            raise FleetError(f'unknown unit {args.unit!r}; known: {", ".join(sorted(fleet["units"]))}')
        remote = 'sh -s' if args.as_user else 'sudo -n sh -s'
        if args.dry_run:
            print(describe(fleet, unit, remote))
            return 0
        if not unit['known_hosts'].is_file():
            raise FleetError(f'{unit["name"]}: known_hosts file {unit["known_hosts"].name} is missing')
        address = choose(fleet, unit)
        cmd = ssh_command(unit, address, remote)
    except FleetError as error:
        print(f'tablet-ssh: {redact(str(error))}', file=sys.stderr)
        return 2
    if args.no_redact:
        return subprocess.run(cmd).returncode
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                            errors='replace')
    for line in proc.stdout:
        sys.stdout.write(redact(line))
        sys.stdout.flush()
    return proc.wait()


if __name__ == '__main__':
    sys.exit(main())
