import copy
import unittest

import inventory


def entry(path, cls, **extra):
    base = {'path': path, 'class': cls, 'location': 'repo', 'board': 'portable',
            'needed_for': [], 'note': 'test'}
    base.update(extra)
    return base


class Inventory(unittest.TestCase):
    def setUp(self):
        self.data = inventory.load()

    def test_matches_git(self):
        self.assertEqual(inventory.problems(self.data, inventory.git_tracked), [])

    def test_every_entry_uses_a_known_class_and_every_class_explains_itself(self):
        classes = {e['class'] for e in self.data['inputs']}
        self.assertLessEqual(classes, set(inventory.CLASSES))
        self.assertEqual({'tracked', 'never-tracked'} - classes, set())
        self.assertEqual(set(self.data['classes']), set(inventory.CLASSES))

    def test_checker_catches_wrong_marks(self):
        in_git = {e['path'] for e in self.data['inputs'] if e['class'] == 'tracked'}
        data = copy.deepcopy(self.data)
        by_path = {e['path']: e for e in data['inputs']}
        by_path['runtime']['class'] = 'never-tracked'
        by_path['runtime']['reason'] = 'private'
        by_path['work/images']['class'] = 'tracked'
        by_path['device:identity'].pop('reason')
        by_path['staging:site.json']['class'] = 'tracked'
        data['inputs'].append(entry('hardware/x/build.cfg', 'untracked-safe-after-sanitizing',
                                    location='main-checkout', sanitize='Remove the host name.'))
        found = inventory.problems(data, lambda path: path in in_git)
        self.assertEqual(len(found), 5, found)

    def test_a_safe_input_left_out_of_git_fails_the_check(self):
        data = {'inputs': [entry('docs/new.md', 'untracked-safe-after-sanitizing',
                                 location='main-checkout', sanitize='Remove the serial.')]}
        found = inventory.problems(data, lambda path: False)
        self.assertEqual(len(found), 1, found)
        self.assertIn('still missing from Git', found[0])
        # Once committed it must be marked tracked, so the check still fails until it is.
        found = inventory.problems(data, lambda path: True)
        self.assertEqual(len(found), 1, found)
        self.assertIn('but Git tracks it', found[0])
        data['inputs'][0].update({'class': 'tracked', 'location': 'repo',
                                  'sanitized': 'Serial removed.'})
        self.assertEqual(inventory.problems(data, lambda path: True), [])

    def test_committed_inputs_say_what_was_sanitized(self):
        sanitized = [e for e in self.data['inputs'] if 'sanitized' in e]
        self.assertGreaterEqual(len(sanitized), 13)
        for e in sanitized:
            self.assertEqual(e['class'], 'tracked', e['path'])
            self.assertTrue(e['sanitized'].startswith('2026-'), e['path'])

    def test_per_device_and_private_inputs_are_never_tracked(self):
        for entry_ in self.data['inputs']:
            if entry_['location'] in ('device', 'staging', 'work', 'external'):
                self.assertEqual(entry_['class'], 'never-tracked', entry_['path'])


if __name__ == '__main__':
    unittest.main()
