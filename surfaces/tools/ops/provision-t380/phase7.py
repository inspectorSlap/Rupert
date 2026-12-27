"""Phase 7: the unit's own credential, its enrolment on the room's gateway, and the surface.
About 3 minutes; hands: none, then one look at the screen. Needs --room and
--approve-write enrol (it changes the gateway's device list and switches the surface on).

1. Stage (on the tablet): the surface files staged in the image, each replaced by a newer copy
   from --bundle when given (a directory on the Mac with a SHA256SUMS, e.g. a build's tablet/
   files plus the current appliance files; sent and verified on the tablet); a NEW token made on
   the tablet into client.json (never displayed); unit.json for the room; SHA256SUMS over all.
2. Enrol (gateway before tablet): the token is piped from the tablet straight into the room's
   enrolment command on the gateway host, never read by the Mac. Once.
3. Surface (on the tablet): install-unit.sh (10-minute rescue), accept-unit.sh, a connection
   to the room's gateway port, the staged copy of the credential removed.
4. The person looks at the screen once."""
import base64
import hashlib
import io
import tarfile
from pathlib import Path

import t380lib as L


def room_profile(ctx):
    room = ctx.args.room
    if not room or not L.re.fullmatch(r'[a-z]{1,32}', room):
        raise L.Stop('--room ROOM is required (the room word, lower-case letters)')
    profile = ctx.config.get('rooms', {}).get(room)
    if not profile:
        raise L.Stop(f'configuration: no room {room!r} under rooms')
    for key in ('host', 'port', 'server_name', 'render', 'features', 'enrol'):
        if key not in profile:
            raise L.Stop(f'configuration: rooms.{room}.{key} is required')
    if not isinstance(profile['enrol'].get('command'), list) or not profile['enrol'].get('undo'):
        raise L.Stop(f'configuration: rooms.{room}.enrol needs command and undo lists')
    if not L.re.fullmatch(r'[a-z]{1,32}', str(profile.get('surface', room))):
        raise L.Stop(f'configuration: rooms.{room}.surface is a layout name, lower-case letters')
    return room, profile


def bundle_payload(directory):
    """A verified overlay directory as base64 of a gzip tar. Refuses files not in its SHA256SUMS."""
    d = Path(directory)
    sums = d / 'SHA256SUMS'
    if not sums.is_file():
        raise L.Stop('--bundle has no SHA256SUMS')
    names = []
    for line in sums.read_text().splitlines():
        digest, name = line[:64], line[66:].lstrip('*')
        if '/' in name or not (d / name).is_file() or L.sha256_file(d / name) != digest:
            raise L.Stop(f'--bundle: {name} does not match SHA256SUMS')
        names.append(name)
    if 'client.json' in names or (d / 'client.json').exists():
        raise L.Stop('--bundle carries a credential; a credential is only ever made on the tablet')
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz') as tar:
        for name in names + ['SHA256SUMS']:
            info = tar.gettarinfo(str(d / name), arcname=name)
            info.uid = info.gid = 0
            info.uname = info.gname = 'root'
            with open(d / name, 'rb') as f:
                tar.addfile(info, f)
    return base64.b64encode(buf.getvalue()).decode() + '\n', hashlib.sha256(sums.read_bytes()).hexdigest()[:12]


def certificate(ctx, room, profile):
    """The Pi's public certificate from rooms.ROOM.ca_file, as an overlay on the tablet; '' when none is named
    (the image then has it). It is what the tablet knows its gateway by, so only a certificate is sent."""
    if not profile.get('ca_file'):
        return ''
    path = Path(profile['ca_file']).expanduser()
    path = path if path.is_absolute() else L.main_checkout() / path
    try:
        data = path.read_bytes()
    except OSError:
        raise L.Stop(f'configuration: rooms.{room}.ca_file: {path.name} cannot be read') from None
    if b'-----BEGIN CERTIFICATE-----' not in data or b'PRIVATE KEY' in data or len(data) > 16384:
        raise L.Stop(f'configuration: rooms.{room}.ca_file is not a public certificate')
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz') as tar:
        for name, body in (('ca.pem', data), ('SHA256SUMS', f'{hashlib.sha256(data).hexdigest()}  ca.pem\n'.encode())):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(body), 0o600
            tar.addfile(info, io.BytesIO(body))
    label = 'ca-' + hashlib.sha256(data).hexdigest()[:12]
    r = ctx.runner.run(ctx.tablet_with_stdin('surface-bundle.sh', [label], via='wifi'),
                       data=base64.b64encode(buf.getvalue()).decode() + '\n', timeout=60)
    if L.parse_kv(r.out).get('bundle') not in ('unpacked', 'already-present'):
        raise L.Stop(f'the certificate did not reach the tablet (exit {r.rc})')
    ctx.say('  the Pi\'s public certificate is on the tablet')
    return f'/var/lib/rupert-provision/bundle-{label}'


def stage(ctx, room, profile, device, overlay=''):
    source = '/var/lib/rupert-surface-stage'
    if ctx.args.bundle and not overlay:
        payload, label = bundle_payload(ctx.args.bundle)
        r = ctx.runner.run(ctx.tablet_with_stdin('surface-bundle.sh', [label], via='wifi'), data=payload, timeout=600)
        f = L.parse_kv(r.out)
        if f.get('bundle') not in ('unpacked', 'already-present'):
            raise L.Stop(f'bundle: {f.get("bundle", "no answer")} (exit {r.rc})')
        ctx.say(f'  bundle {label}: {f["bundle"]}, {f.get("bundle_files")} files verify on the tablet')
        overlay = f'/var/lib/rupert-provision/bundle-{label}'
    overlay = f'{overlay} {certificate(ctx, room, profile)}'.strip()
    features = ','.join(profile['features']) or '-'
    # A room is drawn by the layout of its own name, unless the configuration names another.
    last = [overlay] if overlay else []
    if 'surface' in profile:
        last = [overlay or '-', profile['surface']]
    r = ctx.tablet('surface-stage.sh', [room, device, profile['host'], profile['port'], profile['server_name'],
                                        profile['render'], features, source] + last,
                   via='wifi', timeout=120)
    ctx.store.write('surface-stage.txt', r.out)
    f = L.parse_kv(r.out)
    if f.get('stage') != 'ready':
        hint = f' ({f["hint"]})' if 'hint' in f else ''
        raise L.Stop(f'stage: {f.get("stage", "no answer")}{hint}. Nothing is installed; the gateway is unchanged')
    ctx.say(f'  credential: {f.get("credential")} on the tablet (never displayed)')
    ctx.say(f'  stage ready: {f.get("stage_files")} files; {f.get("unit_summary")}')


def enrol(ctx, room, profile, device):
    state = ctx.store.state()['phases'].get('7', {})
    if state.get('enrolled') == room:
        ctx.say('  enrolment: already done for this room')
        return
    fleet = ctx.fleet()
    if not fleet.get('gateway'):
        raise L.Stop('the fleet file names no gateway host')
    remote = ' '.join(L.shlex.quote(str(a).format(device_id=device, room=room)) for a in profile['enrol']['command'])
    src = ctx.tablet_with_stdin('surface-token.sh', [room], via='wifi')
    dst = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', fleet['gateway'], remote]
    rc_src, rc, out = ctx.runner.pipe(src, dst)
    ctx.store.write('enrol.txt', out)
    if rc_src != 0 or rc != 0:
        raise L.Stop(f'enrolment did not complete (tablet {rc_src}, gateway {rc}): {out.strip()[-200:]}. '
                     'The tablet is unchanged; the gateway command keeps its own backup')
    ctx.mark(7, 'enrolling', enrolled=room, device_id=device)
    ctx.say(f'  enrolled on the {room} gateway: {out.strip().splitlines()[-1] if out.strip() else "ok"}')


def install(ctx, room, profile, device):
    r = ctx.tablet('surface-install.sh', [room, profile['port']], via='wifi', timeout=400)
    ctx.store.write('surface-install.txt', r.out)
    f = L.parse_kv(r.out)
    for line in r.out.splitlines():
        if line.startswith(('install-unit:', 'accept-unit:', 'accept_try_')):
            ctx.say(f'  {line}')
    if f.get('install') not in ('kept', 'already-installed-and-accepted'):
        raise L.Stop(f'surface: {f.get("install", "no answer")}. The rescue restores the normal login; '
                     f'undo the enrolment with: {undo_text(profile, device, room)}')
    if int(f.get('gateway_connections', '0')) < 1:
        raise L.Stop('the surface runs but holds no connection to its gateway port')
    ctx.say(f'  surface kept; {f.get("unit_summary")}; connected to the gateway; staged credential removed: '
            f'{f.get("staged_credential_removed")}')


def undo_text(profile, device, room):
    return ' '.join(str(a).format(device_id=device, room=room) for a in profile['enrol']['undo'])


def run(ctx):
    import sample           # it uses this module's own steps
    if ctx.status(6) != 'done':
        raise L.Stop('phase 6 (physical check) has not passed for this unit')
    room, profile = room_profile(ctx)
    if 'enrol' not in ctx.args.approve_write:
        raise L.NeedsApproval(f'enrolling this unit on the {room} gateway and switching its surface on '
                              'needs your approval: run with --approve-write enrol')
    device = ctx.args.device_id or f'rupert-t380-{ctx.unit}'
    if not L.re.fullmatch(r'[a-z][a-z0-9_-]{0,63}', device):
        raise L.Stop('device id must be lower-case letters, digits, dashes')
    done = ctx.store.state()['phases'].get('7', {})
    if done.get('enrolled') == room and done.get('installed') == room:
        # Resumed after the surface was kept (to record the person's look): nothing is staged again,
        # so no second credential is made on the tablet (unit C, 2026-12-10).
        ctx.say('  surface: already enrolled, installed and kept for this room')
    else:
        if ctx.store.state().get('sample'):
            sample.off(ctx)
        stage(ctx, room, profile, device)
        enrol(ctx, room, profile, device)
        install(ctx, room, profile, device)
        ctx.mark(7, 'installed', enrolled=room, device_id=device, installed=room)
    state = ctx.store.state()
    look = state['physical'].get('screen')
    if not look or look.get('person') is None:
        state['physical']['screen'] = {'sensed_pass': True, 'sensed': 'surface kept by accept-unit.sh', 'person': None}
        ctx.store.save_state(state)
        words = ctx.operator.result('screen', f'Look at the tablet for 10 seconds: does it show the {room} screen?')
        state['physical']['screen']['person'] = words
        ctx.store.save_state(state)
    ctx.say(f'undo: on the tablet /opt/rupert-surface/restore-login.sh; on the gateway host: {undo_text(profile, device, room)}')
