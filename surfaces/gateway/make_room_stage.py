#!/usr/bin/env python3
"""One readable description of a room into the files install_room_instance.sh takes.

    sudo python3 gateway/make_room_stage.py MY-ROOM.json --token FILE --out DIR [--check]
         [--doorbell-token FILE] [--keep] [--with FILE]...

MY-ROOM.json is yours to write (gateway/room-description.example.json; docs/build/4-pi.md says
what each line means). It holds no password. FILE holds one Home Assistant access token on one line,
owner-only: it is read, written into the private files, and never printed.

DIR is made new, owner-only, with SHA256SUMS, and without devices.json: a room's first tablet brings
its own credential (install_room_instance.sh --first-device). Everything written is first read by the
gateway's own code beside this script, so a mistake is said here and not after a restart. --check asks
the Home Assistant on this Pi, with that token, whether it has every light and TV named: it reads,
and switches nothing.

A room that runs already is changed by describing it again: with --keep the stage takes the room's
tablets, and the files added to it since, from /etc/rupert-gateway-ROOM, and is one that
install_room_instance.sh --update takes. --with adds one such file, which another tool made: tvtext.json
(typing on the TV), tvtitles.json (titles), homedata.json (weather) or groceries.json; its name says
which, and the room gets that capability.

Two kinds of room:
  scenes that set each light on its own     "scenes": [{"id","label","lights":{light: {"level"}}}]
  two lamps that are one group in Home Assistant   "lamp_group": "light.x", "scenes": {"movie": 25}
"""
import argparse
import copy
import hashlib
import json
import os
import re
import stat
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import doorbell  # noqa: E402
import doorbell_call  # noqa: E402
import light_groups  # noqa: E402
import room as room_code  # noqa: E402
import room_lights  # noqa: E402
import server  # noqa: E402
import tv  # noqa: E402
from light_actions import NoRedirect  # noqa: E402

URL = 'http://127.0.0.1:8123'
ROOM = re.compile(r'[a-z]{1,24}')
DEVICE = re.compile(r'[a-z][a-z0-9_-]{0,63}')
ENTITY = {'light': re.compile(r'light\.[a-z0-9_]{1,64}'), 'media_player': re.compile(r'media_player\.[a-z0-9_]{1,128}'),
          'remote': re.compile(r'remote\.[a-z0-9_]{1,128}')}
EVENT = re.compile(r'event\.[a-z0-9_]{1,128}')
# What --with takes, and where the room file says the room has it.
ADDED = {'tvtext.json': ('tv', 'tv_text'), 'tvtitles.json': ('tv', 'titles'), 'homedata.json': ('home-data', None), 'groceries.json': ('groceries', None)}
TOKEN = re.compile(r'[A-Za-z0-9._-]{20,1024}')


class Wrong(ValueError):
    """Something in the description, said in words its writer can act on."""


def need(ok, words):
    if not ok:
        raise Wrong(words)


def entity(kind, value, where):
    need(isinstance(value, str) and ENTITY[kind].fullmatch(value), f'{where}: a Home Assistant entity such as {kind}.example')
    return value


def files_of(d, token, bell_token=None, tablets=None, added=None):
    """{name: (object, private?)} for one description. Raises Wrong.
    tablets: a running room's devices.json; added: {a name of ADDED: what is in it}."""
    need(isinstance(d, dict), 'the description is a JSON object')
    unknown = set(d) - {'room', 'title', 'tablet', 'lights', 'scenes', 'lamp_group', 'tv', 'doorbell', 'recipes', 'comment'}
    need(not unknown, 'unknown: ' + ', '.join(sorted(unknown)))
    room = d.get('room')
    need(isinstance(room, str) and ROOM.fullmatch(room) and room not in ('renew', 'none'), 'room: one word, lower-case letters only, such as kitchen')
    need(isinstance(d.get('title'), str) and 1 <= len(d['title']) <= 24 and d['title'].isprintable(), 'title: what the tablet calls the room, at most 24 characters')
    need(isinstance(d.get('tablet'), str) and DEVICE.fullmatch(d['tablet']), 'tablet: the id of its first tablet, such as rupert-t380-kitchen')
    lights = d.get('lights')
    need(isinstance(lights, list) and lights and all(isinstance(x, dict) and {'id', 'label', 'entity'} <= set(x) <= {'id', 'label', 'area', 'entity', 'tones'} for x in lights),
         'lights: a list of {id, label, area, entity}, with "tones": true for a light that changes colour temperature')
    bindings = {}
    for light in lights:
        need(isinstance(light['id'], str) and light['id'] not in bindings, 'lights: an id is given twice')
        bindings[light['id']] = entity('light', light['entity'], f'light {light["id"]}')
    need(len(set(bindings.values())) == len(bindings), 'lights: two of them are the same Home Assistant light')
    common = {'base_url': URL, 'token': token, 'allowed_devices': list(tablets or [d['tablet']]), 'allow_local_http': True}
    private = {**common, 'bindings': bindings, 'labels': {x['id']: x['label'] for x in lights}}
    caps, out = {}, {}
    if 'lamp_group' in d:
        group = entity('light', d['lamp_group'], 'lamp_group')
        need(group not in bindings.values(), 'lamp_group is the group light, not one of the lamps')
        need(len(lights) <= 2, 'a lamp group here is one or two lamps; leave out lamp_group for a room of more lights')
        need(isinstance(d.get('scenes'), dict), 'scenes, with a lamp_group, are {"movie": 25, "all_off": 0}: a name and the level of the lamps')
        try:
            scenes = light_groups.valid_scenes(d['scenes'])
        except ValueError as error:
            raise Wrong(str(error)) from None
        private['group_entity'] = group
        caps['lights'] = {'config': 'lights.json'}
        caps['light-groups'] = {'id': room, 'room_entity': True, 'scenes': scenes}
    else:
        shown = {'version': 1, 'lights': [{k: x[k] for k in ('id', 'label', 'area', 'tones') if k in x} for x in lights], 'scenes': d.get('scenes')}
        for light in shown['lights']:
            light.setdefault('area', d['title'][:16])
        try:
            room_lights.bind_room_lights(room_lights.parse_room_lights(shown), private)
        except ValueError as error:
            raise Wrong(str(error)) from None
        caps['room-lights'] = {'config': 'lights.json', 'file': 'room-lights.json'}
        out['room-lights.json'] = (shown, False)
    out['lights.json'] = (private, True)
    if 'tv' in d:
        screen = d['tv']
        need(isinstance(screen, dict) and {'media_player', 'remote'} <= set(screen) <= {'media_player', 'remote', 'keys'}, 'tv: {media_player, remote}, and keys if not all of them')
        keys = screen.get('keys', list(tv.KEYS))
        need(isinstance(keys, list) and keys and all(k in tv.KEYS for k in keys), 'tv keys are among ' + ', '.join(tv.KEYS))
        config = {**common, 'tv': {'id': room + '_tv', 'media_player': entity('media_player', screen['media_player'], 'tv media_player'),
                                   'remote': entity('remote', screen['remote'], 'tv remote'), 'keys': keys}}
        try:
            tv.Tv(config).close()
        except ValueError as error:
            raise Wrong('tv: ' + str(error)) from None
        caps['tv'] = {'config': 'tv.json'}
        out['tv.json'] = (config, True)
    if 'doorbell' in d:
        bell = d['doorbell']
        need(isinstance(bell, dict) and {'label', 'device_id', 'chime', 'motion'} <= set(bell) <= {'label', 'device_id', 'chime', 'motion', 'camera'},
             'doorbell: {label, device_id, chime, motion}, and camera to be able to answer it')
        need(bell_token is not None, 'a doorbell needs --doorbell-token: Home Assistant tells only an administrator about it')
        need(all(isinstance(bell[k], str) and EVENT.fullmatch(bell[k]) for k in ('chime', 'motion')), 'doorbell: chime and motion are Home Assistant entities such as event.example')
        config = {**common, 'token': bell_token, 'doorbell': {'id': 'front_door', 'label': bell['label'], 'device_id': bell['device_id'],
                                                              'events': {'chime': bell['chime'], 'motion': bell['motion']}}}
        if 'camera' in bell:
            config['camera'] = bell['camera']
        try:
            bare = copy.deepcopy(config)
            doorbell_call.take_camera(bare)
            doorbell.parse_doorbell(bare)
        except ValueError as error:
            raise Wrong(str(error)) from None
        caps['doorbell'] = {'config': 'doorbell.json'}
        out['doorbell.json'] = (config, True)
    if 'recipes' in d:
        need(d['recipes'] is True, 'recipes is true, or not there')
        caps['recipes'] = {}
    for name, value in (added or {}).items():
        cap, flag = ADDED[name]
        need(flag is None or cap in caps, f'{name} is for a room with a tv')
        if flag:
            caps[cap][flag] = True
        else:
            caps[cap] = {'config': name}
        out[name] = (value, True)
    if tablets:
        out['devices.json'] = (dict(tablets), True)
    described = {'version': 1, 'room': room, 'state': f'/var/lib/rupert-gateway-{room}-cache', 'capabilities': caps}
    try:
        room_code.parse_room(described)
    except ValueError as error:
        raise Wrong(str(error)) from None
    out['room.json'] = (described, False)
    out['interface.json'] = (server.valid_interface({'version': 1, 'title': d['title'], 'controls': [{'id': 'status', 'type': 'text', 'label': 'Ready'}]}), False)
    return out


def read_private(path):
    """An owner-only JSON file another tool made, or an installed room's."""
    info = os.lstat(path)
    need(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077 and info.st_size <= 16384, f'{path}: a plain file only its owner may read (chmod 600)')
    try:
        return json.loads(Path(path).read_text())
    except ValueError:
        raise Wrong(f'{path}: not JSON') from None


def kept(room, etc='/etc'):
    """(the tablets, the added files) of the room that runs here."""
    here = Path(etc) / f'rupert-gateway-{room}'
    need((here / 'devices.json').is_file(), f'--keep: no room {room} with a tablet runs here')
    tablets = read_private(here / 'devices.json')
    need(isinstance(tablets, dict) and tablets, '--keep: the room has no tablet')
    said = json.loads((here / 'room.json').read_text()).get('capabilities', {})
    return tablets, {n: read_private(here / n) for n, (cap, flag) in ADDED.items() if (here / n).is_file() and cap in said and (flag is None or said[cap].get(flag) is True)}


def read_token(path):
    info = os.lstat(path)
    need(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077, 'the token file is a plain file only its owner may read (chmod 600)')
    token = Path(path).read_text().strip()
    need(TOKEN.fullmatch(token), 'the token file holds one Home Assistant access token on one line')
    return token


def write(files, out):
    """The stage, made whole beside its place and then moved there."""
    out = Path(out).absolute()
    need(not out.exists() and not out.is_symlink(), f'{out} is there already: choose a new directory')
    scratch = Path(tempfile.mkdtemp(prefix='.stage-', dir=out.parent))
    sums = []
    for name, (value, private) in sorted(files.items()):
        data = (json.dumps(value, indent=1, ensure_ascii=False) + '\n').encode()
        path = scratch / name
        path.touch(mode=0o600)
        path.write_bytes(data)
        path.chmod(0o600 if private else 0o644)
        sums.append(f'{hashlib.sha256(data).hexdigest()}  {name}\n')
    (scratch / 'SHA256SUMS').write_text(''.join(sums))
    room_code.describe(argparse.Namespace(room=str(scratch / 'room.json')))     # as the gateway will read it
    scratch.rename(out)


def missing(files, token, url=URL):
    """The entities the description names that Home Assistant does not have, and what it says of the group."""
    if 'doorbell.json' in files:
        bell = files['doorbell.json'][0]
        said = asked(sorted(bell['doorbell']['events'].values()) + [bell[k] for k in ('camera',) if k in bell], bell['token'], url, resting=('unavailable',))
    else:
        said = []
    wanted = list(files['lights.json'][0]['bindings'].values())
    group = files['lights.json'][0].get('group_entity')
    if 'tv.json' in files:
        wanted += [files['tv.json'][0]['tv'][k] for k in ('media_player', 'remote')]
    return said + asked(wanted, token, url, group, sorted(files['lights.json'][0]['bindings'].values()))


def asked(wanted, token, url, group=None, lamps=(), resting=('unavailable', 'unknown')):
    opener = urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))
    said = []
    for name in wanted + ([group] if group else []):
        request = urllib.request.Request(f'{url}/api/states/{name}', headers={'Authorization': 'Bearer ' + token})
        try:
            with opener.open(request, timeout=10) as reply:
                state = json.loads(reply.read(65537))
        except urllib.error.HTTPError as error:
            error.close()
            if error.code == 401:
                raise Wrong('Home Assistant refuses the token') from None
            said.append(f'{name}: not in Home Assistant (HTTP {error.code})')
            continue
        except OSError as error:
            raise Wrong(f'Home Assistant does not answer at {url} ({type(error).__name__})') from None
        if name == group:
            listed = (state.get('attributes') or {}).get('entity_id')
            if not isinstance(listed, list) or sorted(listed) != lamps:
                said.append(f'{name}: not a light group of exactly the lamps named here')
        elif state.get('state') in resting:
            said.append(f'{name}: Home Assistant has it, and it is {state["state"]} now')
    return said


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('description')
    ap.add_argument('--token', required=True, help='file with the Home Assistant access token (owner-only)')
    ap.add_argument('--out', required=True, help='the new stage directory')
    ap.add_argument('--check', action='store_true', help='ask Home Assistant whether it has everything named')
    ap.add_argument('--doorbell-token', help='file with an administrator\'s access token, for a description with a doorbell (owner-only)')
    ap.add_argument('--keep', action='store_true', help='for a room that runs already: its tablets and the files added to it')
    ap.add_argument('--with', dest='added', action='append', default=[], metavar='FILE', help='add one of ' + ', '.join(ADDED))
    args = ap.parse_args(argv)
    try:
        try:
            described = json.loads(Path(args.description).read_text())
        except json.JSONDecodeError as error:
            raise Wrong(f'{args.description} is not JSON: line {error.lineno}, column {error.colno}: {error.msg}') from None
        token = read_token(args.token)
        tablets, added = None, {}
        if args.keep:
            need(isinstance(described, dict) and isinstance(described.get('room'), str) and ROOM.fullmatch(described['room']), 'room: one word, lower-case letters only')
            tablets, added = kept(described['room'])
        for path in args.added:
            need(Path(path).name in ADDED, f'--with takes a file named {", ".join(ADDED)}')
            added[Path(path).name] = read_private(path)
        files = files_of(described, token, read_token(args.doorbell_token) if args.doorbell_token else None, tablets, added)
        if args.check:
            said = missing(files, token)
            need(not said, 'Home Assistant:\n  ' + '\n  '.join(said))
        write(files, args.out)
    except (Wrong, OSError) as error:
        print('nothing written. ' + str(error), file=sys.stderr)
        return 1
    print(f'{args.out}: {", ".join(sorted(files))}, SHA256SUMS')
    return 0


if __name__ == '__main__':
    sys.exit(main())
