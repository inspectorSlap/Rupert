#!/usr/bin/env python3
"""The kiosk page's way to the house's lights, on the kiosk's own computer.

The page can't hold a key, and a page can't speak the house's protocol. This holds the key, keeps one connection to the
room's gateway (TLS, the house's own certificate), and answers the page on this computer only. It knows one room: which
lights and scenes there are, and who may use them, is the gateway's to say.

    house-lights.py serve CONFIG    run (house-lights.service)
    house-lights.py check CONFIG    connect once, say what the room has, send nothing to a light

CONFIG: {"host", "port", "server_name", "ca" (a file beside it), "device_id", "token", "origin"}. house-lights.sh writes it.

GET /lights?after=N waits up to 20 seconds for something newer than N. POST /lights takes one request at a time and answers
with what happened. Nothing is ever sent twice, kept for later, or sent again after a lost connection.
"""
import asyncio
import json
import os
import re
import ssl
import sys
import time
import uuid
from http import HTTPStatus

PORT = 4917                     # the page asks this one: kiosk/src/store/houseLights.ts
LINE_MOST, BODY_MOST = 65536, 1024
QUIET = 20                      # seconds without a word from the gateway: the connection is gone
RESULT_WITHIN = 35              # the gateway answers in about 16; after this nobody knows
WAIT = 20                       # how long a page's question waits for news
WAITING_MOST = 8
CAN = ['light-state-v1', 'light-group-v1', 'light-room-v1', 'scene-save-v1']
ANSWERS = {'state-confirmed': 'done', 'saved': 'done', 'undone': 'done', 'refused': 'refused', 'failed': 'failed'}


def say(event, **more):
    print(json.dumps({'event': event, **more}), flush=True)


class House:
    """The room as the gateway last told it, and the one request that may be under way."""

    def __init__(self, config):
        self.config = config
        self.version = 0
        self.news = asyncio.Event()
        self.started = time.monotonic()
        self.writer = None
        self.asked = None           # (event id, future) of the request under way
        self.forget()

    # ---- what the page is told -----------------------------------------------------------------
    def forget(self):
        self.frames = {}

    def changed(self):
        self.version += 1
        self.news.set()
        self.news = asyncio.Event()

    def room(self):
        """What the page draws. Until the gateway has spoken there are no lights to show, never an old picture."""
        rows = self.frames.get('light_groups', {}).get('groups') or [None]
        group, bulbs = rows[0], self.frames.get('lighting', {}).get('lights', [])
        held = {s['id']: s for r in self.frames.get('scene_saves', {}).get('rooms', []) for s in r['scenes']}
        return {
            'version': self.version,
            'connected': self.writer is not None and group is not None,
            'room': None if group is None else {
                'available': group['available'], 'on': group['any_on'], 'level': group['level'], 'mixed': group['mixed'],
                'tone': group['tone'], 'tones': group['tones']},
            'bulbs': [{k: b[k] for k in ('id', 'label', 'available', 'on')} for b in bulbs],
            'scenes': [{'id': s['id'], 'available': s['available'], 'active': s['active'],
                        'canSave': s['id'] in held and not held[s['id']]['fixed'], 'canUndo': s['id'] in held and held[s['id']]['undo']}
                       for s in self.frames.get('light_groups', {}).get('scenes', [])]}

    async def after(self, version):
        news = self.news
        if version == self.version:
            try:
                await asyncio.wait_for(news.wait(), WAIT)
            except asyncio.TimeoutError:
                pass
        return self.room()

    # ---- one request ---------------------------------------------------------------------------
    def message(self, want):
        """The page's request in the gateway's words, or None. Only what the gateway listed can be named."""
        room = self.room()          # connected: ask() has looked
        kind = want.get('do') if isinstance(want, dict) else None
        ident = str(uuid.uuid4())
        group = lambda k, v: {'v': 1, 'type': 'light_set', 'event_id': ident, 'group': self.frames['light_groups']['groups'][0]['id'], 'kind': k, 'value': v}
        if kind == 'power' and set(want) == {'do', 'on'} and type(want['on']) is bool:
            return group('power', want['on'])
        if kind == 'power' and set(want) == {'do', 'on', 'bulb'} and type(want['on']) is bool and want['bulb'] in [b['id'] for b in room['bulbs']]:
            return {'v': 1, 'type': 'interaction', 'event_id': ident, 'control': want['bulb'], 'value': want['on']}
        if kind == 'level' and set(want) == {'do', 'level'} and type(want['level']) is int and 1 <= want['level'] <= 100:
            return group('level', want['level'])
        if kind == 'tone' and set(want) == {'do', 'tone'} and want['tone'] in room['room']['tones']:
            return group('tone', want['tone'])
        if kind in ('scene', 'save', 'undo') and set(want) == {'do', 'scene'}:
            scene = next((s for s in room['scenes'] if s['id'] == want['scene']), None)
            if scene is None or kind == 'save' and not scene['canSave'] or kind == 'undo' and not scene['canUndo']:
                return None
            if kind == 'scene':
                return group('scene', scene['id'])
            return {'v': 1, 'type': 'scene_save', 'event_id': ident, 'room': 'room', 'scene': scene['id'], 'kind': kind}
        return None

    async def ask(self, want):
        """done, not-sent (no bulb was there to take it), refused, failed, unknown (sent, and nobody can say), busy, offline
        or invalid. A request is written once, on the connection there is now, or not at all."""
        if not self.room()['connected']:
            return 'offline'
        if self.asked is not None:
            return 'busy'
        message = self.message(want)
        if message is None:
            return 'invalid'
        answer = asyncio.get_running_loop().create_future()
        self.asked = (message['event_id'], answer)
        try:
            await self.send(message)
            result = await asyncio.wait_for(answer, RESULT_WITHIN)
        except (asyncio.TimeoutError, OSError):
            result = 'unknown'
        finally:
            self.asked = None
        say('request', do=want['do'], result=result)
        return result

    # ---- the connection ------------------------------------------------------------------------
    async def send(self, message):
        writer = self.writer
        if writer is None:
            raise ConnectionError
        writer.write(json.dumps(message, separators=(',', ':')).encode() + b'\n')
        await asyncio.wait_for(writer.drain(), 5)

    def heard(self, frame):
        kind = frame.get('type')
        if kind in ('lighting', 'light_groups', 'scene_saves'):
            if self.frames.get(kind) != frame:
                self.frames[kind] = frame
                self.room()         # a frame this can't read ends the session here, not in the page's answer
                self.changed()
        elif kind in ('light_set_result', 'action_result', 'scene_save_result'):
            if self.asked and frame.get('event_id') == self.asked[0] and not self.asked[1].done():
                said = frame.get('execution', frame.get('outcome'))
                self.asked[1].set_result(ANSWERS.get(said, said if said == 'not-sent' else 'unknown'))

    async def alive(self):
        """The gateway ends a session it hears nothing from in 20 seconds."""
        while True:
            await self.send({'v': 1, 'type': 'health', 'runtime_uptime_s': int(time.monotonic() - self.started),
                             'pending_events': int(self.asked is not None), 'mem_available_kib': None, 'battery_percent': None})
            await self.send({'v': 1, 'type': 'ping'})
            await asyncio.sleep(8)

    async def session(self, ready=None):
        c = self.config
        context = ssl.create_default_context(cafile=c['ca'])
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        reader, writer = await asyncio.wait_for(asyncio.open_connection(c['host'], c['port'], ssl=context, server_hostname=c['server_name'], limit=LINE_MOST), 10)
        pulse = None
        try:
            self.writer = writer
            await self.send({'v': 1, 'type': 'hello', 'device_id': c['device_id'], 'token': c['token']})
            while True:
                line = await asyncio.wait_for(reader.readline(), QUIET)
                if not line:
                    raise ConnectionError('closed')
                frame = json.loads(line)
                if pulse is None:
                    if frame.get('type') != 'snapshot':
                        raise ValueError('no snapshot')
                    await self.send({'v': 1, 'type': 'capabilities', 'runtime': 'rupert-surface/0.1-dev', 'schema_versions': [1], 'controls': ['toggle'], 'actions': CAN})
                    pulse = asyncio.create_task(self.alive())
                    say('connected')
                self.heard(frame)
                if ready is not None and ready():
                    return
        finally:
            if pulse is not None:
                pulse.cancel()
            self.writer = None
            self.forget()
            if self.asked and not self.asked[1].done():
                self.asked[1].set_result('unknown')
            self.changed()
            writer.close()

    async def stay(self):
        pause = 1
        while True:
            began = time.monotonic()
            try:
                await self.session()
            except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError, asyncio.TimeoutError) as error:
                say('disconnected', reason=type(error).__name__)
            pause = 1 if time.monotonic() - began > 60 else min(pause * 2, 30)
            await asyncio.sleep(pause)


class Page:
    """HTTP for one page on this computer. Another site's page, or a name that only points here, gets nothing."""

    def __init__(self, house, origin, port):
        self.house, self.origin, self.hosts = house, origin, ('127.0.0.1:%d' % port, 'localhost:%d' % port)
        self.waiting = 0

    async def serve(self, reader, writer):
        try:
            status, body = await self.answer(reader)
            head = ['HTTP/1.1 %d %s' % (status, HTTPStatus(status).phrase), 'Access-Control-Allow-Origin: ' + self.origin, 'Vary: Origin',
                    'Access-Control-Allow-Methods: GET, POST', 'Access-Control-Allow-Headers: content-type', 'Access-Control-Max-Age: 600',
                    'Cache-Control: no-store', 'Content-Type: application/json', 'Content-Length: %d' % len(body), 'Connection: close']
            writer.write('\r\n'.join(head).encode() + b'\r\n\r\n' + body)
            await writer.drain()
        except (OSError, ValueError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            pass
        finally:
            writer.close()

    async def answer(self, reader):
        head = (await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)).decode('latin-1').split('\r\n')
        method, path, _ = head[0].split(' ', 2)
        fields = {k.strip().lower(): v.strip() for k, _, v in (line.partition(':') for line in head[1:] if line)}
        if fields.get('host') not in self.hosts or fields.get('origin') != self.origin:
            return 403, b'{}'
        path, _, query = path.partition('?')
        if path != '/lights':
            return 404, b'{}'
        if method == 'OPTIONS':
            return 204, b''
        if method == 'GET':
            asked = re.fullmatch(r'after=(\d{1,15})', query)
            if self.waiting >= WAITING_MOST:
                return 503, b'{}'
            self.waiting += 1
            try:
                return 200, json.dumps(await self.house.after(int(asked[1]) if asked else -1)).encode()
            finally:
                self.waiting -= 1
        if method != 'POST':
            return 405, b'{}'
        length = fields.get('content-length', '')
        if fields.get('content-type', '').split(';')[0] != 'application/json' or not re.fullmatch(r'\d{1,4}', length) or int(length) > BODY_MOST:
            return 400, b'{}'
        try:
            want = json.loads(await asyncio.wait_for(reader.readexactly(int(length)), 5))
        except ValueError:
            return 400, b'{}'
        return 200, json.dumps({'result': await self.house.ask(want)}).encode()


def load(path):
    with open(path) as f:
        c = json.load(f)
    if not isinstance(c, dict) or set(c) != {'host', 'port', 'server_name', 'ca', 'device_id', 'token', 'origin'}:
        raise ValueError('the settings are {host, port, server_name, ca, device_id, token, origin}')
    if not (isinstance(c['port'], int) and 0 < c['port'] < 65536 and re.fullmatch(r'[a-z][a-z0-9_-]{0,63}', c['device_id'])
            and re.fullmatch(r'[A-Za-z0-9_-]{43,128}', c['token']) and re.fullmatch(r'https?://[A-Za-z0-9.-]+(:\d+)?', c['origin'])):
        raise ValueError('a setting is not what it should be')
    if '/' in c['ca']:
        raise ValueError('ca is a file beside the settings')
    return {**c, 'ca': os.path.join(os.path.dirname(os.path.abspath(path)), c['ca'])}


async def serve(config, port=PORT):
    house = House(config)
    server = await asyncio.start_server(Page(house, config['origin'], port).serve, '127.0.0.1', port, limit=8192)
    say('listening', port=port)
    async with server:
        await house.stay()


async def check(config):
    house = House(config)
    told = {}

    def ready():
        told.update(house.room())
        return told['room'] is not None and bool(told['bulbs']) and (not told['scenes'] or 'scene_saves' in house.frames)
    try:
        await asyncio.wait_for(house.session(ready), 20)
    except (OSError, ValueError, asyncio.TimeoutError) as error:
        print('NOT CONNECTED: %s' % type(error).__name__)
        return 1
    there = sum(b['available'] for b in told['bulbs'])
    print('CONNECTED: %d bulbs, %d there now; scenes: %s' % (len(told['bulbs']), there, ', '.join(s['id'] for s in told['scenes']) or 'none'))
    return 0


def main(argv):
    if len(argv) != 3 or argv[1] not in ('serve', 'check'):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        config = load(argv[2])
    except (OSError, ValueError, KeyError, TypeError) as error:
        print('refused: %s' % (error if type(error) is ValueError else type(error).__name__), file=sys.stderr)
        return 1
    return asyncio.run(check(config) if argv[1] == 'check' else serve(config)) or 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:
        pass
