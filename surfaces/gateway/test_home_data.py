"""The weather from RupertHome (gateway/home_data.py, gateway/capabilities/home_data.py;
protocol/home-data-v1.md): the fetch against a fake answer, what is kept across a restart, what a
tablet is told, and sessions over the real TLS transport. Nothing leaves this machine, and every
answer is the contract's synthetic one.

Run: python3 -m unittest test_home_data (from this directory)
"""
import argparse, asyncio, contextlib, copy, email.message, io, json, os, secrets, ssl, sys, tempfile, unittest, urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import home_data  # noqa: E402
import protocol_validators as pv  # noqa: E402
import room  # noqa: E402
import server  # noqa: E402
import test_transport  # noqa: E402

FIXTURES = HERE.parent / 'protocol' / 'home-data' / 'fixtures'
NOW = datetime(2026, 12, 6, 22, 42, tzinfo=timezone.utc)          # the fixtures' time
CONFIG = {'base_url': 'https://us-central1-example-house.cloudfunctions.net/house', 'token': 'x' * 43}
TAKES = ['light-state-v1', 'home-data-v1']
INTERFACE = {'version': 1, 'title': 'Kitchen', 'controls': [{'id': 'relax', 'type': 'toggle', 'label': 'Relax', 'value': False}]}


def fixture(name):
    return json.loads((FIXTURES / (name + '.json')).read_text())


def bundle(*envelopes):
    return json.dumps({'version': 1, 'topics': list(envelopes)}).encode()


class Answer(io.BytesIO):
    status = 200

    def __init__(self, raw, tag='"tag-1"', kind='application/json'):
        super().__init__(raw)
        self.headers = email.message.Message()
        self.headers['Content-Type'] = kind
        if tag:
            self.headers['ETag'] = tag


class FakeCloud:
    """Stands in for urllib's opener: each item is an Answer's bytes, an int (an HTTP error) or an exception."""
    def __init__(self, *answers):
        self.answers = list(answers)
        self.requests = []

    def open(self, request, timeout):
        self.requests.append(request)
        answer = self.answers.pop(0)
        if isinstance(answer, int):
            raise urllib.error.HTTPError(request.full_url, answer, 'no', {}, io.BytesIO(b'body'))
        if isinstance(answer, Exception):
            raise answer
        return answer if isinstance(answer, Answer) else Answer(answer)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = str(Path(self.tmp.name) / 'home-data.json')
        self.now, self.mono, self.clock = NOW, 1000.0, True
        self.log = io.StringIO()
        out = contextlib.redirect_stdout(self.log)
        out.__enter__()
        self.addCleanup(out.__exit__, None, None, None)

    def data(self, *answers):
        data = home_data.HomeData(dict(CONFIG), self.state, clock_set=lambda: self.clock, now=lambda: self.now, monotonic=lambda: self.mono)
        data.opener = FakeCloud(*answers)
        return data

    def later(self, seconds):
        self.now += timedelta(seconds=seconds)
        self.mono += seconds

    def said(self):
        return [json.loads(line).get('state', json.loads(line)['event']) for line in self.log.getvalue().splitlines()]


class Fetch(Base):
    def test_the_weather_becomes_the_tablets_frame_and_carries_no_text(self):
        data = self.data(bundle(fixture('weather-ok')))
        self.assertIsNone(data.frame())
        data.refresh()
        frame = data.frame()
        pv.check('home-data-v1', 'home_data', frame, None)
        source = fixture('weather-ok')
        self.assertEqual((frame['state'], frame['fetched_at']), ('fresh', source['fetchedAt']))
        self.assertEqual(frame['data']['current'], source['data']['current'])
        self.assertEqual(frame['data']['daily'], source['data']['daily'])
        self.assertNotIn(source['data']['location'], json.dumps(frame))
        request = data.opener.requests[0]
        self.assertEqual((request.full_url, request.get_method()), (CONFIG['base_url'] + '/home-data', 'GET'))
        self.assertEqual(request.get_header('Authorization'), 'Bearer ' + CONFIG['token'])

    def test_every_valid_fixture_makes_a_frame_the_contract_takes(self):
        for name in ('weather-ok', 'weather-stale', 'bundle-ok'):
            with self.subTest(name):
                doc = fixture(name)
                raw = json.dumps(doc).encode() if name == 'bundle-ok' else bundle(doc)
                data = self.data(raw)
                data.refresh()
                pv.check('home-data-v1', 'home_data', data.frame(), None)
                os.unlink(self.state)

    def test_it_goes_stale_by_its_age_and_by_the_publishers_word_and_never_away(self):
        down = fixture('weather-unavailable')
        down['revision'] = fixture('weather-ok')['revision'] + 1
        data = self.data(bundle(fixture('weather-ok')), OSError(), bundle(down))
        data.refresh()
        self.later(2 * 3600)
        data.refresh()
        self.assertEqual(data.frame()['state'], 'stale')
        good = data.frame()['data']
        down['fetchedAt'] = self.now.strftime('%Y-%m-%dT%H:%M:%SZ')
        data.opener.answers = [bundle(down)]
        data.refresh()
        self.assertEqual((data.frame()['state'], data.frame()['data']), ('stale', good))

    def test_nothing_newer_costs_a_304_and_changes_nothing(self):
        data = self.data(bundle(fixture('weather-ok')), 304)
        data.refresh()
        before = data.frame()
        data.refresh()
        self.assertEqual(data.opener.requests[1].get_header('If-none-match'), '"tag-1"')
        self.assertEqual(data.frame(), before)
        self.assertEqual(self.said(), ['live'])

    def test_no_failure_leaves_the_fetch_or_says_more_than_a_word(self):
        good = bundle(fixture('weather-ok'))
        bad = fixture('weather-ok')
        bad['data']['current']['temp'] = 'SECRET WORDS'
        answers = [good, 401, 500, OSError('SECRET WORDS'), b'SECRET WORDS', Answer(good, kind='text/html'), bundle(bad), b'x' * 80000, RuntimeError('SECRET WORDS'),
                   bundle(fixture('weather-invalid-time-future'))]
        data = self.data(*answers)
        data.refresh()
        before = data.frame()
        for _ in answers[1:]:
            data.refresh()
            self.assertEqual(data.frame(), before)
        self.assertEqual(self.said()[:4], ['live', 'credential_refused', 'refused', 'unreachable'])
        self.assertEqual(data.opener.answers, [])
        self.assertNotIn('SECRET', self.log.getvalue())
        self.assertNotIn(CONFIG['token'], self.log.getvalue())
        self.assertNotIn('cloudfunctions', self.log.getvalue())

    def test_a_calendar_beside_it_is_not_kept_or_sent(self):
        data = self.data(json.dumps(fixture('bundle-ok')).encode())
        data.refresh()
        self.assertEqual(set(data.records), {'weather'})
        self.assertNotIn('calendar', Path(self.state).read_text())

    def test_the_clock_not_set_is_stale_never_fresh(self):
        self.clock = False
        data = self.data(bundle(fixture('weather-ok')))
        data.refresh()
        self.assertEqual(data.frame()['state'], 'stale')


class Kept(Base):
    def test_a_restart_shows_the_last_good_copy_by_its_real_age_and_an_older_one_never_wins(self):
        self.data(bundle(fixture('weather-ok'))).refresh()
        self.assertEqual(os.stat(self.state).st_mode & 0o777, 0o600)
        self.mono = 5.0                         # the machine restarted: monotonic time began again
        older = fixture('weather-ok')
        older['revision'] -= 1
        older['data']['current']['temp'] = 99
        again = self.data(bundle(older))
        self.assertEqual(again.frame()['state'], 'fresh')
        again.refresh()
        self.assertNotEqual(again.frame()['data']['current']['temp'], 99)
        self.later(5 * 3600)
        self.assertEqual(self.data().frame()['state'], 'stale')

    def test_a_kept_file_that_is_not_one_is_no_copy_and_the_next_fetch_replaces_it(self):
        for text in ('', '[]', '{"version":1,"topics":{"weather":{"revision":1,"status":"ok","good":{"topic":"weather"}}}}', '{"version":1,"topics":{"weather":7}}'):
            with self.subTest(text):
                Path(self.state).write_text(text)
                os.chmod(self.state, 0o600)
                data = self.data(bundle(fixture('weather-ok')))
                self.assertIsNone(data.frame())
                data.refresh()
                self.assertEqual(self.data().frame()['state'], 'fresh')

    def test_a_copy_others_may_read_is_not_taken(self):
        self.data(bundle(fixture('weather-ok'))).refresh()
        os.chmod(self.state, 0o644)
        self.assertIsNone(self.data().frame())

    def test_a_disk_that_cannot_keep_it_does_not_hide_it(self):
        data = self.data(bundle(fixture('weather-ok')))
        data.store.path = Path(self.tmp.name) / 'gone' / 'home-data.json'
        data.refresh()
        self.assertEqual(data.frame()['state'], 'fresh')


class Config(Base):
    def test_only_ruperthomes_endpoint_and_a_whole_credential(self):
        home_data.parse_config(dict(CONFIG))
        for change in ({'base_url': 'http://us-central1-example-house.cloudfunctions.net/house'}, {'base_url': 'https://example.com/house'},
                       {'base_url': CONFIG['base_url'] + '?a=1'}, {'base_url': CONFIG['base_url'].replace('//', '//user:word' + '@')},
                       {'base_url': 'https://us-central1-example-house.cloudfunctions.net.example.com/house'}, {'token': 'short'}, {'token': 'x' * 43 + '\n'}, {'token': 7}, {'more': 'x'}):
            with self.subTest(change), self.assertRaises(ValueError):
                home_data.parse_config({**CONFIG, **change})

    def test_a_redirect_never_carries_the_credential_on(self):
        self.assertIsNone(home_data.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://example.com'))

    def test_without_its_file_or_with_a_bad_one_the_gateway_runs_without_weather(self):
        build = server.CLASSES['home-data'].build
        self.assertIsNone(build({}, {}, INTERFACE))
        config = Path(self.tmp.name) / 'homedata.json'
        wanted = {'home-data': {'config': str(config), 'state': self.state}}
        self.assertIsNone(build(wanted, {}, INTERFACE))
        config.write_text(json.dumps({**CONFIG, 'token': 'short'}))
        os.chmod(config, 0o600)
        self.assertIsNone(build(wanted, {}, INTERFACE))
        config.write_text(json.dumps(CONFIG))
        os.chmod(config, 0o644)
        self.assertIsNone(build(wanted, {}, INTERFACE))
        os.chmod(config, 0o600)
        self.assertIsNotNone(build(wanted, {}, INTERFACE))
        self.assertEqual(self.said(), ['off'] * 3)

    def test_the_room_file_and_the_options_describe_the_same(self):
        here = Path(self.tmp.name)
        obj = {'version': 1, 'room': 'kitchen', 'state': '/var/lib/rupert-gateway-kitchen-cache', 'capabilities': {'home-data': {'config': 'homedata.json'}}}
        args = room.options_of(room.parse_room(obj), here)
        want = {'config': str(here / 'homedata.json'), 'state': '/var/lib/rupert-gateway-kitchen-cache/home-data.json'}
        self.assertEqual(room.from_options(args)['home-data'], want)
        back, files, states, _ = room.room_file_of(args, 'kitchen', obj['state'])
        self.assertEqual(back, obj)
        self.assertEqual((files, states), ({'homedata.json': want['config']}, {'home-data.json': want['state']}))
        for given in ({'home_data': 'x'}, {'home_data_state': 'x'}):
            with self.assertRaises(ValueError):
                room.start_home_data(argparse.Namespace(**given))


async def read(reader):
    line = await asyncio.wait_for(reader.readline(), 5)
    if not line:
        raise ConnectionError('closed')
    return json.loads(line)


class Sessions(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.out = contextlib.redirect_stdout(io.StringIO())
        self.out.__enter__()
        await test_transport.TransportTests.asyncSetUp(self)
        self.now = NOW
        self.data = home_data.HomeData(dict(CONFIG), str(self.root / 'home-data.json'), clock_set=lambda: True, now=lambda: self.now,
                                       monotonic=lambda: (self.now - NOW).total_seconds())
        self.gateway = server.Gateway({'test-tablet': self.token, 'tablet-b': self.other()}, INTERFACE, home_data=self.data)

    def other(self):
        self.token_b = secrets.token_urlsafe(32)
        return self.token_b

    async def asyncTearDown(self):
        await test_transport.TransportTests.asyncTearDown(self)
        self.out.__exit__(None, None, None)

    async def session(self, actions, ident='test-tablet', token=None):
        reader, writer = await asyncio.open_connection('127.0.0.1', self.port, ssl=ssl.create_default_context(cafile=str(self.ca)), server_hostname='localhost')
        self.addAsyncCleanup(self.shut, writer)
        for frame in ({'v': 1, 'type': 'hello', 'device_id': ident, 'token': token or self.token},
                      {'v': 1, 'type': 'capabilities', 'runtime': 'rupert-surface/0.1-dev', 'schema_versions': [1], 'controls': ['text'], 'actions': actions},
                      {'v': 1, 'type': 'ping'}):
            writer.write(json.dumps(frame).encode() + b'\n')
        await writer.drain()
        self.assertEqual((await read(reader))['type'], 'snapshot')
        return reader

    async def shut(self, writer):
        writer.close()
        with contextlib.suppress(Exception):
            await writer.wait_closed()

    async def test_only_a_tablet_that_takes_it_is_told_then_once_for_each_change(self):
        self.data.opener = FakeCloud(bundle(fixture('weather-ok')))
        self.data.refresh()
        weather, plain = await self.session(TAKES), await self.session(['light-state-v1'], 'tablet-b', self.token_b)
        first = await read(weather)
        self.assertEqual((first['type'], first['state']), ('home_data', 'fresh'))
        self.assertEqual((await read(weather))['type'], 'pong')
        self.assertEqual((await read(plain))['type'], 'pong')
        relay = self.gateway.caps['home-data']
        await relay.broadcast()
        self.assertEqual((await read(weather))['state'], 'fresh')
        await relay.broadcast()                                     # the same again: not sent
        self.now += timedelta(hours=2)
        await relay.broadcast()
        self.assertEqual((await read(weather))['state'], 'stale')
        with self.assertRaises(asyncio.TimeoutError):
            await asyncio.wait_for(plain.readline(), .1)

    async def test_before_anything_has_arrived_nothing_is_sent(self):
        reader = await self.session(TAKES)
        self.assertEqual((await read(reader))['type'], 'pong')

    async def test_a_gateway_without_weather_still_takes_the_tablet(self):
        self.gateway.caps.pop('home-data')
        reader = await self.session(TAKES)
        self.assertEqual((await read(reader))['type'], 'pong')

    async def test_the_poll_fetches_tells_and_waits_about_a_minute(self):
        self.data.opener = FakeCloud(bundle(fixture('weather-ok')))
        reader = await self.session(TAKES)
        self.assertEqual((await read(reader))['type'], 'pong')
        (poll,) = self.gateway.caps['home-data'].tasks()
        task = asyncio.create_task(poll)
        self.assertEqual((await read(reader))['type'], 'home_data')
        await asyncio.sleep(.05)
        self.assertFalse(task.done())
        self.assertEqual(len(self.data.opener.requests), 1)
        task.cancel()
        self.assertTrue(all(50 <= self.data.pause() <= 70 for _ in range(50)))


if __name__ == '__main__':
    unittest.main()
