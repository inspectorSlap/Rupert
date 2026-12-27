#!/usr/bin/env python3
"""Add one scene to a room's lights file (room-lights-v1), on the Pi, keeping the old file.

    sudo python3 add-room-scene.py --id full_on --label "Full on" --level 100 --tone warm ROOM-LIGHTS.json

Every light of the room gets the level; a light with tones also gets --tone, a light with modes
needs --mode. The scene goes last, as the tablets show it. The new file is read back by the
gateway's own code (--gateway, default /opt/rupert-gateway) before it replaces the old one, which
stays beside it as FILE.before-ID. The gateway reads the file when it starts: restart that room's
unit afterwards. Undo: move the kept file back and restart. A scene already there changes nothing.
"""
import argparse, json, os, shutil, sys


def add(doc, ident, label, level, tone=None, mode=None):
    if any(s['id'] == ident for s in doc['scenes']):
        raise ValueError('the room already has a scene %s' % ident)
    lights = {}
    for light in doc['lights']:
        want = {'level': level}
        if level > 0 and light.get('tones') and tone:
            want['tone'] = tone
        if level > 0 and light.get('modes'):
            if mode is None:
                raise ValueError('%s has modes: --mode' % light['id'])
            want['mode'] = mode
        lights[light['id']] = want
    return dict(doc, scenes=doc['scenes'] + [{'id': ident, 'label': label, 'lights': lights}])


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--id', required=True)
    p.add_argument('--label', required=True)
    p.add_argument('--level', required=True, type=int)
    p.add_argument('--tone')
    p.add_argument('--mode')
    p.add_argument('--gateway', default='/opt/rupert-gateway')
    p.add_argument('file')
    a = p.parse_args(argv)
    sys.dont_write_bytecode = True
    sys.path.insert(0, a.gateway)
    from room_lights import load_room_lights
    new, kept = a.file + '.new', '%s.before-%s' % (a.file, a.id)
    try:
        load_room_lights(a.file)
        with open(a.file) as f:
            doc = add(json.load(f), a.id, a.label, a.level, a.tone, a.mode)
        if os.path.lexists(kept):
            raise ValueError('%s is there from before: move it away first' % kept)
        was = os.stat(a.file)
        with os.fdopen(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
            json.dump(doc, f, indent=2)
            f.write('\n')
        os.chmod(new, was.st_mode & 0o777)
        if os.geteuid() == 0:
            os.chown(new, was.st_uid, was.st_gid)
        room = load_room_lights(new)
        shutil.copy2(a.file, kept)
        if os.geteuid() == 0:
            os.chown(kept, was.st_uid, was.st_gid)
        os.replace(new, a.file)
    except (OSError, ValueError, KeyError, TypeError) as error:
        if os.path.lexists(new):
            os.unlink(new)
        print('refused, nothing changed: %s' % error, file=sys.stderr)
        return 1
    print('scenes now: %s; the old file is %s' % (', '.join(s['label'] for s in room['scenes']), kept))
    return 0


if __name__ == '__main__':
    sys.exit(main())
