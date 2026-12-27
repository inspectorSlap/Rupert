"""Temporary, hash-guarded pycync 0.6.1 session-trace patch generator.

Adds content-free logging to pycync/tcp/tcp_manager.py for ONE observed reproduction of
"Home Assistant accepted the lamp command, the lamp did not change". It records frame
types, lengths, counters, timings and socket state. It records no payload bytes, no
device, account or mesh identifier and no address.

It changes nothing that is sent: no retry, no replay, no reordering, no timeout, no TLS
or routing change. Every added line is a call into the tracer; removing those lines gives
back the installed source byte for byte, and patch_source() refuses to return anything
for which that is not true.

Does not install or import the generated source. Keep the installed source for rollback.

    python3 cync_session_trace.py INSTALLED_tcp_manager.py CANDIDATE.py
"""
import hashlib
import sys

# pycync 0.6.1 tcp_manager.py as shipped, and with the retained frame-buffer repair
# (cync_frame_buffer.py). Nothing else is patched.
BASES = {
    '69ae781716517829089c16e9a59dc2920e9a21b24e632b884b9c963b0413ff6d': 'original',
    'ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16': 'frame-buffered',
}
BEGIN = '# >>> rupert-cync-trace\n'
END = '# <<< rupert-cync-trace\n'
MARK = '_RUPERT_TRACE'

HELPER = BEGIN + r'''import json as _rupert_json
import sys as _rupert_sys
import time as _rupert_time
import weakref as _rupert_weakref


class _RupertTrace:
    """Temporary diagnostic: frame types, lengths, counters, timings, socket state.

    Never payload bytes. A routing id is replaced by the order in which this process
    first saw it (1, 2, 3...), which names no device outside this process. Every entry
    point swallows its own errors: tracing must not be able to disturb the transport.
    """

    MAX_RECORDS = 12000
    MAX_SECONDS = 4 * 3600
    MAX_PEERS = 64
    SLOW_MS = 250
    ROUTED = (4, 7, 8, 10)
    COUNTED = (7, 8, 10)
    PIPED = (7, 8)
    PING = 13
    EVENTS = frozenset((
        "manager_created", "connect_attempt", "connect_failed", "connected",
        "connection_made", "login_ack", "disconnect_frame", "lost_dequeued",
        "connection_lost", "reader_finished", "callback_slow", "parse_error",
        "tx", "rx", "trace_stopped"))
    INT_KEYS = frozenset((
        "m", "c", "type", "resp", "ver", "len", "peer", "ctr", "st", "iseq", "idir",
        "icmd", "ilen", "wait_ms", "rx_age_ms", "pong_age_ms", "pong_ms", "wbuf",
        "wbuf_tcp", "outq", "outq_before", "took_ms", "code", "alive"))
    BOOL_KEYS = frozenset(("ctl", "closing", "lost", "cancelled", "clean", "short"))
    WHY = frozenset(("records", "time"))

    def __init__(self, emit=None, clock=None, wall=None, ioctl=None):
        self._emit = emit
        self._clock = clock or _rupert_time.monotonic
        self._wall = wall or _rupert_time.time
        self._ioctl = ioctl
        self._count = 0
        self._started = None
        self._stopped = False
        self._peers = {}
        self._managers = _rupert_weakref.WeakSet()
        self._manager_count = 0
        self._connection_count = 0

    # -- entry points called from the patched module ------------------------------

    def now(self):
        try:
            return self._clock()
        except Exception:
            return None

    def manager(self, obj):
        try:
            self._manager_count += 1
            obj._rupert_m = self._manager_count
            self._managers.add(obj)
            self.event(obj, "manager_created")
        except Exception:
            pass

    def connection(self, obj):
        try:
            self._connection_count += 1
            obj._rupert_c = self._connection_count
            obj._rupert_lost = False
        except Exception:
            pass

    def event(self, obj, ev, exc=None, **fields):
        try:
            if ev == "connection_lost":
                obj._rupert_lost = True
                fields["clean"] = exc is None
            if exc is not None:
                fields["cls"] = type(exc).__name__
            if ev in ("manager_created", "connected", "reader_finished"):
                fields["alive"] = len(self._managers)
            self._ids(obj, fields)
            self._record(ev, fields)
        except Exception:
            pass

    def finished(self, obj, future):
        try:
            cancelled = bool(future.cancelled())
            exc = None if cancelled else future.exception()
            self.event(obj, "reader_finished", exc, cancelled=cancelled)
        except Exception:
            pass

    def slow(self, obj, ev, started):
        try:
            took = self._ms(self._clock() - started)
            if took >= self.SLOW_MS:
                self.event(obj, ev, took_ms=took)
        except Exception:
            pass

    def before(self, obj):
        try:
            transport = getattr(obj, "_transport", None)
            return (bool(transport.is_closing()), self._outq(transport))
        except Exception:
            return None

    def tx(self, obj, data, started, before):
        try:
            now = self._clock()
            fields = self._frame(data)
            proto = self._proto(obj)
            if started is not None:
                fields["wait_ms"] = self._ms(now - started)
            if before is not None:
                fields["closing"], fields["outq_before"] = before
            fields["lost"] = bool(getattr(proto, "_rupert_lost", False))
            fields["rx_age_ms"] = self._age(now, getattr(proto, "_rupert_rx", None))
            fields["pong_age_ms"] = self._age(now, getattr(proto, "_rupert_pong", None))
            transport = getattr(obj, "_transport", None)
            fields["wbuf"] = self._size(transport)
            lower = getattr(getattr(transport, "_ssl_protocol", None), "_transport", None)
            fields["wbuf_tcp"] = self._size(lower)
            fields["outq"] = self._outq(transport)
            if fields.get("type") == self.PING and not fields.get("resp") and proto is not None:
                proto._rupert_ping = now
            self._ids(obj, fields)
            self._record("tx", fields)
        except Exception:
            pass

    def rx(self, obj, data):
        try:
            now = self._clock()
            fields = self._frame(data)
            if fields.get("type") == self.PING:
                sent = getattr(obj, "_rupert_ping", None)
                if sent is not None:
                    fields["pong_ms"] = self._ms(now - sent)
                obj._rupert_pong = now
            obj._rupert_rx = now
            if getattr(obj, "_rupert_lost", False):
                fields["lost"] = True
            self._ids(obj, fields)
            self._record("rx", fields)
        except Exception:
            pass

    # -- internals ----------------------------------------------------------------

    @staticmethod
    def _ms(seconds):
        return int(round(seconds * 1000))

    def _age(self, now, then):
        return None if then is None else self._ms(now - then)

    @staticmethod
    def _proto(obj):
        if hasattr(obj, "_rupert_c"):
            return obj
        return getattr(obj, "_protocol", None)

    def _ids(self, obj, fields):
        fields["m"] = getattr(obj, "_rupert_m", None)
        fields["c"] = getattr(self._proto(obj), "_rupert_c", None)

    @staticmethod
    def _size(transport):
        try:
            return int(transport.get_write_buffer_size())
        except Exception:
            return None

    def _outq(self, transport):
        """Bytes the kernel still holds unsent or unacknowledged (Linux TIOCOUTQ)."""
        try:
            ioctl = self._ioctl
            if ioctl is None:
                if not _rupert_sys.platform.startswith("linux"):
                    return None
                import fcntl
                import termios

                def ioctl(fileno):
                    raw = fcntl.ioctl(fileno, termios.TIOCOUTQ, b"\0\0\0\0")
                    return int.from_bytes(raw, _rupert_sys.byteorder, signed=True)
                self._ioctl = ioctl
            sock = transport.get_extra_info("socket")
            return None if sock is None else int(ioctl(sock.fileno()))
        except Exception:
            return None

    def _peer(self, key):
        number = self._peers.get(key)
        if number is None:
            if len(self._peers) >= self.MAX_PEERS:
                return 0
            number = len(self._peers) + 1
            self._peers[key] = number
        return number

    def _frame(self, data):
        """Describe one framed packet without keeping any of its payload."""
        size = len(data)
        if size < 5:
            return {"len": size, "short": True}
        head = data[0]
        kind = head >> 4
        fields = {"type": kind, "resp": (head >> 3) & 1, "ver": head & 7, "len": size - 5}
        if kind in self.ROUTED and size >= 9:
            fields["peer"] = self._peer(bytes(data[5:9]))
        if kind in self.COUNTED and size >= 11:
            fields["ctr"] = int.from_bytes(bytes(data[9:11]), "big")
        if kind in self.PIPED:
            if size == 12:
                fields["st"] = data[11]
            elif size > 14 and data[12] == 0x7E and data[-1] == 0x7E:
                inner = bytes(data[13:45]).replace(b"\x7d\x5e", b"\x7e")
                if len(inner) >= 8:
                    fields["iseq"] = int.from_bytes(inner[0:4], "little")
                    fields["idir"] = inner[4]
                    fields["icmd"] = inner[5]
                    fields["ilen"] = int.from_bytes(inner[6:8], "little")
                    fields["ctl"] = len(inner) >= 12 and inner[8:12] == inner[0:4]
        return fields

    def _record(self, ev, fields):
        if self._stopped or ev not in self.EVENTS:
            return
        now = self._clock()
        if self._started is None:
            self._started = now
        why = None
        if self._count >= self.MAX_RECORDS:
            why = "records"
        elif now - self._started > self.MAX_SECONDS:
            why = "time"
        if why is not None:
            self._stopped = True
            ev, fields = "trace_stopped", {"why": why}
        self._count += 1
        wall = self._wall()
        stamp = _rupert_time.strftime("%Y-%m-%dT%H:%M:%S", _rupert_time.gmtime(wall))
        record = {"cync_trace": 1, "n": self._count, "ms": self._ms(now - self._started),
                  "utc": "%s.%03dZ" % (stamp, int((wall % 1) * 1000)), "ev": ev}
        for key, value in fields.items():
            if key in self.BOOL_KEYS:
                if isinstance(value, bool):
                    record[key] = value
            elif key in self.INT_KEYS:
                if isinstance(value, int) and not isinstance(value, bool) and -1 <= value < 1 << 40:
                    record[key] = value
            elif key == "cls":
                if isinstance(value, str) and value.isidentifier() and len(value) <= 48:
                    record[key] = value
            elif key == "why":
                if value in self.WHY:
                    record[key] = value
        self._write(_rupert_json.dumps(record, separators=(",", ":")))

    def _write(self, line):
        if self._emit is None:
            log = logging.getLogger("pycync.tcp.tcp_manager.rupert_trace")
            log.setLevel(logging.WARNING)
            self._emit = log.warning
        self._emit(line)


_RUPERT_TRACE = _RupertTrace()
''' + END

# (anchor, replacement). Each anchor must occur exactly once in the installed source.
# Every added line names _RUPERT_TRACE; nothing existing is removed or reordered.
HOOKS = (
    ('_CONNECTION_LOST_STRING = "CyncConnectionLost"\n',
     '_CONNECTION_LOST_STRING = "CyncConnectionLost"\n' + HELPER),
    ('        self._tcp_client_startup = asyncio.create_task(self._start_tcp_client())\n',
     '        _RUPERT_TRACE.manager(self)\n'
     '        self._tcp_client_startup = asyncio.create_task(self._start_tcp_client())\n'),
    ('                self._LOGGER.error("Failed to connect to Cync server. Retrying in 5 seconds...")\n',
     '                _RUPERT_TRACE.event(self, "connect_failed", _rupert_sys.exc_info()[1])\n'
     '                self._LOGGER.error("Failed to connect to Cync server. Retrying in 5 seconds...")\n'),
    ('                connected = True\n',
     '                connected = True\n'
     '                _RUPERT_TRACE.event(self, "connected")\n'),
    ('        self._packet_queue = asyncio.Queue()\n',
     '        self._packet_queue = asyncio.Queue()\n'
     '        _RUPERT_TRACE.event(self, "connect_attempt")\n'),
    ('            if parsed_packet == _CONNECTION_LOST_STRING:\n',
     '            if parsed_packet == _CONNECTION_LOST_STRING:\n'
     '                _RUPERT_TRACE.event(self, "lost_dequeued")\n'),
    ('                        self._login_acknowledged = True\n',
     '                        self._login_acknowledged = True\n'
     '                        _RUPERT_TRACE.event(self, "login_ack")\n'),
    ('                        self._login_acknowledged = False\n'
     '                        raise ConnectionClosedError\n',
     '                        self._login_acknowledged = False\n'
     '                        _RUPERT_TRACE.event(self, "disconnect_frame", code=parsed_packet.data)\n'
     '                        raise ConnectionClosedError\n'),
    ('                await self._client_callback(parsed_packet)\n',
     '                _rupert_t0 = _RUPERT_TRACE.now()\n'
     '                await self._client_callback(parsed_packet)\n'
     '                _RUPERT_TRACE.slow(self, "callback_slow", _rupert_t0)\n'),
    ('    def _read_task_finished(self, future):\n',
     '    def _read_task_finished(self, future):\n'
     '        _RUPERT_TRACE.finished(self, future)\n'),
    ('    async def _send_request(self, request):\n',
     '    async def _send_request(self, request):\n'
     '        _rupert_t0 = _RUPERT_TRACE.now()\n'),
    ('        self._transport.write(request)\n',
     '        _rupert_pre = _RUPERT_TRACE.before(self)\n'
     '        self._transport.write(request)\n'
     '        _RUPERT_TRACE.tx(self, request, _rupert_t0, _rupert_pre)\n'),
    ('        self._transport = None\n'
     '        self._packet_queue = packet_queue\n',
     '        self._transport = None\n'
     '        self._packet_queue = packet_queue\n'
     '        _RUPERT_TRACE.connection(self)\n'),
    ('        self._transport = transport\n',
     '        self._transport = transport\n'
     '        _RUPERT_TRACE.event(self, "connection_made")\n'),
    ('    def connection_lost(self, exc):\n',
     '    def connection_lost(self, exc):\n'
     '        _RUPERT_TRACE.event(self, "connection_lost", exc)\n'),
    ('                packet = data[:packet_length + 5]\n',
     '                packet = data[:packet_length + 5]\n'
     '                _RUPERT_TRACE.rx(self, packet)\n'),
    ('                except Exception as ex:\n',
     '                except Exception as ex:\n'
     '                    _RUPERT_TRACE.event(self, "parse_error", ex)\n'),
    ('        self._transport.write(login_request_packet)\n',
     '        self._transport.write(login_request_packet)\n'
     '        _RUPERT_TRACE.tx(self, login_request_packet, None, None)\n'),
)


def strip_trace(patched):
    """Remove everything this patch adds. Used to prove the patch is purely additive."""
    start = patched.index(BEGIN)
    end = patched.index(END, start) + len(END)
    rest = patched[:start] + patched[end:]
    return ''.join(line for line in rest.splitlines(keepends=True) if MARK not in line)


def patch_source(source):
    if hashlib.sha256(source.encode()).hexdigest() not in BASES:
        raise ValueError('Unexpected pycync source; refusing patch')
    if MARK in source or BEGIN in source:
        raise ValueError('Source is already traced; refusing patch')
    result = source
    for anchor, replacement in HOOKS:
        if result.count(anchor) != 1:
            raise ValueError('Patch anchor not found exactly once; refusing patch')
        result = result.replace(anchor, replacement, 1)
    if strip_trace(result) != source:
        raise ValueError('Patch is not purely additive; refusing patch')
    compile(result, 'tcp_manager.py', 'exec')
    return result


def main(argv):
    if len(argv) != 3:
        print(__doc__.strip().splitlines()[-1].strip(), file=sys.stderr)
        return 2
    with open(argv[1], encoding='utf-8', newline='') as handle:
        source = handle.read()
    result = patch_source(source)
    with open(argv[2], 'x', encoding='utf-8', newline='') as handle:
        handle.write(result)
    print(hashlib.sha256(result.encode()).hexdigest())
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
