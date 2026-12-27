#!/usr/bin/env python3
"""Write the stages of a room that is two Cync bulbs and nothing else (no wall tablet of its own, no TV), on the Pi, for
gateway/install_room_instance.sh: nobody types a light's name, and nothing private is printed.

    PI$ sudo python3 make-lamp-room.py first ROOM DEVICE /root/stage-ROOM < home-assistant.token
    PI$ sudo python3 make-lamp-room.py group ROOM /root/stage-ROOM-group --scenes two-bulb-room-scenes.json

`first` is the new room: the two bulbs of the house that no gateway has, each its own on and off. It refuses unless
there are exactly two, in one Home Assistant area. Standard input is the room's own Home Assistant token (the "Rupert
gateways" user, never an admin's); it is tried on both bulbs. DEVICE is the one client that may use the room. Its stage is
installed with `--first-device`, which adds the client's credential.

`group` is the same room once add_cync_group_light_entry.sh has made its group light: both bulbs as one light (one
command, never two close together), the room's scenes, and saving them (scene-save-v1). It copies the installed room's own
files, finds the group light of exactly those two bulbs, and is installed with `--update`. --swap: the bulb called Left is the
other one (nobody knows which is which until one is tapped). --answer-early: one bulb misses commands, so a tap isn't kept waiting for
it (protocol/room-v1.md, answer_early).

OUT must not be there yet; it is owner-only and holds a token: remove it afterwards. Undo: rm -r OUT.
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, urllib.request
from pathlib import Path

PRIVATE = ('devices.json', 'lights.json')
TOKEN = r'[A-Za-z0-9_.-]{20,2048}'


def home_assistant_config():
    fmt = '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}'
    return subprocess.run(['docker', 'inspect', '-f', fmt, 'rupert-home-assistant'], check=True, capture_output=True, text=True).stdout.strip()


def registry(ha, name, key):
    return json.loads((Path(ha) / '.storage' / ('core.' + name)).read_text())['data'][key]


def cync(ha, platform='cync'):
    return [e for e in registry(ha, 'entity_registry', 'entities')
            if e['entity_id'].startswith('light.') and e.get('platform') == platform and not e.get('disabled_by')]


def free_bulbs(ha, etc):
    """The two bulbs no gateway has: their entity ids, in the registry's order of ids."""
    taken = set()
    for file in Path(etc).glob('rupert-gateway*/lights.json'):
        taken |= set(json.loads(file.read_text()).get('bindings', {}).values())
    free = sorted((e for e in cync(ha) if e['entity_id'] not in taken), key=lambda e: e['entity_id'])
    if len(free) != 2:
        raise ValueError('%d bulbs belong to no room; this is for exactly two' % len(free))
    area = {d['id']: d.get('area_id') for d in registry(ha, 'device_registry', 'devices')}
    where = {e.get('area_id') or area.get(e.get('device_id')) for e in free}
    if len(where) != 1 or None in where:
        raise ValueError('the two bulbs no room has are not in one Home Assistant area')
    return [e['entity_id'] for e in free]


def group_light(ha, bulbs):
    """The group light rupert_cync_groups made of exactly these bulbs (its unique id says which)."""
    ids = {e['entity_id']: e['unique_id'] for e in cync(ha)}
    if not all(b in ids for b in bulbs):
        raise ValueError('a bulb of the room is not in Home Assistant')
    want = 'rupert_cync_group_' + '_'.join(sorted(ids[b] for b in bulbs))
    found = [e['entity_id'] for e in cync(ha, 'rupert_cync_groups') if e['unique_id'] == want]
    if len(found) != 1:
        raise ValueError('no group light of exactly these two bulbs; add_cync_group_light_entry.sh makes it')
    return found[0]


def reads(base, token, entity):
    request = urllib.request.Request(base.rstrip('/') + '/api/states/' + entity, headers={'Authorization': 'Bearer ' + token})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=10) as reply:
            return json.load(reply).get('entity_id') == entity
    except (OSError, ValueError):
        return False


def write(out, files):
    out = Path(out)
    out.mkdir(mode=0o700)
    try:
        for name, data in files.items():
            with os.fdopen(os.open(out / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as f:
                f.write(data if isinstance(data, bytes) else (json.dumps(data, indent=2) + '\n').encode())
            os.chmod(out / name, 0o600 if name in PRIVATE else 0o644)
        sums = ''.join('%s  %s\n' % (hashlib.sha256((out / n).read_bytes()).hexdigest(), n) for n in sorted(files))
        (out / 'SHA256SUMS').write_text(sums)
    except BaseException:
        shutil.rmtree(out)
        raise


def first(a, token):
    if not re.fullmatch(TOKEN, token):
        raise ValueError('standard input is not a Home Assistant token')
    house = json.loads((Path(a.etc) / 'rupert-gateway/lights.json').read_text())
    bulbs = free_bulbs(a.ha, a.etc)
    if not all(reads(house['base_url'], token, b) for b in bulbs):
        raise ValueError('Home Assistant does not show both bulbs to that token')
    names = [a.room + '_left', a.room + '_right']
    write(a.out, {
        'lights.json': {'base_url': house['base_url'], 'token': token, 'allow_local_http': house['allow_local_http'],
                        'allowed_devices': [a.device], 'bindings': dict(zip(names, bulbs)), 'labels': dict(zip(names, ('Left', 'Right')))},
        'room.json': {'version': 1, 'room': a.room, 'state': '/var/lib/rupert-gateway-%s-cache' % a.room, 'capabilities': {'lights': {'config': 'lights.json'}}},
        'interface.json': {'version': 1, 'title': 'Room', 'controls': [{'id': 'status', 'type': 'text', 'label': 'Ready'}]}})
    return 'two bulbs, one area; both answered the token'


def group(a):
    here = Path(a.etc) / ('rupert-gateway-' + a.room)
    lights = json.loads((here / 'lights.json').read_text())
    if a.swap:
        lights['bindings'] = dict(zip(lights['bindings'], reversed(list(lights['bindings'].values()))))
    lights['group_entity'] = group_light(a.ha, list(lights['bindings'].values()))
    room = json.loads((here / 'room.json').read_text())
    if set(room['capabilities']) - {'lights', 'light-groups'}:
        raise ValueError('the room has more than its bulbs: change it with runbook 2')
    scenes = Path(a.scenes).read_bytes()
    room['capabilities'] = {'lights': room['capabilities']['lights'],
                            'light-groups': {'id': a.room, 'room_entity': True, 'room_scenes': 'room-scenes.json', 'saved_scenes': True,
                                             **({'answer_early': True} if a.answer_early else {})}}
    write(a.out, {'devices.json': (here / 'devices.json').read_bytes(), 'interface.json': (here / 'interface.json').read_bytes(),
                  'lights.json': lights, 'room.json': room, 'room-scenes.json': scenes})
    return 'both bulbs as one light; scenes ' + ', '.join(s['id'] for s in json.loads(scenes)['scenes'])


def main(argv=None, stdin=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--etc', default='/etc')
    p.add_argument('--ha', help='Home Assistant\'s configuration directory (default: asked of Docker)')
    sub = p.add_subparsers(dest='what', required=True)
    one = sub.add_parser('first')
    one.add_argument('room')
    one.add_argument('device')
    one.add_argument('out')
    two = sub.add_parser('group')
    two.add_argument('room')
    two.add_argument('out')
    two.add_argument('--scenes', required=True)
    two.add_argument('--swap', action='store_true')
    two.add_argument('--answer-early', action='store_true')
    a = p.parse_args(argv)
    try:
        if not re.fullmatch('[a-z]{1,24}', a.room):
            raise ValueError('the room word is lower-case letters, at most 24')
        a.ha = a.ha or home_assistant_config()
        said = first(a, (stdin or sys.stdin).read(4096).strip()) if a.what == 'first' else group(a)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.CalledProcessError) as error:
        plain = isinstance(error, ValueError) and not isinstance(error, json.JSONDecodeError)
        print('refused: %s' % (error if plain else type(error).__name__), file=sys.stderr)
        return 1
    print('wrote %s: %s (owner-only; no light or token is printed)' % (a.out, said))
    return 0


if __name__ == '__main__':
    sys.exit(main())
