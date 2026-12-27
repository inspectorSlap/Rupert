#!/usr/bin/env python3
"""The try-out inside its container (tools/tryout/tryout.sh): the panel's real program and the real
gateway, with a pretend Home Assistant and a page that shows the screen and takes touches.

    browser --page, touches--> this program --VNC--> rupert-surface --TLS--> server.py --HTTP--> the pretend house

Everything but the page listens on the container's own loopback. The certificate, the panel's token
and the Home Assistant token are made at start and gone at the end. Python's standard library only.
"""
import http.server
import json
import os
import secrets
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
import zlib
from pathlib import Path

SRC = Path('/src')
BUILD = Path('/build')
WORK = Path('/run/tryout')
HERE = SRC / 'tools/tryout'
WIDTH, HEIGHT = 800, 1280           # an SM-T380's screen, held upright
VNC, HA, GATEWAY, PAGE = 5911, 8123, 9444, 8099
NAME = 'panels.local'


def say(text):
    print(text, flush=True)


# ---- the pretend house: what a Home Assistant answers, for the few requests a room makes

class House:
    def __init__(self, things):
        self.lock = threading.Lock()
        self.things = {name: dict(v) for name, v in things.items()}
        self.asked = []             # what the gateway asked for, newest last

    def remote_of(self, entity):
        return 'media_player.' + entity.split('.', 1)[1]

    def state(self, entity):
        with self.lock:
            thing = self.things.get(self.remote_of(entity) if entity.startswith('remote.') else entity)
            if thing is None:
                return None
            attributes = {'friendly_name': thing['name']}
            if entity.startswith('light.') and thing['on']:
                attributes['brightness'] = round(thing['level'] * 255 / 100)
                attributes['color_mode'] = 'rgb' if 'rgb' in thing else 'color_temp' if 'kelvin' in thing else 'brightness'
                attributes.update({'rgb_color': thing['rgb']} if 'rgb' in thing else {'color_temp_kelvin': thing['kelvin']} if 'kelvin' in thing else {})
            if entity.startswith('media_player.'):
                attributes['is_volume_muted'] = thing.get('muted', False)
            word = 'unavailable' if thing.get('gone') else 'on' if thing['on'] else 'off'
            return {'entity_id': entity, 'state': word, 'attributes': attributes}

    def service(self, name, data):
        entity = data.get('entity_id')
        with self.lock:
            thing = self.things.get(self.remote_of(entity) if str(entity).startswith('remote.') else entity)
            if thing is None:
                return False
            more = {k: v for k, v in data.items() if k != 'entity_id'}
            self.asked = (self.asked + [{'at': time.strftime('%H:%M:%S'), 'what': thing['name'], 'service': name, 'with': more}])[-40:]
            if name == 'light/turn_on':
                thing['on'] = True
                if 'brightness_pct' in data:
                    thing['level'] = max(1, int(data['brightness_pct']))
                if 'color_temp_kelvin' in data:
                    thing['kelvin'] = data['color_temp_kelvin']
                    thing.pop('rgb', None)
                if 'rgb_color' in data:
                    thing['rgb'] = data['rgb_color']
            elif name.endswith('/turn_off'):
                thing['on'] = False
            elif name == 'remote/send_command':
                keys = data.get('command')
                keys = keys if isinstance(keys, list) else [keys]
                if 'KEY_POWER' in keys:
                    thing['on'] = not thing['on']
                if 'KEY_MUTE' in keys:
                    thing['muted'] = not thing.get('muted', False)
            elif name == 'media_player/volume_mute':
                thing['muted'] = bool(data.get('is_volume_muted'))
            return True

    def by_hand(self, entity):
        """Someone at the wall switch: the panel hears of it when the gateway next asks."""
        with self.lock:
            if entity in self.things:
                self.things[entity]['on'] = not self.things[entity]['on']

    def shown(self):
        with self.lock:
            return {'things': [{'id': k, **v} for k, v in self.things.items()], 'asked': list(self.asked)}


def home_assistant(house, token):
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, *a):
            pass

        def answer(self, status, value):
            body = json.dumps(value).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def allowed(self):
            return self.headers.get('Authorization') == 'Bearer ' + token

        def do_GET(self):
            if not self.allowed():
                return self.answer(401, {})
            state = house.state(self.path[len('/api/states/'):]) if self.path.startswith('/api/states/') else None
            self.answer(200 if state else 404, state or {})

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
            if not self.allowed():
                return self.answer(401, {})
            ok = self.path.startswith('/api/services/') and house.service(self.path[len('/api/services/'):], data)
            self.answer(200 if ok else 404, [])
    return http.server.ThreadingHTTPServer(('127.0.0.1', HA), Handler)


# ---- the panel's screen: a small VNC client (RFC 6143), one picture kept here

class Screen:
    def __init__(self):
        self.size = None
        self.pixels = None
        self.number = 0
        self.changed = threading.Condition()
        self.sending = threading.Lock()

    def connect(self, port, patience=60):
        deadline = time.monotonic() + patience
        while True:
            try:
                self.s = socket.create_connection(('127.0.0.1', port), timeout=5)
                break
            except OSError:
                if time.monotonic() > deadline:
                    raise RuntimeError('the panel did not start its screen') from None
                time.sleep(.2)
        self.s.settimeout(None)
        self.s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.f = self.s.makefile('rb')
        version = self.f.read(12)
        if version == b'RFB 003.003\n':
            self.s.sendall(version)
            if struct.unpack('>I', self.f.read(4))[0] != 1:
                raise RuntimeError('the panel\'s screen asks for a password')
        else:
            self.s.sendall(b'RFB 003.008\n')
            kinds = self.f.read(self.f.read(1)[0])
            if 1 not in kinds:
                raise RuntimeError('the panel\'s screen asks for a password')
            self.s.sendall(b'\x01')
            self.f.read(4)
        self.s.sendall(b'\x01')
        w, h = struct.unpack('>HH', self.f.read(4))
        self.f.read(16)
        self.f.read(struct.unpack('>I', self.f.read(4))[0])
        self.size, self.pixels = (w, h), bytearray(w * h * 4)
        # 32 bits a pixel, red first in memory; then only the plain encoding.
        self.s.sendall(struct.pack('>B3xBBBBHHHBBB3x', 0, 32, 24, 0, 1, 255, 255, 255, 0, 8, 16))
        self.s.sendall(struct.pack('>BxHi', 2, 1, 0))
        self.ask(False)
        threading.Thread(target=self.follow, daemon=True).start()

    def ask(self, incremental=True):
        with self.sending:
            self.s.sendall(struct.pack('>BBHHHH', 3, incremental, 0, 0, *self.size))

    def follow(self):
        width = self.size[0]
        while True:
            kind = self.f.read(1)
            if not kind:
                with self.changed:
                    self.pixels = None
                    self.changed.notify_all()
                return
            if kind == b'\x00':
                count = struct.unpack('>xH', self.f.read(3))[0]
                for _ in range(count):
                    x, y, w, h, _encoding = struct.unpack('>HHHHi', self.f.read(12))
                    data = self.f.read(w * h * 4)
                    with self.changed:
                        for row in range(h):
                            at = ((y + row) * width + x) * 4
                            self.pixels[at:at + w * 4] = data[row * w * 4:(row + 1) * w * 4]
                with self.changed:
                    self.number += 1
                    self.changed.notify_all()
                self.ask()
            elif kind == b'\x01':
                self.f.read(struct.unpack('>x2xH', self.f.read(5))[0] * 6)
            elif kind == b'\x03':
                self.f.read(struct.unpack('>3xI', self.f.read(7))[0])

    def touch(self, x, y, down):
        x, y = (max(0, min(int(v), most - 1)) for v, most in zip((x, y), self.size))
        with self.sending:
            self.s.sendall(struct.pack('>BBHH', 5, 1 if down else 0, x, y))

    def picture(self, after=-1, wait=0.0):
        """(number, PNG) of the first picture later than `after`, or None if none comes in time."""
        with self.changed:
            self.changed.wait_for(lambda: self.number > after or self.pixels is None, wait)
            if self.pixels is None or self.number <= after:
                return None
            number, raw = self.number, bytes(self.pixels)
        w, h = self.size
        rgb = bytearray(w * h * 3)
        for channel in range(3):
            rgb[channel::3] = raw[channel::4]
        rows = b''.join(b'\x00' + rgb[r * w * 3:(r + 1) * w * 3] for r in range(h))

        def chunk(kind, data):
            return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
        return number, (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
                        + chunk(b'IDAT', zlib.compress(rows, 1)) + chunk(b'IEND', b''))


# ---- the page

def page(screen, house):
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, *a):
            pass

        def answer(self, status, kind, body, **headers):
            self.send_response(status)
            self.send_header('Content-Type', kind)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            for name, value in headers.items():
                self.send_header(name.replace('_', '-'), str(value))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path, _, query = self.path.partition('?')
            if path == '/':
                self.answer(200, 'text/html; charset=utf-8', (HERE / 'page.html').read_bytes())
            elif path == '/screen':
                found = screen.picture(int(query) if query.lstrip('-').isdigit() else -1, 10)
                if found:
                    self.answer(200, 'image/png', found[1], X_Number=found[0])
                else:
                    self.answer(204, 'text/plain', b'')
            elif path == '/house':
                self.answer(200, 'application/json', json.dumps(house.shown()).encode())
            else:
                self.answer(404, 'text/plain', b'')

        def do_POST(self):
            # A page elsewhere cannot send this header, so it cannot touch the screen or the house.
            if self.headers.get('X-Tryout') != '1':
                return self.answer(403, 'text/plain', b'')
            said = json.loads(self.rfile.read(min(int(self.headers.get('Content-Length', 0)), 65536)) or b'{}')
            if self.path == '/touch':
                for x, y, down in said['points']:
                    screen.touch(x, y, down)
            elif self.path == '/switch':
                house.by_hand(said['id'])
            self.answer(204, 'text/plain', b'')
    return http.server.ThreadingHTTPServer(('0.0.0.0', PAGE), Handler)


# ---- starting it all

def build():
    binary = BUILD / 'out/rupert-surface'
    say('Building the panel\'s program (some minutes the first time)...')
    log = BUILD / 'build.log'
    with log.open('w') as out:
        for command in (['cmake', '-S', str(SRC / 'runtime'), '-B', str(BUILD / 'out'), '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_TESTING=OFF'],
                        ['cmake', '--build', str(BUILD / 'out'), '--target', 'rupert-surface']):
            if subprocess.run(command, stdout=out, stderr=subprocess.STDOUT).returncode:
                say(log.read_text()[-3000:])
                raise SystemExit('the panel\'s program did not build')
    return binary


def surface_of(binary):
    """The layout of many lights: under its own name once the layouts have theirs."""
    packs = subprocess.run([binary, '--surfaces'], capture_output=True, text=True, check=True, env={**os.environ, 'QT_QPA_PLATFORM': 'offscreen'}).stdout.split()
    return next(p for p in ('manylights', 'kitchen') if p in packs)


def owner_only(path, text):
    path.touch(mode=0o600)
    path.write_text(text)
    return path


def room_files(described, token):
    """The room as a Pi would have it, by the same tool."""
    owner_only(WORK / 'ha-token', token)
    (WORK / 'room-description.json').write_text(json.dumps(described))
    run = subprocess.run([sys.executable, '-B', str(SRC / 'gateway/make_room_stage.py'), str(WORK / 'room-description.json'),
                          '--token', str(WORK / 'ha-token'), '--out', str(WORK / 'room'), '--check'], capture_output=True, text=True)
    if run.returncode:
        raise SystemExit('house.json: ' + run.stderr.strip())
    return WORK / 'room'


def start():
    described = json.loads((HERE / 'house.json').read_text())
    WORK.mkdir(mode=0o700)
    zone = Path('/usr/share/zoneinfo') / os.environ.get('TZ', 'UTC')
    if zone.is_file() and not Path('/etc/localtime').exists():      # Qt reads the zone here
        Path('/etc/localtime').symlink_to(zone)
    binary = build()
    ha_token, panel_token = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    house = House(described['house'])
    threading.Thread(target=home_assistant(house, ha_token).serve_forever, daemon=True).start()
    room = room_files(described['room'], ha_token)
    word, tablet = described['room']['room'], described['room']['tablet']
    owner_only(room / 'devices.json', json.dumps({tablet: panel_token}))
    Path(f'/var/lib/rupert-gateway-{word}-cache').mkdir(mode=0o700, parents=True)
    subprocess.run([sys.executable, '-B', str(SRC / 'gateway/renew_certificate.py'), '--base', str(WORK / 'pki'), '--name', NAME, '--group', 'root', '--initialize'], check=True)
    children = []
    logs = {name: (WORK / (name + '.log')).open('w') for name in ('gateway', 'panel')}
    children.append(subprocess.Popen([sys.executable, '-B', '-u', str(SRC / 'gateway/server.py'), '--credentials', str(room / 'devices.json'),
                                      '--interface', str(room / 'interface.json'), '--cert', str(WORK / 'pki/current/server.pem'),
                                      '--key', str(WORK / 'pki/current/server.key'), '--bind', '127.0.0.1', '--port', str(GATEWAY),
                                      '--room', str(room / 'room.json')], stdout=logs['gateway'], stderr=subprocess.STDOUT))
    client = owner_only(WORK / 'client.json', json.dumps({'host': '127.0.0.1', 'port': GATEWAY, 'server_name': NAME,
                                                          'ca_file': str(WORK / 'pki/ca.pem'), 'device_id': tablet, 'token': panel_token}))
    features = ['--room-lights'] + (['--tv'] if 'tv' in described['room'] else [])
    children.append(subprocess.Popen([str(binary), '-platform', f'vnc:size={WIDTH}x{HEIGHT}:port={VNC}:addr=127.0.0.1', '--interface', str(room / 'interface.json'),
                                      '--cache', str(WORK / 'display.json'), '--transport-config', str(client), '--surface', surface_of(binary), *features],
                                     stdout=logs['panel'], stderr=subprocess.STDOUT, env={**os.environ, 'QT_QUICK_BACKEND': 'software', 'QT_SCALE_FACTOR': '2', 'XDG_RUNTIME_DIR': str(WORK)}))
    screen = Screen()
    screen.connect(VNC)
    return house, screen, children


def trouble(children):
    for name, child in zip(('gateway', 'panel'), children):
        if child.poll() is not None:
            say(f'the {name} stopped:\n' + (WORK / (name + '.log')).read_text()[-3000:])
            return True
    return False


def self_test(house, screen, children):
    """The screen is drawn, and touches on it reach the pretend house."""
    deadline = time.monotonic() + 40
    before = house.shown()
    say(f'screen {screen.size[0]} x {screen.size[1]}')
    if screen.size != (WIDTH, HEIGHT):
        return 1
    # Wherever the layout has its lights: taps down the middle and the sides until something is asked.
    spots = [(x, y) for y in range(120, HEIGHT - 60, 70) for x in (200, 600, 400)]
    time.sleep(6)
    while time.monotonic() < deadline and not trouble(children):
        for x, y in spots:
            screen.touch(x, y, True)
            time.sleep(.06)
            screen.touch(x, y, False)
            time.sleep(.25)
            asked = house.shown()['asked']
            if asked:
                time.sleep(2)
                after = house.shown()
                say(f'a touch at {x},{y} reached the house: {asked[0]["service"]} on {asked[0]["what"]}')
                if os.environ.get('RUPERT_TRYOUT_PICTURE'):
                    Path(os.environ['RUPERT_TRYOUT_PICTURE']).write_bytes(screen.picture()[1])
                return 0 if after['things'] != before['things'] or 'KEY' in str(asked) else 1
    say('no touch reached the house')
    for name in ('gateway', 'panel'):
        say((WORK / (name + '.log')).read_text()[-2000:])
    return 1


def main():
    signal.signal(signal.SIGTERM, lambda *a: sys.exit(0))
    house, screen, children = start()
    try:
        if os.environ.get('RUPERT_TRYOUT_TEST'):
            return self_test(house, screen, children)
        threading.Thread(target=page(screen, house).serve_forever, daemon=True).start()
        say(f'\nOpen http://localhost:{os.environ.get("RUPERT_TRYOUT_PORT", PAGE)} in a browser on this computer. Ctrl-C stops it.')
        while not trouble(children):
            time.sleep(1)
        return 1
    except KeyboardInterrupt:
        return 0
    finally:
        for child in children:
            child.terminate()


if __name__ == '__main__':
    sys.exit(main())
