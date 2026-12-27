"""Phase 8: the unit goes into the private fleet file, and a summary record without any
identifier is printed for docs/qualification. Under a minute; hands: none.

Two entries are written (replacing earlier ones of the same names): NAME over Wi-Fi (address
from the unit's private file) and NAME-usb over the cable; both with this unit's known_hosts
and the host-key alias its key was recorded under. The fleet file is backed up first and the
result must load in tools/ops/tablet_ssh.py, or the backup is put back."""
import json
import os
import shutil
import time

import t380lib as L


def fleet_name(ctx):
    if ctx.args.fleet_name:
        return ctx.args.fleet_name
    letter = ctx.unit.split('-')[-1]
    return f't380-{letter}'


def entries(ctx, name, room):
    base = ctx.fleet_path.resolve().parent
    rel = lambda p: os.path.relpath(p, base)  # noqa: E731
    common = {'model': L.MODEL, 'room': room, 'user': ctx.config.get('login_user', 'user'),
              'known_hosts': rel(ctx.store.path('known_hosts')), 'host_key_alias': ctx.config['usb_address']}
    return {name: {**common, 'address': {'method': 'file', 'path': rel(ctx.store.path('wifi-address.txt'))}},
            f'{name}-usb': {**common, 'address': {'method': 'fixed', 'value': ctx.config['usb_address']}}}


def add_to_fleet(ctx, name, room):
    path = ctx.fleet_path
    data = json.loads(path.read_text())
    new = entries(ctx, name, room)
    if all(data['units'].get(k) == v for k, v in new.items()):
        ctx.say(f'  fleet file: {name} and {name}-usb already as they should be')
        return
    backup = path.with_name(path.name + time.strftime('.before-%Y%m%dT%H%M%SZ', time.gmtime(ctx.runner.now())))
    shutil.copy2(path, backup)
    os.chmod(backup, 0o600)
    data['units'].update(new)
    fresh = path.with_name(path.name + '.new')
    fd = os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f, indent=2)
        f.write('\n')
    os.replace(fresh, path)
    try:
        loaded = L.tablet_ssh.load_fleet(path)
        assert name in loaded['units'] and f'{name}-usb' in loaded['units']
    except (L.tablet_ssh.FleetError, AssertionError):
        shutil.copy2(backup, path)
        raise L.Stop('the new fleet file did not load; the backup was put back') from None
    ctx.say(f'  fleet file: {name} (Wi-Fi) and {name}-usb (cable) added; backup {backup.name}')


def summary(ctx, room):
    s = ctx.store.state()
    manifest = L.parse_kv(ctx.manifest.read_text()) if ctx.manifest.is_file() else {}
    lines = [f'| Phase | Result | Minutes |', '|---|---|---|']
    for n in sorted(L.PHASES):
        p = s['phases'].get(str(n), {})
        minutes = f'{p["seconds"] / 60:.1f}' if 'seconds' in p else ''
        status = 'done (this record)' if n == 8 else p.get('status', 'not run')
        lines.append(f'| {n}. {L.PHASES[n]} | {status} | {minutes} |')
    lines += ['', '| Physical check | Tablet sensed | Person |', '|---|---|---|']
    order = ['touch', 'keys', 'sound', 'charger', 'cameras', 'screen']
    physical = s.get('physical', {})
    for name in sorted(physical, key=lambda n: order.index(n) if n in order else len(order)):
        v = physical[name]
        lines.append(f'| {name} | {"pass" if v["sensed_pass"] else "FAIL"}: {v["sensed"]} | {v["person"]} |')
    lines += ['', f'Unit {ctx.unit}, host {manifest.get("hostname", "?")}, room {room or "none"}; '
              f'image SHA-256 `{manifest.get("image_sha256", "?")}`; BOOT `{L.BOOT_SHA256}`. '
              f'Identifiers, addresses and logs are private (artifacts/private/{ctx.store.path("x").parent.name}/).']
    return '\n'.join(lines)


def run(ctx):
    if ctx.status(7) != 'done':
        raise L.Stop('phase 7 (surface) has not passed for this unit')
    room = ctx.store.state()['phases'].get('7', {}).get('enrolled')
    name = fleet_name(ctx)
    if not L.tablet_ssh.UNIT_NAME.match(name):
        raise L.Stop('bad fleet name')
    add_to_fleet(ctx, name, room)
    record = summary(ctx, room)
    ctx.store.write('summary.md', record + '\n')
    ctx.say('')
    ctx.say('Summary record for docs/qualification (no identifiers):')
    ctx.say(record)
