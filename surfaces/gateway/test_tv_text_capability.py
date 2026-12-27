"""The keyboard path wired into the gateway (gateway/capabilities/tv_text.py, tv-text-v1): sessions
over the real TLS transport, the TV's keyboard channel a fake Samsung TV on this machine
(test_tv_text.FakeTv). Nothing leaves this machine.

Run: python3 -m unittest test_tv_text_capability (from this directory)
"""
import asyncio, base64, contextlib, io, json, os, secrets, ssl, subprocess, sys, tempfile, unittest, uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import room  # noqa: E402
import server  # noqa: E402
import test_transport  # noqa: E402
import test_tv  # noqa: E402
import test_tv_text  # noqa: E402
import tv_text  # noqa: E402
from capabilities import tv_text as capability  # noqa: E402
from tv import Tv  # noqa: E402

A, B = 'test-tablet', 'tablet-b'
KEYS = ['light-state-v1', 'tv-key-v1']
TEXT = KEYS + ['tv-text-v1']
INTERFACE = {'version': 1, 'title': 'Keyboard', 'controls': [{'id': 'relax', 'type': 'toggle', 'label': 'Relax', 'value': False}]}


async def read(reader, timeout=5):
    line = await asyncio.wait_for(reader.readline(), timeout)
    if not line:
        raise ConnectionError('closed')
    return json.loads(line)


class Wired(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.out = contextlib.redirect_stdout(io.StringIO())
        self.log = self.out.__enter__()
        self.tokens = {A: self.token, B: secrets.token_urlsafe(32)}
        os.chmod(self.root, 0o700)
        self.samsung_context, self.fingerprint = test_tv_text.make_certificate(self.root, 'samsung')
        self.samsung = await test_tv_text.FakeTv(self.samsung_context).start()
        self.pairing = self.root / 'tv-text-pairing.json'
        tv_text.write_pairing(str(self.pairing), test_tv_text.TOKEN, self.fingerprint)
        self.keys = test_tv.FakeTv()
        self.tv = Tv({**test_tv.config(), 'allowed_devices': [A, B]}, self.keys, interval=.02, expiry=.5, confirm=(.05, .05, .05))
        await self.tv.refresh()
        self.path = tv_text.Keyboard('test_tv', '127.0.0.1', str(self.pairing), lambda owner, frame: None, port=self.samsung.port)
        self.gateway = server.Gateway(self.tokens, INTERFACE, tv=self.tv, tv_text=self.path)
        self.lane = asyncio.create_task(self.tv.run())

    async def asyncTearDown(self):
        await self.gateway.caps['tv-text'].close()
        self.lane.cancel()
        await asyncio.gather(self.lane, return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self)
        await self.samsung.stop()
        self.tv.close()
        self.out.__exit__(None, None, None)
        logged = self.log.getvalue()
        for secret in (test_tv_text.TOKEN, 'lanterns'):
            self.assertNotIn(secret, logged)

    async def session(self, ident=A, actions=TEXT):
        context = ssl.create_default_context(cafile=str(self.ca))
        r, w = await asyncio.open_connection('127.0.0.1', self.port, ssl=context, server_hostname='localhost')
        await self.gateway.write(w, {'v': 1, 'type': 'hello', 'device_id': ident, 'token': self.tokens[ident]})
        self.assertEqual((await read(r))['type'], 'snapshot')
        await self.gateway.write(w, {'v': 1, 'type': 'capabilities', 'runtime': 'rupert-surface/0.1-dev', 'schema_versions': [1],
                                     'controls': ['toggle'], 'actions': actions})
        return r, w

    async def until(self, r, kind, **fields):
        seen = []

        async def find():
            while True:
                f = await read(r)
                seen.append(f)
                if f['type'] == kind and all(f.get(k) == v for k, v in fields.items()):
                    return seen
        return await asyncio.wait_for(find(), 5)

    async def pong(self, r, w):
        """Everything up to the answer to a ping sent now."""
        await self.gateway.write(w, {'v': 1, 'type': 'ping'})
        seen = []
        while (f := await read(r)) != {'v': 1, 'type': 'pong'}:
            seen.append(f)
        return seen

    async def closed(self, r):
        async def eof():
            while await r.readline():
                pass
        await asyncio.wait_for(eof(), 5)

    @staticmethod
    def keyboard(open_=True):
        return {'v': 1, 'type': 'tv_keyboard', 'tv': 'test_tv', 'open': open_}

    @staticmethod
    def text(text=None, action='send', aid=None):
        message = {'v': 1, 'type': 'tv_text', 'action_id': aid or str(uuid.uuid4()), 'tv': 'test_tv', 'action': action}
        if text is not None:
            message['text'] = text
        return message

    async def hang_up(self, w):
        w.close()
        with contextlib.suppress(ssl.SSLError, ConnectionError):
            await w.wait_closed()

    async def test_open_send_live_replace_end_close(self):
        r, w = await self.session()
        await self.gateway.write(w, self.keyboard())
        states = [f['link'] for f in await self.until(r, 'tv_text_state', link='open') if f['type'] == 'tv_text_state']
        self.assertEqual(states, ['closed', 'connecting', 'open'])
        first, second, end = self.text('lanterns'), self.text('lanterns adrift'), self.text(action='end')
        for message in (first, second, end):
            await self.gateway.write(w, message)
            got = await self.until(r, 'tv_text_result', action_id=message['action_id'])
            self.assertEqual(got[-1]['outcome'], 'sent')
        await test_tv_text.KeyboardTests.until(self, lambda: len(self.samsung.received) == 4)
        commands = self.samsung.commands()
        self.assertEqual(commands[0]['params']['event'], 'custom.remote.textReceived')
        self.assertEqual(base64.b64decode(commands[1]['params']['Cmd']).decode(), 'lanterns')
        self.assertEqual(base64.b64decode(commands[2]['params']['Cmd']).decode(), 'lanterns adrift')
        self.assertEqual(commands[3]['params'], {'TypeOfRemote': 'SendInputEnd'})
        await self.gateway.write(w, self.keyboard(False))
        await self.until(r, 'tv_text_state', link='closed')
        # The TV keys' lane is untouched: no key was sent through Home Assistant.
        self.assertEqual(self.keys.sent, [])
        # Closed: a send now is refused, and nothing reaches the TV.
        late = self.text('after')
        await self.gateway.write(w, late)
        self.assertEqual((await self.until(r, 'tv_text_result', action_id=late['action_id']))[-1]['outcome'], 'refused')
        self.assertEqual(len(self.samsung.received), 4)
        await self.hang_up(w)

    async def test_the_tvs_own_keyboard_is_reported(self):
        r, w = await self.session()
        await self.gateway.write(w, self.keyboard())
        await self.until(r, 'tv_text_state', link='open')
        self.samsung.send({'event': 'ms.remote.imeStart'})
        await self.until(r, 'tv_text_state', link='open', field=True)
        self.samsung.send({'event': 'ms.remote.imeEnd'})
        await self.until(r, 'tv_text_state', link='open', field=False)
        await self.hang_up(w)

    async def test_the_session_ending_closes_the_tvs_connection(self):
        r, w = await self.session()
        await self.gateway.write(w, self.keyboard())
        await self.until(r, 'tv_text_state', link='open')
        await self.hang_up(w)
        await test_tv_text.KeyboardTests.until(self, lambda: self.samsung.closes == 1)
        self.assertEqual(self.keyboard_link(), 'closed')
        self.assertIsNone(self.gateway.caps['tv-text'].adapter.owner)

    def keyboard_link(self):
        return self.gateway.caps['tv-text'].adapter.link

    async def test_a_second_tablet_takes_it_over_and_the_first_is_told(self):
        ra, wa = await self.session(A)
        await self.gateway.write(wa, self.keyboard())
        await self.until(ra, 'tv_text_state', link='open')
        rb, wb = await self.session(B)
        await self.gateway.write(wb, self.keyboard())
        await self.until(ra, 'tv_text_state', link='closed')
        await self.until(rb, 'tv_text_state', link='open')
        # A's send is refused (not its keyboard); its result goes to A only.
        mine = self.text('from a')
        await self.gateway.write(wa, mine)
        self.assertEqual((await self.until(ra, 'tv_text_result', action_id=mine['action_id']))[-1]['outcome'], 'refused')
        self.assertFalse([f for f in await self.pong(rb, wb) if f['type'] == 'tv_text_result'])
        await self.hang_up(wa)
        await self.hang_up(wb)

    async def test_an_action_id_twice_another_tv_or_no_capability_ends_the_session(self):
        r, w = await self.session()
        await self.gateway.write(w, self.keyboard())
        await self.until(r, 'tv_text_state', link='open')
        message = self.text('once')
        await self.gateway.write(w, message)
        await self.until(r, 'tv_text_result', action_id=message['action_id'])
        await self.gateway.write(w, message)
        await self.closed(r)
        await self.hang_up(w)
        for bad in (dict(self.keyboard(), tv='other_tv'), dict(self.text('x'), text='two\nlines'), dict(self.keyboard(), extra=1)):
            r, w = await self.session()
            await self.gateway.write(w, bad)
            await self.closed(r)
            await self.hang_up(w)
        # A session that did not advertise tv-text-v1 may not use it, and is sent none of it.
        r, w = await self.session(actions=KEYS)
        self.assertFalse([f for f in await self.pong(r, w) if f['type'].startswith('tv_text')])
        await self.gateway.write(w, self.keyboard())
        await self.closed(r)
        await self.hang_up(w)

    async def test_a_tablet_the_tv_does_not_allow_is_refused(self):
        self.gateway.caps['tv'].adapter.devices = frozenset({B})
        r, w = await self.session(A)
        await self.gateway.write(w, self.keyboard())
        await self.closed(r)
        await self.hang_up(w)
        self.assertEqual(self.samsung.requests, [])

    async def test_nothing_is_asked_of_the_tv_until_a_keyboard_opens(self):
        r, w = await self.session()
        await self.pong(r, w)
        await asyncio.sleep(.2)
        self.assertEqual(self.samsung.requests, [])
        self.assertEqual(self.gateway.caps['tv-text'].tasks(), [])
        await self.hang_up(w)


class WithoutIt(unittest.IsolatedAsyncioTestCase):
    """A gateway without the keyboard path takes no tv-text-v1, as before it existed."""

    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.keys = test_tv.FakeTv()
        self.tv = Tv({**test_tv.config(), 'allowed_devices': [A]}, self.keys)
        self.gateway = server.Gateway({A: self.token}, INTERFACE, tv=self.tv)

    async def asyncTearDown(self):
        await test_transport.TransportTests.asyncTearDown(self)
        self.tv.close()

    async def test_a_session_that_advertises_it_is_refused(self):
        r, w = await test_transport.TransportTests.connection(self)
        await self.gateway.write(w, {'v': 1, 'type': 'capabilities', 'runtime': 'rupert-surface/0.1-dev', 'schema_versions': [1],
                                     'controls': ['toggle'], 'actions': TEXT})
        await asyncio.wait_for(r.read(), 5)
        w.close()
        self.assertFalse(server.Gateway.capabilities_context(self.gateway).get('tv'))


class Building(unittest.TestCase):
    """From the room file and --tv-text: on only with a valid private file; otherwise the gateway as before."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        os.chmod(self.home, 0o700)
        (self.home / 'state').mkdir(mode=0o700)
        self.write('devices.json', {A: 'tv-text-capability-test-token-not-a-real-secret'}, 0o600)
        self.write('tv.json', dict(test_tv.CONFIG, allowed_devices=[A]), 0o600)
        self.write('interface.json', INTERFACE)
        self.pairing = self.home / 'state' / 'tv-text-pairing.json'
        self.out = contextlib.redirect_stdout(io.StringIO())
        self.log = self.out.__enter__()

    def tearDown(self):
        self.out.__exit__(None, None, None)
        self.tmp.cleanup()

    def write(self, name, value, mode=0o644):
        path = self.home / name
        path.write_text(value if isinstance(value, str) else json.dumps(value))
        os.chmod(path, mode)
        return str(path)

    def keyboard_file(self, mode=0o600, **change):
        value = dict({'host': '192.0.2.20', 'pairing_file': str(self.pairing)}, **change)
        return self.write('tvtext.json', value, mode)

    def room(self, tv_text=True):
        tv = {'config': 'tv.json'}
        if tv_text:
            tv['tv_text'] = True
        return self.write('room.json', {'version': 1, 'room': 'den', 'state': str(self.home / 'state'), 'capabilities': {'tv': tv}})

    def build(self, *words):
        args = server.parser().parse_args(['--credentials', str(self.home / 'devices.json'), '--interface', str(self.home / 'interface.json'),
                                           '--cert', 'c', '--key', 'k'] + list(words))
        gateway, _, description = server.build(args)
        gateway.tv.close()
        return gateway, description

    def events(self):
        return [json.loads(l) for l in self.log.getvalue().splitlines() if l.startswith('{"event": "tv_text"')]

    def test_from_the_room_file(self):
        self.keyboard_file()
        gateway, description = self.build('--room', self.room())
        self.assertEqual(description['tv-text'], {'config': str(self.home / 'tvtext.json')})
        self.assertIn('tv-text', gateway.caps)
        self.assertEqual(gateway.context(A)['tv']['text'], True)
        self.assertEqual(gateway.capabilities_context(), {'doorbell': False, 'tv': {'text': True}})
        self.assertEqual(self.events(), [{'event': 'tv_text', 'state': 'on'}])
        self.assertNotIn('192.0.2.20', self.log.getvalue())

    def test_from_the_option(self):
        path = self.keyboard_file()
        gateway, description = self.build('--tv-config', str(self.home / 'tv.json'), '--tv-text', path)
        self.assertIn('tv-text', gateway.caps)

    def test_without_the_flag_or_the_file_the_gateway_is_as_before(self):
        self.keyboard_file()
        for words in (['--room', self.room(tv_text=False)], ['--tv-config', str(self.home / 'tv.json')]):
            gateway, description = self.build(*words)
            self.assertIsNone(description['tv-text'])
            self.assertNotIn('tv-text', gateway.caps)
            self.assertNotIn('text', gateway.context(A)['tv'])
            self.assertEqual(gateway.capabilities_context(), {'doorbell': False})
        os.unlink(self.home / 'tvtext.json')
        gateway, description = self.build('--room', self.room())
        self.assertNotIn('tv-text', gateway.caps)
        self.assertEqual(self.events(), [{'event': 'tv_text', 'state': 'off', 'reason': 'no keyboard file'}])

    def test_a_file_the_gateway_does_not_take_leaves_it_off(self):
        self.write('pairing-bad.json', '{"version":1}', 0o600)
        for name, (mode, change) in {'readable by others': (0o644, {}), 'an extra field': (0o600, {'port': 8002}),
                                     'not an address': (0o600, {'host': 'tv.local'}), 'a relative path': (0o600, {'pairing_file': 'pairing.json'}),
                                     'a bad pairing file': (0o600, {'pairing_file': str(self.home / 'pairing-bad.json')})}.items():
            with self.subTest(name):
                self.log.truncate(0)
                self.log.seek(0)
                self.keyboard_file(mode, **change)
                gateway, _ = self.build('--room', self.room())
                self.assertNotIn('tv-text', gateway.caps)
                self.assertEqual([e['state'] for e in self.events()], ['off'])
                self.assertNotIn('tv.local', self.log.getvalue())

    def test_an_unpaired_tv_still_has_the_path_and_is_refused_when_opened(self):
        # No pairing file yet: the path is there; opening it reports refused (pair with tv_text.py pair).
        self.keyboard_file()
        gateway, _ = self.build('--room', self.room())
        self.assertIn('tv-text', gateway.caps)
        states = []
        keyboard = gateway.caps['tv-text'].adapter
        keyboard.notify = lambda owner, frame: states.append(frame['link'])
        asyncio.run(keyboard.open('a'))
        self.assertEqual(states, ['closed', 'refused'])

    def test_the_option_needs_the_tv(self):
        path = self.keyboard_file()
        with self.assertRaisesRegex(ValueError, '--tv-text needs --tv-config'):
            self.build('--tv-text', path)
        done = subprocess.run([sys.executable, str(HERE / 'server.py'), '--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k', '--tv-text', path],
                              capture_output=True, text=True)
        self.assertEqual(done.returncode, 2)
        self.assertIn('--tv-text needs --tv-config', done.stderr)
        self.assertIn('--tv-text', subprocess.run([sys.executable, str(HERE / 'server.py'), '--help'], capture_output=True, text=True).stdout)

    def test_the_room_file_and_the_option_say_the_same(self):
        path = self.keyboard_file()
        new = room.describe(server.parser().parse_args(['--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k', '--room', self.room()]))
        old = room.describe(server.parser().parse_args(['--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k',
                                                        '--tv-config', str(self.home / 'tv.json'), '--tv-text', path]))
        self.assertEqual(new['tv-text'], old['tv-text'])
        args = server.parser().parse_args(['--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k',
                                           '--tv-config', str(self.home / 'tv.json'), '--tv-text', path])
        description, files, _, _ = room.room_file_of(args, 'den', str(self.home / 'state'))
        self.assertEqual(description['capabilities']['tv'], {'config': 'tv.json', 'tv_text': True})
        self.assertEqual(files['tvtext.json'], path)


if __name__ == '__main__':
    unittest.main()
