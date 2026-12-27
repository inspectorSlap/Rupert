"""Grid maps (gateway/tv-grids, tv_grid.Grid): the format, what each arrow does from each key, and
what a map must hold together. No TV, no network: maps are data.

    python3 -m unittest test_tv_grid_map -v
"""
import copy, json, tempfile, unittest
from pathlib import Path

import protocol_validators as pv
import tv_grid
from tv_grid import Grid, GridError

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE / 'tv-grids' / 'SYNTHETIC-example.json'
FRAMES = HERE.parent / 'protocol' / 'schemas' / 'frames' / 'tv-grid-v1.json'


def grid_map(rows, **more):
    """A synthetic map with one layout, stop edges and the start on its first key."""
    data = {'version': 1, 'app': 'synthetic', 'status': 'synthetic', 'fold_case': True, 'key_ms': 300,
            'edges': {'up': 'stop', 'down': 'stop', 'left': 'stop', 'right': 'stop'},
            'layouts': {'letters': rows}, 'start': {'layout': 'letters', 'at': [0, 0], 'keys': []}}
    data.update(more)
    return data


def edges(**rules):
    return dict({'up': 'stop', 'down': 'stop', 'left': 'stop', 'right': 'stop'}, **rules)


ABC = [['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i']]
L = 'letters'


class FileTests(unittest.TestCase):
    def test_the_synthetic_example_is_a_valid_map_and_says_what_it_is(self):
        data = json.loads(EXAMPLE.read_text(encoding='utf-8'))
        self.assertEqual((data['app'], data['status']), ('synthetic', 'synthetic'))
        self.assertTrue(data['comment'].startswith('SYNTHETIC'))
        grid = tv_grid.read_map(EXAMPLE)
        self.assertEqual(grid.start, (L, 1, 0))
        self.assertEqual(grid.chars(), " abcdefghijklmnopqrstuvwxyz-'1234567890.&:!?")
        self.assertEqual(grid.home[1], (L, 5, 0))

    def test_every_map_in_the_repository_is_valid_and_a_reviewed_one_is_named_for_its_app(self):
        files = sorted(tv_grid.MAPS.glob('*.json'))
        self.assertIn(EXAMPLE, files)
        for path in files:
            grid = tv_grid.read_map(path)
            if grid.status == 'reviewed':
                self.assertEqual(path.name, grid.app + '.json')
                self.assertIsNotNone(grid.reviewed)
            else:
                self.assertNotIn(path.stem, pv.CONSTANTS['tv_app_keys'], 'only a reviewed map takes an app\'s file name')

    def test_a_gateway_loads_reviewed_maps_only_and_never_the_synthetic_example(self):
        self.assertNotIn('synthetic', tv_grid.load_maps(pv.CONSTANTS['tv_app_keys'] + ['synthetic']))
        reviewed = grid_map(ABC, app='app_netflix', status='reviewed', reviewed={'date': '2026-12-11', 'room': 'bedroom'})
        draft = grid_map(ABC, app='app_hulu', status='draft')
        with tempfile.TemporaryDirectory() as folder:
            for name, data in (('app_netflix.json', reviewed), ('app_hulu.json', draft), ('SYNTHETIC-x.json', grid_map(ABC))):
                (Path(folder) / name).write_text(json.dumps(data))
            self.assertEqual(list(tv_grid.load_maps(['app_netflix', 'app_hulu'], folder)), ['app_netflix'])
            self.assertEqual(tv_grid.load_maps(['app_hulu'], folder), {})          # a TV without that app key
            (Path(folder) / 'netflix-copy.json').write_text(json.dumps(reviewed))
            with self.assertRaisesRegex(GridError, 'named for its app'):
                tv_grid.load_maps(['app_netflix'], folder)

    def test_a_broken_file_stops_the_load(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / 'app_netflix.json').write_text('{"version": 1')
            with self.assertRaisesRegex(GridError, 'app_netflix.json: not JSON'):
                tv_grid.load_maps(['app_netflix'], folder)
            (Path(folder) / 'app_netflix.json').write_text(json.dumps(grid_map(ABC, comment='x' * 200) | {'pad': ' ' * 20000}))
            with self.assertRaisesRegex(GridError, 'at most'):
                tv_grid.load_maps(['app_netflix'], folder)

    def test_what_the_schema_refuses_the_gateway_refuses(self):
        if not FRAMES.is_file():
            # The bundle's build container carries the gateway without the shared frames.
            self.skipTest('the shared frames are not in this tree')
        frames = [f for f in json.loads(FRAMES.read_text(encoding='utf-8'))['frames'] if f['message'] == 'tv_grid_map']
        self.assertGreater(len(frames), 100)
        taken = 0
        for frame in frames:
            try:
                Grid(frame['frame'])
                took = True
            except GridError:
                took = False
            if not frame['valid']:
                self.assertFalse(took, frame['name'])
            taken += took
        self.assertGreater(taken, 5)

    def test_keys_are_never_asked_for_faster_than_the_lane_sends_them(self):
        self.assertEqual(pv.CONSTANTS['tv_grid_key_ms_least'], pv.CONSTANTS['tv_lane_interval_ms'])
        with self.assertRaises(GridError):
            Grid(grid_map(ABC, key_ms=pv.CONSTANTS['tv_lane_interval_ms'] - 1))
        self.assertEqual(Grid(grid_map(ABC)).select_ms, 300)                        # select_ms defaults to key_ms
        self.assertEqual(Grid(grid_map(ABC, select_ms=700)).select_ms, 700)

    def test_a_map_names_no_service_entity_or_key_code(self):
        for extra in ({'entity': 'remote.example'}, {'service': 'remote.send_command'}, {'codes': ['KEY_UP']}):
            with self.assertRaises(GridError):
                Grid(dict(grid_map(ABC), **extra))
        with self.assertRaises(GridError):
            Grid(grid_map(ABC, home={'keys': ['KEY_UP'], 'at': [0, 0]}))


class MoveTests(unittest.TestCase):
    def test_arrows_move_one_key_and_stop_at_a_stop_edge(self):
        g = Grid(grid_map(ABC))
        self.assertEqual(g.move((L, 1, 1), 'up'), (L, 0, 1))
        self.assertEqual(g.move((L, 1, 1), 'down'), (L, 2, 1))
        self.assertEqual(g.move((L, 1, 1), 'left'), (L, 1, 0))
        self.assertEqual(g.move((L, 1, 1), 'right'), (L, 1, 2))
        for state, key in (((L, 0, 0), 'up'), ((L, 0, 0), 'left'), ((L, 2, 2), 'down'), ((L, 2, 2), 'right')):
            self.assertEqual(g.move(state, key), state)                              # the key does nothing there

    def test_a_wrap_edge_goes_to_the_other_end_of_the_same_row_or_column(self):
        g = Grid(grid_map(ABC, edges=edges(left='wrap', right='wrap', up='wrap', down='wrap')))
        self.assertEqual(g.move((L, 1, 0), 'left'), (L, 1, 2))
        self.assertEqual(g.move((L, 1, 2), 'right'), (L, 1, 0))
        self.assertEqual(g.move((L, 0, 1), 'up'), (L, 2, 1))
        self.assertEqual(g.move((L, 2, 1), 'down'), (L, 0, 1))

    def test_a_leave_edge_is_not_a_move(self):
        g = Grid(grid_map(ABC, edges=edges(right='leave', up='leave')))
        self.assertIsNone(g.move((L, 1, 2), 'right'))
        self.assertIsNone(g.move((L, 0, 1), 'up'))
        self.assertEqual(g.move((L, 1, 1), 'right'), (L, 1, 2))                      # inside the grid it is an ordinary move
        self.assertNotIn('right', [key for key, _ in g.neighbours((L, 1, 2))])

    def test_a_hole_or_a_shorter_row_is_not_known_until_the_map_states_it(self):
        rows = [['a', 'b', 'c'], ['d', None, 'f'], ['g', 'h']]
        g = Grid(grid_map(rows))
        self.assertIsNone(g.move((L, 0, 1), 'down'))                                 # onto the hole
        self.assertIsNone(g.move((L, 1, 0), 'right'))
        self.assertIsNone(g.move((L, 1, 2), 'down'))                                 # the row below is shorter
        self.assertEqual(g.move((L, 2, 1), 'right'), (L, 2, 1))                      # a short row's own end is the edge
        stated = Grid(grid_map(rows, moves=[{'layout': L, 'from': [1, 2], 'key': 'down', 'to': [2, 1]},
                                            {'layout': L, 'from': [1, 0], 'key': 'right', 'to': [1, 2]}]))
        self.assertEqual(stated.move((L, 1, 2), 'down'), (L, 2, 1))
        self.assertEqual(stated.move((L, 1, 0), 'right'), (L, 1, 2))

    def test_a_stated_move_replaces_the_layouts_own_answer(self):
        g = Grid(grid_map(ABC, moves=[{'layout': L, 'from': [0, 0], 'key': 'right', 'to': [0, 2]},
                                      {'layout': L, 'from': [1, 1], 'key': 'down', 'to': 'stay'},
                                      {'layout': L, 'from': [2, 2], 'key': 'left', 'to': 'leave'}]))
        self.assertEqual(g.move((L, 0, 0), 'right'), (L, 0, 2))
        self.assertEqual(g.move((L, 1, 1), 'down'), (L, 1, 1))
        self.assertIsNone(g.move((L, 2, 2), 'left'))
        with self.assertRaisesRegex(GridError, 'stated twice'):
            Grid(grid_map(ABC, moves=[{'layout': L, 'from': [0, 0], 'key': 'right', 'to': [0, 2]}] * 2))

    def test_a_wide_key_is_one_key_and_remembers_the_cell_the_cursor_came_in_by(self):
        rows = [['SPACE', 'SPACE', 'SPACE', 'DELETE'], ['a', 'b', 'c', 'd']]
        g = Grid(grid_map(rows, start={'layout': L, 'at': [1, 0], 'keys': []}))
        self.assertEqual(g.move((L, 1, 1), 'up'), (L, 0, 1))                         # onto the bar, above b
        self.assertEqual(g.move((L, 0, 1), 'down'), (L, 1, 1))                       # and back under it
        self.assertEqual(g.move((L, 0, 1), 'right'), (L, 0, 3))                      # right leaves the whole bar
        self.assertEqual(g.move((L, 0, 3), 'left'), (L, 0, 2))                       # and comes back onto its near end
        self.assertEqual(g.move((L, 0, 0), 'left'), (L, 0, 0))
        self.assertEqual(sorted(g.where[' ']), [(L, 0, 0), (L, 0, 1), (L, 0, 2)])

    def test_a_wide_key_that_always_hands_back_its_first_cell(self):
        rows = [['SPACE', 'SPACE', 'SPACE', 'DELETE'], ['a', 'b', 'c', 'd']]
        g = Grid(grid_map(rows, wide='first', start={'layout': L, 'at': [1, 0], 'keys': []}))
        self.assertEqual(g.move((L, 1, 2), 'up'), (L, 0, 0))
        self.assertEqual(g.move((L, 0, 0), 'down'), (L, 1, 0))
        self.assertEqual(g.where[' '], [(L, 0, 0)])

    def test_select_on_a_page_key_shows_the_other_layout(self):
        data = grid_map([['a', 'PAGE:numbers']])
        data['layouts']['numbers'] = [['1', 'PAGE:letters']]
        g = Grid(data)
        self.assertEqual(g.select((L, 0, 1)), ('numbers', 0, 1))                     # the same row and column
        self.assertIsNone(g.select((L, 0, 0)))                                       # a letter: Select types, it does not move
        g = Grid(dict(data, switch_lands={'numbers': [0, 0]}))
        self.assertEqual(g.select((L, 0, 1)), ('numbers', 0, 0))
        self.assertIn(('ok', ('numbers', 0, 0)), g.neighbours((L, 0, 1)))


class ConsistencyTests(unittest.TestCase):
    def refuse(self, pattern, data):
        with self.assertRaisesRegex(GridError, pattern):
            Grid(data)

    def test_every_key_can_be_reached_from_the_start(self):
        self.refuse('no way to this key', grid_map([['a', None, 'b']]))
        self.refuse('no way to this key', grid_map([['a', 'b'], ['c']],
                                                   moves=[{'layout': L, 'from': [0, 0], 'key': 'down', 'to': 'leave'}]))
        Grid(grid_map([['a', None, 'b']], moves=[{'layout': L, 'from': [0, 0], 'key': 'right', 'to': [0, 2]},
                                                 {'layout': L, 'from': [0, 2], 'key': 'left', 'to': [0, 0]}]))

    def test_every_layout_has_a_way_back_to_the_start_layout(self):
        data = grid_map([['a', 'PAGE:numbers']])
        data['layouts']['numbers'] = [['1', '2']]
        self.refuse('no way back to letters', data)

    def test_a_character_or_word_is_on_one_key_of_a_layout(self):
        self.refuse('a is on two keys', grid_map([['a', 'b', 'a']]))
        self.refuse('SPACE is on two keys', grid_map([['SPACE', 'a', 'SPACE']]))
        Grid(grid_map([['OTHER', 'a', 'OTHER']], start={'layout': L, 'at': [0, 1], 'keys': []}))      # keys nobody selects may repeat

    def test_the_home_keys_end_on_the_home_key_from_every_key(self):
        home = {'keys': ['up', 'up', 'left', 'left'], 'at': [0, 0]}
        self.assertEqual(Grid(grid_map(ABC, home=home)).home, (('up', 'up', 'left', 'left'), (L, 0, 0)))
        self.refuse(r'home: from \[0, 2\] the keys end at \[0, 1\], not \[0, 0\]', grid_map(ABC, home={'keys': ['up', 'left'], 'at': [0, 0]}))
        self.refuse('home: .* does not state', grid_map(ABC, edges=edges(up='leave'), home=home))
        self.refuse('home: from', grid_map(ABC, edges=edges(up='wrap', left='wrap'), home=home))        # wrapping never pins the cursor

    def test_the_home_key_is_one_cell_unless_wide_keys_hand_back_their_first(self):
        rows = [['SPACE', 'SPACE'], ['a', 'b']]
        home = {'keys': ['up', 'left'], 'at': [0, 0]}
        self.refuse('home: ends on a wide key', grid_map(rows, home=home))
        Grid(grid_map(rows, home=home, wide='first'))

    def test_finish_and_delete_on_empty_need_their_keys(self):
        self.refuse('no SEARCH key', grid_map(ABC, finish='SEARCH'))
        self.refuse('no DELETE key', grid_map(ABC, delete_on_empty='nothing'))
        Grid(grid_map([['a', 'SEARCH', 'DELETE']], finish='SEARCH', delete_on_empty='nothing'))

    def test_a_valid_map_is_not_changed_by_being_read(self):
        data = json.loads(EXAMPLE.read_text(encoding='utf-8'))
        before = copy.deepcopy(data)
        Grid(data)
        self.assertEqual(data, before)


if __name__ == '__main__':
    unittest.main()
