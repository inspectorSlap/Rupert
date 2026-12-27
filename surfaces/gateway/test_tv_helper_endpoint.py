"""The helper's endpoint (gateway/tv_helper_endpoint.py) over real sockets on this machine: one
job once to the TV's address and nobody else, small bounded requests, nothing learned by asking.

Run: python3 -m unittest test_tv_helper_endpoint (from this directory)
"""
import asyncio, contextlib, io, json, sys, unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import tv_helper_endpoint as endpoint  # noqa: E402
import tv_launch  # noqa: E402
import tv_titles  # noqa: E402

KEY = bytes(range(32))
TAG = tv_launch.load().tag_for('samsung-tizen-2024')
UUID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
NONCE = 'ab' * 16


class Case(unittest.IsolatedAsyncioTestCase):
    tv_host = '127.0.0.1'

    async def asyncSetUp(self):
        self.out = contextlib.redirect_stdout(io.StringIO())
        self.log = self.out.__enter__()
        self.channel = tv_titles.Channel(KEY, TAG)
        self.endpoint = endpoint.Endpoint(self.channel, self.tv_host, 0, '127.0.0.1')
        self.server = await asyncio.start_server(self.endpoint.client, '127.0.0.1', 0, limit=endpoint.HEAD_BYTES + 64)
        self.port = self.server.sockets[0].getsockname()[1]

    async def asyncTearDown(self):
        self.server.close()
        await self.server.wait_closed()
        self.out.__exit__(None, None, None)
        for secret in (KEY.hex(), UUID, NONCE):
            self.assertNotIn(secret, self.log.getvalue())

    async def raw(self, data, wait=5):
        """Send bytes, read to the end: (status or None, headers, body)."""
        reader, writer = await asyncio.open_connection('127.0.0.1', self.port)
        writer.write(data)
        await writer.drain()
        try:
            answer = await asyncio.wait_for(reader.read(), wait)
        except ConnectionResetError:
            answer = b''                    # closed on us with our bytes unread: nothing was said
        writer.close()
        with contextlib.suppress(ConnectionError):
            await writer.wait_closed()
        if not answer:
            return None, {}, b''
        head, _, body = answer.partition(b'\r\n\r\n')
        lines = head.decode('ascii').split('\r\n')
        headers = dict(line.split(': ', 1) for line in lines[1:])
        self.assertEqual(int(headers['Content-Length']), len(body))
        return int(lines[0].split()[1]), headers, body

    async def get(self, target):
        return await self.raw(('GET %s HTTP/1.1\r\nHost: gateway\r\n\r\n' % target).encode())

    async def post(self, body, target='/v1/report', length=None):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        head = 'POST %s HTTP/1.1\r\nHost: gateway\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n' % (target, len(raw) if length is None else length)
        return await self.raw(head.encode() + raw)

    def report(self, job, outcome='launched', detail='', key=KEY):
        return {'job': job['job'], 'outcome': outcome, 'detail': detail, 'mac': tv_titles.report_mac(key, job['job'], outcome, detail)}


class TheTv(Case):
    async def test_the_one_job_once_then_idle(self):
        self.channel.arm('hulu', UUID)
        status, headers, body = await self.get('/v1/job?n=' + NONCE)
        self.assertEqual(status, 200)
        job = json.loads(body)
        self.assertEqual((job['row'], job['id'], job['n'], job['tag']), ('hulu', UUID, NONCE, TAG))
        self.assertEqual(job['mac'], tv_titles.job_mac(KEY, job['job'], 'hulu', UUID, NONCE, TAG))
        self.assertEqual(sorted(job), ['id', 'job', 'mac', 'n', 'row', 'tag'])
        self.assertEqual((headers['Content-Type'], headers['Cache-Control'], headers['Connection'], headers['Access-Control-Allow-Origin']),
                         ('application/json', 'no-store', 'close', '*'))
        self.assertTrue(await self.channel.collected())
        # A second ask, with the same nonce or another, learns nothing.
        for nonce in (NONCE, 'cd' * 16):
            self.assertEqual((await self.get('/v1/job?n=' + nonce))[::2], (200, b'{"idle": true}'))
        self.assertEqual(self.endpoint.served, 1)

    async def test_idle_looks_the_same_whatever_the_reason(self):
        idle = (200, b'{"idle": true}')
        self.assertEqual((await self.get('/v1/job?n=' + NONCE))[::2], idle)             # nothing out
        self.channel.arm('hulu', UUID, 0.01)
        await asyncio.sleep(0.05)
        self.assertEqual((await self.get('/v1/job?n=' + NONCE))[::2], idle)             # its window is over
        self.channel.arm('hulu', UUID)
        self.assertEqual((await self.get('/v1/job?n=' + NONCE + '&t=1765400000'))[0], 200)   # a cache-busting item is allowed

    async def test_the_report_of_the_job_served_is_taken_and_every_report_is_answered_alike(self):
        self.channel.arm('hulu', UUID)
        job = json.loads((await self.get('/v1/job?n=' + NONCE))[2])
        for forged in (self.report(job, key=bytes(32)), dict(self.report(job), outcome='error'), {'job': job['job']}, 'launched', None):
            self.assertEqual((await self.post(forged))[::2], (204, b''))
        self.assertIsNone(await self.channel.reported(0.01))
        self.assertEqual((await self.post(self.report(job)))[::2], (204, b''))
        self.assertEqual(await self.channel.reported(0.01), 'launched')
        self.assertEqual((await self.post(self.report(job, 'error')))[::2], (204, b''))      # a second one changes nothing
        self.assertEqual(await self.channel.reported(0.01), 'launched')
        self.assertEqual((await self.post(b'not json at all'))[0], 204)

    async def test_the_preflight_of_the_web_engine(self):
        status, headers, body = await self.raw(b'OPTIONS /v1/report HTTP/1.1\r\nOrigin: file://\r\nAccess-Control-Request-Method: POST\r\n\r\n')
        self.assertEqual((status, body), (204, b''))
        self.assertEqual((headers['Access-Control-Allow-Origin'], headers['Access-Control-Allow-Headers']), ('*', 'Content-Type'))

    async def test_anything_else_is_not_found_or_refused(self):
        self.channel.arm('hulu', UUID)
        for target in ('/', '/v1/job', '/v1/job?n=short', '/v1/job?n=' + 'XY' * 16, '/v1/job?nonce=' + NONCE, '/v1/jobs?n=' + NONCE,
                       '/v1/job?n=' + NONCE + '&x=<script>', '/next', '/v1/report'):
            self.assertEqual((await self.get(target))[0], 404, target)
        self.assertEqual((await self.post({}, target='/result'))[0], 404)
        for data in (b'DELETE /v1/job HTTP/1.1\r\n\r\n', b'GET /v1/job?n=' + NONCE.encode() + b' HTTP/2\r\n\r\n', b'GET\r\n\r\n', b'\r\n\r\n'):
            self.assertEqual((await self.raw(data))[0], 400, data)
        self.assertFalse(self.channel.job['served'])                # none of that collected the job

    async def test_bodies_are_bounded_and_must_say_their_length(self):
        self.assertEqual((await self.post(b'x' * 513))[0], 413)
        self.assertEqual((await self.post(b'{}', length=9999))[0], 413)
        self.assertEqual((await self.post(b'{}', length=100000))[0], 400)
        self.assertEqual((await self.raw(b'POST /v1/report HTTP/1.1\r\n\r\n{}'))[0], 400)
        self.assertEqual((await self.raw(b'POST /v1/report HTTP/1.1\r\nContent-Length: abc\r\n\r\n{}'))[0], 400)
        self.assertEqual((await self.post(b'x' * 512))[0], 204)

    async def test_a_head_that_is_too_long_or_too_slow_gets_nothing(self):
        self.assertEqual(await self.raw(b'GET /v1/job?n=' + NONCE.encode() + b' HTTP/1.1\r\nX: ' + b'a' * 4096 + b'\r\n\r\n'), (None, {}, b''))
        with mock.patch.object(endpoint, 'READ_SECONDS', 0.05):
            self.assertEqual(await self.raw(b'GET /v1/job?n=' + NONCE.encode() + b' HTTP/1.1\r\n'), (None, {}, b''))    # never finished
            self.assertEqual(await self.raw(b'POST /v1/report HTTP/1.1\r\nContent-Length: 20\r\n\r\n{}'), (None, {}, b''))  # a body that never comes

    async def test_at_most_six_asks_a_minute(self):
        for _ in range(endpoint.ASKS_A_MINUTE):
            self.assertEqual((await self.get('/v1/job?n=' + NONCE))[0], 200)
        self.channel.arm('hulu', UUID)
        self.assertEqual((await self.get('/v1/job?n=' + NONCE))[0], 429)
        self.assertFalse(self.channel.job['served'])

    async def test_at_most_twenty_four_requests_a_minute(self):
        for _ in range(endpoint.REQUESTS_A_MINUTE):
            self.assertEqual((await self.raw(b'OPTIONS /v1/report HTTP/1.1\r\n\r\n'))[0], 204)
        self.assertEqual((await self.raw(b'OPTIONS /v1/report HTTP/1.1\r\n\r\n'))[0], 429)

    async def test_at_most_four_connections_at_once(self):
        held = [await asyncio.open_connection('127.0.0.1', self.port) for _ in range(endpoint.CONNECTIONS_MOST)]
        await asyncio.sleep(0.05)
        self.assertEqual(await self.get('/v1/job?n=' + NONCE), (None, {}, b''))
        for _, writer in held:
            writer.close()
        await asyncio.sleep(0.05)
        self.assertEqual((await self.get('/v1/job?n=' + NONCE))[0], 200)


class NotTheTv(Case):
    tv_host = '192.0.2.20'              # the TV is elsewhere: this machine's own address is not it

    async def test_any_other_address_gets_no_byte_and_collects_nothing(self):
        self.channel.arm('hulu', UUID)
        self.assertEqual(await self.get('/v1/job?n=' + NONCE), (None, {}, b''))
        self.assertEqual(await self.raw(b'OPTIONS / HTTP/1.1\r\n\r\n'), (None, {}, b''))
        self.assertEqual(await self.post({'job': 'a' * 32}), (None, {}, b''))
        self.assertFalse(self.channel.job['served'])
        self.assertEqual(self.endpoint.served, 0)


class Listening(unittest.IsolatedAsyncioTestCase):
    async def test_it_binds_says_so_and_serves(self):
        import socket
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
        channel = tv_titles.Channel(KEY, TAG)
        one = endpoint.Endpoint(channel, '127.0.0.1', port, '127.0.0.1')
        with contextlib.redirect_stdout(io.StringIO()) as said:
            task = asyncio.ensure_future(one.serve())
            await asyncio.sleep(0.1)
            reader, writer = await asyncio.open_connection('127.0.0.1', port)
            writer.write(b'GET /v1/job?n=' + NONCE.encode() + b' HTTP/1.1\r\n\r\n')
            answer = await asyncio.wait_for(reader.read(), 5)
            writer.close()
            # A second listener on the same port cannot bind: OSError, for the capability to report.
            with self.assertRaises(OSError):
                await endpoint.Endpoint(channel, '127.0.0.1', port, '127.0.0.1').serve()
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(answer.endswith(b'{"idle": true}'))
        self.assertEqual(said.getvalue().strip(), '{"event": "tv_titles", "state": "listening"}')


if __name__ == '__main__':
    unittest.main()
