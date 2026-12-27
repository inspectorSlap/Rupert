#!/usr/bin/env python3
"""Send ONE named key to a room's TV, for a grid-mapping session with a person at the TV.

    tools/ops/tv-grid-key ROOM KEY            say what would be sent; contact nothing (the default)
    tools/ops/tv-grid-key ROOM KEY --send     send that one key, once

KEY is one of: up, down, left, right, ok, back. ROOM is the gateway instance's room word:
`bedroom` is the existing gateway (/etc/rupert-gateway), any other word is
/etc/rupert-gateway-ROOM (familyroom, kitchen).

For mapping an app's on-screen letter grid (docs/tv-grid-mapping.md):
every key is an announced physical test (the key, START, the person says what moved). Never in a
loop, never unattended, never to "see what happens" on a TV nobody is watching.

It goes through the gateway's own key path, not around it. On the gateway host, as root
(`sudo -n`), a fixed program imports the INSTALLED gateway's tv.py (/opt/rupert-gateway), reads
the room's own private tv.json, and uses that module's allowlist and its Home Assistant
adapter: the key must be one of the six above, one of tv.KEYS, a `remote.send_command` key, and
one this room's TV is configured to offer. One Home Assistant state read first (the TV must
report on; nothing is asked of the TV itself), then the one request, once: a failed or
timed-out request is reported NOT CONFIRMED and is never sent again. Two keys from this tool
are never closer than half a second (a lock file under /run). It is a separate process from
the running gateway, so it does not wait behind that gateway's lane: do not press the tablet's
remote while a key is being sent here.

Nothing private is printed: not the token, not an entity id, not an address. The gateway host
comes from the private fleet file's `gateway.ssh` (artifacts/private/fleet.json; see
fleet.example.json).
"""
import argparse
import re
import subprocess
import sys

import tablet_ssh

ROOM = re.compile(r'^[a-z]{1,24}$')
KEYS = ('up', 'down', 'left', 'right', 'ok', 'back')

# Runs on the gateway host as root, with ROOM KEY as arguments; the program itself comes on
# standard input. One Home Assistant state read, then at most one service request.
REMOTE = r'''
import fcntl, json, sys, time
room, key = sys.argv[1], sys.argv[2]
base = '/etc/rupert-gateway' if room == 'bedroom' else '/etc/rupert-gateway-' + room
KEYS = ('up', 'down', 'left', 'right', 'ok', 'back')
if key not in KEYS:
    sys.exit('tv-grid-key: not a mapping key')
sys.dont_write_bytecode = True
sys.path.insert(0, '/opt/rupert-gateway')
import tv
try:
    with open(base + '/tv.json') as f:
        conf = json.load(f)
except FileNotFoundError:
    sys.exit('tv-grid-key: this room has no tv.json')
room_tv = conf['tv']
if key not in room_tv['keys'] or tv.KEYS.get(key, (None, None))[:2] != ('remote', 'send_command'):
    sys.exit('tv-grid-key: this room does not offer that key; nothing sent')
try:
    adapter = tv.HomeAssistantTv(conf['base_url'], conf['token'], room_tv['media_player'], room_tv['remote'], conf['allow_local_http'])
except ValueError:
    sys.exit('tv-grid-key: the room file is not one the gateway takes; nothing sent')
with open('/run/rupert-tv-grid-key.' + room, 'a+') as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        sys.exit('tv-grid-key: another key is being sent; nothing sent')
    lock.seek(0)
    last = lock.read().strip()
    if last and time.time() - float(last) < 0.5:
        sys.exit('tv-grid-key: too soon after the last key; nothing sent')
    try:
        state = adapter.read()
    except Exception as exc:
        sys.exit('tv-grid-key: Home Assistant did not answer (%s); nothing sent' % type(exc).__name__)
    if not (state['available'] and state['power'] is True):
        sys.exit('tv-grid-key: the TV does not report on; nothing sent')
    lock.seek(0)
    lock.truncate()
    lock.write(repr(time.time()))
    lock.flush()
    try:
        adapter.send(key)
    except Exception as exc:
        sys.exit('tv-grid-key: NOT CONFIRMED (%s): %s may or may not have reached the TV. It is not sent again.' % (type(exc).__name__, key))
print('sent %s once at %s (Home Assistant accepted it; not proof the TV acted)' % (key, time.strftime('%H:%M:%S')))
'''


def remote_command(room, key):
    return ' '.join(['sudo', '-n', 'python3', '-', room, key])


def check_args(room, key):
    if not ROOM.match(room or ''):
        raise ValueError('ROOM: lower-case letters only (bedroom, familyroom, kitchen, ...)')
    if key not in KEYS:
        raise ValueError(f'KEY: one of {", ".join(KEYS)}')


def send(room, key, fleet_path=None, run=subprocess.run, out=None, err=None):
    """Send one key through the gateway host. Returns the remote program's exit status (0: sent)."""
    check_args(room, key)
    out, err = out or sys.stdout, err or sys.stderr
    try:
        fleet = tablet_ssh.load_fleet(fleet_path or tablet_ssh.default_fleet_path())
    except tablet_ssh.FleetError as error:
        print(f'tv-grid-key: {tablet_ssh.redact(str(error))}', file=err)
        return 2
    if not fleet['gateway']:
        print('tv-grid-key: the fleet file names no gateway.ssh', file=err)
        return 2
    cmd = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', fleet['gateway'], remote_command(room, key)]
    proc = run(cmd, input=REMOTE, capture_output=True, text=True, errors='replace')
    out.write(tablet_ssh.redact(proc.stdout))
    err.write(tablet_ssh.redact(proc.stderr))
    return proc.returncode


def main(argv=None, run=subprocess.run):
    ap = argparse.ArgumentParser(prog='tv-grid-key', description=__doc__.splitlines()[0])
    ap.add_argument('room')
    ap.add_argument('key', choices=KEYS)
    ap.add_argument('--send', action='store_true', help='really send the key (default: say what would be sent)')
    ap.add_argument('--fleet', help='fleet file (default: artifacts/private/fleet.json)')
    args = ap.parse_args(argv)
    try:
        check_args(args.room, args.key)
    except ValueError as error:
        ap.error(str(error))
    if not args.send:
        print(f'DRY RUN, nothing contacted. With --send, on the gateway host (fleet gateway.ssh): {remote_command(args.room, args.key)}')
        print(f'program on stdin: the installed gateway\'s tv.py, the room\'s tv.json; one Home Assistant state read, '
              f'then the key "{args.key}" once (never resent)')
        return 0
    return send(args.room, args.key, args.fleet, run)


if __name__ == '__main__':
    sys.exit(main())
