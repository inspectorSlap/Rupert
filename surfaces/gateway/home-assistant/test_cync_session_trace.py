"""No sockets, credentials, Home Assistant or lamp commands.

The tracer and the report are tested on their own and always run. The tests that patch
the real pycync tcp_manager.py need its source, which is not kept in this repository:
they use the installed pycync when there is one (the Home Assistant environment), or the
file(s) named in CYNC_TCP_MANAGER_SOURCE (separated by the path separator), and are
skipped otherwise.
"""
import asyncio
import enum
import gc
import hashlib
import inspect
import json
import logging
import os
import re
import sys
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import cync_session_trace as trace_patch
import cync_trace_report as trace_report

HERE = Path(__file__).resolve().parent
PEER_A = b'\xde\xad\xbe\xef'
PEER_B = b'\x12\x34\x56\x78'


def helper_class():
    namespace = {'logging': logging}
    exec(trace_patch.HELPER, namespace)
    return namespace['_RupertTrace']


def frame(kind, payload, response=False):
    return bytes([(kind << 4) | (8 if response else 0) | 3]) + len(payload).to_bytes(4, 'big') + payload


def pipe(peer, counter, sequence, command, data, response=False, control=False):
    seq = sequence.to_bytes(4, 'little')
    body = (seq if control else b'') + data
    inner = seq + b'\xf8' + bytes([command]) + len(body).to_bytes(2, 'little') + body + b'\x00'
    inner = inner.replace(b'\x7e', b'\x7d\x5e')
    return frame(7, peer + counter.to_bytes(2, 'big') + b'\x00' + b'\x7e' + inner + b'\x7e', response)


class Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


class Manager:
    pass


class Connection:
    pass


class Harness:
    """One tracer with a fake clock, one manager and one connection."""

    def __init__(self, **options):
        self.lines = []
        self.clock = Clock()
        self.trace = helper_class()(emit=self.lines.append, clock=self.clock,
                                    wall=lambda: 1800000000.0 + self.clock.now, **options)
        self.manager = Manager()
        self.manager._transport = Mock()
        self.manager._transport.is_closing.return_value = False
        self.manager._transport.get_write_buffer_size.return_value = 0
        self.trace.manager(self.manager)
        self.connect()

    def connect(self):
        self.proto = Connection()
        self.trace.connection(self.proto)
        self.manager._protocol = self.proto
        self.trace.event(self.proto, 'connection_made')
        return self.proto

    def send(self, data):
        before = self.trace.before(self.manager)
        self.trace.tx(self.manager, data, self.clock.now, before)

    def records(self):
        return [json.loads(line) for line in self.lines]

    def last(self):
        return json.loads(self.lines[-1])


class TracerTests(unittest.TestCase):
    def test_command_is_described_without_identifiers(self):
        h = Harness()
        h.send(pipe(PEER_A, 0x0102, 0x00000457, 0xD0, b'\x00\x21\x00\xd0\x11\x02\x01\x00\x00', control=True))
        record = h.last()
        self.assertEqual(record['ev'], 'tx')
        self.assertEqual((record['type'], record['resp'], record['peer'], record['ctr']), (7, 0, 1, 0x0102))
        self.assertEqual((record['iseq'], record['icmd'], record['ilen'], record['ctl']), (0x457, 0xD0, 13, True))
        self.assertEqual((record['m'], record['c'], record['lost'], record['closing']), (1, 1, False, False))
        for needle in ('deadbeef', 'efbeadde', str(int.from_bytes(PEER_A, 'big')), str(int.from_bytes(PEER_A, 'little'))):
            self.assertNotIn(needle, h.lines[-1].lower())
        allowed = helper_class().INT_KEYS | helper_class().BOOL_KEYS | {'cync_trace', 'n', 'ms', 'utc', 'ev', 'cls', 'why'}
        self.assertLessEqual(set(record), allowed)

    def test_poll_is_not_marked_as_a_command(self):
        h = Harness()
        h.send(pipe(PEER_A, 7, 300, 0x52, b'\x00\x00\xff\xff\x00\x00'))
        self.assertEqual((h.last()['ctl'], h.last()['ilen']), (False, 6))

    def test_escaped_sequence_is_decoded(self):
        h = Harness()
        h.send(pipe(PEER_A, 9, 0x0000017E, 0xD0, b'\x00' * 9, control=True))
        self.assertEqual((h.last()['iseq'], h.last()['ctl']), (0x17E, True))

    def test_acknowledgement_status_and_counter(self):
        h = Harness()
        h.trace.rx(h.proto, frame(7, PEER_A + (0x0102).to_bytes(2, 'big') + b'\x00', response=True))
        record = h.last()
        self.assertEqual((record['ev'], record['resp'], record['ctr'], record['st'], record['len']), ('rx', 1, 0x0102, 0, 7))
        self.assertNotIn('iseq', record)

    def test_login_frame_gives_type_and_length_only(self):
        h = Harness()
        login = frame(1, b'\x03' + (987654321).to_bytes(4, 'big') + b'\x00\x10' + b'secret-authorize' + b'\x00\x00\x1e')
        h.trace.tx(h.proto, login, None, None)
        record = h.last()
        self.assertEqual((record['type'], record['len']), (1, 26))
        for key in ('peer', 'ctr', 'iseq', 'st'):
            self.assertNotIn(key, record)
        self.assertNotIn('secret', h.lines[-1])
        self.assertNotIn('987654321', h.lines[-1])

    def test_peers_are_numbered_in_order_seen_and_capped(self):
        h = Harness()
        h.trace.rx(h.proto, frame(4, PEER_B + b'\x01\x01\x06'))
        h.trace.rx(h.proto, frame(4, PEER_A + b'\x01\x01\x06'))
        h.trace.rx(h.proto, frame(4, PEER_B + b'\x01\x01\x06'))
        self.assertEqual([r['peer'] for r in h.records()[-3:]], [1, 2, 1])
        h.trace.MAX_PEERS = 2
        h.trace.rx(h.proto, frame(4, b'\x00\x00\x00\x09' + b'\x01\x01\x06'))
        self.assertEqual(h.last()['peer'], 0)

    def test_ping_round_trip_and_ages(self):
        h = Harness()
        h.send(bytes.fromhex('d300000000'))
        h.clock.now += 0.05
        h.trace.rx(h.proto, bytes.fromhex('d800000000'))
        self.assertEqual(h.last()['pong_ms'], 50)
        h.clock.now += 20
        h.send(bytes.fromhex('d300000000'))
        self.assertEqual((h.last()['rx_age_ms'], h.last()['pong_age_ms']), (20000, 20000))

    def test_write_after_connection_lost_is_flagged(self):
        h = Harness()
        h.trace.event(h.proto, 'connection_lost', ConnectionResetError())
        self.assertEqual((h.last()['clean'], h.last()['cls']), (False, 'ConnectionResetError'))
        h.manager._transport.is_closing.return_value = True
        h.send(pipe(PEER_A, 3, 400, 0xD0, b'\x00' * 9, control=True))
        self.assertEqual((h.last()['lost'], h.last()['closing']), (True, True))
        h.trace.rx(h.proto, bytes.fromhex('d800000000'))
        self.assertTrue(h.last()['lost'])

    def test_socket_queue_and_buffers_are_recorded(self):
        h = Harness(ioctl=lambda fileno: 4096 + fileno)
        h.manager._transport.get_extra_info.return_value = SimpleNamespace(fileno=lambda: 5)
        h.manager._transport.get_write_buffer_size.return_value = 31
        h.manager._transport._ssl_protocol = SimpleNamespace(_transport=SimpleNamespace(get_write_buffer_size=lambda: 77))
        h.send(bytes.fromhex('d300000000'))
        record = h.last()
        self.assertEqual((record['outq_before'], record['outq'], record['wbuf'], record['wbuf_tcp']), (4101, 4101, 31, 77))

    def test_only_listed_fields_and_values_are_written(self):
        h = Harness()
        h.trace.event(h.manager, 'disconnect_frame', code=3, device_id=123456, name='Lamp', closing='yes')
        record = h.last()
        self.assertEqual(record['code'], 3)
        for key in ('device_id', 'name', 'closing'):
            self.assertNotIn(key, record)
        h.trace.event(h.manager, 'disconnect_frame', code='Lamp')
        self.assertNotIn('code', h.last())
        before = len(h.lines)
        h.trace.event(h.manager, 'not-a-listed-event')
        self.assertEqual(len(h.lines), before)

        class Odd(Exception):
            pass
        Odd.__name__ = 'has space'
        h.trace.event(h.proto, 'parse_error', Odd())
        self.assertNotIn('cls', h.last())

    def test_record_cap_stops_once(self):
        h = Harness()
        h.trace.MAX_RECORDS = len(h.lines) + 2
        for _ in range(10):
            h.trace.event(h.manager, 'connect_attempt')
        events = [r['ev'] for r in h.records()]
        self.assertEqual(events[-3:], ['connect_attempt', 'connect_attempt', 'trace_stopped'])
        self.assertEqual(h.last()['why'], 'records')
        self.assertEqual(events.count('trace_stopped'), 1)

    def test_time_cap_stops_once(self):
        h = Harness()
        h.clock.now += h.trace.MAX_SECONDS + 1
        before = len(h.lines)
        h.send(bytes.fromhex('d300000000'))
        h.send(bytes.fromhex('d300000000'))
        self.assertEqual(len(h.lines), before + 1)
        self.assertEqual((h.last()['ev'], h.last()['why']), ('trace_stopped', 'time'))

    def test_live_managers_are_counted(self):
        h = Harness()
        second = Manager()
        h.trace.manager(second)
        self.assertEqual((h.last()['m'], h.last()['alive']), (2, 2))
        del second
        gc.collect()
        h.trace.event(h.manager, 'connected')
        self.assertEqual(h.last()['alive'], 1)

    def test_tracer_never_raises(self):
        def boom(*_):
            raise RuntimeError('emit failed')

        class Hostile:
            def __getattr__(self, name):
                raise RuntimeError(name)

        for emit in (boom, [].append):
            tracer = helper_class()(emit=emit, clock=Clock())
            for obj in (None, object(), Hostile(), Manager()):
                tracer.manager(obj)
                tracer.connection(obj)
                tracer.event(obj, 'connection_lost', ValueError())
                tracer.finished(obj, obj)
                tracer.slow(obj, 'callback_slow', None)
                self.assertIn(tracer.before(obj), (None, ))
                for data in (None, b'', b'\x73', b'\x73\x00\x00\x00\x09abcdefghi', 5):
                    tracer.tx(obj, data, None, None)
                    tracer.tx(obj, data, 'x', ('y',))
                    tracer.rx(obj, data)
        broken = helper_class()(clock=boom)
        self.assertIsNone(broken.now())
        broken.event(Manager(), 'connected')

    def test_default_output_is_a_warning_on_a_named_logger(self):
        tracer = helper_class()(clock=Clock())
        with self.assertLogs('pycync.tcp.tcp_manager.rupert_trace', level='WARNING') as caught:
            tracer.event(Manager(), 'connect_attempt')
        self.assertEqual(len(caught.records), 1)
        self.assertTrue(caught.records[0].getMessage().startswith(trace_report.START))


class PatchGuardTests(unittest.TestCase):
    def test_unknown_source_refused(self):
        with self.assertRaises(ValueError):
            trace_patch.patch_source('different version')

    def added_lines(self):
        for anchor, replacement in trace_patch.HOOKS[1:]:
            added = [line for line in replacement.splitlines() if line not in anchor.splitlines()]
            self.assertTrue(added)
            self.assertEqual([line for line in replacement.splitlines() if line not in added],
                             anchor.splitlines())
            yield from added

    def test_every_added_line_names_the_tracer(self):
        self.assertEqual(trace_patch.HOOKS[0][1], trace_patch.HOOKS[0][0] + trace_patch.HELPER)
        for line in self.added_lines():
            self.assertIn(trace_patch.MARK, line)

    def test_patch_adds_no_write_wait_retry_task_or_connection(self):
        for text in list(self.added_lines()) + [trace_patch.HELPER]:
            for word in ('.write(', 'sleep', 'await', 'create_task', 'create_connection',
                         'call_later', 'socket.', 'open(', 'ssl.', 'subprocess', 'urllib'):
                self.assertNotIn(word, text)


def base_sources():
    found = {}
    for name in filter(None, os.environ.get('CYNC_TCP_MANAGER_SOURCE', '').split(os.pathsep)):
        text = Path(name).read_bytes().decode()
        found[hashlib.sha256(text.encode()).hexdigest()] = text
    try:
        import pycync.tcp.tcp_manager as installed
        text = inspect.getsource(installed)
        found[hashlib.sha256(text.encode()).hexdigest()] = text
    except Exception:
        pass
    return {digest: text for digest, text in found.items() if digest in trace_patch.BASES}


class MessageType(enum.Enum):
    LOGIN = 1
    DISCONNECT = 14


def load_module(source):
    """Execute a tcp_manager source against stand-ins for the rest of pycync."""
    pycync = types.ModuleType('pycync')
    pycync.__path__ = []
    pycync.User = object
    tcp = types.ModuleType('pycync.tcp')
    tcp.__path__ = []
    builder = types.ModuleType('pycync.tcp.packet_builder')
    builder.build_login_request_packet = lambda authorize, user_id: frame(1, b'login-body')
    parser = types.ModuleType('pycync.tcp.packet_parser')
    parser.parse_packet = lambda packet, user_id: bytes(packet)
    packet = types.ModuleType('pycync.tcp.packet')
    packet.MessageType = MessageType
    tcp.packet_builder, tcp.packet_parser, tcp.packet = builder, parser, packet
    modules = {'pycync': pycync, 'pycync.tcp': tcp, 'pycync.tcp.packet_builder': builder,
               'pycync.tcp.packet_parser': parser, 'pycync.tcp.packet': packet}
    namespace = {'__name__': 'pycync.tcp.tcp_manager', '__package__': 'pycync.tcp'}
    with patch.dict(sys.modules, modules):
        exec(compile(source, 'tcp_manager.py', 'exec'), namespace)
    return namespace


@unittest.skipUnless(base_sources(), 'pycync tcp_manager.py source not available; see module docstring')
class PatchedSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bases = base_sources()
        logging.disable(logging.CRITICAL)  # pycync's own "connection closed" errors

    @classmethod
    def tearDownClass(cls):
        logging.disable(logging.NOTSET)

    def patched(self, source):
        namespace = load_module(trace_patch.patch_source(source))
        lines = []
        namespace['_RUPERT_TRACE']._emit = lines.append
        return namespace, lines

    def test_patch_is_purely_additive_and_matches_the_installer(self):
        installer = (HERE / 'install_cync_session_trace.sh').read_text()
        pinned = dict(re.findall(r'^ *([0-9a-f]{64})\) want=([0-9a-f]{64}) ;;', installer, re.M))
        self.assertEqual(set(pinned), set(trace_patch.BASES))
        for digest, source in self.bases.items():
            with self.subTest(base=trace_patch.BASES[digest]):
                result = trace_patch.patch_source(source)
                self.assertEqual(trace_patch.strip_trace(result), source)
                self.assertEqual(hashlib.sha256(result.encode()).hexdigest(), pinned[digest])
                outside = result.replace(trace_patch.HELPER, '')
                self.assertEqual(sum(trace_patch.MARK in line for line in outside.splitlines()), 19)
                with self.assertRaises(ValueError):
                    trace_patch.patch_source(result)

    def test_received_frames_parse_exactly_as_before(self):
        login_ack = frame(1, b'abc', response=True)
        command = pipe(PEER_A, 5, 600, 0xD0, b'\x00' * 9, control=True)
        stream = login_ack + command + frame(4, PEER_B + b'\x01\x01\x06' + b'\x00' * 9) + login_ack
        for digest, source in self.bases.items():
            for step in (1, 3, 7, len(stream)):
                with self.subTest(base=trace_patch.BASES[digest], step=step):
                    outputs = []
                    for namespace in (load_module(source), self.patched(source)[0]):
                        queue = asyncio.Queue()
                        proto = namespace['CyncTcpProtocol'](queue, SimpleNamespace(user_id=1))
                        proto._transport = Mock()
                        for offset in range(0, len(stream), step):
                            proto.data_received(stream[offset:offset + step])
                        outputs.append([queue.get_nowait() for _ in range(queue.qsize())])
                    self.assertEqual(outputs[0], outputs[1])

    def test_each_request_is_written_once_unchanged_and_in_order(self):
        requests = [pipe(PEER_A, n, 700 + n, 0xD0, b'\x00' * 9, control=True) for n in range(3)]
        for digest, source in self.bases.items():
            with self.subTest(base=trace_patch.BASES[digest]):
                namespace, lines = self.patched(source)
                manager = object.__new__(namespace['TcpManager'])
                manager._login_acknowledged = True
                manager._protocol = None
                manager._transport = Mock()

                async def run():
                    for request in requests:
                        await manager._send_request(request)
                asyncio.run(run())
                self.assertEqual([call.args for call in manager._transport.write.call_args_list],
                                 [(request,) for request in requests])
                sent = [json.loads(line) for line in lines if '"ev":"tx"' in line]
                self.assertEqual([record['ctr'] for record in sent], [0, 1, 2])

    def test_nothing_is_written_before_login_is_acknowledged(self):
        source = next(iter(self.bases.values()))
        namespace, lines = self.patched(source)
        manager = object.__new__(namespace['TcpManager'])
        manager._login_acknowledged = False
        manager._protocol = None
        manager._transport = Mock()

        async def run():
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(manager._send_request(b'\x73\x00\x00\x00\x00'), 0.05)
        asyncio.run(run())
        manager._transport.write.assert_not_called()
        self.assertFalse([line for line in lines if '"ev":"tx"' in line])

    def lifecycle(self, namespace, packets):
        reconnects = []
        manager = object.__new__(namespace['TcpManager'])
        manager._login_acknowledged = False
        manager._protocol = None
        manager._transport = Mock()
        manager._heartbeat_task = Mock()
        seen = []

        async def callback(packet):
            seen.append(packet.message_type)

        async def start(delay=None):
            reconnects.append(delay)
        manager._client_callback = callback
        manager._start_tcp_client = start

        async def run():
            manager._packet_queue = asyncio.Queue()
            for packet in packets:
                manager._packet_queue.put_nowait(packet)
            task = asyncio.create_task(manager._process_packets())
            manager._process_packet_task = task
            task.add_done_callback(manager._read_task_finished)
            await asyncio.wait([task], timeout=1)
            for _ in range(5):
                await asyncio.sleep(0)
            return task.done()
        done = asyncio.run(run())
        return {'done': done, 'reconnects': reconnects, 'seen': seen,
                'login': manager._login_acknowledged,
                'closed': manager._transport.close.call_count,
                'heartbeat_cancelled': manager._heartbeat_task.cancel.call_count}

    def test_reconnect_behaviour_is_unchanged_and_recorded(self):
        login = SimpleNamespace(message_type=MessageType.LOGIN.value, data=None)
        goodbye = SimpleNamespace(message_type=MessageType.DISCONNECT.value, data=3)
        cases = {'socket closed': ([login, 'CyncConnectionLost'], ['login_ack', 'lost_dequeued', 'reader_finished']),
                 'server said goodbye': ([login, goodbye], ['login_ack', 'disconnect_frame', 'reader_finished'])}
        for digest, source in self.bases.items():
            for name, (packets, expected) in cases.items():
                with self.subTest(base=trace_patch.BASES[digest], case=name):
                    plain = self.lifecycle(load_module(source), packets)
                    namespace, lines = self.patched(source)
                    traced = self.lifecycle(namespace, packets)
                    self.assertEqual(plain, traced)
                    self.assertEqual((traced['done'], traced['reconnects'], traced['login']), (True, [10], False))
                    events = [json.loads(line) for line in lines]
                    self.assertEqual([record['ev'] for record in events], expected)
                    if name == 'server said goodbye':
                        self.assertEqual((events[1]['code'], events[2]['cls']), (3, 'ConnectionClosedError'))
                    else:
                        self.assertTrue(events[2]['cancelled'])

    def test_connection_callbacks_are_recorded(self):
        source = next(iter(self.bases.values()))
        namespace, lines = self.patched(source)
        queue = asyncio.Queue()
        proto = namespace['CyncTcpProtocol'](queue, SimpleNamespace(user_id=1, authorize='secret-authorize'))
        transport = Mock()
        proto.connection_made(transport)
        self.assertEqual(transport.write.call_count, 1)
        proto.connection_lost(None)
        self.assertEqual(queue.get_nowait(), 'CyncConnectionLost')
        events = [json.loads(line) for line in lines]
        self.assertEqual([record['ev'] for record in events], ['connection_made', 'tx', 'connection_lost'])
        self.assertEqual((events[1]['type'], events[2]['clean']), (1, True))
        self.assertNotIn('secret', ''.join(lines))


class ReportTests(unittest.TestCase):
    def capture(self):
        h = Harness()
        h.trace.event(h.manager, 'connected')
        h.trace.event(h.manager, 'login_ack')
        poll = pipe(PEER_A, 1, 500, 0x52, b'\x00\x00\xff\xff\x00\x00')
        h.send(poll)
        h.clock.now += 0.2
        h.trace.rx(h.proto, frame(7, PEER_A + b'\x00\x01\x00', response=True))
        h.trace.rx(h.proto, pipe(PEER_A, 1, 500, 0x52, b'\x00' * 30, response=True))
        h.clock.now += 5
        h.send(pipe(PEER_A, 2, 501, 0xD0, b'\x00' * 9, control=True))
        h.clock.now += 0.3
        h.trace.rx(h.proto, frame(7, PEER_A + b'\x00\x02\x00', response=True))
        h.clock.now += 0.8
        h.trace.rx(h.proto, frame(4, PEER_B + b'\x01\x01\x06' + b'\x00' * 9))
        h.clock.now += 116
        h.send(pipe(PEER_A, 3, 502, 0xD0, b'\x00' * 9, control=True))
        h.clock.now += 13
        h.trace.rx(h.proto, frame(4, PEER_B + b'\x01\x01\x06' + b'\x00' * 9))
        h.trace.event(h.proto, 'connection_lost', None)
        return h

    def test_log_noise_is_ignored_and_runs_are_split(self):
        h = self.capture()
        noisy = ['\x1b[33m2026-12-06 22:16:31.000 WARNING (MainThread) [x] %s\x1b[0m' % line for line in h.lines]
        noisy[2:2] = ['unrelated {"event": "health_received"}', '{"cync_trace":1,"n":"x"}', '']
        records = trace_report.load(noisy + noisy)
        self.assertEqual(len(records), 2 * len(h.lines))
        split = trace_report.runs(records)
        self.assertEqual([len(part) for part in split], [len(h.lines)] * 2)

    def test_answered_and_unanswered_commands_are_told_apart(self):
        result = trace_report.report(trace_report.load(self.capture().lines))
        good, bad = result['commands']
        self.assertEqual((good['seen'], good['ack_ms'], good['ack_st'], good['push_ms'], good['push_same_peer']),
                         ('answered-and-state-push', 300, 0, 1100, False))
        self.assertEqual((bad['seen'], bad['ack_ms'], bad['reply_ms'], bad['push_ms']),
                         ('no-answer-no-state-push', None, None, None))
        self.assertEqual((bad['since_login_ms'], bad['closes_300s'], bad['managers_writing_300s']), (122300, 0, 1))
        self.assertEqual((good['last_poll']['same_peer'], good['last_poll']['ack_ms'], good['last_poll']['reply_ms']),
                         (True, 200, 200))
        self.assertEqual(result['polls'], {'sent': 1, 'acked': 1, 'replied': 1, 'peer_framed': 1, 'peers': [1]})
        self.assertEqual((result['state_pushes'], result['writes_to_closed'], result['managers']), (2, 0, 1))
        self.assertEqual(result['frames_by_type'], {'tx 7 request': 3, 'rx 7 response': 3, 'rx 4 request': 2})
        self.assertEqual(result['connections'][0]['end'], 'connection_lost')
        self.assertNotIn('_index', json.dumps(result))

    def test_write_to_closed_connection_is_named(self):
        h = Harness()
        h.trace.event(h.proto, 'connection_lost', None)
        h.send(pipe(PEER_A, 2, 501, 0xD0, b'\x00' * 9, control=True))
        result = trace_report.report(trace_report.load(h.lines))
        self.assertEqual(result['commands'][0]['seen'], 'written-to-a-closed-connection')
        self.assertEqual(result['writes_to_closed'], 1)

    def test_empty_capture(self):
        result = trace_report.report([])
        self.assertEqual((result['records'], result['commands'], result['span_ms']), (0, [], 0))


if __name__ == '__main__':
    unittest.main()
