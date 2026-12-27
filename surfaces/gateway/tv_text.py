"""Typing into a Samsung TV's open text box: the gateway's own keyboard connection (tv-text-v1).

Contract: protocol/tv-text-v1.md. gateway/capabilities/tv_text.py makes one Keyboard per room TV with the keyboard
path (room.json tv_text and the private tvtext.json, or --tv-text). Standard library only, plus
the generated protocol validators.

What it does, per TV:
- Opens the TV's remote channel (wss://<tv>:8002/api/v2/channels/samsung.remote.control) under
  its own client name, NAME, with its own token, only while a tablet has the keyboard open, and
  closes it when the tablet closes the keyboard, when the session ends, or after IDLE seconds with
  nothing sent and nothing heard from the TV. It never polls and never reconnects on its own: a
  dropped connection is opened again only by the next request, and at most CONNECTS_PER_MINUTE
  attempts a minute are made.
- Sends text as Samsung's SendInputString (UTF-8 text in base64), preceded once per input by the
  custom.remote.textReceived broadcast, and the end of input as SendInputEnd; reports the TV's
  own keyboard opening and closing (ms.remote.imeStart / imeEnd) as `field`. These commands and
  events are those of the samsungtvws library Home Assistant uses (sources in the design README).
- Its own lane, apart from the key lane: one request written at a time, INTERVAL apart, one more
  may wait (WAIT_BEHIND at most), the rest refused. Nothing is sent twice.

Pairing: the TV issues a token when a person presses Allow on its prompt (`python3 tv_text.py pair`).
The token and the SHA-256 of the TV's certificate are kept in a pairing file that must be a
regular file owned by this process's user and readable by nobody else; its path comes from the
private configuration. The certificate cannot be checked against a CA (the TV's is
self-signed), so it is pinned at pairing and any other certificate is refused before anything,
the token included, is sent. Neither the token, the text, nor the TV's address is ever logged:
trace() takes only content-free fields.
"""
import argparse, asyncio, base64, functools, hashlib, hmac, json, os, re, secrets, ssl, stat, struct, sys, time, urllib.parse
import protocol_validators as pv

C = pv.CONSTANTS
NAME = 'Rupert keyboard'
PORT = 8002
CHANNEL = '/api/v2/channels/samsung.remote.control'
UNITS_MOST = C['tv_text_units_most']
LINKS = tuple(C['tv_text_links'])
OUTCOMES = tuple(C['tv_text_outcomes'])
IDLE = float(C['tv_text_idle_seconds'])
INTERVAL = C['tv_text_interval_ms'] / 1000
WAITING_MOST = C['tv_text_waiting_most']
WAIT_BEHIND = 1.0
CONNECTS_PER_MINUTE = C['tv_text_connects_per_minute_most']
CONNECT_SECONDS = float(C['tv_text_answer_seconds'])
PAIRING_SECONDS = float(C['tv_text_pairing_seconds'])
WRITE_SECONDS = float(C['tv_text_answer_seconds'])
MESSAGE_BYTES_MOST = 256 * 1024
HEADER_BYTES_MOST = 8192
PAIRING_FILE_BYTES_MOST = 4096
TOKEN = re.compile(r'[A-Za-z0-9_-]{1,128}')
FINGERPRINT = re.compile(r'[0-9a-f]{64}')
# Events the TV may send before it answers the connection (samsungtvws IGNORE_EVENTS_AT_STARTUP).
STARTUP_IGNORED = ('ed.edenTV.update', 'ms.voiceApp.hide', 'ms.remote.touchEnable', 'ms.remote.touchDisable')
IME_START, IME_END = 'ms.remote.imeStart', 'ms.remote.imeEnd'
GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'


def trace(stage, **fields):
    """Content-free diagnostics: never the text, the token, the address or a TV payload."""
    record = {'event': 'tv_text_trace', 'stage': stage, 'mono_ms': round(time.monotonic() * 1000)}
    allowed = {'tv', 'link', 'field', 'outcome', 'error', 'action', 'units', 'elapsed_ms'}
    record.update({k: v for k, v in fields.items() if k in allowed and (v is None or type(v) in (bool, int, float, str))})
    try:
        print(json.dumps(record, separators=(',', ':')), flush=True)
    except OSError:
        pass


def units(text):
    """Length in UTF-16 units, as the tablet counts. A lone surrogate is not text."""
    return len(text.encode('utf-16-le')) // 2


def valid_text(text):
    """A line the TV may be sent: 1..UNITS_MOST UTF-16 units, no control character. ValueError otherwise."""
    if not isinstance(text, str):
        raise ValueError('text')
    try:
        n = units(text)
    except UnicodeEncodeError:
        raise ValueError('text: not text') from None
    if not 1 <= n <= UNITS_MOST:
        raise ValueError('text: 1 to %d UTF-16 units' % UNITS_MOST)
    if re.search('[\x00-\x1f\x7f]', text):
        raise ValueError('text: a control character')
    return text


def valid_host(host):
    if not isinstance(host, str) or not re.fullmatch(r'[0-9]{1,3}(\.[0-9]{1,3}){3}', host) or any(int(p) > 255 for p in host.split('.')):
        raise ValueError('TV keyboard address: IPv4')
    return host


# ---- the pairing file ---------------------------------------------------------------------------

def read_pairing(path):
    """{'token', 'certificate_sha256'} from the pairing file, or None when there is none.
    ValueError (never naming the token) for anything but an owner-only regular file of exactly
    that shape."""
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    except FileNotFoundError:
        return None
    except OSError:
        raise ValueError('pairing file: not readable (a link is refused)') from None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('pairing file: not a regular file')
        if info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError('pairing file: must be owned by this user and readable by nobody else (0600)')
        data = os.read(fd, PAIRING_FILE_BYTES_MOST + 1)
    finally:
        os.close(fd)
    if len(data) > PAIRING_FILE_BYTES_MOST:
        raise ValueError('pairing file: too large')

    def pairs(items):
        if len({k for k, _ in items}) != len(items):
            raise ValueError('pairing file: a key is given twice')
        return dict(items)
    try:
        doc = json.loads(data.decode('utf-8'), object_pairs_hook=pairs, parse_constant=lambda c: (_ for _ in ()).throw(ValueError(c)))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ValueError('pairing file: not JSON') from None
    if not isinstance(doc, dict) or set(doc) != {'version', 'token', 'certificate_sha256'} or doc['version'] != 1 or type(doc['version']) is not int:
        raise ValueError('pairing file: {"version":1,"token":…,"certificate_sha256":…}')
    if not isinstance(doc['token'], str) or not TOKEN.fullmatch(doc['token']):
        raise ValueError('pairing file: the token is not one the TV issues')
    if not isinstance(doc['certificate_sha256'], str) or not FINGERPRINT.fullmatch(doc['certificate_sha256']):
        raise ValueError('pairing file: certificate_sha256 is 64 lower-case hex digits')
    return {'token': doc['token'], 'certificate_sha256': doc['certificate_sha256']}


def write_pairing(path, token, fingerprint):
    """Replace the pairing file atomically, created 0600. The directory must already exist."""
    if not TOKEN.fullmatch(token) or not FINGERPRINT.fullmatch(fingerprint):
        raise ValueError('pairing: not a token and a certificate fingerprint')
    folder = os.path.dirname(os.path.abspath(path))
    if os.stat(folder).st_mode & 0o022:
        raise ValueError('pairing file: its folder must not be writable by others')
    temporary = os.path.join(folder, '.%s.%s' % (os.path.basename(path), secrets.token_hex(6)))
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        os.write(fd, json.dumps({'version': 1, 'token': token, 'certificate_sha256': fingerprint}, separators=(',', ':')).encode('ascii') + b'\n')
        os.fsync(fd)
    except BaseException:
        os.close(fd)
        os.unlink(temporary)
        raise
    os.close(fd)
    os.replace(temporary, path)


# ---- a minimal WebSocket client over TLS (RFC 6455, client side, text messages) ------------------

class Closed(Exception):
    """The WebSocket is closed or broke."""


class WebSocket:
    def __init__(self, reader, writer):
        self.reader, self.writer = reader, writer
        self.closed = False

    @staticmethod
    def tls():
        # The TV's certificate is self-signed: no CA check here; the caller pins its SHA-256.
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        return context

    @classmethod
    async def connect(cls, host, port, target, check_certificate, timeout):
        """TLS to host:port; `check_certificate(der)` is called before any byte of the HTTP
        request is written and may raise. Then the WebSocket upgrade for `target`."""
        reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port, ssl=cls.tls(), limit=HEADER_BYTES_MOST), timeout)
        try:
            der = writer.get_extra_info('ssl_object').getpeercert(binary_form=True)
            check_certificate(der)
            key = base64.b64encode(secrets.token_bytes(16)).decode('ascii')
            request = ('GET %s HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                       'Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n') % (target, host, port, key)
            writer.write(request.encode('ascii'))
            await asyncio.wait_for(writer.drain(), timeout)
            head = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), timeout)
            lines = head.decode('latin-1').split('\r\n')
            if not re.fullmatch(r'HTTP/1\.1 101( .*)?', lines[0]):
                raise Closed('upgrade refused')
            headers = {}
            for line in lines[1:]:
                if ':' in line:
                    name, value = line.split(':', 1)
                    headers[name.strip().lower()] = value.strip()
            expected = base64.b64encode(hashlib.sha1((key + GUID).encode('ascii')).digest()).decode('ascii')
            if headers.get('upgrade', '').lower() != 'websocket' or not hmac.compare_digest(headers.get('sec-websocket-accept', ''), expected):
                raise Closed('not a WebSocket answer')
        except BaseException:
            writer.close()
            raise
        return cls(reader, writer)

    def frame(self, opcode, payload):
        head = bytes([0x80 | opcode])
        n = len(payload)
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack('!H', n)
        else:
            head += bytes([0x80 | 127]) + struct.pack('!Q', n)
        mask = secrets.token_bytes(4)
        return head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload))

    async def send(self, text, timeout=WRITE_SECONDS):
        if self.closed:
            raise Closed('closed')
        try:
            self.writer.write(self.frame(0x1, text.encode('utf-8')))
            await asyncio.wait_for(self.writer.drain(), timeout)
        except (OSError, asyncio.TimeoutError, ConnectionError) as error:
            self.abort()
            raise Closed('write') from error

    async def read_frame(self):
        b0, b1 = await self.reader.readexactly(2)
        if b1 & 0x80:
            raise Closed('a masked frame from the server')
        if b0 & 0x70:
            raise Closed('reserved bits')
        n = b1 & 0x7f
        if n == 126:
            n = struct.unpack('!H', await self.reader.readexactly(2))[0]
        elif n == 127:
            n = struct.unpack('!Q', await self.reader.readexactly(8))[0]
        if n > MESSAGE_BYTES_MOST:
            raise Closed('too large')
        return bool(b0 & 0x80), b0 & 0x0f, await self.reader.readexactly(n)

    async def receive(self):
        """The next text message. Answers pings; Closed on a close frame, an error or EOF."""
        parts, size, kind = [], 0, None
        try:
            while True:
                fin, opcode, payload = await self.read_frame()
                if opcode == 0x9:
                    self.writer.write(self.frame(0xA, payload))
                    continue
                if opcode == 0xA:
                    continue
                if opcode == 0x8:
                    if not self.closed:
                        self.writer.write(self.frame(0x8, payload[:2]))
                    raise Closed('closed by the TV')
                if opcode in (0x1, 0x2):
                    if kind is not None:
                        raise Closed('a new message inside a fragmented one')
                    kind = opcode
                elif opcode != 0x0 or kind is None:
                    raise Closed('an unknown frame')
                size += len(payload)
                if size > MESSAGE_BYTES_MOST:
                    raise Closed('too large')
                parts.append(payload)
                if fin:
                    data, was = b''.join(parts), kind
                    parts, size, kind = [], 0, None
                    if was == 0x1:
                        return data.decode('utf-8')
                    # Binary messages carry nothing this client uses.
        except Closed:
            self.abort()
            raise
        except (asyncio.IncompleteReadError, OSError, ConnectionError, UnicodeDecodeError) as error:
            self.abort()
            raise Closed('read') from error

    def abort(self):
        self.closed = True
        try:
            self.writer.close()
        except Exception:
            pass

    async def close(self):
        if not self.closed:
            self.closed = True
            try:
                self.writer.write(self.frame(0x8, struct.pack('!H', 1000)))
                await asyncio.wait_for(self.writer.drain(), 1)
            except Exception:
                pass
        try:
            self.writer.close()
        except Exception:
            pass


# ---- the Samsung remote channel -----------------------------------------------------------------

class Refused(Exception):
    """The TV refused this client, its certificate is not the pinned one, or there is no token."""


class Unavailable(Exception):
    """The TV did not answer as a TV would."""


class NoAnswer(Unavailable):
    """Connected, and then silent for as long as was waited."""


def fingerprint(der):
    return hashlib.sha256(der).hexdigest()


def target(token):
    query = {'name': base64.b64encode(NAME.encode('utf-8')).decode('ascii')}
    if token is not None:
        query['token'] = token
    return CHANNEL + '?' + urllib.parse.urlencode(query, quote_via=urllib.parse.quote, safe='')


def command_text(text):
    return json.dumps({'method': 'ms.remote.control', 'params': {
        'Cmd': base64.b64encode(text.encode('utf-8')).decode('ascii'), 'DataOfCmd': 'base64', 'TypeOfRemote': 'SendInputString'}}, separators=(',', ':'))


COMMAND_END = json.dumps({'method': 'ms.remote.control', 'params': {'TypeOfRemote': 'SendInputEnd'}}, separators=(',', ':'))
COMMAND_TEXT_RECEIVED = json.dumps({'method': 'ms.channel.emit', 'params': {'event': 'custom.remote.textReceived', 'to': 'broadcast'}}, separators=(',', ':'))


WAITING = {}        # host -> the task that waits for Allow on a TV's prompt (allowed_late)


async def answered(ws, pairing, certificate, timeout):
    """The TV's answer to the open channel: the pairing to store, or None. Raises Refused or Unavailable."""
    deadline = time.monotonic() + timeout
    while True:
        left = deadline - time.monotonic()
        if left <= 0:
            raise NoAnswer('no answer')
        try:
            message = json.loads(await asyncio.wait_for(ws.receive(), left))
        except asyncio.TimeoutError:
            raise NoAnswer('no answer') from None
        except (Closed, ValueError) as error:
            raise Unavailable('answer') from error
        event = message.get('event') if isinstance(message, dict) else None
        if event in STARTUP_IGNORED:
            continue
        if event == 'ms.channel.unauthorized':
            raise Refused('unauthorized')
        if event != 'ms.channel.connect':
            raise Unavailable('unexpected')
        data = message.get('data')
        token = data.get('token') if isinstance(data, dict) else None
        if token is not None and (not isinstance(token, str) or not TOKEN.fullmatch(token)):
            raise Unavailable('token')
        if pairing is None:
            if token is None:
                raise Refused('no token issued')
            return {'token': token, 'certificate_sha256': certificate}
        if token is not None and token != pairing['token']:
            return {'token': token, 'certificate_sha256': pairing['certificate_sha256']}
        return None


async def allowed_late(ws, pairing, certificate, keep):
    """A paired TV that went silent is showing its Allow prompt: it no longer takes the stored token.
    The request in hand is over (its caller was told so); the connection is held for the rest of
    PAIRING_SECONDS, so that the Allow a person presses is kept for the next one. Hanging up here
    threw every such Allow away, and the TV asked again at each tap."""
    try:
        store = await answered(ws, pairing, certificate, max(0, PAIRING_SECONDS - CONNECT_SECONDS))
        if store is not None:
            keep(store['token'], store['certificate_sha256'])
        trace('allowed_late', outcome='stored' if store is not None else 'same')
    except (Refused, Unavailable, OSError, ValueError) as error:
        trace('allowed_late', outcome='refused' if isinstance(error, Refused) else 'none')
    finally:
        await ws.close()


async def connect(host, port, pairing, allow_pairing, keep=None):
    """Open the remote channel. Returns (WebSocket, pairing to store or None). Raises Refused or
    Unavailable. Without a pairing the TV shows its Allow prompt, which is waited for up to
    PAIRING_SECONDS, and only when allow_pairing is true. `keep(token, certificate)` stores an
    Allow pressed after a paired TV's answer was given up on (allowed_late); while that is waited
    for, the TV is not asked again: one prompt, not one for each tap."""
    if pairing is None and not allow_pairing:
        raise Refused('not paired')
    if host in WAITING:
        raise Unavailable('waiting for Allow')
    seen = {}

    def check(der):
        seen['fingerprint'] = fingerprint(der)
        if pairing is not None and not hmac.compare_digest(seen['fingerprint'], pairing['certificate_sha256']):
            raise Refused('certificate')
    timeout = CONNECT_SECONDS if pairing is not None else PAIRING_SECONDS
    try:
        ws = await WebSocket.connect(host, port, target(pairing['token'] if pairing else None), check, CONNECT_SECONDS)
    except Refused:
        raise
    except (OSError, asyncio.TimeoutError, Closed, ssl.SSLError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as error:
        raise Unavailable('connect') from error
    try:
        return ws, await answered(ws, pairing, seen['fingerprint'], timeout)
    except NoAnswer:
        if pairing is None or keep is None:
            await ws.close()
        else:
            task = WAITING[host] = asyncio.ensure_future(allowed_late(ws, pairing, seen['fingerprint'], keep))
            task.add_done_callback(lambda _: WAITING.pop(host, None))
        raise
    except BaseException:
        await ws.close()
        raise


# ---- the keyboard session: one per TV ----------------------------------------------------------

class Keyboard:
    """One TV's keyboard connection, owned by the session (any hashable) that opened it.

    notify(owner, frame) is called with every tv_text_state frame for the owner, including the
    `closed` sent to a previous owner. request() returns one outcome of OUTCOMES per call.
    """

    def __init__(self, tv, host, pairing_file, notify, port=PORT, allow_pairing=False, idle=IDLE, clock=None):
        if not isinstance(tv, str) or not re.fullmatch(r'[a-z][a-z0-9_-]{0,31}', tv):
            raise ValueError('TV keyboard: TV id')
        self.tv, self.host, self.port = tv, valid_host(host), port
        self.pairing_file, self.notify = pairing_file, notify
        # The clock is time.monotonic as it is when the keyboard is made (a recording's virtual one).
        self.allow_pairing, self.idle, self.clock = allow_pairing, idle, clock if clock is not None else time.monotonic
        read_pairing(pairing_file)      # a bad file stops the gateway at start, before any tablet
        self.owner = None
        self.link, self.field = 'closed', None
        self.ws = None
        self.reader = None
        self.watcher = None
        self.deadline = 0.0
        self.attempts = []              # monotonic times of connection attempts, the last minute
        self.lane = asyncio.Lock()
        self.queued = 0
        self.last_write = None
        self.first_text = True
        self.connecting = None

    # -- state ---------------------------------------------------------------------------------
    def frame(self):
        return {'v': 1, 'type': 'tv_text_state', 'tv': self.tv, 'link': self.link, 'field': self.field if self.link == 'open' else None}

    def set(self, link, field=None):
        field = field if link == 'open' else None
        if (link, field) == (self.link, self.field):
            return
        self.link, self.field = link, field
        trace('state', tv=self.tv, link=link, field=field)
        if self.owner is not None:
            self.notify(self.owner, self.frame())

    def touch(self):
        self.deadline = self.clock() + self.idle

    def can_connect(self):
        now = self.clock()
        self.attempts = [t for t in self.attempts if now - t < 60]
        return len(self.attempts) < CONNECTS_PER_MINUTE

    # -- the tablet's side ----------------------------------------------------------------------
    async def open(self, owner):
        """tv_keyboard open: true."""
        if self.owner is not None and self.owner != owner:
            previous = self.owner
            self.owner = None
            self.notify(previous, {'v': 1, 'type': 'tv_text_state', 'tv': self.tv, 'link': 'closed', 'field': None})
        self.owner = owner
        self.touch()
        self.notify(owner, self.frame())
        if self.link != 'open':
            await self.ensure()

    async def close(self, owner):
        """tv_keyboard open: false. Only the owner closes it."""
        if owner != self.owner:
            return
        await self.disconnect('closed')
        self.owner = None

    async def session_ended(self, owner):
        if owner == self.owner:
            await self.disconnect('closed')
            self.owner = None

    async def request(self, owner, action, text=None):
        """tv_text: 'send' with text, or 'end'. Returns its one outcome."""
        if action == 'send':
            valid_text(text)
        elif action != 'end' or text is not None:
            raise ValueError('tv_text: send with text, or end')
        if owner != self.owner:
            return self.done('refused', action)
        if self.link != 'open' and self.connecting is None and not self.can_connect():
            return self.done('refused', action)
        if self.queued >= 1 + WAITING_MOST:
            return self.done('refused', action)
        self.queued += 1
        try:
            try:
                await asyncio.wait_for(self.lane.acquire(), WAIT_BEHIND)
            except asyncio.TimeoutError:
                return self.done('not-sent', action)
            try:
                if self.last_write is not None:
                    gap = self.last_write + INTERVAL - self.clock()
                    if gap > 0:
                        await asyncio.sleep(gap)
                if owner != self.owner:
                    return self.done('not-sent', action)
                if self.link != 'open' and not await self.ensure():
                    return self.done('not-sent', action)
                ws = self.ws
                if ws is None or ws.closed:
                    return self.done('not-sent', action)
                self.touch()
                try:
                    if action == 'send':
                        if self.first_text:
                            await ws.send(COMMAND_TEXT_RECEIVED)
                            self.first_text = False
                        await ws.send(command_text(text))
                    else:
                        await ws.send(COMMAND_END)
                        self.first_text = True
                except Closed:
                    await self.disconnect('closed')
                    return self.done('unknown', action)
                finally:
                    self.last_write = self.clock()
                return self.done('sent', action, units=units(text) if text else None)
            finally:
                self.lane.release()
        finally:
            self.queued -= 1

    def done(self, outcome, action, units=None):
        trace('result', tv=self.tv, action=action, outcome=outcome, units=units)
        return outcome

    # -- the TV's side -------------------------------------------------------------------------
    async def ensure(self):
        """Open the connection if it is not; True when open. One attempt at a time."""
        if self.link == 'open':
            return True
        if self.connecting is not None:
            return await asyncio.shield(self.connecting)
        if not self.can_connect():
            return False
        self.connecting = asyncio.ensure_future(self.connect())
        try:
            return await asyncio.shield(self.connecting)
        finally:
            self.connecting = None

    async def connect(self):
        self.attempts.append(self.clock())
        try:
            pairing = read_pairing(self.pairing_file)
        except ValueError:
            trace('pairing_file', tv=self.tv, error='invalid')
            self.set('refused')
            return False
        if pairing is None and not self.allow_pairing:
            trace('connect', tv=self.tv, error='unpaired')
            self.set('refused')
            return False
        self.set('pairing' if pairing is None else 'connecting')
        started = time.monotonic()
        try:
            ws, store = await connect(self.host, self.port, pairing, self.allow_pairing, functools.partial(write_pairing, self.pairing_file))
        except Refused:
            trace('connect', tv=self.tv, error='refused', elapsed_ms=round((time.monotonic() - started) * 1000))
            self.set('refused')
            return False
        except Unavailable:
            trace('connect', tv=self.tv, error='unavailable', elapsed_ms=round((time.monotonic() - started) * 1000))
            self.set('unavailable')
            return False
        if store is not None:
            try:
                write_pairing(self.pairing_file, store['token'], store['certificate_sha256'])
            except (OSError, ValueError):
                trace('pairing_file', tv=self.tv, error='write')
                await ws.close()
                self.set('refused')
                return False
        if self.owner is None:
            await ws.close()
            self.set('closed')
            return False
        self.ws = ws
        self.first_text = True
        self.touch()
        self.set('open', None)
        self.reader = asyncio.ensure_future(self.listen(ws))
        if self.watcher is None or self.watcher.done():
            self.watcher = asyncio.ensure_future(self.watch())
        return True

    async def listen(self, ws):
        """The TV's events on the open connection: its keyboard opening and closing."""
        try:
            while True:
                text = await ws.receive()
                try:
                    event = json.loads(text).get('event')
                except (ValueError, AttributeError):
                    continue
                if ws is not self.ws:
                    return
                if event == IME_START:
                    self.first_text = True
                    self.touch()
                    self.set('open', True)
                elif event == IME_END:
                    self.first_text = True
                    self.touch()
                    self.set('open', False)
        except Closed:
            if ws is self.ws:
                self.ws = None
                self.set('closed')
        except asyncio.CancelledError:
            pass

    async def watch(self):
        """Closes the connection after `idle` seconds without use. A sleep, never a read."""
        try:
            while self.ws is not None:
                left = self.deadline - self.clock()
                if left <= 0:
                    trace('idle', tv=self.tv)
                    await self.disconnect('closed')
                    return
                await asyncio.sleep(min(left, 1.0))
        except asyncio.CancelledError:
            pass

    async def disconnect(self, link):
        ws, self.ws = self.ws, None
        reader, self.reader = self.reader, None
        watcher, self.watcher = self.watcher, None
        if reader is not None and reader is not asyncio.current_task():
            reader.cancel()
        if watcher is not None and watcher is not asyncio.current_task():
            watcher.cancel()
        if ws is not None:
            await ws.close()
        self.set(link)

    async def shutdown(self):
        await self.disconnect('closed')
        self.owner = None


# ---- the pairing and test tool -----------------------------------------------------------------

async def _pair(args):
    if read_pairing(args.pairing_file) is not None and not args.again:
        print(json.dumps({'event': 'tv_text_pair', 'result': 'already-paired'}), flush=True)
        return 1
    print(json.dumps({'event': 'tv_text_pair', 'result': 'waiting', 'seconds': int(PAIRING_SECONDS),
                      'note': 'press Allow on the TV for "%s"' % NAME}), flush=True)
    try:
        ws, store = await connect(args.host, args.port, None, True)
    except Refused:
        print(json.dumps({'event': 'tv_text_pair', 'result': 'refused'}), flush=True)
        return 1
    except Unavailable:
        print(json.dumps({'event': 'tv_text_pair', 'result': 'unavailable'}), flush=True)
        return 1
    await ws.close()
    write_pairing(args.pairing_file, store['token'], store['certificate_sha256'])
    print(json.dumps({'event': 'tv_text_pair', 'result': 'paired'}), flush=True)
    return 0


async def _send(args):
    seen = []

    def notify(owner, frame):
        seen.append(frame)
        print(json.dumps({'event': 'tv_text_state', 'link': frame['link'], 'field': frame['field']}), flush=True)
    keyboard = Keyboard('tv', args.host, args.pairing_file, notify, port=args.port)
    await keyboard.open('tool')
    if args.wait_for_box:
        deadline = time.monotonic() + args.wait_for_box
        while time.monotonic() < deadline and keyboard.field is not True and keyboard.link == 'open':
            await asyncio.sleep(0.1)
    outcome = await keyboard.request('tool', 'send', args.text)
    print(json.dumps({'event': 'tv_text_result', 'action': 'send', 'outcome': outcome}), flush=True)
    if args.end and outcome == 'sent':
        outcome = await keyboard.request('tool', 'end')
        print(json.dumps({'event': 'tv_text_result', 'action': 'end', 'outcome': outcome}), flush=True)
    await asyncio.sleep(args.listen)
    await keyboard.shutdown()
    return 0 if outcome == 'sent' else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description='Pair with a Samsung TV for typing, or type one line (announced tests only).')
    sub = parser.add_subparsers(dest='command', required=True)
    for name in ('pair', 'send'):
        p = sub.add_parser(name)
        p.add_argument('--host', required=True, type=valid_host, help='the TV (IPv4), from the private configuration')
        p.add_argument('--port', type=int, default=PORT)
        p.add_argument('--pairing-file', required=True, help='owner-only file holding the token; never printed')
    sub.choices['pair'].add_argument('--again', action='store_true', help='pair even if the file holds a pairing')
    send = sub.choices['send']
    send.add_argument('--text', required=True, type=valid_text)
    send.add_argument('--end', action='store_true', help='end the input after the text (runs the search)')
    send.add_argument('--wait-for-box', type=float, default=0.0, help='seconds to wait for the TV to report its keyboard open')
    send.add_argument('--listen', type=float, default=2.0, help='seconds to report the TV\'s keyboard events afterwards')
    args = parser.parse_args(argv)
    try:
        return asyncio.run(_pair(args) if args.command == 'pair' else _send(args))
    except ValueError as error:
        print(json.dumps({'event': 'tv_text_error', 'error': str(error)}), file=sys.stderr, flush=True)
        return 2


if __name__ == '__main__':
    sys.exit(main())
