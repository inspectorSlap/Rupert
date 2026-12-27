#!/usr/bin/env python3
"""Save what a rebuilt Pi needs that is not in Git, as the private directory bootstrap.py reads.

Read-only on the Pi. Run as root, from the Mac, with the program on standard input and the tar
stream back on standard output (it refuses to write the archive to a terminal):

    ssh $RUPERT_PI 'sudo -n python3 - ' < pi/bootstrap/backup.py \\
        > artifacts/private/pi-rebuild/pi-backup-$(date +%Y%m%d).tar

The archive holds tokens, the gateway CA key, entity ids and tablet credentials: it is as
private as artifacts/private/ itself (owner-only, never in Git, never printed). Its layout is the
`--private` directory of pi/bootstrap/bootstrap.py:

  pi.json                     format rupert-pi/1: account, interface, tls_name, rooms -> ports
  home-assistant-config.tar   /var/lib/rupert-home-assistant without the recorder database,
                              logs and Home Assistant's own backups
  gateway-ca.tar              /var/lib/rupert-gateway (CA key and certificate, current leaf)
  gateway-bedroom/            /etc/rupert-gateway/*, and systemd/: the bedroom unit and drop-ins
  rooms/ROOM/                 /etc/rupert-gateway-ROOM/*, with instance.env rebuilt from the unit's
                              command and a SHA256SUMS: a stage install_room_instance.sh takes
  gateway-state.tar           the gateways' ledgers, display caches and TV pins
  recipes.tar                 /var/lib/rupert-recipes: the family's recipes and their versions
  ssh/authorized_keys         the account's SSH public keys

Standard error gets one content-free line per item. Nothing is changed on the Pi.
"""
import hashlib
import io
import json
import os
import re
import shlex
import sys
import tarfile
import time
from pathlib import Path

ROOT = Path(os.environ.get('RUPERT_BACKUP_ROOT', '/'))  # tests only
ACCOUNT = 'raspberrypi'
HA_SKIP = re.compile(r'^(home-assistant_v2\.db.*|home-assistant\.log.*|backups(/.*)?|tts(/.*)?|\.cloud(/.*)?)$')
# The unit options install_room_instance.sh writes, back to the instance.env line that made them.
WITH_VALUE = {'--light-group-entity': 'LIGHT_GROUP_ENTITY', '--light-group-members': 'LIGHT_GROUP_MEMBERS',
              '--light-scenes': 'LIGHT_SCENES', '--light-ceiling-group': 'LIGHT_CEILING_GROUP',
              '--tv-extra-keys': 'TV_EXTRA_KEYS'}
FILE_OPTION = {'--room-scenes': 'ROOM_SCENES=room-scenes.json', '--room-lights': 'ROOM_LIGHTS=room-lights.json',
               '--doorbell': 'DOORBELL=doorbell.json', '--tv-recents': 'TV_RECENTS=yes'}
BASE = {'--credentials', '--interface', '--cert', '--key', '--bind-interface', '--port', '--rupertlife-config',
        '--rupertlife-cache', '--home-assistant-config', '--light-ledger', '--tv-config', '--light-group'}


def p(path):
    return ROOT / str(path).lstrip('/')


def note(text):
    print(text, file=sys.stderr, flush=True)


def exec_start(unit_text):
    """The last ExecStart= of a unit and its drop-ins, as words."""
    command = ''
    for line in unit_text.splitlines():
        if line.startswith('ExecStart='):
            command = line[len('ExecStart='):]
    return shlex.split(command)


def unit_with_dropins(name):
    text = p(f'/etc/systemd/system/{name}').read_text()
    d = p(f'/etc/systemd/system/{name}.d')
    if d.is_dir():
        for f in sorted(d.glob('*.conf')):
            text += '\n' + f.read_text()
    return text


def option(words, name):
    return words[words.index(name) + 1] if name in words and words.index(name) + 1 < len(words) else None


def instance_env(words):
    """instance.env lines for a room unit's command, or raises ValueError on an option it does not know."""
    lines, i = [], 0
    while i < len(words):
        w = words[i]
        if w in WITH_VALUE:
            lines.append(f'{WITH_VALUE[w]}={words[i + 1]}')
            i += 2
        elif w in FILE_OPTION:
            lines.append(FILE_OPTION[w])
            i += 2
        elif w in BASE:
            i += 2
        elif w.startswith('--'):
            raise ValueError(w)
        else:
            i += 1
    return ''.join(line + '\n' for line in lines)


def add_bytes(tar, name, data, mode=0o600):
    info = tarfile.TarInfo(name)
    info.size, info.mode, info.mtime = len(data), mode, int(time.time())
    tar.addfile(info, io.BytesIO(data))


def tar_of(directory, skip=None):
    """A tar (bytes) of a directory's contents, owners and modes kept, names relative to it."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w') as t:
        for path in sorted(directory.rglob('*')):
            rel = path.relative_to(directory).as_posix()
            if skip and skip.match(rel):
                continue
            if path.is_symlink() or path.is_file() or path.is_dir():
                t.add(path, arcname=rel, recursive=False)
    return buf.getvalue()


def main():
    if sys.stdout.isatty():
        note('backup.py: refusing to write the archive to a terminal; redirect it to a private file')
        return 2
    if ROOT == Path('/') and os.geteuid() != 0:
        note('backup.py: run as root (sudo -n python3 -)')
        return 2
    out = tarfile.open(fileobj=sys.stdout.buffer, mode='w|')
    rooms, tls_name, interface, missing = {}, None, None, []
    try:
        ha = p('/var/lib/rupert-home-assistant')
        if ha.is_dir():
            add_bytes(out, 'home-assistant-config.tar', tar_of(ha, HA_SKIP))
            note('home-assistant-config.tar: saved (recorder database, logs and backups left out)')
        else:
            missing.append('Home Assistant configuration')
        ca = p('/var/lib/rupert-gateway')
        if ca.is_dir():
            add_bytes(out, 'gateway-ca.tar', tar_of(ca))
            note('gateway-ca.tar: saved')
        else:
            missing.append('gateway CA')
        bedroom = p('/etc/rupert-gateway')
        if bedroom.is_dir():
            for f in sorted(bedroom.iterdir()):
                if f.is_file():
                    add_bytes(out, f'gateway-bedroom/{f.name}', f.read_bytes(), f.stat().st_mode & 0o777)
            unit = p('/etc/systemd/system/rupert-gateway.service')
            if unit.is_file():
                add_bytes(out, 'gateway-bedroom/systemd/rupert-gateway.service', unit.read_bytes(), 0o644)
                d = p('/etc/systemd/system/rupert-gateway.service.d')
                for f in sorted(d.glob('*.conf')) if d.is_dir() else []:
                    add_bytes(out, f'gateway-bedroom/systemd/rupert-gateway.service.d/{f.name}', f.read_bytes(), 0o644)
                words = exec_start(unit_with_dropins('rupert-gateway.service'))
                interface = option(words, '--bind-interface')
            note('gateway-bedroom/: saved')
        else:
            missing.append('bedroom gateway configuration')
        renew = p('/etc/systemd/system/rupert-gateway-renew.service')
        if renew.is_file():
            tls_name = option(exec_start(renew.read_text()), '--name')
        for unit in sorted(p('/etc/systemd/system').glob('rupert-gateway-*.service')):
            room = unit.name[len('rupert-gateway-'):-len('.service')]
            if room == 'renew' or not re.fullmatch(r'[a-z]{1,24}', room):
                continue
            config = p(f'/etc/rupert-gateway-{room}')
            if not config.is_dir():
                continue
            words = exec_start(unit_with_dropins(unit.name))
            sums = []
            for f in sorted(config.iterdir()):
                if f.is_file() and f.name != '.install_room_instance':
                    data = f.read_bytes()
                    add_bytes(out, f'rooms/{room}/{f.name}', data, f.stat().st_mode & 0o777)
                    sums.append(f'{hashlib.sha256(data).hexdigest()}  {f.name}\n')
            try:
                env = instance_env(words).encode()
            except ValueError as unknown:
                note(f'rooms/{room}/: the unit runs an option this backup does not know ({unknown}); '
                     'write its instance.env by hand')
                env = None
            if env is not None:
                add_bytes(out, f'rooms/{room}/instance.env', env, 0o644)
                sums.append(f'{hashlib.sha256(env).hexdigest()}  instance.env\n')
                add_bytes(out, f'rooms/{room}/SHA256SUMS', ''.join(sums).encode(), 0o644)
            port = option(words, '--port')
            if port and port.isdigit():
                rooms[room] = int(port)
            note(f'rooms/{room}/: saved' + ('' if env is not None else ' (no instance.env)'))
        caches = [d for d in sorted(p('/var/lib').glob('rupert-gateway*-cache')) if d.is_dir()]
        if caches:
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode='w') as t:
                for d in caches:
                    t.add(d, arcname=d.name)
            add_bytes(out, 'gateway-state.tar', buf.getvalue())
            note(f'gateway-state.tar: {len(caches)} gateway caches saved')
        recipes = p('/var/lib/rupert-recipes')
        if recipes.is_dir():
            add_bytes(out, 'recipes.tar', tar_of(recipes))
            note('recipes.tar: saved')
        keys = p(f'/home/{ACCOUNT}/.ssh/authorized_keys')
        if keys.is_file():
            add_bytes(out, 'ssh/authorized_keys', keys.read_bytes(), 0o600)
            note('ssh/authorized_keys: saved')
        pi = {'format': 'rupert-pi/1', 'account': ACCOUNT, 'interface': interface or 'wlan0',
              'tls_name': tls_name or '', 'rooms': rooms}
        add_bytes(out, 'pi.json', (json.dumps(pi, indent=2) + '\n').encode())
        note(f'pi.json: {len(rooms)} room instances' + ('' if tls_name else '; no certificate name found'))
    finally:
        out.close()
    if missing:
        note('not found: ' + ', '.join(missing))
    return 0


if __name__ == '__main__':
    sys.exit(main())
