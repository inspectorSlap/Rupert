"""gateway/tv_text.py against a fake Samsung TV: a local TLS WebSocket server that answers as the
TV's remote channel does (ms.channel.connect with a token, or ms.channel.unauthorized) and can
send the TV's keyboard events. Nothing leaves this machine; the certificate is made here."""
import asyncio, base64, contextlib, hashlib, io, json, os, ssl, struct, subprocess, tempfile, time, unittest
from pathlib import Path
from unittest import mock

import protocol_validators as pv
import tv_text

TOKEN = '24681357'
GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'


def make_certificate(folder, name):
    cert, key = folder / (name + '.pem'), folder / (name + '.key')
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
                    '-keyout', str(key), '-out', str(cert), '-days', '1', '-subj', '/CN=Fake Samsung TV'],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    der = ssl.PEM_cert_to_DER_cert(cert.read_text())
    return context, hashlib.sha256(der).hexdigest()


class FakeTv:
    """The TV's remote channel. `answer`: 'token' (connect, issuing TOKEN when the request had
    none, or to any request with `renew`), 'unauthorized', 'silent' (never answers). Records each request's path and every text
    message received, with the time it arrived."""

    def __init__(self, context, answer='token', startup=('ms.remote.touchEnable',), renew=False):
        self.context, self.answer, self.startup, self.renew = context, answer, startup, renew
        self.requests, self.received, self.writers = [], [], []
        self.masked_only = True
        self.closes = 0
        self.server = None

    async def start(self):
        self.server = await asyncio.start_server(self.client, '127.0.0.1', 0, ssl=self.context)
        self.port = self.server.sockets[0].getsockname()[1]
        return self

    async def stop(self):
        for writer in self.writers:
            writer.close()
        self.server.close()
        await self.server.wait_closed()

    @staticmethod
    def frame(opcode, payload):
        n = len(payload)
        head = bytes([0x80 | opcode]) + (bytes([n]) if n < 126 else bytes([126]) + struct.pack('!H', n) if n < 65536 else bytes([127]) + struct.pack('!Q', n))
        return head + payload

    def send(self, message, writer=None):
        writer = writer or self.writers[-1]
        writer.write(self.frame(0x1, json.dumps(message).encode('utf-8')))

    async def client(self, reader, writer):
        self.writers.append(writer)
        try:
            head = (await reader.readuntil(b'\r\n\r\n')).decode('latin-1')
            path = head.split(' ')[1]
            self.requests.append(path)
            key = [l.split(':', 1)[1].strip() for l in head.split('\r\n') if l.lower().startswith('sec-websocket-key:')][0]
            accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()
            writer.write(('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n' % accept).encode())
            for event in self.startup:
                self.send({'event': event}, writer)
            if self.answer == 'token':
                data = {'clients': [], 'id': 'x'}
                if 'token=' not in path or self.renew:
                    data['token'] = TOKEN
                self.send({'event': 'ms.channel.connect', 'data': data}, writer)
            elif self.answer == 'unauthorized':
                self.send({'event': 'ms.channel.unauthorized'}, writer)
            while True:
                b0, b1 = await reader.readexactly(2)
                if not b1 & 0x80:
                    self.masked_only = False
                n = b1 & 0x7f
                if n == 126:
                    n = struct.unpack('!H', await reader.readexactly(2))[0]
                elif n == 127:
                    n = struct.unpack('!Q', await reader.readexactly(8))[0]
                mask = await reader.readexactly(4)
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(await reader.readexactly(n)))
                opcode = b0 & 0x0f
                if opcode == 0x8:
                    self.closes += 1
                    if not writer.is_closing():
                        with contextlib.suppress(Exception):
                            writer.write(self.frame(0x8, payload[:2]))
                    break
                if opcode == 0x1:
                    self.received.append((time.monotonic(), json.loads(payload)))
                if opcode == 0xA:
                    self.received.append((time.monotonic(), {'pong': payload.decode()}))
        except (asyncio.IncompleteReadError, ConnectionError, OSError, AttributeError):
            pass
        finally:
            writer.close()

    def commands(self):
        return [m for _, m in self.received]


class TextTests(unittest.TestCase):
    def test_text_bounds_agree_with_the_generated_validators(self):
        context = {'capabilities': ['light-state-v1', 'tv-key-v1', 'tv-text-v1'], 'tv': {'id': 'room_tv', 'keys': [], 'apps': [], 'text': True}}
        cases = ['a', 'a' * 200, 'a' * 201, '\U0001f3ac' * 100, '\U0001f3ac' * 100 + 'a', '', 'two\nlines', 'tab\there', '\x7f',
                 '\ud83c', 'Amélie 2001', ' spaced ', ' ']
        for text in cases:
            schema = pv.valid('tv-text-v1', 'tv_text', {'v': 1, 'type': 'tv_text', 'action_id': '7d444840-9dc0-11d1-b245-5ffdce74fad2',
                                                         'tv': 'room_tv', 'action': 'send', 'text': text}, context)
            try:
                tv_text.valid_text(text)
                ours = True
            except ValueError:
                ours = False
            self.assertEqual(ours, schema, repr(text))

    def test_commands_are_samsungs(self):
        sent = json.loads(tv_text.command_text('Amélie'))
        self.assertEqual(sent, {'method': 'ms.remote.control', 'params': {
            'Cmd': base64.b64encode('Amélie'.encode('utf-8')).decode(), 'DataOfCmd': 'base64', 'TypeOfRemote': 'SendInputString'}})
        self.assertEqual(json.loads(tv_text.COMMAND_END), {'method': 'ms.remote.control', 'params': {'TypeOfRemote': 'SendInputEnd'}})
        self.assertEqual(json.loads(tv_text.COMMAND_TEXT_RECEIVED),
                         {'method': 'ms.channel.emit', 'params': {'event': 'custom.remote.textReceived', 'to': 'broadcast'}})

    def test_the_channel_names_this_client_and_carries_the_token(self):
        self.assertEqual(tv_text.target(None), '/api/v2/channels/samsung.remote.control?name=' + base64.b64encode(b'Rupert keyboard').decode())
        self.assertTrue(tv_text.target(TOKEN).endswith('&token=' + TOKEN))

    def test_only_an_ipv4_address(self):
        for bad in ('tv.local', '256.1.1.1', '1.2.3', '::1', '', None):
            with self.assertRaises(ValueError):
                tv_text.valid_host(bad)


class PairingFileTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name)
        os.chmod(self.folder, 0o700)
        self.path = self.folder / 'tv-text.json'

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, text, mode=0o600):
        self.path.write_text(text)
        os.chmod(self.path, mode)

    def test_missing_is_unpaired(self):
        self.assertIsNone(tv_text.read_pairing(self.path))

    def test_written_owner_only_and_read_back(self):
        tv_text.write_pairing(self.path, TOKEN, 'ab' * 32)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(tv_text.read_pairing(self.path), {'token': TOKEN, 'certificate_sha256': 'ab' * 32})
        self.assertEqual([p.name for p in self.folder.iterdir()], ['tv-text.json'])

    def test_refused_unless_owner_only_and_exact(self):
        good = json.dumps({'version': 1, 'token': TOKEN, 'certificate_sha256': 'ab' * 32})
        for text, mode in ((good, 0o640), (good, 0o604), ('{', 0o600), ('[]', 0o600),
                           (json.dumps({'version': 1, 'token': TOKEN}), 0o600),
                           (json.dumps({'version': 1.0, 'token': TOKEN, 'certificate_sha256': 'ab' * 32}), 0o600),
                           (json.dumps({'version': 1, 'token': 'a b', 'certificate_sha256': 'ab' * 32}), 0o600),
                           (json.dumps({'version': 1, 'token': TOKEN, 'certificate_sha256': 'AB' * 32}), 0o600),
                           ('{"version":1,"token":"1","token":"2","certificate_sha256":"%s"}' % ('ab' * 32), 0o600)):
            self.write(text, mode)
            with self.assertRaises(ValueError) as caught:
                tv_text.read_pairing(self.path)
            self.assertNotIn(TOKEN, str(caught.exception))

    def test_a_link_is_refused(self):
        real = self.folder / 'real.json'
        real.write_text(json.dumps({'version': 1, 'token': TOKEN, 'certificate_sha256': 'ab' * 32}))
        os.chmod(real, 0o600)
        self.path.symlink_to(real)
        with self.assertRaises(ValueError):
            tv_text.read_pairing(self.path)

    def test_not_written_into_a_folder_others_can_write(self):
        os.chmod(self.folder, 0o777)
        with self.assertRaises(ValueError):
            tv_text.write_pairing(self.path, TOKEN, 'ab' * 32)
        self.assertFalse(self.path.exists())


class KeyboardTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name)
        os.chmod(self.folder, 0o700)
        self.context, self.fingerprint = make_certificate(self.folder, 'tv')
        self.other_context, _ = make_certificate(self.folder, 'other')
        self.pairing = self.folder / 'tv-text.json'
        self.states = []
        self.out = io.StringIO()
        self.stdout = contextlib.redirect_stdout(self.out)
        self.stdout.__enter__()
        self.tvs = []

    async def asyncTearDown(self):
        for keyboard in getattr(self, 'keyboards', []):
            await keyboard.shutdown()
        for tv in self.tvs:
            await tv.stop()
        await asyncio.gather(*list(tv_text.WAITING.values()), return_exceptions=True)
        self.stdout.__exit__(None, None, None)
        self.tmp.cleanup()
        logged = self.out.getvalue()
        for secret in (TOKEN, 'lanterns', '127.0.0.1'):
            self.assertNotIn(secret, logged, 'logged: ' + secret)
        for line in logged.splitlines():
            self.assertEqual(json.loads(line)['event'], 'tv_text_trace')

    async def tv(self, **kwargs):
        tv = await FakeTv(kwargs.pop('context', self.context), **kwargs).start()
        self.tvs.append(tv)
        return tv

    def paired(self, fingerprint=None):
        tv_text.write_pairing(self.pairing, TOKEN, fingerprint or self.fingerprint)

    def keyboard(self, tv, **kwargs):
        k = tv_text.Keyboard('room_tv', '127.0.0.1', self.pairing, lambda owner, frame: self.states.append((owner, frame)), port=tv.port, **kwargs)
        self.keyboards = getattr(self, 'keyboards', []) + [k]
        return k

    def links(self, owner='a'):
        return [f['link'] for o, f in self.states if o == owner]

    async def until(self, condition, seconds=3):
        deadline = time.monotonic() + seconds
        while not condition():
            if time.monotonic() > deadline:
                self.fail('timed out')
            await asyncio.sleep(0.01)

    async def test_opens_with_its_token_sends_text_then_ends(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        self.assertEqual(self.links(), ['closed', 'connecting', 'open'])
        self.assertIn('token=' + TOKEN, tv.requests[0])
        self.assertIn('name=' + base64.b64encode(b'Rupert keyboard').decode(), tv.requests[0])
        self.assertEqual(await k.request('a', 'send', 'lanterns adrift'), 'sent')
        self.assertEqual(await k.request('a', 'send', 'lanterns adrift 4'), 'sent')
        self.assertEqual(await k.request('a', 'end'), 'sent')
        await self.until(lambda: len(tv.received) == 4)
        commands = tv.commands()
        self.assertEqual(commands[0]['params']['event'], 'custom.remote.textReceived')
        self.assertEqual(base64.b64decode(commands[1]['params']['Cmd']).decode(), 'lanterns adrift')
        self.assertEqual(base64.b64decode(commands[2]['params']['Cmd']).decode(), 'lanterns adrift 4')
        self.assertEqual(commands[3]['params'], {'TypeOfRemote': 'SendInputEnd'})
        self.assertTrue(tv.masked_only)
        for _, frame in self.states:
            self.assertTrue(pv.valid('tv-text-v1', 'tv_text_state', frame), frame)

    async def test_the_tvs_keyboard_events_are_reported_and_restart_the_input(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        tv.send({'event': 'ms.remote.imeStart', 'data': ''})
        await self.until(lambda: k.field is True)
        self.assertEqual(self.states[-1][1], {'v': 1, 'type': 'tv_text_state', 'tv': 'room_tv', 'link': 'open', 'field': True})
        self.assertEqual(await k.request('a', 'send', 'one'), 'sent')
        tv.send({'event': 'ms.remote.imeEnd'})
        await self.until(lambda: k.field is False)
        tv.send({'event': 'ms.remote.imeStart'})
        await self.until(lambda: k.field is True)
        self.assertEqual(await k.request('a', 'send', 'two'), 'sent')
        await self.until(lambda: len(tv.received) == 4)
        events = [c['params'].get('event') or c['params']['TypeOfRemote'] for c in tv.commands()]
        self.assertEqual(events, ['custom.remote.textReceived', 'SendInputString', 'custom.remote.textReceived', 'SendInputString'])

    async def test_pairing_from_the_tablet_stores_the_token_and_pins_the_certificate(self):
        tv = await self.tv()
        k = self.keyboard(tv, allow_pairing=True)
        await k.open('a')
        self.assertEqual(self.links(), ['closed', 'pairing', 'open'])
        self.assertNotIn('token=', tv.requests[0])
        self.assertEqual(tv_text.read_pairing(self.pairing), {'token': TOKEN, 'certificate_sha256': self.fingerprint})
        self.assertEqual(self.pairing.stat().st_mode & 0o777, 0o600)

    async def test_without_a_pairing_it_does_not_ask_the_tv(self):
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        self.assertEqual(self.links(), ['closed', 'refused'])
        self.assertEqual(tv.requests, [])
        self.assertEqual(await k.request('a', 'send', 'x'), 'not-sent')

    async def test_a_tv_that_refuses_is_refused_and_nothing_is_stored(self):
        tv = await self.tv(answer='unauthorized')
        k = self.keyboard(tv, allow_pairing=True)
        await k.open('a')
        self.assertEqual(self.links()[-1], 'refused')
        self.assertIsNone(tv_text.read_pairing(self.pairing))

    async def test_another_certificate_is_refused_before_the_token_is_sent(self):
        self.paired()
        tv = await self.tv(context=self.other_context)
        k = self.keyboard(tv)
        await k.open('a')
        self.assertEqual(self.links()[-1], 'refused')
        await asyncio.sleep(0.05)
        self.assertEqual(tv.requests, [])

    async def test_a_tv_that_does_not_answer_is_unavailable(self):
        self.paired()
        tv = await self.tv(answer='silent')
        k = self.keyboard(tv)
        with mock.patch.object(tv_text, 'CONNECT_SECONDS', 0.3):
            await k.open('a')
        self.assertEqual(self.links()[-1], 'unavailable')
        port = tv.port
        await tv.stop()
        self.tvs.remove(tv)
        k.port = port
        k.attempts = []
        await k.open('a')
        self.assertEqual(self.links()[-1], 'unavailable')

    async def test_an_allow_pressed_after_the_wait_is_kept_and_the_tv_is_asked_once(self):
        # Seen on a TV: it no longer took the stored token and asked at every tap; the gateway
        # hung up after five seconds, so the Allow that was pressed was never stored.
        self.paired()
        tv = await self.tv(answer='silent')
        k = self.keyboard(tv)
        with mock.patch.object(tv_text, 'CONNECT_SECONDS', 0.2), mock.patch.object(tv_text, 'PAIRING_SECONDS', 5):
            await k.open('a')
            self.assertEqual(self.links()[-1], 'unavailable')
            await k.open('a')
            self.assertEqual(len(tv.requests), 1)                   # no second prompt while the first is up
            tv.send({'event': 'ms.channel.connect', 'data': {'token': 'allowed789'}})
            await self.until(lambda: tv_text.read_pairing(self.pairing)['token'] == 'allowed789')
            self.assertEqual(tv_text.read_pairing(self.pairing)['certificate_sha256'], self.fingerprint)
            await self.until(lambda: not tv_text.WAITING)
            tv.answer = 'token'
            await k.open('a')
        self.assertEqual(self.links()[-1], 'open')
        self.assertIn('token=allowed789', tv.requests[-1])
        self.assertNotIn('allowed789', self.out.getvalue())

    async def test_a_prompt_nobody_answers_ends_and_the_pairing_stays(self):
        self.paired()
        tv = await self.tv(answer='silent')
        k = self.keyboard(tv)
        with mock.patch.object(tv_text, 'CONNECT_SECONDS', 0.2), mock.patch.object(tv_text, 'PAIRING_SECONDS', 0.5):
            await k.open('a')
            await self.until(lambda: not tv_text.WAITING)
        self.assertEqual(tv_text.read_pairing(self.pairing)['token'], TOKEN)
        await self.until(lambda: tv.closes == 1)

    async def test_closed_by_the_tablet_and_only_by_its_owner(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        await k.close('b')
        self.assertEqual(k.link, 'open')
        self.assertEqual(await k.request('b', 'send', 'x'), 'refused')
        await k.close('a')
        self.assertEqual(self.links()[-1], 'closed')
        await self.until(lambda: tv.closes == 1)
        self.assertEqual(await k.request('a', 'send', 'x'), 'refused')

    async def test_a_second_tablet_takes_it_over(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        await k.open('b')
        self.assertEqual(self.links('a')[-1], 'closed')
        self.assertEqual(self.links('b')[-1], 'open')
        self.assertEqual(await k.request('a', 'send', 'x'), 'refused')
        self.assertEqual(await k.request('b', 'send', 'x'), 'sent')
        self.assertEqual(len(tv.requests), 1)

    async def test_closed_after_the_idle_limit(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv, idle=0.3)
        await k.open('a')
        await asyncio.sleep(0.2)
        self.assertEqual(await k.request('a', 'send', 'x'), 'sent')
        await asyncio.sleep(0.2)
        self.assertEqual(k.link, 'open')
        await self.until(lambda: k.link == 'closed', 2)
        await self.until(lambda: tv.closes == 1)
        # The next request opens it again: no reconnect until then.
        self.assertEqual(len(tv.requests), 1)
        self.assertEqual(await k.request('a', 'send', 'y'), 'sent')
        self.assertEqual(len(tv.requests), 2)

    async def test_a_dropped_connection_is_reported_and_not_reopened_on_its_own(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        tv.writers[-1].close()
        await self.until(lambda: k.link == 'closed')
        await asyncio.sleep(0.3)
        self.assertEqual(len(tv.requests), 1)

    async def test_requests_are_spaced(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        results = await asyncio.gather(k.request('a', 'send', 'one'), k.request('a', 'send', 'two'))
        self.assertEqual(results, ['sent', 'sent'])
        await self.until(lambda: len(tv.received) == 3)
        times = [t for t, m in tv.received if m['params'].get('TypeOfRemote') == 'SendInputString']
        self.assertGreaterEqual(times[1] - times[0], tv_text.INTERVAL - 0.02)

    async def test_one_written_one_waiting_the_rest_refused(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        # One request is being written: it holds the lane.
        await k.lane.acquire()
        k.queued = 1
        waiting = asyncio.ensure_future(k.request('a', 'send', 'two'))
        await asyncio.sleep(0.05)
        self.assertEqual(await k.request('a', 'send', 'three'), 'refused')
        k.queued -= 1
        k.lane.release()
        self.assertEqual(await waiting, 'sent')
        await self.until(lambda: len(tv.received) == 2)
        self.assertEqual(base64.b64decode(tv.commands()[1]['params']['Cmd']).decode(), 'two')

    async def test_waiting_behind_too_long_is_not_sent(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        await k.lane.acquire()
        try:
            with mock.patch.object(tv_text, 'WAIT_BEHIND', 0.1):
                self.assertEqual(await k.request('a', 'send', 'x'), 'not-sent')
        finally:
            k.lane.release()
        self.assertEqual(tv.received, [])

    async def test_at_most_four_connection_attempts_a_minute(self):
        self.paired()
        tv = await self.tv(answer='unauthorized')
        now = [1000.0]
        k = self.keyboard(tv, clock=lambda: now[0])
        for _ in range(4):
            await k.open('a')
        self.assertEqual(len(tv.requests), 4)
        await k.open('a')
        self.assertEqual(await k.request('a', 'send', 'x'), 'refused')
        self.assertEqual(len(tv.requests), 4)
        now[0] += 61
        await k.open('a')
        self.assertEqual(len(tv.requests), 5)

    async def test_a_new_token_from_the_tv_replaces_the_stored_one(self):
        tv_text.write_pairing(self.pairing, '11111111', self.fingerprint)
        tv = await self.tv(renew=True)
        k = self.keyboard(tv)
        await k.open('a')
        self.assertEqual(k.link, 'open')
        self.assertIn('token=11111111', tv.requests[0])
        self.assertEqual(tv_text.read_pairing(self.pairing), {'token': TOKEN, 'certificate_sha256': self.fingerprint})

    async def test_the_tvs_pings_are_answered_and_large_messages_end_the_connection(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        tv.writers[-1].write(FakeTv.frame(0x9, b'hi'))
        await self.until(lambda: any(m.get('pong') == 'hi' for m in tv.commands()))
        tv.writers[-1].write(FakeTv.frame(0x1, b'x' * (tv_text.MESSAGE_BYTES_MOST + 1)))
        await self.until(lambda: k.link == 'closed')

    async def test_invalid_text_is_a_programming_error_not_a_send(self):
        self.paired()
        tv = await self.tv()
        k = self.keyboard(tv)
        await k.open('a')
        for bad in ('', 'a\nb', 'a' * 201):
            with self.assertRaises(ValueError):
                await k.request('a', 'send', bad)
        with self.assertRaises(ValueError):
            await k.request('a', 'end', 'x')
        self.assertEqual(tv.received, [])


class ToolTests(unittest.TestCase):
    def setUp(self):
        import threading
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name)
        os.chmod(self.folder, 0o700)
        self.context, self.fingerprint = make_certificate(self.folder, 'tv')
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self.loop.run_forever, daemon=True)
        self.thread.start()
        self.tv = asyncio.run_coroutine_threadsafe(FakeTv(self.context).start(), self.loop).result(5)
        self.pairing = self.folder / 'tv-text.json'

    def tearDown(self):
        asyncio.run_coroutine_threadsafe(self.tv.stop(), self.loop).result(5)
        self.loop.call_soon_threadsafe(self.loop.stop)
        self.thread.join(5)
        self.loop.close()
        self.tmp.cleanup()

    def run_tool(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            status = tv_text.main(list(args) + ['--host', '127.0.0.1', '--port', str(self.tv.port), '--pairing-file', str(self.pairing)])
        self.assertNotIn(TOKEN, out.getvalue())
        return status, [json.loads(line) for line in out.getvalue().splitlines()]

    def test_pair_then_send_one_line(self):
        status, lines = self.run_tool('pair')
        self.assertEqual(status, 0)
        self.assertEqual([l.get('result') for l in lines if l['event'] == 'tv_text_pair'], ['waiting', 'paired'])
        self.assertEqual(tv_text.read_pairing(self.pairing), {'token': TOKEN, 'certificate_sha256': self.fingerprint})
        status, lines = self.run_tool('pair')
        self.assertEqual((status, lines[-1]['result']), (1, 'already-paired'))
        status, lines = self.run_tool('send', '--text', 'hello', '--end', '--listen', '0')
        self.assertEqual(status, 0)
        self.assertEqual([l['outcome'] for l in lines if l['event'] == 'tv_text_result'], ['sent', 'sent'])
        sent = [m for _, m in self.tv.received if m['params'].get('TypeOfRemote') == 'SendInputString']
        self.assertEqual(base64.b64decode(sent[0]['params']['Cmd']), b'hello')
        self.assertIn('token=' + TOKEN, self.tv.requests[-1])

    def test_the_tool_refuses_a_bad_address_or_text_before_connecting(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            tv_text.main(['send', '--host', 'tv.local', '--pairing-file', '/nonexistent', '--text', 'x'])
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            tv_text.main(['send', '--host', '192.0.2.1', '--pairing-file', '/nonexistent', '--text', 'two\nlines'])


if __name__ == '__main__':
    unittest.main()
