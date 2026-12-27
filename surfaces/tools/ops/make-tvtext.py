#!/usr/bin/env python3
"""Write a room's private keyboard file, tvtext.json (tv-text-v1), on the Pi, without printing
the TV's address.

    sudo python3 make-tvtext.py --size 55 --pairing-file /var/lib/rupert-gateway-familyroom-cache/tv-text-pairing.json \\
        --owner ACCOUNT OUT

The TV is picked by its screen size from the owner-only list tools/ops/probes/tv-discover.py
wrote (default /etc/rupert-gateway-tvtext/tvs.json): the one TV whose Samsung model name
(UN55..., QN43...) has that size. OUT is written {"host": its IPv4, "pairing_file": ...},
mode 600, owned by OWNER (the gateway's account, which reads it) and never printed. Prints the
model it chose, nothing else of the list. Refuses when no TV, or more than one, has that size.
"""
import argparse, json, os, pwd, re, sys

MODEL = re.compile(r'^[A-Z]{2}(\d{2})[A-Z]')
IPV4 = re.compile(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$')
PAIRING = re.compile(r'^/var/lib/rupert-gateway(-[a-z]{1,24})?-cache/[a-z0-9][a-z0-9._-]{0,63}\.json$')


def choose(tvs, size):
    found = [tv for tv in tvs if isinstance(tv, dict) and isinstance(tv.get('model'), str)
             and (m := MODEL.match(tv['model'])) and m.group(1) == size]
    if len(found) != 1:
        raise ValueError('%d TVs of %s inches in the list (models: %s)' % (
            len(found), size, ', '.join(sorted(str(tv.get('model')) for tv in tvs if isinstance(tv, dict)))))
    host = found[0].get('host')
    if not isinstance(host, str) or not IPV4.match(host) or any(int(p) > 255 for p in host.split('.')):
        raise ValueError('the chosen TV has no IPv4 address in the list')
    return found[0]['model'], host


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--size', required=True, help='screen size in inches, as in the model name (43, 55, 32)')
    p.add_argument('--pairing-file', required=True)
    p.add_argument('--owner', required=True, help='the gateway account that reads the file')
    p.add_argument('--tvs', default='/etc/rupert-gateway-tvtext/tvs.json')
    p.add_argument('out')
    a = p.parse_args(argv)
    try:
        if not re.fullmatch(r'\d{2}', a.size):
            raise ValueError('--size: two digits')
        if not PAIRING.match(a.pairing_file):
            raise ValueError('--pairing-file: a .json file in /var/lib/rupert-gateway-ROOM-cache (or /var/lib/rupert-gateway-cache)')
        owner = pwd.getpwnam(a.owner)
        with open(a.tvs) as f:
            listed = json.load(f).get('tvs', [])
        model, host = choose(listed, a.size)
        tmp = a.out + '.new'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump({'host': host, 'pairing_file': a.pairing_file}, f)
            f.write('\n')
        if os.geteuid() == 0:
            os.chown(tmp, owner.pw_uid, owner.pw_gid)
        os.replace(tmp, a.out)
    except (OSError, ValueError, KeyError) as error:
        print('refused: %s' % (error if isinstance(error, ValueError) else type(error).__name__), file=sys.stderr)
        return 1
    print('wrote %s for the %s (owner-only; the address is not printed)' % (a.out, model))
    return 0


if __name__ == '__main__':
    sys.exit(main())
