"""TV titles wired into the gateway (gateway/capabilities/tv_titles.py, tv-titles-v1): sessions over
the real TLS transport against the engine with a fake TV, helper and catalogue
(test_tv_titles); and how the capability is built from a room file and from the options.
Nothing leaves this machine.

Run: python3 -m unittest test_tv_titles_capability (from this directory)
"""
import asyncio, base64, contextlib, io, json, os, secrets, ssl, subprocess, sys, tempfile, unittest, uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import catalogue  # noqa: E402
import protocol_validators as pv  # noqa: E402
import room  # noqa: E402
import server  # noqa: E402
import test_transport  # noqa: E402
import test_tv  # noqa: E402
import test_tv_titles as engine  # noqa: E402
import tv_titles  # noqa: E402
from tv import Tv  # noqa: E402

A, B = 'test-tablet', 'tablet-b'
APPS = ['light-state-v1', 'tv-key-v1', 'tv-app-v1']
TITLES = APPS + ['tv-titles-v1']
INTERFACE = {'version': 1, 'title': 'Titles', 'controls': [{'id': 'relax', 'type': 'toggle', 'label': 'Relax', 'value': False}]}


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
        self.ha = test_tv.FakeTv()
        keys = test_tv.CONFIG['tv']['keys'] + engine.APP_KEYS
        self.tv = Tv({**test_tv.config(keys=keys), 'allowed_devices': [A, B]}, self.ha, interval=.02, expiry=.5, confirm=(.05, .05), extra=tuple(engine.APP_KEYS))
        await self.tv.refresh()
        self.catalogue = engine.FakeCatalogue()
        config = {'host': '192.0.2.20', 'family': engine.FAMILY, 'key': engine.KEY, 'port': 9451, 'services': engine.SERVICES, 'catalogue': {}}
        self.titles = tv_titles.Titles(self.tv, config, engine.TABLE, self.catalogue, tv_titles.Store(str(self.root / 'tv-titles.json'), self.tv.id), link=object())
        self.helper = engine.FakeHelper(self.titles.channel)
        self.link = self.titles.link = engine.FakeLink(asyncio.get_running_loop(), self.helper)
        self.gateway = server.Gateway(self.tokens, INTERFACE, tv=self.tv, tv_titles=self.titles)
        self.lane = asyncio.create_task(self.tv.run())

    async def asyncTearDown(self):
        await self.gateway.caps['tv-titles'].close()
        self.lane.cancel()
        await asyncio.gather(self.lane, return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self)
        self.tv.close()
        self.out.__exit__(None, None, None)
        logged = self.log.getvalue()
        for secret in ('the kite', 'The Kite', 'Lanterns', engine.UUID, '90072593', engine.KEY.hex()):
            self.assertNotIn(secret, logged)

    async def session(self, ident=A, actions=TITLES):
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

    async def hang_up(self, w):
        w.close()
        with contextlib.suppress(ssl.SSLError, ConnectionError):
            await w.wait_closed()

    @staticmethod
    def search(text='the kite', sid=None):
        return {'v': 1, 'type': 'tv_title_search', 'search_id': sid or str(uuid.uuid4()), 'tv': 'test_tv', 'text': text}

    @staticmethod
    def open(ref, aid=None):
        return {'v': 1, 'type': 'tv_title_open', 'action_id': aid or str(uuid.uuid4()), 'tv': 'test_tv', 'ref': ref}

    async def results(self, r, w, text='the kite'):
        message = self.search(text)
        await self.gateway.write(w, message)
        frame = (await self.until(r, 'tv_title_results', search_id=message['search_id']))[-1]
        pv.check('tv-titles-v1', 'tv_title_results', frame)
        return frame

    async def test_announced_after_the_tv_and_its_apps_to_a_session_that_takes_it(self):
        r, w = await self.session()
        seen = await self.pong(r, w)
        self.assertEqual([f['type'] for f in seen], ['tv', 'tv_apps', 'tv_titles'])
        pv.check('tv-titles-v1', 'tv_titles', seen[-1])
        self.assertEqual(seen[-1], {'v': 1, 'type': 'tv_titles', 'tv': 'test_tv', 'services': list(engine.SERVICES), 'opened': None, 'recent': []})
        # A session that does not advertise it is served exactly as before: no title frame, ever.
        r2, w2 = await self.session(B, APPS)
        self.assertEqual([f['type'] for f in await self.pong(r2, w2)], ['tv', 'tv_apps'])
        await self.hang_up(w)
        await self.hang_up(w2)

    async def test_search_open_and_what_every_tablet_of_the_tv_then_sees(self):
        r, w = await self.session()
        r2, w2 = await self.session(B)
        await self.pong(r, w)
        await self.pong(r2, w2)
        found = await self.results(r, w)
        self.assertEqual(found['state'], 'found')
        ref = found['titles'][0]['offers'][0]['ref']
        message = self.open(ref)
        await self.gateway.write(w, message)
        seen = await self.until(r, 'tv_titles')
        result = [f for f in seen if f['type'] == 'tv_title_result']
        seen += await self.pong(r, w)
        result = [f for f in seen if f['type'] == 'tv_title_result']
        self.assertEqual(result, [{'v': 1, 'type': 'tv_title_result', 'action_id': message['action_id'], 'outcome': 'opened'}])
        mine = [f for f in seen if f['type'] == 'tv_titles'][-1]
        pv.check('tv-titles-v1', 'tv_titles', mine)
        self.assertEqual((mine['opened']['title'], mine['opened']['by'], [x['title'] for x in mine['recent']]), ('The Kite', 'here', ['The Kite']))
        # The other tablet of this TV: the same title, opened by another; no result, no results.
        theirs = await self.pong(r2, w2)
        # tv_apps too: On TV is now the app the title opened in (2026-12-12).
        self.assertEqual(sorted(f['type'] for f in theirs), ['tv_apps', 'tv_titles'])
        self.assertEqual([f for f in theirs if f['type'] == 'tv_apps'][0]['front'], 'app_hulu')
        theirs = [f for f in theirs if f['type'] == 'tv_titles']
        self.assertEqual(theirs[0]['opened']['by'], 'other')
        self.assertEqual(self.link.sent, [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
        # A key on the remote: HOME drops the claim on both tablets.
        await self.gateway.write(w, {'v': 1, 'type': 'tv_key', 'action_id': str(uuid.uuid4()), 'tv': 'test_tv', 'key': 'home'})
        after = await self.until(r, 'tv_titles')
        self.assertIsNone(after[-1]['opened'])
        self.assertIsNone((await self.until(r2, 'tv_titles'))[-1]['opened'])
        await self.hang_up(w)
        await self.hang_up(w2)

    async def test_a_tablets_old_resume_is_taken_and_changes_nothing(self):
        r, w = await self.session()
        r2, w2 = await self.session(B)
        await self.pong(r, w)
        await self.pong(r2, w2)
        await self.gateway.write(w2, {'v': 1, 'type': 'tv_title_resume', 'tv': 'test_tv'})
        self.assertEqual(await self.pong(r2, w2), [])
        self.assertEqual(await self.pong(r, w), [])
        self.assertEqual(self.link.sent, [])
        await self.hang_up(w)
        await self.hang_up(w2)

    async def test_recents_are_kept_and_removed_for_every_tablet(self):
        r, w = await self.session()
        r2, w2 = await self.session(B)
        await self.pong(r, w)
        await self.pong(r2, w2)
        found = await self.results(r, w)
        await self.gateway.write(w, self.open(found['titles'][0]['offers'][0]['ref']))
        recent = (await self.until(r, 'tv_titles'))[-1]['recent'][0]
        await self.until(r2, 'tv_titles')
        await self.gateway.write(w2, {'v': 1, 'type': 'tv_title_keep', 'tv': 'test_tv', 'ref': recent['ref'], 'keep': True})
        self.assertTrue((await self.until(r, 'tv_titles'))[-1]['recent'][0]['keep'])
        self.assertTrue((await self.until(r2, 'tv_titles'))[-1]['recent'][0]['keep'])
        await self.gateway.write(w, {'v': 1, 'type': 'tv_title_remove', 'tv': 'test_tv', 'ref': recent['ref']})
        self.assertEqual((await self.until(r2, 'tv_titles'))[-1]['recent'], [])
        # Removing it again, or keeping what is not there, changes nothing and ends nothing.
        await self.gateway.write(w, {'v': 1, 'type': 'tv_title_remove', 'tv': 'test_tv', 'ref': recent['ref']})
        await self.gateway.write(w, {'v': 1, 'type': 'tv_title_keep', 'tv': 'test_tv', 'ref': recent['ref'], 'keep': True})
        self.assertEqual([f['type'] for f in await self.pong(r, w)], ['tv_titles'])      # the removal's own frame, nothing after
        await self.hang_up(w)
        await self.hang_up(w2)

    async def test_a_refusal_has_its_reason_and_sends_nothing(self):
        r, w = await self.session()
        await self.pong(r, w)
        message = self.open('never-issued-ref-1')
        await self.gateway.write(w, message)
        result = (await self.until(r, 'tv_title_result'))[-1]
        pv.check('tv-titles-v1', 'tv_title_result', result)
        self.assertEqual(result, {'v': 1, 'type': 'tv_title_result', 'action_id': message['action_id'], 'outcome': 'refused', 'reason': 'ref'})
        self.assertEqual(self.link.sent, [])
        await self.hang_up(w)

    async def test_thumbnails_one_frame_each_in_the_order_asked(self):
        r, w = await self.session()
        await self.pong(r, w)
        found = await self.results(r, w)
        thumb = found['titles'][0]['thumb']
        for wanted in (thumb, 'never-issued-thumb', thumb):
            await self.gateway.write(w, {'v': 1, 'type': 'tv_title_thumb_get', 'tv': 'test_tv', 'thumb': wanted})
        frames = [f for f in await self.pong(r, w) if f['type'] == 'tv_title_thumb']
        while len(frames) < 3:
            frames.append((await self.until(r, 'tv_title_thumb'))[-1])
        for frame in frames:
            pv.check('tv-titles-v1', 'tv_title_thumb', frame)
        self.assertEqual([f['thumb'] for f in frames], [thumb, 'never-issued-thumb', thumb])
        self.assertEqual(base64.b64decode(frames[0]['data']), catalogue.clean_jpeg(engine.POSTER))
        self.assertEqual(frames[1]['data'], '')
        self.assertNotIn('http', json.dumps(frames))
        await self.hang_up(w)

    async def test_results_go_only_to_the_session_that_asked_and_not_to_a_new_one(self):
        import threading
        r, w = await self.session()
        r2, w2 = await self.session(B)
        await self.pong(r, w)
        await self.pong(r2, w2)
        self.catalogue.gate = threading.Event()
        await self.gateway.write(w, self.search())
        await asyncio.sleep(0.05)
        await self.hang_up(w)                       # the tablet reconnects while the search is out
        await asyncio.sleep(0.05)
        r3, w3 = await self.session()
        await self.pong(r3, w3)
        self.catalogue.gate.set()
        await asyncio.sleep(0.2)
        self.assertEqual(await self.pong(r3, w3), [])
        self.assertEqual(await self.pong(r2, w2), [])
        await self.hang_up(w2)
        await self.hang_up(w3)

    async def test_what_ends_the_session(self):
        cases = {
            'an action id used twice': [self.open('never-issued-ref-1', '7d444840-9dc0-11d1-b245-5ffdce74fad2')] * 2,
            'a search id used twice': [self.search(sid='7d444840-9dc0-11d1-b245-5ffdce74fad3')] * 2,
            'another TV': [dict(self.search(), tv='other_tv')],
            'an id beside the ref': [dict(self.open('never-issued-ref-1'), id='90072593')],
            'an app id where the ref goes': [self.open('org.tizen.netflix-app')],
            'a search of one letter': [self.search('a')],
            'seventeen thumbnails outstanding': None,
        }
        for name, messages in cases.items():
            with self.subTest(name):
                r, w = await self.session()
                await self.pong(r, w)
                if messages is None:
                    import threading
                    self.catalogue.gate = None
                    found = await self.results(r, w)
                    slow = threading.Event()
                    self.catalogue.poster = lambda key: (slow.wait(5), None)[1]
                    for _ in range(18):
                        await self.gateway.write(w, {'v': 1, 'type': 'tv_title_thumb_get', 'tv': 'test_tv', 'thumb': found['titles'][0]['thumb']})
                    await self.closed(r)
                    slow.set()
                else:
                    for message in messages:
                        await self.gateway.write(w, message)
                    await self.closed(r)
                await self.hang_up(w)
        self.assertEqual(self.link.sent, [])

    async def http_helper(self, port, behaviour='launched'):
        """The helper as the TV runs it, over real HTTP to the gateway's listener on this machine."""
        async def ask(data):
            reader, writer = await asyncio.open_connection('127.0.0.1', port)
            writer.write(data)
            await writer.drain()
            answer = await asyncio.wait_for(reader.read(), 5)
            writer.close()
            return answer.partition(b'\r\n\r\n')[2]
        nonce = 'ab' * 16
        job = json.loads(await ask(('GET /v1/job?n=%s HTTP/1.1\r\n\r\n' % nonce).encode()))
        if job.get('idle'):
            return None
        self.assertEqual(job['mac'], tv_titles.job_mac(engine.KEY, job['job'], job['row'], job['id'], nonce, job['tag']))
        body = json.dumps({'job': job['job'], 'outcome': behaviour, 'detail': '', 'mac': tv_titles.report_mac(engine.KEY, job['job'], behaviour, '')}).encode()
        await ask(b'POST /v1/report HTTP/1.1\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n' % len(body) + body)
        return job

    async def test_the_helper_collects_its_job_over_the_gateways_own_listener(self):
        capability = self.gateway.caps['tv-titles']
        self.titles.host, self.titles.port = '127.0.0.1', 0           # this machine stands in for the TV; any free port
        self.gateway.bind = '127.0.0.1'
        listening = asyncio.ensure_future(capability.listen())
        try:
            for _ in range(100):
                if capability.endpoint is not None and capability.endpoint.port:
                    break
                await asyncio.sleep(0.01)
            port = capability.endpoint.port
            jobs = []
            self.link.opens_helper = False                              # the TV opens the real thing: a helper that speaks HTTP

            async def collect():
                jobs.append(await self.http_helper(port))
            loop = asyncio.get_running_loop()
            self.link.open = lambda app_id: (self.link.sent.append(('open', app_id)), loop.call_soon_threadsafe(lambda: asyncio.ensure_future(collect())))[0]
            r, w = await self.session()
            await self.pong(r, w)
            found = await self.results(r, w, 'lanterns adrift')
            message = self.open(found['titles'][0]['offers'][0]['ref'])
            await self.gateway.write(w, message)
            result = [f for f in await self.until(r, 'tv_title_result') if f['type'] == 'tv_title_result'][0]
            self.assertEqual(result, {'v': 1, 'type': 'tv_title_result', 'action_id': message['action_id'], 'outcome': 'opened'})
            self.assertEqual((jobs[0]['row'], jobs[0]['id']), ('netflix', '90072593'))
            self.assertEqual(self.link.sent, [('stop', 'Netflix'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
            # Afterwards the listener has nothing for anyone.
            self.assertIsNone(await self.http_helper(port))
            self.assertIn('{"event": "tv_titles", "state": "listening"}', self.log.getvalue())
            await self.hang_up(w)
        finally:
            listening.cancel()
            await asyncio.gather(listening, return_exceptions=True)

    async def test_a_listener_that_cannot_be_bound_does_not_end_the_gateway_and_nothing_is_asked_of_the_tv(self):
        import socket
        capability = self.gateway.caps['tv-titles']
        with socket.socket() as taken:
            taken.bind(('127.0.0.1', 0))
            taken.listen(1)
            self.titles.port = taken.getsockname()[1]
            self.gateway.bind = '127.0.0.1'
            listening = asyncio.ensure_future(capability.listen())
            try:
                await asyncio.sleep(0.1)
                self.assertFalse(listening.done())                      # it waits; the gateway's other tasks go on
                self.assertIn('{"event": "tv_titles", "state": "no_listener"}', self.log.getvalue())
                r, w = await self.session()
                await self.pong(r, w)
                found = await self.results(r, w)                        # searching still works
                message = self.open(found['titles'][0]['offers'][0]['ref'])
                await self.gateway.write(w, message)
                result = [f for f in await self.until(r, 'tv_title_result') if f['type'] == 'tv_title_result'][0]
                # No listener for the helper: the TV is asked for the app alone, never the helper.
                self.assertEqual(result['outcome'], 'opened-app-only')
                self.assertNotIn(('open', 'RupLink001.deeplinkhelper'), self.link.sent)
                await self.hang_up(w)
            finally:
                listening.cancel()
                await asyncio.gather(listening, return_exceptions=True)

    def test_the_listener_is_the_capabilitys_one_task(self):
        tasks = self.gateway.caps['tv-titles'].tasks()
        self.assertEqual(len(tasks), 1)
        tasks[0].close()

    async def test_a_tablet_the_tv_does_not_allow_and_a_session_that_did_not_advertise_it(self):
        self.tv.devices = frozenset([B])
        r, w = await self.session()
        self.assertEqual(await self.pong(r, w), [])                     # no TV frame at all
        await self.gateway.write(w, self.search())
        await self.closed(r)
        await self.hang_up(w)
        self.tv.devices = frozenset([A, B])
        r, w = await self.session(A, APPS)
        await self.pong(r, w)
        await self.gateway.write(w, self.search())
        await self.closed(r)
        await self.hang_up(w)
        self.assertEqual(self.catalogue.searched, [])

    async def test_a_gateway_without_titles_refuses_the_capability_and_serves_the_rest_as_before(self):
        await self.gateway.caps['tv-titles'].close()
        plain = server.Gateway(self.tokens, INTERFACE, tv=self.tv)
        self.assertEqual(plain.capabilities_context(), {'doorbell': False})
        self.assertNotIn('titles', plain.context(A)['tv'])
        self.tv.key_seen = self.tv.state_seen = None                    # as on a lane no titles capability was attached to
        real, self.gateway = self.gateway, plain
        try:
            r, w = await self.session()                                 # advertises tv-titles-v1: refused, as an unknown capability was
            await self.closed(r)
            await self.hang_up(w)
            r, w = await self.session(A, APPS)
            self.assertEqual([f['type'] for f in await self.pong(r, w)], ['tv', 'tv_apps'])
            await self.gateway.write(w, self.search())
            await self.closed(r)
            await self.hang_up(w)
        finally:
            self.gateway = real


class Building(unittest.TestCase):
    """From the room file and --tv-titles: on only with a valid private file; otherwise the gateway as before."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        os.chmod(self.home, 0o700)
        (self.home / 'state').mkdir(mode=0o700)
        self.write('devices.json', {A: 'tv-titles-capability-test-token-not-a-real-secret'}, 0o600)
        keys = test_tv.CONFIG['tv']['keys'] + ['app_netflix', 'app_hulu']
        self.write('tv.json', {**test_tv.config(keys=keys, local_api={'host': '192.0.2.20'}), 'allowed_devices': [A]}, 0o600)
        self.write('interface.json', INTERFACE)
        self.state = str(self.home / 'state' / 'tv-titles.json')
        self.out = contextlib.redirect_stdout(io.StringIO())
        self.log = self.out.__enter__()
        self.built = []

    def tearDown(self):
        for gateway in self.built:
            if 'tv-titles' in gateway.caps:
                gateway.caps['tv-titles'].adapter.close()
            gateway.tv.close()
        self.out.__exit__(None, None, None)
        self.tmp.cleanup()

    def write(self, name, value, mode=0o644):
        path = self.home / name
        path.write_text(value if isinstance(value, str) else json.dumps(value))
        os.chmod(path, mode)
        return str(path)

    def titles_file(self, mode=0o600, **change):
        value = dict({'host': '192.0.2.20', 'family': 'samsung-tizen-2024', 'helper': {'key': '5a' * 32, 'port': 9451},
                      'services': ['app_netflix', 'app_hulu'], 'catalogue': {'source': 'sample', 'country': 'US'}}, **change)
        return self.write('tvtitles.json', value, mode)

    def room(self, titles=True):
        tv = {'config': 'tv.json', 'extra_keys': ['app_netflix', 'app_hulu']}
        if titles:
            tv['titles'] = True
        return self.write('room.json', {'version': 1, 'room': 'den', 'state': str(self.home / 'state'), 'capabilities': {'tv': tv}})

    def options(self, path):
        return ['--tv-config', str(self.home / 'tv.json'), '--tv-extra-keys', 'app_netflix,app_hulu', '--tv-titles', path, '--tv-titles-state', self.state]

    def build(self, *words):
        args = server.parser().parse_args(['--credentials', str(self.home / 'devices.json'), '--interface', str(self.home / 'interface.json'),
                                           '--cert', 'c', '--key', 'k'] + list(words))
        gateway, _, description = server.build(args)
        self.built.append(gateway)
        return gateway, description

    def events(self):
        return [json.loads(l) for l in self.log.getvalue().splitlines() if l.startswith('{"event": "tv_titles"')]

    def test_from_the_room_file(self):
        self.titles_file()
        gateway, description = self.build('--room', self.room())
        self.assertEqual(description['tv-titles'], {'config': str(self.home / 'tvtitles.json'), 'state': self.state})
        self.assertIn('tv-titles', gateway.caps)
        self.assertEqual(gateway.context(A)['tv']['titles'], True)
        self.assertEqual(gateway.capabilities_context(), {'doorbell': False, 'tv': {'titles': True}})
        self.assertEqual(self.events(), [{'event': 'tv_titles', 'state': 'on'}])
        engine_ = gateway.caps['tv-titles'].adapter
        self.assertIsInstance(engine_.catalogue, catalogue.Sample)
        self.assertEqual((engine_.family, engine_.services, engine_.port), ('samsung-tizen-2024', ('app_netflix', 'app_hulu'), 9451))
        # The catalogue's cache is the directory beside the recents file, the owner's only.
        cache = self.home / 'state' / 'tv-titles-cache'
        self.assertTrue(cache.is_dir())
        self.assertEqual(os.stat(cache).st_mode & 0o777, 0o700)
        for secret in ('192.0.2.20', '5a5a5a'):
            self.assertNotIn(secret, self.log.getvalue())
        # The capabilities are announced in the order they always were, titles last.
        self.assertEqual([c.NAME for c in gateway.capability_list()], ['tv', 'tv-titles'])

    def test_from_the_options(self):
        gateway, description = self.build(*self.options(self.titles_file()))
        self.assertIn('tv-titles', gateway.caps)
        self.assertEqual(description['tv-titles']['state'], self.state)

    def test_without_the_flag_or_the_file_the_gateway_is_as_before(self):
        self.titles_file()
        for words in (['--room', self.room(titles=False)], ['--tv-config', str(self.home / 'tv.json'), '--tv-extra-keys', 'app_netflix,app_hulu']):
            gateway, description = self.build(*words)
            self.assertIsNone(description['tv-titles'])
            self.assertNotIn('tv-titles', gateway.caps)
            self.assertNotIn('titles', gateway.context(A)['tv'])
            self.assertEqual(gateway.capabilities_context(), {'doorbell': False})
            self.assertIsNone(gateway.tv.key_seen)
            self.assertIsNone(gateway.tv.state_seen)
        self.assertEqual(self.events(), [])
        self.assertFalse((self.home / 'state' / 'tv-titles-cache').exists())
        os.unlink(self.home / 'tvtitles.json')
        gateway, description = self.build('--room', self.room())
        self.assertNotIn('tv-titles', gateway.caps)
        self.assertEqual(self.events(), [{'event': 'tv_titles', 'state': 'off', 'reason': 'no titles file'}])

    def test_a_file_the_gateway_does_not_take_leaves_it_off(self):
        cases = {'readable by others': (0o644, {}), 'an extra field': (0o600, {'payload': '{}'}), 'not an address': (0o600, {'host': 'tv.local'}),
                 'a family the launch table does not name': (0o600, {'family': 'samsung-tizen-2019'}),
                 'a port outside the range': (0o600, {'helper': {'key': '5a' * 32, 'port': 8080}}),
                 'a short key': (0o600, {'helper': {'key': '5a' * 8, 'port': 9451}}),
                 'a service that is not an app key': (0o600, {'services': ['netflix']}),
                 'a catalogue that is not built': (0o600, {'catalogue': {'source': 'watchmode', 'country': 'US'}})}
        for name, (mode, change) in cases.items():
            with self.subTest(name):
                self.log.truncate(0)
                self.log.seek(0)
                self.titles_file(mode, **change)
                gateway, _ = self.build('--room', self.room())
                self.assertNotIn('tv-titles', gateway.caps)
                self.assertEqual([e['state'] for e in self.events()], ['off'])
                for secret in ('tv.local', '5a5a5a', '192.0.2.20'):
                    self.assertNotIn(secret, self.log.getvalue())

    def test_a_family_with_no_proven_row_searches_and_links_nothing(self):
        # A TV whose line the table names before any row is tried on it: titles on, every offer the app only.
        import tv_launch
        from unittest import mock
        data = json.loads(tv_launch.TABLE.read_text(encoding='utf-8'))
        data['families']['samsung-tizen-2099'] = 'a line with no row tried yet'
        with mock.patch.object(tv_launch, 'load', return_value=tv_launch.Table(data)):
            self.titles_file(family='samsung-tizen-2099')
            gateway, _ = self.build('--room', self.room())
        self.assertIn('tv-titles', gateway.caps)
        engine = gateway.caps['tv-titles'].adapter
        for key, row in engine.table.rows.items():
            self.assertFalse(engine.linked({'service': row.app, 'row': key, 'id': 'x'}), key)
        self.assertEqual(engine.table.enabled('samsung-tizen-2099'), [])

    def test_a_recents_file_that_is_not_ours_leaves_it_off(self):
        self.titles_file()
        Path(self.state).write_text('{"version": 1, "tv": "another_tv", "recent": []}')
        os.chmod(self.state, 0o600)
        gateway, _ = self.build('--room', self.room())
        self.assertNotIn('tv-titles', gateway.caps)
        self.assertEqual([e['state'] for e in self.events()], ['off'])
        self.assertEqual(json.loads(Path(self.state).read_text())['tv'], 'another_tv')         # and it is not touched

    def test_the_options_need_the_tv_and_each_other(self):
        path = self.titles_file()
        with self.assertRaisesRegex(ValueError, '--tv-titles needs --tv-config'):
            self.build('--tv-titles', path, '--tv-titles-state', self.state)
        with self.assertRaisesRegex(ValueError, '--tv-titles needs --tv-titles-state'):
            self.build('--tv-config', str(self.home / 'tv.json'), '--tv-extra-keys', 'app_netflix,app_hulu', '--tv-titles', path)
        with self.assertRaisesRegex(ValueError, '--tv-titles-state needs --tv-titles'):
            self.build('--tv-config', str(self.home / 'tv.json'), '--tv-extra-keys', 'app_netflix,app_hulu', '--tv-titles-state', self.state)
        done = subprocess.run([sys.executable, str(HERE / 'server.py'), '--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k', '--tv-titles', path,
                               '--tv-titles-state', self.state], capture_output=True, text=True)
        self.assertEqual(done.returncode, 2)
        self.assertIn('--tv-titles needs --tv-config', done.stderr)
        self.assertIn('--tv-titles', subprocess.run([sys.executable, str(HERE / 'server.py'), '--help'], capture_output=True, text=True).stdout)

    def test_the_room_file_and_the_options_say_the_same(self):
        path = self.titles_file()
        base = ['--credentials', 'd', '--interface', 'i', '--cert', 'c', '--key', 'k']
        new = room.describe(server.parser().parse_args(base + ['--room', self.room()]))
        old = room.describe(server.parser().parse_args(base + self.options(path)))
        self.assertEqual(new['tv-titles'], old['tv-titles'])
        description, files, states, _ = room.room_file_of(server.parser().parse_args(base + self.options(path)), 'den', str(self.home / 'state'))
        self.assertEqual(description['capabilities']['tv'], {'config': 'tv.json', 'extra_keys': ['app_netflix', 'app_hulu'], 'titles': True})
        self.assertEqual((files['tvtitles.json'], states['tv-titles.json']), (path, self.state))
        # With --room, the options it stands for are not taken beside it.
        with self.assertRaisesRegex(ValueError, '--room is not taken with --tv-titles'):
            room.describe(server.parser().parse_args(base + ['--room', self.room(), '--tv-titles', path]))


if __name__ == '__main__':
    unittest.main()
