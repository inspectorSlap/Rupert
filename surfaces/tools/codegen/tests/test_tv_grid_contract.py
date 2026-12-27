"""tv-grid-v1 (protocol/tv-grid-v1.md): designed, not wired. These pin
what the schema says and that no session can negotiate it until the wiring steps add it to the
capability order.

Run: python3 -m unittest discover -s tools/codegen/tests -v
"""
import copy, json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import known  # noqa: E402

pv = known.protocol_validators
C = pv.CONSTANTS
ROOT = Path(__file__).resolve().parents[3]
EXAMPLE = json.loads((ROOT / 'gateway' / 'tv-grids' / 'SYNTHETIC-example.json').read_text(encoding='utf-8'))


def grid_map(**change):
    data = copy.deepcopy(EXAMPLE)
    data.update(change)
    return data


def valid(data):
    return pv.valid('tv-grid-v1', 'tv_grid_map', data)


class TvGridNotWired(unittest.TestCase):
    def test_no_session_can_advertise_it_until_it_is_wired(self):
        self.assertNotIn('tv-grid-v1', C['capability_optional_order'])
        self.assertNotEqual(C['capability_last'], 'tv-grid-v1')
        self.assertNotIn('tv-grid-v1', C['capability_requires'])
        capabilities = {'v': 1, 'type': 'capabilities', 'runtime': C['runtime_name'], 'schema_versions': C['schema_versions'],
                        'controls': ['text'], 'actions': ['light-state-v1', 'tv-key-v1', 'tv-grid-v1']}
        self.assertFalse(pv.valid('transport-v1', 'capabilities', capabilities))

    def test_no_side_validates_it_yet(self):
        frames = known.frames('tv-grid-v1')
        self.assertTrue(frames['frames'])
        self.assertEqual({tuple(e['validated_by']) for e in frames['frames']}, {()})

    def test_the_contracts_that_are_live_are_untouched(self):
        # tv-text-v1 keeps its four messages and its place in the capability order.
        self.assertEqual(sorted(pv.messages('tv-text-v1')), ['capabilities', 'capabilities_keys_only', 'tv_keyboard', 'tv_text', 'tv_text_result', 'tv_text_state'])
        # tv-titles-v1 was added after it on 2026-12-10; nothing before it moved.
        self.assertEqual(C['capability_optional_order'][-11:-3], ['tv-text-v1', 'tv-titles-v1', 'comms-v1', 'home-data-v1', 'groceries-v1', 'groceries-shops-v1', 'groceries-cart-v1', 'house-v1'])
        self.assertEqual(C['tv_text_outcomes'], ['sent', 'unknown', 'not-sent', 'refused'])


class TvGridMap(unittest.TestCase):
    def test_the_synthetic_example_is_valid_and_is_marked_synthetic(self):
        self.assertTrue(valid(EXAMPLE))
        self.assertEqual((EXAMPLE['app'], EXAMPLE['status']), ('synthetic', 'synthetic'))

    def test_only_the_synthetic_example_is_app_synthetic(self):
        self.assertFalse(valid(grid_map(status='draft')))
        self.assertFalse(valid(grid_map(app='app_netflix')))
        self.assertTrue(valid(grid_map(app='app_netflix', status='draft')))

    def test_a_reviewed_map_says_when_and_where(self):
        self.assertFalse(valid(grid_map(app='app_netflix', status='reviewed')))
        reviewed = {'date': '2026-12-12', 'room': 'bedroom', 'app_version': 'Netflix 9.1'}
        self.assertTrue(valid(grid_map(app='app_netflix', status='reviewed', reviewed=reviewed)))
        for bad in (dict(reviewed, date='12/12/2026'), dict(reviewed, room='Master Bedroom'), dict(reviewed, by='a name'),
                    dict(reviewed, room='192.0.2.7'), {'date': '2026-12-12'}):
            self.assertFalse(valid(grid_map(app='app_netflix', status='reviewed', reviewed=bad)), bad)

    def test_an_app_is_one_of_the_gateways_app_keys(self):
        for app in C['tv_app_keys']:
            self.assertTrue(valid(grid_map(app=app, status='draft')), app)
        for app in ('app_tubi', 'netflix', 'Netflix', '', 'app_netflix '):
            self.assertFalse(valid(grid_map(app=app, status='draft')), app)

    def test_cells_are_characters_key_words_page_switches_or_holes(self):
        def with_cell(token):
            data = grid_map()
            data['layouts']['letters'][1][5] = token
            return data
        for token in ('f', '!', 'é', '7', 'OTHER', 'SEARCH', None):
            self.assertTrue(valid(with_cell(token)), token)
        for token in ('F', ' ', '', 'ab', 'space', 'ENTER', 'PAGE:', 'PAGE:letters', 'PAGE:symbols', 'KEY_ENTER', '\n', 7, ['f']):
            self.assertFalse(valid(with_cell(token)), repr(token))
        self.assertEqual(C['tv_grid_words'], ['SPACE', 'DELETE', 'CLEAR', 'SEARCH', 'OTHER'])

    def test_a_grid_with_both_cases_may_write_capitals(self):
        data = grid_map(fold_case=False)
        data['layouts']['letters'][1][5] = 'F'
        self.assertTrue(valid(data))

    def test_the_grids_size_is_bounded(self):
        self.assertTrue(valid(grid_map(layouts={'letters': [['a'] * 16] * 12}, home={'keys': ['up'], 'at': [0, 0]}, start={'layout': 'letters', 'at': [0, 0], 'keys': []}, switch_lands={})))
        self.assertFalse(valid(grid_map(layouts={'letters': [['a'] * 17]})))
        self.assertFalse(valid(grid_map(layouts={'letters': [['a']] * 13})))
        self.assertFalse(valid(grid_map(layouts={})))
        five = {name: [['a']] for name in ('one', 'two', 'three', 'four', 'five')}
        self.assertFalse(valid(grid_map(layouts=five, start={'layout': 'one', 'at': [0, 0], 'keys': []})))
        self.assertFalse(valid(grid_map(layouts={'Letters': [['a']]})))

    def test_the_per_key_delay_is_never_under_the_lanes_interval(self):
        self.assertEqual(C['tv_grid_key_ms_least'], C['tv_lane_interval_ms'])
        for key_ms, ok in ((249, False), (250, True), (1000, True), (1001, False), (350.0, False), ('350', False)):
            self.assertEqual(valid(grid_map(key_ms=key_ms)), ok, key_ms)
        for select_ms, ok in ((249, False), (250, True), (2000, True), (2001, False)):
            self.assertEqual(valid(grid_map(select_ms=select_ms)), ok, select_ms)

    def test_edges_stop_wrap_or_leave(self):
        for rule in C['tv_grid_edges']:
            self.assertTrue(valid(grid_map(edges={'up': rule, 'down': 'stop', 'left': 'stop', 'right': 'stop'})))
        self.assertFalse(valid(grid_map(edges={'up': 'stop', 'down': 'stop', 'left': 'stop'})))
        self.assertFalse(valid(grid_map(edges={'up': 'stop', 'down': 'stop', 'left': 'stop', 'right': 'bounce'})))

    def test_start_home_and_stated_moves_are_on_keys_and_name_only_arrows(self):
        self.assertFalse(valid(grid_map(start={'layout': 'letters', 'at': [9, 0], 'keys': []})))
        self.assertFalse(valid(grid_map(start={'layout': 'symbols', 'at': [0, 0], 'keys': []})))
        self.assertTrue(valid(grid_map(start={'layout': 'letters', 'at': [1, 0], 'keys': ['down', 'ok']})))
        self.assertFalse(valid(grid_map(start={'layout': 'letters', 'at': [1, 0], 'keys': ['back']})))
        self.assertFalse(valid(grid_map(start={'layout': 'letters', 'at': [1, 0], 'keys': ['down'] * 5})))
        self.assertFalse(valid(grid_map(home={'keys': ['ok'], 'at': [5, 0]})))
        self.assertFalse(valid(grid_map(home={'keys': [], 'at': [5, 0]})))
        self.assertFalse(valid(grid_map(home={'keys': ['left'] * 33, 'at': [5, 0]})))
        move = {'layout': 'letters', 'from': [1, 0], 'key': 'left', 'to': 'stay'}
        self.assertTrue(valid(grid_map(moves=[move])))
        self.assertTrue(valid(grid_map(moves=[dict(move, to=[1, 5])])))
        for bad in (dict(move, key='ok'), dict(move, to='wrap'), dict(move, to=[9, 9]), dict(move, **{'from': [9, 9]}), dict(move, layout='symbols')):
            self.assertFalse(valid(grid_map(moves=[bad])), bad)

    def test_a_map_has_no_field_for_an_entity_a_service_or_a_key_code(self):
        for extra in ('entity', 'service', 'command', 'codes', 'host'):
            self.assertFalse(valid(grid_map(**{extra: 'x'})), extra)


ID = '7d444840-9dc0-11d1-b245-5ffdce74fad2'
CONTEXT = {'capabilities': ['light-state-v1', 'tv-key-v1', 'tv-grid-v1'],
           'tv': {'id': 'room_tv', 'keys': ['up', 'down', 'left', 'right', 'ok'], 'apps': ['app_netflix', 'app_youtube'], 'grid': ['app_netflix']}}


def request(**change):
    message = {'v': 1, 'type': 'tv_grid', 'action_id': ID, 'tv': 'room_tv', 'app': 'app_netflix', 'from': 'start', 'text': 'comet'}
    message.update(change)
    return message


def result(outcome, typed=0, **more):
    return dict({'v': 1, 'type': 'tv_grid_result', 'action_id': ID, 'outcome': outcome, 'typed': typed}, **more)


class TvGridMessages(unittest.TestCase):
    def ok(self, name, message, context=None):
        return pv.valid('tv-grid-v1', name, message, context)

    def test_a_request_says_what_to_type_never_how(self):
        self.assertTrue(self.ok('tv_grid', request(), CONTEXT))
        for origin in C['tv_grid_origins']:
            self.assertTrue(self.ok('tv_grid', request(**{'from': origin}), CONTEXT))
        self.assertEqual(C['tv_grid_origins'], ['start', 'place', 'home'])
        for extra in ('keys', 'key', 'cell', 'delay', 'key_ms', 'map'):
            self.assertFalse(self.ok('tv_grid', request(**{extra: ['up', 'ok']}), CONTEXT), extra)
        self.assertFalse(self.ok('tv_grid', request(**{'from': 'anywhere'}), CONTEXT))

    def test_the_text_is_at_most_forty_utf16_units_with_no_control_character(self):
        most = C['tv_grid_text_units_most']
        self.assertEqual(most, 40)
        self.assertLess(most, C['tv_text_units_most'])
        self.assertTrue(self.ok('tv_grid', request(text='a' * most), CONTEXT))
        self.assertFalse(self.ok('tv_grid', request(text='a' * (most + 1)), CONTEXT))
        self.assertTrue(self.ok('tv_grid', request(text='\U0001f3ac' * (most // 2)), CONTEXT))
        self.assertFalse(self.ok('tv_grid', request(text='\U0001f3ac' * (most // 2) + 'a'), CONTEXT))
        for bad in ('', 'a\nb', 'a\tb', 'a\x7f', '\ud83c'):
            self.assertFalse(self.ok('tv_grid', request(text=bad), CONTEXT), repr(bad))

    def test_only_this_tv_an_app_with_a_map_and_a_session_that_asked(self):
        self.assertFalse(self.ok('tv_grid', request(tv='other_tv'), CONTEXT))
        self.assertFalse(self.ok('tv_grid', request(app='app_youtube'), CONTEXT))           # the TV has it, no map
        self.assertFalse(self.ok('tv_grid', request(app='synthetic'), CONTEXT))
        without = dict(CONTEXT, capabilities=['light-state-v1', 'tv-key-v1'])
        self.assertFalse(self.ok('tv_grid', request(), without))
        no_maps = dict(CONTEXT, tv=dict(CONTEXT['tv'], grid=[]))
        self.assertFalse(self.ok('tv_grid', request(), no_maps))
        cancel = {'v': 1, 'type': 'tv_grid_cancel', 'tv': 'room_tv', 'action_id': ID}
        self.assertTrue(self.ok('tv_grid_cancel', cancel, CONTEXT))
        self.assertFalse(self.ok('tv_grid_cancel', dict(cancel, tv='other_tv'), CONTEXT))
        self.assertFalse(self.ok('tv_grid_cancel', cancel, without))

    def test_the_state_never_carries_the_line(self):
        state = {'v': 1, 'type': 'tv_grid_state', 'tv': 'room_tv', 'apps': [{'app': 'app_netflix', 'chars': 'abc ', 'home': True}], 'place': {'app': 'app_netflix', 'typed': 3}}
        self.assertTrue(self.ok('tv_grid_state', state))
        self.assertTrue(self.ok('tv_grid_state', dict(state, place=None)))
        for place in ({'app': 'app_netflix', 'typed': 3, 'line': 'abc'}, {'app': 'app_netflix', 'typed': 41}, {'app': 'app_netflix'}, 'abc'):
            self.assertFalse(self.ok('tv_grid_state', dict(state, place=place)), place)
        self.assertFalse(self.ok('tv_grid_state', dict(state, apps=[])))
        self.assertFalse(self.ok('tv_grid_state', dict(state, apps=state['apps'] * 2)))        # an app once

    def test_progress_never_exceeds_the_run(self):
        frame = {'v': 1, 'type': 'tv_grid_progress', 'action_id': ID, 'keys': 31, 'of': 62, 'typed': 7}
        self.assertTrue(self.ok('tv_grid_progress', frame))
        self.assertFalse(self.ok('tv_grid_progress', dict(frame, keys=63)))
        self.assertFalse(self.ok('tv_grid_progress', dict(frame, of=C['tv_grid_keys_most'] + 1)))
        self.assertFalse(self.ok('tv_grid_progress', dict(frame, of=0, keys=0)))

    def test_each_outcome_has_its_reasons_and_no_others(self):
        self.assertEqual(C['tv_grid_outcomes'], ['sent', 'cancelled', 'not-sent', 'refused', 'unknown'])
        reasons = {'refused': C['tv_grid_refusals'], 'cancelled': C['tv_grid_cancels'], 'not-sent': C['tv_grid_stops']}
        every = sorted({r for group in reasons.values() for r in group})
        for outcome in C['tv_grid_outcomes']:
            allowed = reasons.get(outcome, [])
            self.assertEqual(self.ok('tv_grid_result', result(outcome)), not allowed, outcome)       # a reason exactly where one exists
            for reason in every:
                more = {'unsupported': '&'} if reason == 'unsupported' else {}
                self.assertEqual(self.ok('tv_grid_result', result(outcome, reason=reason, **more)), reason in allowed, (outcome, reason))
        self.assertFalse(self.ok('tv_grid_result', result('confirmed')))

    def test_a_refusal_typed_nothing_and_unsupported_names_the_characters(self):
        self.assertFalse(self.ok('tv_grid_result', result('refused', 2, reason='busy')))
        self.assertTrue(self.ok('tv_grid_result', result('refused', reason='unsupported', unsupported="&'")))
        self.assertFalse(self.ok('tv_grid_result', result('refused', reason='unsupported')))
        self.assertFalse(self.ok('tv_grid_result', result('refused', reason='busy', unsupported='&')))
        self.assertTrue(self.ok('tv_grid_result', result('cancelled', 7, reason='tablet')))
        self.assertTrue(self.ok('tv_grid_result', result('unknown', 9)))

    def test_the_engine_leaves_a_slot_of_the_lane_to_the_remote(self):
        self.assertLess(C['tv_grid_window'], C['tv_lane_overlap'])
        self.assertGreaterEqual(C['tv_grid_result_timeout_ms'], (C['tv_grid_run_seconds_most'] + C['tv_grid_answer_seconds']) * 1000)


if __name__ == '__main__':
    unittest.main()
