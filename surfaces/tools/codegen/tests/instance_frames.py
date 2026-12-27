#!/usr/bin/env python3
"""Records every frame the gateway writes for each configuration its instances run with.

The proof that a change to how the gateway is started or how it dispatches leaves the wire as it
was: the frames written for the same tablet messages, before and after, are the same.

    python3 tools/codegen/tests/instance_frames.py --write    # record into instance-frames/
    python3 tools/codegen/tests/instance_frames.py --check    # exit 1 if anything differs
    python3 tools/codegen/tests/instance_frames.py --show CONFIG   # print one transcript

Each configuration is one shape the live instances have (placeholder values only, no house data):

  bedroom     the read-only RupertLife feed, two lamps, a lamp group with its room entity, a TV
  familyroom  two lamps and a wall dimmer, the lamp group, whole-room scenes (in the Christmas
              season), a ceiling group, a TV with opt-in keys, an app key and recents
  kitchen     room lights (gateway/examples/kitchen-room-lights.json), a TV, the doorbell with its
              camera, and two tablets
  bedroomtext the bedroom with the keyboard path to its TV (tv-text-v1: --tv-text, or tv_text in
              its room file and the private tvtext.json); the TV's keyboard channel is an
              in-process fake that records what it was sent
  bedroomtitles the bedroom with three app keys, recents and titles (tv-titles-v1: --tv-titles and
              --tv-titles-state, or titles in its room file and the private tvtitles.json). The
              catalogue is catalogue_invented.py beside this file, the TV
              an in-process fake that records every request made of it, and the helper app on it
              a fake that collects its one job over the gateway's helper endpoint (HTTP, in
              process, from the TV's address), checks the signature and reports as the script
              says; what the TV was asked and what the helper would launch are recorded too

Each is started the way an instance starts it: `server.run` with the instance's own command line,
and, where the code under test has it, from the instance's room description. Nothing reaches a
network: Home Assistant and the TV's local API are a small in-process fake that follows what is
asked of it, every socket refuses to connect, and the listening socket is replaced by a callback
the recorder drives. Time is virtual: the event loop's clock and time.monotonic/sleep advance only
when everything waits, and the lighting and TV workers run on the loop's thread, so the same
messages always give the same frames at the same moments.

What is recorded, per configuration:
  script   a scripted session (or two, for two tablets) with every message kind the configuration
           takes, each frame the gateway writes with the virtual second it was written at
  sweep    every tablet-to-gateway frame of protocol/schemas/frames, each in a session of its own
           (hello, every capability the configuration offers, the frame, a ping), with what the
           gateway wrote; kept as a count and a SHA-256, the frames themselves are too many
"""
import argparse, asyncio, contextlib, datetime, hashlib, io, json, os, re, socket, ssl, sys, tempfile, time, types, urllib.error, urllib.parse, urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
GATEWAY = ROOT / 'gateway'
FIXTURES = Path(__file__).resolve().parent / 'instance-frames'
FRAMES = ROOT / 'protocol' / 'schemas' / 'frames'
sys.path.insert(0, str(GATEWAY))
import light_groups  # noqa: E402
import server  # noqa: E402
import tv_launch  # noqa: E402
import tv_text  # noqa: E402
import tv_titles  # noqa: E402

TOKENS = {'tablet-a': 'instance-frames-test-token-not-a-real-secret-a',
          'tablet-c': 'instance-frames-test-token-not-a-real-secret-c'}
HA = 'https://homeassistant.example'
HA_TOKEN = 'placeholder-not-a-token'
TODAY = datetime.date(2026, 12, 10)          # inside the family room's Christmas season
UTC = re.compile(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)')
EVENT = '00000000-0000-4000-8000-%012d'
ACTION = '10000000-0000-4000-8000-%012d'

# ---- the configurations ------------------------------------------------------------------------


def ha(devices, **more):
    return dict({'base_url': HA, 'token': HA_TOKEN, 'allow_local_http': False, 'allowed_devices': list(devices)}, **more)


def tv_config(devices, keys, **tv):
    return ha(devices, tv=dict({'id': 'room_tv', 'media_player': 'media_player.example_tv', 'remote': 'remote.example_tv', 'keys': keys}, **tv))


BASE_KEYS = ['power_on', 'power_off', 'volume_up', 'volume_down', 'mute_on', 'mute_off', 'mute_toggle', 'up', 'down', 'left', 'right', 'ok', 'back', 'home', 'play', 'pause']
FAMILY_EXTRA = ['rewind', 'fast_forward', 'play_pause', 'app_youtube', 'app_netflix']
DOORBELL = {'id': 'front_door', 'label': 'Front door', 'device_id': '0123456789abcdef0123456789abcdef',
            'events': {'chime': 'event.example_chime', 'motion': 'event.example_motion'}}
CAMERA = 'camera.example_door'


def keyboard_file(home):
    """tvtext.json: the TV's (documentation) address and the pairing file in the state directory."""
    pairing = home / 'state' / 'tv-text-pairing.json'
    tv_text.write_pairing(str(pairing), 'instancefrhames0token', '0' * 64)
    return {'host': '192.0.2.20', 'pairing_file': str(pairing)}


TITLES_TV = '192.0.2.20'                 # the titles configuration's TV (a documentation address)
TITLES_KEY = '5a' * 32                   # its helper key: a test value, never a real one
TITLES_APPS = ['app_netflix', 'app_hulu', 'app_hbo']


def titles_file(home):
    """tvtitles.json: the TV, its family, the helper's key and port, the services, the catalogue."""
    return {'host': TITLES_TV, 'family': 'samsung-tizen-2024', 'helper': {'key': TITLES_KEY, 'port': 9451},
            'services': ['app_netflix', 'app_hulu', 'app_hbo', 'app_disney'], 'catalogue': {'source': 'invented', 'country': 'US'}}


def configurations():
    """{name: {'devices', 'files' (name -> JSON, a path to copy, or a function of the
    instance's directory giving JSON), 'private', 'argv' (old options,
    paths relative to the configuration's directory), 'room' (its room description, or None),
    'actions' (what its tablets advertise), 'lights' (fake Home Assistant entities)}}"""
    one = ['tablet-a']
    two = ['tablet-a', 'tablet-c']
    return {
        'bedroom': {
            'devices': one,
            'files': {
                'interface.json': ROOT / 'gateway/examples/rupertlife-startup.json',
                'adapter.json': {'base_url': 'https://example-rupert-life.cloudfunctions.net', 'token': 'placeholder-upstream-credential', 'contract': 'rupert-surface-v1'},
                'lights.json': ha(one, bindings={'left': 'light.example_left', 'right': 'light.example_right'}, labels={'left': 'Left', 'right': 'Right'}),
                'tv.json': tv_config(one, BASE_KEYS),
            },
            'argv': ['--rupertlife-config', 'adapter.json', '--rupertlife-cache', 'state/display.json',
                     '--home-assistant-config', 'lights.json', '--light-ledger', 'state/light-actions.sqlite3',
                     '--tv-config', 'tv.json', '--light-group', 'bedroom', '--light-group-entity', 'light.example_room'],
            'room': {'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'bedroom', 'room_entity': True},
                     'tv': {'config': 'tv.json'}, 'rupertlife': {'config': 'adapter.json', 'cache': True}},
            'actions': ['light-state-v1', 'light-group-v1', 'light-room-v1', 'tv-key-v1', 'light-attempts-v1'],
            'entities': {'light.example_left': ('on', 40, 2700), 'light.example_right': ('on', 40, 2700),
                         'light.example_room': ('group', ['light.example_left', 'light.example_right'])},
        },
        'familyroom': {
            'devices': one,
            'files': {
                'interface.json': {'version': 1, 'title': 'Family room', 'controls': [{'id': 'notice', 'type': 'text', 'label': 'Hello'}]},
                'lights.json': ha(one, bindings={'familyroom_left': 'light.example_left', 'familyroom_right': 'light.example_right', 'familyroom_main': 'light.example_wall'},
                                  labels={'familyroom_left': 'Left', 'familyroom_right': 'Right', 'familyroom_main': 'Main'}),
                'tv.json': tv_config(one, BASE_KEYS + FAMILY_EXTRA, local_api={'host': '192.0.2.10'}),
                'room-scenes.json': ROOT / 'gateway/examples/familyroom-scenes.json',
            },
            'argv': ['--home-assistant-config', 'lights.json', '--light-ledger', 'state/light-actions.sqlite3', '--tv-config', 'tv.json',
                     '--light-group', 'familyroom', '--light-group-entity', 'light.example_room', '--light-group-members', 'familyroom_left,familyroom_right',
                     '--light-ceiling-group', 'familyroom_ceiling', '--tv-extra-keys', ','.join(FAMILY_EXTRA),
                     '--room-scenes', 'room-scenes.json', '--tv-recents', 'state/tv-recents.json'],
            'room': {'lights': {'config': 'lights.json', 'pacing': 0, 'second_attempt': True},
                     'light-groups': {'id': 'familyroom', 'room_entity': True, 'members': ['familyroom_left', 'familyroom_right'],
                                      'room_scenes': 'room-scenes.json', 'ceiling': 'familyroom_ceiling'},
                     'tv': {'config': 'tv.json', 'extra_keys': FAMILY_EXTRA, 'recents': True, 'follow_front': False}},
            'actions': ['light-state-v1', 'light-group-v1', 'light-room-v1', 'tv-key-v1', 'light-attempts-v1', 'tv-app-v1'],
            'entities': {'light.example_left': ('on', 60, 2700), 'light.example_right': ('off', None, None), 'light.example_wall': ('on', 50, None),
                         'light.example_room': ('group', ['light.example_left', 'light.example_right'])},
        },
        'kitchen': {
            'devices': two,
            'files': {
                'interface.json': {'version': 1, 'title': 'Kitchen', 'controls': [{'id': 'notice', 'type': 'text', 'label': 'Hello'},
                                                                                  {'id': 'press', 'type': 'button', 'label': 'Press'}]},
                'lights.json': ha(two, bindings={'kitchen': 'light.example_kitchen', 'counter': 'light.example_counter', 'table': 'light.example_table',
                                                 'corner_lamp': 'light.example_corner_lamp', 'hall': 'light.example_hall'},
                                  labels={'kitchen': 'Kitchen', 'counter': 'Counter', 'table': 'Table', 'corner_lamp': 'Corner lamp', 'hall': 'Hall'},
                                  modes={'kitchen': {'select': 'input_select.example_mode', 'script': 'script.example_mode'}}),
                'tv.json': tv_config(two, BASE_KEYS),
                'doorbell.json': dict(ha(two), doorbell=DOORBELL, camera=CAMERA),
                'room-lights.json': ROOT / 'gateway/examples/kitchen-room-lights.json',
            },
            'argv': ['--home-assistant-config', 'lights.json', '--light-ledger', 'state/light-actions.sqlite3', '--tv-config', 'tv.json',
                     '--room-lights', 'room-lights.json', '--doorbell', 'doorbell.json'],
            'room': {'room-lights': {'config': 'lights.json', 'file': 'room-lights.json'}, 'tv': {'config': 'tv.json'},
                     'doorbell': {'config': 'doorbell.json', 'call_window': 180}},
            'actions': ['light-state-v1', 'tv-key-v1', 'room-lights-v1', 'doorbell-v1', 'doorbell-call-v1'],
            'entities': {'light.example_kitchen': ('on', 100, None), 'light.example_counter': ('off', None, None), 'light.example_table': ('on', 30, None),
                         'light.example_corner_lamp': ('unavailable', None, None), 'light.example_hall': ('off', None, None),
                         'input_select.example_mode': ('select', 'bright')},
        },
        'bedroomtext': {
            'devices': one,
            'files': {
                'interface.json': ROOT / 'gateway/examples/rupertlife-startup.json',
                'adapter.json': {'base_url': 'https://example-rupert-life.cloudfunctions.net', 'token': 'placeholder-upstream-credential', 'contract': 'rupert-surface-v1'},
                'lights.json': ha(one, bindings={'left': 'light.example_left', 'right': 'light.example_right'}, labels={'left': 'Left', 'right': 'Right'}),
                'tv.json': tv_config(one, BASE_KEYS),
                'tvtext.json': keyboard_file,
            },
            'argv': ['--rupertlife-config', 'adapter.json', '--rupertlife-cache', 'state/display.json',
                     '--home-assistant-config', 'lights.json', '--light-ledger', 'state/light-actions.sqlite3',
                     '--tv-config', 'tv.json', '--light-group', 'bedroomtext', '--light-group-entity', 'light.example_room',
                     '--tv-text', 'tvtext.json'],
            'room': {'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'bedroomtext', 'room_entity': True},
                     'tv': {'config': 'tv.json', 'tv_text': True}, 'rupertlife': {'config': 'adapter.json', 'cache': True}},
            'actions': ['light-state-v1', 'light-group-v1', 'light-room-v1', 'tv-key-v1', 'light-attempts-v1', 'tv-text-v1'],
            'entities': {'light.example_left': ('on', 40, 2700), 'light.example_right': ('on', 40, 2700),
                         'light.example_room': ('group', ['light.example_left', 'light.example_right'])},
        },
        'bedroomtitles': {
            'devices': one,
            'files': {
                'interface.json': ROOT / 'gateway/examples/rupertlife-startup.json',
                'adapter.json': {'base_url': 'https://example-rupert-life.cloudfunctions.net', 'token': 'placeholder-upstream-credential', 'contract': 'rupert-surface-v1'},
                'lights.json': ha(one, bindings={'left': 'light.example_left', 'right': 'light.example_right'}, labels={'left': 'Left', 'right': 'Right'}),
                'tv.json': tv_config(one, BASE_KEYS + TITLES_APPS, local_api={'host': TITLES_TV}),
                'tvtitles.json': titles_file,
            },
            'argv': ['--rupertlife-config', 'adapter.json', '--rupertlife-cache', 'state/display.json',
                     '--home-assistant-config', 'lights.json', '--light-ledger', 'state/light-actions.sqlite3',
                     '--tv-config', 'tv.json', '--light-group', 'bedroomtitles', '--light-group-entity', 'light.example_room',
                     '--tv-extra-keys', ','.join(TITLES_APPS), '--tv-recents', 'state/tv-recents.json',
                     '--tv-titles', 'tvtitles.json', '--tv-titles-state', 'state/tv-titles.json'],
            'room': {'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'bedroomtitles', 'room_entity': True},
                     'tv': {'config': 'tv.json', 'extra_keys': TITLES_APPS, 'recents': True, 'titles': True},
                     'rupertlife': {'config': 'adapter.json', 'cache': True}},
            'actions': ['light-state-v1', 'light-group-v1', 'light-room-v1', 'tv-key-v1', 'light-attempts-v1', 'tv-app-v1', 'tv-titles-v1'],
            'entities': {'light.example_left': ('on', 40, 2700), 'light.example_right': ('on', 40, 2700),
                         'light.example_room': ('group', ['light.example_left', 'light.example_right'])},
        },
    }


PRIVATE = ('devices.json', 'lights.json', 'tv.json', 'tvtext.json', 'tvtitles.json', 'doorbell.json', 'adapter.json')


def lay_out(name, config, home):
    """Write a configuration's files into `home`, as an instance's directory holds them."""
    home.mkdir(mode=0o700)
    (home / 'state').mkdir(mode=0o700)
    files = dict(config['files'], **{'devices.json': {d: TOKENS[d] for d in config['devices']}})
    for file, content in files.items():
        if callable(content):
            content = content(home)
        data = content.read_bytes() if isinstance(content, Path) else (json.dumps(content, indent=1) + '\n').encode()
        (home / file).write_bytes(data)
        os.chmod(home / file, 0o600 if file in PRIVATE else 0o644)
    return home


def old_argv(config, home):
    """The instance's command line, as install_room_instance.sh writes it (without its listening address)."""
    words = ['--credentials', 'devices.json', '--interface', 'interface.json', '--cert', 'cert.pem', '--key', 'key.pem',
             '--bind', '127.0.0.1', '--port', '9443'] + config['argv']
    return [str(home / w) if re.fullmatch(r'[a-z0-9./-]+\.(json|pem|sqlite3)', w) else w for w in words]


def parse(argv):
    """server.py's own argument parser: server.parser() where the code has it, else the one its
    __main__ builds (the code before the room description)."""
    if hasattr(server, 'parser'):
        return server.parser().parse_args(argv)
    source = (GATEWAY / 'server.py').read_text()
    body = source.split("if __name__=='__main__':", 1)[1]
    parser_lines = []
    for line in body.split('\n'):
        stripped = line.strip()
        if stripped.startswith('args=p.parse_args()'):
            break
        parser_lines.append(stripped)
    namespace = {'argparse': __import__('argparse')}
    exec('\n'.join(parser_lines), namespace)
    return namespace['p'].parse_args(argv)


# ---- virtual time --------------------------------------------------------------------------------

class Clock:
    def __init__(self):
        self.now = 1000.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        if seconds > 0:
            self.now += seconds


class VirtualLoop(asyncio.SelectorEventLoop):
    """The clock moves only when every task waits: to the next timer, at once."""

    def __init__(self, clock):
        super().__init__()
        self.clock = clock
        real = self._selector.select

        def select(timeout=None):
            if timeout is None:
                raise RuntimeError('every task waits for something that never comes')
            if timeout > 0:
                self.clock.now += timeout + 1e-7
            return real(0)
        self._selector.select = select

    def time(self):
        return self.clock.now

    def run_in_executor(self, executor, func, *args):
        future = self.create_future()
        try:
            future.set_result(func(*args))
        except BaseException as error:  # noqa: BLE001 - handed to the awaiting task as it would be
            future.set_exception(error)
        return future


class FixedDate(datetime.date):
    @classmethod
    def today(cls):
        return cls(TODAY.year, TODAY.month, TODAY.day)


# ---- Home Assistant and the TV, in process ---------------------------------------------------------

class Reply(io.BytesIO):
    def __init__(self, body, status=200):
        super().__init__(body)
        self.status = status
        self.headers = types.SimpleNamespace(get_content_type=lambda: 'application/json')

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


class FakeHome:
    """Home Assistant as the gateway sees it: entity states, and services that change them."""

    def __init__(self, entities):
        self.states = {}
        self.groups = {}
        for entity, spec in entities.items():
            if spec[0] == 'group':
                self.groups[entity] = spec[1]
            elif spec[0] == 'select':
                self.states[entity] = {'state': spec[1], 'attributes': {}}
            else:
                self.states[entity] = self.lamp(*spec)
        self.states['media_player.example_tv'] = {'state': 'on', 'attributes': {'is_volume_muted': False}}
        self.states['remote.example_tv'] = {'state': 'on', 'attributes': {}}
        self.apps = {}
        self.recording = None           # set by the Recording: where the titles TV's requests are noted

    @staticmethod
    def lamp(state, level, kelvin):
        attributes = {}
        if state == 'on':
            attributes = {'brightness': round(level * 255 / 100), 'color_mode': 'color_temp' if kelvin else 'brightness'}
            if kelvin:
                attributes['color_temp_kelvin'] = kelvin
        return {'state': state, 'attributes': attributes}

    def state(self, entity):
        if entity in self.groups:
            members = [self.states[m] for m in self.groups[entity]]
            on = any(m['state'] == 'on' for m in members)
            return {'entity_id': entity, 'state': 'on' if on else 'off', 'last_updated': '2026-12-10T07:00:00+00:00',
                    'attributes': {'cync_target': 'group', 'member_count': len(members)}}
        if entity not in self.states:
            return None
        return dict(self.states[entity], entity_id=entity, last_updated='2026-12-10T07:00:00+00:00', last_changed='2026-12-10T07:00:00+00:00')

    def light(self, entity, service, data):
        targets = self.groups.get(entity, [entity])
        for target in targets:
            current = self.states.get(target)
            if current is None or current['state'] not in ('on', 'off'):
                continue
            if service == 'turn_off':
                self.states[target] = {'state': 'off', 'attributes': {}}
                continue
            attributes = dict(current['attributes']) if current['state'] == 'on' else {'brightness': 255, 'color_mode': 'brightness'}
            if 'brightness_pct' in data:
                attributes['brightness'] = round(data['brightness_pct'] * 255 / 100)
            if 'color_temp_kelvin' in data:
                attributes.update(color_mode='color_temp', color_temp_kelvin=data['color_temp_kelvin'])
                attributes.pop('rgb_color', None)
            if 'rgb_color' in data:
                attributes.update(color_mode='rgb', rgb_color=list(data['rgb_color']))
                attributes.pop('color_temp_kelvin', None)
            self.states[target] = {'state': 'on', 'attributes': attributes}

    def service(self, domain, service, data):
        entity = data.get('entity_id')
        if domain == 'light':
            self.light(entity, service, data)
        elif domain == 'input_select' and service == 'select_option':
            self.states[entity] = {'state': data['option'], 'attributes': {}}
        elif domain == 'script':
            self.states['input_select.example_mode'] = {'state': data['mode'], 'attributes': {}}
            self.light('light.example_kitchen', 'turn_on', {'brightness_pct': data['level']})
        elif domain == 'media_player':
            tv = self.states['media_player.example_tv']
            if service == 'turn_off':
                tv['state'] = 'off'
            elif service == 'volume_mute':
                tv['attributes']['is_volume_muted'] = data['is_volume_muted']
        elif domain == 'remote':
            tv = self.states['media_player.example_tv']
            if data.get('command') == ['KEY_POWER']:
                tv['state'] = 'off' if tv['state'] == 'on' else 'on'
            elif data.get('command') == ['KEY_MUTE']:
                tv['attributes']['is_volume_muted'] = not tv['attributes'].get('is_volume_muted')
        return []

    def open(self, director, request, data=None, timeout=None):
        url = request if isinstance(request, str) else request.full_url
        body = data if data is not None else (None if isinstance(request, str) else request.data)
        parts = urllib.parse.urlsplit(url)
        if parts.netloc == 'homeassistant.example':
            if parts.path.startswith('/api/states/'):
                state = self.state(parts.path[len('/api/states/'):])
                if state is None:
                    raise urllib.error.HTTPError(url, 404, 'Not Found', {}, io.BytesIO(b'{}'))
                return Reply(json.dumps(state).encode())
            if parts.path.startswith('/api/services/'):
                domain, service = parts.path[len('/api/services/'):].split('/', 1)
                return Reply(json.dumps(self.service(domain, service, json.loads(body or b'{}'))).encode())
            raise urllib.error.HTTPError(url, 404, 'Not Found', {}, io.BytesIO(b'{}'))
        if parts.netloc == '192.0.2.10:8001' and parts.path == '/api/v2/':
            # The TV's own description, asked once for a tap that needs the TV on (gateway/tv.py,
            # Tv.on_now): its power, which here is what Home Assistant's state says too.
            on = self.states['media_player.example_tv']['state'] == 'on'
            self.own_reads = getattr(self, 'own_reads', 0) + 1
            return Reply(json.dumps({'device': {'PowerState': 'on' if on else 'standby'}}).encode())
        if parts.netloc == '192.0.2.10:8001' and parts.path.startswith('/api/v2/applications/'):
            app = parts.path.rsplit('/', 1)[1]
            if body is not None or (not isinstance(request, str) and request.get_method() == 'POST'):
                self.apps = {app: True}
                return Reply(b'true')
            return Reply(json.dumps({'id': app, 'running': app in self.apps, 'visible': app in self.apps}).encode())
        if parts.hostname == TITLES_TV:
            return self.titles_tv(parts, request)
        raise urllib.error.URLError('no network in a frame recording')

    def titles_tv(self, parts, request):
        """The titles configuration's TV: it takes a DIAL stop and an app launch, notes each with
        its virtual second, and is never asked anything else. Opening the helper starts it."""
        method = request.get_method()
        recording = self.recording
        recording.tv_requests.append([round(recording.loop.time() - recording.start, 3), '%s :%d%s' % (method, parts.port, parts.path)])
        if parts.port == 8080 and method == 'DELETE' and parts.path.startswith('/ws/apps/') and parts.path.endswith('/run'):
            return Reply(b'', 200)
        if parts.port == 8001 and method == 'POST' and parts.path.startswith('/api/v2/applications/'):
            if parts.path.rsplit('/', 1)[1] == tv_launch.load().helper:
                recording.loop.create_task(helper_app(recording))
            return Reply(b'true')
        raise urllib.error.HTTPError(request.full_url, 404, 'Not Found', {}, io.BytesIO(b''))


async def helper_app(recording):
    """The helper app on the TV, opened by the TV's app launch: after a moment it collects its
    one job with a nonce of its own, checks the job's signature with the key it was built with,
    builds the launch from its own row of the launch table, and reports: as the script says."""
    how = recording.helper
    await asyncio.sleep(1.5)
    if how == 'absent':
        return
    nonce = '%032x' % (len(recording.helper_jobs) + 1)
    status, job = await helper_request(recording, 'GET /v1/job?n=%s HTTP/1.1\r\nHost: gateway\r\n\r\n' % nonce)
    if status != 200 or job is None or job.get('idle') is True:
        return
    key = bytes.fromhex(TITLES_KEY)
    signed = job['mac'] == tv_titles.job_mac(key, job['job'], job['row'], job['id'], nonce, job['tag']) and job['n'] == nonce
    row = tv_launch.load().rows[job['row']]
    recording.helper_jobs.append([round(recording.loop.time() - recording.start, 3),
                                  {'signed': signed, 'row': job['row'], 'target': row.target, 'operation': row.operation,
                                   'data': [list(item) for item in row.fill(job['id'])], 'reports': how}])
    if how == 'silent':
        return
    await asyncio.sleep(0.5)
    body = json.dumps({'job': job['job'], 'outcome': how, 'detail': '', 'mac': tv_titles.report_mac(key, job['job'], how, '')})
    await helper_request(recording, 'POST /v1/report HTTP/1.1\r\nHost: gateway\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n%s' % (len(body), body))


class HelperWriter:
    """The helper's side of one connection to the gateway's helper endpoint, from the TV's address."""

    def __init__(self):
        self.data, self.closed = [], False

    def write(self, data):
        self.data.append(bytes(data))

    async def drain(self):
        pass

    def close(self):
        self.closed = True

    async def wait_closed(self):
        pass

    def get_extra_info(self, name, default=None):
        return (TITLES_TV, 40000) if name == 'peername' else default


async def helper_request(recording, text):
    """One HTTP request to the gateway's helper endpoint, as the TV's web engine would make it:
    (status, the JSON body or None)."""
    callback = recording.listeners[0][0]
    reader = asyncio.StreamReader(limit=4096)
    reader.feed_data(text.encode('ascii'))
    reader.feed_eof()
    writer = HelperWriter()
    await callback(reader, writer)
    answer = b''.join(writer.data)
    if not answer:
        return None, None
    head, _, body = answer.partition(b'\r\n\r\n')
    return int(head.split()[1]), (json.loads(body) if body else None)


class FakeKeyboardTv:
    """The TV's remote channel as tv_text sees it (tv_text.connect replaced): a connection that
    takes commands, records each with its virtual second, and sends the TV's keyboard events
    when the script says so."""

    def __init__(self):
        self.received = []
        self.ws = None

    async def connect(self, host, port, pairing, allow_pairing, keep=None):
        if pairing is None:
            raise tv_text.Refused('not paired')
        self.ws = FakeKeyboardSocket(self)
        return self.ws, None

    def event(self, name):
        if self.ws is not None and not self.ws.closed:
            self.ws.events.put_nowait(json.dumps({'event': name}))


class FakeKeyboardSocket:
    def __init__(self, tv):
        self.tv, self.closed = tv, False
        self.events = asyncio.Queue()

    async def send(self, text):
        if self.closed:
            raise tv_text.Closed('closed')
        command = json.loads(text)
        params = command['params']
        what = params.get('event') or params.get('TypeOfRemote')
        if 'Cmd' in params:
            what += ' ' + __import__('base64').b64decode(params['Cmd']).decode('utf-8')
        self.tv.received.append([round(asyncio.get_running_loop().time() - self.tv.start, 3), what])

    async def receive(self):
        message = await self.events.get()
        if message is None:
            raise tv_text.Closed('closed')
        return message

    def abort(self):
        self.closed = True
        self.events.put_nowait(None)

    async def close(self):
        self.abort()


# ---- driving the gateway ----------------------------------------------------------------------------

class Writer:
    """A session's stream: every frame written, with the virtual second it was written at."""

    def __init__(self, loop, start):
        self.loop, self.start = loop, start
        self.lines = []
        self.closed = False

    def write(self, data):
        for line in bytes(data).splitlines():
            if line:
                self.lines.append((round(self.loop.time() - self.start, 3), json.loads(line)))

    async def drain(self):
        pass

    def close(self):
        self.closed = True

    def is_closing(self):
        return self.closed

    async def wait_closed(self):
        pass

    def get_extra_info(self, name, default=None):
        return ('127.0.0.1', 50000) if name == 'peername' else default


def wire(frame):
    return json.dumps(frame, separators=(',', ':'), ensure_ascii=False).encode() + b'\n'


def normalized(value):
    if isinstance(value, str):
        return UTC.sub('<utc>', value)
    if isinstance(value, list):
        return [normalized(v) for v in value]
    if isinstance(value, dict):
        return {k: normalized(v) for k, v in value.items()}
    return value


class Recording:
    """One configuration's gateway, started as its instance starts it, in virtual time."""

    def __init__(self, name, config, argv, home):
        self.name, self.config, self.argv, self.home = name, config, argv, home
        self.clock = Clock()
        self.home_assistant = FakeHome(config['entities'])
        self.home_assistant.recording = self
        self.keyboard_tv = FakeKeyboardTv()
        # The titles TV and its helper: what was asked of the TV, what the helper was given.
        self.tv_requests, self.helper_jobs, self.helper = [], [], 'launched'

    @contextlib.contextmanager
    def world(self):
        clock = self.clock

        def refuse(*args, **kwargs):
            raise OSError('no network in a frame recording')

        async def start_server(callback, *args, **kwargs):
            # The gateway's own listener is the first one started; any later one is another
            # listener of the gateway process (the helper's), kept apart.
            if self.callback is None:
                self.callback = callback
            else:
                self.listeners.append((callback, args, kwargs))
            return FakeServer()
        shim = types.SimpleNamespace(date=FixedDate, timedelta=datetime.timedelta, datetime=datetime.datetime, timezone=datetime.timezone)
        home = self.home_assistant
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.object(time, 'monotonic', clock.monotonic))
            stack.enter_context(mock.patch.object(time, 'sleep', clock.sleep))
            stack.enter_context(mock.patch.object(socket, 'getaddrinfo', refuse))
            stack.enter_context(mock.patch.object(socket, 'create_connection', refuse))
            stack.enter_context(mock.patch.object(socket.socket, 'connect', refuse))
            stack.enter_context(mock.patch.object(urllib.request.OpenerDirector, 'open', lambda director, request, data=None, timeout=None: home.open(director, request, data, timeout)))
            stack.enter_context(mock.patch.object(asyncio, 'start_server', start_server))
            stack.enter_context(mock.patch.object(ssl.SSLContext, 'load_cert_chain', lambda *a, **k: None))
            stack.enter_context(mock.patch.object(light_groups, 'datetime', shim))
            stack.enter_context(mock.patch.object(tv_text, 'connect', self.keyboard_tv.connect))
            # Refs and job ids are random: here they count up, so a recording is the same every time.
            counters = {'ref': 0, 'job': 0}

            def new_token():
                counters['ref'] += 1
                return 'ref-%012d' % counters['ref']

            def new_job_id():
                counters['job'] += 1
                return '%032x' % counters['job']
            stack.enter_context(mock.patch.object(tv_titles, 'new_token', new_token))
            stack.enter_context(mock.patch.object(tv_titles, 'new_job_id', new_job_id))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            yield

    def run(self, script):
        """Start the gateway, run `script(recording)` against it, stop it. Returns the script's result."""
        with self.world():
            loop = VirtualLoop(self.clock)
            asyncio.set_event_loop(loop)
            try:
                return loop.run_until_complete(self.main(script))
            finally:
                asyncio.set_event_loop(None)
                loop.close()

    async def main(self, script):
        self.callback = None
        self.listeners = []
        self.loop = asyncio.get_running_loop()
        self.start = self.loop.time()
        self.keyboard_tv.start = self.start
        args = parse(self.argv)
        running = asyncio.create_task(server.run(args))
        while self.callback is None:
            if running.done():
                running.result()
                raise AssertionError('the gateway ended before it listened')
            await asyncio.sleep(0)
        self.gateway = self.callback.__self__
        doorbell = getattr(self.gateway, 'doorbell', None)
        if doorbell is not None:
            doorbell.key = b'\x00' * 32         # event ids are a keyed hash: the same key every time
        await asyncio.sleep(0.5)                # the first reads of Home Assistant
        try:
            return await script(self)
        finally:
            running.cancel()
            await asyncio.gather(running, return_exceptions=True)

    def session(self):
        reader = asyncio.StreamReader(limit=server.MAX_LINE)
        writer = Writer(self.loop, self.start)
        task = asyncio.create_task(self.callback(reader, writer))
        return Session(reader, writer, task)

    def hello(self, device):
        return wire({'v': 1, 'type': 'hello', 'device_id': device, 'token': TOKENS[device]})

    def capabilities(self, actions=None):
        return wire({'v': 1, 'type': 'capabilities', 'runtime': 'rupert-surface/0.1-dev', 'schema_versions': [1],
                     'controls': ['text', 'button', 'toggle', 'slider'], 'actions': self.config['actions'] if actions is None else actions})


class FakeServer:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def serve_forever(self):
        await asyncio.get_running_loop().create_future()


class Session:
    def __init__(self, reader, writer, task):
        self.reader, self.writer, self.task = reader, writer, task

    def send(self, *lines):
        for line in lines:
            self.reader.feed_data(line)

    async def end(self):
        self.reader.feed_eof()
        await self.task


# ---- the scripted sessions ----------------------------------------------------------------------------

def counter():
    n = [0]

    def next_id(pattern):
        n[0] += 1
        return pattern % n[0]
    return next_id


def interaction(next_id, control, value):
    return wire({'v': 1, 'type': 'interaction', 'event_id': next_id(EVENT), 'control': control, 'value': value})


def light_set(next_id, kind, value, group):
    return wire({'v': 1, 'type': 'light_set', 'event_id': next_id(EVENT), 'group': group, 'kind': kind, 'value': value})


def room_light_set(next_id, target, kind, value):
    return wire({'v': 1, 'type': 'room_light_set', 'event_id': next_id(EVENT), 'target': target, 'kind': kind, 'value': value})


def tv_key(next_id, key):
    return wire({'v': 1, 'type': 'tv_key', 'action_id': next_id(ACTION), 'tv': 'room_tv', 'key': key})


def tv_keyboard(open_):
    return wire({'v': 1, 'type': 'tv_keyboard', 'tv': 'room_tv', 'open': open_})


def tv_text_send(next_id, text):
    return wire({'v': 1, 'type': 'tv_text', 'action_id': next_id(ACTION), 'tv': 'room_tv', 'action': 'send', 'text': text})


def tv_text_end(next_id):
    return wire({'v': 1, 'type': 'tv_text', 'action_id': next_id(ACTION), 'tv': 'room_tv', 'action': 'end'})


def keyboard_event(name):
    async def step(recording):
        recording.keyboard_tv.event(name)
    return step


def tv_title_search(next_id, text):
    return wire({'v': 1, 'type': 'tv_title_search', 'search_id': next_id(ACTION), 'tv': 'room_tv', 'text': text})


def last_frame(recording, kind):
    return [frame for _, frame in recording.first.writer.lines if frame['type'] == kind][-1]


def open_offer(next_id, title, offer=0):
    """Open an offer of the newest results by its ref, as a tap on a service's mark does."""
    async def step(recording):
        ref = last_frame(recording, 'tv_title_results')['titles'][title]['offers'][offer]['ref']
        recording.first.send(wire({'v': 1, 'type': 'tv_title_open', 'action_id': next_id(ACTION), 'tv': 'room_tv', 'ref': ref}))
    return step


def recent(kind, index, **more):
    """Open, keep or remove a recent of the newest tv_titles frame by its ref."""
    async def step(recording):
        ref = last_frame(recording, 'tv_titles')['recent'][index]['ref']
        recording.first.send(wire(dict({'v': 1, 'type': kind, 'tv': 'room_tv', 'ref': ref}, **more)))
    return step


def thumb_of(title):
    async def step(recording):
        thumb = last_frame(recording, 'tv_title_results')['titles'][title]['thumb']
        recording.first.send(wire({'v': 1, 'type': 'tv_title_thumb_get', 'tv': 'room_tv', 'thumb': thumb}))
    return step


def helper_will(how):
    async def step(recording):
        recording.helper = how
    return step


HEALTH = wire({'v': 1, 'type': 'health', 'runtime_uptime_s': 3600, 'pending_events': 0, 'mem_available_kib': 512000, 'battery_percent': 87})
PING = wire({'v': 1, 'type': 'ping'})


def steps(name, recording):
    """The scripted messages of each configuration, as (seconds to wait first, line)."""
    n = counter()
    common = [(0, recording.hello('tablet-a')), (0.5, recording.capabilities()), (0.5, PING), (0.2, HEALTH)]
    if name == 'bedroom':
        return common + [
            (0.5, interaction(n, 'left', False)), (6, interaction(n, 'left', True)),
            (6, light_set(n, 'level', 70, 'bedroom')), (6, light_set(n, 'tone', 'candle', 'bedroom')),
            (6, light_set(n, 'scene', 'evening', 'bedroom')), (6, light_set(n, 'power', False, 'bedroom')),
            (6, light_set(n, 'power', True, 'bedroom')), (6, light_set(n, 'scene', 'all_off', 'bedroom')),
            (6, tv_key(n, 'volume_up')), (1, tv_key(n, 'mute_on')), (1, tv_key(n, 'power_off')), (8, tv_key(n, 'power_on')),
            (8, tv_key(n, 'home')), (2, PING), (15, PING), (1, interaction(n, 'notice', True))]
    if name == 'familyroom':
        return common + [
            (0.5, interaction(n, 'familyroom_main', False)), (6, light_set(n, 'scene', 'xmas_red_green', 'familyroom')),
            (8, light_set(n, 'scene', 'chill', 'familyroom')), (8, light_set(n, 'level', 30, 'familyroom_ceiling')),
            (6, light_set(n, 'power', False, 'familyroom_ceiling')), (6, light_set(n, 'tone', 'daylight', 'familyroom')),
            (6, light_set(n, 'power', False, 'familyroom')), (6, light_set(n, 'scene', 'xmas_white', 'familyroom')),
            (8, tv_key(n, 'app_youtube')), (8, wire({'v': 1, 'type': 'tv_recent_remove', 'tv': 'room_tv', 'app': 'app_youtube'})),
            (1, tv_key(n, 'rewind')), (1, tv_key(n, 'play_pause')), (8, PING), (1, light_set(n, 'scene', 'no_such', 'familyroom'))]
    if name == 'kitchen':
        return common + [
            (0.5, room_light_set(n, 'counter', 'power', True)), (6, room_light_set(n, 'room', 'scene', 'dinner')),
            (8, room_light_set(n, 'kitchen', 'mode', 'evening')), (8, room_light_set(n, 'table', 'level', 55)),
            (6, room_light_set(n, 'corner_lamp', 'tone', 'warm')), (6, room_light_set(n, 'room', 'power', False)),
            (8, room_light_set(n, 'kitchen', 'mode_is', 'bright')), (6, tv_key(n, 'mute_toggle')),
            (2, wire({'v': 1, 'type': 'doorbell_call_start', 'call': 'c56a4180-65aa-42ec-a945-5fd21dec0538'})),
            (1, wire({'v': 1, 'type': 'doorbell_clip_get', 'id': 'AAAAAAAAAAAAAAAAAAAAAAAA'})),
            (1, wire({'v': 1, 'type': 'interaction', 'event_id': n(EVENT), 'control': 'press', 'value': True})), (4, PING),
            (1, ring), (1, wire({'v': 1, 'type': 'doorbell_clip_get', 'id': 'CLN03PoeDff7bRdFfGKtF6H3'})), (2, PING)]
    if name == 'bedroomtext':
        # The keys as in the bedroom, then the keyboard: opened, live text replaced, the TV's own
        # keyboard reported, the search run, a key between, two sends at once (the second waits),
        # four at once (one written, one waiting, the fourth refused while the third waits), closed, a send after it (refused), opened again and
        # left to the idle limit, then a send that opens it again.
        return common + [
            (0.5, light_set(n, 'level', 70, 'bedroomtext')), (6, tv_key(n, 'volume_up')),
            (1, tv_keyboard(True)), (1, tv_text_send(n, 'str')), (0.4, tv_text_send(n, 'lanterns')),
            (0.5, keyboard_event('ms.remote.imeStart')), (0.5, tv_text_send(n, 'lanterns adrift')),
            (1, tv_text_end(n)), (0.5, keyboard_event('ms.remote.imeEnd')), (0.5, tv_key(n, 'ok')),
            (1, tv_text_send(n, 'Amélie 🎬 2001')), (0, tv_text_send(n, 'Amélie 🎬 2001 x')), (2, PING),
            (0, tv_text_send(n, 'a')), (0, tv_text_send(n, 'ab')), (0, tv_text_send(n, 'abc')), (0, tv_text_send(n, 'abcd')), (2, PING),
            (1, tv_keyboard(False)), (1, tv_text_send(n, 'after')), (1, tv_keyboard(True)), (1, tv_keyboard(True)),
            (10, PING), (10, PING), (10, PING), (10, PING), (10, PING), (10, PING), (10, PING), (10, PING), (10, PING), (10, PING),
            (10, PING), (10, PING), (10, PING), (1, tv_text_send(n, 'again')), (2, PING)]
    if name == 'bedroomtitles':
        # A search, a picture, a title opened through the helper (Hulu), HOME (what was opened is
        # no longer claimed), Netflix (stopped first, three seconds, then the helper) with a second
        # open while it is out (refused), the recent kept and opened again by its ref, an offer
        # with no title form (the app only), searches that find nothing and that cannot be asked,
        # a ref never issued, the TV off (refused, nothing sent), a helper that never collects, a
        # helper that reports an error (the app opens instead), and the next opens go as ever.
        opening = lambda title, offer=0: open_offer(n, title, offer)        # noqa: E731
        return common + [
            (0.5, tv_title_search(n, 'the kite')), (1, thumb_of(0)), (1, opening(0)), (6, PING),
            (10, tv_key(n, 'home')), (2, tv_title_search(n, 'lanterns adrift')), (1, opening(0)), (0.5, opening(2)), (9, PING),
            (1, recent('tv_title_keep', 1, keep=True)), (1, recent('tv_title_open', 1, action_id=n(ACTION))), (6, PING),
            (2, tv_title_search(n, 'tide part two')), (1, opening(2)), (3, PING),
            (1, tv_title_search(n, 'zzzz')), (1, tv_title_search(n, 'offline')), (1, tv_title_search(n, 'The Kite')),
            (1, wire({'v': 1, 'type': 'tv_title_open', 'action_id': n(ACTION), 'tv': 'room_tv', 'ref': 'never-issued-ref-1'})),
            (1, recent('tv_title_remove', 1)),
            (1, tv_key(n, 'power_off')), (8, opening(0)), (2, tv_key(n, 'power_on')), (8, PING),
            (1, helper_will('absent')), (0, opening(0)), (10, PING), (12, PING),
            (1, helper_will('error')), (0, opening(0)), (6, opening(0)), (1, recent('tv_title_open', 0, action_id=n(ACTION))), (2, PING)]
    raise KeyError(name)


async def ring(recording):
    """The doorbell connected and rung, as Home Assistant's events would have it (no socket)."""
    bell = recording.gateway.doorbell
    await bell.set_available(True)
    await bell.new_event('nest-event-one', 'ring', datetime.datetime(2026, 12, 10, 7, 0, 0, tzinfo=datetime.timezone.utc), 'nest')


async def pinging(session):
    """A tablet that only listens still pings, as the runtime does, so its session stays."""
    while True:
        await asyncio.sleep(10)
        session.send(PING)


async def scripted(recording):
    """The configuration's scripted session; for two tablets, the second one beside it."""
    second = None
    if len(recording.config['devices']) > 1:
        second = recording.session()
        second.send(recording.hello('tablet-c'))
        await asyncio.sleep(0.25)
        second.send(recording.capabilities())
        pings = asyncio.create_task(pinging(second))
    first = recording.first = recording.session()
    for wait, step in steps(recording.name, recording):
        await asyncio.sleep(wait)
        if callable(step):
            await step(recording)
        else:
            first.send(step)
    await asyncio.sleep(6)
    await first.end()
    await asyncio.sleep(1)
    out = {'tablet-a': normalized([list(l) for l in first.writer.lines])}
    if recording.keyboard_tv.received:
        out['tv-keyboard-channel'] = recording.keyboard_tv.received
    if recording.name == 'bedroomtitles':
        out['tv-requests'] = recording.tv_requests
        out['helper-jobs'] = recording.helper_jobs
    if second is not None:
        await asyncio.sleep(2)
        pings.cancel()
        await second.end()
        out['tablet-c'] = normalized([list(l) for l in second.writer.lines])
    return out


# Contracts left out of the sweep (--without): to compare against a recording made before a
# contract's frames were taken by any gateway, as for tv-text-v1 on 2026-12-10.
WITHOUT = set()


def shared_frames():
    """Every frame a tablet sends of the shared frames, in a fixed order."""
    out = []
    for path in sorted(FRAMES.glob('*.json')):
        if path.stem in WITHOUT:
            continue
        data = json.loads(path.read_text(encoding='utf-8'))
        for entry in data['frames']:
            # A message no side validates yet belongs to a contract that is designed and not
            # wired (tv-grid-v1 on 2026-12-10): no gateway takes it, so it is not swept until
            # its wiring gives it a validator and the recordings are made again.
            if entry['direction'] == 'tablet-to-gateway' and entry['validated_by']:
                out.append((path.stem, entry))
    return out


def sweep_lines(recording, entry):
    test = (entry['raw'].encode() + b'\n') if 'raw' in entry else wire(entry['frame'])
    hello = recording.hello('tablet-a')
    if entry['message'] == 'hello':
        return [test, PING]
    if entry['message'] == 'capabilities':
        return [hello, test, PING]
    return [hello, recording.capabilities(), test, PING]


async def sweep(recording):
    digest = hashlib.sha256()
    taken = 0
    count = 0
    for contract, entry in shared_frames():
        session = recording.session()
        session.send(*sweep_lines(recording, entry))
        await asyncio.sleep(1)
        await session.end()
        frames = normalized([f for _, f in session.writer.lines])
        taken += any(f == {'v': 1, 'type': 'pong'} for f in frames)
        count += 1
        digest.update(json.dumps([contract, entry['name'], frames], sort_keys=True, separators=(',', ':')).encode())
        digest.update(b'\n')
    return {'frames': count, 'taken': taken, 'sha256': digest.hexdigest()}


def record(name, how='argv'):
    """{'script': ..., 'sweep': ...} for one configuration, started from its command line
    (`argv`) or from its room description (`room`)."""
    config = configurations()[name]
    with tempfile.TemporaryDirectory() as tmp:
        home = lay_out(name, config, Path(tmp) / name)
        argv = start_words(config, home, how, name)
        script = Recording(name, config, argv, home).run(scripted)
    with tempfile.TemporaryDirectory() as tmp:
        home = lay_out(name, config, Path(tmp) / name)
        argv = start_words(config, home, how, name)
        swept = Recording(name, config, argv, home).run(sweep)
    return {'configuration': name, 'script': script, 'sweep': swept}


def room_argv(name, config, home):
    """The instance started from its room description: room.json beside its private files, the
    room entity moved from the command line into the private lights configuration."""
    entity = config['argv'][config['argv'].index('--light-group-entity') + 1] if '--light-group-entity' in config['argv'] else None
    if entity is not None:
        lights = json.loads((home / 'lights.json').read_text())
        lights['group_entity'] = entity
        (home / 'lights.json').write_text(json.dumps(lights, indent=1) + '\n')
    description = {'version': 1, 'room': name, 'state': str(home / 'state'), 'capabilities': config['room']}
    (home / 'room.json').write_text(json.dumps(description, indent=1) + '\n')
    os.chmod(home / 'room.json', 0o644)
    words = ['--credentials', 'devices.json', '--interface', 'interface.json', '--cert', 'cert.pem', '--key', 'key.pem',
             '--bind', '127.0.0.1', '--port', '9443', '--room', 'room.json']
    return [str(home / w) if w.endswith(('.json', '.pem')) else w for w in words]


def start_words(config, home, how, name=None):
    if how == 'argv':
        return old_argv(config, home)
    if how == 'room':
        return room_argv(name, config, home)
    raise ValueError(how)


def fixture(name):
    return json.loads((FIXTURES / (name + '.json')).read_text(encoding='utf-8'))


def dump(value):
    return json.dumps(value, indent=1, ensure_ascii=False) + '\n'


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--write', action='store_true')
    p.add_argument('--check', action='store_true')
    p.add_argument('--show')
    p.add_argument('--how', default='argv', choices=('argv', 'room'))
    p.add_argument('--without', action='append', default=[], metavar='CONTRACT', help='leave this contract\'s frames out of the sweep')
    p.add_argument('--into', help='with --write: the directory to record into (default instance-frames/)')
    p.add_argument('--against', help='with --check: the directory of the recordings to compare with')
    args = p.parse_args(argv)
    WITHOUT.update(args.without)
    into = Path(args.into) if args.into else FIXTURES
    against = Path(args.against) if args.against else FIXTURES
    if args.show:
        sys.stdout.write(dump(record(args.show, args.how)))
        return 0
    failed = 0
    for name in configurations():
        got = record(name, args.how)
        if args.write:
            into.mkdir(exist_ok=True)
            (into / (name + '.json')).write_text(dump(got), encoding='utf-8')
            print('wrote %s' % (into / (name + '.json')))
        else:
            same = got == json.loads((against / (name + '.json')).read_text(encoding='utf-8'))
            failed |= not same
            print('%s %s (%s)' % ('same' if same else 'DIFFERENT', name, args.how))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
