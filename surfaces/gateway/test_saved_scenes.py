"""Saved scenes (scene-save-v1): the state file and its history, a scene saved from the room as the gateway reads it,
UNDO, one truth between a room's gateway and the household's, and the capability over a session.

Every test here is local: a fake Home Assistant in process and files in a temporary directory. Nothing here says
anything about a real light or tablet; the levels are the examples' placeholders.
"""
import asyncio, contextlib, io, json, os, tempfile, threading, unittest, uuid
from pathlib import Path
import saved_scenes, server
from saved_scenes import SavedScenes, HISTORY
from room_lights import RoomLights, saved_lights
from light_groups import LightGroups, saved_room_scene
from lighting import Lighting
from house import House
from test_room_lights import Kitchen, CONFIG, kitchen, ha, lit, K, I, D, L, F, RL
from test_room_scenes import Home, THREE, LAMPS, room as family_room, IN, BASE
from test_light_groups import A, B, ROOM
from capabilities.scene_save import SceneSaves

W = 'light.test_wall'


def ev():
    return str(uuid.uuid4())


def quiet(fn, *args):
    with contextlib.redirect_stdout(io.StringIO()):
        return fn(*args)


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'saved-scenes.json')
        self.store = SavedScenes(self.path)

    def tearDown(self):
        self.tmp.cleanup()

    def test_nothing_saved_yet(self):
        self.assertEqual(self.store.latest(), {})
        self.assertFalse(os.path.exists(self.path))
        self.assertFalse(self.store.can_undo('dinner'))

    def test_a_save_then_undo_back_to_the_file(self):
        self.assertEqual(self.store.save(ev(), 'dinner', {'a': {'level': 30}}), 'saved')
        self.assertEqual(self.store.latest()['dinner']['lights'], {'a': {'level': 30}})
        self.assertTrue(self.store.can_undo('dinner'))
        self.assertEqual(self.store.undo(ev(), 'dinner'), 'undone')
        self.assertIsNone(self.store.latest()['dinner']['lights'])          # the room file's own scene again
        self.assertFalse(self.store.can_undo('dinner'))
        self.assertEqual(self.store.undo(ev(), 'dinner'), 'refused')        # nothing more to take back
        self.assertEqual([e['how'] for e in self.store.history('dinner')], ['saved', 'undone'])

    def test_undo_restores_the_version_before_the_last_save(self):
        for level in (10, 20, 30):
            self.store.save(ev(), 'dinner', {'a': {'level': level}})
        self.store.undo(ev(), 'dinner')
        self.assertEqual(self.store.latest()['dinner']['lights'], {'a': {'level': 20}})
        self.assertEqual([e['n'] for e in self.store.history('dinner')], [1, 2, 3, 4])

    def test_twenty_versions_kept_and_any_restored(self):
        for level in range(HISTORY + 5):
            self.store.save(ev(), 'dinner', {'a': {'level': level}})
        history = self.store.history('dinner')
        self.assertEqual(len(history), HISTORY)
        self.assertEqual(history[0]['n'], 6)
        self.assertEqual(self.store.restore(ev(), 'dinner', 10), 'saved')
        self.assertEqual(self.store.latest()['dinner'], {**self.store.latest()['dinner'], 'how': 'restored', 'lights': {'a': {'level': 9}}})
        self.assertEqual(self.store.restore(ev(), 'dinner', 1), 'refused')     # dropped long ago
        self.assertEqual(self.store.restore(ev(), 'dinner', 0), 'saved')
        self.assertIsNone(self.store.latest()['dinner']['lights'])

    def test_one_request_once(self):
        event = ev()
        self.assertEqual(self.store.save(event, 'dinner', {'a': {'level': 30}}), 'saved')
        self.assertEqual(self.store.save(event, 'dinner', {'a': {'level': 99}}), 'saved')
        self.assertEqual(len(self.store.history('dinner')), 1)
        self.assertEqual(self.store.latest()['dinner']['lights'], {'a': {'level': 30}})

    def test_fixed_scenes_are_never_saved_over(self):
        for name in ('full_on', 'all_off'):
            self.assertEqual(self.store.save(ev(), name, {'a': {'level': 1}}), 'refused')
        self.assertEqual(self.store.latest(), {})

    def test_owner_only_and_written_whole(self):
        self.store.save(ev(), 'dinner', {'a': {'level': 30}})
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o600)
        self.assertFalse(os.path.exists(self.path + '.new'))
        self.assertEqual(json.loads(Path(self.path).read_text())['version'], 1)

    def test_an_unreadable_file_is_never_written_over(self):
        Path(self.path).write_text('{not json')
        with contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertEqual(self.store.latest(), {})
            self.assertEqual(self.store.save(ev(), 'dinner', {'a': {'level': 30}}), 'failed')
        self.assertEqual(Path(self.path).read_text(), '{not json')
        self.assertIn('"unreadable"', said.getvalue())

    def test_two_gateways_one_file(self):
        other = SavedScenes(self.path)
        self.store.save(ev(), 'dinner', {'a': {'level': 30}})
        self.assertEqual(other.latest()['dinner']['lights'], {'a': {'level': 30}})
        other.save(ev(), 'dinner', {'a': {'level': 60}})
        self.assertEqual(self.store.latest()['dinner']['lights'], {'a': {'level': 60}})
        self.assertEqual(self.store.undo(ev(), 'dinner'), 'undone')         # undoes the other's save
        self.assertEqual(other.latest()['dinner']['lights'], {'a': {'level': 30}})

    def test_saves_at_the_same_time_lose_nothing(self):
        stores = [SavedScenes(self.path) for _ in range(4)]

        def work(store, k):
            for n in range(10):
                store.save(ev(), 'dinner', {'a': {'level': k * 10 + n}})
        threads = [threading.Thread(target=work, args=(s, k)) for k, s in enumerate(stores)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        history = self.store.history('dinner')
        self.assertEqual(len(history), HISTORY)
        self.assertEqual(history[-1]['n'], 40)                               # every save counted, none lost

    def test_a_request_is_checked(self):
        for event, scene in (('nope', 'dinner'), (ev(), 'Dinner'), (ev(), 'a' * 25)):
            with self.assertRaises(ValueError):
                self.store.save(event, scene, {})


class RoomLightsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'saved-scenes.json')
        self.home = Kitchen()
        self.room = RoomLights(kitchen(), dict(CONFIG), os.path.join(self.tmp.name, 'ledger.db'), saved=self.path)
        self.room.adapter.request = self.home.request
        self.room.confirmation_seconds = .3

    def tearDown(self):
        self.room.close()
        self.tmp.cleanup()

    def save(self, scene='dinner', kind='save', event=None):
        return quiet(self.room.save_scene, 'test-tablet', event or ev(), scene, kind)

    def test_the_room_as_it_is_becomes_the_scene(self):
        self.home.lights.update({K: lit(30), I: lit(50), D: lit(70), L: lit(40, color_mode='color_temp', color_temp_kelvin=2700), F: ha('off')})
        self.home.mode = 'bright'
        self.assertEqual(self.save(), 'saved')
        saved = SavedScenes(self.path).latest()['dinner']['lights']
        self.assertEqual(saved, {'kitchen': {'level': 30, 'mode': 'bright'}, 'counter': {'level': 50}, 'table': {'level': 70},
                                 'corner_lamp': {'level': 40, 'tone': 'warm'}, 'hall': {'level': 0}})
        row = next(s for s in self.room.saves() if s['id'] == 'dinner')
        self.assertEqual(row['lights'], [{'id': 'kitchen', 'level': 30, 'tone': None}, {'id': 'counter', 'level': 50, 'tone': None},
                                         {'id': 'table', 'level': 70, 'tone': None}, {'id': 'corner_lamp', 'level': 40, 'tone': 'warm'},
                                         {'id': 'hall', 'level': 0, 'tone': None}])
        self.assertTrue(row['undo'])
        self.assertEqual(next(s for s in self.room.frame()['scenes'] if s['id'] == 'dinner')['active'], True)
        self.assertEqual(self.home.calls, [])                                # nothing is sent to a light

    def test_an_offline_light_keeps_its_level_in_the_scene(self):
        self.home.lights[D] = ha('unavailable')
        self.save()
        saved = SavedScenes(self.path).latest()['dinner']['lights']
        self.assertEqual(saved['table'], {'level': 70})                     # the example's Dinner level for it
        self.assertEqual(saved['kitchen']['level'], 50)

    def test_nothing_there_is_refused(self):
        for entity in (K, I, D, L, F):
            self.home.lights[entity] = ha('unavailable')
        self.assertEqual(self.save(), 'refused')
        self.assertEqual(SavedScenes(self.path).latest(), {})

    def test_fixed_scenes_and_undo(self):
        self.assertEqual(self.save('full_on'), 'refused')
        before = next(s for s in self.room.saves() if s['id'] == 'dinner')['lights']
        self.home.lights[I] = lit(5)
        self.save()
        self.assertEqual(self.save(kind='undo'), 'undone')
        self.assertEqual(next(s for s in self.room.saves() if s['id'] == 'dinner')['lights'], before)
        self.assertTrue(next(s for s in self.room.saves() if s['id'] == 'full_on')['fixed'])

    def test_the_saved_scene_is_what_a_tap_sends(self):
        self.home.lights.update({K: lit(30), I: lit(11), D: ha('off'), L: ha('off'), F: ha('off')})
        self.save()
        self.home.lights.update({I: lit(90), D: lit(90)})
        self.home.calls.clear()
        quiet(self.room.handle, 'test-tablet', ev(), 'room', 'scene', 'dinner')
        self.assertIn(('light/turn_on', {'entity_id': I, 'brightness_pct': 11}), self.home.calls)
        self.assertIn(('light/turn_off', {'entity_id': D}), self.home.calls)

    def test_a_version_this_room_does_not_take_falls_back_to_the_file(self):
        base = kitchen()['scenes'][2]['lights']
        lights = kitchen()['lights']
        mixed = saved_lights(lights, {'counter': {'level': 140}, 'table': {'level': 5, 'tone': 'warm'}, 'kitchen': {'level': 9, 'mode': 'disco'}, 'gone': {'level': 1}}, base)
        self.assertEqual(mixed['counter'], base['counter'])
        self.assertEqual(mixed['table'], {'level': 5, 'tone': None, 'mode': None})
        self.assertEqual(mixed['kitchen'], {'level': 9, 'tone': None, 'mode': 'bright'})
        self.assertEqual(mixed['hall'], base['hall'])

    def test_without_the_option_nothing_changes(self):
        plain = RoomLights(kitchen(), dict(CONFIG), os.path.join(self.tmp.name, 'other.db'))
        try:
            self.assertIsNone(plain.saved)
            with self.assertRaises(ValueError):
                plain.save_scene('test-tablet', ev(), 'dinner', 'save')
        finally:
            plain.close()

    def test_a_tablet_it_does_not_serve(self):
        with self.assertRaises(ValueError):
            self.room.save_scene('stranger', ev(), 'dinner', 'save')


class FamilyRoomTests(unittest.TestCase):
    """A lamp group, a ceiling and whole-room scenes, as the family room and the bedroom have."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'saved-scenes.json')
        self.home = Home()
        self.lighting = Lighting(THREE, Path(self.tmp.name) / 'ledger.db')
        self.lighting.adapter.request = self.home.request
        self.groups = LightGroups(self.lighting, 'familyroom', ROOM, None, LAMPS, family_room(), 'familyroom_ceiling', saved=self.path)
        self.groups.confirmation_seconds = .3
        self.groups.today = lambda: IN

    def tearDown(self):
        self.lighting.close()
        self.tmp.cleanup()

    def test_lamps_and_ceiling_as_they_are(self):
        for entity in (A, B):
            self.home.lamps[entity] = ha('on', brightness=round(20 * 255 / 100), color_mode='color_temp', color_temp_kelvin=2000)
        self.home.lamps[W] = ha('off')
        self.assertEqual(quiet(self.groups.save_scene, 'test-tablet', ev(), 'movie', 'save'), 'saved')
        self.assertEqual(SavedScenes(self.path).latest()['movie']['lights'], {'lamps': {'level': 20, 'tone': 'candle'}, 'ceiling': {'level': 0}})
        movie = self.groups.scene_now('movie')
        self.assertEqual((movie['level'], movie['tone'], movie['tones'], movie['ceiling']), (20, 'candle', None, 0))
        self.assertTrue(next(r for r in self.groups.frame()['scenes'] if r['id'] == 'movie')['active'])
        self.assertEqual(next(s for s in self.groups.saves() if s['id'] == 'movie')['lights'],
                         [{'id': 'lamps', 'level': 20, 'tone': 'candle'}, {'id': 'ceiling', 'level': 0, 'tone': None}])

    def test_all_off_is_fixed(self):
        self.assertEqual(quiet(self.groups.save_scene, 'test-tablet', ev(), 'all_off', 'save'), 'refused')
        self.assertTrue(next(s for s in self.groups.saves() if s['id'] == 'all_off')['fixed'])

    def test_each_lamp_its_own_colour(self):
        self.home.lamps[A] = ha('on', brightness=128, color_mode='rgb', rgb_color=[255, 0, 0])
        self.home.lamps[B] = ha('on', brightness=128, color_mode='rgb', rgb_color=[0, 255, 0])
        quiet(self.groups.save_scene, 'test-tablet', ev(), 'chill', 'save')
        chill = self.groups.scene_now('chill')
        self.assertEqual((chill['tone'], chill['tones']), (None, {'lamp_a': 'red', 'lamp_b': 'green'}))

    def test_an_offline_ceiling_keeps_its_level(self):
        self.home.lamps[W] = ha('unavailable')
        quiet(self.groups.save_scene, 'test-tablet', ev(), 'chill', 'save')
        self.assertEqual(SavedScenes(self.path).latest()['chill']['lights']['ceiling'], {'level': family_room()['scenes'][0]['ceiling']})

    def test_a_house_copys_words_are_taken(self):
        base = family_room()['scenes'][0]
        out = saved_room_scene({'lamps': {'level': 33, 'tone': 'warm'}, 'ceiling': {'level': 12}}, base, list(LAMPS), True)
        self.assertEqual((out['level'], out['tone'], out['tones'], out['ceiling']), (33, 'warm', None, 12))
        out = saved_room_scene({'lamps': {'level': 'x'}}, base, list(LAMPS), True)
        self.assertEqual(out, base)

    def test_saved_scenes_need_whole_room_scenes(self):
        with self.assertRaises(ValueError):
            LightGroups(self.lighting, 'familyroom', ROOM, None, LAMPS, None, None, saved=self.path)


class OneTruthTests(unittest.TestCase):
    """The household's copy of a room and the room's own gateway write one file."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'familyroom-saved-scenes.json')
        self.home = Home()
        self.lighting = Lighting(THREE, Path(self.tmp.name) / 'ledger.db')
        self.lighting.adapter.request = self.home.request
        self.groups = LightGroups(self.lighting, 'familyroom', ROOM, None, LAMPS, family_room(), 'familyroom_ceiling', saved=self.path)
        self.groups.today = lambda: IN
        # The house's copy, as tools/ops/make-house.py writes it: the lamp group as one light and the ceiling.
        copy = {'version': 1, 'lights': [{'id': 'lamps', 'label': 'Lamps', 'area': 'Family room', 'tones': True}, {'id': 'ceiling', 'label': 'Ceiling', 'area': 'Family room'}],
                'scenes': [{'id': 'chill', 'label': 'Chill', 'lights': {'lamps': {'level': 60, 'tone': 'warm'}, 'ceiling': {'level': 50}}},
                           {'id': 'movie', 'label': 'Movie', 'lights': {'lamps': {'level': 10}, 'ceiling': {'level': 0}}}]}
        import room_lights
        config = {'base_url': 'http://127.0.0.1:1', 'token': 't', 'allow_local_http': True, 'allowed_devices': ['test-tablet'],
                  'bindings': {'lamps': A, 'ceiling': W}, 'labels': {'lamps': 'Lamps', 'ceiling': 'Ceiling'}}
        self.house = House([{'id': 'familyroom', 'label': 'Family room', 'file': room_lights.parse_room_lights(copy), 'config': config, 'tv': None, 'saved': self.path}],
                           None, os.path.join(self.tmp.name, 'house.db'))
        self.copy = self.house.rooms[0]['lights']
        self.copy.adapter.request = self.home.request

    def tearDown(self):
        self.house.close()
        self.lighting.close()
        self.tmp.cleanup()

    def test_a_save_on_the_household_tablet_is_the_rooms(self):
        # The copy's lamps are one light here (the fake's group light reports no level): what it reports is saved.
        self.home.lamps[A] = ha('on', brightness=round(25 * 255 / 100), color_mode='color_temp', color_temp_kelvin=2700)
        self.home.lamps[W] = ha('on', brightness=round(40 * 255 / 100))
        self.assertEqual(asyncio.run(self.house.save('test-tablet', ev(), 'familyroom', 'chill', 'save')), 'saved')
        chill = self.groups.scene_now('chill')
        self.assertEqual((chill['level'], chill['tone'], chill['ceiling']), (25, 'warm', 40))

    def test_a_save_on_the_rooms_tablet_shows_on_the_household(self):
        for entity in (A, B):
            self.home.lamps[entity] = ha('on', brightness=round(70 * 255 / 100), color_mode='color_temp', color_temp_kelvin=4000)
        self.home.lamps[W] = ha('off')
        quiet(self.groups.save_scene, 'test-tablet', ev(), 'movie', 'save')
        movie = next(s for s in self.copy.scenes_now() if s['id'] == 'movie')['lights']
        self.assertEqual(movie, {'lamps': {'level': 70, 'tone': 'neutral', 'mode': None}, 'ceiling': {'level': 0, 'tone': None, 'mode': None}})
        frames = asyncio.run(self.house.saves())
        self.assertEqual(frames[0]['id'], 'familyroom')
        self.assertTrue(next(s for s in frames[0]['scenes'] if s['id'] == 'movie')['undo'])

    def test_a_room_without_the_file_is_not_offered(self):
        self.assertEqual([r['id'] for r in self.house.saving()], ['familyroom'])


class Writer:
    """A session's writer: keeps every line the gateway writes."""
    def __init__(self):
        self.lines = []
        self.closed = False

    def write(self, data):
        self.lines.append(data)

    async def drain(self):
        pass

    def close(self):
        self.closed = True

    def is_closing(self):
        return self.closed

    async def wait_closed(self):
        pass

    def get_extra_info(self, name, default=None):
        return default

    def frames(self):
        return [json.loads(line) for line in b''.join(self.lines).split(b'\n') if line]


class CapabilityTests(unittest.IsolatedAsyncioTestCase):
    """The capability over the real session code: the frame, a save, its result, one at a time."""
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'saved-scenes.json')
        self.home = Kitchen()
        self.room = RoomLights(kitchen(), dict(CONFIG), os.path.join(self.tmp.name, 'ledger.db'), saved=self.path)
        self.room.adapter.request = self.home.request
        self.saves = SceneSaves(self.room, None)
        token = 'k' * 43
        self.gateway = server.Gateway({'test-tablet': token}, {'version': 1, 'title': 'T', 'controls': [{'id': 'status', 'type': 'text', 'label': 'Ready'}]}, room_lights=self.room, scene_save=self.saves)
        self.token = token

    async def asyncTearDown(self):
        self.room.close()
        self.tmp.cleanup()

    async def session(self, *frames, actions=None):
        reader = asyncio.StreamReader(limit=server.MAX_LINE)
        lines = [{'v': 1, 'type': 'hello', 'device_id': 'test-tablet', 'token': self.token},
                 {'v': 1, 'type': 'capabilities', 'runtime': 'rupert-surface/0.1-dev', 'schema_versions': [1], 'controls': ['text'],
                  'actions': actions if actions is not None else RL + ['scene-save-v1']}] + list(frames)
        for line in lines:
            reader.feed_data(json.dumps(line).encode() + b'\n')
        writer = Writer()
        with contextlib.redirect_stdout(io.StringIO()) as said:
            task = asyncio.create_task(self.gateway.client(reader, writer))
            for _ in range(100):                                             # until the answer, or a second
                await asyncio.sleep(0.01)
                if writer.closed or any(f['type'] == 'scene_save_result' for f in writer.frames()):
                    break
            reader.feed_eof()
            await task
            await asyncio.gather(*list(self.gateway.light_tasks), return_exceptions=True)
        return writer.frames(), said.getvalue()

    async def test_the_frame_a_save_and_its_result(self):
        event = ev()
        frames, said = await self.session({'v': 1, 'type': 'scene_save', 'event_id': event, 'room': 'room', 'scene': 'dinner', 'kind': 'save'})
        kinds = [f['type'] for f in frames]
        self.assertIn('scene_saves', kinds)
        first = next(f for f in frames if f['type'] == 'scene_saves')
        self.assertEqual([r['id'] for r in first['rooms']], ['room'])
        self.assertEqual([s['id'] for s in first['rooms'][0]['scenes']], ['morning', 'cooking', 'dinner', 'evening', 'full_on'])
        server.pv.check('scene-save-v1', 'scene_saves', first)
        self.assertIn({'v': 1, 'type': 'ack', 'event_id': event, 'outcome': 'received', 'execution': 'pending'}, frames)
        self.assertIn({'v': 1, 'type': 'scene_save_result', 'event_id': event, 'outcome': 'saved'}, frames)
        self.assertIn('{"event": "scene_save", "kind": "save", "outcome": "saved"}', said)
        self.assertNotIn('dinner', said)                                    # logged as fixed words, no names
        result = frames.index({'v': 1, 'type': 'scene_save_result', 'event_id': event, 'outcome': 'saved'})
        later = [f for f in frames[:result] if f['type'] == 'scene_saves']
        self.assertTrue(next(s for s in later[-1]['rooms'][0]['scenes'] if s['id'] == 'dinner')['undo'])   # shown before the answer

    async def test_a_tablet_that_did_not_ask_is_told_nothing(self):
        frames, _ = await self.session(actions=RL)
        self.assertNotIn('scene_saves', [f['type'] for f in frames])

    async def test_a_scene_the_room_does_not_have_ends_the_session(self):
        frames, _ = await self.session({'v': 1, 'type': 'scene_save', 'event_id': ev(), 'room': 'room', 'scene': 'party', 'kind': 'save'})
        self.assertNotIn('scene_save_result', [f['type'] for f in frames])

    def test_nothing_to_save_builds_nothing(self):
        plain = RoomLights(kitchen(), dict(CONFIG), os.path.join(self.tmp.name, 'other.db'))
        try:
            with self.assertRaises(ValueError):
                SceneSaves(plain, None)
        finally:
            plain.close()


class OptionTests(unittest.TestCase):
    def test_the_option_and_the_room_file(self):
        import argparse, room
        args = argparse.Namespace(**{n: room.OPTION_DEFAULTS.get(n) for n in room.OPTIONS}, room=None)
        args.saved_scenes = '/var/lib/x/saved-scenes.json'
        with self.assertRaises(ValueError):
            room.start_saved(args)                                           # needs scenes of the whole room
        args.room_lights = '/etc/x/room-lights.json'
        self.assertEqual(room.start_saved(args), '/var/lib/x/saved-scenes.json')
        args.saved_scenes = 'relative.json'
        with self.assertRaises(ValueError):
            room.start_saved(args)
        obj = {'version': 1, 'room': 'kitchen', 'state': '/var/lib/rupert-gateway-kitchen-cache',
               'capabilities': {'room-lights': {'config': 'lights.json', 'file': 'room-lights.json', 'saved_scenes': True}}}
        room.parse_room(obj)
        ns = room.options_of(obj, '/etc/rupert-gateway-kitchen')
        self.assertEqual(ns.saved_scenes, '/var/lib/rupert-gateway-kitchen-cache/saved-scenes.json')
        bad = {'version': 1, 'room': 'bedroom', 'state': '/var/lib/rupert-gateway-bedroom-cache',
               'capabilities': {'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'bedroom', 'saved_scenes': True}}}
        with self.assertRaises(ValueError):
            room.parse_room(bad)                                             # saved scenes need whole-room scenes


if __name__ == '__main__':
    unittest.main()
