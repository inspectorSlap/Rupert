"""Run with the installed pycync environment; no sockets or bulb commands."""
import asyncio,inspect,unittest
from types import SimpleNamespace
from unittest.mock import Mock,patch
import pycync.tcp.tcp_manager as installed
# patch_source is imported normally, or supplied by the isolated probe runner.
if 'patch_source' not in globals():
    from cync_frame_buffer import patch_source

class FrameBufferTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source=inspect.getsource(installed)
        ns={'__name__':'pycync.tcp.tcp_manager','__package__':'pycync.tcp'}
        exec(patch_source(source),ns)
        cls.protocol=ns['CyncTcpProtocol']
    def protocol_instance(self):
        q=asyncio.Queue();p=self.protocol(q,SimpleNamespace(user_id=1));p._transport=Mock()
        return p,q
    def parse(self,p,q,chunks):
        with patch('pycync.tcp.tcp_manager.packet_parser.parse_packet',side_effect=lambda packet,*_:bytes(packet)):
            for chunk in chunks:p.data_received(chunk)
        return [q.get_nowait() for _ in range(q.qsize())]
    def test_every_split_point(self):
        frame=b'\x18\x00\x00\x00\x03abc'
        for i in range(1,len(frame)):
            with self.subTest(split=i):
                p,q=self.protocol_instance();self.assertEqual(self.parse(p,q,[frame[:i],frame[i:]]),[frame]);self.assertFalse(p._receive_buffer)
    def test_coalesced_frames_and_tail(self):
        f=b'\x18\x00\x00\x00\x03abc';p,q=self.protocol_instance()
        self.assertEqual(self.parse(p,q,[f+f+f[:4],f[4:]]),[f,f,f]);self.assertFalse(p._receive_buffer)
    def test_oversized_header_closes_without_waiting(self):
        p,q=self.protocol_instance();p.data_received(b'\x18\xff\xff\xff\xff')
        p._transport.close.assert_called_once();self.assertFalse(p._receive_buffer);self.assertTrue(q.empty())
    def test_buffer_cap(self):
        p,q=self.protocol_instance();p.data_received(b'x'*(1048576+1))
        p._transport.close.assert_called_once();self.assertFalse(p._receive_buffer)
    def test_unknown_source_refused(self):
        with self.assertRaises(ValueError):patch_source('different version')
if __name__=='__main__':unittest.main()
