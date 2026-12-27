"""tools/ops/tv-grid-session: the mapping checklist made from a draft map, and walking it.
Nothing here contacts the gateway host or a TV: keys go to a fake sender.

    python3 -m unittest discover -s tools/ops -p 'test_*.py'
"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tv_grid_session as session  # noqa: E402
import tv_grid_key  # noqa: E402

tv_grid = session.tv_grid
EXAMPLE = Path(__file__).resolve().parents[2] / 'gateway' / 'tv-grids' / 'SYNTHETIC-example.json'


class Checklist(unittest.TestCase):
    def setUp(self):
        self.grid = tv_grid.read_map(EXAMPLE)
        self.steps = session.steps(self.grid)

    def test_it_begins_by_looking_and_ends_by_reopening_the_search(self):
        self.assertEqual([s['n'] for s in self.steps], list(range(1, len(self.steps) + 1)))
        self.assertEqual((self.steps[0]['section'], self.steps[0]['keys']), ('start', []))
        self.assertEqual((self.steps[-1]['section'], self.steps[-1]['keys']), ('reopen', []))
        sections = [s['section'] for s in self.steps]
        self.assertEqual(sorted(set(sections), key=sections.index), ['start', 'rows', 'edges', 'wide keys', 'select', 'pages', 'home', 'reopen'])

    def test_only_mapping_keys_are_ever_asked_for(self):
        for step in self.steps:
            self.assertTrue(set(step['keys']) <= set(tv_grid_key.KEYS), step)
            self.assertNotIn('back', step['keys'])

    def test_the_steps_follow_the_cursor_through_the_draft(self):
        """Pressing every step's keys in order on a screen that behaves as the draft says never
        presses a key the draft does not know, except the announced step off a leaving edge."""
        at, line = self.grid.start, ''
        for step in self.steps:
            for index, key in enumerate(step['keys']):
                if key == 'ok':
                    token = self.grid.token[at]
                    if tv_grid.page_of(token):
                        at = self.grid.select(at)
                    continue
                target = self.grid.move(at, key)
                if target is None:
                    self.assertIn('LEAVES the grid', step['expect'])
                    self.assertEqual(index, len(step['keys']) - 1)                   # only as the step's last key
                elif 'comes back onto' not in step['expect']:
                    at = target
        self.assertEqual(at, self.grid.home[1])                                       # the home step is the last with keys

    def test_every_key_of_the_start_layout_is_walked_over(self):
        seen, at = set(), self.grid.start
        for step in self.steps:
            if step['section'] != 'rows':
                continue
            for key in step['keys']:
                at = self.grid.move(at, key)
                seen.add((at[0], at[1], self.grid.span[at][0]))
        every = {(s[0], s[1], self.grid.span[s][0]) for s in self.grid.token if s[0] == 'letters'}
        self.assertEqual(seen, every)

    def test_a_leaving_edge_is_one_announced_key_and_one_key_back(self):
        leaving = [i for i, s in enumerate(self.steps) if 'LEAVES the grid' in s['expect']]
        self.assertEqual(len(leaving), 1)                                             # the example's right edge
        step, back = self.steps[leaving[0]], self.steps[leaving[0] + 1]
        self.assertEqual(step['keys'][-1], 'right')
        self.assertEqual(back['keys'], ['left'])

    def test_delete_on_an_empty_line_is_tried_only_when_the_draft_claims_it_is_harmless(self):
        self.assertTrue(any('does nothing at all' in s['expect'] for s in self.steps))
        data = json.loads(EXAMPLE.read_text())
        del data['delete_on_empty']
        steps = session.steps(tv_grid.parse_map(data))
        self.assertFalse(any('does nothing at all' in s['expect'] for s in steps))

    def test_a_small_grid_has_a_short_checklist(self):
        data = {'version': 1, 'app': 'app_plex', 'status': 'draft', 'fold_case': True, 'key_ms': 400,
                'edges': {'up': 'stop', 'down': 'stop', 'left': 'stop', 'right': 'stop'},
                'layouts': {'letters': [['a', 'b', 'c'], ['d', 'e', 'DELETE']]}, 'start': {'layout': 'letters', 'at': [0, 0], 'keys': []}}
        steps = session.steps(tv_grid.parse_map(data))
        self.assertEqual([s['section'] for s in steps], ['start', 'rows', 'rows', 'edges', 'edges', 'edges', 'edges', 'select', 'select', 'select', 'reopen'])


class Walk(unittest.TestCase):
    def setUp(self):
        self.grid = tv_grid.read_map(EXAMPLE)
        self.sent = []
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.log = str(Path(self.folder.name) / 'session.json')

    def sender(self, room, key):
        self.sent.append(key)
        return 0

    def walk(self, answers, **more):
        answers = iter(answers)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            status = session.run('bedroom', self.grid, more.pop('sender', self.sender), lambda prompt: next(answers, ''),
                                 pause=0, log=self.log, **more)
        return status, out.getvalue(), json.loads(Path(self.log).read_text())

    def test_every_step_as_expected_completes_and_records_it(self):
        status, out, record = self.walk([])
        steps = session.steps(self.grid)
        self.assertEqual(status, 0)
        self.assertEqual(self.sent, [key for step in steps for key in step['keys']])
        self.assertEqual(record['ended'], 'complete')
        self.assertEqual([s['saw'] for s in record['steps']], ['as expected'] * len(steps))
        self.assertIn('STEP 1 of %d' % len(steps), out)

    def test_it_stops_at_the_first_surprise_and_sends_nothing_more(self):
        steps = session.steps(self.grid)
        status, out, record = self.walk(['', '', '', 'it went to the results list'])   # START 1, as expected, START 2, a surprise
        self.assertEqual(status, 1)
        self.assertEqual(self.sent, steps[1]['keys'])
        self.assertEqual(record['ended'], 'the TV differed from the draft at step 2')
        self.assertEqual(record['steps'][-1]['saw'], 'it went to the results list')
        self.assertIn('resume with --from 2', out)

    def test_a_key_that_is_not_confirmed_stops_it_at_once(self):
        def failing(room, key):
            self.sent.append(key)
            return 1 if len(self.sent) == 2 else 0
        status, out, record = self.walk([], sender=failing)
        self.assertEqual(status, 1)
        self.assertEqual(len(self.sent), 2)                                           # not resent, and nothing after it
        self.assertIn('Nothing more is sent until the person at the TV says', out)
        self.assertEqual(record['steps'][-1]['saw'], 'key not confirmed')

    def test_the_operator_can_stop_or_skip(self):
        status, _, record = self.walk(['q'])
        self.assertEqual((status, self.sent), (1, []))
        self.assertIn('stopped by the operator', record['ended'])
        status, _, record = self.walk(['', '', 's', 'q'])
        self.assertEqual(self.sent, [])                                               # step 1 has no keys, step 2 was skipped
        self.assertEqual(record['steps'][-1], {'n': 2, 'saw': 'skipped'})

    def test_resuming_from_a_step(self):
        steps = session.steps(self.grid)
        status, _, _ = self.walk([], begin=len(steps) - 1)
        self.assertEqual(status, 0)
        self.assertEqual(self.sent, steps[-2]['keys'])


class Tool(unittest.TestCase):
    def call(self, *argv, answers=()):
        answers = iter(answers)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                status = session.main(list(argv), ask=lambda prompt: next(answers, 'q'))
            except SystemExit as exit_:
                status = exit_.code
        return status, out.getvalue(), err.getvalue()

    def test_plan_prints_the_checklist(self):
        status, out, _ = self.call('plan', str(EXAMPLE))
        self.assertEqual(status, 0)
        self.assertTrue(out.startswith('synthetic, synthetic: 29 steps, 151 keys'))
        self.assertIn('[reopen]', out)

    def test_run_is_a_dry_run_unless_asked_to_send(self):
        real = tv_grid_key.send
        tv_grid_key.send = lambda *args, **kwargs: self.fail('a dry run must not send')
        try:
            with tempfile.TemporaryDirectory() as folder:
                status, out, _ = self.call('run', 'bedroom', str(EXAMPLE), '--log', str(Path(folder) / 'log.json'), answers=['', '', '', '', 'q'])
        finally:
            tv_grid_key.send = real
        self.assertEqual(status, 1)                                                   # stopped by the operator
        self.assertTrue(out.startswith('DRY RUN: no key is sent.'))
        self.assertIn('(dry run) UP', out)

    def test_a_broken_draft_or_a_bad_room_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            draft = Path(folder) / 'draft.json'
            draft.write_text('{"version": 1}')
            self.assertEqual(self.call('plan', str(draft))[0], 2)
        self.assertEqual(self.call('run', 'Bed Room', str(EXAMPLE))[0], 2)
        self.assertEqual(self.call('run', 'bedroom', str(EXAMPLE), '--from', '99')[0], 2)


if __name__ == '__main__':
    unittest.main()
