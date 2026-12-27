"""Runs the runtime's own frame checks (runtime/tests/frames_check.cpp, the `protocol-frames-check`
target of runtime/CMakeLists.txt, built from the tablet binary's surface-core library) over the
shared frames.

RUPERT_FRAMES_CHECK names a protocol-frames-check already built (tools/test-all.sh passes the one
its runtime build made). Otherwise the runtime is configured here and only that target is built,
against Qt from RUPERT_QT_PREFIX, else the repository's local Qt (work/ruperthome/qt/6.12.0/macos,
see runtime/README.md), into work/protocol-frames-check (ignored by Git).
"""
import json, os, shutil, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / 'runtime'
BUILD = ROOT / 'work' / 'protocol-frames-check'
TARGET = 'protocol-frames-check'
BINARY = Path(os.environ['RUPERT_FRAMES_CHECK']) if os.environ.get('RUPERT_FRAMES_CHECK') else BUILD / TARGET


def qt_prefix():
    """The Qt to build against, or None. A worktree finds the main checkout's local Qt."""
    candidates = [os.environ.get('RUPERT_QT_PREFIX')]
    for base in [ROOT] + list(ROOT.parents):
        candidates.append(str(base / 'work' / 'ruperthome' / 'qt' / '6.12.0' / 'macos'))
    for candidate in candidates:
        if candidate and (Path(candidate) / 'lib' / 'cmake' / 'Qt6').is_dir():
            return candidate
    return None


def build():
    """Configure the runtime and build the check. Returns None, or why it could not be built."""
    if os.environ.get('RUPERT_FRAMES_CHECK'):
        return None if BINARY.is_file() else 'RUPERT_FRAMES_CHECK names no file: %s' % BINARY
    if shutil.which('cmake') is None:
        return 'cmake is not installed'
    prefix = qt_prefix()
    if prefix is None:
        return 'no Qt 6 found (set RUPERT_QT_PREFIX)'
    configure = ['cmake', '-S', str(SOURCE), '-B', str(BUILD), '-DCMAKE_PREFIX_PATH=' + prefix, '-DCMAKE_BUILD_TYPE=Release']
    for command in (configure, ['cmake', '--build', str(BUILD), '--target', TARGET, '-j8']):
        done = subprocess.run(command, capture_output=True, text=True)
        if done.returncode != 0:
            return 'build failed:\n' + done.stdout[-3000:] + done.stderr[-3000:]
    return None


def verdicts(contract_frames, schema_contexts):
    """{frame name: True if the runtime takes it} for every frame the runtime validates."""
    entries = []
    for entry in contract_frames['frames']:
        if 'runtime' not in entry['validated_by']:
            continue
        item = {'name': entry['name'], 'message': entry['message'], 'features': schema_contexts[entry['context']]['runtime']['features']}
        if 'raw' in entry:
            item['raw'] = entry['raw']
        else:
            item['frame'] = entry['frame']
        entries.append(item)
    return run(entries)


def run(entries):
    """{name: accepted} for [{name, message, frame | raw, features}]."""
    if not entries:
        return {}
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8') as handle:
        json.dump(entries, handle, ensure_ascii=True)
        path = handle.name
    try:
        env = dict(os.environ, QT_QPA_PLATFORM='offscreen', QT_LOGGING_RULES='*=false')
        done = subprocess.run([str(BINARY), path], capture_output=True, text=True, env=env, timeout=600)
    finally:
        os.unlink(path)
    if done.returncode != 0:
        raise RuntimeError('protocol-frames-check failed: ' + done.stderr[-2000:])
    out = {}
    for line in done.stdout.splitlines():
        if line.startswith('{'):
            item = json.loads(line)
            out[item['name']] = item['accepted']
    missing = [e['name'] for e in entries if e['name'] not in out]
    if missing:
        raise RuntimeError('no verdict for %d frames, the first %s' % (len(missing), missing[0]))
    return out
