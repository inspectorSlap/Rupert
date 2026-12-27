#!/usr/bin/env python3
"""Write a room's private titles file, tvtitles.json (tv-titles-v1), on the Pi, without printing
the TV's address or the helper's key.

    MAC$ ssh PI 'sudo python3 /tmp/make-tvtitles.py --size 43 --family samsung-tizen-2024 --port 9451 \\
              --services app_netflix,app_hulu,app_hbo,app_disney,app_prime,app_plex,app_youtube \\
              --source sample|NAME|none [--plex /etc/rupert-gateway/plex.json] --owner ACCOUNT OUT' < ~/private/tvhelper-ROOM.key

The TV is picked by its screen size from the owner-only list tools/ops/probes/tv-discover.py
wrote (default /etc/rupert-gateway-tvtext/tvs.json), as make-tvtext.py does. The helper's key is
read from standard input (the key file tv/helper/build.py --new-key made: 64 hex characters), so
it is never an argument, never in a shell's history and never printed. OUT is written

    {"host", "family", "helper": {"key", "port"}, "services": [...], "catalogue": {"source": NAME, "country": "US"[, "plex": FILE]}}

The source is where titles are looked up (gateway/catalogue.py): `sample` is a few invented ones, NAME a module
gateway/catalogue_NAME.py, and `none` searches only the Plex library servers of --plex. OUT is
mode 600, owned by OWNER (the gateway's account, which reads it). Prints the model it chose and
nothing else of the list or the key. Refuses when no TV, or more than one, has that size.
"""
import argparse, json, os, pwd, re, sys

MODEL = re.compile(r'^[A-Z]{2}(\d{2})[A-Z]')
IPV4 = re.compile(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$')
SERVICES = ('app_hulu', 'app_netflix', 'app_prime', 'app_hbo', 'app_disney', 'app_plex', 'app_youtube')
PORTS = (9443, 9459)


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


def main(argv=None, stdin=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--size', required=True, help='screen size in inches, as in the model name (43, 55, 32)')
    p.add_argument('--family', required=True, help='the TV\'s family in gateway/tv-titles/launch-table.json')
    p.add_argument('--port', required=True, type=int, help='the helper\'s port on this room\'s gateway, %d to %d, not a port a gateway listens on' % PORTS)
    p.add_argument('--services', required=True, help='the household\'s services, in its order: app keys, comma separated')
    p.add_argument('--source', required=True, help='where titles are looked up: sample, the NAME of a catalogue_NAME.py, or none (then --plex)')
    p.add_argument('--plex', help='the owner-only file of the household\'s Plex account (tools/ops/plex-link.py), to search its library servers too')
    p.add_argument('--owner', required=True, help='the gateway account that reads the file')
    p.add_argument('--tvs', default='/etc/rupert-gateway-tvtext/tvs.json')
    p.add_argument('out')
    a = p.parse_args(argv)
    try:
        if not re.fullmatch(r'\d{2}', a.size):
            raise ValueError('--size: two digits')
        if not re.fullmatch('[a-z][a-z0-9-]{0,39}', a.family):
            raise ValueError('--family: a family of the launch table')
        if not PORTS[0] <= a.port <= PORTS[1]:
            raise ValueError('--port: %d to %d' % PORTS)
        services = a.services.split(',')
        if not services or len(set(services)) != len(services) or any(s not in SERVICES for s in services):
            raise ValueError('--services: each once, from ' + ', '.join(SERVICES))
        if a.plex is not None and not re.fullmatch(r'/etc/rupert-gateway(-[a-z]{1,24})?/[a-z0-9][a-z0-9._-]{0,63}\.json', a.plex):
            raise ValueError('--plex: a .json file in /etc/rupert-gateway or /etc/rupert-gateway-ROOM')
        if not re.fullmatch('[a-z][a-z0-9_]{0,31}', a.source) or (a.source == 'none' and a.plex is None):
            raise ValueError('--source: a name in small letters, or none with --plex')
        key = (stdin or sys.stdin).read(200).strip()
        if not re.fullmatch('[0-9a-f]{64}', key):
            raise ValueError('standard input: the helper key file (64 hex characters)')
        owner = pwd.getpwnam(a.owner)
        with open(a.tvs) as f:
            listed = json.load(f).get('tvs', [])
        model, host = choose(listed, a.size)
        catalogue = {'source': a.source, 'country': 'US'} if a.source != 'none' else {}
        if a.plex is not None:
            catalogue['plex'] = a.plex
        tmp = a.out + '.new'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump({'host': host, 'family': a.family, 'helper': {'key': key, 'port': a.port}, 'services': services, 'catalogue': catalogue}, f)
            f.write('\n')
        if os.geteuid() == 0:
            os.chown(tmp, owner.pw_uid, owner.pw_gid)
        os.replace(tmp, a.out)
    except (OSError, ValueError, KeyError) as error:
        print('refused: %s' % (error if isinstance(error, ValueError) else type(error).__name__), file=sys.stderr)
        return 1
    print('wrote %s for the %s (owner-only; the address and the key are not printed)' % (a.out, model))
    return 0


if __name__ == '__main__':
    sys.exit(main())
