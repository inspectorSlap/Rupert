"""--sample: a working panel on a new tablet before there is a Pi. About 2 minutes; hands: one look at the screen.

The invented house of tools/tryout (its gateway and a pretend Home Assistant) runs on the tablet itself, on
its own loopback, and the staged panel program is switched on against it, by the same steps as phase 7: the
tablet makes its own key, install-unit.sh arms its rescue, accept-unit.sh keeps it only when it is seen running.
--sample-off takes all of it away; phase 7 does that by itself before a real room."""
import base64
import hashlib
import io
import json
import tarfile

import t380lib as L
import phase7

ROOM = 'sample'
FILES = ['gateway/server.py', 'gateway/room.py', 'gateway/network.py', 'gateway/display_cache.py', 'gateway/doorbell.py',
         'gateway/doorbell_call.py', 'gateway/make_room_stage.py', 'gateway/renew_certificate.py', 'gateway/protocol_validators.py',
         'gateway/light_*.py', 'gateway/lighting.py', 'gateway/room_lights.py', 'gateway/saved_scenes.py', 'gateway/tv*.py',
         'gateway/home_data*.py', 'gateway/groceries*.py', 'gateway/house.py', 'gateway/catalogue.py', 'gateway/capabilities/*.py',
         'tools/tryout/sample.py', 'tools/tryout/tryout.py', 'tools/tryout/house.json']


def payload(root=None):
    """The sample's files as base64 of a gzip tar with its SHA256SUMS."""
    root = root or L.REPO
    buf, sums = io.BytesIO(), []
    with tarfile.open(fileobj=buf, mode='w:gz') as tar:
        def add(name, data):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), 0o644
            tar.addfile(info, io.BytesIO(data))
        for pattern in FILES:
            found = sorted(root.glob(pattern))
            if not found:
                raise L.Stop(f'sample: {pattern} is not in this folder')
            for path in found:
                data = path.read_bytes()        # a link's own text would be of no use on the tablet
                sums.append(f'{hashlib.sha256(data).hexdigest()}  {path.relative_to(root)}\n')
                add(str(path.relative_to(root)), data)
        add('SHA256SUMS', ''.join(sums).encode())
    return base64.b64encode(buf.getvalue()).decode() + '\n'


def profile(ctx):
    described = json.loads((L.REPO / 'tools/tryout/house.json').read_text())['room']
    return {'host': '127.0.0.1', 'port': 9444, 'server_name': 'panels.local', 'render': 'software', 'surface': 'kitchen',
            'features': ['room-lights'] + (['tv'] if 'tv' in described else [])}


def on(ctx):
    if ctx.status(6) != 'done':
        raise L.Stop('phase 6 (the hand checks) has not passed for this unit')
    if ctx.store.state()['phases'].get('7', {}).get('installed'):
        raise L.Stop('this tablet already has a real room')
    device, room = f'rupert-t380-{ctx.unit}', profile(ctx)
    ctx.say('== the sample house, on the tablet itself')
    r = ctx.runner.run(ctx.tablet_with_stdin('sample-install.sh', [device], via='wifi'), data=payload(), timeout=180)
    if L.parse_kv(r.out).get('sample') != 'installed':
        raise L.Stop(f'sample: {r.out.strip()[-300:] or "no answer"}')
    ctx.say('  the pretend house and its gateway run, reachable from this tablet only')
    state = ctx.store.state()
    state['sample'] = 'on'
    ctx.store.save_state(state)
    if ctx.tablet('sample-panel.sh', via='wifi', timeout=30).out.strip() != 'panel=on':
        phase7.stage(ctx, ROOM, room, device, overlay='/var/lib/rupert-provision/bundle-sample')
    r = ctx.tablet('sample-enrol.sh', [device], via='wifi', timeout=60)
    f = L.parse_kv(r.out)
    if f.get('enrol') != 'done':
        raise L.Stop(f'sample: {r.out.strip()[-300:] or "no answer"}')
    ctx.say(f'  the panel is on its list; it listens on {f.get("listens", "").strip()}')
    phase7.install(ctx, ROOM, {**room, 'enrol': {'undo': ['provision-t380', ctx.unit, '--sample-off']}}, device)
    ctx.say(f'{ctx.unit}: the tablet shows the sample kitchen. Tap a light. Nothing real can be switched from it.')


def off(ctx):
    r = ctx.tablet('sample-remove.sh', via='wifi', timeout=60)
    if L.parse_kv(r.out).get('sample') != 'removed':
        raise L.Stop(f'sample: {r.out.strip()[-300:] or "no answer"}')
    state = ctx.store.state()
    state.pop('sample', None)
    ctx.store.save_state(state)
    ctx.say('  the sample house and its panel are off this tablet; it shows its login screen')
