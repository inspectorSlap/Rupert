#!/usr/bin/env python3
"""Run a directory's unittest files side by side, each in its own process, and report them as one run.

    python3 tools/checks/side_by_side.py [--at-once N] [--pattern 'test_*.py'] DIR [MODULE...]

For the suites that mostly wait: the gateway's takes 170 seconds, and 20 of processor time, in one process.
Every test of every file runs, as `python3 -m unittest MODULE...` would run them; the longest files (the most tests)
start first. A few at a time only: some tests measure hundredths of a second. Output is each file's own, whole, one
after another; the last lines are the totals, in unittest's own words ("Ran N tests in S", "OK (skipped=K)" or
"FAILED (...)"). A file that ran nothing or gave no result is a failure.
"""
import argparse, collections, concurrent.futures, os, pathlib, re, subprocess, sys, time

RAN = re.compile(r'^Ran (\d+) tests? in ', re.M)
RESULT = re.compile(r'^(OK|FAILED)(?: \((.*)\))?$', re.M)


def run(where, module):
    done = subprocess.run([sys.executable, '-B', '-m', 'unittest', module], cwd=where, text=True, errors='replace',
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    return module, done.returncode, done.stdout


def tally(module, code, output):
    """(tests run, unittest's own counts, whether the file passed)"""
    ran, results = RAN.findall(output), RESULT.findall(output)
    if not ran or not results:
        return 0, collections.Counter(errors=1), False
    counts = collections.Counter({k: int(v) for k, v in re.findall(r'([a-z ]+)=(\d+)', results[-1][1])})
    return int(ran[-1]), counts, code == 0 and results[-1][0] == 'OK' and int(ran[-1]) > 0


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument('--at-once', type=int, default=4, help='4: on one processor 8 made a test of 20 ms pauses fail one run in three (2026-12-25)')
    a.add_argument('--pattern', default='test_*.py')
    a.add_argument('dir', type=pathlib.Path)
    a.add_argument('modules', nargs='*')
    a = a.parse_args(argv)
    modules = a.modules or [p.stem for p in a.dir.glob(a.pattern)]
    if not modules:
        sys.exit('no test files in %s' % a.dir)
    size = lambda m: (a.dir / (m + '.py')).read_text(errors='replace').count('def test_') if (a.dir / (m + '.py')).is_file() else 0
    modules = sorted(set(modules), key=lambda m: (-size(m), m))
    os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
    began, total, counts, failed = time.monotonic(), 0, collections.Counter(), []
    with concurrent.futures.ThreadPoolExecutor(max(1, a.at_once)) as pool:
        for module, code, output in pool.map(lambda m: run(a.dir, m), modules):
            n, c, ok = tally(module, code, output)
            total += n; counts += c
            if not ok:
                failed.append(module)
            print('== %s%s\n%s' % (module, '' if ok else ' FAILED (exit %d)' % code, output), flush=True)
    detail = ', '.join('%s=%d' % (k.strip(), v) for k, v in sorted(counts.items()))
    if failed:
        print('failed files: ' + ' '.join(failed))
    print('Ran %d tests in %.3fs\n' % (total, time.monotonic() - began))
    print(('FAILED' if failed else 'OK') + (' (%s)' % detail if detail else ''))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
