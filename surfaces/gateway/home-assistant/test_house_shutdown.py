import contextlib
import io
import json
import os
import re
import tempfile
import unittest
from unittest import mock

import house_shutdown as hs

TARGETS = {'lutron': ['light.hall', 'light.stairs', 'light.test_ceiling'],
           'cync': ['light.den_a', 'light.den_b', 'light.test_lamp_left', 'light.test_lamp_right'],
           'excluded': ['light.bed_left', 'light.bed_right', 'light.bed_group']}
SKIPPED = {'lights': ['light.test_ceiling', 'light.test_lamp_left', 'light.test_lamp_right'],
          'tv': 'media_player.test_tv'}
HERE = os.path.dirname(os.path.abspath(__file__))
HOUSE = {'version': 1, 'admin': '/x/admin.json', 'targets': '/x/targets.json', 'time': '22:30',
         'keep': {'lights': '/x/keep.json', 'words': "the den's lamps"},
         'skip': {'lights': '/x/lights.json', 'room': '/x/room.json', 'tv': '/x/tv.json', 'words': "the studio's"}}
HOUSE_READ = hs.check_settings(HOUSE, 'settings')
# The skip step, as generated.
SKIP = ('{{ ["light.test_ceiling", "light.test_lamp_left", "light.test_lamp_right"] '
        "if states('media_player.test_tv') in ['on', 'playing', 'paused', 'idle'] else [] }}")


def walk(node):
    yield node
    if isinstance(node, dict):
        for value in node.values():
            yield from walk(value)
    elif isinstance(node, list):
        for value in node:
            yield from walk(value)


def actions(node, name):
    return [n for n in walk(node) if isinstance(n, dict) and n.get('action') == name]


class Targets(unittest.TestCase):
    def registry(self):
        return [
            {'entity_id': 'light.hall', 'platform': 'lutron_caseta'},
            {'entity_id': 'light.den_a', 'platform': 'cync'},
            {'entity_id': 'light.bed_left', 'platform': 'cync'},
            {'entity_id': 'light.bed_right', 'platform': 'cync'},
            {'entity_id': 'light.bed_group', 'platform': 'rupert_cync_groups'},
            {'entity_id': 'light.old', 'platform': 'cync', 'disabled_by': 'user'},
            {'entity_id': 'switch.fan', 'platform': 'lutron_caseta'},
            {'entity_id': 'light.tv_backlight', 'platform': 'something_else'},
        ]

    def test_kept_room_lamps_and_their_group_are_left_out(self):
        t = hs.targets_from_registry(self.registry(), {'kept_room_left': 'light.bed_left', 'kept_room_right': 'light.bed_right'})
        self.assertEqual(t['lutron'], ['light.hall'])
        self.assertEqual(t['cync'], ['light.den_a'])
        self.assertEqual(t['excluded'], ['light.bed_group', 'light.bed_left', 'light.bed_right'])

    def test_switches_disabled_and_other_platforms_are_not_targets(self):
        t = hs.targets_from_registry(self.registry(), {'kept_room_left': 'light.bed_left', 'kept_room_right': 'light.bed_right'})
        everything = t['lutron'] + t['cync']
        for absent in ('switch.fan', 'light.old', 'light.tv_backlight'):
            self.assertNotIn(absent, everything)

    def test_another_rooms_bulbs_go_off_and_its_group_light_changes_nothing(self):
        """Whole house off includes every room. A room whose two bulbs get a group light of
        their own keeps both bulbs in the shutdown, one at a time; the group light itself is never sent to."""
        lamps = {'kept_room_left': 'light.bed_left', 'kept_room_right': 'light.bed_right'}
        room = self.registry() + [{'entity_id': 'light.den_b', 'platform': 'cync'}]
        before = hs.targets_from_registry(room, lamps)
        after = hs.targets_from_registry(room + [{'entity_id': 'light.den_group', 'platform': 'rupert_cync_groups'}], lamps)
        self.assertEqual(after['cync'], ['light.den_a', 'light.den_b'])
        self.assertEqual((after['cync'], after['lutron']), (before['cync'], before['lutron']))
        self.assertIn('light.den_group', after['excluded'])

    def test_a_missing_kept_room_lamp_refuses(self):
        with self.assertRaises(ValueError):
            hs.targets_from_registry(self.registry(), {'kept_room_left': 'light.gone', 'kept_room_right': 'light.bed_right'})

    def test_check_refuses_bad_lists(self):
        for bad in (
            {'lutron': [], 'cync': [], 'excluded': []},
            {'lutron': ['light.a'], 'cync': ['light.a'], 'excluded': []},
            {'lutron': ['light.a'], 'cync': [], 'excluded': ['light.a']},
            {'lutron': ['light.a', 'light.a'], 'cync': [], 'excluded': []},
            {'lutron': ['switch.a'], 'cync': [], 'excluded': []},
            {'lutron': ['light.A b'], 'cync': [], 'excluded': []},
            {'lutron': ["light.a' }}{{ x"], 'cync': [], 'excluded': []},
        ):
            with self.assertRaises(ValueError):
                hs.check_targets(bad)


class Script(unittest.TestCase):
    def setUp(self):
        self.config = hs.script_config(TARGETS, SKIPPED)

    def test_only_turn_off_and_reporting_actions(self):
        names = {n['action'] for n in walk(self.config) if isinstance(n, dict) and 'action' in n}
        self.assertEqual(names, {'light.turn_off', 'system_log.write',
                                 'persistent_notification.create', 'persistent_notification.dismiss'})

    def test_no_excluded_light_appears_anywhere(self):
        text = json.dumps(self.config)
        for excluded in TARGETS['excluded']:
            self.assertNotIn(excluded, text)

    def test_every_target_appears(self):
        text = json.dumps(self.config)
        for target in TARGETS['lutron'] + TARGETS['cync']:
            self.assertIn(target, text)

    def test_cync_lights_go_one_at_a_time_each_waited_for(self):
        loops = [n['repeat'] for n in walk(self.config) if isinstance(n, dict) and 'repeat' in n]
        self.assertEqual(len(loops), 1)
        self.assertEqual(loops[0]['for_each'], "{{ %s | reject('in', skip) | list }}" % json.dumps(TARGETS['cync']))
        offs = actions(loops[0], 'light.turn_off')
        self.assertTrue(all(o['target']['entity_id'] == '{{ repeat.item }}' for o in offs))
        waits = [n for n in walk(loops[0]) if isinstance(n, dict) and 'wait_template' in n]
        self.assertEqual(len(waits), len(offs))
        self.assertTrue(all(w['timeout'] == {'seconds': hs.WAIT_SECONDS} and w['continue_on_timeout'] for w in waits))
        self.assertEqual(loops[0]['sequence'][0]['then'][-1], {'delay': {'seconds': hs.GAP_SECONDS}})

    def test_exactly_one_second_attempt_per_cync_light_and_only_if_still_on(self):
        loop = next(n['repeat'] for n in walk(self.config) if isinstance(n, dict) and 'repeat' in n)
        self.assertEqual(len(actions(loop, 'light.turn_off')), 2)
        outer = loop['sequence'][0]
        self.assertIn("is_state(repeat.item, 'on')", outer['if'][0]['value_template'])
        second = outer['then'][2]
        self.assertIn("is_state(repeat.item, 'on')", second['if'][0]['value_template'])
        self.assertEqual(len(actions(second, 'light.turn_off')), 1)

    def test_lutron_gets_one_command_and_one_second_attempt_for_what_is_still_on(self):
        top = [s for s in self.config['sequence'] if 'if' in s]
        lutron_offs = [o for s in top for o in actions(s, 'light.turn_off')]
        self.assertEqual([o['target']['entity_id'] for o in lutron_offs], ['{{ lutron_first }}', '{{ lutron_second }}'])
        for step in self.config['sequence']:
            for name in ('lutron_first', 'lutron_second'):
                if name in step.get('variables', {}):
                    self.assertIn("select('is_state', 'on')", step['variables'][name])
                    for light in TARGETS['cync']:
                        self.assertNotIn(light, step['variables'][name])

    def test_unavailable_lights_are_reported_not_commanded(self):
        report = next(s['variables'] for s in self.config['sequence'] if 'unreachable' in s.get('variables', {}))
        self.assertIn("reject('is_state', 'on')", report['unreachable'])
        self.assertIn("reject('is_state', 'off')", report['unreachable'])
        self.assertEqual(len(actions(self.config, 'system_log.write')), 1)

    def test_the_count_waits_for_reports_to_settle_and_sends_nothing(self):
        steps = self.config['sequence']
        count = next(i for i, s in enumerate(steps) if 'still_on' in s.get('variables', {}))
        settle, wait = steps[count - 2], steps[count - 1]
        self.assertEqual(settle, {'delay': {'seconds': hs.SETTLE_SECONDS}})
        self.assertEqual(wait['timeout'], {'seconds': hs.REPORT_SECONDS})
        self.assertTrue(wait['continue_on_timeout'])
        self.assertTrue(wait['wait_template'].startswith('{{ [') and wait['wait_template'].endswith('| list | count == 0 }}'))
        for light in TARGETS['lutron'] + TARGETS['cync']:
            self.assertIn(light, wait['wait_template'])
        self.assertFalse(actions(steps[count - 2:], 'light.turn_off'))

    def test_single_run_and_no_other_domain(self):
        self.assertEqual(self.config['mode'], 'single')
        text = json.dumps(self.config)
        for word in ('turn_on', 'toggle', 'switch.', 'scene.', 'remote.'):
            self.assertNotIn(word, text)
        # The TV is only read, in the skip step: never commanded.
        self.assertNotIn('media_player', json.dumps(self.config['sequence'][1:]))
        self.assertFalse([n for n in walk(self.config) if isinstance(n, dict)
                          and str(n.get('action', '')).startswith('media_player')])

    def test_lutron_only_house_has_no_cync_loop(self):
        config = hs.script_config({'lutron': ['light.hall'], 'cync': [], 'excluded': []},
                                  {'lights': ['light.hall'], 'tv': 'media_player.test_tv'})
        self.assertFalse([n for n in walk(config) if isinstance(n, dict) and 'repeat' in n])


class Skip(unittest.TestCase):
    def setUp(self):
        self.config = hs.script_config(TARGETS, SKIPPED)

    def test_first_step_is_the_hand_made_skip(self):
        self.assertEqual(self.config['sequence'][0], {'variables': {'skip': SKIP}})

    def test_every_light_list_rejects_skip(self):
        templates = [n for n in walk(self.config) if isinstance(n, str) and 'light.' in n]
        lists = 0
        for template in templates[1:] if templates[0] == SKIP else templates:
            for found in re.finditer(r'\[(?:"light\.[a-z0-9_]+"(?:, )?)+\]', template):
                lists += 1
                self.assertTrue(template[found.end():].startswith(" | reject('in', skip)"), template)
        self.assertEqual(templates.count(SKIP), 1)
        self.assertEqual(lists, 6)   # lutron_first, the Cync loop, lutron_second, the wait, still_on, unreachable
        names = {k: v for step in self.config['sequence'] for k, v in step.get('variables', {}).items()}
        for name in ('lutron_first', 'lutron_second', 'still_on', 'unreachable'):
            self.assertIn("reject('in', skip)", names[name])
        loop = next(n['repeat'] for n in walk(self.config) if isinstance(n, dict) and 'repeat' in n)
        self.assertIn("reject('in', skip)", loop['for_each'])

    def test_skip_is_defined_before_any_list_uses_it(self):
        steps = json.dumps(self.config['sequence'][0])
        self.assertNotIn("reject('in', skip)", steps)
        self.assertIn("reject('in', skip)", json.dumps(self.config['sequence'][1]))

    def test_the_log_line_counts_the_skipped(self):
        line = actions(self.config, 'system_log.write')[0]['data']['message']
        self.assertIn('skipped={{ skip | count }}', line)

    def test_skipped_lights_must_be_targets_and_plainly_named(self):
        for bad in (
            {'lights': ['light.not_a_target'], 'tv': 'media_player.test_tv'},
            {'lights': ['light.test_ceiling', 'light.test_ceiling'], 'tv': 'media_player.test_tv'},
            {'lights': [], 'tv': 'media_player.test_tv'},
            {'lights': ["light.a' }}{{ x"], 'tv': 'media_player.test_tv'},
            {'lights': ['light.test_ceiling'], 'tv': "media_player.x') or ('"},
            {'lights': ['light.test_ceiling'], 'tv': 'remote.test_tv'},
            {'lights': ['light.test_ceiling']},
        ):
            with self.assertRaises(ValueError):
                hs.script_config(TARGETS, bad)

    def test_the_skip_step_is_never_dropped(self):
        with self.assertRaises(TypeError):
            hs.script_config(TARGETS)


class Fixture(unittest.TestCase):
    """Made-up copies of a room's private files in a temporary directory."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = self.dir.name
        self.lights = {'base_url': 'http://127.0.0.1:8123', 'token': 'room-test-token', 'allow_local_http': True,
                       'allowed_devices': ['test-tablet'], 'labels': {},
                       'bindings': {'lamp_left': 'light.test_lamp_left', 'ceiling': 'light.test_ceiling',
                                    'lamp_right': 'light.test_lamp_right'},
                       'group_entity': 'light.test_lamp_group'}
        self.room = {'version': 1, 'room': 'studio', 'state': '/tmp/x',
                     'capabilities': {'lights': {'config': 'lights.json'},
                                      'light-groups': {'id': 'studio', 'room_entity': True,
                                                       'members': ['lamp_left', 'lamp_right'], 'ceiling': 'ceiling'},
                                      'tv': {'config': 'tv.json'}}}
        self.tv = {'base_url': 'http://127.0.0.1:8123', 'token': 'room-test-token', 'allow_local_http': True,
                   'allowed_devices': ['test-tablet'],
                   'tv': {'id': 'den_tv', 'media_player': 'media_player.test_tv',
                          'remote': 'remote.test_tv', 'keys': ['power_off']}}
        for name in ('lights', 'room', 'tv'):
            self.put(name + '.json', getattr(self, name))

    def tearDown(self):
        self.dir.cleanup()

    def path(self, name):
        return os.path.join(self.root, name)

    def put(self, name, data):
        with open(self.path(name), 'w') as out:
            out.write(data if isinstance(data, str) else json.dumps(data))

    def skipped(self, service=None):
        return hs.skipped_room(self.path('lights.json'), self.path('room.json'), self.path('tv.json'), service)

    def house(self, **change):
        self.put('settings.json', dict(HOUSE, admin=self.path('admin.json'), targets=self.path('targets.json'),
                                       keep=dict(HOUSE['keep'], lights=self.path('kept_room.json')),
                                       skip=dict(HOUSE['skip'], **{n: self.path(n + '.json') for n in ('lights', 'room', 'tv')}), **change))
        return ['--settings', self.path('settings.json')]

    def refused(self, service=None):
        with self.assertRaises(ValueError) as caught:
            self.skipped(service)
        message = str(caught.exception)
        for private in ('light.test', 'media_player.test', 'room-test-token'):
            self.assertNotIn(private, message)
        self.assertEqual(len(message.splitlines()), 1)
        return message


class Files(Fixture):
    """The skipped room's private files, the admin token and the kept_room bindings."""

    def test_ceiling_then_lamps_in_order_and_the_tv(self):
        self.assertEqual(self.skipped(), SKIPPED)

    def test_the_generated_script_from_the_files(self):
        self.assertEqual(hs.script_config(TARGETS, self.skipped())['sequence'][0], {'variables': {'skip': SKIP}})

    def test_instance_env_when_there_is_no_room_json(self):
        os.remove(self.path('room.json'))
        self.put('instance.env', 'LIGHT_GROUP_ENTITY=light.test_lamp_group\nLIGHT_GROUP_MEMBERS=lamp_left,lamp_right\n')
        self.assertEqual(self.skipped(), SKIPPED)

    def test_a_gateway_running_on_options_names_its_own_lamps(self):
        shown = '{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 server.py --light-group x --light-group-members %s --port 1 ; ignore_errors=no }'
        def starts(members):
            return mock.patch.object(hs.subprocess, 'run', return_value=mock.Mock(stdout=shown % members))
        self.put('kept_room.json', {'bindings': {'bed_left': 'light.bed_left', 'bed_right': 'light.bed_right', 'ceiling': 'light.bed_ceiling'}})
        with starts('bed_left,bed_right'):
            self.assertEqual(hs.kept_bindings(self.path('kept_room.json'), 'gateway-a'), {'bed_left': 'light.bed_left', 'bed_right': 'light.bed_right'})
            self.assertEqual(len(hs.kept_bindings(self.path('kept_room.json'))), 3)   # no service named: every light stays on
        with starts('bed_left,gone'), self.assertRaises(ValueError):
            hs.kept_bindings(self.path('kept_room.json'), 'gateway-a')
        self.room['capabilities']['light-groups']['members'] = ['old_name']     # beside it and not read
        self.put('room.json', self.room)
        with starts('lamp_left,lamp_right'):
            self.assertEqual(self.skipped('gateway-b'), SKIPPED)
        with mock.patch.object(hs.subprocess, 'run', side_effect=FileNotFoundError):
            self.refused('gateway-b')

    def test_each_missing_file_refuses_naming_it(self):
        for name in ('lights.json', 'room.json', 'tv.json'):
            with self.subTest(name=name):
                os.rename(self.path(name), self.path(name + '.away'))
                self.assertIn(self.path(name), self.refused())
                os.rename(self.path(name + '.away'), self.path(name))

    def test_instance_env_without_members_refuses(self):
        os.remove(self.path('room.json'))
        self.put('instance.env', 'LIGHT_GROUP_ENTITY=light.test_lamp_group\n')
        self.refused()

    def test_invalid_files_refuse(self):
        def lights(**change):
            return dict(self.lights, **change)
        def members(value):
            room = json.loads(json.dumps(self.room))
            if value is None:
                del room['capabilities']['light-groups']['members']
            else:
                room['capabilities']['light-groups']['members'] = value
            return room
        cases = [
            ('lights.json', 'not json {'),
            ('lights.json', '[]'),
            ('lights.json', lights(bindings=None)),
            ('lights.json', lights(bindings={'lamp_left': 'light.test_lamp_left', 'lamp_right': 'light.test_lamp_right',
                                             'ceiling': 'switch.test_ceiling'})),
            ('lights.json', lights(bindings={'lamp_left': 'light.test_lamp_left', 'lamp_right': 'light.test_lamp_right'})),
            ('lights.json', lights(bindings=dict(self.lights['bindings'], spare='light.test_spare'))),
            ('lights.json', lights(bindings={'lamp_left': 'light.test_lamp_left', 'ceiling': 'light.test_ceiling'})),
            ('room.json', members(None)),
            ('room.json', members([])),
            ('room.json', members(['lamp_left', 'lamp_left'])),
            ('room.json', members(['Lamp Left'])),
            ('room.json', {'version': 1, 'capabilities': {'room-lights': {'config': 'lights.json'}}}),
            ('room.json', 'nope'),
            ('tv.json', dict(self.tv, tv={'id': 'den_tv'})),
            ('tv.json', dict(self.tv, tv={'media_player': "media_player.x') or ('"})),
            ('tv.json', {'tv': 'media_player.test_tv'}),
        ]
        originals = {n: json.dumps(getattr(self, n[:-5])) for n in ('lights.json', 'room.json', 'tv.json')}
        for name, data in cases:
            with self.subTest(name=name, data=data):
                self.put(name, data)
                self.refused()
                self.put(name, originals[name])

    def test_admin_token_from_its_own_file(self):
        self.put('admin.json', {'base_url': 'http://127.0.0.1:8123/', 'token': 'admin-test-token',
                                'allow_local_http': True, 'allowed_devices': ['test-tablet'], 'doorbell': {}})
        ha = hs.HomeAssistant(self.path('admin.json'))
        sent = []

        class Reply:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return b'{"state": "on"}'
        ha.opener = mock.Mock(open=lambda request, timeout: sent.append(request) or Reply())
        self.assertEqual(ha.state('script.' + hs.SCRIPT_ID), 'on')
        self.assertEqual(sent[0].get_header('Authorization'), 'Bearer admin-test-token')
        self.assertEqual(sent[0].full_url, 'http://127.0.0.1:8123/api/states/script.' + hs.SCRIPT_ID)

    def test_the_client_takes_no_proxy_and_no_redirect(self):
        self.put('admin.json', {'base_url': 'http://127.0.0.1:8123', 'token': 'admin-test-token'})
        with mock.patch.dict(os.environ, {'http_proxy': 'http://192.0.2.1:3128', 'https_proxy': 'http://192.0.2.1:3128'}):
            handlers = hs.HomeAssistant(self.path('admin.json')).opener.handlers
        self.assertTrue(any(isinstance(h, hs._NoRedirect) for h in handlers))
        self.assertFalse([h for h in handlers if isinstance(h, hs.urllib.request.ProxyHandler) and h.proxies])

    def test_a_bad_admin_file_refuses_without_the_token(self):
        for data in ({'base_url': 'http://127.0.0.1:8123'},
                     {'base_url': 'http://127.0.0.1:8123', 'token': 'has space-test-token'},
                     {'base_url': 'ftp://127.0.0.1', 'token': 'admin-test-token'},
                     {'base_url': 'http://127.0.0.1:8123/api', 'token': 'admin-test-token'},
                     'not json'):
            with self.subTest(data=data):
                self.put('admin.json', data)
                with self.assertRaises(ValueError) as caught:
                    hs.HomeAssistant(self.path('admin.json'))
                self.assertNotIn('test-token', str(caught.exception))
        with self.assertRaises(ValueError):
            hs.HomeAssistant(self.path('absent.json'))

    def test_targets_take_the_kept_room_bindings_not_the_admin_file(self):
        self.put('kept_room.json', {'base_url': 'http://127.0.0.1:8123', 'token': 'kept_room-test-token',
                                  'bindings': {'kept_room_left': 'light.bed_left', 'kept_room_right': 'light.bed_right'}})
        storage = os.path.join(self.root, 'config', '.storage')
        os.makedirs(storage)
        with open(os.path.join(storage, 'core.entity_registry'), 'w') as out:
            json.dump({'data': {'entities': Targets().registry()}}, out)
        args = hs.options(['house_shutdown.py', 'targets', *self.house()])     # there is no admin file
        with mock.patch.object(hs, 'config_dir', return_value=os.path.join(self.root, 'config')), \
                contextlib.redirect_stdout(io.StringIO()) as out:
            hs.run(args)
        self.assertEqual(out.getvalue(), 'lutron=1 cync=1 excluded=3\n')
        with open(self.path('targets.json')) as handle:
            self.assertEqual(json.load(handle)['excluded'], ['light.bed_group', 'light.bed_left', 'light.bed_right'])
        self.assertEqual(os.stat(self.path('targets.json')).st_mode & 0o777, 0o600)


class Commands(Fixture):
    """install, compare and restore against a pretend Home Assistant."""

    def setUp(self):
        super().setUp()
        self.put('targets.json', TARGETS)
        self.live = {'alias': 'Rupert house shutdown', 'sequence': [{'variables': {'skip': '[]'}}]}
        self.calls = []
        self.answers = {}
        test = self

        class Pretend:
            def __init__(self, admin_path):
                test.calls.append(('admin', admin_path))
            def call(self, method, path, body=None):
                test.calls.append((method, path, body))
                return test.answers.get((method, path), (200, None))
            def appears(self, entity_id, seconds=20):
                return True
            def state(self, entity_id):
                return 'off'
        self.patch = mock.patch.object(hs, 'HomeAssistant', Pretend)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        super().tearDown()

    def fresh(self):
        return hs.script_config(TARGETS, SKIPPED, hs.described(HOUSE_READ))

    def run_command(self, *words):
        args = hs.options(['house_shutdown.py', *words, *self.house()])
        with contextlib.redirect_stdout(io.StringIO()) as out:
            hs.run(args)
        return out.getvalue()

    def test_install_keeps_the_previous_script_and_posts_the_fresh_one(self):
        self.answers[('GET', '/api/config/script/config/' + hs.SCRIPT_ID)] = (200, self.live)
        self.run_command('install')
        self.assertEqual(self.calls[0], ('admin', self.path('admin.json')))
        posted = [c[2] for c in self.calls if c[0] == 'POST']
        self.assertEqual(posted, [self.fresh()])
        with open(self.path('house-shutdown-previous.json')) as handle:
            self.assertEqual(json.load(handle), self.live)
        self.assertEqual(os.stat(self.path('house-shutdown-previous.json')).st_mode & 0o777, 0o600)

    def test_a_refused_install_puts_the_previous_one_back(self):
        self.answers[('GET', '/api/config/script/config/' + hs.SCRIPT_ID)] = (200, self.live)
        self.answers[('POST', '/api/config/script/config/' + hs.SCRIPT_ID)] = (400, None)
        with self.assertRaises(SystemExit):
            self.run_command('install')
        posted = [c[2] for c in self.calls if c[0] == 'POST']
        self.assertEqual(posted[-1], self.live)
        self.assertFalse([c for c in self.calls if c[0] == 'DELETE'])

    def test_restore_posts_the_kept_script(self):
        self.put('house-shutdown-previous.json', self.live)
        self.run_command('restore')
        self.assertEqual([c[2] for c in self.calls if c[0] == 'POST'], [self.live])

    def test_install_refuses_before_asking_home_assistant_when_a_room_file_is_missing(self):
        os.remove(self.path('tv.json'))
        with mock.patch('sys.stdout', io.StringIO()), self.assertRaises(SystemExit) as caught:
            hs.main(['house_shutdown.py', 'install', *self.house()])
        self.assertTrue(str(caught.exception).startswith('refusing: '))
        self.assertIn(self.path('tv.json'), str(caught.exception))
        self.assertEqual(self.calls, [])

    def test_compare_prints_paths_never_values(self):
        fresh = self.fresh()
        self.answers[('GET', '/api/config/script/config/' + hs.SCRIPT_ID)] = (200, fresh)
        self.assertEqual(self.run_command('compare'), 'the live script equals a fresh one\n')
        live = json.loads(json.dumps(fresh))
        live['sequence'][1]['variables']['lutron_first'] = "{{ ['light.test_other'] }}"
        self.answers[('GET', '/api/config/script/config/' + hs.SCRIPT_ID)] = (200, live)
        out = self.run_command('compare')
        self.assertIn('script.sequence[1].variables.lutron_first', out)
        self.assertNotIn('light.', out)
        self.assertNotIn('media_player.', out)


class Settings(unittest.TestCase):
    def test_what_may_be_left_out(self):
        self.assertEqual((HOUSE_READ['together'], HOUSE_READ['one_at_a_time'], HOUSE_READ['groups']),
                         (['lutron_caseta'], ['cync'], ['rupert_cync_groups']))
        alone = {k: v for k, v in HOUSE.items() if k != 'skip'}
        self.assertIsNone(hs.check_settings(alone, 'settings')['skip'])

    def test_every_file_in_the_repository_is_sound(self):
        names = [n for n in sorted(os.listdir(HERE)) if n.startswith('house-shutdown.') and n.endswith('.json')]
        self.assertIn('house-shutdown.example.json', names)
        for name in names:
            with self.subTest(name=name):
                hs.read_settings(os.path.join(HERE, name))

    def test_the_house_file_then_the_one_beside_the_script(self):
        with tempfile.TemporaryDirectory() as root:
            first, second = os.path.join(root, 'first.json'), os.path.join(root, 'second.json')
            with mock.patch.object(hs, 'SETTINGS', first), mock.patch.object(hs, 'HOME', second):
                with self.assertRaises(ValueError) as caught:
                    hs.read_settings()
                self.assertIn('house-shutdown.example.json', str(caught.exception))
                for path, at in ((second, '21:00'), (first, '22:00')):
                    with open(path, 'w') as out:
                        json.dump(dict(HOUSE, time=at), out)
                    self.assertEqual(hs.read_settings()['time'], at)

    def test_wrong_settings_refuse(self):
        def room(name, **change):
            return dict(HOUSE, **{name: dict(HOUSE[name], **change)})
        for bad in (dict(HOUSE, version=2), dict(HOUSE, time='24:00'), dict(HOUSE, time='9:00'), dict(HOUSE, admin='admin.json'),
                    dict(HOUSE, targets=None), dict(HOUSE, extra=1), dict(HOUSE, keep=None), room('keep', lights='x'), room('keep', words='{{ x }}'),
                    room('keep', room='/x/room.json'), room('skip', tv=3), room('skip', service='a b'), room('skip', words=''),
                    dict(HOUSE, together='lutron_caseta'), dict(HOUSE, together=['Lutron']), dict(HOUSE, together=['cync'])):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                hs.check_settings(bad, 'settings')

    def test_other_integrations(self):
        house = hs.check_settings(dict(HOUSE, together=['hue'], one_at_a_time=[], groups=['group']), 'settings')
        registry = [{'entity_id': 'light.a', 'platform': 'hue'}, {'entity_id': 'light.b', 'platform': 'cync'},
                    {'entity_id': 'light.all', 'platform': 'group'}, {'entity_id': 'light.den', 'platform': 'hue'}]
        self.assertEqual(hs.targets_from_registry(registry, {'den': 'light.den'}, house),
                         {'lutron': ['light.a'], 'cync': [], 'excluded': ['light.all', 'light.den']})
        self.assertEqual(hs.described(house), "Every hue light off except the den's lamps, and the studio's while its TV is on. "
                                              "One second attempt; never a third.")

    def test_a_house_that_skips_no_room(self):
        config = hs.script_config(TARGETS, None)
        self.assertEqual(config['sequence'][0], {'variables': {'skip': '{{ [] }}'}})
        self.assertNotIn('media_player', json.dumps(config))
        self.assertEqual(hs.described(dict(HOUSE_READ, skip=None)), "Every Lutron and Cync light off except the den's lamps. "
                                                                    "Cync one at a time; one second attempt; never a third.")


class WholeHouse(unittest.TestCase):
    """A house with 10 Lutron and 5 Cync lights, nothing capped below it."""

    def test_ten_lutron_and_five_cync(self):
        registry = ([{'entity_id': 'light.test_lutron_%d' % i, 'platform': 'lutron_caseta'} for i in range(10)]
                    + [{'entity_id': 'light.test_cync_%d' % i, 'platform': 'cync'} for i in range(5)]
                    + [{'entity_id': 'light.bed_left', 'platform': 'cync'},
                       {'entity_id': 'light.bed_right', 'platform': 'cync'},
                       {'entity_id': 'light.bed_group', 'platform': 'rupert_cync_groups'}])
        targets = hs.targets_from_registry(registry, {'kept_room_left': 'light.bed_left', 'kept_room_right': 'light.bed_right'})
        self.assertEqual((len(targets['lutron']), len(targets['cync']), len(targets['excluded'])), (10, 5, 3))
        skipped = {'lights': ['light.test_lutron_3', 'light.test_cync_0', 'light.test_cync_1'], 'tv': 'media_player.test_tv'}
        config = hs.script_config(targets, skipped)
        text = json.dumps(config)
        for light in targets['lutron'] + targets['cync']:
            self.assertIn(light, text)
        loop = next(n['repeat'] for n in walk(config) if isinstance(n, dict) and 'repeat' in n)
        self.assertEqual(loop['for_each'], "{{ %s | reject('in', skip) | list }}" % json.dumps(targets['cync']))
        line = actions(config, 'system_log.write')[0]['data']['message']
        self.assertTrue(line.startswith('house shutdown finished: lights=15 '))


class Routine(unittest.TestCase):
    def test_runs_the_script_once_at_its_time(self):
        for at, spoken in (('22:30', '10:30 pm'), ('23:00', '11 pm'), ('00:05', '12:05 am'), ('12:00', '12 pm')):
            self.assertEqual(hs.routine_config(at)['alias'], 'Rupert house shutdown at ' + spoken)
        r = hs.routine_config('22:30')
        self.assertEqual(r['triggers'], [{'trigger': 'time', 'at': '22:30:00'}])
        self.assertEqual(r['actions'], [{'action': 'script.' + hs.SCRIPT_ID}])
        self.assertEqual(r['mode'], 'single')


if __name__ == '__main__':
    unittest.main()
