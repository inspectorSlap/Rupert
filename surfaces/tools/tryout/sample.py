#!/usr/bin/env python3
"""The sample house, on the tablet itself: the real gateway and a pretend Home Assistant with the invented
house of house.json, so that a new tablet shows a working panel before there is a Pi.

    rupert-surface --TLS--> server.py --HTTP--> the pretend house (tryout.py)

Everything listens on the tablet's own loopback; nothing here can switch anything real. Installed and
removed by tools/ops/provision-t380 (--sample). Python's standard library only.

    sample.py DEVICE_ID [--files DIR] [--state DIR] [--work DIR]
"""
import argparse
import json
import os
import secrets
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import tryout

GATEWAY = 9444


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('device')
    ap.add_argument('--files', type=Path, default=Path('/opt/rupert-sample'))
    ap.add_argument('--state', type=Path, default=Path('/var/lib/rupert-sample'), help='the certificate and the panel\'s token')
    ap.add_argument('--work', type=Path, default=Path('/run/rupert-sample'))
    a = ap.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    tryout.SRC, tryout.WORK = a.files, a.work
    described = json.loads((a.files / 'tools/tryout/house.json').read_text())
    described['room']['tablet'] = a.device
    token = secrets.token_urlsafe(32)
    house = tryout.House(described['house'])
    threading.Thread(target=tryout.home_assistant(house, token).serve_forever, daemon=True).start()
    room = tryout.room_files(described['room'], token)
    subprocess.run([sys.executable, '-B', str(a.files / 'gateway/renew_certificate.py'), '--base', str(a.state / 'pki'),
                    '--name', tryout.NAME, '--group', 'root', '--initialize'], check=True)
    gateway = subprocess.Popen([sys.executable, '-B', '-u', str(a.files / 'gateway/server.py'), '--credentials', str(a.state / 'devices.json'),
                                '--interface', str(room / 'interface.json'), '--cert', str(a.state / 'pki/current/server.pem'),
                                '--key', str(a.state / 'pki/current/server.key'), '--bind', '127.0.0.1', '--port', str(GATEWAY),
                                '--room', str(room / 'room.json')])
    try:
        while gateway.poll() is None:
            time.sleep(1)
        return 1
    finally:
        gateway.terminate()


if __name__ == '__main__':
    os.umask(0o077)
    sys.exit(main())
