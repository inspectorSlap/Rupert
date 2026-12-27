#!/usr/bin/env python3
"""Link the gateway to a Plex account with Plex's own device-link flow (plex.tv/link).

    tools/ops/plex-link.py --ssh USER@GATEWAY-HOST --file /etc/rupert-gateway/plex.json

It asks plex.tv for a PIN and prints the 4-character code. The account's owner enters the code
at https://plex.tv/link while signed in; this tool then receives the access token and writes it,
with the client identifier it was issued to, straight into an owner-only file on the gateway
host (through ssh stdin). The token is never printed, logged or written on this machine.
Afterwards it reads the account's resources once and prints only how many servers the account
can reach (no names). The link appears in the Plex account under authorised devices as
"Home TV search" and can be removed there, which revokes the token.

Standard library only. Waits up to 10 minutes for the code to be entered.
"""
import argparse, json, subprocess, sys, time, urllib.request, uuid

PRODUCT = 'Home TV search'


def call(method, url, headers, data=None):
    req = urllib.request.Request(url, method=method, data=data, headers=dict(headers, Accept='application/json'))
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read(1 << 20))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ssh', required=True)
    ap.add_argument('--file', required=True)
    ap.add_argument('--owner', default='raspberrypi')
    a = ap.parse_args()
    client = str(uuid.uuid4())
    headers = {'X-Plex-Product': PRODUCT, 'X-Plex-Client-Identifier': client, 'X-Plex-Device-Name': PRODUCT}
    pin = call('POST', 'https://plex.tv/api/v2/pins', headers, data=b'')
    print('CODE %s   enter it at https://plex.tv/link (signed in to the Plex account)' % pin['code'], flush=True)
    token, end = None, time.monotonic() + 600
    while time.monotonic() < end:
        time.sleep(4)
        got = call('GET', 'https://plex.tv/api/v2/pins/%d' % pin['id'], headers)
        if got.get('authToken'):
            token = got['authToken']
            break
    if not token:
        print('no code was entered in time; nothing was saved', flush=True)
        return 1
    secret = json.dumps({'version': 1, 'token': token, 'client_id': client, 'product': PRODUCT})
    remote = ('sudo -n sh -c \'umask 077; cat > %s.new && chown %s:%s %s.new && chmod 600 %s.new && mv %s.new %s\''
              % (a.file, a.owner, a.owner, a.file, a.file, a.file, a.file))
    done = subprocess.run(['ssh', '-o', 'BatchMode=yes', a.ssh, remote], input=secret.encode(), capture_output=True)
    if done.returncode != 0:
        print('linked, but the file could not be written on the gateway host (%d); nothing was saved' % done.returncode, flush=True)
        return 1
    print('LINKED: saved to %s on the gateway host (owner-only)' % a.file, flush=True)
    try:
        res = call('GET', 'https://plex.tv/api/v2/resources?includeHttps=1', dict(headers, **{'X-Plex-Token': token}))
        servers = [r for r in res if 'server' in (r.get('provides') or '')]
        print('servers this account can reach: %d (owned %d, shared %d)'
              % (len(servers), sum(1 for r in servers if r.get('owned')), sum(1 for r in servers if not r.get('owned'))), flush=True)
    except Exception as e:  # the link stands; only the check failed
        print('linked; the check of reachable servers failed (%s)' % type(e).__name__, flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
