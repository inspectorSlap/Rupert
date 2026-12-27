#!/usr/bin/env python3
"""Which tests can a change affect? For .github/workflows/test.yml, and for tools/test-all.sh's containers.

    python3 tools/checks/affected.py BASE                  # what BASE..HEAD lets the CI leave out, as job outputs
    python3 tools/checks/affected.py --cut SUITE IN OUT    # IN, a tar of the repository, with only what SUITE reads

RULES says what each slow suite reads. A suite is left out only when nothing it reads changed and every changed path is
one this file names: in RULES, or in ELSEWHERE, which no slow suite reads. A path nobody named, no change at all, or no
answer from git means everything runs. So does a suite with no rule (a new installer sandbox, say).

The rules are not taken on trust: tools/test-all.sh gives each container only the files its suite's rule names (--cut), so
a suite that starts to read another place fails until the rule says so. python:gateway runs on the machine itself, but
the same tests run in the ctest container too, under a rule that names no more of the gateway's places.

What is not in RULES always runs, whatever changed: the private-data check, the other checks, and every other Python suite
(about a minute and a half together). tools/test-all.sh with no arguments leaves nothing out.
"""
import re, subprocess, sys, tarfile

GATEWAY = ['gateway/', 'protocol/']                             # gateway/ holds links into protocol/
SERVER = GATEWAY + ['comms/', 'recipes/']                       # what server.py can load
TESTS = [r'gateway/test_[^/]*\.py$', 'gateway/test-fixtures/']   # the gateway's own Python tests
INSTALLERS = [r'runtime/appliance/(?!unit\.py$)']                 # the runtime's build and tests read one file of these
AT_ONCE = [r'tools/checks/side_by_side\.py$']

# suite (a pattern): (what it reads, but not). The first that matches a suite's name is its rule.
RULES = [
    ('python:gateway', SERVER + AT_ONCE, []),
    ('ctest:screens', ['runtime/', 'protocol/'], INSTALLERS),
    ('ctest', ['runtime/', 'tools/codegen/'] + SERVER + AT_ONCE, INSTALLERS),
    ('ha', SERVER, []),
    (r'shell:runtime/appliance/.*', ['runtime/appliance/'], []),
    # Ten minutes: it installs rooms and starts the real server.py for each. The Home Assistant side is not in it.
    (r'shell:gateway/test_install_room_instance\.sh', GATEWAY + [r'tools/ops/make-lamp-room\.py$'], TESTS + ['gateway/home-assistant/']),
    (r'shell:gateway/test_install_new_house\.sh', GATEWAY + ['pi/bootstrap/'], TESTS),
    (r'shell:gateway/.*', GATEWAY, TESTS),
]
NOTES = r'(.*/)?[^/]*\.md$'      # no slow suite reads one, and none is given one
ELSEWHERE = [NOTES, 'docs/', 'hardware/', 'pi/', 'provisioning/', 'sensors/', 'tools/mockups/', 'tools/ops/', 'tv/', r'report\.html$',
             r'tools/look\.sh$', r'tools/(test_)?build_report\.py$', r'tools/checks/(private-data|test_private_data|test_report_state|references|test_references)[^/]*$']


def among(path, places):
    return any(re.match(p, path) for p in places)


def rule(suite):
    return next(((reads, but_not) for name, reads, but_not in RULES if re.fullmatch(name, suite)), None)


def reads(suite, path):
    r = rule(suite)
    return r is None or (among(path, r[0]) and not among(path, r[1] + [NOTES]))


def named(path):
    return among(path, ELSEWHERE) or any(among(path, places) for _, places, _ in RULES)


def leave_out(paths, suites):
    """The suites that this change cannot affect. paths: every changed path, or None when that is not known."""
    if not paths or not all(named(p) for p in paths):
        return []
    return [s for s in suites if not any(reads(s, p) for p in paths)]


def git(*args, cwd=None):
    r = subprocess.run(['git', *args], cwd=cwd, capture_output=True, text=True)
    return [p for p in r.stdout.split('\0') if p] if r.returncode == 0 else None


def changed(base, cwd=None):
    """None when git cannot say. As seen from cwd, which may be a folder of a larger repository. Without renames: a file moved out of runtime/ is a change in runtime/."""
    return git('diff', '--name-only', '--no-renames', '--relative', '-z', base, 'HEAD', '--', cwd=cwd)


def slow_suites(cwd=None):
    sandboxes = [p for p in git('ls-files', '-z', cwd=cwd) or [] if re.fullmatch(r'(.*/)?test_[^/]*\.sh', p)]
    return ['python:gateway', 'ctest', 'ctest:screens', 'ha'] + ['shell:' + p for p in sandboxes]


def outputs(paths, suites):
    """The jobs' outputs: leave_out for RUPERT_TEST_LEAVE_OUT, and yes or no for each job that may have nothing to do."""
    out = leave_out(paths, suites)
    sandboxes = [s for s in suites if s.startswith('shell:')]
    needed = {'shell': any(s not in out for s in sandboxes) or not sandboxes, 'ctest': 'ctest' not in out, 'ha': 'ha' not in out}
    return ['leave_out=' + ' '.join(out)] + ['%s=%s' % (job, 'yes' if run else 'no') for job, run in needed.items()]


def cut(suite, source, target):
    with tarfile.open(source) as whole, tarfile.open(target, 'w', format=tarfile.PAX_FORMAT) as part:
        for member in whole:
            if not member.isdir() and reads(suite, member.name):
                part.addfile(member, whole.extractfile(member) if member.isreg() else None)


if __name__ == '__main__':
    if len(sys.argv) == 5 and sys.argv[1] == '--cut':
        cut(*sys.argv[2:])
    else:
        print('\n'.join(outputs(changed(sys.argv[1]) if len(sys.argv) == 2 and sys.argv[1] else None, slow_suites())))
