#!/usr/bin/env python3
"""Write the household gateway's private house file, house.json (house-v1), on the Pi, from what each room's own
gateway already runs with: nobody types a light's or a TV's name.

    MAC$ ssh PI 'sudo -n python3 /tmp/make-house.py --owner ACCOUNT --own kitchen:Kitchen:rupert-gateway-kitchen \\
         --room "familyroom:Family room:rupert-gateway-familyroom" --room bedroom:Bedroom:rupert-gateway /etc/rupert-gateway-kitchen/house.json'

Each room is ID:LABEL:SYSTEMD-UNIT. `--own` is the room whose gateway gets the file: its lights are read and switched by
the adapter that already does. Another room becomes its lamp group as one light (one Cync command for both lamps) and its
ceiling light, if it has one, with its scenes; and its TV, which this file only lets be turned off. A room whose gateway
keeps saved scenes (--saved-scenes) has that file named too: a scene saved on either tablet is the room's one truth. Home Assistant is
reached with the household gateway's own token, never another room's. Nothing private is printed. OUT is mode 600, owned
by OWNER, written only once the installed gateway's own code (--gateway) takes it. Undo: rm OUT.

The gateways run with ProtectSystem=strict: each may write only its own state directory. When another room's saved
scenes are named, the household's unit is given those rooms' state directories as well, in one systemd drop-in,
UNIT.service.d/50-house-saved-scenes.conf (ReadWritePaths); without any, that drop-in is taken away. Then
`systemctl daemon-reload` and restart the household's unit (printed). Undo: rm the drop-in too, daemon-reload, restart.
"""
import argparse, json, os, pwd, re, subprocess, sys, tempfile

SMALL = ('all_off',)            # a room's switch and the house's keys are its off


def command(unit):
    out = subprocess.run(['systemctl', 'show', unit, '-p', 'ExecStart', '--value'], check=True, stdout=subprocess.PIPE, text=True).stdout
    found = re.findall(r'argv\[\]=(.*?) ; ignore_errors=', out)
    if len(found) != 1:
        raise ValueError('%s: no one start command' % unit)
    return found[0].split()


def options(words, room):
    """The start options of a gateway, as room.describe takes them."""
    ns = argparse.Namespace(**{n: room.OPTION_DEFAULTS.get(n) for n in room.OPTIONS}, room=None)
    i = 0
    while i < len(words):
        name = words[i][2:].replace('-', '_') if words[i].startswith('--') else None
        given = i + 1 < len(words) and not words[i + 1].startswith('--')
        if name == 'room' or name in room.OPTIONS:
            value = words[i + 1] if given else True
            setattr(ns, name, type(room.OPTION_DEFAULTS[name])(value) if name in room.OPTION_DEFAULTS else value)
        i += 2 if name and given else 1
    return ns


def private(path):
    with open(path) as f:
        return json.load(f)


def title(word):
    return word.replace('_', ' ').capitalize()


def lights_of(label, description, config, own, tones):
    """(room-lights file, private configuration) of a room with a lamp group."""
    group = description['light-groups']
    if group is None:
        raise ValueError('%s: no lamp group' % label)
    entity = group['entity']
    if not isinstance(entity, str):
        entity = config['group_entity']
    lamps = list(group['members'] or config['bindings'])
    area = label[:16].strip()
    lights, bindings = [{'id': 'lamps', 'label': 'Lamps' if len(lamps) > 1 else 'Lamp', 'area': area, 'tones': True}], {'lamps': entity}
    if group['ceiling'] is not None:
        other = [e for c, e in config['bindings'].items() if c not in lamps]
        if len(other) != 1:
            raise ValueError('%s: which light is the ceiling?' % label)
        lights.append({'id': 'ceiling', 'label': 'Ceiling', 'area': area})
        bindings['ceiling'] = other[0]
    scenes = []
    if group['room_scenes']:
        for s in group['room_scenes']['scenes']:
            # A season's scenes, and one that colours each lamp by itself, stay with the room's own tablet.
            if s['id'] in SMALL or s['season'] or s['tones'] or (s['tone'] and s['tone'] not in tones):
                continue
            want = {'lamps': {'level': s['level'], **({'tone': s['tone']} if s['tone'] and s['level'] else {})}}
            if 'ceiling' in bindings:
                want['ceiling'] = {'level': s['ceiling']}
            scenes.append({'id': s['id'], 'label': title(s['id']), 'lights': want})
    else:
        import light_groups
        for name, level in (group['scenes'] or light_groups.SCENES).items():
            if name not in SMALL:
                scenes.append({'id': name, 'label': title(name), 'lights': {'lamps': {'level': level}}})
    if not scenes:
        scenes = [{'id': 'bright', 'label': 'Bright', 'lights': {i: {'level': 100} for i in bindings}}]
    keep = {k: own[k] for k in ('base_url', 'token', 'allowed_devices', 'allow_local_http')}
    return {'version': 1, 'lights': lights, 'scenes': scenes[:8]}, {**keep, 'bindings': bindings, 'labels': {l['id']: l['label'] for l in lights}}


def build(own, rooms, describe, tones):
    """own and rooms: (id, label, unit). describe(unit) -> a room description."""
    said = describe(own[2])
    if said['room-lights'] is None:
        raise ValueError('%s: not a gateway with room lights' % own[0])
    mine = private(said['lights']['config'])
    tv = lambda d: private(d['tv']['config'])['tv']['media_player'] if d['tv'] else None
    out = [{'id': own[0], 'label': own[1], 'own': True, 'tv': tv(said)}]
    for ident, label, unit in rooms:
        d = describe(unit)
        file, config = lights_of(label, d, private(d['lights']['config']), mine, tones)
        entry = {'id': ident, 'label': label, 'file': file, 'config': config, 'tv': tv(d)}
        # The room's saved scenes (scene-save-v1): the household writes the same file as the room's own gateway.
        if d.get('saved-scenes'):
            entry['saved'] = d['saved-scenes']
        out.append(entry)
    return {'version': 1, 'rooms': out}


DROPIN = '50-house-saved-scenes.conf'


def access(made, unit, systemd):
    """The household's unit may write the state directories of the other rooms whose saved scenes it names (and
    nothing else of theirs is opened by it). Returns the drop-in written, or None (and any old one taken away)."""
    dirs = sorted({os.path.dirname(r['saved']) for r in made['rooms'] if 'own' not in r and r.get('saved')})
    path = os.path.join(systemd, unit + '.service.d', DROPIN)
    if not dirs:
        if os.path.exists(path):
            os.unlink(path)
        return None
    for d in dirs:
        if not os.path.isabs(d) or any(c.isspace() or c in '"\\' for c in d):
            raise OSError('a state directory that cannot go in a drop-in')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    text = ('# Written by tools/ops/make-house.py: the other rooms\' saved scenes (scene-save-v1) are one file per room, in\n'
            '# that room\'s state directory; the household writes them too. "-": a room not set up yet does not stop the unit.\n'
            '[Service]\nReadWritePaths=' + ' '.join('-' + d for d in dirs) + '\n')
    with open(path + '.new', 'w') as f:
        f.write(text)
    os.chmod(path + '.new', 0o644)
    os.replace(path + '.new', path)
    return path


def main(argv=None, words=command):
    def named(text):
        parts = text.split(':')
        if len(parts) != 3 or not all(parts):
            raise argparse.ArgumentTypeError('ID:LABEL:UNIT')
        return tuple(parts)
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--owner', required=True, help='the gateway account that reads the file')
    p.add_argument('--own', required=True, type=named, metavar='ID:LABEL:UNIT')
    p.add_argument('--room', action='append', default=[], type=named, metavar='ID:LABEL:UNIT')
    p.add_argument('--gateway', default='/opt/rupert-gateway')
    p.add_argument('--systemd', default='/etc/systemd/system', help='where the household unit\'s drop-in goes')
    p.add_argument('out')
    a = p.parse_args(argv)
    tmp = a.out + '.new'
    try:
        sys.dont_write_bytecode = True
        sys.path.insert(0, a.gateway)
        import house, room, room_lights
        made = build(a.own, a.room, lambda unit: room.describe(options(words(unit), room)), room_lights.TONES)
        owner = pwd.getpwnam(a.owner)
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
            json.dump(made, f, ensure_ascii=False)
            f.write('\n')
        try:
            for r in house.load_house(tmp):
                if 'own' not in r:
                    with tempfile.TemporaryDirectory() as d:
                        room_lights.RoomLights(r['file'], r['config'], d + '/check.sqlite3').close()
            if os.geteuid() == 0:
                os.chown(tmp, owner.pw_uid, owner.pw_gid)
            os.replace(tmp, a.out)
        except BaseException:
            os.unlink(tmp)
            raise
    except (OSError, ValueError, KeyError, ImportError, TypeError, subprocess.CalledProcessError) as error:
        print('refused: %s' % (error if isinstance(error, ValueError) and not isinstance(error, json.JSONDecodeError) else type(error).__name__), file=sys.stderr)
        return 1
    print('wrote %s (owner-only; no token or entity is printed)' % a.out)
    try:
        dropin = access(made, a.own[2], a.systemd)
    except OSError as error:
        print('refused: the drop-in (%s); the house file stands, saves from this tablet to other rooms will fail' % type(error).__name__, file=sys.stderr)
        return 1
    if dropin:
        print('  %s: the other rooms\' saved scenes may be written by %s' % (dropin, a.own[2]))
    print('  then: systemctl daemon-reload && systemctl restart %s' % a.own[2])
    for r in made['rooms']:
        print('  %s: %s, TV %s' % (r['label'], 'its own lights' if 'own' in r else ', '.join(l['label'] for l in r['file']['lights']) + '; scenes ' + ', '.join(s['label'] for s in r['file']['scenes']), 'yes' if r['tv'] else 'no'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
