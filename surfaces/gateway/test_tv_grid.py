"""Grid typing (tv_grid.py): the keys for a line, and the run that hands them to the TV key lane.

Path finding and plans are pure. Runs are tested twice: in virtual time against a lane that
keeps tv.Tv's rules (order, interval, overlap, queue, expiry), where a 25-second run takes no
time at all; and in real time, with short intervals, through the real tv.Tv lane with a fake
adapter. No TV, no Home Assistant, no network.

    python3 -m unittest test_tv_grid -v
"""
import asyncio, collections, contextlib, io, itertools, json, tempfile, threading, time, unittest
from pathlib import Path

import protocol_validators as pv
import tv_grid
from tv_grid import Grid, Runner, TvLane, normalise, plan, route
from test_tv_grid_map import ABC, EXAMPLE, L, edges, grid_map

C = pv.CONSTANTS
SYNTHETIC = json.loads(EXAMPLE.read_text(encoding='utf-8'))
OWNER = ('tablet-one', 'session-1')
OTHER = ('tablet-two', 'session-2')
APP = 'app_netflix'


def example(**change):
    return Grid(dict(SYNTHETIC, **change))


def typed_by(grid, presses, at=None, line=''):
    """What a screen that follows the map shows after these keys: (cursor, line). Raises if a
    key is pressed where the map does not say what it does."""
    at = at or grid.start
    for key in presses:
        if key != 'ok':
            target = grid.move(at, key)
            assert target is not None, 'an arrow pressed where the map does not know its effect'
            at = target
            continue
        token = grid.token[at]
        if tv_grid.page_of(token):
            at = grid.select(at)
        elif token == 'SPACE':
            line += ' '
        elif token == 'DELETE':
            line = line[:-1]
        elif token == 'CLEAR':
            line = ''
        elif len(token) == 1:
            line += token
    return at, line


# ---- path finding ------------------------------------------------------------------------------------

def brute_distances(rows, rules):
    """Fewest arrows between every two keys of a plain rectangle, by an independent search."""
    height, width = len(rows), len(rows[0])
    def step(r, c, key):
        dr, dc = {'up': (-1, 0), 'down': (1, 0), 'left': (0, -1), 'right': (0, 1)}[key]
        nr, nc = r + dr, c + dc
        if 0 <= nr < height and 0 <= nc < width:
            return nr, nc
        if rules[key] == 'wrap':
            return nr % height, nc % width
        return None
    out = {}
    for start in itertools.product(range(height), range(width)):
        seen, queue = {start: 0}, collections.deque([start])
        while queue:
            here = queue.popleft()
            for key in ('up', 'down', 'left', 'right'):
                there = step(*here, key)
                if there is not None and there not in seen:
                    seen[there] = seen[here] + 1
                    queue.append(there)
        out[start] = seen
    return out


class PathTests(unittest.TestCase):
    RECTANGLE = [list('abcde'), list('fghij'), list('klmno'), list('pqrst')]

    def check_against_brute_force(self, rules):
        grid = Grid(grid_map(self.RECTANGLE, edges=rules))
        expected = brute_distances(self.RECTANGLE, rules)
        for (r, c), others in expected.items():
            for (r2, c2), distance in others.items():
                keys = [key for key, _ in grid.path((L, r, c), (L, r2, c2))]
                self.assertEqual(len(keys), distance, ((r, c), (r2, c2)))
                self.assertEqual(typed_by(grid, keys, (L, r, c))[0], (L, r2, c2))
        return grid

    def test_edges_that_stop_give_the_plain_distance(self):
        grid = self.check_against_brute_force(edges())
        self.assertEqual(len(grid.path((L, 0, 0), (L, 3, 4))), 7)

    def test_edges_that_wrap_are_used_when_shorter(self):
        grid = self.check_against_brute_force(edges(left='wrap', right='wrap', up='wrap', down='wrap'))
        self.assertEqual([key for key, _ in grid.path((L, 0, 0), (L, 0, 4))], ['left'])
        self.assertEqual(sorted(key for key, _ in grid.path((L, 0, 0), (L, 3, 4))), ['left', 'up'])

    def test_rows_wrap_while_columns_stop(self):
        grid = self.check_against_brute_force(edges(left='wrap', right='wrap'))
        self.assertEqual(len(grid.path((L, 0, 0), (L, 3, 4))), 4)

    def test_an_edge_that_leaves_the_grid_is_never_pressed(self):
        grid = self.check_against_brute_force(edges(right='leave', up='leave', left='wrap'))
        for source in grid.token:
            for target in grid.token:
                at = source
                for key, after in grid.path(source, target):
                    self.assertIsNotNone(grid.move(at, key))
                    at = after

    def test_holes_are_walked_around_and_stated_moves_are_used(self):
        rows = [['a', 'b', 'c'], ['d', None, 'f'], ['g', 'h', 'i']]
        grid = Grid(grid_map(rows))
        self.assertEqual([key for key, _ in grid.path((L, 0, 1), (L, 2, 1))], ['left', 'down', 'down', 'right'])
        jump = Grid(grid_map(rows, moves=[{'layout': L, 'from': [0, 1], 'key': 'down', 'to': [2, 1]}]))
        self.assertEqual([key for key, _ in jump.path((L, 0, 1), (L, 2, 1))], ['down'])

    def test_among_equally_short_ways_the_one_off_the_wide_keys_wins(self):
        grid = example()
        keys = [key for key, _ in grid.path((L, 1, 0), (L, 3, 3))]              # a to p: over the space bar is as short
        self.assertEqual(len(keys), 5)
        self.assertNotIn('up', keys)

    def test_another_layout_is_reached_through_its_page_key(self):
        grid = example()
        keys = [key for key, _ in grid.path((L, 1, 0), ('numbers', 1, 0))]
        self.assertEqual((sorted(keys[:-1]), keys[-1]), (['down'] * 4 + ['right'] * 4, 'ok'))
        self.assertEqual(typed_by(grid, keys)[0], ('numbers', 1, 0))                      # where the map says a switch lands

    def test_a_route_is_the_shortest_over_every_choice_of_cell(self):
        grid = example()
        for words in ('a b', 'f a', 'the ok', 'z a', 'x y z'):
            symbols = list(words)
            found = route(grid, grid.start, symbols)
            best = None
            for cells in itertools.product(*[grid.where[s] for s in symbols]):
                at, total = grid.start, 0
                for cell in cells:
                    total += grid.reach(at)[cell][0] + 1
                    at = cell
                best = total if best is None else min(best, total)
            self.assertEqual(len(found), best, words)
            self.assertEqual(typed_by(grid, [key for key, _, _ in found])[1], words)

    def test_a_route_ends_on_the_start_layout(self):
        grid = example()
        found = route(grid, grid.start, list('a1'))
        self.assertEqual(found[-1][1][0], L)
        self.assertEqual(typed_by(grid, [key for key, _, _ in found]), (found[-1][1], 'a1'))
        self.assertEqual([symbol for _, _, symbol in found if symbol], ['a', '1'])

    def test_the_documented_example_lengths(self):
        # These are the figures on the SYNTHETIC grid.
        grid = example()
        for line, keys, seconds in (('comet', 23, 9), ('the harbor', 45, 17), ('moonrakes', 38, 15), ('lanterns adrift', 72, 27)):
            todo = plan(grid, line)
            self.assertEqual(len(todo), keys, line)
            self.assertEqual(round(todo.seconds()), seconds, line)
            self.assertEqual(typed_by(grid, todo.keys())[1], line)


# ---- the line ---------------------------------------------------------------------------------------

class NormaliseTests(unittest.TestCase):
    def test_capitals_type_their_lower_case_key_on_a_grid_with_one_case(self):
        self.assertEqual(normalise(example(), 'Lanterns ADRIFT'), ('lanterns adrift', ''))

    def test_an_accented_letter_types_its_letter(self):
        self.assertEqual(normalise(example(), 'Amélie Ñandú'), ('amelie nandu', ''))
        self.assertEqual(normalise(example(), 'Amélie'), ('amelie', ''))             # e + combining acute
        self.assertEqual(normalise(example(), 'ﬁlm'), ('film', ''))                          # the fi ligature

    def test_spaces_of_any_kind_are_one_space_and_the_ends_are_trimmed(self):
        self.assertEqual(normalise(example(), '  the   harbor  '), ('the harbor', ''))
        self.assertEqual(normalise(example(), '   '), ('', ''))

    def test_what_the_grid_cannot_type_is_reported_once_each_in_order(self):
        self.assertEqual(normalise(example(), 'wall·e + eve + 🎬'), ('walle eve', '·+🎬'))
        self.assertEqual(normalise(example(), 'M*A*S*H'), ('mash', '*'))
        self.assertEqual(normalise(example(), 'straße'), ('strae', 'ß'))

    def test_what_the_grid_has_is_typed_as_it_is(self):
        self.assertEqual(normalise(example(), "schitt's creek: s1 & 2?"), ("schitt's creek: s1 & 2?", ''))

    def test_a_grid_without_a_space_key_reports_the_space(self):
        grid = Grid(grid_map(ABC))
        self.assertEqual(normalise(grid, 'ab c'), ('abc', ' '))

    def test_a_grid_with_both_cases_keeps_them_apart(self):
        grid = Grid(grid_map([['a', 'A', 'b']], fold_case=False))
        self.assertEqual(normalise(grid, 'aAbB'), ('aAb', 'B'))

    def test_the_text_bounds_are_the_contracts(self):
        ok = {'v': 1, 'type': 'tv_grid', 'action_id': '7d444840-9dc0-11d1-b245-5ffdce74fad2', 'tv': 'room_tv', 'app': APP, 'from': 'start'}
        for text in ('a', 'a' * 40, 'a' * 41, '', '🎬' * 20, '🎬' * 20 + 'a', 'two\nlines', 'tab\there', 'a\x7f', 'Amélie', 7, None):
            self.assertEqual(tv_grid.valid_text(text), pv.valid('tv-grid-v1', 'tv_grid', dict(ok, text=text)), repr(text))
        self.assertFalse(tv_grid.valid_text('\ud83c'))


# ---- plans ------------------------------------------------------------------------------------------

class PlanTests(unittest.TestCase):
    def test_from_the_start_the_maps_start_keys_come_first(self):
        grid = example(start={'layout': L, 'at': [1, 0], 'keys': ['down', 'ok']})
        todo = plan(grid, 'ab')
        self.assertEqual(todo.keys(), ['down', 'ok', 'ok', 'right', 'ok'])
        self.assertEqual([p.at for p in todo.presses[:2]], [None, (L, 1, 0)])            # on the grid only after the last of them
        self.assertEqual((todo.at, todo.line, todo.target), (None, '', 'ab'))
        self.assertEqual([p.line for p in todo.presses], ['', '', 'a', 'a', 'ab'])

    def test_each_key_carries_the_pause_before_the_next(self):
        todo = plan(example(), 'ab')
        self.assertEqual([(p.key, p.pause) for p in todo.presses], [('ok', .45), ('right', .35), ('ok', .45)])

    def test_from_a_place_only_what_differs_is_deleted_and_typed(self):
        grid = example()
        first = plan(grid, 'lanterns')
        at, line = typed_by(grid, first.keys())
        more = plan(grid, 'lanterns adrift', 'place', at=at, held=line)
        self.assertEqual([p.symbol for p in more.presses if p.symbol], list(' adrift'))
        self.assertEqual(typed_by(grid, more.keys(), at, line)[1], 'lanterns adrift')
        fix = plan(grid, 'lantern', 'place', at=at, held=line)
        self.assertEqual([p.symbol for p in fix.presses if p.symbol], ['DELETE'])
        self.assertEqual(typed_by(grid, fix.keys(), at, line)[1], 'lantern')
        self.assertEqual(len(plan(grid, 'lanterns', 'place', at=at, held=line)), 0)      # nothing to do

    def test_a_wrong_letter_is_corrected_with_the_grids_delete_key(self):
        grid = example()
        at, line = typed_by(grid, plan(grid, 'langerns').keys())
        fix = plan(grid, 'lanterns', 'place', at=at, held=line)
        self.assertEqual([p.symbol for p in fix.presses if p.symbol], ['DELETE'] * 5 + list('terns'))
        self.assertEqual(typed_by(grid, fix.keys(), at, line)[1], 'lanterns')
        self.assertEqual(fix.presses[-1].line, 'lanterns')

    def test_clear_is_used_when_it_is_fewer_keys(self):
        grid = example()
        at, line = typed_by(grid, plan(grid, 'abcdefgh').keys())
        fix = plan(grid, 'x', 'place', at=at, held=line)
        self.assertEqual([p.symbol for p in fix.presses if p.symbol], ['CLEAR', 'x'])
        self.assertEqual(typed_by(grid, fix.keys(), at, line)[1], 'x')

    def test_without_a_delete_key_a_changed_line_cannot_be_corrected_from_a_place(self):
        grid = Grid(grid_map(ABC))
        self.assertEqual([p.symbol for p in plan(grid, 'abc', 'place', at=(L, 0, 1), held='ab').presses if p.symbol], ['c'])
        with self.assertRaises(tv_grid.Refusal) as refusal:
            plan(grid, 'ac', 'place', at=(L, 0, 1), held='ab')
        self.assertEqual(refusal.exception.reason, 'no-delete')

    def test_home_finds_the_cursor_again_and_empties_the_line_with_clear(self):
        grid = example()
        todo = plan(grid, 'ok', 'home')
        self.assertEqual(todo.keys()[:10], ['down'] * 5 + ['left'] * 5)
        self.assertEqual((todo.at, todo.line), (None, None))                             # nothing is known before the home keys
        self.assertEqual([p.symbol for p in todo.presses if p.symbol], ['CLEAR', 'o', 'k'])
        for start in [s for s in grid.token if s[0] == L]:
            self.assertEqual(typed_by(grid, todo.keys(), start, 'whatever was there')[1], 'ok', start)
        self.assertIsNone(todo.presses[9].line)
        self.assertEqual(todo.presses[9].at, (L, 5, 0))

    def test_home_on_a_grid_without_clear_deletes_as_many_as_the_line_can_hold(self):
        rows = [['a', 'b', 'c'], ['DELETE', 'd', 'e']]
        home = {'keys': ['up', 'left', 'left'], 'at': [0, 0]}
        grid = Grid(grid_map(rows, home=home, delete_on_empty='nothing'))
        todo = plan(grid, 'ab', 'home', most=3)
        self.assertEqual([p.symbol for p in todo.presses if p.symbol], ['DELETE'] * 3 + ['a', 'b'])
        deletes = [p for p in todo.presses if p.symbol == 'DELETE']
        self.assertEqual([p.line for p in deletes], [None, None, ''])                     # known empty only after the last
        self.assertEqual(todo.presses[-1].line, 'ab')
        self.assertEqual([p.symbol for p in plan(grid, 'ab', 'home', most=0).presses if p.symbol], ['a', 'b'])
        with self.assertRaises(tv_grid.Refusal) as refusal:
            plan(grid, 'ab', 'home', most=None)                                           # how much the line holds is not known
        self.assertEqual(refusal.exception.reason, 'no-home')
        unknown = Grid(grid_map(rows, home=home))                                         # DELETE on an empty line: not watched
        with self.assertRaises(tv_grid.Refusal):
            plan(unknown, 'ab', 'home', most=3)
        with self.assertRaises(tv_grid.Refusal):
            plan(Grid(grid_map(rows)), 'ab', 'home', most=3)                              # no home keys in the map

    def test_a_map_that_says_finish_ends_on_its_search_key(self):
        grid = Grid(grid_map([['a', 'b', 'SEARCH']], finish='SEARCH'))
        todo = plan(grid, 'ab')
        self.assertEqual(todo.keys(), ['ok', 'right', 'ok', 'right', 'ok'])
        self.assertEqual(todo.presses[-1].symbol, 'SEARCH')
        self.assertEqual(todo.presses[-1].line, 'ab')

    def test_the_time_estimate_counts_the_answers_home_assistant_holds_back(self):
        todo = plan(example(), 'aaaa')                                                    # four Selects on one key
        self.assertEqual(len(todo), 4)
        self.assertAlmostEqual(todo.seconds(answer=1.02, window=3), 3 * .45 + 1.02)       # the map's pauses decide
        self.assertAlmostEqual(todo.seconds(answer=2.0, window=3), 2.0 + 2.0)             # slow answers: the fourth waits for the first's
        self.assertAlmostEqual(todo.seconds(answer=2.0, window=1), 4 * 2.0)               # one at a time: every answer end to end
        self.assertEqual(plan(example(), 'a', 'place', at=(L, 1, 0), held='a').seconds(), 0)


# ---- runs, in virtual time ------------------------------------------------------------------------------

class VirtualLoop(asyncio.SelectorEventLoop):
    """A loop whose clock moves only when every task is waiting: a sleep of 0.35 takes no real
    time, and everything that happens is in an exact order at an exact time."""
    def __init__(self):
        super().__init__()
        self.now = 0.0
        real = self._selector.select

        def select(timeout=None):
            if timeout is None:
                raise RuntimeError('every task is waiting and no timer is set')
            self.now += timeout
            return real(0)
        self._selector.select = select

    def time(self):
        return self.now


class Handle:
    def __init__(self, lane):
        self.lane, self.done = lane, asyncio.get_running_loop().create_future()

    def begun(self):
        return self.done.done() or all(item[0] is not self for item in self.lane.queue)


class FakeLane:
    """The TV key lane's rules (tv.Tv), in the loop's own time: keys begin in the order handed
    over, at least `interval` apart, at most `overlap` awaiting an answer, each answered `answer`
    seconds after it began; at most four wait, and one that waited over a second is expired."""
    def __init__(self, grid=None, answer=1.02, interval=.25, overlap=4):
        self.grid, self.answer, self.interval, self.overlap = grid, answer, interval, overlap
        self.offered = ['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'volume_up']
        self.on, self.front = True, True
        self.queue, self.flights, self.last, self.pump = collections.deque(), 0, None, None
        self.begun = []                 # (time, key): what reached the TV, in order
        self.most_flights = 0
        self.ha_reads, self.tv_reads = 0, []
        self.outcome = {}               # index of a begun key -> the outcome to give it instead of sent
        self.silent = set()             # indexes never answered
        self.stuck = False              # a key of someone else's is waiting or in flight
        self.events = []                # ('ha', t) / ('tv', t, app) / ('key', t, name), in order

    def keys(self):
        return list(self.offered) if self.on else []

    def busy(self):
        return self.stuck or bool(self.queue) or self.flights > 0

    async def ready(self):
        self.ha_reads += 1
        self.events.append(('ha', asyncio.get_running_loop().time()))
        await asyncio.sleep(.05)
        return self.on

    async def in_front(self, app):
        self.tv_reads.append(app)
        self.events.append(('tv', asyncio.get_running_loop().time(), app))
        await asyncio.sleep(.1)
        return self.front

    def press(self, device, key):
        handle = Handle(self)
        if len(self.queue) >= 4 or key not in self.keys():
            handle.done.set_result('refused')
            return handle
        self.queue.append((handle, key, asyncio.get_running_loop().time()))
        if self.pump is None or self.pump.done():
            self.pump = asyncio.ensure_future(self.run())
        return handle

    async def run(self):
        loop = asyncio.get_running_loop()
        while self.queue:
            if self.last is not None and loop.time() - self.last < self.interval:
                await asyncio.sleep(self.interval - (loop.time() - self.last))
                continue
            if self.flights >= self.overlap:
                await asyncio.sleep(.01)
                continue
            handle, key, queued = self.queue.popleft()
            if loop.time() - queued > 1.0:
                handle.done.set_result('expired')
                continue
            if not self.on:
                handle.done.set_result('unavailable')
                continue
            index = len(self.begun)
            self.last = loop.time()
            self.begun.append((self.last, key))
            self.events.append(('key', self.last, key))
            self.flights += 1
            self.most_flights = max(self.most_flights, self.flights)
            loop.call_later(self.answer, self.land, handle, index)

    def land(self, handle, index):
        self.flights -= 1
        if index not in self.silent:
            handle.done.set_result(self.outcome.get(index, 'sent'))

    def sent(self):
        return [key for _, key in self.begun]

    def screen(self, at=None, line=''):
        """The line on a screen that follows the map, after every key that reached the TV."""
        return typed_by(self.grid, self.sent(), at, line)[1]


class RunTests(unittest.TestCase):
    def go(self, work):
        loop = VirtualLoop()
        try:
            return loop.run_until_complete(work)
        finally:
            loop.close()

    def setUp(self):
        self.grid = example()
        self.lane = FakeLane(self.grid)
        self.frames = []
        self.notified = 0
        self.runner = Runner(self.lane, {APP: self.grid}, notify=self.count)
        self.quiet = contextlib.redirect_stdout(io.StringIO())
        self.quiet.__enter__()
        self.addCleanup(self.quiet.__exit__, None, None, None)

    def count(self):
        self.notified += 1

    async def report(self, keys, of, typed):
        self.frames.append((keys, of, typed))

    def run_line(self, text, origin='start', owner=OWNER, app=APP):
        return self.runner.run(owner, app, text, origin, self.report)

    # -- a clean run --
    def test_a_line_is_typed_key_by_key_in_the_plans_order_each_key_once(self):
        result = self.go(self.run_line('Lanterns Adrift'))
        self.assertEqual(result, {'outcome': 'sent', 'typed': 15})
        self.assertEqual(self.lane.sent(), plan(self.grid, 'lanterns adrift').keys())
        self.assertEqual(self.lane.screen(), 'lanterns adrift')

    def test_keys_are_paced_by_the_map_and_never_closer_than_the_lanes_interval(self):
        async def work():
            began = asyncio.get_running_loop().time()
            result = await self.run_line('lanterns adrift')
            return result, asyncio.get_running_loop().time() - began
        result, took = self.go(work())
        todo = plan(self.grid, 'lanterns adrift')
        stamps = [when for when, _ in self.lane.begun]
        for press, a, b in zip(todo.presses, stamps, stamps[1:]):
            self.assertGreaterEqual(round(b - a, 6), press.pause, press)             # 0.45 after a Select, 0.35 after an arrow
            self.assertGreaterEqual(round(b - a, 6), C['tv_lane_interval_ms'] / 1000)
        self.assertLessEqual(self.lane.most_flights, C['tv_grid_window'])            # never the lane's whole overlap
        self.assertLess(C['tv_grid_window'], C['tv_lane_overlap'])
        self.assertAlmostEqual(took, todo.seconds() + .15, delta=1.0)                 # the estimate, plus the two reads
        self.assertEqual(round(todo.seconds()), 27)

    def test_one_key_at_a_time_is_handed_to_the_lane(self):
        most = []
        press = self.lane.press
        def watched(device, key):
            handle = press(device, key)
            most.append(len(self.lane.queue))
            return handle
        self.lane.press = watched
        self.go(self.run_line('the harbor'))
        self.assertEqual(set(most), {1})                                              # never a second key waiting behind one

    def test_with_slow_answers_the_window_holds_the_run_back_not_the_queue(self):
        self.lane.answer = 2.0
        self.assertEqual(self.go(self.run_line('comet'))['outcome'], 'sent')
        self.assertLessEqual(self.lane.most_flights, 3)
        self.assertEqual(self.lane.screen(), 'comet')

    def test_progress_starts_at_nothing_and_follows_each_select(self):
        self.go(self.run_line('comet'))
        of = len(plan(self.grid, 'comet'))
        self.assertEqual(self.frames[0], (0, of, 0))
        self.assertEqual([typed for _, _, typed in self.frames], [0, 1, 2, 3, 4, 5])
        self.assertEqual(self.frames[-1], (of, of, 5))
        self.assertTrue(all(total == of for _, total, _ in self.frames))
        keys = [k for k, _, _ in self.frames]
        self.assertEqual(keys, sorted(keys))

    # -- the reads --
    def test_the_tv_is_read_once_for_the_one_app_just_before_the_first_key(self):
        self.go(self.run_line('comet'))
        self.assertEqual(self.lane.tv_reads, [APP])                                   # once, never again during the run
        self.assertEqual(self.lane.ha_reads, 1)
        kinds = [event[0] for event in self.lane.events]
        self.assertEqual(kinds[:3], ['ha', 'tv', 'key'])
        self.assertEqual(kinds.count('tv'), 1)

    def test_nothing_is_read_from_the_tv_between_runs_or_without_a_request(self):
        async def work():
            await asyncio.sleep(600)
            self.runner.state(OWNER)
            self.runner.noticed('up')
            await asyncio.sleep(600)
        self.go(work())
        self.assertEqual((self.lane.tv_reads, self.lane.ha_reads, self.lane.begun), ([], 0, []))

    # -- refusals: nothing is sent --
    def refused(self, reason, text='comet', origin='start', **more):
        result = self.go(self.run_line(text, origin))
        self.assertEqual(result, dict({'outcome': 'refused', 'typed': 0, 'reason': reason}, **more))
        self.assertEqual(self.lane.begun, [])
        self.assertIsNone(self.runner.current)
        return result

    def test_refused_when_the_lane_is_busy_and_the_tv_is_not_asked(self):
        self.lane.stuck = True
        self.refused('busy')
        self.assertEqual((self.lane.ha_reads, self.lane.tv_reads), (0, []))

    def test_refused_when_a_key_arrives_while_the_tv_is_being_asked(self):
        async def work():
            task = asyncio.ensure_future(self.run_line('comet'))
            await asyncio.sleep(.1)                                                    # during the read of the TV
            self.lane.stuck = True
            return await task
        self.assertEqual(self.go(work())['reason'], 'busy')
        self.assertEqual(self.lane.begun, [])

    def test_refused_when_the_tv_is_off_and_the_tv_is_not_asked(self):
        self.lane.on = False
        self.refused('tv-off')
        self.assertEqual((self.lane.ha_reads, self.lane.tv_reads), (1, []))

    def test_refused_when_the_app_is_not_the_one_on_the_screen(self):
        self.lane.front = False
        self.refused('not-in-front')
        self.assertEqual(self.lane.tv_reads, [APP])

    def test_refused_when_the_tv_does_not_answer_and_not_asked_again(self):
        self.lane.front = None
        self.refused('no-answer')
        self.assertEqual(self.lane.tv_reads, [APP])

    def test_unsupported_characters_are_reported_before_anything_is_read_or_sent(self):
        self.refused('unsupported', text='WALL·E + EVE', unsupported='·+')
        self.assertEqual((self.lane.ha_reads, self.lane.tv_reads), (0, []))

    def test_refused_without_a_map_for_the_app(self):
        result = self.go(self.run_line('comet', app='app_hulu'))
        self.assertEqual(result, {'outcome': 'refused', 'typed': 0, 'reason': 'no-map'})
        self.assertEqual((self.lane.ha_reads, self.lane.tv_reads, self.lane.begun), (0, [], []))

    def test_refused_when_only_spaces_are_left(self):
        self.refused('empty', text='   ')

    def test_refused_when_the_line_needs_more_keys_than_a_run_may_have(self):
        self.runner.keys_most = 20
        self.refused('too-long', text='lanterns adrift')
        self.assertEqual(C['tv_grid_keys_most'], 400)
        self.assertLessEqual(len(plan(self.grid, 'z9' * 20)), 400)                    # the longest line on this grid fits

    def test_refused_when_the_tv_does_not_offer_an_arrow_or_select(self):
        self.lane.offered.remove('ok')
        self.refused('keys')
        self.assertEqual(self.lane.tv_reads, [])

    def test_refused_from_a_place_the_gateway_does_not_hold(self):
        self.refused('no-place', origin='place')

    def test_refused_from_home_on_a_map_without_home_keys(self):
        self.runner.grids[APP] = Grid({k: v for k, v in SYNTHETIC.items() if k != 'home'})
        self.refused('no-home', origin='home')

    def test_a_second_run_while_one_is_going_is_refused(self):
        async def work():
            first = asyncio.ensure_future(self.run_line('lanterns adrift'))
            await asyncio.sleep(3)
            second = await self.runner.run(OTHER, APP, 'comet', 'start')
            return second, await first
        second, first = self.go(work())
        self.assertEqual(second, {'outcome': 'refused', 'typed': 0, 'reason': 'busy'})
        self.assertEqual(first['outcome'], 'sent')
        self.assertEqual(self.lane.screen(), 'lanterns adrift')

    def test_a_request_outside_the_contract_is_a_programming_error(self):
        for text, origin in (('', 'start'), ('a' * 41, 'start'), ('two\nlines', 'start'), ('comet', 'anywhere'), (None, 'start')):
            with self.assertRaises(ValueError):
                self.go(self.run_line(text, origin))
        self.assertEqual(self.lane.begun, [])

    # -- stopping --
    def cancel_after(self, seconds, text='lanterns adrift', **how):
        async def work():
            task = asyncio.ensure_future(self.run_line(text))
            await asyncio.sleep(seconds)
            self.assertTrue(self.runner.cancel(**how))
            at_cancel = len(self.lane.begun) + len(self.lane.queue)
            result = await task
            await asyncio.sleep(30)
            return result, at_cancel
        return self.go(work())

    def test_cancel_stops_handing_keys_over_and_says_how_far_it_got(self):
        result, at_cancel = self.cancel_after(8)
        self.assertEqual(result['outcome'], 'cancelled')
        self.assertEqual(result['reason'], 'tablet')
        self.assertEqual(len(self.lane.begun), at_cancel)                             # nothing after the cancel, ever
        self.assertEqual(self.lane.screen(), 'lanterns adrift'[:result['typed']])
        self.assertGreater(result['typed'], 2)
        self.assertLess(result['typed'], 15)

    def test_after_a_cancel_the_place_is_kept_and_the_rest_can_be_typed(self):
        async def work():
            task = asyncio.ensure_future(self.run_line('lanterns adrift'))
            await asyncio.sleep(8)
            self.runner.cancel(OWNER)
            first = await task
            self.assertEqual(self.runner.state(OWNER)['place'], {'app': APP, 'typed': first['typed']})
            return first, await self.run_line('lanterns adrift', 'place')
        first, second = self.go(work())
        self.assertEqual(second, {'outcome': 'sent', 'typed': 15})
        self.assertEqual(self.lane.screen(), 'lanterns adrift')
        self.assertEqual(self.lane.tv_reads, [APP, APP])                              # one read for each run

    def test_only_the_sessions_own_run_is_cancelled_by_it(self):
        async def work():
            task = asyncio.ensure_future(self.run_line('comet'))
            await asyncio.sleep(2)
            self.assertFalse(self.runner.cancel(OTHER))
            return await task
        self.assertEqual(self.go(work())['outcome'], 'sent')

    def test_cancel_with_nothing_running_changes_nothing(self):
        async def work():
            return self.runner.cancel(OWNER)
        self.assertFalse(self.go(work()))

    def test_another_key_on_the_tv_ends_the_run_and_the_place(self):
        async def work():
            task = asyncio.ensure_future(self.run_line('lanterns adrift'))
            await asyncio.sleep(8)
            self.runner.noticed('back')
            at_key = len(self.lane.begun) + len(self.lane.queue)
            result = await task
            return result, at_key
        result, at_key = self.go(work())
        self.assertEqual((result['outcome'], result['reason']), ('cancelled', 'key'))
        self.assertEqual(len(self.lane.begun), at_key)
        self.assertIsNone(self.runner.place)
        self.assertEqual(self.go(self.run_line('lanterns adrift', 'place'))['reason'], 'no-place')

    def test_volume_and_mute_do_not_disturb_a_run(self):
        async def work():
            task = asyncio.ensure_future(self.run_line('comet'))
            await asyncio.sleep(2)
            self.runner.noticed('volume_up')
            self.runner.noticed('mute_toggle')
            return await task
        self.assertEqual(self.go(work()), {'outcome': 'sent', 'typed': 5})

    def test_an_uncertain_key_stops_the_run_and_nothing_is_sent_again(self):
        self.lane.outcome[9] = 'unknown'
        async def work():
            result = await self.run_line('lanterns adrift')
            await asyncio.sleep(60)
            return result
        result = self.go(work())
        self.assertEqual(result['outcome'], 'unknown')
        self.assertNotIn('reason', result)
        todo = plan(self.grid, 'lanterns adrift').keys()
        self.assertEqual(self.lane.sent(), todo[:len(self.lane.begun)])               # a prefix of the plan: no key twice
        self.assertLessEqual(len(self.lane.begun), 10 + C['tv_grid_window'] - 1)       # only keys already on their way followed it
        self.assertIsNone(self.runner.place)
        self.assertEqual(result['typed'], len(typed_by(self.grid, todo[:9])[1]))       # counted only up to the uncertain key

    def test_a_key_the_lane_did_not_send_stops_the_run(self):
        for outcome, reason in (('expired', 'expired'), ('unavailable', 'unavailable'), ('refused', 'lane')):
            self.setUp()
            self.lane.outcome[4] = outcome
            result = self.go(self.run_line('lanterns adrift'))
            self.assertEqual((result['outcome'], result['reason']), ('not-sent', reason))
            self.assertLess(len(self.lane.begun), 9)
            self.assertIsNone(self.runner.place)

    def test_a_tv_that_goes_off_mid_run_stops_it(self):
        async def work():
            task = asyncio.ensure_future(self.run_line('lanterns adrift'))
            await asyncio.sleep(6)
            self.lane.on = False
            count = len(self.lane.begun)
            result = await task
            return result, count
        result, count = self.go(work())
        self.assertEqual(result['outcome'], 'not-sent')
        self.assertIn(result['reason'], ('lane', 'unavailable'))
        self.assertEqual(len(self.lane.begun), count)

    def test_a_key_the_lane_never_answers_is_unknown_after_the_limit(self):
        self.lane.silent.add(3)
        async def work():
            began = asyncio.get_running_loop().time()
            result = await self.run_line('lanterns adrift')
            return result, asyncio.get_running_loop().time() - began
        result, took = self.go(work())
        self.assertEqual(result['outcome'], 'unknown')
        self.assertLess(took, 12)
        self.assertLessEqual(len(self.lane.begun), 3 + C['tv_grid_window'])

    def test_the_time_limit_stops_a_run(self):
        self.runner.run_seconds = 5
        result = self.go(self.run_line('lanterns adrift'))
        self.assertEqual((result['outcome'], result['reason']), ('not-sent', 'time'))
        self.assertLess(len(self.lane.begun), 20)
        self.assertEqual(self.lane.screen(), 'lanterns adrift'[:result['typed']])

    def test_a_session_that_ends_stops_its_run(self):
        async def work():
            task = asyncio.ensure_future(self.run_line('lanterns adrift'))
            await asyncio.sleep(5)
            self.runner.session_ended(OWNER)
            count = len(self.lane.begun) + len(self.lane.queue)
            result = await task
            return result, count
        result, count = self.go(work())
        self.assertEqual((result['outcome'], result['reason']), ('cancelled', 'session'))
        self.assertEqual(len(self.lane.begun), count)
        self.assertIsNone(self.runner.place)

    # -- the place --
    def test_a_clean_run_leaves_a_place_for_that_session_only(self):
        async def work():
            await self.run_line('lanterns')
            mine, theirs = self.runner.state(OWNER), self.runner.state(OTHER)
            again = await self.runner.run(OTHER, APP, 'lanterns adrift', 'place')
            more = await self.run_line('lanterns adrift', 'place')
            return mine, theirs, again, more
        mine, theirs, again, more = self.go(work())
        self.assertEqual(mine['place'], {'app': APP, 'typed': 8})
        self.assertIsNone(theirs['place'])
        self.assertEqual(again['reason'], 'no-place')
        self.assertEqual(more, {'outcome': 'sent', 'typed': 15})
        self.assertEqual(self.lane.screen(), 'lanterns adrift')

    def test_the_same_line_again_from_its_place_sends_nothing(self):
        async def work():
            await self.run_line('comet')
            count = len(self.lane.begun)
            return await self.run_line('Comet', 'place'), count
        result, count = self.go(work())
        self.assertEqual(result, {'outcome': 'sent', 'typed': 5})
        self.assertEqual(len(self.lane.begun), count)
        self.assertEqual(self.lane.tv_reads, [APP])                                   # nothing to send: the TV is not asked

    def test_a_wrong_letter_is_corrected_from_the_place(self):
        async def work():
            await self.run_line('langerns')
            return await self.run_line('lanterns', 'place')
        self.assertEqual(self.go(work()), {'outcome': 'sent', 'typed': 8})
        self.assertEqual(self.lane.screen(), 'lanterns')
        self.assertEqual(self.lane.sent().count('ok'), 8 + 5 + 5)                      # eight letters, five deletes, five letters

    def test_the_place_lasts_two_minutes(self):
        async def work():
            await self.run_line('comet')
            await asyncio.sleep(C['tv_grid_place_seconds'] - 1)
            held = self.runner.state(OWNER)['place']
            await asyncio.sleep(2)
            return held, self.runner.state(OWNER)['place'], await self.run_line('comet 2', 'place')
        held, later, result = self.go(work())
        self.assertEqual(held, {'app': APP, 'typed': 5})
        self.assertIsNone(later)
        self.assertEqual(result['reason'], 'no-place')

    def test_an_arrow_from_a_remote_drops_the_place(self):
        async def work():
            await self.run_line('comet')
            self.runner.noticed('left')
            return self.runner.state(OWNER), await self.run_line('comet 2', 'place')
        state, result = self.go(work())
        self.assertIsNone(state['place'])
        self.assertEqual(result['reason'], 'no-place')

    def test_lost_my_place_home_finds_the_cursor_and_retypes(self):
        async def work():
            self.lane.outcome[6] = 'unknown'
            first = await self.run_line('lanterns adrift')
            lost_at, lost_line = typed_by(self.grid, self.lane.sent())                # where the screen really is
            before = len(self.lane.begun)
            second = await self.run_line('lanterns adrift', 'home')
            return first, second, lost_at, lost_line, before
        first, second, lost_at, lost_line, before = self.go(work())
        self.assertEqual(first['outcome'], 'unknown')
        self.assertEqual(second, {'outcome': 'sent', 'typed': 15})
        after = [key for _, key in self.lane.begun[before:]]
        self.assertEqual(typed_by(self.grid, after, lost_at, lost_line)[1], 'lanterns adrift')
        self.assertEqual(after[:10], ['down'] * 5 + ['left'] * 5)

    def test_the_state_names_each_apps_characters_and_whether_home_is_possible(self):
        async def work():
            return self.runner.state(OWNER)
        state = self.go(work())
        self.assertEqual(state, {'apps': [{'app': APP, 'chars': self.grid.chars(), 'home': True}], 'place': None})
        frame = dict({'v': 1, 'type': 'tv_grid_state', 'tv': 'room_tv'}, **state)
        pv.check('tv-grid-v1', 'tv_grid_state', frame)

    def test_home_without_a_clear_key_needs_to_know_how_much_the_line_can_hold(self):
        rows = [['a', 'b', 'c'], ['DELETE', 'd', 'e']]
        grid = Grid(grid_map(rows, home={'keys': ['up', 'left', 'left'], 'at': [0, 0]}, delete_on_empty='nothing'))
        self.lane.grid = grid
        self.runner.grids[APP] = grid

        async def work():
            seen = [self.runner.state(OWNER)['apps'][0]['home']]                      # nothing typed yet: not known
            refused = await self.run_line('abc', 'home')
            self.lane.outcome[3] = 'unknown'
            await self.run_line('abcde')                                              # stops part-way, place lost
            seen.append(self.runner.state(OWNER)['apps'][0]['home'])
            bound = self.runner.bound
            self.runner.noticed('ok')                                                 # a Select from the remote may add one
            more = self.runner.bound
            lost_at, lost_line = typed_by(grid, self.lane.sent())
            before = len(self.lane.begun)
            result = await self.run_line('bad', 'home')
            after = [key for _, key in self.lane.begun[before:]]
            self.runner.noticed('back')                                               # the search screen may be gone
            seen.append(self.runner.state(OWNER)['apps'][0]['home'])
            return seen, refused, bound, more, result, typed_by(grid, after, lost_at, lost_line)[1], after
        seen, refused, bound, more, result, line, after = self.go(work())
        self.assertEqual(seen, [False, True, False])
        self.assertEqual(refused['reason'], 'no-home')
        self.assertEqual(bound[0], APP)                                               # every letter handed over counts,
        self.assertGreaterEqual(bound[1], 3)                                          # the uncertain one and those after it too
        self.assertLessEqual(bound[1], 5)
        self.assertEqual(more, (APP, bound[1] + 1))
        self.assertEqual(result, {'outcome': 'sent', 'typed': 3})
        self.assertEqual(line, 'bad')
        self.assertEqual(after.count('ok'), more[1] + 3)                               # a delete for each, then three letters

    def test_a_tv_that_turns_off_forgets_everything(self):
        async def work():
            await self.run_line('comet')
            self.runner.tv_off()
            return self.runner.state(OWNER)
        self.assertIsNone(self.go(work())['place'])
        self.assertIsNone(self.runner.bound)

    def test_the_state_change_is_announced(self):
        self.go(self.run_line('comet'))
        self.assertGreaterEqual(self.notified, 2)                                     # no place while running, a place after

    def test_results_and_progress_fit_the_contract(self):
        async def work():
            out = [await self.run_line('comet'), await self.run_line('wall·e'), await self.run_line('x', 'place', OTHER)]
            self.lane.front = False
            out.append(await self.run_line('comet'))
            return out
        for result in self.go(work()):
            pv.check('tv-grid-v1', 'tv_grid_result', dict({'v': 1, 'type': 'tv_grid_result', 'action_id': '7d444840-9dc0-11d1-b245-5ffdce74fad2'}, **result))
        for keys, of, typed in self.frames:
            pv.check('tv-grid-v1', 'tv_grid_progress', {'v': 1, 'type': 'tv_grid_progress', 'action_id': '7d444840-9dc0-11d1-b245-5ffdce74fad2', 'keys': keys, 'of': of, 'typed': typed})

    def test_the_trace_never_carries_the_line(self):
        self.quiet.__exit__(None, None, None)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.go(self.run_line('lanterns adrift'))
        self.quiet.__enter__()
        records = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual([r['stage'] for r in records], ['begun', 'ended'])
        self.assertNotIn('lanterns', out.getvalue())
        self.assertTrue(all(set(r) <= {'event', 'stage', 'app', 'origin', 'outcome', 'reason', 'keys', 'of', 'elapsed_ms'} for r in records))


# ---- runs through the real key lane (tv.Tv), in real time with short intervals ---------------------------

class FakeLocal:
    def __init__(self):
        self.visible, self.calls = True, []

    def status(self, app_id):
        self.calls.append(app_id)
        if isinstance(self.visible, Exception):
            raise self.visible
        return (True, self.visible)


class FakeAdapter:
    """Stands in for tv.HomeAssistantTv: records every key it is asked to send."""
    def __init__(self):
        self.state = {'available': True, 'power': True, 'muted': None}
        self.sent, self.stamps, self.fail, self.gate, self.delay = [], [], None, None, 0
        self.local = FakeLocal()

    def read(self):
        return dict(self.state)

    def send(self, key):
        if self.gate:
            self.gate.wait(5)
        self.stamps.append(time.monotonic())
        self.sent.append(key)
        if self.delay:
            threading.Event().wait(self.delay)
        if self.fail and len(self.sent) == self.fail:
            raise TimeoutError()


class TvLaneTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from tv import Tv
        config = {'base_url': 'http://127.0.0.1:8123', 'token': 't', 'allow_local_http': True, 'allowed_devices': ['tablet-one'],
                  'tv': {'id': 'test_tv', 'media_player': 'media_player.test', 'remote': 'remote.test',
                         'keys': ['power_on', 'power_off', 'volume_up', 'up', 'down', 'left', 'right', 'ok', 'back', 'home']}}
        self.fake = FakeAdapter()
        self.tv = Tv(config, self.fake, interval=.02, expiry=.4, confirm=(.02, .02), overlap=4)
        self.tablet = []
        async def deliver(device, writer, action, outcome):
            self.tablet.append((action, outcome))
        self.tv.deliver = deliver
        await self.tv.refresh()
        self.lane_task = asyncio.create_task(self.tv.run())
        self.grid = Grid(dict(SYNTHETIC, key_ms=250, select_ms=250))
        for press_ms in ('key_ms', 'select_ms'):
            setattr(self.grid, press_ms, 20)                                          # the test's own short pauses
        self.lane = TvLane(self.tv)
        self.lane.attach()
        self.runner = Runner(self.lane, {APP: self.grid}, tick=.005)
        self.quiet = contextlib.redirect_stdout(io.StringIO())
        self.quiet.__enter__()

    async def asyncTearDown(self):
        self.quiet.__exit__(None, None, None)
        self.lane_task.cancel()
        await asyncio.gather(self.lane_task, *list(self.tv.followers), *list(self.tv.flights), return_exceptions=True)
        self.tv.close()

    async def test_a_run_goes_through_the_tvs_own_lane_and_nothing_is_written_to_a_tablet(self):
        result = await self.runner.run(OWNER, APP, 'the harbor', 'start')
        self.assertEqual(result, {'outcome': 'sent', 'typed': 10})
        self.assertEqual(self.fake.sent, plan(self.grid, 'the harbor').keys())
        self.assertEqual(typed_by(self.grid, self.fake.sent)[1], 'the harbor')
        self.assertEqual(self.tablet, [])                                             # no tv_result for a run's keys
        gaps = [b - a for a, b in zip(self.fake.stamps, self.fake.stamps[1:])]
        self.assertTrue(all(gap >= .018 for gap in gaps), min(gaps))                  # the lane's own interval held
        self.assertEqual(self.fake.local.calls, ['3201907018807'])                    # one read, of Netflix only

    async def test_a_tablets_own_key_still_gets_its_result(self):
        self.assertTrue(self.tv.submit('tablet-one', object(), 'a1', 'volume_up'))
        for _ in range(200):
            if self.tablet:
                break
            await asyncio.sleep(.005)
        self.assertEqual(self.tablet, [('a1', 'sent')])
        self.lane.detach()
        self.assertIsNot(self.tv.deliver, self.lane.deliver)

    async def test_refused_while_a_remote_key_is_in_the_lane(self):
        self.fake.gate = threading.Event()
        self.tv.submit('tablet-one', object(), 'a1', 'volume_up')
        await asyncio.sleep(.05)
        result = await self.runner.run(OWNER, APP, 'comet', 'start')
        self.fake.gate.set()
        self.assertEqual(result, {'outcome': 'refused', 'typed': 0, 'reason': 'busy'})
        await asyncio.sleep(.1)
        self.assertEqual(self.fake.sent, ['volume_up'])
        self.assertEqual(self.fake.local.calls, [])

    async def test_refused_when_home_assistant_says_the_tv_is_off(self):
        self.fake.state = {'available': True, 'power': False, 'muted': None}
        result = await self.runner.run(OWNER, APP, 'comet', 'start')
        self.assertEqual(result['reason'], 'tv-off')
        self.assertEqual((self.fake.sent, self.fake.local.calls), ([], []))

    async def test_refused_when_another_app_is_in_front_or_the_tv_does_not_say(self):
        self.fake.local.visible = False
        self.assertEqual((await self.runner.run(OWNER, APP, 'comet', 'start'))['reason'], 'not-in-front')
        self.fake.local.visible = ValueError('malformed')
        self.assertEqual((await self.runner.run(OWNER, APP, 'comet', 'start'))['reason'], 'no-answer')
        self.assertEqual(self.fake.sent, [])
        self.assertEqual(len(self.fake.local.calls), 2)                               # one read for each request, no more

    async def test_an_uncertain_answer_stops_the_run_and_the_lane_sends_nothing_more(self):
        self.fake.fail = 4
        result = await self.runner.run(OWNER, APP, 'lanterns adrift', 'start')
        self.assertEqual(result['outcome'], 'unknown')
        await asyncio.sleep(.2)
        todo = plan(self.grid, 'lanterns adrift').keys()
        self.assertEqual(self.fake.sent, todo[:len(self.fake.sent)])
        self.assertLessEqual(len(self.fake.sent), 4 + C['tv_grid_window'] - 1)
        self.assertEqual(self.tablet, [])

    async def test_cancel_through_the_real_lane(self):
        self.fake.delay = .05
        task = asyncio.create_task(self.runner.run(OWNER, APP, 'lanterns adrift', 'start'))
        await asyncio.sleep(.4)
        self.assertTrue(self.runner.cancel(OWNER))
        result = await task
        count = len(self.fake.sent)
        await asyncio.sleep(.3)
        self.assertEqual(result['outcome'], 'cancelled')
        self.assertEqual(len(self.fake.sent), count)
        self.assertEqual(typed_by(self.grid, self.fake.sent)[1], 'lanterns adrift'[:result['typed']])


class ToolTests(unittest.TestCase):
    def run_tool(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            status = tv_grid.main(list(argv))
        return status, out.getvalue(), err.getvalue()

    def test_check_reads_every_map_in_the_repository(self):
        status, out, _ = self.run_tool('check')
        self.assertEqual(status, 0)
        self.assertIn('SYNTHETIC-example.json: synthetic, synthetic, 52 keys on 2 layouts', out)

    def test_plan_shows_the_keys_and_names_what_the_grid_cannot_type(self):
        status, out, _ = self.run_tool('plan', str(EXAMPLE), 'Comet')
        self.assertEqual(status, 0)
        self.assertIn('line: "comet"', out)
        self.assertIn('23 keys, about 9 s: right right ok', out)
        status, out, _ = self.run_tool('plan', str(EXAMPLE), 'wall·e')
        self.assertEqual((status, out.strip()), (1, "not on this grid: '·'"))

    def test_type_is_a_dry_run_unless_asked_to_send(self):
        def never(*args, **kwargs):
            self.fail('a dry run builds no lane')
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            status = tv_grid.main(['type', str(EXAMPLE), 'Comet', '--tv-config', '/nonexistent/tv.json'], make_tv=never)
        self.assertEqual(status, 0)
        self.assertIn('23 keys, about 9 s', out.getvalue())
        self.assertIn('DRY RUN: nothing contacted.', out.getvalue())

    def test_type_send_runs_the_engine_through_the_rooms_own_lane_once(self):
        from tv import Tv
        fake = FakeAdapter()
        grid_file = dict(SYNTHETIC, app=APP, status='draft', key_ms=250, select_ms=250)
        config = {'base_url': 'http://127.0.0.1:8123', 'token': 't', 'allow_local_http': True, 'allowed_devices': ['tablet-one'],
                  'tv': {'id': 'test_tv', 'media_player': 'media_player.test', 'remote': 'remote.test',
                         'keys': ['power_on', 'up', 'down', 'left', 'right', 'ok', 'rewind']}}
        seen = {}

        def make_tv(given, extra=()):
            seen['extra'] = list(extra)
            return Tv(given, fake, interval=.01, extra=extra)
        with tempfile.TemporaryDirectory() as folder:
            draft, room = Path(folder) / 'app_netflix.json', Path(folder) / 'tv.json'
            draft.write_text(json.dumps(grid_file))
            room.write_text(json.dumps(config))
            room.chmod(0o600)
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                status = tv_grid.main(['type', str(draft), 'ab', '--tv-config', str(room), '--send'], make_tv=make_tv)
            self.assertEqual(status, 0, out.getvalue() + err.getvalue())
            self.assertEqual(fake.sent, ['ok', 'right', 'ok'])
            self.assertEqual(seen['extra'], ['rewind'])                               # the room's opt-in keys, as its gateway has them
            self.assertEqual(fake.local.calls, ['3201907018807'])                     # the one read of the TV
            self.assertIn('result: {"outcome": "sent", "typed": 2}', out.getvalue())
            fake.local.visible = False
            again = io.StringIO()
            with contextlib.redirect_stdout(again):
                status = tv_grid.main(['type', str(draft), 'ab', '--tv-config', str(room), '--send'], make_tv=make_tv)
            self.assertEqual(status, 1)
            self.assertIn('"reason": "not-in-front"', again.getvalue())
            self.assertEqual(fake.sent, ['ok', 'right', 'ok'])                        # nothing more
            room.chmod(0o644)                                                         # a private file others can read is refused
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(tv_grid.main(['type', str(draft), 'ab', '--tv-config', str(room), '--send'], make_tv=make_tv), 2)

    def test_a_broken_map_is_an_error(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / 'app_netflix.json').write_text('{"version": 1')
            status, _, err = self.run_tool('check', str(Path(folder) / 'app_netflix.json'))
        self.assertEqual(status, 2)
        self.assertIn('app_netflix.json: not JSON', err)


if __name__ == '__main__':
    unittest.main()
