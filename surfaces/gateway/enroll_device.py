#!/usr/bin/env python3
"""Add ONE tablet to the home gateway. Run as root on the gateway host.

    enroll_device.py DEVICE_ID [--lights] [--tv] < token

The token is read from standard input so it is never an argument and never shown; it is the
43-character token generated on the tablet itself. DEVICE_ID is added to devices.json, and to
the lamp and TV allowlists only when --lights / --tv are given. Nothing else in those files
changes. The three files are backed up first; the gateway is restarted and, if it does not
come back, the backups are restored and it is restarted again.

    enroll_device.py DEVICE_ID --remove     takes the tablet out of all three files again.

Prints content-free facts only. This is manual development provisioning, not an enrollment
service: see protocol/development-transport.md.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

CONFIG = Path('/etc/rupert-gateway')
# Once the gateway that ran from CONFIG was adopted as a room instance
# (install_room_instance.sh --adopt-existing), its files are kept only for that adoption's
# restore: a tablet is enrolled with install_room_instance.sh --enrol-device, never here.
ANCHOR = Path('/etc/systemd/system/rupert-gateway.service.d/zzzz-room-instance-anchor.conf')
BACKUP = Path('/var/lib/rupert-gateway-enroll')
FILES = ('devices.json', 'lights.json', 'tv.json')
IDENT = re.compile('[a-z][a-z0-9_-]{0,63}')
TOKEN = re.compile('[A-Za-z0-9_-]{43}')
MOST = 32


def enrolled(devices, lights, tv, ident, token, with_lights, with_tv):
    """The three configurations with one tablet added. Raises ValueError and changes nothing
    when the name or token is malformed, the name is taken, the token is already another
    tablet's, or the gateway's limit of devices is reached."""
    if not IDENT.fullmatch(ident):
        raise ValueError('device name')
    if not isinstance(token, str) or not TOKEN.fullmatch(token):
        raise ValueError('token format')
    if ident in devices:
        raise ValueError('device already enrolled')
    if token in devices.values():
        raise ValueError('token belongs to another device')
    if len(devices) >= MOST:
        raise ValueError('device limit')
    devices = {**devices, ident: token}
    if with_lights:
        lights = {**lights, 'allowed_devices': list(lights['allowed_devices']) + [ident]}
    if with_tv:
        tv = {**tv, 'allowed_devices': list(tv['allowed_devices']) + [ident]}
    return devices, lights, tv


def removed(devices, lights, tv, ident):
    """The three configurations with one tablet taken out. The last tablet cannot be removed:
    the gateway refuses an empty device list and an empty allowlist."""
    if ident not in devices:
        raise ValueError('device is not enrolled')
    devices = {k: v for k, v in devices.items() if k != ident}
    lights = {**lights, 'allowed_devices': [d for d in lights['allowed_devices'] if d != ident]}
    tv = {**tv, 'allowed_devices': [d for d in tv['allowed_devices'] if d != ident]}
    if not devices or not lights['allowed_devices'] or not tv['allowed_devices']:
        raise ValueError('that would leave a list empty')
    return devices, lights, tv


def replace(path, value):
    old = path.stat()
    fresh = path.with_name(path.name + '.new')
    fd = os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as out:
        json.dump(value, out, indent=1)
        out.write('\n')
    os.chown(fresh, old.st_uid, old.st_gid)
    os.chmod(fresh, old.st_mode & 0o777)
    os.replace(fresh, path)


def gateway_answers():
    for _ in range(20):
        time.sleep(1)
        if subprocess.run(['systemctl', 'is-active', '--quiet', 'rupert-gateway']).returncode:
            continue
        listening = subprocess.run(['ss', '-ltnH', 'sport', '=', ':9443'],
                                   capture_output=True, text=True).stdout.strip()
        if listening:
            time.sleep(3)   # still there a moment later, not a start that then fell over
            return subprocess.run(['systemctl', 'is-active', '--quiet', 'rupert-gateway']).returncode == 0
    return False


def main(argv):
    if os.geteuid() != 0:
        raise SystemExit('enroll_device: run as root')
    if len(argv) < 2:
        raise SystemExit('usage: enroll_device.py DEVICE_ID [--lights] [--tv] | --remove')
    ident, flags = argv[1], set(argv[2:])
    if flags - {'--lights', '--tv', '--remove'}:
        raise SystemExit('enroll_device: unknown option')
    if ANCHOR.exists():
        raise SystemExit('enroll_device: nothing changed: the gateway was adopted as a room instance; '
                         'use install_room_instance.sh --enrol-device DEVICE ROOM')
    before = [json.loads((CONFIG / f).read_text()) for f in FILES]
    try:
        if '--remove' in flags:
            after = removed(*before, ident)
        else:
            after = enrolled(*before, ident, sys.stdin.readline().strip(),
                             '--lights' in flags, '--tv' in flags)
    except ValueError as problem:
        raise SystemExit('enroll_device: nothing changed: %s' % problem)
    keep = BACKUP / ('%s-%s' % (ident, time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())))
    keep.mkdir(mode=0o700, parents=True)
    os.chmod(BACKUP, 0o700)
    for f in FILES:
        shutil.copy2(CONFIG / f, keep / f)
        os.chmod(keep / f, 0o600)
    for f, value in zip(FILES, after):
        replace(CONFIG / f, value)
    subprocess.run(['systemctl', 'restart', 'rupert-gateway'], check=False)
    if not gateway_answers():
        for f, value in zip(FILES, before):
            replace(CONFIG / f, value)
        subprocess.run(['systemctl', 'restart', 'rupert-gateway'], check=False)
        raise SystemExit('enroll_device: the gateway did not come back; the three files are '
                         'restored and it was restarted (%s)'
                         % ('answers again' if gateway_answers() else 'STILL NOT ANSWERING'))
    print('enroll_device: %s; devices=%d lamps_allowed=%d tv_allowed=%d; backup kept in %s'
          % ('removed' if '--remove' in flags else 'enrolled', len(after[0]),
             len(after[1]['allowed_devices']), len(after[2]['allowed_devices']), keep))


if __name__ == '__main__':
    main(sys.argv)
