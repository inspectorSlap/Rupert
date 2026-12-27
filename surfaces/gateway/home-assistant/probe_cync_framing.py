"""Isolated installed-library probe; no sockets, credentials or light commands.
Run inside the existing HA Python environment. This does not patch the library.
"""
import asyncio,json
from unittest.mock import patch
from types import SimpleNamespace
from pycync.tcp.tcp_manager import CyncTcpProtocol
packet=b'\x18\x00\x00\x00\x03abc'
def probe(parts):
 q=asyncio.Queue();p=CyncTcpProtocol(q,SimpleNamespace(user_id=1))
 with patch('pycync.tcp.tcp_manager.packet_parser.parse_packet',return_value='parsed'):
  for part in parts:p.data_received(part)
 return q.qsize()
print(json.dumps({'whole_frame_parsed':probe([packet]),'split_header_parsed':probe([packet[:3],packet[3:]]),'split_body_parsed':probe([packet[:6],packet[6:]])}))
