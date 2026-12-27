#!/usr/bin/env python3
"""Update the Pi and every wall tablet together, or say what has drifted apart.

    python3 tools/ops/update-all.py --check          # changes nothing; exit 1 if anything differs
    python3 tools/ops/update-all.py BUNDLE           # outputs/bundle-REV, built and tested

The Pi and the tablets must not drift apart, so there is no --only: a run brings the Pi's gateway
code and its messages service (from HEAD), then every tablet of the private fleet file, one at a
time, to the same software. What is already current is left alone, so a run that stopped can be
started again. It stops at the first thing that does not work, and the check at the end decides: a
tablet counts only when its files are the bundle's and its session with its room's gateway is up
("upgrade=ok" alone is not enough: a tablet can come back from its restart without finding the Pi).

--check compares with the newest bundle in outputs/, or the one named after it. A bundle whose
runtime/ is not HEAD's is refused: build one first (runtime/appliance/build-bundle.sh).
Another house names its Pi and what runs there: RUPERT_PI=ACCOUNT@panels.local
RUPERT_PI_RUNS="gateway recipes" (docs/build/6-update.md).
Undo, per tablet: sh /var/lib/rupert-bedroom-runtime-backup-ui-REV/restore.sh; the Pi prints its own.
"""
import argparse, hashlib, os, re, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FILES = ('rupert-surface', 'session.sh', 'unit.py', 'power.py')
# A setting every tablet has beside the software: where it is, its file here, what puts it there.
WIFI = '/etc/NetworkManager/conf.d/60-rupert-wifi-powersave.conf'
WIFI_FILE = ROOT / 'hardware/sm-t380/fixes/60-rupert-wifi-powersave.conf'
WIFI_SCRIPT = ROOT / 'hardware/sm-t380/fixes/wifi-powersave-off.sh'
# The log is read from its newest line back: a tablet that has been up for weeks has a million lines, and reading them all took 35 seconds.
PROBE = '''cd /opt/rupert-surface && sha256sum %s
journalctl -b -r --no-pager -o cat 2>/dev/null | grep -m 1 '"event":"connection_phase"'
''' % ' '.join(FILES + (WIFI,))

# What runs on the Pi: its name here, and the script that checks it and brings it to HEAD. The messages service is not in
# every copy of this repository.
PI = tuple((name, script) for name, script in (('pi', 'tools/ops/refresh-pi-gateway.sh'), ('pi comms', 'tools/ops/refresh-pi-comms.sh'),
                                               ('pi recipes', 'tools/ops/refresh-pi-recipes.sh')) if (ROOT / script).is_file())
NO_WIFI = 'without the Wi-Fi setting'


def on_the_pi(said):
    """All three, or the ones RUPERT_PI_RUNS names: a house without the messages says "gateway recipes"."""
    known = {'gateway' if name == 'pi' else name.split()[-1]: (name, script) for name, script in PI}
    words = said.split()
    if not set(words) <= set(known) or (words and 'gateway' not in words):
        raise SystemExit('RUPERT_PI_RUNS is gateway, and of comms and recipes the ones this house has')
    return tuple(known[w] for w in known if w in words) if words else PI


def run(args, stdin=None, timeout=600):
    r = subprocess.run([str(a) for a in args], input=stdin, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                       cwd=ROOT, timeout=timeout)
    return r.returncode, r.stdout.decode('utf-8', 'replace')


def tablets(listing):
    """The units of `tablet-ssh --list`, each once: a -usb line is the same tablet by its cable."""
    names = [line.split()[0] for line in listing.splitlines() if line.strip()]
    return [n for n in names if not n.endswith('-usb')]


def wanted(sums):
    table = dict(reversed(line.split(None, 1)) for line in sums.splitlines() if line.strip())
    return dict({f: table[f] for f in FILES}, **{WIFI: hashlib.sha256(WIFI_FILE.read_bytes()).hexdigest()})


def differs(said, want):
    """What is wrong with a tablet, from what PROBE printed there; [] when nothing is."""
    have = {m.group(2): m.group(1) for m in re.finditer(r'^([0-9a-f]{64})\s+(\S+)$', said, re.M)}
    wrong = [f for f in FILES if have.get(f) != want[f]]
    if have.get(WIFI) != want[WIFI]:
        wrong.append(NO_WIFI)
    if '"phase":"synchronized"' not in said:
        wrong.append('not connected to its gateway')
    return wrong


class Fleet:
    def __init__(self, bundle, run=run, sleep=time.sleep, say=print):
        self.bundle, self.run, self.sleep, self.say = Path(bundle), run, sleep, say
        self.rev = self.bundle.name.removeprefix('bundle-')
        self.pi = on_the_pi(os.environ.get('RUPERT_PI_RUNS', ''))
        self.want = wanted((self.bundle / 'tablet' / 'SHA256SUMS').read_text())
        code, listing = run(['tools/ops/tablet-ssh', '--list'])
        self.units = tablets(listing) if code == 0 else []
        if not self.units:
            raise SystemExit('no tablets in the fleet file')

    def tablet(self, unit):
        try:
            code, said = self.run(['tools/ops/tablet-ssh', unit], PROBE.encode(), timeout=60)
        except subprocess.TimeoutExpired:
            return ['does not answer']
        return differs(said, self.want) if code == 0 or 'rupert-surface' in said else ['does not answer']

    def check(self):
        wrong = False
        for name, script in self.pi:
            code, said = self.run(['sh', script, '--check'])
            self.say('%-10s %s' % (name, 'current' if code == 0 else said.strip().splitlines()[-1]))
            wrong |= code != 0
        for unit in self.units:
            state = self.tablet(unit)
            self.say('%-10s %s' % (unit, 'current, connected' if not state else 'DIFFERENT: ' + ', '.join(state)))
            wrong |= bool(state)
        self.say('everything is on %s, together' % self.rev if not wrong else 'NOT together')
        return 1 if wrong else 0

    def settled(self, unit, tries=12):
        for _ in range(tries):
            state = self.tablet(unit)
            if not state:
                return []
            self.sleep(10)
        return state

    def update(self):
        for _, script in self.pi:
            code, _ = self.run(['sh', script, '--check'])
            if code:
                code, said = self.run(['sh', script, 'HEAD'])
                self.say(said.strip())
                if code or 'KEPT.' not in said or 'NOT KEPT' in said:
                    self.say('stopped: the Pi was not updated, so no tablet was')
                    return 1
        for unit in self.units:
            state = self.settled(unit, 6)
            if not state:
                self.say('%-10s already current' % unit)
                continue
            if NO_WIFI in state:
                self.say('%-10s Wi-Fi setting' % unit)
                self.run(['tools/ops/tablet-ssh', unit], WIFI_SCRIPT.read_bytes())
                self.sleep(20)
                state = self.settled(unit, 6)
                if NO_WIFI in state or not state:
                    if state:
                        self.say('stopped: %s did not take the Wi-Fi setting' % unit)
                        return 1
                    self.say('%-10s current' % unit)
                    continue
            if state == ['not connected to its gateway']:
                self.say('stopped: %s is current but not connected' % unit)
                return 1
            self.say('%-10s installing' % unit)
            code, installer = self.run(['python3', 'tools/ops/make-stdin-installer.py', self.bundle, '--upgrader', 'runtime',
                                        '--label', 'ui-' + self.rev])
            if code:
                self.say('stopped: no installer\n' + installer[-400:])
                return 1
            code, said = self.run(['tools/ops/tablet-ssh', unit], installer.encode())
            if 'upgrade=ok' not in said or 'rollback disarmed' not in said:
                self.say('stopped at %s:\n%s' % (unit, said[-800:]))
                return 1
            state = self.settled(unit)
            if state:
                self.say('stopped: %s after its update: %s' % (unit, ', '.join(state)))
                return 1
            self.say('%-10s updated, connected' % unit)
        return self.check()


def newest():
    found = sorted((ROOT / 'outputs').glob('bundle-*/tablet/SHA256SUMS'), key=lambda p: p.stat().st_mtime)
    if not found:
        raise SystemExit('no bundle in outputs/')
    return found[-1].parents[1]


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--check', action='store_true')
    p.add_argument('bundle', nargs='?')
    a = p.parse_args(argv)
    if not a.check and not a.bundle:
        p.error('name the bundle, or --check')
    bundle = Path(a.bundle).resolve() if a.bundle else newest()
    rev = bundle.name.removeprefix('bundle-')
    if run(['git', 'diff', '--quiet', rev, 'HEAD', '--', 'runtime', ':!runtime/tests', ':!runtime/simulator'])[0]:
        raise SystemExit("%s is not HEAD's runtime: build a bundle first" % bundle.name)
    tests = (bundle / 'TESTS.txt').read_text() if (bundle / 'TESTS.txt').exists() else ''
    if 'passed' not in tests or re.search(r'^== .*: (?!passed)', tests, re.M):
        raise SystemExit('%s did not pass its tests' % bundle.name)
    fleet = Fleet(bundle)
    return fleet.check() if a.check else fleet.update()


if __name__ == '__main__':
    sys.exit(main())
