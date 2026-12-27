"""make-house.py: every room's file, from the options its own gateway runs with; nothing private is printed."""
import contextlib, getpass, importlib.util, io, json, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('make_house', ROOT / 'tools/ops/make-house.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
OWN, OTHER = 'synthetic-own-token-' + 'x' * 24, 'synthetic-other-token-' + 'y' * 22


class MakeHouse(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        path = list(sys.path)
        self.addCleanup(lambda: sys.path.__setitem__(slice(None), path))
        example = json.loads((ROOT / 'gateway/examples/kitchen-room-lights.json').read_text())
        self.put('kitchen-lights.json', self.config(OWN, {l['id']: 'light.k_' + l['id'] for l in example['lights']}, modes={'kitchen': {'select': 'input_select.k', 'script': 'script.k'}}))
        self.put('familyroom-lights.json', self.config(OTHER, {'familyroom_left': 'light.f_left', 'familyroom_right': 'light.f_right', 'main': 'light.f_main'}))
        self.put('bedroom-lights.json', self.config(OTHER, {'left': 'light.b_left', 'right': 'light.b_right'}))
        for room in ('kitchen', 'familyroom', 'bedroom'):
            self.put(room + '-tv.json', {'tv': {'media_player': 'media_player.' + room}})
        d, ex = str(self.d), str(ROOT / 'gateway/examples')
        group = '--light-ledger x --light-group %s --light-group-entity light.%s_both '
        self.units = {
            'k': f'python3 server.py --credentials c --port 9445 --home-assistant-config {d}/kitchen-lights.json --light-ledger x --room-lights {ex}/kitchen-room-lights.json --tv-config {d}/kitchen-tv.json --tv-direct-power --tv-text {d}/t.json',
            'f': f'python3 server.py --home-assistant-config {d}/familyroom-lights.json --light-min-interval 0.3 ' + group % ('familyroom', 'f') + f'--light-group-members familyroom_left,familyroom_right --room-scenes {ex}/familyroom-scenes.json --light-ceiling-group ceiling --saved-scenes {d}/familyroom-saved.json --tv-config {d}/familyroom-tv.json',
            'b': f'python3 server.py --home-assistant-config {d}/bedroom-lights.json ' + group % ('bedroom', 'b') + '--light-scenes relax=30,reading=80,all_off=0'}

    def config(self, token, bindings, **more):
        return {'base_url': 'http://127.0.0.1:8123', 'token': token, 'allowed_devices': ['tablet-a' if token == OWN else 'tablet-b'], 'allow_local_http': True, 'bindings': bindings, 'labels': {i: i for i in bindings}, **more}

    def put(self, name, obj):
        (self.d / name).write_text(json.dumps(obj))
        (self.d / name).chmod(0o600)

    def run_tool(self, *rooms, own='kitchen:Kitchen:k'):
        said = io.StringIO()
        with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
            code = tool.main(['--gateway', str(ROOT / 'gateway'), '--systemd', str(self.d / 'systemd'), '--owner', getpass.getuser(), '--own', own, *[w for r in rooms for w in ('--room', r)], str(self.d / 'house.json')], lambda unit: self.units[unit].split())
        for secret in (OWN, OTHER, 'light.', 'media_player'):
            self.assertNotIn(secret, said.getvalue())
        self.assertFalse((self.d / 'house.json.new').exists())
        return code, said.getvalue()

    def test_the_house_from_its_gateways(self):
        code, said = self.run_tool('familyroom:Family room:f', 'bedroom:Bedroom:b')
        self.assertEqual(code, 0, said)
        out = self.d / 'house.json'
        self.assertEqual(out.stat().st_mode & 0o777, 0o600)
        kitchen, family, bedroom = json.loads(out.read_text())['rooms']
        self.assertEqual(kitchen, {'id': 'kitchen', 'label': 'Kitchen', 'own': True, 'tv': 'media_player.kitchen'})
        self.assertEqual(family['config']['bindings'], {'lamps': 'light.f_both', 'ceiling': 'light.f_main'})
        self.assertEqual((family['config']['token'], family['config']['allowed_devices']), (OWN, ['tablet-a']))
        self.assertEqual([s['id'] for s in family['file']['scenes']], ['chill', 'movie', 'project'])
        self.assertEqual(family['saved'], str(self.d / 'familyroom-saved.json'))       # one truth with the room's own gateway
        self.assertNotIn('saved', bedroom)
        # The household's unit may write the family room's state directory, and only that (ProtectSystem=strict).
        dropin = self.d / 'systemd/k.service.d/50-house-saved-scenes.conf'
        self.assertIn('ReadWritePaths=-%s\n' % self.d, dropin.read_text())
        self.assertIn('systemctl daemon-reload && systemctl restart k', said)
        # Without another room's saved scenes the drop-in is taken away.
        self.assertEqual(self.run_tool('bedroom:Bedroom:b')[0], 0)
        self.assertFalse(dropin.exists())
        self.assertEqual(family['file']['scenes'][1]['lights'], {'lamps': {'level': 25, 'tone': 'warm'}, 'ceiling': {'level': 0}})
        self.assertEqual((bedroom['config']['bindings'], bedroom['tv'], [s['label'] for s in bedroom['file']['scenes']]), ({'lamps': 'light.b_both'}, None, ['Relax', 'Reading']))
        sys.path.insert(0, str(ROOT / 'gateway'))
        import house, room_lights
        rooms = house.load_house(str(out))
        own = room_lights.RoomLights(room_lights.load_room_lights(str(ROOT / 'gateway/examples/kitchen-room-lights.json')), json.loads((self.d / 'kitchen-lights.json').read_text()), str(self.d / 'ledger'))
        self.addCleanup(own.close)
        house.House(rooms, own, str(self.d / 'ledger')).close()

    def test_a_room_of_two_bulbs_that_runs_from_its_room_file(self):
        """No wall tablet, no TV, started with --room (tools/ops/make-lamp-room.py): it is one more room of the house, both
        bulbs one light, its scenes, its saved scenes, and no TV to turn off. All off is the room's switch, not a scene."""
        den = self.d / 'den'
        den.mkdir()
        self.put('den/lights.json', self.config(OTHER, {'den_left': 'light.d_left', 'den_right': 'light.d_right'}, group_entity='light.d_both'))
        (den / 'room-scenes.json').write_text((ROOT / 'gateway/examples/two-bulb-room-scenes.json').read_text())
        self.put('den/room.json', {'version': 1, 'room': 'den', 'state': str(den / 'state'), 'capabilities': {
            'lights': {'config': 'lights.json'}, 'light-groups': {'id': 'den', 'room_entity': True, 'room_scenes': 'room-scenes.json', 'saved_scenes': True}}})
        self.units['d'] = f'python3 server.py --port 9446 --room {den}/room.json'
        code, said = self.run_tool('familyroom:Family room:f', 'bedroom:Bedroom:b', 'den:Den:d')
        self.assertEqual(code, 0, said)
        rooms = json.loads((self.d / 'house.json').read_text())['rooms']
        self.assertEqual([r['id'] for r in rooms], ['kitchen', 'familyroom', 'bedroom', 'den'])
        made = rooms[3]
        self.assertEqual((made['config']['bindings'], made['tv'], made['saved']), ({'lamps': 'light.d_both'}, None, str(den / 'state/saved-scenes.json')))
        self.assertEqual([s['id'] for s in made['file']['scenes']], ['morning', 'homework', 'project', 'chill', 'bedtime'])
        self.assertIn(str(den / 'state'), (self.d / 'systemd/k.service.d' / tool.DROPIN).read_text())

    def test_what_does_not_fit_writes_nothing(self):
        for own, rooms in (('bedroom:Bedroom:b', ()), ('kitchen:Kitchen:k', ('house:House:b',)), ('kitchen:Kitchen:k', ('one:One:b', 'two:Two:b'))):
            self.assertEqual(self.run_tool(*rooms, own=own)[0], 1)
            self.assertFalse((self.d / 'house.json').exists())


if __name__ == '__main__':
    unittest.main()
