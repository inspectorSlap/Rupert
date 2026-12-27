"""Linux IPv4 interface binding; never fall back to all interfaces."""
import asyncio
import re
import socket
import struct


def interface_ipv4(name):
    if not re.fullmatch(r'[A-Za-z0-9_.:-]{1,15}', name):
        raise ValueError('invalid interface name')
    import fcntl
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        result = fcntl.ioctl(sock.fileno(), 0x8915, struct.pack('256s', name.encode()))
    address = socket.inet_ntoa(result[20:24])
    if address == '0.0.0.0':
        raise OSError('interface has no IPv4 address')
    return address


async def watch_interface(name, expected, interval=10, resolver=interface_ipv4):
    while True:
        await asyncio.sleep(interval)
        if resolver(name) != expected:
            raise RuntimeError('gateway interface address changed; supervisor must restart')
