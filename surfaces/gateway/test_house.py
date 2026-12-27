"""The whole house on one tablet (gateway/house.py, gateway/capabilities/house.py; protocol/house-v1.md): the
kitchen's fake Home Assistant of test_room_lights, a second room with one lamp group, and two TVs. Nothing
leaves this machine.

Run: python3 -m unittest test_house (from this directory)
"""
import asyncio, contextlib, copy, io, json, sys, tempfile, unittest, uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import house  # noqa: E402
import protocol_validators as pv  # noqa: E402
import server  # noqa: E402
import test_home_data as hd  # noqa: E402
import test_room_lights as rl  # noqa: E402
from room_lights import RoomLights  # noqa: E402

LAMPS, TV1, TV2 = 'light.example_lamps', 'media_player.example_kitchen', 'media_player.example_bedroom'
BEDROOM = {'version': 1, 'lights': [{'id': 'lamps', 'label': 'Lamps', 'area': 'Bedroom', 'tones': True}],
           'scenes': [{'id': 'relax', 'label': 'Relax', 'lights': {'lamps': {'level': 30, 'tone': 'warm'}}}]}
BEDROOM_CONFIG = {**{k: v for k, v in rl.CONFIG.items() if k != 'modes'}, 'bindings': {'lamps': LAMPS}, 'labels': {'lamps': 'Lamps'}}
FILE = {'version': 1, 'rooms': [{'id': 'kitchen', 'label': 'Kitchen', 'own': True, 'tv': TV1},
                                {'id': 'bedroom', 'label': 'Bedroom', 'file': BEDROOM, 'config': BEDROOM_CONFIG, 'tv': TV2}]}
TAKES = ['light-state-v1', 'house-v1']


class Home(rl.Kitchen):
    def __init__(self):
        super().__init__()
        self.lights[LAMPS] = rl.lit(60)
        self.tvs = {TV1: 'on', TV2: 'off'}
        self.stuck = False

    def request(self, path, payload=None, timeout=5):
        entity = path.rsplit('/', 1)[1]
        if payload is None and entity in self.tvs:
            if isinstance(self.tvs[entity], Exception):
                raise self.tvs[entity]
            return {'entity_id': entity, 'state': self.tvs[entity]}
        return super().request(path, payload, timeout)

    def apply(self, service, payload):
        if service == 'media_player/turn_off':
            if not self.stuck:
                self.tvs[payload['entity_id']] = 'off'
        else:
            super().apply(service, payload)

    def sent(self):
        return [(s, p.get('entity_id')) for s, p in self.calls]


def write(directory, obj, mode=0o600):
    path = Path(directory) / 'house.json'
    path.write_text(obj if isinstance(obj, str) else json.dumps(obj))
    path.chmod(mode)
    return str(path)


class Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        out = contextlib.redirect_stdout(io.StringIO())
        out.__enter__()
        self.addCleanup(out.__exit__, None, None, None)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ha = Home()
        ledger = str(Path(self.tmp.name) / 'ledger.sqlite')
        self.own = RoomLights(rl.kitchen(), copy.deepcopy(rl.CONFIG), ledger)
        self.house = house.House(house.load_house(write(self.tmp.name, FILE)), self.own, ledger)
        for r in self.house.rooms:
            r['lights'].adapter.request = self.ha.request
            r['lights'].confirmation_seconds = .3
        self.house.confirmation_seconds = .3
        self.addCleanup(self.own.close)
        self.addCleanup(self.house.close)

    async def ask(self, room, target, kind, value):
        return (await self.house.execute('test-tablet', str(uuid.uuid4()), room, target, kind, value))['execution']


class HouseTests(Base):
    async def test_every_room_and_its_tv(self):
        frame = {'v': 1, 'type': 'house', **await self.house.frame()}
        pv.check('house-v1', 'house', frame, {'capabilities': TAKES})
        self.assertEqual([(r['id'], len(r['lights']), r['tv'], r['room']['any_on']) for r in frame['rooms']], [('kitchen', 5, {'on': True}, True), ('bedroom', 1, {'on': False}, True)])
        self.ha.tvs[TV1] = 'unavailable'
        self.ha.tvs[TV2] = TimeoutError()
        self.assertEqual([r['tv'] for r in (await self.house.frame())['rooms']], [{'on': None}] * 2)

    async def test_a_rooms_light_and_scene_are_the_rooms_own(self):
        self.assertEqual(await self.ask('bedroom', 'lamps', 'level', 20), 'state-confirmed')
        self.assertEqual(await self.ask('kitchen', 'room', 'scene', 'dinner'), 'state-confirmed')
        self.assertEqual(self.ha.sent()[0], ('light/turn_on', LAMPS))
        self.assertNotIn(LAMPS, [e for _, e in self.ha.sent()[1:]])

    async def test_a_tv_is_turned_off_once_and_only_while_it_is_on(self):
        self.assertEqual(await self.ask('kitchen', 'tv', 'power', False), 'state-confirmed')
        self.assertEqual(await self.ask('kitchen', 'tv', 'power', False), 'state-confirmed')          # off already: nothing sent
        self.assertEqual(self.ha.sent(), [('media_player/turn_off', TV1)])
        self.ha.tvs[TV2] = 'unavailable'
        self.assertEqual(await self.ask('bedroom', 'tv', 'power', False), 'not-sent')
        self.ha.tvs[TV1], self.ha.stuck = 'on', True
        self.assertEqual(await self.ask('kitchen', 'tv', 'power', False), 'unknown')
        self.assertEqual(len(self.ha.calls), 2)                                                      # and never twice

    async def test_the_house_off_goes_room_by_room(self):
        self.assertEqual(await self.ask('house', 'room', 'power', False), 'state-confirmed')
        self.assertEqual({l['state'] for l in self.ha.lights.values()}, {'off'})
        self.assertFalse(self.ha.overlap)
        self.assertNotIn('media_player/turn_off', [s for s, _ in self.ha.sent()])                    # the lights only
        self.assertEqual(await self.ask('house', 'tv', 'power', False), 'state-confirmed')
        self.assertEqual(self.ha.tvs, {TV1: 'off', TV2: 'off'})

    async def test_one_room_that_fails_does_not_stop_the_next(self):
        self.ha.deaf = {rl.K}
        self.assertEqual(await self.ask('house', 'room', 'power', False), 'unknown')
        self.assertEqual(self.ha.lights[LAMPS]['state'], 'off')
        self.assertEqual(house.House.together(['not-sent', 'not-sent']), 'not-sent')
        self.assertEqual(house.House.together(['not-sent', 'state-confirmed']), 'state-confirmed')

    async def test_the_file(self):
        def bad(change, text=None, mode=0o600):
            obj = copy.deepcopy(FILE)
            change(obj)
            with self.assertRaises(ValueError) as caught:
                rooms = house.load_house(write(self.tmp.name, text or obj, mode))
                house.House(rooms, None, str(Path(self.tmp.name) / 'other'))
            self.assertNotIn(LAMPS, str(caught.exception))
        keep = lambda o: None
        bad(keep)                                                                                    # its own room, and the gateway has none
        bad(keep, text='{')
        bad(keep, mode=0o644)
        bad(lambda o: o.update(version=2))
        bad(lambda o: o['rooms'][1].update(id='kitchen'))
        bad(lambda o: o['rooms'][1].update(id='house'))
        bad(lambda o: o['rooms'][1].update(tv='light.x'))
        bad(lambda o: o['rooms'][1].update(tv=TV1))
        bad(lambda o: o['rooms'][1]['config'].pop('token'))
        bad(lambda o: o['rooms'].append({**o['rooms'][1], 'id': 'twice', 'tv': None}))


class Sessions(Base):
    async def asyncSetUp(self):
        self.gateway = server.Gateway({'test-tablet': 'x' * 43}, hd.INTERFACE, room_lights=self.own, house=self.house)
        self.relay = self.gateway.caps['house']

    class Writer:
        def __init__(self):
            self.frames, self.closed = [], False

        def write(self, data):
            self.frames.append(json.loads(data))

        async def drain(self):
            pass

        def close(self):
            self.closed = True

        def is_closing(self):
            return self.closed

    async def test_home_assistant_is_read_only_while_the_tablet_is_here(self):
        self.assertFalse(self.relay.watched())
        writer = self.Writer()
        self.gateway.writers['test-tablet'] = writer
        self.gateway.capabilities['test-tablet'] = {'actions': ['light-state-v1']}
        self.assertFalse(self.relay.watched())                                                        # a room tablet
        self.gateway.capabilities['test-tablet'] = {'actions': TAKES}
        self.assertTrue(self.relay.watched())
        await self.relay.refresh()
        await self.relay.refresh()
        self.assertEqual([f['type'] for f in writer.frames], ['house'])

    async def test_a_request_is_acknowledged_carried_out_and_shown(self):
        writer = self.Writer()
        self.gateway.writers['test-tablet'] = writer
        self.gateway.capabilities['test-tablet'] = {'actions': TAKES}
        await self.relay.refresh()
        message = {'v': 1, 'type': 'house_set', 'event_id': str(uuid.uuid4()), 'room': 'bedroom', 'target': 'room', 'kind': 'power', 'value': False}
        pv.check('house-v1', 'house_set', message, self.gateway.context('test-tablet'))
        await self.relay.handle('house_set', 'test-tablet', writer, message, None)
        with self.assertRaises(ValueError):
            await self.relay.handle('house_set', 'test-tablet', writer, {**message, 'event_id': str(uuid.uuid4())}, None)       # one at a time
        await asyncio.gather(*list(self.gateway.light_tasks))
        self.assertEqual([f['type'] for f in writer.frames], ['house', 'ack', 'house_result', 'house'])
        self.assertEqual(writer.frames[2]['execution'], 'state-confirmed')
        self.assertFalse(writer.frames[3]['rooms'][1]['room']['any_on'])

    async def test_what_is_not_this_house_is_refused(self):
        self.gateway.capabilities['test-tablet'] = {'actions': TAKES}
        for room, target, value in (('attic', 'room', False), ('house', 'room', True), ('kitchen', 'tv', True), ('house', 'lamps', False)):
            with self.assertRaises(pv.Invalid):
                pv.check('house-v1', 'house_set', {'v': 1, 'type': 'house_set', 'event_id': str(uuid.uuid4()), 'room': room, 'target': target, 'kind': 'power', 'value': value},
                         self.gateway.context('test-tablet'))


if __name__ == '__main__':
    unittest.main()
