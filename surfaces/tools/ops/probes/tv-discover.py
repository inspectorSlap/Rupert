#!/usr/bin/env python3
"""Find the Samsung TVs on the home network for the keyboard's pairing step, once, on the Pi.

One SSDP search (Samsung's remote-control receiver, DIAL, the TV server; sent from the LAN
address), or, when the firewall drops the replies, the TVs Home Assistant already holds a connection
to; then one read of each TV's
public device description (http://TV:8001/api/v2/). Nothing repeats: this is a single discovery,
not a poll. Prints only each TV's model and a masked address; the addresses go to an owner-only
file (default /etc/rupert-gateway-tvtext/tvs.json, written as root) for the pairing tool.

    ssh $RUPERT_PI 'sudo -n python3 -' < tools/ops/probes/tv-discover.py
"""
import json, os, re, socket, subprocess, sys, time, urllib.request

ST = 'urn:samsung.com:device:RemoteControlReceiver:1'
OUT = sys.argv[1] if len(sys.argv) > 1 else '/etc/rupert-gateway-tvtext/tvs.json'


SEARCH_TARGETS = (ST, 'urn:dial-multiscreen-org:service:dial:1', 'urn:samsung.com:device:MainTVServer2:1')


def lan_address():
    # The address the default route leaves from (no packet is sent by connect on UDP).
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('192.0.2.1', 9))
        return s.getsockname()[0]
    finally:
        s.close()


def search(seconds=4.0):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(lan_address()))
    s.settimeout(0.5)
    for st in SEARCH_TARGETS:
        msg = ('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\n'
               f'MX: 2\r\nST: {st}\r\n\r\n').encode()
        s.sendto(msg, ('239.255.255.250', 1900))
    found, end = set(), time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            data, (addr, _) = s.recvfrom(4096)
        except socket.timeout:
            continue
        head = data.decode('latin-1').lower()
        if 'samsung' in head or 'tizen' in head:
            found.add(addr)
    return sorted(found)


def known_connections():
    """TVs Home Assistant already holds a connection to (its Samsung remote ports 8001/8002), read
    from the Pi's socket table and connection tracking. Used when the firewall drops SSDP replies."""
    peers = set()
    try:
        out = subprocess.run(['ss', '-Htn', 'state', 'established'], capture_output=True, text=True, timeout=5).stdout
        peers |= {m.group(1) for m in re.finditer(r'\s(\d+\.\d+\.\d+\.\d+):800[12]\b', out)}
    except Exception:
        pass
    try:
        with open('/proc/net/nf_conntrack') as f:
            for line in f:
                m = re.search(r'dst=(\d+\.\d+\.\d+\.\d+) sport=\d+ dport=800[12]\b', line)
                if m and 'ESTABLISHED' in line:
                    peers.add(m.group(1))
    except OSError:
        pass
    return sorted(peers)


def neighbours():
    """Hosts in the Pi's neighbour table that answer Samsung's public device description on
    port 8001 (one short request each). Home Assistant talks to a TV that is on, so it is there."""
    try:
        out = subprocess.run(['ip', '-4', 'neigh'], capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return []
    found = []
    for addr in sorted({l.split()[0] for l in out.splitlines() if l and 'FAILED' not in l and 'INCOMPLETE' not in l}):
        try:
            with socket.create_connection((addr, 8001), timeout=0.7):
                found.append(addr)
        except OSError:
            pass
    return found


def describe(addr):
    try:
        with urllib.request.urlopen(f'http://{addr}:8001/api/v2/', timeout=3) as r:
            d = json.loads(r.read(65536)).get('device', {})
        return {'model': str(d.get('modelName', '?'))[:40], 'token_auth': d.get('TokenAuthSupport'),
                'power': d.get('PowerState')}
    except Exception as e:  # the TV may be off or refuse; report the kind only
        return {'model': '?', 'error': type(e).__name__}


def mask(addr):
    return 'x.x.x.' + addr.rsplit('.', 1)[-1][-1:] + '*'


tvs = []
for addr in sorted(set(search()) | set(known_connections()) | set(neighbours())):
    info = describe(addr)
    tvs.append(dict(info, host=addr))
    print(json.dumps({k: v for k, v in dict(info, host=mask(addr)).items()}))
if not tvs:
    print('no Samsung TV answered (TVs that are fully off do not answer)')
    sys.exit(1)
os.makedirs(os.path.dirname(OUT), mode=0o700, exist_ok=True)
tmp = OUT + '.new'
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as f:
    json.dump({'found': int(time.time()), 'tvs': tvs}, f)
os.replace(tmp, OUT)
print(f'{len(tvs)} TV(s) written to {OUT} (owner-only)')
