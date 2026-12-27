"""make-lamp-room.py: the two bulbs no room has, and their group light; nothing private printed. The stages themselves are
installed by the real installer in gateway/test_install_room_instance.sh, case 15."""
import contextlib, importlib.util, io, json, tempfile, unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('make_lamp_room', ROOT / 'tools/ops/make-lamp-room.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
TOKEN = 'synthetic.home-assistant.token-' + 'x' * 20


def bulb(name, device, **more):
    return {'entity_id': 'light.' + name, 'unique_id': 'u_' + name, 'device_id': device, 'area_id': None, 'platform': 'cync', 'disabled_by': None, **more}


class MakeLampRoom(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.put('etc/rupert-gateway/lights.json', {'base_url': 'http://127.0.0.1:8123', 'allow_local_http': True, 'token': 'other', 'bindings': {'a': 'light.taken'}})
        self.bulbs([bulb('taken', 'd1'), bulb('one', 'd2'), bulb('two', 'd3')])
        self.put('ha/.storage/core.device_registry', {'data': {'devices': [{'id': 'd1', 'area_id': 'x'}, {'id': 'd2', 'area_id': 'y'}, {'id': 'd3', 'area_id': 'y'}]}})

    def put(self, name, obj):
        (self.d / name).parent.mkdir(parents=True, exist_ok=True)
        (self.d / name).write_text(json.dumps(obj))

    def bulbs(self, entries):
        self.put('ha/.storage/core.entity_registry', {'data': {'entities': entries}})

    def run_tool(self, *args, token=TOKEN, answers=True):
        said = io.StringIO()
        with mock.patch.object(tool, 'reads', return_value=answers), contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
            code = tool.main(['--etc', str(self.d / 'etc'), '--ha', str(self.d / 'ha'), *args], io.StringIO(token + '\n'))
        self.assertNotIn('light.', said.getvalue())
        self.assertNotIn(token or 'never', said.getvalue())
        return code, said.getvalue()

    def first(self, *more, **kw):
        return self.run_tool('first', 'den', 'den-client', str(self.d / 'out'), *more, **kw)

    def test_the_two_free_bulbs(self):
        self.assertEqual(self.first()[0], 0)
        out = self.d / 'out'
        lights = json.loads((out / 'lights.json').read_text())
        self.assertEqual(lights['bindings'], {'den_left': 'light.one', 'den_right': 'light.two'})
        self.assertEqual((lights['token'], lights['allowed_devices']), (TOKEN, ['den-client']))
        self.assertEqual((out.stat().st_mode & 0o777, (out / 'lights.json').stat().st_mode & 0o777), (0o700, 0o600))
        self.assertEqual(self.first()[0], 1, 'a stage that is there is never written over')

    def test_refusals_leave_nothing(self):
        cases = [
            ('three free bulbs', [bulb('one', 'd2'), bulb('two', 'd3'), bulb('three', 'd1')], {}),
            ('one free bulb', [bulb('taken', 'd1'), bulb('one', 'd2'), bulb('two', 'd3', disabled_by='user')], {}),
            ('two areas', [bulb('one', 'd1'), bulb('two', 'd3')], {}),
            ('a token that shows nothing', [bulb('one', 'd2'), bulb('two', 'd3')], {'answers': False}),
            ('no token', [bulb('one', 'd2'), bulb('two', 'd3')], {'token': ''})]
        for name, entries, how in cases:
            with self.subTest(name):
                self.bulbs(entries)
                code, said = self.first(**how)
                self.assertEqual((code, said[:8]), (1, 'refused:'))
                self.assertFalse((self.d / 'out').exists())

    def test_the_group_light_is_the_one_of_exactly_these_bulbs(self):
        self.first()
        (self.d / 'out').rename(self.d / 'etc/rupert-gateway-den')
        self.put('etc/rupert-gateway-den/devices.json', {'den-client': 't' * 43})
        scenes = str(ROOT / 'gateway/examples/two-bulb-room-scenes.json')
        made = [bulb('one', 'd2'), bulb('two', 'd3'), bulb('other_pair', None, platform='rupert_cync_groups', unique_id='rupert_cync_group_u_one_u_x')]
        self.bulbs(made)
        self.assertEqual(self.run_tool('group', 'den', str(self.d / 'g'), '--scenes', scenes)[0], 1)
        self.bulbs(made + [bulb('pair', None, platform='rupert_cync_groups', unique_id='rupert_cync_group_u_one_u_two')])
        code, said = self.run_tool('group', 'den', str(self.d / 'g'), '--scenes', scenes)
        self.assertEqual(code, 0, said)
        self.assertEqual(json.loads((self.d / 'g/lights.json').read_text())['group_entity'], 'light.pair')
        self.assertTrue(json.loads((self.d / 'g/room.json').read_text())['capabilities']['light-groups']['saved_scenes'])
        self.assertEqual(self.run_tool('group', 'den', str(self.d / 'g2'), '--scenes', scenes, '--swap')[0], 0)
        swapped = json.loads((self.d / 'g2/lights.json').read_text())
        self.assertEqual((swapped['bindings'], swapped['group_entity']), ({'den_left': 'light.two', 'den_right': 'light.one'}, 'light.pair'))
        self.assertNotIn('answer_early', json.loads((self.d / 'g2/room.json').read_text())['capabilities']['light-groups'])
        self.assertEqual(self.run_tool('group', 'den', str(self.d / 'g3'), '--scenes', scenes, '--answer-early')[0], 0)
        self.assertIs(json.loads((self.d / 'g3/room.json').read_text())['capabilities']['light-groups']['answer_early'], True)


if __name__ == '__main__':
    unittest.main()
