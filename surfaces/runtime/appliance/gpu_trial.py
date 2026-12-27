#!/usr/bin/env python3
"""Bounded GPU-fault watch for one surface trial on the tablet.

When the first pack was deployed, the panel went dark and the kernel reported an
Adreno lockup that survived switching the interface back; only a reboot cleared it. This
watch makes a repeat cheap and informative. It runs for a fixed time and, at the first sign
of the fault, writes down what the kernel said, runs the installer's restore script and
reboots. It starts nothing, changes no policy and collects no display content or input.

Two independent signs count as a fault:
  kernel     a new kernel message about a GPU hang, ring buffer timeout or failed GPU init
  unexposed  the power phase says awake while the interface's window has not been shown
             for a while: the state the operator saw as a dark screen

Run as root in one transient unit, for example:
  systemd-run --unit=rupert-gpu-trial --property=RuntimeMaxSec=2100 \
      /usr/bin/python3 <staging directory>/gpu_trial.py --name bedroom-software \
      --duration 1800 --restore /var/lib/rupert-bedroom-upgrade-backup/restore.sh --reboot
"""
import argparse, json, os, re, stat, subprocess, sys, time
from pathlib import Path

HEARTBEAT = Path('/run/rupert-surface/heartbeat.json')
POWER_STATE = Path('/run/rupert-power/state.json')
RESULTS = Path('/var/lib/rupert-supervisor')
MODEL = b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'

# A kernel line is a GPU fault when it is about the GPU and says something went wrong. The
# msm driver's own wording: "hangcheck detected gpu lockup rb 0!", "hangcheck recover!",
# "offending task: ...", "timeout waiting to drain ringbuffer", "gpu hw init failed: -22".
SUBJECT = ('adreno', 'a3xx', 'gpu', 'hangcheck')
PROBLEM = ('lockup', 'hangcheck', 'ringbuffer', 'hw init', 'fault', 'offending task', 'recover')
QUIET = ('probed', 'loaded gpu firmware', 'using dummy regulator')
# Phrases only the GPU recovery path prints, whatever device name the line starts with.
CERTAIN = ('offending task', 'hangcheck detected', 'hangcheck recover', 'drain ringbuffer', 'gpu hw init failed')


def is_gpu_fault(line):
    text = line.lower()
    if any(phrase in text for phrase in CERTAIN):
        return True
    if any(word in text for word in QUIET):
        return False
    return any(word in text for word in SUBJECT) and any(word in text for word in PROBLEM)


def parse_kmsg(record):
    """One /dev/kmsg record, 'prio,seq,usec,flags;message', to its message text, or None."""
    head, sep, message = record.partition(';')
    if not sep or head.count(',') < 3:
        return None
    return message.split('\n', 1)[0][:300]


class Watch:
    """The decision logic, with every input passed in so it can be tested without a device."""

    def __init__(self, unexposed_seconds=20):
        self.unexposed_seconds = unexposed_seconds
        self.recent = []            # last kernel lines, for context
        self.hidden_since = None    # when the window was first seen unexposed while awake
        self.phase = None
        self.transitions = []       # (seconds since start, phase), bounded
        self.cycles = 0             # completed awake -> off -> awake
        self.was_off = False
        self.first_frames = None
        self.last_frames = None

    def step(self, elapsed, kernel_lines, heartbeat, phase):
        """Returns a fault dict the first time one is seen, otherwise None."""
        for line in kernel_lines:
            self.recent = (self.recent + [line])[-40:]
            if is_gpu_fault(line):
                return {'kind': 'kernel', 'at_s': round(elapsed, 1), 'line': line}
        if phase != self.phase and phase is not None:
            self.transitions = (self.transitions + [(round(elapsed, 1), phase)])[-60:]
            if phase == 'off':
                self.was_off = True
            if phase == 'awake' and self.was_off:
                self.cycles += 1
                self.was_off = False
            self.phase = phase
        if isinstance(heartbeat, dict) and type(heartbeat.get('frames')) is int:
            if self.first_frames is None:
                self.first_frames = heartbeat['frames']
            self.last_frames = heartbeat['frames']
        # Only "awake and not shown" counts. Dim and off are meant to be dark, an unknown
        # phase or a missing heartbeat proves nothing, and the watchdog already covers a
        # runtime that has stopped.
        hidden = phase == 'awake' and isinstance(heartbeat, dict) and heartbeat.get('exposed') is False
        if not hidden:
            self.hidden_since = None
            return None
        if self.hidden_since is None:
            self.hidden_since = elapsed
        if elapsed - self.hidden_since >= self.unexposed_seconds:
            return {'kind': 'unexposed', 'at_s': round(elapsed, 1), 'for_s': round(elapsed - self.hidden_since, 1)}
        return None

    def summary(self):
        frames = None if self.first_frames is None else self.last_frames - self.first_frames
        return {'cycles': self.cycles, 'transitions': self.transitions, 'frames_advanced': frames,
                'kernel_context': self.recent}


def read_json(path, limit=2048):
    """A small JSON object from a regular file, or None. Never follows a symlink."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return None
    try:
        with os.fdopen(fd) as handle:
            if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                return None
            value = json.loads(handle.read(limit + 1))
            return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def current_phase(state, now_ms):
    """The power daemon's phase if its state file is fresh, otherwise None."""
    if not state or state.get('version') != 1 or type(state.get('monotonic_ms')) is not int:
        return None
    if not 0 <= now_ms - state['monotonic_ms'] <= 10000:
        return None
    return state.get('phase') if state.get('phase') in ('awake', 'dim', 'off') else None


def safe_restore(path):
    """The restore script must be a root-owned private regular file under /var/lib."""
    path = Path(path)
    info = path.lstat()
    return (path.is_absolute() and str(path.resolve()).startswith('/var/lib/') and stat.S_ISREG(info.st_mode)
            and info.st_uid == 0 and not info.st_mode & 0o077)


def save(path, data):
    """Create the result once, private, and never overwrite an earlier one."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as handle:
        json.dump(data, handle)


def rewrite(path, data):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(data))
    os.chmod(temp, 0o600)
    os.replace(temp, path)


def copy_coredump(target, limit=8 * 1024 * 1024):
    """Keep the driver's GPU crash state, if it left one. It stays private on the device."""
    for node in sorted(Path('/sys/class/devcoredump').glob('devcd*/data')):
        try:
            with open(node, 'rb') as source, open(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as out:
                out.write(source.read(limit))
            return True
        except OSError:
            continue
    return False


def finish(result_path, watch, outcome, fault, restore, reboot, run=subprocess.run, coredump=copy_coredump):
    """Record first, then recover. Each step is recorded so a failed recovery is visible."""
    result = {'version': 1, 'outcome': outcome, 'fault': fault, **watch.summary(), 'actions': []}
    rewrite(result_path, result)
    if fault is None:
        return result
    if fault['kind'] == 'kernel':
        result['coredump_saved'] = coredump(result_path.with_suffix('.devcoredump'))
    if restore:
        done = run(['/bin/sh', str(restore)], timeout=120)
        result['actions'].append({'restore': done.returncode})
    rewrite(result_path, result)
    if reboot:
        # A wedged GPU did not recover without a reboot. Record the intent before asking.
        result['actions'].append({'reboot': 'requested'})
        rewrite(result_path, result)
        run(['systemctl', 'reboot'], timeout=60)
    return result


def kernel_lines(fd):
    """New kernel messages since the last call. /dev/kmsg yields one record per read."""
    lines = []
    while len(lines) < 200:
        try:
            record = os.read(fd, 8192)
        except BlockingIOError:
            break
        except OSError:        # EPIPE: records were overwritten before we read them
            continue
        message = parse_kmsg(record.decode('utf-8', 'replace'))
        if message:
            lines.append(message)
    return lines


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument('--name', required=True)
    parser.add_argument('--duration', type=int, default=1800)
    parser.add_argument('--restore')
    parser.add_argument('--reboot', action='store_true')
    args = parser.parse_args(argv)
    if os.geteuid() != 0:
        sys.exit('run as root')
    if Path('/proc/device-tree/model').read_bytes().rstrip(b'\0') != MODEL:
        sys.exit('not the development tablet')
    if not re.fullmatch('[a-z][a-z0-9-]{0,31}', args.name) or not 300 <= args.duration <= 7200:
        sys.exit('name or duration out of bounds')
    if args.restore and not safe_restore(args.restore):
        sys.exit('restore script must be a root-owned private file under /var/lib')
    result_path = RESULTS / f'gpu-trial-{args.name}.json'
    save(result_path, {'version': 1, 'outcome': 'running'})      # also the lock: one run per name
    kmsg = os.open('/dev/kmsg', os.O_RDONLY | os.O_NONBLOCK)
    os.lseek(kmsg, 0, os.SEEK_END)                                 # only what happens from now on
    watch, start = Watch(), time.monotonic()
    while True:
        now = time.monotonic()
        fault = watch.step(now - start, kernel_lines(kmsg), read_json(HEARTBEAT),
                           current_phase(read_json(POWER_STATE), int(now * 1000)))
        if fault:
            finish(result_path, watch, 'fault', fault, args.restore, args.reboot)
            return 1
        if now - start >= args.duration:
            finish(result_path, watch, 'completed', None, None, False)
            return 0
        time.sleep(1)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
