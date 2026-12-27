#!/usr/bin/python3
"""The unit manifest: /etc/rupert-surface/unit.json, one root-owned file per tablet that holds
its room identity: which surface (room pack) it shows, how it draws, which way up the screen
is, which gateway instance serves that room, and which features the runtime tells that gateway
about.

    {"version": 1, "surface": "kitchen", "render": "software", "orientation": "portrait",
     "gateway": {"host": "gateway.local", "port": 9445, "server_name": "gateway.local"},
     "features": ["tv", "room-lights", "doorbell", "doorbell-call"]}

"orientation" is the pack's (its manifest.json; the runtime prints every pack's with
--orientations) and is optional: absent means portrait, the panel's own way up. session.sh turns
it into the compositor's fixed transform for the panel at every start; the accelerometer is never
followed.

"gateway" names the room's instance; the tablet's own credential for it stays in
/etc/rupert-surface/client.json (client-ROOM.json for other rooms), is made on the tablet and is
never part of a manifest. The manifest replaces the one-word files (surface, render, tv,
lightgroups, roomlights, doorbell); the words stay on the tablet, untouched, as the rollback:
an older session.sh reads only them.

    unit.py session FILE     for session.sh: four lines (surface, render, features, the panel's
                             transform) or exit 1
    unit.py check FILE [--supported a,b,...] [--surfaces a,b,...] [--orientations LIST] [--room ROOM]
                             strict check for installers: every feature known and, when given,
                             supported by the binary, the surface bundled in it, the orientation
                             its pack's (LIST: the binary's --orientations, "pack orientation"
                             lines), the surface ROOM and a gateway named
    unit.py from-words DIR [CLIENT]
                             the manifest the words in DIR mean, read as session.sh reads them;
                             the gateway from CLIENT (address only) when given
    unit.py live CMDLINE ENVIRON
                             the manifest a running runtime was started with (/proc/PID files)
    unit.py edit FILE [--surface WORD] [--orientation O] [--add F]... [--remove F]...
                             print FILE with those changes, checked
    unit.py client-matches CLIENT FILE
                             exit 0 if the credential file CLIENT is complete and for the gateway
                             FILE names; prints nothing from it
    unit.py same A B         exit 0 if the two manifests run the same (surface, render, features)
    unit.py get FILE surface|render|gateway|orientation|transform
                             one field (gateway: "HOST PORT SERVER_NAME"), empty if not named
    unit.py orientation-of PACK
                             PACK's orientation in the binary's --orientations list on stdin;
                             exit 1 if the list is malformed or does not name PACK
    unit.py summary FILE     one content-free line
    unit.py features         the features this file knows, in the order the flags are passed

Nothing here is taken from the gateway, and nothing it prints is credential or display content.
"""
import json, os, re, stat, sys

# Every feature, in the order session.sh passes its flag. The flag is "--" + the name, and the
# runtime's own table (runtime/unit_manifest.h) uses the same names; the runtime reads this file
# too (--unit, by these rules: runtime/tests/unit_read_test.py). A feature is added in both places.
FEATURES = ('tv', 'light-groups', 'room-lights', 'doorbell', 'doorbell-call', 'tv-text', 'tv-titles', 'comms', 'home-data', 'groceries', 'house', 'room-names')
# A feature that is only meaningful with another one.
NEEDS = {'doorbell-call': 'doorbell', 'tv-text': 'tv', 'tv-titles': 'tv'}
RENDERS = ('software', 'opengl')
# Which way up the screen is, and the compositor (phoc) transform for the panel that gives it.
# Every panel is natively 800 x 1280 portrait, so portrait is "normal" and the default.
ORIENTATIONS = {'portrait': 'normal', 'landscape': '90', 'portrait-flipped': '180', 'landscape-flipped': '270'}
DEFAULT_ORIENTATION = 'portrait'
OWNER = 0           # session mode: the file must belong to root ...
MOST = 4096         # ... and be small
WORD = re.compile(r'[a-z]{1,32}')
NAME = re.compile(r'[a-z][a-z-]{0,31}')
HOST = re.compile(r'[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?')
# The one-word files and what each word means, as session.sh reads them.
WORDS = {'tv': {'enabled': ['tv']},
         'lightgroups': {'enabled': ['light-groups']},
         'roomlights': {'enabled': ['room-lights']},
         'doorbell': {'enabled': ['doorbell'], 'call': ['doorbell', 'doorbell-call']}}
CA_FILE = '/etc/rupert-surface/ca.pem'


class Invalid(ValueError):
    pass


def _pairs(pairs):
    keys = [k for k, _ in pairs]
    if len(keys) != len(set(keys)):
        raise Invalid('a key appears twice')
    return dict(pairs)


def _constant(name):
    raise Invalid('not a JSON number: ' + name)


def _json(data):
    if len(data) > MOST:
        raise Invalid('larger than %d bytes' % MOST)
    try:
        return json.loads(data.decode('utf-8'), object_pairs_hook=_pairs, parse_constant=_constant)
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise Invalid('not JSON: %s' % e.__class__.__name__)


def gateway_of(g):
    """A checked gateway address {host, port, server_name}."""
    if not isinstance(g, dict) or set(g) != {'host', 'port', 'server_name'}:
        raise Invalid('gateway must have host, port and server_name')
    for k in ('host', 'server_name'):
        if not (isinstance(g[k], str) and HOST.fullmatch(g[k])):
            raise Invalid('gateway %s is malformed' % k)
    if type(g['port']) is not int or not 1 <= g['port'] <= 65535:
        raise Invalid('gateway port is malformed')
    return {'host': g['host'], 'port': g['port'], 'server_name': g['server_name']}


def parse(data, strict=True, warn=None):
    """The manifest in DATA (bytes), normalised: {'surface': str|None, 'render': str,
    'gateway': dict|None, 'features': [names in FEATURES order]}. strict refuses an unknown
    feature or one whose partner is missing; otherwise each is reported to warn and left out."""
    m = _json(data)
    if not isinstance(m, dict):
        raise Invalid('not an object')
    if set(m) - {'version', 'surface', 'render', 'orientation', 'gateway', 'features'}:
        raise Invalid('unknown key')
    if type(m.get('version')) is not int or m['version'] != 1:
        raise Invalid('version must be 1')
    surface = m.get('surface')
    if surface is not None and not (isinstance(surface, str) and WORD.fullmatch(surface)):
        raise Invalid('surface must be 1 to 32 lower-case letters')
    if m.get('render') not in RENDERS:
        raise Invalid('render must be software or opengl')
    orientation = m.get('orientation', DEFAULT_ORIENTATION)
    if not (isinstance(orientation, str) and orientation in ORIENTATIONS):
        if strict:
            raise Invalid('orientation must be one of ' + ', '.join(ORIENTATIONS))
        if warn:
            warn('unit.json: unknown orientation; the screen stays ' + DEFAULT_ORIENTATION)
        orientation = DEFAULT_ORIENTATION
    gateway = gateway_of(m['gateway']) if 'gateway' in m else None
    features = m.get('features')
    if not isinstance(features, list) or len(features) > 32:
        raise Invalid('features must be a list')
    for f in features:
        if not (isinstance(f, str) and NAME.fullmatch(f)):
            raise Invalid('a feature name is malformed')
    if len(features) != len(set(features)):
        raise Invalid('a feature appears twice')
    kept = []
    for f in features:
        if f not in FEATURES:
            if strict:
                raise Invalid('unknown feature: ' + f)
            if warn:
                warn('unit.json: ignoring unknown feature ' + f)
            continue
        if f in NEEDS and NEEDS[f] not in features:
            if strict:
                raise Invalid('%s needs %s' % (f, NEEDS[f]))
            if warn:
                warn('unit.json: ignoring %s without %s' % (f, NEEDS[f]))
            continue
        kept.append(f)
    return {'surface': surface, 'render': m['render'], 'orientation': orientation, 'gateway': gateway,
            'features': [f for f in FEATURES if f in kept]}


def dump(unit):
    m = {'version': 1}
    if unit['surface'] is not None:
        m['surface'] = unit['surface']
    m['render'] = unit['render']
    # The default is left out, so a manifest made before orientations existed is unchanged.
    if unit.get('orientation', DEFAULT_ORIENTATION) != DEFAULT_ORIENTATION:
        m['orientation'] = unit['orientation']
    if unit.get('gateway') is not None:
        m['gateway'] = unit['gateway']
    m['features'] = [f for f in FEATURES if f in unit['features']]
    return json.dumps(m, separators=(', ', ': ')) + '\n'


def read_owned(path):
    """The bytes of a root-owned, regular, not group- or world-writable file, not a link."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0))
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise Invalid('not a regular file')
        if st.st_uid != OWNER or st.st_mode & 0o022:
            raise Invalid('not owned by root, or writable by others')
        data = os.read(fd, MOST + 1)
    finally:
        os.close(fd)
    return data


def read_file(path):
    with open(path, 'rb') as f:
        return f.read(MOST + 1)


def client(path):
    """The gateway address in a tablet credential file, after checking it is complete. The
    token is checked for presence only and never returned."""
    c = _json(read_file(path))
    if not isinstance(c, dict):
        raise Invalid('credential file is not an object')
    for k in ('ca_file', 'device_id', 'host', 'port', 'server_name', 'token'):
        if c.get(k) in ('', None):
            raise Invalid('credential file lacks ' + k)
    if c['ca_file'] != CA_FILE:
        raise Invalid('credential file must name ' + CA_FILE)
    return gateway_of({k: c[k] for k in ('host', 'port', 'server_name')})


def word(path):
    """One word file exactly as session.sh's word() reads it, or ''."""
    try:
        if not os.path.isfile(path) or os.path.getsize(path) > 33:
            return ''
        data = read_file(path)
    except OSError:
        return ''
    line = data.split(b'\n', 1)[0]
    if not re.fullmatch(rb'[a-z]+', line):
        return ''
    if not (data == line or data == line + b'\n'):
        return ''
    return line.decode()


def from_words(directory, credential=None):
    surface = word(os.path.join(directory, 'surface')) or None
    render = 'software' if word(os.path.join(directory, 'render')) == 'software' else 'opengl'
    features = []
    for name, meanings in WORDS.items():
        features += meanings.get(word(os.path.join(directory, name)), [])
    return {'surface': surface, 'render': render, 'orientation': DEFAULT_ORIENTATION,
            'gateway': client(credential) if credential else None,
            'features': [f for f in FEATURES if f in features]}


def live(cmdline, environ):
    """What a running runtime was started with: its arguments and its Qt Quick backend."""
    args = read_file(cmdline).split(b'\0')
    env = read_file(environ).split(b'\0')
    if not args or not args[0].endswith(b'/rupert-surface'):
        raise Invalid('not the surface runtime')
    surface = None
    features = []
    for i, a in enumerate(args):
        if a == b'--surface' and i + 1 < len(args):
            surface = args[i + 1].decode()
            if not WORD.fullmatch(surface):
                raise Invalid('the running surface name is malformed')
        elif a.startswith(b'--') and a[2:].decode() in FEATURES:
            features.append(a[2:].decode())
    render = 'software' if b'QT_QUICK_BACKEND=software' in env else 'opengl'
    # The runtime's own arguments do not carry the orientation: the compositor's configuration
    # does (session.sh). It is reported as the default and is not part of runs().
    return {'surface': surface, 'render': render, 'orientation': DEFAULT_ORIENTATION, 'gateway': None,
            'features': [f for f in FEATURES if f in features]}


def runs(unit):
    """What the session passes the runtime: the gateway address is client.json's business, and
    the orientation the compositor's (it is not in the runtime's arguments)."""
    return (unit['surface'], unit['render'], unit['features'])


def summary(unit):
    g = unit.get('gateway')
    return 'surface=%s render=%s gateway-port=%s features=%s orientation=%s' % (
        unit['surface'] or '(default)', unit['render'], g['port'] if g else '(not named)',
        ','.join(unit['features']) or '(none)', unit.get('orientation', DEFAULT_ORIENTATION))


def orientations(text):
    """{pack: orientation} from a binary's --orientations output ("pack orientation" lines).
    Anything else in it (an older binary that does not answer) makes the whole list Invalid."""
    packs = {}
    for line in text.splitlines():
        words = line.split(' ')
        if len(words) != 2 or not WORD.fullmatch(words[0]) or words[1] not in ORIENTATIONS or words[0] in packs:
            raise Invalid('not an orientation list')
        packs[words[0]] = words[1]
    if not packs:
        raise Invalid('not an orientation list')
    return packs


def _names(text):
    return set(text.replace('\n', ',').split(',')) - {''}


def main(argv):
    if not argv:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    command, rest = argv[0], argv[1:]
    warn = lambda text: print(text, file=sys.stderr)
    try:
        if command == 'session' and len(rest) == 1:
            unit = parse(read_owned(rest[0]), strict=False, warn=warn)
            sys.stdout.write('%s\n%s\n%s\n%s\n' % (unit['surface'] or '', unit['render'], ' '.join(unit['features']),
                                               ORIENTATIONS[unit['orientation']]))
        elif command == 'check' and len(rest) % 2 == 1:
            if set(rest[1::2]) - {'--supported', '--surfaces', '--orientations', '--room'}:
                return 2
            unit = parse(read_file(rest[0]))
            for flag, value in zip(rest[1::2], rest[2::2]):
                if flag == '--supported':
                    missing = [f for f in unit['features'] if f not in _names(value)]
                    if missing:
                        raise Invalid('the runtime does not know: ' + ','.join(missing))
                elif flag == '--surfaces':
                    if unit['surface'] not in _names(value):
                        raise Invalid('the runtime does not bundle the surface')
                elif flag == '--orientations':
                    packs = orientations(value)
                    if unit['surface'] in packs and packs[unit['surface']] != unit['orientation']:
                        raise Invalid("the orientation is not its pack's (%s)" % packs[unit['surface']])
                elif flag == '--room':
                    if unit['surface'] != value:
                        raise Invalid('the manifest is not for that room')
                    if unit['gateway'] is None:
                        raise Invalid('a room manifest must name its gateway')
                else:
                    return 2
            print(summary(unit))
        elif command == 'from-words' and len(rest) in (1, 2):
            sys.stdout.write(dump(from_words(*rest)))
        elif command == 'live' and len(rest) == 2:
            sys.stdout.write(dump(live(rest[0], rest[1])))
        elif command == 'edit' and len(rest) >= 1 and len(rest) % 2 == 1:
            unit = parse(read_file(rest[0]))
            features = list(unit['features'])
            for flag, value in zip(rest[1::2], rest[2::2]):
                if flag == '--surface':
                    if not WORD.fullmatch(value):
                        raise Invalid('surface must be 1 to 32 lower-case letters')
                    unit['surface'] = value
                elif flag == '--orientation':
                    if value not in ORIENTATIONS:
                        raise Invalid('orientation must be one of ' + ', '.join(ORIENTATIONS))
                    unit['orientation'] = value
                elif flag == '--add':
                    if value not in FEATURES:
                        raise Invalid('unknown feature: ' + value)
                    features.append(value)
                elif flag == '--remove':
                    features = [f for f in features if f != value]
                else:
                    return 2
            unit['features'] = list(dict.fromkeys(features))
            text = dump(unit)
            parse(text.encode())  # the result passes the strict check, or nothing is printed
            sys.stdout.write(text)
        elif command == 'client-matches' and len(rest) == 2:
            gateway = parse(read_file(rest[1]))['gateway']
            if gateway is None:
                raise Invalid('the manifest names no gateway')
            if client(rest[0]) != gateway:
                raise Invalid('the credential is for another gateway')
        elif command == 'same' and len(rest) == 2:
            return 0 if runs(parse(read_file(rest[0]))) == runs(parse(read_file(rest[1]))) else 1
        elif command == 'get' and len(rest) == 2:
            unit = parse(read_file(rest[0]))
            g = unit['gateway'] or {}
            fields = {'surface': unit['surface'] or '', 'render': unit['render'],
                      'orientation': unit['orientation'], 'transform': ORIENTATIONS[unit['orientation']],
                      'gateway': '%s %s %s' % (g['host'], g['port'], g['server_name']) if g else ''}
            if rest[1] not in fields:
                return 2
            print(fields[rest[1]])
        elif command == 'summary' and len(rest) == 1:
            print(summary(parse(read_file(rest[0]), strict=False)))
        elif command == 'orientation-of' and len(rest) == 1:
            packs = orientations(sys.stdin.read(MOST + 1)[:MOST])
            if rest[0] not in packs:
                raise Invalid('the list does not name that pack')
            print(packs[rest[0]])
        elif command == 'features' and not rest:
            print('\n'.join(FEATURES))
        else:
            print(__doc__.strip(), file=sys.stderr)
            return 2
    except (Invalid, OSError, ValueError) as e:
        print('unit: %s' % (e if isinstance(e, Invalid) else e.__class__.__name__), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
