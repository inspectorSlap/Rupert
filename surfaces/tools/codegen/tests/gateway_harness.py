"""Runs the live gateway's own checks over the shared frames, without a network or Home Assistant.

A frame a tablet sends is given to server.Gateway.client in a session of its own: hello, the
context's capabilities, the frame, then a ping. The gateway took the frame when it still answers
that ping; it refused it when it ended the session first. A document (a configuration file, an
interface, the upstream status) is given to the gateway function that reads it. Nothing is sent
anywhere: every adapter that would reach Home Assistant or a TV has its sending replaced, after
the gateway's own validation, by a stub that answers at once.
"""
import asyncio, base64, contextlib, copy, datetime, io, json, socket, sys, tempfile
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'gateway'))
import doorbell as doorbell_module  # noqa: E402
import doorbell_call  # noqa: E402
import light_groups  # noqa: E402
import lighting as lighting_module  # noqa: E402
import room as room_module  # noqa: E402
import room_lights as room_lights_module  # noqa: E402
import rupertlife  # noqa: E402
import server  # noqa: E402
import tv as tv_module  # noqa: E402
import tv_launch  # noqa: E402
import tv_text as tv_text_module  # noqa: E402
import tv_titles as tv_titles_module  # noqa: E402
import comms_client  # noqa: E402
import groceries as groceries_module  # noqa: E402
import house as house_module  # noqa: E402

PLACEHOLDER = {'base_url': 'https://homeassistant.example', 'token': 'placeholder-not-a-token', 'allow_local_http': False}
INTERFACE = {'version': 1, 'title': 'Room', 'controls': [
    {'id': 'notice', 'type': 'text', 'label': 'Hello'}, {'id': 'press', 'type': 'button', 'label': 'Press'},
    {'id': 'switch', 'type': 'toggle', 'label': 'Switch', 'value': True}, {'id': 'dial', 'type': 'slider', 'label': 'Dial', 'value': 12.5}]}
PING = b'{"v":1,"type":"ping"}\n'


def read_json(path):
    return json.loads((ROOT / path).read_text(encoding='utf-8'))


class Writer:
    def __init__(self):
        self.data = []
        self.closed = False

    def write(self, data):
        self.data.append(bytes(data))

    async def drain(self):
        pass

    def close(self):
        self.closed = True

    def is_closing(self):
        return self.closed

    async def wait_closed(self):
        pass

    def frames(self):
        return [json.loads(line) for line in b''.join(self.data).splitlines() if line]


class QuietTv:
    """Stands in for Home Assistant behind the TV lane: never asked, since the lane is not run."""
    def read(self, timeout=3):
        return {'available': False, 'power': None, 'muted': None}

    def send(self, key, timeout=None):
        raise AssertionError('nothing is sent in a frame check')


@contextlib.contextmanager
def no_network():
    """Any attempt to resolve a name or open a connection fails here, before it leaves."""
    def refuse(*args, **kwargs):
        raise OSError('no network in a frame check')
    with mock.patch.object(socket, 'getaddrinfo', refuse), mock.patch.object(socket.socket, 'connect', refuse), \
            mock.patch.object(socket, 'create_connection', refuse):
        yield


def offline(*args, **kwargs):
    """Every Home Assistant request of a frame check: refused here, never sent."""
    raise OSError('no network in a frame check')


async def unknown_light(*args, **kwargs):
    return {'execution': 'unknown', 'observed': None}


async def unknown_group(*args, **kwargs):
    return {'execution': 'unknown'}


class QuietCatalogue:
    """The catalogue of a frame check: knows no title, has no picture, is never on a network."""
    name = 'quiet'

    def search(self, text):
        return []

    def lookup(self, obj):
        return None

    def poster(self, key):
        return None


class QuietLink:
    """The TV behind the titles lane: a frame check opens nothing (no ref it sends is held)."""

    def stop(self, name):
        raise AssertionError('nothing is sent in a frame check')

    def open(self, app_id):
        raise AssertionError('nothing is sent in a frame check')


class Built:
    """A gateway from a context's `gateway` description, and what it is configured with."""

    def __init__(self, spec, tmp):
        self.spec = spec
        devices = spec['devices']
        self.lighting = self.groups = self.room_lights = self.tv = self.doorbell = self.calls = self.tv_text = self.tv_titles = None
        allowed = sorted(devices)
        if 'lighting' in spec:
            config = dict(PLACEHOLDER, bindings=spec['lighting']['bindings'], labels=spec['lighting']['labels'], allowed_devices=allowed)
            self.lighting = lighting_module.Lighting(config, str(Path(tmp) / 'lights.sqlite'))
            self.lighting.execute = unknown_light
            self.lighting.adapter.request = offline
        if 'groups' in spec:
            g = spec['groups']
            scenes = light_groups.parse_scenes(g['scenes']) if g.get('scenes') else None
            members = light_groups.parse_members(g['members']) if g.get('members') else None
            ceiling = g.get('ceiling')
            room = light_groups.parse_room_scenes(read_json(g['room_scenes_file']), ceiling is not None) if g.get('room_scenes_file') else None
            self.groups = light_groups.LightGroups(self.lighting, g['id'], g.get('entity'), scenes, members, room, ceiling)
            if g.get('today'):
                day = datetime.date.fromisoformat(g['today'])
                self.groups.today = lambda: day
            self.groups.execute = unknown_group
        if 'room_lights' in spec:
            r = spec['room_lights']
            room = room_lights_module.parse_room_lights(read_json(r['file']))
            config = dict(PLACEHOLDER, bindings=r['bindings'], labels={k: k for k in r['bindings']}, allowed_devices=allowed, modes=r.get('modes', {}))
            # With scene_save the room's scenes may be saved: an empty saved-scenes file in the test's directory.
            self.room_lights = room_lights_module.RoomLights(room, config, str(Path(tmp) / 'room.sqlite'),
                                                             saved=str(Path(tmp) / 'saved-scenes.json') if spec.get('scene_save') else None)
            self.room_lights.execute = unknown_group
            self.room_lights.adapter.request = offline
        if 'tv' in spec:
            t = spec['tv']
            config = dict(PLACEHOLDER, allowed_devices=allowed, tv={'id': t['id'], 'media_player': 'media_player.example_tv', 'remote': 'remote.example_tv', 'keys': t['keys']})
            self.tv = tv_module.Tv(config, adapter=QuietTv(), extra=tuple(t.get('extra', ())))
            if t.get('text'):
                # The keyboard path, never paired here: a tv_keyboard open finds no token and asks nothing.
                self.tv_text = tv_text_module.Keyboard(t['id'], '192.0.2.20', str(Path(tmp) / 'tv-text-pairing.json'), lambda owner, frame: None)
            if t.get('titles'):
                # The room's titles: an empty catalogue, no recents, a TV link that is never used.
                config = {'host': '192.0.2.20', 'family': 'samsung-tizen-2024', 'key': bytes(32), 'port': 9451,
                          'services': tuple(self.tv.app_keys), 'catalogue': {}}
                self.tv_titles = tv_titles_module.Titles(self.tv, config, tv_launch.load(), QuietCatalogue(),
                                                         tv_titles_module.Store(str(Path(tmp) / 'tv-titles.json'), t['id']), link=QuietLink())
        if 'doorbell' in spec:
            config = copy.deepcopy(spec['doorbell'])
            camera = doorbell_call.take_camera(config)
            self.doorbell = doorbell_module.Doorbell(config)
            self.doorbell.fetch = offline
            self.calls = doorbell_call.DoorbellCalls(self.doorbell.base, self.doorbell.token, camera, self.doorbell.devices)

            async def start(*args, **kwargs):
                return None
            self.calls.start = start
            self.calls.end = lambda *args, **kwargs: None
        self.comms = None
        if spec.get('comms'):
            # The messages service, never there in a frame check: every ask is answered offline.
            self.comms = comms_client.Client(str(Path(tmp) / 'comms.sock'), 'room')
        self.recipes = None
        if spec.get('recipes'):
            self.recipes = comms_client.Client(str(Path(tmp) / 'recipes.sock'), 'room')       # never there, as the messages
        self.groceries = self.house = None
        if spec.get('groceries'):
            # What RupertHome said once, from its contract's examples; it is never asked here.
            self.groceries = groceries_module.Groceries({'base_url': 'https://us-central1-example-house.cloudfunctions.net/house', 'token': 'x' * 43}, str(Path(tmp) / 'groceries.json'))
            told = json.loads((Path(server.__file__).resolve().parent.parent / 'protocol' / 'groceries' / 'examples.json').read_text())['state']
            self.groceries.take(told, told['at'])
            self.groceries.picture = lambda handle: b''
        if spec.get('house'):
            # Two rooms with the kitchen example's lights, one with a TV; Home Assistant is never there.
            example = room_lights_module.parse_room_lights(json.loads((Path(server.__file__).resolve().parent / 'examples' / 'kitchen-room-lights.json').read_text()))
            ids = [l['id'] for l in example['lights']]
            rooms = [{'id': name, 'label': name.title(), 'file': example, 'tv': tv,
                      'config': dict(PLACEHOLDER, allowed_devices=allowed, bindings={i: 'light.%s_%s' % (name, i) for i in ids}, labels={i: i for i in ids},
                                     modes={l['id']: {'select': 'input_select.' + name, 'script': 'script.' + name} for l in example['lights'] if l['modes']})}
                     for name, tv in (('kitchen', 'media_player.example_tv'), ('bedroom', None))]
            self.house = house_module.House(rooms, None, str(Path(tmp) / 'house.sqlite'))
            for r in self.house.rooms:
                r['lights'].adapter.request = offline
        self.scene_save = None
        if spec.get('scene_save'):
            from capabilities.scene_save import SceneSaves
            self.scene_save = SceneSaves(self.room_lights, self.house)
        self.gateway = server.Gateway(devices, INTERFACE, self.lighting, self.tv, self.groups, self.room_lights, self.doorbell, self.calls,
                                      tv_text=self.tv_text, tv_titles=self.tv_titles, comms=self.comms, groceries=self.groceries, house=self.house,
                                      scene_save=self.scene_save, recipes=self.recipes)

    def context(self):
        """What this gateway is configured with, in the shape of a validator context."""
        out = {}
        if self.lighting is not None:
            out['lamps'] = list(self.lighting.adapter.bindings)
        if self.groups is not None:
            g = self.groups
            out['groups'] = {'lamp': g.id, 'ceiling': g.ceiling_id, 'room_entity': g.entity is not None,
                             'scenes': g.scenes_today() if g.room is not None else list(g.scenes)}
        if self.room_lights is not None:
            out['room_lights'] = {'lights': {l['id']: {'tones': l['tones'], 'modes': list(l['modes'])} for l in self.room_lights.lights},
                                  'scenes': list(self.room_lights.scene_ids)}
        if self.tv is not None:
            out['tv'] = {'id': self.tv.id, 'keys': list(self.tv.keys), 'apps': list(self.tv.app_keys)}
            if self.tv_text is not None:
                out['tv']['text'] = True
            if self.tv_titles is not None:
                out['tv']['titles'] = True
        if self.doorbell is not None:
            out['doorbell'] = True
        if self.calls is not None:
            out['calls'] = True
        if self.comms is not None:
            out['comms'] = True
        if self.house is not None:
            out['house'] = {r['id']: {'lights': {l['id']: {'tones': l['tones'], 'modes': list(l['modes'])} for l in r['lights'].lights},
                                      'scenes': list(r['lights'].scene_ids), 'tv': bool(r['tv'])} for r in self.house.rooms}
        if self.scene_save is not None:
            out['scene_save'] = {'room': {'scenes': list(self.room_lights.scene_ids), 'fixed': [s for s in self.room_lights.scene_ids if s in ('full_on', 'all_off')]}}
        return out

    def close(self):
        if self.lighting is not None:
            self.lighting.close()
        if self.room_lights is not None:
            self.room_lights.close()
        if self.tv_titles is not None:
            self.tv_titles.close()
        if self.tv is not None:
            self.tv.close()
        if self.doorbell is not None:
            self.doorbell.close()
        if self.house is not None:
            self.house.close()


def line(frame=None, raw=None):
    if raw is not None:
        return raw.encode('utf-8') + b'\n'
    return json.dumps(frame, separators=(',', ':'), ensure_ascii=False).encode('utf-8') + b'\n'


async def session(built, lines):
    reader = asyncio.StreamReader(limit=server.MAX_LINE)
    for item in lines:
        reader.feed_data(item)
    reader.feed_eof()
    writer = Writer()
    await built.gateway.client(reader, writer)
    for _ in range(3):
        await asyncio.sleep(0)
    await asyncio.gather(*list(built.gateway.light_tasks), return_exceptions=True)
    titles = built.gateway.caps.get('tv-titles')
    if titles is not None:      # its searches, opens and thumbnails are tasks of its own
        await asyncio.gather(*list(titles.running), return_exceptions=True)
    return writer.frames()


def session_lines(entry, context, devices):
    ident = sorted(devices)[0]
    hello = line({'v': 1, 'type': 'hello', 'device_id': ident, 'token': devices[ident]})
    capabilities = line({'v': 1, 'type': 'capabilities', 'runtime': 'rupert-surface/0.1-dev', 'schema_versions': [1],
                         'controls': ['text', 'button', 'toggle', 'slider'], 'actions': context.get('capabilities', [])})
    test = line(entry.get('frame'), entry.get('raw'))
    if entry['message'] == 'hello':
        return [test, PING]
    if entry['message'] == 'capabilities':
        return [hello, test, PING]
    if entry['message'] == 'comms_part' and isinstance(entry.get('frame'), dict):
        # A part is only taken after the message it belongs to was begun (state, not shape). One
        # whose own id or data is wrong is refused whatever came before it.
        try:
            size = len(base64.b64decode(entry['frame']['data'], validate=True)) or 2
        except (KeyError, TypeError, ValueError):
            size = 2
        begun = line({'v': 1, 'type': 'comms_send', 'id': str(entry['frame'].get('id')), 'thread': 'family', 'kind': 'voice', 'bytes': size})
        return [hello, capabilities, begun, test, PING]
    return [hello, capabilities, test, PING]


def document_verdict(entry, spec):
    """A document given to the gateway function that reads it. True: taken."""
    frame = entry['frame']
    kind = spec.get('file')
    try:
        if entry['message'] == 'interface':
            server.valid_interface(copy.deepcopy(frame))
        elif kind == 'room-scenes':
            room = light_groups.parse_room_scenes(copy.deepcopy(frame), spec['ceiling'])
            light_groups.bind_room_scenes(room, {lamp: 'light.example_' + lamp for lamp in spec['lamps']})
        elif kind == 'room-lights':
            room_lights_module.parse_room_lights(copy.deepcopy(frame))
        elif kind == 'tv-recents':
            tv_module.valid_recents(copy.deepcopy(frame), tuple(spec['apps']))
        elif kind == 'doorbell-config':
            config = copy.deepcopy(frame)
            doorbell_call.take_camera(config)
            doorbell_module.parse_doorbell(config)
        elif kind == 'integration':
            rupertlife.rupert_surface_v1(copy.deepcopy(frame))
        elif kind == 'room':
            room_module.parse_room(copy.deepcopy(frame))
        elif kind == 'tv-launch-table':
            tv_launch.parse_table(copy.deepcopy(frame))
        else:
            raise AssertionError('no gateway reader for %s' % entry['name'])
    except AssertionError:
        raise
    except Exception:
        return False
    return True


def verdicts(contract_frames, schema_contexts):
    """{frame name: True if the live gateway takes it} for every frame the gateway validates."""
    out = {}
    checked = [e for e in contract_frames['frames'] if 'gateway' in e['validated_by']]
    if not checked:
        return out

    async def run():
        builds = {}
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            try:
                for entry in checked:
                    spec = schema_contexts[entry['context']]['gateway']
                    if entry['direction'] == 'document':
                        out[entry['name']] = document_verdict(entry, spec)
                        continue
                    if entry['context'] not in builds:
                        home = Path(tmp) / entry['context']
                        home.mkdir()
                        builds[entry['context']] = Built(spec, home)
                    built = builds[entry['context']]
                    context = contract_frames['contexts'][entry['context']]
                    written = await session(built, session_lines(entry, context, spec['devices']))
                    out[entry['name']] = any(f == {'v': 1, 'type': 'pong'} for f in written)
            finally:
                for built in builds.values():
                    built.close()

    with no_network():
        asyncio.run(run())
    return out
