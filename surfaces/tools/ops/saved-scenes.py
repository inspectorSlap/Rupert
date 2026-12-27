#!/usr/bin/env python3
"""A room's saved scenes on the Pi (scene-save-v1): what each scene is now, its history, and any earlier version back.

The tablets save a scene by holding it and take the last save back with UNDO (protocol/scene-save-v1.md). This is
for everything further back: the last 20 versions of each scene are kept, and the room file's own scene under them.

    sudo -u rupert-gateway python3 saved-scenes.py /var/lib/rupert-gateway-kitchen-cache/saved-scenes.json list
    sudo -u rupert-gateway python3 saved-scenes.py FILE history dinner
    sudo -u rupert-gateway python3 saved-scenes.py FILE restore dinner 3     # version 3 of Dinner back
    sudo -u rupert-gateway python3 saved-scenes.py FILE restore dinner 0     # the room file's own Dinner back

Run it as the gateway's user (the file is owner-only); it takes the same lock as the gateways, so it may run while
they do, and every gateway that shows the room takes the change at its next read (within 3 seconds). A restore is
itself a version: restoring again undoes it. Nothing is sent to a light.
"""
import argparse
import json
import os
import sys
import uuid


def store(path, gateway):
    sys.path.insert(0, gateway)
    import saved_scenes
    return saved_scenes.SavedScenes(os.path.abspath(path))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('file', help='the room\'s saved-scenes.json')
    p.add_argument('command', choices=('list', 'history', 'restore'))
    p.add_argument('scene', nargs='?')
    p.add_argument('version', nargs='?', type=int)
    p.add_argument('--gateway', default=os.environ.get('RUPERT_GATEWAY', '/opt/rupert-gateway'),
                   help='where the gateway code is (default /opt/rupert-gateway)')
    a = p.parse_args(argv)
    s = store(a.file, a.gateway)
    if a.command == 'list':
        for scene, entry in sorted(s.latest().items()):
            print('%-24s v%-3d %-8s %s%s' % (scene, entry['n'], entry['how'], entry['at'], '' if entry['lights'] is not None else '  (the room file\'s own)'))
        return 0
    if not a.scene:
        p.error('which scene?')
    if a.command == 'history':
        for entry in s.history(a.scene):
            print(json.dumps(entry, sort_keys=True))
        return 0
    if a.version is None or a.version < 0:
        p.error('restore SCENE N: N is a version from history, 0 for the room file\'s own')
    outcome = s.restore(str(uuid.uuid4()), a.scene, a.version)
    print(outcome)
    return 0 if outcome == 'saved' else 1


if __name__ == '__main__':
    sys.exit(main())
