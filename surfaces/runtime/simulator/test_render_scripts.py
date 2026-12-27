"""render.sh ROOM calls the simulator once per state, off-screen, with distinct names, and the
render-ROOM.sh wrappers make exactly the same calls.

A fake simulator records each call; nothing is rendered.
    python3 -m unittest discover -s runtime/simulator -p 'test_*.py'
"""
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
# Room (render.sh's argument) -> the pack it renders, and how many states.
# Each room's own states, the TV keyboard's 14 (tv_keyboard) on every room with a TV page, and
# the TV's titles' 42 (tv_titles) on the bedroom, the first room with the SEARCH page; five of
# them in the kitchen's light look.
# Lights v4 (2026-12-20) added: the bedroom 5, the family room 4, the kitchen 9, the household 2 x 3; groceries v4 (2026-12-20) the household 11.
# Recipes (2026-12-22) added the kitchen 7: Home's key, one that arrives, ticked, steps, step 3, the list, removing.
ROOMS = {'bedroom': ('bedroom', 32 + 14 + 42 + 5), 'familyroom': ('familyroom', 5 + 4 + 14), 'kitchen': ('kitchen', 26 + 5 + 14 + 9 + 7),
         'doorbell': ('kitchen', 12), 'household': ('household', 2 * 13 + 10 + 11 + 2 * 3)}
# A pack that brings its own states: every line that draws one.
OWN = {f.parent.name: f.read_text() for f in (HERE.parent / 'surfaces').glob('*/render.sh')}


class RenderScripts(unittest.TestCase):
    def calls(self, *args):
        d = Path(tempfile.mkdtemp())
        sim = d / 'sim'
        sim.write_text('#!/bin/sh\n'
                       f'echo "$QT_QPA_PLATFORM $QT_SCALE_FACTOR $*" >> "{d}/calls"\n'
                       'echo "qt.qpa.fonts: noise"\n')
        sim.chmod(sim.stat().st_mode | stat.S_IEXEC)
        args = [a.replace('SIM', str(sim)).replace('OUT', str(d / 'out')) for a in args]
        result = subprocess.run(['sh', *args], capture_output=True, text=True)
        # The script ends in `| grep -v`, so its status is 1 when the simulator is quiet.
        self.assertIn(result.returncode, (0, 1), result.stderr)
        self.assertNotIn('qt.qpa.fonts', result.stdout)
        calls = (d / 'calls').read_text().splitlines() if (d / 'calls').exists() else []
        return [c.replace(str(sim), 'SIM').replace(str(d / 'out'), 'OUT') for c in calls], result

    def test_every_room(self):
        self.assertFalse(set(OWN) & set(ROOMS))
        for room, (surface, count) in [*ROOMS.items(), *((name, (name, None)) for name in OWN)]:
            with self.subTest(room=room):
                calls, _ = self.calls(str(HERE / 'render.sh'), room, 'SIM', 'OUT')
                self.assertEqual(len(calls), count) if count else self.assertGreater(len(calls), 0)
                grabs = []
                for call in calls:
                    words = call.split()
                    self.assertEqual(words[:2], ['offscreen', '1'])
                    self.assertEqual(words[words.index('--surface') + 1], surface)
                    grabs.append(words[words.index('--grab') + 1])
                    if room == 'doorbell':
                        self.assertIn('--caps all', call)
                self.assertEqual(len(grabs), len(set(grabs)), f'{room}: two states share a file name')
                self.assertTrue(all(g.startswith('OUT/') and g.endswith('.png') for g in grabs), room)

    def test_the_wrappers_make_the_same_calls(self):
        for room in ROOMS:
            with self.subTest(room=room):
                one, _ = self.calls(str(HERE / 'render.sh'), room, 'SIM', 'OUT', '2')
                wrapper, _ = self.calls(str(HERE / f'render-{room}.sh'), 'SIM', 'OUT', '2')
                self.assertEqual(wrapper, one)
                self.assertTrue(all(c.startswith('offscreen 2 ') for c in one))

    def test_an_unknown_room_or_missing_argument_renders_nothing(self):
        for args in (('garage', 'SIM', 'OUT'), ('', 'SIM', 'OUT'), ('bedroom',), ('bedroom', 'SIM')):
            with self.subTest(args=args):
                d = Path(tempfile.mkdtemp())
                result = subprocess.run(['sh', str(HERE / 'render.sh'), *args], capture_output=True, text=True, cwd=d)
                self.assertEqual(result.returncode, 2)
                self.assertIn('usage', result.stderr)

    def test_family_room_states(self):
        calls, _ = self.calls(str(HERE / 'render.sh'), 'familyroom', 'SIM', 'OUT')
        names = [Path(c.split('--grab ')[1].split()[0]).stem for c in calls]
        self.assertEqual(names[:5], ['01-lights-both-on', '02-tv', '03-lights-tones-open',
                                     '04-real-lights', '05-wake'])
        self.assertEqual(names[5:9], ['06-v4-holding', '07-v4-confirm', '08-v4-saved', '09-v4-not-saved'])
        self.assertEqual(len(names), 23)
        self.assertTrue(all(n.startswith('kb') for n in names[9:]))

    def test_the_keyboard_states_ask_for_tv_text_and_the_others_never_do(self):
        for room in ('bedroom', 'familyroom', 'kitchen', 'doorbell'):
            calls, _ = self.calls(str(HERE / 'render.sh'), room, 'SIM', 'OUT')
            for call in calls:
                keyboard = '/kb' in call.split('--grab ')[1].split()[0]
                self.assertEqual('--tv-text' in call, keyboard, call)
                if keyboard:
                    self.assertIn('--caps all --tab tv', call)

    def test_the_title_states_ask_for_tv_titles_and_the_others_never_do(self):
        for room in ('bedroom', 'familyroom', 'kitchen', 'doorbell'):
            calls, _ = self.calls(str(HERE / 'render.sh'), room, 'SIM', 'OUT')
            seen = 0
            for call in calls:
                titles = '/ts' in call.split('--grab ')[1].split()[0]
                self.assertEqual('--tv-titles' in call, titles, call)
                if not titles:
                    self.assertNotIn('--titles-', call)
                if titles:
                    seen += 1
                    self.assertIn('--caps all', call)
            self.assertEqual(seen, {'bedroom': 42, 'kitchen': 5}.get(room, 0), room)


if __name__ == '__main__':
    unittest.main()
