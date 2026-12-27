#!/usr/bin/env python3
"""Start the existing bounded HA container once at host boot; never recreate it."""
import argparse
import json
import os
import re
import signal
from pathlib import Path
import subprocess
import time

CONTAINER = 'rupert-home-assistant'
DIGEST = Path('/var/lib/rupert-home-assistant/image-digest.txt')
# Where port 8123 is published. Absent: the Pi's loopback only. The one word `lan`: every
# IPv4 interface of the Pi, which is the home network (open_home_assistant_lan.sh). The
# container must match what this file says, nothing wider.
PUBLISH = Path('/var/lib/rupert-home-assistant/publish')
ADDRESSES = {'loopback': '127.0.0.1', 'lan': '0.0.0.0'}


def published(path=None):
    path = PUBLISH if path is None else path
    try:
        word = path.read_text()
    except FileNotFoundError:
        return 'loopback'
    if word != 'lan\n':
        raise ValueError('Unrecognised publish setting')
    return 'lan'


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True, timeout=45)


def inspect():
    records = json.loads(docker('inspect', CONTAINER))
    if len(records) != 1:
        raise ValueError('Expected one existing container')
    return records[0]


def validate_profile(record, digest, publish='loopback'):
    if not re.fullmatch(r'ghcr\.io/home-assistant/home-assistant@sha256:[0-9a-f]{64}', digest):
        raise ValueError('Expected recorded immutable HA image')
    if record.get('Name') != '/' + CONTAINER or record.get('Config', {}).get('Image') != digest:
        raise ValueError('Container identity/image mismatch')
    host = record['HostConfig']
    expected = {'Memory': 603979776, 'MemorySwap': 805306368,
                'NanoCpus': 1500000000, 'PidsLimit': 512, 'Privileged': False}
    if any(host.get(key) != value for key, value in expected.items()):
        raise ValueError('Configured resource/security limits differ')
    if host.get('RestartPolicy') != {'Name': 'on-failure', 'MaximumRetryCount': 3}:
        raise ValueError('Expected bounded Docker retry policy')
    if host.get('NetworkMode') not in ('default', 'bridge'):
        raise ValueError('Unexpected network mode')
    if host.get('PortBindings') != {'8123/tcp': [{'HostIp': ADDRESSES[publish], 'HostPort': '8123'}]}:
        raise ValueError('HA port is not published as configured (%s)' % publish)
    if not any(m.get('Type') == 'bind' and m.get('Source') == '/var/lib/rupert-home-assistant'
               and m.get('Destination') == '/config' for m in record.get('Mounts', [])):
        raise ValueError('Expected retained HA configuration mount')
    state = record['State']
    if state.get('Paused') or state.get('Dead') or state.get('Status') not in ('running', 'exited', 'created'):
        raise ValueError('Container is not in a safe startup state')


def enforced_limits(record, proc=Path('/proc'), cgroup=Path('/sys/fs/cgroup')):
    pid = record['State'].get('Pid', 0)
    if not record['State'].get('Running') or not isinstance(pid, int) or pid <= 0:
        raise ValueError('Container is not running')
    entries = [line[3:] for line in (proc / str(pid) / 'cgroup').read_text().splitlines()
               if line.startswith('0::')]
    if len(entries) != 1 or not entries[0].startswith('/'):
        raise ValueError('Expected unified memory cgroup')
    root = cgroup.resolve()
    path = (root / entries[0].lstrip('/')).resolve()
    if not path.is_relative_to(root):
        raise ValueError('Invalid cgroup path')
    result = {'memory_max_bytes': int((path / 'memory.max').read_text()),
              'swap_max_bytes': int((path / 'memory.swap.max').read_text()),
              'pids_max': int((path / 'pids.max').read_text())}
    if result != {'memory_max_bytes': 603979776, 'swap_max_bytes': 201326592, 'pids_max': 512}:
        raise ValueError('Effective memory/process limits differ')
    quota, period = map(int, (path / 'cpu.max').read_text().split())
    if quota <= 0 or period <= 0 or quota * 2 != period * 3:
        raise ValueError('Effective CPU limit differs')
    return result | {'cpu_limit': 1.5}


def ensure_running(digest, check_only=False):
    publish = published()
    record = inspect()
    validate_profile(record, digest, publish)
    started = False
    try:
        if not record['State'].get('Running'):
            if check_only:
                raise ValueError('Container is stopped; check-only mode will not start it')
            # Set before invoking start: a CLI timeout may still have started the container.
            started = True
            docker('start', CONTAINER)
        for attempt in range(15):
            record = inspect()
            validate_profile(record, digest, publish)
            try:
                limits = enforced_limits(record)
                return {'running': True, 'started_container': started, 'published': publish, **limits}
            except FileNotFoundError:
                if attempt == 14:
                    raise
                time.sleep(1)
    except Exception:
        if started:
            subprocess.run(['docker', 'stop', '--time', '30', CONTAINER],
                           check=True, timeout=40, stdout=subprocess.DEVNULL)
        raise


def known_model(raw):
    """The gateway Pi: the Pi 3 it was built on, or a Pi 5."""
    return re.fullmatch(rb'Raspberry Pi (3 Model B Rev 1\.2|5 Model B Rev 1\.[0-9])\0*', raw) is not None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--check-running', action='store_true')
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SystemExit('Run with sudo on the gateway Pi')
    if not known_model(Path('/proc/device-tree/model').read_bytes()):
        raise SystemExit('Unexpected host model')
    if 'memory' not in Path('/sys/fs/cgroup/cgroup.controllers').read_text().split():
        raise SystemExit('Memory controller unavailable')
    def interrupted(*_):
        raise TimeoutError('Boot start interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    print(json.dumps(ensure_running(DIGEST.read_text().strip(), args.check_running)))


if __name__ == '__main__':
    main()
