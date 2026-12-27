#!/usr/bin/env python3
"""Scripted provisioning of one SM-T380 tablet: from Android on the USB cable to its room's
surface running, in nine phases, each resumable and each stopping where your hands or word
are needed.

    tools/ops/provision-t380/provision-t380 UNIT [--phase N] [options]
    tools/ops/provision-t380/provision-t380 UNIT --dry-run      every phase, with fakes

UNIT is the unit's name as in the image and the private files, for example unit-c. Without
--phase, the next phase not yet done is run, and then the ones after it, until one stops
(it needs your hands, an approval, or something did not pass). The person's side of it is
docs/build/3-tablet.md. A check and the write it is for never happen in one run: a run that has just
done phase 0 or phase 2 stops there, so that its result is read before phase 1 or 3.

Writes happen in phases 1 (BOOT), 3 (USERDATA) and 7 (gateway enrolment and surface), each
only with --approve-write boot|userdata|enrol, and the two image writes only with the
expected SHA-256 on the command line (--boot-sha256, --image-sha256). Exit statuses:
0 done, 1 failed, 2 stopped by a check, 3 waiting for you, 4 waiting for an approval.
"""
import argparse
import json
import os
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import t380lib as L  # noqa: E402
import phases  # noqa: E402


class Ctx:
    """Everything a phase needs: the arguments, the private store, the runner, the operator,
    the private configuration, and say() for masked console output."""

    def __init__(self, args, backend, config, fleet_path, private_dir, out=None, interactive=None):
        self.args = args
        self.unit = args.unit
        self.out = out or (lambda line: print(line, flush=True))     # at once, into a file as well
        self.mask = L.Masker()
        self.store = L.Store(private_dir, self.unit)
        self.runner = L.Runner(backend, self)
        self.config = config
        self.fleet_path = Path(fleet_path)
        if interactive is None:
            interactive = sys.stdin.isatty() and not args.no_input
        results = dict(r.split('=', 1) for r in (args.result or []) if '=' in r)
        self.operator = L.Operator(self, interactive, ready=args.ready or [], results=results,
                                   auto=args.dry_run)
        serial = self.store.read('serial.txt')
        if serial:
            self.mask.add(serial)
            for part in L.serial_prefixes(serial):self.mask.add(part)
        self.mask.add(config.get('usb_address'), '<usb-address>')
        for room in config.get('rooms', {}).values():
            self.mask.add(room.get('host'), '<gateway>')
            self.mask.add(room.get('server_name'), '<gateway>')
        self.mask.add((config.get('gateway_check') or {}).get('host'), '<gateway>')
        self.mask.add(self.store.read('wifi-address.txt'), '<wifi-address>')
        images = Path(config['images'])
        self.boot_image = images / L.BOOT_FILE
        self.userdata_image = images / f'samsung-gta2swifi-{self.unit}.img'
        self.manifest = images / f'samsung-gta2swifi-{self.unit}.manifest.txt'

    # ---- output
    def say(self, text=''):
        for line in str(text).splitlines() or ['']:
            self.out(self.mask(line))

    def section(self, number):
        self.say('')
        self.say(f'== phase {number}: {L.PHASES[number]}')

    # ---- the unit's serial (private)
    @property
    def serial(self):
        return self.store.read('serial.txt')

    # ---- the fleet file (private), through tools/ops/tablet_ssh.py
    def fleet(self):
        return L.tablet_ssh.load_fleet(self.fleet_path, allow_empty=True)

    # ---- reaching the new unit
    def unit_entry(self, via):
        usb = self.config['usb_address']
        if via == 'usb':
            address = {'method': 'fixed', 'value': usb}
        else:
            address = {'method': 'file', 'path': self.store.path('wifi-address.txt')}
        identity = self.config.get('identity_file')
        return {'name': f'{self.unit}-{via}', 'user': self.config.get('login_user', 'user'),
                'known_hosts': self.store.path('known_hosts'), 'host_key_alias': usb,
                'identity_file': Path(os.path.expanduser(identity)) if identity else None,
                'address': address, 'model': L.MODEL, 'room': None}

    def address(self, via):
        if via == 'usb':
            return self.config['usb_address']
        a = self.store.read('wifi-address.txt')
        if not a:
            raise L.Stop('the unit has no Wi-Fi address on record yet: run phase 5 first')
        return a

    def ssh_argv(self, via, remote, first_contact=False, stdin=True, timeout=10):
        argv = L.tablet_ssh.ssh_command(self.unit_entry(via), self.address(via), remote,
                                        timeout=timeout, stdin=stdin)
        if first_contact:
            argv = [('StrictHostKeyChecking=accept-new' if a == 'StrictHostKeyChecking=yes' else a)
                    for a in argv]
        return argv

    def script(self, name, cues=False):
        text = (HERE / 'tablet' / name).read_text()
        if cues:
            text = (HERE / 'tablet' / 'cues.sh').read_text() + '\n' + text
        return text

    def tablet(self, name, args=(), via='usb', timeout=None, cues=False):
        """Run tablet/NAME as root on the new unit, script on standard input."""
        remote = 'sudo -n sh -s -- ' + ' '.join(L.shlex.quote(str(a)) for a in args)
        return self.runner.run(self.ssh_argv(via, remote.strip()), data=self.script(name, cues),
                               timeout=timeout)

    def tablet_with_stdin(self, name, args=(), via='usb'):
        """The remote command for tablet/NAME when standard input carries data: the script
        travels base64-encoded in the command itself."""
        import base64
        b64 = base64.b64encode(self.script(name).encode()).decode()
        quoted = ' '.join(L.shlex.quote(str(a)) for a in args)
        remote = f"sudo -n sh -c \"$(echo {b64} | base64 -d)\" {name} {quoted}".strip()
        return self.ssh_argv(via, remote)

    def tablet_stream(self, name, args, via, on_line):
        remote = 'sudo -n sh -s -- ' + ' '.join(L.shlex.quote(str(a)) for a in args)
        return self.runner.stream(self.ssh_argv(via, remote.strip()), on_line,
                                  data=self.script(name, cues=True))

    def capture(self, cmd):
        """(status, output) of a command, the shape tablet_ssh.choose() takes for its probes."""
        r = self.runner.run(cmd, timeout=20)
        return r.rc, r.out

    def wait_ssh(self, via, seconds, first_contact=False):
        deadline = self.runner.now() + seconds
        while True:
            r = self.runner.run(self.ssh_argv(via, 'true', first_contact=first_contact, stdin=False,
                                              timeout=5), timeout=15)
            if r.ok:
                return True
            if self.runner.now() >= deadline:
                return False
            self.runner.sleep(5)

    # ---- state
    def state(self):
        return self.store.state()

    def mark(self, number, status, **facts):
        s = self.store.state()
        entry = s['phases'].setdefault(str(number), {})
        entry.update({'status': status, 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ',
                                                            time.gmtime(self.runner.now()))}, **facts)
        s['phases'][str(number)] = entry
        self.store.save_state(s)

    def status(self, number):
        return self.store.state()['phases'].get(str(number), {}).get('status')


def default_paths(main):
    private = main / 'artifacts/private'
    earlier = private / 'second-tablet'         # the folder's name before 26 December 2026
    return {'config': private / 'provision-t380.json', 'fleet': private / 'fleet.json',
            'private_dir': earlier if earlier.is_dir() else private / 'tablets'}


def load_config(path, main):
    try:
        config = json.loads(Path(path).read_text())
    except FileNotFoundError:
        raise L.Stop(f'no private configuration at {path}; copy '
                     'tools/ops/provision-t380/provision-t380.first-tablet.example.json there and fill it in '
                     '(docs/build/3-tablet.md, step 7)') from None
    if config.get('format') != 'rupert-provision-t380/1':
        raise L.Stop(f'{path}: not a rupert-provision-t380/1 file')
    for key in ('samloader', 'images'):
        p = Path(os.path.expanduser(config.get(key, '')))
        config[key] = str(p if p.is_absolute() else main / p)
    wifi = config.get('wifi') or {}
    if wifi.get('setting_file'):
        p = Path(os.path.expanduser(wifi['setting_file']))
        wifi['setting_file'] = str(p if p.is_absolute() else main / p)
    if not config.get('usb_address'):
        raise L.Stop('configuration: usb_address is required')
    untested = config.get('untested_firmware')
    if untested is not None and not (isinstance(untested, str) and L.re.fullmatch(r'T380[A-Z0-9]{9}', untested)):
        raise L.Stop('configuration: untested_firmware is one SM-T380 firmware name, such as T380DXS4CUD3')
    return config


def parse_args(argv):
    ap = argparse.ArgumentParser(prog='provision-t380', description=__doc__.splitlines()[0])
    ap.add_argument('unit', help='unit name, e.g. unit-c (lower-case letters, digits, dashes)')
    ap.add_argument('--phase', type=int, choices=sorted(L.PHASES), help='run this phase only')
    ap.add_argument('--through', type=int, choices=sorted(L.PHASES), help='stop after this phase')
    ap.add_argument('--host', help='expected host name in the image (default: the manifest\'s)')
    ap.add_argument('--approve-write', action='append', choices=sorted(L.APPROVALS.values()),
                    default=[], help='you approve this write (boot, userdata, enrol)')
    ap.add_argument('--boot-sha256', help='expected SHA-256 of the BOOT file (phase 1)')
    ap.add_argument('--image-sha256', help='expected SHA-256 of the unit image (phases 0 and 3)')
    ap.add_argument('--room', help='the room word this unit becomes (phase 7)')
    ap.add_argument('--device-id', help='gateway device id (default rupert-t380-UNIT)')
    ap.add_argument('--bundle', help='phase 7: a directory on the Mac with a SHA256SUMS whose files replace the image\'s staged ones')
    ap.add_argument('--fleet-name', help='name in the fleet file (default t380-LETTER)')
    ap.add_argument('--ready', action='append', help='this step is ready / done')
    ap.add_argument('--result', action='append', help='TEST=your words, for a physical check')
    ap.add_argument('--redo', action='append', default=[], help='run this physical check again')
    ap.add_argument('--no-input', action='store_true', help='never wait at the terminal (chat relay)')
    ap.add_argument('--sample', action='store_true', help='after phase 6: show a working panel with an invented house, no Pi needed')
    ap.add_argument('--sample-off', action='store_true', help='take the sample off again')
    ap.add_argument('--guard', action='store_true', help='after phase 5: read the charging guard over Wi-Fi, and say what it means')
    ap.add_argument('--dry-run', action='store_true', help='walk every phase with fakes; contacts nothing')
    ap.add_argument('--config', help='private configuration (default artifacts/private/provision-t380.json)')
    ap.add_argument('--fleet', help='private fleet file (default artifacts/private/fleet.json)')
    ap.add_argument('--private-dir', help='private directory (default artifacts/private/tablets)')
    args = ap.parse_args(argv)
    if not L.re.fullmatch(r'[a-z0-9][a-z0-9-]{0,23}', args.unit):
        ap.error('unit must be lower-case letters, digits and dashes')
    return args


WRITES_AFTER = (1, 3)           # each comes right after the check it depends on


def where(ctx, ran):
    """How far this tablet is: what is done, what comes next, and how to look again."""
    state = ctx.store.state()['phases']
    left = [n for n in sorted(L.PHASES) if state.get(str(n), {}).get('status') != 'done']
    if not left:
        return f'{ctx.unit}: every phase is done'
    text = f'{ctx.unit}: done up to phase {left[0] - 1}. Next is phase {left[0]}: {L.PHASES[left[0]]}'
    if not ran:
        text = f'{ctx.unit}: nothing was run now, because it was done before.\n' + text
        if ctx.args.through in (0, 2, 4):
            text += f'\nTo do that check again: --phase {ctx.args.through}'
    return text


def plan(ctx, args):
    if args.phase is not None:
        return [args.phase]
    state = ctx.store.state()['phases']
    todo = [n for n in sorted(L.PHASES) if state.get(str(n), {}).get('status') != 'done']
    if args.through is not None:
        todo = [n for n in todo if n <= args.through]
    return todo


def run(args, backend, config, fleet_path, private_dir, out=None, interactive=None):
    ctx = Ctx(args, backend, config, fleet_path, private_dir, out=out, interactive=interactive)
    try:
        if args.sample or args.sample_off:
            import sample
            (sample.on if args.sample else sample.off)(ctx)
            return L.DONE
        if args.guard:
            import guard
            return guard.read(ctx)
        ran = set()
        for number in plan(ctx, args):
            if number in WRITES_AFTER and number - 1 in ran and not args.dry_run:
                raise L.NeedsApproval(f'phase {number - 1} has just passed, and nothing more is written in the same run. Read what '
                                      f'it says above; then run the same command again for phase {number}: {L.PHASES[number]}')
            ctx.section(number)
            started = ctx.runner.now()
            phases.PHASE[number](ctx)
            ctx.mark(number, 'done', seconds=round(ctx.runner.now() - started))
            ran.add(number)
            ctx.say(f'phase {number}: done')
        if args.phase is None:
            ctx.say('')
            ctx.say(where(ctx, ran))
        return L.DONE
    except (L.Stop, L.NeedsHands, L.NeedsApproval) as e:
        label = {L.STOPPED: 'STOPPED', L.NEEDS_HANDS: 'WAITING FOR YOU',
                 L.NEEDS_APPROVAL: 'WAITING FOR APPROVAL'}[e.status]
        ctx.say(f'{label}: {e}')
        return e.status


def main(argv=None):
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if args.dry_run:
        import fake_world
        return fake_world.dry_run(args)
    main_root = L.main_checkout()
    paths = default_paths(main_root)
    try:
        config = load_config(args.config or paths['config'], main_root)
    except L.Stop as e:
        print(f'STOPPED: {e}')
        return L.STOPPED
    if sys.platform == 'linux':
        config['usb_devices'] = '/sys/bus/usb/devices'
    return run(args, L.RealBackend(), config, args.fleet or os.environ.get('RUPERT_FLEET') or paths['fleet'],
               args.private_dir or paths['private_dir'])


if __name__ == '__main__':
    sys.exit(main())
