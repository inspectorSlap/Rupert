"""house-lights.py against a pretend house gateway: real TLS, invented lights. `python3 -m unittest` here."""
import asyncio
import importlib.util
import json
import os
import ssl
import subprocess
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('house_lights', Path(__file__).with_name('house-lights.py'))
hl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hl)
hl.say = lambda *a, **k: None
ORIGIN = 'https://otto.example.invalid'


class Gateway:
    """What the house's gateway says and takes, as far as the helper uses it. `mode` is how it answers a request."""

    def __init__(self):
        self.mode, self.took, self.sessions, self.writer, self.key = 'state-confirmed', [], 0, None, 't' * 43

    def tell(self, frame):
        self.writer.write(json.dumps({'v': 1, **frame}).encode() + b'\n')

    def lights(self, on=True, level=60, available=True):
        self.tell({'type': 'lighting', 'lights': [{'id': 'den_left', 'label': 'Left', 'available': available, 'on': on if available else None},
                                                  {'id': 'den_right', 'label': 'Right', 'available': available, 'on': on if available else None}]})
        self.tell({'type': 'light_groups', 'groups': [{'id': 'den', 'available': available, 'dimmable': True, 'any_on': on and available, 'level': level if on and available else None,
                                                       'mixed': False, 'tone': 'warm' if on and available else None, 'tones': ['candle', 'warm', 'blue'], 'switchable': available, 'all_on': on and available}],
                   'scenes': [{'id': 'homework', 'available': available, 'active': False}, {'id': 'all_off', 'available': available, 'active': not on}]})

    async def serve(self, reader, writer):
        self.sessions += 1
        hello = json.loads(await reader.readline())
        if hello != {'v': 1, 'type': 'hello', 'device_id': 'otto-kiosk', 'token': self.key}:
            writer.close()
            return
        self.writer = writer
        self.tell({'type': 'snapshot', 'interface': {}})
        async for line in reader:
            said = json.loads(line)
            if said['type'] == 'capabilities':
                self.lights()
                self.tell({'type': 'scene_saves', 'rooms': [{'id': 'room', 'scenes': [
                    {'id': 'homework', 'fixed': False, 'undo': False, 'lights': []}, {'id': 'all_off', 'fixed': True, 'undo': False, 'lights': []}]}]})
            elif said['type'] == 'ping':
                self.tell({'type': 'pong'})
            elif said['type'] != 'health':
                self.took.append(said)
                self.tell({'type': 'ack', 'event_id': said['event_id'], 'outcome': 'received', 'execution': 'pending'})
                if self.mode == 'gone':
                    writer.close()
                    return
                result = {'light_set': 'light_set_result', 'interaction': 'action_result', 'scene_save': 'scene_save_result'}[said['type']]
                if self.mode != 'silent':
                    self.tell({'type': result, 'event_id': said['event_id'], 'outcome' if result == 'scene_save_result' else 'execution': self.mode})


class HouseLights(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.d = Path(cls.tmp.name)
        for name in ('house', 'stranger'):
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=' + name, '-addext', 'subjectAltName=DNS:the-house',
                            '-keyout', cls.d / (name + '.key'), '-out', cls.d / (name + '.pem')], check=True, capture_output=True)

    async def asyncSetUp(self):
        self.gateway = Gateway()
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(self.d / 'house.pem', self.d / 'house.key')
        self.server = await asyncio.start_server(self.gateway.serve, '127.0.0.1', 0, ssl=context)
        self.addAsyncCleanup(self.stop, self.server)
        self.config = {'host': '127.0.0.1', 'port': self.server.sockets[0].getsockname()[1], 'server_name': 'the-house', 'ca': str(self.d / 'house.pem'),
                       'device_id': 'otto-kiosk', 'token': 't' * 43, 'origin': ORIGIN}

    async def stop(self, server):
        server.close()

    async def house(self, **changed):
        house = hl.House({**self.config, **changed})
        task = asyncio.create_task(house.stay())
        self.addAsyncCleanup(self.end, task)
        return house

    async def end(self, task):
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def until(self, true):
        for _ in range(300):
            if true():
                return
            await asyncio.sleep(0.01)
        self.fail('it never came')

    async def ready(self, **changed):
        house = await self.house(**changed)
        await self.until(lambda: house.room()['connected'] and house.room()['scenes'][0]['canSave'])
        return house

    async def page(self, house):
        server = await asyncio.start_server(lambda r, w: page.serve(r, w), '127.0.0.1', 0)
        self.addAsyncCleanup(self.stop, server)
        port = server.sockets[0].getsockname()[1]
        page = hl.Page(house, ORIGIN, port)

        async def call(method='GET', path='/lights', body=None, **headers):
            reader, writer = await asyncio.open_connection('127.0.0.1', port)
            data = b'' if body is None else body if isinstance(body, bytes) else json.dumps(body).encode()
            fields = {'Host': '127.0.0.1:%d' % port, 'Origin': ORIGIN, **({'Content-Type': 'application/json', 'Content-Length': len(data)} if data else {}),
                      **{k.replace('_', '-'): v for k, v in headers.items()}}
            writer.write(('%s %s HTTP/1.1\r\n' % (method, path) + ''.join('%s: %s\r\n' % i for i in fields.items() if i[1] is not None) + '\r\n').encode() + data)
            head, _, said = (await asyncio.wait_for(reader.read(), 5)).partition(b'\r\n\r\n')
            writer.close()
            return int(head.split()[1]), head.decode(), json.loads(said) if said else None
        return call

    async def test_the_room_as_the_house_tells_it(self):
        house = await self.ready()
        room = house.room()
        self.assertEqual(room['room'], {'available': True, 'on': True, 'level': 60, 'mixed': False, 'tone': 'warm', 'tones': ['candle', 'warm', 'blue']})
        self.assertEqual([b['label'] for b in room['bulbs']], ['Left', 'Right'])
        self.assertEqual(room['scenes'], [{'id': 'homework', 'available': True, 'active': False, 'canSave': True, 'canUndo': False},
                                          {'id': 'all_off', 'available': True, 'active': False, 'canSave': False, 'canUndo': False}])
        # Switched off at the wall: said as that, and there again by itself.
        self.gateway.lights(available=False)
        await self.until(lambda: not house.room()['bulbs'][0]['available'])
        self.assertFalse(house.room()['room']['available'])
        self.assertTrue(house.room()['connected'])
        self.gateway.lights()
        await self.until(lambda: house.room()['room']['available'])

    async def test_each_request_goes_once_in_the_houses_words(self):
        house = await self.ready()
        for want, sent in (({'do': 'power', 'on': False}, {'type': 'light_set', 'group': 'den', 'kind': 'power', 'value': False}),
                           ({'do': 'power', 'on': True, 'bulb': 'den_left'}, {'type': 'interaction', 'control': 'den_left', 'value': True}),
                           ({'do': 'level', 'level': 35}, {'type': 'light_set', 'group': 'den', 'kind': 'level', 'value': 35}),
                           ({'do': 'tone', 'tone': 'blue'}, {'type': 'light_set', 'group': 'den', 'kind': 'tone', 'value': 'blue'}),
                           ({'do': 'scene', 'scene': 'all_off'}, {'type': 'light_set', 'group': 'den', 'kind': 'scene', 'value': 'all_off'})):
            self.assertEqual(await house.ask(want), 'done', want)
            got = self.gateway.took.pop()
            self.assertEqual({k: v for k, v in got.items() if k not in ('v', 'event_id')}, sent)
        self.gateway.mode = 'saved'
        self.assertEqual(await house.ask({'do': 'save', 'scene': 'homework'}), 'done')
        self.assertEqual(self.gateway.took.pop()['kind'], 'save')
        self.assertEqual(self.gateway.took, [])

    async def test_nothing_the_house_did_not_list(self):
        house = await self.ready()
        for want in ({'do': 'level', 'level': 0}, {'do': 'level', 'level': 101}, {'do': 'level', 'level': True}, {'do': 'level', 'level': 50, 'group': 'bedroom'},
                     {'do': 'power', 'on': 1}, {'do': 'power', 'on': True, 'bulb': 'bed_left'}, {'do': 'tone', 'tone': 'pink'}, {'do': 'scene', 'scene': 'movie'},
                     {'do': 'save', 'scene': 'all_off'}, {'do': 'undo', 'scene': 'homework'}, {'do': 'power'}, {}, [], None, 'power'):
            self.assertEqual(await house.ask(want), 'invalid', want)
        self.assertEqual(self.gateway.took, [])

    async def test_what_the_house_said_is_what_the_page_hears(self):
        house = await self.ready()
        for mode, heard in (('unknown', 'unknown'), ('not-sent', 'not-sent'), ('something-new', 'unknown')):
            self.gateway.mode = mode
            self.assertEqual(await house.ask({'do': 'power', 'on': True}), heard)
        for mode in ('refused', 'failed'):
            self.gateway.mode = mode
            self.assertEqual(await house.ask({'do': 'save', 'scene': 'homework'}), mode)

    async def test_one_at_a_time(self):
        house = await self.ready()
        self.gateway.mode = 'silent'
        first = asyncio.create_task(house.ask({'do': 'power', 'on': False}))
        await self.until(lambda: self.gateway.took)
        self.assertEqual(await house.ask({'do': 'power', 'on': True}), 'busy')
        self.gateway.tell({'type': 'light_set_result', 'event_id': self.gateway.took[0]['event_id'], 'execution': 'state-confirmed'})
        self.assertEqual(await first, 'done')
        self.assertEqual(len(self.gateway.took), 1)

    async def test_a_lost_connection_is_never_made_up_for(self):
        house = await self.ready()
        self.gateway.mode = 'gone'
        self.assertEqual(await house.ask({'do': 'power', 'on': False}), 'unknown')
        self.assertEqual((house.room()['connected'], house.room()['bulbs'], house.room()['scenes']), (False, [], []))
        self.assertEqual(await house.ask({'do': 'power', 'on': False}), 'offline')
        await self.until(lambda: house.room()['connected'])
        self.assertEqual((self.gateway.sessions, len(self.gateway.took)), (2, 1))

    async def test_only_the_house_with_the_houses_certificate(self):
        asyncio.get_running_loop().set_exception_handler(lambda *a: None)      # the pretend house complains; that's the point
        for changed in ({'ca': str(self.d / 'stranger.pem')}, {'server_name': 'another-house'}):
            house = await self.house(**changed)
            await asyncio.sleep(0.3)
            self.assertFalse(house.room()['connected'])
        self.assertEqual(self.gateway.sessions, 0)

    async def test_the_page_and_no_other(self):
        house = await self.ready()
        call = await self.page(house)
        status, head, said = await call()
        self.assertEqual((status, said['connected']), (200, True))
        self.assertIn('Access-Control-Allow-Origin: ' + ORIGIN, head)
        self.assertEqual((await call('OPTIONS'))[0], 204)
        self.assertEqual((await call('POST', body={'do': 'power', 'on': False}))[::2], (200, {'result': 'done'}))
        for refused in ({'Origin': 'https://elsewhere.example'}, {'Origin': None}, {'Host': 'otto.example.invalid'}):
            for method, body in (('GET', None), ('OPTIONS', None), ('POST', {'do': 'power', 'on': True})):
                self.assertEqual((await call(method, body=body, **refused))[0], 403)
        self.assertEqual((await call(path='/etc/otto'))[0], 404)
        self.assertEqual((await call('PUT', body={}))[0], 405)
        self.assertEqual((await call('POST', body={'do': 'power', 'on': True}, Content_Type='text/plain'))[0], 400)
        self.assertEqual((await call('POST', body=b'{"do"'))[0], 400)
        self.assertEqual((await call('POST', body=b'x' * 2000))[0], 400)
        self.assertEqual(len(self.gateway.took), 1)

    async def test_news_wakes_a_waiting_page(self):
        house = await self.ready()
        call = await self.page(house)
        waiting = asyncio.create_task(call(path='/lights?after=%d' % house.version))
        await asyncio.sleep(0.1)
        self.assertFalse(waiting.done())
        self.gateway.lights(level=20)
        self.assertEqual((await waiting)[2]['room']['level'], 20)

    async def test_the_settings_file(self):
        good = {**self.config, 'ca': 'house.pem'}
        path = self.d / 'settings.json'
        path.write_text(json.dumps(good))
        self.assertEqual(hl.load(path)['ca'], str(self.d / 'house.pem'))
        for bad in ({'token': 'short'}, {'origin': '*'}, {'ca': '../house.pem'}, {'port': '1'}, {'more': 1}):
            path.write_text(json.dumps({**good, **bad}))
            with self.assertRaises(ValueError):
                hl.load(path)

    async def test_setting_it_up_and_taking_it_away(self):
        """house-lights.sh on a pretend computer: its folders under OTTO_ROOT, and a systemctl that only writes down what it is told."""
        root = self.d / 'computer'
        for d in ('etc/otto', 'bin'):
            (root / d).mkdir(parents=True)
        (root / 'etc/otto/kiosk.env').write_text('OTTO_URL=%s/home?x=1\n' % ORIGIN)
        (root / 'bin/systemctl').write_text('#!/bin/sh\necho "$*" >> "$OTTO_ROOT/told"\n[ "$1" != is-active ]\n')
        (root / 'bin/systemctl').chmod(0o755)
        here = Path(__file__).resolve().parent

        async def run(*args):
            env = {**os.environ, 'OTTO_ROOT': str(root), 'PATH': '%s:%s' % (root / 'bin', os.environ['PATH'])}
            p = await asyncio.create_subprocess_exec('bash', str(here / 'house-lights.sh'), *args, env=env, stdout=-1, stderr=-2, stdin=-3)
            said = (await asyncio.wait_for(p.communicate(), 40))[0].decode()
            return p.returncode, said
        files = lambda: sorted(str(f.relative_to(root)) for f in root.rglob('*') if f.is_file() and f.parent.name != 'bin' and f.name not in ('told', 'kiosk.env'))
        self.assertNotEqual((await run('on'))[0], 0)
        pair = ('pair', '127.0.0.1', str(self.config['port']), 'the-house', 'otto-kiosk', str(self.d / 'house.pem'))
        self.assertNotEqual((await run(*pair[:-1], str(self.d / 'house.key')))[0], 0, 'took a private key for the certificate')
        self.assertEqual(files(), [])
        code, said = await run(*pair)
        self.assertEqual(code, 0, said)
        settings = root / 'etc/otto/house-lights/settings.json'
        key = json.loads(settings.read_text())['token']
        self.assertNotIn(key, said)
        self.assertEqual((settings.stat().st_mode & 0o777, settings.parent.stat().st_mode & 0o777), (0o600, 0o700))
        self.assertEqual(await run('key'), (0, key + '\n'))
        self.assertNotEqual((await run(*pair))[0], 0, 'made a second key over the first')
        # The house doesn't know the key yet: nothing is installed.
        (root / 'told').write_text('')
        code, said = await run('on')
        self.assertNotEqual(code, 0)
        self.assertIn('NOT CONNECTED', said)
        self.assertEqual(files(), ['etc/otto/house-lights/ca.pem', 'etc/otto/house-lights/settings.json'])
        self.gateway.key = key
        code, said = await run('on')
        self.assertEqual(code, 0, said)
        self.assertIn('CONNECTED: 2 bulbs, 2 there now; scenes: homework, all_off', said)
        self.assertEqual(json.loads((root / 'etc/chromium/policies/managed/otto-house-lights.json').read_text()), {'LoopbackNetworkAllowedForUrls': [ORIGIN]})
        self.assertIn('restart house-lights.service', (root / 'told').read_text())
        self.assertEqual(self.gateway.took, [], 'something was sent to a light')
        self.assertEqual((await run('off'))[0], 0)
        self.assertEqual(files(), ['etc/otto/house-lights/ca.pem', 'etc/otto/house-lights/settings.json'])
        self.assertEqual((await run('forget'))[0], 0)
        self.assertEqual(files(), [])


if __name__ == '__main__':
    unittest.main()
