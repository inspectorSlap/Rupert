#!/usr/bin/env python3
"""Let a room's gateway keep saved scenes (scene-save-v1): `"saved_scenes": true` in its room file, keeping the old file.

    sudo python3 enable-saved-scenes.py /etc/rupert-gateway-kitchen/room.json
    sudo systemctl restart rupert-gateway-kitchen          # the gateway reads its room file when it starts
    undo: sudo python3 enable-saved-scenes.py --undo /etc/rupert-gateway-kitchen/room.json, then restart

For a gateway that runs from a room file (room-v1), with room-lights or light-groups with whole-room scenes. One that
runs on command-line options (all three on the Pi, 2026-12-22) does not read the room file beside it: this refuses and
says to use gateway/add_gateway_option.sh with --saved-scenes instead. The new file is read back by the gateway's own code (--gateway,
default /opt/rupert-gateway) before it replaces the old one, which stays beside it as FILE.before-saved-scenes. The
saved scenes then live in the room's state directory (`state` in the room file), saved-scenes.json; nothing in /etc
is written again. Already on: nothing changes.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

KEPT = '.before-saved-scenes'


def turn_on(doc):
    caps = doc.get('capabilities', {})
    if 'room-lights' in caps:
        part = 'room-lights'
    elif 'light-groups' in caps:
        part = 'light-groups'
        if 'room_scenes' not in caps[part]:
            raise ValueError('the room\'s lamps have no whole-room scenes (room_scenes): nothing to save')
    else:
        raise ValueError('the room file has neither room-lights nor light-groups')
    if caps[part].get('saved_scenes') is True:
        return None, part
    return dict(doc, capabilities=dict(caps, **{part: dict(caps[part], saved_scenes=True)})), part


def runs_on_options(file):
    """The unit of a running gateway that starts without this room file, or None. Its unit has its directory's name."""
    unit = os.path.basename(os.path.dirname(os.path.abspath(file)))
    if not unit.startswith('rupert-gateway'):
        return None
    try:
        command = subprocess.run(['systemctl', 'show', unit, '-p', 'ExecStart', '--value'], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return unit if 'server.py' in command and ' --room ' not in command else None


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--gateway', default='/opt/rupert-gateway')
    p.add_argument('--undo', action='store_true', help='put the kept room file back')
    p.add_argument('file')
    a = p.parse_args(argv)
    kept = a.file + KEPT
    if a.undo:
        if not os.path.exists(kept):
            print('refusing: no %s to put back' % os.path.basename(kept), file=sys.stderr)
            return 1
        os.replace(kept, a.file)
        print('put back %s; restart the room\'s gateway' % os.path.basename(a.file))
        return 0
    unit = runs_on_options(a.file)
    if unit:
        print('refusing: %s runs on command-line options and does not read this file; add --saved-scenes FILE with '
              'gateway/add_gateway_option.sh' % unit, file=sys.stderr)
        return 1
    sys.path.insert(0, a.gateway)
    import room
    with open(a.file) as f:
        doc = json.load(f)
    try:
        new, part = turn_on(doc)
    except ValueError as error:
        print('refusing: %s' % error, file=sys.stderr)
        return 1
    if new is None:
        print('saved scenes are already on (%s)' % part)
        return 0
    if os.path.exists(kept):
        print('refusing: %s is there from an earlier run; undo first or move it away' % os.path.basename(kept), file=sys.stderr)
        return 1
    staged = a.file + '.saved-scenes-new'
    with open(staged, 'w') as f:
        json.dump(new, f, indent=2)
        f.write('\n')
    shutil.copymode(a.file, staged)
    try:
        st = os.stat(a.file)
        os.chown(staged, st.st_uid, st.st_gid)
    except PermissionError:
        pass
    try:
        description = room.load_room(staged)
        if not description.get('saved-scenes'):
            raise ValueError('the gateway does not read saved scenes from it')
    except ValueError as error:
        os.remove(staged)
        print('refusing: %s' % error, file=sys.stderr)
        return 1
    shutil.copy2(a.file, kept)
    os.replace(staged, a.file)
    print('saved scenes on (%s): %s; the old file is %s. Restart the room\'s gateway.' % (part, description['saved-scenes'], os.path.basename(kept)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
