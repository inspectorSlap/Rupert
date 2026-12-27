"""What the gateway itself writes is valid by the schemas, and the runtime takes it.

Frames are produced by the gateway's own code (light_groups.summarize and LightGroups.frame,
RoomLights.frame, Lighting.read_states, Tv.row and apps_frame, Doorbell.row, frame and
clip_frames, DoorbellCalls.start) from Home Assistant states written here, with every request
answered in-process. Each is checked by the generated validators and, when the runtime check is
built, by the runtime itself. A frame either side refuses must be a known disagreement
(sides gateway-output and runtime-output).
"""
import asyncio, contextlib, copy, io, json, os, sys, tempfile, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gateway_harness as gh  # noqa: E402
import known  # noqa: E402
import runtime_harness  # noqa: E402

light_groups = gh.light_groups
ASTRAL = '\U0001f4a1'


def state(entity, on, brightness=None, mode=None, kelvin=None, rgb=None):
    """A Home Assistant state object for one light."""
    if on is None:
        return {'entity_id': entity, 'state': 'unavailable', 'attributes': {}}
    attributes = {}
    if brightness is not None:
        attributes['brightness'] = brightness
    if mode is not None:
        attributes['color_mode'] = mode
    if kelvin is not None:
        attributes['color_temp_kelvin'] = kelvin
    if rgb is not None:
        attributes['rgb_color'] = rgb
    return {'entity_id': entity, 'state': 'on' if on else 'off', 'attributes': attributes}


def answering(states):
    """An adapter.request that answers state reads from `states` and nothing else."""
    def request(path, payload=None, timeout=5):
        assert payload is None and path.startswith('/api/states/'), path
        entity = path[len('/api/states/'):]
        return copy.deepcopy(states[entity])
    return request


def spec(contract, context):
    return known.schema_contexts(contract)[context]


def produced():
    """[(name, contract, message, context name, frame)] written by the gateway's own code. The
    gateway's content-free traces go to a buffer, not the test output."""
    with contextlib.redirect_stdout(io.StringIO()):
        return write_frames()


def write_frames():
    out = []
    room = spec('light-groups-v1', 'room')
    lamps = {'left': 'light.example_left', 'right': 'light.example_right'}
    cases = {
        'both-warm-70': {'left': state('light.example_left', True, 179, 'color_temp', 2700), 'right': state('light.example_right', True, 178, 'color_temp', 2690)},
        'one-on-red': {'left': state('light.example_left', True, 255, 'rgb', rgb=[250, 4, 3]), 'right': state('light.example_right', False)},
        'mixed-levels': {'left': state('light.example_left', True, 20), 'right': state('light.example_right', True, 250)},
        'no-brightness': {'left': state('light.example_left', True), 'right': state('light.example_right', True)},
        'one-unavailable': {'left': state('light.example_left', None), 'right': state('light.example_right', True, 100)},
        'all-off': {'left': state('light.example_left', False), 'right': state('light.example_right', False)},
    }
    for label, states in cases.items():
        lamp_states = {c: light_groups.lamp_state(states[c], e) for c, e in lamps.items()}
        for ready in (True, False):
            body = light_groups.summarize('bedroom', lamp_states, ready, None)
            out.append(('summarize.%s.room-%s' % (label, ready), 'light-groups-v1', 'light_groups', 'room', {'v': 1, 'type': 'light_groups', **body}))
        body = light_groups.summarize('den', lamp_states, None, light_groups.parse_scenes('movie=25,game_day=80,bright=100,all_off=0'))
        out.append(('summarize.%s.own-scenes' % label, 'light-groups-v1', 'light_groups_eight_fields', 'own-scenes', {'v': 1, 'type': 'light_groups', **body}))

    family = spec('room-scenes-v1', 'familyroom')
    family_states = {
        'chill': {'light.example_left': state('light.example_left', True, 153, 'color_temp', 2700), 'light.example_right': state('light.example_right', True, 153, 'color_temp', 2700),
                  'light.example_room': state('light.example_room', True, 153), 'light.example_wall': state('light.example_wall', True, 128)},
        'xmas': {'light.example_left': state('light.example_left', True, 255, 'rgb', rgb=[255, 0, 0]), 'light.example_right': state('light.example_right', True, 255, 'rgb', rgb=[0, 255, 0]),
                 'light.example_room': state('light.example_room', True, 255), 'light.example_wall': state('light.example_wall', False)},
        'dimmer-gone': {'light.example_left': state('light.example_left', False), 'light.example_right': state('light.example_right', False),
                        'light.example_room': state('light.example_room', False), 'light.example_wall': state('light.example_wall', None)},
    }
    kitchen = spec('room-lights-v1', 'kitchen')
    kitchen_states = {
        'typical': {'light.example_kitchen': state('light.example_kitchen', True, 255, 'brightness'), 'light.example_counter': state('light.example_counter', True, 140, 'brightness'),
                    'light.example_table': state('light.example_table', False), 'light.example_corner_lamp': state('light.example_corner_lamp', True, 102, 'color_temp', 2700),
                    'light.example_hall': state('light.example_hall', None), 'input_select.example_mode': {'entity_id': 'input_select.example_mode', 'state': 'bright'}},
        # A white bulb on a light the room file gives no tones: it reports a colour temperature.
        'white-bulb-without-tones': {'light.example_kitchen': state('light.example_kitchen', True, 255, 'brightness'), 'light.example_counter': state('light.example_counter', True, 140, 'color_temp', 2700),
                                     'light.example_table': state('light.example_table', False), 'light.example_corner_lamp': state('light.example_corner_lamp', False),
                                     'light.example_hall': state('light.example_hall', False), 'input_select.example_mode': {'entity_id': 'input_select.example_mode', 'state': 'evening'}},
    }
    with tempfile.TemporaryDirectory() as tmp, gh.no_network():
        built = gh.Built(family['gateway'], tmp)
        try:
            for label, states in family_states.items():
                built.lighting.adapter.request = answering(states)
                out.append(('LightGroups.frame.%s' % label, 'room-scenes-v1', 'light_groups', 'familyroom', {'v': 1, 'type': 'light_groups', **built.groups.frame()}))
        finally:
            built.close()
        home = Path(tmp) / 'kitchen'
        home.mkdir()
        built = gh.Built(kitchen['gateway'], home)
        try:
            for label, states in kitchen_states.items():
                built.room_lights.adapter.request = answering(states)
                out.append(('RoomLights.frame.%s' % label, 'room-lights-v1', 'room_lights', 'kitchen', {'v': 1, 'type': 'room_lights', **built.room_lights.frame()}))
        finally:
            built.close()
        home = Path(tmp) / 'lamps'
        home.mkdir()
        lamps_spec = copy.deepcopy(spec('light-actions-v1', 'lamps')['gateway'])
        # Labels count UTF-16 units, as the tablet counts them (O2, fixed): 41 emoji are 82 units,
        # one too many, and the configuration is refused; 40 are the longest label there is.
        lamps_spec['lighting']['labels']['wall'] = ASTRAL * 41
        try:
            gh.Built(lamps_spec, home).close()
        except ValueError:
            pass
        else:
            raise AssertionError('a lamp label of 82 UTF-16 units was taken')
        lamps_spec['lighting']['labels']['wall'] = ASTRAL * 40
        built = gh.Built(lamps_spec, home)
        try:
            built.lighting.adapter.request = answering({'light.example_left': state('light.example_left', True), 'light.example_right': state('light.example_right', None),
                                                         'light.example_wall': state('light.example_wall', False)})
            rows = built.lighting.read_states()
            out.append(('Lighting.read_states.plain-labels', 'light-actions-v1', 'lighting', 'lamps', {'v': 1, 'type': 'lighting', 'lights': rows[:2]}))
            out.append(('Lighting.read_states.astral-label', 'light-actions-v1', 'lighting', 'lamps', {'v': 1, 'type': 'lighting', 'lights': rows}))
        finally:
            built.close()
        built = gh.Built(spec('tv-keys-v1', 'tv')['gateway'], tmp)
        try:
            tv = built.tv
            for label, reported in (('unavailable', {'available': False, 'power': None, 'muted': None}),
                                    ('on-mute-unknown', {'available': True, 'power': True, 'muted': None}),
                                    ('off-muted', {'available': True, 'power': False, 'muted': True})):
                tv.state = reported
                out.append(('Tv.row.%s' % label, 'tv-keys-v1', 'tv', 'tv', {'v': 1, 'type': 'tv', 'tvs': [tv.row()]}))
            tv.front = 'app_youtube'
            tv.saved = tv_module_recents({'version': 1, 'recent': [{'app': 'app_youtube', 'at': '2026-12-10T08:00:00Z'}], 'pins': [{'label': 'News', 'app': 'app_netflix'}]}, tv.app_keys)
            out.append(('Tv.apps_frame.plain', 'tv-keys-v1', 'tv_apps', 'tv', tv.apps_frame()))
            try:
                tv_module_recents({'version': 1, 'recent': [], 'pins': [{'label': ASTRAL * 21, 'app': 'app_netflix'}]}, tv.app_keys)
            except ValueError:
                pass
            else:
                raise AssertionError('a pin label of 42 UTF-16 units was taken')
            tv.saved = tv_module_recents({'version': 1, 'recent': [], 'pins': [{'label': ASTRAL * 20, 'app': 'app_netflix'}]}, tv.app_keys)
            out.append(('Tv.apps_frame.astral-pin', 'tv-keys-v1', 'tv_apps', 'tv', tv.apps_frame()))
        finally:
            built.close()
        built = gh.Built(spec('doorbell-call-v1', 'call')['gateway'], tmp)
        try:
            bell = built.doorbell
            out.append(('Doorbell.row', 'doorbell-v1', 'doorbell', 'doorbell', {'v': 1, 'type': 'doorbell', 'doorbell': bell.row()}))
            event = {'id': bell.tablet_id(('entity', 'event.example_chime', '2026-12-09T18:04:10.123+00:00')), 'kind': 'ring', 'at': '2026-12-09T18:04:11Z', 'clip': None}
            out.append(('Doorbell.frame.no-clip', 'doorbell-v1', 'doorbell_event', 'doorbell', bell.frame(event)))
            event['clip'] = b'GIF89a' + bytes(range(256)) * 400
            out.append(('Doorbell.frame.clip', 'doorbell-v1', 'doorbell_event', 'doorbell', bell.frame(event)))
            bell.events['identity'] = dict(event, kept=bell.clock())
            for index, frame in enumerate(bell.clip_frames(event['id'])):
                out.append(('Doorbell.clip_frames.%d' % index, 'doorbell-v1', 'doorbell_clip', 'doorbell', frame))
            out.append(('Doorbell.clip_frames.unknown', 'doorbell-v1', 'doorbell_clip', 'doorbell', next(bell.clip_frames('unknown-id'))))
            sent = []

            async def deliver(writer, frame):
                sent.append(frame)

            async def calls():
                built.calls.current = object()
                await built.calls.start('tablet-one', None, 'c56a4180-65aa-42ec-a945-5fd21dec0538', deliver)
                built.calls.current = None
                built.calls.camera = None
                await type(built.calls).start(built.calls, 'tablet-one', None, 'c56a4180-65aa-42ec-a945-5fd21dec0539', deliver)
            del built.calls.start
            asyncio.run(calls())
            for index, frame in enumerate(sent):
                out.append(('DoorbellCalls.start.%d' % index, 'doorbell-call-v1', 'doorbell_call', 'call', frame))
        finally:
            built.close()
    return out


def tv_module_recents(data, apps):
    return gh.tv_module.valid_recents(data, apps)


class GatewayOutput(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.frames = produced()

    def test_enough_was_produced(self):
        self.assertGreater(len(self.frames), 30)
        names = [f[0] for f in self.frames]
        self.assertEqual(len(names), len(set(names)))

    def test_what_the_gateway_writes_is_valid(self):
        found = {}
        for name, contract, message, context, frame in self.frames:
            valid = known.protocol_validators.valid(contract, message, frame, known.frames(contract)['contexts'][context])
            if not valid:
                found['%s:%s' % (contract, name)] = (valid, True)
        unexplained, unused = known.compare('gateway-output', found)
        self.assertEqual(unexplained, [], 'the gateway writes frames the schemas refuse')
        self.assertEqual(unused, [], 'known disagreements that no longer occur: remove them')

    @unittest.skipIf(os.environ.get('RUPERT_SKIP_RUNTIME'), 'RUPERT_SKIP_RUNTIME')
    def test_the_runtime_takes_what_the_gateway_writes(self):
        problem = runtime_harness.build()
        if problem:
            self.skipTest('runtime check not built: %s' % problem)
        entries = [{'name': '%s:%s' % (contract, name), 'message': message, 'frame': frame,
                    'features': known.schema_contexts(contract)[context]['runtime']['features']}
                   for name, contract, message, context, frame in self.frames]
        taken = runtime_harness.run(json.loads(json.dumps(entries)))
        schema = {'%s:%s' % (contract, name): known.protocol_validators.valid(contract, message, frame, known.frames(contract)['contexts'][context])
                  for name, contract, message, context, frame in self.frames}
        found = {name: (schema[name], accepted) for name, accepted in taken.items() if accepted != schema[name]}
        unexplained, unused = known.compare('runtime-output', found)
        self.assertEqual(unexplained, [], 'the runtime refuses frames the gateway writes')
        self.assertEqual(unused, [], 'known disagreements that no longer occur: remove them')


if __name__ == '__main__':
    unittest.main()
