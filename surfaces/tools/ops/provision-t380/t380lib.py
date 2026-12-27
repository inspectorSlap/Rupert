"""Shared pieces of the SM-T380 provisioner: constants, refusals, masking, the private store,
the command policy, the runner and the operator (the person at the tablet).

Nothing in this file contacts anything by itself. Every outside command goes through
Runner, which checks it against the command policy first; tests and --dry-run replace the
Runner's backend with fake_world.FakeWorld.
"""
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(HERE.parent))
import tablet_ssh  # noqa: E402  (tools/ops/tablet_ssh.py)

# ---- what an SM-T380 unit is (docs/build/3-tablet.md, step 2)
MODEL = 'SM-T380'
DEVICE = 'gta2swifi'
FIRMWARE = 'T380DXU2BRK2'          # the bootloader units A and B had; the BOOT file is tested on it
SOC_ID = '307'
DT_MODEL = 'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)'
DT_COMPATIBLE = 'samsung,gta2swifi'
T385_MARKERS = ('SM-T385', 'gta2slte')
BOOT_NUMBER, BOOT_KIB = 23, 32768  # BOOT is partition 23, 32 MiB
USERDATA_NUMBER = 48
PARTITION_COUNT = 48
LK2ND_PRODUCT = 'lk2nd-msm8952'
LK2ND_SERIAL_CHARS = 12            # lk2nd reported the first 12 characters on units A and B
LK2ND_SERIAL_MIN_CHARS = 8         # and the first 8 on unit C (2026-12-10): a prefix of at least 8


def lk2nd_serial_matches(fastboot_serial, android_serial):
    """Is the bootloader's serial this unit's? lk2nd reports a leading part of the Android
    serial whose length differs between units (12 on A and B, 8 on C)."""
    return bool(android_serial) and LK2ND_SERIAL_MIN_CHARS <= len(fastboot_serial) <= len(android_serial) \
        and android_serial.startswith(fastboot_serial)


def serial_prefixes(serial):
    """Every leading part of the serial lk2nd might report, for masking and matching."""
    return [serial[:n] for n in range(LK2ND_SERIAL_MIN_CHARS, len(serial) + 1)] if serial else []
# The one BOOT file written to units A and B: lk2nd with Samsung's five SM-T380 trees.
BOOT_FILE = 'lk2nd-gta2swifi-stock-trees.img'
BOOT_SHA256 = '196cbe9f18ce7b9828313d699356a8ef79d1d1bb6fcc83f30f2d577f9eb9a5b8'
BOOT_BYTES = 1392640
GUARD_SRCVERSION = '6B59155AA98848556D9C8A4'
GUARD_PROFILE = 'sm-t380-rev05-v1'
GUARD_REASONS = ['start', 'source', 'sensor', 'hot', 'cold', 'voltage', 'aicl', 'stabilizing',
                 'ready', 'io', 'suspend']
ROOT_GROWN_KB = 9_000_000          # 2.3 GB before the one-time growth, 9.7 GB after
MIN_BATTERY = 25
FIXES_JSON = REPO / 'hardware/sm-t380/fixes/fixes.json'
STOCK_FIRMWARE = 'T380DXS4CUD3'    # the way back to Android (raises the bootloader revision to 4)

PHASES = {
    0: 'preflight over ADB (read-only)',
    1: 'BOOT write (Download mode, samloader)',
    2: 'lk2nd check (fastboot, read-only)',
    3: 'USERDATA write (fastboot) and first restart',
    4: 'first start over USB (read-only checks)',
    5: 'Wi-Fi firmware and home Wi-Fi',
    6: 'quick check with your hands',
    7: 'the panel, on a room\'s gateway (needs the Pi)',
    8: 'fleet file and summary record',
}
APPROVALS = {1: 'boot', 3: 'userdata', 7: 'enrol'}

# exit statuses
DONE, FAILED, STOPPED, NEEDS_HANDS, NEEDS_APPROVAL = 0, 1, 2, 3, 4


class Stop(Exception):
    """A stop condition: nothing further is done; the message says why and what to do."""
    status = STOPPED


class NeedsHands(Exception):
    """The run waits for the person's hands or word; the message says exactly what."""
    status = NEEDS_HANDS


class NeedsApproval(Exception):
    status = NEEDS_APPROVAL


# ---- masking: nothing that identifies a unit, a network or a host reaches the console
IPV4 = re.compile(r'\b(?:\d{1,3}\.){3}\d{1,3}\b')
IPV6 = re.compile(r'\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b|\b[0-9a-fA-F]{1,4}::[0-9a-fA-F:]*\b')
MAC = re.compile(r'\b(?:[0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}\b')


class Masker:
    def __init__(self):
        self.secrets = []

    def add(self, value, label='<serial>'):
        value = (value or '').strip()
        if len(value) >= 4 and (value, label) not in self.secrets:
            self.secrets.append((value, label))
            self.secrets.sort(key=lambda s: -len(s[0]))

    def __call__(self, text):
        text = str(text)
        for value, label in self.secrets:
            text = text.replace(value, label)
        text = MAC.sub('<mac>', text)
        text = IPV4.sub('<ip4>', text)
        return IPV6.sub('<ip6>', text)


def sha256_file(path, chunk=1 << 22):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(chunk), b''):
            h.update(block)
    return h.hexdigest()


def main_checkout():
    """This folder in the main checkout (a worktree's private files live there), whether it is a
    repository or a folder of one."""
    try:
        common, prefix = subprocess.run(['git', '-C', str(REPO), 'rev-parse', '--path-format=absolute',
                                         '--git-common-dir', '--show-prefix'], check=True, capture_output=True,
                                        text=True).stdout.split('\n')[:2]
        return Path(common).parent / prefix
    except (OSError, subprocess.CalledProcessError):
        return REPO


def load_fixes(path=FIXES_JSON):
    data = json.loads(Path(path).read_text())
    assert data['format'] == 'rupert-fleet-fixes/1' and data['model'] == MODEL
    out = []
    for fix in data['fixes']:
        digest = sha256_file(Path(path).parent / fix['file'])
        out.append({'id': fix['id'], 'path': fix['installed_path'], 'sha256': digest,
                    'mode': fix['mode']})
    return out


def parse_kv(text):
    """KEY=VALUE lines (the on-tablet scripts' output) into a dict; other lines are ignored."""
    found = {}
    for line in text.splitlines():
        m = re.match(r'^([a-z][a-z0-9_.]*)=(.*)$', line.strip())
        if m:
            found[m.group(1)] = m.group(2).strip()
    return found


# ---- the private store: everything that identifies the unit stays here
class Store:
    def __init__(self, directory, unit):
        self.dir = Path(directory)
        self.unit = unit

    def path(self, name):
        return self.dir / f't380-{self.unit}-{name}'

    def exists(self, name):
        return self.path(name).exists()

    def write(self, name, text, append=False):
        self.dir.mkdir(parents=True, exist_ok=True)
        os.chmod(self.dir, 0o700)
        p = self.path(name)
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | (os.O_APPEND if append else os.O_TRUNC), 0o600)
        with os.fdopen(fd, 'a' if append else 'w') as f:
            f.write(text)
        return p

    def read(self, name):
        try:
            return self.path(name).read_text().strip()
        except FileNotFoundError:
            return None

    # state: which phases ran, when, and what they found (no identifiers in it either)
    def state(self):
        text = self.read('provision-state.json')
        return json.loads(text) if text else {'format': 'rupert-provision-t380/1', 'unit': self.unit,
                                              'phases': {}, 'physical': {}}

    def save_state(self, state):
        self.write('provision-state.json', json.dumps(state, indent=1, sort_keys=True) + '\n')


# ---- the command policy: the only writes this tool may ever ask for
ADB_READ = re.compile(r'^(getprop( [a-z0-9_.]+)?|cat /[A-Za-z0-9_./,-]+|ls -l /dev/block/[A-Za-z0-9_./*-]+'
                      r'|dumpsys (battery|account)|settings get global oem_unlock_enabled)$')


def check_command(argv):
    """Raise Stop for anything outside what the provisioner is allowed to run. Writes allowed:
    samloader BOOT and fastboot userdata, nothing else; never erase, format, oem or a lock change."""
    tool = Path(argv[0]).name
    args = list(argv[1:])
    words = set(args)
    if tool == 'adb':
        if args[:1] == ['-s']:
            args = args[2:]
        if args in (['devices'], ['reboot', 'download']):
            return
        if args[:1] == ['shell'] and len(args) == 2 and ADB_READ.match(args[1]):
            return
        raise Stop(f'policy: adb {" ".join(args[:2])} is not allowed')
    if tool == 'fastboot':
        if args[:1] == ['-s']:
            args = args[2:]
        if words & {'erase', 'format', 'oem', 'flashing', 'boot', 'set_active', 'update',
                    'flashall', 'wipe-super', '-w', 'delete-logical-partition'}:
            raise Stop('policy: fastboot may not erase, format, unlock or boot anything')
        if args in (['devices'], ['reboot']) or (args[:1] == ['getvar'] and len(args) == 2):
            return
        if args[:3] == ['-S', '256M', 'flash'] and len(args) == 5 and args[3] == 'userdata':
            return
        raise Stop(f'policy: fastboot {" ".join(args[:3])} is not allowed')
    if tool == 'samloader':
        if args[:1] == ['flash']:
            if (args[1:5] == ['--wait', '--no-reboot', '--partition', 'BOOT'] and len(args) == 6
                    and Path(args[5]).name == BOOT_FILE):
                return
            raise Stop('policy: samloader may write BOOT with the SM-T380 BOOT file only')
        raise Stop(f'policy: samloader {args[:1]} is not allowed (no detect or PIT read in the write session)')
    if tool in ('ssh', 'ioreg'):
        return
    raise Stop(f'policy: {tool} is not a tool this provisioner runs')


class Result:
    def __init__(self, rc, out):
        self.rc, self.out = rc, out

    @property
    def ok(self):
        return self.rc == 0


class RealBackend:
    """Runs commands for real. Used only by a live run, never by tests or --dry-run."""

    def run(self, argv, data=None, timeout=None):
        # Never the terminal's standard input: a command without data gets an empty one.
        feed = {'input': data} if data is not None else {'stdin': subprocess.DEVNULL}
        try:
            p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                               errors='replace', **feed)
        except subprocess.TimeoutExpired as e:
            out = e.stdout or b''
            return Result(124, out.decode(errors='replace') if isinstance(out, bytes) else out)
        except FileNotFoundError:
            return Result(127, f'{argv[0]}: not found\n')
        return Result(p.returncode, p.stdout + p.stderr)

    def pipe(self, src, dst):
        """src's standard output goes straight into dst's standard input. This process never
        reads those bytes: it is how a token or the Wi-Fi setting moves without being seen."""
        a = subprocess.Popen(src, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        b = subprocess.Popen(dst, stdin=a.stdout, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             text=True, errors='replace')
        a.stdout.close()
        out, _ = b.communicate()
        return a.wait(), b.returncode, out

    def stream(self, argv, on_line, data=None, timeout=None):
        p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, errors='replace')
        if data is not None:
            p.stdin.write(data)
        p.stdin.close()
        stopper = threading.Timer(timeout, p.kill) if timeout else None
        if stopper:
            stopper.start()
        lines = []
        try:
            for line in p.stdout:
                lines.append(line)
                on_line(line.rstrip('\n'))
            return Result(p.wait(), ''.join(lines))
        finally:
            if stopper:
                stopper.cancel()

    def sleep(self, seconds):
        time.sleep(seconds)

    def now(self):
        return time.time()


class Runner:
    """Every outside command, checked against the policy, logged privately, printed masked."""

    def __init__(self, backend, ctx):
        self.backend, self.ctx = backend, ctx

    def _log(self, argv):
        self.ctx.store.write('provision-commands.log',
                             time.strftime('%Y-%m-%dT%H:%M:%SZ ', time.gmtime(self.backend.now()))
                             + ' '.join(shlex.quote(a) for a in argv) + '\n', append=True)

    def run(self, argv, data=None, timeout=None):
        check_command(argv)
        self._log(argv)
        return self.backend.run(argv, data=data, timeout=timeout)

    def pipe(self, src, dst):
        check_command(src)
        check_command(dst)
        self._log(src + ['|'] + dst)
        return self.backend.pipe(src, dst)

    def stream(self, argv, on_line, data=None, timeout=None):
        check_command(argv)
        self._log(argv)
        return self.backend.stream(argv, on_line, data=data, timeout=timeout)

    def sleep(self, seconds):
        self.backend.sleep(seconds)

    def now(self):
        return self.backend.now()


# ---- the person at the tablet: say the action and its length, wait for "ready", listener first,
# START, only the planned actions, END, ask.
class Operator:
    """Asks the person at the tablet. On a terminal it waits for a typed answer. Otherwise (an assistant
    relaying in chat) the answer must already be on the command line (--ready TEST, --result TEST=...);
    if it is not, the run stops with NeedsHands saying exactly what to do."""

    def __init__(self, ctx, interactive, ready=(), results=None, auto=False):
        self.ctx = ctx
        self.interactive = interactive
        self.ready_given = set(ready)
        self.results = dict(results or {})
        self.auto = auto

    def ready(self, test, instruction):
        self.ctx.say(f'NOW YOU: {instruction}')
        if self.auto:
            self.ctx.say('YOU (dry run): ready')
            return
        if test in self.ready_given:
            return
        if self.interactive:
            while input('Type "ready" when you are: ').strip().lower() != 'ready':
                pass
            return
        raise NeedsHands(f'{instruction} When you are ready, run this phase '
                         f'again with --ready {test}.')

    def result(self, test, question):
        if self.auto:
            return 'pass (dry run)'
        if test in self.results:
            return self.results[test]
        if self.interactive:
            return input(f'{question} Your answer: ').strip()
        raise NeedsHands(f'{question} Then record your answer with --result {test}="..." '
                         'and run this phase again.')

    def hands(self, key, instruction):
        """A physical step that needs no listener (restarting into a mode, plugging a cable)."""
        self.ctx.say(f'NOW YOU: {instruction}')
        if self.auto or key in self.ready_given:
            return
        if self.interactive:
            input('Press Return when it is done: ')
            return
        raise NeedsHands(f'{instruction} When it is done, run this phase again '
                         f'with --ready {key}.')
