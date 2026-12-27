#!/usr/bin/env python3
"""Read what Home Assistant reports for one of a room's devices, through the gateway host.

    tools/ops/ha-read ROOM tv                 the room's TV (its media player)
    tools/ops/ha-read ROOM tv-remote          the TV's remote entity
    tools/ops/ha-read ROOM light CONTROL      one light, by the control id the gateway uses
    tools/ops/ha-read ROOM lights             every light the room binds, one line each
    tools/ops/ha-read ROOM doorbell           the doorbell's chime and motion events
    tools/ops/ha-read ... --dry-run           print what would run; contact nothing

ROOM is the gateway instance's room word: `bedroom` is the existing gateway
(/etc/rupert-gateway), any other word is /etc/rupert-gateway-ROOM (familyroom, kitchen).

Read-only, by construction. On the gateway host, as root (`sudo -n`), a fixed Python program
reads the room's own private file (tv.json, lights.json or doorbell.json), takes the entity and
the Home Assistant address and token from it, and makes one GET to `/api/states/<entity>` per
device. It makes no other request: no service call, no TV key, no write, and it never polls
(one read per run). Replaces the scratchpad `tv-read.sh` of 2026-12-09; the key and
app senders (`br-key.sh`, `br-app.sh`) are deliberately not moved: they send TV keys.

Nothing private is printed: not the token (it stays in the program on the gateway host), not
the entity id (devices are named by role or control id), not the friendly name (a household
name) and no attribute that names an id, address, host, MAC, serial, picture or URL. Any
address or MAC left in a value is masked, as tablet-ssh masks them. The gateway host comes from
the private fleet file's `gateway.ssh` (artifacts/private/fleet.json; see fleet.example.json).
"""
import argparse
import re
import subprocess
import sys

import tablet_ssh

ROOM = re.compile(r'^[a-z]{1,24}$')
CONTROL = re.compile(r'^[a-z][a-z0-9_-]{0,31}$')
WHATS = ('tv', 'tv-remote', 'light', 'lights', 'doorbell')

# Runs on the gateway host as root, with ROOM WHAT [CONTROL] as arguments; the program itself
# comes on standard input. Only GET /api/states/<entity>, at most 8 lights, 5 s each.
REMOTE = r'''
import json, re, sys, urllib.error, urllib.parse, urllib.request
room, what = sys.argv[1], sys.argv[2]
control = sys.argv[3] if len(sys.argv) > 3 else None
base = '/etc/rupert-gateway' if room == 'bedroom' else '/etc/rupert-gateway-' + room
ENTITY = re.compile(r'^[a-z_]+\.[a-z0-9_]+$')
HIDE = re.compile(r'(^|_)(id|ids|name|friendly|picture|url|host|ip|address|mac|serial|token|entity)(_|$)')
def load(name):
    try:
        with open(base + '/' + name) as f:
            return json.load(f)
    except FileNotFoundError:
        sys.exit('ha-read: this room has no ' + name)
def get(conf, entity):
    if not ENTITY.match(entity):
        sys.exit('ha-read: the configuration names something that is not an entity')
    url = conf['base_url'].rstrip('/') + '/api/states/' + urllib.parse.quote(entity)
    req = urllib.request.Request(url, method='GET', headers={'Authorization': 'Bearer ' + conf['token']})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None
    opener = urllib.request.build_opener(NoRedirect, urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=5) as r:
            return json.loads(r.read(65536))
    except urllib.error.HTTPError as e:
        return {'state': 'http ' + str(e.code)}
    except OSError as e:
        return {'state': 'unreachable (' + type(e).__name__ + ')'}
def show(label, d, detail):
    print(label + ': ' + str(d.get('state')) + ('  changed ' + d['last_changed'][11:19] if d.get('last_changed') else ''))
    if detail:
        for k, v in sorted((d.get('attributes') or {}).items()):
            if not HIDE.search(k.lower()):
                print('  ' + k + ' = ' + json.dumps(v, ensure_ascii=False)[:160])
if what in ('tv', 'tv-remote'):
    conf = load('tv.json')
    key = 'media_player' if what == 'tv' else 'remote'
    show(what, get(conf, conf['tv'][key]), True)
elif what in ('light', 'lights'):
    conf = load('lights.json')
    bindings = conf['bindings']
    if what == 'light':
        if control not in bindings:
            sys.exit('ha-read: no light with that control id; known: ' + ', '.join(sorted(bindings)))
        show('light ' + control, get(conf, bindings[control]), True)
    else:
        for c in sorted(bindings)[:8]:
            show('light ' + c, get(conf, bindings[c]), False)
elif what == 'doorbell':
    conf = load('doorbell.json')
    for kind, entity in sorted(conf['doorbell']['events'].items()):
        show('doorbell ' + kind, get(conf, entity), False)
'''


def remote_command(room, what, control=None):
    words = ['sudo', '-n', 'python3', '-', room, what] + ([control] if control else [])
    return ' '.join(words)


def check_args(room, what, control):
    if not ROOM.match(room or ''):
        raise ValueError('ROOM: lower-case letters only (bedroom, familyroom, kitchen, ...)')
    if what not in WHATS:
        raise ValueError(f'WHAT: one of {", ".join(WHATS)}')
    if what == 'light':
        if not CONTROL.match(control or ''):
            raise ValueError('light needs a CONTROL id (lower-case letters, digits, _ and -)')
    elif control is not None:
        raise ValueError(f'{what} takes no CONTROL')


def main(argv=None, run=subprocess.run):
    ap = argparse.ArgumentParser(prog='ha-read', description=__doc__.splitlines()[0])
    ap.add_argument('room')
    ap.add_argument('what', choices=WHATS)
    ap.add_argument('control', nargs='?')
    ap.add_argument('--fleet', help='fleet file (default: artifacts/private/fleet.json)')
    ap.add_argument('--dry-run', action='store_true', help='print the plan; contact nothing')
    args = ap.parse_args(argv)
    try:
        check_args(args.room, args.what, args.control)
    except ValueError as error:
        ap.error(str(error))
    remote = remote_command(args.room, args.what, args.control)
    if args.dry_run:
        print(f'on the gateway host (fleet gateway.ssh), read-only: {remote}')
        print('program on stdin: GET /api/states/<entity> for the entity the room file names; '
              'nothing else')
        return 0
    try:
        fleet = tablet_ssh.load_fleet(args.fleet or tablet_ssh.default_fleet_path())
    except tablet_ssh.FleetError as error:
        print(f'ha-read: {tablet_ssh.redact(str(error))}', file=sys.stderr)
        return 2
    if not fleet['gateway']:
        print('ha-read: the fleet file names no gateway.ssh', file=sys.stderr)
        return 2
    cmd = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', fleet['gateway'], remote]
    proc = run(cmd, input=REMOTE, capture_output=True, text=True, errors='replace')
    sys.stdout.write(tablet_ssh.redact(proc.stdout))
    sys.stderr.write(tablet_ssh.redact(proc.stderr))
    return proc.returncode


if __name__ == '__main__':
    sys.exit(main())
