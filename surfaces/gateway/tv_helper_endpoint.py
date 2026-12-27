"""The helper's endpoint: the one small HTTP listener a room's gateway has for the helper app on
its TV (tv-titles-v1; the helper is tv/helper/main.js).

    GET  /v1/job?n=<nonce>   the one signed job, if one is out for collection now; else {"idle": true}
    POST /v1/report          the helper's signed report for the job it was served; always 204
    OPTIONS *                the web engine's preflight for the POST; 204

It is a thin wrapper: what a job is, when it may be collected (once, inside its window) and which
report is taken (the first, correctly signed, for the job served) are tv_titles.Channel's. Here:

- **Only the TV.** A connection from any address but the TV's (the private file's `host`) is
  closed without a byte. (The Pi's firewall, pi/firewall/, admits the home network to ports
  9443 to 9459; narrowing this port to the TV's address there is a possible hardening.)
- **Small and short.** A request head of at most 2048 bytes and a body of at most 512, three
  seconds to send them, at most four connections at once, at most 24 requests and six asks for a
  job a minute; one request per connection. Anything else is closed or answered 4xx.
- **Nothing to learn by asking.** With no job out, to a second ask, to a bad nonce or after the
  window the answer is the same {"idle": true}. A report that is not taken is answered like one
  that is. Nothing here is logged but counts and states.

Why plain HTTP with an HMAC, and not TLS: the gateway's own listener uses the private CA, and a
packaged web app on the TV cannot be given a CA to trust (its web engine uses the TV's store);
a certificate from a public CA would need a public name for a home address. So the job is
authenticated, not hidden: it is signed with a key only this TV's helper build and this gateway
hold, bound to the helper's fresh nonce, served once and good for ten seconds, and it can name
only a row of the reviewed launch table and an id that fits it. What that leaves: a device on
the home network that can read others' traffic could see which service and id were opened
(not the key); and any device there can already open any app on the TV, whose own API has no
login. Encrypting the job with the same key is possible later without changing the gateway's
side of the wire.
"""
import asyncio, collections, json, re

HEAD_BYTES = 2048
BODY_BYTES = 512
READ_SECONDS = 3
CONNECTIONS_MOST = 4
REQUESTS_A_MINUTE = 24
ASKS_A_MINUTE = 6
REQUEST = re.compile(rb'(GET|POST|OPTIONS) (/[!-~]{0,255}) HTTP/1\.[01]')
JOB = re.compile(r'/v1/job\?n=([0-9a-f]{16,64})(?:&[A-Za-z0-9_=.-]{0,64})?')
IDLE = b'{"idle": true}'
REASONS = {200: 'OK', 204: 'No Content', 400: 'Bad Request', 404: 'Not Found', 413: 'Payload Too Large', 429: 'Too Many Requests'}


def event(state, reason=None):
    record = {'event': 'tv_titles', 'state': state}
    if reason:
        record['reason'] = reason
    print(json.dumps(record), flush=True)


class Endpoint:
    """One TV's helper endpoint. `channel` is the engine's tv_titles.Channel."""

    def __init__(self, channel, tv_host, port, bind):
        self.channel, self.tv_host, self.port, self.bind = channel, tv_host, port, bind
        self.open = 0
        self.requests = collections.deque()
        self.asks = collections.deque()
        self.served = 0                 # jobs handed out, for tests and the trace

    async def serve(self):
        """Listen until cancelled. OSError if the address cannot be bound."""
        server = await asyncio.start_server(self.client, self.bind, self.port, limit=HEAD_BYTES + 64)
        sockets = getattr(server, 'sockets', None)
        if sockets:
            self.port = sockets[0].getsockname()[1]
        event('listening')
        async with server:
            await server.serve_forever()

    def allowed(self, times, most, now):
        while times and now - times[0] > 60:
            times.popleft()
        if len(times) >= most:
            return False
        times.append(now)
        return True

    async def client(self, reader, writer):
        peer = writer.get_extra_info('peername')
        try:
            # Only the TV; and only a few at once.
            if not isinstance(peer, tuple) or peer[0] != self.tv_host or self.open >= CONNECTIONS_MOST:
                return
            self.open += 1
            try:
                await self.answer(reader, writer)
            finally:
                self.open -= 1
        except (asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError, ValueError):
            pass
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except (ConnectionError, OSError):
                pass

    async def answer(self, reader, writer):
        head = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), READ_SECONDS)
        if len(head) > HEAD_BYTES:
            return
        lines = head.split(b'\r\n')
        found = REQUEST.fullmatch(lines[0])
        if not found:
            return await self.reply(writer, 400)
        now = asyncio.get_running_loop().time()
        if not self.allowed(self.requests, REQUESTS_A_MINUTE, now):
            return await self.reply(writer, 429)
        method, target = found.group(1), found.group(2).decode('ascii')
        if method == b'OPTIONS':
            return await self.reply(writer, 204)
        if method == b'GET':
            asked = JOB.fullmatch(target)
            if not asked:
                return await self.reply(writer, 404)
            if not self.allowed(self.asks, ASKS_A_MINUTE, now):
                return await self.reply(writer, 429)
            job = self.channel.collect(asked.group(1))
            if job is None:
                return await self.reply(writer, 200, IDLE)
            self.served += 1
            return await self.reply(writer, 200, json.dumps(job, separators=(',', ':')).encode('ascii'))
        if target != '/v1/report':
            return await self.reply(writer, 404)
        length = None
        for line in lines[1:]:
            name, _, value = line.partition(b':')
            if name.strip().lower() == b'content-length':
                length = value.strip()
        if length is None or not re.fullmatch(rb'[0-9]{1,4}', length):
            return await self.reply(writer, 400)
        if int(length) > BODY_BYTES:
            return await self.reply(writer, 413)
        raw = await asyncio.wait_for(reader.readexactly(int(length)), READ_SECONDS)
        try:
            body = json.loads(raw.decode('utf-8'))
        except ValueError:
            body = None
        self.channel.report(body)       # taken or not, the answer is the same
        return await self.reply(writer, 204)

    async def reply(self, writer, status, body=b''):
        head = ['HTTP/1.1 %d %s' % (status, REASONS[status]), 'Content-Length: %d' % len(body), 'Cache-Control: no-store',
                'Access-Control-Allow-Origin: *', 'Access-Control-Allow-Headers: Content-Type', 'Access-Control-Allow-Methods: GET, POST, OPTIONS',
                'Connection: close']
        if body:
            head.append('Content-Type: application/json')
        writer.write(('\r\n'.join(head) + '\r\n\r\n').encode('ascii') + body)
        await asyncio.wait_for(writer.drain(), READ_SECONDS)
